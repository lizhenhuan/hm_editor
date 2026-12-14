package com.hm.emr.qc;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * EMR 事中质控接口（与 qc-proxy 完全同契约，前端直接指向本服务 3073 即可）。
 *
 * POST /cdss/api/outer/wagon/emr/problems
 *   请求体：EMR 质控载荷 JSON（含 progressNoteList）
 *   成功：200 {"code":200,"body":{progerssProblemList,messageList,patientInfo}}
 *   失败：502 {"code":502,"message":...,"error":{"code":...,"message":...}}
 * POST /cdss/api/outer/mc/reminder/completed → {"code":200,"body":{}}
 *
 * 质控执行走 LoopQcEngine（Loop 外部 API 动作网关，三阶段工作流），
 * 与编辑器的 AI 修正建议接口 /aigc/recommend/cdss_stream_chat（LLM 调用）无关。
 */
@RestController
public class QcController {

    private static final Logger log = LoggerFactory.getLogger(QcController.class);

    @PostMapping("/cdss/api/outer/wagon/emr/problems")
    public ResponseEntity<Map<String, Object>> problems(@RequestBody String body) {
        try {
            Map<?, ?> payload = (Map<?, ?>) LoopQcEngine.Json.parse(body);
            if (!(payload.get("progressNoteList") instanceof List)) {
                Map<String, Object> bad = new LinkedHashMap<String, Object>();
                bad.put("code", 400);
                bad.put("message", "质控载荷缺少 progressNoteList");
                return ResponseEntity.badRequest().body(bad);
            }
            Map<String, Object> result = LoopQcEngine.runQc(payload);
            log.info("[QC] 质控完成，检出 {} 项问题", LoopQcEngine.countProblems(result));
            Map<String, Object> resp = new LinkedHashMap<String, Object>();
            resp.put("code", 200);
            resp.put("body", result);
            return ResponseEntity.ok(resp);
        } catch (Exception e) {
            log.error("[QC] 质控失败", e);
            Map<String, Object> err = new LinkedHashMap<String, Object>();
            err.put("code", "LOOP_QC_ERROR");
            err.put("message", String.valueOf(e.getMessage()));
            Map<String, Object> resp = new LinkedHashMap<String, Object>();
            resp.put("code", 502);
            resp.put("message", "Loop 质控工作流失败");
            resp.put("error", err);
            return ResponseEntity.status(502).body(resp);
        }
    }

    @PostMapping("/cdss/api/outer/mc/reminder/completed")
    public ResponseEntity<Map<String, Object>> reminderCompleted() {
        Map<String, Object> resp = new LinkedHashMap<String, Object>();
        resp.put("code", 200);
        resp.put("body", new LinkedHashMap<String, Object>());
        return ResponseEntity.ok(resp);
    }
}
