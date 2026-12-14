package com.hm.emr.qc;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Loop 质控引擎（EMR 后端嵌入核心类）。
 *
 * 职责：EMR 质控载荷 → Loop 工作流启动（v5 纯消息派发：含三阶段指令的消息派发到
 * 质控频道并 mention 质控 Agent）→ 等待质控 Agent 写出的结果文件 → 返回前端契约结果。
 *
 * 2026-12-10 起走本机 Loop 桌面 daemon 内部 exec 通道（与 1129 演示机同款，
 * 替代同日早间的 .loop-emr 独立 daemon local-http-api 路线——该路线 Agent 绑定
 * 无法完成，已弃用）：
 *   - 发现：~/.loop/run/daemon.json → baseURL（Loop 桌面应用重启换端口自动跟随）
 *   - 鉴权：~/.loop/run/exec-credential-* 目录下的 token 文件（agent JWT，Bearer），按
 *     agent_id=QC_WORKER 过滤（多 agent 并存防错拿），401/403 自动拉黑换候选重试
 *   - 执行：POST {baseURL}/api/internal/exec/servers/{server}/agents/{agent}/{domain}/{action}
 *     HTTP 200 响应为 {"data":{...}} 信封（runId/items 均在 data 内）
 *
 * 供 QcController 复用；AigcController 复用 httpPost（LLM 通道，Bearer 鉴权）。
 *
 * 失败语义（李振环定：不做本地规则回退）：daemon 未运行/凭证缺失/派发失败或
 * 结果等待超时均显式抛出 → 前端收到 502。
 *
 * 环境变量（均可选，默认值即当前演示配置）：
 *   LOOP_QC_PLAN_ID           工作流计划（默认 pln_gnu1quisjrvezz）
 *   LOOP_QC_PLAN_VERSION_ID   计划版本（默认 plv_2vm4sd3js83g1s，2026-12-10 发布，v5 纯消息派发）
 *   LOOP_QC_CHANNEL_ID        执行频道（默认 chn_phhts3g2287y8u）
 *   LOOP_QC_WORKER            质控 worker Agent（默认 agt_sep874xlbyzaw8）
 *   LOOP_QC_TIMEOUT_MS        结果文件等待超时（默认 300000；run 派发确认另用 30s）
 *   LOOP_QC_EXEC_SERVER       exec API server 段（默认 chn_3HTXbd2za5cK）
 *   LOOP_QC_EXEC_AGENT        exec API agent 段（默认 agt_sep874xlbyzaw8；换机器部署
 *                             且质控 Agent 不同时，与 LOOP_QC_WORKER 一起改）
 *
 * 部署约束：exec 通道走本机 Loop 桌面应用 daemon（~/.loop/run），需与 Loop 桌面
 * 应用及质控 worker Agent 会话同机。本地文件路径协议不变（载荷目录
 * java.io.tmpdir/loop-qc）。
 */
public class LoopQcEngine {

    static final String QC_PLAN_ID = envOr("LOOP_QC_PLAN_ID", "pln_gnu1quisjrvezz");
    static final String QC_PLAN_VERSION_ID = envOr("LOOP_QC_PLAN_VERSION_ID", "plv_2vm4sd3js83g1s");
    static final String QC_CHANNEL_ID = envOr("LOOP_QC_CHANNEL_ID", "chn_phhts3g2287y8u");
    static final String QC_WORKER = envOr("LOOP_QC_WORKER", "agt_sep874xlbyzaw8");
    static final String QC_EXEC_SERVER = envOr("LOOP_QC_EXEC_SERVER", "chn_3HTXbd2za5cK");
    static final String QC_EXEC_AGENT = envOr("LOOP_QC_EXEC_AGENT", "agt_sep874xlbyzaw8");
    static final long QC_TIMEOUT_MS = Long.parseLong(envOr("LOOP_QC_TIMEOUT_MS", "300000"));
    static final File LOOP_RUN_DIR = new File(System.getProperty("user.home"), ".loop/run");
    static final File WORK_DIR = new File(System.getProperty("java.io.tmpdir"), "loop-qc");
    static final Map<String, Boolean> BAD_TOKEN_FILES = new HashMap<String, Boolean>();

    private LoopQcEngine() {
    }

    // ---------------- 对外入口 ----------------

    /**
     * 执行质控：载荷 → 三阶段工作流 → 前端契约结果
     * （{progerssProblemList, messageList, patientInfo}）。
     *
     * @throws Exception 工作流失败/超时/exec API 不可用（调用方应显式暴露，勿静默回退）
     */
    public static Map<String, Object> runQc(Map<?, ?> emrPayload) throws Exception {
        if (execBaseURL().isEmpty() || execToken().isEmpty()) {
            throw new IllegalStateException("Loop exec API 不可用（读不到 daemon.json 或 token）");
        }
        synchronized (WORK_DIR) {
            WORK_DIR.mkdirs();
        }
        final String qid = "qc-" + System.currentTimeMillis() + "-"
                + String.format("%08x", new java.security.SecureRandom().nextInt());
        final File requestFile = new File(WORK_DIR, qid + ".request.json");
        writeFile(requestFile, Json.write(emrPayload));
        log("[QC] 启动工作流，载荷=" + requestFile.getAbsolutePath());

        Map<String, Object> channelScope = new LinkedHashMap<String, Object>();
        channelScope.put("kind", "channel");
        channelScope.put("scopeId", QC_CHANNEL_ID);
        Map<String, Object> input = new LinkedHashMap<String, Object>();
        input.put("channel_scope", channelScope);
        input.put("worker", QC_WORKER);
        input.put("emr_request", requestFile.getAbsolutePath());
        Map<String, Object> startBody = new LinkedHashMap<String, Object>();
        startBody.put("action", "start");
        startBody.put("planId", QC_PLAN_ID);
        startBody.put("planVersionId", QC_PLAN_VERSION_ID);
        startBody.put("input", input);

        Map<String, Object> resp = execApi("workflow", "run", startBody);
        Object dataObj = resp.get("data");
        String runId = dataObj instanceof Map<?, ?> ? str(((Map<?, ?>) dataObj).get("runId")) : "";
        if (runId.isEmpty()) throw new IllegalStateException("workflow run start 未返回 runId");
        log("[QC] Run 已启动 runId=" + runId);

        // v5 纯消息派发（completion:sent）：run 只负责把含三阶段指令的消息派发到质控频道；
        // 实际质控由被唤醒的质控 Agent 执行并写结果文件，引擎在此等待结果文件出现。
        Map<?, ?> run = pollRun(runId, System.currentTimeMillis() + 30000);
        if (!"succeeded".equals(str(run.get("status")))) {
            throw new IllegalStateException("质控派发失败（run 状态=" + str(run.get("status")) + "）");
        }
        final File resultFile = new File(
                requestFile.getAbsolutePath().replaceAll("\\.request\\.json$", ".request.result.json"));
        log("[QC] 派发完成，等待结果文件 " + resultFile.getAbsolutePath());
        Object parsed = waitForResult(resultFile, System.currentTimeMillis() + QC_TIMEOUT_MS);
        resultFile.delete(); // 结果文件读后即删
        if (parsed instanceof Map<?, ?>) {
            Object body = ((Map<?, ?>) parsed).get("body");
            if (body instanceof Map<?, ?> && ((Map<?, ?>) body).get("progerssProblemList") != null) {
                return (Map<String, Object>) body;
            }
            return (Map<String, Object>) parsed;
        }
        throw new IllegalStateException("结果文件格式异常");
    }

    /** 剥离 @mention 标记后提取 JSON；含 progressNoteList 才视为质控载荷。 */
    public static Map<?, ?> extractPayload(String text) {
        if (text == null) return null;
        String clean = text.replaceAll("\\[[^\\]]*\\]\\(/mentions/[^)]*\\)", "").trim();
        int start = clean.indexOf('{'), end = clean.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        try {
            Object obj = Json.parse(clean.substring(start, end + 1));
            if (obj instanceof Map<?, ?> && ((Map<?, ?>) obj).get("progressNoteList") != null) {
                return (Map<?, ?>) obj;
            }
        } catch (Exception ignore) {
        }
        return null;
    }

    /** 统计结果中的问题总数。 */
    public static int countProblems(Map<String, Object> result) {
        int n = 0;
        Object groups = result.get("progerssProblemList");
        if (groups instanceof List) {
            for (Object g : (List<?>) groups) {
                if (g instanceof Map<?, ?> && ((Map<?, ?>) g).get("problemList") instanceof List) {
                    n += ((List<?>) ((Map<?, ?>) g).get("problemList")).size();
                }
            }
        }
        return n;
    }

    // ---------------- exec API：动态发现 + token 轮换自愈 ----------------

    /** exec API 基址：始终以 daemon.json 当前值为准（Loop 应用重启会换端口）。 */
    static String execBaseURL() {
        try {
            Map<?, ?> daemon = (Map<?, ?>) Json.parse(readFile(new File(LOOP_RUN_DIR, "daemon.json")));
            String base = trimSlash(str(daemon.get("baseURL")));
            return base + "/api/internal/exec/servers/" + QC_EXEC_SERVER + "/agents/" + QC_EXEC_AGENT;
        } catch (Exception e) {
            return "";
        }
    }

    /** token 候选：exec-credential-N 目录下的 token，按 mtime 倒序，过滤刚被 401/403 拉黑的。
     * 2026-10-27：只保留 JWT agent_id 等于 QC_WORKER 的凭证——本机多 agent 并存时
     * （如 mac-ds-flash）按 mtime 取最新会拿到别人的 token，exec API 报 403 agent id mismatch。 */
    static synchronized List<File> tokenCandidates() {
        List<File> files = new ArrayList<File>();
        File[] dirs = LOOP_RUN_DIR.listFiles();
        if (dirs != null) {
            for (File d : dirs) {
                if (d.getName().startsWith("exec-credential-")) {
                    File t = new File(d, "token");
                    if (t.isFile() && QC_WORKER.equals(tokenAgentId(t))) files.add(t);
                }
            }
        }
        Collections.sort(files, new java.util.Comparator<File>() {
            public int compare(File a, File b) {
                return Long.compare(b.lastModified(), a.lastModified());
            }
        });
        List<File> out = new ArrayList<File>();
        for (File f : files) {
            if (!Boolean.TRUE.equals(BAD_TOKEN_FILES.get(f.getAbsolutePath()))) out.add(f);
        }
        return out;
    }

    /** 解码 token（JWT）payload 的 agent_id；格式异常返回空串（视为不可用候选）。 */
    static String tokenAgentId(File tokenFile) {
        try {
            String[] parts = readFile(tokenFile).trim().split("\\.");
            if (parts.length < 2) return "";
            byte[] payload = java.util.Base64.getUrlDecoder().decode(parts[1]);
            Object parsed = Json.parse(new String(payload, StandardCharsets.UTF_8));
            return parsed instanceof Map<?, ?> ? str(((Map<?, ?>) parsed).get("agent_id")) : "";
        } catch (Exception e) {
            return "";
        }
    }

    static synchronized String execToken() {
        for (File f : tokenCandidates()) {
            try {
                String token = readFile(f).trim();
                if (!token.isEmpty()) return token;
            } catch (Exception ignore) {
            }
        }
        return "";
    }

    /** 执行 exec API 调用；401/403 时拉黑当前 token 文件并换下一个候选重试（≤5 次）。 */
    static Map<String, Object> execApi(String domain, String action, Map<String, Object> payload)
            throws Exception {
        String base = execBaseURL();
        if (base.isEmpty()) throw new IllegalStateException("Loop exec API 不可用（读不到 daemon.json）");
        for (int attempt = 0; attempt < 5; attempt++) {
            List<File> cands = tokenCandidates();
            final File used = cands.isEmpty() ? null : cands.get(0);
            String token = used == null ? "" : readFile(used).trim();
            int[] code = new int[1];
            String body = httpPost(base + "/" + domain + "/" + action, token,
                    Json.write(payload), 15000, code);
            if (code[0] >= 200 && code[0] < 300) {
                return (Map<String, Object>) Json.parse(body);
            }
            if ((code[0] == 401 || code[0] == 403) && attempt < 4) {
                log("[QC] exec API HTTP " + code[0] + "，换 token 重试");
                synchronized (LoopQcEngine.class) {
                    if (used != null) BAD_TOKEN_FILES.put(used.getAbsolutePath(), Boolean.TRUE);
                    if (tokenCandidates().isEmpty()) BAD_TOKEN_FILES.clear();
                }
                Thread.sleep(500);
                continue;
            }
            throw new IllegalStateException("exec API " + domain + "/" + action
                    + " HTTP " + code[0] + " " + body);
        }
        throw new IllegalStateException("exec API 全部 token 候选被拒");
    }

    /** 轮询 run 状态直至终态；超时自动 cancel。单次轮询失败（DNS 抖动/瞬时 5xx）不放弃，重试直至 deadline。 */
    static Map<?, ?> pollRun(String runId, long deadline) throws Exception {
        while (true) {
            Map<String, Object> resp;
            try {
                resp = execApi("workflow", "run", listBody());
            } catch (Exception e) {
                if (System.currentTimeMillis() > deadline) throw e;
                System.out.println("[QC] 轮询暂时失败（继续重试直至超时）: " + e.getMessage());
                Thread.sleep(5000);
                continue;
            }
            Object dataObj = resp.get("data");
            List<?> items = dataObj instanceof Map<?, ?>
                    ? (List<?>) ((Map<?, ?>) dataObj).get("items") : null;
            Map<?, ?> run = null;
            if (items != null) {
                for (Object it : items) {
                    if (it instanceof Map<?, ?> && runId.equals(str(((Map<?, ?>) it).get("id")))) {
                        run = (Map<?, ?>) it;
                        break;
                    }
                }
            }
            String status = run == null ? "" : str(run.get("status"));
            if ("succeeded".equals(status) || "failed".equals(status) || "canceled".equals(status)) {
                return run;
            }
            if (System.currentTimeMillis() > deadline) {
                try {
                    Map<String, Object> cancel = new LinkedHashMap<String, Object>();
                    cancel.put("action", "cancel");
                    cancel.put("runId", runId);
                    cancel.put("reason", "engine timeout");
                    execApi("workflow", "run", cancel);
                } catch (Exception ignore) {
                }
                throw new IllegalStateException("工作流 " + runId + " 超时（status=" + status + "）");
            }
            Thread.sleep(3000);
        }
    }

    /** 等待质控 Agent 写出的结果文件出现且完整可解析；超时抛显式异常（保持 502 语义，不做本地回退）。 */
    static Object waitForResult(File resultFile, long deadline) throws Exception {
        while (true) {
            if (resultFile.isFile()) {
                try {
                    return Json.parse(readFile(resultFile));
                } catch (Exception incomplete) {
                    // 半写文件：继续等待直至超时
                }
            }
            if (System.currentTimeMillis() > deadline) {
                throw new IllegalStateException("质控 Agent 未在超时内写出结果文件 "
                        + resultFile.getAbsolutePath());
            }
            Thread.sleep(2000);
        }
    }

    static Map<String, Object> listBody() {
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        m.put("action", "list");
        m.put("planId", QC_PLAN_ID);
        m.put("limit", 20);
        return m;
    }

    // ---------------- HTTP / 文件 / 杂项 ----------------

    /** 通用 POST，返回响应体字符串并通过 codeHolder 输出状态码。 */
    static String httpPost(String url, String token, String jsonBody, int timeoutMs, int[] codeHolder)
            throws Exception {
        HttpURLConnection conn = open(url, token);
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setConnectTimeout(10 * 1000);
        conn.setReadTimeout(timeoutMs);
        byte[] data = jsonBody.getBytes(StandardCharsets.UTF_8);
        OutputStream os = conn.getOutputStream();
        try {
            os.write(data);
        } finally {
            os.close();
        }
        int code = conn.getResponseCode();
        if (codeHolder != null) codeHolder[0] = code;
        String body;
        if (code / 100 == 2) {
            BufferedReader r = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
            r.close();
            body = sb.toString();
        } else {
            body = readError(conn);
        }
        conn.disconnect();
        return body;
    }

    static HttpURLConnection open(String url, String token) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestProperty("Authorization", "Bearer " + token);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("Accept", "application/x-ndjson, application/json");
        return conn;
    }

    static String readError(HttpURLConnection conn) {
        try {
            java.io.InputStream es = conn.getErrorStream();
            if (es == null) return "";
            BufferedReader r = new BufferedReader(new InputStreamReader(es, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
            r.close();
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    static String readFile(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[8192];
            int n;
            while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
            r.close();
            return sb.toString();
        } finally {
            in.close();
        }
    }

    static void writeFile(File f, String content) throws Exception {
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        } finally {
            out.close();
        }
    }

    static String envOr(String key, String def) {
        String v = System.getenv(key);
        return (v == null || v.trim().isEmpty()) ? def : v;
    }

    static String trimSlash(String s) {
        return s.endsWith("/") ? s.substring(0, s.length() - 1) : s;
    }

    static String str(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    public static synchronized void log(String msg) {
        System.out.println(new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss").format(new java.util.Date())
                + " " + msg);
    }

    // ---------------- minimal JSON（零依赖） ----------------

    /** 极简 JSON 解析/序列化：对象=Map、数组=List、字符串/数字/布尔/null 原生映射。 */
    public static final class Json {
        public static Object parse(String s) {
            P p = new P(s);
            Object v = p.value();
            p.ws();
            if (p.i < p.n) throw new IllegalArgumentException("trailing chars at " + p.i);
            return v;
        }

        public static String write(Object o) {
            StringBuilder sb = new StringBuilder();
            write(sb, o);
            return sb.toString();
        }

        static void write(StringBuilder sb, Object o) {
            if (o == null) { sb.append("null"); return; }
            if (o instanceof String) { sb.append(quote((String) o)); return; }
            if (o instanceof Boolean || o instanceof Number) { sb.append(String.valueOf(o)); return; }
            if (o instanceof Map) {
                sb.append('{');
                boolean first = true;
                for (Map.Entry<?, ?> e : ((Map<?, ?>) o).entrySet()) {
                    if (!first) sb.append(',');
                    first = false;
                    sb.append(quote(String.valueOf(e.getKey()))).append(':');
                    write(sb, e.getValue());
                }
                sb.append('}');
                return;
            }
            if (o instanceof List) {
                sb.append('[');
                boolean first = true;
                for (Object v : (List<?>) o) {
                    if (!first) sb.append(',');
                    first = false;
                    write(sb, v);
                }
                sb.append(']');
                return;
            }
            sb.append(quote(String.valueOf(o)));
        }

        static String quote(String s) {
            StringBuilder sb = new StringBuilder("\"");
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c == '"') sb.append("\\\"");
                else if (c == '\\') sb.append("\\\\");
                else if (c == '\n') sb.append("\\n");
                else if (c == '\r') sb.append("\\r");
                else if (c == '\t') sb.append("\\t");
                else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                else sb.append(c);
            }
            return sb.append('"').toString();
        }

        static final class P {
            final String s;
            final int n;
            int i;

            P(String s) { this.s = s; this.n = s.length(); }

            void ws() { while (i < n && Character.isWhitespace(s.charAt(i))) i++; }

            char peek() {
                if (i >= n) throw new IllegalArgumentException("unexpected end");
                return s.charAt(i);
            }

            Object value() {
                ws();
                char c = peek();
                if (c == '{') return obj();
                if (c == '[') return arr();
                if (c == '"') return str();
                return literal();
            }

            Map<String, Object> obj() {
                Map<String, Object> m = new LinkedHashMap<String, Object>();
                i++; // {
                ws();
                if (peek() == '}') { i++; return m; }
                while (true) {
                    ws();
                    String k = str();
                    ws();
                    if (peek() != ':') throw new IllegalArgumentException("expected : at " + i);
                    i++;
                    m.put(k, value());
                    ws();
                    char c = peek();
                    if (c == ',') { i++; continue; }
                    if (c == '}') { i++; return m; }
                    throw new IllegalArgumentException("expected , or } at " + i);
                }
            }

            List<Object> arr() {
                List<Object> l = new ArrayList<Object>();
                i++; // [
                ws();
                if (peek() == ']') { i++; return l; }
                while (true) {
                    l.add(value());
                    ws();
                    char c = peek();
                    if (c == ',') { i++; continue; }
                    if (c == ']') { i++; return l; }
                    throw new IllegalArgumentException("expected , or ] at " + i);
                }
            }

            String str() {
                i++; // "
                StringBuilder sb = new StringBuilder();
                while (true) {
                    char c = s.charAt(i++);
                    if (c == '"') return sb.toString();
                    if (c == '\\') {
                        char e = s.charAt(i++);
                        if (e == '"') sb.append('"');
                        else if (e == '\\') sb.append('\\');
                        else if (e == '/') sb.append('/');
                        else if (e == 'n') sb.append('\n');
                        else if (e == 't') sb.append('\t');
                        else if (e == 'r') sb.append('\r');
                        else if (e == 'b') sb.append('\b');
                        else if (e == 'f') sb.append('\f');
                        else if (e == 'u') {
                            sb.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                            i += 4;
                        } else throw new IllegalArgumentException("bad escape \\" + e);
                    } else {
                        sb.append(c);
                    }
                }
            }

            Object literal() {
                if (s.startsWith("null", i)) { i += 4; return null; }
                if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
                if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
                int start = i;
                while (i < n && "-+.eE0123456789".indexOf(s.charAt(i)) >= 0) i++;
                String num = s.substring(start, i);
                if (num.isEmpty()) throw new IllegalArgumentException("bad literal at " + start);
                return num.indexOf('.') >= 0 || num.indexOf('e') >= 0 || num.indexOf('E') >= 0
                        ? (Object) Double.valueOf(num) : (Object) Long.valueOf(num);
            }
        }
    }
}
