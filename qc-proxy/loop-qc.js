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
    baseURL: process.env.LOOP_EXEC_BASE_URL || '',
    planId: process.env.LOOP_QC_PLAN_ID || 'pln_gnu1quisjrvezz',
    planVersionId: process.env.LOOP_QC_PLAN_VERSION_ID || 'plv_2fj00062fwg9bf',
    channelId: process.env.LOOP_QC_CHANNEL_ID || 'chn_phhts3g2287y8u',
    worker: process.env.LOOP_QC_WORKER || 'agt_sep874xlbyzaw8',
    timeoutMs: parseInt(process.env.LOOP_QC_TIMEOUT_MS || '180000', 10)
};

var WORK_DIR = path.join(os.tmpdir(), 'loop-qc');

// token 每次请求重读：daemon 会话重启会轮换 exec credential 文件内容，
// 启动时缓存 token 会导致 run start 静默 401 回退本地规则。
function execToken() {
    if (process.env.LOOP_EXEC_TOKEN) return process.env.LOOP_EXEC_TOKEN;
    if (process.env.LOOP_EXEC_TOKEN_FILE) {
        try {
            return fs.readFileSync(process.env.LOOP_EXEC_TOKEN_FILE, 'utf8').trim();
        } catch (e) {
            return '';
        }
    }
    return '';
}

function exec(domain, action, payload) {
    return axios
        .post(CFG.baseURL + '/' + domain + '/' + action, payload, {
            headers: { Authorization: 'Bearer ' + execToken() },
            timeout: 15000
        })
        .then(function (resp) { return resp.data; });
}

function pollShow(runId, deadline) {
    return exec('workflow', 'run', { action: 'show', runId: runId }).then(function (data) {
        var run = (data && data.data && data.data.run) || {};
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
            return pollShow(runId, deadline);
        });
    });
}

/**
 * 调用 Loop 工作流执行质控。
 * @param {object} maysonBean 前端提交的原始质控请求
 * @returns {Promise<object>} { progerssProblemList, messageList, patientInfo }
 */
function runLoopQc(maysonBean) {
    if (!CFG.baseURL || !execToken()) {
        return Promise.reject(new Error('Loop exec API not configured (LOOP_EXEC_BASE_URL/TOKEN)'));
    }

    return Promise.resolve()
        .then(function () { fs.mkdirSync(WORK_DIR, { recursive: true }); })
        .then(function () {
            var id = 'qc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
            var requestFile = path.join(WORK_DIR, id + '.request.json');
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
                return pollShow(runId, Date.now() + CFG.timeoutMs);
            });
        })
        .then(function (run) {
            if (run.status !== 'succeeded') {
                throw new Error('Loop workflow ended with status=' + run.status +
                    (run.errorCode ? ' code=' + run.errorCode : ''));
            }
            var resultFile = run.output && run.output.qc_result;
            if (!resultFile) throw new Error('Run succeeded but no qc_result in output');
            console.log('[LoopQC] Run succeeded, result file=' + resultFile);
            var parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
            // 结果文件用后即删，避免临时目录堆积
            fs.unlink(resultFile, function () {});
            return parsed;
        });
}

module.exports = { runLoopQc: runLoopQc };
