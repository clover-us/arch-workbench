# ArchWeft · 织构 (v0.21.0)

[![CI](https://github.com/clover-us/arch-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/clover-us/arch-workbench/actions/workflows/ci.yml)
[![Release](https://github.com/clover-us/arch-workbench/actions/workflows/release.yml/badge.svg)](https://github.com/clover-us/arch-workbench/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/clover-us/arch-workbench)](https://github.com/clover-us/arch-workbench/releases)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

> *Structure as warp, views as weft — local-first architecture woven into Git.*  
> **ArchWeft** keeps your system architecture in your repo as deterministic YAML (`.arch/`), so your team and your AI coding agents work from the same map.  
> 经纬成构，让系统架构与代码共生 —— 把系统架构变成仓库里的确定性 YAML，让人和 AI 编程代理共用同一张不会过期的地图。

**ArchWeft（织构）** 是一款面向开发者的 **Local-First、Model/View 物理隔离、Git 友好、AI 原生** 多层级系统架构与 ER 建模工作台（提供 **2.76 MB** 纯 Rust + Tauri 2.0 桌面安装包与 Web 端，内置本地 **MCP Server**）。

---

## 核心特性

### 1. Model / View 严格物理隔离（Git 友好）
- 架构语义（`.arch/model/*.yaml`：实体、表字段、关系、业务链路）与排版视图（`.arch/views/*.view.yaml`：坐标、折叠态、拐点）彻底物理分仓。
- 修改服务/字段属性只脏标 `model/*.yaml`；拖拽节点或调整拐点只脏标当前 `views/*.view.yaml`；画布平移与缩放永不写盘。
- 确定性 YAML 序列化（UTF-8 LF、2 空格缩进、键 ASCII 升序、坐标取整、默认值省略），满足幂等律 `serialize(parse(serialize(x))) === serialize(x)`。

### 2. 全屏纯净自研 SVG 画布 + 稀疏可见性网格 A* 混合路由
- **零第三方画布/布局框架：** 纯自研 SVG 引擎，默认可视画布 ≥ 95% 视口；左侧提供 `44px` 常驻极窄图标导航栏（默认收起，点击或按 `[` 展开悬浮面板），内置可拖拽落点的**上下文语义组件库**（含 L3 服务内部 Handler / Domain / Worker / Repo 专属图标与色条）、**与架构实时同步的数据/时序视图树**（DB / Cache / Queue 待建模占位与按 Service/接口归组的时序图）、全模型实体池、业务链路、ADR 决策与**架构版本与快照管理**。
- **画布内 Git 可视化架构 Diff 与版本管理：** 支持对比 `HEAD`、`HEAD~1`、任意分支/标签/Commit 或本地快照，在画布实时叠加翠绿 `+ NEW` / 琥珀 `~ MOD` / 玫瑰红虚线 `- DEL` 残影与跨视图变更跳转；支持仅针对 `.arch/` 的隔离式 Git 版本保存（绝不夹带业务代码、绝不自动推送）与零破坏安全回退。
- **高效手工起草手感：** 画布**单击仅选中、双击展开右侧详情抽屉**（卡片下钻徽章支持单击直达子视图），卡片四边悬浮连接句柄（拖至节点直连，拖至空白速建下游节点）、`N` 快捷新建、`Tab` 派生下游、`F2` 原地重命名、`Cmd/Ctrl+D` 复制、`Shift+Drag` 框选与多选局部对齐/均分、`VisualGroup` 分组框自由拖拽/四角缩放/换色/改名，以及**工程风 / 高反差无损手绘草图风**一键切换。
- **实时避障混合路由与架构级自动布局：** 基于障碍膨胀框与端口 Stub 的稀疏正交可见性网格 A*（≤ 50 节点视图单条路由 < 1ms），支持拖拽折线段微调并持久化 `EdgeProjection.waypoints`；内置**经典架构分层（含 L3 组件 Handler/Domain/Worker/Repo 职责感知）+ 多业务域泳道隔离排版（彻底杜绝跨域拉扯与域框重叠，并支持语义归属自愈）+ 语义分层 + 紧致 BFS + 动态边密度通道 + 多轮双向直线吸附**多策略自动合理布局与人类可读的架构治理规则诊断（显示中文规则名与实体/所属域名称，定位高亮整条依赖环）。
- **业务域 / 视图实时同步与原地重命名：** L1 域分组框、L2/L3 边界顶部宿主胶囊与左侧视图树双向实时同步且支持双击/悬浮按钮直接原地重命名；L2 业务域多节点依赖同一外部桩时自动分线独立呈现各自协议；全应用组件库、画布卡片、视图树与小地图统一零撞色语义色盘。
- **清爽时序图与降维编排体验：** `Flow Lens` 链路切片（`←/→` 单步演进）+ 可视化步骤编排与**画布点击录制**；时序图模式采用单排顶栏（链路切换 + 步骤步进）与极简底栏，支持嵌套控制流片段（`PAR` / `FALLBACK` / `ALT` / `LOOP` / `REF`）自动分层零重叠、语义围栏内框体边距微调与消息右键一键设置 `FALLBACK / ALT / LOOP`；支持通道滤镜、同源多边折叠、`Cmd/Ctrl+K` 全局命令面板、`Shift+X` 隐藏路由透视层（Routing X-Ray）。

### 3. Local-First 无边框原生桌面端（Tauri 2.0 + 纯 Rust 文件引擎）
- **无边框沉浸窗口：** 移除系统原生白色标题栏，主页顶栏、工作台胶囊与 Zen 模式无缝融入拖拽、双击最大化/还原及关闭前自动落盘；内置多分辨率居中对齐应用图标。
- 原生目录选择器直接打开任意代码仓库 `.arch/`（空目录自动一键初始化骨架）；Rust 侧实现 `notify` 150ms 防抖双向热重载 + **SHA-256 自写回声消除** + `tmp -> sync_all -> rename` 原子写盘 + **多文件保存失败逆序回滚**（回滚失败会显式列出需人工检查的路径）+ Git 分支与 `HEAD` 行级 Diff。
- **项目主页导航与实时更新进度：** 支持本地仓库与多沙盒项目管理、置顶、归档、模板新建、独立资产导入弹窗、明暗双套孪生图标与 6 分区设置中心；支持 Rust 侧实时采集并推送新版本下载字节、百分比、下载速率与 SHA-256 校验阶段状态（设置页进度卡片 + 主页顶栏轻量进度胶囊）。

### 4. 真实工程资产摄取、候选模型 Staging 与持续漂移闭环
- **PostgreSQL DDL 双向同步：** 正向增量解析 `CREATE TABLE` / 外键 / 索引（复用已有表 `Entity.id` 与视图坐标），反向按外键拓扑排序导出标准 SQL。
- **Kubernetes / Docker Compose / Prisma Schema / Mermaid / OpenAPI 3.x / Protobuf / 多语言应用清单与源码级轻量发现：** 支持 `.prisma`（复用已有表 `Entity.id` 与视图坐标）、Mermaid 存量图一键迁移（`flowchart` / `erDiagram` / `sequenceDiagram`）、Node/Go/Java/Python 包清单静默降噪扫描、**后端源码轻量模式提取**（Spring Boot / NestJS / FastAPI / Flask / Gin / Echo / Express HTTP 路由、Kafka / RabbitMQ Topic 与 Redis Key 模式），以及 `--paths` / `--changed-only` 增量扫描与 Protobuf 字段级漂移检测。
- **候选模型与置信度审核层（`.arch/staging/candidates.yaml`）：** 自动推断结果携带置信度（`high` / `medium` / `low`）与证据来源，绝不直接写脏正式模型，经画布抽屉、CLI 或 MCP 审阅确认后再无损合入。
- **Schema v0.3 表达力：** 支持 Flow 步骤精确调用点 `memberId` / 循环与条件分支、Member 请求/响应契约字段、一等公民 ADR（`.arch/model/adrs.yaml`）与环境/部署叠加层（`.arch/model/overlays/<env>.yaml`）。
- **100+ 节点大图可读性：** 正交通道级边捆绑、一键 Domain 域级摘要折叠、以及按需唤出的迷你概览导航（`M`）。

### 5. 独立 `arch` CLI + 完整 MCP Server 控制中心（CI & AI 治理中枢）
- **单文件 `arch` CLI（`dist-cli/arch-cli.mjs` / `npx archweft-cli`）：** 零额外依赖，支持 **16 个子命令**（`init`、`workspaces`、`validate` + 规则门禁 / `--canvas-lint`、`rules`、`brief`、`layout` 含时序图生命线重排、`summary`、`diff`、`pr-report` 一站式 PR 门禁报告、`export`、`doc`、`impact`、`scan`、`drift`、`review` 与 `mcp`），内置 Sticky PR Comment 门禁模板 [arch-pr-gate.yml](docs/ci-examples/arch-pr-gate.yml)（桌面端诊断抽屉「PR 门禁」页签支持本地预览与一键写入）。
- **独立 MCP Server 控制中心（`dist-mcp/arch-mcp-server.mjs` / `npx archweft-mcp`）：**
  - 设置中心将「AI 协作」与「MCP Server」解耦：支持**离线内置 / GitHub Release（自动 SHA-256 校验）/ npm 远程包**三种自定义安装与卸载；支持**本地 stdio（多项目 Hub / 单仓库）+ 本机 `127.0.0.1` Streamable HTTP（Bearer Token）**双接入，内置 5 大 AI 客户端一键配置写入、默认建模深度档位（精简 / 完整 / 详细）与调用审计日志。
  - 暴露 **32 个工具**（7 大分类 / 15 工具集精细开关，含 `arch_init`、`arch_auto_layout` 架构/ER/时序重排、`arch_scan_repo(paths)` 增量扫描、`arch_list_projects`、`arch_list_views`、`arch_get_semantic_diff`、`arch_export_diagram`、`arch_delete_entity`/`arch_delete_relation`、`arch_heal_workspace`）、**5 个内置 MCP Prompts**（含从零深度建模剧本 `arch_bootstrap_architecture`）、`initialize.instructions` 与 **`arch://` 静态 + 动态资源**，支持全局三态默认权限（`只读` / `安全读写` / `完全访问`）与按项目细粒度可见性/权限覆写。
- **桌面端一键整仓扫描 + 一键重构闭环 + 全站中英双语：** 空白画布自动呈现 3 步快速引导；底部诊断抽屉透出「完整度」提示（支持一键拆分 L2 域视图、生成预优化生命线时序视图、生成专属数据视图）、「时序图可读性」诊断与「PR 门禁」预览；全站 UI / 检查器 / 时序图 / 命令面板 / Store 提示 100% 适配简体中文 / English 实时切换（内置 AST 零漏翻回归门禁）。

---

## 快速开始

### 安装桌面端（Windows）
直接前往 [GitHub Releases](https://github.com/clover-us/arch-workbench/releases) 下载：
- `ArchWeft_0.21.0_x64-setup.exe`（无边框深黑曜石极光现代安装程序，内置 `mcp/arch-mcp-server.mjs` 与 `cli/arch-cli.mjs`）
- `ArchWeft_0.21.0_x64_en-US.msi`（Windows Installer）
- `arch-cli.mjs` / `arch-mcp-server.mjs`（零依赖单文件 CLI 与 MCP Server）

### 一行命令体验 MCP & CLI（npm / npx）
```bash
# 1. 启动多项目 MCP Hub（配合桌面端「设置 → MCP Server → 权限管理」）
npx -y archweft-mcp --hub

# 2. 扫描任意代码仓库并执行 PR 架构门禁（支持 --paths / --changed-only 增量扫描）
npx -y archweft-cli init .
npx -y archweft-cli scan . --changed-only
npx -y archweft-cli pr-report . --base HEAD --canvas-lint --out ./arch-pr-report.md
```

### 本地开发与测试
```bash
npm install
npm run typecheck   # TypeScript 严格模式检查
npm run build:mcp   # 构建单文件 dist-mcp/arch-mcp-server.mjs
npm run build:cli   # 构建单文件 dist-cli/arch-cli.mjs
npm run build:npm   # 组装可发布的 dist-npm/archweft-mcp 与 archweft-cli
npm test            # 运行全量 Vitest 单元测试
npm run test:e2e    # 运行 Playwright 真实浏览器关键路径 UI E2E 回归套件（0 控制台错误/警告）
npm run dev         # 启动前端开发服务器 (http://localhost:5173)
```

### 构建桌面安装包与本地 MCP Server
```bash
npm run build:mcp                         # 生成单文件 dist-mcp/arch-mcp-server.mjs
npx @tauri-apps/cli@2 build               # 构建前端 + Rust Release + Windows 安装包
```

### 接入本地 MCP Server（Claude Code / Cursor / Antigravity）
```json
{
  "mcpServers": {
    "archweft": {
      "command": "node",
      "args": [
        "<path-to-archweft>/dist-mcp/arch-mcp-server.mjs",
        "--workspace",
        "<path-to-your-repo>"
      ]
    }
  }
}
```
> 如需严格只读模式，在 `args` 末尾追加 `"--readonly"`。

---

## 目录结构

```text
arch-workbench/
├── .arch/                   # 标准 v0.2 种子工作区（model/ 与 views/ 物理隔离）
├── src/
│   ├── core/                # 100% 纯 TypeScript 内核（零 React/Zustand/DOM/Node 依赖）
│   │   ├── schema/          # 强类型契约、常量、种子数据与项目模板
│   │   ├── engine/          # 校验器、确定性序列化、投影、A* 路由、自动布局、源码扫描、PR 门禁与漂移检测
│   │   ├── storage/         # VirtualFsAdapter 与 NativeFsAdapter
│   │   └── mcp/             # MCP JSON-RPC 2.0 协议、工具定义与 32 工具纯 TS 内核
│   ├── mcp/                 # Node.js stdio / Streamable HTTP 运行时宿主与多项目 Hub
│   ├── cli/                 # 零依赖独立 arch CLI（16 子命令、PR Gate 报告与 SVG/PNG 导出）
│   ├── store/               # Zustand 双轨状态管理与原子 PatchOp 指令总线
│   ├── components/          # 全屏 SVG 画布、左侧导航与组件库、项目主页、浮层检查器与底部抽屉
│   └── tests/               # 45 套自动化单元与集成/E2E 测试（含 AST 零漏翻门禁）
├── src-tauri/               # Tauri 2.0 纯 Rust 桌面宿主（notify + sha2 + rfd + NSIS/WiX 定制）
├── src-installer/           # 无边框现代 Windows 安装/卸载程序（白名单安全卸载）
└── docs/                    # 演进路线图与架构决策记录（ADR）
```
