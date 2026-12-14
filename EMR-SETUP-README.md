# hmEditor 本地电子病历系统 — 搭建说明

本文档记录基于惠每 HmEditor 搭建本地电子病历系统的全部内容：病历持久化后端、Loop 事中质控集成和前端集成。面向要在自己机器上跑起整套系统的同事。

> 2026-12-13 重要更新：质控链路改为 **emr-server 内嵌 Loop 质控引擎**，直连本机 Loop 桌面应用 daemon；原独立 Node 服务 qc-proxy（3072 端口）**已退役**，不再需要启动。

---

## 目录

- [系统架构](#系统架构)
- [服务清单](#服务清单)
- [一、病历持久化后端（emr-server）](#一病历持久化后端emr-server)
- [二、Loop 事中质控集成](#二loop-事中质控集成)
- [三、前端集成（emr-backend.js）](#三前端集成emr-backendjs)
- [四、本地完整启动流程](#四本地完整启动流程)
- [五、常见问题排查](#五常见问题排查)
- [六、数据库表结构](#六数据库表结构)
- [七、数据格式说明](#七数据格式说明)

---

## 系统架构

```
┌─────────────────────────────────────────────────────────────┐
│                 浏览器 (http://127.0.0.1:3071)                │
│                                                             │
│  左侧文档树 + 已保存列表 │ hmEditor 编辑器 (CKEditor4)        │
│  💾保存病历 / 质控按钮 / AI 修正建议                          │
└──────────────┬──────────────────────────┬───────────────────┘
               │ 病历 CRUD                 │ 质控 / AI 建议（aiServer=3073）
               ▼                          ▼
        ┌─────────────────────────────────────┐
        │      EMR Server (port 3073)          │
        │      Java 8 / Spring Boot 2.7.18     │
        │                                      │
        │  /api/emr/*        病历 CRUD (JPA)   │──── MySQL 8.0 (3306, hm_emr)
        │  /cdss/.../problems  质控入口        │
        │  /aigc/...           AI 修正建议     │──── LLM API (AIGC_LLM_*)
        │                                      │
        │  LoopQcEngine（质控引擎，内嵌）       │
        └──────────────┬───────────────────────┘
                       │ 本机 HTTP（exec 通道，端口动态发现）
                       ▼
        ┌─────────────────────────────────────┐
        │  Loop 桌面应用 daemon（~/.loop/run）  │
        │  daemon.json → baseURL               │
        │  exec-credential-* → agent JWT       │
        └──────────────┬───────────────────────┘
                       │ Loop 工作流（云端）
                       ▼
        ┌─────────────────────────────────────┐
        │  #emr-qc 频道 ← 派发含三阶段质控指令   │
        │  的消息并 @质控 Agent                 │
        │  质控 Agent（同机会话）执行三阶段 →    │
        │  写结果文件 → 引擎读文件返回前端       │
        └─────────────────────────────────────┘
```

**质控时序**：前端点质控 → `POST /cdss/api/outer/wagon/emr/problems`（3073）→ 引擎写载荷文件 → 启动 Loop 工作流 run（约 3-5s 完成派发，run 即 succeeded）→ 质控 Agent 在 #emr-qc 被唤醒执行三阶段质控（约 1-2 分钟）→ 写结果文件 → 引擎轮询读到结果 → HTTP 200 返回问题列表 → 编辑器标红定位。

---

## 服务清单

| 服务 | 端口 | 技术栈 | 说明 |
|------|------|--------|------|
| hmEditor | 3071 | Node.js / Express | 惠每电子病历编辑器前端 |
| EMR Server | 3073 | Java / Spring Boot | 病历 CRUD + 质控入口 + AI 建议（一体化） |
| MySQL | 3306 | MySQL 8.0 | 数据库 `hm_emr`，存电子病历内容 |
| Loop 桌面应用 | 动态 | Electron（官方安装包） | 质控链路依赖；daemon 端口写在 `~/.loop/run/daemon.json`，引擎自动跟随 |
| ~~qc-proxy~~ | ~~3072~~ | Node.js | **已退役**（2026-12-13），质控已并入 emr-server，无需启动 |

---

## 一、病历持久化后端（emr-server）

### 技术栈

- **Java 8** + **Spring Boot 2.7.18**
- **Spring Data JPA**（ORM）、**MySQL Connector/J 8.0.33**、**Jackson**

### 数据库

- 数据库 `hm_emr`，表 `emr_document`（JPA `ddl-auto: update` 自动建表）
- 连接 `jdbc:mysql://127.0.0.1:3306/hm_emr`，用户 `root`，密码 `root@2024`（见 `application.yml`）

### API 接口

| 路径 | 方法 | 控制器 | 说明 |
|------|------|--------|------|
| `/api/emr/save` | POST | EmrController | 保存病历（多文档格式） |
| `/api/emr/{docCode}` | GET/DELETE | EmrController | 读取 / 删除病历 |
| `/api/emr/list?serialNumber=S001` | GET | EmrController | 病历列表 |
| `/api/emr/health` | GET | EmrController | 健康检查 |
| `/cdss/api/outer/wagon/emr/problems` | POST | QcController | **质控问题检测（核心接口，走 Loop）** |
| `/cdss/api/outer/mc/reminder/completed` | POST | QcController | 忽略警告（存根） |
| `/aigc/recommend/cdss_stream_chat` | POST | AigcController | AI 修正建议（LLM） |
| `/aigc/recommend/cdss_agent_chat` | POST | AigcController | Agent 对话（存根） |
| `/aigc/recommend/cdss_stream_chat_v2` | POST | AigcController | SSE 流式（存根） |
| `/hm_static/jssdk/jssdk_cdss_4.0.js` | GET | AigcController | CDSS SDK 脚本（存根） |

### 项目结构

```
emr-server/
├── pom.xml
├── start-with-loop.sh               # 推荐启动脚本（加载 ../.env 后 mvn spring-boot:run）
└── src/main/
    ├── java/com/hm/emr/
    │   ├── EmrApplication.java
    │   ├── config/WebConfig.java     # CORS
    │   ├── controller/EmrController.java
    │   ├── service/EmrService.java
    │   ├── repository/EmrDocumentRepository.java
    │   ├── entity/EmrDocument.java
    │   ├── dto/{SaveDocRequest,DocResponse}.java
    │   └── qc/                       # ★ Loop 质控集成（2026-12 新增）
    │       ├── QcController.java     # 质控入口（/cdss/...）
    │       ├── LoopQcEngine.java     # 质控引擎（exec 通道 + 结果文件等待）
    │       └── AigcController.java   # AI 修正建议（LLM 通道）
    └── resources/application.yml     # 端口 3073、数据库连接
```

病历 CRUD 的请求/响应格式与之前一致（见 [七、数据格式说明](#七数据格式说明)）。

---

## 二、Loop 事中质控集成

### 工作原理

惠每 HmEditor 原本质控走 `huimei.com` 云端 API。现由 emr-server 内嵌的 `LoopQcEngine` 接管：质控载荷派发给 Loop 工作流，由 Loop 平台上的质控 Agent（多阶段 LLM 质控）执行，结果按前端契约返回。

引擎单次质控流程（`LoopQcEngine.runQc`）：

1. **可用性检查**：读本机 `~/.loop/run/daemon.json` 取 baseURL；在 `~/.loop/run/exec-credential-*/token` 里找 `agent_id` 等于质控 worker 的 JWT（按 mtime 取最新，多 Agent 并存不会拿错）。
2. **落盘载荷**：写 `${TMPDIR}/loop-qc/qc-<时间戳>-<随机>.request.json`。
3. **启动工作流**：`POST {baseURL}/api/internal/exec/servers/{server}/agents/{agent}/workflow/run`（action=start）。工作流为 **v5 纯消息派发**形态：只负责把含三阶段质控指令的消息发到质控频道并 @质控 Agent，run 即告完成（completion: sent）——这是平台升级后验证可靠的形态。
4. **派发确认**：轮询 run 状态（3s 一次，上限 30s），非 `succeeded` 即失败。
5. **等待结果**：轮询同名 `.request.result.json` 文件（2s 一次），由被唤醒的质控 Agent 写出；读到即删除，返回 `{body: {progerssProblemList, messageList, patientInfo}}`。

**失败语义（明确约定：不做本地规则回退）**——Loop 桌面未运行 / 凭证缺失 / 派发失败 / 结果超时，一律显式抛错，前端收到 **502**。

### 自愈机制

- Loop 桌面应用重启会换 daemon 端口：引擎每次调用都重读 `daemon.json`，自动跟随。
- exec 凭证轮换导致 401/403：自动拉黑当前 token 文件换下一候选重试（≤5 次）。
- run 轮询瞬时失败（网络抖动）：不放弃，重试至 deadline。

### 环境变量（均可选，默认值即当前演示配置）

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LOOP_QC_PLAN_ID` | `pln_gnu1quisjrvezz` | 工作流计划 |
| `LOOP_QC_PLAN_VERSION_ID` | `plv_2vm4sd3js83g1s` | 计划版本（v5 纯消息派发，2026-12-10 发布） |
| `LOOP_QC_CHANNEL_ID` | `chn_phhts3g2287y8u` | 质控执行频道（#emr-qc） |
| `LOOP_QC_WORKER` | `agt_sep874xlbyzaw8` | 质控 worker Agent（cc_1） |
| `LOOP_QC_EXEC_SERVER` | `chn_3HTXbd2za5cK` | exec API 的 server 段 |
| `LOOP_QC_EXEC_AGENT` | `agt_sep874xlbyzaw8` | exec API 的 agent 段（换 Agent 时与 WORKER 一起改） |
| `LOOP_QC_TIMEOUT_MS` | `300000` | 结果文件等待超时（ms）；当前 `.env` 设为 600000 |
| `AIGC_LLM_BASE_URL` | `https://apr.wirely.cn` | AI 修正建议的 LLM 地址 |
| `AIGC_LLM_API_KEY` | （空） | LLM API Key（用 AI 修正建议功能必填） |
| `AIGC_LLM_MODEL` | `zhipu/glm-5.2` | LLM 模型名 |

> 旧变量 `LOOP_CONFIG_DIR` / `LOOP_ACTIONS_URL` / `LOOP_TOKEN` / `LOOP_RUNTIME_*` / `LOOP_RUNNER_*` 均已退役，不再读取。

---

## 三、前端集成（emr-backend.js）

### 功能说明

1. **保存病历**：编辑器内容保存到 MySQL
2. **已保存列表**：左侧面板查看/加载/删除已保存病历
3. **自动检测已保存版本**：打开文档时若有已保存版本，弹窗询问是否加载
4. **浮动保存按钮**：页面右下角快捷保存
5. **质控按钮**：AI 质控提醒走 `aiServer`（= 3073 emr-server）

### 界面变化

| 位置 | 按钮/面板 | 功能 |
|------|-----------|------|
| 工具栏右侧 | 💾 保存病历 / 已保存列表 | 保存 / 展开已保存列表 |
| 页面右下角（浮动） | 💾 | 快捷保存 |
| 左侧文档树底部 | 已保存病历面板 | 点击加载、删除 |

### 文件修改

| 文件 | 修改类型 | 说明 |
|------|----------|------|
| `hmEditor/demo/js/emr-backend.js` | 新增 | 前端集成脚本 |
| `hmEditor/demo/index.html` | 修改 | 引入 emr-backend.js |
| `hmEditor/demo/js/tab-demo.js` | 修改 | `aiServer` 指向 `http://127.0.0.1:3073`（原 3072 qc-proxy，已退役） |

---

## 四、本地完整启动流程

### 前置条件

- Node.js >= 12、Java 8 (JDK)、Maven
- MySQL 8.0 运行在 `127.0.0.1:3306`
- **（仅质控功能需要）** 本机安装并登录 [Loop 桌面应用](https://loop.pingcap.cn/)（服务器选 `loop.pingcap.cn`），保持运行；质控 worker Agent 会话需跑在本机

> 不配 Loop 也能跑编辑器 + 保存/加载功能，仅质控按钮会返回 502。

### 1. 拉代码、建库

```bash
git clone <本仓库> && cd hm_editor
git checkout feature/loop-qc

mysql -uroot -p -e "CREATE DATABASE IF NOT EXISTS hm_emr DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

### 2. 启动 Loop 桌面应用（质控前置）

安装 Loop 桌面应用并登录 `loop.pingcap.cn`，确认本机存在 `~/.loop/run/daemon.json`。

默认配置指向共享演示环境的质控 Agent（cc_1），它只在演示机上运行。**同事要在自己机器跑通质控**，需要一个跑在本机 Loop 桌面里的质控 Agent（加入 #emr-qc 频道），并在 `.env` 中覆盖：

```bash
# 仓库根目录 .env（gitignored，可选）
LOOP_QC_WORKER="agt_xxxxxxxxxxxx"       # 你的质控 Agent ID
LOOP_QC_EXEC_AGENT="agt_xxxxxxxxxxxx"   # 同上
```

### 3. 启动 EMR Server（端口 3073）

```bash
cd emr-server
./start-with-loop.sh        # 加载 ../.env 后 mvn spring-boot:run
# 或直接：mvn spring-boot:run
```

看到 `Started EmrApplication` 且端口 3073 监听即就绪。

### 4. 启动 hmEditor 前端（端口 3071）

```bash
cd hmEditor
npm install   # 仅首次
node index.js
```

### 5. 访问与验证

浏览器打开 **http://127.0.0.1:3071/hmEditor/demo/index.html**

- 文档树点开文档 → 编辑 → 💾 保存 → 刷新后重开提示加载已保存版本 ✓
- 点质控按钮 → 确认 → 等待约 1-2 分钟 → 问题项标红（缺医师签名/记录时间/体重/指脉氧等为预期检出项）✓
- AI 修正建议需在 `.env` 配 `AIGC_LLM_API_KEY`

---

## 五、常见问题排查

| 现象 | 原因 | 处理 |
|------|------|------|
| 质控 502：`读不到 daemon.json` | Loop 桌面应用未运行/未登录 | 启动并登录 Loop 桌面应用，确认 `~/.loop/run/daemon.json` 存在 |
| 质控 502：`读不到 token` / 全部候选被拒 | 本机没有该 Agent 的 exec 凭证（Agent 会话不在本机跑） | 确认质控 Agent 会话在本机 Loop 桌面运行；核对 `LOOP_QC_WORKER` 与 Agent ID 一致 |
| 质控 502：`质控派发失败（run 状态=failed）` | 工作流派发失败（计划版本失效、频道/成员变更等） | 核对 `LOOP_QC_PLAN_ID`/`LOOP_QC_PLAN_VERSION_ID`；在 Loop Web 查看该 run 的失败原因 |
| 质控 502：`未在超时内写出结果文件` | 质控 Agent 未被唤醒或执行超时 | 到 #emr-qc 看 Agent 是否接单；必要时手动 @Agent 触发；或调大 `LOOP_QC_TIMEOUT_MS` |
| Loop 桌面重启后质控失效 | daemon 端口/凭证轮换 | 引擎会自动跟随；若仍失败，重启 emr-server |
| 保存失败 | MySQL 未启动/密码不符 | 检查 3306 与 `application.yml` |

---

## 六、数据库表结构

### `emr_document` 表

| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| `id` | BIGINT | PK, AUTO_INCREMENT | 主键 |
| `doc_code` | VARCHAR(200) | NOT NULL, UNIQUE | 文档编码（唯一标识） |
| `doc_name` | VARCHAR(200) | — | 文档名称 |
| `doc_content` | LONGTEXT | — | 原始模板 HTML |
| `doc_html` | LONGTEXT | — | 编辑器当前内容 HTML |
| `doc_text` | LONGTEXT | — | 纯文本内容 |
| `doc_data` | JSON | — | 结构化数据元素数组 |
| `serial_number` | VARCHAR(100) | — | 病历流水号 |
| `patient_name` | VARCHAR(100) | — | 患者姓名 |
| `created_at` / `updated_at` | TIMESTAMP | — | 自动维护 |

> 表由 JPA `ddl-auto: update` 自动创建，无需手动建表。

---

## 七、数据格式说明

### hmEditor SDK 接口与后端数据映射

| hmEditor SDK | 方向 | 后端 API | 说明 |
|--------------|------|----------|------|
| `getDocContent('')` → | 保存 | `POST /api/emr/save` | 返回 `[{code, html, text, data}]`，映射为 documents 数组 |
| → `setDocContent([{code, docTplName, docContent, data}])` | 加载 | `GET /api/emr/{docCode}` | 后端返回兼容格式，直接传入编辑器 |

### 质控结果契约

`POST /cdss/api/outer/wagon/emr/problems` 成功响应（由质控 Agent 结果文件转换）：

```json
{
  "progerssProblemList": [
    {
      "emrProgressNumber": "demo-pg-001",
      "problemList": [
        {
          "emrAttributeCode": "DE02.01.039.00.178",
          "problemDescription": "医师签名缺失",
          "problemType": 2
        }
      ]
    }
  ],
  "messageList": [],
  "patientInfo": {}
}
```

> `progerssProblemList` 拼写与 hmEditor 源码保持一致（历史遗留，勿改）。`emrAttributeCode` 与编辑器 DOM 的 `data-hm-code` 属性匹配，实现标红定位。

### 数据元素（WS363/WS364 卫生标准 DE 代码）

```json
[
  { "keyCode": "DE04.01.119.00", "keyValue": "腹痛3天，加重1天" },
  { "keyCode": "DE02.10.071.00", "keyValue": "患者3天前无明显诱因出现腹痛..." },
  { "keyCode": "DE04.10.186.00", "keyValue": "36.8" }
]
```

| DE Code | 含义 | DE Code | 含义 |
|---------|------|---------|------|
| `DE04.01.119.00` | 主诉 | `DE04.10.081.00` | 呼吸频率 |
| `DE02.10.071.00` | 现病史 | `DE04.10.174.00` | 收缩压 |
| `DE02.10.099.00` | 既往史 | `DE04.10.176.00` | 舒张压 |
| `DE99.09.000.80` | 过敏史 | `DE05.01.025.00` | 初步诊断 |
| `DE04.10.186.00` | 体温 | `DE02.01.039.00.178` | 医师签名 |
| `DE04.10.118.00` | 脉搏 | | |
