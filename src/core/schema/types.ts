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
  | 'external';

export type MemberKind = 'endpoint' | 'topic' | 'column';
export type ColumnConstraint = 'PK' | 'FK' | 'NN' | 'UQ' | 'IDX';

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

export interface FlowStep {
  order: number;
  relationId: string;
  branch?: 'main' | 'fallback' | 'async';
  note?: string;
}

export interface Flow {
  id: string;
  name: string;
  category?: string;
  criticality?: 'P0' | 'P1' | 'P2';
  trigger?: string;
  description?: string;
  steps: FlowStep[];
}

export interface SemanticModel {
  schemaVersion: SchemaVersion;
  entities: Record<string, Entity>;
  relations: Record<string, Relation>;
  flows: Record<string, Flow>;
}

// ----------------------------------------------------------------------------
// View Layer Schema (Pure Projection — zero semantic duplication)
// ----------------------------------------------------------------------------

export type ViewKind = 'architecture' | 'er' | 'flow';
export type NodeLodOverride = 'auto' | 'compact' | 'detail';
export type GroupTone = 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet';
export type AnchorSide = 'auto' | 'top' | 'right' | 'bottom' | 'left';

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
}

export interface EdgeProjection {
  waypoints?: Point[];
  sourceAnchor?: AnchorSide;
  targetAnchor?: AnchorSide;
  labelRatio?: number;
  hidden?: boolean;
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

export interface ViewDocument {
  schemaVersion: SchemaVersion;
  id: string;
  name: string;
  kind: ViewKind;
  rootEntityId?: string;
  autoRollupEdges?: boolean;
  consolidateEdges?: boolean;
  defaultFlowId?: string;
  viewport?: ViewportState;
  nodes: Record<string, NodeProjection>;
  edges?: Record<string, EdgeProjection>;
  visualGroups?: VisualGroup[];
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
  };
}

export interface WorkspaceState {
  config: WorkspaceConfig;
  model: SemanticModel;
  views: Record<string, ViewDocument>;
}

// ----------------------------------------------------------------------------
// Diagnostics, Projection & Routing Derived Types
// ----------------------------------------------------------------------------

export type DiagnosticSeverity = 'error' | 'warning';

export type DiagnosticCode =
  | 'E_SCHEMA_VERSION'
  | 'E_YAML_SYNTAX'
  | 'E_INVALID_ID'
  | 'E_DUPLICATE_ID'
  | 'E_PARENT_CYCLE'
  | 'W_DANGLING_PARENT'
  | 'W_DANGLING_REL_REF'
  | 'W_DANGLING_VIEW_NODE'
  | 'W_DANGLING_VIEW_EDGE'
  | 'W_PARTITION_MISMATCH';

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
}

export type CrossingStyle = 'arc' | 'gap';

export interface RouterOptions {
  clearance: number;
  stubLength: number;
  bendPenalty: number;
  portSpacing: number;
  crossingStyle: CrossingStyle;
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
  debug: {
    inflatedObstacles: Array<{ entityId: string; rect: Rect }>;
    gridX: number[];
    gridY: number[];
  };
}
