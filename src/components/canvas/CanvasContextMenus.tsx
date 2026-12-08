import type React from 'react';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeftRight,
  Boxes,
  Check,
  Cog,
  Command,
  Cpu,
  Crosshair,
  Database,
  Download,
  EyeOff,
  FoldVertical,
  GitBranchPlus,
  Globe,
  HardDrive,
  Hash,
  KeyRound,
  LayoutGrid,
  Link2,
  ListOrdered,
  Lock,
  Maximize2,
  Pencil,
  Plug,
  Plus,
  Radar,
  Radio,
  Redo2,
  RotateCcw,
  Scan,
  ScrollText,
  Send,
  Server,
  Shield,
  Sliders,
  Table2,
  Trash2,
  Undo2,
  UnfoldVertical,
  Unlock,
  X,
} from 'lucide-react';
import { getViewDisplayModeOptions } from '../../core/engine/utils/cardMetrics';
import { resolveViewContextKind, type ViewContextKind } from '../../core/engine/viewRules';
import type {
  EdgeLabelStyle,
  EdgeStrokeStyle,
  EntityKind,
  GroupTone,
  NodeLodOverride,
  NodeStyleTone,
  RenderedEdge,
  ViewDisplayMode,
  ViewDocument,
  ViewStylePreset,
} from '../../core/schema/types';
import {
  useWorkspaceStore,
  type EntityCreationPreset,
} from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import type { AppLocale } from '../../utils/appPreferences';
import { getActiveLocale, trLocale } from '../../utils/localeRuntime';
import {
  CACHE_KEY_PRESETS,
  ER_TABLE_PRESETS,
  EVENT_SCHEMA_PRESETS,
  SERVICE_COMPONENT_PRESETS,
  type ContextualPresetItem,
} from './palettePresets';

export interface QuickSpawnMenuState {
  clientX: number;
  clientY: number;
  worldX: number;
  worldY: number;
  connectFromEntityId?: string;
}

export interface CanvasContextMenuState {
  clientX: number;
  clientY: number;
  worldX: number;
  worldY: number;
}

export interface GroupContextMenuState {
  groupId: string;
  clientX: number;
  clientY: number;
}

export interface EntityContextMenuState {
  entityId: string;
  clientX: number;
  clientY: number;
}

export interface EdgeContextMenuState {
  edgeId: string;
  clientX: number;
  clientY: number;
}

interface ContextualSpawnOption {
  key: string;
  kind: EntityKind;
  label: string;
  icon: React.ReactNode;
  preset?: EntityCreationPreset;
}

function toCreationPreset(item: ContextualPresetItem): EntityCreationPreset {
  const out: EntityCreationPreset = { name: item.name };
  if (item.responsibility !== undefined) out.responsibility = item.responsibility;
  if (item.tableKind !== undefined) out.tableKind = item.tableKind;
  if (item.keyPattern !== undefined) out.keyPattern = item.keyPattern;
  if (item.dataStructure !== undefined) out.dataStructure = item.dataStructure;
  if (item.ttl !== undefined) out.ttl = item.ttl;
  if (item.cachePattern !== undefined) out.cachePattern = item.cachePattern;
  if (item.topicName !== undefined) out.topicName = item.topicName;
  if (item.format !== undefined) out.format = item.format;
  if (item.partitionKey !== undefined) out.partitionKey = item.partitionKey;
  if (item.dlqTopic !== undefined) out.dlqTopic = item.dlqTopic;
  return out;
}

function renderContextualPresetMenuIcon(presetId: string): React.ReactNode {
  switch (presetId) {
    case 'preset_handler':
      return <Plug className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_domain':
      return <Cpu className="h-3.5 w-3.5 text-indigo-400" />;
    case 'preset_worker':
      return <Cog className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_repo':
      return <HardDrive className="h-3.5 w-3.5 text-emerald-400" />;
    case 'preset_er_entity':
      return <Table2 className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_er_junction':
      return <Link2 className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_er_log':
      return <ScrollText className="h-3.5 w-3.5 text-slate-400" />;
    case 'preset_cache_string':
      return <KeyRound className="h-3.5 w-3.5 text-rose-400" />;
    case 'preset_cache_hash':
      return <Hash className="h-3.5 w-3.5 text-pink-400" />;
    case 'preset_cache_zset':
      return <ListOrdered className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_cache_lock':
      return <Lock className="h-3.5 w-3.5 text-violet-400" />;
    case 'preset_event_domain':
      return <Radio className="h-3.5 w-3.5 text-emerald-400" />;
    case 'preset_event_command':
      return <Send className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_event_dlq':
      return <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />;
    default:
      return <Boxes className="h-3.5 w-3.5 text-violet-400" />;
  }
}

const PRESET_TITLE_EN: Record<string, string> = {
  preset_handler: 'API Handler',
  preset_domain: 'Domain Service',
  preset_worker: 'Async Worker',
  preset_repo: 'Repository',
  preset_er_entity: 'Entity Table',
  preset_er_junction: 'Junction Table (M:N)',
  preset_er_log: 'Audit / Log Table',
  preset_cache_string: 'String Cache Key',
  preset_cache_hash: 'Hash Object Key',
  preset_cache_zset: 'ZSet Ranking / Delay Key',
  preset_cache_lock: 'Distributed Lock Key',
  preset_event_domain: 'Domain Event',
  preset_event_command: 'Async Command',
  preset_event_dlq: 'Dead Letter Schema (DLQ)',
};

const DISPLAY_MODE_EN: Record<
  'er' | 'flow' | 'architecture',
  Record<ViewDisplayMode, { label: string; description: string }>
> = {
  er: {
    compact: { label: 'Table Names', description: 'High-level topology' },
    standard: { label: 'Key Columns', description: 'Related columns only' },
    detail: { label: 'All Columns', description: 'Show all columns' },
    auto: { label: 'Auto (by Zoom)', description: 'Adapts to zoom level' },
  },
  flow: {
    compact: { label: 'Compact Flow', description: 'Participants & core actions' },
    standard: { label: 'Standard Flow', description: 'Actions, protocols & frames' },
    detail: { label: 'Full Contract', description: 'Paths, conditions & notes' },
    auto: { label: 'Auto (by Zoom)', description: 'Adapts to zoom level' },
  },
  architecture: {
    compact: { label: 'Compact', description: 'Icons & names only' },
    standard: { label: 'Standard', description: 'Names, tech stack & badges' },
    detail: { label: 'Detailed Spec', description: 'Specs, members & protocols' },
    auto: { label: 'Auto (by Zoom)', description: 'Adapts to zoom level' },
  },
};

export function buildContextualSpawnOptions(
  ctxKind: ViewContextKind,
  locale: AppLocale = getActiveLocale(),
): ContextualSpawnOption[] {
  const presetLabel = (p: ContextualPresetItem): string =>
    trLocale(locale, p.title, PRESET_TITLE_EN[p.id] ?? p.title);
  if (ctxKind === 'service_l3') {
    return [
      ...SERVICE_COMPONENT_PRESETS.map((p) => ({
        key: p.id,
        kind: p.kind,
        label: presetLabel(p),
        icon: renderContextualPresetMenuIcon(p.id),
        preset: toCreationPreset(p),
      })),
      {
        key: 'generic_component',
        kind: 'component',
        label: trLocale(locale, '内部核心组件 (Component)', 'Internal Component'),
        icon: <Boxes className="h-3.5 w-3.5 text-violet-400" />,
      },
    ];
  }
  if (ctxKind === 'er_schema') {
    return ER_TABLE_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: presetLabel(p),
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'cache_schema') {
    return CACHE_KEY_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: presetLabel(p),
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'event_schema') {
    return EVENT_SCHEMA_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: presetLabel(p),
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'data_lineage') {
    return [
      { key: 'table', kind: 'table', label: trLocale(locale, '关系表 (Table)', 'Table'), icon: <Table2 className="h-3.5 w-3.5 text-amber-400" /> },
      { key: 'cache_key', kind: 'cache_key', label: trLocale(locale, '缓存键 (Cache Key)', 'Cache Key'), icon: <KeyRound className="h-3.5 w-3.5 text-rose-400" /> },
      { key: 'event_schema', kind: 'event_schema', label: trLocale(locale, '事件契约 (Event Schema)', 'Event Schema'), icon: <Send className="h-3.5 w-3.5 text-emerald-400" /> },
    ];
  }
  const archOptions: ContextualSpawnOption[] = [
    { key: 'service', kind: 'service', label: trLocale(locale, '服务 (Service)', 'Service'), icon: <Server className="h-3.5 w-3.5 text-indigo-400" /> },
    { key: 'database', kind: 'database', label: trLocale(locale, '数据库 (Database)', 'Database'), icon: <Database className="h-3.5 w-3.5 text-amber-400" /> },
    { key: 'queue', kind: 'queue', label: trLocale(locale, '消息队列 (Queue)', 'Message Queue'), icon: <Radio className="h-3.5 w-3.5 text-emerald-400" /> },
    { key: 'cache', kind: 'cache', label: trLocale(locale, '缓存 (Cache)', 'Cache'), icon: <HardDrive className="h-3.5 w-3.5 text-rose-400" /> },
    { key: 'gateway', kind: 'gateway', label: trLocale(locale, '网关 (Gateway)', 'Gateway'), icon: <Shield className="h-3.5 w-3.5 text-cyan-400" /> },
    { key: 'external', kind: 'external', label: trLocale(locale, '外部依赖 (External)', 'External System'), icon: <Globe className="h-3.5 w-3.5 text-slate-400" /> },
  ];
  if (ctxKind === 'system_arch') {
    archOptions.push({
      key: 'domain',
      kind: 'domain',
      label: trLocale(locale, '业务域边界 (Domain)', 'Business Domain'),
      icon: <Boxes className="h-3.5 w-3.5 text-violet-400" />,
    });
  }
  return archOptions;
}

interface CanvasContextMenusProps {
  activeView: ViewDocument;
  isDark: boolean;
  projectedEdges: RenderedEdge[];
  manualWaypointEdgeIds: ReadonlySet<string>;
  drillableEntityIds: ReadonlySet<string>;
  quickSpawnMenu: QuickSpawnMenuState | null;
  setQuickSpawnMenu: (next: QuickSpawnMenuState | null) => void;
  groupContextMenu: GroupContextMenuState | null;
  setGroupContextMenu: (next: GroupContextMenuState | null) => void;
  setRenamingGroupId: (groupId: string | null) => void;
  canvasContextMenu: CanvasContextMenuState | null;
  setCanvasContextMenu: (next: CanvasContextMenuState | null) => void;
  connectSourceId: string | null;
  setConnectSourceId: (id: string | null) => void;
  entityContextMenu: EntityContextMenuState | null;
  setEntityContextMenu: (next: EntityContextMenuState | null) => void;
  edgeContextMenu: EdgeContextMenuState | null;
  setEdgeContextMenu: (next: EdgeContextMenuState | null) => void;
  topBannerOffsetPx?: number;
  onFitToView: () => void;
  onDisplayModeChanged?: (info: {
    mode: ViewDisplayMode;
    autoLaidOut: boolean;
    restored: boolean;
  }) => void;
}

export function CanvasContextMenus({
  activeView,
  isDark,
  projectedEdges,
  manualWaypointEdgeIds,
  drillableEntityIds,
  quickSpawnMenu,
  setQuickSpawnMenu,
  groupContextMenu,
  setGroupContextMenu,
  setRenamingGroupId,
  canvasContextMenu,
  setCanvasContextMenu,
  connectSourceId,
  setConnectSourceId,
  entityContextMenu,
  setEntityContextMenu,
  edgeContextMenu,
  setEdgeContextMenu,
  topBannerOffsetPx = 52,
  onFitToView,
  onDisplayModeChanged,
}: CanvasContextMenusProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const history = useWorkspaceStore((s) => s.history);
  const lockedEntityIds = useWorkspaceStore((s) => s.lockedEntityIds);
  const selectedEntityIds = useWorkspaceStore((s) => s.selectedEntityIds);
  const egoFocus = useWorkspaceStore((s) => s.egoFocus);
  const impactFocus = useWorkspaceStore((s) => s.impactFocus);

  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const createEntityAndConnectFrom = useWorkspaceStore((s) => s.createEntityAndConnectFrom);
  const openOrCreateDomainL2View = useWorkspaceStore((s) => s.openOrCreateDomainL2View);
  const assignEntitiesToDomain = useWorkspaceStore((s) => s.assignEntitiesToDomain);
  const updateVisualGroup = useWorkspaceStore((s) => s.updateVisualGroup);
  const deleteVisualGroup = useWorkspaceStore((s) => s.deleteVisualGroup);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const setActiveViewDisplayMode = useWorkspaceStore((s) => s.setActiveViewDisplayMode);
  const setNodeLodOverride = useWorkspaceStore((s) => s.setNodeLodOverride);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const setStyleMode = useWorkspaceStore((s) => s.setStyleMode);
  const updateViewStyle = useWorkspaceStore((s) => s.updateViewStyle);
  const updateNodeStyle = useWorkspaceStore((s) => s.updateNodeStyle);
  const updateEdgeStyle = useWorkspaceStore((s) => s.updateEdgeStyle);
  const resetAllManualRoutes = useWorkspaceStore((s) => s.resetAllManualRoutes);
  const undo = useWorkspaceStore((s) => s.undo);
  const redo = useWorkspaceStore((s) => s.redo);
  const openCommandPalette = useWorkspaceStore((s) => s.openCommandPalette);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const spawnDownstreamEntity = useWorkspaceStore((s) => s.spawnDownstreamEntity);
  const drillDownEntity = useWorkspaceStore((s) => s.drillDownEntity);
  const setEgoFocus = useWorkspaceStore((s) => s.setEgoFocus);
  const setImpactFocus = useWorkspaceStore((s) => s.setImpactFocus);
  const selectEntity = useWorkspaceStore((s) => s.selectEntity);
  const toggleNodeCollapsed = useWorkspaceStore((s) => s.toggleNodeCollapsed);
  const toggleNodeLock = useWorkspaceStore((s) => s.toggleNodeLock);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);
  const deleteEntityFromModel = useWorkspaceStore((s) => s.deleteEntityFromModel);
  const resetEdgeToAutoRoute = useWorkspaceStore((s) => s.resetEdgeToAutoRoute);
  const reverseRelationDirection = useWorkspaceStore((s) => s.reverseRelationDirection);
  const selectEdge = useWorkspaceStore((s) => s.selectEdge);
  const toggleEdgeHidden = useWorkspaceStore((s) => s.toggleEdgeHidden);
  const deleteRelationsFromModel = useWorkspaceStore((s) => s.deleteRelationsFromModel);
  const { tr, locale } = useI18n();

  // 永久删除实体需二次确认；菜单关闭/切换到其他实体时清除确认态
  const [confirmPermanentEntityId, setConfirmPermanentEntityId] = useState<string | null>(null);
  useEffect(() => {
    setConfirmPermanentEntityId(null);
  }, [entityContextMenu?.entityId]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const clampMenu = (
    clientX: number,
    clientY: number,
    menuW: number,
    estimatedH: number,
    opts: { minLeft?: number; minTop?: number; bottomPad?: number } = {},
  ): { left: number; top: number; maxHeight: number } => {
    const minLeft = opts.minLeft ?? 8;
    const minTop = opts.minTop ?? 48;
    const bottomPad = opts.bottomPad ?? 36;
    const availH = Math.max(160, vh - minTop - bottomPad);
    const clampedH = Math.min(estimatedH, availH);
    const left = Math.max(minLeft, Math.min(clientX, vw - menuW - 8));
    const top = Math.max(minTop, Math.min(clientY, vh - clampedH - bottomPad));
    const maxHeight = Math.max(140, vh - top - bottomPad);
    return { left, top, maxHeight };
  };
  const divider = isDark ? 'border-slate-800' : 'border-slate-200';
  const itemClass = isDark
    ? 'hover:bg-slate-800/90 text-slate-200'
    : 'hover:bg-slate-100 text-slate-800';
  const menuPanelClass = isDark
    ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
    : 'border-slate-200 bg-white/95 text-slate-800';

  return (
    <>
      {/* 按 N 键或从卡片端口拖至空白处松手时弹出的极速新建节点菜单 */}
      {quickSpawnMenu !== null && (() => {
        const ctxKind = resolveViewContextKind(workspace.model, activeView);
        const spawnOptions = buildContextualSpawnOptions(ctxKind, locale);
        const menuW = 228;
        const estimatedH = 56 + spawnOptions.length * 34;
        const { left, top, maxHeight } = clampMenu(
          quickSpawnMenu.clientX,
          quickSpawnMenu.clientY,
          menuW,
          estimatedH,
          { minLeft: 56, minTop: 48, bottomPad: 36 },
        );
        return (
          <div
            data-testid="quick-spawn-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px`, maxHeight: `${maxHeight}px` }}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-50 overflow-y-auto overscroll-contain rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-sky-500/40 bg-[#111827]/95 text-slate-200'
                : 'border-sky-500/40 bg-white/95 text-slate-800'
            }`}
          >
            <div className="flex items-center justify-between px-2 py-1 text-[10px] text-sky-400">
              <span>
                {quickSpawnMenu.connectFromEntityId !== undefined
                  ? tr('新建并连线至下游节点', 'Create & Connect Downstream')
                  : tr('快捷新建节点 (N)', 'Quick Create Node (N)')}
              </span>
              <button
                type="button"
                onClick={() => setQuickSpawnMenu(null)}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            {spawnOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  if (quickSpawnMenu.connectFromEntityId !== undefined) {
                    createEntityAndConnectFrom(
                      quickSpawnMenu.connectFromEntityId,
                      opt.kind,
                      quickSpawnMenu.worldX,
                      quickSpawnMenu.worldY,
                      opt.preset,
                    );
                  } else {
                    createEntityAtPosition(
                      opt.kind,
                      quickSpawnMenu.worldX,
                      quickSpawnMenu.worldY,
                      opt.preset,
                    );
                  }
                  setQuickSpawnMenu(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
              >
                <span className="shrink-0">{opt.icon}</span>
                <span className="truncate">{opt.label}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* VisualGroup 分组框右键菜单 */}
      {groupContextMenu !== null && (() => {
        const grp = (activeView.visualGroups ?? []).find((g) => g.id === groupContextMenu.groupId);
        if (grp === undefined) return null;
        const { left, top, maxHeight } = clampMenu(
          groupContextMenu.clientX,
          groupContextMenu.clientY,
          212,
          260,
          { minLeft: 56, minTop: 48, bottomPad: 36 },
        );
        const tones: Array<{ id: GroupTone; swatch: string; label: string }> = [
          { id: 'neutral', swatch: '#94A3B8', label: tr('中性灰', 'Neutral') },
          { id: 'blue', swatch: '#38BDF8', label: tr('天青', 'Sky Blue') },
          { id: 'emerald', swatch: '#10B981', label: tr('翠绿', 'Emerald') },
          { id: 'amber', swatch: '#F59E0B', label: tr('琥珀', 'Amber') },
          { id: 'rose', swatch: '#F43F5E', label: tr('玫瑰', 'Rose') },
          { id: 'violet', swatch: '#8B5CF6', label: tr('紫罗兰', 'Violet') },
        ];
        return (
          <div
            data-testid="visual-group-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: '212px', maxHeight: `${maxHeight}px` }}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-50 overflow-y-auto overscroll-contain rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${menuPanelClass}`}
          >
            <div className="truncate px-2 py-1 text-[10px] opacity-60">
              {tr('分组', 'Group')} · {grp.title}
            </div>
            <button
              type="button"
              onClick={() => {
                openOrCreateDomainL2View(grp.id);
                setGroupContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-violet-400 transition ${
                isDark ? 'hover:bg-violet-500/15' : 'hover:bg-violet-50'
              }`}
            >
              <ArrowDownRight className="h-3.5 w-3.5 text-violet-400" />
              <span>{tr('进入 / 创建 L2 域架构视图', 'Open / Create L2 Domain View')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRenamingGroupId(grp.id);
                setGroupContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Pencil className="h-3.5 w-3.5 text-sky-400" />
              <span>{tr('重命名分组', 'Rename Group')}</span>
            </button>
            <div className="px-2 py-1.5">
              <div className="mb-1 text-[9.5px] opacity-55">{tr('边界配色', 'Border Color')}</div>
              <div className="flex items-center gap-1.5">
                {tones.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      updateVisualGroup(
                        grp.id,
                        (prev) => ({ ...prev, tone: t.id }),
                        tr(`切换分组配色 ${t.label}`, `Set group color ${t.label}`),
                      );
                      setGroupContextMenu(null);
                    }}
                    className={`h-5 w-5 rounded-full border-2 transition hover:scale-110 ${
                      (grp.tone ?? 'neutral') === t.id ? 'border-white shadow' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: t.swatch }}
                    title={t.label}
                  />
                ))}
              </div>
            </div>
            <div className={`my-1 border-t ${divider}`} />
            <button
              type="button"
              onClick={() => {
                deleteVisualGroup(grp.id);
                setGroupContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr('删除分组框（保留节点）', 'Ungroup (Keep Nodes)')}</span>
            </button>
          </div>
        );
      })()}

      {/* 画布空白处右键上下文菜单 */}
      {canvasContextMenu !== null && (() => {
        const ctxKind = resolveViewContextKind(workspace.model, activeView);
        const createOptions = buildContextualSpawnOptions(ctxKind, locale);
        const displayModeOptions = getViewDisplayModeOptions(activeView.kind);
        const displayModeEnGroup =
          activeView.kind === 'er' ? 'er' : activeView.kind === 'flow' ? 'flow' : 'architecture';
        const currentDisplayMode: ViewDisplayMode = activeView.displayMode ?? 'standard';
        const menuW = 256;
        const estimatedH = 440 + createOptions.length * 32;
        const { left, top, maxHeight } = clampMenu(
          canvasContextMenu.clientX,
          canvasContextMenu.clientY,
          menuW,
          estimatedH,
          { minLeft: 8, minTop: 48, bottomPad: 36 },
        );

        return (
          <div
            data-testid="canvas-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px`, maxHeight: `${maxHeight}px` }}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-50 overflow-y-auto overscroll-contain rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${menuPanelClass}`}
          >
            <div className="flex items-center gap-1 px-2 py-1 text-[10px] uppercase tracking-wider opacity-50">
              <Plus className="h-3 w-3" />
              <span>{tr('在此处新建', 'Create Here')}</span>
            </div>
            {createOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  createEntityAtPosition(
                    opt.kind,
                    canvasContextMenu.worldX,
                    canvasContextMenu.worldY,
                    opt.preset,
                  );
                  setCanvasContextMenu(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
              >
                <span className="shrink-0">{opt.icon}</span>
                <span className="truncate">{opt.label}</span>
              </button>
            ))}

            <div className={`my-1.5 border-t ${divider}`} />

            <div className="flex items-center justify-between px-2 py-1 text-[10px] uppercase tracking-wider opacity-55">
              <span className="inline-flex items-center gap-1">
                <Sliders className="h-3 w-3 text-sky-400" />
                <span>{tr('视图显示模式', 'Display Mode')}</span>
              </span>
              <span className="text-[9px] normal-case opacity-75">{tr('随视图保存', 'Saved per view')}</span>
            </div>
            <div className="space-y-0.5 pb-0.5">
              {displayModeOptions.map((opt) => {
                const isActive = currentDisplayMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    data-testid={`ctx-display-mode-${opt.mode}`}
                    onClick={() => {
                      if (!isActive) {
                        const res = setActiveViewDisplayMode(opt.mode);
                        if (res.changed) {
                          if (res.autoLaidOut || res.restored) {
                            requestAnimationFrame(() => onFitToView());
                          }
                          onDisplayModeChanged?.({
                            mode: opt.mode,
                            autoLaidOut: res.autoLaidOut,
                            restored: res.restored,
                          });
                        }
                      }
                      setCanvasContextMenu(null);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                      isActive
                        ? isDark
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'bg-sky-50 text-sky-700'
                        : itemClass
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium">
                        {tr(opt.label, DISPLAY_MODE_EN[displayModeEnGroup][opt.mode].label)}
                      </span>
                      <span className="truncate text-[9.5px] opacity-55">
                        {tr(opt.description, DISPLAY_MODE_EN[displayModeEnGroup][opt.mode].description)}
                      </span>
                    </span>
                    {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </button>
                );
              })}
            </div>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              data-testid="ctx-auto-layout"
              onClick={() => {
                autoLayoutActiveView('auto');
                requestAnimationFrame(() => onFitToView());
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <LayoutGrid className="h-3.5 w-3.5 text-sky-400" />
                <span>{tr('自动合理布局', 'Smart Auto Layout')}</span>
              </span>
              <span className="text-[9.5px] opacity-45">{tr('智能', 'Auto')}</span>
            </button>

            <div className="grid grid-cols-2 gap-1 px-1 pb-0.5">
              <button
                type="button"
                data-testid="ctx-auto-layout-lr"
                onClick={() => {
                  autoLayoutActiveView('LR');
                  requestAnimationFrame(() => onFitToView());
                  setCanvasContextMenu(null);
                }}
                className={`rounded-md px-2 py-1 text-center text-[10px] opacity-80 transition hover:opacity-100 ${itemClass}`}
                title={tr('按左→右分层自动排布', 'Auto layout left to right')}
              >
                {tr('左右分层 (LR)', 'Left-Right (LR)')}
              </button>
              <button
                type="button"
                data-testid="ctx-auto-layout-tb"
                onClick={() => {
                  autoLayoutActiveView('TB');
                  requestAnimationFrame(() => onFitToView());
                  setCanvasContextMenu(null);
                }}
                className={`rounded-md px-2 py-1 text-center text-[10px] opacity-80 transition hover:opacity-100 ${itemClass}`}
                title={tr('按上→下分层自动排布', 'Auto layout top to bottom')}
              >
                {tr('上下分层 (TB)', 'Top-Bottom (TB)')}
              </button>
            </div>

            <div className="px-2 py-1">
              <div className="mb-1 text-[9.5px] opacity-55">
                {tr('画布视觉风格', 'Canvas Style')}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'engineering', label: tr('工程', 'Eng') },
                    { id: 'editorial', label: tr('蓝图', 'Editorial') },
                    { id: 'sketch', label: tr('草图', 'Sketch') },
                  ] as ReadonlyArray<{ id: ViewStylePreset; label: string }>
                ).map((preset) => {
                  const active = (activeView.style?.preset ?? styleMode) === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setStyleMode(preset.id);
                        if (activeView.style?.preset !== undefined) {
                          updateViewStyle({ preset: preset.id });
                        }
                        setCanvasContextMenu(null);
                      }}
                      className={`rounded-md border px-1.5 py-1 text-center text-[10px] transition ${
                        active
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                          : isDark
                            ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                onFitToView();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Scan className="h-3.5 w-3.5 opacity-75" />
                <span>{tr('自适应画布', 'Fit to View')}</span>
              </span>
              <span className="text-[10px] opacity-45">0</span>
            </button>

            <button
              type="button"
              disabled={manualWaypointEdgeIds.size === 0}
              onClick={() => {
                resetAllManualRoutes();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-35 ${itemClass}`}
            >
              <RotateCcw className="h-3.5 w-3.5 opacity-75" />
              <span>{tr('重置全部手动拐点', 'Reset All Manual Routes')}</span>
            </button>

            <div className="grid grid-cols-2 gap-1 pt-0.5">
              <button
                type="button"
                disabled={!history.canUndo}
                onClick={() => {
                  undo();
                  setCanvasContextMenu(null);
                }}
                className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition disabled:opacity-35 ${itemClass}`}
              >
                <Undo2 className="h-3 w-3" />
                <span>{tr('撤销', 'Undo')}</span>
              </button>
              <button
                type="button"
                disabled={!history.canRedo}
                onClick={() => {
                  redo();
                  setCanvasContextMenu(null);
                }}
                className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition disabled:opacity-35 ${itemClass}`}
              >
                <Redo2 className="h-3 w-3" />
                <span>{tr('重做', 'Redo')}</span>
              </button>
            </div>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                openCommandPalette();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Command className="h-3.5 w-3.5 opacity-75" />
                <span>{tr('打开命令面板', 'Command Palette')}</span>
              </span>
              <span className="text-[10px] opacity-45">⌘K</span>
            </button>

            <button
              type="button"
              onClick={() => {
                useWorkspaceStore.getState().openExportModal('image');
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Download className="h-3.5 w-3.5 opacity-75" />
              <span>{tr('导出图片 / 文档…', 'Export Image / Docs…')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleZenMode();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Maximize2 className="h-3.5 w-3.5 opacity-75" />
                <span>{tr('切换 Zen 模式', 'Toggle Zen Mode')}</span>
              </span>
              <span className="text-[10px] opacity-45">Z</span>
            </button>
          </div>
        );
      })()}

      {/* 点击连线引导横幅 */}
      {connectSourceId !== null && (
        <div
          style={{ top: `${topBannerOffsetPx}px` }}
          className={`fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
            isDark
              ? 'border-sky-500/60 bg-[#111827]/95 text-sky-300'
              : 'border-sky-600/60 bg-white/95 text-sky-700'
          }`}
        >
          <Link2 className="h-3.5 w-3.5" />
          <span>
            {tr('正在从', 'Connecting from')}{' '}
            <strong>{workspace.model.entities[connectSourceId]?.name ?? connectSourceId}</strong>{' '}
            {tr('建立连线 — 点击目标卡片完成连接', '— click target card to connect')}
          </span>
          <button
            type="button"
            onClick={() => setConnectSourceId(null)}
            className="rounded-full px-1.5 py-0.5 text-[10px] hover:bg-slate-500/20"
          >
            {tr('取消 (Esc)', 'Cancel (Esc)')}
          </button>
        </div>
      )}

      {/* 实体右键上下文菜单 */}
      {entityContextMenu !== null && (() => {
        const entity = workspace.model.entities[entityContextMenu.entityId];
        const node = activeView.nodes[entityContextMenu.entityId];
        if (entity === undefined || node === undefined) return null;

        const isLocked = lockedEntityIds.includes(entity.id);
        const isCollapsed = node.collapsed === true;
        const isEgo = egoFocus?.entityId === entity.id;
        const isImpact = impactFocus?.entityId === entity.id;
        const canDrill = drillableEntityIds.has(entity.id);
        const domainList =
          activeView.kind === 'architecture' && entity.kind !== 'domain'
            ? Object.values(workspace.model.entities)
                .filter((e) => e.kind === 'domain')
                .sort((a, b) => a.name.localeCompare(b.name))
            : [];
        const batchTargetIds =
          selectedEntityIds.length > 1 && selectedEntityIds.includes(entity.id)
            ? selectedEntityIds
            : [entity.id];
        const currentDomainId =
          entity.parentId !== undefined && workspace.model.entities[entity.parentId]?.kind === 'domain'
            ? entity.parentId
            : null;
        const menuW = 240;
        const estimatedH =
          (canDrill ? 520 : 480) + (domainList.length > 0 ? 74 + Math.ceil(domainList.length / 3) * 28 : 0);
        const { left, top, maxHeight } = clampMenu(
          entityContextMenu.clientX,
          entityContextMenu.clientY,
          menuW,
          estimatedH,
          { minLeft: 8, minTop: 48, bottomPad: 36 },
        );

        return (
          <div
            data-testid="entity-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px`, maxHeight: `${maxHeight}px` }}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-50 overflow-y-auto overscroll-contain rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${menuPanelClass}`}
          >
            <div className={`mb-1 border-b px-2 py-1.5 ${divider}`}>
              <div className="truncate font-sans text-xs font-semibold">{entity.name}</div>
              <div className="truncate text-[10px] opacity-55">
                {entity.kind.toUpperCase()} · {entity.id}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                selectEntity(entity.id, { openInspector: true });
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5 text-sky-400" />
                <span>{tr('查看详情与属性', 'Inspect Properties')}</span>
              </span>
              <span className="text-[10px] opacity-45">{tr('双击', 'Dbl-click')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                spawnDownstreamEntity(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <GitBranchPlus className="h-3.5 w-3.5 text-sky-400" />
                <span>{tr('派生下游节点并连线', 'Spawn Downstream Node')}</span>
              </span>
              <span className="text-[10px] opacity-45">Tab</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setConnectSourceId(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Link2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>{tr('连线至其他节点…', 'Connect to Node…')}</span>
            </button>

            {canDrill && (
              <button
                type="button"
                onClick={() => {
                  drillDownEntity(entity.id);
                  setEntityContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sky-400 transition hover:bg-sky-500/15"
              >
                <ArrowDownRight className="h-3.5 w-3.5" />
                <span>{tr('进入下钻子视图', 'Drill Down Sub-View')}</span>
              </button>
            )}

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                setEgoFocus(isEgo ? null : { entityId: entity.id, hops: 1 });
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Crosshair className="h-3.5 w-3.5 opacity-75" />
              <span>{isEgo ? tr('取消 1-Hop 聚焦', 'Exit 1-Hop Focus') : tr('1-Hop 邻域聚焦', '1-Hop Ego Focus')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setImpactFocus(
                  isImpact ? null : { entityId: entity.id, maxDepth: 3, direction: 'both' },
                );
                selectEntity(entity.id, { openInspector: !isImpact });
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Radar className="h-3.5 w-3.5 text-rose-400" />
              <span>{isImpact ? tr('退出变更影响面分析', 'Exit Blast Radius') : tr('变更影响面分析 (Blast Radius)', 'Blast Radius Analysis')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleNodeCollapsed(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              {isCollapsed ? (
                <UnfoldVertical className="h-3.5 w-3.5 opacity-75" />
              ) : (
                <FoldVertical className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{isCollapsed ? tr('展开卡片详情', 'Expand Card') : tr('折叠卡片', 'Collapse Card')}</span>
            </button>

            <div className="px-2 py-1">
              <div className="mb-1 text-[9.5px] opacity-55">{tr('卡片配色（仅当前视图）', 'Card Tone (View Only)')}</div>
              <div className="flex items-center justify-between gap-1">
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
                ).map((sw) => {
                  const curTone: NodeStyleTone = activeView.nodes[entity.id]?.style?.tone ?? 'default';
                  const active = curTone === sw.id;
                  const targetIds = selectedEntityIds.includes(entity.id)
                    ? selectedEntityIds
                    : [entity.id];
                  return (
                    <button
                      key={sw.id}
                      type="button"
                      title={sw.title}
                      onClick={() => {
                        updateNodeStyle(targetIds, sw.id === 'default' ? { tone: 'default', fillColor: '', strokeColor: '' } : { tone: sw.id, fillColor: '', strokeColor: '' });
                        setEntityContextMenu(null);
                      }}
                      className={`h-5 w-5 rounded-full border-2 transition hover:scale-110 ${
                        active ? 'ring-2 ring-sky-400 ring-offset-1 ring-offset-transparent' : ''
                      }`}
                      style={{ backgroundColor: sw.bg, borderColor: sw.ring }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="px-2 py-1">
              <div className="mb-1 text-[9.5px] opacity-55">{tr('单卡片显示粒度', 'Card Detail Override')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'compact', label: activeView.kind === 'er' ? tr('仅表名', 'Title') : tr('精简', 'Compact') },
                    { id: 'auto', label: tr('跟随视图', 'Auto') },
                    { id: 'detail', label: activeView.kind === 'er' ? tr('完整字段', 'All Cols') : tr('完整', 'Detail') },
                  ] as ReadonlyArray<{ id: NodeLodOverride; label: string }>
                ).map((item) => {
                  const curOverride: NodeLodOverride =
                    activeView.nodes[entity.id]?.lodOverride ?? 'auto';
                  const active = curOverride === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`entity-ctx-lod-${item.id}`}
                      onClick={() => {
                        setNodeLodOverride(entity.id, item.id);
                        setEntityContextMenu(null);
                      }}
                      className={`rounded-md border px-1.5 py-1 text-center text-[10px] transition ${
                        active
                          ? isDark
                            ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                            : 'border-sky-500 bg-sky-50 text-sky-700'
                          : isDark
                            ? 'border-slate-700/70 bg-slate-800/50 text-slate-300 hover:border-sky-400/40'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-sky-400'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                toggleNodeLock(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              {isLocked ? (
                <Unlock className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Lock className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{isLocked ? tr('解锁节点位置', 'Unlock Position') : tr('锁定节点位置', 'Lock Position')}</span>
            </button>

            {domainList.length > 0 && (
              <>
                <div className={`my-1.5 border-t ${divider}`} />
                <div className="px-2 py-1">
                  <div className="mb-1.5 flex items-center justify-between text-[10px] opacity-65">
                    <span className="inline-flex items-center gap-1">
                      <LayoutGrid className="h-3 w-3 text-purple-400" />
                      <span>
                        {batchTargetIds.length > 1
                          ? tr(
                              `归入业务域 (${batchTargetIds.length}项) · 同步 L2`,
                              `Assign Domain (${batchTargetIds.length}) · Sync L2`,
                            )
                          : tr('归入业务域 · 同步 L2', 'Assign Domain · Sync L2')}
                      </span>
                    </span>
                    {currentDomainId !== null && (
                      <button
                        type="button"
                        data-testid="entity-ctx-remove-domain"
                        onClick={() => {
                          assignEntitiesToDomain(batchTargetIds, null);
                          setEntityContextMenu(null);
                        }}
                        className="rounded px-1 py-0.5 text-[9.5px] text-amber-400 transition hover:bg-amber-500/15"
                      >
                        {tr('移出', 'Remove')}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {domainList.map((dom) => {
                      const isCurrent = currentDomainId === dom.id;
                      return (
                        <button
                          key={dom.id}
                          type="button"
                          data-testid={`entity-ctx-assign-domain-${dom.id}`}
                          onClick={() => {
                            if (!isCurrent) {
                              assignEntitiesToDomain(batchTargetIds, dom.id);
                            }
                            setEntityContextMenu(null);
                          }}
                          className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                            isCurrent
                              ? 'border-purple-400/60 bg-purple-500/20 text-purple-300'
                              : isDark
                                ? 'border-slate-700/80 bg-slate-800/60 text-slate-300 hover:border-purple-400/50 hover:bg-purple-500/15 hover:text-purple-200'
                                : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-purple-400 hover:bg-purple-50 hover:text-purple-700'
                          }`}
                          title={
                            isCurrent
                              ? tr(`当前已归属于「${dom.name}」`, `Currently in "${dom.name}"`)
                              : tr(
                                  `归入业务域「${dom.name}」并同步到 L2 视图`,
                                  `Assign to "${dom.name}" and sync to L2 view`,
                                )
                          }
                        >
                          {isCurrent && <Check className="h-2.5 w-2.5 shrink-0" />}
                          <span className="truncate">{dom.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                removeEntityFromActiveView(entity.id);
                setEntityContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-amber-400 transition hover:bg-amber-500/15"
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span>{tr('仅从当前视图移除', 'Remove from View Only')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (confirmPermanentEntityId !== entity.id) {
                  setConfirmPermanentEntityId(entity.id);
                  return;
                }
                deleteEntityFromModel(entity.id);
                setConfirmPermanentEntityId(null);
                setEntityContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
              title={
                confirmPermanentEntityId === entity.id
                  ? tr('再次点击确认：从模型永久删除，删除后不可撤销', 'Click again to permanently delete from model (irreversible)')
                  : tr('从模型永久删除（需二次确认）', 'Delete permanently from model (requires confirmation)')
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>
                {confirmPermanentEntityId === entity.id
                  ? tr('确认永久删除（不可撤销）', 'Confirm Permanent Delete')
                  : tr('从模型永久删除', 'Delete from Model')}
              </span>
            </button>
          </div>
        );
      })()}

      {/* 边右键上下文菜单 */}
      {edgeContextMenu !== null && (() => {
        const edgeObj = projectedEdges.find((e) => e.id === edgeContextMenu.edgeId);
        const menuW = 224;
        const { left, top, maxHeight } = clampMenu(
          edgeContextMenu.clientX,
          edgeContextMenu.clientY,
          menuW,
          280,
          { minLeft: 8, minTop: 48, bottomPad: 36 },
        );

        const singleDirectRelId =
          edgeObj !== undefined &&
          !edgeObj.isRolledUp &&
          edgeObj.underlyingRelationIds.length === 1
            ? (edgeObj.underlyingRelationIds[0] ?? null)
            : null;
        const srcName = edgeObj
          ? (workspace.model.entities[edgeObj.sourceEntityId]?.name ?? edgeObj.sourceEntityId)
          : '';
        const tgtName = edgeObj
          ? (workspace.model.entities[edgeObj.targetEntityId]?.name ?? edgeObj.targetEntityId)
          : '';

        return (
          <div
            data-testid="edge-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px`, maxHeight: `${maxHeight}px` }}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-50 overflow-y-auto overscroll-contain rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${menuPanelClass}`}
          >
            {edgeObj !== undefined && (
              <div className={`mb-1 border-b px-2 py-1.5 ${divider}`}>
                <div className="truncate font-sans text-xs font-semibold">
                  {srcName} → {tgtName}
                </div>
                <div className="truncate text-[10px] opacity-55">
                  {edgeObj.kind.toUpperCase()} · {edgeObj.badgeText}
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={!manualWaypointEdgeIds.has(edgeContextMenu.edgeId)}
              onClick={() => {
                resetEdgeToAutoRoute(edgeContextMenu.edgeId);
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-sky-500/15 hover:text-sky-400 disabled:opacity-35"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{tr('重置为自动路由', 'Reset to Auto Route')}</span>
            </button>

            {singleDirectRelId !== null && (
              <button
                type="button"
                onClick={() => {
                  reverseRelationDirection(singleDirectRelId);
                  setEdgeContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-slate-500/15"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>{tr('反转连线方向', 'Reverse Direction')}</span>
              </button>
            )}

            <div className="px-2 py-1">
              <div className="mb-1 text-[9.5px] opacity-55">{tr('标签风格（仅当前视图）', 'Label Style (View Only)')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'inline', label: tr('无框', 'Inline') },
                    { id: 'pill', label: tr('胶囊', 'Pill') },
                    { id: 'hidden', label: tr('隐藏', 'Hide') },
                  ] as ReadonlyArray<{ id: EdgeLabelStyle; label: string }>
                ).map((item) => {
                  const cur = activeView.edges?.[edgeContextMenu.edgeId]?.style?.labelStyle;
                  const active = cur === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        updateEdgeStyle(edgeContextMenu.edgeId, { labelStyle: item.id });
                        setEdgeContextMenu(null);
                      }}
                      className={`rounded-md border px-1.5 py-0.5 text-center text-[10px] transition ${
                        active
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                          : isDark
                            ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-2 py-1">
              <div className="mb-1 text-[9.5px] opacity-55">{tr('线型样式', 'Line Style')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'solid', label: tr('实线', 'Solid') },
                    { id: 'dashed', label: tr('虚线', 'Dashed') },
                    { id: 'dotted', label: tr('点线', 'Dotted') },
                  ] as ReadonlyArray<{ id: EdgeStrokeStyle; label: string }>
                ).map((item) => {
                  const cur = activeView.edges?.[edgeContextMenu.edgeId]?.style?.strokeStyle;
                  const active = cur === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        updateEdgeStyle(edgeContextMenu.edgeId, { strokeStyle: item.id });
                        setEdgeContextMenu(null);
                      }}
                      className={`rounded-md border px-1.5 py-0.5 text-center text-[10px] transition ${
                        active
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                          : isDark
                            ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                selectEdge(edgeContextMenu.edgeId, { openInspector: true });
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition hover:bg-slate-500/15"
            >
              <span className="flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5" />
                <span>{tr('打开边属性检查器', 'Inspect Edge Properties')}</span>
              </span>
              <span className="text-[10px] opacity-45">{tr('双击', 'Dbl-click')}</span>
            </button>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                toggleEdgeHidden(edgeContextMenu.edgeId);
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-amber-400 transition hover:bg-amber-500/15"
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span>{tr('仅在当前视图隐藏', 'Hide in This View')}</span>
            </button>

            {edgeObj !== undefined && edgeObj.underlyingRelationIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  deleteRelationsFromModel(edgeObj.underlyingRelationIds);
                  setEdgeContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {tr('从模型删除连线', 'Delete Edge from Model')}
                  {edgeObj.underlyingRelationIds.length > 1
                    ? tr(` (${edgeObj.underlyingRelationIds.length} 条)`, ` (${edgeObj.underlyingRelationIds.length})`)
                    : ''}
                </span>
              </button>
            )}
          </div>
        );
      })()}
    </>
  );
}
