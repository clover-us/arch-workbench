# Antigravity 分阶段执行 Prompt 剧本

直接复制对应阶段的 Prompt 发送给 Antigravity。建议每完成一个阶段后人工运行 `npm run dev` 或检查测试报告，再进入下一阶段。

---

## Phase 1：底层契约校验、一键自愈、确定性 YAML 序列化与虚拟文件系统

```text
请先完整阅读根目录的 `AGENTS.md` 与 `SPEC-v0.3.md`，以及 `src/core/schema/types.ts`、`src/core/schema/constants.ts`、`src/core/schema/seedWorkspace.ts` 和 `src/tests/phase1.contract.test.ts`。

严格遵守 `AGENTS.md` 中的全部红线（尤其是 src/core/** 零框架依赖、禁止 any、严格确定性序列化规则）。

现在只执行 **Phase 1**：
1. 实现 `src/core/engine/validator.ts`（完整支持 Hard Error / Soft Warning 检测、DFS 成环路径输出与 `healWorkspace` 一键自愈）。
2. 实现 `src/core/engine/serializer.ts`（确定性 YAML 序列化、反序列化、分区映射以及行级 Diff 计算，严格满足幂等律）。
3. 实现 `src/core/storage/virtualFs.ts`（实现 `WorkspaceStorageAdapter`，支持 `.arch/` 分区文件树、基线快照、只改脏文件、Hard Error 写盘硬阻断）。

完成后运行 `npm run typecheck` 和 `npx vitest run src/tests/phase1.contract.test.ts`，汇报完整测试结果并等待我确认后再进入 Phase 2。
```

---

## Phase 2：视图投影、层级上卷、多链路降维与稀疏可见性网格 A* 正交路由

```text
Phase 1 已确认通过。现在请执行 **Phase 2**，先阅读 `src/tests/phase2.projection-router.test.ts` 与 `SPEC-v0.3.md` 第 5.1 / 5.2 节。

要求：
1. 实现 `src/core/engine/projection.ts`：
   - 带 `visited` 防环保护的 `resolveVisibleAncestor`；
   - 自动层级连线上卷（`rollup:${u'}->${v'}:${kind}`）与内部自环消除；
   - 通道滤镜（Channel Filter）与同源多边折叠（Edge Consolidation，生成计数徽章文本与底层 `underlyingRelationIds`）；
   - Flow Lens 链路步进高亮映射（兼容上卷边与折叠边）与 N-Hop Ego 邻域 BFS 聚焦计算。
2. 实现 `src/core/engine/router.ts`：
   - 纯函数确定性包围盒计算 `measureCardBounds(entity, lod)`（零 DOM 测量）；
   - 稀疏正交可见性网格构建（严禁密集像素网格）+ 二叉堆 Min-Heap A* 搜索 + `bendPenalty` 拐弯惩罚；
   - 同侧多端口均匀错开分布 & ER 视图字段行精确 Y 锚定；
   - 正交水平/垂直线段跨线交点检测（输出 `crossings` 供微弧桥/断口渲染）及用于 Routing X-Ray 的诊断网格元数据。

完成后运行 `npm run typecheck` 和 `npm test`（确保 Phase 1 + Phase 2 全部通过），汇报耗时基准与结果。
```

---

## Phase 3：全屏纯净 SVG 画布、三级语义缩放（LOD）与下钻交互

```text
Phase 2 已确认通过。现在请执行 **Phase 3**，对照 `SPEC-v0.3.md` 第 4 节实现画布渲染层与基础交互。

要求：
1. 实现 `src/store/commandBus.ts`（双轨 CommandDispatcher 与视图隔离 Undo/Redo 栈）与 `src/store/useWorkspaceStore.ts`（集成 VirtualFsAdapter、拖拽瞬态偏移与防抖 300ms 写盘）。
2. 实现全屏纯净画布组件：
   - `src/components/canvas/ArchCanvas.tsx`（单根 `<g transform>` 平移缩放、60fps 拖拽、双击下钻至 `rootEntityId` 匹配视图、点空白取消选中）
   - `src/components/canvas/VisualGroupLayer.tsx`（低饱和度领域边界框）
   - `src/components/canvas/EntityCard.tsx`（严格 90% 中性 + 10% 语义左侧 3px 色条、双字体、三档 LOD 自动切换、架构卡与 ER 表卡分离样式）
   - `src/components/canvas/EdgeLayer.tsx`（6px 圆角正交路径、跨线微弧桥 Arc / 断口 Gap、带底衬协议与计数徽章、Flow Lens 单向脉冲流向动画）
   - `src/components/topbar/TopFloatingBar.tsx`（面包屑、链路切片器、通道滤镜、同源折叠开关、工程/草图风切换、暗/亮主题、Zen 模式 `Z`、左下角 LOD 快捷微件）

严禁破坏全屏纯净画布布局，严禁在 pointermove 中触发序列化或 Command 入栈。完成后运行 `npm run typecheck`、`npm test` 和 `npm run build` 验证。
```

---

## Phase 4：按需悬浮强类型检查器、底部“源码与同步”抽屉与 PostgreSQL DDL 双向解析

```text
Phase 3 已确认通过。现在请执行 **Phase 4**：

1. 实现 `src/core/engine/ddlSync.ts`（PostgreSQL `CREATE TABLE` / `FOREIGN KEY` / `CREATE INDEX` 解析器、非破坏性增量合并保留已有表坐标、新表不重叠网格分配，以及拓扑排序反向生成 SQL），并补充对应单元测试 `src/tests/phase4.ddlsync.test.ts`。
2. 实现 `src/components/inspector/FloatingInspector.tsx`（未选中时不渲染；选中实体右侧悬浮 280px；按 `entity.kind` 动态渲染强类型 `spec` 表单、成员编辑器、反向链路索引一键点亮、1-Hop 聚焦与位置锁定；选中折叠/上卷边时列出全部底层关系明细）。
3. 实现底部可折叠抽屉（默认收起仅留 28px 极细状态条）：
   - `src/components/drawer/BottomStatusBar.tsx`
   - `src/components/drawer/SourceSyncDrawer.tsx`（支持拖拽调节高度 180px–520px）
   - `src/components/drawer/YamlDiffTab.tsx`（`.arch/` 虚拟文件树 + 脏标 + 完整文件/行级 Diff 双视图）
   - `src/components/drawer/SqlSyncTab.tsx`（DDL 编辑器 + 一键追加 shipments/coupons 测试按钮 + 解析同步 / 反向生成）
   - `src/components/drawer/LintDiagnosticsTab.tsx`（诊断清单 + 一键自愈 + 软警告/成环硬错误/确定性清洗测试触发器）

完成后执行 `npm run typecheck`、`npm test` 与 `npm run build`，并逐项核对 `AGENTS.md` 第 5 节的物理隔离验证项。
```

---

## Phase 5：全局命令面板（`Cmd+K`）与隐藏路由透视层（`Routing X-Ray`）

```text
Phase 4 已确认通过。现在请执行 **Phase 5**：

1. 实现 `src/components/topbar/CommandPalette.tsx`（`Cmd/Ctrl + K` 唤起，模糊搜索全工作区实体、表字段、业务链路与动作指令，支持键盘上下选择回车直达、自动切换视图居中聚焦或激活 Flow Lens）。
2. 实现 `src/components/canvas/RoutingXRayLayer.tsx`（仅通过 `Cmd/Ctrl + K` 搜索“透视/X-Ray”或快捷键 `Shift + X` 显隐，绝不放入常驻栏或底部抽屉；渲染障碍膨胀框、稀疏可见性网格、端口 Stub、跨线探测环，并在左下角提供可实时调节 Clearance / Bend Penalty / Arc-Gap 的轻量浮卡）。
3. 全面审计快捷键静音规则（焦点在 `<input>` / `<textarea>` 时全局快捷键自动失效）。

完成后执行完整构建、全量单测与 `AGENTS.md` 第 5 节全项验收清单汇报。
```

---

## 演进阶段 Prompt（v0.4+ 示例）

### 演进 A：接入 Tauri 2.0 + Rust 原生文件同步层（v0.5）

```text
请阅读 `docs/EVOLUTION_ROADMAP.md` 中关于 v0.5 NativeFsAdapter 的章节与 `src/core/storage/adapter.ts`。
在不改动 `src/core/engine/**` 任何业务逻辑的前提下，实现基于 Tauri IPC 与 Rust `notify` 的 `NativeFsAdapter`，严格遵守 SHA-256 防回声协议与原子替换落盘（tmp -> sync_all -> rename），并补充本地集成测试方案。
```
