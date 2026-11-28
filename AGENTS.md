# AGENTS.md — 架构与工程约束规则（v0.3）

> 本文件为 AI 编程代理（Antigravity 等）在本仓库执行任何设计、编码、重构与测试任务时的强制约束。
> 唯一功能与数据规范来源为根目录 `SPEC-v0.3.md`；凡本文件标注 **MUST / MUST NOT / NEVER** 的条款均为架构红线，不得以“简化实现”或“临时兼容”为由绕过。

---

## 1. 工作流与边界原则

1. **按阶段增量交付：** 严格遵循 `SPEC-v0.3.md` 第 6 节的 Phase 1 → Phase 5 顺序推进。未通过当前 Phase 验收标准与用户确认前，**NEVER** 提前编写下一 Phase 的代码。
2. **纯内核零框架依赖：** `src/core/**` 目录必须保持 100% 纯 TypeScript，**MUST NOT** 导入 `react`、`react-dom`、`zustand`、任何 DOM/Window API（如 `document`、`localStorage`、`ResizeObserver`）或浏览器专属图形接口。
3. **禁止私自引入重型依赖：**
   - **MUST NOT** 引入第三方流程图/画布框架（如 `reactflow` / `@xyflow/react`、`cytoscape`、`jointjs`、`konva`、`fabric`）。画布渲染必须基于自研 SVG 引擎。
   - **MUST NOT** 引入重型自动布局库（如 `elkjs`、`dagre`）替代自研的稀疏可见性网格 A* 路由引擎。
   - **MUST NOT** 引入重型 UI 组件库（如 `antd`、`@mui/material`、`chakra-ui`）或重型代码编辑器（如 `monaco-editor`）。UI 仅使用 Tailwind CSS + `lucide-react`。
   - 若需新增任何 `package.json` 依赖，必须在动手前说明理由并等待用户确认。

---

## 2. 绝对禁止事项（红线清单）

1. **严禁破坏 Model / View 物理隔离：**
   - `model/*.yaml` 及 `SemanticModel` 内 **NEVER** 出现 `x`、`y`、`width`、`height`、`color`、`collapsed`、`waypoints`、`viewport` 等视觉/排版字段。
   - `views/*.view.yaml` 及 `ViewDocument` 内 **NEVER** 冗余存储实体名称（`name`）、技术栈（`tech`）、表字段（`members`）或关系协议（`protocol`）。
   - 修改实体属性时，**MUST NOT** 脏标任何 `views/*.view.yaml`；拖拽节点/调拐点时，**MUST NOT** 脏标任何 `model/*.yaml`。
2. **严禁视口操作触发写盘：** 日常画布平移（Pan）与滚轮缩放（Zoom）属于瞬态浏览行为，**NEVER** 写入 `views/*.view.yaml` 或触发 Git Diff。
3. **严禁破坏全屏纯净画布：**
   - **NEVER** 添加默认展开的常驻宽资源树或常驻右侧固定宽侧栏挤压画布。允许在画布左侧提供一列极窄（`44px`）常驻图标导航栏（Activity Rail），其展开面板必须默认收起、点击后以浮层叠加展开（绝不挤压画布坐标布局），且在 Zen 模式（`Z`）下连同左列一并隐藏。画布默认可视面积必须占视口 95% 以上。
   - **NEVER** 将 `Routing X-Ray`（膨胀框、稀疏网格、Clearance / Bend Penalty 调参）放入底部“源码与同步”抽屉或顶部常驻工具栏；它只能通过 `Cmd/Ctrl + K` 或 `Shift + X` 显隐。
   - 底部状态条收起态高度严格锁定为 `28px`，默认收起。
4. **严禁在 `pointermove` 中执行重计算：** 拖拽期间 **NEVER** 逐帧入栈 `ViewCommand`、序列化 YAML、算 Diff 或写盘；仅在 `pointerup` 时合并派发单条 `ViewCommand`。
5. **严禁修改既有实体的 `id`：** 重命名仅改 `name`；SQL DDL 增量导入命中已有表名时，**MUST** 复用原 `Entity.id` 与视图中既有坐标。
6. **严禁使用密集像素网格跑 A*：** 路由引擎 **MUST** 使用基于障碍膨胀边界与端口 Stub 的稀疏正交可见性网格。
7. **严禁遇软警告崩溃或静默删数据：** 遇到 `W_DANGLING_*` 或 `W_PARTITION_MISMATCH` 必须降级跳过失效渲染并产出诊断条目，**NEVER** 白屏，且仅在用户触发“一键自愈”时修复。
8. **严禁手写无保护的 `parentId` 递归：** 所有沿 `parentId` 向上查找祖先的逻辑 **MUST** 维护 `visited: Set<string>` 防环保护。

---

## 3. 类型系统与序列化契约

- `tsconfig.json` 保持 `"strict": true`、`"noUncheckedIndexedAccess": true`、`"exactOptionalPropertyTypes": true`。
- **MUST NOT** 使用 `any` 或无说明的 `@ts-ignore` / 强制 `as` 断言。
- 统一采用 `camelCase` 命名；确定性 YAML 序列化严格执行 UTF-8 LF、2 空格缩进、禁用锚点、Map 键 ASCII 升序、`members/steps/waypoints` 保序、坐标取整、默认值省略，并满足幂等律 `serialize(parse(serialize(x))) === serialize(x)`。
- 校验存在任意 `Hard Error`（`E_*`）时，写盘入口必须硬阻断。

---

## 4. 渲染与算法性能红线

- **节点拖拽帧率：** 稳定 60fps（单帧 JS < 16ms），`pointermove` 仅更新轻量瞬态位移状态。
- **单条 A* 路由耗时：** ≤ 50 节点视图下 < 1ms，使用二叉堆优先队列，单视图障碍与稀疏坐标轴预计算复用。
- **平移与缩放：** 统一作用于根 `<g transform>`；仅跨越 LOD 阈值（`0.50` / `1.25`）时切换卡片渲染粒度。
- **选中不重算路由：** 点击节点激活聚光灯或打开检查器时，**NEVER** 重跑 `router.ts`。
- **零 Layout Thrashing：** 渲染与拖拽周期 **MUST NOT** 调用 `getBoundingClientRect()`；卡片包围盒由确定性纯函数 `measureCardBounds(entity, lod)` 计算。
- **快捷键静音：** 焦点位于 `<input>` / `<textarea>` / `contentEditable` 时，全局快捷键（`Z`、`←/→`、`Shift+X`、`Delete`、`Cmd+Z`）必须自动静音。

---

## 5. 提交前强制自检清单（Definition of Done）

每次完成 Phase 交付前 **MUST** 执行并汇报以下验证结果：

1. `npm run typecheck`：0 错误，无新增 `any`。
2. `npm test`：所有单元测试 100% 通过。
3. 语义修改仅脏标 `model/*.yaml`，`views/*.view.yaml` 为 `Clean`。
4. 节点拖拽仅脏标当前 `views/*.view.yaml`，`model/*.yaml` 为 `Clean`。
5. 平移与缩放画布不触发任何文件脏写。
6. 浏览器控制台 0 `Error`、0 React 警告。

---

## 6. Git 提交与发布协作规范

1. **提交信息格式（MUST）：** 所有 Git commit message **MUST** 采用「英文类型(可选作用域): 中文描述」的 Conventional Commits 规范，例如：
   - `feat(installer): 新增无边框深黑曜石极光现代安装程序`
   - `fix(ui): 修复底部状态栏图标与文字对齐`
   - `chore(release): 更新 v0.7.0 更新清单`
2. **禁止私自自动提交/推送/发布（NEVER）：** 所有代码与打包改动默认仅保留在本地工作区供用户测试与微调。未收到用户明确指令前，**NEVER** 自动执行 `git commit`、`git push`、`git tag` 或 `gh release`。
