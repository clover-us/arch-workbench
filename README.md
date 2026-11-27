# Arch Workbench · 研构 (v0.7.0)

[![CI](https://github.com/clover-us/arch-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/clover-us/arch-workbench/actions/workflows/ci.yml)
[![Release](https://github.com/clover-us/arch-workbench/actions/workflows/release.yml/badge.svg)](https://github.com/clover-us/arch-workbench/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/clover-us/arch-workbench)](https://github.com/clover-us/arch-workbench/releases)

> *Structure first, clarity follows.*  
> 研思成构，让复杂系统清晰可见。

**Arch Workbench（研构）** 是一款面向开发者的 **Local-First、Model/View 物理隔离、Git 友好、AI 原生** 多层级系统架构与 ER 建模工作台（提供 **2.76 MB** 纯 Rust + Tauri 2.0 桌面安装包与 Web 端，内置本地 **MCP Server**）。

---

## 核心特性

### 1. Model / View 严格物理隔离（Git 友好）
- 架构语义（`.arch/model/*.yaml`：实体、表字段、关系、业务链路）与排版视图（`.arch/views/*.view.yaml`：坐标、折叠态、拐点）彻底物理分仓。
- 修改服务/字段属性只脏标 `model/*.yaml`；拖拽节点或调整拐点只脏标当前 `views/*.view.yaml`；画布平移与缩放永不写盘。
- 确定性 YAML 序列化（UTF-8 LF、2 空格缩进、键 ASCII 升序、坐标取整、默认值省略），满足幂等律 `serialize(parse(serialize(x))) === serialize(x)`。

### 2. 全屏纯净自研 SVG 画布 + 稀疏可见性网格 A* 混合路由
- **零第三方画布/布局框架：** 纯自研 SVG 引擎，默认可视画布 ≥ 95% 视口，无常驻侧栏。
- **实时避障混合路由：** 基于障碍膨胀框与端口 Stub 的稀疏正交可见性网格 A*（≤ 50 节点视图单条路由 < 1ms），支持拖拽折线段微调并持久化 `EdgeProjection.waypoints`，节点拖动期间实时重算关联边。
- **降维与键盘优先体验：** `Flow Lens` 链路切片（`←/→` 单步演进）、通道滤镜、同源多边折叠、`Tab` 极速派生下游节点、`Shift+Drag` 框选与轴向磁吸、`Cmd/Ctrl+G` 归组、`Cmd/Ctrl+K` 全局命令面板、`Shift+X` 隐藏路由透视层（Routing X-Ray）。

### 3. Local-First 原生桌面端（Tauri 2.0 + 纯 Rust 文件引擎）
- 原生目录选择器直接打开任意代码仓库 `.arch/`（空目录自动一键初始化骨架）。
- Rust 侧实现 `notify` 150ms 防抖双向热重载 + **SHA-256 自写回声消除** + `tmp -> sync_all -> rename` 原子写盘 + Git 分支与 `HEAD` 行级 Diff。
- **项目主页导航（Projects Hub）：** 支持本地仓库与多沙盒项目管理、置顶、归档、模板新建、独立资产导入弹窗、明暗双套孪生图标与 6 分区设置中心。

### 4. 真实工程资产连接与架构漂移检测（Drift Lint）
- **PostgreSQL DDL 双向同步：** 正向增量解析 `CREATE TABLE` / 外键 / 索引（复用已有表 `Entity.id` 与视图坐标），反向按外键拓扑排序导出标准 SQL。
- **Docker Compose / OpenAPI 3.x / Protobuf 导入：** 无损识别服务、中间件、依赖边与 API/RPC 端点。
- **架构漂移检测（Drift Lint）：** 对比真实工程配置与 `.arch/model/`，标出未登记组件、隐性依赖、陈旧节点与接口漂移。

### 5. 本地 MCP Server（AI 原生架构协作）
- 零额外依赖单文件服务端（`dist-mcp/arch-mcp-server.mjs`，260 KB），完整实现 MCP `2024-11-05` JSON-RPC 2.0 over `stdio`。
- 暴露 **5 个 `arch://` 资源**与 **10 个工具**（6 只读查询/漂移检测 + 4 受控写入，支持 `--readonly` 只读模式、`dryRun` Diff 预览、Hard Error 写盘硬阻断）。
- 外部 AI（Claude Code / Cursor / Antigravity）写入 `.arch/model/*.yaml` 后，桌面端通过 Rust 文件监听即时热重载画布。

---

## 快速开始

### 安装桌面端（Windows）
直接前往 [GitHub Releases](https://github.com/clover-us/arch-workbench/releases) 下载：
- `Arch Workbench_0.7.0_x64-setup.exe`（NSIS 简体中文安装向导，~2.76 MB）
- `Arch Workbench_0.7.0_x64_en-US.msi`（Windows Installer，~4.22 MB）

### 本地开发与测试
```bash
npm install
npm run typecheck   # TypeScript 严格模式检查
npm test            # 运行全部 11 套测试（39 项用例，含真实磁盘与 MCP stdio E2E）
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
    "arch-workbench": {
      "command": "node",
      "args": [
        "<path-to-arch-workbench>/dist-mcp/arch-mcp-server.mjs",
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
│   │   ├── engine/          # 校验器、确定性序列化、投影、A* 路由、DDL 同步、资产导入与漂移检测
│   │   ├── storage/         # VirtualFsAdapter 与 NativeFsAdapter
│   │   └── mcp/             # MCP JSON-RPC 2.0 协议与 10 工具纯 TS 内核
│   ├── mcp/                 # Node.js stdio 运行时宿主
│   ├── store/               # Zustand 双轨状态管理与指令总线
│   ├── components/          # 全屏 SVG 画布、项目主页、浮层检查器、底部抽屉与设置中心
│   └── tests/               # 11 套自动化单元与集成/E2E 测试
├── src-tauri/               # Tauri 2.0 纯 Rust 桌面宿主（notify + sha2 + rfd + NSIS/WiX 定制）
└── docs/                    # 演进路线图与架构决策记录（ADR）
```
