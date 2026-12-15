import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

# ============ 应用连接配置（.env） ============
BASE = os.environ["LOOP_RUNTIME_BASE_URL"].rstrip("/")
TOKEN = os.environ["LOOP_RUNNER_TOKEN"]
RUNNER = os.environ.get("LOOP_RUNNER_ID", "echo-runner")
WORKSPACE_ID = os.environ["LOOP_WORKSPACE_ID"]
RUNTIME = "/api/v1/workspaces/" + urllib.parse.quote(WORKSPACE_ID, safe="") + "/app-runtime"

# ============ 质控配置（与 qc-proxy/loop-qc.js 一致） ============
QC_PLAN_ID = os.environ.get("LOOP_QC_PLAN_ID", "pln_gnu1quisjrvezz")
QC_PLAN_VERSION_ID = os.environ.get("LOOP_QC_PLAN_VERSION_ID", "plv_2fj00062fwg9bf")
QC_CHANNEL_ID = os.environ.get("LOOP_QC_CHANNEL_ID", "chn_phhts3g2287y8u")
QC_WORKER = os.environ.get("LOOP_QC_WORKER", "agt_sep874xlbyzaw8")
QC_TIMEOUT = int(os.environ.get("LOOP_QC_TIMEOUT_MS", "300000")) / 1000.0
LOOP_RUN_DIR = os.path.join(os.path.expanduser("~"), ".loop", "run")
WORK_DIR = os.path.join(__import__("tempfile").gettempdir(), "loop-qc")

REPLY_MAX = 16000

_bad_token_files = {}
_last_token_file = None


def log(msg):
    sys.stdout.write(time.strftime("[%Y-%m-%d %H:%M:%S] ") + msg + "\n")
    sys.stdout.flush()


def post(path, body, token=TOKEN, timeout=30):
    data = json.dumps(body).encode()
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        return json.loads(raw or b"{}")


def delivery(env, action, body):
    token = env.get("deliveryToken") or TOKEN
    path = f"{RUNTIME}/deliveries/{env['deliveryId']}/{action}"
    return post(path, body, token)


def reply_text(env, content):
    if len(content) > REPLY_MAX:
        content = content[:REPLY_MAX] + "\n...[结果过长已截断]"
    delivery(env, "reply", {
        "attemptId": env["attemptId"],
        "content": content,
        "idempotencyKey": env["deliveryId"] + ":reply",
    })


# ============ Loop exec 桥接（移植自 qc-proxy/loop-qc.js） ============

def _token_candidates():
    files = []
    try:
        entries = [n for n in os.listdir(LOOP_RUN_DIR) if n.startswith("exec-credential-")]
        stats = []
        for name in entries:
            f = os.path.join(LOOP_RUN_DIR, name, "token")
            try:
                stats.append((os.stat(f).st_mtime, f))
            except OSError:
                pass
        stats.sort(reverse=True)
        files = [f for _, f in stats]
    except OSError:
        pass
    return [f for f in files if not _bad_token_files.get(f)]


def _exec_token():
    global _last_token_file
    for f in _token_candidates():
        try:
            token = open(f).read().strip()
            if token:
                _last_token_file = f
                return token
        except OSError:
            pass
    _last_token_file = None
    return ""


def _exec_base_url():
    try:
        daemon = json.load(open(os.path.join(LOOP_RUN_DIR, "daemon.json")))
        return daemon["baseURL"].rstrip("/") + "/api/internal/exec/servers/chn_3HTXbd2za5cK/agents/agt_sep874xlbyzaw8"
    except Exception:
        return ""


def exec_api(domain, action, payload, timeout=15):
    for attempt in range(5):
        req = urllib.request.Request(
            _exec_base_url() + "/" + domain + "/" + action,
            data=json.dumps(payload).encode(),
            headers={"Authorization": "Bearer " + _exec_token(), "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as e:
            if e.code in (401, 403) and attempt < 4:
                if _last_token_file:
                    _bad_token_files[_last_token_file] = True
                if not _token_candidates():
                    _bad_token_files.clear()
                time.sleep(0.5)
                continue
            raise
    raise RuntimeError("exec API 全部 token 候选被拒")


def poll_run(run_id, deadline):
    while True:
        data = exec_api("workflow", "run", {"action": "list", "planId": QC_PLAN_ID, "limit": 20})
        items = (data.get("data") or {}).get("items") or []
        run = next((r for r in items if r.get("id") == run_id), {})
        status = run.get("status")
        if status in ("succeeded", "failed", "canceled"):
            return run
        if time.time() > deadline:
            try:
                exec_api("workflow", "run", {"action": "cancel", "runId": run_id, "reason": "runner timeout"})
            except Exception:
                pass
            raise RuntimeError(f"工作流 {run_id} 超时（status={status}）")
        time.sleep(3)


def run_qc(payload):
    """载荷 → Loop 三阶段质控工作流 → 前端契约结果 dict。"""
    global _last_token_file
    if not _exec_base_url() or not _exec_token():
        raise RuntimeError("Loop exec API 不可用（无 daemon.json 或 token）")
    os.makedirs(WORK_DIR, exist_ok=True)
    qid = "qc-%d-%s" % (int(time.time() * 1000), os.urandom(4).hex())
    request_file = os.path.join(WORK_DIR, qid + ".request.json")
    with open(request_file, "w") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    log(f"[QC] 启动工作流，载荷={request_file}")
    data = exec_api("workflow", "run", {
        "action": "start",
        "planId": QC_PLAN_ID,
        "planVersionId": QC_PLAN_VERSION_ID,
        "input": {
            "channel_scope": {"kind": "channel", "scopeId": QC_CHANNEL_ID},
            "worker": QC_WORKER,
            "emr_request": request_file,
        },
    })
    run_id = (data.get("data") or {}).get("runId")
    if not run_id:
        raise RuntimeError("workflow run start 未返回 runId")
    log(f"[QC] Run 已启动 runId={run_id}")
    run = poll_run(run_id, time.time() + QC_TIMEOUT)
    if run.get("status") != "succeeded":
        raise RuntimeError(f"工作流结束状态={run.get('status')}")
    result_file = request_file[:-len(".request.json")] + ".request.result.json"
    log(f"[QC] Run 完成，读取结果 {result_file}")
    with open(result_file) as f:
        parsed = json.load(f)
    try:
        os.unlink(result_file)
    except OSError:
        pass
    if isinstance(parsed, dict) and isinstance(parsed.get("body"), dict) and "progerssProblemList" in parsed["body"]:
        parsed = parsed["body"]
    return parsed


def extract_payload(text):
    """去掉 mention 标记后提取 JSON 载荷；不是载荷返回 None。"""
    text = re.sub(r"\[[^\]]*\]\(/mentions/[^)]*\)", "", text).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        obj = json.loads(text[start:end + 1])
    except ValueError:
        return None
    if isinstance(obj, dict) and "progressNoteList" in obj:
        return obj
    return None


def handle(env):
    text = env.get("payload", {}).get("message", {}).get("text", "")
    payload = extract_payload(text)
    if payload is None:
        log(f"收到消息（echo 模式）：{text[:80]!r}")
        try:
            reply_text(env, "Echo: " + text)
            delivery(env, "ack", {"attemptId": env["attemptId"], "result": {"status": "ok"}})
            log(f"echo 回复成功 deliveryId={env['deliveryId']}")
        except Exception as e:
            log(f"echo 回复失败 deliveryId={env['deliveryId']}: {e}")
        return
    log(f"收到质控载荷 deliveryId={env['deliveryId']}（patient={payload.get('patientName')}，文书 {len(payload.get('progressNoteList') or [])} 份）")
    try:
        result = run_qc(payload)
        problems = sum(len(g.get("problemList") or []) for g in result.get("progerssProblemList") or [])
        reply_text(env, "✅ 质控完成，共检出 %d 项问题：\n%s" % (problems, json.dumps(result, ensure_ascii=False)))
        delivery(env, "ack", {"attemptId": env["attemptId"], "result": {"status": "ok", "problems": problems}})
        log(f"质控完成并回复 deliveryId={env['deliveryId']}，检出 {problems} 项")
    except Exception as e:
        log(f"质控失败 deliveryId={env['deliveryId']}: {e}")
        try:
            reply_text(env, "❌ 质控失败：%s" % e)
            delivery(env, "ack", {"attemptId": env["attemptId"], "result": {"status": "error", "message": str(e)}})
        except Exception as e2:
            log(f"失败回执也失败：{e2}")


def connect():
    query = urllib.parse.urlencode({
        "runnerId": RUNNER,
        "runnerVersion": "emr-qc-runner/1.0.0",
        "leaseSeconds": "2",
    })
    req = urllib.request.Request(
        BASE + RUNTIME + "/stream?" + query,
        headers={"Authorization": "Bearer " + TOKEN},
    )
    return urllib.request.urlopen(req, timeout=65)


def main():
    log(f"runner 启动 base={BASE} workspace={WORKSPACE_ID} runnerId={RUNNER}（模式：echo + EMR 质控）")
    backoff = 1
    while True:
        try:
            log("正在连接 stream ...")
            resp = connect()
            log("stream 已连接，等待推送 ...")
            backoff = 1
            for line in resp:
                if not line.strip():
                    continue
                event = json.loads(line)
                etype = event.get("type")
                if etype == "session":
                    pass  # 心跳，不刷屏；异常时会以 error/delivery 体现
                elif etype == "delivery":
                    try:
                        handle(event["envelope"])
                    except Exception as e:
                        log(f"处理 delivery 异常：{e}")
                elif etype == "error":
                    raise RuntimeError(event.get("error", {}).get("message"))
            log("stream 被服务端正常关闭")
        except Exception as e:
            log(f"连接异常：{e}")
        log(f"{backoff}s 后重连 ...")
        time.sleep(backoff)
        backoff = min(backoff * 2, 30)


if __name__ == "__main__":
    main()
