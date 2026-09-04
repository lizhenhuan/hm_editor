/**
 * Loop Workflow QC Integration (HTTP exec API, no loop CLI)
 *
 * EMR -> qc-proxy -> Loop 工作流（质控 Agent）-> 结果文件 -> 原接口格式返回。
 * 失败/超时自动抛错，由 server.js 回退本地规则。
 *
 * 环境变量：
 *   LOOP_EXEC_BASE_URL       Loop exec API 基址（本机 daemon）
 *   LOOP_EXEC_TOKEN          Bearer token；或用 LOOP_EXEC_TOKEN_FILE 指定文件
 *   LOOP_QC_PLAN_ID          工作流计划 ID（默认 pln_gnu1quisjrvezz）
 *   LOOP_QC_PLAN_VERSION_ID  计划版本 ID（默认 plv_lbjgaam7ubeece）
 *   LOOP_QC_CHANNEL_ID       执行频道（默认 chn_phhts3g2287y8u / #emr-qc）
 *   LOOP_QC_WORKER           质控 Agent ID（默认 agt_sep874xlbyzaw8 / cc_1）
 *   LOOP_QC_TIMEOUT_MS       等待工作流完成的超时（默认 180000）
 */

var axios = require('axios');
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');

var CFG = {
    planId: process.env.LOOP_QC_PLAN_ID || 'pln_gnu1quisjrvezz',
    planVersionId: process.env.LOOP_QC_PLAN_VERSION_ID || 'plv_2fj00062fwg9bf',
    channelId: process.env.LOOP_QC_CHANNEL_ID || 'chn_phhts3g2287y8u',
    worker: process.env.LOOP_QC_WORKER || 'agt_sep874xlbyzaw8',
    timeoutMs: parseInt(process.env.LOOP_QC_TIMEOUT_MS || '180000', 10)
};

var WORK_DIR = path.join(os.tmpdir(), 'loop-qc');

var LOOP_RUN_DIR = path.join(os.homedir(), '.loop', 'run');

// daemon 重启会同时轮换端口（daemon.json.baseURL）和 exec credential 目录
// （exec-credential-<n>/token）。两者都动态发现，环境变量只作显式覆盖，
// 避免 daemon 重启后代理指向失效端口/文件而静默回退本地规则。
// token 每次请求重读：daemon 会话重启会轮换 exec credential 文件内容，
// 启动时缓存 token 会导致 run start 静默 401 回退本地规则。
// badTokenFiles 记录刚被 401/403 拒绝的文件，自动换下一个候选；
// 候选耗尽时清空记录（文件可能因轮换重新变为有效）。
var badTokenFiles = {};
var lastTokenFile = null;

function tokenCandidates() {
    var list = [];
    if (process.env.LOOP_EXEC_TOKEN_FILE) list.push(process.env.LOOP_EXEC_TOKEN_FILE);
    try {
        var entries = fs.readdirSync(LOOP_RUN_DIR).filter(function (name) {
            return name.indexOf('exec-credential-') === 0;
        });
        var files = entries.map(function (name) {
            return path.join(LOOP_RUN_DIR, name, 'token');
        }).filter(function (file) {
            try { return fs.statSync(file).isFile(); } catch (e) { return false; }
        }).sort(function (a, b) {
            return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
        });
        list = list.concat(files);
    } catch (e) {}
    return list.filter(function (file) { return !badTokenFiles[file]; });
}

function execToken() {
    if (process.env.LOOP_EXEC_TOKEN) return process.env.LOOP_EXEC_TOKEN;
    var candidates = tokenCandidates();
    for (var i = 0; i < candidates.length; i++) {
        try {
            var token = fs.readFileSync(candidates[i], 'utf8').trim();
            if (token) { lastTokenFile = candidates[i]; return token; }
        } catch (e) {}
    }
    lastTokenFile = null;
    return '';
}

// exec API 基址：优先 daemon.json 的当前端口（daemon/应用重启会换端口，这是唯一可靠来源）；
// 环境变量仅当 daemon.json 不可读时回退。注意 agent 运行时会向子进程注入带旧端口的
// LOOP_EXEC_BASE_URL，env 优先会把自愈短路（2026-09-04 故障根因），故必须 daemon.json 优先。
function execBaseURL() {
    try {
        var daemon = JSON.parse(fs.readFileSync(path.join(LOOP_RUN_DIR, 'daemon.json'), 'utf8'));
        var suffix = '/api/internal/exec/servers/chn_3HTXbd2za5cK/agents/agt_sep874xlbyzaw8';
        if (process.env.LOOP_EXEC_BASE_URL && !/^http/.test(process.env.LOOP_EXEC_BASE_URL)) {
            suffix = process.env.LOOP_EXEC_BASE_URL;
        }
        return daemon.baseURL.replace(/\/$/, '') + suffix;
    } catch (e) {
        return /^http/.test(process.env.LOOP_EXEC_BASE_URL || '') ? process.env.LOOP_EXEC_BASE_URL : '';
    }
}

function exec(domain, action, payload) {
    return attempt(0);

    function attempt(n) {
        return axios
            .post(execBaseURL() + '/' + domain + '/' + action, payload, {
                headers: { Authorization: 'Bearer ' + execToken() },
                timeout: 15000
            })
            .then(function (resp) { return resp.data; })
            .catch(function (err) {
                // 401/403：token 失效或轮换竞态——标记当前 token 文件并换下一个候选重试
                var status = err.response && err.response.status;
                if ((status === 401 || status === 403) && n < 4) {
                    if (lastTokenFile) badTokenFiles[lastTokenFile] = true;
                    if (!tokenCandidates().length) badTokenFiles = {};
                    return new Promise(function (resolve) { setTimeout(resolve, 500); })
                        .then(function () { return attempt(n + 1); });
                }
                throw err;
            });
    }
}

// 注意：daemon 的 run show 动作当前返回 internal error（"invalid workflow response"），
// run list / run cancel 正常。这里用 list 轮询状态，结果文件路径按工作流约定
// 由载荷路径确定性推导（<载荷>.request.json → <载荷>.request.result.json）。
function pollRun(runId, deadline) {
    return exec('workflow', 'run', { action: 'list', planId: CFG.planId, limit: 20 }).then(function (data) {
        var items = (data && data.data && data.data.items) || [];
        var run = items.filter(function (r) { return r.id === runId; })[0] || {};
        var status = run.status;
        if (status === 'succeeded' || status === 'failed' || status === 'canceled') {
            return run;
        }
        if (Date.now() > deadline) {
            var err = new Error('Loop workflow run ' + runId + ' timed out (status=' + status + ')');
            err.code = 'LOOP_QC_TIMEOUT';
            return exec('workflow', 'run', { action: 'cancel', runId: runId, reason: 'bridge timeout' })
                .catch(function () {})
                .then(function () { throw err; });
        }
        return new Promise(function (resolve) { setTimeout(resolve, 3000); }).then(function () {
            return pollRun(runId, deadline);
        });
    });
}

/**
 * 调用 Loop 工作流执行质控。
 * @param {object} maysonBean 前端提交的原始质控请求
 * @returns {Promise<object>} { progerssProblemList, messageList, patientInfo }
 */
function runLoopQc(maysonBean) {
    if (!execBaseURL() || !execToken()) {
        return Promise.reject(new Error('Loop exec API not configured (LOOP_EXEC_BASE_URL/TOKEN)'));
    }

    var requestFile;

    return Promise.resolve()
        .then(function () { fs.mkdirSync(WORK_DIR, { recursive: true }); })
        .then(function () {
            var id = 'qc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
            requestFile = path.join(WORK_DIR, id + '.request.json');
            fs.writeFileSync(requestFile, JSON.stringify(maysonBean, null, 2));

            console.log('[LoopQC] Starting workflow run, payload=' + requestFile);
            return exec('workflow', 'run', {
                action: 'start',
                planId: CFG.planId,
                planVersionId: CFG.planVersionId,
                input: {
                    channel_scope: { kind: 'channel', scopeId: CFG.channelId },
                    worker: CFG.worker,
                    emr_request: requestFile
                }
            }).then(function (data) {
                var runId = data && data.data && data.data.runId;
                if (!runId) throw new Error('workflow run start returned no runId');
                console.log('[LoopQC] Run started: ' + runId);
                return pollRun(runId, Date.now() + CFG.timeoutMs).then(function (run) {
                    return { runId: runId, run: run };
                });
            });
        })
        .then(function (ctx) {
            if (ctx.run.status !== 'succeeded') {
                throw new Error('Loop workflow ended with status=' + ctx.run.status +
                    (ctx.run.errorCode ? ' code=' + ctx.run.errorCode : ''));
            }
            // daemon run show 异常，无法取 run.output.qc_result；
            // 工作流约定结果文件与载荷同目录：<id>.request.json → <id>.request.result.json
            var resultFile = requestFile.replace(/\.request\.json$/, '.request.result.json');
            console.log('[LoopQC] Run succeeded, result file=' + resultFile);
            var parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
            // 结果文件可能是 {code,body} 信封，server.js 期望顶层即 body 三键
            if (parsed && parsed.body && parsed.body.progerssProblemList) {
                parsed = parsed.body;
            }
            // 结果文件用后即删，避免临时目录堆积
            fs.unlink(resultFile, function () {});
            return parsed;
        });
}

module.exports = { runLoopQc: runLoopQc };
