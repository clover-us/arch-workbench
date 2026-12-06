import { useMemo, useState } from 'react';
import { GripVertical, Route, UserPlus } from 'lucide-react';
import { getViewRuleProfile } from '../../../core/engine/viewRules';
import type { EntityKind } from '../../../core/schema/types';
import { useI18n } from '../../../utils/i18n';
import { isImeComposing } from '../../../utils/ime';
import {
  useWorkspaceStore,
  type EntityCreationPreset,
} from '../../../store/useWorkspaceStore';
import {
  CACHE_KEY_PRESETS,
  ER_TABLE_PRESETS,
  EVENT_SCHEMA_PRESETS,
  PALETTE_TEMPLATES,
  SERVICE_COMPONENT_PRESETS,
  type ContextualPresetItem,
  type PaletteTemplateItem,
} from '../palettePresets';
import {
  DND_COMPONENT_PRESET_MIME,
  DND_ENTITY_KIND_MIME,
  renderKindIcon,
  renderPresetIcon,
  type LeftNavPaneProps,
} from './navIcons';

const PRESET_TITLES_EN: Record<string, string> = {
  preset_handler: 'API Handler',
  preset_domain: 'Domain Service',
  preset_worker: 'Async Worker',
  preset_repo: 'Repository',
  preset_er_entity: 'Entity Table',
  preset_er_junction: 'Junction Table (M:N)',
  preset_er_log: 'Audit / Event Log Table',
  preset_cache_string: 'String Cache Key',
  preset_cache_hash: 'Hash Object Key',
  preset_cache_zset: 'Sorted Set (ZSet) Key',
  preset_cache_lock: 'Distributed Lock Key',
  preset_event_domain: 'Domain Event',
  preset_event_command: 'Async Command',
  preset_event_dlq: 'Dead-Letter (DLQ) Schema',
};

const PRESET_RESPONSIBILITY_EN: Record<string, string> = {
  preset_handler: 'HTTP / gRPC ingress validation & routing',
  preset_domain: 'Core business rules & orchestration',
  preset_worker: 'Message consumption & background jobs',
  preset_repo: 'Persistence queries & transaction boundary',
};

const TEMPLATE_EN: Partial<Record<EntityKind, { title: string; description: string }>> = {
  service: {
    title: 'Service',
    description:
      'Independent business service (microservice / worker); declare endpoints and drill down into L3 internal modules.',
  },
  gateway: {
    title: 'API Gateway',
    description:
      'Unified ingress entry point handling routing, authentication (JWT / mTLS), and rate limiting.',
  },
  database: {
    title: 'PostgreSQL Database',
    description:
      'Relational persistence container; double-click or open its Data View for ER modeling and bidirectional SQL DDL sync.',
  },
  component: {
    title: 'Internal Component',
    description:
      'Service-internal code module (Handler / Domain / Worker / Repository) for L3 responsibility decomposition.',
  },
  cache: {
    title: 'Redis Cache',
    description:
      'Low-latency in-memory cache and distributed lock store; open Cache Key-Space view to model key patterns, types, and TTL.',
  },
  queue: {
    title: 'Message Queue (MQ)',
    description:
      'Async decoupling, load leveling, and event bus; open Event view to model topic schemas, partition keys, and DLQ.',
  },
  table: {
    title: 'ER Table',
    description:
      'Relational table schema entity for modeling column types, PK/FK constraints, and inter-table relationships.',
  },
  domain: {
    title: 'Domain Boundary',
    description:
      'Bounded context, VPC, or K8s namespace; supports L2 domain drill-down and automatic sequence swimlanes.',
  },
  external: {
    title: 'External Dependency',
    description:
      'Third-party payment, SMS, or SaaS system for explicit cross-org boundaries, SLA risks, and fallback policies.',
  },
};

export function PaletteTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const setSequenceParticipantPickerOpen = useWorkspaceStore(
    (s) => s.setSequenceParticipantPickerOpen,
  );
  const { tr } = useI18n();

  interface PaletteDetailInfo {
    key: string;
    title: string;
    badge: string;
    description: string;
    hint: string;
    badgeBg: string;
    badgeText: string;
  }

  const [hoveredDetail, setHoveredDetail] = useState<PaletteDetailInfo | null>(null);
  const [focusedDetail, setFocusedDetail] = useState<PaletteDetailInfo | null>(null);

  const activeView = workspace.views[activeViewId];
  const q = query.trim().toLowerCase();

  const ruleProfile =
    activeView !== undefined ? getViewRuleProfile(workspace.model, activeView) : null;
  const isSequenceContext =
    sequencePreviewMode || ruleProfile?.contextKind === 'flow_sequence';
  const isServiceL3 = !isSequenceContext && ruleProfile?.contextKind === 'service_l3';
  const isErContext = !isSequenceContext && ruleProfile?.contextKind === 'er_schema';
  const isCacheContext = !isSequenceContext && ruleProfile?.contextKind === 'cache_schema';
  const isEventContext = !isSequenceContext && ruleProfile?.contextKind === 'event_schema';
  const isLineageContext = !isSequenceContext && ruleProfile?.contextKind === 'data_lineage';
  const isAnyDataContext =
    isErContext || isCacheContext || isEventContext || isLineageContext;
  const allowedSet = new Set<EntityKind>(
    isSequenceContext ? [] : (ruleProfile?.allowedEntityKinds ?? []),
  );

  const matchPreset = (p: ContextualPresetItem): boolean =>
    q === '' ||
    p.title.toLowerCase().includes(q) ||
    p.name.toLowerCase().includes(q) ||
    p.badge.toLowerCase().includes(q) ||
    p.keywords.toLowerCase().includes(q);

  const presetGroups: Array<{ label: string; items: ContextualPresetItem[] }> = isServiceL3
    ? [
        {
          label: tr(
            `服务内部模块 · ${ruleProfile?.rootEntityName ?? ''}`,
            `Service Modules · ${ruleProfile?.rootEntityName ?? ''}`,
          ),
          items: SERVICE_COMPONENT_PRESETS.filter(matchPreset),
        },
      ]
    : isErContext
      ? [
          {
            label: tr(
              `ER 关系表原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
              `ER Table Primitives${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
            ),
            items: ER_TABLE_PRESETS.filter(matchPreset),
          },
        ]
      : isCacheContext
        ? [
            {
              label: tr(
                `Cache 键空间原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                `Cache Key Primitives${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
              ),
              items: CACHE_KEY_PRESETS.filter(matchPreset),
            },
          ]
        : isEventContext
          ? [
              {
                label: tr(
                  `Event Topic 契约${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                  `Event Topic Schemas${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                ),
                items: EVENT_SCHEMA_PRESETS.filter(matchPreset),
              },
            ]
          : isLineageContext
            ? [
                { label: tr('关系表 (Table)', 'Tables'), items: ER_TABLE_PRESETS.filter(matchPreset) },
                { label: tr('缓存键空间 (Cache Key)', 'Cache Keys'), items: CACHE_KEY_PRESETS.filter(matchPreset) },
                { label: tr('事件契约 (Event Schema)', 'Event Schemas'), items: EVENT_SCHEMA_PRESETS.filter(matchPreset) },
              ]
            : [];
  const hasContextPresets = presetGroups.some((g) => g.items.length > 0);

  const allowedGenericTemplates = isAnyDataContext
    ? []
    : PALETTE_TEMPLATES.filter((t) => allowedSet.has(t.kind));

  const filteredTemplates = allowedGenericTemplates.filter(
    (t) =>
      q === '' ||
      t.title.toLowerCase().includes(q) ||
      t.badge.toLowerCase().includes(q) ||
      t.keywords.toLowerCase().includes(q) ||
      t.kind.toLowerCase().includes(q),
  );

  const getNextSpawnWorld = (): { wx: number; wy: number } => {
    const existingCount = Object.keys(activeView?.nodes ?? {}).length;
    if (isServiceL3) {
      const col = existingCount % 2;
      const row = Math.floor(existingCount / 2);
      return { wx: 340 + col * 260, wy: 180 + row * 120 };
    }
    const storeSnap = useWorkspaceStore.getState();
    const vp = storeSnap.viewports[activeViewId] ?? {
      x: 100,
      y: 80,
      zoom: 1,
    };
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const leftInset = storeSnap.leftNavOpen ? 308 : 44;
    const centerScreenX = leftInset + Math.max(200, vw - leftInset) / 2;
    return {
      wx: (centerScreenX - vp.x) / vp.zoom - 112,
      wy: (vh / 2 - vp.y) / vp.zoom - 42,
    };
  };

  const handleQuickClickCreate = (kind: EntityKind): void => {
    const { wx, wy } = getNextSpawnWorld();
    createEntityAtPosition(kind, wx, wy);
  };

  const buildPresetPayload = (preset: ContextualPresetItem): EntityCreationPreset => {
    const opts: EntityCreationPreset = { name: preset.name };
    if (preset.responsibility !== undefined) opts.responsibility = preset.responsibility;
    if (preset.tableKind !== undefined) opts.tableKind = preset.tableKind;
    if (preset.keyPattern !== undefined) opts.keyPattern = preset.keyPattern;
    if (preset.dataStructure !== undefined) opts.dataStructure = preset.dataStructure;
    if (preset.ttl !== undefined) opts.ttl = preset.ttl;
    if (preset.cachePattern !== undefined) opts.cachePattern = preset.cachePattern;
    if (preset.topicName !== undefined) opts.topicName = preset.topicName;
    if (preset.format !== undefined) opts.format = preset.format;
    if (preset.partitionKey !== undefined) opts.partitionKey = preset.partitionKey;
    if (preset.dlqTopic !== undefined) opts.dlqTopic = preset.dlqTopic;
    return opts;
  };

  const handlePresetCreate = (preset: ContextualPresetItem): void => {
    const { wx, wy } = getNextSpawnWorld();
    createEntityAtPosition(preset.kind, wx, wy, buildPresetPayload(preset));
  };

  const describePreset = (preset: ContextualPresetItem): string => {
    if (preset.responsibility !== undefined) {
      return tr(
        `${preset.responsibility}，创建后自动归属当前服务内部模块。`,
        `${PRESET_RESPONSIBILITY_EN[preset.id] ?? preset.responsibility}. Automatically scoped to the current service.`,
      );
    }
    if (preset.kind === 'table') {
      if (preset.tableKind === 'junction') {
        return tr(
          '用于解耦多对多关系的关联映射表，自动归属当前数据库并支持外键连线。',
          'Junction table for M:N relationships, auto-bound to the current database with FK edge support.',
        );
      }
      if (preset.tableKind === 'log') {
        return tr(
          '记录业务流水、状态变更或审计日志的追加型数据表，自动归属当前数据库。',
          'Append-only table for business transactions, state transitions, or audit logs.',
        );
      }
      return tr(
        '核心业务实体主表，预置主键与时间戳字段，支持在检查器或 SQL DDL 双向编辑。',
        'Core entity table with preset primary key & timestamps; editable via Inspector or bidirectional SQL DDL.',
      );
    }
    if (preset.kind === 'cache_key') {
      const partsZh: string[] = [];
      const partsEn: string[] = [];
      if (preset.dataStructure !== undefined) {
        partsZh.push(`结构 ${preset.dataStructure.toUpperCase()}`);
        partsEn.push(`Type ${preset.dataStructure.toUpperCase()}`);
      }
      if (preset.keyPattern !== undefined) {
        partsZh.push(`Key: ${preset.keyPattern}`);
        partsEn.push(`Key: ${preset.keyPattern}`);
      }
      if (preset.ttl !== undefined) {
        partsZh.push(`TTL ${preset.ttl}`);
        partsEn.push(`TTL ${preset.ttl}`);
      }
      return tr(
        `缓存键空间原语（${partsZh.join(' · ')}），自动归属当前缓存容器。`,
        `Cache key primitive (${partsEn.join(' · ')}), auto-bound to the current cache store.`,
      );
    }
    const evtPartsZh: string[] = [];
    const evtPartsEn: string[] = [];
    if (preset.topicName !== undefined) {
      evtPartsZh.push(`Topic: ${preset.topicName}`);
      evtPartsEn.push(`Topic: ${preset.topicName}`);
    }
    if (preset.format !== undefined) {
      evtPartsZh.push(`格式 ${preset.format.toUpperCase()}`);
      evtPartsEn.push(`Format ${preset.format.toUpperCase()}`);
    }
    return tr(
      `事件契约原语（${evtPartsZh.join(' · ')}），自动归属当前消息队列容器。`,
      `Event schema primitive (${evtPartsEn.join(' · ')}), auto-bound to the current message queue.`,
    );
  };

  const toTemplateDetail = (tpl: PaletteTemplateItem): PaletteDetailInfo => {
    const tone = isDark ? tpl.toneDark : tpl.toneLight;
    const enMeta = TEMPLATE_EN[tpl.kind];
    return {
      key: `tpl-${tpl.kind}`,
      title: tr(tpl.title, enMeta?.title ?? tpl.title),
      badge: tpl.badge,
      description: tr(tpl.description, enMeta?.description ?? tpl.description),
      hint: tr(
        '拖拽至画布任意位置，或单击在视口中心创建',
        'Drag onto canvas or click to create at viewport center',
      ),
      badgeBg: tone.badgeBg,
      badgeText: tone.badgeText,
    };
  };

  const toPresetDetail = (preset: ContextualPresetItem): PaletteDetailInfo => {
    const tone = isDark ? preset.toneDark : preset.toneLight;
    return {
      key: `preset-${preset.id}`,
      title: tr(preset.title, PRESET_TITLES_EN[preset.id] ?? preset.title),
      badge: preset.badge,
      description: describePreset(preset),
      hint: tr(
        '拖拽至画布放置，或单击自动归属当前上下文创建',
        'Drag onto canvas or click to create in current context',
      ),
      badgeBg: tone.badgeBg,
      badgeText: tone.badgeText,
    };
  };

  const canvasSelectedDetail = useMemo<PaletteDetailInfo | null>(() => {
    if (selectedEntityId === null) return null;
    const ent = workspace.model.entities[selectedEntityId];
    if (ent === undefined) return null;
    const matchedTpl = PALETTE_TEMPLATES.find((t) => t.kind === ent.kind);
    if (matchedTpl === undefined) return null;
    const tone = isDark ? matchedTpl.toneDark : matchedTpl.toneLight;
    const enMeta = TEMPLATE_EN[matchedTpl.kind];
    return {
      key: `canvas-${ent.id}`,
      title: tr(matchedTpl.title, enMeta?.title ?? matchedTpl.title),
      badge: matchedTpl.badge,
      description: tr(matchedTpl.description, enMeta?.description ?? matchedTpl.description),
      hint: tr(`当前画布已选中：${ent.name}`, `Selected on canvas: ${ent.name}`),
      badgeBg: tone.badgeBg,
      badgeText: tone.badgeText,
    };
  }, [isDark, selectedEntityId, tr, workspace.model.entities]);

  const activeDetail = hoveredDetail ?? focusedDetail ?? canvasSelectedDetail;

  return (
    <div
      className="flex min-h-full flex-col justify-between gap-2.5 py-0.5"
      data-testid="left-nav-palette"
      onMouseLeave={() => setHoveredDetail(null)}
    >
      <div className="space-y-2.5">
        {isSequenceContext ? (
          <div className={`space-y-2 rounded-xl border border-dashed p-3 text-center ${borderClass}`}>
            <div className={`text-[11px] ${mutedText}`}>
              {tr(
                '直接添加 / 新建参与者生命线，或切换至「业务链路」管理时序步骤',
                'Add or create participant lifelines, or switch to Business Flows to manage sequence steps',
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={() => setSequenceParticipantPickerOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
              >
                <UserPlus className="h-3 w-3" />
                <span>{tr('添加 / 新建参与者', 'Add / New Participant')}</span>
              </button>
              <button
                type="button"
                onClick={() => selectLeftNavTab('flows')}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
              >
                <Route className="h-3 w-3" />
                <span>{tr('业务链路', 'Business Flows')}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {hasContextPresets && (
              <div className="space-y-2.5" data-testid="palette-contextual-section">
                {presetGroups
                  .filter((g) => g.items.length > 0)
                  .map((group) => (
                    <div key={group.label} className="space-y-1.5">
                      <div className="flex items-center justify-between px-1">
                        <span
                          className={`font-mono text-[10px] font-semibold uppercase tracking-wider ${
                            isDark ? 'text-sky-400' : 'text-sky-600'
                          }`}
                        >
                          {group.label}
                        </span>
                      </div>
                      {group.items.map((preset) => {
                        const tone = isDark ? preset.toneDark : preset.toneLight;
                        const detail = toPresetDetail(preset);
                        return (
                          <div
                            key={preset.id}
                            data-testid={`palette-preset-${preset.id}`}
                            role="button"
                            tabIndex={0}
                            aria-label={tr(
                              `创建 ${preset.title}`,
                              `Create ${PRESET_TITLES_EN[preset.id] ?? preset.title}`,
                            )}
                            draggable
                            onMouseEnter={() => setHoveredDetail(detail)}
                            onFocus={() => setFocusedDetail(detail)}
                            onBlur={() =>
                              setFocusedDetail((prev) => (prev?.key === detail.key ? null : prev))
                            }
                            onDragStart={(e) => {
                              setHoveredDetail(detail);
                              const payload = {
                                kind: preset.kind,
                                ...buildPresetPayload(preset),
                              };
                              e.dataTransfer.setData(
                                DND_COMPONENT_PRESET_MIME,
                                JSON.stringify(payload),
                              );
                              e.dataTransfer.setData('text/plain', preset.name);
                              e.dataTransfer.effectAllowed = 'copy';
                            }}
                            onClick={() => {
                              setFocusedDetail(detail);
                              handlePresetCreate(preset);
                            }}
                            onKeyDown={(e) => {
                              if (isImeComposing(e)) return;
                              if (e.key !== 'Enter' && e.key !== ' ') return;
                              e.preventDefault();
                              setFocusedDetail(detail);
                              handlePresetCreate(preset);
                            }}
                            className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 outline-none transition active:cursor-grabbing ${
                              isDark
                                ? 'border-sky-500/20 bg-sky-500/[0.06] hover:border-sky-400/45 hover:bg-sky-500/[0.12] focus-visible:border-sky-400/60'
                                : 'border-sky-200/90 bg-sky-50/55 hover:border-sky-300 hover:bg-white hover:shadow-sm focus-visible:border-sky-400'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-30 transition group-hover:opacity-75" />
                              <span
                                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                              >
                                {renderPresetIcon(preset)}
                              </span>
                              <span className="truncate text-[12px] font-medium">
                                {tr(preset.title, PRESET_TITLES_EN[preset.id] ?? preset.title)}
                              </span>
                            </div>
                            <span
                              className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${tone.badgeBg} ${tone.badgeText}`}
                            >
                              {preset.badge}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
              </div>
            )}

            {filteredTemplates.length > 0 && (
              <div className="space-y-1.5">
                {hasContextPresets && (
                  <div className={`border-t pt-1.5 ${borderClass}`}>
                    <span className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                      {tr('通用允许实体', 'Allowed General Entities')}
                    </span>
                  </div>
                )}
                {filteredTemplates.map((tpl) => {
                  const tone = isDark ? tpl.toneDark : tpl.toneLight;
                  const detail = toTemplateDetail(tpl);
                  return (
                    <div
                      key={tpl.kind}
                      data-testid={`palette-item-${tpl.kind}`}
                      tabIndex={0}
                      draggable
                      onMouseEnter={() => setHoveredDetail(detail)}
                      onFocus={() => setFocusedDetail(detail)}
                      onBlur={() =>
                        setFocusedDetail((prev) => (prev?.key === detail.key ? null : prev))
                      }
                      onDragStart={(e) => {
                        setHoveredDetail(detail);
                        e.dataTransfer.setData(DND_ENTITY_KIND_MIME, tpl.kind);
                        e.dataTransfer.setData('text/plain', tpl.kind);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => {
                        setFocusedDetail(detail);
                        handleQuickClickCreate(tpl.kind);
                      }}
                      className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 outline-none transition active:cursor-grabbing ${
                        isDark
                          ? 'border-white/[0.05] bg-white/[0.025] hover:border-white/[0.14] hover:bg-white/[0.06] focus-visible:border-sky-400/50'
                          : 'border-slate-200/80 bg-slate-50/75 hover:border-slate-300 hover:bg-white hover:shadow-sm focus-visible:border-sky-400'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-25 transition group-hover:opacity-70" />
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                        >
                          {renderKindIcon(tpl.kind)}
                        </span>
                        <span className="truncate text-[12px] font-medium">
                          {tr(tpl.title, TEMPLATE_EN[tpl.kind]?.title ?? tpl.title)}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${tone.badgeBg} ${tone.badgeText}`}
                      >
                        {tpl.badge}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {filteredTemplates.length === 0 && !hasContextPresets && (
              <div className={`py-6 text-center text-[11px] ${mutedText}`}>
                {tr('未找到当前视图允许的实体原语', 'No matching primitives allowed in this view')}
              </div>
            )}
          </>
        )}
      </div>

      {/* 底部实体说明卡片：鼠标移入组件项或选中实体时出现，未触发时保持简洁留白 */}
      {!isSequenceContext && activeDetail !== null && (
        <div
          data-testid="palette-entity-detail-card"
          className={`sticky bottom-0 mt-auto rounded-xl border px-3 py-2.5 backdrop-blur-xl transition-all duration-150 ${
            isDark
              ? 'border-white/[0.08] bg-[#0D131F]/95 text-slate-200 shadow-[0_-8px_24px_rgba(0,0,0,0.35)]'
              : 'border-slate-200 bg-white/95 text-slate-800 shadow-[0_-6px_20px_rgba(15,23,42,0.08)]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11.5px] font-semibold">{activeDetail.title}</span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${activeDetail.badgeBg} ${activeDetail.badgeText}`}
            >
              {activeDetail.badge}
            </span>
          </div>
          <p className={`mt-1.5 text-[11px] leading-relaxed ${mutedText}`}>
            {activeDetail.description}
          </p>
          <div
            className={`mt-2 border-t pt-1.5 font-mono text-[9.5px] ${borderClass} ${mutedText}`}
          >
            {activeDetail.hint}
          </div>
        </div>
      )}
    </div>
  );
}
