package com.hm.emr.qc;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 编辑器 AIGC 接口（自 qc-proxy 迁移，原 3072 已退役）。
 *
 * POST /aigc/recommend/cdss_stream_chat     — AI 修正建议（LLM 轮询协议）
 * POST /aigc/recommend/cdss_agent_chat      — 文书生成 Agent（桩）
 * POST /aigc/recommend/cdss_stream_chat_v2  — SSE 流式（桩）
 * GET  /hm_static/jssdk/jssdk_cdss_4.0.js   — CDSS SDK（桩）
 *
 * LLM 环境变量（均可选；未配 API key 时自动回退本地规则建议文本）：
 *   AIGC_LLM_BASE_URL  默认 https://apr.wirely.cn
 *   AIGC_LLM_API_KEY   默认空（回退模式）
 *   AIGC_LLM_MODEL     默认 zhipu/glm-5.2
 */
@RestController
public class AigcController {

    static final String LLM_BASE_URL = LoopQcEngine.trimSlash(
            LoopQcEngine.envOr("AIGC_LLM_BASE_URL", "https://apr.wirely.cn"));
    static final String LLM_API_KEY = LoopQcEngine.envOr("AIGC_LLM_API_KEY", "");
    static final String LLM_MODEL = LoopQcEngine.envOr("AIGC_LLM_MODEL", "zhipu/glm-5.2");

    /** dialogue_code -> { content, done } */
    static final Map<String, Object[]> SESSIONS = new ConcurrentHashMap<String, Object[]>();

    @PostMapping("/aigc/recommend/cdss_stream_chat")
    public ResponseEntity<Map<String, Object>> streamChat(@RequestBody String body) {
        String dialogueCode = "default_qc";
        int index = 0;
        String ruleName = "质控缺陷";
        String remark = "";
        String recordType = "";
        try {
            Map<?, ?> req = (Map<?, ?>) LoopQcEngine.Json.parse(body);
            dialogueCode = strOr(req.get("dialogue_code"), "default_" + strOr(req.get("ruleName"), "qc"));
            Object idx = req.get("index");
            if (idx instanceof Number) index = ((Number) idx).intValue();
            ruleName = strOr(req.get("ruleName"), ruleName);
            remark = strOr(req.get("remark"), remark);
            recordType = strOr(req.get("record_type"), recordType);
        } catch (Exception ignore) {
        }
        final String code = dialogueCode;

        if (index == 0) {
            SESSIONS.put(code, new Object[]{"", Boolean.FALSE});
            final String prompt = buildAiPrompt(ruleName, remark, recordType);
            final String rule = ruleName;
            final String rem = remark;
            Thread t = new Thread(new Runnable() {
                public void run() {
                    String content;
                    try {
                        content = callLlm(prompt);
                    } catch (Exception e) {
                        LoopQcEngine.log("[AIGC] LLM 失败，回退本地建议: " + e.getMessage());
                        content = buildFallbackResponse(rule, rem);
                    }
                    SESSIONS.put(code, new Object[]{content, Boolean.TRUE});
                }
            }, "aigc-llm-" + code);
            t.setDaemon(true);
            t.start();
            return ResponseEntity.ok(body2("", false, false));
        }

        Object[] session = SESSIONS.get(code);
        if (session == null) session = new Object[]{"", Boolean.TRUE};
        String content = (String) session[0];
        boolean done = (Boolean) session[1];
        if (done && index > 2) SESSIONS.remove(code);
        return ResponseEntity.ok(body2(content, done, false));
    }

    @PostMapping("/aigc/recommend/cdss_agent_chat")
    public ResponseEntity<Map<String, Object>> agentChat(@RequestBody String body) {
        Map<String, Object> b = new LinkedHashMap<String, Object>();
        b.put("context", "");
        b.put("status", "ready");
        return ResponseEntity.ok(envelope(b));
    }

    @PostMapping(value = "/aigc/recommend/cdss_stream_chat_v2", produces = "text/event-stream;charset=UTF-8")
    public ResponseEntity<String> streamChatV2() {
        Map<String, Object> b = new LinkedHashMap<String, Object>();
        b.put("content", "本地代理暂不支持文书生成流式响应");
        b.put("dialogue_end_flag", true);
        return ResponseEntity.ok("data: " + LoopQcEngine.Json.write(b) + "\n\n");
    }

    @GetMapping(value = "/hm_static/jssdk/jssdk_cdss_4.0.js", produces = "application/javascript;charset=UTF-8")
    public ResponseEntity<String> jssdk() {
        String js = "window.HM = window.HM || {};\n"
                + "HM.maysonLoader = function(authEntity, callback) {\n"
                + "    console.log('[Local CDSS Stub] maysonLoader called');\n"
                + "    if (typeof callback === 'function') callback({ success: true });\n"
                + "};\n"
                + "console.log('[Local CDSS Stub] jssdk_cdss_4.0.js loaded');\n";
        return ResponseEntity.ok(js);
    }

    // ---------------- helpers ----------------

    static Map<String, Object> body2(String content, boolean end, boolean err) {
        Map<String, Object> b = new LinkedHashMap<String, Object>();
        b.put("content", content);
        b.put("dialogue_end_flag", end);
        b.put("dialogue_error_flag", err);
        return envelope(b);
    }

    static Map<String, Object> envelope(Map<String, Object> body) {
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        m.put("code", 200);
        m.put("body", body);
        return m;
    }

    /** OpenAI 兼容 chat/completions 调用（与 qc-proxy callLlm 等价）。 */
    static String callLlm(String prompt) throws Exception {
        if (LLM_API_KEY.trim().isEmpty()) throw new IllegalStateException("未配置 AIGC_LLM_API_KEY");
        Map<String, Object> sys = new LinkedHashMap<String, Object>();
        sys.put("role", "system");
        sys.put("content", "你是医疗质控AI助手。请根据质控缺陷给出具体的修改建议，回答简洁专业。");
        Map<String, Object> user = new LinkedHashMap<String, Object>();
        user.put("role", "user");
        user.put("content", prompt);
        java.util.List<Object> messages = new java.util.ArrayList<Object>();
        messages.add(sys);
        messages.add(user);
        Map<String, Object> req = new LinkedHashMap<String, Object>();
        req.put("model", LLM_MODEL);
        req.put("messages", messages);
        req.put("max_tokens", 2000);
        req.put("temperature", 0.3);

        int[] code = new int[1];
        String resp = LoopQcEngine.httpPost(LLM_BASE_URL + "/v1/chat/completions", LLM_API_KEY,
                LoopQcEngine.Json.write(req), 30000, code);
        if (code[0] / 100 != 2) throw new IllegalStateException("LLM HTTP " + code[0]);
        Map<?, ?> parsed = (Map<?, ?>) LoopQcEngine.Json.parse(resp);
        java.util.List<?> choices = (java.util.List<?>) parsed.get("choices");
        Map<?, ?> message = (Map<?, ?>) ((Map<?, ?>) choices.get(0)).get("message");
        String content = String.valueOf(message.get("content"));
        // hmEditor 解析器需要 <think> 标签包裹
        return "<think>正在分析质控缺陷...</think>\n" + content;
    }

    static String buildAiPrompt(String ruleName, String remark, String recordType) {
        return "请针对以下病历质控缺陷给出修改建议：\n\n"
                + "缺陷类型：" + ruleName + "\n"
                + "缺陷描述：" + remark + "\n"
                + "病历类型：" + (recordType == null || recordType.isEmpty() ? "通用" : recordType) + "\n\n"
                + "请给出：\n1. 缺陷原因分析\n2. 具体修改建议\n3. 修改后的示范文本";
    }

    static String buildFallbackResponse(String ruleName, String remark) {
        return "<think>本地LLM不可用，使用规则建议</think>\n"
                + "## 质控缺陷：" + ruleName + "\n\n"
                + "**问题描述**：" + remark + "\n\n"
                + "**修改建议**：请根据上述问题描述，补充或修正相关内容。\n\n"
                + "> 注：当前为本地规则建议，配置LLM API后可获得AI智能建议。";
    }

    static String strOr(Object o, String def) {
        String s = o == null ? null : String.valueOf(o);
        return (s == null || s.isEmpty()) ? def : s;
    }
}
