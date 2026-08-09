# hmEditor 本地电子病历系统 — 搭建说明

本文档记录了基于惠每 HmEditor 搭建本地电子病历系统的全部修改内容，包括病历持久化后端、质控代理服务和前端集成。

---

## 目录

- [系统架构](#系统架构)
- [服务清单](#服务清单)
- [一、病历持久化后端（emr-server）](#一病历持久化后端emr-server)
  - [技术栈](#技术栈)
  - [数据库](#数据库)
  - [API 接口](#api-接口)
  - [项目结构](#项目结构)
  - [启动方式](#启动方式)
- [二、质控代理服务（qc-proxy）](#二质控代理服务qc-proxy)
  - [工作原理](#工作原理)
  - [质控规则](#质控规则)
  - [API 接口](#api-接口-1)
  - [启动方式](#启动方式-1)
- [三、前端集成（emr-backend.js）](#三前端集成emr-backendjs)
  - [功能说明](#功能说明)
  - [界面变化](#界面变化)
  - [文件修改](#文件修改)
- [四、完整启动流程](#四完整启动流程)
- [五、数据库表结构](#五数据库表结构)
- [六、数据格式说明](#六数据格式说明)

---

## 系统架构

```
┌─────────────────────────────────────────────────────────┐
│                    浏览器 (localhost:3071)                 │
│                                                         │
│  ┌──────────────┐  ┌──────────────────────────────────┐ │
│  │  左侧文档树   │  │  hmEditor 编辑器 (CKEditor4)      │ │
│  │  + 已保存列表 │  │                                  │ │
│  │              │  │  ┌──────────────────────────┐    │ │
│  └──────┬───────┘  │  │ 工具栏按钮区域            │    │ │
│         │          │  │ 💾保存病历 | 已保存列表    │    │ │
│         │          │  │ 制作模板 | 销毁编辑器      │    │ │
│         │          │  └──────────────────────────┘    │ │
│         │          │                                  │ │
│         │          │  ┌──────────────────────────┐    │ │
│         │          │  │ 右下角浮动保存按钮 💾     │    │ │
│         │          │  └──────────────────────────┘    │ │
│         │          └──────────────────────────────────┘ │
│         │                       │                       │
└─────────┼───────────────────────┼───────────────────────┘
          │                       │
          ▼                       ▼
   ┌─────────────┐      ┌──────────────────┐
   │  EMR Server  │      │   QC Proxy       │
   │  (port 3073) │      │   (port 3072)    │
   │  Spring Boot │      │   Node.js/Express│
   │              │      │                  │
   │  病历CRUD     │      │  本地质控规则引擎  │
   │  JPA + MySQL │      │  替代云端AI质检    │
   └──────┬───────┘      └──────────────────┘
          │
          ▼
   ┌─────────────┐
   │  MySQL 8.0   │
   │  (port 3306) │
   │              │
   │  hm_emr DB   │
   │  emr_document│
   └─────────────┘
```

---

## 服务清单

| 服务 | 端口 | 技术栈 | 说明 |
|------|------|--------|------|
| hmEditor | 3071 | Node.js / Express | 惠每电子病历编辑器前端（原有） |
| QC Proxy | 3072 | Node.js / Express | 本地质控代理，替代惠每云端 AI 质控 API |
| EMR Server | 3073 | Java / Spring Boot 2.7.18 | 病历持久化后端，提供保存/读取/删除 API |
| MySQL | 3306 | MySQL 8.0 | 数据库，存储电子病历内容 |

---

## 一、病历持久化后端（emr-server）

### 技术栈

- **Java 8** + **Spring Boot 2.7.18**
- **Spring Data JPA**（ORM）
- **MySQL Connector/J 8.0.33**（JDBC 驱动）
- **Jackson**（JSON 序列化/反序列化）

### 数据库

- 数据库名：`hm_emr`
- 表名：`emr_document`（JPA 自动建表，`ddl-auto: update`）
- 连接信息：`jdbc:mysql://127.0.0.1:3306/hm_emr`
- 用户名：`root`，密码：`root@2024`

### API 接口

#### 1. 保存病历

```
POST /api/emr/save
Content-Type: application/json
```

**请求体（多文档格式）：**

```json
{
  "documents": [
    {
      "code": "DOC_001",
      "docTplName": "入院记录",
      "docContent": "<body>...原始模板HTML...</body>",
      "html": "<body>...当前编辑器HTML...</body>",
      "text": "...纯文本...",
      "data": [
        { "keyCode": "DE04.01.119.00", "keyValue": "腹痛3天" }
      ]
    }
  ],
  "serialNumber": "S001",
  "patientName": "张三"
}
```

**响应：**

```json
{
  "code": 200,
  "message": "保存成功",
  "documents": [
    {
      "docCode": "DOC_001",
      "docName": "入院记录",
      "updatedAt": "2026-08-09T12:00:00.000+08:00"
    }
  ]
}
```

#### 2. 读取病历

```
GET /api/emr/{docCode}
```

**响应（兼容 hmEditor `setDocContent()` 格式）：**

```json
{
  "code": 200,
  "body": [
    {
      "code": "DOC_001",
      "docTplName": "入院记录",
      "docContent": "<body>...当前编辑器HTML...</body>",
      "data": [
        { "keyCode": "DE04.01.119.00", "keyValue": "腹痛3天" }
      ],
      "updatedAt": "2026-08-09T12:00:00.000+08:00"
    }
  ]
}
```

> `docContent` 优先返回 `docHtml`（编辑器当前内容），若为空则回退到 `docContent`（原始模板）。

#### 3. 病历列表

```
GET /api/emr/list?serialNumber=S001
```

**响应：**

```json
{
  "code": 200,
  "body": [
    {
      "docCode": "DOC_001",
      "docName": "入院记录",
      "patientName": "张三",
      "serialNumber": "S001",
      "updatedAt": "2026-08-09T12:00:00.000+08:00",
      "createdAt": "2026-08-08T10:00:00.000+08:00"
    }
  ]
}
```

#### 4. 删除病历

```
DELETE /api/emr/{docCode}
```

#### 5. 健康检查

```
GET /api/emr/health
```

### 项目结构

```
emr-server/
├── pom.xml                          # Maven 配置（Spring Boot 2.7.18, Java 8）
└── src/main/
    ├── java/com/hm/emr/
    │   ├── EmrApplication.java       # Spring Boot 启动类
    │   ├── config/
    │   │   └── WebConfig.java        # CORS 配置（允许跨域）
    │   ├── controller/
    │   │   └── EmrController.java    # REST API 控制器
    │   ├── service/
    │   │   └── EmrService.java       # 业务逻辑（保存/读取/删除）
    │   ├── repository/
    │   │   └── EmrDocumentRepository.java  # JPA Repository
    │   ├── entity/
    │   │   └── EmrDocument.java      # JPA 实体类
    │   └── dto/
    │       ├── SaveDocRequest.java   # 保存请求 DTO（支持单/多文档）
    │       └── DocResponse.java      # 响应 DTO（兼容 setDocContent）
    └── resources/
        └── application.yml           # 配置文件（端口、数据库连接）
```

### 启动方式

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/emr-server
mvn spring-boot:run
```

或编译后运行 jar：

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/emr-server
mvn clean package -DskipTests
java -jar target/emr-server-1.0.0.jar
```

---

## 二、质控代理服务（qc-proxy）

### 工作原理

惠每 HmEditor 原本调用 `huimei.com` 云端 API 进行病历质控（QC）。本服务将 QC 请求拦截到本地，使用基于规则的引擎进行病历质量检查，无需云端 AI 令牌，也无需联网。

```
hmEditor 质控请求 → qc-proxy (localhost:3072) → 本地规则引擎 → 返回问题列表
```

### 质控规则

基于中国卫生行业标准 **WS363/WS364** 数据元代码（`DE##.##.###.##`）实现以下检查：

| 规则 | DE Code | 说明 |
|------|---------|------|
| 主诉缺失检查 | `DE04.01.119.00` | 主诉内容为空时触发警告 |
| 主诉格式检查 | `DE04.01.119.00` | 主诉应包含症状+持续时间 |
| 现病史缺失检查 | `DE02.10.071.00` | 现病史内容为空时触发警告 |
| 既往史缺失检查 | `DE02.10.099.00` | 既往史内容为空时触发警告 |
| 过敏史缺失检查 | `DE99.09.000.80` | 过敏史未填写时触发警告 |
| 体温异常检查 | `DE04.10.186.00` | 体温不在 35-42°C 范围 |
| 血压异常检查 | `DE04.10.174.00` | 收缩压/舒张压不在正常范围 |
| 初步诊断缺失 | `DE05.01.025.00` | 初步诊断未填写 |
| 医师签名缺失 | `DE02.01.039.00.178` | 医师签名栏为空 |

> 质控结果中的 `progerssProblemList`（注意：此拼写与 hmEditor 源码保持一致）中的 `emrAttributeCode` 与编辑器 DOM 中的 `data-hm-code` 属性匹配，实现精确定位高亮。

### API 接口

| 路径 | 方法 | 说明 |
|------|------|------|
| `/cdss/api/outer/wagon/emr/problems` | POST | 质控问题检测（核心接口） |
| `/aigc/recommend/cdss_stream_chat` | POST | AI 修正建议（LLM 轮询） |
| `/cdss/api/outer/mc/reminder/completed` | POST | 忽略警告（存根） |
| `/hm_static/jssdk/jssdk_cdss_4.0.js` | GET | CDSS SDK 脚本（存根） |
| `/aigc/recommend/cdss_agent_chat` | POST | Agent 对话（存根） |
| `/aigc/recommend/cdss_stream_chat_v2` | POST | SSE 流式（存根） |

### 启动方式

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/qc-proxy
npm install   # 首次运行
node server.js
```

### 配置说明

环境变量（可选）：

| 变量名 | 默认值 | 说明 |
|--------|--------|------|
| `QC_PROXY_PORT` | 3072 | 服务端口 |
| `ANTHROPIC_BASE_URL` | `https://apr.wirely.cn` | LLM API 地址 |
| `ANTHROPIC_API_KEY` | — | LLM API Key |
| `ANTHROPIC_MODEL` | `zhipu/glm-5.2` | LLM 模型名 |

---

## 三、前端集成（emr-backend.js）

### 功能说明

在 hmEditor Demo 页面中集成了以下功能：

1. **保存病历**：点击后将编辑器内容保存到 MySQL 数据库
2. **已保存列表**：左侧面板显示所有已保存的病历，可点击加载或删除
3. **自动检测已保存版本**：点击文档树节点时，若后端有已保存版本，弹窗询问是否加载
4. **浮动保存按钮**：页面右下角始终显示的快捷保存按钮

### 界面变化

#### 新增按钮

| 按钮位置 | 按钮文字 | 样式 | 功能 |
|----------|----------|------|------|
| 工具栏右侧区域 | 💾 保存病历 | 绿色背景，粗体 | 保存当前文档到数据库 |
| 工具栏右侧区域 | 已保存列表 | 绿色背景 | 展开/收起左侧已保存病历列表 |
| 页面右下角（浮动） | 💾 | 绿色圆形 56×56px | 快捷保存（始终可见） |

#### 左侧面板

新增「已保存病历」面板，位于左侧文档树底部，展示：
- 文档名称
- 最后更新时间
- 点击加载该文档
- 「删除」按钮移除已保存记录

#### 文档加载流程

```
点击文档树节点
    ↓
检查后端是否有已保存版本 (GET /api/emr/{docCode})
    ↓
    ├─ 有已保存版本 → 弹窗：「是否加载已保存的内容？」
    │   ├─ 确定 → 加载已保存内容
    │   └─ 取消 → 加载原始模板
    └─ 无已保存版本 → 直接加载原始模板
```

### 文件修改

| 文件 | 修改类型 | 说明 |
|------|----------|------|
| `hmEditor/demo/js/emr-backend.js` | **新增** | 前端集成脚本（保存/加载/删除/浮动按钮） |
| `hmEditor/demo/index.html` | **修改** | 添加 `<script src="./js/emr-backend.js?v=2"></script>` |

---

## 四、完整启动流程

### 前置条件

- Node.js >= 12
- Java 8 (JDK)
- Maven
- MySQL 8.0 运行在 `127.0.0.1:3306`

### 1. 创建数据库

```sql
CREATE DATABASE IF NOT EXISTS hm_emr DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

### 2. 启动 MySQL

确保 MySQL 在 `127.0.0.1:3306` 运行，用户 `root`，密码 `root@2024`。

### 3. 启动 EMR Server（端口 3073）

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/emr-server
mvn spring-boot:run
```

等待看到 `Started EmrApplication` 日志，确认端口 3073 监听。

### 4. 启动 QC Proxy（端口 3072）

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/qc-proxy
npm install   # 仅首次
node server.js
```

### 5. 启动 hmEditor（端口 3071）

```bash
cd /Users/zhenhuan.li/workspace/hm_editor/hmEditor
npm install   # 仅首次
node index.js
```

### 6. 访问

打开浏览器访问：**http://127.0.0.1:3071/hmEditor/demo/index.html**

- 从左侧文档树点击文档打开编辑
- 编辑内容后点击 **💾 保存病历** 或右下角浮动按钮保存
- 点击 **已保存列表** 查看/加载/删除已保存的病历
- 刷新页面后，点击同一文档会提示是否加载已保存版本

---

## 五、数据库表结构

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
| `created_at` | TIMESTAMP | — | 创建时间（自动） |
| `updated_at` | TIMESTAMP | — | 更新时间（自动） |

> 表由 JPA `ddl-auto: update` 自动创建，无需手动建表。

---

## 六、数据格式说明

### hmEditor SDK 接口与后端数据映射

| hmEditor SDK | 方向 | 后端 API | 说明 |
|--------------|------|----------|------|
| `getDocContent('')` → | 保存 | `POST /api/emr/save` | 返回 `[{code, html, text, data}]`，映射为 documents 数组 |
| → `setDocContent([{code, docTplName, docContent, data}])` | 加载 | `GET /api/emr/{docCode}` | 后端返回兼容格式，直接传入编辑器 |

### 数据元素 (Data Elements)

使用 WS363/WS364 国家卫生标准数据元代码：

```json
[
  { "keyCode": "DE04.01.119.00", "keyValue": "腹痛3天，加重1天" },
  { "keyCode": "DE02.10.071.00", "keyValue": "患者3天前无明显诱因出现腹痛..." },
  { "keyCode": "DE04.10.186.00", "keyValue": "36.8" }
]
```

常用 DE 代码：

| DE Code | 含义 |
|---------|------|
| `DE04.01.119.00` | 主诉 |
| `DE02.10.071.00` | 现病史 |
| `DE02.10.099.00` | 既往史 |
| `DE99.09.000.80` | 过敏史 |
| `DE04.10.186.00` | 体温 |
| `DE04.10.118.00` | 脉搏 |
| `DE04.10.081.00` | 呼吸频率 |
| `DE04.10.174.00` | 收缩压 |
| `DE04.10.176.00` | 舒张压 |
| `DE05.01.025.00` | 初步诊断 |
| `DE02.01.039.00.178` | 医师签名 |

---

## 文件清单

### 新增文件

| 路径 | 说明 |
|------|------|
| `emr-server/pom.xml` | Maven 项目配置 |
| `emr-server/src/main/resources/application.yml` | Spring Boot 配置 |
| `emr-server/src/main/java/com/hm/emr/EmrApplication.java` | 启动类 |
| `emr-server/src/main/java/com/hm/emr/config/WebConfig.java` | CORS 跨域配置 |
| `emr-server/src/main/java/com/hm/emr/entity/EmrDocument.java` | JPA 实体 |
| `emr-server/src/main/java/com/hm/emr/repository/EmrDocumentRepository.java` | JPA Repository |
| `emr-server/src/main/java/com/hm/emr/dto/SaveDocRequest.java` | 保存请求 DTO |
| `emr-server/src/main/java/com/hm/emr/dto/DocResponse.java` | 响应 DTO |
| `emr-server/src/main/java/com/hm/emr/service/EmrService.java` | 业务逻辑层 |
| `emr-server/src/main/java/com/hm/emr/controller/EmrController.java` | REST 控制器 |
| `qc-proxy/package.json` | QC 代理项目配置 |
| `qc-proxy/server.js` | QC 代理服务入口 |
| `qc-proxy/qc-rules.js` | 质控规则引擎 |
| `hmEditor/demo/js/emr-backend.js` | 前端集成脚本 |

### 修改文件

| 路径 | 修改内容 |
|------|----------|
| `hmEditor/demo/index.html` | 添加 `emr-backend.js` 脚本引用 |
