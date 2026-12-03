# 架构决策记录（ADR）

## ADR-001：Model 与 View 物理隔离及目录型 YAML 工作区
- **决策：** 采用 `.arch/model/*.yaml` 与 `.arch/views/*.view.yaml` 双目录隔离，严格区分 `entities.yaml` 与 `schemas.yaml`。
- **原因：** 彻底隔离架构语义变更与画布排版微调的 Git Diff，大幅减少多人协作合并冲突，并让外部解析器与 AI 无需触碰像素坐标即可直接读写语义层。

## ADR-002：统一 `Entity + Member` 抽象承接 C4 架构与 ER 建模
- **决策：** 不拆分为两套孤立的数据结构，而是用 `Entity`（配合按 `kind` 判别的强类型 `spec`）+ `EntityMember`（`endpoint | topic | column`）统一建模。
- **原因：** 使服务写具体表（`svc_order -> tbl_orders`）能够经由 `parentId` 在高层架构视图自动上卷为 `svc_order -> db_order`，实现跨层单一数据源。

## ADR-003：自研高锐度 SVG 引擎 + 稀疏可见性网格 A* 路由
- **决策：** 不引入 `reactflow` / `elkjs` 等重型黑盒库，采用自研 SVG 渲染与稀疏可见性网格 A* 避障路由。
- **原因：** 完整掌控 LOD 语义缩放、ER 字段级精确端口锚定、跨线微弧桥/断口渲染以及确定性无回流包围盒计算，避免第三方库抽象泄漏。

## ADR-004：纯净画布优先 + 底部抽屉 + 隐藏路由透视层
- **决策：** 放弃常驻右侧宽控制台，采用“全屏画布 + 选中浮现 280px 检查器 + 底部 28px 可拉起源码与同步抽屉 + 快捷键唤起 Routing X-Ray”。
- **原因：** 还原现代工程 IDE（Linear / VS Code）的克制感，分离用户建模工具与引擎调试透视层。

## ADR-005：拒绝全量代码双向同步与运行态监控内嵌
- **决策：** 仅支持结构化契约（SQL DDL / Compose / OpenAPI）的精确同步与外链锚点（Deep Links），不做通用源码 Round-Trip Engineering，也不内嵌实时监控指标。
- **原因：** 守住设计态高信噪比心智模型的产品边界，避免沦为重型运维平台或脆弱的 AST 往返器。

## ADR-006：写盘只允许「托管文件白名单 + 硬错误阻断」
- **决策：** 目录型工作区的写盘入口只删除 `workspace.yaml`、`model/{entities,schemas,relations,flows,adrs}.yaml`、`rules.yaml`、`views/*.view.yaml`、`model/overlays/*.yaml` 这类由引擎序列化产出的托管文件；`sources.yaml`、`staging/`、`model/flows/*.flows.yaml` 等外部输入/暂存文件永不被引擎删除。MCP / CLI 直接写盘前必须通过全工作区语义校验，出现任何 `E_*` 硬错误即拒绝落盘。
- **原因：** 目录型工作区里既有引擎拥有的文件，也有用户与外部工具（Git、脚本）拥有的文件；只有明确所有权才能安全删除。Agent 经 MCP 写入的非受控内容不得绕过与 UI 相同的校验红线。

## ADR-007：更新安装必须携带官方 SHA-256
- **决策：** 桌面端自动安装只接受带合法 64 位十六进制 SHA-256 的更新包；缺失、格式非法或与下载物不匹配一律中止，并提示手动前往 Releases 下载。下载兜底通道不再使用 `-ExecutionPolicy Bypass`。
- **原因：** 官方 Release 资产是唯一信任源，但 HTTPS 路径白名单与 MZ/CFB 魔数不足以证明内容完整；缺少摘要时“照常安装”等于把自动更新变成任意代码执行通道。
