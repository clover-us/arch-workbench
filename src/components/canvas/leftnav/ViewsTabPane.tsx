import { useMemo, useState } from 'react';
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  GitCommitHorizontal,
  GitMerge,
  KeyRound,
  Layers,
  LayoutGrid,
  Pencil,
  Plus,
  Send,
  Server,
  Shield,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildArchitectureViewTree,
  resolveArchitectureViewLevel,
  resolveDataModelKind,
  resolveViewDisplayName,
} from '../../../core/engine/viewRules';
import {
  buildDataViewSyncList,
  buildSequenceViewSyncTree,
  resolveEntityDomain,
  type ServiceSequenceGroup,
} from '../../../core/engine/viewSyncTree';
import type {
  DataModelKind,
  Entity,
  ViewDocument,
  ViewKind,
} from '../../../core/schema/types';
import { useWorkspaceStore } from '../../../store/useWorkspaceStore';
import { useI18n } from '../../../utils/i18n';
import { isImeComposing } from '../../../utils/ime';
import type { LeftNavPaneProps } from './navIcons';

type NewViewTemplateId =
  | 'architecture'
  | 'arch_l2'
  | 'er_relational'
  | 'er_cache'
  | 'er_event'
  | 'er_lineage'
  | 'flow';

interface ViewTreeRow {
  view: ViewDocument;
  depth: number;
}

function buildViewTree(
  views: Record<string, ViewDocument>,
  entities: Record<string, Entity>,
): ViewTreeRow[] {
  const allViews = Object.values(views).sort((a, b) => a.name.localeCompare(b.name));
  const rootViews = allViews.filter((v) => v.rootEntityId === undefined);
  const placed = new Set<string>();
  const rows: ViewTreeRow[] = [];

  const attachChildren = (parentView: ViewDocument, depth: number): void => {
    const childViews = allViews.filter(
      (v) =>
        !placed.has(v.id) &&
        v.rootEntityId !== undefined &&
        parentView.nodes[v.rootEntityId] !== undefined,
    );
    for (const cv of childViews) {
      placed.add(cv.id);
      rows.push({ view: cv, depth });
      if (depth < 2) {
        attachChildren(cv, depth + 1);
      }
    }
  };

  for (const rv of rootViews) {
    if (placed.has(rv.id)) continue;
    placed.add(rv.id);
    rows.push({ view: rv, depth: 0 });
    attachChildren(rv, 1);
  }

  for (const v of allViews) {
    if (!placed.has(v.id)) {
      placed.add(v.id);
      const hasParentEntity =
        v.rootEntityId !== undefined && entities[v.rootEntityId] !== undefined;
      rows.push({ view: v, depth: hasParentEntity ? 1 : 0 });
    }
  }
  return rows;
}

export function ViewsTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
  inputClass,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createView = useWorkspaceStore((s) => s.createView);
  const addEntityToView = useWorkspaceStore((s) => s.addEntityToView);
  const createModelEntity = useWorkspaceStore((s) => s.createModelEntity);
  const deleteView = useWorkspaceStore((s) => s.deleteView);
  const renameView = useWorkspaceStore((s) => s.renameView);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const openFlowSequenceView = useWorkspaceStore((s) => s.openFlowSequenceView);
  const setSequenceParticipantPickerOpen = useWorkspaceStore(
    (s) => s.setSequenceParticipantPickerOpen,
  );
  const openOrCreateEndpointFlow = useWorkspaceStore((s) => s.openOrCreateEndpointFlow);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);
  const { tr } = useI18n();

  const [newViewName, setNewViewName] = useState('');
  const [newViewTemplate, setNewViewTemplate] = useState<NewViewTemplateId>('architecture');
  const [newL2DomainId, setNewL2DomainId] = useState<string>('');
  const [newDataTargetId, setNewDataTargetId] = useState<string>('');
  const [newSeqFlowId, setNewSeqFlowId] = useState<string>('__new__');
  const [renamingViewId, setRenamingViewId] = useState<string | null>(null);
  const [renameViewDraft, setRenameViewDraft] = useState('');
  const [collapsedSeqServiceIds, setCollapsedSeqServiceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [collapsedSeqDomainKeys, setCollapsedSeqDomainKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [addingSeqServiceId, setAddingSeqServiceId] = useState<string | null>(null);
  const [newSvcSeqName, setNewSvcSeqName] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{
    kind: 'view' | 'flow';
    id: string;
    label: string;
  } | null>(null);

  const q = query.trim().toLowerCase();

  const archViewRows = useMemo(() => {
    const rows = buildArchitectureViewTree(workspace.model, workspace.views);
    if (q === '') return rows;
    return rows.filter((r) => {
      const resolvedName = resolveViewDisplayName(workspace.model, r.view).toLowerCase();
      return (
        resolvedName.includes(q) ||
        r.view.name.toLowerCase().includes(q) ||
        r.view.id.toLowerCase().includes(q) ||
        r.level.includes(q)
      );
    });
  }, [workspace.model, workspace.views, q]);

  const viewRows = useMemo(() => {
    const rows = buildViewTree(workspace.views, workspace.model.entities);
    if (q === '') return rows;
    return rows.filter((r) => {
      const resolvedName = resolveViewDisplayName(workspace.model, r.view).toLowerCase();
      return (
        resolvedName.includes(q) ||
        r.view.name.toLowerCase().includes(q) ||
        r.view.id.toLowerCase().includes(q) ||
        r.view.kind.toLowerCase().includes(q)
      );
    });
  }, [workspace.model, workspace.views, q]);

  const archRows: ViewTreeRow[] = archViewRows.map((r) => ({
    view: r.view,
    depth: r.depth,
  }));
  const dataRows = viewRows.filter((r) => r.view.kind === 'er');
  const firstFlow = Object.values(workspace.model.flows)[0];

  const dataSync = useMemo(
    () => buildDataViewSyncList(workspace.model, workspace.views),
    [workspace.model, workspace.views],
  );
  const filteredDataPlaceholders = dataSync.placeholders.filter(
    (ph) =>
      q === '' ||
      ph.entityName.toLowerCase().includes(q) ||
      ph.entityId.toLowerCase().includes(q) ||
      ph.badgeLabel.toLowerCase().includes(q) ||
      (ph.domainName?.toLowerCase().includes(q) ?? false),
  );

  const seqSync = useMemo(
    () => buildSequenceViewSyncTree(workspace.model, workspace.views),
    [workspace.model, workspace.views],
  );
  const filterServiceGroup = (grp: ServiceSequenceGroup): ServiceSequenceGroup | null => {
    if (q === '') return grp;
    const svcHit =
      grp.entityName.toLowerCase().includes(q) ||
      grp.entityId.toLowerCase().includes(q) ||
      (grp.domainName?.toLowerCase().includes(q) ?? false);
    if (svcHit) return grp;
    const items = grp.items.filter((it) => it.label.toLowerCase().includes(q));
    const unmodeledEndpoints = grp.unmodeledEndpoints.filter((ep) =>
      ep.name.toLowerCase().includes(q),
    );
    if (items.length === 0 && unmodeledEndpoints.length === 0) return null;
    return { ...grp, items, unmodeledEndpoints };
  };

  const filteredServiceSeqGroups = seqSync.serviceGroups
    .map(filterServiceGroup)
    .filter((g): g is ServiceSequenceGroup => g !== null);

  const filteredSeqDomainBuckets = seqSync.domainBuckets
    .map((bucket) => {
      if (q === '' || bucket.domainName.toLowerCase().includes(q)) {
        return bucket;
      }
      const groups = bucket.groups
        .map(filterServiceGroup)
        .filter((g): g is ServiceSequenceGroup => g !== null);
      if (groups.length === 0) return null;
      return { ...bucket, groups };
    })
    .filter((b): b is NonNullable<typeof b> => b !== null);

  const filteredGlobalSeqViews = seqSync.globalViews.filter(
    (v) => q === '' || v.name.toLowerCase().includes(q) || v.id.toLowerCase().includes(q),
  );
  const filteredGlobalFlows = seqSync.globalFlows.filter(
    (fl) => q === '' || fl.name.toLowerCase().includes(q) || fl.id.toLowerCase().includes(q),
  );

  const totalSeqCount =
    filteredServiceSeqGroups.reduce((acc, g) => acc + g.items.length, 0) +
    filteredGlobalSeqViews.length +
    filteredGlobalFlows.length;

  const confirmPendingDelete = (): void => {
    if (pendingDelete === null) return;
    if (pendingDelete.kind === 'view') {
      deleteView(pendingDelete.id);
    } else {
      deleteFlow(pendingDelete.id);
    }
    setPendingDelete(null);
  };

  const renderViewRow = ({ view, depth }: ViewTreeRow, preserveIndent: boolean) => {
    const active = view.id === activeViewId && !sequencePreviewMode;
    const archLevel =
      view.kind === 'architecture' ? resolveArchitectureViewLevel(workspace.model, view) : null;
    const isL2 = archLevel === 'l2';
    const isL3 = archLevel === 'l3';
    const isData = view.kind === 'er';
    const dataKind: DataModelKind | null = isData
      ? resolveDataModelKind(workspace.model, view)
      : null;
    const isSeq = view.kind === 'flow';

    const boundFlow = isSeq
      ? (view.defaultFlowId !== undefined ? workspace.model.flows[view.defaultFlowId] : undefined) ??
        firstFlow
      : undefined;

    const nodeCount = Object.keys(view.nodes).length;
    const badgeLabel = isSeq
      ? tr(`SEQ · ${boundFlow?.steps.length ?? 0}步`, `SEQ · ${boundFlow?.steps.length ?? 0}`)
      : dataKind === 'cache'
        ? tr(`CACHE · ${nodeCount}键`, `CACHE · ${nodeCount}`)
        : dataKind === 'event'
          ? tr(`EVENT · ${nodeCount}契约`, `EVENT · ${nodeCount}`)
          : dataKind === 'lineage'
            ? `LINEAGE · ${nodeCount}`
            : isData
              ? tr(`ER · ${nodeCount}表`, `ER · ${nodeCount}`)
              : isL3
                ? `L3 · ${nodeCount}`
                : isL2
                  ? `L2 · ${nodeCount}`
                  : `L1 · ${nodeCount}`;

    const liveViewName = resolveViewDisplayName(workspace.model, view);
    const displayName = isL3
      ? liveViewName.replace(/\s*·\s*L3\s*内部组件$/, '')
      : isL2
        ? liveViewName.replace(/\s*·\s*(?:L2\s*域架构|内部架构)$/, '')
        : liveViewName;
    const isRenaming = renamingViewId === view.id;
    const startRename = (): void => {
      setRenamingViewId(view.id);
      setRenameViewDraft(displayName);
    };
    const commitRename = (): void => {
      const trimmed = renameViewDraft.trim();
      setRenamingViewId(null);
      if (trimmed !== '' && trimmed !== displayName) {
        renameView(view.id, trimmed);
      }
    };

    const badgeTone = isSeq
      ? isDark
        ? 'bg-violet-500/18 text-violet-300'
        : 'bg-violet-100 text-violet-700'
      : dataKind === 'cache'
        ? isDark
          ? 'bg-rose-500/18 text-rose-300'
          : 'bg-rose-100 text-rose-700'
        : dataKind === 'event'
          ? isDark
            ? 'bg-emerald-500/18 text-emerald-300'
            : 'bg-emerald-100 text-emerald-700'
          : dataKind === 'lineage'
            ? isDark
              ? 'bg-teal-500/18 text-teal-300'
              : 'bg-teal-100 text-teal-700'
            : isData
              ? isDark
                ? 'bg-orange-500/18 text-orange-300'
                : 'bg-orange-100 text-orange-700'
              : isL3
                ? isDark
                  ? 'bg-indigo-500/18 text-indigo-300'
                  : 'bg-indigo-100 text-indigo-700'
                : isL2
                  ? isDark
                    ? 'bg-purple-500/18 text-purple-300'
                    : 'bg-purple-100 text-purple-700'
                  : isDark
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'bg-sky-100/90 text-sky-700';

    const rowIcon = isSeq ? (
      <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-violet-400" />
    ) : dataKind === 'cache' ? (
      <KeyRound className="h-3.5 w-3.5 shrink-0 text-rose-400" />
    ) : dataKind === 'event' ? (
      <Send className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
    ) : dataKind === 'lineage' ? (
      <GitMerge className="h-3.5 w-3.5 shrink-0 text-teal-400" />
    ) : isData ? (
      <Table2 className="h-3.5 w-3.5 shrink-0 text-orange-400" />
    ) : isL3 ? (
      <Box className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
    ) : isL2 ? (
      <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-purple-400" />
    ) : (
      <Layers className="h-3.5 w-3.5 shrink-0 text-sky-400" />
    );

    return (
      <div
        key={view.id}
        data-testid={`view-tree-row-${view.id}`}
        style={{ paddingLeft: `${preserveIndent ? depth * 14 + 4 : 4}px` }}
        className={`group flex items-center justify-between gap-1 overflow-hidden rounded-lg pr-1.5 transition ${
          isRenaming
            ? isDark
              ? 'bg-sky-500/[0.12] text-slate-100 ring-1 ring-sky-400/50'
              : 'bg-sky-50 text-slate-900 ring-1 ring-sky-400/70'
            : active
              ? 'bg-sky-500/15 text-sky-400'
              : isDark
                ? 'hover:bg-slate-800/70'
                : 'hover:bg-slate-100'
        }`}
      >
        {isRenaming ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1.5">
              {preserveIndent && depth > 0 && (
                <span className="font-mono text-[10px] opacity-40">↳</span>
              )}
              {rowIcon}
              <input
                data-testid="view-tree-rename-input"
                type="text"
                autoFocus
                value={renameViewDraft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setRenameViewDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setRenamingViewId(null);
                  }
                }}
                className={`min-w-0 flex-1 bg-transparent p-0 text-[11.5px] font-medium leading-tight outline-none selection:bg-sky-500/35 ${
                  isDark ? 'text-slate-100 placeholder:text-slate-500' : 'text-slate-900 placeholder:text-slate-400'
                }`}
              />
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitRename}
                className="rounded p-1 text-sky-400 transition hover:bg-sky-500/20"
                title={tr('确认重命名 (Enter)', 'Confirm Rename (Enter)')}
              >
                <Check className="h-3 w-3" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRenamingViewId(null)}
                className={`rounded p-1 transition ${
                  isDark
                    ? 'text-slate-400 hover:bg-white/[0.08] hover:text-slate-200'
                    : 'text-slate-500 hover:bg-slate-200/80 hover:text-slate-800'
                }`}
                title={tr('取消 (Esc)', 'Cancel (Esc)')}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setActiveView(view.id);
                if (isSeq) {
                  setActiveFlow(view.defaultFlowId ?? null);
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startRename();
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden py-1.5 pl-1.5 text-left"
            >
              {preserveIndent && depth > 0 && (
                <span className="shrink-0 font-mono text-[10px] opacity-40">↳</span>
              )}
              {rowIcon}
              <span
                className="min-w-0 flex-1 truncate text-[11.5px] font-medium"
                title={tr(`${displayName}（双击重命名）`, `${displayName} (Double-click to rename)`)}
              >
                {displayName}
              </span>
              {isData && view.rootEntityId !== undefined && (() => {
                const dom = resolveEntityDomain(workspace.model, view.rootEntityId);
                if (dom === null) return null;
                return (
                  <span
                    className={`max-w-[68px] shrink-0 truncate rounded px-1 py-0.5 font-mono text-[8.5px] leading-none ${
                      isDark
                        ? 'bg-purple-500/15 text-purple-300/85'
                        : 'bg-purple-100 text-purple-700'
                    }`}
                    title={tr(`所属业务域：${dom.domainName}`, `Domain: ${dom.domainName}`)}
                  >
                    {dom.domainName}
                  </span>
                );
              })()}
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid={`view-tree-rename-${view.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  startRename();
                }}
                className="rounded p-1 opacity-0 transition group-hover:opacity-60 hover:!bg-sky-500/15 hover:!text-sky-400 hover:!opacity-100"
                title={tr(`重命名 ${displayName}`, `Rename ${displayName}`)}
              >
                <Pencil className="h-3 w-3" />
              </button>
              <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-medium ${badgeTone}`}>
                {badgeLabel}
              </span>
              {Object.keys(workspace.views).length > 1 && (
                <>
                  {pendingDelete !== null &&
                  pendingDelete.kind === 'view' &&
                  pendingDelete.id === view.id ? (
                    <div className="flex shrink-0 items-center gap-0.5 rounded bg-rose-500/10 px-1 py-0.5">
                      <span className="text-[8.5px] font-medium text-rose-300">
                        {tr('不可撤销', 'Irreversible')}
                      </span>
                      <button
                        type="button"
                        onClick={confirmPendingDelete}
                        className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                      >
                        {tr('确认', 'Confirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDelete(null)}
                        className="rounded px-1 py-0.5 text-[9px] opacity-70 hover:bg-white/10"
                      >
                        {tr('取消', 'Cancel')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setPendingDelete({ kind: 'view', id: view.id, label: displayName })
                      }
                      className="rounded p-1 opacity-0 transition group-hover:opacity-60 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                      title={tr(
                        `删除视图 ${displayName}（需二次确认，删除后不可撤销）`,
                        `Delete view ${displayName} (irreversible, requires confirmation)`,
                      )}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  const domainEntities = Object.values(workspace.model.entities)
    .filter((e) => e.kind === 'domain')
    .sort((a, b) => a.name.localeCompare(b.name));
  const dbEntities = Object.values(workspace.model.entities)
    .filter((e) => e.kind === 'database')
    .sort((a, b) => a.name.localeCompare(b.name));
  const cacheEntities = Object.values(workspace.model.entities)
    .filter((e) => e.kind === 'cache')
    .sort((a, b) => a.name.localeCompare(b.name));
  const queueEntities = Object.values(workspace.model.entities)
    .filter((e) => e.kind === 'queue')
    .sort((a, b) => a.name.localeCompare(b.name));
  const allFlowsList = Object.values(workspace.model.flows).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const primaryL1ViewId = Object.values(workspace.views).find(
    (v) => v.kind === 'architecture' && resolveArchitectureViewLevel(workspace.model, v) === 'l1',
  )?.id;

  const effectiveL2DomainId =
    newL2DomainId === '__auto__'
      ? '__auto__'
      : newL2DomainId !== '' && workspace.model.entities[newL2DomainId]?.kind === 'domain'
        ? newL2DomainId
        : (domainEntities[0]?.id ?? '__auto__');

  const dataContainerCandidates =
    newViewTemplate === 'er_relational'
      ? dbEntities
      : newViewTemplate === 'er_cache'
        ? cacheEntities
        : newViewTemplate === 'er_event'
          ? queueEntities
          : [];
  const effectiveDataTargetId =
    newDataTargetId === '__auto__'
      ? '__auto__'
      : newDataTargetId !== '' &&
          dataContainerCandidates.some((e) => e.id === newDataTargetId)
        ? newDataTargetId
        : (dataContainerCandidates.find(
            (e) =>
              !Object.values(workspace.views).some(
                (v) => v.kind === 'er' && v.rootEntityId === e.id,
              ),
          )?.id ?? '__auto__');

  const effectiveSeqFlowId =
    newSeqFlowId === '__new__'
      ? '__new__'
      : workspace.model.flows[newSeqFlowId] !== undefined
        ? newSeqFlowId
        : '__new__';

  const handleCreateNewView = (): void => {
    const trimmedName = newViewName.trim();

    if (newViewTemplate === 'architecture') {
      const resolvedName =
        trimmedName !== ''
          ? trimmedName
          : archRows.length === 0
            ? tr('L1 系统上下文', 'L1 System Context')
            : tr(`专题架构图 ${archRows.length + 1}`, `Architecture View ${archRows.length + 1}`);
      createView({
        name: resolvedName,
        kind: 'architecture',
        autoPopulate: true,
      });
      setNewViewName('');
      return;
    }

    if (newViewTemplate === 'arch_l2') {
      let domId: string | undefined;
      let resolvedName = trimmedName;
      if (effectiveL2DomainId !== '__auto__') {
        const domEnt = workspace.model.entities[effectiveL2DomainId];
        if (domEnt !== undefined) {
          domId = domEnt.id;
          if (resolvedName === '') resolvedName = domEnt.name;
        }
      }
      if (domId === undefined) {
        resolvedName =
          resolvedName !== ''
            ? resolvedName
            : tr(`业务域 ${domainEntities.length + 1}`, `Domain ${domainEntities.length + 1}`);
        const createdDomId = createModelEntity({ kind: 'domain', name: resolvedName });
        if (createdDomId !== null) domId = createdDomId;
      }
      const opts: {
        name: string;
        kind: ViewKind;
        rootEntityId?: string;
        autoPopulate: boolean;
      } = {
        name: resolvedName || tr('L2 域架构', 'L2 Domain Architecture'),
        kind: 'architecture',
        autoPopulate: true,
      };
      if (domId !== undefined) opts.rootEntityId = domId;
      createView(opts);
      setNewViewName('');
      return;
    }

    if (
      newViewTemplate === 'er_relational' ||
      newViewTemplate === 'er_cache' ||
      newViewTemplate === 'er_event'
    ) {
      const dataModelKind: DataModelKind =
        newViewTemplate === 'er_cache'
          ? 'cache'
          : newViewTemplate === 'er_event'
            ? 'event'
            : 'relational';
      const containerKind =
        newViewTemplate === 'er_cache'
          ? 'cache'
          : newViewTemplate === 'er_event'
            ? 'queue'
            : 'database';
      const suffix =
        newViewTemplate === 'er_cache'
          ? tr('Cache 键空间', 'Cache Key-Space')
          : newViewTemplate === 'er_event'
            ? tr('Event 契约', 'Event Schema')
            : tr('ER 模型', 'ER Model');
      const defaultBase =
        newViewTemplate === 'er_cache'
          ? `Cache ${cacheEntities.length + 1}`
          : newViewTemplate === 'er_event'
            ? `Event Bus ${queueEntities.length + 1}`
            : `Database ${dbEntities.length + 1}`;

      let rootId: string | undefined;
      let resolvedName = trimmedName;
      if (effectiveDataTargetId !== '__auto__') {
        const existingContainer = workspace.model.entities[effectiveDataTargetId];
        if (existingContainer !== undefined) {
          rootId = existingContainer.id;
          if (resolvedName === '') resolvedName = `${existingContainer.name} · ${suffix}`;
        }
      }
      if (rootId === undefined) {
        const containerName = trimmedName !== '' ? trimmedName : defaultBase;
        const createdContainerId = createModelEntity({
          kind: containerKind,
          name: containerName,
        });
        if (createdContainerId !== null) {
          rootId = createdContainerId;
          if (primaryL1ViewId !== undefined) {
            addEntityToView(primaryL1ViewId, createdContainerId);
          }
        }
        if (resolvedName === '') resolvedName = `${containerName} · ${suffix}`;
      }

      const opts: {
        name: string;
        kind: ViewKind;
        dataModelKind: DataModelKind;
        rootEntityId?: string;
        autoPopulate: boolean;
      } = {
        name: resolvedName,
        kind: 'er',
        dataModelKind,
        autoPopulate: true,
      };
      if (rootId !== undefined) opts.rootEntityId = rootId;
      createView(opts);
      setNewViewName('');
      return;
    }

    if (newViewTemplate === 'er_lineage') {
      createView({
        name: trimmedName !== '' ? trimmedName : tr('跨存储数据血缘', 'Cross-Store Data Lineage'),
        kind: 'er',
        dataModelKind: 'lineage',
        autoPopulate: true,
      });
      setNewViewName('');
      return;
    }

    // Sequence 时序图：可绑定已有链路或自动新建同名业务链路并拉起参与者选择器
    let targetFlowId: string;
    let resolvedName = trimmedName;
    let createdNewFlow = false;
    if (effectiveSeqFlowId !== '__new__' && workspace.model.flows[effectiveSeqFlowId] !== undefined) {
      targetFlowId = effectiveSeqFlowId;
      if (resolvedName === '') {
        resolvedName =
          workspace.model.flows[effectiveSeqFlowId]?.name ?? tr('业务时序图', 'Sequence Diagram');
      }
    } else {
      resolvedName =
        resolvedName !== ''
          ? resolvedName
          : tr(`业务时序 ${allFlowsList.length + 1}`, `Sequence ${allFlowsList.length + 1}`);
      targetFlowId = createFlow({ name: resolvedName });
      createdNewFlow = true;
    }
    createView({
      name: resolvedName,
      kind: 'flow',
      defaultFlowId: targetFlowId,
    });
    if (createdNewFlow) {
      setSequenceParticipantPickerOpen(true);
    }
    setNewViewName('');
  };

  return (
    <div className="space-y-3">
      {/* 分组 1：架构视图（L1 -> L2 -> L3 下钻树） */}
      {archRows.length > 0 && (
        <div className="space-y-1">
          <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            {tr(`架构 (${archRows.length})`, `Architecture (${archRows.length})`)}
          </div>
          <div className="space-y-0.5">{archRows.map((row) => renderViewRow(row, true))}</div>
        </div>
      )}

      {/* 分组 2：数据视图（实心已建模视图 + 未建模存储容器虚线占位） */}
      {(dataRows.length > 0 || filteredDataPlaceholders.length > 0) && (
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1">
            <span className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
              {tr(`数据 (${dataRows.length})`, `Data (${dataRows.length})`)}
            </span>
            {filteredDataPlaceholders.length > 0 && (
              <span className={`font-mono text-[9.5px] ${mutedText}`}>
                {tr(`+${filteredDataPlaceholders.length} 待建模`, `+${filteredDataPlaceholders.length} unmodeled`)}
              </span>
            )}
          </div>
          <div className="space-y-0.5">
            {dataRows.map((row) => renderViewRow(row, false))}
            {filteredDataPlaceholders.map((ph) => {
              const phIcon =
                ph.entityKind === 'cache' ? (
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-rose-400/75" />
                ) : ph.entityKind === 'queue' ? (
                  <Send className="h-3.5 w-3.5 shrink-0 text-emerald-400/75" />
                ) : (
                  <Database className="h-3.5 w-3.5 shrink-0 text-orange-400/75" />
                );
              const phBadgeTone =
                ph.entityKind === 'cache'
                  ? isDark
                    ? 'border-rose-500/35 text-rose-300/85'
                    : 'border-rose-300 text-rose-600'
                  : ph.entityKind === 'queue'
                    ? isDark
                      ? 'border-emerald-500/35 text-emerald-300/85'
                      : 'border-emerald-300 text-emerald-600'
                    : isDark
                      ? 'border-orange-500/35 text-orange-300/85'
                      : 'border-orange-300 text-orange-600';
              return (
                <button
                  key={`virtual-data-${ph.entityId}`}
                  type="button"
                  data-testid={`virtual-data-view-${ph.entityId}`}
                  onClick={() => {
                    createView({
                      name: ph.suggestedViewName,
                      kind: 'er',
                      dataModelKind: ph.dataModelKind,
                      rootEntityId: ph.entityId,
                      autoPopulate: true,
                    });
                  }}
                  className={`group flex w-full items-center justify-between gap-1 overflow-hidden rounded-lg border border-dashed px-2 py-1.5 text-left transition ${
                    isDark
                      ? 'border-slate-700/80 text-slate-400 hover:border-sky-500/50 hover:bg-slate-800/60 hover:text-slate-200'
                      : 'border-slate-300 text-slate-500 hover:border-sky-400 hover:bg-slate-100 hover:text-slate-800'
                  }`}
                  title={tr(
                    `点击为「${ph.entityName}」创建 ${ph.badgeLabel} 数据建模视图（未点击前不写入空文件）`,
                    `Click to create ${ph.badgeLabel} data view for "${ph.entityName}" (no file created until clicked)`,
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                    {phIcon}
                    <span className="min-w-0 flex-1 truncate text-[11px]">{ph.entityName}</span>
                    {ph.domainName !== undefined && (
                      <span
                        className={`max-w-[68px] shrink-0 truncate rounded px-1 py-0.5 font-mono text-[8.5px] leading-none ${
                          isDark
                            ? 'bg-purple-500/15 text-purple-300/85'
                            : 'bg-purple-100 text-purple-700'
                        }`}
                        title={tr(`所属业务域：${ph.domainName}`, `Domain: ${ph.domainName}`)}
                      >
                        {ph.domainName}
                      </span>
                    )}
                  </span>
                  <span
                    className={`ml-1 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium ${phBadgeTone}`}
                  >
                    + {ph.badgeLabel}
                    {ph.childCount > 0 ? ` · ${ph.childCount}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 分组 3：时序视图（按架构 Service/Gateway 树形同步 + 接口按需生成 + 全局兼容） */}
      {(filteredServiceSeqGroups.length > 0 ||
        filteredGlobalSeqViews.length > 0 ||
        filteredGlobalFlows.length > 0) && (
        <div className="space-y-1">
          <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            {tr(`时序 (${totalSeqCount})`, `Sequences (${totalSeqCount})`)}
          </div>

          <div className="space-y-1">
            {(() => {
              const renderServiceGroup = (grp: ServiceSequenceGroup, nested: boolean) => {
                const hasChildren = grp.items.length > 0 || grp.unmodeledEndpoints.length > 0;
                const isAddingHere = addingSeqServiceId === grp.entityId;
                const isExpanded =
                  isAddingHere || (!collapsedSeqServiceIds.has(grp.entityId) && hasChildren);
                const toggleGroup = (): void => {
                  setCollapsedSeqServiceIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(grp.entityId)) next.delete(grp.entityId);
                    else next.add(grp.entityId);
                    return next;
                  });
                };

                const scopedTitle =
                  grp.domainName !== undefined
                    ? `${grp.domainName} / ${grp.entityName}`
                    : grp.entityName;

                return (
                  <div
                    key={`seq-svc-${grp.entityId}`}
                    data-testid={`seq-service-group-${grp.entityId}`}
                    className={`space-y-0.5 ${nested ? 'pl-2.5' : ''}`}
                  >
                    <div
                      className={`group flex items-center justify-between rounded-lg px-1.5 py-1 transition ${
                        isDark ? 'hover:bg-slate-800/60' : 'hover:bg-slate-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (hasChildren) {
                            toggleGroup();
                          } else {
                            setAddingSeqServiceId(isAddingHere ? null : grp.entityId);
                            setNewSvcSeqName('');
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        {hasChildren ? (
                          isExpanded ? (
                            <ChevronDown className="h-3 w-3 shrink-0 opacity-55" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0 opacity-55" />
                          )
                        ) : (
                          <span className="inline-block w-3 shrink-0" />
                        )}
                        {grp.entityKind === 'gateway' ? (
                          <Shield className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                        ) : (
                          <Server className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        )}
                        <span className="truncate text-[11px] font-medium" title={scopedTitle}>
                          {grp.entityName}
                        </span>
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {grp.items.length > 0 && (
                          <span
                            className={`rounded px-1 py-0.5 font-mono text-[9px] ${
                              isDark
                                ? 'bg-violet-500/15 text-violet-300'
                                : 'bg-violet-100 text-violet-700'
                            }`}
                          >
                            {grp.items.length}
                          </span>
                        )}
                        <button
                          type="button"
                          data-testid={`seq-service-add-${grp.entityId}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCollapsedSeqServiceIds((prev) => {
                              const next = new Set(prev);
                              next.delete(grp.entityId);
                              return next;
                            });
                            setAddingSeqServiceId(isAddingHere ? null : grp.entityId);
                            setNewSvcSeqName('');
                          }}
                          className={`rounded p-0.5 transition ${
                            isAddingHere
                              ? 'bg-sky-500/20 text-sky-400'
                              : 'opacity-55 hover:bg-sky-500/15 hover:text-sky-400 hover:opacity-100'
                          }`}
                          title={tr(
                            `在「${scopedTitle}」下新增接口时序图`,
                            `Add endpoint sequence under "${scopedTitle}"`,
                          )}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="space-y-0.5 pl-4">
                        {grp.items.map((item) => {
                          const itemActive =
                            (item.viewId !== undefined &&
                              item.viewId === activeViewId &&
                              !sequencePreviewMode) ||
                            (item.flowId !== undefined &&
                              item.flowId === activeFlowId &&
                              (sequencePreviewMode ||
                                workspace.views[activeViewId]?.kind === 'flow'));
                          return (
                            <div
                              key={item.key}
                              data-testid={`seq-service-item-${item.key}`}
                              className={`group flex items-center justify-between rounded-lg px-1.5 py-1 transition ${
                                itemActive
                                  ? 'bg-sky-500/15 text-sky-400'
                                  : isDark
                                    ? 'hover:bg-slate-800/70'
                                    : 'hover:bg-slate-100'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  if (item.flowId !== undefined) {
                                    openFlowSequenceView(item.flowId);
                                  } else if (item.viewId !== undefined) {
                                    setActiveView(item.viewId);
                                    setActiveFlow(null);
                                  }
                                }}
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              >
                                <span className="font-mono text-[10px] opacity-40">↳</span>
                                <GitCommitHorizontal className="h-3 w-3 shrink-0 text-violet-400" />
                                <span className="truncate text-[11px]" title={item.label}>
                                  {item.label}
                                </span>
                              </button>
                              <div className="flex shrink-0 items-center gap-1">
                                <span
                                  className={`rounded px-1 py-0.5 font-mono text-[9px] ${
                                    isDark
                                      ? 'bg-violet-500/18 text-violet-300'
                                      : 'bg-violet-100 text-violet-700'
                                  }`}
                                >
                                  {tr(`${item.stepCount}步`, `${item.stepCount}s`)}
                                </span>
                                {pendingDelete !== null &&
                                (pendingDelete.kind === 'view'
                                  ? pendingDelete.id === item.viewId
                                  : pendingDelete.id === item.flowId) ? (
                                  <div className="flex shrink-0 items-center gap-0.5 rounded bg-rose-500/10 px-1 py-0.5">
                                    <span className="text-[8.5px] font-medium text-rose-300">
                                      {tr('不可撤销', 'Irreversible')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={confirmPendingDelete}
                                      className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                                    >
                                      {tr('确认', 'Confirm')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setPendingDelete(null)}
                                      className="rounded px-1 py-0.5 text-[9px] opacity-70 hover:bg-white/10"
                                    >
                                      {tr('取消', 'Cancel')}
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (
                                        item.viewId !== undefined &&
                                        Object.keys(workspace.views).length > 1
                                      ) {
                                        setPendingDelete({
                                          kind: 'view',
                                          id: item.viewId,
                                          label: item.label,
                                        });
                                      } else if (item.flowId !== undefined) {
                                        setPendingDelete({
                                          kind: 'flow',
                                          id: item.flowId,
                                          label: item.label,
                                        });
                                      }
                                    }}
                                    className="rounded p-0.5 opacity-0 transition group-hover:opacity-60 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                                    title={tr(
                                      `删除时序 ${item.label}（需二次确认，删除后不可撤销）`,
                                      `Delete sequence ${item.label} (irreversible, requires confirmation)`,
                                    )}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {grp.unmodeledEndpoints.map((ep) => (
                          <button
                            key={`ep-seq-${ep.entityId}-${ep.memberId}`}
                            type="button"
                            data-testid={`virtual-seq-endpoint-${ep.memberId}`}
                            onClick={() => {
                              const fid = openOrCreateEndpointFlow(ep.entityId, ep.memberId);
                              if (fid !== null) openFlowSequenceView(fid);
                            }}
                            className={`flex w-full items-center justify-between rounded-lg border border-dashed px-1.5 py-1 text-left transition ${
                              isDark
                                ? 'border-slate-700/75 text-slate-400 hover:border-violet-500/50 hover:bg-slate-800/60 hover:text-slate-200'
                                : 'border-slate-300 text-slate-500 hover:border-violet-400 hover:bg-slate-100 hover:text-slate-800'
                            }`}
                            title={tr(
                              `点击为「${scopedTitle}」接口「${ep.name}」自动生成并打开交互时序图`,
                              `Click to generate and open sequence diagram for "${scopedTitle}" endpoint "${ep.name}"`,
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="font-mono text-[10px] opacity-40">↳</span>
                              <span className="truncate font-mono text-[10.5px]">{ep.name}</span>
                            </span>
                            <span
                              className={`ml-1 shrink-0 rounded border px-1 py-0.5 font-mono text-[8.5px] ${
                                isDark
                                  ? 'border-violet-500/35 text-violet-300/85'
                                  : 'border-violet-300 text-violet-600'
                              }`}
                            >
                              {tr('+ 时序', '+ Seq')}
                            </span>
                          </button>
                        ))}

                        {isAddingHere && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const label = newSvcSeqName.trim();
                              if (label === '') return;
                              const prefix =
                                grp.hasNameCollision === true && grp.domainName !== undefined
                                  ? `${grp.domainName} / ${grp.entityName}`
                                  : grp.entityName;
                              const newId = createFlow({
                                name: `${prefix} · ${label}`,
                                entryPoint: { entityId: grp.entityId },
                              });
                              openFlowSequenceView(newId);
                              setNewSvcSeqName('');
                              setAddingSeqServiceId(null);
                            }}
                            className="flex items-center gap-1 pt-0.5"
                          >
                            <input
                              type="text"
                              autoFocus
                              value={newSvcSeqName}
                              onChange={(e) => setNewSvcSeqName(e.target.value)}
                              onKeyDown={(e) => {
                                if (isImeComposing(e)) return;
                                if (e.key === 'Escape') {
                                  setAddingSeqServiceId(null);
                                }
                              }}
                              placeholder={tr('接口/时序名，如 POST /pay', 'Endpoint / sequence, e.g. POST /pay')}
                              className={`min-w-0 flex-1 rounded border px-1.5 py-1 text-[10.5px] outline-none ${inputClass}`}
                            />
                            <button
                              type="submit"
                              disabled={newSvcSeqName.trim() === ''}
                              className="shrink-0 rounded bg-violet-500 px-2 py-1 text-[10px] font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
                            >
                              {tr('创建', 'Create')}
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                );
              };

              // 若存在业务域，按「公共 / 顶层置顶 → 各业务域（可折叠） → 服务 → 接口/时序」三级展示
              if (seqSync.hasDomains) {
                return filteredSeqDomainBuckets.map((bucket) => {
                  const isDomainCollapsed =
                    q === '' && collapsedSeqDomainKeys.has(bucket.key);
                  const bucketSeqCount = bucket.groups.reduce((acc, g) => acc + g.items.length, 0);
                  const toggleDomain = (): void => {
                    setCollapsedSeqDomainKeys((prev) => {
                      const next = new Set(prev);
                      if (next.has(bucket.key)) next.delete(bucket.key);
                      else next.add(bucket.key);
                      return next;
                    });
                  };
                  return (
                    <div
                      key={`seq-domain-${bucket.key}`}
                      data-testid={`seq-domain-bucket-${bucket.key}`}
                      className="space-y-0.5"
                    >
                      <button
                        type="button"
                        onClick={toggleDomain}
                        className={`flex w-full items-center justify-between rounded-md px-1 py-1 text-left transition ${
                          isDark ? 'hover:bg-slate-800/50' : 'hover:bg-slate-100/90'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {isDomainCollapsed ? (
                            <ChevronRight className="h-3 w-3 shrink-0 opacity-55" />
                          ) : (
                            <ChevronDown className="h-3 w-3 shrink-0 opacity-55" />
                          )}
                          {bucket.isShared ? (
                            <Layers className="h-3 w-3 shrink-0 text-sky-400/80" />
                          ) : (
                            <LayoutGrid className="h-3 w-3 shrink-0 text-purple-400" />
                          )}
                          <span
                            className={`truncate text-[10.5px] font-semibold ${
                              bucket.isShared
                                ? mutedText
                                : isDark
                                  ? 'text-purple-200/90'
                                  : 'text-purple-800'
                            }`}
                          >
                            {bucket.isShared
                              ? tr(bucket.domainName, 'Shared / Top-Level')
                              : bucket.domainName}
                          </span>
                        </span>
                        <span className={`shrink-0 font-mono text-[9px] tabular-nums ${mutedText}`}>
                          {tr(`${bucket.groups.length} 服务`, `${bucket.groups.length} svc`)}
                          {bucketSeqCount > 0 ? ` · ${bucketSeqCount}` : ''}
                        </span>
                      </button>

                      {!isDomainCollapsed && (
                        <div className="space-y-0.5">
                          {bucket.groups.map((grp) => renderServiceGroup(grp, true))}
                        </div>
                      )}
                    </div>
                  );
                });
              }

              return filteredServiceSeqGroups.map((grp) => renderServiceGroup(grp, false));
            })()}
          </div>

          {(filteredGlobalSeqViews.length > 0 || filteredGlobalFlows.length > 0) && (
            <div className="space-y-0.5 pt-1">
              {filteredServiceSeqGroups.length > 0 && (
                <div className={`px-1 font-mono text-[9.5px] opacity-65 ${mutedText}`}>
                  {tr('全局时序', 'Global Sequences')}
                </div>
              )}
              {filteredGlobalSeqViews.map((gv) => renderViewRow({ view: gv, depth: 0 }, false))}
              {filteredGlobalFlows.map((fl) => {
                const flActive =
                  activeFlowId === fl.id &&
                  (sequencePreviewMode || workspace.views[activeViewId]?.kind === 'flow');
                return (
                  <div
                    key={`global-flow-${fl.id}`}
                    className={`group flex items-center justify-between rounded-lg px-2 py-1 transition ${
                      flActive
                        ? 'bg-sky-500/15 text-sky-400'
                        : isDark
                          ? 'hover:bg-slate-800/70'
                          : 'hover:bg-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        openFlowSequenceView(fl.id);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                      <span className="truncate text-[11px]" title={fl.name}>
                        {fl.name}
                      </span>
                    </button>
                    <span
                      className={`ml-1 shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-medium ${
                        isDark
                          ? 'bg-violet-500/18 text-violet-300'
                          : 'bg-violet-100 text-violet-700'
                      }`}
                    >
                      {tr(`SEQ · ${fl.steps.length}步`, `SEQ · ${fl.steps.length}`)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 内联新建视图（自动挂载底层模型实体并建立跨视图联动） */}
      <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
        <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
          {tr('新建视图', 'New View')}
        </div>
        <input
          type="text"
          value={newViewName}
          onChange={(e) => setNewViewName(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              handleCreateNewView();
            }
          }}
          placeholder={tr('视图名称（可留空自动命名）…', 'View name (optional, auto-named)…')}
          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
        />
        {newViewTemplate === 'arch_l2' && (
          <select
            data-testid="left-nav-new-l2-domain"
            value={effectiveL2DomainId}
            onChange={(e) => setNewL2DomainId(e.target.value)}
            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
          >
            <option value="__auto__">{tr('+ 自动新建业务域并挂载', '+ Auto-create & bind new domain')}</option>
            {domainEntities.map((dom) => (
              <option key={dom.id} value={dom.id}>
                {tr(`关联业务域：${dom.name}`, `Bind domain: ${dom.name}`)}
              </option>
            ))}
          </select>
        )}
        {(newViewTemplate === 'er_relational' ||
          newViewTemplate === 'er_cache' ||
          newViewTemplate === 'er_event') && (
          <select
            data-testid="left-nav-new-data-target"
            value={effectiveDataTargetId}
            onChange={(e) => setNewDataTargetId(e.target.value)}
            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
          >
            <option value="__auto__">
              {newViewTemplate === 'er_cache'
                ? tr('+ 自动新建缓存容器并联动架构', '+ Auto-create cache & link to arch')
                : newViewTemplate === 'er_event'
                  ? tr('+ 自动新建消息队列并联动架构', '+ Auto-create queue & link to arch')
                  : tr('+ 自动新建数据库并联动架构', '+ Auto-create database & link to arch')}
            </option>
            {dataContainerCandidates.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {tr(`关联容器：${ent.name}`, `Bind store: ${ent.name}`)}
              </option>
            ))}
          </select>
        )}
        {newViewTemplate === 'flow' && (
          <select
            data-testid="left-nav-new-seq-flow"
            value={effectiveSeqFlowId}
            onChange={(e) => setNewSeqFlowId(e.target.value)}
            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
          >
            <option value="__new__">{tr('+ 新建同名业务链路', '+ Create matching business flow')}</option>
            {allFlowsList.map((fl) => (
              <option key={fl.id} value={fl.id}>
                {tr(
                  `绑定已有链路：${fl.name} (${fl.steps.length}步)`,
                  `Bind flow: ${fl.name} (${fl.steps.length} steps)`,
                )}
              </option>
            ))}
          </select>
        )}
        {(newViewTemplate === 'architecture' || newViewTemplate === 'er_lineage') && (
          <div className={`px-0.5 text-[10px] leading-snug ${mutedText}`}>
            {newViewTemplate === 'architecture'
              ? tr(
                  '创建后自动挂载模型中已有服务、网关与存储并排版',
                  'Auto-populates existing services, gateways & stores with layout',
                )
              : tr(
                  '创建后自动挂载全部关系表、缓存键与事件契约',
                  'Auto-populates all tables, cache keys & event schemas',
                )}
          </div>
        )}
        <div className="flex items-center gap-1">
          <select
            data-testid="left-nav-new-view-template"
            value={newViewTemplate}
            onChange={(e) => {
              const v = e.target.value as NewViewTemplateId;
              setNewViewTemplate(v);
              setNewDataTargetId('');
            }}
            className={`min-w-0 flex-1 rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
          >
            <option value="architecture">{tr('L1 / 专题架构图 (Arch)', 'L1 / System Architecture (Arch)')}</option>
            <option value="arch_l2">{tr('L2 域架构视图 (Domain)', 'L2 Domain Architecture (Domain)')}</option>
            <option value="er_relational">{tr('ER 关系表模型', 'ER Relational Schema')}</option>
            <option value="er_cache">{tr('Cache Key-Space 模型', 'Cache Key-Space Model')}</option>
            <option value="er_event">{tr('Event Topic 契约模型', 'Event Topic Schema Model')}</option>
            <option value="er_lineage">{tr('Data Lineage 跨存储数据流', 'Data Lineage (Cross-Store)')}</option>
            <option value="flow">{tr('Sequence 时序图', 'Sequence Diagram')}</option>
          </select>
          <button
            type="button"
            data-testid="left-nav-new-view-submit"
            onClick={handleCreateNewView}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
          >
            <Plus className="h-3 w-3" />
            <span>{tr('创建', 'Create')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
