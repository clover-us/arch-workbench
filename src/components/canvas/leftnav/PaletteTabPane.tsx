import { GripVertical, Route, UserPlus } from 'lucide-react';
import { getViewRuleProfile } from '../../../core/engine/viewRules';
import type { EntityKind } from '../../../core/schema/types';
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
} from '../palettePresets';
import {
  DND_COMPONENT_PRESET_MIME,
  DND_ENTITY_KIND_MIME,
  renderKindIcon,
  renderPresetIcon,
  type LeftNavPaneProps,
} from './navIcons';

export function PaletteTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const setSequenceParticipantPickerOpen = useWorkspaceStore(
    (s) => s.setSequenceParticipantPickerOpen,
  );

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
          label: `服务内部模块 · ${ruleProfile?.rootEntityName ?? ''}`,
          items: SERVICE_COMPONENT_PRESETS.filter(matchPreset),
        },
      ]
    : isErContext
      ? [
          {
            label: `ER 关系表原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
            items: ER_TABLE_PRESETS.filter(matchPreset),
          },
        ]
      : isCacheContext
        ? [
            {
              label: `Cache 键空间原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
              items: CACHE_KEY_PRESETS.filter(matchPreset),
            },
          ]
        : isEventContext
          ? [
              {
                label: `Event Topic 契约${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                items: EVENT_SCHEMA_PRESETS.filter(matchPreset),
              },
            ]
          : isLineageContext
            ? [
                { label: '关系表 (Table)', items: ER_TABLE_PRESETS.filter(matchPreset) },
                { label: '缓存键空间 (Cache Key)', items: CACHE_KEY_PRESETS.filter(matchPreset) },
                { label: '事件契约 (Event Schema)', items: EVENT_SCHEMA_PRESETS.filter(matchPreset) },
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

  return (
    <div className="space-y-2.5 py-0.5" data-testid="left-nav-palette">
      {ruleProfile !== null && (
        <div
          data-testid="palette-view-rule-banner"
          className={`rounded-xl border px-2.5 py-2 ${
            isDark
              ? 'border-sky-500/20 bg-sky-500/[0.06] text-slate-300'
              : 'border-sky-200 bg-sky-50/70 text-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="font-mono text-[10px] font-semibold text-sky-400">
              {isSequenceContext ? 'Sequence 时序图' : ruleProfile.badge}
            </span>
            <span className={`font-mono text-[9.5px] ${mutedText}`}>视图规则约束</span>
          </div>
          <p className={`mt-1 text-[10.5px] leading-relaxed ${mutedText}`}>
            {isSequenceContext
              ? '时序图支持复用已有实体或直接新建参与者生命线，再通过拖线或编排步骤构建调用链路。'
              : ruleProfile.ruleSummary}
          </p>
        </div>
      )}

      {isSequenceContext ? (
        <div className={`space-y-2 rounded-xl border border-dashed p-3 text-center ${borderClass}`}>
          <div className={`text-[11px] ${mutedText}`}>
            直接添加 / 新建参与者生命线，或切换至「业务链路」管理时序步骤
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              onClick={() => setSequenceParticipantPickerOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
            >
              <UserPlus className="h-3 w-3" />
              <span>添加 / 新建参与者</span>
            </button>
            <button
              type="button"
              onClick={() => selectLeftNavTab('flows')}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
            >
              <Route className="h-3 w-3" />
              <span>业务链路</span>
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
                      return (
                        <div
                          key={preset.id}
                          data-testid={`palette-preset-${preset.id}`}
                          draggable
                          onDragStart={(e) => {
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
                          onClick={() => handlePresetCreate(preset)}
                          className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 transition active:cursor-grabbing ${
                            isDark
                              ? 'border-sky-500/20 bg-sky-500/[0.06] hover:border-sky-400/45 hover:bg-sky-500/[0.12]'
                              : 'border-sky-200/90 bg-sky-50/55 hover:border-sky-300 hover:bg-white hover:shadow-sm'
                          }`}
                          title={`拖拽「${preset.title}」到画布，或单击创建（自动归属当前上下文）`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-30 transition group-hover:opacity-75" />
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                            >
                              {renderPresetIcon(preset)}
                            </span>
                            <span className="truncate text-[12px] font-medium">{preset.title}</span>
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
                    通用允许实体
                  </span>
                </div>
              )}
              {filteredTemplates.map((tpl) => {
                const tone = isDark ? tpl.toneDark : tpl.toneLight;
                return (
                  <div
                    key={tpl.kind}
                    data-testid={`palette-item-${tpl.kind}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DND_ENTITY_KIND_MIME, tpl.kind);
                      e.dataTransfer.setData('text/plain', tpl.kind);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => handleQuickClickCreate(tpl.kind)}
                    className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 transition active:cursor-grabbing ${
                      isDark
                        ? 'border-white/[0.05] bg-white/[0.025] hover:border-white/[0.14] hover:bg-white/[0.06]'
                        : 'border-slate-200/80 bg-slate-50/75 hover:border-slate-300 hover:bg-white hover:shadow-sm'
                    }`}
                    title={`拖拽「${tpl.title}」到画布任意位置，或单击在视口中心创建`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-25 transition group-hover:opacity-70" />
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                      >
                        {renderKindIcon(tpl.kind)}
                      </span>
                      <span className="truncate text-[12px] font-medium">{tpl.title}</span>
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
              未找到当前视图允许的实体原语
            </div>
          )}
        </>
      )}
    </div>
  );
}
