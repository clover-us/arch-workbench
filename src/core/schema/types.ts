// ============================================================================
// Arch Workbench Core Schema Contract (v0.2)
// Pure TypeScript — ZERO framework or DOM dependencies.
// ============================================================================

export type SchemaVersion = '0.2';

export type EntityKind =
  | 'domain'
  | 'gateway'
  | 'service'
  | 'component'
  | 'database'
  | 'cache'
  | 'queue'
  | 'table'
  | 'cache_key'
  | 'event_schema'
  | 'external';

export type MemberKind = 'endpoint' | 'topic' | 'column';
export type ColumnConstraint = 'PK' | 'FK' | 'NN' | 'UQ' | 'IDX';

export interface ContractField {
  name: string;
  type: string;
  required?: boolean;
  repeated?: boolean;
  description?: string;
}

export interface EntityMember {
  id: string;
  name: string;
  kind: MemberKind;
  dataType?: string;
  constraints?: ColumnConstraint[];
  defaultValue?: string;
  sensitive?: boolean;
  idempotent?: boolean;
  partitions?: number;
  description?: string;
  /** v0.8 契约绑定：源契约文件路径与消息名（如 proto/order.proto#PlaceOrderRequest） */
  contractRef?: string;
  /** v0.8 契约绑定：请求载荷字段摘要 */
  requestFields?: ContractField[];
  /** v0.8 契约绑定：响应载荷字段摘要 */
  responseFields?: ContractField[];
}

export interface ExternalLink {
  label: string;
  url: string;
}

export interface DomainSpec {
  boundaryType: 'business_domain' | 'vpc' | 'k8s_namespace';
  owner?: string;
  securityZone?: 'public' | 'dmz' | 'internal' | 'restricted';
}

export interface GatewaySpec {
  runtime?: string;
  authMode?: 'JWT' | 'mTLS' | 'API_Key' | 'OAuth2' | 'None';
  rateLimit?: string;
  sla?: string;
}

export interface ServiceSpec {
  runtime?: string;
  deployKind?: 'Stateless' | 'Worker' | 'CronJob' | 'Daemon';
  tier?: 'P0' | 'P1' | 'P2';
  sla?: string;
  owner?: string;
}

export interface ComponentSpec {
  modulePath?: string;
  responsibility?: string;
}

export interface DatabaseSpec {
  engine: string;
  topology?: 'Single' | 'Primary-Replica' | 'Multi-AZ' | 'Sharded';
  backupPolicy?: string;
  owner?: string;
}

export interface CacheSpec {
  engine: string;
  topology?: 'Standalone' | 'Sentinel' | 'Cluster';
  evictionPolicy?: string;
}

export interface QueueSpec {
  engine: string;
  deliverySemantics?: 'At-least-once' | 'At-most-once' | 'Exactly-once';
  retention?: string;
}

export interface TableSpec {
  schemaName?: string;
  tableKind?: 'entity' | 'junction' | 'log' | 'partitioned';
  compositeIndexes?: string[][];
}

export type CacheDataStructure = 'string' | 'hash' | 'zset' | 'list' | 'set' | 'stream' | 'bitmap';
export type CachePattern =
  | 'cache_aside'
  | 'write_through'
  | 'write_behind'
  | 'distributed_lock'
  | 'rate_limit';

export interface CacheKeySpec {
  keyPattern?: string;
  dataStructure?: CacheDataStructure;
  ttl?: string;
  cachePattern?: CachePattern;
  evictionSafe?: boolean;
}

export type EventFormat = 'json' | 'protobuf' | 'avro';

export interface EventSchemaSpec {
  topicName?: string;
  format?: EventFormat;
  partitionKey?: string;
  idempotencyKey?: string;
  dlqTopic?: string;
  retention?: string;
}

export interface ExternalSpec {
  vendor: string;
  degradable?: boolean;
  rateLimit?: string;
}

export interface EntitySpecMap {
  domain: DomainSpec;
  gateway: GatewaySpec;
  service: ServiceSpec;
  component: ComponentSpec;
  database: DatabaseSpec;
  cache: CacheSpec;
  queue: QueueSpec;
  table: TableSpec;
  cache_key: CacheKeySpec;
  event_schema: EventSchemaSpec;
  external: ExternalSpec;
}

export interface BaseEntity<K extends EntityKind = EntityKind> {
  id: string;
  kind: K;
  name: string;
  parentId?: string;
  summary?: string;
  tech?: string[];
  spec?: Partial<EntitySpecMap[K]>;
  members?: EntityMember[];
  tags?: string[];
  links?: ExternalLink[];
  meta?: Record<string, string>;
}

export type Entity = {
  [K in EntityKind]: BaseEntity<K>;
}[EntityKind];

export type TableEntity = BaseEntity<'table'>;

export interface EndpointRef {
  entityId: string;
  memberId?: string;
}

export type RelationKind = 'sync' | 'async' | 'data_rw' | 'foreign_key' | 'depends';
export type Cardinality = '1:1' | '1:N' | 'N:1' | 'N:M';

export interface Relation {
  id: string;
  kind: RelationKind;
  source: EndpointRef;
  target: EndpointRef;
  protocol?: string;
  label?: string;
  timeoutMs?: number;
  retryable?: boolean;
  bidirectional?: boolean;
  cardinality?: Cardinality;
  description?: string;
}

export type FlowLoopKind = 'for_each' | 'retry' | 'while';

export interface FlowStepLoop {
  kind: FlowLoopKind;
  over?: string;
  maxAttempts?: number;
}

export interface FlowStep {
  order: number;
  relationId: string;
  /** v0.8 精确调用点：指向该关系目标/源实体下的具体 RPC/Endpoint memberId */
  memberId?: string;
  /** v0.11 显式引用的子时序图 ID（省略时由引擎自动按 target entityId + memberId 发现） */
  subFlowId?: string;
  branch?: 'main' | 'fallback' | 'async';
  /** v0.8 控制流：循环（逐项遍历 / 重试 / 条件循环） */
  loop?: FlowStepLoop;
  /** v0.8 控制流：分支触发条件表达式 */
  condition?: string;
  /** v0.8 调用载荷摘要（参数/返回字段要点） */
  payloadSummary?: string;
  note?: string;
}

export interface Flow {
  id: string;
  name: string;
  /** v0.11 接口级归属锚点：绑定至特定服务/网关及具体接口（endpoint / topic） */
  entryPoint?: EndpointRef;
  category?: string;
  criticality?: 'P0' | 'P1' | 'P2';
  trigger?: string;
  description?: string;
  steps: FlowStep[];
}

export type AdrStatus = 'proposed' | 'accepted' | 'deprecated' | 'superseded';

export interface ArchitectureDecisionRecord {
  id: string;
  title: string;
  status: AdrStatus;
  date: string;
  deciders?: string[];
  context: string;
  decision: string;
  consequences?: string;
  entityIds?: string[];
  relationIds?: string[];
  supersededBy?: string;
}

export interface EntityOverlayPatch {
  summary?: string;
  tech?: string[];
  replicas?: number;
  disabled?: boolean;
  spec?: Record<string, string | number | boolean>;
}

export interface EnvironmentOverlay {
  id: string;
  name: string;
  description?: string;
  entityOverrides: Record<string, EntityOverlayPatch>;
}

export interface SemanticModel {
  schemaVersion: SchemaVersion;
  entities: Record<string, Entity>;
  relations: Record<string, Relation>;
  flows: Record<string, Flow>;
  /** v0.8 一等公民架构决策记录（落盘于 .arch/model/adrs.yaml） */
  adrs?: Record<string, ArchitectureDecisionRecord>;
  /** v0.8 环境/部署叠加层（落盘于 .arch/model/overlays/<env>.yaml） */
  overlays?: Record<string, EnvironmentOverlay>;
}

// ----------------------------------------------------------------------------
// View Layer Schema (Pure Projection — zero semantic duplication)
// ----------------------------------------------------------------------------

export type ViewKind = 'architecture' | 'er' | 'flow';
export type DataModelKind = 'relational' | 'cache' | 'event' | 'lineage';
export type NodeLodOverride = 'auto' | 'compact' | 'detail';
/**
 * 视图级显示模式（持久化于 views/*.view.yaml，默认 'standard' 省略不写盘）：
 * - 'compact'：精简模式（ER 仅表名 / 架构拓扑精简 / 时序脉络精简）
 * - 'standard'：标准模式（ER 仅关联字段 / 架构标准视图 / 时序标准交互）
 * - 'detail'：完整模式（ER 全部字段 / 架构完整规格 / 时序完整契约）
 * - 'auto'：自动模式（按画布缩放倍率动态切换 LOD）
 */
export type ViewDisplayMode = 'compact' | 'standard' | 'detail' | 'auto';
export type GroupTone = 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet';
export type AnchorSide = 'auto' | 'top' | 'right' | 'bottom' | 'left';
export type ViewStylePreset = 'engineering' | 'editorial' | 'sketch';
export type EdgeLabelStyle = 'inline' | 'pill' | 'hidden';
export type EdgeStrokeStyle = 'solid' | 'dashed' | 'dotted';
export type NodeStyleTone =
  | 'default'
  | 'emphasis'
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'violet'
  | 'rose';

/** 节点纯视觉样式覆写（仅持久化于 views/*.view.yaml，绝不污染 model/*.yaml） */
export interface NodeVisualStyle {
  tone?: NodeStyleTone;
  fillColor?: string;
  strokeColor?: string;
  cornerRadius?: number;
}

/** 连线纯视觉样式覆写（仅持久化于 views/*.view.yaml，绝不污染 model/*.yaml） */
export interface EdgeVisualStyle {
  color?: string;
  strokeStyle?: EdgeStrokeStyle;
  strokeWidth?: number;
  labelStyle?: EdgeLabelStyle;
}

/** 视图级纯视觉样式配置（仅持久化于 views/*.view.yaml） */
export interface ViewVisualStyle {
  preset?: ViewStylePreset;
  edgeLabelStyle?: EdgeLabelStyle;
  cornerRadius?: number;
  showColumnBands?: boolean;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NodeProjection {
  x: number;
  y: number;
  width?: number;
  height?: number;
  pinned?: boolean;
  collapsed?: boolean;
  lodOverride?: NodeLodOverride;
  style?: NodeVisualStyle;
}

export interface EdgeProjection {
  waypoints?: Point[];
  sourceAnchor?: AnchorSide;
  targetAnchor?: AnchorSide;
  labelRatio?: number;
  hidden?: boolean;
  style?: EdgeVisualStyle;
}

export interface VisualGroup {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  tone?: GroupTone;
  zIndex?: number;
}

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface ViewModeLayoutSnapshot {
  nodes: Record<string, NodeProjection>;
  edges?: Record<string, EdgeProjection>;
  visualGroups?: VisualGroup[];
}

export interface SequenceFoldedLifelineGroup {
  id: string;
  label: string;
  entityIds: string[];
}

export interface ViewDocument {
  schemaVersion: SchemaVersion;
  id: string;
  name: string;
  kind: ViewKind;
  /** 视图级显示模式（compact | standard | detail | auto；缺省为 standard） */
  displayMode?: ViewDisplayMode;
  /** 视图级纯视觉样式配置（预设风格、边标签样式、拐角圆角与交替泳道列背景） */
  style?: ViewVisualStyle;
  /** v0.12 数据模型视图子类型（仅当 kind === 'er' 时生效：关系表 ER / 缓存键空间 / 事件契约 / 跨存储数据流） */
  dataModelKind?: DataModelKind;
  rootEntityId?: string;
  autoRollupEdges?: boolean;
  consolidateEdges?: boolean;
  defaultFlowId?: string;
  /** v0.11 时序视图自定义生命线排列顺序（纯视觉排版，仅落盘于 views/*.view.yaml） */
  lifelineOrder?: string[];
  /** v0.21 时序视图折叠的参与者分组（纯视觉排版，将超过生命线阈值的下游参与者折叠为 REF 生命线） */
  foldedLifelineGroups?: SequenceFoldedLifelineGroup[];
  viewport?: ViewportState;
  nodes: Record<string, NodeProjection>;
  edges?: Record<string, EdgeProjection>;
  visualGroups?: VisualGroup[];
  /** 不同显示模式下各自保存的布局快照（仅存非当前激活模式的布局，切回时无损恢复） */
  modeLayouts?: Partial<Record<ViewDisplayMode, ViewModeLayoutSnapshot>>;
}

export interface WorkspaceConfig {
  schemaVersion: SchemaVersion;
  id: string;
  name: string;
  description?: string;
  defaultViewId: string;
  preferences: {
    theme: 'dark' | 'light';
    styleMode: 'engineering' | 'sketch';
    gridSize: number;
    /** 时序视图推荐生命线上限（默认 8，超出触发 W_CANVAS_SEQ_TOO_WIDE 或 compact 自动折叠） */
    maxSeqLifelines?: number;
    /** 时序视图推荐最大宽度像素（默认 2400） */
    maxSeqWidth?: number;
  };
}

// ----------------------------------------------------------------------------
// Architecture Fitness Rules Schema (v0.14 — `.arch/rules.yaml`)
// Governance constraints evaluated across UI Lint, CLI validate/rules, and MCP.
// ----------------------------------------------------------------------------

export type ArchitectureRuleKind =
  | 'forbid_relation'
  | 'require_fields'
  | 'forbid_cycle'
  | 'max_degree'
  | 'require_relation_policy';

export type ArchitectureRuleSeverity = 'error' | 'warning';
export type RuleDegreeDirection = 'in' | 'out' | 'total';
export type SecurityZone = 'public' | 'dmz' | 'internal' | 'restricted';

export interface EntityRuleSelector {
  kinds?: EntityKind[];
  ids?: string[];
  excludeIds?: string[];
  /** 匹配位于任意指定祖先（如 Domain / Database / Service）之下的实体（含防环保护） */
  parentIds?: string[];
  tiers?: Array<'P0' | 'P1' | 'P2'>;
  /** 匹配自身或所属祖先 Domain 处于指定安全域的实体 */
  securityZones?: SecurityZone[];
  /** 匹配名称或 ID 的子串/受限正则（区分大小写不敏感） */
  namePattern?: string;
}

export interface ArchitectureRule {
  id: string;
  name: string;
  description?: string;
  severity: ArchitectureRuleSeverity;
  /** 默认 true；序列化时省略 true */
  enabled?: boolean;
  kind: ArchitectureRuleKind;
  /** forbid_relation / require_relation_policy 源端选择器 */
  from?: EntityRuleSelector;
  /** forbid_relation / require_relation_policy 目标端选择器 */
  to?: EntityRuleSelector;
  /** require_fields / max_degree 目标实体选择器 */
  target?: EntityRuleSelector;
  /** forbid_cycle 图作用域选择器 */
  scope?: EntityRuleSelector;
  /** 适用的关系类型（留空表示全部关系类型） */
  relationKinds?: RelationKind[];
  /** 仅当源与目标归属不同顶层业务域（Domain）时生效 */
  crossDomainOnly?: boolean;
  /** forbid_relation 可选：仅禁止特定协议（不区分大小写） */
  protocols?: string[];
  /** require_fields 必填字段路径列表（如 summary, tech, spec.owner, spec.sla, spec.ttl） */
  requiredFields?: string[];
  /** max_degree 统计方向：in | out | total */
  direction?: RuleDegreeDirection;
  /** max_degree 允许的最大度数（含） */
  max?: number;
  /** require_relation_policy 允许的关系类型白名单 */
  allowedRelationKinds?: RelationKind[];
  /** require_relation_policy 允许的协议白名单（不区分大小写） */
  allowedProtocols?: string[];
  /** require_relation_policy 要求声明 timeoutMs */
  requireTimeoutMs?: boolean;
  /** require_relation_policy 允许的最大 timeoutMs 上限 */
  maxTimeoutMs?: number;
  /** require_relation_policy 要求声明非空 label */
  requireLabel?: boolean;
  /** 违规修复建议 */
  suggestion?: string;
}

export interface FitnessRuleViolation {
  ruleId: string;
  ruleName: string;
  ruleKind: ArchitectureRuleKind;
  severity: ArchitectureRuleSeverity;
  message: string;
  suggestion?: string;
  filePath: string;
  targetId?: string;
  relatedIds?: string[];
}

export interface FitnessRuleReport {
  ruleCount: number;
  enabledRuleCount: number;
  errorCount: number;
  warningCount: number;
  passed: boolean;
  violations: FitnessRuleViolation[];
}

export interface WorkspaceState {
  config: WorkspaceConfig;
  model: SemanticModel;
  views: Record<string, ViewDocument>;
  /** v0.14 架构契约治理规则（落盘于 .arch/rules.yaml，不污染 model/ 与 views/） */
  rules?: ArchitectureRule[];
}

// ----------------------------------------------------------------------------
// Diagnostics, Projection & Routing Derived Types
// ----------------------------------------------------------------------------

export type DiagnosticSeverity = 'error' | 'warning';

export type DiagnosticCode =
  | 'E_SCHEMA_VERSION'
  | 'E_YAML_SYNTAX'
  | 'E_YAML_EMPTY'
  | 'E_YAML_SHAPE'
  | 'E_INVALID_ID'
  | 'E_DUPLICATE_ID'
  | 'E_PARENT_CYCLE'
  | 'E_NODES_SHAPE'
  | 'E_EDGES_SHAPE'
  | 'E_INVALID_ENUM'
  | 'W_DANGLING_PARENT'
  | 'W_DANGLING_REL_REF'
  | 'W_DANGLING_VIEW_NODE'
  | 'W_DANGLING_VIEW_EDGE'
  | 'W_PARTITION_MISMATCH'
  | 'W_UNKNOWN_FIELD'
  | 'W_CANVAS_NODE_OVERLAP'
  | 'W_CANVAS_EDGE_CROSSES_CARD'
  | 'W_CANVAS_LABEL_OVERLAP'
  | 'W_CANVAS_NODE_OUTLIER'
  | 'W_CANVAS_L1_OVERCROWDED'
  | 'W_CANVAS_SEQ_NO_FLOW'
  | 'W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE'
  | 'W_CANVAS_SEQ_BACKWARD_FLOW'
  | 'W_CANVAS_SEQ_TOO_WIDE'
  | 'W_TEXT_BOM'
  | 'W_TEXT_REPLACEMENT_CHAR'
  | 'W_TEXT_NULL_BYTE'
  | 'W_TEXT_DOUBLE_ENCODING'
  | 'W_TEXT_LONG_LINE';

export interface DiagnosticItem {
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  message: string;
  filePath?: string;
  targetId?: string;
  cyclePath?: string[];
}

export interface ValidationReport {
  hasHardErrors: boolean;
  errors: DiagnosticItem[];
  warnings: DiagnosticItem[];
}

export type LodLevel = 'macro' | 'standard' | 'detail';

export interface ProjectionFilterOptions {
  enabledChannels?: RelationKind[];
  consolidateEdgesOverride?: boolean;
  activeFlowId?: string;
  activeFlowStepOrder?: number;
  /** v0.8 大图分层导览：折叠所有位于可见 Domain 内的后代组件，仅保留域级摘要与跨城上卷边 */
  domainSummaryMode?: boolean;
  egoFocus?: {
    entityId: string;
    hops: 1 | 2;
  };
}

export interface RenderedEdge {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  sourceMemberId?: string;
  targetMemberId?: string;
  kind: RelationKind;
  isRolledUp: boolean;
  isConsolidated: boolean;
  underlyingRelationIds: string[];
  protocols: string[];
  badgeText: string;
  cardinality?: Cardinality;
  hidden: boolean;
  dimmed: boolean;
  highlighted: boolean;
  flowStepOrders: number[];
}

export interface ProjectionResult {
  visibleNodeIds: string[];
  rawVisibleRelationCount: number;
  edges: RenderedEdge[];
  dimmedNodeIds: Set<string>;
  highlightedNodeIds: Set<string>;
  /** v0.8 域摘要折叠态下，各可见 Domain 聚合隐藏的后代组件数量 */
  collapsedDomainCounts?: Record<string, number>;
}

export type CrossingStyle = 'arc' | 'gap';

export interface RouterOptions {
  clearance: number;
  stubLength: number;
  bendPenalty: number;
  portSpacing: number;
  crossingStyle: CrossingStyle;
  /** v0.8 启用正交通道级边捆绑（共享走廊代价折减，降低高密度图折线交错） */
  trunkBundling?: boolean;
}

export interface BundledTrunkSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  edgeCount: number;
}

export interface SegmentCrossing {
  x: number;
  y: number;
  horizontalEdgeId: string;
  verticalEdgeId: string;
}

export interface RoutedEdgePath {
  edgeId: string;
  points: Point[];
  sourcePort: Point;
  targetPort: Point;
  sourceStub: Point;
  targetStub: Point;
  labelPoint: Point;
}

export interface RoutingResult {
  paths: Record<string, RoutedEdgePath>;
  crossings: SegmentCrossing[];
  /** v0.8 由 >= 2 条边共享的正交主干走廊线段 */
  bundledTrunks?: BundledTrunkSegment[];
  debug: {
    inflatedObstacles: Array<{ entityId: string; rect: Rect }>;
    gridX: number[];
    gridY: number[];
  };
}
