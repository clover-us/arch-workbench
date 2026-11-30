# 面向开发者的多层级架构与 ER 建模工作台 · 完整实现规格书（v0.3）

## 1. 产品定位与核心工程原则

本工具是一个 **Local-first、Model/View 物理隔离、Git 友好** 的工程师架构与数据建模工作台。它不是通用绘图白板，而是面向系统设计的轻量级可视化 IDE。

### 1.1 五大不可违反的系统不变量

1. **单一数据源（SSOT）：** 所有工程实体、表字段、调用关系和业务链路仅存于 `model/`；画布视图（`views/*.view.yaml`）只保存实体 ID 引用、整数坐标与局部覆盖项。
2. **物理隔离写盘：** 修改实体属性/字段/关系时，**严禁**触发 `views/*.view.yaml` 写入；拖拽节点、折叠卡片、微调拐点时，**严禁**触发 `model/*.yaml` 写入。
3. **纯净画布优先：** 默认全屏纯净画布（画布可视面积不小于 95%）；属性检查器按需悬浮，底层工程工具收进底部 `28px` 状态条可拉起的抽屉，路由调试透视层默认隐藏。
4. **视觉克制与渐进式披露：** 遵循 90% 中性色 + 10% 语义色原则；依据缩放比例自动触发 LOD（语义缩放），面对稠密连线自动启用同源多边归并、通道滤镜与单链路切片。
5. **确定性序列化与软容错：** 相同内存状态在任意机器、任意时刻落盘的 YAML 字节流完全一致；遇悬空引用或分区错位不得崩溃白屏，必须降级渲染并在 Lint 面板提供一键自愈。

---

## 2. 技术栈与目录结构

- **前端栈：** Vite + React 18 + TypeScript（`strict: true`）+ Tailwind CSS + Zustand + `lucide-react` + `js-yaml`
- **测试栈：** Vitest
- **渲染层：** 自研高锐度 SVG 矢量画布（零外部画布/流程图重依赖）
- **存储抽象：** 通过 `WorkspaceStorageAdapter` 接口解耦。v0.3 首期实现 `VirtualFsAdapter`（浏览器端虚拟 `.arch/` 文件树 + 基线行级 Diff），v0.5+ 已无缝扩展为 Tauri 2.0 + 纯 Rust 宿主的 `NativeFsAdapter`。

---

## 3. 本地 `.arch/` 目录与分区契约

```text
.arch/
├── workspace.yaml                # WorkspaceConfig
├── model/
│   ├── entities.yaml             # 所有架构实体（非 table / cache_key / event_schema）
│   ├── schemas.yaml              # 所有数据模型实体（table / cache_key / event_schema，严格分区）
│   ├── relations.yaml            # Relation 集合
│   └── flows.yaml                # Flow 集合
└── views/
    └── <view-id>.view.yaml       # 独立画布视图文档，文件名主干必须与文件内 id 字段一致
```

### 3.1 严格分区路由不变量

| 内存数据集合 | 过滤条件 | 目标文件 |
| :--- | :--- | :--- |
| `WorkspaceConfig` | 全部 | `workspace.yaml` |
| `SemanticModel.entities` | 非数据模型实体（`!isDataSchemaEntityKind(entity.kind)`） | `model/entities.yaml` |
| `SemanticModel.entities` | 数据模型实体（`table` / `cache_key` / `event_schema`） | `model/schemas.yaml` |
| `SemanticModel.relations` | 全部 | `model/relations.yaml` |
| `SemanticModel.flows` | 全部 | `model/flows.yaml` |
| `ViewDocument` | 按 `view.id` | `views/${view.id}.view.yaml` |

### 3.2 标识符与外键约定

- **ID 正则：** `^[a-z][a-z0-9_-]{1,63}$`。重命名仅修改 `name`，严禁修改 `id`。
- **推荐语义前缀：** `dom_`、`gw_`、`svc_`、`cmp_`、`db_`、`cache_`、`mq_`、`ext_`、`tbl_`、`ep_`、`top_`、`col_`、`rel_`、`flow_`、`view_`。
- **外键方向（`kind === 'foreign_key'`）：** `source` 指向持有外键的子表字段（如 `tbl_order_items.col_item_order_id`），`target` 指向主表主键/唯一键字段（如 `tbl_orders.col_ord_id`），`cardinality` 表示 `source : target`（如 `N:1`）。
- **详细 TypeScript 契约：** 以 `src/core/schema/types.ts` 为唯一权威定义。

---

## 4. UI / UX 布局与视觉交互规格（v0.3）

### 4.1 视觉设计语言（Engineering Restraint）

- **暗色模式（默认）：** 画布 `#0B0F17`，点阵网格 `#1E293B`（20px），卡片 `#111827`，描边 `1px solid #1F2937`，选中 `#38BDF8`。
- **亮色模式：** 画布 `#F8FAFC`，点阵网格 `#CBD5E1`，卡片 `#FFFFFF`，描边 `1px solid #E2E8F0`，选中 `#0284C7`。
- **语义色条（仅作用于卡片左侧 `3px` 色条与克制微徽章）：** `gateway` 天青、`service` 靛蓝、`database/table` 琥珀、`cache` 玫瑰、`queue` 翠绿、`external` 灰紫。
- **双字体栈：** 标题/名称/说明用无衬线（`Inter`）；技术栈、协议、超时预算、字段类型、`PK/FK/NN/UQ/IDX`、YAML、SQL 强制等宽字体（`JetBrains Mono`）。
- **双风格无损切换：** `engineering`（精密工程风）与 `sketch`（SVG `feTurbulence` 轻量手绘草图风），不改动任何坐标数据。

### 4.2 四大核心界面分区

1. **全屏纯净画布 + 顶部极简悬浮胶囊（高度 `40px`，毛玻璃背景）：**
   - 左上：工作区名称 + 面包屑导航（如 `L1 系统上下文 / Order DB · ER`）+ 视图下拉切换。
   - 中上（降维工具栏）：**链路切片器（Flow Lens）**（按 `category` 分组并展示 `P0/P1` 徽章，激活后浮现极简步进条支持 `←/→` 键盘步进与并发同序号高亮）、**通道滤镜**（`Sync / Async / Data RW`）、**同源多边折叠开关**。
   - 右上：`Cmd+K` 命令面板、`工程/草图`、`暗/亮`、`Zen 模式 (Z)`。
   - 左下悬浮微件：缩放百分比 + 三档 LOD 快捷按钮（`鸟瞰 40%` / `常规 100%` / `深潜 140%`）+ `自适应画布`。
2. **右侧按需悬浮的强类型属性检查器（Floating Inspector）：**
   - 未选中时**不渲染（`null`）**；选中实体或边时以 `280px` 宽度悬浮在右侧距边缘 `12px` 处；点画布空白或按 `Esc` 收起。
   - 实体检查器包含：基础信息实时编辑、按 `entity.kind` 动态渲染的强类型 `spec` 表单、`members` 成员列表编辑器、**参与的链路（Reverse Flow Index）** 反查一键点亮、`1-Hop 邻域聚焦`、`锁定/解锁位置`、下钻入口按钮。
   - 折叠边/上卷边检查器：展示该主干边包含的所有底层 `Relation` 明细，支持单独隐藏/恢复。
3. **底部可折叠“源码与同步（Source & Sync）”抽屉：**
   - **默认收起：** 底部仅留 `28px` 极细状态条，显示 `当前视图 · 实体数 · 可见/原始边数 (降噪率)`、`● Lint 状态` 以及 `YAML & Diff` / `SQL 同步` / `契约校验` 快捷入口。
   - **展开态：** 平滑拉起（默认 `280px`，支持拖拽手柄在 `180px–520px` 调高），内含 3 个页签：
     - `YAML & Diff`：虚拟 `.arch/` 文件树 + 脏写状态 + 完整文件 / 行级 Git Diff 双视图 + 重置基线按钮。
     - `SQL 同步`：PostgreSQL DDL 编辑器（内置一键追加 `shipments & coupons` 表测试按钮）+ `⚡ 解析并同步至模型` + `↩ 从模型反向生成 SQL`。
     - `契约校验 (Lint)`：Hard Error 与 Soft Warning 诊断清单 + `✨ 一键自愈` + 角落测试工具（注入软警告 / 注入成环硬错误 / 测试确定性清洗）。
4. **隐藏调试层：路由透视（Routing X-Ray）：**
   - 绝不放入常驻顶栏或底部抽屉，仅通过 `Cmd/Ctrl + K` 或 `Shift + X` 开启。
   - 叠加青色障碍膨胀框、稀疏可见性网格、端口引出 Stub、琥珀色跨线桥探测环，并在左下角浮现轻量调参微卡（`Clearance`、`Bend Penalty`、`Arc / Gap` 切换）。

### 4.3 三级语义缩放（Semantic Zoom / LOD）

| 视距档位 | 缩放区间 | 架构卡片展示 | ER 表卡片展示 | 连线标签策略 |
| :--- | :--- | :--- | :--- | :--- |
| **远景鸟瞰（Macro）** | `< 0.50` | 大号实体名 + 类型色块 | 大号表名 + `tableKind` 色条 | 隐藏文字，保留主干线与协议色 |
| **中景常规（Standard）** | `0.50 – 1.25` | 实体名 + 1–2 个技术栈徽章 + `tier/sla` | 表名 + 仅显示 `PK/FK` 关键字段 | 完整协议 + 折叠计数徽章（带画布同色 Halo 底衬） |
| **近景深潜（Detail）** | `> 1.25` | 展开 `summary`、`spec`、`members` 与外链 | 展开全量字段、约束、默认值、`PII` 锁标记 | 协议 + 动作标签 + 超时/重试元数据 |

---

## 5. 五大核心引擎算法规格

### 5.1 视图投影、层级上卷与多链路降维（`src/core/engine/projection.ts`）

严格按以下流水线处理 `(model, view, filterOptions)`：
1. **祖先解析 `resolveVisibleAncestor(entityId, visibleSet)`：** 自身可见直接返回，否则沿 `parentId` 向上查找（带 `visited` 防环）返回首个可见祖先，无则 `null`。
2. **直接边与上卷边：**
   - 起止节点自身均在 `visibleSet` → 生成直接边（`isRolledUp: false`）。
   - 任一端被上卷至祖先且 `view.autoRollupEdges !== false`：若 `u' === v'`（内部自环）则**丢弃**；否则聚合至 `rollup:${u'}->${v'}:${r.kind}`，收集 `underlyingRelationIds`（按字典序）。
3. **通道滤镜：** 按启用的 `RelationKind` 过滤（ER 视图不过滤 `foreign_key`）。
4. **同源多边折叠：** 当 `view.consolidateEdges !== false` 且 `view.kind !== 'er'` 时，按 `(sourceEntityId, targetEntityId, kind)` 归并为一条主干边（计数徽章如 `HTTP/2 · 3`、`gRPC · 2`、`SQL · 2`）。
5. **链路切片与邻域聚焦着色：** 激活 Flow Lens 时按 `underlyingRelationIds` 匹配命中边并标注步进序号，非命中元素 `opacity: 0.15`；激活 Ego Focus 时按 BFS 1-Hop/2-Hop 保留邻域，其余 `opacity: 0.15`。

### 5.2 稀疏可见性网格 A* 正交避障路由（`src/core/engine/router.ts`）

1. 将当前视图所有可见节点矩形向外膨胀 `clearance`（默认 `20px`）形成障碍区。
2. 自动选择最优侧边端口（ER 视图精确锚定到字段行垂直坐标），同侧多条连线以 `16px` 步长均匀错开，并垂直引出 `stubLen`（默认 `20px`）。
3. 仅收集障碍边界、外围安全边界、端口 Stub 坐标及相邻障碍中点构建**稀疏正交网格**（严禁全画布密集像素网格）。
4. 使用二叉堆 A* 搜索状态 `(ix, iy, dir)`，代价 `g = dist + (dirChanged ? bendPenalty : 0)`（默认 `bendPenalty = 60`），启发函数为曼哈顿距离。
5. 合并共线点；全局检测水平段与垂直段的严格内部交点（跳过共端点），输出交点坐标供渲染层绘制半径 `5px` 微弧桥（`arc`）或宽 `10px` 断口（`gap`）。

### 5.3 PostgreSQL SQL DDL 双向同步（`src/core/engine/ddlSync.ts`）

- **正向解析（SQL → Model）：** 剥离注释，解析 `CREATE TABLE`、列类型、行内与表级 `PK/FK/NN/UQ/DEFAULT` 以及 `CREATE [UNIQUE] INDEX`（单列标 `IDX`，多列入 `TableSpec.compositeIndexes`）。增量合并时命中已有表名必须复用原 `Entity.id` 与视图坐标；新表自动分配不重叠网格槽位。
- **反向生成（Model → SQL）：** 对目标数据库下的 `table` 实体按外键依赖拓扑排序（主表先于子表），确定性输出标准 PostgreSQL DDL。

### 5.4 契约校验与确定性 YAML 序列化（`validator.ts` & `serializer.ts`）

- **Hard Errors（阻断写盘）：** `E_SCHEMA_VERSION`、`E_YAML_SYNTAX`、`E_INVALID_ID`、`E_DUPLICATE_ID`、`E_PARENT_CYCLE`（DFS 打印完整环路路径）。
- **Soft Warnings（降级渲染 + 支持一键自愈）：** `W_DANGLING_PARENT`、`W_DANGLING_REL_REF`、`W_DANGLING_VIEW_NODE`、`W_DANGLING_VIEW_EDGE`、`W_PARTITION_MISMATCH`。
- **确定性序列化规则：** UTF-8 无 BOM + LF 换行 + 末尾单换行 + 2 空格缩进 + 禁用 YAML 锚点；所有 Map 键 ASCII 升序；`members`/`steps`/`waypoints` 保序；坐标尺寸取整；`labelRatio` 保留 2 位小数；默认值省略；满足幂等律 `serialize(parse(serialize(x))) === serialize(x)`。

---

## 6. 分阶段交付与验收标准

- **Phase 1（内核数据与校验）：** 实现 `validator.ts`、`serializer.ts`、`virtualFs.ts`，通过全部 `src/tests/phase1.contract.test.ts` 与 `tsc --noEmit`。
- **Phase 2（投影降维与正交路由）：** 实现 `projection.ts`、`router.ts`，通过全部 `src/tests/phase2.projection-router.test.ts`。
- **Phase 3（纯净画布与语义缩放）：** 实现 `ArchCanvas`、`EntityCard`、`EdgeLayer`、`VisualGroupLayer`、`TopFloatingBar`，完成 3 档 LOD、双击下钻、风格/主题/Zen 切换。
- **Phase 4（悬浮检查器、底部抽屉与 DDL 同步）：** 实现 `commandBus`、`useWorkspaceStore`、`FloatingInspector`、`BottomStatusBar`、`SourceSyncDrawer`（3 页签）与 `ddlSync.ts`，验证严格物理隔离 Diff 与链路步进。
- **Phase 5（命令面板与路由透视）：** 实现 `CommandPalette`（`Cmd+K`）与 `RoutingXRayLayer`（`Shift+X`），完成全部提交前自检清单。
