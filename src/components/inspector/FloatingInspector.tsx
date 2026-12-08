import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  ExternalLink as ExternalLinkIcon,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  GitCommitHorizontal,
  Layers,
  Link2,
  ListTree,
  Lock,
  Pencil,
  Plus,
  Radar,
  Route,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
  type ImpactRiskLevel,
} from '../../core/engine/impactAnalysis';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import { projectView } from '../../core/engine/projection';
import { computeEndpointCallStats } from '../../core/engine/sequenceLayout';
import {
  ENTITY_ACCENT_COLORS,
  ID_PATTERN,
  isDataSchemaEntityKind,
  resolveEntityVisualAccent,
} from '../../core/schema/constants';
import type {
  CacheDataStructure,
  CachePattern,
  Cardinality,
  ColumnConstraint,
  ContractField,
  EdgeLabelStyle,
  EdgeStrokeStyle,
  Entity,
  EntityKind,
  EntityMember,
  EventFormat,
  Flow,
  MemberKind,
  NodeStyleTone,
  ProjectionFilterOptions,
  RelationKind,
  RenderedEdge,
} from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type { AppLocale } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';
import { trLocale } from '../../utils/localeRuntime';
import { getProtocolSuggestionsForRelation } from '../canvas/relationPresets';

type EntityInspectorTab = 'overview' | 'structure' | 'relations';

const ALL_COLUMN_CONSTRAINTS: ColumnConstraint[] = ['PK', 'FK', 'NN', 'UQ', 'IDX'];

const ENTITY_KIND_LABELS: Record<EntityKind, { zh: string; en: string }> = {
  domain: { zh: '业务域', en: 'Domain' },
  gateway: { zh: '接入网关', en: 'Gateway' },
  service: { zh: '业务服务', en: 'Service' },
  database: { zh: '数据库', en: 'Database' },
  queue: { zh: '消息队列', en: 'Queue' },
  cache: { zh: '分布式缓存', en: 'Cache' },
  table: { zh: '数据表', en: 'Table' },
  cache_key: { zh: '缓存键空间', en: 'Cache Key' },
  event_schema: { zh: '事件契约', en: 'Event Schema' },
  component: { zh: '内部模块', en: 'Component' },
  external: { zh: '外部依赖', en: 'External' },
};

const LOGICAL_SPEC_SECTION_TITLES: Partial<Record<EntityKind, { zh: string; en: string }>> = {
  table: { zh: '数据表结构规格', en: 'Table Schema Spec' },
  cache_key: { zh: '缓存键策略规格', en: 'Cache Key Policy Spec' },
  event_schema: { zh: '事件契约规格', en: 'Event Schema Spec' },
  component: { zh: '模块职责规格', en: 'Component Spec' },
};

const TECH_TAG_PRESETS_BY_KIND: Partial<Record<EntityKind, string[]>> = {
  service: ['Go', 'Java', 'Spring', 'Node.js', 'TypeScript', 'Python', 'Rust', 'gRPC', 'HTTP/2', 'GraphQL'],
  gateway: ['Envoy', 'Nginx', 'Kong', 'APISIX', 'HTTP/2', 'gRPC', 'JWT', 'OAuth2'],
  database: ['PostgreSQL', 'MySQL', 'MongoDB', 'ClickHouse', 'TiDB', 'Elasticsearch', 'DynamoDB'],
  cache: ['Redis', 'Valkey', 'Memcached', 'Dragonfly', 'Cluster'],
  queue: ['Kafka', 'RabbitMQ', 'RocketMQ', 'Pulsar', 'NATS', 'SQS'],
  component: ['TypeScript', 'Go', 'Java', 'DDD', 'Worker', 'State Machine'],
  domain: ['Core Domain', 'Supporting', 'Generic', 'BFF', 'Platform'],
  external: ['REST API', 'Webhook', 'OAuth2', 'SaaS', 'Payment', 'OSS / S3'],
};

const RELATION_KIND_LABELS: Record<RelationKind, { zh: string; en: string }> = {
  sync: { zh: '同步调用', en: 'Sync Call' },
  async: { zh: '异步消息', en: 'Async Event' },
  data_rw: { zh: '数据读写', en: 'Data R/W' },
  foreign_key: { zh: '外键关联', en: 'Foreign Key' },
  depends: { zh: '依赖关系', en: 'Depends On' },
};

const CONSTRAINT_BADGE_STYLES: Record<ColumnConstraint, string> = {
  PK: 'bg-amber-500/15 text-amber-400 border-amber-500/40',
  FK: 'bg-sky-500/15 text-sky-400 border-sky-500/40',
  UQ: 'bg-violet-500/15 text-violet-400 border-violet-500/40',
  IDX: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40',
  NN: 'bg-slate-500/15 text-slate-300 border-slate-500/40',
};

const HTTP_METHOD_STYLES: Record<string, string> = {
  GET: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  POST: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  PUT: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  PATCH: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  DELETE: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
};

function parseEndpointDisplay(name: string): { method: string | null; rest: string } {
  const m = /^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i.exec(name.trim());
  if (m === null) return { method: null, rest: name };
  const method = (m[1] ?? '').toUpperCase();
  const rest = m[2] ?? name;
  return { method, rest };
}

function sanitizeMemberSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (slug === '') return 'item';
  return /^[a-z]/.test(slug) ? slug : `m_${slug}`;
}

function defaultMemberKindForEntity(entity: Entity): MemberKind {
  if (isDataSchemaEntityKind(entity.kind)) return 'column';
  if (entity.kind === 'queue') return 'topic';
  return 'endpoint';
}

function defaultMemberPrefix(kind: MemberKind): string {
  if (kind === 'column') return 'col_';
  if (kind === 'topic') return 'top_';
  return 'ep_';
}

function isDrillableEntityKind(kind: EntityKind): boolean {
  return (
    kind === 'domain' ||
    kind === 'service' ||
    kind === 'gateway' ||
    kind === 'database' ||
    kind === 'cache' ||
    kind === 'queue'
  );
}

function allowedParentConfigForKind(
  kind: EntityKind,
  locale: AppLocale,
): {
  label: string;
  parentKinds: EntityKind[];
} | null {
  switch (kind) {
    case 'service':
    case 'gateway':
    case 'database':
    case 'cache':
    case 'queue':
    case 'external':
      return { label: trLocale(locale, '所属业务域', 'Parent Domain'), parentKinds: ['domain'] };
    case 'table':
      return { label: trLocale(locale, '所属数据库', 'Parent Database'), parentKinds: ['database'] };
    case 'cache_key':
      return { label: trLocale(locale, '所属缓存实例', 'Parent Cache'), parentKinds: ['cache'] };
    case 'event_schema':
      return { label: trLocale(locale, '所属消息队列', 'Parent Queue'), parentKinds: ['queue'] };
    case 'component':
      return {
        label: trLocale(locale, '所属服务 / 网关', 'Parent Service / Gateway'),
        parentKinds: ['service', 'gateway'],
      };
    case 'domain':
      return null;
  }
}

function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

function structureTabMeta(
  entity: Entity,
  childCount: number,
  locale: AppLocale,
): {
  mode: 'members' | 'children';
  memberKind: MemberKind;
  label: string;
  quickAddTitle: string;
  addButtonTitle: string;
  count: number;
  namePlaceholder: string;
  typePlaceholder: string;
  emptyText: string;
} {
  const memberCount = entity.members?.length ?? 0;
  if (entity.kind === 'service' || entity.kind === 'gateway' || entity.kind === 'component') {
    return {
      mode: 'members',
      memberKind: 'endpoint',
      label: trLocale(locale, '接口', 'Endpoints'),
      quickAddTitle: trLocale(locale, '快速新增接口', 'Quick Add Endpoint'),
      addButtonTitle: trLocale(locale, '新增接口', 'Add endpoint'),
      count: memberCount,
      namePlaceholder: trLocale(
        locale,
        '如 POST /v1/orders 或 CreateOrder',
        'e.g. POST /v1/orders or CreateOrder',
      ),
      typePlaceholder: trLocale(locale, '请求/协议类型', 'Protocol / Type'),
      emptyText: trLocale(
        locale,
        '尚未定义暴露接口，添加后可配置入参/响应契约并一键生成时序图',
        'No endpoints defined yet. Add one to configure request/response contracts and generate sequence diagrams.',
      ),
    };
  }
  if (entity.kind === 'external') {
    return {
      mode: 'members',
      memberKind: 'endpoint',
      label: trLocale(locale, '接口', 'Endpoints'),
      quickAddTitle: trLocale(locale, '快速新增接口', 'Quick Add Endpoint'),
      addButtonTitle: trLocale(locale, '新增接口', 'Add endpoint'),
      count: memberCount,
      namePlaceholder: trLocale(locale, '如 POST /v1/charges', 'e.g. POST /v1/charges'),
      typePlaceholder: trLocale(locale, '协议/契约', 'Protocol / Contract'),
      emptyText: trLocale(
        locale,
        '可在此登记本系统调用的第三方接口契约',
        'Register third-party API contracts called by this system.',
      ),
    };
  }
  if (entity.kind === 'table') {
    return {
      mode: 'members',
      memberKind: 'column',
      label: trLocale(locale, '字段', 'Columns'),
      quickAddTitle: trLocale(locale, '快速新增字段', 'Quick Add Column'),
      addButtonTitle: trLocale(locale, '新增字段', 'Add column'),
      count: memberCount,
      namePlaceholder: trLocale(locale, '列名，如 order_id', 'Column, e.g. order_id'),
      typePlaceholder: 'bigint / varchar(64)',
      emptyText: trLocale(
        locale,
        '暂无字段定义，在下方添加数据表列与主外键约束',
        'No columns yet. Add table columns and PK/FK constraints below.',
      ),
    };
  }
  if (entity.kind === 'cache_key' || entity.kind === 'event_schema') {
    return {
      mode: 'members',
      memberKind: 'column',
      label: trLocale(locale, '字段', 'Fields'),
      quickAddTitle: trLocale(locale, '快速新增字段', 'Quick Add Field'),
      addButtonTitle: trLocale(locale, '新增字段', 'Add field'),
      count: memberCount,
      namePlaceholder: trLocale(locale, '字段名，如 status', 'Field, e.g. status'),
      typePlaceholder: 'string / int64',
      emptyText: trLocale(
        locale,
        '暂无数据结构字段，在下方补充键或事件载荷字段',
        'No fields yet. Add key or event payload fields below.',
      ),
    };
  }
  if (entity.kind === 'queue') {
    return {
      mode: 'members',
      memberKind: 'topic',
      label: trLocale(locale, '主题', 'Topics'),
      quickAddTitle: trLocale(locale, '快速新增主题', 'Quick Add Topic'),
      addButtonTitle: trLocale(locale, '新增主题', 'Add topic'),
      count: memberCount,
      namePlaceholder: trLocale(locale, '主题名，如 trade.order.created', 'Topic, e.g. trade.order.created'),
      typePlaceholder: 'Protobuf / JSON',
      emptyText: trLocale(
        locale,
        '尚未声明消息主题，添加后可配置分区、契约与消费时序',
        'No topics declared yet. Add one to configure partitions, contracts, and consumer sequences.',
      ),
    };
  }
  return {
    mode: 'children',
    memberKind: 'column',
    label: trLocale(locale, '包含', 'Children'),
    quickAddTitle: trLocale(locale, '快速新增包含', 'Quick Add Member'),
    addButtonTitle: trLocale(locale, '新增包含', 'Add member'),
    count: childCount,
    namePlaceholder: trLocale(locale, '成员名', 'Member name'),
    typePlaceholder: trLocale(locale, '类型', 'Type'),
    emptyText:
      entity.kind === 'database'
        ? trLocale(
            locale,
            '当前数据库下尚未建模数据表，点击上方进入 ER 视图创建表结构',
            'No tables modeled in this database yet. Open the ER view above to create tables.',
          )
        : entity.kind === 'cache'
          ? trLocale(
              locale,
              '当前缓存下尚未建模键空间，点击上方进入 Cache 视图定义 Key',
              'No cache keys modeled yet. Open the Cache view above to define keys.',
            )
          : trLocale(
              locale,
              '当前业务域下暂无归属子实体，可在其他实体的「所属业务域」中归入',
              'No child entities in this domain yet. Assign entities via their "Parent Domain" field.',
            ),
  };
}

/**
 * 收集某个实体的所有后代实体 ID（含自身），带 visited 防环保护
 */
function collectEntityFamily(
  rootId: string,
  entities: Record<string, Entity>,
): Set<string> {
  const family = new Set<string>([rootId]);
  for (const candidate of Object.values(entities)) {
    const visited = new Set<string>();
    let curr: string | undefined = candidate.id;
    while (curr !== undefined) {
      if (curr === rootId) {
        family.add(candidate.id);
        break;
      }
      if (visited.has(curr)) break;
      visited.add(curr);
      const ent: Entity | undefined = entities[curr];
      curr = ent?.parentId;
    }
  }
  return family;
}

function ToggleSwitch({
  checked,
  onChange,
  label,
  hint,
  isDark,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  isDark: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition ${
        isDark
          ? 'border-white/10 bg-[#090E18] hover:border-white/20'
          : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
      }`}
    >
      <div className="min-w-0">
        <div className="text-[11.5px] font-medium leading-tight">{label}</div>
        {hint !== undefined && (
          <div className={`mt-0.5 text-[10px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
            {hint}
          </div>
        )}
      </div>
      <span
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-sky-500' : isDark ? 'bg-slate-700' : 'bg-slate-300'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}

function ContractFieldsEditor({
  title,
  fields,
  onChange,
  inputClass,
  dividerClass,
  mutedText,
}: {
  title: string;
  fields: ContractField[];
  onChange: (next: ContractField[]) => void;
  inputClass: string;
  dividerClass: string;
  mutedText: string;
}) {
  const { tr } = useI18n();
  const [nameDraft, setNameDraft] = useState('');
  const [typeDraft, setTypeDraft] = useState('');

  const addField = (): void => {
    const n = nameDraft.trim();
    if (n === '') return;
    const t = typeDraft.trim() || 'string';
    onChange([...fields, { name: n, type: t, required: true }]);
    setNameDraft('');
    setTypeDraft('');
  };

  return (
    <div className={`space-y-1.5 rounded-lg border p-2 ${dividerClass}`}>
      <div className="flex items-center justify-between">
        <span className={`text-[10.5px] font-medium ${mutedText}`}>
          {title} ({fields.length})
        </span>
      </div>
      {fields.length > 0 && (
        <div className="space-y-1">
          {fields.map((f, idx) => (
            <div
              key={`${f.name}-${idx}`}
              className="flex items-center justify-between gap-1.5 rounded-md bg-slate-500/10 px-2 py-1 font-mono text-[10.5px]"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium">{f.name}</span>
                <span className={`shrink-0 text-[10px] ${mutedText}`}>{f.type}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      fields.map((item, i) =>
                        i === idx ? { ...item, required: item.required !== true } : item,
                      ),
                    )
                  }
                  className={`rounded px-1 py-0.5 text-[9px] font-semibold transition ${
                    f.required === true
                      ? 'bg-amber-500/20 text-amber-400'
                      : 'bg-slate-500/15 text-slate-400'
                  }`}
                  title={tr('切换必填/可选', 'Toggle required / optional')}
                >
                  {f.required === true ? tr('必填', 'Req') : tr('可选', 'Opt')}
                </button>
                <button
                  type="button"
                  onClick={() => onChange(fields.filter((_, i) => i !== idx))}
                  className="rounded p-0.5 opacity-60 hover:text-rose-400 hover:opacity-100"
                  title={tr('移除字段', 'Remove field')}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-1">
        <input
          type="text"
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && nameDraft.trim() !== '') {
              e.preventDefault();
              addField();
            }
          }}
          placeholder={tr('字段名', 'Field name')}
          className={`min-w-0 flex-1 rounded-md border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
        />
        <input
          type="text"
          value={typeDraft}
          onChange={(e) => setTypeDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && nameDraft.trim() !== '') {
              e.preventDefault();
              addField();
            }
          }}
          placeholder={tr('类型', 'Type')}
          className={`w-24 rounded-md border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
        />
        <button
          type="button"
          disabled={nameDraft.trim() === ''}
          onClick={addField}
          className="shrink-0 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 text-sky-400 hover:bg-sky-500/25 disabled:opacity-40"
          title={tr('添加字段', 'Add field')}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * 外层薄壳：未选中任何节点/连线或处于 Zen 模式时直接卸载内层面板，
 * 避免平时拖拽、平移、缩放时订阅整个 workspace 或重跑 projectView/impactAnalysis。
 */
export function FloatingInspector() {
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const selectedEdgeId = useWorkspaceStore((s) => s.selectedEdgeId);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  if (zenMode || !inspectorOpen || (selectedEntityId === null && selectedEdgeId === null)) {
    return null;
  }

  return (
    <FloatingInspectorContent
      selectedEntityId={selectedEntityId}
      selectedEdgeId={selectedEdgeId}
    />
  );
}

function FloatingInspectorContent({
  selectedEntityId,
  selectedEdgeId,
}: {
  selectedEntityId: string | null;
  selectedEdgeId: string | null;
}) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const lockedEntityIds = useWorkspaceStore((s) => s.lockedEntityIds);
  const egoFocus = useWorkspaceStore((s) => s.egoFocus);
  const impactFocus = useWorkspaceStore((s) => s.impactFocus);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const theme = useWorkspaceStore((s) => s.theme);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const inspectorWidth = useWorkspaceStore((s) => s.inspectorWidth);

  const closeInspector = useWorkspaceStore((s) => s.closeInspector);
  const setInspectorWidth = useWorkspaceStore((s) => s.setInspectorWidth);
  const updateEntity = useWorkspaceStore((s) => s.updateEntity);
  const updateRelation = useWorkspaceStore((s) => s.updateRelation);
  const reverseRelationDirection = useWorkspaceStore((s) => s.reverseRelationDirection);
  const deleteRelationsFromModel = useWorkspaceStore((s) => s.deleteRelationsFromModel);
  const addStepToFlow = useWorkspaceStore((s) => s.addStepToFlow);
  const removeStepFromFlow = useWorkspaceStore((s) => s.removeStepFromFlow);
  const createView = useWorkspaceStore((s) => s.createView);
  const toggleNodeLock = useWorkspaceStore((s) => s.toggleNodeLock);
  const toggleEdgeHidden = useWorkspaceStore((s) => s.toggleEdgeHidden);
  const updateNodeStyle = useWorkspaceStore((s) => s.updateNodeStyle);
  const updateEdgeStyle = useWorkspaceStore((s) => s.updateEdgeStyle);
  const setEgoFocus = useWorkspaceStore((s) => s.setEgoFocus);
  const setImpactFocus = useWorkspaceStore((s) => s.setImpactFocus);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const openOrCreateEndpointFlow = useWorkspaceStore((s) => s.openOrCreateEndpointFlow);
  const openFlowSequenceView = useWorkspaceStore((s) => s.openFlowSequenceView);
  const drillDownEntity = useWorkspaceStore((s) => s.drillDownEntity);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);
  const { tr, locale } = useI18n();
  const deleteEntityFromModel = useWorkspaceStore((s) => s.deleteEntityFromModel);
  const openAdrEditor = useWorkspaceStore((s) => s.openAdrEditor);
  const unlinkAdrFromEntity = useWorkspaceStore((s) => s.unlinkAdrFromEntity);

  // 左侧边缘拖拽调宽状态
  const dragStartXRef = useRef<number | null>(null);
  const dragStartWidthRef = useRef<number>(inspectorWidth);
  const [isResizing, setIsResizing] = useState(false);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartXRef.current = e.clientX;
      dragStartWidthRef.current = inspectorWidth;
      setIsResizing(true);
    },
    [inspectorWidth],
  );

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (dragStartXRef.current === null) return;
      const delta = dragStartXRef.current - e.clientX;
      setInspectorWidth(dragStartWidthRef.current + delta);
    },
    [setInspectorWidth],
  );

  const handleResizePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    dragStartXRef.current = null;
    setIsResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const [activeTab, setActiveTab] = useState<EntityInspectorTab>('overview');
  const [copiedId, setCopiedId] = useState(false);
  const [confirmDeleteEntity, setConfirmDeleteEntity] = useState(false);
  const [confirmDeleteRelId, setConfirmDeleteRelId] = useState<string | null>(null);

  // 基础资料辅助草稿
  const [techInput, setTechInput] = useState('');
  const [editingTechIdx, setEditingTechIdx] = useState<number | null>(null);
  const [editingTechDraft, setEditingTechDraft] = useState('');
  const [newLinkLabel, setNewLinkLabel] = useState('');
  const [newLinkUrl, setNewLinkUrl] = useState('');
  const [addingLink, setAddingLink] = useState(false);
  const [newCompositeIdx, setNewCompositeIdx] = useState('');

  // 成员快捷新增草稿（按接口 / 主题 / 字段自动适配）
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberType, setNewMemberType] = useState('');
  const [newMemberIdempotent, setNewMemberIdempotent] = useState(false);
  const [newMemberPartitions, setNewMemberPartitions] = useState('');
  const [newMemberConstraints, setNewMemberConstraints] = useState<ColumnConstraint[]>([]);

  // 成员编辑草稿（按 member.kind 精准暴露字段）
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberType, setEditMemberType] = useState('');
  const [editMemberConstraints, setEditMemberConstraints] = useState<ColumnConstraint[]>([]);
  const [editMemberDefaultValue, setEditMemberDefaultValue] = useState('');
  const [editMemberDescription, setEditMemberDescription] = useState('');
  const [editMemberContractRef, setEditMemberContractRef] = useState('');
  const [editMemberPartitions, setEditMemberPartitions] = useState('');
  const [editMemberIdempotent, setEditMemberIdempotent] = useState(false);
  const [editMemberPii, setEditMemberPii] = useState(false);
  const [editMemberReqFields, setEditMemberReqFields] = useState<ContractField[]>([]);
  const [editMemberResFields, setEditMemberResFields] = useState<ContractField[]>([]);
  const [showContractFieldsInEdit, setShowContractFieldsInEdit] = useState(false);

  const [stepFlowDraftByRel, setStepFlowDraftByRel] = useState<Record<string, string>>({});
  const [stepOrderDraftByRel, setStepOrderDraftByRel] = useState<Record<string, string>>({});
  const [impactCopied, setImpactCopied] = useState(false);

  const activeView = workspace.views[activeViewId];
  const selectedEntity =
    selectedEntityId !== null ? workspace.model.entities[selectedEntityId] : undefined;

  // 实体名称本地草稿：清空时不写入空字符串触发 Hard Error 写盘阻断，失焦若为空自动恢复原名
  const [entityNameDraft, setEntityNameDraft] = useState(selectedEntity?.name ?? '');
  useEffect(() => {
    setEntityNameDraft(selectedEntity?.name ?? '');
    setEditingMemberId(null);
    setTechInput('');
    setEditingTechIdx(null);
    setEditingTechDraft('');
    setNewMemberName('');
    setNewMemberType('');
    setNewMemberIdempotent(false);
    setNewMemberPartitions('');
    setNewMemberConstraints([]);
    setAddingLink(false);
    setNewLinkLabel('');
    setNewLinkUrl('');
    setNewCompositeIdx('');
    setConfirmDeleteEntity(false);
    setCopiedId(false);
  }, [selectedEntity?.id, selectedEntity?.name]);

  // 切换实体时回到「属性」默认页签，确保名称输入与核心配置立即可见
  useEffect(() => {
    setActiveTab('overview');
  }, [selectedEntity?.id]);

  // 自动重置二次删除确认
  useEffect(() => {
    if (!confirmDeleteEntity) return;
    const timer = window.setTimeout(() => setConfirmDeleteEntity(false), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteEntity]);

  useEffect(() => {
    if (confirmDeleteRelId === null) return;
    const timer = window.setTimeout(() => setConfirmDeleteRelId(null), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteRelId]);

  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );

  // 若选中边，按与画布完全一致的投影参数解析对应的 RenderedEdge
  const selectedEdge: RenderedEdge | undefined = useMemo(() => {
    if (selectedEdgeId === null || activeView === undefined) return undefined;
    const opts: ProjectionFilterOptions = {
      enabledChannels,
      domainSummaryMode,
    };
    if (consolidateEdgesOverride !== null) {
      opts.consolidateEdgesOverride = consolidateEdgesOverride;
    }
    if (activeFlowId !== null) {
      opts.activeFlowId = activeFlowId;
      if (activeFlowStepOrder !== null) {
        opts.activeFlowStepOrder = activeFlowStepOrder;
      }
    }
    if (egoFocus !== null) {
      opts.egoFocus = egoFocus;
    }
    const proj = projectView(effectiveModel, activeView, opts);
    return proj.edges.find((e) => e.id === selectedEdgeId);
  }, [
    selectedEdgeId,
    activeView,
    effectiveModel,
    enabledChannels,
    domainSummaryMode,
    consolidateEdgesOverride,
    activeFlowId,
    activeFlowStepOrder,
    egoFocus,
  ]);

  // 直接子实体（用于 Database / Cache / Domain 的「包含」页签）
  const childEntities = useMemo(() => {
    if (selectedEntity === undefined) return [];
    return Object.values(workspace.model.entities)
      .filter((e) => e.parentId === selectedEntity.id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedEntity, workspace.model.entities]);

  // 可选父级归属候选（带防环校验）
  const parentCandidates = useMemo(() => {
    if (selectedEntity === undefined) return [];
    const cfg = allowedParentConfigForKind(selectedEntity.kind, locale);
    if (cfg === null) return [];
    const selfFamily = collectEntityFamily(selectedEntity.id, workspace.model.entities);
    return Object.values(workspace.model.entities)
      .filter(
        (candidate) =>
          cfg.parentKinds.includes(candidate.kind) && !selfFamily.has(candidate.id),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedEntity, workspace.model.entities, locale]);

  // 直接上下游连线速览（按对端实体聚合）
  const directConnections = useMemo(() => {
    if (selectedEntity === undefined) return { incoming: [], outgoing: [] };

    interface GroupedConn {
      entity: Entity;
      count: number;
      labels: string[];
    }

    const inMap = new Map<string, GroupedConn>();
    const outMap = new Map<string, GroupedConn>();

    const pushConn = (map: Map<string, GroupedConn>, peer: Entity, label: string): void => {
      const existing = map.get(peer.id);
      if (existing === undefined) {
        map.set(peer.id, { entity: peer, count: 1, labels: [label] });
      } else {
        existing.count += 1;
        if (!existing.labels.includes(label)) {
          existing.labels.push(label);
        }
      }
    };

    for (const rel of Object.values(workspace.model.relations)) {
      const kindPair = RELATION_KIND_LABELS[rel.kind];
      const label = rel.protocol ?? rel.label ?? trLocale(locale, kindPair.zh, kindPair.en);
      if (rel.target.entityId === selectedEntity.id && rel.source.entityId !== selectedEntity.id) {
        const src = workspace.model.entities[rel.source.entityId];
        if (src !== undefined) pushConn(inMap, src, label);
      }
      if (rel.source.entityId === selectedEntity.id && rel.target.entityId !== selectedEntity.id) {
        const tgt = workspace.model.entities[rel.target.entityId];
        if (tgt !== undefined) pushConn(outMap, tgt, label);
      }
    }

    const toSorted = (map: Map<string, GroupedConn>) =>
      Array.from(map.values())
        .sort((a, b) => a.entity.name.localeCompare(b.entity.name))
        .map((item) => ({
          entity: item.entity,
          count: item.count,
          summaryLabel:
            item.labels.slice(0, 2).join(' / ') + (item.count > 1 ? ` ×${item.count}` : ''),
        }));

    return {
      incoming: toSorted(inMap),
      outgoing: toSorted(outMap),
    };
  }, [selectedEntity, workspace.model.entities, workspace.model.relations, locale]);

  // 反向链路索引（Reverse Flow Index）
  const participatingFlows = useMemo(() => {
    if (selectedEntity === undefined) return [];
    const family = collectEntityFamily(selectedEntity.id, workspace.model.entities);
    const hits: Array<{ flow: Flow; orders: number[] }> = [];

    for (const flow of Object.values(workspace.model.flows)) {
      const orders = new Set<number>();
      for (const step of flow.steps) {
        const rel = workspace.model.relations[step.relationId];
        if (rel === undefined) continue;
        if (family.has(rel.source.entityId) || family.has(rel.target.entityId)) {
          orders.add(step.order);
        }
      }
      if (orders.size > 0) {
        hits.push({
          flow,
          orders: Array.from(orders).sort((a, b) => a - b),
        });
      }
    }
    return hits;
  }, [selectedEntity, workspace.model.entities, workspace.model.flows, workspace.model.relations]);

  const linkedAdrs = useMemo(() => {
    if (selectedEntity === undefined) return [];
    return Object.values(workspace.model.adrs ?? {}).filter(
      (adr) => adr.entityIds?.includes(selectedEntity.id) ?? false,
    );
  }, [selectedEntity, workspace.model.adrs]);

  const drillView = useMemo(() => {
    if (selectedEntity === undefined) return undefined;
    return Object.values(workspace.views).find((v) => v.rootEntityId === selectedEntity.id);
  }, [selectedEntity, workspace.views]);

  const impactReport = useMemo(() => {
    if (impactFocus === null) return null;
    return analyzeEntityImpact(workspace, impactFocus.entityId, {
      maxDepth: impactFocus.maxDepth,
      direction: impactFocus.direction,
    });
  }, [workspace, impactFocus]);

  if (selectedEntity === undefined && selectedEdge === undefined) {
    return null;
  }

  const isDark = theme === 'dark';
  const drawerClass = isDark
    ? 'bg-[#0F1623]/95 border-[#1F2937] text-slate-100 shadow-2xl shadow-black/60'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const cardSurface = isDark
    ? 'bg-[#141D2E]/80 border-white/10'
    : 'bg-slate-50/80 border-slate-200/80';
  const inputClass = isDark
    ? 'bg-[#090E18] border-white/10 text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:ring-1 focus:ring-sky-500/20'
    : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:ring-1 focus:ring-sky-500/20';
  const dividerClass = isDark ? 'border-white/10' : 'border-slate-200/80';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const fieldLabelClass = `block text-[11px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`;
  const fieldInputClass = `mt-1 w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none transition ${inputClass}`;
  const monoFieldInputClass = `mt-1 w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11.5px] outline-none transition ${inputClass}`;
  // 与左侧 LeftNavRail 对称贴齐：顶栏 40px 下沿，底栏 28px（或展开抽屉）上沿
  const bottomOffset = drawerOpen ? drawerHeight + 28 : 28;

  const resizeHandleEl = (
    <div
      data-testid="inspector-resize-handle"
      onPointerDown={handleResizePointerDown}
      onPointerMove={handleResizePointerMove}
      onPointerUp={handleResizePointerUp}
      onPointerCancel={handleResizePointerUp}
      onDoubleClick={() => setInspectorWidth(400)}
      title={tr('拖拽调整右侧抽屉宽度（双击重置为 400px）', 'Drag to resize inspector drawer (double-click to reset to 400px)')}
      className="group absolute inset-y-0 -left-1.5 z-40 flex w-3 cursor-col-resize items-center justify-center touch-none select-none"
    >
      <div
        className={`h-full w-[2px] transition-colors ${
          isResizing ? 'bg-sky-400' : 'bg-transparent group-hover:bg-sky-400/70'
        }`}
      />
    </div>
  );

  const commitTechTokens = (entity: Entity, raw: string): void => {
    const incoming = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter((s) => s !== '');
    if (incoming.length === 0) {
      setTechInput('');
      return;
    }
    const existing = entity.tech ?? [];
    const seen = new Set(existing.map((t) => t.toLowerCase()));
    const merged = [...existing];
    for (const token of incoming) {
      if (!seen.has(token.toLowerCase())) {
        seen.add(token.toLowerCase());
        merged.push(token);
      }
    }
    setTechInput('');
    if (merged.length !== existing.length) {
      updateEntity(entity.id, (prev) => ({ ...prev, tech: merged }));
    }
  };

  const removeTechToken = (entity: Entity, targetIndex: number): void => {
    const nextList = (entity.tech ?? []).filter((_, idx) => idx !== targetIndex);
    setEditingTechIdx(null);
    updateEntity(entity.id, (prev) => {
      const next = { ...prev };
      if (nextList.length > 0) next.tech = nextList;
      else delete next.tech;
      return next;
    });
  };

  const commitEditTechToken = (entity: Entity, targetIndex: number, raw: string): void => {
    const trimmed = raw.trim();
    setEditingTechIdx(null);
    setEditingTechDraft('');
    const existing = entity.tech ?? [];
    if (targetIndex < 0 || targetIndex >= existing.length) return;
    if (trimmed === '') {
      removeTechToken(entity, targetIndex);
      return;
    }
    if (existing[targetIndex] === trimmed) return;
    const deduped: string[] = [];
    const seen = new Set<string>();
    existing.forEach((item, idx) => {
      const val = idx === targetIndex ? trimmed : item;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(val);
      }
    });
    updateEntity(entity.id, (prev) => ({ ...prev, tech: deduped }));
  };

  const handleAddExternalLink = (entity: Entity): void => {
    const label = newLinkLabel.trim();
    const url = newLinkUrl.trim();
    if (label === '' || url === '') return;
    updateEntity(
      entity.id,
      (prev) => ({
        ...prev,
        links: [...(prev.links ?? []), { label, url }],
      }),
      tr(`新增关联链接 ${label}`, `Add link ${label}`),
    );
    setNewLinkLabel('');
    setNewLinkUrl('');
    setAddingLink(false);
  };

  /**
   * 仅渲染逻辑设计层规格（数据表/缓存键/事件契约/L3 模块）；
   * 服务/数据库/网关/队列/缓存/业务域的部署运维属性不在此展示（保留底层 YAML 字段不破坏）。
   */
  const renderLogicalSpecForm = (entity: Entity): React.ReactNode | null => {
    switch (entity.kind) {
      case 'table':
        return (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className={fieldLabelClass}>{tr('Schema 名称', 'Schema Name')}</span>
                <input
                  type="text"
                  value={entity.spec?.schemaName ?? 'public'}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'table') return prev;
                      return { ...prev, spec: { ...prev.spec, schemaName: e.target.value } };
                    })
                  }
                  className={monoFieldInputClass}
                />
              </label>
              <label className="block">
                <span className={fieldLabelClass}>{tr('数据表类型', 'Table Kind')}</span>
                <select
                  value={entity.spec?.tableKind ?? 'entity'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'entity' || v === 'junction' || v === 'log' || v === 'partitioned') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'table') return prev;
                        return { ...prev, spec: { ...prev.spec, tableKind: v } };
                      });
                    }
                  }}
                  className={monoFieldInputClass}
                >
                  <option value="entity">{tr('实体表 (entity)', 'Entity Table (entity)')}</option>
                  <option value="junction">{tr('关联表 (junction)', 'Junction Table (junction)')}</option>
                  <option value="log">{tr('流水/日志表 (log)', 'Log Table (log)')}</option>
                  <option value="partitioned">{tr('分区表 (partitioned)', 'Partitioned Table (partitioned)')}</option>
                </select>
              </label>
            </div>

            {/* 联合索引编辑 */}
            <div>
              <span className={fieldLabelClass}>{tr('联合索引', 'Composite Indexes')}</span>
              {(entity.spec?.compositeIndexes?.length ?? 0) > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {entity.spec?.compositeIndexes?.map((cols, idx) => (
                    <span
                      key={`${cols.join('_')}_${idx}`}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10.5px] ${inputClass}`}
                    >
                      <span>({cols.join(', ')})</span>
                      <button
                        type="button"
                        onClick={() =>
                          updateEntity(entity.id, (prev) => {
                            if (prev.kind !== 'table') return prev;
                            const nextIdxs = (prev.spec?.compositeIndexes ?? []).filter(
                              (_, i) => i !== idx,
                            );
                            const nextSpec = { ...prev.spec };
                            if (nextIdxs.length > 0) nextSpec.compositeIndexes = nextIdxs;
                            else delete nextSpec.compositeIndexes;
                            return { ...prev, spec: nextSpec };
                          })
                        }
                        className="opacity-55 hover:text-rose-400 hover:opacity-100"
                        title={tr('移除联合索引', 'Remove composite index')}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-1.5 flex gap-1.5">
                <input
                  type="text"
                  value={newCompositeIdx}
                  onChange={(e) => setNewCompositeIdx(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newCompositeIdx.trim() !== '') {
                      e.preventDefault();
                      const cols = newCompositeIdx
                        .split(/[,，\s]+/)
                        .map((s) => s.trim())
                        .filter((s) => s !== '');
                      if (cols.length > 0) {
                        updateEntity(entity.id, (prev) => {
                          if (prev.kind !== 'table') return prev;
                          return {
                            ...prev,
                            spec: {
                              ...prev.spec,
                              compositeIndexes: [...(prev.spec?.compositeIndexes ?? []), cols],
                            },
                          };
                        });
                        setNewCompositeIdx('');
                      }
                    }
                  }}
                  placeholder={tr('逗号分隔列名后回车，如 user_id, created_at', 'Comma-separated columns + Enter, e.g. user_id, created_at')}
                  className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1 font-mono text-[11px] outline-none ${inputClass}`}
                />
              </div>
            </div>
          </div>
        );

      case 'cache_key':
        return (
          <div className="space-y-2.5">
            <label className="block">
              <span className={fieldLabelClass}>{tr('键命名模式', 'Key Pattern')}</span>
              <input
                type="text"
                value={entity.spec?.keyPattern ?? ''}
                placeholder="order:detail:{order_id}"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache_key') return prev;
                    return { ...prev, spec: { ...prev.spec, keyPattern: e.target.value } };
                  })
                }
                className={monoFieldInputClass}
              />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className={fieldLabelClass}>{tr('数据结构', 'Data Structure')}</span>
                <select
                  value={entity.spec?.dataStructure ?? 'hash'}
                  onChange={(e) => {
                    const v = e.target.value as CacheDataStructure;
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'cache_key') return prev;
                      return { ...prev, spec: { ...prev.spec, dataStructure: v } };
                    });
                  }}
                  className={monoFieldInputClass}
                >
                  <option value="string">string</option>
                  <option value="hash">hash</option>
                  <option value="zset">zset</option>
                  <option value="list">list</option>
                  <option value="set">set</option>
                  <option value="stream">stream</option>
                  <option value="bitmap">bitmap</option>
                </select>
              </label>
              <label className="block">
                <span className={fieldLabelClass}>{tr('TTL 过期时间', 'TTL Expiration')}</span>
                <input
                  type="text"
                  value={entity.spec?.ttl ?? ''}
                  placeholder="30m / 24h"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'cache_key') return prev;
                      return { ...prev, spec: { ...prev.spec, ttl: e.target.value } };
                    })
                  }
                  className={monoFieldInputClass}
                />
              </label>
            </div>
            <label className="block">
              <span className={fieldLabelClass}>{tr('读写模式', 'Cache Pattern')}</span>
              <select
                value={entity.spec?.cachePattern ?? 'cache_aside'}
                onChange={(e) => {
                  const v = e.target.value as CachePattern;
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache_key') return prev;
                    return { ...prev, spec: { ...prev.spec, cachePattern: v } };
                  });
                }}
                className={monoFieldInputClass}
              >
                <option value="cache_aside">{tr('cache_aside (旁路缓存)', 'cache_aside (Cache-Aside)')}</option>
                <option value="write_through">{tr('write_through (直写)', 'write_through (Write-Through)')}</option>
                <option value="write_behind">{tr('write_behind (异步回写)', 'write_behind (Write-Behind)')}</option>
                <option value="distributed_lock">{tr('distributed_lock (分布式锁)', 'distributed_lock (Distributed Lock)')}</option>
                <option value="rate_limit">{tr('rate_limit (限流计数)', 'rate_limit (Rate Limit)')}</option>
              </select>
            </label>
            <ToggleSwitch
              checked={entity.spec?.evictionSafe !== false}
              onChange={(checked) =>
                updateEntity(entity.id, (prev) => {
                  if (prev.kind !== 'cache_key') return prev;
                  return { ...prev, spec: { ...prev.spec, evictionSafe: checked } };
                })
              }
              label={tr('允许 LRU 淘汰回源', 'Eviction Safe (LRU)')}
              hint={tr('内存淘汰后可安全从持久化存储重建', 'Can be safely rebuilt from persistent storage after eviction')}
              isDark={isDark}
            />
          </div>
        );

      case 'event_schema':
        return (
          <div className="space-y-2.5">
            <label className="block">
              <span className={fieldLabelClass}>{tr('主题名称', 'Topic Name')}</span>
              <input
                type="text"
                value={entity.spec?.topicName ?? ''}
                placeholder="trade.order.created.v1"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'event_schema') return prev;
                    return { ...prev, spec: { ...prev.spec, topicName: e.target.value } };
                  })
                }
                className={monoFieldInputClass}
              />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className={fieldLabelClass}>{tr('消息格式', 'Message Format')}</span>
                <select
                  value={entity.spec?.format ?? 'json'}
                  onChange={(e) => {
                    const v = e.target.value as EventFormat;
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, format: v } };
                    });
                  }}
                  className={monoFieldInputClass}
                >
                  <option value="json">json</option>
                  <option value="protobuf">protobuf</option>
                  <option value="avro">avro</option>
                </select>
              </label>
              <label className="block">
                <span className={fieldLabelClass}>{tr('留存周期', 'Retention')}</span>
                <input
                  type="text"
                  value={entity.spec?.retention ?? ''}
                  placeholder="7d"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, retention: e.target.value } };
                    })
                  }
                  className={monoFieldInputClass}
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className={fieldLabelClass}>{tr('分区键', 'Partition Key')}</span>
                <input
                  type="text"
                  value={entity.spec?.partitionKey ?? ''}
                  placeholder="order_id"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, partitionKey: e.target.value } };
                    })
                  }
                  className={monoFieldInputClass}
                />
              </label>
              <label className="block">
                <span className={fieldLabelClass}>{tr('幂等键', 'Idempotency Key')}</span>
                <input
                  type="text"
                  value={entity.spec?.idempotencyKey ?? ''}
                  placeholder="event_id"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, idempotencyKey: e.target.value } };
                    })
                  }
                  className={monoFieldInputClass}
                />
              </label>
            </div>
            <label className="block">
              <span className={fieldLabelClass}>{tr('死信主题 (DLQ)', 'Dead Letter Queue (DLQ)')}</span>
              <input
                type="text"
                value={entity.spec?.dlqTopic ?? ''}
                placeholder="trade.order.created.dlq"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'event_schema') return prev;
                    const nextSpec = { ...prev.spec };
                    if (e.target.value.trim() === '') delete nextSpec.dlqTopic;
                    else nextSpec.dlqTopic = e.target.value;
                    return { ...prev, spec: nextSpec };
                  })
                }
                className={monoFieldInputClass}
              />
            </label>
          </div>
        );

      case 'component':
        return (
          <div className="space-y-2.5">
            <label className="block">
              <span className={fieldLabelClass}>{tr('源码模块路径', 'Source Module Path')}</span>
              <input
                type="text"
                value={entity.spec?.modulePath ?? ''}
                placeholder="src/order/pricing"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'component') return prev;
                    return { ...prev, spec: { ...prev.spec, modulePath: e.target.value } };
                  })
                }
                className={monoFieldInputClass}
              />
            </label>
            <label className="block">
              <span className={fieldLabelClass}>{tr('核心职责', 'Core Responsibility')}</span>
              <input
                type="text"
                value={entity.spec?.responsibility ?? ''}
                placeholder={tr('如 订单计价与优惠分摊计算', 'e.g. Order pricing and discount allocation')}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'component') return prev;
                    return { ...prev, spec: { ...prev.spec, responsibility: e.target.value } };
                  })
                }
                className={fieldInputClass}
              />
            </label>
          </div>
        );

      case 'domain':
      case 'gateway':
      case 'service':
      case 'database':
      case 'queue':
      case 'cache':
      case 'external':
        return null;
    }
  };

  const handleAddMember = (entity: Entity): void => {
    const trimmed = newMemberName.trim();
    if (trimmed === '') return;
    const memberKind = defaultMemberKindForEntity(entity);
    const prefix = defaultMemberPrefix(memberKind);
    const existingIds = new Set((entity.members ?? []).map((m) => m.id));
    let candidateId = `${prefix}${sanitizeMemberSlug(trimmed)}`.slice(0, 56);
    if (!ID_PATTERN.test(candidateId)) {
      candidateId = `${prefix}item`;
    }
    let idx = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `${candidateId.slice(0, 52)}_${idx}`;
      idx += 1;
    }

    const nextMember: EntityMember = {
      id: candidateId,
      name: trimmed,
      kind: memberKind,
    };
    const dtype = newMemberType.trim();
    if (dtype !== '') {
      nextMember.dataType = dtype;
    }
    if (memberKind === 'endpoint' && newMemberIdempotent) {
      nextMember.idempotent = true;
    }
    if (memberKind === 'topic') {
      const pNum = Number(newMemberPartitions.trim());
      if (newMemberPartitions.trim() !== '' && Number.isFinite(pNum) && pNum > 0) {
        nextMember.partitions = Math.round(pNum);
      }
    }
    if (memberKind === 'column' && newMemberConstraints.length > 0) {
      nextMember.constraints = [...newMemberConstraints];
    }

    updateEntity(
      entity.id,
      (prev) => ({
        ...prev,
        members: [...(prev.members ?? []), nextMember],
      }),
      tr(`新增成员 ${trimmed}`, `Add member ${trimmed}`),
    );
    setNewMemberName('');
    setNewMemberType('');
    setNewMemberIdempotent(false);
    setNewMemberPartitions('');
    setNewMemberConstraints([]);
  };

  const beginEditMember = (member: EntityMember): void => {
    setEditingMemberId(member.id);
    setEditMemberName(member.name);
    setEditMemberType(member.dataType ?? '');
    setEditMemberConstraints([...(member.constraints ?? [])]);
    setEditMemberDefaultValue(member.defaultValue ?? '');
    setEditMemberDescription(member.description ?? '');
    setEditMemberContractRef(member.contractRef ?? '');
    setEditMemberPartitions(member.partitions !== undefined ? String(member.partitions) : '');
    setEditMemberIdempotent(member.idempotent === true);
    setEditMemberPii(member.sensitive === true);
    setEditMemberReqFields([...(member.requestFields ?? [])]);
    setEditMemberResFields([...(member.responseFields ?? [])]);
    setShowContractFieldsInEdit(
      (member.requestFields?.length ?? 0) > 0 || (member.responseFields?.length ?? 0) > 0,
    );
  };

  // ==================== 边检查器（右侧贴边可调宽抽屉） ====================
  if (selectedEdge !== undefined) {
    const srcEntity = workspace.model.entities[selectedEdge.sourceEntityId];
    const tgtEntity = workspace.model.entities[selectedEdge.targetEntityId];
    const srcName = srcEntity?.name ?? selectedEdge.sourceEntityId;
    const tgtName = tgtEntity?.name ?? selectedEdge.targetEntityId;
    const isEdgeHidden = activeView?.edges?.[selectedEdge.id]?.hidden === true;
    const singleRelId =
      selectedEdge.underlyingRelationIds.length === 1
        ? selectedEdge.underlyingRelationIds[0]
        : undefined;

    return (
      <aside
        data-testid="floating-inspector"
        style={{ width: `${inspectorWidth}px`, bottom: `${bottomOffset}px` }}
        className={`fixed right-0 top-[40px] z-[34] flex flex-col border-l backdrop-blur-xl ${drawerClass}`}
      >
        {resizeHandleEl}

        {/* 顶部头部 */}
        <div className={`border-b px-4 py-3 ${dividerClass}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">
                  {trLocale(
                    locale,
                    RELATION_KIND_LABELS[selectedEdge.kind].zh,
                    RELATION_KIND_LABELS[selectedEdge.kind].en,
                  )}
                </span>
                {selectedEdge.badgeText !== '' && (
                  <span
                    className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${dividerClass} ${mutedText}`}
                  >
                    {selectedEdge.badgeText}
                  </span>
                )}
                {selectedEdge.isRolledUp && (
                  <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
                    {tr('上卷汇总', 'Rolled Up')}
                  </span>
                )}
                {selectedEdge.isConsolidated && (
                  <span className="rounded-md bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-400">
                    {tr(
                      `合并 ${selectedEdge.underlyingRelationIds.length} 条`,
                      `${selectedEdge.underlyingRelationIds.length} Merged`,
                    )}
                  </span>
                )}
              </div>

              <div className="mt-2 flex items-center gap-1.5 text-[14px] font-semibold leading-snug">
                <button
                  type="button"
                  onClick={() => focusEntityInWorkspace(selectedEdge.sourceEntityId, false)}
                  className="truncate transition-colors hover:text-sky-400"
                  title={tr(`定位到 ${srcName}`, `Focus ${srcName}`)}
                >
                  {srcName}
                </button>
                <span className={`shrink-0 text-xs ${mutedText}`}>→</span>
                <button
                  type="button"
                  onClick={() => focusEntityInWorkspace(selectedEdge.targetEntityId, false)}
                  className="truncate transition-colors hover:text-sky-400"
                  title={tr(`定位到 ${tgtName}`, `Focus ${tgtName}`)}
                >
                  {tgtName}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={closeInspector}
              className="rounded-lg p-1.5 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100"
              title={tr('关闭检查器 (Esc)', 'Close inspector (Esc)')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => toggleEdgeHidden(selectedEdge.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                isEdgeHidden
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
                  : `${dividerClass} hover:bg-slate-500/10`
              }`}
            >
              {isEdgeHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <span>{isEdgeHidden ? tr('恢复显示', 'Show in View') : tr('视图隐藏', 'Hide in View')}</span>
            </button>

            {singleRelId !== undefined && !selectedEdge.isRolledUp && (
              <button
                type="button"
                onClick={() => reverseRelationDirection(singleRelId)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${dividerClass} hover:bg-slate-500/10`}
                title={tr('互换关系起点与终点方向', 'Swap source and target direction')}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>{tr('反转方向', 'Reverse')}</span>
              </button>
            )}
          </div>
        </div>

        {/* 底层关系明细列表 */}
        <div className="scroll-stable flex-1 space-y-3 overflow-y-auto py-4 pl-4 pr-2 text-xs">
          <div className="flex items-center justify-between">
            <span className={`text-[11px] font-semibold ${mutedText}`}>
              {tr('关系语义明细', 'Relation Semantics')} ({selectedEdge.underlyingRelationIds.length})
            </span>
          </div>

          <div className="space-y-3">
            {selectedEdge.underlyingRelationIds.map((relId) => {
              const rel = workspace.model.relations[relId];
              if (rel === undefined) return null;
              const relHidden = activeView?.edges?.[relId]?.hidden === true;
              const rSrc = workspace.model.entities[rel.source.entityId]?.name ?? rel.source.entityId;
              const rTgt = workspace.model.entities[rel.target.entityId]?.name ?? rel.target.entityId;
              const allFlows = Object.values(workspace.model.flows);
              const linkedSteps = allFlows.flatMap((fl) =>
                fl.steps
                  .filter((s) => s.relationId === rel.id)
                  .map((s) => ({ flowId: fl.id, flowName: fl.name, order: s.order })),
              );
              const rawStepFlow = stepFlowDraftByRel[rel.id] ?? '';
              const targetFlowId =
                rawStepFlow !== '' && workspace.model.flows[rawStepFlow] !== undefined
                  ? rawStepFlow
                  : (allFlows[0]?.id ?? '');
              const relOrderDraft = stepOrderDraftByRel[rel.id] ?? '1';
              const isConfirmingDel = confirmDeleteRelId === rel.id;

              return (
                <div
                  key={relId}
                  className={`space-y-2.5 rounded-xl border p-3.5 ${cardSurface} ${
                    relHidden ? 'opacity-60' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11px] font-medium text-sky-400">
                        {rel.id}
                      </div>
                      <div className={`mt-0.5 truncate text-[11px] ${mutedText}`}>
                        {rSrc} → {rTgt}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => toggleEdgeHidden(relId)}
                        className="rounded-md p-1 opacity-70 transition hover:bg-slate-500/15 hover:opacity-100"
                        title={
                          relHidden
                            ? tr('在当前视图恢复显示', 'Show this relation in current view')
                            : tr('在当前视图隐藏此关系', 'Hide this relation in current view')
                        }
                      >
                        {relHidden ? (
                          <Eye className="h-3.5 w-3.5 text-amber-400" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!isConfirmingDel) {
                            setConfirmDeleteRelId(rel.id);
                            return;
                          }
                          deleteRelationsFromModel([rel.id]);
                          setConfirmDeleteRelId(null);
                        }}
                        className={`rounded-md px-1.5 py-1 text-[10.5px] font-medium transition ${
                          isConfirmingDel
                            ? 'bg-rose-500/20 text-rose-400'
                            : 'opacity-60 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100'
                        }`}
                        title={tr('从模型中永久删除此关系', 'Permanently delete this relation from model')}
                      >
                        {isConfirmingDel ? tr('确认?', 'Confirm?') : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block">
                      <span className={fieldLabelClass}>{tr('关系类型', 'Relation Kind')}</span>
                      <select
                        value={rel.kind}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (
                            v === 'sync' ||
                            v === 'async' ||
                            v === 'data_rw' ||
                            v === 'foreign_key' ||
                            v === 'depends'
                          ) {
                            const nextKind: RelationKind = v;
                            updateRelation(rel.id, (prev) => ({ ...prev, kind: nextKind }));
                          }
                        }}
                        className={monoFieldInputClass}
                      >
                        <option value="sync">{tr('同步调用 (sync)', 'Sync Call (sync)')}</option>
                        <option value="async">{tr('异步消息 (async)', 'Async Event (async)')}</option>
                        <option value="data_rw">{tr('数据读写 (data_rw)', 'Data R/W (data_rw)')}</option>
                        <option value="foreign_key">{tr('外键 (foreign_key)', 'Foreign Key (foreign_key)')}</option>
                        <option value="depends">{tr('依赖 (depends)', 'Depends On (depends)')}</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className={fieldLabelClass}>{tr('通信协议', 'Protocol')}</span>
                      <input
                        type="text"
                        value={rel.protocol ?? ''}
                        placeholder="HTTP/2 / gRPC"
                        onChange={(e) =>
                          updateRelation(rel.id, (prev) => {
                            const next = { ...prev };
                            if (e.target.value !== '') next.protocol = e.target.value;
                            else delete next.protocol;
                            return next;
                          })
                        }
                        className={monoFieldInputClass}
                      />
                    </label>
                  </div>

                  {/* 常用协议快选胶囊 */}
                  {(() => {
                    const tgtRelEnt = workspace.model.entities[rel.target.entityId];
                    const protocolSuggestions = getProtocolSuggestionsForRelation(
                      rel.kind,
                      tgtRelEnt?.kind,
                    );
                    if (protocolSuggestions.length === 0) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className={`mr-0.5 text-[10px] ${mutedText}`}>{tr('协议：', 'Presets:')}</span>
                        {protocolSuggestions.map((proto) => {
                          const active =
                            (rel.protocol ?? '').toLowerCase() === proto.toLowerCase();
                          return (
                            <button
                              key={proto}
                              type="button"
                              onClick={() =>
                                updateRelation(rel.id, (prev) => ({
                                  ...prev,
                                  protocol: proto,
                                }))
                              }
                              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] transition ${
                                active
                                  ? 'border-sky-500/60 bg-sky-500/20 font-medium text-sky-400'
                                  : isDark
                                    ? 'border-white/10 bg-white/5 text-slate-400 hover:border-sky-500/40 hover:text-sky-300'
                                    : 'border-slate-200 bg-white text-slate-600 hover:border-sky-500/50 hover:text-sky-600'
                              }`}
                            >
                              {proto}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* 源 / 目标接口或主题精确绑定 */}
                  {(() => {
                    const srcRelEnt = workspace.model.entities[rel.source.entityId];
                    const tgtRelEnt = workspace.model.entities[rel.target.entityId];
                    const srcMembers = srcRelEnt?.members ?? [];
                    const tgtMembers = tgtRelEnt?.members ?? [];
                    if (srcMembers.length === 0 && tgtMembers.length === 0) return null;
                    const memberLabelFor = (ent: Entity | undefined): string => {
                      if (ent === undefined) return tr('成员', 'Member');
                      if (ent.kind === 'queue') return tr('主题', 'Topic');
                      if (isDataSchemaEntityKind(ent.kind)) return tr('字段', 'Field');
                      return tr('接口', 'Endpoint');
                    };
                    const srcMemberLabel = memberLabelFor(srcRelEnt);
                    const tgtMemberLabel = memberLabelFor(tgtRelEnt);
                    return (
                      <div
                        className={`grid gap-2 ${
                          srcMembers.length > 0 && tgtMembers.length > 0
                            ? 'grid-cols-2'
                            : 'grid-cols-1'
                        }`}
                      >
                        {srcMembers.length > 0 && (
                          <label className="block">
                            <span className={fieldLabelClass}>
                              {tr(`源${srcMemberLabel} (${rSrc})`, `Source ${srcMemberLabel} (${rSrc})`)}
                            </span>
                            <select
                              data-testid={`edge-bind-source-member-${rel.id}`}
                              value={rel.source.memberId ?? ''}
                              onChange={(e) => {
                                const mId = e.target.value;
                                updateRelation(rel.id, (prev) => {
                                  const nextSource = { ...prev.source };
                                  if (mId !== '') nextSource.memberId = mId;
                                  else delete nextSource.memberId;
                                  return { ...prev, source: nextSource };
                                });
                              }}
                              className={monoFieldInputClass}
                            >
                              <option value="">
                                {tr(`不限定具体${srcMemberLabel}`, `Any ${srcMemberLabel.toLowerCase()}`)}
                              </option>
                              {srcMembers.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        {tgtMembers.length > 0 && (
                          <label className="block">
                            <span className={fieldLabelClass}>
                              {tr(`目标${tgtMemberLabel} (${rTgt})`, `Target ${tgtMemberLabel} (${rTgt})`)}
                            </span>
                            <select
                              data-testid={`edge-bind-target-member-${rel.id}`}
                              value={rel.target.memberId ?? ''}
                              onChange={(e) => {
                                const mId = e.target.value;
                                const picked = tgtMembers.find((m) => m.id === mId);
                                updateRelation(rel.id, (prev) => {
                                  const nextTarget = { ...prev.target };
                                  if (mId !== '') nextTarget.memberId = mId;
                                  else delete nextTarget.memberId;
                                  const next = { ...prev, target: nextTarget };
                                  if (
                                    picked !== undefined &&
                                    (prev.label === undefined || prev.label.trim() === '')
                                  ) {
                                    next.label = picked.name;
                                  }
                                  return next;
                                });
                              }}
                              className={monoFieldInputClass}
                            >
                              <option value="">
                                {tr(`不限定具体${tgtMemberLabel}`, `Any ${tgtMemberLabel.toLowerCase()}`)}
                              </option>
                              {tgtMembers.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block">
                      <span className={fieldLabelClass}>{tr('调用标签', 'Call Label')}</span>
                      <input
                        type="text"
                        value={rel.label ?? ''}
                        placeholder={tr('动作描述', 'Action label')}
                        onChange={(e) =>
                          updateRelation(rel.id, (prev) => {
                            const next = { ...prev };
                            if (e.target.value !== '') next.label = e.target.value;
                            else delete next.label;
                            return next;
                          })
                        }
                        className={fieldInputClass}
                      />
                    </label>
                    {rel.kind === 'foreign_key' ? (
                      <label className="block">
                        <span className={fieldLabelClass}>{tr('基数关系', 'Cardinality')}</span>
                        <select
                          value={rel.cardinality ?? 'N:1'}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === '1:1' || v === '1:N' || v === 'N:1' || v === 'N:M') {
                              const nextCard: Cardinality = v;
                              updateRelation(rel.id, (prev) => ({
                                ...prev,
                                cardinality: nextCard,
                              }));
                            }
                          }}
                          className={monoFieldInputClass}
                        >
                          <option value="N:1">N:1</option>
                          <option value="1:N">1:N</option>
                          <option value="1:1">1:1</option>
                          <option value="N:M">N:M</option>
                        </select>
                      </label>
                    ) : (
                      <label className="block">
                        <span className={fieldLabelClass}>{tr('超时 (ms)', 'Timeout (ms)')}</span>
                        <input
                          type="number"
                          value={rel.timeoutMs ?? ''}
                          placeholder="1000"
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            updateRelation(rel.id, (prev) => {
                              const next = { ...prev };
                              const num = Number(raw);
                              if (raw !== '' && Number.isFinite(num) && num >= 0) {
                                next.timeoutMs = Math.round(num);
                              } else {
                                delete next.timeoutMs;
                              }
                              return next;
                            });
                          }}
                          className={monoFieldInputClass}
                        />
                      </label>
                    )}
                  </div>

                  <label className="block">
                    <span className={fieldLabelClass}>{tr('关系说明', 'Description')}</span>
                    <input
                      type="text"
                      value={rel.description ?? ''}
                      placeholder={tr('补充交互目的、数据流向或异常处理约定…', 'Describe purpose, data flow, or error handling…')}
                      onChange={(e) =>
                        updateRelation(rel.id, (prev) => {
                          const next = { ...prev };
                          if (e.target.value !== '') next.description = e.target.value;
                          else delete next.description;
                          return next;
                        })
                      }
                      className={fieldInputClass}
                    />
                  </label>

                  {rel.kind !== 'foreign_key' && (
                    <ToggleSwitch
                      checked={rel.retryable === true}
                      onChange={(checked) =>
                        updateRelation(rel.id, (prev) => {
                          const next = { ...prev };
                          if (checked) next.retryable = true;
                          else delete next.retryable;
                          return next;
                        })
                      }
                      label={tr('幂等可重试', 'Idempotent / Retryable')}
                      isDark={isDark}
                    />
                  )}

                  {/* 纯视图级连线外观自定义（仅落盘 views/*.view.yaml，绝不脏改 model/*.yaml） */}
                  {selectedEdgeId !== null && (() => {
                    const edgeStyle = activeView?.edges?.[selectedEdgeId]?.style;
                    return (
                      <div className={`space-y-2 border-t pt-2.5 ${dividerClass}`}>
                        <div className="flex items-center justify-between">
                          <span className={`text-[10.5px] font-medium ${mutedText}`}>
                            {tr('连线外观（仅当前视图）', 'Edge Appearance (View Only)')}
                          </span>
                          {edgeStyle !== undefined && (
                            <button
                              type="button"
                              onClick={() => updateEdgeStyle(selectedEdgeId, null)}
                              className="text-[10px] text-sky-400 hover:underline"
                            >
                              {tr('重置', 'Reset')}
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              { id: undefined, label: tr('跟随', 'Auto') },
                              { id: 'inline', label: tr('无框', 'Inline') },
                              { id: 'pill', label: tr('胶囊', 'Pill') },
                              { id: 'hidden', label: tr('隐藏', 'Hide') },
                            ] as ReadonlyArray<{ id: EdgeLabelStyle | undefined; label: string }>
                          ).map((opt) => {
                            const active = edgeStyle?.labelStyle === opt.id;
                            return (
                              <button
                                key={opt.id ?? 'auto'}
                                type="button"
                                onClick={() =>
                                  updateEdgeStyle(
                                    selectedEdgeId,
                                    opt.id === undefined
                                      ? { labelStyle: undefined }
                                      : { labelStyle: opt.id },
                                  )
                                }
                                className={`rounded-md border px-1.5 py-1 text-[10px] transition ${
                                  active
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                                      : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              { id: undefined, label: tr('默认线', 'Auto') },
                              { id: 'solid', label: tr('实线', 'Solid') },
                              { id: 'dashed', label: tr('虚线', 'Dashed') },
                              { id: 'dotted', label: tr('点线', 'Dotted') },
                            ] as ReadonlyArray<{ id: EdgeStrokeStyle | undefined; label: string }>
                          ).map((opt) => {
                            const active = edgeStyle?.strokeStyle === opt.id;
                            return (
                              <button
                                key={opt.id ?? 'auto-stroke'}
                                type="button"
                                onClick={() =>
                                  updateEdgeStyle(
                                    selectedEdgeId,
                                    opt.id === undefined
                                      ? { strokeStyle: undefined }
                                      : { strokeStyle: opt.id },
                                  )
                                }
                                className={`rounded-md border px-1.5 py-1 text-[10px] transition ${
                                  active
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                                      : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {['', '#475569', '#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#F43F5E'].map(
                              (hex) => {
                                const active = (edgeStyle?.color ?? '') === hex;
                                return (
                                  <button
                                    key={hex || 'auto-color'}
                                    type="button"
                                    title={hex || tr('默认颜色', 'Default color')}
                                    onClick={() => updateEdgeStyle(selectedEdgeId, { color: hex })}
                                    className={`h-4 w-4 rounded-full border transition hover:scale-110 ${
                                      active ? 'ring-2 ring-sky-400' : 'border-slate-400/50'
                                    }`}
                                    style={{
                                      backgroundColor: hex || (isDark ? '#1E293B' : '#F8FAFC'),
                                    }}
                                  />
                                );
                              },
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            {[1.2, 1.5, 2, 2.5].map((w) => (
                              <button
                                key={w}
                                type="button"
                                onClick={() => updateEdgeStyle(selectedEdgeId, { strokeWidth: w })}
                                className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] transition ${
                                  edgeStyle?.strokeWidth === w
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'border-slate-700 text-slate-400 hover:bg-slate-800'
                                      : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                                }`}
                              >
                                {w}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {allFlows.length > 0 && (
                    <div className={`border-t pt-2.5 ${dividerClass}`}>
                      <div className={`mb-1.5 text-[10.5px] font-medium ${mutedText}`}>
                        {tr('编排到业务链路', 'Add to Business Flow')}
                      </div>
                      {linkedSteps.length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-1">
                          {linkedSteps.map((st, sIdx) => (
                            <span
                              key={`${st.flowId}-${st.order}-${sIdx}`}
                              className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400"
                            >
                              <span>
                                {st.flowName} #{st.order}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeStepFromFlow(st.flowId, rel.id, st.order)}
                                className="hover:text-rose-400"
                                title={tr('从该链路移除此步骤', 'Remove step from flow')}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <select
                          value={targetFlowId}
                          onChange={(e) =>
                            setStepFlowDraftByRel((prev) => ({
                              ...prev,
                              [rel.id]: e.target.value,
                            }))
                          }
                          className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                        >
                          {allFlows.map((fl) => (
                            <option key={fl.id} value={fl.id}>
                              {fl.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          value={relOrderDraft}
                          onChange={(e) =>
                            setStepOrderDraftByRel((prev) => ({
                              ...prev,
                              [rel.id]: e.target.value,
                            }))
                          }
                          className={`w-12 rounded-lg border px-1.5 py-1 text-center font-mono text-[11px] outline-none ${inputClass}`}
                          title={tr('步骤序号', 'Step order')}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (targetFlowId === '') return;
                            const ord = Math.max(1, Math.round(Number(relOrderDraft) || 1));
                            addStepToFlow(targetFlowId, {
                              order: ord,
                              relationId: rel.id,
                              branch: rel.kind === 'async' ? 'async' : 'main',
                            });
                          }}
                          className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/25"
                          title={tr('将此关系追加至所选业务链路', 'Append this relation to selected flow')}
                        >
                          {tr('加入', 'Add')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>
    );
  }

  // ==================== 实体检查器（右侧贴边可调宽抽屉） ====================
  if (selectedEntity === undefined) return null;

  const accent = resolveEntityVisualAccent(selectedEntity);
  const isLocked = lockedEntityIds.includes(selectedEntity.id);
  const isEgoFocused = egoFocus?.entityId === selectedEntity.id;
  const isImpactActive = impactFocus?.entityId === selectedEntity.id;
  const structureMeta = structureTabMeta(selectedEntity, childEntities.length, locale);
  const parentCfg = allowedParentConfigForKind(selectedEntity.kind, locale);

  const relationsBadgeCount =
    participatingFlows.length +
    linkedAdrs.length +
    directConnections.incoming.length +
    directConnections.outgoing.length;

  const riskBadgeClass = (level: ImpactRiskLevel): string => {
    switch (level) {
      case 'critical':
        return 'border-rose-500/50 bg-rose-500/15 text-rose-400';
      case 'high':
        return 'border-amber-500/50 bg-amber-500/15 text-amber-400';
      case 'medium':
        return 'border-sky-500/50 bg-sky-500/15 text-sky-400';
      case 'low':
        return 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400';
    }
  };

  const drillActionLabel =
    selectedEntity.kind === 'database'
      ? tr('ER 数据模型视图', 'ER Data Model View')
      : selectedEntity.kind === 'cache'
        ? tr('缓存 Key-Space 视图', 'Cache Key-Space View')
        : selectedEntity.kind === 'queue'
          ? tr('事件契约视图', 'Event Schema View')
          : selectedEntity.kind === 'service' || selectedEntity.kind === 'gateway'
            ? tr('内部组件视图 (L3)', 'Internal Component View (L3)')
            : tr('域架构视图 (L2)', 'Domain Architecture View (L2)');

  const handleCreateDrillView = (): void => {
    if (selectedEntity.kind === 'database') {
      createView({
        name: tr(`${selectedEntity.name} · ER 模型`, `${selectedEntity.name} · ER Model`),
        kind: 'er',
        dataModelKind: 'relational',
        rootEntityId: selectedEntity.id,
      });
    } else if (selectedEntity.kind === 'cache') {
      createView({
        name: `${selectedEntity.name} · Cache Key-Space`,
        kind: 'er',
        dataModelKind: 'cache',
        rootEntityId: selectedEntity.id,
      });
    } else if (selectedEntity.kind === 'queue') {
      createView({
        name: tr(`${selectedEntity.name} · Event 契约`, `${selectedEntity.name} · Event Schema`),
        kind: 'er',
        dataModelKind: 'event',
        rootEntityId: selectedEntity.id,
      });
    } else {
      createView({
        name: selectedEntity.name,
        kind: 'architecture',
        rootEntityId: selectedEntity.id,
      });
    }
  };

  const renderMembersEditor = (entity: Entity) => {
    const memberKind = structureMeta.memberKind;

    return (
      <div className="space-y-3">
        {(entity.members ?? []).length === 0 ? (
          <div
            className={`rounded-xl border border-dashed px-4 py-6 text-center text-[12px] leading-relaxed ${dividerClass} ${mutedText}`}
          >
            {structureMeta.emptyText}
          </div>
        ) : (
          <div className="space-y-2">
            {(entity.members ?? []).map((member) => {
              const isEndpoint = member.kind === 'endpoint';
              const isTopic = member.kind === 'topic';
              const isColumn = member.kind === 'column';
              const isCallable = isEndpoint || isTopic;
              const isEditingThis = editingMemberId === member.id;
              const epStats = isCallable
                ? computeEndpointCallStats(workspace.model, entity.id, member.id)
                : null;
              const parsedEp = isEndpoint ? parseEndpointDisplay(member.name) : null;

              const commitMemberEdit = (): void => {
                const trimmedName = editMemberName.trim();
                if (trimmedName === '') return;
                const trimmedType = editMemberType.trim();
                const trimmedDesc = editMemberDescription.trim();
                const trimmedDefault = editMemberDefaultValue.trim();
                const trimmedContract = editMemberContractRef.trim();
                const parsedPart = Number(editMemberPartitions.trim());

                updateEntity(
                  entity.id,
                  (prev) => ({
                    ...prev,
                    members: (prev.members ?? []).map((m) => {
                      if (m.id !== member.id) return m;
                      const updated: EntityMember = {
                        ...m,
                        name: trimmedName,
                      };
                      if (trimmedType !== '') updated.dataType = trimmedType;
                      else delete updated.dataType;

                      if (trimmedDesc !== '') updated.description = trimmedDesc;
                      else delete updated.description;

                      if (editMemberPii) updated.sensitive = true;
                      else delete updated.sensitive;

                      if (m.kind === 'column') {
                        if (editMemberConstraints.length > 0) {
                          updated.constraints = [...editMemberConstraints];
                        } else {
                          delete updated.constraints;
                        }
                        if (trimmedDefault !== '') updated.defaultValue = trimmedDefault;
                        else delete updated.defaultValue;
                      } else {
                        if (editMemberIdempotent) updated.idempotent = true;
                        else delete updated.idempotent;

                        if (trimmedContract !== '') updated.contractRef = trimmedContract;
                        else delete updated.contractRef;

                        if (editMemberReqFields.length > 0) {
                          updated.requestFields = [...editMemberReqFields];
                        } else {
                          delete updated.requestFields;
                        }

                        if (m.kind === 'endpoint') {
                          if (editMemberResFields.length > 0) {
                            updated.responseFields = [...editMemberResFields];
                          } else {
                            delete updated.responseFields;
                          }
                        }

                        if (m.kind === 'topic') {
                          if (
                            editMemberPartitions.trim() !== '' &&
                            Number.isFinite(parsedPart) &&
                            parsedPart > 0
                          ) {
                            updated.partitions = Math.round(parsedPart);
                          } else {
                            delete updated.partitions;
                          }
                        }
                      }

                      return updated;
                    }),
                  }),
                  tr(`更新成员 ${trimmedName}`, `Update member ${trimmedName}`),
                );
                setEditingMemberId(null);
              };

              return (
                <div
                  key={member.id}
                  className={`rounded-xl border px-3 py-2.5 transition ${cardSurface}`}
                >
                  {isEditingThis ? (
                    <div className="space-y-2.5">
                      {/* 第一行：名称 + 类型（Topic 附带分区数） */}
                      <div className="grid grid-cols-12 gap-2">
                        <label className={isTopic ? 'col-span-6 block' : 'col-span-7 block'}>
                          <span className={fieldLabelClass}>
                            {isEndpoint
                              ? tr('接口名称 / 路径', 'Endpoint Name / Path')
                              : isTopic
                                ? tr('主题名称', 'Topic Name')
                                : tr('字段 / 列名', 'Field / Column Name')}
                          </span>
                          <input
                            type="text"
                            autoFocus
                            value={editMemberName}
                            onChange={(e) => setEditMemberName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitMemberEdit();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingMemberId(null);
                              }
                            }}
                            className={monoFieldInputClass}
                          />
                        </label>
                        <label className={isTopic ? 'col-span-4 block' : 'col-span-5 block'}>
                          <span className={fieldLabelClass}>
                            {isEndpoint
                              ? tr('请求 / 协议类型', 'Request / Protocol Type')
                              : isTopic
                                ? tr('载荷 Schema', 'Payload Schema')
                                : tr('数据类型', 'Data Type')}
                          </span>
                          <input
                            type="text"
                            value={editMemberType}
                            onChange={(e) => setEditMemberType(e.target.value)}
                            placeholder={isColumn ? 'varchar(64)' : 'Protobuf / JSON'}
                            className={monoFieldInputClass}
                          />
                        </label>
                        {isTopic && (
                          <label className="col-span-2 block">
                            <span className={fieldLabelClass}>{tr('分区', 'Parts')}</span>
                            <input
                              type="number"
                              min={1}
                              value={editMemberPartitions}
                              onChange={(e) => setEditMemberPartitions(e.target.value)}
                              placeholder="12"
                              className={`${monoFieldInputClass} px-1.5 text-center`}
                            />
                          </label>
                        )}
                      </div>

                      {/* 字段型（Table / CacheKey / EventSchema）：可视化约束胶囊 + 默认值 */}
                      {isColumn && (
                        <>
                          <div>
                            <span className={fieldLabelClass}>
                              {tr('字段约束与敏感标记', 'Constraints & Sensitivity')}
                            </span>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {ALL_COLUMN_CONSTRAINTS.map((c) => {
                                const active = editMemberConstraints.includes(c);
                                return (
                                  <button
                                    key={c}
                                    type="button"
                                    onClick={() =>
                                      setEditMemberConstraints((prev) =>
                                        prev.includes(c)
                                          ? prev.filter((item) => item !== c)
                                          : [...prev, c],
                                      )
                                    }
                                    className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-semibold transition ${
                                      active
                                        ? CONSTRAINT_BADGE_STYLES[c]
                                        : `${dividerClass} opacity-55 hover:opacity-100`
                                    }`}
                                  >
                                    {c}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                onClick={() => setEditMemberPii((v) => !v)}
                                className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-semibold transition ${
                                  editMemberPii
                                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                                    : `${dividerClass} opacity-55 hover:opacity-100`
                                }`}
                              >
                                {tr('PII 敏感', 'PII')}
                              </button>
                            </div>
                          </div>
                          <label className="block">
                            <span className={fieldLabelClass}>{tr('默认值', 'Default Value')}</span>
                            <input
                              type="text"
                              value={editMemberDefaultValue}
                              onChange={(e) => setEditMemberDefaultValue(e.target.value)}
                              placeholder={tr("如 now() / 'ACTIVE' / 0", "e.g. now() / 'ACTIVE' / 0")}
                              className={monoFieldInputClass}
                            />
                          </label>
                        </>
                      )}

                      {/* 接口型 / 主题型：契约引用 + 幂等/PII 开关 + 请求/响应载荷 */}
                      {isCallable && (
                        <>
                          <label className="block">
                            <span className={fieldLabelClass}>
                              {tr('契约文件引用 (可选)', 'Contract Ref (Optional)')}
                            </span>
                            <input
                              type="text"
                              value={editMemberContractRef}
                              onChange={(e) => setEditMemberContractRef(e.target.value)}
                              placeholder={tr('如 proto/order.proto#CreateOrder', 'e.g. proto/order.proto#CreateOrder')}
                              className={monoFieldInputClass}
                            />
                          </label>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => setEditMemberIdempotent((v) => !v)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                editMemberIdempotent
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                                  : `${dividerClass} ${mutedText} hover:opacity-100`
                              }`}
                            >
                              {isEndpoint
                                ? tr('✓ 幂等接口', '✓ Idempotent')
                                : tr('✓ 幂等消费', '✓ Idempotent')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditMemberPii((v) => !v)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                editMemberPii
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                                  : `${dividerClass} ${mutedText} hover:opacity-100`
                              }`}
                            >
                              {tr('含敏感数据 (PII)', 'Contains PII')}
                            </button>
                          </div>

                          {/* 可展开请求/响应载荷字段编辑 */}
                          <div>
                            <button
                              type="button"
                              onClick={() => setShowContractFieldsInEdit((v) => !v)}
                              className={`flex items-center gap-1 text-[11px] font-medium transition hover:text-sky-400 ${mutedText}`}
                            >
                              {showContractFieldsInEdit ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {isEndpoint
                                  ? tr(
                                      `请求 / 响应载荷字段 (${editMemberReqFields.length} / ${editMemberResFields.length})`,
                                      `Request / Response Fields (${editMemberReqFields.length} / ${editMemberResFields.length})`,
                                    )
                                  : tr(
                                      `消息体载荷字段 (${editMemberReqFields.length})`,
                                      `Payload Fields (${editMemberReqFields.length})`,
                                    )}
                              </span>
                            </button>
                            {showContractFieldsInEdit && (
                              <div className="mt-2 space-y-2">
                                <ContractFieldsEditor
                                  title={
                                    isEndpoint
                                      ? tr('请求参数 (Request)', 'Request Fields')
                                      : tr('消息体字段 (Payload)', 'Payload Fields')
                                  }
                                  fields={editMemberReqFields}
                                  onChange={setEditMemberReqFields}
                                  inputClass={inputClass}
                                  dividerClass={dividerClass}
                                  mutedText={mutedText}
                                />
                                {isEndpoint && (
                                  <ContractFieldsEditor
                                    title={tr('响应结构 (Response)', 'Response Fields')}
                                    fields={editMemberResFields}
                                    onChange={setEditMemberResFields}
                                    inputClass={inputClass}
                                    dividerClass={dividerClass}
                                    mutedText={mutedText}
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {/* 通用：说明/注释 */}
                      <label className="block">
                        <span className={fieldLabelClass}>
                          {isColumn
                            ? tr('字段注释', 'Column Comment')
                            : isTopic
                              ? tr('主题说明', 'Topic Description')
                              : tr('接口说明', 'Endpoint Description')}
                        </span>
                        <input
                          type="text"
                          value={editMemberDescription}
                          onChange={(e) => setEditMemberDescription(e.target.value)}
                          placeholder={
                            isColumn
                              ? tr('字段含义、取值枚举或业务口径…', 'Meaning, enum values, or business rules…')
                              : tr('简要描述用途、触发时机或边界约束…', 'Briefly describe purpose, trigger, or constraints…')
                          }
                          className={fieldInputClass}
                        />
                      </label>

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setEditingMemberId(null)}
                          className="rounded-lg px-2.5 py-1 text-[11px] opacity-70 hover:bg-slate-500/15 hover:opacity-100"
                        >
                          {tr('取消', 'Cancel')}
                        </button>
                        <button
                          type="button"
                          disabled={editMemberName.trim() === ''}
                          onClick={commitMemberEdit}
                          className="rounded-lg bg-sky-500/20 px-3 py-1 text-[11px] font-medium text-sky-400 hover:bg-sky-500/30 disabled:opacity-40"
                        >
                          {tr('保存修改', 'Save')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          {/* 名称行（自动高亮 HTTP Verb） */}
                          <div className="flex items-center gap-1.5">
                            {parsedEp !== null && parsedEp.method !== null ? (
                              <>
                                <span
                                  className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${
                                    HTTP_METHOD_STYLES[parsedEp.method] ??
                                    'bg-slate-500/15 text-slate-300 border-slate-500/30'
                                  }`}
                                >
                                  {parsedEp.method}
                                </span>
                                <span className="truncate font-mono text-[12px] font-medium">
                                  {parsedEp.rest}
                                </span>
                              </>
                            ) : (
                              <span className="truncate font-mono text-[12px] font-medium">
                                {member.name}
                              </span>
                            )}
                          </div>

                          {/* 语义标签行 */}
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            {member.dataType !== undefined && member.dataType !== '' && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  isDark
                                    ? 'bg-white/5 text-slate-300'
                                    : 'bg-slate-200/70 text-slate-600'
                                }`}
                              >
                                {member.dataType}
                              </span>
                            )}
                            {isTopic && member.partitions !== undefined && (
                              <span className="rounded border border-teal-500/30 bg-teal-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-teal-400">
                                {tr(`${member.partitions} 分区`, `${member.partitions} parts`)}
                              </span>
                            )}
                            {isCallable && member.idempotent === true && (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-400">
                                {tr('幂等', 'Idempotent')}
                              </span>
                            )}
                            {(member.constraints ?? []).map((c) => (
                              <span
                                key={c}
                                className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${
                                  CONSTRAINT_BADGE_STYLES[c]
                                }`}
                              >
                                {c}
                              </span>
                            ))}
                            {isColumn &&
                              member.defaultValue !== undefined &&
                              member.defaultValue !== '' && (
                                <span className={`font-mono text-[10px] ${mutedText}`}>
                                  {tr(`默认 ${member.defaultValue}`, `default ${member.defaultValue}`)}
                                </span>
                              )}
                            {member.sensitive && (
                              <span className="rounded border border-rose-500/30 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-rose-400">
                                PII
                              </span>
                            )}
                          </div>

                          {/* 注释 / 说明 */}
                          {member.description !== undefined && member.description !== '' && (
                            <div className={`mt-1.5 text-[11px] leading-snug ${mutedText}`}>
                              {member.description}
                            </div>
                          )}

                          {/* 契约引用 / 载荷概览 */}
                          {isCallable &&
                            (member.contractRef !== undefined ||
                              (member.requestFields?.length ?? 0) > 0 ||
                              (member.responseFields?.length ?? 0) > 0) && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[9.5px]">
                                {member.contractRef !== undefined && member.contractRef !== '' && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                                      isDark ? 'bg-white/5 text-sky-300' : 'bg-sky-50 text-sky-700'
                                    }`}
                                  >
                                    <FileCode2 className="h-2.5 w-2.5" />
                                    <span>{member.contractRef}</span>
                                  </span>
                                )}
                                {(member.requestFields?.length ?? 0) > 0 && (
                                  <span className={`rounded bg-slate-500/15 px-1.5 py-0.5 ${mutedText}`}>
                                    {isEndpoint
                                      ? tr(
                                          `入参 ${member.requestFields?.length} 字段`,
                                          `Req ${member.requestFields?.length} fields`,
                                        )
                                      : tr(
                                          `载荷 ${member.requestFields?.length} 字段`,
                                          `Payload ${member.requestFields?.length} fields`,
                                        )}
                                  </span>
                                )}
                                {isEndpoint && (member.responseFields?.length ?? 0) > 0 && (
                                  <span className={`rounded bg-slate-500/15 px-1.5 py-0.5 ${mutedText}`}>
                                    {tr(
                                      `响应 ${member.responseFields?.length} 字段`,
                                      `Res ${member.responseFields?.length} fields`,
                                    )}
                                  </span>
                                )}
                              </div>
                            )}
                        </div>

                        {/* 右侧快捷按钮 */}
                        <div className="flex shrink-0 items-center gap-0.5">
                          {isCallable && epStats !== null && (
                            <button
                              type="button"
                              data-testid={`inspector-endpoint-seq-${member.id}`}
                              onClick={() => {
                                const fid = openOrCreateEndpointFlow(entity.id, member.id);
                                if (fid !== null) openFlowSequenceView(fid);
                              }}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10.5px] font-medium transition ${
                                epStats.boundFlow !== undefined
                                  ? 'border-violet-500/40 bg-violet-500/15 text-violet-400 hover:bg-violet-500/25'
                                  : 'border-sky-500/35 bg-sky-500/10 text-sky-400 hover:bg-sky-500/20'
                              }`}
                              title={
                                epStats.boundFlow !== undefined
                                  ? tr(
                                      `打开已绑定的接口时序图：${epStats.boundFlow.name}`,
                                      `Open bound sequence diagram: ${epStats.boundFlow.name}`,
                                    )
                                  : tr(
                                      `基于模型拓扑为 ${member.name} 自动生成时序图`,
                                      `Auto-generate sequence diagram for ${member.name}`,
                                    )
                              }
                            >
                              <GitCommitHorizontal className="h-3 w-3" />
                              <span>
                                {epStats.boundFlow !== undefined
                                  ? tr('时序', 'Seq')
                                  : tr('生成时序', 'Gen Seq')}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`inspector-edit-member-${member.id}`}
                            onClick={() => beginEditMember(member)}
                            className="rounded-md p-1 opacity-55 transition hover:bg-sky-500/15 hover:text-sky-400 hover:opacity-100"
                            title={tr('编辑详细属性', 'Edit details')}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateEntity(
                                entity.id,
                                (prev) => ({
                                  ...prev,
                                  members: (prev.members ?? []).filter((m) => m.id !== member.id),
                                }),
                                tr(`删除成员 ${member.name}`, `Delete member ${member.name}`),
                              )
                            }
                            className="rounded-md p-1 opacity-50 transition hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title={tr('删除', 'Delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {isCallable &&
                        epStats !== null &&
                        (epStats.upstreamRelations.length > 0 ||
                          epStats.downstreamRelations.length > 0 ||
                          epStats.upstreamFlowIds.length > 0) && (
                          <div
                            className={`mt-2 flex flex-wrap items-center gap-1.5 border-t pt-1.5 font-mono text-[9.5px] ${dividerClass} ${mutedText}`}
                          >
                            {epStats.upstreamRelations.length > 0 && (
                              <span className="rounded bg-slate-500/15 px-1.5 py-0.5">
                                {tr(
                                  `← ${epStats.upstreamRelations.length} 调用方`,
                                  `← ${epStats.upstreamRelations.length} callers`,
                                )}
                              </span>
                            )}
                            {epStats.downstreamRelations.length > 0 && (
                              <span className="rounded bg-slate-500/15 px-1.5 py-0.5">
                                {tr(
                                  `→ ${epStats.downstreamRelations.length} 下游`,
                                  `→ ${epStats.downstreamRelations.length} downstream`,
                                )}
                              </span>
                            )}
                            {epStats.upstreamFlowIds.length > 0 && (
                              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-400">
                                {tr(
                                  `${epStats.upstreamFlowIds.length} 链路引用`,
                                  `${epStats.upstreamFlowIds.length} flow refs`,
                                )}
                              </span>
                            )}
                          </div>
                        )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 按成员类型定制的快速新增栏 */}
        <div className={`space-y-2 rounded-xl border p-3 ${cardSurface}`}>
          <div className={`text-[11px] font-semibold ${mutedText}`}>
            {structureMeta.quickAddTitle}
          </div>
          <div className="flex gap-1.5">
            <input
              type="text"
              placeholder={structureMeta.namePlaceholder}
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newMemberName.trim() !== '') {
                  e.preventDefault();
                  handleAddMember(entity);
                }
              }}
              className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[11.5px] outline-none ${inputClass}`}
            />
            <input
              type="text"
              placeholder={structureMeta.typePlaceholder}
              value={newMemberType}
              onChange={(e) => setNewMemberType(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newMemberName.trim() !== '') {
                  e.preventDefault();
                  handleAddMember(entity);
                }
              }}
              className={`w-28 rounded-lg border px-2 py-1.5 font-mono text-[11.5px] outline-none ${inputClass}`}
            />
            {memberKind === 'topic' && (
              <input
                type="number"
                min={1}
                placeholder={tr('分区', 'Parts')}
                value={newMemberPartitions}
                onChange={(e) => setNewMemberPartitions(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newMemberName.trim() !== '') {
                    e.preventDefault();
                    handleAddMember(entity);
                  }
                }}
                className={`w-14 rounded-lg border px-1.5 py-1.5 text-center font-mono text-[11.5px] outline-none ${inputClass}`}
                title={tr('分区数（可选）', 'Partitions (optional)')}
              />
            )}
            <button
              type="button"
              disabled={newMemberName.trim() === ''}
              onClick={() => handleAddMember(entity)}
              className="flex shrink-0 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 text-sky-400 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
              title={structureMeta.addButtonTitle}
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          {/* 快捷标记行 */}
          {memberKind === 'endpoint' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNewMemberIdempotent((v) => !v)}
                className={`rounded-md border px-2 py-0.5 text-[10.5px] transition ${
                  newMemberIdempotent
                    ? 'border-emerald-500/40 bg-emerald-500/15 font-medium text-emerald-400'
                    : `${dividerClass} ${mutedText} hover:opacity-100`
                }`}
              >
                {newMemberIdempotent ? tr('✓ 幂等接口', '✓ Idempotent') : tr('+ 标记为幂等', '+ Idempotent')}
              </button>
            </div>
          )}

          {memberKind === 'column' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`text-[10px] ${mutedText}`}>{tr('约束：', 'Constraints:')}</span>
              {ALL_COLUMN_CONSTRAINTS.map((c) => {
                const active = newMemberConstraints.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      setNewMemberConstraints((prev) =>
                        prev.includes(c) ? prev.filter((item) => item !== c) : [...prev, c],
                      )
                    }
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                      active
                        ? CONSTRAINT_BADGE_STYLES[c]
                        : `${dividerClass} opacity-55 hover:opacity-100`
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderChildSummary = (child: Entity): string => {
    if (child.kind === 'table') {
      const colCount = child.members?.length ?? 0;
      const pkCols = (child.members ?? [])
        .filter((m) => m.constraints?.includes('PK'))
        .map((m) => m.name);
      const pkSuffix = pkCols.length > 0 ? ` · PK: ${pkCols.join(', ')}` : '';
      return tr(
        `${colCount} 字段${pkSuffix}`,
        `${colCount} ${colCount === 1 ? 'column' : 'columns'}${pkSuffix}`,
      );
    }
    if (child.kind === 'cache_key') {
      const parts: string[] = [];
      if (child.spec?.dataStructure !== undefined) parts.push(child.spec.dataStructure);
      if (child.spec?.ttl !== undefined && child.spec.ttl !== '') parts.push(`TTL ${child.spec.ttl}`);
      if (child.spec?.keyPattern !== undefined && child.spec.keyPattern !== '') {
        parts.push(child.spec.keyPattern);
      }
      return parts.length > 0 ? parts.join(' · ') : tr('缓存键空间', 'Cache Key');
    }
    if (child.kind === 'event_schema') {
      const parts: string[] = [];
      if (child.spec?.format !== undefined) parts.push(child.spec.format);
      if (child.spec?.topicName !== undefined && child.spec.topicName !== '') {
        parts.push(child.spec.topicName);
      }
      return parts.length > 0 ? parts.join(' · ') : tr('事件契约', 'Event Schema');
    }
    const techPreview = (child.tech ?? []).slice(0, 2).join(', ');
    const kindPair = ENTITY_KIND_LABELS[child.kind];
    return `${trLocale(locale, kindPair.zh, kindPair.en)}${techPreview !== '' ? ` · ${techPreview}` : ''}`;
  };

  return (
    <aside
      data-testid="floating-inspector"
      style={{ width: `${inspectorWidth}px`, bottom: `${bottomOffset}px` }}
      className={`fixed right-0 top-[40px] z-[34] flex flex-col border-l backdrop-blur-xl ${drawerClass}`}
    >
      {resizeHandleEl}

      {/* 头部：实体名 + 类型徽章 + 可复制 ID + 单行快捷条 + 下钻入口 */}
      <div className={`border-b px-4 pb-3 pt-3 ${dividerClass}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-[4px]"
                style={{ backgroundColor: accent }}
              />
              <span
                className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: `${accent}20`,
                  color: accent,
                }}
              >
                {trLocale(
                  locale,
                  ENTITY_KIND_LABELS[selectedEntity.kind].zh,
                  ENTITY_KIND_LABELS[selectedEntity.kind].en,
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
                    void navigator.clipboard.writeText(selectedEntity.id);
                    setCopiedId(true);
                    window.setTimeout(() => setCopiedId(false), 1400);
                  }
                }}
                className={`inline-flex max-w-[180px] items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] transition ${
                  isDark ? 'hover:bg-white/10' : 'hover:bg-slate-200/70'
                } ${mutedText}`}
                title={tr(`点击复制实体 ID：${selectedEntity.id}`, `Copy entity ID: ${selectedEntity.id}`)}
              >
                <span className="truncate">{selectedEntity.id}</span>
                {copiedId ? (
                  <Check className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-2.5 w-2.5 shrink-0 opacity-60" />
                )}
              </button>
            </div>
            <h2 className="mt-1.5 truncate text-[15px] font-semibold tracking-tight">
              {selectedEntity.name}
            </h2>
          </div>

          <button
            type="button"
            onClick={closeInspector}
            className="rounded-lg p-1.5 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100"
            title={tr('关闭检查器 (Esc)', 'Close inspector (Esc)')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 单行三等分快捷工具栏 */}
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() =>
              setEgoFocus(isEgoFocused ? null : { entityId: selectedEntity.id, hops: 1 })
            }
            className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition ${
              isEgoFocused
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                : `${dividerClass} hover:bg-slate-500/10`
            }`}
            title={tr('聚焦 1-Hop 直接上下游邻居', 'Focus 1-Hop direct upstream & downstream neighbors')}
          >
            <Crosshair className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{isEgoFocused ? tr('已聚焦', 'Focused') : '1-Hop'}</span>
          </button>

          <button
            type="button"
            data-testid="inspector-impact-btn"
            onClick={() => {
              if (isImpactActive) {
                setImpactFocus(null);
              } else {
                setImpactFocus({
                  entityId: selectedEntity.id,
                  maxDepth: 3,
                  direction: 'both',
                });
                setActiveTab('relations');
              }
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition ${
              isImpactActive
                ? 'border-rose-500/50 bg-rose-500/15 text-rose-400'
                : `${dividerClass} hover:bg-slate-500/10`
            }`}
            title={tr('分析变更影响半径（上下游、链路、ADR）', 'Analyze blast radius (upstream, downstream, flows, ADRs)')}
          >
            <Radar className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{isImpactActive ? tr('影响面中', 'Active') : tr('影响面', 'Impact')}</span>
          </button>

          <button
            type="button"
            onClick={() => toggleNodeLock(selectedEntity.id)}
            className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition ${
              isLocked
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                : `${dividerClass} hover:bg-slate-500/10`
            }`}
            title={tr('锁定节点在当前视图中的画布坐标', 'Lock node position in current view')}
          >
            {isLocked ? (
              <Lock className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Unlock className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">{isLocked ? tr('已锁定', 'Locked') : tr('锁定', 'Lock')}</span>
          </button>
        </div>

        {/* 紧凑下钻入口条（仅可下钻实体显示） */}
        {drillView !== undefined ? (
          <button
            type="button"
            onClick={() => drillDownEntity(selectedEntity.id)}
            className="mt-2 flex w-full items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-1.5 text-left text-[11.5px] font-medium text-sky-400 transition hover:bg-sky-500/20"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <ArrowDownRight className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{tr('进入下钻：', 'Drill Down: ')}{drillView.name}</span>
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
          </button>
        ) : (
          isDrillableEntityKind(selectedEntity.kind) && (
            <button
              type="button"
              data-testid={`inspector-create-drilldown-${selectedEntity.id}`}
              onClick={handleCreateDrillView}
              className={`mt-2 flex w-full items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-1.5 text-left text-[11.5px] transition ${
                isDark
                  ? 'border-white/15 bg-white/5 text-slate-300 hover:border-sky-500/50 hover:bg-sky-500/10 hover:text-sky-300'
                  : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-sky-500/50 hover:bg-sky-50 hover:text-sky-600'
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">{tr('创建 ', 'Create ')}{drillActionLabel}</span>
              </span>
              <Plus className="h-3.5 w-3.5 shrink-0 opacity-75" />
            </button>
          )
        )}
      </div>

      {/* 分段导航页签 */}
      <div className={`border-b px-4 py-2 ${dividerClass}`}>
        <div
          className={`grid grid-cols-3 gap-1 rounded-xl p-1 ${
            isDark ? 'bg-[#090E18]' : 'bg-slate-100'
          }`}
        >
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px] font-medium transition ${
              activeTab === 'overview'
                ? isDark
                  ? 'bg-[#192338] text-slate-100 shadow-sm'
                  : 'bg-white text-slate-900 shadow-sm'
                : `${mutedText} hover:text-slate-200`
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>{tr('属性', 'Overview')}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('structure')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px] font-medium transition ${
              activeTab === 'structure'
                ? isDark
                  ? 'bg-[#192338] text-slate-100 shadow-sm'
                  : 'bg-white text-slate-900 shadow-sm'
                : `${mutedText} hover:text-slate-200`
            }`}
          >
            <ListTree className="h-3.5 w-3.5 shrink-0" />
            <span>{structureMeta.label}</span>
            {structureMeta.count > 0 && (
              <span
                className={`rounded-full px-1.5 text-[9.5px] font-mono ${
                  activeTab === 'structure'
                    ? 'bg-sky-500/20 text-sky-400'
                    : isDark
                      ? 'bg-white/10 text-slate-400'
                      : 'bg-slate-200 text-slate-600'
                }`}
              >
                {structureMeta.count}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('relations')}
            className={`relative flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px] font-medium transition ${
              activeTab === 'relations'
                ? isDark
                  ? 'bg-[#192338] text-slate-100 shadow-sm'
                  : 'bg-white text-slate-900 shadow-sm'
                : `${mutedText} hover:text-slate-200`
            }`}
          >
            <Link2 className="h-3.5 w-3.5 shrink-0" />
            <span>{tr('关联', 'Relations')}</span>
            {isImpactActive ? (
              <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            ) : (
              relationsBadgeCount > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[9.5px] font-mono ${
                    activeTab === 'relations'
                      ? 'bg-sky-500/20 text-sky-400'
                      : isDark
                        ? 'bg-white/10 text-slate-400'
                        : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {relationsBadgeCount}
                </span>
              )
            )}
          </button>
        </div>
      </div>

      {/* 主体内容区 */}
      <div className="scroll-stable flex-1 space-y-3.5 overflow-y-auto py-4 pl-4 pr-2 text-xs">
        {/* === Tab 1：属性 === */}
        {activeTab === 'overview' && (
          <>
            {/* 基本资料卡片 */}
            <section className={`space-y-3 rounded-xl border p-3.5 ${cardSurface}`}>
              <div className={`text-[11px] font-semibold ${mutedText}`}>{tr('基本资料', 'Basic Info')}</div>

              <label className="block">
                <span className={fieldLabelClass}>{tr('实体名称', 'Entity Name')}</span>
                <input
                  data-testid="inspector-entity-name-input"
                  type="text"
                  value={entityNameDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setEntityNameDraft(raw);
                    const trimmed = raw.trim();
                    if (trimmed !== '' && trimmed !== selectedEntity.name) {
                      updateEntity(
                        selectedEntity.id,
                        (prev) => ({ ...prev, name: raw }),
                        tr(`重命名实体 ${selectedEntity.id}`, `Rename entity ${selectedEntity.id}`),
                      );
                    }
                  }}
                  onBlur={() => {
                    if (entityNameDraft.trim() === '') {
                      setEntityNameDraft(selectedEntity.name);
                    }
                  }}
                  className={`${fieldInputClass} font-medium ${
                    entityNameDraft.trim() === ''
                      ? 'border-amber-500/70 focus:border-amber-400'
                      : ''
                  }`}
                />
                {entityNameDraft.trim() === '' && (
                  <span className="mt-1 block text-[10.5px] text-amber-400">
                    {tr('名称不能为空（失焦将自动恢复原名）', 'Name cannot be empty (reverts on blur)')}
                  </span>
                )}
              </label>

              <label className="block">
                <span className={fieldLabelClass}>{tr('职责说明', 'Summary / Responsibility')}</span>
                <textarea
                  rows={2}
                  value={selectedEntity.summary ?? ''}
                  placeholder={tr('简要描述职责定位、核心能力或边界约定…', 'Briefly describe responsibilities, capabilities, or boundaries…')}
                  onChange={(e) =>
                    updateEntity(selectedEntity.id, (prev) => ({
                      ...prev,
                      summary: e.target.value,
                    }))
                  }
                  className={`${fieldInputClass} resize-none leading-relaxed`}
                />
              </label>

              {/* 外部依赖提供方（属于逻辑身份，非部署属性） */}
              {selectedEntity.kind === 'external' && (
                <label className="block">
                  <span className={fieldLabelClass}>{tr('外部服务提供方', 'External Provider')}</span>
                  <input
                    type="text"
                    value={selectedEntity.spec?.vendor ?? ''}
                    placeholder={tr('Stripe / 微信支付 / AWS S3', 'Stripe / PayPal / AWS S3')}
                    onChange={(e) =>
                      updateEntity(selectedEntity.id, (prev) => {
                        if (prev.kind !== 'external') return prev;
                        return { ...prev, spec: { ...prev.spec, vendor: e.target.value } };
                      })
                    }
                    className={fieldInputClass}
                  />
                </label>
              )}

              {/* 逻辑归属父级（业务域 / 数据库 / 缓存 / 队列 / 所属服务） */}
              {parentCfg !== null &&
                (parentCandidates.length > 0 || selectedEntity.parentId !== undefined) && (
                  <label className="block">
                    <span className={fieldLabelClass}>{parentCfg.label}</span>
                    <select
                      value={selectedEntity.parentId ?? ''}
                      onChange={(e) => {
                        const nextParentId = e.target.value;
                        updateEntity(selectedEntity.id, (prev) => {
                          const next = { ...prev };
                          if (nextParentId !== '') next.parentId = nextParentId;
                          else delete next.parentId;
                          return next;
                        });
                      }}
                      className={fieldInputClass}
                    >
                      <option value="">{tr('未归属', 'Unassigned')}</option>
                      {parentCandidates.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

              {!isDataSchemaEntityKind(selectedEntity.kind) && (
                <div>
                  <span className={fieldLabelClass}>{tr('技术栈标签', 'Tech Stack Tags')}</span>
                  {(selectedEntity.tech ?? []).length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(selectedEntity.tech ?? []).map((tag, idx) =>
                        editingTechIdx === idx ? (
                          <span
                            key={`edit-tech-${idx}`}
                            className={`inline-flex max-w-full items-center overflow-hidden rounded-md border px-2 py-0.5 font-mono text-[10.5px] leading-[1.35] ${
                              isDark
                                ? 'border-sky-400/70 bg-[#090E18] text-sky-200'
                                : 'border-sky-500 bg-white text-sky-900'
                            }`}
                          >
                            <span className="relative inline-block max-w-full overflow-hidden">
                              <span
                                aria-hidden="true"
                                className="invisible block max-w-full overflow-hidden whitespace-pre font-mono text-[10.5px]"
                              >
                                {editingTechDraft === '' ? ' ' : `${editingTechDraft} `}
                              </span>
                              <input
                                type="text"
                                autoFocus
                                maxLength={40}
                                value={editingTechDraft}
                                onChange={(e) => setEditingTechDraft(e.target.value)}
                                onBlur={() =>
                                  commitEditTechToken(selectedEntity, idx, editingTechDraft)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitEditTechToken(selectedEntity, idx, editingTechDraft);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setEditingTechIdx(null);
                                    setEditingTechDraft('');
                                  }
                                }}
                                className="absolute inset-0 w-full bg-transparent p-0 font-mono text-[10.5px] text-inherit outline-none"
                              />
                            </span>
                          </span>
                        ) : (
                          <span
                            key={`${tag}-${idx}`}
                            className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10.5px] leading-[1.35] transition ${
                              isDark
                                ? 'border-white/10 bg-[#090E18] text-slate-200 hover:border-sky-500/40'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-sky-500/40'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTechIdx(idx);
                                setEditingTechDraft(tag);
                              }}
                              className="min-w-0 cursor-text truncate text-left hover:text-sky-400"
                              title={tr(`${tag}（点击编辑）`, `${tag} (click to edit)`)}
                            >
                              {tag}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeTechToken(selectedEntity, idx)}
                              className="shrink-0 rounded opacity-55 transition hover:text-rose-400 hover:opacity-100"
                              title={tr(`移除 ${tag}`, `Remove ${tag}`)}
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </span>
                        ),
                      )}
                    </div>
                  )}
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      type="text"
                      maxLength={40}
                      value={techInput}
                      placeholder={tr('输入技术栈后回车添加…', 'Type a tech tag and press Enter…')}
                      onChange={(e) => setTechInput(e.target.value)}
                      onBlur={() => {
                        if (techInput.trim() !== '') {
                          commitTechTokens(selectedEntity, techInput);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                          if (techInput.trim() !== '') {
                            e.preventDefault();
                            commitTechTokens(selectedEntity, techInput);
                          }
                        } else if (
                          e.key === 'Backspace' &&
                          techInput === '' &&
                          (selectedEntity.tech?.length ?? 0) > 0
                        ) {
                          removeTechToken(selectedEntity, (selectedEntity.tech?.length ?? 1) - 1);
                        }
                      }}
                      className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none transition ${inputClass}`}
                    />
                    {techInput.trim() !== '' && (
                      <button
                        type="button"
                        onClick={() => commitTechTokens(selectedEntity, techInput)}
                        className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-400 hover:bg-sky-500/25"
                      >
                        {tr('添加', 'Add')}
                      </button>
                    )}
                  </div>
                  {(() => {
                    const presets = TECH_TAG_PRESETS_BY_KIND[selectedEntity.kind] ?? [];
                    const existingSet = new Set(
                      (selectedEntity.tech ?? []).map((t) => t.toLowerCase()),
                    );
                    const q = techInput.trim().toLowerCase();
                    const suggestions = presets.filter(
                      (p) => !existingSet.has(p.toLowerCase()) && (q === '' || p.toLowerCase().includes(q)),
                    );
                    if (suggestions.length === 0) return null;
                    return (
                      <div className="mt-2 flex flex-wrap items-center gap-1">
                        <span className={`mr-0.5 text-[10px] ${mutedText}`}>{tr('常用：', 'Presets:')}</span>
                        {suggestions.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => commitTechTokens(selectedEntity, preset)}
                            className={`rounded-md border border-dashed px-1.5 py-0.5 font-mono text-[10px] transition ${
                              isDark
                                ? 'border-white/15 bg-white/5 text-slate-400 hover:border-sky-500/50 hover:bg-sky-500/10 hover:text-sky-300'
                                : 'border-slate-300 bg-slate-100/70 text-slate-600 hover:border-sky-500/50 hover:bg-sky-50 hover:text-sky-600'
                            }`}
                            title={tr(`一键添加技术栈标签 ${preset}`, `Add tech tag ${preset}`)}
                          >
                            + {preset}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              )}
            </section>

            {/* 卡片外观自定义（仅当前视图持久化，绝不脏改 model/*.yaml） */}
            {activeView?.nodes[selectedEntity.id] !== undefined && (() => {
              const nodeStyle = activeView.nodes[selectedEntity.id]?.style;
              const curTone: NodeStyleTone = nodeStyle?.tone ?? 'default';
              return (
                <section
                  data-testid="inspector-node-style-section"
                  className={`space-y-2.5 rounded-xl border p-3.5 ${cardSurface}`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-[11px] font-semibold ${mutedText}`}>
                      {tr('卡片外观（仅当前视图）', 'Card Appearance (View Only)')}
                    </span>
                    {nodeStyle !== undefined && (
                      <button
                        type="button"
                        onClick={() => updateNodeStyle([selectedEntity.id], null)}
                        className="text-[10.5px] text-sky-400 hover:underline"
                      >
                        {tr('重置', 'Reset')}
                      </button>
                    )}
                  </div>

                  <div>
                    <div className={`mb-1.5 text-[10px] ${mutedText}`}>
                      {tr('语义色调预设', 'Tone Preset')}
                    </div>
                    <div className="flex items-center gap-2">
                      {(
                        [
                          { id: 'default', bg: isDark ? '#1E293B' : '#FFFFFF', ring: '#94A3B8', title: tr('默认', 'Default') },
                          { id: 'emphasis', bg: '#CBD5E1', ring: '#475569', title: tr('核心强调灰', 'Emphasis') },
                          { id: 'blue', bg: '#DBEAFE', ring: '#3B82F6', title: tr('数据蓝', 'Blue') },
                          { id: 'emerald', bg: '#D1FAE5', ring: '#10B981', title: tr('翠绿', 'Emerald') },
                          { id: 'amber', bg: '#FEF3C7', ring: '#F59E0B', title: tr('琥珀', 'Amber') },
                          { id: 'violet', bg: '#EDE9FE', ring: '#8B5CF6', title: tr('紫罗兰', 'Violet') },
                          { id: 'rose', bg: '#FFE4E6', ring: '#F43F5E', title: tr('玫瑰', 'Rose') },
                        ] as ReadonlyArray<{ id: NodeStyleTone; bg: string; ring: string; title: string }>
                      ).map((sw) => (
                        <button
                          key={sw.id}
                          type="button"
                          data-testid={`node-tone-${sw.id}`}
                          title={sw.title}
                          onClick={() =>
                            updateNodeStyle([selectedEntity.id], {
                              tone: sw.id,
                              fillColor: '',
                              strokeColor: '',
                            })
                          }
                          className={`h-6 w-6 rounded-full border-2 transition hover:scale-110 ${
                            curTone === sw.id && nodeStyle?.fillColor === undefined
                              ? 'ring-2 ring-sky-400 ring-offset-1 ring-offset-transparent'
                              : ''
                          }`}
                          style={{ backgroundColor: sw.bg, borderColor: sw.ring }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className={`mb-1 block text-[10px] ${mutedText}`}>
                        {tr('自定义填充色', 'Custom Fill')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={nodeStyle?.fillColor ?? (isDark ? '#111827' : '#FFFFFF')}
                          onChange={(e) =>
                            updateNodeStyle([selectedEntity.id], { fillColor: e.target.value })
                          }
                          className="h-7 w-8 cursor-pointer rounded border border-slate-500/30 bg-transparent p-0.5"
                        />
                        <span className="font-mono text-[10px] opacity-70">
                          {nodeStyle?.fillColor ?? tr('自动', 'Auto')}
                        </span>
                      </div>
                    </label>
                    <label className="block">
                      <span className={`mb-1 block text-[10px] ${mutedText}`}>
                        {tr('自定义边框色', 'Custom Border')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={nodeStyle?.strokeColor ?? (isDark ? '#334155' : '#CBD5E1')}
                          onChange={(e) =>
                            updateNodeStyle([selectedEntity.id], { strokeColor: e.target.value })
                          }
                          className="h-7 w-8 cursor-pointer rounded border border-slate-500/30 bg-transparent p-0.5"
                        />
                        <span className="font-mono text-[10px] opacity-70">
                          {nodeStyle?.strokeColor ?? tr('自动', 'Auto')}
                        </span>
                      </div>
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[10px] ${mutedText}`}>
                      {tr('卡片圆角', 'Corner Radius')}
                    </span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { val: undefined, label: tr('自动', 'Auto') },
                          { val: 8, label: '8' },
                          { val: 12, label: '12' },
                          { val: 16, label: '16' },
                          { val: 20, label: '20' },
                        ] as ReadonlyArray<{ val: number | undefined; label: string }>
                      ).map((opt) => {
                        const active = nodeStyle?.cornerRadius === opt.val;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() =>
                              updateNodeStyle(
                                [selectedEntity.id],
                                opt.val === undefined
                                  ? { cornerRadius: undefined }
                                  : { cornerRadius: opt.val },
                              )
                            }
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                              active
                                ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                : isDark
                                  ? 'border-slate-700 text-slate-400 hover:bg-slate-800'
                                  : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>
              );
            })()}

            {/* 逻辑设计规格卡片（仅数据表/缓存键/事件契约/L3 模块显示） */}
            {(() => {
              const specNode = renderLogicalSpecForm(selectedEntity);
              const specTitlePair = LOGICAL_SPEC_SECTION_TITLES[selectedEntity.kind];
              if (specNode === null || specTitlePair === undefined) return null;
              return (
                <section className={`space-y-3 rounded-xl border p-3.5 ${cardSurface}`}>
                  <div className="flex items-center justify-between">
                    <span className={`text-[11px] font-semibold ${mutedText}`}>
                      {trLocale(locale, specTitlePair.zh, specTitlePair.en)}
                    </span>
                  </div>
                  {specNode}
                </section>
              );
            })()}

            {/* 关联文档与代码仓库链接 */}
            <section className={`space-y-2.5 rounded-xl border p-3.5 ${cardSurface}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-semibold ${mutedText}`}>
                  {tr('关联文档与链接', 'Docs & Links')} ({selectedEntity.links?.length ?? 0})
                </span>
                <button
                  type="button"
                  onClick={() => setAddingLink((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/20"
                >
                  <Plus className="h-3 w-3" />
                  <span>{addingLink ? tr('收起', 'Hide') : tr('添加', 'Add')}</span>
                </button>
              </div>

              {(selectedEntity.links?.length ?? 0) > 0 && (
                <div className="space-y-1.5">
                  {(selectedEntity.links ?? []).map((link, idx) => (
                    <div
                      key={`${link.label}-${idx}`}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${dividerClass} ${
                        isDark ? 'bg-[#090E18]/70' : 'bg-white'
                      }`}
                    >
                      {isSafeExternalUrl(link.url) ? (
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] font-medium text-sky-400 hover:underline"
                          title={link.url}
                        >
                          <ExternalLinkIcon className="h-3 w-3 shrink-0" />
                          <span className="truncate">{link.label}</span>
                        </a>
                      ) : (
                        <span
                          className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-[11.5px]"
                          title={link.url}
                        >
                          <Link2 className="h-3 w-3 shrink-0 opacity-60" />
                          <span className="truncate font-medium">{link.label}</span>
                          <span className={`truncate font-mono text-[10px] ${mutedText}`}>
                            {link.url}
                          </span>
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          updateEntity(selectedEntity.id, (prev) => {
                            const nextLinks = (prev.links ?? []).filter((_, i) => i !== idx);
                            const next = { ...prev };
                            if (nextLinks.length > 0) next.links = nextLinks;
                            else delete next.links;
                            return next;
                          })
                        }
                        className="shrink-0 rounded p-0.5 opacity-50 hover:text-rose-400 hover:opacity-100"
                        title={tr('移除链接', 'Remove link')}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {addingLink && (
                <div className="space-y-1.5 pt-1">
                  <div className="grid grid-cols-5 gap-1.5">
                    <input
                      type="text"
                      value={newLinkLabel}
                      onChange={(e) => setNewLinkLabel(e.target.value)}
                      placeholder={tr('名称，如 Swagger', 'Label, e.g. Swagger')}
                      className={`col-span-2 rounded-lg border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                    />
                    <input
                      type="text"
                      value={newLinkUrl}
                      onChange={(e) => setNewLinkUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddExternalLink(selectedEntity);
                        }
                      }}
                      placeholder="https://..."
                      className={`col-span-3 rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${inputClass}`}
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={newLinkLabel.trim() === '' || newLinkUrl.trim() === ''}
                      onClick={() => handleAddExternalLink(selectedEntity)}
                      className="rounded-md bg-sky-500/20 px-2.5 py-1 text-[10.5px] font-medium text-sky-400 hover:bg-sky-500/30 disabled:opacity-40"
                    >
                      {tr('确认添加', 'Confirm')}
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}

        {/* === Tab 2：接口 / 主题 / 字段 / 包含 === */}
        {activeTab === 'structure' && (
          <>
            {structureMeta.mode === 'children' ? (
              <div className="space-y-3">
                {childEntities.length === 0 ? (
                  <div
                    className={`rounded-xl border border-dashed px-4 py-6 text-center text-[12px] leading-relaxed ${dividerClass} ${mutedText}`}
                  >
                    <Box className="mx-auto mb-2 h-5 w-5 opacity-45" />
                    <div>{structureMeta.emptyText}</div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {childEntities.map((child) => {
                      const childAccent = ENTITY_ACCENT_COLORS[child.kind];
                      return (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => focusEntityInWorkspace(child.id, false)}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition ${cardSurface} hover:border-sky-500/40`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-sm"
                              style={{ backgroundColor: childAccent }}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-[12.5px] font-medium">{child.name}</div>
                              <div className={`mt-0.5 truncate font-mono text-[10.5px] ${mutedText}`}>
                                {renderChildSummary(child)}
                              </div>
                            </div>
                          </div>
                          <ChevronRight className={`h-4 w-4 shrink-0 ${mutedText}`} />
                        </button>
                      );
                    })}
                  </div>
                )}

                {(selectedEntity.members?.length ?? 0) > 0 && (
                  <div className={`border-t pt-3 ${dividerClass}`}>
                    <div className={`mb-2 text-[11px] font-semibold ${mutedText}`}>
                      {tr('附加成员', 'Members')} ({selectedEntity.members?.length ?? 0})
                    </div>
                    {renderMembersEditor(selectedEntity)}
                  </div>
                )}
              </div>
            ) : (
              renderMembersEditor(selectedEntity)
            )}
          </>
        )}

        {/* === Tab 3：关联、上下游拓扑、链路、ADR 与影响面 === */}
        {activeTab === 'relations' && (
          <>
            {impactReport !== null && impactFocus !== null && (
              <section
                data-testid="inspector-impact-panel"
                className={`space-y-2.5 rounded-xl border p-3.5 ${
                  isDark
                    ? 'border-rose-500/30 bg-rose-950/20'
                    : 'border-rose-300/80 bg-rose-50/70'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11.5px] font-semibold text-rose-400">{tr('影响面评估', 'Blast Radius')}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase ${riskBadgeClass(impactReport.riskLevel)}`}
                    >
                      {impactReport.riskLevel}
                    </span>
                    {(impactReport.target.hasPii ||
                      impactReport.upstream.some((u) => u.hasPii) ||
                      impactReport.downstream.some((d) => d.hasPii)) && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-rose-400">
                        PII
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const md = formatImpactReportMarkdown(impactReport);
                      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
                        void navigator.clipboard.writeText(md);
                        setImpactCopied(true);
                        window.setTimeout(() => setImpactCopied(false), 1600);
                      }
                    }}
                    className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] opacity-80 transition hover:bg-slate-500/20 hover:opacity-100"
                    title={tr('复制 PR 评审用 Markdown 报告', 'Copy Markdown report for PR review')}
                  >
                    {impactCopied ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{impactCopied ? tr('已复制', 'Copied') : tr('复制报告', 'Copy Report')}</span>
                  </button>
                </div>

                {impactFocus.entityId !== selectedEntity.id && (
                  <div
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      isDark
                        ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                        : 'border-rose-300/70 bg-rose-50 text-rose-800'
                    }`}
                  >
                    <span className="truncate">
                      {tr('分析源：', 'Source: ')}
                      <strong>{impactReport.target.name}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => focusEntityInWorkspace(impactFocus.entityId, false)}
                      className="shrink-0 rounded bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-400 hover:bg-rose-500/30"
                    >
                      {tr('回到源节点', 'Back to Source')}
                    </button>
                  </div>
                )}

                {impactReport.riskReasons.length > 0 && (
                  <div className={`text-[11px] leading-relaxed ${mutedText}`}>
                    {locale === 'en'
                      ? (() => {
                          const p0Count = impactReport.impactedFlows.filter(
                            (f) => f.criticality === 'P0',
                          ).length;
                          const reasons: string[] = [];
                          if (p0Count > 0) {
                            reasons.push(
                              `Impacts ${p0Count} P0 critical ${p0Count === 1 ? 'flow' : 'flows'}`,
                            );
                          }
                          if (impactReport.target.hasPii) {
                            reasons.push('Contains sensitive / PII field contracts');
                          }
                          if (impactReport.upstream.length >= 3) {
                            reasons.push(
                              `${impactReport.upstream.length} upstream direct/indirect callers`,
                            );
                          }
                          if (impactReport.downstream.length >= 3) {
                            reasons.push(
                              `Cascades to ${impactReport.downstream.length} downstream components or stores`,
                            );
                          }
                          if (impactReport.impactedAdrs.length > 0) {
                            reasons.push(
                              `Linked to ${impactReport.impactedAdrs.length} archived ${impactReport.impactedAdrs.length === 1 ? 'ADR' : 'ADRs'}`,
                            );
                          }
                          return reasons.length > 0
                            ? reasons.join(' · ')
                            : impactReport.riskReasons.join(' · ');
                        })()
                      : impactReport.riskReasons.join(' · ')}
                  </div>
                )}

                <div className="grid grid-cols-4 gap-2 text-center font-mono">
                  <div className={`rounded-lg border py-1.5 ${dividerClass}`}>
                    <div className="text-[12.5px] font-bold text-amber-400">
                      {impactReport.upstream.length}
                    </div>
                    <div className="text-[9.5px] opacity-65">{tr('上游', 'Upstream')}</div>
                  </div>
                  <div className={`rounded-lg border py-1.5 ${dividerClass}`}>
                    <div className="text-[12.5px] font-bold text-sky-400">
                      {impactReport.downstream.length}
                    </div>
                    <div className="text-[9.5px] opacity-65">{tr('下游', 'Downstream')}</div>
                  </div>
                  <div className={`rounded-lg border py-1.5 ${dividerClass}`}>
                    <div className="text-[12.5px] font-bold text-violet-400">
                      {impactReport.impactedFlows.length}
                    </div>
                    <div className="text-[9.5px] opacity-65">{tr('链路', 'Flows')}</div>
                  </div>
                  <div className={`rounded-lg border py-1.5 ${dividerClass}`}>
                    <div className="text-[12.5px] font-bold text-emerald-400">
                      {impactReport.impactedAdrs.length}
                    </div>
                    <div className="text-[9.5px] opacity-65">ADR</div>
                  </div>
                </div>

                {impactReport.upstream.length > 0 && (
                  <div className="space-y-1">
                    <div className={`text-[10.5px] font-medium ${mutedText}`}>
                      {tr('受影响上游', 'Impacted Upstream')} ({impactReport.upstream.length})
                    </div>
                    <div className="scroll-stable max-h-32 space-y-1 overflow-y-auto">
                      {impactReport.upstream.map((item) => (
                        <button
                          key={`up-${item.entityId}`}
                          type="button"
                          onClick={() => focusEntityInWorkspace(item.entityId, false)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition hover:bg-slate-500/15 ${dividerClass}`}
                        >
                          <span className="truncate font-medium">{item.name}</span>
                          <span className="shrink-0 font-mono text-[10px] text-amber-400">
                            {tr(`${item.hop}跳`, `${item.hop} ${item.hop === 1 ? 'hop' : 'hops'}`)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {impactReport.downstream.length > 0 && (
                  <div className="space-y-1">
                    <div className={`text-[10.5px] font-medium ${mutedText}`}>
                      {tr('受影响下游', 'Impacted Downstream')} ({impactReport.downstream.length})
                    </div>
                    <div className="scroll-stable max-h-32 space-y-1 overflow-y-auto">
                      {impactReport.downstream.map((item) => (
                        <button
                          key={`dn-${item.entityId}`}
                          type="button"
                          onClick={() => focusEntityInWorkspace(item.entityId, false)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition hover:bg-slate-500/15 ${dividerClass}`}
                        >
                          <span className="truncate font-medium">{item.name}</span>
                          <span className="shrink-0 font-mono text-[10px] text-sky-400">
                            {tr(`${item.hop}跳`, `${item.hop} ${item.hop === 1 ? 'hop' : 'hops'}`)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 直接上下游拓扑速览 */}
            <section className={`space-y-2.5 rounded-xl border p-3.5 ${cardSurface}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-semibold ${mutedText}`}>{tr('直接拓扑连接', 'Direct Connections')}</span>
                <span className={`font-mono text-[10.5px] ${mutedText}`}>
                  {tr(
                    `入 ${directConnections.incoming.length} · 出 ${directConnections.outgoing.length}`,
                    `In ${directConnections.incoming.length} · Out ${directConnections.outgoing.length}`,
                  )}
                </span>
              </div>

              {directConnections.incoming.length === 0 &&
              directConnections.outgoing.length === 0 ? (
                <div className={`text-[11.5px] ${mutedText}`}>
                  {tr(
                    '暂未与其他实体建立连线，可在画布拖拽端口连接',
                    'No connections yet. Drag from a node port on the canvas to connect.',
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {directConnections.incoming.length > 0 && (
                    <div className="space-y-1.5">
                      <div className={`flex items-center gap-1 text-[10.5px] ${mutedText}`}>
                        <ArrowDownLeft className="h-3 w-3 text-amber-400" />
                        <span>{tr('上游调用 / 写入', 'Upstream Callers / Writers')}</span>
                      </div>
                      <div className="space-y-1">
                        {directConnections.incoming.map((conn) => (
                          <button
                            key={`in-${conn.entity.id}`}
                            type="button"
                            onClick={() => focusEntityInWorkspace(conn.entity.id, false)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${dividerClass} hover:border-sky-500/40 hover:bg-sky-500/5`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className="h-2 w-2 shrink-0 rounded-sm"
                                style={{ backgroundColor: ENTITY_ACCENT_COLORS[conn.entity.kind] }}
                              />
                              <span className="truncate text-[12px] font-medium">
                                {conn.entity.name}
                              </span>
                            </span>
                            <span className={`shrink-0 font-mono text-[10.5px] ${mutedText}`}>
                              {conn.summaryLabel}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {directConnections.outgoing.length > 0 && (
                    <div className="space-y-1.5">
                      <div className={`flex items-center gap-1 text-[10.5px] ${mutedText}`}>
                        <ArrowUpRight className="h-3 w-3 text-sky-400" />
                        <span>{tr('下游依赖 / 调用', 'Downstream Dependencies / Calls')}</span>
                      </div>
                      <div className="space-y-1">
                        {directConnections.outgoing.map((conn) => (
                          <button
                            key={`out-${conn.entity.id}`}
                            type="button"
                            onClick={() => focusEntityInWorkspace(conn.entity.id, false)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${dividerClass} hover:border-sky-500/40 hover:bg-sky-500/5`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className="h-2 w-2 shrink-0 rounded-sm"
                                style={{ backgroundColor: ENTITY_ACCENT_COLORS[conn.entity.kind] }}
                              />
                              <span className="truncate text-[12px] font-medium">
                                {conn.entity.name}
                              </span>
                            </span>
                            <span className={`shrink-0 font-mono text-[10.5px] ${mutedText}`}>
                              {conn.summaryLabel}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 参与的业务链路 */}
            <section className={`space-y-2 rounded-xl border p-3.5 ${cardSurface}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-semibold ${mutedText}`}>
                  {tr('参与的业务链路', 'Participating Flows')} ({participatingFlows.length})
                </span>
              </div>
              {participatingFlows.length === 0 ? (
                <div className={`text-[11.5px] ${mutedText}`}>
                  {tr('暂未参与任何已定义业务链路', 'Not part of any defined business flow yet')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {participatingFlows.map(({ flow, orders }) => {
                    const isActive = activeFlowId === flow.id;
                    return (
                      <button
                        key={flow.id}
                        type="button"
                        onClick={() => setActiveFlow(isActive ? null : flow.id)}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition ${
                          isActive
                            ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                            : `${dividerClass} hover:bg-slate-500/10`
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Route className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate text-[12px] font-medium">{flow.name}</span>
                        </div>
                        <span className="ml-2 shrink-0 font-mono text-[10.5px] opacity-75">
                          #{orders.join(',')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 关联架构决策 ADR */}
            <section className={`space-y-2 rounded-xl border p-3.5 ${cardSurface}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-semibold ${mutedText}`}>
                  {tr('架构决策 ADR', 'Architecture Decisions (ADR)')} ({linkedAdrs.length})
                </span>
                <button
                  type="button"
                  onClick={() => openAdrEditor('__new__', selectedEntity.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25"
                  title={tr('新建并关联到当前实体的 ADR', 'Create and link an ADR to this entity')}
                >
                  <Plus className="h-3 w-3" />
                  <span>{tr('新建', 'New')}</span>
                </button>
              </div>
              {linkedAdrs.length === 0 ? (
                <div className={`text-[11.5px] ${mutedText}`}>
                  {tr('暂无关联的架构决策记录', 'No linked architecture decisions yet')}
                </div>
              ) : (
                <div className="space-y-2">
                  {linkedAdrs.map((adr) => (
                    <div
                      key={adr.id}
                      className={`rounded-lg border p-2.5 ${dividerClass} ${
                        isDark ? 'bg-[#090E18]/80' : 'bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-semibold text-sky-400">
                          <FileText className="h-3 w-3 shrink-0" />
                          <span className="truncate">{adr.id}</span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-medium ${
                              adr.status === 'accepted'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : adr.status === 'proposed'
                                  ? 'bg-amber-500/15 text-amber-400'
                                  : 'bg-slate-500/15 text-slate-400'
                            }`}
                          >
                            {adr.status === 'accepted'
                              ? tr('已采纳', 'Accepted')
                              : adr.status === 'proposed'
                                ? tr('提议中', 'Proposed')
                                : adr.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => openAdrEditor(adr.id)}
                            className="rounded p-0.5 opacity-65 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                            title={tr('编辑该 ADR', 'Edit this ADR')}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => unlinkAdrFromEntity(adr.id, selectedEntity.id)}
                            className="rounded p-0.5 opacity-65 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title={tr('解除与当前实体的关联', 'Unlink from this entity')}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 text-[12px] font-medium leading-snug">{adr.title}</div>
                      {adr.decision !== '' && (
                        <div className={`mt-1 line-clamp-2 text-[11px] leading-snug ${mutedText}`}>
                          {adr.decision}
                        </div>
                      )}
                      <div className={`mt-1 font-mono text-[10px] opacity-60 ${mutedText}`}>
                        {adr.date}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* 底部低侵入操作栏 */}
      <div
        className={`flex items-center justify-between gap-2 border-t px-4 py-2.5 ${dividerClass} ${
          isDark ? 'bg-[#0B101B]/85' : 'bg-slate-50/85'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            removeEntityFromActiveView(selectedEntity.id);
            closeInspector();
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium transition ${mutedText} hover:bg-slate-500/15 hover:text-slate-200`}
          title={tr(
            '仅从当前视图隐藏此节点（模型数据保留，可在实体列表中随时恢复）',
            'Hide node from this view only (model preserved, restorable from Entities tab)',
          )}
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span>{tr('从视图隐藏', 'Hide in View')}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!confirmDeleteEntity) {
              setConfirmDeleteEntity(true);
              return;
            }
            deleteEntityFromModel(selectedEntity.id);
            setConfirmDeleteEntity(false);
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium transition ${
            confirmDeleteEntity
              ? 'border border-rose-500/40 bg-rose-500/20 text-rose-400'
              : `${mutedText} hover:bg-rose-500/15 hover:text-rose-400`
          }`}
          title={tr('从整个架构模型中永久删除此实体及其关联关系', 'Permanently delete this entity and its relations from the model')}
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>{confirmDeleteEntity ? tr('再次点击确认删除', 'Click Again to Delete') : tr('删除实体', 'Delete Entity')}</span>
        </button>
      </div>
    </aside>
  );
}
