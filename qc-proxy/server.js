/**
 * Local QC Proxy Server for hmEditor
 * Replaces huimei.com cloud AI QC APIs with local rule-based + LLM-powered QC.
 *
 * Endpoints:
 *   POST /cdss/api/outer/wagon/emr/problems  — QC check (rule-based)
 *   POST /aigc/recommend/cdss_stream_chat     — AI correction (LLM polling)
 *   POST /cdss/api/outer/mc/reminder/completed — Dismiss warning (stub)
 *   GET  /hm_static/jssdk/jssdk_cdss_4.0.js   — CDSS SDK stub
 *   POST /aigc/recommend/cdss_agent_chat       — Agent chat stub
 *   POST /aigc/recommend/cdss_stream_chat_v2   — SSE streaming stub
 */

var express = require('express');
var cors = require('cors');
var axios = require('axios');
var qcRules = require('./qc-rules');
var loopQc = require('./loop-qc');

// Loop 工作流质控开关：LOOP_QC_ENABLED=1 时质控请求改经 Loop 平台工作流执行，
// 失败/超时自动回退本地规则，保证前端体验不中断。
var LOOP_QC_ENABLED = process.env.LOOP_QC_ENABLED === '1';

var app = express();

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// LLM Config — uses the same API as the agent runtime
var LLM_CONFIG = {
    baseURL: process.env.ANTHROPIC_BASE_URL || 'https://apr.wirely.cn',
    apiKey: process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || '',
    model: process.env.ANTHROPIC_MODEL || 'zhipu/glm-5.2'
};

var PORT = process.env.QC_PROXY_PORT || 3072;

// ============================================================
// API 1: QC Problem Detection
// ============================================================
app.post('/cdss/api/outer/wagon/emr/problems', function(req, res) {
    console.log('[QC] Received QC check request');
    var maysonBean = req.body;

    // Debug: log progressNoteList structure
    if (maysonBean.progressNoteList) {
        maysonBean.progressNoteList.forEach(function(note, i) {
            console.log('[QC] Note #' + i + ' guid=' + note.progressGuid +
                ' type=' + note.progressType + ' title=' + note.progressTitleName);
            var msg = note.progressMessage || '';
            // Extract data-hm-code values
            var codes = msg.match(/data-hm-code="([^"]*)"/g) || [];
            console.log('[QC]   data-hm-code values: ' + JSON.stringify(codes));
            console.log('[QC]   message length: ' + msg.length);
            // Log first 500 chars of plain text
            var plainText = msg.replace(/<[^>]*>/g, '').substring(0, 500);
            console.log('[QC]   plain text preview: ' + plainText);
        });
    }

    function respondLocalQc() {
        try {
            var result = qcRules.runQcRules(maysonBean);
            var problemCount = result.progerssProblemList.reduce(function(sum, p) {
                return sum + p.problemList.length;
            }, 0);
            console.log('[QC] Found ' + problemCount + ' problems across ' +
                result.progerssProblemList.length + ' records');

            // Debug: log each problem's source codes
            result.progerssProblemList.forEach(function(prog) {
                prog.problemList.forEach(function(p) {
                    var src = p.sources[0] || {};
                    console.log('[QC]   Problem: ' + p.name + ' type=' + p.type +
                        ' attrCode=' + src.emrAttributeCode +
                        ' surroundingText="' + (src.surroundingText || '').substring(0, 50) + '"');
                });
            });

            res.json({
                code: 200,
                body: result
            });
        } catch(e) {
            console.error('[QC] Error running QC rules:', e.message);
            res.json({
                code: 200,
                body: {
                    progerssProblemList: [],
                    messageList: [],
                    patientInfo: {}
                }
            });
        }
    }

    if (LOOP_QC_ENABLED) {
        console.log('[QC] LOOP_QC_ENABLED=1, dispatching to Loop workflow');
        loopQc.runLoopQc(maysonBean)
            .then(function(result) {
                var problemCount = result.progerssProblemList.reduce(function(sum, p) {
                    return sum + (p.problemList || []).length;
                }, 0);
                console.log('[QC] Loop workflow returned ' + problemCount + ' problems across ' +
                    result.progerssProblemList.length + ' records');
                res.json({
                    code: 200,
                    body: result
                });
            })
            .catch(function(err) {
                // 不再回退本地规则：失败必须显式暴露，避免"有结果但其实是本地规则"掩盖故障
                console.error('[QC] Loop workflow failed (' + (err.code || 'error') + '): ' + err.message);
                res.status(502).json({
                    code: 502,
                    message: 'Loop 质控工作流失败',
                    error: { code: err.code || 'LOOP_QC_ERROR', message: err.message }
                });
            });
        return;
    }

    respondLocalQc();
});

// ============================================================
// API 2: AI Streaming Chat (polling-based)
// ============================================================
// hmEditor polls this endpoint every 2s with incrementing index.
// We accumulate LLM response and return progressively.

var chatSessions = {}; // dialogue_code -> { content, done }

app.post('/aigc/recommend/cdss_stream_chat', async function(req, res) {
    var body = req.body;
    // Use default dialogue code if not provided — hmEditor demo doesn't send one
    var dialogueCode = body.dialogue_code || ('default_' + (body.ruleName || 'qc'));
    var index = body.index || 0;
    var ruleName = body.ruleName || '质控缺陷';
    var remark = body.remark || '';
    var recordType = body.record_type || '';

    console.log('[AI-Chat] Poll #' + index + ' for dialogue ' + dialogueCode + ', rule: ' + ruleName);

    try {
        if (index === 0) {
            // First poll — start LLM generation in the background (non-blocking)
            // Return immediately so the editor frontend doesn't time out
            chatSessions[dialogueCode] = { content: '', done: false, error: false };

            var prompt = buildAiPrompt(ruleName, remark, recordType);

            // Fire-and-forget: start LLM call without awaiting
            callLlm(prompt).then(function(response) {
                chatSessions[dialogueCode].content = response;
                chatSessions[dialogueCode].done = true;
                console.log('[AI-Chat] LLM completed for dialogue ' + dialogueCode);
            }).catch(function(llmErr) {
                console.error('[AI-Chat] LLM error:', llmErr.message);
                chatSessions[dialogueCode].content = buildFallbackResponse(ruleName, remark);
                chatSessions[dialogueCode].done = true;
            });

            // Return immediately with empty content — editor will poll again
            return res.json({
                code: 200,
                body: {
                    content: '',
                    dialogue_end_flag: false,
                    dialogue_error_flag: false
                }
            });
        }

        var session = chatSessions[dialogueCode] || { content: '', done: true };

        res.json({
            code: 200,
            body: {
                content: session.content || '',
                dialogue_end_flag: session.done,
                dialogue_error_flag: false
            }
        });

        // Cleanup completed sessions
        if (session.done && index > 2) {
            delete chatSessions[dialogueCode];
        }
    } catch(e) {
        console.error('[AI-Chat] Error:', e.message);
        res.json({
            code: 200,
            body: {
                content: buildFallbackResponse(ruleName, remark),
                dialogue_end_flag: true,
                dialogue_error_flag: false
            }
        });
    }
});

// ============================================================
// API 3: Dismiss/Ignore Warning
// ============================================================
app.post('/cdss/api/outer/mc/reminder/completed', function(req, res) {
    console.log('[QC] Warning dismissed:', req.body.ruleCode || req.body.problemId);
    res.json({ code: 200, body: {} });
});

// ============================================================
// API 4: Agent Chat (stub for document generation)
// ============================================================
app.post('/aigc/recommend/cdss_agent_chat', function(req, res) {
    console.log('[AI-Agent] Agent chat request');
    res.json({
        code: 200,
        body: {
            context: '',
            status: 'ready'
        }
    });
});

// ============================================================
// API 5: SSE Streaming Chat V2 (stub)
// ============================================================
app.post('/aigc/recommend/cdss_stream_chat_v2', function(req, res) {
    console.log('[AI-Stream] SSE stream request');
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    var data = JSON.stringify({
        content: '本地代理暂不支持文书生成流式响应',
        dialogue_end_flag: true
    });
    res.write('data: ' + data + '\n\n');
    res.end();
});

// ============================================================
// CDSS JSSDK stub
// ============================================================
app.get('/hm_static/jssdk/jssdk_cdss_4.0.js', function(req, res) {
    res.setHeader('Content-Type', 'application/javascript');
    // Minimal CDSS SDK stub
    res.send(`
        window.HM = window.HM || {};
        HM.maysonLoader = function(authEntity, callback) {
            console.log('[Local CDSS Stub] maysonLoader called');
            if (typeof callback === 'function') {
                callback({ success: true });
            }
        };
        console.log('[Local CDSS Stub] jssdk_cdss_4.0.js loaded');
    `);
});

// ============================================================
// Health check
// ============================================================
app.get('/health', function(req, res) {
    res.json({ status: 'ok', service: 'hm-qc-proxy', port: PORT });
});

// ============================================================
// Helper: Call LLM API
// ============================================================
async function callLlm(prompt) {
    var url = LLM_CONFIG.baseURL + '/v1/chat/completions';
    console.log('[LLM] Calling:', url, 'model:', LLM_CONFIG.model);

    var response = await axios.post(url, {
        model: LLM_CONFIG.model,
        messages: [
            { role: 'system', content: '你是医疗质控AI助手。请根据质控缺陷给出具体的修改建议，回答简洁专业。' },
            { role: 'user', content: prompt }
        ],
        max_tokens: 2000,
        temperature: 0.3
    }, {
        headers: {
            'Authorization': 'Bearer ' + LLM_CONFIG.apiKey,
            'Content-Type': 'application/json'
        },
        timeout: 30000
    });

    var content = response.data.choices[0].message.content;
    // Wrap in <think> tags for hmEditor's parser
    return '<think>正在分析质控缺陷...</think>\n' + content;
}

function buildAiPrompt(ruleName, remark, recordType) {
    return [
        '请针对以下病历质控缺陷给出修改建议：',
        '',
        '缺陷类型：' + ruleName,
        '缺陷描述：' + remark,
        '病历类型：' + (recordType || '通用'),
        '',
        '请给出：',
        '1. 缺陷原因分析',
        '2. 具体修改建议',
        '3. 修改后的示范文本'
    ].join('\n');
}

function buildFallbackResponse(ruleName, remark) {
    return '<think>本地LLM不可用，使用规则建议</think>\n' +
        '## 质控缺陷：' + ruleName + '\n\n' +
        '**问题描述**：' + remark + '\n\n' +
        '**修改建议**：请根据上述问题描述，补充或修正相关内容。\n\n' +
        '> 注：当前为本地规则建议，配置LLM API后可获得AI智能建议。';
}

// ============================================================
// Start server
// ============================================================
app.listen(PORT, '0.0.0.0', function() {
    console.log('\n========================================');
    console.log('  本地质控代理服务 (hm-qc-proxy)');
    console.log('========================================');
    console.log('  端口: ' + PORT);
    console.log('  LLM: ' + LLM_CONFIG.model + ' @ ' + LLM_CONFIG.baseURL);
    console.log('  质控检查: POST /cdss/api/outer/wagon/emr/problems');
    console.log('  AI修正: POST /aigc/recommend/cdss_stream_chat');
    console.log('  健康检查: GET /health');
    console.log('========================================\n');
});
