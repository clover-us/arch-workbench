import yaml from 'js-yaml';
import {
  isDataSchemaEntityKind,
  SUPPORTED_SCHEMA_VERSION,
  WORKSPACE_FILE_PATHS,
} from '../schema/constants';
import type {
  AdrStatus,
  AnchorSide,
  ArchitectureDecisionRecord,
  BaseEntity,
  CacheKeySpec,
  CacheSpec,
  Cardinality,
  ColumnConstraint,
  ComponentSpec,
  ContractField,
  DatabaseSpec,
  DataModelKind,
  DiagnosticItem,
  DomainSpec,
  EdgeLabelStyle,
  EdgeProjection,
  EdgeStrokeStyle,
  EdgeVisualStyle,
  EndpointRef,
  Entity,
  EntityKind,
  EntityMember,
  EntityOverlayPatch,
  EnvironmentOverlay,
  EventSchemaSpec,
  ExternalLink,
  ExternalSpec,
  Flow,
  FlowLoopKind,
  FlowStep,
  FlowStepLoop,
  GatewaySpec,
  GroupTone,
  MemberKind,
  NodeLodOverride,
  NodeProjection,
  NodeStyleTone,
  NodeVisualStyle,
  Point,
  QueueSpec,
  Relation,
  RelationKind,
  ServiceSpec,
  TableSpec,
  ViewDocument,
  ViewDisplayMode,
  ViewKind,
  ViewModeLayoutSnapshot,
  ViewStylePreset,
  ViewVisualStyle,
  VisualGroup,
  WorkspaceConfig,
  WorkspaceState,
} from '../schema/types';
import type { FileDiffLine } from '../storage/adapter';
import {
  parseArchitectureRulesYaml,
  serializeArchitectureRulesYaml,
} from './fitnessRules';

export type SerializedWorkspaceFiles = Record<string, string>;

export interface DeserializeWorkspaceResult {
  workspace: WorkspaceState;
  rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'>;
  diagnostics: DiagnosticItem[];
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedKeys<T>(record: Record<string, T>): string[] {
  return Object.keys(record).sort(compareAscii);
}

function roundInt(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

function roundTwoDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function dumpDeterministicYaml(data: unknown): string {
  const raw = yaml.dump(data, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    noCompatMode: true,
    quotingType: '"',
    forceQuotes: false,
    sortKeys: false,
  });
  return `${raw.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeSpecObject(spec: object | undefined): Record<string, unknown> | undefined {
  if (spec === undefined) return undefined;
  const entries = Object.entries(spec).sort(([a], [b]) => compareAscii(a, b));
  const out: Record<string, unknown> = {};
  for (const [key, val] of entries) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      if (val.length === 0) continue;
      out[key] = val.map((item) => (Array.isArray(item) ? [...item] : item));
    } else {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeMeta(meta: Record<string, string> | undefined): Record<string, string> | undefined {
  if (meta === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const key of sortedKeys(meta)) {
    const val = meta[key];
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeContractField(field: ContractField): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: field.name,
    type: field.type,
  };
  if (field.required === true) {
    out['required'] = true;
  }
  if (field.repeated === true) {
    out['repeated'] = true;
  }
  if (field.description !== undefined && field.description !== '') {
    out['description'] = field.description;
  }
  return out;
}

function normalizeMember(member: EntityMember): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: member.id,
    name: member.name,
    kind: member.kind,
  };
  if (member.dataType !== undefined && member.dataType !== '') {
    out['dataType'] = member.dataType;
  }
  if (member.constraints !== undefined && member.constraints.length > 0) {
    out['constraints'] = [...member.constraints];
  }
  if (member.defaultValue !== undefined) {
    out['defaultValue'] = member.defaultValue;
  }
  if (member.sensitive === true) {
    out['sensitive'] = true;
  }
  if (member.idempotent === true) {
    out['idempotent'] = true;
  }
  if (member.partitions !== undefined) {
    out['partitions'] = roundInt(member.partitions);
  }
  if (member.description !== undefined && member.description !== '') {
    out['description'] = member.description;
  }
  if (member.contractRef !== undefined && member.contractRef !== '') {
    out['contractRef'] = member.contractRef;
  }
  if (member.requestFields !== undefined && member.requestFields.length > 0) {
    out['requestFields'] = member.requestFields.map(normalizeContractField);
  }
  if (member.responseFields !== undefined && member.responseFields.length > 0) {
    out['responseFields'] = member.responseFields.map(normalizeContractField);
  }
  return out;
}

/**
 * 严格白名单序列化单个 Entity（杜绝任何视觉/排版字段渗入 model/*.yaml）
 */
function normalizeEntityBody(entity: Entity): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: entity.kind,
    name: entity.name,
  };
  if (entity.parentId !== undefined && entity.parentId !== '') {
    out['parentId'] = entity.parentId;
  }
  if (entity.summary !== undefined && entity.summary !== '') {
    out['summary'] = entity.summary;
  }
  if (entity.tech !== undefined && entity.tech.length > 0) {
    out['tech'] = [...entity.tech];
  }
  const normalizedSpec = normalizeSpecObject(entity.spec);
  if (normalizedSpec !== undefined) {
    out['spec'] = normalizedSpec;
  }
  if (entity.members !== undefined && entity.members.length > 0) {
    out['members'] = entity.members.map(normalizeMember);
  }
  if (entity.tags !== undefined && entity.tags.length > 0) {
    out['tags'] = [...entity.tags];
  }
  if (entity.links !== undefined && entity.links.length > 0) {
    out['links'] = entity.links.map((link) => ({
      label: link.label,
      url: link.url,
    }));
  }
  const normalizedMeta = normalizeMeta(entity.meta);
  if (normalizedMeta !== undefined) {
    out['meta'] = normalizedMeta;
  }
  return out;
}

function normalizeEndpointRef(ref: EndpointRef): Record<string, unknown> {
  const out: Record<string, unknown> = {
    entityId: ref.entityId,
  };
  if (ref.memberId !== undefined && ref.memberId !== '') {
    out['memberId'] = ref.memberId;
  }
  return out;
}

function normalizeRelationBody(rel: Relation): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: rel.kind,
    source: normalizeEndpointRef(rel.source),
    target: normalizeEndpointRef(rel.target),
  };
  if (rel.protocol !== undefined && rel.protocol !== '') {
    out['protocol'] = rel.protocol;
  }
  if (rel.label !== undefined && rel.label !== '') {
    out['label'] = rel.label;
  }
  if (rel.timeoutMs !== undefined) {
    out['timeoutMs'] = roundInt(rel.timeoutMs);
  }
  if (rel.retryable === true) {
    out['retryable'] = true;
  }
  if (rel.bidirectional === true) {
    out['bidirectional'] = true;
  }
  if (rel.cardinality !== undefined) {
    out['cardinality'] = rel.cardinality;
  }
  if (rel.description !== undefined && rel.description !== '') {
    out['description'] = rel.description;
  }
  return out;
}

function normalizeFlowStep(step: FlowStep): Record<string, unknown> {
  const out: Record<string, unknown> = {
    order: roundInt(step.order),
    relationId: step.relationId,
  };
  if (step.memberId !== undefined && step.memberId !== '') {
    out['memberId'] = step.memberId;
  }
  if (step.subFlowId !== undefined && step.subFlowId !== '') {
    out['subFlowId'] = step.subFlowId;
  }
  if (step.branch !== undefined) {
    out['branch'] = step.branch;
  }
  if (step.loop !== undefined) {
    const loopObj: Record<string, unknown> = { kind: step.loop.kind };
    if (step.loop.over !== undefined && step.loop.over !== '') {
      loopObj['over'] = step.loop.over;
    }
    if (step.loop.maxAttempts !== undefined) {
      loopObj['maxAttempts'] = roundInt(step.loop.maxAttempts);
    }
    out['loop'] = loopObj;
  }
  if (step.condition !== undefined && step.condition !== '') {
    out['condition'] = step.condition;
  }
  if (step.payloadSummary !== undefined && step.payloadSummary !== '') {
    out['payloadSummary'] = step.payloadSummary;
  }
  if (step.note !== undefined && step.note !== '') {
    out['note'] = step.note;
  }
  return out;
}

function normalizeAdrBody(adr: ArchitectureDecisionRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {
    title: adr.title,
    status: adr.status,
    date: adr.date,
  };
  if (adr.deciders !== undefined && adr.deciders.length > 0) {
    out['deciders'] = [...adr.deciders];
  }
  out['context'] = adr.context;
  out['decision'] = adr.decision;
  if (adr.consequences !== undefined && adr.consequences !== '') {
    out['consequences'] = adr.consequences;
  }
  if (adr.entityIds !== undefined && adr.entityIds.length > 0) {
    out['entityIds'] = [...adr.entityIds].sort(compareAscii);
  }
  if (adr.relationIds !== undefined && adr.relationIds.length > 0) {
    out['relationIds'] = [...adr.relationIds].sort(compareAscii);
  }
  if (adr.supersededBy !== undefined && adr.supersededBy !== '') {
    out['supersededBy'] = adr.supersededBy;
  }
  return out;
}

function normalizeOverlayDocument(
  overlay: EnvironmentOverlay,
  schemaVersion: WorkspaceState['model']['schemaVersion'],
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schemaVersion,
    id: overlay.id,
    name: overlay.name,
  };
  if (overlay.description !== undefined && overlay.description !== '') {
    out['description'] = overlay.description;
  }
  const overrides: Record<string, Record<string, unknown>> = {};
  for (const eid of sortedKeys(overlay.entityOverrides)) {
    const patch = overlay.entityOverrides[eid];
    if (patch === undefined) continue;
    const pObj: Record<string, unknown> = {};
    if (patch.summary !== undefined && patch.summary !== '') pObj['summary'] = patch.summary;
    if (patch.tech !== undefined && patch.tech.length > 0) pObj['tech'] = [...patch.tech];
    if (patch.replicas !== undefined) pObj['replicas'] = roundInt(patch.replicas);
    if (patch.disabled === true) pObj['disabled'] = true;
    if (patch.spec !== undefined) {
      const specNorm: Record<string, string | number | boolean> = {};
      for (const sk of sortedKeys(patch.spec)) {
        const sv = patch.spec[sk];
        if (sv !== undefined) specNorm[sk] = sv;
      }
      if (Object.keys(specNorm).length > 0) pObj['spec'] = specNorm;
    }
    if (Object.keys(pObj).length > 0) {
      overrides[eid] = pObj;
    }
  }
  out['entityOverrides'] = overrides;
  return out;
}

function normalizeFlowBody(flow: Flow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: flow.name,
  };
  if (flow.entryPoint !== undefined) {
    const ep: Record<string, unknown> = { entityId: flow.entryPoint.entityId };
    if (flow.entryPoint.memberId !== undefined && flow.entryPoint.memberId !== '') {
      ep['memberId'] = flow.entryPoint.memberId;
    }
    out['entryPoint'] = ep;
  }
  if (flow.category !== undefined && flow.category !== '') {
    out['category'] = flow.category;
  }
  if (flow.criticality !== undefined) {
    out['criticality'] = flow.criticality;
  }
  if (flow.trigger !== undefined && flow.trigger !== '') {
    out['trigger'] = flow.trigger;
  }
  if (flow.description !== undefined && flow.description !== '') {
    out['description'] = flow.description;
  }
  out['steps'] = flow.steps.map(normalizeFlowStep);
  return out;
}

const VALID_VIEW_STYLE_PRESETS = new Set<ViewStylePreset>(['engineering', 'editorial', 'sketch']);
const VALID_EDGE_LABEL_STYLES = new Set<EdgeLabelStyle>(['inline', 'pill', 'hidden']);
const VALID_EDGE_STROKE_STYLES = new Set<EdgeStrokeStyle>(['solid', 'dashed', 'dotted']);
const VALID_NODE_STYLE_TONES = new Set<NodeStyleTone>([
  'default',
  'emphasis',
  'blue',
  'emerald',
  'amber',
  'violet',
  'rose',
]);

function normalizeNodeVisualStyle(style: NodeVisualStyle | undefined): Record<string, unknown> | undefined {
  if (style === undefined) return undefined;
  const out: Record<string, unknown> = {};
  if (style.tone !== undefined && style.tone !== 'default' && VALID_NODE_STYLE_TONES.has(style.tone)) {
    out['tone'] = style.tone;
  }
  if (style.fillColor !== undefined && style.fillColor.trim() !== '') {
    out['fillColor'] = style.fillColor.trim();
  }
  if (style.strokeColor !== undefined && style.strokeColor.trim() !== '') {
    out['strokeColor'] = style.strokeColor.trim();
  }
  if (style.cornerRadius !== undefined && Number.isFinite(style.cornerRadius)) {
    out['cornerRadius'] = Math.max(0, Math.min(32, roundInt(style.cornerRadius)));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeEdgeVisualStyle(style: EdgeVisualStyle | undefined): Record<string, unknown> | undefined {
  if (style === undefined) return undefined;
  const out: Record<string, unknown> = {};
  if (style.color !== undefined && style.color.trim() !== '') {
    out['color'] = style.color.trim();
  }
  if (style.strokeStyle !== undefined && VALID_EDGE_STROKE_STYLES.has(style.strokeStyle)) {
    out['strokeStyle'] = style.strokeStyle;
  }
  if (style.strokeWidth !== undefined && Number.isFinite(style.strokeWidth)) {
    out['strokeWidth'] = Math.max(1, Math.min(6, roundTwoDecimals(style.strokeWidth)));
  }
  if (style.labelStyle !== undefined && VALID_EDGE_LABEL_STYLES.has(style.labelStyle)) {
    out['labelStyle'] = style.labelStyle;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeViewVisualStyle(style: ViewVisualStyle | undefined): Record<string, unknown> | undefined {
  if (style === undefined) return undefined;
  const out: Record<string, unknown> = {};
  if (style.preset !== undefined && VALID_VIEW_STYLE_PRESETS.has(style.preset)) {
    out['preset'] = style.preset;
  }
  if (style.edgeLabelStyle !== undefined && VALID_EDGE_LABEL_STYLES.has(style.edgeLabelStyle)) {
    out['edgeLabelStyle'] = style.edgeLabelStyle;
  }
  if (style.cornerRadius !== undefined && Number.isFinite(style.cornerRadius)) {
    out['cornerRadius'] = Math.max(0, Math.min(24, roundInt(style.cornerRadius)));
  }
  if (style.showColumnBands === true) {
    out['showColumnBands'] = true;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeNodeProjection(node: NodeProjection): Record<string, unknown> {
  const out: Record<string, unknown> = {
    x: roundInt(node.x),
    y: roundInt(node.y),
  };
  if (node.width !== undefined) {
    out['width'] = roundInt(node.width);
  }
  if (node.height !== undefined) {
    out['height'] = roundInt(node.height);
  }
  if (node.pinned === true) {
    out['pinned'] = true;
  }
  if (node.collapsed === true) {
    out['collapsed'] = true;
  }
  if (node.lodOverride !== undefined && node.lodOverride !== 'auto') {
    out['lodOverride'] = node.lodOverride;
  }
  const style = normalizeNodeVisualStyle(node.style);
  if (style !== undefined) {
    out['style'] = style;
  }
  return out;
}

function normalizeEdgeProjection(edge: EdgeProjection): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (edge.waypoints !== undefined && edge.waypoints.length > 0) {
    out['waypoints'] = edge.waypoints.map((pt) => ({
      x: roundInt(pt.x),
      y: roundInt(pt.y),
    }));
  }
  if (edge.sourceAnchor !== undefined && edge.sourceAnchor !== 'auto') {
    out['sourceAnchor'] = edge.sourceAnchor;
  }
  if (edge.targetAnchor !== undefined && edge.targetAnchor !== 'auto') {
    out['targetAnchor'] = edge.targetAnchor;
  }
  if (edge.labelRatio !== undefined) {
    const ratio = roundTwoDecimals(edge.labelRatio);
    if (ratio !== 0.5) {
      out['labelRatio'] = ratio;
    }
  }
  if (edge.hidden === true) {
    out['hidden'] = true;
  }
  const style = normalizeEdgeVisualStyle(edge.style);
  if (style !== undefined) {
    out['style'] = style;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeVisualGroup(group: VisualGroup): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: group.id,
    title: group.title,
    x: roundInt(group.x),
    y: roundInt(group.y),
    width: roundInt(group.width),
    height: roundInt(group.height),
  };
  if (group.tone !== undefined && group.tone !== 'neutral') {
    out['tone'] = group.tone;
  }
  if (group.zIndex !== undefined && group.zIndex !== 0) {
    out['zIndex'] = roundInt(group.zIndex);
  }
  return out;
}

/**
 * 严格白名单序列化 ViewDocument：
 * - 严禁写入 viewport（瞬态浏览态绝不落盘）
 * - 严禁写入任何语义层字段
 */
function normalizeViewDocument(view: ViewDocument): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schemaVersion: view.schemaVersion,
    id: view.id,
    name: view.name,
    kind: view.kind,
  };
  if (view.displayMode !== undefined && view.displayMode !== 'standard') {
    out['displayMode'] = view.displayMode;
  }
  const viewStyle = normalizeViewVisualStyle(view.style);
  if (viewStyle !== undefined) {
    out['style'] = viewStyle;
  }
  if (view.rootEntityId !== undefined && view.rootEntityId !== '') {
    out['rootEntityId'] = view.rootEntityId;
  }
  if (view.autoRollupEdges !== undefined) {
    out['autoRollupEdges'] = view.autoRollupEdges;
  }
  if (view.consolidateEdges !== undefined) {
    out['consolidateEdges'] = view.consolidateEdges;
  }
  if (view.defaultFlowId !== undefined && view.defaultFlowId !== '') {
    out['defaultFlowId'] = view.defaultFlowId;
  }
  if (view.dataModelKind !== undefined) {
    out['dataModelKind'] = view.dataModelKind;
  }
  if (view.lifelineOrder !== undefined && view.lifelineOrder.length > 0) {
    out['lifelineOrder'] = [...view.lifelineOrder];
  }
  if (view.foldedLifelineGroups !== undefined && view.foldedLifelineGroups.length > 0) {
    out['foldedLifelineGroups'] = view.foldedLifelineGroups
      .filter((g) => g.id.trim() !== '' && g.entityIds.length > 0)
      .map((g) => ({
        id: g.id.trim(),
        label: g.label.trim() || g.id.trim(),
        entityIds: [...g.entityIds],
      }));
  }

  const normalizedNodes: Record<string, Record<string, unknown>> = {};
  for (const nodeId of sortedKeys(view.nodes)) {
    const node = view.nodes[nodeId];
    if (node === undefined) continue;
    normalizedNodes[nodeId] = normalizeNodeProjection(node);
  }
  out['nodes'] = normalizedNodes;

  if (view.edges !== undefined) {
    const normalizedEdges: Record<string, Record<string, unknown>> = {};
    for (const edgeKey of sortedKeys(view.edges)) {
      const edge = view.edges[edgeKey];
      if (edge === undefined) continue;
      const cleaned = normalizeEdgeProjection(edge);
      if (cleaned !== undefined) {
        normalizedEdges[edgeKey] = cleaned;
      }
    }
    if (Object.keys(normalizedEdges).length > 0) {
      out['edges'] = normalizedEdges;
    }
  }

  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    out['visualGroups'] = view.visualGroups.map(normalizeVisualGroup);
  }

  if (view.modeLayouts !== undefined) {
    const activeMode: ViewDisplayMode = view.displayMode ?? 'standard';
    const normalizedModeLayouts: Record<string, Record<string, unknown>> = {};
    for (const modeKey of sortedKeys(view.modeLayouts)) {
      if (!isViewDisplayMode(modeKey) || modeKey === activeMode) continue;
      const snap = view.modeLayouts[modeKey];
      if (snap === undefined) continue;
      const snapOut: Record<string, unknown> = {};
      const snapNodes: Record<string, Record<string, unknown>> = {};
      for (const nodeId of sortedKeys(snap.nodes)) {
        const node = snap.nodes[nodeId];
        if (node === undefined) continue;
        snapNodes[nodeId] = normalizeNodeProjection(node);
      }
      snapOut['nodes'] = snapNodes;
      if (snap.edges !== undefined) {
        const snapEdges: Record<string, Record<string, unknown>> = {};
        for (const edgeKey of sortedKeys(snap.edges)) {
          const edge = snap.edges[edgeKey];
          if (edge === undefined) continue;
          const cleaned = normalizeEdgeProjection(edge);
          if (cleaned !== undefined) snapEdges[edgeKey] = cleaned;
        }
        if (Object.keys(snapEdges).length > 0) {
          snapOut['edges'] = snapEdges;
        }
      }
      if (snap.visualGroups !== undefined && snap.visualGroups.length > 0) {
        snapOut['visualGroups'] = snap.visualGroups.map(normalizeVisualGroup);
      }
      normalizedModeLayouts[modeKey] = snapOut;
    }
    if (Object.keys(normalizedModeLayouts).length > 0) {
      out['modeLayouts'] = normalizedModeLayouts;
    }
  }

  return out;
}

function normalizeWorkspaceConfig(config: WorkspaceConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schemaVersion: config.schemaVersion,
    id: config.id,
    name: config.name,
  };
  if (config.description !== undefined && config.description !== '') {
    out['description'] = config.description;
  }
  out['defaultViewId'] = config.defaultViewId;
  const prefsOut: Record<string, unknown> = {
    theme: config.preferences.theme,
    styleMode: config.preferences.styleMode,
    gridSize: roundInt(config.preferences.gridSize),
  };
  if (
    config.preferences.maxSeqLifelines !== undefined &&
    Number.isFinite(config.preferences.maxSeqLifelines) &&
    roundInt(config.preferences.maxSeqLifelines) !== 8
  ) {
    prefsOut['maxSeqLifelines'] = Math.max(2, roundInt(config.preferences.maxSeqLifelines));
  }
  if (
    config.preferences.maxSeqWidth !== undefined &&
    Number.isFinite(config.preferences.maxSeqWidth) &&
    roundInt(config.preferences.maxSeqWidth) !== 2400
  ) {
    prefsOut['maxSeqWidth'] = Math.max(600, roundInt(config.preferences.maxSeqWidth));
  }
  out['preferences'] = prefsOut;
  return out;
}

/**
 * 序列化缓存：以「模型子对象引用」为键复用上一次生成的 YAML 文本。
 *
 * 工作区命令走不可变更新（applyPatchOps 只替换被修改的实体/视图对象），
 * 因此未被改动的子对象引用保持不变。持久化时命中缓存即可跳过对应文件的
 * 重排序与 YAML dump——拖拽/改视图不再重复序列化全部实体，实体编辑也不再
 * 重复序列化其他视图。
 *
 * 前提：传入的源对象必须是不可变引用（引擎内部保证）。一旦就地修改源对象，
 * 缓存会返回过期文本，因此该缓存只在写盘入口（NativeFs/VirtualFs）使用。
 */
export interface WorkspaceSerializeCache {
  readonly entries: WeakMap<
    object,
    Map<string, { readonly schemaVersion: string; readonly value: unknown }>
  >;
}

export function createWorkspaceSerializeCache(): WorkspaceSerializeCache {
  return { entries: new WeakMap() };
}

function cacheComputed<T>(
  cache: WorkspaceSerializeCache | undefined,
  source: object,
  key: string,
  schemaVersion: string,
  build: () => T,
): T {
  if (cache === undefined) return build();
  let perSource = cache.entries.get(source);
  if (perSource === undefined) {
    perSource = new Map();
    cache.entries.set(source, perSource);
  }
  const cached = perSource.get(key);
  if (cached !== undefined && cached.schemaVersion === schemaVersion) {
    return cached.value as T;
  }
  const value = build();
  perSource.set(key, { schemaVersion, value });
  return value;
}

function serializeCached(
  cache: WorkspaceSerializeCache | undefined,
  source: object,
  key: string,
  schemaVersion: string,
  build: () => string,
): string {
  return cacheComputed(cache, source, key, schemaVersion, build);
}

/**
 * 按 SPEC-v0.3 确定性规则将 WorkspaceState 序列化为 .arch/ 分区文件字典：
 * - UTF-8 无 BOM + LF 换行 + 末尾单换行 + 2 空格缩进 + 禁用 YAML 锚点
 * - 所有 Map 键 ASCII 升序；members/steps/waypoints 保序
 * - 坐标与尺寸取整、labelRatio 保留 2 位小数、默认值省略、viewport 绝不落盘
 * - 严格分区：kind !== 'table' -> model/entities.yaml；kind === 'table' -> model/schemas.yaml
 */
export function serializeWorkspace(
  workspace: WorkspaceState,
  cache?: WorkspaceSerializeCache,
): SerializedWorkspaceFiles {
  const files: SerializedWorkspaceFiles = {};

  // 1. workspace.yaml
  files[WORKSPACE_FILE_PATHS.WORKSPACE] = serializeCached(
    cache,
    workspace.config,
    'workspace',
    workspace.config.schemaVersion,
    () => dumpDeterministicYaml(normalizeWorkspaceConfig(workspace.config)),
  );

  // 2. model/entities.yaml & model/schemas.yaml（严格分区 + ASCII 升序）
  //    两个文件共享同一个实体遍历，按 entities 引用整体缓存，视图编辑时直接复用。
  const entityFiles = cacheComputed(
    cache,
    workspace.model.entities,
    'entity-partition-files',
    workspace.model.schemaVersion,
    () => {
      const nonTableEntities: Record<string, Record<string, unknown>> = {};
      const tableEntities: Record<string, Record<string, unknown>> = {};

      for (const entityId of sortedKeys(workspace.model.entities)) {
        const entity = workspace.model.entities[entityId];
        if (entity === undefined) continue;
        const body = normalizeEntityBody(entity);
        if (isDataSchemaEntityKind(entity.kind)) {
          tableEntities[entityId] = body;
        } else {
          nonTableEntities[entityId] = body;
        }
      }

      return {
        entities: dumpDeterministicYaml({
          schemaVersion: workspace.model.schemaVersion,
          entities: nonTableEntities,
        }),
        schemas: dumpDeterministicYaml({
          schemaVersion: workspace.model.schemaVersion,
          entities: tableEntities,
        }),
      };
    },
  );

  files[WORKSPACE_FILE_PATHS.ENTITIES] = entityFiles.entities;
  files[WORKSPACE_FILE_PATHS.SCHEMAS] = entityFiles.schemas;

  // 3. model/relations.yaml
  files[WORKSPACE_FILE_PATHS.RELATIONS] = serializeCached(
    cache,
    workspace.model.relations,
    'relations',
    workspace.model.schemaVersion,
    () => {
      const normalizedRelations: Record<string, Record<string, unknown>> = {};
      for (const relId of sortedKeys(workspace.model.relations)) {
        const rel = workspace.model.relations[relId];
        if (rel === undefined) continue;
        normalizedRelations[relId] = normalizeRelationBody(rel);
      }
      return dumpDeterministicYaml({
        schemaVersion: workspace.model.schemaVersion,
        relations: normalizedRelations,
      });
    },
  );

  // 4. model/flows.yaml
  files[WORKSPACE_FILE_PATHS.FLOWS] = serializeCached(
    cache,
    workspace.model.flows,
    'flows',
    workspace.model.schemaVersion,
    () => {
      const normalizedFlows: Record<string, Record<string, unknown>> = {};
      for (const flowId of sortedKeys(workspace.model.flows)) {
        const flow = workspace.model.flows[flowId];
        if (flow === undefined) continue;
        normalizedFlows[flowId] = normalizeFlowBody(flow);
      }
      return dumpDeterministicYaml({
        schemaVersion: workspace.model.schemaVersion,
        flows: normalizedFlows,
      });
    },
  );

  // 4.5. model/adrs.yaml（仅在存在 ADR 时输出，保持现存 v0.2 零冗余文件）
  if (workspace.model.adrs !== undefined && Object.keys(workspace.model.adrs).length > 0) {
    const adrs = workspace.model.adrs;
    files[WORKSPACE_FILE_PATHS.ADRS] = serializeCached(
      cache,
      adrs,
      'adrs',
      workspace.model.schemaVersion,
      () => {
        const normalizedAdrs: Record<string, Record<string, unknown>> = {};
        for (const adrId of sortedKeys(adrs)) {
          const adr = adrs[adrId];
          if (adr === undefined) continue;
          normalizedAdrs[adrId] = normalizeAdrBody(adr);
        }
        return dumpDeterministicYaml({
          schemaVersion: workspace.model.schemaVersion,
          adrs: normalizedAdrs,
        });
      },
    );
  }

  // 4.6. model/overlays/<env>.yaml（仅在存在 Overlay 时输出）
  if (workspace.model.overlays !== undefined && Object.keys(workspace.model.overlays).length > 0) {
    for (const envId of sortedKeys(workspace.model.overlays)) {
      const overlay = workspace.model.overlays[envId];
      if (overlay === undefined) continue;
      files[WORKSPACE_FILE_PATHS.overlayPath(overlay.id)] = serializeCached(
        cache,
        overlay,
        `overlay:${overlay.id}`,
        workspace.model.schemaVersion,
        () =>
          dumpDeterministicYaml(
            normalizeOverlayDocument(overlay, workspace.model.schemaVersion),
          ),
      );
    }
  }

  // 5. views/<view-id>.view.yaml
  for (const viewId of sortedKeys(workspace.views)) {
    const view = workspace.views[viewId];
    if (view === undefined) continue;
    files[WORKSPACE_FILE_PATHS.viewPath(view.id)] = serializeCached(
      cache,
      view,
      `view:${view.id}`,
      view.schemaVersion,
      () => dumpDeterministicYaml(normalizeViewDocument(view)),
    );
  }

  // 6. rules.yaml（v0.14 架构契约规则：仅在存在规则时输出，保持零冗余文件且不脏写 model/ 与 views/）
  if (workspace.rules !== undefined && workspace.rules.length > 0) {
    const rules = workspace.rules;
    files[WORKSPACE_FILE_PATHS.RULES] = serializeCached(
      cache,
      rules,
      'rules',
      workspace.config.schemaVersion,
      () => serializeArchitectureRulesYaml(rules, workspace.config.schemaVersion),
    );
  }

  return files;
}

// ----------------------------------------------------------------------------
// Deserialization Helpers (zero any, zero `as` casts, strict runtime narrowing)
// ----------------------------------------------------------------------------

function isEntityKind(value: string): value is EntityKind {
  switch (value) {
    case 'domain':
    case 'gateway':
    case 'service':
    case 'component':
    case 'database':
    case 'cache':
    case 'queue':
    case 'table':
    case 'cache_key':
    case 'event_schema':
    case 'external':
      return true;
    default:
      return false;
  }
}

function isMemberKind(value: string): value is MemberKind {
  return value === 'endpoint' || value === 'topic' || value === 'column';
}

function isColumnConstraint(value: string): value is ColumnConstraint {
  return (
    value === 'PK' ||
    value === 'FK' ||
    value === 'NN' ||
    value === 'UQ' ||
    value === 'IDX'
  );
}

function isRelationKind(value: string): value is RelationKind {
  return (
    value === 'sync' ||
    value === 'async' ||
    value === 'data_rw' ||
    value === 'foreign_key' ||
    value === 'depends'
  );
}

function isCardinality(value: string): value is Cardinality {
  return value === '1:1' || value === '1:N' || value === 'N:1' || value === 'N:M';
}

function isViewKind(value: string): value is ViewKind {
  return value === 'architecture' || value === 'er' || value === 'flow';
}

function isDataModelKind(value: string): value is DataModelKind {
  return (
    value === 'relational' || value === 'cache' || value === 'event' || value === 'lineage'
  );
}

function isNodeLodOverride(value: string): value is NodeLodOverride {
  return value === 'auto' || value === 'compact' || value === 'detail';
}

function isViewDisplayMode(value: string): value is ViewDisplayMode {
  return (
    value === 'compact' ||
    value === 'standard' ||
    value === 'detail' ||
    value === 'auto'
  );
}

function isAnchorSide(value: string): value is AnchorSide {
  return (
    value === 'auto' ||
    value === 'top' ||
    value === 'right' ||
    value === 'bottom' ||
    value === 'left'
  );
}

function isGroupTone(value: string): value is GroupTone {
  return (
    value === 'neutral' ||
    value === 'blue' ||
    value === 'emerald' ||
    value === 'amber' ||
    value === 'rose' ||
    value === 'violet'
  );
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === 'string' ? v : undefined;
}

function readNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function readBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  return typeof v === 'boolean' ? v : undefined;
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const v = obj[key];
  if (!Array.isArray(v)) return undefined;
  return v.filter((item): item is string => typeof item === 'string');
}

const ALLOWED_WORKSPACE_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'description',
  'defaultViewId',
  'preferences',
]);
const ALLOWED_ENTITY_FILE_KEYS = new Set(['schemaVersion', 'entities']);
const ALLOWED_RELATION_FILE_KEYS = new Set(['schemaVersion', 'relations']);
const ALLOWED_FLOW_FILE_KEYS = new Set(['schemaVersion', 'flows']);
const ALLOWED_ADR_FILE_KEYS = new Set(['schemaVersion', 'adrs']);
const ALLOWED_OVERLAY_FILE_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'description',
  'entityOverrides',
]);
const ALLOWED_ENTITY_KEYS = new Set([
  'id',
  'kind',
  'name',
  'parentId',
  'summary',
  'tech',
  'spec',
  'members',
  'tags',
  'links',
  'meta',
]);
const ALLOWED_MEMBER_KEYS = new Set([
  'id',
  'name',
  'kind',
  'dataType',
  'constraints',
  'defaultValue',
  'sensitive',
  'idempotent',
  'partitions',
  'description',
  'contractRef',
  'requestFields',
  'responseFields',
]);
const ALLOWED_RELATION_KEYS = new Set([
  'id',
  'kind',
  'source',
  'target',
  'protocol',
  'label',
  'timeoutMs',
  'retryable',
  'bidirectional',
  'cardinality',
  'description',
]);
const ALLOWED_FLOW_KEYS = new Set([
  'id',
  'name',
  'entryPoint',
  'category',
  'criticality',
  'trigger',
  'description',
  'steps',
]);
const ALLOWED_FLOW_STEP_KEYS = new Set([
  'order',
  'relationId',
  'memberId',
  'subFlowId',
  'branch',
  'loop',
  'condition',
  'payloadSummary',
  'note',
]);
const ALLOWED_ADR_KEYS = new Set([
  'id',
  'title',
  'status',
  'date',
  'deciders',
  'context',
  'decision',
  'consequences',
  'entityIds',
  'relationIds',
  'supersededBy',
]);
const ALLOWED_VIEW_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'kind',
  'displayMode',
  'style',
  'dataModelKind',
  'rootEntityId',
  'autoRollupEdges',
  'consolidateEdges',
  'defaultFlowId',
  'lifelineOrder',
  'foldedLifelineGroups',
  'viewport',
  'nodes',
  'edges',
  'visualGroups',
  'modeLayouts',
]);
const ALLOWED_NODE_PROJECTION_KEYS = new Set([
  'x',
  'y',
  'width',
  'height',
  'pinned',
  'collapsed',
  'lodOverride',
  'style',
]);
const ALLOWED_EDGE_PROJECTION_KEYS = new Set([
  'waypoints',
  'sourceAnchor',
  'targetAnchor',
  'labelRatio',
  'hidden',
  'style',
]);

function warnUnknownKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  filePath: string,
  scopeLabel: string,
  diagnostics: DiagnosticItem[],
  targetId?: string,
): void {
  for (const key of sortedKeys(raw)) {
    if (!allowed.has(key)) {
      const diag: DiagnosticItem = {
        code: 'W_UNKNOWN_FIELD',
        severity: 'warning',
        message: `${scopeLabel} 包含未知字段 "${key}"（将在序列化时忽略，请检查拼写）`,
        filePath,
      };
      if (targetId !== undefined) diag.targetId = targetId;
      diagnostics.push(diag);
    }
  }
}

function pushInvalidEnum(
  filePath: string,
  scopeLabel: string,
  fieldName: string,
  rawValue: unknown,
  allowedValues: readonly string[],
  diagnostics: DiagnosticItem[],
  targetId?: string,
): void {
  const diag: DiagnosticItem = {
    code: 'E_INVALID_ENUM',
    severity: 'error',
    message: `${scopeLabel} 的字段 "${fieldName}" 值 "${String(rawValue)}" 非法，仅支持：${allowedValues.join(' / ')}`,
    filePath,
  };
  if (targetId !== undefined) diag.targetId = targetId;
  diagnostics.push(diag);
}

function checkSchemaVersionField(
  rawVersion: unknown,
  filePath: string,
  diagnostics: DiagnosticItem[],
  targetId?: string,
): void {
  if (rawVersion !== SUPPORTED_SCHEMA_VERSION) {
    const hint =
      rawVersion === undefined
        ? `（可执行 "arch init" 生成标准骨架，或在文件顶部补齐 schemaVersion: "${SUPPORTED_SCHEMA_VERSION}"）`
        : '';
    const diag: DiagnosticItem = {
      code: 'E_SCHEMA_VERSION',
      severity: 'error',
      message: `文件 ${filePath} 的 schemaVersion "${String(rawVersion)}" 不受支持，仅支持 "${SUPPORTED_SCHEMA_VERSION}"${hint}`,
      filePath,
    };
    if (targetId !== undefined) {
      diag.targetId = targetId;
    }
    diagnostics.push(diag);
  }
}

function parseContractFields(raw: unknown): ContractField[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fields: ContractField[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const name = readString(item, 'name');
    const type = readString(item, 'type');
    if (name === undefined || type === undefined) continue;
    const field: ContractField = { name, type };
    const req = readBoolean(item, 'required');
    if (req === true) field.required = true;
    const rep = readBoolean(item, 'repeated');
    if (rep === true) field.repeated = true;
    const desc = readString(item, 'description');
    if (desc !== undefined) field.description = desc;
    fields.push(field);
  }
  return fields.length > 0 ? fields : undefined;
}

function parseMember(
  raw: unknown,
  filePath?: string,
  entityId?: string,
  diagnostics?: DiagnosticItem[],
): EntityMember | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const id = readString(raw, 'id');
  const name = readString(raw, 'name');
  const kindRaw = readString(raw, 'kind');
  if (kindRaw !== undefined && !isMemberKind(kindRaw) && filePath !== undefined && diagnostics !== undefined) {
    pushInvalidEnum(
      filePath,
      `实体 "${entityId ?? 'unknown'}" 成员 "${id ?? name ?? '?'}"`,
      'kind',
      kindRaw,
      ['endpoint', 'topic', 'column'],
      diagnostics,
      entityId,
    );
  }
  if (id === undefined || name === undefined || kindRaw === undefined || !isMemberKind(kindRaw)) {
    return undefined;
  }
  if (filePath !== undefined && diagnostics !== undefined) {
    warnUnknownKeys(
      raw,
      ALLOWED_MEMBER_KEYS,
      filePath,
      `实体 "${entityId ?? 'unknown'}" 成员 "${id}"`,
      diagnostics,
      entityId,
    );
  }

  const member: EntityMember = { id, name, kind: kindRaw };
  const dataType = readString(raw, 'dataType');
  if (dataType !== undefined) member.dataType = dataType;

  const rawConstraints = readStringArray(raw, 'constraints');
  if (rawConstraints !== undefined && rawConstraints.length > 0) {
    const constraints = rawConstraints.filter(isColumnConstraint);
    if (constraints.length > 0) member.constraints = constraints;
  }

  const defaultValue = raw['defaultValue'];
  if (typeof defaultValue === 'string') {
    member.defaultValue = defaultValue;
  } else if (typeof defaultValue === 'number' || typeof defaultValue === 'boolean') {
    member.defaultValue = String(defaultValue);
  }

  const sensitive = readBoolean(raw, 'sensitive');
  if (sensitive !== undefined) member.sensitive = sensitive;

  const idempotent = readBoolean(raw, 'idempotent');
  if (idempotent !== undefined) member.idempotent = idempotent;

  const partitions = readNumber(raw, 'partitions');
  if (partitions !== undefined) member.partitions = partitions;

  const description = readString(raw, 'description');
  if (description !== undefined) member.description = description;

  const contractRef = readString(raw, 'contractRef');
  if (contractRef !== undefined) member.contractRef = contractRef;

  const requestFields = parseContractFields(raw['requestFields']);
  if (requestFields !== undefined) member.requestFields = requestFields;

  const responseFields = parseContractFields(raw['responseFields']);
  if (responseFields !== undefined) member.responseFields = responseFields;

  return member;
}

function parseLinks(raw: unknown): ExternalLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const links: ExternalLink[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const label = readString(item, 'label');
    const url = readString(item, 'url');
    if (label !== undefined && url !== undefined) {
      links.push({ label, url });
    }
  }
  return links.length > 0 ? links : undefined;
}

function parseMeta(raw: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const meta: Record<string, string> = {};
  for (const key of sortedKeys(raw)) {
    const val = raw[key];
    if (typeof val === 'string') {
      meta[key] = val;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      meta[key] = String(val);
    }
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function parseDomainSpec(raw: Record<string, unknown>): Partial<DomainSpec> {
  const out: Partial<DomainSpec> = {};
  const bt = readString(raw, 'boundaryType');
  if (bt === 'business_domain' || bt === 'vpc' || bt === 'k8s_namespace') {
    out.boundaryType = bt;
  }
  const owner = readString(raw, 'owner');
  if (owner !== undefined) out.owner = owner;
  const sz = readString(raw, 'securityZone');
  if (sz === 'public' || sz === 'dmz' || sz === 'internal' || sz === 'restricted') {
    out.securityZone = sz;
  }
  return out;
}

function parseGatewaySpec(raw: Record<string, unknown>): Partial<GatewaySpec> {
  const out: Partial<GatewaySpec> = {};
  const runtime = readString(raw, 'runtime');
  if (runtime !== undefined) out.runtime = runtime;
  const authMode = readString(raw, 'authMode');
  if (
    authMode === 'JWT' ||
    authMode === 'mTLS' ||
    authMode === 'API_Key' ||
    authMode === 'OAuth2' ||
    authMode === 'None'
  ) {
    out.authMode = authMode;
  }
  const rateLimit = readString(raw, 'rateLimit');
  if (rateLimit !== undefined) out.rateLimit = rateLimit;
  const sla = readString(raw, 'sla');
  if (sla !== undefined) out.sla = sla;
  return out;
}

function parseServiceSpec(raw: Record<string, unknown>): Partial<ServiceSpec> {
  const out: Partial<ServiceSpec> = {};
  const runtime = readString(raw, 'runtime');
  if (runtime !== undefined) out.runtime = runtime;
  const deployKind = readString(raw, 'deployKind');
  if (
    deployKind === 'Stateless' ||
    deployKind === 'Worker' ||
    deployKind === 'CronJob' ||
    deployKind === 'Daemon'
  ) {
    out.deployKind = deployKind;
  }
  const tier = readString(raw, 'tier');
  if (tier === 'P0' || tier === 'P1' || tier === 'P2') out.tier = tier;
  const sla = readString(raw, 'sla');
  if (sla !== undefined) out.sla = sla;
  const owner = readString(raw, 'owner');
  if (owner !== undefined) out.owner = owner;
  return out;
}

function parseComponentSpec(raw: Record<string, unknown>): Partial<ComponentSpec> {
  const out: Partial<ComponentSpec> = {};
  const modulePath = readString(raw, 'modulePath');
  if (modulePath !== undefined) out.modulePath = modulePath;
  const responsibility = readString(raw, 'responsibility');
  if (responsibility !== undefined) out.responsibility = responsibility;
  return out;
}

function parseDatabaseSpec(raw: Record<string, unknown>): Partial<DatabaseSpec> {
  const out: Partial<DatabaseSpec> = {};
  const engine = readString(raw, 'engine');
  if (engine !== undefined) out.engine = engine;
  const topology = readString(raw, 'topology');
  if (
    topology === 'Single' ||
    topology === 'Primary-Replica' ||
    topology === 'Multi-AZ' ||
    topology === 'Sharded'
  ) {
    out.topology = topology;
  }
  const backupPolicy = readString(raw, 'backupPolicy');
  if (backupPolicy !== undefined) out.backupPolicy = backupPolicy;
  const owner = readString(raw, 'owner');
  if (owner !== undefined) out.owner = owner;
  return out;
}

function parseCacheSpec(raw: Record<string, unknown>): Partial<CacheSpec> {
  const out: Partial<CacheSpec> = {};
  const engine = readString(raw, 'engine');
  if (engine !== undefined) out.engine = engine;
  const topology = readString(raw, 'topology');
  if (topology === 'Standalone' || topology === 'Sentinel' || topology === 'Cluster') {
    out.topology = topology;
  }
  const evictionPolicy = readString(raw, 'evictionPolicy');
  if (evictionPolicy !== undefined) out.evictionPolicy = evictionPolicy;
  return out;
}

function parseQueueSpec(raw: Record<string, unknown>): Partial<QueueSpec> {
  const out: Partial<QueueSpec> = {};
  const engine = readString(raw, 'engine');
  if (engine !== undefined) out.engine = engine;
  const deliverySemantics = readString(raw, 'deliverySemantics');
  if (
    deliverySemantics === 'At-least-once' ||
    deliverySemantics === 'At-most-once' ||
    deliverySemantics === 'Exactly-once'
  ) {
    out.deliverySemantics = deliverySemantics;
  }
  const retention = readString(raw, 'retention');
  if (retention !== undefined) out.retention = retention;
  return out;
}

function parseTableSpec(raw: Record<string, unknown>): Partial<TableSpec> {
  const out: Partial<TableSpec> = {};
  const schemaName = readString(raw, 'schemaName');
  if (schemaName !== undefined) out.schemaName = schemaName;
  const tableKind = readString(raw, 'tableKind');
  if (
    tableKind === 'entity' ||
    tableKind === 'junction' ||
    tableKind === 'log' ||
    tableKind === 'partitioned'
  ) {
    out.tableKind = tableKind;
  }
  const rawIdx = raw['compositeIndexes'];
  if (Array.isArray(rawIdx)) {
    const indexes: string[][] = [];
    for (const item of rawIdx) {
      if (Array.isArray(item)) {
        const cols = item.filter((c): c is string => typeof c === 'string');
        if (cols.length > 0) indexes.push(cols);
      }
    }
    if (indexes.length > 0) out.compositeIndexes = indexes;
  }
  return out;
}

function parseCacheKeySpec(raw: Record<string, unknown>): Partial<CacheKeySpec> {
  const out: Partial<CacheKeySpec> = {};
  const keyPattern = readString(raw, 'keyPattern');
  if (keyPattern !== undefined) out.keyPattern = keyPattern;
  const ds = readString(raw, 'dataStructure');
  if (
    ds === 'string' ||
    ds === 'hash' ||
    ds === 'zset' ||
    ds === 'list' ||
    ds === 'set' ||
    ds === 'stream' ||
    ds === 'bitmap'
  ) {
    out.dataStructure = ds;
  }
  const ttl = readString(raw, 'ttl');
  if (ttl !== undefined) out.ttl = ttl;
  const cp = readString(raw, 'cachePattern');
  if (
    cp === 'cache_aside' ||
    cp === 'write_through' ||
    cp === 'write_behind' ||
    cp === 'distributed_lock' ||
    cp === 'rate_limit'
  ) {
    out.cachePattern = cp;
  }
  const evictionSafe = readBoolean(raw, 'evictionSafe');
  if (evictionSafe !== undefined) out.evictionSafe = evictionSafe;
  return out;
}

function parseEventSchemaSpec(raw: Record<string, unknown>): Partial<EventSchemaSpec> {
  const out: Partial<EventSchemaSpec> = {};
  const topicName = readString(raw, 'topicName');
  if (topicName !== undefined) out.topicName = topicName;
  const format = readString(raw, 'format');
  if (format === 'json' || format === 'protobuf' || format === 'avro') {
    out.format = format;
  }
  const partitionKey = readString(raw, 'partitionKey');
  if (partitionKey !== undefined) out.partitionKey = partitionKey;
  const idempotencyKey = readString(raw, 'idempotencyKey');
  if (idempotencyKey !== undefined) out.idempotencyKey = idempotencyKey;
  const dlqTopic = readString(raw, 'dlqTopic');
  if (dlqTopic !== undefined) out.dlqTopic = dlqTopic;
  const retention = readString(raw, 'retention');
  if (retention !== undefined) out.retention = retention;
  return out;
}

function parseExternalSpec(raw: Record<string, unknown>): Partial<ExternalSpec> {
  const out: Partial<ExternalSpec> = {};
  const vendor = readString(raw, 'vendor');
  if (vendor !== undefined) out.vendor = vendor;
  const degradable = readBoolean(raw, 'degradable');
  if (degradable !== undefined) out.degradable = degradable;
  const rateLimit = readString(raw, 'rateLimit');
  if (rateLimit !== undefined) out.rateLimit = rateLimit;
  return out;
}

function applyCommonEntityFields<K extends EntityKind>(
  target: BaseEntity<K>,
  raw: Record<string, unknown>,
  filePath?: string,
  diagnostics?: DiagnosticItem[],
): BaseEntity<K> {
  const parentId = readString(raw, 'parentId');
  if (parentId !== undefined) target.parentId = parentId;

  const summary = readString(raw, 'summary');
  if (summary !== undefined) target.summary = summary;

  const tech = readStringArray(raw, 'tech');
  if (tech !== undefined && tech.length > 0) target.tech = tech;

  if (Array.isArray(raw['members'])) {
    const members: EntityMember[] = [];
    for (const item of raw['members']) {
      const parsed = parseMember(item, filePath, target.id, diagnostics);
      if (parsed !== undefined) members.push(parsed);
    }
    if (members.length > 0) target.members = members;
  }

  const tags = readStringArray(raw, 'tags');
  if (tags !== undefined && tags.length > 0) target.tags = tags;

  const links = parseLinks(raw['links']);
  if (links !== undefined) target.links = links;

  const meta = parseMeta(raw['meta']);
  if (meta !== undefined) target.meta = meta;

  return target;
}

function parseEntity(
  mapKey: string,
  raw: unknown,
  filePath?: string,
  diagnostics?: DiagnosticItem[],
): Entity | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const id = readString(raw, 'id') ?? mapKey;
  const kindRaw = readString(raw, 'kind');
  const name = readString(raw, 'name');
  if (filePath !== undefined && diagnostics !== undefined) {
    warnUnknownKeys(raw, ALLOWED_ENTITY_KEYS, filePath, `实体 "${id}"`, diagnostics, id);
    if (kindRaw !== undefined && !isEntityKind(kindRaw)) {
      pushInvalidEnum(
        filePath,
        `实体 "${id}"`,
        'kind',
        kindRaw,
        ['domain', 'gateway', 'service', 'component', 'database', 'cache', 'queue', 'table', 'cache_key', 'event_schema', 'external'],
        diagnostics,
        id,
      );
    }
  }
  if (kindRaw === undefined || !isEntityKind(kindRaw) || name === undefined) {
    return undefined;
  }
  const rawSpec = isPlainRecord(raw['spec']) ? raw['spec'] : undefined;

  switch (kindRaw) {
    case 'domain': {
      const entity: BaseEntity<'domain'> = { id, kind: 'domain', name };
      if (rawSpec !== undefined) {
        const spec = parseDomainSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'gateway': {
      const entity: BaseEntity<'gateway'> = { id, kind: 'gateway', name };
      if (rawSpec !== undefined) {
        const spec = parseGatewaySpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'service': {
      const entity: BaseEntity<'service'> = { id, kind: 'service', name };
      if (rawSpec !== undefined) {
        const spec = parseServiceSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'component': {
      const entity: BaseEntity<'component'> = { id, kind: 'component', name };
      if (rawSpec !== undefined) {
        const spec = parseComponentSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'database': {
      const entity: BaseEntity<'database'> = { id, kind: 'database', name };
      if (rawSpec !== undefined) {
        const spec = parseDatabaseSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'cache': {
      const entity: BaseEntity<'cache'> = { id, kind: 'cache', name };
      if (rawSpec !== undefined) {
        const spec = parseCacheSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'queue': {
      const entity: BaseEntity<'queue'> = { id, kind: 'queue', name };
      if (rawSpec !== undefined) {
        const spec = parseQueueSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'table': {
      const entity: BaseEntity<'table'> = { id, kind: 'table', name };
      if (rawSpec !== undefined) {
        const spec = parseTableSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'cache_key': {
      const entity: BaseEntity<'cache_key'> = { id, kind: 'cache_key', name };
      if (rawSpec !== undefined) {
        const spec = parseCacheKeySpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'event_schema': {
      const entity: BaseEntity<'event_schema'> = { id, kind: 'event_schema', name };
      if (rawSpec !== undefined) {
        const spec = parseEventSchemaSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
    case 'external': {
      const entity: BaseEntity<'external'> = { id, kind: 'external', name };
      if (rawSpec !== undefined) {
        const spec = parseExternalSpec(rawSpec);
        if (Object.keys(spec).length > 0) entity.spec = spec;
      }
      return applyCommonEntityFields(entity, raw, filePath, diagnostics);
    }
  }
}

function parseEndpointRef(raw: unknown): EndpointRef | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const entityId = readString(raw, 'entityId');
  if (entityId === undefined) return undefined;
  const ref: EndpointRef = { entityId };
  const memberId = readString(raw, 'memberId');
  if (memberId !== undefined) ref.memberId = memberId;
  return ref;
}

function parseRelation(
  mapKey: string,
  raw: unknown,
  filePath?: string,
  diagnostics?: DiagnosticItem[],
): Relation | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const relId = readString(raw, 'id') ?? mapKey;
  const kindRaw = readString(raw, 'kind');
  const source = parseEndpointRef(raw['source']);
  const target = parseEndpointRef(raw['target']);
  if (filePath !== undefined && diagnostics !== undefined) {
    warnUnknownKeys(raw, ALLOWED_RELATION_KEYS, filePath, `关系 "${relId}"`, diagnostics, relId);
    if (kindRaw !== undefined && !isRelationKind(kindRaw)) {
      pushInvalidEnum(
        filePath,
        `关系 "${relId}"`,
        'kind',
        kindRaw,
        ['sync', 'async', 'data_rw', 'foreign_key', 'depends'],
        diagnostics,
        relId,
      );
    }
  }
  if (kindRaw === undefined || !isRelationKind(kindRaw) || source === undefined || target === undefined) {
    return undefined;
  }

  const rel: Relation = {
    id: relId,
    kind: kindRaw,
    source,
    target,
  };

  const protocol = readString(raw, 'protocol');
  if (protocol !== undefined) rel.protocol = protocol;

  const label = readString(raw, 'label');
  if (label !== undefined) rel.label = label;

  const timeoutMs = readNumber(raw, 'timeoutMs');
  if (timeoutMs !== undefined) rel.timeoutMs = timeoutMs;

  const retryable = readBoolean(raw, 'retryable');
  if (retryable !== undefined) rel.retryable = retryable;

  const bidirectional = readBoolean(raw, 'bidirectional');
  if (bidirectional !== undefined) rel.bidirectional = bidirectional;

  const cardinalityRaw = readString(raw, 'cardinality');
  if (cardinalityRaw !== undefined) {
    if (isCardinality(cardinalityRaw)) {
      rel.cardinality = cardinalityRaw;
    } else if (filePath !== undefined && diagnostics !== undefined) {
      pushInvalidEnum(
        filePath,
        `关系 "${relId}"`,
        'cardinality',
        cardinalityRaw,
        ['1:1', '1:N', 'N:1', 'N:M'],
        diagnostics,
        relId,
      );
    }
  }

  const description = readString(raw, 'description');
  if (description !== undefined) rel.description = description;

  return rel;
}

function parseFlow(
  mapKey: string,
  raw: unknown,
  filePath?: string,
  diagnostics?: DiagnosticItem[],
): Flow | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const flowId = readString(raw, 'id') ?? mapKey;
  if (filePath !== undefined && diagnostics !== undefined) {
    warnUnknownKeys(raw, ALLOWED_FLOW_KEYS, filePath, `链路 "${flowId}"`, diagnostics, flowId);
  }
  const name = readString(raw, 'name');
  if (name === undefined) return undefined;

  const steps: FlowStep[] = [];
  if (Array.isArray(raw['steps'])) {
    for (const item of raw['steps']) {
      if (!isPlainRecord(item)) continue;
      const order = readNumber(item, 'order');
      const relationId = readString(item, 'relationId');
      if (order === undefined || relationId === undefined) continue;
      if (filePath !== undefined && diagnostics !== undefined) {
        warnUnknownKeys(
          item,
          ALLOWED_FLOW_STEP_KEYS,
          filePath,
          `链路 "${flowId}" 步骤 #${order}`,
          diagnostics,
          flowId,
        );
      }
      const step: FlowStep = { order, relationId };
      const memberId = readString(item, 'memberId');
      if (memberId !== undefined) step.memberId = memberId;
      const subFlowId = readString(item, 'subFlowId');
      if (subFlowId !== undefined) step.subFlowId = subFlowId;
      const rawBranch = item['branch'];
      if (rawBranch !== undefined) {
        if (rawBranch === 'main' || rawBranch === 'fallback' || rawBranch === 'async') {
          step.branch = rawBranch;
        } else if (filePath !== undefined && diagnostics !== undefined) {
          pushInvalidEnum(
            filePath,
            `链路 "${flowId}" 步骤 #${order}`,
            'branch',
            rawBranch,
            ['main', 'fallback', 'async'],
            diagnostics,
            flowId,
          );
        }
      }
      if (isPlainRecord(item['loop'])) {
        const lk = item['loop']['kind'];
        if (lk === 'for_each' || lk === 'retry' || lk === 'while') {
          const loop: FlowStepLoop = { kind: lk as FlowLoopKind };
          const over = readString(item['loop'], 'over');
          if (over !== undefined) loop.over = over;
          const maxAttempts = readNumber(item['loop'], 'maxAttempts');
          if (maxAttempts !== undefined) loop.maxAttempts = maxAttempts;
          step.loop = loop;
        } else if (lk !== undefined && filePath !== undefined && diagnostics !== undefined) {
          pushInvalidEnum(
            filePath,
            `链路 "${flowId}" 步骤 #${order}`,
            'loop.kind',
            lk,
            ['for_each', 'retry', 'while'],
            diagnostics,
            flowId,
          );
        }
      }
      const condition = readString(item, 'condition');
      if (condition !== undefined) step.condition = condition;
      const payloadSummary = readString(item, 'payloadSummary');
      if (payloadSummary !== undefined) step.payloadSummary = payloadSummary;
      const note = readString(item, 'note');
      if (note !== undefined) step.note = note;
      steps.push(step);
    }
  }

  const flow: Flow = {
    id: flowId,
    name,
    steps,
  };

  if (isPlainRecord(raw['entryPoint'])) {
    const epEntityId = readString(raw['entryPoint'], 'entityId');
    if (epEntityId !== undefined) {
      const ep: EndpointRef = { entityId: epEntityId };
      const epMemberId = readString(raw['entryPoint'], 'memberId');
      if (epMemberId !== undefined) ep.memberId = epMemberId;
      flow.entryPoint = ep;
    }
  }

  const category = readString(raw, 'category');
  if (category !== undefined) flow.category = category;

  const rawCriticality = raw['criticality'];
  if (rawCriticality !== undefined) {
    if (rawCriticality === 'P0' || rawCriticality === 'P1' || rawCriticality === 'P2') {
      flow.criticality = rawCriticality;
    } else if (filePath !== undefined && diagnostics !== undefined) {
      pushInvalidEnum(
        filePath,
        `链路 "${flowId}"`,
        'criticality',
        rawCriticality,
        ['P0', 'P1', 'P2'],
        diagnostics,
        flowId,
      );
    }
  }

  const trigger = readString(raw, 'trigger');
  if (trigger !== undefined) flow.trigger = trigger;

  const description = readString(raw, 'description');
  if (description !== undefined) flow.description = description;

  return flow;
}

function parseAdr(
  mapKey: string,
  raw: unknown,
  filePath?: string,
  diagnostics?: DiagnosticItem[],
): ArchitectureDecisionRecord | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const adrId = readString(raw, 'id') ?? mapKey;
  if (filePath !== undefined && diagnostics !== undefined) {
    warnUnknownKeys(raw, ALLOWED_ADR_KEYS, filePath, `ADR "${adrId}"`, diagnostics, adrId);
  }
  const title = readString(raw, 'title');
  const statusRaw = raw['status'];
  const rawDate = raw['date'];
  const date =
    typeof rawDate === 'string'
      ? rawDate
      : rawDate instanceof Date && !Number.isNaN(rawDate.getTime())
        ? rawDate.toISOString().slice(0, 10)
        : undefined;
  const context = readString(raw, 'context');
  const decision = readString(raw, 'decision');
  if (
    title === undefined ||
    date === undefined ||
    context === undefined ||
    decision === undefined
  ) {
    return undefined;
  }
  let status: AdrStatus = 'proposed';
  if (
    statusRaw === 'proposed' ||
    statusRaw === 'accepted' ||
    statusRaw === 'deprecated' ||
    statusRaw === 'superseded'
  ) {
    status = statusRaw;
  } else if (statusRaw !== undefined && filePath !== undefined && diagnostics !== undefined) {
    pushInvalidEnum(
      filePath,
      `ADR "${adrId}"`,
      'status',
      statusRaw,
      ['proposed', 'accepted', 'deprecated', 'superseded'],
      diagnostics,
      adrId,
    );
  }

  const adr: ArchitectureDecisionRecord = {
    id: adrId,
    title,
    status,
    date,
    context,
    decision,
  };
  const deciders = readStringArray(raw, 'deciders');
  if (deciders !== undefined && deciders.length > 0) adr.deciders = deciders;
  const consequences = readString(raw, 'consequences');
  if (consequences !== undefined) adr.consequences = consequences;
  const entityIds = readStringArray(raw, 'entityIds');
  if (entityIds !== undefined && entityIds.length > 0) adr.entityIds = entityIds;
  const relationIds = readStringArray(raw, 'relationIds');
  if (relationIds !== undefined && relationIds.length > 0) adr.relationIds = relationIds;
  const supersededBy = readString(raw, 'supersededBy');
  if (supersededBy !== undefined) adr.supersededBy = supersededBy;
  return adr;
}

function parseOverlayDocument(
  stem: string,
  filePath: string,
  raw: unknown,
  diagnostics: DiagnosticItem[],
): EnvironmentOverlay | undefined {
  if (!isPlainRecord(raw)) return undefined;
  checkSchemaVersionField(raw['schemaVersion'], filePath, diagnostics);
  const id = readString(raw, 'id') ?? stem;
  warnUnknownKeys(raw, ALLOWED_OVERLAY_FILE_KEYS, filePath, `环境叠加层 "${id}"`, diagnostics, id);
  const name = readString(raw, 'name') ?? id;
  const entityOverrides: Record<string, EntityOverlayPatch> = {};
  if (isPlainRecord(raw['entityOverrides'])) {
    for (const eid of sortedKeys(raw['entityOverrides'])) {
      const pRaw = raw['entityOverrides'][eid];
      if (!isPlainRecord(pRaw)) continue;
      const patch: EntityOverlayPatch = {};
      const summary = readString(pRaw, 'summary');
      if (summary !== undefined) patch.summary = summary;
      const tech = readStringArray(pRaw, 'tech');
      if (tech !== undefined && tech.length > 0) patch.tech = tech;
      const replicas = readNumber(pRaw, 'replicas');
      if (replicas !== undefined) patch.replicas = replicas;
      const disabled = readBoolean(pRaw, 'disabled');
      if (disabled === true) patch.disabled = true;
      if (isPlainRecord(pRaw['spec'])) {
        const specObj: Record<string, string | number | boolean> = {};
        for (const sk of sortedKeys(pRaw['spec'])) {
          const sv = pRaw['spec'][sk];
          if (typeof sv === 'string' || typeof sv === 'number' || typeof sv === 'boolean') {
            specObj[sk] = sv;
          }
        }
        if (Object.keys(specObj).length > 0) patch.spec = specObj;
      }
      entityOverrides[eid] = patch;
    }
  }
  const overlay: EnvironmentOverlay = { id, name, entityOverrides };
  const desc = readString(raw, 'description');
  if (desc !== undefined) overlay.description = desc;
  return overlay;
}

function parseNodeVisualStyle(raw: unknown): NodeVisualStyle | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: NodeVisualStyle = {};
  const tone = readString(raw, 'tone');
  if (tone !== undefined && VALID_NODE_STYLE_TONES.has(tone as NodeStyleTone)) {
    out.tone = tone as NodeStyleTone;
  }
  const fillColor = readString(raw, 'fillColor');
  if (fillColor !== undefined && fillColor.trim() !== '') out.fillColor = fillColor.trim();
  const strokeColor = readString(raw, 'strokeColor');
  if (strokeColor !== undefined && strokeColor.trim() !== '') out.strokeColor = strokeColor.trim();
  const cornerRadius = readNumber(raw, 'cornerRadius');
  if (cornerRadius !== undefined) out.cornerRadius = cornerRadius;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseEdgeVisualStyle(raw: unknown): EdgeVisualStyle | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: EdgeVisualStyle = {};
  const color = readString(raw, 'color');
  if (color !== undefined && color.trim() !== '') out.color = color.trim();
  const strokeStyle = readString(raw, 'strokeStyle');
  if (strokeStyle !== undefined && VALID_EDGE_STROKE_STYLES.has(strokeStyle as EdgeStrokeStyle)) {
    out.strokeStyle = strokeStyle as EdgeStrokeStyle;
  }
  const strokeWidth = readNumber(raw, 'strokeWidth');
  if (strokeWidth !== undefined) out.strokeWidth = strokeWidth;
  const labelStyle = readString(raw, 'labelStyle');
  if (labelStyle !== undefined && VALID_EDGE_LABEL_STYLES.has(labelStyle as EdgeLabelStyle)) {
    out.labelStyle = labelStyle as EdgeLabelStyle;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseViewVisualStyle(raw: unknown): ViewVisualStyle | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: ViewVisualStyle = {};
  const preset = readString(raw, 'preset');
  if (preset !== undefined && VALID_VIEW_STYLE_PRESETS.has(preset as ViewStylePreset)) {
    out.preset = preset as ViewStylePreset;
  }
  const edgeLabelStyle = readString(raw, 'edgeLabelStyle');
  if (edgeLabelStyle !== undefined && VALID_EDGE_LABEL_STYLES.has(edgeLabelStyle as EdgeLabelStyle)) {
    out.edgeLabelStyle = edgeLabelStyle as EdgeLabelStyle;
  }
  const cornerRadius = readNumber(raw, 'cornerRadius');
  if (cornerRadius !== undefined) out.cornerRadius = cornerRadius;
  const showColumnBands = readBoolean(raw, 'showColumnBands');
  if (showColumnBands === true) out.showColumnBands = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseNodeProjection(raw: unknown): NodeProjection | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const x = readNumber(raw, 'x');
  const y = readNumber(raw, 'y');
  if (x === undefined || y === undefined) return undefined;

  const node: NodeProjection = { x, y };
  const width = readNumber(raw, 'width');
  if (width !== undefined) node.width = width;

  const height = readNumber(raw, 'height');
  if (height !== undefined) node.height = height;

  const pinned = readBoolean(raw, 'pinned');
  if (pinned !== undefined) node.pinned = pinned;

  const collapsed = readBoolean(raw, 'collapsed');
  if (collapsed !== undefined) node.collapsed = collapsed;

  const lodOverride = readString(raw, 'lodOverride');
  if (lodOverride !== undefined && isNodeLodOverride(lodOverride)) {
    node.lodOverride = lodOverride;
  }
  const style = parseNodeVisualStyle(raw['style']);
  if (style !== undefined) node.style = style;
  return node;
}

function parseEdgeProjection(raw: unknown): EdgeProjection | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const edge: EdgeProjection = {};

  if (Array.isArray(raw['waypoints'])) {
    const waypoints: Point[] = [];
    for (const pt of raw['waypoints']) {
      if (!isPlainRecord(pt)) continue;
      const x = readNumber(pt, 'x');
      const y = readNumber(pt, 'y');
      if (x !== undefined && y !== undefined) {
        waypoints.push({ x, y });
      }
    }
    if (waypoints.length > 0) edge.waypoints = waypoints;
  }

  const sourceAnchor = readString(raw, 'sourceAnchor');
  if (sourceAnchor !== undefined && isAnchorSide(sourceAnchor)) {
    edge.sourceAnchor = sourceAnchor;
  }

  const targetAnchor = readString(raw, 'targetAnchor');
  if (targetAnchor !== undefined && isAnchorSide(targetAnchor)) {
    edge.targetAnchor = targetAnchor;
  }

  const labelRatio = readNumber(raw, 'labelRatio');
  if (labelRatio !== undefined) edge.labelRatio = labelRatio;

  const hidden = readBoolean(raw, 'hidden');
  if (hidden !== undefined) edge.hidden = hidden;

  const style = parseEdgeVisualStyle(raw['style']);
  if (style !== undefined) edge.style = style;

  return edge;
}

function parseVisualGroups(raw: unknown): VisualGroup[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const groups: VisualGroup[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const id = readString(item, 'id');
    const title = readString(item, 'title');
    const x = readNumber(item, 'x');
    const y = readNumber(item, 'y');
    const width = readNumber(item, 'width');
    const height = readNumber(item, 'height');
    if (
      id === undefined ||
      title === undefined ||
      x === undefined ||
      y === undefined ||
      width === undefined ||
      height === undefined
    ) {
      continue;
    }
    const group: VisualGroup = { id, title, x, y, width, height };
    const tone = readString(item, 'tone');
    if (tone !== undefined && isGroupTone(tone)) {
      group.tone = tone;
    }
    const zIndex = readNumber(item, 'zIndex');
    if (zIndex !== undefined) group.zIndex = zIndex;
    groups.push(group);
  }
  return groups.length > 0 ? groups : undefined;
}

function parseViewDocument(
  fileStem: string,
  filePath: string,
  raw: unknown,
  diagnostics: DiagnosticItem[],
): ViewDocument | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const id = readString(raw, 'id') ?? fileStem;
  checkSchemaVersionField(raw['schemaVersion'], filePath, diagnostics, id);
  warnUnknownKeys(raw, ALLOWED_VIEW_KEYS, filePath, `视图 "${id}"`, diagnostics, id);

  const name = readString(raw, 'name') ?? id;
  const rawKind = raw['kind'];
  const kindRaw = readString(raw, 'kind');
  if (rawKind !== undefined && (kindRaw === undefined || !isViewKind(kindRaw))) {
    pushInvalidEnum(
      filePath,
      `视图 "${id}"`,
      'kind',
      rawKind,
      ['architecture', 'er', 'flow'],
      diagnostics,
      id,
    );
  }
  const kind: ViewKind =
    kindRaw !== undefined && isViewKind(kindRaw) ? kindRaw : 'architecture';

  const nodes: Record<string, NodeProjection> = {};
  if (raw['nodes'] !== undefined && !isPlainRecord(raw['nodes'])) {
    diagnostics.push({
      code: 'E_NODES_SHAPE',
      severity: 'error',
      message: `视图 "${id}" 的 nodes 必须是映射对象（Record<entityId, NodeProjection>），禁止写成 YAML 列表或标量`,
      filePath,
      targetId: id,
    });
  } else if (isPlainRecord(raw['nodes'])) {
    for (const nodeId of sortedKeys(raw['nodes'])) {
      const nodeRaw = raw['nodes'][nodeId];
      if (isPlainRecord(nodeRaw)) {
        warnUnknownKeys(
          nodeRaw,
          ALLOWED_NODE_PROJECTION_KEYS,
          filePath,
          `视图 "${id}" 节点 "${nodeId}"`,
          diagnostics,
          nodeId,
        );
      }
      const parsedNode = parseNodeProjection(nodeRaw);
      if (parsedNode !== undefined) {
        nodes[nodeId] = parsedNode;
      }
    }
  }

  const view: ViewDocument = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id,
    name,
    kind,
    nodes,
  };

  const displayMode = readString(raw, 'displayMode');
  if (displayMode !== undefined) {
    if (isViewDisplayMode(displayMode)) {
      view.displayMode = displayMode;
    } else {
      diagnostics.push({
        code: 'E_INVALID_ENUM',
        severity: 'error',
        message: `视图 "${id}" 的 displayMode "${displayMode}" 非法，必须是 compact | standard | detail | auto`,
        filePath,
        targetId: id,
      });
    }
  }

  const parsedViewStyle = parseViewVisualStyle(raw['style']);
  if (parsedViewStyle !== undefined) {
    view.style = parsedViewStyle;
  }

  const rootEntityId = readString(raw, 'rootEntityId');
  if (rootEntityId !== undefined) view.rootEntityId = rootEntityId;

  const autoRollupEdges = readBoolean(raw, 'autoRollupEdges');
  if (autoRollupEdges !== undefined) view.autoRollupEdges = autoRollupEdges;

  const consolidateEdges = readBoolean(raw, 'consolidateEdges');
  if (consolidateEdges !== undefined) view.consolidateEdges = consolidateEdges;

  const defaultFlowId = readString(raw, 'defaultFlowId');
  if (defaultFlowId !== undefined) view.defaultFlowId = defaultFlowId;

  const dataModelKind = readString(raw, 'dataModelKind');
  if (dataModelKind !== undefined && isDataModelKind(dataModelKind)) {
    view.dataModelKind = dataModelKind;
  }

  const lifelineOrder = readStringArray(raw, 'lifelineOrder');
  if (lifelineOrder !== undefined && lifelineOrder.length > 0) {
    view.lifelineOrder = lifelineOrder;
  }

  const rawFoldedGroups = raw['foldedLifelineGroups'];
  if (Array.isArray(rawFoldedGroups)) {
    const folded: Array<{ id: string; label: string; entityIds: string[] }> = [];
    for (const entry of rawFoldedGroups) {
      if (!isPlainRecord(entry)) continue;
      const gid = readString(entry, 'id')?.trim();
      const glabel = readString(entry, 'label')?.trim();
      const eids = readStringArray(entry, 'entityIds');
      if (gid !== undefined && gid !== '' && eids !== undefined && eids.length > 0) {
        folded.push({ id: gid, label: glabel || gid, entityIds: eids });
      }
    }
    if (folded.length > 0) {
      view.foldedLifelineGroups = folded;
    }
  }

  if (raw['edges'] !== undefined && !isPlainRecord(raw['edges'])) {
    diagnostics.push({
      code: 'E_EDGES_SHAPE',
      severity: 'error',
      message: `视图 "${id}" 的 edges 必须是映射对象（Record<relationId, EdgeProjection>），禁止写成 YAML 列表（若写成列表将被忽略）`,
      filePath,
      targetId: id,
    });
  } else if (isPlainRecord(raw['edges'])) {
    const edges: Record<string, EdgeProjection> = {};
    for (const edgeKey of sortedKeys(raw['edges'])) {
      const edgeRaw = raw['edges'][edgeKey];
      if (isPlainRecord(edgeRaw)) {
        warnUnknownKeys(
          edgeRaw,
          ALLOWED_EDGE_PROJECTION_KEYS,
          filePath,
          `视图 "${id}" 边投影 "${edgeKey}"`,
          diagnostics,
          edgeKey,
        );
      }
      const parsedEdge = parseEdgeProjection(edgeRaw);
      if (parsedEdge !== undefined) {
        edges[edgeKey] = parsedEdge;
      }
    }
    if (Object.keys(edges).length > 0) view.edges = edges;
  }

  const visualGroups = parseVisualGroups(raw['visualGroups']);
  if (visualGroups !== undefined) view.visualGroups = visualGroups;

  if (isPlainRecord(raw['modeLayouts'])) {
    const parsedModeLayouts: Partial<Record<ViewDisplayMode, ViewModeLayoutSnapshot>> = {};
    for (const modeKey of sortedKeys(raw['modeLayouts'])) {
      if (!isViewDisplayMode(modeKey)) continue;
      const snapRaw = raw['modeLayouts'][modeKey];
      if (!isPlainRecord(snapRaw)) continue;
      const snapNodes: Record<string, NodeProjection> = {};
      if (isPlainRecord(snapRaw['nodes'])) {
        for (const nodeId of sortedKeys(snapRaw['nodes'])) {
          const np = parseNodeProjection(snapRaw['nodes'][nodeId]);
          if (np !== undefined) snapNodes[nodeId] = np;
        }
      }
      const snap: ViewModeLayoutSnapshot = { nodes: snapNodes };
      if (isPlainRecord(snapRaw['edges'])) {
        const snapEdges: Record<string, EdgeProjection> = {};
        for (const edgeKey of sortedKeys(snapRaw['edges'])) {
          const ep = parseEdgeProjection(snapRaw['edges'][edgeKey]);
          if (ep !== undefined) snapEdges[edgeKey] = ep;
        }
        if (Object.keys(snapEdges).length > 0) snap.edges = snapEdges;
      }
      const snapGroups = parseVisualGroups(snapRaw['visualGroups']);
      if (snapGroups !== undefined) snap.visualGroups = snapGroups;
      parsedModeLayouts[modeKey] = snap;
    }
    if (Object.keys(parsedModeLayouts).length > 0) {
      view.modeLayouts = parsedModeLayouts;
    }
  }

  return view;
}

function safeLoadYaml(
  filePath: string,
  content: string,
  diagnostics: DiagnosticItem[],
): unknown {
  if (content.trim() === '') {
    // 空文件几乎只能是截断、Git 冲突或误清空：必须报硬错误阻断写盘，绝不能静默当成「零实体」再回写
    diagnostics.push({
      code: 'E_YAML_EMPTY',
      severity: 'error',
      message: `工作区文件内容为空，疑似被截断或 Git 冲突损坏：${filePath}（请恢复原内容后重试）`,
      filePath,
    });
    return undefined;
  }
  try {
    const loaded: unknown = yaml.load(content);
    if (!isPlainRecord(loaded)) {
      diagnostics.push({
        code: 'E_YAML_SHAPE',
        severity: 'error',
        message: `YAML 根节点必须是映射对象（当前为 ${
          Array.isArray(loaded) ? '列表' : loaded === null ? 'null' : typeof loaded
        }）：${filePath}`,
        filePath,
      });
      return undefined;
    }
    return loaded;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    diagnostics.push({
      code: 'E_YAML_SYNTAX',
      severity: 'error',
      message: `YAML 语法解析失败 (${filePath}): ${message}`,
      filePath,
    });
    return undefined;
  }
}

/**
 * 容错反序列化：保留 YAML 语法错误、版本号错误与跨文件重复 ID 诊断，供存储层和校验器消费
 */
export function deserializeWorkspaceWithDiagnostics(
  files: SerializedWorkspaceFiles,
): DeserializeWorkspaceResult {
  const diagnostics: DiagnosticItem[] = [];
  const rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'> = {};

  // 1. workspace.yaml
  const rawConfigContent = files[WORKSPACE_FILE_PATHS.WORKSPACE];
  let config: WorkspaceConfig = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id: 'ws_default',
    name: 'Untitled Workspace',
    defaultViewId: 'view_l1_system',
    preferences: {
      theme: 'dark',
      styleMode: 'engineering',
      gridSize: 20,
    },
  };

  if (rawConfigContent !== undefined) {
    const loadedConfig = safeLoadYaml(
      WORKSPACE_FILE_PATHS.WORKSPACE,
      rawConfigContent,
      diagnostics,
    );
    if (isPlainRecord(loadedConfig)) {
      const configId = readString(loadedConfig, 'id') ?? config.id;
      checkSchemaVersionField(
        loadedConfig['schemaVersion'],
        WORKSPACE_FILE_PATHS.WORKSPACE,
        diagnostics,
        configId,
      );
      warnUnknownKeys(
        loadedConfig,
        ALLOWED_WORKSPACE_KEYS,
        WORKSPACE_FILE_PATHS.WORKSPACE,
        'workspace.yaml',
        diagnostics,
        configId,
      );

      const rawPrefs = isPlainRecord(loadedConfig['preferences'])
        ? loadedConfig['preferences']
        : {};
      const themeRaw = readString(rawPrefs, 'theme');
      const styleRaw = readString(rawPrefs, 'styleMode');
      const gridSize = readNumber(rawPrefs, 'gridSize') ?? 20;
      const maxSeqLifelinesRaw = readNumber(rawPrefs, 'maxSeqLifelines');
      const maxSeqWidthRaw = readNumber(rawPrefs, 'maxSeqWidth');

      const parsedConfig: WorkspaceConfig = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: configId,
        name: readString(loadedConfig, 'name') ?? config.name,
        defaultViewId: readString(loadedConfig, 'defaultViewId') ?? config.defaultViewId,
        preferences: {
          theme: themeRaw === 'light' ? 'light' : 'dark',
          styleMode: styleRaw === 'sketch' ? 'sketch' : 'engineering',
          gridSize,
          ...(maxSeqLifelinesRaw !== undefined && maxSeqLifelinesRaw >= 2
            ? { maxSeqLifelines: Math.round(maxSeqLifelinesRaw) }
            : {}),
          ...(maxSeqWidthRaw !== undefined && maxSeqWidthRaw >= 600
            ? { maxSeqWidth: Math.round(maxSeqWidthRaw) }
            : {}),
        },
      };
      const description = readString(loadedConfig, 'description');
      if (description !== undefined) {
        parsedConfig.description = description;
      }
      config = parsedConfig;
    }
  }

  // 2. model/entities.yaml & model/schemas.yaml
  const entities: Record<string, Entity> = {};

  const loadEntityFile = (
    filePath: string,
    sourceTag: 'entities.yaml' | 'schemas.yaml',
  ): void => {
    const content = files[filePath];
    if (content === undefined) return;
    const loaded = safeLoadYaml(filePath, content, diagnostics);
    if (!isPlainRecord(loaded)) return;

    checkSchemaVersionField(loaded['schemaVersion'], filePath, diagnostics);
    warnUnknownKeys(loaded, ALLOWED_ENTITY_FILE_KEYS, filePath, filePath, diagnostics);

    if (isPlainRecord(loaded['entities'])) {
      for (const key of sortedKeys(loaded['entities'])) {
        const parsed = parseEntity(key, loaded['entities'][key], filePath, diagnostics);
        if (parsed === undefined) continue;

        if (entities[key] !== undefined) {
          diagnostics.push({
            code: 'E_DUPLICATE_ID',
            severity: 'error',
            message: `实体标识符 "${key}" 同时存在于 entities.yaml 与 schemas.yaml`,
            filePath,
            targetId: key,
          });
        }
        entities[key] = parsed;
        rawEntityFileSource[key] = sourceTag;
      }
    }
  };

  loadEntityFile(WORKSPACE_FILE_PATHS.ENTITIES, 'entities.yaml');
  loadEntityFile(WORKSPACE_FILE_PATHS.SCHEMAS, 'schemas.yaml');

  // 3. model/relations.yaml
  const relations: Record<string, Relation> = {};
  const rawRelationsContent = files[WORKSPACE_FILE_PATHS.RELATIONS];
  if (rawRelationsContent !== undefined) {
    const loaded = safeLoadYaml(
      WORKSPACE_FILE_PATHS.RELATIONS,
      rawRelationsContent,
      diagnostics,
    );
    if (isPlainRecord(loaded)) {
      checkSchemaVersionField(
        loaded['schemaVersion'],
        WORKSPACE_FILE_PATHS.RELATIONS,
        diagnostics,
      );
      warnUnknownKeys(
        loaded,
        ALLOWED_RELATION_FILE_KEYS,
        WORKSPACE_FILE_PATHS.RELATIONS,
        WORKSPACE_FILE_PATHS.RELATIONS,
        diagnostics,
      );
      if (isPlainRecord(loaded['relations'])) {
        for (const key of sortedKeys(loaded['relations'])) {
          const parsed = parseRelation(
            key,
            loaded['relations'][key],
            WORKSPACE_FILE_PATHS.RELATIONS,
            diagnostics,
          );
          if (parsed !== undefined) {
            relations[key] = parsed;
          }
        }
      }
    }
  }

  // 4. model/flows.yaml + 可选按服务分片 model/flows/*.flows.yaml
  const flows: Record<string, Flow> = {};
  const loadFlowFile = (filePath: string, content: string): void => {
    const loaded = safeLoadYaml(filePath, content, diagnostics);
    if (!isPlainRecord(loaded)) return;
    checkSchemaVersionField(loaded['schemaVersion'], filePath, diagnostics);
    warnUnknownKeys(loaded, ALLOWED_FLOW_FILE_KEYS, filePath, filePath, diagnostics);
    if (isPlainRecord(loaded['flows'])) {
      for (const key of sortedKeys(loaded['flows'])) {
        if (flows[key] !== undefined) {
          diagnostics.push({
            code: 'E_DUPLICATE_ID',
            severity: 'error',
            message: `重复的链路 ID "${key}"（已在前序流文件中定义）`,
            filePath,
            targetId: key,
          });
          continue;
        }
        const parsed = parseFlow(key, loaded['flows'][key], filePath, diagnostics);
        if (parsed !== undefined) {
          flows[key] = parsed;
        }
      }
    }
  };
  const rawFlowsContent = files[WORKSPACE_FILE_PATHS.FLOWS];
  if (rawFlowsContent !== undefined) {
    loadFlowFile(WORKSPACE_FILE_PATHS.FLOWS, rawFlowsContent);
  }
  for (const fp of sortedKeys(files)) {
    if (fp.startsWith('model/flows/') && fp.endsWith('.yaml')) {
      const content = files[fp];
      if (content !== undefined) {
        loadFlowFile(fp, content);
      }
    }
  }

  // 4.5. model/adrs.yaml（可选）
  const adrs: Record<string, ArchitectureDecisionRecord> = {};
  const rawAdrsContent = files[WORKSPACE_FILE_PATHS.ADRS];
  if (rawAdrsContent !== undefined) {
    const loaded = safeLoadYaml(WORKSPACE_FILE_PATHS.ADRS, rawAdrsContent, diagnostics);
    if (isPlainRecord(loaded)) {
      checkSchemaVersionField(loaded['schemaVersion'], WORKSPACE_FILE_PATHS.ADRS, diagnostics);
      warnUnknownKeys(
        loaded,
        ALLOWED_ADR_FILE_KEYS,
        WORKSPACE_FILE_PATHS.ADRS,
        WORKSPACE_FILE_PATHS.ADRS,
        diagnostics,
      );
      if (isPlainRecord(loaded['adrs'])) {
        for (const key of sortedKeys(loaded['adrs'])) {
          const parsed = parseAdr(
            key,
            loaded['adrs'][key],
            WORKSPACE_FILE_PATHS.ADRS,
            diagnostics,
          );
          if (parsed !== undefined) {
            adrs[key] = parsed;
          }
        }
      }
    }
  }

  // 4.6. model/overlays/*.yaml（可选）
  const overlays: Record<string, EnvironmentOverlay> = {};
  for (const path of sortedKeys(files)) {
    if (!path.startsWith('model/overlays/') || !path.endsWith('.yaml')) continue;
    const content = files[path];
    if (content === undefined) continue;
    const stem = path.slice('model/overlays/'.length, -'.yaml'.length);
    const loaded = safeLoadYaml(path, content, diagnostics);
    if (loaded === undefined) continue;
    const parsedOverlay = parseOverlayDocument(stem, path, loaded, diagnostics);
    if (parsedOverlay !== undefined) {
      overlays[stem] = parsedOverlay;
    }
  }

  // 5. views/*.view.yaml
  const views: Record<string, ViewDocument> = {};
  for (const path of sortedKeys(files)) {
    if (!path.startsWith('views/') || !path.endsWith('.view.yaml')) continue;
    const content = files[path];
    if (content === undefined) continue;
    const stem = path.slice('views/'.length, -'.view.yaml'.length);
    const loaded = safeLoadYaml(path, content, diagnostics);
    if (loaded === undefined) continue;
    const parsedView = parseViewDocument(stem, path, loaded, diagnostics);
    if (parsedView !== undefined) {
      views[stem] = parsedView;
    }
  }

  const model: WorkspaceState['model'] = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    entities,
    relations,
    flows,
  };
  if (Object.keys(adrs).length > 0) {
    model.adrs = adrs;
  }
  if (Object.keys(overlays).length > 0) {
    model.overlays = overlays;
  }

  const rawRules = files[WORKSPACE_FILE_PATHS.RULES];
  const parsedRules =
    rawRules !== undefined && rawRules.trim() !== ''
      ? parseArchitectureRulesYaml(rawRules, diagnostics, WORKSPACE_FILE_PATHS.RULES)
      : [];

  const workspace: WorkspaceState = {
    config,
    model,
    views,
  };
  if (parsedRules.length > 0) {
    workspace.rules = parsedRules;
  }

  return {
    workspace,
    rawEntityFileSource,
    diagnostics,
  };
}

/**
 * 从 .arch/ YAML 文件字典反序列化为 WorkspaceState（含分区归位提示）
 */
export function deserializeWorkspace(files: SerializedWorkspaceFiles): {
  workspace: WorkspaceState;
  rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'>;
} {
  const { workspace, rawEntityFileSource, diagnostics } =
    deserializeWorkspaceWithDiagnostics(files);
  const syntaxError = diagnostics.find((d) => d.code === 'E_YAML_SYNTAX');
  if (syntaxError !== undefined) {
    throw new Error(syntaxError.message);
  }
  return { workspace, rawEntityFileSource };
}

// ----------------------------------------------------------------------------
// Line-Level Diff (Prefix/Suffix Trim + LCS DP)
// ----------------------------------------------------------------------------

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized === '') return [];
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.split('\n');
}

/**
 * 计算两份文本之间的行级 Diff（供 YAML & Diff 抽屉使用）
 */
export function computeLineDiff(before: string, after: string): FileDiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);

  if (a.length === 0 && b.length === 0) {
    return [];
  }

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const result: FileDiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    const line = a[i];
    if (line !== undefined) {
      result.push({ type: 'context', line });
    }
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  if (m === 0 && n > 0) {
    for (const line of bMid) {
      result.push({ type: 'add', line });
    }
  } else if (n === 0 && m > 0) {
    for (const line of aMid) {
      result.push({ type: 'remove', line });
    }
  } else if (m > 0 && n > 0) {
    if (m * n > 2_000_000) {
      for (const line of aMid) {
        result.push({ type: 'remove', line });
      }
      for (const line of bMid) {
        result.push({ type: 'add', line });
      }
    } else {
      const cols = n + 1;
      const dp = new Int32Array((m + 1) * cols);

      for (let i = m - 1; i >= 0; i -= 1) {
        const ai = aMid[i];
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = n - 1; j >= 0; j -= 1) {
          if (ai === bMid[j]) {
            dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
          } else {
            const down = dp[nextRowOffset + j] ?? 0;
            const right = dp[rowOffset + j + 1] ?? 0;
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        const ai = aMid[i];
        const bj = bMid[j];
        if (ai === bj && ai !== undefined) {
          result.push({ type: 'context', line: ai });
          i += 1;
          j += 1;
        } else {
          const down = dp[(i + 1) * cols + j] ?? 0;
          const right = dp[i * cols + (j + 1)] ?? 0;
          if (down >= right) {
            if (ai !== undefined) result.push({ type: 'remove', line: ai });
            i += 1;
          } else {
            if (bj !== undefined) result.push({ type: 'add', line: bj });
            j += 1;
          }
        }
      }
      while (i < m) {
        const ai = aMid[i];
        if (ai !== undefined) result.push({ type: 'remove', line: ai });
        i += 1;
      }
      while (j < n) {
        const bj = bMid[j];
        if (bj !== undefined) result.push({ type: 'add', line: bj });
        j += 1;
      }
    }
  }

  for (let i = a.length - suffix; i < a.length; i += 1) {
    const line = a[i];
    if (line !== undefined) {
      result.push({ type: 'context', line });
    }
  }

  return result;
}
