# 后续演进蓝图（v0.4 → v1.0）

本蓝图确保项目在完成 v0.3 浏览器端全功能闭环后，能沿清晰架构平滑演进为生产级本地桌面工程工具，不产生推倒重来式返工。

## v0.4 · 极致建模手感与混合路由
- **手动拖拽折线段（Segment Dragging）：** 在稀疏可见性网格 A* 路由之上叠加用户手动拖拽水平/垂直边段能力，将拐点持久化到 `EdgeProjection.waypoints`（仅脏标 `.view.yaml`），并支持右键“重置为自动路由”。
- **键盘优先极速起草：**
  - 选中节点按 `Tab` 快速派生下游节点并自动连线；
  - 框选多节点按 `Cmd/Ctrl + G` 一键生成 `VisualGroup` 或 semantic `domain`；
  - `Shift + Drag` 沿网格轴向锁定移动，智能磁吸对齐辅助线（Snap Guides）。
- **高质量矢量交付导出：** 一键同时导出亮色/暗色双主题 SVG/PNG（内嵌字体与优雅留白，直贴 GitHub README / RFC 文档）。

## v0.5 · Local-First 桌面化（Tauri 2.0 + Go 后端）
由于存储层已抽象为 `WorkspaceStorageAdapter`，桌面化仅需替换适配器，无需改动内核与画布：
- **目录型工作区打开：** 选择任意本地代码仓库下的 `.arch/` 目录直接挂载。
- **Go 后端 `fsnotify` 双向热重载：**
  1. 前端写盘经 Tauri Command 调 Go 接口：`writeFileAtomic(path, utf8Bytes)`。
  2. Go 端计算 `sha256(bytes)` 存入 `lastWrittenHash[path]`，执行 `write(.tmp) -> Sync() -> Rename()` 原子替换。
  3. `fsnotify` 监听磁盘变更（150ms 防抖），读文件算哈希；若命中 `lastWrittenHash[path]` 则判定为自身回声直接丢弃；否则推送 `workspace:external-change` 事件通知前端无损重载。
- **Git 原生增强：** 读取当前仓库分支名与 `git diff` 真实工作区变更状态（替代浏览器端虚拟基线快照）。

## v0.6 · 真实工程资产连接与漂移检测
- **Docker Compose / K8s Manifest 导入器：** 解析服务、端口、环境变量依赖与数据库容器，自动生成初始 `entities.yaml` 与 `relations.yaml`。
- **OpenAPI / Protobuf 导入器：** 自动填充 `service` 的 `members`（`endpoint` 列表与入参类型）。
- **架构漂移检测（Architecture Drift Lint）：** 对比代码仓库真实依赖与 `.arch/model/`，在 Lint 面板标出“图上存在但代码已移除”或“代码新增未登记依赖”的差异项，拒绝重型全量代码双向同步。

## v0.7+ · 面向 AI 协作的原生工作流
- **MCP Server 暴露：** 将 `.arch/model/*.yaml` 封装为只读/受控写入的 MCP 工具，让外部编程 Agent 在修改业务代码前先读懂系统拓扑与 ER 外键约束，并在 PR 阶段自动提交 `model/` 变更草案。
