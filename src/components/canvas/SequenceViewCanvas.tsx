import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  GitBranch,
  GitFork,
  Layers,
  Maximize2,
  Pencil,
  Plus,
  Repeat,
  Search,
  ShieldAlert,
  Sliders,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import {
  computeSequenceLayout,
  getSequenceLayoutOptionsForLod,
  type SequenceFrameKind,
  type SequenceMessage,
} from '../../core/engine/sequenceLayout';
import {
  getViewDisplayModeOptions,
  resolveViewLod,
} from '../../core/engine/utils/cardMetrics';
import { resolveEntityDomain } from '../../core/engine/viewSyncTree';
import {
  ENTITY_ACCENT_COLORS,
  resolveEntityVisualAccent,
} from '../../core/schema/constants';
import type {
  EntityKind,
  FlowLoopKind,
  FlowStepLoop,
  RelationKind,
  ViewDisplayMode,
} from '../../core/schema/types';
import { shouldSilenceGlobalShortcut } from '../../store/commandSearch';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { getZoomFactorForSensitivity } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';
import { trNow } from '../../utils/localeRuntime';
import {
  computeVisibleCanvasRect,
  computeWheelViewportUpdate,
  getCanvasOverlayLeftInsetPx,
  getCanvasSafeAreaCenterOffsetPx,
} from './canvasHelpers';

interface SequenceViewCanvasProps {
  onFitViewRef?: React.MutableRefObject<(() => void) | null>;
  /** 瞬态时序预览模式（在架构图内点击「时序图」按钮进入，绝不写盘） */
  isTransientPreview?: boolean;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;

const SEQ_DISPLAY_MODE_EN: Record<ViewDisplayMode, { label: string; description: string }> = {
  compact: { label: 'Compact Flow', description: 'Participants & core actions' },
  standard: { label: 'Standard Flow', description: 'Actions, protocols & frames' },
  detail: { label: 'Full Contract', description: 'Paths, conditions & notes' },
  auto: { label: 'Auto (by Zoom)', description: 'Adapts to zoom level' },
};

/** 判断是否属于数据层/服务内部子实体（默认不混入顶层系统时序参与者列表，按需展开） */
function isSequenceSubEntityKind(kind: EntityKind): boolean {
  return kind === 'table' || kind === 'cache_key' || kind === 'event_schema' || kind === 'component';
}

/** 确定性字符宽度估算（绝不调用 getBoundingClientRect） */
function estimateLabelWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e80) {
      width += fontSize * 1.02;
    } else if (ch === ' ' || ch === '.' || ch === '·' || ch === '[' || ch === ']') {
      width += fontSize * 0.42;
    } else {
      width += fontSize * 0.6;
    }
  }
  return Math.ceil(width);
}

/**
 * 为手绘风生成确定性的微抖动多段二次贝塞尔路径：
 * 彻底绕开 SVG `<filter filterUnits="objectBoundingBox">` 对纯水平/纯垂直零宽零高 `<line>` 裁剪成不可见的浏览器规范陷阱。
 */
function buildSketchSegmentPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seed: number,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const nx = -dy / len;
  const ny = dx / len;
  const segments = Math.max(2, Math.min(10, Math.round(len / 90)));
  const cmds: string[] = [`M ${x1.toFixed(1)} ${y1.toFixed(1)}`];
  for (let i = 0; i < segments; i += 1) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const tm = (t0 + t1) / 2;
    const amp = Math.sin((seed * 17.3 + i * 2.7) * 1.3) * 1.35;
    const cx = x1 + dx * tm + nx * amp;
    const cy = y1 + dy * tm + ny * amp;
    const ex = x1 + dx * t1;
    const ey = y1 + dy * t1;
    cmds.push(`Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
  }
  return cmds.join(' ');
}

function getMessageColor(
  kind: RelationKind,
  branch: SequenceMessage['branch'],
  isDark: boolean,
): string {
  if (branch === 'fallback') return isDark ? '#FB7185' : '#E11D48';
  if (kind === 'async' || branch === 'async') return isDark ? '#34D399' : '#059669';
  if (kind === 'data_rw' || kind === 'foreign_key') return isDark ? '#FBBF24' : '#D97706';
  return isDark ? '#38BDF8' : '#0284C7';
}

function getFrameStyle(
  kind: SequenceFrameKind,
  isDark: boolean,
): { stroke: string; fill: string; badgeBg: string; badgeText: string } {
  switch (kind) {
    case 'par':
      return isDark
        ? {
            stroke: 'rgba(139, 92, 246, 0.48)',
            fill: 'rgba(139, 92, 246, 0.055)',
            badgeBg: 'rgba(139, 92, 246, 0.24)',
            badgeText: '#DDD6FE',
          }
        : {
            stroke: 'rgba(124, 58, 237, 0.42)',
            fill: 'rgba(124, 58, 237, 0.045)',
            badgeBg: 'rgba(124, 58, 237, 0.14)',
            badgeText: '#6D28D9',
          };
    case 'loop':
      return isDark
        ? {
            stroke: 'rgba(56, 189, 248, 0.45)',
            fill: 'rgba(56, 189, 248, 0.045)',
            badgeBg: 'rgba(56, 189, 248, 0.22)',
            badgeText: '#BAE6FD',
          }
        : {
            stroke: 'rgba(2, 132, 199, 0.40)',
            fill: 'rgba(2, 132, 199, 0.04)',
            badgeBg: 'rgba(2, 132, 199, 0.14)',
            badgeText: '#0369A1',
          };
    case 'fallback':
      return isDark
        ? {
            stroke: 'rgba(244, 63, 94, 0.48)',
            fill: 'rgba(244, 63, 94, 0.05)',
            badgeBg: 'rgba(244, 63, 94, 0.24)',
            badgeText: '#FECDD3',
          }
        : {
            stroke: 'rgba(225, 29, 72, 0.40)',
            fill: 'rgba(225, 29, 72, 0.04)',
            badgeBg: 'rgba(225, 29, 72, 0.14)',
            badgeText: '#BE123C',
          };
    case 'ref':
      return isDark
        ? {
            stroke: 'rgba(20, 184, 166, 0.58)',
            fill: 'rgba(20, 184, 166, 0.06)',
            badgeBg: 'rgba(20, 184, 166, 0.24)',
            badgeText: '#99F6E4',
          }
        : {
            stroke: 'rgba(13, 148, 136, 0.48)',
            fill: 'rgba(13, 148, 136, 0.045)',
            badgeBg: 'rgba(13, 148, 136, 0.14)',
            badgeText: '#0F766E',
          };
    case 'alt':
      return isDark
        ? {
            stroke: 'rgba(245, 158, 11, 0.48)',
            fill: 'rgba(245, 158, 11, 0.05)',
            badgeBg: 'rgba(245, 158, 11, 0.22)',
            badgeText: '#FDE68A',
          }
        : {
            stroke: 'rgba(217, 119, 6, 0.42)',
            fill: 'rgba(217, 119, 6, 0.04)',
            badgeBg: 'rgba(217, 119, 6, 0.14)',
            badgeText: '#B45309',
          };
  }
}

export function SequenceViewCanvas({
  onFitViewRef,
  isTransientPreview = false,
}: SequenceViewCanvasProps) {
  const { tr } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const viewports = useWorkspaceStore((s) => s.viewports);
  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);
  const flowEditorOpen = useWorkspaceStore((s) => s.flowEditorOpen);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);

  const setViewport = useWorkspaceStore((s) => s.setViewport);
  const selectEntity = useWorkspaceStore((s) => s.selectEntity);
  const clearSelection = useWorkspaceStore((s) => s.clearSelection);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const setActiveFlowStepOrder = useWorkspaceStore((s) => s.setActiveFlowStepOrder);
  const stepActiveFlow = useWorkspaceStore((s) => s.stepActiveFlow);
  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);
  const setSequencePreviewMode = useWorkspaceStore((s) => s.setSequencePreviewMode);
  const lastArchViewIdBeforeSequence = useWorkspaceStore((s) => s.lastArchViewIdBeforeSequence);
  const returnFromSequenceView = useWorkspaceStore((s) => s.returnFromSequenceView);
  const createView = useWorkspaceStore((s) => s.createView);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const createModelEntity = useWorkspaceStore((s) => s.createModelEntity);
  const updateActiveView = useWorkspaceStore((s) => s.updateActiveView);
  const updateRelation = useWorkspaceStore((s) => s.updateRelation);
  const updateFlowStep = useWorkspaceStore((s) => s.updateFlowStep);
  const reorderFlowSteps = useWorkspaceStore((s) => s.reorderFlowSteps);
  const removeFlowStepAt = useWorkspaceStore((s) => s.removeFlowStepAt);
  const addSequenceMessageBetween = useWorkspaceStore((s) => s.addSequenceMessageBetween);

  const svgRef = useRef<SVGSVGElement | null>(null);

  const activeView = workspace.views[activeViewId];
  const allFlows = useMemo(
    () =>
      Object.values(workspace.model.flows).sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    [workspace.model.flows],
  );

  // 决定当前渲染哪条 Flow：优先 activeFlowId，其次视图绑定的 defaultFlowId，最后回退首条链路
  const resolvedFlowId = useMemo(() => {
    if (activeFlowId !== null && workspace.model.flows[activeFlowId] !== undefined) {
      return activeFlowId;
    }
    if (
      activeView?.defaultFlowId !== undefined &&
      workspace.model.flows[activeView.defaultFlowId] !== undefined
    ) {
      return activeView.defaultFlowId;
    }
    return allFlows[0]?.id ?? null;
  }, [activeFlowId, activeView?.defaultFlowId, allFlows, workspace.model.flows]);

  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );

  const resolvedFlow =
    resolvedFlowId !== null ? effectiveModel.flows[resolvedFlowId] : undefined;

  const [expandedSubFlowKeys, setExpandedSubFlowKeys] = useState<Set<string>>(() => new Set());
  const [flowCallStack, setFlowCallStack] = useState<string[]>([]);
  const [stagedParticipantIds, setStagedParticipantIds] = useState<string[]>([]);
  /** 业务域泳道默认关闭（纯瞬态画布状态，与导出模块共享所见即所得，绝不写盘） */
  const showDomainLanes = useWorkspaceStore((s) => s.sequenceShowDomainLanes);
  const setShowDomainLanes = useWorkspaceStore((s) => s.setSequenceShowDomainLanes);
  const setActiveViewDisplayMode = useWorkspaceStore((s) => s.setActiveViewDisplayMode);
  const [previewDisplayMode, setPreviewDisplayMode] = useState<ViewDisplayMode>('standard');
  const participantPickerOpen = useWorkspaceStore((s) => s.sequenceParticipantPickerOpen);
  const setParticipantPickerOpen = useWorkspaceStore((s) => s.setSequenceParticipantPickerOpen);
  const sequenceQuickStepNonce = useWorkspaceStore((s) => s.sequenceQuickStepNonce);
  const sequenceSaveViewNonce = useWorkspaceStore((s) => s.sequenceSaveViewNonce);
  const [participantQuery, setParticipantQuery] = useState('');
  const [includeSubParticipants, setIncludeSubParticipants] = useState(false);
  const [newParticipantKind, setNewParticipantKind] = useState<
    'service' | 'gateway' | 'database' | 'cache' | 'queue' | 'external'
  >('service');
  const [newParticipantName, setNewParticipantName] = useState('');
  const [newParticipantDomainId, setNewParticipantDomainId] = useState('');
  const [hoveredLifeline, setHoveredLifeline] = useState<{
    entityId: string;
    worldY: number;
  } | null>(null);
  // 瞬态预览态下的自定义生命线列顺序（0 脏盘；保存为独立 flow 视图时则落盘至 view.lifelineOrder）
  const [transientLifelineOrder, setTransientLifelineOrder] = useState<Record<string, string[]>>({});
  const [lifelineReorderGhost, setLifelineReorderGhost] = useState<{
    sourceEntityId: string;
    sourceName: string;
    targetIndex: number;
    indicatorX: number;
  } | null>(null);
  const lifelineReorderGhostRef = useRef<typeof lifelineReorderGhost>(null);
  const lifelineDragRef = useRef<{
    pointerId: number;
    sourceEntityId: string;
    sourceName: string;
    startClientX: number;
    dragging: boolean;
  } | null>(null);
  const justReorderedLifelineRef = useRef(false);

  // 控制流片段框（PAR / FALLBACK / LOOP / ALT / REF）手工拖拽平移与四角缩放微调（纯瞬态画布排版，不污染语义模型）
  type FrameRectOffset = { dx: number; dy: number; dw: number; dh: number };
  type FrameResizeCorner = 'nw' | 'ne' | 'sw' | 'se';
  const [frameOffsetsByFlow, setFrameOffsetsByFlow] = useState<
    Record<string, Record<string, FrameRectOffset>>
  >({});
  const [hoveredFrameId, setHoveredFrameId] = useState<string | null>(null);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const frameDragRef = useRef<{
    pointerId: number;
    flowId: string;
    frameId: string;
    mode: 'move' | 'resize';
    corner?: FrameResizeCorner;
    startClientX: number;
    startClientY: number;
    baseX: number;
    baseY: number;
    baseWidth: number;
    baseHeight: number;
    contentBounds?: { minX: number; maxX: number; minY: number; maxY: number };
    origOffset: FrameRectOffset;
    moved: boolean;
  } | null>(null);

  // 生命线拖线松手后瞬间弹出的「文案 + 目标接口 + 协议」一步到位浮层
  const [postDropEdit, setPostDropEdit] = useState<{
    flowId: string;
    stepIndex: number;
    relationId: string;
    targetEntityId: string;
    label: string;
    protocol: string;
    memberId: string;
    screenX: number;
    screenY: number;
  } | null>(null);
  // 时序图专属右键上下文菜单（支持画布空白 / 生命线 / 消息行三种上下文）
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'canvas'; x: number; y: number }
    | { kind: 'lifeline'; x: number; y: number; entityId: string; entityName: string }
    | {
        kind: 'message';
        x: number;
        y: number;
        stepIndex: number;
        order: number;
        relationId: string;
        label: string;
        fromEntityId: string;
        toEntityId: string;
        midX: number;
        msgY: number;
        isSelfCall: boolean;
      }
    | null
  >(null);

  // 消息行垂直拖拽重排瞬态状态（pointermove 仅更新插入指示线，松手后派发单条 reorderFlowSteps）
  const [reorderGhost, setReorderGhost] = useState<{
    sourceStepIndex: number;
    sourceLabel: string;
    targetIndex: number;
    indicatorY: number;
  } | null>(null);
  const reorderGhostRef = useRef<typeof reorderGhost>(null);

  const reorderRef = useRef<{
    pointerId: number;
    sourceStepIndex: number;
    sourceLabel: string;
    startClientY: number;
    dragging: boolean;
  } | null>(null);
  const justReorderedRef = useRef(false);

  // 双击消息文案原地内联重命名态
  const [editingMsg, setEditingMsg] = useState<{
    relationId: string;
    value: string;
    screenX: number;
    screenY: number;
  } | null>(null);
  const editingMsgCommittedRef = useRef(false);

  // 右键快速设置 ALT 条件分支 / LOOP 循环重试的轻量浮层
  const [fragmentEditor, setFragmentEditor] = useState<
    | {
        mode: 'alt';
        flowId: string;
        stepIndex: number;
        condition: string;
        hasExisting: boolean;
      }
    | {
        mode: 'loop';
        flowId: string;
        stepIndex: number;
        kind: FlowLoopKind;
        maxAttempts: string;
        condition: string;
        hasExisting: boolean;
      }
    | null
  >(null);

  // 快速插入消息步骤弹窗态
  const [quickStepDraft, setQuickStepDraft] = useState<{
    fromEntityId: string;
    toEntityId: string;
    label: string;
    parallelWithPrevious: boolean;
    insertAfterStepIndex?: number;
  } | null>(null);

  // 生命线拖拽直连瞬态状态（pointermove 仅更新轻量坐标，绝不派发命令或写盘）
  const [connectGhost, setConnectGhost] = useState<{
    sourceEntityId: string;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    hoverTargetEntityId: string | null;
    draggedOut: boolean;
  } | null>(null);
  const connectGhostRef = useRef<typeof connectGhost>(null);

  const connectRef = useRef<{
    pointerId: number;
    sourceEntityId: string;
    startX: number;
    startY: number;
    draggedOut: boolean;
  } | null>(null);

  // 切换 Flow 时清空暂存参与者与编辑态（跳过首次挂载，保留新建空时序视图时主动拉起的参与者选择器；若非钻入/返回则同步清空过期调用栈）
  const prevResolvedFlowIdRef = useRef<string | null>(resolvedFlowId);
  const pendingStackFlowIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevResolvedFlowIdRef.current === resolvedFlowId) return;
    prevResolvedFlowIdRef.current = resolvedFlowId;
    if (pendingStackFlowIdRef.current !== resolvedFlowId) {
      setFlowCallStack([]);
    }
    pendingStackFlowIdRef.current = null;
    setStagedParticipantIds([]);
    setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
    setEditingMsg(null);
    setPostDropEdit(null);
    setQuickStepDraft(null);
    setFragmentEditor(null);
    setContextMenu(null);
  }, [resolvedFlowId, setParticipantPickerOpen]);

  const seqOverlayRef = useRef({
    hasFragmentEditor: false,
    hasPopupOrMenu: false,
    hasFrameOrStepFocus: false,
  });
  seqOverlayRef.current = {
    hasFragmentEditor: fragmentEditor !== null,
    hasPopupOrMenu:
      editingMsg !== null ||
      postDropEdit !== null ||
      quickStepDraft !== null ||
      participantPickerOpen ||
      contextMenu !== null,
    hasFrameOrStepFocus: selectedFrameId !== null || activeFlowStepOrder !== null,
  };
  const fitSequenceViewRef = useRef<() => void>(() => {});

  // 时序画布完整快捷键（对齐架构画布：Undo/Redo/←→步进/0自适应/[左栏/Z/分层Esc，严格静音于输入框与弹窗）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target;
      const editableTarget =
        target instanceof HTMLElement
          ? {
              tagName: target.tagName,
              isContentEditable: target.isContentEditable,
              insideContentEditable: target.closest('[contenteditable="true"]') !== null,
            }
          : null;
      if (shouldSilenceGlobalShortcut(editableTarget)) {
        return;
      }
      const snap = useWorkspaceStore.getState();
      if (
        snap.commandPaletteOpen ||
        snap.settingsOpen ||
        snap.mcpConfigOpen ||
        snap.workspaceOpenPrompt !== null
      ) {
        return;
      }
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) snap.redo();
        else snap.undo();
        return;
      }
      if (isMod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        snap.redo();
        return;
      }
      if ((e.key === 'z' || e.key === 'Z') && !isMod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        snap.toggleZenMode();
        return;
      }
      if (e.key === '[' && !isMod && !e.altKey) {
        e.preventDefault();
        toggleLeftNav();
        return;
      }
      if (e.key === '0' && !isMod && !e.altKey) {
        e.preventDefault();
        fitSequenceViewRef.current();
        return;
      }
      if (e.key === 'ArrowRight' && !isMod && !e.altKey) {
        e.preventDefault();
        stepActiveFlow(1);
        return;
      }
      if (e.key === 'ArrowLeft' && !isMod && !e.altKey) {
        e.preventDefault();
        stepActiveFlow(-1);
        return;
      }
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        const ov = seqOverlayRef.current;
        if (ov.hasFragmentEditor) {
          setFragmentEditor(null);
          return;
        }
        if (ov.hasPopupOrMenu) {
          setContextMenu(null);
          setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
          setPostDropEdit(null);
          setQuickStepDraft(null);
          setEditingMsg(null);
          return;
        }
        if (ov.hasFrameOrStepFocus) {
          setSelectedFrameId(null);
          setActiveFlowStepOrder(null);
          return;
        }
        if (snap.flowEditorOpen || snap.inspectorOpen) {
          setFlowEditorOpen(false);
          snap.closeInspector();
          return;
        }
        if (snap.selectedEntityId !== null || snap.selectedEdgeId !== null) {
          clearSelection();
          return;
        }
        if (snap.zenMode) {
          snap.setZenMode(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    clearSelection,
    setActiveFlowStepOrder,
    setFlowEditorOpen,
    setParticipantPickerOpen,
    stepActiveFlow,
    toggleLeftNav,
  ]);

  const toggleSubFlowExpand = useCallback((expandKey: string) => {
    setExpandedSubFlowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(expandKey)) next.delete(expandKey);
      else next.add(expandKey);
      return next;
    });
  }, []);

  const drillIntoSubFlow = useCallback(
    (currentId: string, targetFlowId: string) => {
      pendingStackFlowIdRef.current = targetFlowId;
      setFlowCallStack((prev) => [...prev, currentId]);
      setExpandedSubFlowKeys(new Set());
      setActiveFlow(targetFlowId);
    },
    [setActiveFlow],
  );

  const activeParticipantOrder = useMemo(() => {
    if (!isTransientPreview && activeView?.kind === 'flow' && activeView.lifelineOrder !== undefined) {
      return activeView.lifelineOrder;
    }
    return resolvedFlowId !== null ? transientLifelineOrder[resolvedFlowId] : undefined;
  }, [activeView?.kind, activeView?.lifelineOrder, isTransientPreview, resolvedFlowId, transientLifelineOrder]);

  const viewportKey = isTransientPreview ? `__seq_${resolvedFlowId ?? 'none'}` : activeViewId;
  const viewport = viewports[viewportKey] ?? { x: 80, y: 76, zoom: 1 };

  const currentDisplayMode: ViewDisplayMode =
    !isTransientPreview && activeView?.kind === 'flow'
      ? (activeView.displayMode ?? 'standard')
      : previewDisplayMode;
  const seqLod = resolveViewLod(currentDisplayMode, viewport.zoom);
  const isCompactSeq = seqLod === 'macro';
  const isDetailSeq = seqLod === 'detail';

  const handleSelectSeqDisplayMode = useCallback(
    (mode: ViewDisplayMode): void => {
      if (!isTransientPreview && activeView?.kind === 'flow') {
        setActiveViewDisplayMode(mode);
      } else {
        setPreviewDisplayMode(mode);
      }
    },
    [activeView?.kind, isTransientPreview, setActiveViewDisplayMode],
  );

  const layout = useMemo(() => {
    if (resolvedFlow === undefined) return null;
    const opts: Parameters<typeof computeSequenceLayout>[2] = {
      ...getSequenceLayoutOptionsForLod(seqLod),
      expandedSubFlowKeys,
      extraParticipantIds: stagedParticipantIds,
      includeDomainLanes: showDomainLanes,
      topMargin: 58,
    };
    if (activeParticipantOrder !== undefined && activeParticipantOrder.length > 0) {
      opts.participantOrder = activeParticipantOrder;
    }
    return computeSequenceLayout(effectiveModel, resolvedFlow, opts);
  }, [
    activeParticipantOrder,
    effectiveModel,
    resolvedFlow,
    seqLod,
    expandedSubFlowKeys,
    showDomainLanes,
    stagedParticipantIds,
  ]);

  const domainEntities = useMemo(
    () =>
      Object.values(workspace.model.entities)
        .filter((e) => e.kind === 'domain')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [workspace.model.entities],
  );

  const handleCreateAndStageParticipant = useCallback((): void => {
    const resolvedName = newParticipantName.trim() || participantQuery.trim();
    const payload: { kind: EntityKind; name?: string; parentId?: string } = {
      kind: newParticipantKind,
    };
    if (resolvedName !== '') {
      payload.name = resolvedName;
    }
    if (newParticipantDomainId !== '') {
      payload.parentId = newParticipantDomainId;
    }
    const createdId = createModelEntity(payload);
    if (createdId === null) return;
    setStagedParticipantIds((prev) => (prev.includes(createdId) ? prev : [...prev, createdId]));
    setNewParticipantName('');
    setParticipantQuery('');
    setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
  }, [
    createModelEntity,
    newParticipantDomainId,
    newParticipantKind,
    newParticipantName,
    participantQuery,
    setParticipantPickerOpen,
  ]);

  const { availableParticipants, hiddenSubParticipantCount, totalSubParticipantCount } = useMemo(() => {
    const existing = new Set((layout?.lifelines ?? []).map((l) => l.entityId));
    const q = participantQuery.trim().toLowerCase();

    const matchesQuery = (
      ent: (typeof workspace.model.entities)[string],
      domainName: string | undefined,
      parentName: string | undefined,
    ): boolean => {
      if (q === '') return true;
      return (
        ent.name.toLowerCase().includes(q) ||
        ent.id.toLowerCase().includes(q) ||
        ent.kind.toLowerCase().includes(q) ||
        (domainName?.toLowerCase().includes(q) ?? false) ||
        (parentName?.toLowerCase().includes(q) ?? false)
      );
    };

    const items: Array<{
      entity: (typeof workspace.model.entities)[string];
      domainName: string | undefined;
      parentName: string | undefined;
      isSubEntity: boolean;
    }> = [];
    let hiddenSubCount = 0;
    let totalSubCount = 0;

    for (const ent of Object.values(workspace.model.entities)) {
      if (existing.has(ent.id)) continue;
      if (ent.kind === 'domain') continue;
      const isSub = isSequenceSubEntityKind(ent.kind);
      if (isSub) totalSubCount += 1;

      const dom = resolveEntityDomain(workspace.model, ent.id);
      const directParent =
        ent.parentId !== undefined ? workspace.model.entities[ent.parentId] : undefined;
      const parentName =
        isSub && directParent !== undefined && directParent.kind !== 'domain'
          ? directParent.name
          : undefined;

      if (!matchesQuery(ent, dom?.domainName, parentName)) continue;

      if (isSub && !includeSubParticipants) {
        hiddenSubCount += 1;
        continue;
      }

      items.push({
        entity: ent,
        domainName: dom?.domainName,
        parentName,
        isSubEntity: isSub,
      });
    }

    items.sort((a, b) => {
      if (a.isSubEntity !== b.isSubEntity) return a.isSubEntity ? 1 : -1;
      const aShared = a.domainName === undefined ? 0 : 1;
      const bShared = b.domainName === undefined ? 0 : 1;
      if (aShared !== bShared) return aShared - bShared;
      const domCmp = (a.domainName ?? '').localeCompare(b.domainName ?? '');
      if (domCmp !== 0) return domCmp;
      return a.entity.name.localeCompare(b.entity.name);
    });

    return {
      availableParticipants: items,
      hiddenSubParticipantCount: hiddenSubCount,
      totalSubParticipantCount: totalSubCount,
    };
  }, [includeSubParticipants, layout?.lifelines, participantQuery, workspace.model]);

  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  // 平移期间不写 store：viewport 通过 ref 镜像，直接改根 <g> 的 transform 与网格 pattern 的 x/y，
  // 松手时一次性提交，避免 60fps setViewport 导致整棵步骤卡片树重渲。
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const viewportRootRef = useRef<SVGGElement | null>(null);
  const gridPatternRef = useRef<SVGPatternElement | null>(null);
  const pendingPanViewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null);

  const applyPanToDom = useCallback((next: { x: number; y: number; zoom: number }): void => {
    const root = viewportRootRef.current;
    if (root !== null) {
      root.setAttribute('transform', `translate(${next.x}, ${next.y}) scale(${next.zoom})`);
    }
    const grid = gridPatternRef.current;
    if (grid !== null) {
      const gridSize = 20 * next.zoom;
      grid.setAttribute('x', String(((next.x % gridSize) + gridSize) % gridSize));
      grid.setAttribute('y', String(((next.y % gridSize) + gridSize) % gridSize));
    }
  }, []);

  // 若拖拽期间发生无关重渲（React 会用 store 旧 viewport 覆写 transform），这里把待提交平移重新贴回 DOM
  useEffect(() => {
    const pending = pendingPanViewportRef.current;
    if (pending !== null) applyPanToDom(pending);
  });

  const fitSequenceView = useCallback(() => {
    if (layout === null) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const visibleRect = computeVisibleCanvasRect(vw, vh, {
      zenMode,
      leftNavOpen,
      inspectorOpen: inspectorOpen && selectedEntityId !== null,
      inspectorWidth: useWorkspaceStore.getState().inspectorWidth,
      flowEditorOpen: flowEditorOpen && resolvedFlowId !== null,
      drawerOpen,
      drawerHeight,
    });
    const padX = 36;
    const padY = 48;
    const availW = Math.max(240, visibleRect.availWidth - padX * 2);
    const availH = Math.max(200, visibleRect.availHeight - padY * 2);
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(1.15, Math.min(availW / layout.width, availH / layout.height)),
    );
    const roundedZoom = Math.round(zoom * 100) / 100;
    const offsetX = Math.round(visibleRect.leftInset + padX + (availW - layout.width * roundedZoom) / 2);
    const offsetY = Math.round(visibleRect.topInset + padY + Math.max(0, (availH - layout.height * roundedZoom) / 2));
    setViewport(viewportKey, { x: offsetX, y: offsetY, zoom: roundedZoom });
  }, [
    drawerHeight,
    drawerOpen,
    flowEditorOpen,
    inspectorOpen,
    layout,
    leftNavOpen,
    resolvedFlowId,
    selectedEntityId,
    setViewport,
    viewportKey,
    zenMode,
  ]);

  fitSequenceViewRef.current = fitSequenceView;

  useEffect(() => {
    if (onFitViewRef !== undefined) {
      onFitViewRef.current = fitSequenceView;
    }
  }, [onFitViewRef, fitSequenceView]);

  // 首次进入或切换 Flow 时自动居中适配
  useEffect(() => {
    if (layout !== null && viewports[viewportKey] === undefined) {
      fitSequenceView();
    }
  }, [fitSequenceView, layout, viewportKey, viewports]);

  const startLifelineConnectDrag = useCallback(
    (e: React.PointerEvent<SVGElement>, sourceEntityId: string, centerX: number) => {
      if (e.button !== 0 || resolvedFlow === undefined) return;
      e.stopPropagation();
      const worldY = (e.clientY - viewport.y) / viewport.zoom;
      svgRef.current?.setPointerCapture(e.pointerId);
      connectRef.current = {
        pointerId: e.pointerId,
        sourceEntityId,
        startX: centerX,
        startY: worldY,
        draggedOut: false,
      };
      setConnectGhost({
        sourceEntityId,
        startX: centerX,
        startY: worldY,
        curX: centerX,
        curY: worldY,
        hoverTargetEntityId: null,
        draggedOut: false,
      });
    },
    [resolvedFlow, viewport.y, viewport.zoom],
  );

  const startLifelineReorderDrag = useCallback(
    (e: React.PointerEvent<SVGElement>, entityId: string, entityName: string) => {
      if (e.button !== 0 || resolvedFlow === undefined) return;
      e.stopPropagation();
      setContextMenu(null);
      lifelineDragRef.current = {
        pointerId: e.pointerId,
        sourceEntityId: entityId,
        sourceName: entityName,
        startClientX: e.clientX,
        dragging: false,
      };
    },
    [resolvedFlow],
  );

  const startMessageReorderDrag = useCallback(
    (e: React.PointerEvent<SVGElement>, msg: SequenceMessage) => {
      if (e.button !== 0 || msg.depth !== 0 || resolvedFlow === undefined) return;
      e.stopPropagation();
      setContextMenu(null);
      svgRef.current?.setPointerCapture(e.pointerId);
      reorderRef.current = {
        pointerId: e.pointerId,
        sourceStepIndex: msg.stepIndex,
        sourceLabel: msg.label,
        startClientY: e.clientY,
        dragging: false,
      };
    },
    [resolvedFlow],
  );

  const startFrameDrag = useCallback(
    (
      e: React.PointerEvent<SVGElement>,
      frame: {
        id: string;
        x: number;
        y: number;
        width: number;
        height: number;
        contentBounds?: { minX: number; maxX: number; minY: number; maxY: number };
      },
      mode: 'move' | 'resize',
      corner?: FrameResizeCorner,
    ) => {
      if (e.button !== 0 || resolvedFlowId === null) return;
      e.stopPropagation();
      setContextMenu(null);
      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
      setSelectedFrameId(frame.id);
      const currentOffset = frameOffsetsByFlow[resolvedFlowId]?.[frame.id] ?? {
        dx: 0,
        dy: 0,
        dw: 0,
        dh: 0,
      };
      frameDragRef.current = {
        pointerId: e.pointerId,
        flowId: resolvedFlowId,
        frameId: frame.id,
        mode,
        ...(corner !== undefined ? { corner } : {}),
        startClientX: e.clientX,
        startClientY: e.clientY,
        baseX: frame.x,
        baseY: frame.y,
        baseWidth: frame.width,
        baseHeight: frame.height,
        ...(frame.contentBounds !== undefined ? { contentBounds: frame.contentBounds } : {}),
        origOffset: { ...currentOffset },
        moved: false,
      };
    },
    [frameOffsetsByFlow, resolvedFlowId],
  );

  const resetFrameOffset = useCallback(
    (frameId: string) => {
      if (resolvedFlowId === null) return;
      setFrameOffsetsByFlow((prev) => {
        const flowMap = prev[resolvedFlowId];
        if (flowMap === undefined || flowMap[frameId] === undefined) return prev;
        const nextFlowMap = { ...flowMap };
        delete nextFlowMap[frameId];
        return { ...prev, [resolvedFlowId]: nextFlowMap };
      });
    },
    [resolvedFlowId],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 && e.button !== 1) return;
      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
      setContextMenu(null);
      setSelectedFrameId(null);
      setPostDropEdit(null);
      setEditingMsg(null);
      e.currentTarget.setPointerCapture(e.pointerId);
      panRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: viewportRef.current.x,
        originY: viewportRef.current.y,
        moved: false,
      };
    },
    [],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const fDrag = frameDragRef.current;
      if (fDrag !== null && fDrag.pointerId === e.pointerId) {
        const rawDx = e.clientX - fDrag.startClientX;
        const rawDy = e.clientY - fDrag.startClientY;
        if (!fDrag.moved && Math.hypot(rawDx, rawDy) < 3) {
          return;
        }
        if (!fDrag.moved) {
          fDrag.moved = true;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }
        const worldDx = Math.round(rawDx / viewport.zoom);
        const worldDy = Math.round(rawDy / viewport.zoom);
        const MAX_PAD_EXPAND = 140;
        const cb = fDrag.contentBounds;

        let rectX = fDrag.baseX + fDrag.origOffset.dx;
        let rectY = fDrag.baseY + fDrag.origOffset.dy;
        let rectRight = rectX + Math.max(160, fDrag.baseWidth + fDrag.origOffset.dw);
        let rectBottom = rectY + Math.max(64, fDrag.baseHeight + fDrag.origOffset.dh);

        // 语义围栏约束：始终保证片段框完整包住其归属的消息步骤，并限制外扩上限，绝不脱离语义漂移到无关区域
        const minAllowedX = fDrag.baseX - MAX_PAD_EXPAND;
        const maxAllowedRight = fDrag.baseX + fDrag.baseWidth + MAX_PAD_EXPAND;
        const minAllowedY = fDrag.baseY - MAX_PAD_EXPAND;
        const maxAllowedBottom = fDrag.baseY + fDrag.baseHeight + MAX_PAD_EXPAND;

        if (fDrag.mode === 'move') {
          const curW = rectRight - rectX;
          const curH = rectBottom - rectY;
          let nextX = rectX + worldDx;
          let nextY = rectY + worldDy;
          if (cb !== undefined) {
            // 框左边界不能超过归属内容左缘，框右边界不能小于归属内容右缘
            const maxX = cb.minX;
            const minX = Math.max(minAllowedX, cb.maxX - curW);
            nextX = Math.max(minX, Math.min(maxX, nextX));
            const maxY = cb.minY;
            const minY = Math.max(minAllowedY, cb.maxY - curH);
            nextY = Math.max(minY, Math.min(maxY, nextY));
          } else {
            nextX = Math.max(minAllowedX, Math.min(maxAllowedRight - curW, nextX));
            nextY = Math.max(minAllowedY, Math.min(maxAllowedBottom - curH, nextY));
          }
          rectX = nextX;
          rectY = nextY;
          rectRight = nextX + curW;
          rectBottom = nextY + curH;
        } else {
          const minW = 160;
          const minH = 64;
          const c = fDrag.corner ?? 'se';
          if (c === 'se' || c === 'ne') {
            const minRight = Math.max(rectX + minW, cb?.maxX ?? rectX + minW);
            rectRight = Math.max(minRight, Math.min(maxAllowedRight, rectRight + worldDx));
          }
          if (c === 'sw' || c === 'nw') {
            const maxLeft = Math.min(rectRight - minW, cb?.minX ?? rectRight - minW);
            rectX = Math.max(minAllowedX, Math.min(maxLeft, rectX + worldDx));
          }
          if (c === 'se' || c === 'sw') {
            const minBottom = Math.max(rectY + minH, cb?.maxY ?? rectY + minH);
            rectBottom = Math.max(minBottom, Math.min(maxAllowedBottom, rectBottom + worldDy));
          }
          if (c === 'ne' || c === 'nw') {
            const maxTop = Math.min(rectBottom - minH, cb?.minY ?? rectBottom - minH);
            rectY = Math.max(minAllowedY, Math.min(maxTop, rectY + worldDy));
          }
        }

        const nextOffset: FrameRectOffset = {
          dx: Math.round(rectX - fDrag.baseX),
          dy: Math.round(rectY - fDrag.baseY),
          dw: Math.round(rectRight - rectX - fDrag.baseWidth),
          dh: Math.round(rectBottom - rectY - fDrag.baseHeight),
        };
        setFrameOffsetsByFlow((prev) => ({
          ...prev,
          [fDrag.flowId]: {
            ...(prev[fDrag.flowId] ?? {}),
            [fDrag.frameId]: nextOffset,
          },
        }));
        return;
      }

      const lfDrag = lifelineDragRef.current;
      if (lfDrag !== null && lfDrag.pointerId === e.pointerId) {
        if (!lfDrag.dragging && Math.abs(e.clientX - lfDrag.startClientX) > 8) {
          lfDrag.dragging = true;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }
        if (lfDrag.dragging) {
          const curX = (e.clientX - viewport.x) / viewport.zoom;
          const lifelines = layout?.lifelines ?? [];
          if (lifelines.length > 0) {
            let slotIdx = lifelines.length - 1;
            let indicatorX =
              lifelines[lifelines.length - 1]!.headerRect.x +
              lifelines[lifelines.length - 1]!.headerRect.width +
              14;
            for (let i = 0; i < lifelines.length; i += 1) {
              if (curX < lifelines[i]!.centerX) {
                slotIdx = i;
                indicatorX =
                  i === 0
                    ? lifelines[0]!.headerRect.x - 14
                    : Math.round(
                        (lifelines[i - 1]!.headerRect.x +
                          lifelines[i - 1]!.headerRect.width +
                          lifelines[i]!.headerRect.x) /
                          2,
                      );
                break;
              }
            }
            const nextLifelineGhost = {
              sourceEntityId: lfDrag.sourceEntityId,
              sourceName: lfDrag.sourceName,
              targetIndex: slotIdx,
              indicatorX,
            };
            lifelineReorderGhostRef.current = nextLifelineGhost;
            setLifelineReorderGhost(nextLifelineGhost);
          }
        }
        return;
      }

      const reord = reorderRef.current;
      if (reord !== null && reord.pointerId === e.pointerId) {
        if (!reord.dragging && Math.abs(e.clientY - reord.startClientY) > 6) {
          reord.dragging = true;
        }
        if (reord.dragging) {
          const curY = (e.clientY - viewport.y) / viewport.zoom;
          const rootMsgs = (layout?.messages ?? []).filter((m) => m.depth === 0);
          if (rootMsgs.length > 0) {
            let slotIdx = rootMsgs.length - 1;
            let indicatorY = rootMsgs[rootMsgs.length - 1]!.y + 34;
            for (let i = 0; i < rootMsgs.length; i += 1) {
              if (curY < rootMsgs[i]!.y) {
                slotIdx = i;
                indicatorY =
                  i === 0
                    ? rootMsgs[0]!.y - 34
                    : Math.round((rootMsgs[i - 1]!.y + rootMsgs[i]!.y) / 2);
                break;
              }
            }
            const targetStepIndex = rootMsgs[slotIdx]?.stepIndex ?? reord.sourceStepIndex;
            const nextReorderGhost = {
              sourceStepIndex: reord.sourceStepIndex,
              sourceLabel: reord.sourceLabel,
              targetIndex: targetStepIndex,
              indicatorY,
            };
            reorderGhostRef.current = nextReorderGhost;
            setReorderGhost(nextReorderGhost);
          }
        }
        return;
      }

      const conn = connectRef.current;
      if (conn !== null && conn.pointerId === e.pointerId) {
        const curX = (e.clientX - viewport.x) / viewport.zoom;
        const curY = (e.clientY - viewport.y) / viewport.zoom;
        if (Math.abs(curX - conn.startX) > 28) {
          conn.draggedOut = true;
        }
        let hitTarget: string | null = null;
        let bestDist = 76;
        for (const lf of layout?.lifelines ?? []) {
          const dist = Math.abs(curX - lf.centerX);
          if (dist < bestDist) {
            bestDist = dist;
            hitTarget = lf.entityId;
          }
        }
        if (hitTarget === conn.sourceEntityId && !conn.draggedOut) {
          hitTarget = null;
        }
        const nextConnectGhost = {
          sourceEntityId: conn.sourceEntityId,
          startX: conn.startX,
          startY: conn.startY,
          curX,
          curY,
          hoverTargetEntityId: hitTarget,
          draggedOut: conn.draggedOut,
        };
        connectGhostRef.current = nextConnectGhost;
        setConnectGhost(nextConnectGhost);
        return;
      }

      const pan = panRef.current;
      if (pan === null || pan.pointerId !== e.pointerId) return;
      const dx = e.clientX - pan.startX;
      const dy = e.clientY - pan.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) pan.moved = true;
      const nextViewport = {
        x: pan.originX + dx,
        y: pan.originY + dy,
        zoom: viewportRef.current.zoom,
      };
      pendingPanViewportRef.current = nextViewport;
      // 仅改 DOM transform：不触发 React 状态更新，步骤卡片列表保持零重建
      applyPanToDom(nextViewport);
    },
    [
      applyPanToDom,
      layout?.lifelines,
      layout?.messages,
      setViewport,
      viewport.x,
      viewport.y,
      viewport.zoom,
      viewportKey,
    ],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const fDrag = frameDragRef.current;
      if (fDrag !== null && fDrag.pointerId === e.pointerId) {
        frameDragRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        return;
      }

      const lfDrag = lifelineDragRef.current;
      if (lfDrag !== null && lfDrag.pointerId === e.pointerId) {
        lifelineDragRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const ghost = lifelineReorderGhostRef.current;
        lifelineReorderGhostRef.current = null;
        setLifelineReorderGhost(null);
        if (lfDrag.dragging) {
          justReorderedLifelineRef.current = true;
          window.setTimeout(() => {
            justReorderedLifelineRef.current = false;
          }, 80);
          if (ghost !== null && layout !== null && resolvedFlowId !== null) {
            const currentIds = layout.lifelines.map((l) => l.entityId);
            const fromIdx = currentIds.indexOf(lfDrag.sourceEntityId);
            if (fromIdx !== -1 && fromIdx !== ghost.targetIndex) {
              const nextOrder = [...currentIds];
              const [moved] = nextOrder.splice(fromIdx, 1);
              if (moved !== undefined) {
                nextOrder.splice(ghost.targetIndex, 0, moved);
                if (!isTransientPreview && activeView?.kind === 'flow') {
                  // 独立时序视图：仅脏标 views/*.view.yaml（严守 Model/View 物理隔离）
                  updateActiveView(
                    (prev) => ({ ...prev, lifelineOrder: nextOrder }),
                    trNow('调整时序图生命线列顺序', 'Reorder sequence lifelines'),
                  );
                } else {
                  // 瞬态预览态：纯内存态调整，0 脏盘
                  setTransientLifelineOrder((prev) => ({
                    ...prev,
                    [resolvedFlowId]: nextOrder,
                  }));
                }
              }
            }
          }
        }
        return;
      }

      const reord = reorderRef.current;
      if (reord !== null && reord.pointerId === e.pointerId) {
        reorderRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const ghost = reorderGhostRef.current;
        reorderGhostRef.current = null;
        setReorderGhost(null);
        if (reord.dragging) {
          justReorderedRef.current = true;
          window.setTimeout(() => {
            justReorderedRef.current = false;
          }, 80);
          if (
            resolvedFlow !== undefined &&
            ghost !== null &&
            ghost.targetIndex !== reord.sourceStepIndex
          ) {
            reorderFlowSteps(resolvedFlow.id, reord.sourceStepIndex, ghost.targetIndex);
          }
        }
        return;
      }

      const conn = connectRef.current;
      if (conn !== null && conn.pointerId === e.pointerId) {
        connectRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const ghost = connectGhostRef.current;
        connectGhostRef.current = null;
        setConnectGhost(null);

        if (
          resolvedFlow !== undefined &&
          ghost !== null &&
          ghost.hoverTargetEntityId !== null &&
          (ghost.hoverTargetEntityId !== conn.sourceEntityId || ghost.draggedOut)
        ) {
          // 根据起始 Y 坐标自动判断是头部插入、两步间插入还是尾部追加
          const rootMsgs = (layout?.messages ?? []).filter((m) => m.depth === 0);
          let insertAfterStepIndex: number | undefined;
          if (rootMsgs.length > 0) {
            const firstMsg = rootMsgs[0]!;
            const lastMsg = rootMsgs[rootMsgs.length - 1]!;
            if (conn.startY < firstMsg.y - 16) {
              insertAfterStepIndex = -1;
            } else if (conn.startY < lastMsg.y + 18) {
              let chosen = -1;
              for (const rm of rootMsgs) {
                if (conn.startY >= rm.y - 16) {
                  chosen = rm.stepIndex;
                }
              }
              insertAfterStepIndex = chosen;
            }
          }
          const addOpts: { insertAfterStepIndex?: number } = {};
          if (insertAfterStepIndex !== undefined) {
            addOpts.insertAfterStepIndex = insertAfterStepIndex;
          }
          const created = addSequenceMessageBetween(
            resolvedFlow.id,
            conn.sourceEntityId,
            ghost.hoverTargetEntityId,
            addOpts,
          );
          if (created !== null) {
            const latestWs = useWorkspaceStore.getState().workspace;
            const rel = latestWs.model.relations[created.relationId];
            setPostDropEdit({
              flowId: resolvedFlow.id,
              stepIndex: created.stepIndex,
              relationId: created.relationId,
              targetEntityId: ghost.hoverTargetEntityId,
              label: rel?.label ?? '',
              protocol: rel?.protocol ?? 'gRPC',
              memberId: rel?.target.memberId ?? '',
              screenX: e.clientX,
              screenY: e.clientY,
            });
          }
        }
        return;
      }

      const pan = panRef.current;
      if (pan === null || pan.pointerId !== e.pointerId) return;
      panRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const pendingPan = pendingPanViewportRef.current;
      pendingPanViewportRef.current = null;
      if (pan.moved && pendingPan !== null) {
        // 拖拽结束一次性提交（仅一次整树重渲），最终 store 值与逐帧 setViewport 完全一致
        setViewport(viewportKey, pendingPan);
      } else {
        // 未越过阈值：把 DOM 恢复为 store 中的真实值，避免 1~3px 的视觉残留
        applyPanToDom(viewportRef.current);
      }
      if (!pan.moved) {
        clearSelection();
      }
    },
    [
      activeView?.kind,
      addSequenceMessageBetween,
      applyPanToDom,
      clearSelection,
      isTransientPreview,
      layout,
      reorderFlowSteps,
      resolvedFlow,
      resolvedFlowId,
      setViewport,
      updateActiveView,
      viewportKey,
    ],
  );

  const handlePointerCancel = useCallback(() => {
    panRef.current = null;
    pendingPanViewportRef.current = null;
    // 取消平移时把 DOM transform 回滚到 store 中的真实 viewport（与 React 渲染值一致）
    applyPanToDom(viewportRef.current);
    connectRef.current = null;
    connectGhostRef.current = null;
    setConnectGhost(null);
    reorderRef.current = null;
    reorderGhostRef.current = null;
    setReorderGhost(null);
    lifelineDragRef.current = null;
    lifelineReorderGhostRef.current = null;
    setLifelineReorderGhost(null);
    frameDragRef.current = null;
  }, [applyPanToDom]);

  // 原生 non-passive wheel 监听，消除 Chromium/WebView2 passive listener 控制台警告
  const seqWheelStateRef = useRef({
    zoomSensitivity: appPreferences.zoomSensitivity,
    viewport,
    viewportKey,
  });
  seqWheelStateRef.current = {
    zoomSensitivity: appPreferences.zoomSensitivity,
    viewport,
    viewportKey,
  };

  useEffect(() => {
    const svgEl = svgRef.current;
    if (svgEl === null) return;
    const onNativeWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const { zoomSensitivity, viewport: vp, viewportKey: vpKey } = seqWheelStateRef.current;
      const next = computeWheelViewportUpdate(vp, e, {
        stepFactor: getZoomFactorForSensitivity(zoomSensitivity),
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM,
      });
      if (next === null) return;
      setPostDropEdit(null);
      setEditingMsg(null);
      setViewport(vpKey, next);
    };
    svgEl.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      svgEl.removeEventListener('wheel', onNativeWheel);
    };
  }, [setViewport]);

  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const canvasBg = isSketch
    ? isDark
      ? '#15161B'
      : '#FBF8F1'
    : isDark
      ? '#0B0F17'
      : '#F8FAFC';
  const dotColor = isSketch
    ? isDark
      ? '#2E313D'
      : '#D8CFC0'
    : isDark
      ? '#1E293B'
      : '#CBD5E1';
  const cardBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#111827'
      : '#FFFFFF';
  const cardBorder = isSketch
    ? isDark
      ? '#64748B'
      : '#475569'
    : isDark
      ? '#1F2937'
      : '#CBD5E1';
  const textPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const textSecondary = isDark ? '#94A3B8' : '#475569';
  const lifelineStroke = isDark ? '#334155' : '#94A3B8';

  const scaledGrid = 20 * viewport.zoom;
  const patternOffsetX = ((viewport.x % scaledGrid) + scaledGrid) % scaledGrid;
  const patternOffsetY = ((viewport.y % scaledGrid) + scaledGrid) % scaledGrid;

  const handleSaveAsSequenceView = (): void => {
    if (resolvedFlow === undefined) return;
    const newViewId = createView({
      name: tr(`${resolvedFlow.name} · 时序图`, `${resolvedFlow.name} · Sequence`),
      kind: 'flow',
      defaultFlowId: resolvedFlow.id,
    });
    const customOrder = transientLifelineOrder[resolvedFlow.id];
    if (newViewId !== '' && customOrder !== undefined && customOrder.length > 0) {
      updateActiveView(
        (prev) => ({ ...prev, lifelineOrder: [...customOrder] }),
        tr('保存时序生命线列顺序', 'Save sequence lifeline order'),
      );
    }
    setSequencePreviewMode(false);
    setActiveFlow(resolvedFlow.id);
  };

  // 响应顶栏正中央「+ 消息」与「存为视图」按钮的瞬态触发信号
  const lastQuickStepNonceRef = useRef(sequenceQuickStepNonce);
  useEffect(() => {
    if (sequenceQuickStepNonce === lastQuickStepNonceRef.current) return;
    lastQuickStepNonceRef.current = sequenceQuickStepNonce;
    if (layout !== null && layout.lifelines.length > 0) {
      const firstId = layout.lifelines[0]!.entityId;
      const secondId = layout.lifelines[1]?.entityId ?? firstId;
      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
      setQuickStepDraft({
        fromEntityId: firstId,
        toEntityId: secondId,
        label: '',
        parallelWithPrevious: false,
      });
    }
  }, [layout, sequenceQuickStepNonce, setParticipantPickerOpen]);

  const lastSaveViewNonceRef = useRef(sequenceSaveViewNonce);
  const saveAsSequenceViewRef = useRef(handleSaveAsSequenceView);
  saveAsSequenceViewRef.current = handleSaveAsSequenceView;
  useEffect(() => {
    if (sequenceSaveViewNonce === lastSaveViewNonceRef.current) return;
    lastSaveViewNonceRef.current = sequenceSaveViewNonce;
    saveAsSequenceViewRef.current();
  }, [sequenceSaveViewNonce]);

  useEffect(() => {
    return () => {
      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
    };
  }, [setParticipantPickerOpen]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <svg
        ref={svgRef}
        data-testid="sequence-canvas"
        data-style-mode={styleMode}
        className="h-full w-full select-none touch-none"
        style={{
          backgroundColor: canvasBg,
          cursor:
            connectGhost !== null
              ? 'crosshair'
              : reorderGhost !== null
                ? 'ns-resize'
                : lifelineReorderGhost !== null
                  ? 'ew-resize'
                  : 'grab',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={(e) => {
          e.preventDefault();
          setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
          setContextMenu({ kind: 'canvas', x: e.clientX, y: e.clientY });
        }}
      >
        <defs>
          <pattern
            ref={gridPatternRef}
            id="seq-dot-grid"
            width={scaledGrid}
            height={scaledGrid}
            x={patternOffsetX}
            y={patternOffsetY}
            patternUnits="userSpaceOnUse"
          >
            <circle cx={1} cy={1} r={1} fill={dotColor} />
          </pattern>
          <filter id="seq-sketch-stroke" x="-8%" y="-8%" width="116%" height="116%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.032"
              numOctaves="3"
              seed="7"
              result="noise"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="3.2"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
          <pattern
            id="seq-sketch-hatch"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(42)"
          >
            <line x1="0" y1="0" x2="0" y2="7" stroke="#64748B" strokeWidth="1.2" strokeOpacity="0.4" />
          </pattern>
        </defs>

        {appPreferences.showGrid && (
          <rect x={0} y={0} width="100%" height="100%" fill="url(#seq-dot-grid)" />
        )}

        {layout !== null && layout.lifelines.length > 0 && (
          <g
            ref={viewportRootRef}
            transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}
          >
            {/* 顶部链路标题与触发入口摘要 */}
            <g transform="translate(72, 16)">
              <text
                x={0}
                y={12}
                fill={textPrimary}
                fontSize={14}
                fontWeight={700}
                className="font-sans"
              >
                {layout.flowName}
              </text>
              {(layout.trigger !== undefined || layout.criticality !== undefined) && (
                <text
                  x={0}
                  y={28}
                  fill={textSecondary}
                  fontSize={10.5}
                  className="font-mono"
                >
                  {[
                    layout.criticality,
                    layout.category,
                    layout.trigger !== undefined ? `Trigger: ${layout.trigger}` : undefined,
                  ]
                    .filter((x) => x !== undefined && x !== '')
                    .join(' · ')}
                </text>
              )}
            </g>

            {/* 0. 顶部跨城泳道横条与极轻纵向域分区底带（默认不展示，可在画布右键菜单中按需切换，零写盘） */}
            {showDomainLanes && layout.domainLanes.length > 0 && (
              <g data-layer="sequence-domain-lanes" pointerEvents="none">
                {layout.domainLanes.map((lane) => {
                  const palettes = isDark
                    ? [
                        {
                          accent: '#A78BFA',
                          headerFill: 'rgba(139, 92, 246, 0.14)',
                          bandFill: 'rgba(139, 92, 246, 0.04)',
                          stroke: 'rgba(167, 139, 250, 0.34)',
                          text: '#DDD6FE',
                        },
                        {
                          accent: '#38BDF8',
                          headerFill: 'rgba(56, 189, 248, 0.13)',
                          bandFill: 'rgba(56, 189, 248, 0.038)',
                          stroke: 'rgba(56, 189, 248, 0.34)',
                          text: '#BAE6FD',
                        },
                        {
                          accent: '#34D399',
                          headerFill: 'rgba(16, 185, 129, 0.13)',
                          bandFill: 'rgba(16, 185, 129, 0.038)',
                          stroke: 'rgba(52, 211, 153, 0.34)',
                          text: '#A7F3D0',
                        },
                        {
                          accent: '#FBBF24',
                          headerFill: 'rgba(245, 158, 11, 0.13)',
                          bandFill: 'rgba(245, 158, 11, 0.038)',
                          stroke: 'rgba(251, 191, 36, 0.34)',
                          text: '#FDE68A',
                        },
                      ]
                    : [
                        {
                          accent: '#7C3AED',
                          headerFill: 'rgba(124, 58, 237, 0.09)',
                          bandFill: 'rgba(124, 58, 237, 0.03)',
                          stroke: 'rgba(124, 58, 237, 0.25)',
                          text: '#5B21B6',
                        },
                        {
                          accent: '#0284C7',
                          headerFill: 'rgba(2, 132, 199, 0.09)',
                          bandFill: 'rgba(2, 132, 199, 0.03)',
                          stroke: 'rgba(2, 132, 199, 0.25)',
                          text: '#075985',
                        },
                        {
                          accent: '#059669',
                          headerFill: 'rgba(5, 150, 105, 0.09)',
                          bandFill: 'rgba(5, 150, 105, 0.03)',
                          stroke: 'rgba(5, 150, 105, 0.25)',
                          text: '#065F46',
                        },
                        {
                          accent: '#D97706',
                          headerFill: 'rgba(217, 119, 6, 0.09)',
                          bandFill: 'rgba(217, 119, 6, 0.03)',
                          stroke: 'rgba(217, 119, 6, 0.25)',
                          text: '#92400E',
                        },
                      ];
                  const sharedPalette = isDark
                    ? {
                        accent: '#94A3B8',
                        headerFill: 'rgba(51, 65, 85, 0.35)',
                        bandFill: 'rgba(148, 163, 184, 0.022)',
                        stroke: 'rgba(148, 163, 184, 0.24)',
                        text: '#94A3B8',
                      }
                    : {
                        accent: '#64748B',
                        headerFill: 'rgba(226, 232, 240, 0.65)',
                        bandFill: 'rgba(148, 163, 184, 0.04)',
                        stroke: 'rgba(148, 163, 184, 0.35)',
                        text: '#475569',
                      };
                  const style = lane.isShared
                    ? sharedPalette
                    : palettes[Math.abs(lane.colorIndex) % palettes.length]!;
                  const labelText =
                    lane.domainName.length > 24
                      ? `${lane.domainName.slice(0, 23)}…`
                      : lane.domainName;

                  return (
                    <g key={lane.key} data-sequence-domain-lane={lane.key}>
                      {/* 纵向极轻域底色带 + 虚线侧界 */}
                      <rect
                        x={lane.x}
                        y={lane.bandY}
                        width={lane.width}
                        height={lane.bandHeight}
                        rx={12}
                        fill={style.bandFill}
                        stroke={style.stroke}
                        strokeWidth={1}
                        strokeDasharray="5 4"
                      />
                      {/* 顶部域横条头 */}
                      <rect
                        x={lane.x}
                        y={lane.y}
                        width={lane.width}
                        height={lane.height}
                        rx={10}
                        fill={style.headerFill}
                        stroke={style.stroke}
                        strokeWidth={1}
                      />
                      {/* 顶部色点 + 域名标签 */}
                      <circle
                        cx={lane.x + 14}
                        cy={lane.y + lane.height / 2}
                        r={3}
                        fill={style.accent}
                      />
                      <text
                        x={lane.x + 24}
                        y={lane.y + lane.height / 2 + 3.5}
                        fill={style.text}
                        fontSize={10.5}
                        fontWeight={600}
                        letterSpacing="0.03em"
                        className="font-sans select-none"
                      >
                        {labelText}
                      </text>
                    </g>
                  );
                })}
              </g>
            )}

            {/* 1. 控制流片段框（PAR / LOOP / ALT / FALLBACK / REF，支持拖拽标题栏平移、四角缩放与双击还原） */}
            <g data-layer="sequence-frames">
              {layout.frames.map((frame) => {
                const st = getFrameStyle(frame.kind, isDark);
                const dimmed =
                  activeFlowStepOrder !== null && !frame.orders.includes(activeFlowStepOrder);
                const offset =
                  resolvedFlowId !== null ? frameOffsetsByFlow[resolvedFlowId]?.[frame.id] : undefined;
                const fx = frame.x + (offset?.dx ?? 0);
                const fy = frame.y + (offset?.dy ?? 0);
                const fw = Math.max(160, frame.width + (offset?.dw ?? 0));
                const fh = Math.max(64, frame.height + (offset?.dh ?? 0));
                const badgeW = Math.max(46, frame.badge.length * 8 + 14);
                const isActiveFrame = selectedFrameId === frame.id || hoveredFrameId === frame.id;
                const hasManualOffset =
                  offset !== undefined &&
                  (offset.dx !== 0 || offset.dy !== 0 || offset.dw !== 0 || offset.dh !== 0);
                const corners: Array<{
                  id: FrameResizeCorner;
                  cx: number;
                  cy: number;
                  cursor: string;
                }> = [
                  { id: 'nw', cx: fx, cy: fy, cursor: 'nwse-resize' },
                  { id: 'ne', cx: fx + fw, cy: fy, cursor: 'nesw-resize' },
                  { id: 'sw', cx: fx, cy: fy + fh, cursor: 'nesw-resize' },
                  { id: 'se', cx: fx + fw, cy: fy + fh, cursor: 'nwse-resize' },
                ];
                return (
                  <g
                    key={frame.id}
                    data-sequence-frame={frame.id}
                    opacity={dimmed ? 0.2 : 1}
                    onPointerEnter={() => setHoveredFrameId(frame.id)}
                    onPointerLeave={() =>
                      setHoveredFrameId((prev) => (prev === frame.id ? null : prev))
                    }
                  >
                    <rect
                      x={fx}
                      y={fy}
                      width={fw}
                      height={fh}
                      rx={isSketch ? 12 : 8}
                      fill={st.fill}
                      stroke={st.stroke}
                      strokeWidth={isActiveFrame ? 1.8 : isSketch ? 1.6 : 1.2}
                      strokeDasharray={frame.kind === 'par' ? '6 4' : undefined}
                      filter={isSketch ? 'url(#seq-sketch-stroke)' : undefined}
                      onPointerDown={(e) => startFrameDrag(e, frame, 'move')}
                      style={{ cursor: 'grab' }}
                    />
                    {/* 顶部可拖拽标题条（在语义归属范围内微调边距；双击还原自动位置与尺寸） */}
                    <g
                      data-testid={`seq-frame-drag-${frame.id}`}
                      style={{ cursor: 'grab' }}
                      onPointerDown={(e) => startFrameDrag(e, frame, 'move')}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        resetFrameOffset(frame.id);
                      }}
                    >
                      <title>
                        {hasManualOffset
                          ? tr(
                              '在所属步骤范围内微调框体 · 拖四角调整边距 · 双击还原自动布局',
                              'Fine-tune frame within its steps · Drag corners to resize · Double-click to reset',
                            )
                          : tr(
                              '在所属步骤范围内微调框体 · 拖四角调整边距（锁定不脱离步骤）',
                              'Fine-tune frame within its steps · Drag corners to resize (locked to steps)',
                            )}
                      </title>
                      <rect
                        x={fx}
                        y={fy}
                        width={fw}
                        height={22}
                        rx={4}
                        fill="transparent"
                      />
                      <rect
                        x={fx}
                        y={fy}
                        width={badgeW}
                        height={18}
                        rx={4}
                        fill={st.badgeBg}
                      />
                      <text
                        x={fx + badgeW / 2}
                        y={fy + 12.5}
                        textAnchor="middle"
                        fill={st.badgeText}
                        fontSize={9.5}
                        fontWeight={700}
                        className="font-mono select-none"
                      >
                        {frame.badge}
                      </text>
                      <text
                        x={fx + badgeW + 8}
                        y={fy + 12.5}
                        fill={st.badgeText}
                        fontSize={10}
                        className="font-mono select-none"
                      >
                        {frame.label}
                      </text>
                      {hasManualOffset && isActiveFrame && (
                        <text
                          x={fx + fw - 8}
                          y={fy + 12.5}
                          textAnchor="end"
                          fill={st.badgeText}
                          fontSize={9}
                          opacity={0.75}
                          className="font-mono select-none"
                        >
                          {tr('双击还原', 'Dbl-click reset')}
                        </text>
                      )}
                    </g>

                    {/* 四角缩放手柄（悬停或选中片段框时显露） */}
                    {isActiveFrame &&
                      corners.map((corner) => (
                        <rect
                          key={corner.id}
                          data-testid={`seq-frame-resize-${frame.id}-${corner.id}`}
                          x={corner.cx - 4.5}
                          y={corner.cy - 4.5}
                          width={9}
                          height={9}
                          rx={2}
                          fill={isDark ? '#0F172A' : '#FFFFFF'}
                          stroke={st.stroke}
                          strokeWidth={1.6}
                          style={{ cursor: corner.cursor }}
                          onPointerDown={(e) => startFrameDrag(e, frame, 'resize', corner.id)}
                        />
                      ))}
                  </g>
                );
              })}
            </g>

            {/* 2. 生命线竖直虚线、可拖拽直连热区、顶部实体卡与底部收口 */}
            <g data-layer="sequence-lifelines">
              {layout.lifelines.map((lf, lfIdx) => {
                const accent = ENTITY_ACCENT_COLORS[lf.entityKind];
                const selected = selectedEntityId === lf.entityId;
                const isConnectTarget = connectGhost?.hoverTargetEntityId === lf.entityId;
                const isHoveredLine = hoveredLifeline?.entityId === lf.entityId;
                const slidingPortY = isHoveredLine
                  ? hoveredLifeline.worldY
                  : lf.lineStartY + 20;
                const isDraggingThisLifeline =
                  lifelineReorderGhost?.sourceEntityId === lf.entityId;
                return (
                  <g
                    key={lf.entityId}
                    data-sequence-lifeline={lf.entityId}
                    opacity={isDraggingThisLifeline ? 0.45 : 1}
                    onPointerLeave={() =>
                      setHoveredLifeline((prev) =>
                        prev?.entityId === lf.entityId ? null : prev,
                      )
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
                      setContextMenu({
                        kind: 'lifeline',
                        x: e.clientX,
                        y: e.clientY,
                        entityId: lf.entityId,
                        entityName: lf.name,
                      });
                    }}
                  >
                    {isConnectTarget && (
                      <rect
                        x={lf.centerX - 18}
                        y={lf.lineStartY}
                        width={36}
                        height={lf.lineEndY - lf.lineStartY}
                        rx={12}
                        fill={isDark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(2, 132, 199, 0.1)'}
                      />
                    )}

                    {isSketch ? (
                      <path
                        d={buildSketchSegmentPath(
                          lf.centerX,
                          lf.lineStartY,
                          lf.centerX,
                          lf.lineEndY,
                          lfIdx + 1,
                        )}
                        fill="none"
                        stroke={isConnectTarget ? '#38BDF8' : lifelineStroke}
                        strokeWidth={isConnectTarget ? 2.2 : 1.5}
                        strokeDasharray="7 5"
                        strokeLinecap="round"
                      />
                    ) : (
                      <line
                        x1={lf.centerX}
                        y1={lf.lineStartY}
                        x2={lf.centerX}
                        y2={lf.lineEndY}
                        stroke={isConnectTarget ? '#38BDF8' : lifelineStroke}
                        strokeWidth={isConnectTarget ? 2.2 : 1.3}
                        strokeDasharray="6 5"
                      />
                    )}

                    {/* 沿生命线全长的透明拖拽画线热区（小蓝点实时跟随鼠标纵坐标滑动，指哪拖哪） */}
                    <rect
                      data-sequence-lifeline-drag={lf.entityId}
                      x={lf.centerX - 14}
                      y={lf.lineStartY}
                      width={28}
                      height={Math.max(20, lf.lineEndY - lf.lineStartY)}
                      fill="transparent"
                      style={{ cursor: 'crosshair' }}
                      onPointerMove={(e) => {
                        if (connectRef.current !== null || reorderRef.current !== null) return;
                        const rawY = (e.clientY - viewport.y) / viewport.zoom;
                        const clampedY = Math.max(
                          lf.lineStartY + 12,
                          Math.min(lf.lineEndY - 12, Math.round(rawY)),
                        );
                        setHoveredLifeline((prev) =>
                          prev !== null &&
                          prev.entityId === lf.entityId &&
                          Math.abs(prev.worldY - clampedY) < 2
                            ? prev
                            : { entityId: lf.entityId, worldY: clampedY },
                        );
                      }}
                      onPointerDown={(e) => startLifelineConnectDrag(e, lf.entityId, lf.centerX)}
                    >
                      <title>
                        {tr(
                          `从「${lf.name}」任意位置按住拖拽至目标生命线（或回拖自身）绘制调用消息`,
                          `Drag from "${lf.name}" to a target lifeline (or back to itself) to add a call message`,
                        )}
                      </title>
                    </rect>

                    {/* 跟随鼠标沿生命线滑行的蓝色拖线锚点 */}
                    {(isHoveredLine || isConnectTarget) && (
                      <circle
                        data-testid={`seq-sliding-port-${lf.entityId}`}
                        cx={lf.centerX}
                        cy={slidingPortY}
                        r={5.5}
                        fill="#38BDF8"
                        stroke={canvasBg}
                        strokeWidth={2}
                        style={{ cursor: 'crosshair' }}
                        onPointerDown={(e) => startLifelineConnectDrag(e, lf.entityId, lf.centerX)}
                      />
                    )}

                    {/* 生命线顶部实体卡（单击仅选中，双击打开右侧检查器，左右拖拽重排列顺序） */}
                    <g
                      data-sequence-lifeline-header={lf.entityId}
                      style={{ cursor: 'grab' }}
                      onPointerDown={(e) => startLifelineReorderDrag(e, lf.entityId, lf.name)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (justReorderedLifelineRef.current) return;
                        selectEntity(lf.entityId);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        selectEntity(lf.entityId, { openInspector: true });
                      }}
                    >
                      <title>
                        {tr(
                          `单击选中「${lf.name}」；双击打开右侧详情；左右拖拽可调整生命线列顺序`,
                          `Click to select "${lf.name}"; double-click to inspect; drag horizontally to reorder`,
                        )}
                      </title>
                      {isSketch && (
                        <rect
                          x={lf.headerRect.x + 4}
                          y={lf.headerRect.y + 4}
                          width={lf.headerRect.width}
                          height={lf.headerRect.height}
                          rx={11}
                          fill="url(#seq-sketch-hatch)"
                          filter="url(#seq-sketch-stroke)"
                        />
                      )}
                      <rect
                        x={lf.headerRect.x}
                        y={lf.headerRect.y}
                        width={lf.headerRect.width}
                        height={lf.headerRect.height}
                        rx={isSketch ? 11 : 8}
                        fill={cardBg}
                        stroke={selected ? '#38BDF8' : cardBorder}
                        strokeWidth={selected ? 2 : isSketch ? 1.7 : 1.1}
                        filter={isSketch ? 'url(#seq-sketch-stroke)' : undefined}
                      />
                      <rect
                        x={lf.headerRect.x}
                        y={lf.headerRect.y}
                        width={isSketch ? 6 : 3}
                        height={lf.headerRect.height}
                        rx={2}
                        fill={accent}
                      />
                      <text
                        x={lf.headerRect.x + 14}
                        y={isCompactSeq ? lf.headerRect.y + 25 : lf.headerRect.y + 23}
                        fill={textPrimary}
                        fontSize={12.5}
                        fontWeight={600}
                        className="font-sans"
                      >
                        {lf.name.length > (isCompactSeq ? 16 : lf.domainName !== undefined ? 13 : 18)
                          ? `${lf.name.slice(0, isCompactSeq ? 15 : lf.domainName !== undefined ? 12 : 17)}…`
                          : lf.name}
                      </text>
                      {!isCompactSeq && lf.domainName !== undefined && (() => {
                        const shortDom =
                          lf.domainName.length > 8
                            ? `${lf.domainName.slice(0, 7)}…`
                            : lf.domainName;
                        const pillW = Math.min(64, Math.max(30, estimateLabelWidth(shortDom, 8.5) + 10));
                        const pillX = lf.headerRect.x + lf.headerRect.width - pillW - 8;
                        return (
                          <g pointerEvents="none">
                            <rect
                              x={pillX}
                              y={lf.headerRect.y + 10}
                              width={pillW}
                              height={15}
                              rx={4}
                              fill={isDark ? 'rgba(139, 92, 246, 0.18)' : 'rgba(124, 58, 237, 0.10)'}
                              stroke={isDark ? 'rgba(167, 139, 250, 0.35)' : 'rgba(124, 58, 237, 0.25)'}
                              strokeWidth={0.75}
                            />
                            <text
                              x={pillX + pillW / 2}
                              y={lf.headerRect.y + 20.5}
                              textAnchor="middle"
                              fill={isDark ? '#C4B5FD' : '#6D28D9'}
                              fontSize={8.5}
                              fontWeight={600}
                              className="font-mono"
                            >
                              {shortDom}
                            </text>
                          </g>
                        );
                      })()}
                      {!isCompactSeq && (
                        <text
                          x={lf.headerRect.x + 14}
                          y={lf.headerRect.y + 41}
                          fill={textSecondary}
                          fontSize={9.5}
                          className="font-mono"
                        >
                          {lf.techSummary.length > 22
                            ? `${lf.techSummary.slice(0, 21)}…`
                            : lf.techSummary}
                        </text>
                      )}
                      {isDetailSeq && (
                        <text
                          x={lf.headerRect.x + 14}
                          y={lf.headerRect.y + 56}
                          fill={textSecondary}
                          fontSize={8.5}
                          opacity={0.75}
                          className="font-mono"
                        >
                          {`${lf.entityKind.toUpperCase()} · ${lf.entityId}`.length > 26
                            ? `${`${lf.entityKind.toUpperCase()} · ${lf.entityId}`.slice(0, 25)}…`
                            : `${lf.entityKind.toUpperCase()} · ${lf.entityId}`}
                        </text>
                      )}
                    </g>

                    {/* 生命线底部简洁锚框 */}
                    <rect
                      x={lf.footerRect.x}
                      y={lf.footerRect.y}
                      width={lf.footerRect.width}
                      height={lf.footerRect.height}
                      rx={isSketch ? 10 : 6}
                      fill={cardBg}
                      stroke={cardBorder}
                      strokeWidth={1}
                      opacity={0.85}
                      filter={isSketch ? 'url(#seq-sketch-stroke)' : undefined}
                    />
                    <text
                      x={lf.centerX}
                      y={lf.footerRect.y + 21}
                      textAnchor="middle"
                      fill={textSecondary}
                      fontSize={11}
                      fontWeight={500}
                    >
                      {(() => {
                        const footerText =
                          lf.hasNameCollision === true && lf.domainName !== undefined
                            ? `${lf.domainName}/${lf.name}`
                            : lf.name;
                        return footerText.length > 18 ? `${footerText.slice(0, 17)}…` : footerText;
                      })()}
                    </text>
                  </g>
                );
              })}

              {/* 激活条 */}
              {layout.activations.map((act) => (
                <rect
                  key={act.id}
                  x={act.x}
                  y={act.y}
                  width={act.width}
                  height={act.height}
                  rx={3}
                  fill={isDark ? '#1E293B' : '#E2E8F0'}
                  stroke={isDark ? '#38BDF8' : '#0284C7'}
                  strokeWidth={1}
                />
              ))}
            </g>

            {/* 3. 消息箭头、步骤号、调用点与备注 */}
            <g data-layer="sequence-messages">
              {layout.messages.map((msg, idx) => {
                const isActive =
                  activeFlowStepOrder === null || activeFlowStepOrder === msg.order;
                const color = getMessageColor(msg.relationKind, msg.branch, isDark);
                const dir = msg.toX >= msg.fromX ? 1 : -1;
                const x1 = msg.fromX + (msg.isSelfCall ? 5 : dir * 5);
                const x2 = msg.toX - (msg.isSelfCall ? -5 : dir * 6);
                const midX = msg.isSelfCall ? msg.fromX + 58 : (x1 + x2) / 2;

                const mainText = isCompactSeq
                  ? msg.label
                  : [
                      msg.memberName !== undefined ? `${msg.label} · ${msg.memberName}` : msg.label,
                      `[${msg.protocol}]`,
                    ].join(' ');
                const relDesc = isDetailSeq
                  ? effectiveModel.relations[msg.relationId]?.description
                  : undefined;
                const subParts = isCompactSeq
                  ? []
                  : [
                      isDetailSeq && msg.condition !== undefined ? `if ${msg.condition}` : undefined,
                      msg.payloadSummary,
                      msg.timeoutMs !== undefined ? `${msg.timeoutMs}ms` : undefined,
                      relDesc,
                      msg.note,
                    ].filter((p) => p !== undefined && p !== '');
                const subText = subParts.join(' · ');

                // 统一计算「序号胶囊 + 主文案 + 可选子时序展开/钻取芯片」整体宽度，永不重叠
                const isWideOrder = msg.displayOrder.length > 2;
                const badgeW = isWideOrder ? Math.max(24, msg.displayOrder.length * 6.5 + 8) : 17;
                const badgeGap = 6;
                const mainTextW = estimateLabelWidth(mainText, 11.5);
                const hasSubFlow = msg.subFlowId !== undefined;
                const subChipText = msg.isExpandedSubFlow
                  ? tr('⊖ 收起', '⊖ Collapse')
                  : tr(`⊕ 子时序(${msg.subFlowStepCount ?? 0})`, `⊕ Sub-flow(${msg.subFlowStepCount ?? 0})`);
                const subChipW = hasSubFlow ? estimateLabelWidth(subChipText, 9.5) + 14 : 0;
                const drillBtnW = hasSubFlow ? 20 : 0;
                const extraSubW = hasSubFlow ? 8 + subChipW + 4 + drillBtnW : 0;

                const pillContentW = badgeW + badgeGap + mainTextW + extraSubW;
                const pillStartX = msg.isSelfCall
                  ? msg.fromX + 16
                  : Math.round(midX - pillContentW / 2);
                const badgeCx = pillStartX + badgeW / 2;
                const mainTextX = pillStartX + badgeW + badgeGap;
                const subChipX = mainTextX + mainTextW + 8;
                const drillBtnX = subChipX + subChipW + 4;
                const subTextW = subText !== '' ? estimateLabelWidth(subText, 10) : 0;

                return (
                  <g
                    key={`seq-msg-${idx}-${msg.relationId}`}
                    data-sequence-step={msg.order}
                    opacity={
                      reorderGhost?.sourceStepIndex === msg.stepIndex && msg.depth === 0
                        ? 0.35
                        : isActive
                          ? 1
                          : 0.2
                    }
                    style={{
                      cursor: msg.depth === 0 ? 'grab' : 'pointer',
                      transition: 'opacity 140ms ease',
                    }}
                    onPointerDown={(e) => {
                      if (msg.depth === 0) {
                        startMessageReorderDrag(e, msg);
                      } else {
                        e.stopPropagation();
                      }
                    }}
                    onContextMenu={(e) => {
                      if (msg.depth !== 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
                      setContextMenu({
                        kind: 'message',
                        x: e.clientX,
                        y: e.clientY,
                        stepIndex: msg.stepIndex,
                        order: msg.order,
                        relationId: msg.relationId,
                        label: workspace.model.relations[msg.relationId]?.label ?? msg.label,
                        fromEntityId: msg.fromEntityId,
                        toEntityId: msg.toEntityId,
                        midX,
                        msgY: msg.y,
                        isSelfCall: msg.isSelfCall,
                      });
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (justReorderedRef.current) return;
                      setActiveFlowStepOrder(
                        activeFlowStepOrder === msg.order ? null : msg.order,
                      );
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      const rel = workspace.model.relations[msg.relationId];
                      setEditingMsg({
                        relationId: msg.relationId,
                        value: rel?.label ?? msg.label,
                        screenX: viewport.x + (msg.isSelfCall ? msg.fromX + 90 : midX) * viewport.zoom,
                        screenY: viewport.y + (msg.y - 16) * viewport.zoom,
                      });
                    }}
                  >
                    {/* 整条消息行连续透明命中区：保证点击/右键/垂直拖拽排序不漏击空隙 */}
                    <rect
                      x={msg.isSelfCall ? msg.fromX + 4 : Math.min(x1, x2)}
                      y={msg.y - 26}
                      width={msg.isSelfCall ? Math.max(120, pillContentW + 24) : Math.max(80, Math.abs(x2 - x1))}
                      height={msg.isSelfCall ? 56 : 44}
                      fill="transparent"
                    />
                    {msg.isSelfCall ? (
                      <>
                        <path
                          d={`M ${msg.fromX + 5} ${msg.y} H ${msg.fromX + 76} V ${msg.y + 26} H ${msg.fromX + 8}`}
                          fill="none"
                          stroke={color}
                          strokeWidth={isSketch ? 2.1 : 1.7}
                          strokeDasharray={msg.isAsync ? '6 4' : undefined}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path
                          d={`M ${msg.fromX + 6} ${msg.y + 26} L ${msg.fromX + 14} ${msg.y + 21} L ${msg.fromX + 14} ${msg.y + 31} Z`}
                          fill={color}
                        />
                      </>
                    ) : (
                      <>
                        {isSketch ? (
                          <path
                            d={buildSketchSegmentPath(x1, msg.y, x2, msg.y, idx + 11)}
                            fill="none"
                            stroke={color}
                            strokeWidth={2.0}
                            strokeDasharray={msg.isAsync ? '7 5' : undefined}
                            strokeLinecap="round"
                          />
                        ) : (
                          <line
                            x1={x1}
                            y1={msg.y}
                            x2={x2}
                            y2={msg.y}
                            stroke={color}
                            strokeWidth={1.7}
                            strokeDasharray={msg.isAsync ? '6 4' : undefined}
                          />
                        )}
                        <path
                          d={`M ${x2} ${msg.y} L ${x2 - dir * 9} ${msg.y - 4.5} L ${x2 - dir * 9} ${msg.y + 4.5} Z`}
                          fill={color}
                        />
                      </>
                    )}

                    {/* 统一背景胶囊：彻底隔断跨越的竖直生命线，并保证序号圆标与文案永不重叠 */}
                    <rect
                      x={pillStartX - 6}
                      y={msg.y - 25}
                      width={pillContentW + 12}
                      height={20}
                      rx={6}
                      fill={canvasBg}
                      fillOpacity={0.92}
                    />

                    {/* 步骤序号圆标 / 嵌套序号胶囊 */}
                    <rect
                      x={pillStartX}
                      y={msg.y - 23.5}
                      width={badgeW}
                      height={17}
                      rx={8.5}
                      fill={color}
                    />
                    <text
                      x={badgeCx}
                      y={msg.y - 11.5}
                      textAnchor="middle"
                      fill="#0B0F17"
                      fontSize={isWideOrder ? 8.5 : 9.5}
                      fontWeight={700}
                      className="font-mono"
                    >
                      {msg.displayOrder}
                    </text>

                    {/* 主调用文案 */}
                    <text
                      x={mainTextX}
                      y={msg.y - 11}
                      textAnchor="start"
                      fill={textPrimary}
                      fontSize={11.5}
                      fontWeight={600}
                    >
                      {mainText}
                    </text>

                    {/* 组合式子时序内联展开 / 独立钻取芯片（纯瞬态，0 脏盘） */}
                    {hasSubFlow && msg.subFlowId !== undefined && (
                      <g>
                        <g
                          data-testid={`seq-toggle-subflow-${msg.expandKey}`}
                          style={{ cursor: 'pointer' }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSubFlowExpand(msg.expandKey);
                          }}
                        >
                          <rect
                            x={subChipX}
                            y={msg.y - 23}
                            width={subChipW}
                            height={16}
                            rx={8}
                            fill={
                              msg.isExpandedSubFlow
                                ? isDark
                                  ? 'rgba(20, 184, 166, 0.28)'
                                  : 'rgba(13, 148, 136, 0.18)'
                                : isDark
                                  ? 'rgba(56, 189, 248, 0.2)'
                                  : 'rgba(2, 132, 199, 0.14)'
                            }
                            stroke={
                              msg.isExpandedSubFlow
                                ? isDark
                                  ? '#2DD4BF'
                                  : '#0D9488'
                                : isDark
                                  ? '#38BDF8'
                                  : '#0284C7'
                            }
                            strokeWidth={0.9}
                          />
                          <text
                            x={subChipX + subChipW / 2}
                            y={msg.y - 12}
                            textAnchor="middle"
                            fill={
                              msg.isExpandedSubFlow
                                ? isDark
                                  ? '#99F6E4'
                                  : '#0F766E'
                                : isDark
                                  ? '#7DD3FC'
                                  : '#0369A1'
                            }
                            fontSize={9}
                            fontWeight={600}
                            className="font-mono"
                          >
                            {subChipText}
                          </text>
                        </g>
                        <g
                          data-testid={`seq-drill-subflow-${msg.expandKey}`}
                          style={{ cursor: 'pointer' }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (resolvedFlowId !== null && msg.subFlowId !== undefined) {
                              drillIntoSubFlow(resolvedFlowId, msg.subFlowId);
                            }
                          }}
                        >
                          <title>
                            {tr(
                              `独立进入子时序：${msg.subFlowName ?? msg.subFlowId}`,
                              `Open sub-sequence: ${msg.subFlowName ?? msg.subFlowId}`,
                            )}
                          </title>
                          <rect
                            x={drillBtnX}
                            y={msg.y - 23}
                            width={drillBtnW}
                            height={16}
                            rx={8}
                            fill={isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.08)'}
                          />
                          <text
                            x={drillBtnX + drillBtnW / 2}
                            y={msg.y - 12}
                            textAnchor="middle"
                            fill={textPrimary}
                            fontSize={9.5}
                            fontWeight={700}
                            className="font-mono"
                          >
                            ↗
                          </text>
                        </g>
                      </g>
                    )}

                    {/* 载荷 / 超时 / 备注副文案 */}
                    {subText !== '' && (
                      <>
                        <rect
                          x={
                            msg.isSelfCall
                              ? msg.fromX + 80
                              : Math.round(midX - subTextW / 2 - 5)
                          }
                          y={msg.y + 5}
                          width={subTextW + 10}
                          height={15}
                          rx={4}
                          fill={canvasBg}
                          fillOpacity={0.86}
                        />
                        <text
                          x={msg.isSelfCall ? msg.fromX + 84 : midX}
                          y={msg.y + 16}
                          textAnchor={msg.isSelfCall ? 'start' : 'middle'}
                          fill={textSecondary}
                          fontSize={10}
                          className="font-mono"
                        >
                          {subText}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
            </g>
            {/* 4. 生命线列排序指示线 & 消息垂直拖拽排序指示线 & 生命线实时拖拽画线幽灵箭头 */}
            {lifelineReorderGhost !== null && layout.lifelines.length > 0 && (() => {
              const yStart = layout.lifelines[0]!.headerRect.y - 10;
              const yEnd = layout.lifelines[0]!.footerRect.y + 42;
              return (
                <g pointerEvents="none" data-testid="sequence-lifeline-reorder-ghost">
                  <line
                    x1={lifelineReorderGhost.indicatorX}
                    y1={yStart}
                    x2={lifelineReorderGhost.indicatorX}
                    y2={yEnd}
                    stroke="#38BDF8"
                    strokeWidth={2.5}
                    strokeDasharray="6 4"
                  />
                  <circle cx={lifelineReorderGhost.indicatorX} cy={yStart} r={4.5} fill="#38BDF8" />
                  <circle cx={lifelineReorderGhost.indicatorX} cy={yEnd} r={4.5} fill="#38BDF8" />
                </g>
              );
            })()}

            {reorderGhost !== null && layout.lifelines.length > 0 && (() => {
              const xStart = layout.lifelines[0]!.centerX - 36;
              const xEnd = layout.lifelines[layout.lifelines.length - 1]!.centerX + 36;
              const labelX = Math.round((xStart + xEnd) / 2);
              const tip = tr(
                `移动「${reorderGhost.sourceLabel}」至此位置`,
                `Move "${reorderGhost.sourceLabel}" here`,
              );
              const tipW = estimateLabelWidth(tip, 10) + 20;
              return (
                <g pointerEvents="none" data-testid="sequence-reorder-ghost">
                  <line
                    x1={xStart}
                    y1={reorderGhost.indicatorY}
                    x2={xEnd}
                    y2={reorderGhost.indicatorY}
                    stroke="#38BDF8"
                    strokeWidth={2.2}
                    strokeDasharray="6 4"
                  />
                  <circle cx={xStart} cy={reorderGhost.indicatorY} r={4} fill="#38BDF8" />
                  <circle cx={xEnd} cy={reorderGhost.indicatorY} r={4} fill="#38BDF8" />
                  <rect
                    x={labelX - tipW / 2}
                    y={reorderGhost.indicatorY - 11}
                    width={tipW}
                    height={22}
                    rx={11}
                    fill={isDark ? '#0F172A' : '#FFFFFF'}
                    stroke="#38BDF8"
                    strokeWidth={1.1}
                  />
                  <text
                    x={labelX}
                    y={reorderGhost.indicatorY + 3.5}
                    textAnchor="middle"
                    fill="#38BDF8"
                    fontSize={10}
                    fontWeight={600}
                    className="font-mono"
                  >
                    {tip}
                  </text>
                </g>
              );
            })()}

            {connectGhost !== null && (() => {
              const targetLf =
                connectGhost.hoverTargetEntityId !== null
                  ? layout.lifelines.find((l) => l.entityId === connectGhost.hoverTargetEntityId)
                  : undefined;
              const endX = targetLf !== undefined ? targetLf.centerX : connectGhost.curX;
              const endY = connectGhost.startY;
              const isSelfPreview =
                targetLf !== undefined &&
                targetLf.entityId === connectGhost.sourceEntityId &&
                connectGhost.draggedOut;
              const dir = endX >= connectGhost.startX ? 1 : -1;
              const srcName =
                workspace.model.entities[connectGhost.sourceEntityId]?.name ??
                connectGhost.sourceEntityId;
              const tgtName =
                targetLf !== undefined ? targetLf.name : tr('拖向目标生命线…', 'Drag to target lifeline…');
              const previewText = isSelfPreview
                ? tr(`${srcName} ↺ 自调用`, `${srcName} ↺ Self-call`)
                : `${srcName} → ${tgtName}`;
              const previewW = estimateLabelWidth(previewText, 10.5) + 18;
              const labelCx = isSelfPreview
                ? connectGhost.startX + 68
                : (connectGhost.startX + endX) / 2;

              return (
                <g pointerEvents="none" data-testid="sequence-connect-ghost">
                  {isSelfPreview ? (
                    <>
                      <path
                        d={`M ${connectGhost.startX + 4} ${endY} H ${connectGhost.startX + 74} V ${endY + 26} H ${connectGhost.startX + 8}`}
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth={2}
                        strokeDasharray="5 4"
                      />
                      <path
                        d={`M ${connectGhost.startX + 6} ${endY + 26} L ${connectGhost.startX + 14} ${endY + 21} L ${connectGhost.startX + 14} ${endY + 31} Z`}
                        fill="#38BDF8"
                      />
                    </>
                  ) : (
                    <>
                      <line
                        x1={connectGhost.startX}
                        y1={endY}
                        x2={endX}
                        y2={endY}
                        stroke="#38BDF8"
                        strokeWidth={2}
                        strokeDasharray="5 4"
                      />
                      <path
                        d={`M ${endX} ${endY} L ${endX - dir * 9} ${endY - 4.5} L ${endX - dir * 9} ${endY + 4.5} Z`}
                        fill="#38BDF8"
                      />
                    </>
                  )}
                  <rect
                    x={labelCx - previewW / 2}
                    y={endY - 26}
                    width={previewW}
                    height={20}
                    rx={10}
                    fill={isDark ? '#0F172A' : '#FFFFFF'}
                    stroke="#38BDF8"
                    strokeWidth={1}
                  />
                  <text
                    x={labelCx}
                    y={endY - 12.5}
                    textAnchor="middle"
                    fill="#38BDF8"
                    fontSize={10.5}
                    fontWeight={600}
                    className="font-mono"
                  >
                    {previewText}
                  </text>
                </g>
              );
            })()}
          </g>
        )}
      </svg>

      {/* 生命线拖线松手后瞬间弹出的「消息文案 + 目标接口 (Endpoint) + 协议」一步到位微卡 */}
      {postDropEdit !== null && (() => {
        const tgtEnt = workspace.model.entities[postDropEdit.targetEntityId];
        const callableMembers = (tgtEnt?.members ?? []).filter(
          (m) => m.kind === 'endpoint' || m.kind === 'topic',
        );
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const left = Math.max(56, Math.min(postDropEdit.screenX - 130, vw - 296));
        const top = Math.max(64, Math.min(postDropEdit.screenY + 14, vh - 260));

        const commitPostDrop = (overrideMemberId?: string, overrideLabel?: string): void => {
          const nextLabel = (overrideLabel ?? postDropEdit.label).trim();
          const nextProto = postDropEdit.protocol.trim();
          const nextMemberId = overrideMemberId ?? postDropEdit.memberId;
          updateRelation(
            postDropEdit.relationId,
            (prev) => {
              const next = { ...prev, target: { ...prev.target } };
              if (nextLabel !== '') next.label = nextLabel;
              if (nextProto !== '') next.protocol = nextProto;
              if (nextMemberId !== '') next.target.memberId = nextMemberId;
              else delete next.target.memberId;
              return next;
            },
            tr(
              `完善调用消息 ${nextLabel || postDropEdit.relationId}`,
              `Update call message ${nextLabel || postDropEdit.relationId}`,
            ),
          );
          updateFlowStep(postDropEdit.flowId, postDropEdit.stepIndex, (prev) => {
            const next = { ...prev };
            if (nextMemberId !== '') next.memberId = nextMemberId;
            else delete next.memberId;
            return next;
          });
          setPostDropEdit(null);
        };

        return (
          <div
            data-testid="seq-post-drop-popover"
            style={{ left: `${left}px`, top: `${top}px` }}
            onPointerDown={(e) => e.stopPropagation()}
            className={`fixed z-[45] w-[280px] rounded-xl border p-3 text-xs shadow-2xl backdrop-blur-xl ${
              isDark
                ? 'border-sky-500/45 bg-[#111827]/95 text-slate-200'
                : 'border-sky-400/60 bg-white/95 text-slate-800'
            }`}
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-[10.5px] font-semibold text-sky-400">
                {tr('完善消息', 'Edit Message')} · → {tgtEnt?.name ?? postDropEdit.targetEntityId}
              </span>
              <button
                type="button"
                onClick={() => setPostDropEdit(null)}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  data-testid="seq-post-drop-label-input"
                  type="text"
                  autoFocus
                  value={postDropEdit.label}
                  onChange={(e) =>
                    setPostDropEdit((prev) => (prev ? { ...prev, label: e.target.value } : null))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitPostDrop();
                    else if (e.key === 'Escape') setPostDropEdit(null);
                  }}
                  placeholder={tr('调用文案…', 'Message label…')}
                  className={`col-span-2 rounded-lg border px-2 py-1 text-xs outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                />
                <input
                  type="text"
                  value={postDropEdit.protocol}
                  onChange={(e) =>
                    setPostDropEdit((prev) => (prev ? { ...prev, protocol: e.target.value } : null))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitPostDrop();
                    else if (e.key === 'Escape') setPostDropEdit(null);
                  }}
                  placeholder="gRPC"
                  className={`rounded-lg border px-1.5 py-1 font-mono text-[11px] outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                />
              </div>

              {callableMembers.length > 0 && (
                <div>
                  <div className="mb-1 font-mono text-[9.5px] opacity-65">
                    {tr(
                      '顺手绑定目标接口（自动激活 REF 子时序关联）：',
                      'Bind target endpoint (auto-links REF sub-sequence):',
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {callableMembers.map((m) => {
                      const active = postDropEdit.memberId === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          data-testid={`seq-post-drop-member-${m.id}`}
                          onClick={() =>
                            commitPostDrop(
                              m.id,
                              postDropEdit.label === '' || postDropEdit.label === tr('调用', 'Call')
                                ? m.name
                                : postDropEdit.label,
                            )
                          }
                          className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] transition ${
                            active
                              ? 'border-sky-400 bg-sky-500/20 text-sky-300'
                              : isDark
                                ? 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-sky-500/50 hover:text-sky-300'
                                : 'border-slate-200 bg-slate-100 text-slate-700 hover:border-sky-400 hover:bg-sky-50'
                          }`}
                        >
                          {m.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => setPostDropEdit(null)}
                  className="rounded-lg px-2 py-1 text-[10.5px] opacity-70 hover:opacity-100"
                >
                  {tr('跳过 (Esc)', 'Skip (Esc)')}
                </button>
                <button
                  type="button"
                  data-testid="seq-post-drop-confirm-btn"
                  onClick={() => commitPostDrop()}
                  className="rounded-lg bg-sky-500 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
                >
                  {tr('确定 (Enter)', 'Confirm (Enter)')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 双击消息文案原地内联重命名输入框 */}
      {editingMsg !== null && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const clampedLeft = Math.max(16, Math.min(vw - 236, editingMsg.screenX - 110));
        const clampedTop = Math.max(56, Math.min(vh - 48, editingMsg.screenY - 16));
        return (
        <div
          style={{
            left: `${clampedLeft}px`,
            top: `${clampedTop}px`,
          }}
          className="fixed z-40"
        >
          <input
            data-testid="seq-inline-label-input"
            type="text"
            autoFocus
            value={editingMsg.value}
            onFocus={() => {
              editingMsgCommittedRef.current = false;
            }}
            onChange={(e) => setEditingMsg((prev) => (prev ? { ...prev, value: e.target.value } : null))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (editingMsgCommittedRef.current) return;
                editingMsgCommittedRef.current = true;
                const nextVal = editingMsg.value.trim();
                const currentLabel =
                  (workspace.model.relations[editingMsg.relationId]?.label ?? '').trim();
                if (nextVal !== '' && nextVal !== currentLabel) {
                  updateRelation(
                    editingMsg.relationId,
                    (prev) => ({ ...prev, label: nextVal }),
                    tr(`修改调用文案 ${nextVal}`, `Rename message ${nextVal}`),
                  );
                }
                setEditingMsg(null);
              } else if (e.key === 'Escape') {
                editingMsgCommittedRef.current = true;
                setEditingMsg(null);
              }
            }}
            onBlur={() => {
              if (editingMsgCommittedRef.current) return;
              editingMsgCommittedRef.current = true;
              const nextVal = editingMsg.value.trim();
              const currentLabel =
                (workspace.model.relations[editingMsg.relationId]?.label ?? '').trim();
              if (nextVal !== '' && nextVal !== currentLabel) {
                updateRelation(
                  editingMsg.relationId,
                  (prev) => ({ ...prev, label: nextVal }),
                  tr(`修改调用文案 ${nextVal}`, `Rename message ${nextVal}`),
                );
              }
              setEditingMsg(null);
            }}
            className={`w-[220px] rounded-lg border px-2.5 py-1 text-xs font-medium shadow-xl outline-none ${
              isDark
                ? 'border-sky-400 bg-[#0F172A] text-slate-100'
                : 'border-sky-500 bg-white text-slate-900'
            }`}
          />
        </div>
        );
      })()}

      {/* 「+ 添加参与者」浮层选择器（支持复用已有模型实体或直接新建参与者生命线） */}
      {participantPickerOpen && (
        <div
          data-testid="seq-participant-picker"
          className={`fixed left-1/2 top-[48px] z-40 w-[312px] -translate-x-1/2 rounded-xl border p-3 text-xs shadow-2xl backdrop-blur-xl ${
            isDark
              ? 'border-[#1F2937] bg-[#111827] text-slate-200'
              : 'border-slate-200 bg-white text-slate-800'
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold text-sky-400">
              <UserPlus className="h-3.5 w-3.5" />
              <span>{tr('添加参与者生命线', 'Add Participant Lifeline')}</span>
            </span>
            <button
              type="button"
              onClick={() => setParticipantPickerOpen(false)}
              className="rounded p-0.5 opacity-60 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="relative mb-2 flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 opacity-50" />
            <input
              type="text"
              autoFocus
              value={participantQuery}
              onChange={(e) => setParticipantQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const firstHit = availableParticipants[0];
                  if (firstHit !== undefined) {
                    setStagedParticipantIds((prev) =>
                      prev.includes(firstHit.entity.id) ? prev : [...prev, firstHit.entity.id],
                    );
                    setParticipantPickerOpen(false);
    setIncludeSubParticipants(false);
                    setParticipantQuery('');
                  } else if (participantQuery.trim() !== '') {
                    handleCreateAndStageParticipant();
                  }
                }
              }}
              placeholder={tr('搜索已有实体，或输入新名称…', 'Search existing entities or type a new name…')}
              className={`w-full rounded-lg border py-1.5 pl-8 pr-2 text-[11px] outline-none ${
                isDark
                  ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                  : 'border-slate-300 bg-slate-50 text-slate-900'
              }`}
            />
          </div>
          {totalSubParticipantCount > 0 && (
            <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5 text-[10px]">
              <span className={isDark ? 'text-slate-400' : 'text-slate-500'}>
                {includeSubParticipants
                  ? tr('系统实体与子实体', 'System & Sub-Entities')
                  : tr('系统级参与者', 'System Participants')}{' '}
                ({availableParticipants.length})
              </span>
              <button
                type="button"
                data-testid="seq-toggle-sub-participants"
                onClick={() => setIncludeSubParticipants((v) => !v)}
                className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] transition ${
                  includeSubParticipants
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                    : isDark
                      ? 'border-slate-700/80 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                      : 'border-slate-300 text-slate-500 hover:border-slate-400 hover:text-slate-800'
                }`}
                title={tr(
                  '切换是否显示数据表、缓存键、事件契约与 L3 内部模块等子实体',
                  'Toggle visibility of sub-entities (tables, cache keys, event schemas, L3 components)',
                )}
              >
                {includeSubParticipants
                  ? tr('隐藏子实体', 'Hide Sub-Entities')
                  : tr(`显示子实体 (${totalSubParticipantCount})`, `Show Sub-Entities (${totalSubParticipantCount})`)}
              </button>
            </div>
          )}

          <div className="scroll-stable max-h-44 space-y-1 overflow-y-auto">
            {availableParticipants.length === 0 ? (
              <div className="space-y-1.5 py-2.5 text-center text-[11px] opacity-75">
                <div>
                  {participantQuery.trim() !== ''
                    ? tr(
                        `未在系统参与者中找到「${participantQuery.trim()}」`,
                        `No system participant matching "${participantQuery.trim()}"`,
                      )
                    : tr(
                        '已有系统参与者均已在画布中，可在下方直接新建',
                        'All system participants are on canvas. Create a new one below.',
                      )}
                </div>
                {!includeSubParticipants && hiddenSubParticipantCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setIncludeSubParticipants(true)}
                    className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                  >
                    {tr(
                      `在子实体中找到 ${hiddenSubParticipantCount} 项，点击显示`,
                      `${hiddenSubParticipantCount} found in sub-entities — click to show`,
                    )}
                  </button>
                )}
              </div>
            ) : (
              availableParticipants.map(({ entity: ent, domainName, parentName, isSubEntity }) => (
                <button
                  key={ent.id}
                  type="button"
                  data-testid={`seq-pick-participant-${ent.id}`}
                  onClick={() => {
                    setStagedParticipantIds((prev) =>
                      prev.includes(ent.id) ? prev : [...prev, ent.id],
                    );
                    setParticipantPickerOpen(false);
                    setIncludeSubParticipants(false);
                    setParticipantQuery('');
                  }}
                  className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left transition ${
                    isDark ? 'hover:bg-slate-800/80' : 'hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: resolveEntityVisualAccent(ent) }}
                    />
                    <span className="min-w-0 truncate">
                      {isSubEntity && parentName !== undefined && (
                        <span
                          className={`mr-1 font-mono text-[9.5px] ${
                            isDark ? 'text-slate-400' : 'text-slate-500'
                          }`}
                        >
                          {parentName} /
                        </span>
                      )}
                      <span className="font-medium">{ent.name}</span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {domainName !== undefined && (
                      <span
                        className={`max-w-[72px] truncate rounded px-1 py-0.5 font-mono text-[8.5px] ${
                          isDark
                            ? 'bg-purple-500/20 text-purple-300'
                            : 'bg-purple-100 text-purple-700'
                        }`}
                        title={tr(`所属业务域：${domainName}`, `Domain: ${domainName}`)}
                      >
                        {domainName}
                      </span>
                    )}
                    <span className="rounded bg-slate-500/15 px-1 py-0.5 font-mono text-[9px] uppercase opacity-75">
                      {ent.kind}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>

          {/* 直接新建参与者并加入当前时序画布（支持无架构图时独立建图与跨视图同步） */}
          <div
            data-testid="seq-create-participant-section"
            className={`mt-2.5 border-t pt-2.5 ${
              isDark ? 'border-slate-800' : 'border-slate-200'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium opacity-70">
              <span>{tr('新建参与者并加入画布', 'Create & Add Participant')}</span>
              <span className="font-mono text-[9.5px] opacity-80">{tr('同步写入模型', 'Syncs to model')}</span>
            </div>
            <div className="mb-2 grid grid-cols-3 gap-1">
              {(
                [
                  { kind: 'service', label: tr('服务', 'Service') },
                  { kind: 'gateway', label: tr('网关', 'Gateway') },
                  { kind: 'database', label: tr('数据库', 'Database') },
                  { kind: 'cache', label: tr('缓存', 'Cache') },
                  { kind: 'queue', label: tr('队列', 'Queue') },
                  { kind: 'external', label: tr('外部', 'External') },
                ] as const
              ).map((opt) => {
                const active = newParticipantKind === opt.kind;
                return (
                  <button
                    key={opt.kind}
                    type="button"
                    data-testid={`seq-new-participant-kind-${opt.kind}`}
                    onClick={() => setNewParticipantKind(opt.kind)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                      active
                        ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                        : isDark
                          ? 'border-slate-800 bg-[#0B0F17]/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:text-slate-900'
                    }`}
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: ENTITY_ACCENT_COLORS[opt.kind] }}
                    />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            {domainEntities.length > 0 && (
              <select
                value={newParticipantDomainId}
                onChange={(e) => setNewParticipantDomainId(e.target.value)}
                className={`mb-2 w-full rounded-lg border px-2 py-1 font-mono text-[10.5px] outline-none ${
                  isDark
                    ? 'border-slate-700 bg-[#0B0F17] text-slate-200'
                    : 'border-slate-300 bg-slate-50 text-slate-800'
                }`}
              >
                <option value="">{tr('所属域：公共 / 域外', 'Domain: Shared / External')}</option>
                {domainEntities.map((dom) => (
                  <option key={dom.id} value={dom.id}>
                    {tr(`所属域：${dom.name}`, `Domain: ${dom.name}`)}
                  </option>
                ))}
              </select>
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="seq-new-participant-name-input"
                value={newParticipantName}
                onChange={(e) => setNewParticipantName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCreateAndStageParticipant();
                  }
                }}
                placeholder={
                  participantQuery.trim() !== ''
                    ? participantQuery.trim()
                    : tr('输入名称（可留空自动命名）…', 'Name (optional, auto-named if blank)…')
                }
                className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-[11px] outline-none ${
                  isDark
                    ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                    : 'border-slate-300 bg-slate-50 text-slate-900'
                }`}
              />
              <button
                type="button"
                data-testid="seq-create-participant-btn"
                onClick={handleCreateAndStageParticipant}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{tr('新建', 'Create')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 「+ 插入消息步骤」紧凑快捷弹窗 */}
      {quickStepDraft !== null && resolvedFlow !== undefined && layout !== null && (
        <div
          data-testid="seq-quick-step-modal"
          className={`fixed left-1/2 top-1/2 z-40 w-[320px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-4 text-xs shadow-2xl backdrop-blur-xl ${
            isDark
              ? 'border-sky-500/40 bg-[#111827]/95 text-slate-200'
              : 'border-sky-400/50 bg-white/95 text-slate-800'
          }`}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="font-mono text-[11px] font-semibold text-sky-400">
              {quickStepDraft.insertAfterStepIndex !== undefined
                ? tr('插入消息步骤', 'Insert Message Step')
                : tr('追加消息步骤', 'Append Message Step')}
            </span>
            <button
              type="button"
              onClick={() => setQuickStepDraft(null)}
              className="rounded p-0.5 opacity-60 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="block font-mono text-[10px] opacity-70">{tr('发起方 (From)', 'From')}</span>
                <select
                  data-testid="seq-quick-from-select"
                  value={quickStepDraft.fromEntityId}
                  onChange={(e) =>
                    setQuickStepDraft((prev) =>
                      prev ? { ...prev, fromEntityId: e.target.value } : null,
                    )
                  }
                  className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                >
                  {layout.lifelines.map((lf) => (
                    <option key={lf.entityId} value={lf.entityId}>
                      {lf.domainName !== undefined ? `${lf.name} (${lf.domainName})` : lf.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] opacity-70">{tr('接收方 (To)', 'To')}</span>
                <select
                  data-testid="seq-quick-to-select"
                  value={quickStepDraft.toEntityId}
                  onChange={(e) =>
                    setQuickStepDraft((prev) =>
                      prev ? { ...prev, toEntityId: e.target.value } : null,
                    )
                  }
                  className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                >
                  {layout.lifelines.map((lf) => (
                    <option key={lf.entityId} value={lf.entityId}>
                      {lf.domainName !== undefined ? `${lf.name} (${lf.domainName})` : lf.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span className="block font-mono text-[10px] opacity-70">
                {tr(
                  '消息文案（留空则自动复用已有关系或默认文案）',
                  'Message label (leave blank to reuse existing relation or default)',
                )}
              </span>
              <input
                data-testid="seq-quick-label-input"
                type="text"
                autoFocus
                value={quickStepDraft.label}
                onChange={(e) =>
                  setQuickStepDraft((prev) => (prev ? { ...prev, label: e.target.value } : null))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setQuickStepDraft(null);
                  } else if (e.key === 'Enter' && resolvedFlow !== undefined) {
                    e.preventDefault();
                    const opts: {
                      label?: string;
                      insertAfterStepIndex?: number;
                      parallelWithPrevious?: boolean;
                    } = {
                      parallelWithPrevious: quickStepDraft.parallelWithPrevious,
                    };
                    if (quickStepDraft.label.trim() !== '') {
                      opts.label = quickStepDraft.label.trim();
                    }
                    if (quickStepDraft.insertAfterStepIndex !== undefined) {
                      opts.insertAfterStepIndex = quickStepDraft.insertAfterStepIndex;
                    }
                    addSequenceMessageBetween(
                      resolvedFlow.id,
                      quickStepDraft.fromEntityId,
                      quickStepDraft.toEntityId,
                      opts,
                    );
                    setQuickStepDraft(null);
                  }
                }}
                placeholder={tr('例如：校验库存余量', 'e.g. Check stock availability')}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${
                  isDark
                    ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                    : 'border-slate-300 bg-slate-50 text-slate-900'
                }`}
              />
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[11px]">
              <input
                type="checkbox"
                checked={quickStepDraft.parallelWithPrevious}
                onChange={(e) =>
                  setQuickStepDraft((prev) =>
                    prev ? { ...prev, parallelWithPrevious: e.target.checked } : null,
                  )
                }
                className="h-3.5 w-3.5 accent-sky-500"
              />
              <span>{tr('与上一步并发执行（自动生成 PAR 并发框）', 'Run in parallel with previous step (PAR frame)')}</span>
            </label>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setQuickStepDraft(null)}
                className="rounded-lg border border-slate-600/40 px-3 py-1.5 text-[11px] hover:bg-slate-500/15"
              >
                {tr('取消', 'Cancel')}
              </button>
              <button
                type="button"
                data-testid="seq-quick-step-submit"
                onClick={() => {
                  const opts: {
                    label?: string;
                    insertAfterStepIndex?: number;
                    parallelWithPrevious?: boolean;
                  } = {
                    parallelWithPrevious: quickStepDraft.parallelWithPrevious,
                  };
                  if (quickStepDraft.label.trim() !== '') {
                    opts.label = quickStepDraft.label.trim();
                  }
                  if (quickStepDraft.insertAfterStepIndex !== undefined) {
                    opts.insertAfterStepIndex = quickStepDraft.insertAfterStepIndex;
                  }
                  addSequenceMessageBetween(
                    resolvedFlow.id,
                    quickStepDraft.fromEntityId,
                    quickStepDraft.toEntityId,
                    opts,
                  );
                  setQuickStepDraft(null);
                }}
                className="rounded-lg bg-sky-500 px-3.5 py-1.5 font-mono text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
              >
                {tr('添加消息', 'Add Message')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 右键快捷编辑 ALT 条件分支 / LOOP 循环重试浮层 */}
      {fragmentEditor !== null && (
        <div
          data-testid="seq-fragment-editor-modal"
          onPointerDown={(e) => e.stopPropagation()}
          className={`fixed left-1/2 top-1/2 z-50 w-[300px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-4 text-xs shadow-2xl backdrop-blur-xl ${
            isDark
              ? 'border-sky-500/40 bg-[#111827]/95 text-slate-200'
              : 'border-sky-400/50 bg-white/95 text-slate-800'
          }`}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="font-mono text-[11px] font-semibold text-sky-400">
              {fragmentEditor.mode === 'alt'
                ? tr('条件分支框 (ALT)', 'Conditional Branch (ALT)')
                : tr('循环 / 重试框 (LOOP)', 'Loop / Retry (LOOP)')}
            </span>
            <button
              type="button"
              onClick={() => setFragmentEditor(null)}
              className="rounded p-0.5 opacity-60 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {fragmentEditor.mode === 'alt' ? (
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="block font-mono text-[10px] opacity-70">
                  {tr(
                    '触发条件（留空点击保存将移除 ALT 框）',
                    'Guard condition (leave blank to remove ALT frame)',
                  )}
                </span>
                <input
                  data-testid="seq-alt-condition-input"
                  type="text"
                  autoFocus
                  value={fragmentEditor.condition}
                  onChange={(e) =>
                    setFragmentEditor((prev) =>
                      prev !== null && prev.mode === 'alt'
                        ? { ...prev, condition: e.target.value }
                        : prev,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setFragmentEditor(null);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      const trimmed = fragmentEditor.condition.trim();
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => {
                        const next = { ...prev };
                        if (trimmed === '') {
                          delete next.condition;
                        } else {
                          next.condition = trimmed;
                          if (next.branch === 'fallback') next.branch = 'main';
                          delete next.loop;
                        }
                        return next;
                      });
                      setFragmentEditor(null);
                    }
                  }}
                  placeholder={tr('例如：库存充足 / 金额 > 1000', 'e.g. stock > 0 / amount > 1000')}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                />
              </label>
              <div className="flex items-center justify-between pt-1">
                {fragmentEditor.hasExisting ? (
                  <button
                    type="button"
                    data-testid="seq-fragment-remove-btn"
                    onClick={() => {
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => {
                        const next = { ...prev };
                        delete next.condition;
                        return next;
                      });
                      setFragmentEditor(null);
                    }}
                    className="rounded-lg px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/15"
                  >
                    {tr('移除 ALT', 'Remove ALT')}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFragmentEditor(null)}
                    className="rounded-lg border border-slate-600/40 px-2.5 py-1 text-[11px] hover:bg-slate-500/15"
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    data-testid="seq-fragment-save-btn"
                    onClick={() => {
                      const trimmed = fragmentEditor.condition.trim();
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => {
                        const next = { ...prev };
                        if (trimmed === '') {
                          delete next.condition;
                        } else {
                          next.condition = trimmed;
                          if (next.branch === 'fallback') next.branch = 'main';
                          delete next.loop;
                        }
                        return next;
                      });
                      setFragmentEditor(null);
                    }}
                    className="rounded-lg bg-sky-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    {tr('应用', 'Apply')}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] opacity-70">{tr('循环类型', 'Loop Kind')}</span>
                  <select
                    data-testid="seq-loop-kind-select"
                    value={fragmentEditor.kind}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === 'retry' || v === 'for_each' || v === 'while') {
                        setFragmentEditor((prev) =>
                          prev !== null && prev.mode === 'loop' ? { ...prev, kind: v } : prev,
                        );
                      }
                    }}
                    className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${
                      isDark
                        ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                        : 'border-slate-300 bg-slate-50 text-slate-900'
                    }`}
                  >
                    <option value="retry">{tr('retry (重试)', 'retry')}</option>
                    <option value="for_each">{tr('for_each (遍历)', 'for_each')}</option>
                    <option value="while">{tr('while (条件循环)', 'while')}</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] opacity-70">{tr('最大次数 (可选)', 'Max Attempts (opt)')}</span>
                  <input
                    data-testid="seq-loop-attempts-input"
                    type="number"
                    min={1}
                    max={99}
                    value={fragmentEditor.maxAttempts}
                    onChange={(e) =>
                      setFragmentEditor((prev) =>
                        prev !== null && prev.mode === 'loop'
                          ? { ...prev, maxAttempts: e.target.value }
                          : prev,
                      )
                    }
                    placeholder="3"
                    className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${
                      isDark
                        ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                        : 'border-slate-300 bg-slate-50 text-slate-900'
                    }`}
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="block font-mono text-[10px] opacity-70">
                  {tr('循环条件 / 说明（可选）', 'Condition / Description (optional)')}
                </span>
                <input
                  data-testid="seq-loop-condition-input"
                  type="text"
                  autoFocus
                  value={fragmentEditor.condition}
                  onChange={(e) =>
                    setFragmentEditor((prev) =>
                      prev !== null && prev.mode === 'loop'
                        ? { ...prev, condition: e.target.value }
                        : prev,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setFragmentEditor(null);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      const loopSpec: FlowStepLoop = { kind: fragmentEditor.kind };
                      const parsedMax = Number.parseInt(fragmentEditor.maxAttempts, 10);
                      if (Number.isFinite(parsedMax) && parsedMax > 0) {
                        loopSpec.maxAttempts = parsedMax;
                      }
                      const overVal = fragmentEditor.condition.trim();
                      if (overVal !== '') loopSpec.over = overVal;
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => ({
                        ...prev,
                        loop: loopSpec,
                      }));
                      setFragmentEditor(null);
                    }
                  }}
                  placeholder={
                    fragmentEditor.kind === 'for_each'
                      ? tr('例如：item in orderItems', 'e.g. item in orderItems')
                      : fragmentEditor.kind === 'while'
                        ? tr('例如：status == PENDING', 'e.g. status == PENDING')
                        : tr('例如：超时或 5xx 重试', 'e.g. retry on timeout or 5xx')
                  }
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${
                    isDark
                      ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                      : 'border-slate-300 bg-slate-50 text-slate-900'
                  }`}
                />
              </label>
              <div className="flex items-center justify-between pt-1">
                {fragmentEditor.hasExisting ? (
                  <button
                    type="button"
                    data-testid="seq-fragment-remove-btn"
                    onClick={() => {
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => {
                        const next = { ...prev };
                        delete next.loop;
                        return next;
                      });
                      setFragmentEditor(null);
                    }}
                    className="rounded-lg px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/15"
                  >
                    {tr('移除 LOOP', 'Remove LOOP')}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFragmentEditor(null)}
                    className="rounded-lg border border-slate-600/40 px-2.5 py-1 text-[11px] hover:bg-slate-500/15"
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    data-testid="seq-fragment-save-btn"
                    onClick={() => {
                      const loopSpec: FlowStepLoop = { kind: fragmentEditor.kind };
                      const parsedMax = Number.parseInt(fragmentEditor.maxAttempts, 10);
                      if (Number.isFinite(parsedMax) && parsedMax > 0) {
                        loopSpec.maxAttempts = parsedMax;
                      }
                      const overVal = fragmentEditor.condition.trim();
                      if (overVal !== '') loopSpec.over = overVal;
                      updateFlowStep(fragmentEditor.flowId, fragmentEditor.stepIndex, (prev) => ({
                        ...prev,
                        loop: loopSpec,
                      }));
                      setFragmentEditor(null);
                    }}
                    className="rounded-lg bg-sky-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    {tr('应用', 'Apply')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 时序图专属右键上下文菜单（支持画布 / 生命线 / 消息行三态） */}
      {contextMenu !== null && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const menuX = Math.min(contextMenu.x, vw - 264);
        const menuY = Math.min(contextMenu.y, vh - 470);
        const itemBtnClass = `flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
          isDark ? 'hover:bg-slate-800/90 text-slate-200' : 'hover:bg-slate-100 text-slate-800'
        }`;
        const dividerCls = `my-1 h-px ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`;

        return (
          <div
            data-testid="sequence-context-menu"
            style={{ left: `${Math.max(12, menuX)}px`, top: `${Math.max(48, menuY)}px` }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            className={`fixed z-50 max-h-[calc(100vh-64px)] w-[252px] overflow-y-auto rounded-xl border p-1.5 shadow-2xl backdrop-blur-xl ${
              isDark
                ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
                : 'border-slate-200 bg-white/95 text-slate-800'
            }`}
          >
            {contextMenu.kind === 'message' && resolvedFlow !== undefined && (() => {
              const stepCount = resolvedFlow.steps.length;
              const currentStep = resolvedFlow.steps[contextMenu.stepIndex];
              const prevStep =
                contextMenu.stepIndex > 0
                  ? resolvedFlow.steps[contextMenu.stepIndex - 1]
                  : undefined;
              const isParallelWithPrev =
                prevStep !== undefined && prevStep.order === contextMenu.order;
              const isFallback = currentStep?.branch === 'fallback';
              const hasLoop = currentStep?.loop !== undefined;
              const hasAlt =
                !hasLoop &&
                !isFallback &&
                currentStep?.condition !== undefined &&
                currentStep.condition.trim() !== '';
              const relKind = workspace.model.relations[contextMenu.relationId]?.kind;
              return (
                <>
                  <div className="px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-wider opacity-55">
                    {tr(`步骤 #${contextMenu.order} · 右键操作`, `Step #${contextMenu.order} · Actions`)}
                  </div>
                  <button
                    type="button"
                    data-testid="seq-ctx-rename-msg"
                    className={itemBtnClass}
                    onClick={() => {
                      setEditingMsg({
                        relationId: contextMenu.relationId,
                        value: contextMenu.label,
                        screenX:
                          viewport.x +
                          (contextMenu.isSelfCall
                            ? (layout?.lifelines.find((l) => l.entityId === contextMenu.fromEntityId)
                                ?.centerX ?? contextMenu.midX) + 90
                            : contextMenu.midX) *
                            viewport.zoom,
                        screenY: viewport.y + (contextMenu.msgY - 16) * viewport.zoom,
                      });
                      setContextMenu(null);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('编辑消息文案', 'Edit Message Label')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="seq-ctx-insert-after"
                    className={itemBtnClass}
                    onClick={() => {
                      const defaultTo =
                        layout?.lifelines.find((l) => l.entityId !== contextMenu.toEntityId)
                          ?.entityId ?? contextMenu.toEntityId;
                      setQuickStepDraft({
                        fromEntityId: contextMenu.toEntityId,
                        toEntityId: defaultTo,
                        label: '',
                        parallelWithPrevious: false,
                        insertAfterStepIndex: contextMenu.stepIndex,
                      });
                      setContextMenu(null);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('在此步骤后插入消息…', 'Insert Message After…')}</span>
                  </button>
                  {prevStep !== undefined && (
                    <button
                      type="button"
                      data-testid="seq-ctx-toggle-par"
                      className={itemBtnClass}
                      onClick={() => {
                        if (isParallelWithPrev) {
                          const targetOrder = prevStep.order + 1;
                          const nextFlow = structuredClone(resolvedFlow);
                          const hasCollision = nextFlow.steps.some(
                            (s, idx) => idx > contextMenu.stepIndex && s.order === targetOrder,
                          );
                          nextFlow.steps[contextMenu.stepIndex] = {
                            ...nextFlow.steps[contextMenu.stepIndex]!,
                            order: targetOrder,
                          };
                          if (hasCollision) {
                            for (let idx = contextMenu.stepIndex + 1; idx < nextFlow.steps.length; idx += 1) {
                              const step = nextFlow.steps[idx];
                              if (step !== undefined && step.order >= targetOrder) {
                                step.order += 1;
                              }
                            }
                          }
                          useWorkspaceStore.getState().dispatchCommand({
                            commandId: `cmd_flow_unpar_${Date.now()}`,
                            timestamp: Date.now(),
                            track: 'model',
                            label: tr(`取消步骤 #${contextMenu.order} 并发`, `Unmark step #${contextMenu.order} parallel`),
                            doOps: [{ target: 'flow', action: 'upsert', id: resolvedFlow.id, value: nextFlow }],
                            undoOps: [
                              {
                                target: 'flow',
                                action: 'upsert',
                                id: resolvedFlow.id,
                                value: structuredClone(resolvedFlow),
                              },
                            ],
                          });
                        } else {
                          updateFlowStep(resolvedFlow.id, contextMenu.stepIndex, (prev) => ({
                            ...prev,
                            order: prevStep.order,
                          }));
                        }
                        setContextMenu(null);
                      }}
                    >
                      <GitFork className="h-3.5 w-3.5 text-violet-400" />
                      <span>
                        {isParallelWithPrev
                          ? tr('取消并发（独立序号）', 'Unmark Parallel (Own Step #)')
                          : tr('与上一步并发 (PAR)', 'Parallel with Previous (PAR)')}
                      </span>
                    </button>
                  )}

                  <div className={dividerCls} />
                  <div className="px-2.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider opacity-50">
                    {tr('控制流片段 (Fragment)', 'Control Fragment')}
                  </div>

                  <button
                    type="button"
                    data-testid="seq-ctx-toggle-fallback"
                    className={`${itemBtnClass} justify-between`}
                    onClick={() => {
                      updateFlowStep(resolvedFlow.id, contextMenu.stepIndex, (prev) => {
                        const next = { ...prev };
                        if (isFallback) {
                          next.branch = relKind === 'async' ? 'async' : 'main';
                        } else {
                          next.branch = 'fallback';
                          delete next.loop;
                        }
                        return next;
                      });
                      setContextMenu(null);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                      <span>
                        {isFallback
                          ? tr('取消降级分支 (FALLBACK)', 'Unmark Fallback (FALLBACK)')
                          : tr('设为降级分支 (FALLBACK)', 'Mark as Fallback (FALLBACK)')}
                      </span>
                    </span>
                    {isFallback && (
                      <span className="rounded bg-rose-500/20 px-1 py-0.5 font-mono text-[9px] text-rose-400">
                        {tr('已开', 'ON')}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="seq-ctx-toggle-alt"
                    className={`${itemBtnClass} justify-between`}
                    onClick={() => {
                      setFragmentEditor({
                        mode: 'alt',
                        flowId: resolvedFlow.id,
                        stepIndex: contextMenu.stepIndex,
                        condition: currentStep?.condition ?? '',
                        hasExisting: hasAlt,
                      });
                      setContextMenu(null);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <GitBranch className="h-3.5 w-3.5 text-sky-400" />
                      <span>
                        {hasAlt
                          ? tr('编辑条件分支 (ALT)…', 'Edit Condition (ALT)…')
                          : tr('设为条件分支 (ALT)…', 'Set Condition (ALT)…')}
                      </span>
                    </span>
                    {hasAlt && (
                      <span className="rounded bg-sky-500/20 px-1 py-0.5 font-mono text-[9px] text-sky-400">
                        {tr('已开', 'ON')}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="seq-ctx-toggle-loop"
                    className={`${itemBtnClass} justify-between`}
                    onClick={() => {
                      setFragmentEditor({
                        mode: 'loop',
                        flowId: resolvedFlow.id,
                        stepIndex: contextMenu.stepIndex,
                        kind: currentStep?.loop?.kind ?? 'retry',
                        maxAttempts:
                          currentStep?.loop?.maxAttempts !== undefined
                            ? String(currentStep.loop.maxAttempts)
                            : '3',
                        condition: currentStep?.loop?.over ?? '',
                        hasExisting: hasLoop,
                      });
                      setContextMenu(null);
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <Repeat className="h-3.5 w-3.5 text-amber-400" />
                      <span>
                        {hasLoop
                          ? tr('编辑循环重试 (LOOP)…', 'Edit Loop / Retry (LOOP)…')
                          : tr('设为循环重试 (LOOP)…', 'Set Loop / Retry (LOOP)…')}
                      </span>
                    </span>
                    {hasLoop && (
                      <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] text-amber-400">
                        {tr('已开', 'ON')}
                      </span>
                    )}
                  </button>

                  <div className={dividerCls} />
                  <button
                    type="button"
                    disabled={contextMenu.stepIndex <= 0}
                    className={`${itemBtnClass} disabled:opacity-35`}
                    onClick={() => {
                      reorderFlowSteps(
                        resolvedFlow.id,
                        contextMenu.stepIndex,
                        contextMenu.stepIndex - 1,
                      );
                      setContextMenu(null);
                    }}
                  >
                    <ArrowUp className="h-3.5 w-3.5 opacity-70" />
                    <span>{tr('上移一步', 'Move Up')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={contextMenu.stepIndex >= stepCount - 1}
                    className={`${itemBtnClass} disabled:opacity-35`}
                    onClick={() => {
                      reorderFlowSteps(
                        resolvedFlow.id,
                        contextMenu.stepIndex,
                        contextMenu.stepIndex + 1,
                      );
                      setContextMenu(null);
                    }}
                  >
                    <ArrowDown className="h-3.5 w-3.5 opacity-70" />
                    <span>{tr('下移一步', 'Move Down')}</span>
                  </button>
                  <div className={dividerCls} />
                  <button
                    type="button"
                    data-testid="seq-ctx-delete-step"
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-rose-400 transition hover:bg-rose-500/15`}
                    onClick={() => {
                      removeFlowStepAt(resolvedFlow.id, contextMenu.stepIndex);
                      setContextMenu(null);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{tr('删除此步骤', 'Delete Step')}</span>
                  </button>
                </>
              );
            })()}

            {contextMenu.kind === 'lifeline' && (() => {
              const isStagedOnly =
                stagedParticipantIds.includes(contextMenu.entityId) &&
                !(layout?.messages ?? []).some(
                  (m) =>
                    m.fromEntityId === contextMenu.entityId ||
                    m.toEntityId === contextMenu.entityId,
                );
              const otherEntityId =
                layout?.lifelines.find((l) => l.entityId !== contextMenu.entityId)?.entityId ??
                contextMenu.entityId;
              return (
                <>
                  <div className="truncate px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-wider opacity-55">
                    {tr('生命线', 'Lifeline')} · {contextMenu.entityName}
                  </div>
                  {resolvedFlow !== undefined && (
                    <>
                      <button
                        type="button"
                        className={itemBtnClass}
                        onClick={() => {
                          setQuickStepDraft({
                            fromEntityId: contextMenu.entityId,
                            toEntityId: otherEntityId,
                            label: '',
                            parallelWithPrevious: false,
                          });
                          setContextMenu(null);
                        }}
                      >
                        <Plus className="h-3.5 w-3.5 text-sky-400" />
                        <span>{tr('从此生命线发起消息…', 'Send Message from Here…')}</span>
                      </button>
                      <button
                        type="button"
                        className={itemBtnClass}
                        onClick={() => {
                          setQuickStepDraft({
                            fromEntityId: otherEntityId,
                            toEntityId: contextMenu.entityId,
                            label: '',
                            parallelWithPrevious: false,
                          });
                          setContextMenu(null);
                        }}
                      >
                        <Plus className="h-3.5 w-3.5 text-emerald-400" />
                        <span>{tr('向此生命线发送消息…', 'Send Message to Here…')}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={itemBtnClass}
                    onClick={() => {
                      selectEntity(contextMenu.entityId, { openInspector: true });
                      setContextMenu(null);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 opacity-70" />
                    <span>{tr('查看实体属性检查器', 'Inspect Entity Properties')}</span>
                  </button>
                  {isStagedOnly && (
                    <>
                      <div className={dividerCls} />
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-rose-400 transition hover:bg-rose-500/15"
                        onClick={() => {
                          setStagedParticipantIds((prev) =>
                            prev.filter((id) => id !== contextMenu.entityId),
                          );
                          setContextMenu(null);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{tr('移除暂存生命线', 'Remove Staged Lifeline')}</span>
                      </button>
                    </>
                  )}
                </>
              );
            })()}

            {contextMenu.kind === 'canvas' && (
              <>
                <div className="px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-wider opacity-55">
                  {tr('时序图画布', 'Sequence Canvas')}
                </div>
                {resolvedFlow !== undefined && layout !== null && layout.lifelines.length > 0 && (
                  <button
                    type="button"
                    data-testid="seq-ctx-add-msg"
                    className={itemBtnClass}
                    onClick={() => {
                      const firstId = layout.lifelines[0]!.entityId;
                      const secondId = layout.lifelines[1]?.entityId ?? firstId;
                      setQuickStepDraft({
                        fromEntityId: firstId,
                        toEntityId: secondId,
                        label: '',
                        parallelWithPrevious: false,
                      });
                      setContextMenu(null);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('新增消息步骤…', 'Add Message Step…')}</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="seq-ctx-add-participant"
                  className={itemBtnClass}
                  onClick={() => {
                    setParticipantPickerOpen(true);
                    setContextMenu(null);
                  }}
                >
                  <UserPlus className="h-3.5 w-3.5 text-sky-400" />
                  <span>{tr('添加参与者生命线…', 'Add Participant Lifeline…')}</span>
                </button>
                {resolvedFlow !== undefined && (
                  <button
                    type="button"
                    className={itemBtnClass}
                    onClick={() => {
                      setActiveFlow(resolvedFlow.id);
                      setFlowEditorOpen(true);
                      setContextMenu(null);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5 opacity-70" />
                    <span>{tr('打开步骤编排面板', 'Open Step Orchestrator')}</span>
                  </button>
                )}
                <div className={dividerCls} />
                <div className="flex items-center justify-between px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-wider opacity-55">
                  <span className="inline-flex items-center gap-1">
                    <Sliders className="h-3 w-3 text-sky-400" />
                    <span>{tr('视图显示模式', 'Display Mode')}</span>
                  </span>
                  {!isTransientPreview && activeView?.kind === 'flow' && (
                    <span className="text-[9px] normal-case opacity-75">{tr('随视图保存', 'Saved per view')}</span>
                  )}
                </div>
                <div className="space-y-0.5 pb-0.5">
                  {getViewDisplayModeOptions('flow').map((opt) => {
                    const isActive = currentDisplayMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        data-testid={`seq-ctx-display-mode-${opt.mode}`}
                        onClick={() => {
                          handleSelectSeqDisplayMode(opt.mode);
                          setContextMenu(null);
                          requestAnimationFrame(() => fitSequenceView());
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] transition ${
                          isActive
                            ? isDark
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-sky-50 text-sky-700'
                            : isDark
                              ? 'text-slate-200 hover:bg-slate-800/90'
                              : 'text-slate-800 hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium">
                            {tr(opt.label, SEQ_DISPLAY_MODE_EN[opt.mode].label)}
                          </span>
                          <span className="truncate text-[9.5px] opacity-55">
                            {tr(opt.description, SEQ_DISPLAY_MODE_EN[opt.mode].description)}
                          </span>
                        </span>
                        {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                      </button>
                    );
                  })}
                </div>
                <div className={dividerCls} />
                <button
                  type="button"
                  data-testid="seq-ctx-toggle-domain-lanes"
                  className={itemBtnClass}
                  onClick={() => {
                    setShowDomainLanes(!showDomainLanes);
                    setContextMenu(null);
                  }}
                >
                  <Layers
                    className={`h-3.5 w-3.5 ${showDomainLanes ? 'text-violet-400' : 'opacity-70'}`}
                  />
                  <span className="flex-1">
                    {showDomainLanes ? tr('隐藏业务域泳道', 'Hide Domain Lanes') : tr('显示业务域泳道', 'Show Domain Lanes')}
                  </span>
                  {showDomainLanes && <Check className="h-3.5 w-3.5 text-violet-400" />}
                </button>
                <button
                  type="button"
                  className={itemBtnClass}
                  onClick={() => {
                    fitSequenceView();
                    setContextMenu(null);
                  }}
                >
                  <Maximize2 className="h-3.5 w-3.5 opacity-70" />
                  <span>{tr('自适应居中视野', 'Fit to View')}</span>
                </button>
                {(isTransientPreview || lastArchViewIdBeforeSequence !== null) && (
                  <button
                    type="button"
                    className={itemBtnClass}
                    onClick={() => {
                      returnFromSequenceView();
                      setContextMenu(null);
                    }}
                  >
                    <ArrowLeft className="h-3.5 w-3.5 opacity-70" />
                    <span>{tr('返回架构图', 'Back to Architecture')}</span>
                  </button>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* 调用栈面包屑（从父链路钻入子接口时序时于顶栏左下方出现，避让右下缩放胶囊与底部抽屉，支持一键逐级返回） */}
      {!zenMode && flowCallStack.length > 0 && resolvedFlow !== undefined && (
        <div
          data-testid="sequence-callstack-breadcrumb"
          style={{ left: `${getCanvasOverlayLeftInsetPx({ leftNavOpen, zenMode })}px` }}
          className={`fixed top-[52px] z-[28] flex max-w-[min(520px,calc(100vw-360px))] select-none items-center gap-1 rounded-full border px-3 py-1 font-mono text-[10.5px] shadow-md backdrop-blur-xl transition-[left] duration-150 ${
            isDark
              ? 'border-teal-500/35 bg-[#111827]/95 text-slate-200'
              : 'border-teal-500/35 bg-white/95 text-slate-800'
          }`}
        >
          <ArrowLeft className="h-3 w-3 shrink-0 text-teal-400" />
          {flowCallStack.map((fid, idx) => (
            <React.Fragment key={`${fid}_${idx}`}>
              <button
                type="button"
                onClick={() => {
                  pendingStackFlowIdRef.current = fid;
                  setFlowCallStack((prev) => prev.slice(0, idx));
                  setExpandedSubFlowKeys(new Set());
                  setActiveFlow(fid);
                }}
                className="max-w-[140px] truncate text-teal-400 hover:underline"
                title={tr(
                  `返回上级时序：${workspace.model.flows[fid]?.name ?? fid}`,
                  `Back to parent sequence: ${workspace.model.flows[fid]?.name ?? fid}`,
                )}
              >
                {workspace.model.flows[fid]?.name ?? fid}
              </button>
              <ChevronRight className="h-3 w-3 shrink-0 opacity-50" />
            </React.Fragment>
          ))}
          <span
            className="max-w-[180px] truncate font-semibold"
            title={resolvedFlow.name}
          >
            {resolvedFlow.name}
          </span>
        </div>
      )}

      {/* 空链路引导（Zen 模式下自动隐藏；左栏展开时自动向可视区居中避让） */}
      {!zenMode && (layout === null || layout.lifelines.length === 0) && (
        <div
          style={{
            // 与 ArchCanvas 空态卡同口径：132px 是旧面板中心，安全区中心应为 (44+264)/2 = 154px
            left: leftNavOpen
              ? `calc(50% + ${getCanvasSafeAreaCenterOffsetPx({ leftNavOpen, zenMode })}px)`
              : '50%',
          }}
          className={`fixed top-1/2 z-20 w-96 -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-5 text-center backdrop-blur-xl shadow-2xl transition-[left] ${
            isDark
              ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
              : 'border-slate-200 bg-white/95 text-slate-800'
          }`}
        >
          <div className="font-mono text-[11px] uppercase tracking-wider text-sky-400">
            Sequence Diagram
          </div>
          <div className="mt-1.5 text-sm font-semibold">
            {resolvedFlow === undefined
              ? tr('当前模型尚无业务链路', 'No business flows in model yet')
              : tr(
                  `链路「${resolvedFlow.name}」尚无调用步骤`,
                  `Flow "${resolvedFlow.name}" has no steps yet`,
                )}
          </div>
          <div className="mt-1 text-xs opacity-70">
            {resolvedFlow === undefined
              ? tr(
                  '先创建一条业务链路，再点击顶部「参与者」与「+ 消息」即可直接起草时序图。',
                  'Create a business flow first, then use "Participants" and "+ Message" to draft your sequence.',
                )
              : tr(
                  '点击「添加参与者」可直接挑选或新建服务/DB/MQ 生命线，再拖线或点「+ 消息」编排步骤。',
                  'Click "Add Participant" to pick or create lifelines, then drag between them or click "+ Message".',
                )}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {resolvedFlow === undefined ? (
              <button
                type="button"
                data-testid="seq-empty-create-flow-btn"
                onClick={() => {
                  const newFlowId = createFlow({ name: tr('新业务时序', 'New Business Flow') });
                  setActiveFlow(newFlowId);
                  if (!isTransientPreview && activeView?.kind === 'flow') {
                    updateActiveView(
                      (prev) => ({ ...prev, defaultFlowId: newFlowId }),
                      tr('绑定新建业务链路', 'Bind newly created flow'),
                    );
                  }
                  setParticipantPickerOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 font-mono text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{tr('新建业务链路并起草', 'Create Flow & Start Drafting')}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="seq-empty-add-participant-btn"
                  onClick={() => setParticipantPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 font-mono text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>{tr('添加参与者直接起草', 'Add Participant to Draft')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveFlow(resolvedFlow.id);
                    setFlowEditorOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-mono text-xs text-sky-400 hover:bg-sky-500/25"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>{tr('打开步骤编排', 'Open Orchestrator')}</span>
                </button>
              </>
            )}
            {isTransientPreview && (
              <button
                type="button"
                onClick={() => setSequencePreviewMode(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/50 px-3 py-1.5 font-mono text-xs hover:bg-slate-500/15"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>
                  {activeView?.kind === 'er'
                    ? tr('返回数据视图', 'Back to Data View')
                    : tr('返回架构图录制', 'Back to Architecture')}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
