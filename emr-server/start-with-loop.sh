#!/bin/bash
# 以 Loop 集成环境启动 EMR 后端（质控接口 3073）。
# 2026-12-13 起质控走本机 Loop 桌面应用 daemon 的内部 exec 通道（与 1129 演示机同款）：
#   发现   ~/.loop/run/daemon.json（baseURL；Loop 应用重启换端口自动跟随）
#   鉴权   ~/.loop/run/exec-credential-*/token（agent JWT，Bearer，按 agent_id 过滤，
#          401/403 自动拉黑换候选重试）——无需任何手动登录或令牌配置
#   前提   本机 Loop 桌面应用（https://loop.pingcap.cn）已登录且在运行，
#          质控 worker Agent 会话跑在本机（详见 ../EMR-SETUP-README.md 第二节）
# 可选环境变量（默认值即演示配置）：LOOP_QC_PLAN_ID / LOOP_QC_PLAN_VERSION_ID /
#   LOOP_QC_CHANNEL_ID / LOOP_QC_WORKER / LOOP_QC_EXEC_SERVER / LOOP_QC_EXEC_AGENT /
#   LOOP_QC_TIMEOUT_MS / AIGC_LLM_*。旧变量（LOOP_CONFIG_DIR / LOOP_ACTIONS_URL /
#   LOOP_TOKEN / LOOP_RUNTIME_* / LOOP_RUNNER_*）均已退役，不再读取。
set -e
cd "$(dirname "$0")"
# .env 可选（gitignored）：不存在时用引擎内置默认值
if [ -f ../.env ]; then
  set -a
  . ../.env
  set +a
fi
exec mvn -q spring-boot:run