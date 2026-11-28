import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Boxes,
  Check,
  ChevronsLeft,
  Cpu,
  Database,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Home,
  Layers,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Radio,
  Route,
  Scale,
  Search,
  Server,
  Settings,
  Shapes,
  Shield,
  Table2,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type {
  AdrStatus,
  ArchitectureDecisionRecord,
  Entity,
  EntityKind,
  ViewDocument,
  ViewKind,
} from '../../core/schema/types';
import { useWorkspaceStore, type LeftNavTab } from '../../store/useWorkspaceStore';

export const DND_ENTITY_KIND_MIME = 'application/x-arch-entity-kind';
export const DND_EXISTING_ENTITY_MIME = 'application/x-arch-existing-entity';

interface PaletteTemplateItem {
  kind: EntityKind;
  title: string;
  badge: string;
  keywords: string;
  toneDark: {
    iconBg: string;
    iconBorder: string;
    iconText: string;
    badgeBg: string;
    badgeText: string;
  };
  toneLight: {
    iconBg: string;
    iconBorder: string;
    iconText: string;
    badgeBg: string;
    badgeText: string;
  };
}

const PALETTE_TEMPLATES: PaletteTemplateItem[] = [
  {
    kind: 'service',
    title: '业务服务',
    badge: 'Service',
    keywords: 'service microservice go java api 微服务 业务服务',
    toneDark: {
      iconBg: 'bg-sky-500/12',
      iconBorder: 'border-sky-500/35',
      iconText: 'text-sky-400',
      badgeBg: 'bg-sky-500/15',
      badgeText: 'text-sky-300',
    },
    toneLight: {
      iconBg: 'bg-sky-50',
      iconBorder: 'border-sky-200',
      iconText: 'text-sky-600',
      badgeBg: 'bg-sky-100/80',
      badgeText: 'text-sky-700',
    },
  },
  {
    kind: 'gateway',
    title: 'API 接入网关',
    badge: 'Gateway',
    keywords: 'gateway ingress envoy nginx 网关 接入',
    toneDark: {
      iconBg: 'bg-violet-500/12',
      iconBorder: 'border-violet-500/35',
      iconText: 'text-violet-400',
      badgeBg: 'bg-violet-500/15',
      badgeText: 'text-violet-300',
    },
    toneLight: {
      iconBg: 'bg-violet-50',
      iconBorder: 'border-violet-200',
      iconText: 'text-violet-600',
      badgeBg: 'bg-violet-100/80',
      badgeText: 'text-violet-700',
    },
  },
  {
    kind: 'database',
    title: 'PostgreSQL 数据库',
    badge: 'DB',
    keywords: 'database postgres mysql sql db 数据库 存储',
    toneDark: {
      iconBg: 'bg-emerald-500/12',
      iconBorder: 'border-emerald-500/35',
      iconText: 'text-emerald-400',
      badgeBg: 'bg-emerald-500/15',
      badgeText: 'text-emerald-300',
    },
    toneLight: {
      iconBg: 'bg-emerald-50',
      iconBorder: 'border-emerald-200',
      iconText: 'text-emerald-600',
      badgeBg: 'bg-emerald-100/80',
      badgeText: 'text-emerald-700',
    },
  },
  {
    kind: 'component',
    title: '内部核心组件',
    badge: 'Module',
    keywords: 'component module worker 内部 组件 模块',
    toneDark: {
      iconBg: 'bg-indigo-500/12',
      iconBorder: 'border-indigo-500/35',
      iconText: 'text-indigo-400',
      badgeBg: 'bg-indigo-500/15',
      badgeText: 'text-indigo-300',
    },
    toneLight: {
      iconBg: 'bg-indigo-50',
      iconBorder: 'border-indigo-200',
      iconText: 'text-indigo-600',
      badgeBg: 'bg-indigo-100/80',
      badgeText: 'text-indigo-700',
    },
  },
  {
    kind: 'cache',
    title: 'Redis 分布式缓存',
    badge: 'Cache',
    keywords: 'cache redis memcached 缓存 分布式',
    toneDark: {
      iconBg: 'bg-amber-500/12',
      iconBorder: 'border-amber-500/35',
      iconText: 'text-amber-400',
      badgeBg: 'bg-amber-500/15',
      badgeText: 'text-amber-300',
    },
    toneLight: {
      iconBg: 'bg-amber-50',
      iconBorder: 'border-amber-200',
      iconText: 'text-amber-600',
      badgeBg: 'bg-amber-100/80',
      badgeText: 'text-amber-700',
    },
  },
  {
    kind: 'queue',
    title: '消息队列 (MQ)',
    badge: 'Kafka',
    keywords: 'queue kafka mq rabbitmq event bus 消息队列 事件总线',
    toneDark: {
      iconBg: 'bg-yellow-500/12',
      iconBorder: 'border-yellow-500/35',
      iconText: 'text-yellow-400',
      badgeBg: 'bg-yellow-500/15',
      badgeText: 'text-yellow-300',
    },
    toneLight: {
      iconBg: 'bg-yellow-50',
      iconBorder: 'border-yellow-200',
      iconText: 'text-yellow-700',
      badgeBg: 'bg-yellow-100/80',
      badgeText: 'text-yellow-800',
    },
  },
  {
    kind: 'table',
    title: 'ER 数据表',
    badge: 'Table',
    keywords: 'table er schema column 数据表 字段',
    toneDark: {
      iconBg: 'bg-orange-500/12',
      iconBorder: 'border-orange-500/35',
      iconText: 'text-orange-400',
      badgeBg: 'bg-orange-500/15',
      badgeText: 'text-orange-300',
    },
    toneLight: {
      iconBg: 'bg-orange-50',
      iconBorder: 'border-orange-200',
      iconText: 'text-orange-600',
      badgeBg: 'bg-orange-100/80',
      badgeText: 'text-orange-700',
    },
  },
  {
    kind: 'domain',
    title: '业务域边界',
    badge: 'Domain',
    keywords: 'domain vpc namespace boundary 业务域 边界',
    toneDark: {
      iconBg: 'bg-rose-500/12',
      iconBorder: 'border-rose-500/35',
      iconText: 'text-rose-400',
      badgeBg: 'bg-rose-500/15',
      badgeText: 'text-rose-300',
    },
    toneLight: {
      iconBg: 'bg-rose-50',
      iconBorder: 'border-rose-200',
      iconText: 'text-rose-600',
      badgeBg: 'bg-rose-100/80',
      badgeText: 'text-rose-700',
    },
  },
  {
    kind: 'external',
    title: '第三方外部依赖',
    badge: '3rd',
    keywords: 'external third party vendor saas 第三方 外部依赖',
    toneDark: {
      iconBg: 'bg-slate-500/15',
      iconBorder: 'border-slate-500/35',
      iconText: 'text-slate-300',
      badgeBg: 'bg-slate-500/20',
      badgeText: 'text-slate-300',
    },
    toneLight: {
      iconBg: 'bg-slate-100',
      iconBorder: 'border-slate-300',
      iconText: 'text-slate-600',
      badgeBg: 'bg-slate-200/80',
      badgeText: 'text-slate-700',
    },
  },
];

function renderKindIcon(kind: EntityKind): React.ReactNode {
  const cls = 'h-4 w-4 shrink-0';
  switch (kind) {
    case 'gateway':
      return <Shield className={cls} />;
    case 'service':
      return <Server className={cls} />;
    case 'component':
      return <Box className={cls} />;
    case 'database':
      return <Database className={cls} />;
    case 'cache':
      return <Zap className={cls} />;
    case 'queue':
      return <Radio className={cls} />;
    case 'table':
      return <Table2 className={cls} />;
    case 'domain':
      return <LayoutGrid className={cls} />;
    case 'external':
      return <Globe className={cls} />;
  }
}

const ENTITY_KIND_LABELS: Record<EntityKind, string> = {
  domain: 'Domain 业务域',
  gateway: 'Gateway 网关',
  service: 'Service 服务',
  component: 'Component 组件',
  database: 'Database 数据库',
  cache: 'Cache 缓存',
  queue: 'Queue 消息队列',
  table: 'Table 数据表',
  external: 'External 外部系统',
};

const ADR_STATUS_STYLES: Record<AdrStatus, string> = {
  accepted: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  proposed: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  deprecated: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
  superseded: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
};

interface ViewTreeRow {
  view: ViewDocument;
  depth: number;
}

function buildViewTree(views: Record<string, ViewDocument>, entities: Record<string, Entity>): ViewTreeRow[] {
  const allViews = Object.values(views).sort((a, b) => a.name.localeCompare(b.name));
  const rootViews = allViews.filter((v) => v.rootEntityId === undefined);
  const childViews = allViews.filter((v) => v.rootEntityId !== undefined);
  const placed = new Set<string>();
  const rows: ViewTreeRow[] = [];

  const attachChildren = (parentView: ViewDocument, depth: number): void => {
    for (const child of childViews) {
      if (placed.has(child.id)) continue;
      if (child.rootEntityId !== undefined && parentView.nodes[child.rootEntityId] !== undefined) {
        placed.add(child.id);
        rows.push({ view: child, depth });
        attachChildren(child, depth + 1);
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
      const hasParentEntity = v.rootEntityId !== undefined && entities[v.rootEntityId] !== undefined;
      rows.push({ view: v, depth: hasParentEntity ? 1 : 0 });
    }
  }
  return rows;
}

interface EntityTreeRow {
  entity: Entity;
  depth: number;
}

/** 沿 parentId 构建安全层级树，强制维护 visited 防环 */
function buildEntityTree(entities: Entity[]): EntityTreeRow[] {
  const byId = new Map<string, Entity>();
  for (const e of entities) byId.set(e.id, e);

  const childrenMap = new Map<string, Entity[]>();
  const roots: Entity[] = [];
  for (const e of entities) {
    if (e.parentId !== undefined && byId.has(e.parentId) && e.parentId !== e.id) {
      const list = childrenMap.get(e.parentId) ?? [];
      list.push(e);
      childrenMap.set(e.parentId, list);
    } else {
      roots.push(e);
    }
  }

  const visited = new Set<string>();
  const rows: EntityTreeRow[] = [];
  const visit = (ent: Entity, depth: number): void => {
    if (visited.has(ent.id)) return;
    visited.add(ent.id);
    rows.push({ entity: ent, depth });
    const kids = (childrenMap.get(ent.id) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    for (const k of kids) {
      visit(k, depth + 1);
    }
  };

  for (const r of roots.sort((a, b) => a.name.localeCompare(b.name))) {
    visit(r, 0);
  }
  // 防环兜底：若有成环孤岛实体，仍平铺展示
  for (const e of entities) {
    if (!visited.has(e.id)) {
      visit(e, 0);
    }
  }
  return rows;
}

export function LeftNavRail() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const leftNavTab = useWorkspaceStore((s) => s.leftNavTab);
  const editingAdrId = useWorkspaceStore((s) => s.editingAdrId);
  const pendingAdrLinkEntityId = useWorkspaceStore((s) => s.pendingAdrLinkEntityId);
  const activeAdrHighlightId = useWorkspaceStore((s) => s.activeAdrHighlightId);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const theme = useWorkspaceStore((s) => s.theme);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const closeLeftNav = useWorkspaceStore((s) => s.closeLeftNav);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const openSettings = useWorkspaceStore((s) => s.openSettings);

  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createView = useWorkspaceStore((s) => s.createView);
  const deleteView = useWorkspaceStore((s) => s.deleteView);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const addEntityToActiveView = useWorkspaceStore((s) => s.addEntityToActiveView);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);

  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);

  const upsertAdr = useWorkspaceStore((s) => s.upsertAdr);
  const deleteAdr = useWorkspaceStore((s) => s.deleteAdr);
  const openAdrEditor = useWorkspaceStore((s) => s.openAdrEditor);
  const setActiveAdrHighlight = useWorkspaceStore((s) => s.setActiveAdrHighlight);

  const [query, setQuery] = useState('');
  const [entityDisplayMode, setEntityDisplayMode] = useState<'kind' | 'tree'>('kind');
  const [newViewName, setNewViewName] = useState('');
  const [newViewKind, setNewViewKind] = useState<ViewKind>('architecture');
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCrit, setNewFlowCrit] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [adrStatusFilter, setAdrStatusFilter] = useState<'all' | AdrStatus>('all');

  // ADR 表单草稿态
  const [adrId, setAdrId] = useState('');
  const [adrTitle, setAdrTitle] = useState('');
  const [adrStatus, setAdrStatus] = useState<AdrStatus>('proposed');
  const [adrDate, setAdrDate] = useState('');
  const [adrDeciders, setAdrDeciders] = useState('');
  const [adrContext, setAdrContext] = useState('');
  const [adrDecision, setAdrDecision] = useState('');
  const [adrConsequences, setAdrConsequences] = useState('');
  const [adrEntityIds, setAdrEntityIds] = useState<string[]>([]);
  const [adrError, setAdrError] = useState<string | null>(null);

  // 当 editingAdrId 切换时同步填充 ADR 编辑表单
  useEffect(() => {
    setAdrError(null);
    if (editingAdrId === null) return;
    if (editingAdrId === '__new__') {
      const existing = Object.keys(workspace.model.adrs ?? {});
      let seq = existing.length + 1;
      let candidate = `adr_${String(seq).padStart(3, '0')}`;
      while (workspace.model.adrs?.[candidate] !== undefined) {
        seq += 1;
        candidate = `adr_${String(seq).padStart(3, '0')}`;
      }
      setAdrId(candidate);
      setAdrTitle('');
      setAdrStatus('proposed');
      setAdrDate(new Date().toISOString().slice(0, 10));
      setAdrDeciders('');
      setAdrContext('');
      setAdrDecision('');
      setAdrConsequences('');
      setAdrEntityIds(pendingAdrLinkEntityId !== null ? [pendingAdrLinkEntityId] : []);
      return;
    }
    const existingAdr = workspace.model.adrs?.[editingAdrId];
    if (existingAdr !== undefined) {
      setAdrId(existingAdr.id);
      setAdrTitle(existingAdr.title);
      setAdrStatus(existingAdr.status);
      setAdrDate(existingAdr.date);
      setAdrDeciders((existingAdr.deciders ?? []).join(', '));
      setAdrContext(existingAdr.context);
      setAdrDecision(existingAdr.decision);
      setAdrConsequences(existingAdr.consequences ?? '');
      setAdrEntityIds([...(existingAdr.entityIds ?? [])]);
    }
  }, [editingAdrId, pendingAdrLinkEntityId, workspace.model.adrs]);

  const activeView = workspace.views[activeViewId];
  const q = query.trim().toLowerCase();

  const viewRows = useMemo(() => {
    const rows = buildViewTree(workspace.views, workspace.model.entities);
    if (q === '') return rows;
    return rows.filter(
      (r) =>
        r.view.name.toLowerCase().includes(q) ||
        r.view.id.toLowerCase().includes(q) ||
        r.view.kind.toLowerCase().includes(q),
    );
  }, [workspace.views, workspace.model.entities, q]);

  const filteredEntities = useMemo(() => {
    const list = Object.values(workspace.model.entities).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    if (q === '') return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        e.kind.toLowerCase().includes(q) ||
        (e.tech ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }, [workspace.model.entities, q]);

  const entityTreeRows = useMemo(() => buildEntityTree(filteredEntities), [filteredEntities]);

  const groupedEntities = useMemo(() => {
    const map = new Map<EntityKind, Entity[]>();
    for (const ent of filteredEntities) {
      const list = map.get(ent.kind) ?? [];
      list.push(ent);
      map.set(ent.kind, list);
    }
    return Array.from(map.entries());
  }, [filteredEntities]);

  const flowGroups = useMemo(() => {
    const map = new Map<string, Array<(typeof workspace.model.flows)[string]>>();
    for (const flow of Object.values(workspace.model.flows)) {
      if (
        q !== '' &&
        !flow.name.toLowerCase().includes(q) &&
        !flow.id.toLowerCase().includes(q) &&
        !(flow.category ?? '').toLowerCase().includes(q)
      ) {
        continue;
      }
      const cat = flow.category ?? '未分组';
      const list = map.get(cat) ?? [];
      list.push(flow);
      map.set(cat, list);
    }
    return Array.from(map.entries());
  }, [workspace.model.flows, q]);

  const allAdrs = useMemo(
    () =>
      Object.values(workspace.model.adrs ?? {}).sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      ),
    [workspace.model.adrs],
  );

  const hasProposedAdr = useMemo(
    () => allAdrs.some((a) => a.status === 'proposed'),
    [allAdrs],
  );

  const filteredAdrs = useMemo(() => {
    return allAdrs.filter((adr) => {
      if (adrStatusFilter !== 'all' && adr.status !== adrStatusFilter) return false;
      if (q === '') return true;
      return (
        adr.id.toLowerCase().includes(q) ||
        adr.title.toLowerCase().includes(q) ||
        adr.decision.toLowerCase().includes(q) ||
        adr.context.toLowerCase().includes(q)
      );
    });
  }, [allAdrs, adrStatusFilter, q]);

  if (zenMode) return null;

  const isDark = theme === 'dark';
  const railClass = isDark
    ? 'bg-[#0D131F]/95 border-[#1F2937] text-slate-400'
    : 'bg-slate-100/95 border-slate-200 text-slate-500';
  const panelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/45'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-[#1F2937] bg-[#0B0F17] text-slate-100 placeholder:text-slate-500 focus:border-sky-500'
    : 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-sky-500';

  const navItems: Array<{
    id: LeftNavTab;
    label: string;
    icon: React.ReactNode;
    dot?: boolean;
  }> = [
    { id: 'palette', label: '实体模型组件库 (拖入画布)', icon: <Shapes className="h-4 w-4" /> },
    { id: 'views', label: '视图树 (Views)', icon: <Layers className="h-4 w-4" /> },
    { id: 'entities', label: '已有模型实体 (Entities)', icon: <Boxes className="h-4 w-4" /> },
    { id: 'flows', label: '业务链路 (Flows)', icon: <Route className="h-4 w-4" /> },
    {
      id: 'adrs',
      label: '架构决策 (ADRs)',
      icon: <Scale className="h-4 w-4" />,
      dot: hasProposedAdr,
    },
  ];

  const handleSaveAdr = (): void => {
    const decidersList = adrDeciders
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const payload: ArchitectureDecisionRecord = {
      id: adrId.trim(),
      title: adrTitle.trim(),
      status: adrStatus,
      date: adrDate.trim() || new Date().toISOString().slice(0, 10),
      context: adrContext.trim(),
      decision: adrDecision.trim(),
    };
    if (decidersList.length > 0) payload.deciders = decidersList;
    if (adrConsequences.trim() !== '') payload.consequences = adrConsequences.trim();
    if (adrEntityIds.length > 0) payload.entityIds = adrEntityIds;

    const res = upsertAdr(payload);
    if (!res.ok) {
      setAdrError(res.error ?? '保存失败');
      return;
    }
    setAdrError(null);
    openAdrEditor(null);
    setActiveAdrHighlight(payload.id);
  };

  const panelBottomPx = drawerOpen ? drawerHeight + 28 : 28;
  const tabHeaderLabel: Record<LeftNavTab, string> = {
    views: `视图 (${Object.keys(workspace.views).length})`,
    palette: `系统架构实体 (${PALETTE_TEMPLATES.length})`,
    entities: `实体 (${Object.keys(workspace.model.entities).length})`,
    flows: `链路 (${Object.keys(workspace.model.flows).length})`,
    adrs: `决策 ADR (${allAdrs.length})`,
  };

  return (
    <>
      {/* 左侧一列常驻极窄图标导航栏（44px Activity Rail） */}
      <nav
        data-testid="left-nav-rail"
        aria-label="主导航栏"
        className={`fixed bottom-[28px] left-0 top-0 z-[35] flex w-[44px] flex-col items-center justify-between border-r py-2 select-none backdrop-blur-md ${railClass}`}
      >
        <div className="flex w-full flex-col items-center gap-1">
          <button
            type="button"
            onClick={goHome}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="返回项目主页 (Projects Hub)"
          >
            <Home className="h-4 w-4" />
          </button>

          <div className={`my-1 h-px w-5 ${isDark ? 'bg-slate-800' : 'bg-slate-300'}`} />

          {navItems.map((item) => {
            const active = leftNavOpen && leftNavTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`left-nav-btn-${item.id}`}
                onClick={() => selectLeftNavTab(item.id)}
                className={`relative flex h-9 w-full items-center justify-center transition ${
                  active
                    ? 'text-sky-400'
                    : isDark
                      ? 'hover:bg-slate-800/70 hover:text-slate-100'
                      : 'hover:bg-slate-200/80 hover:text-slate-900'
                }`}
                title={item.label}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-sky-400" />
                )}
                {item.icon}
                {item.dot === true && (
                  <span className="absolute right-2.5 top-2 h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex w-full flex-col items-center gap-1">
          <button
            type="button"
            onClick={openMcpConfig}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="本地 MCP Server 配置"
          >
            <Cpu className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => openSettings('appearance')}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="设置中心"
          >
            <Settings className="h-4 w-4" />
          </button>
          <div className={`my-0.5 h-px w-5 ${isDark ? 'bg-slate-800' : 'bg-slate-300'}`} />
          <button
            type="button"
            data-testid="left-nav-toggle"
            onClick={toggleLeftNav}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              leftNavOpen
                ? 'bg-sky-500/15 text-sky-400'
                : isDark
                  ? 'hover:bg-slate-800 hover:text-slate-100'
                  : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title={leftNavOpen ? '收起导航面板 ([)' : '展开导航面板 ([)'}
          >
            {leftNavOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
        </div>
      </nav>

      {/* 默认收起、点击展开的 260px 毛玻璃悬浮面板（绝不挤压画布 flex 坐标） */}
      {leftNavOpen && (
        <aside
          data-testid="left-nav-panel"
          style={{ bottom: `${panelBottomPx}px` }}
          className={`fixed left-[44px] top-0 z-[34] flex w-[264px] flex-col border-r backdrop-blur-xl ${panelClass}`}
        >
          {/* 面板顶栏 */}
          <div className={`flex h-11 shrink-0 items-center justify-between border-b px-3 ${borderClass}`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-sans text-[12.5px] font-semibold tracking-tight">
                {tabHeaderLabel[leftNavTab]}
              </span>
              {leftNavTab === 'palette' && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                    isDark
                      ? 'bg-violet-500/20 text-violet-300'
                      : 'bg-violet-100 text-violet-700'
                  }`}
                >
                  拖放
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {leftNavTab === 'entities' && (
                <button
                  type="button"
                  onClick={() => {
                    const vp = useWorkspaceStore.getState().viewports[activeViewId] ?? {
                      x: 100,
                      y: 80,
                      zoom: 1,
                    };
                    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                    const wx = (vw / 2 - vp.x) / vp.zoom - 110;
                    const wy = (vh / 2 - vp.y) / vp.zoom - 45;
                    createEntityAtPosition(activeView?.kind === 'er' ? 'table' : 'service', wx, wy);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title="在画布中心快速新建实体（也可按 N 选择类型）"
                >
                  <Plus className="h-3 w-3" />
                  <span>新建</span>
                </button>
              )}
              {leftNavTab === 'adrs' && editingAdrId === null && (
                <button
                  type="button"
                  onClick={() => openAdrEditor('__new__')}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title="新建架构决策记录 ADR"
                >
                  <Plus className="h-3 w-3" />
                  <span>新建</span>
                </button>
              )}
              <button
                type="button"
                onClick={closeLeftNav}
                className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
                title="收起面板 ([)"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 实时过滤输入（ADR 编辑态隐藏） */}
          {!(leftNavTab === 'adrs' && editingAdrId !== null) && (
            <div className={`border-b px-2.5 py-2 ${borderClass}`}>
              <div className="relative flex items-center">
                <Search className={`pointer-events-none absolute left-2.5 h-3.5 w-3.5 ${mutedText}`} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={leftNavTab === 'palette' ? '筛选实体原语…' : '快速过滤名称 / ID…'}
                  className={`w-full rounded-lg border py-1.5 pl-8 pr-6 text-[11.5px] outline-none ${inputClass}`}
                />
                {query !== '' && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 rounded p-0.5 opacity-60 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 主列表 / 编辑器内容区 */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2 text-xs">
            {/* 1. 视图树 */}
            {leftNavTab === 'views' && (
              <div className="space-y-2">
                <div className="space-y-0.5">
                  {viewRows.map(({ view, depth }) => {
                    const active = view.id === activeViewId;
                    const nodeCount = Object.keys(view.nodes).length;
                    return (
                      <div
                        key={view.id}
                        style={{ paddingLeft: `${depth * 14 + 4}px` }}
                        className={`group flex items-center justify-between rounded-lg pr-1 transition ${
                          active
                            ? 'bg-sky-500/15 text-sky-400'
                            : isDark
                              ? 'hover:bg-slate-800/70'
                              : 'hover:bg-slate-100'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveView(view.id)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1.5 text-left"
                        >
                          {depth > 0 && <span className="font-mono text-[10px] opacity-40">↳</span>}
                          <span className="truncate text-[11.5px] font-medium">{view.name}</span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="rounded bg-slate-500/15 px-1 py-0.5 font-mono text-[9px] uppercase opacity-70">
                            {view.kind === 'architecture' ? 'ARCH' : view.kind.toUpperCase()} · {nodeCount}
                          </span>
                          {Object.keys(workspace.views).length > 1 && (
                            <button
                              type="button"
                              onClick={() => deleteView(view.id)}
                              className="rounded p-1 opacity-0 transition group-hover:opacity-60 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                              title={`删除视图 ${view.name}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 内联新建视图 */}
                <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
                  <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                    新建视图
                  </div>
                  <input
                    type="text"
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    placeholder="视图名称…"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                  <div className="flex items-center gap-1">
                    <select
                      value={newViewKind}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'architecture' || v === 'er' || v === 'flow') setNewViewKind(v);
                      }}
                      className={`flex-1 rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    >
                      <option value="architecture">Architecture</option>
                      <option value="er">ER Schema</option>
                      <option value="flow">Flow View</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        if (newViewName.trim() === '') return;
                        createView({ name: newViewName.trim(), kind: newViewKind });
                        setNewViewName('');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                    >
                      <Plus className="h-3 w-3" />
                      <span>创建</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 1B. 系统架构实体原语（单列横条卡片，拖拽放至画布或单击居中新建） */}
            {leftNavTab === 'palette' && (() => {
              const filteredTemplates = PALETTE_TEMPLATES.filter(
                (t) =>
                  q === '' ||
                  t.title.toLowerCase().includes(q) ||
                  t.badge.toLowerCase().includes(q) ||
                  t.keywords.toLowerCase().includes(q) ||
                  t.kind.toLowerCase().includes(q),
              );
              const handleQuickClickCreate = (kind: EntityKind): void => {
                const vp = useWorkspaceStore.getState().viewports[activeViewId] ?? {
                  x: 100,
                  y: 80,
                  zoom: 1,
                };
                const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                const wx = (vw / 2 - vp.x) / vp.zoom - 110;
                const wy = (vh / 2 - vp.y) / vp.zoom - 45;
                createEntityAtPosition(kind, wx, wy);
              };

              return (
                <div className="space-y-1.5 py-0.5" data-testid="left-nav-palette">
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
                          <span className="truncate text-[12px] font-medium">
                            {tpl.title}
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
                  {filteredTemplates.length === 0 && (
                    <div className={`py-6 text-center text-[11px] ${mutedText}`}>
                      未找到匹配的实体原语
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 2. 全模型实体池（支持一键放入/移出当前视图，并可直接拖入画布） */}
            {leftNavTab === 'entities' && (
              <div className="space-y-2">
                <div className={`flex items-center justify-between text-[10px] ${mutedText}`}>
                  <span>视图内 {Object.keys(activeView?.nodes ?? {}).length} / 模型 {Object.keys(workspace.model.entities).length}</span>
                  <div className={`inline-flex rounded border p-0.5 font-mono ${borderClass}`}>
                    <button
                      type="button"
                      onClick={() => setEntityDisplayMode('kind')}
                      className={`rounded px-1.5 py-0.5 ${
                        entityDisplayMode === 'kind' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      类型
                    </button>
                    <button
                      type="button"
                      onClick={() => setEntityDisplayMode('tree')}
                      className={`rounded px-1.5 py-0.5 ${
                        entityDisplayMode === 'tree' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      层级
                    </button>
                  </div>
                </div>

                {entityDisplayMode === 'kind' ? (
                  <div className="space-y-2.5">
                    {groupedEntities.map(([kind, ents]) => (
                      <div key={kind}>
                        <div className={`mb-1 flex items-center gap-1.5 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: ENTITY_ACCENT_COLORS[kind] }}
                          />
                          <span>{ENTITY_KIND_LABELS[kind]}</span>
                          <span className="opacity-60">({ents.length})</span>
                        </div>
                        <div className="space-y-0.5">
                          {ents.map((ent) => {
                            const inView = activeView?.nodes[ent.id] !== undefined;
                            const isSel = selectedEntityId === ent.id;
                            return (
                              <div
                                key={ent.id}
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                                  e.dataTransfer.setData('text/plain', ent.id);
                                  e.dataTransfer.effectAllowed = 'copyMove';
                                }}
                                className={`group flex cursor-grab items-center justify-between rounded-md px-1.5 py-1 transition active:cursor-grabbing ${
                                  isSel
                                    ? 'bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'hover:bg-slate-800/70'
                                      : 'hover:bg-slate-100'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (inView) focusEntityInWorkspace(ent.id, false);
                                    else addEntityToActiveView(ent.id);
                                  }}
                                  className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                                    inView ? '' : 'opacity-55'
                                  }`}
                                  title={
                                    inView
                                      ? `点击聚焦 ${ent.name} (${ent.id})`
                                      : `未在当前视图显示，点击放入画布 (${ent.id})`
                                  }
                                >
                                  <span
                                    className="h-3 w-[3px] shrink-0 rounded-full"
                                    style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                                  />
                                  <span className="truncate text-[11.5px]">{ent.name}</span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5">
                                  {inView ? (
                                    <button
                                      type="button"
                                      onClick={() => removeEntityFromActiveView(ent.id)}
                                      className="rounded p-1 opacity-0 transition group-hover:opacity-65 hover:!bg-amber-500/15 hover:!text-amber-400 hover:!opacity-100"
                                      title="仅从当前视图隐藏（不删除模型实体）"
                                    >
                                      <EyeOff className="h-3 w-3" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => addEntityToActiveView(ent.id)}
                                      className="inline-flex items-center gap-0.5 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-400 hover:bg-sky-500/25"
                                      title="放入当前画布视图（仅脏标当前 .view.yaml）"
                                    >
                                      <Plus className="h-2.5 w-2.5" />
                                      <span>放入</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {entityTreeRows.map(({ entity: ent, depth }) => {
                      const inView = activeView?.nodes[ent.id] !== undefined;
                      const isSel = selectedEntityId === ent.id;
                      return (
                        <div
                          key={ent.id}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                            e.dataTransfer.setData('text/plain', ent.id);
                            e.dataTransfer.effectAllowed = 'copyMove';
                          }}
                          style={{ paddingLeft: `${depth * 12 + 4}px` }}
                          className={`group flex cursor-grab items-center justify-between rounded-md py-1 pr-1 transition active:cursor-grabbing ${
                            isSel
                              ? 'bg-sky-500/15 text-sky-400'
                              : isDark
                                ? 'hover:bg-slate-800/70'
                                : 'hover:bg-slate-100'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (inView) focusEntityInWorkspace(ent.id, false);
                              else addEntityToActiveView(ent.id);
                            }}
                            className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                              inView ? '' : 'opacity-55'
                            }`}
                          >
                            <span
                              className="h-3 w-[3px] shrink-0 rounded-full"
                              style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                            />
                            <span className="truncate text-[11.5px]">{ent.name}</span>
                          </button>
                          {inView ? (
                            <Eye className="h-3 w-3 shrink-0 text-emerald-400/60" />
                          ) : (
                            <button
                              type="button"
                              onClick={() => addEntityToActiveView(ent.id)}
                              className="rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 font-mono text-[9.5px] text-sky-400 hover:bg-sky-500/25"
                            >
                              +放入
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. 业务链路列表 */}
            {leftNavTab === 'flows' && (
              <div className="space-y-3">
                {flowGroups.length === 0 ? (
                  <div className={`py-4 text-center text-[11px] ${mutedText}`}>暂无匹配的业务链路</div>
                ) : (
                  flowGroups.map(([cat, flows]) => (
                    <div key={cat}>
                      <div className={`mb-1 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        {cat}
                      </div>
                      <div className="space-y-1">
                        {flows.map((flow) => {
                          const active = activeFlowId === flow.id;
                          return (
                            <div
                              key={flow.id}
                              className={`group flex items-center justify-between rounded-lg border px-2 py-1.5 transition ${
                                active
                                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                                  : `${borderClass} ${isDark ? 'hover:bg-slate-800/70' : 'hover:bg-slate-100'}`
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setActiveFlow(active ? null : flow.id)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[11.5px] font-medium">{flow.name}</span>
                                  {flow.criticality !== undefined && (
                                    <span className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[9px] text-amber-400">
                                      {flow.criticality}
                                    </span>
                                  )}
                                </div>
                                <div className={`mt-0.5 font-mono text-[10px] ${mutedText}`}>
                                  {flow.steps.length} 步骤
                                </div>
                              </button>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveFlow(flow.id);
                                    setFlowEditorOpen(true);
                                  }}
                                  className="rounded p-1 opacity-70 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                                  title="编排/录制链路步骤"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteFlow(flow.id)}
                                  className="rounded p-1 opacity-0 transition group-hover:opacity-65 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                                  title={`删除链路 ${flow.name}`}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}

                {/* 内联新建链路 */}
                <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
                  <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                    新建业务链路
                  </div>
                  <input
                    type="text"
                    value={newFlowName}
                    onChange={(e) => setNewFlowName(e.target.value)}
                    placeholder="链路名称…"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                  <div className="flex items-center gap-1">
                    <select
                      value={newFlowCrit}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'P0' || v === 'P1' || v === 'P2') setNewFlowCrit(v);
                      }}
                      className={`rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    >
                      <option value="P0">P0</option>
                      <option value="P1">P1</option>
                      <option value="P2">P2</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        if (newFlowName.trim() === '') return;
                        createFlow({
                          name: newFlowName.trim(),
                          category: '自定义链路',
                          criticality: newFlowCrit,
                        });
                        setFlowEditorOpen(true);
                        setNewFlowName('');
                      }}
                      className="flex flex-1 items-center justify-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                    >
                      <Plus className="h-3 w-3" />
                      <span>新建并编排</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 4. 架构决策记录 ADR（列表 + 内联 CRUD 编辑器） */}
            {leftNavTab === 'adrs' && editingAdrId === null && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1 font-mono text-[9.5px]">
                  {(['all', 'accepted', 'proposed', 'deprecated', 'superseded'] as const).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setAdrStatusFilter(st)}
                        className={`rounded border px-1.5 py-0.5 uppercase transition ${
                          adrStatusFilter === st
                            ? 'border-sky-500/50 bg-sky-500/20 text-sky-400 font-semibold'
                            : `${borderClass} ${mutedText}`
                        }`}
                      >
                        {st === 'all' ? '全部' : st}
                      </button>
                    ),
                  )}
                </div>

                {filteredAdrs.length === 0 ? (
                  <div className={`rounded-lg border border-dashed p-3 text-center text-[11px] ${borderClass} ${mutedText}`}>
                    暂无架构决策记录（`.arch/model/adrs.yaml`）。点击右上角「新建」记录首条 ADR。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredAdrs.map((adr) => {
                      const highlighted = activeAdrHighlightId === adr.id;
                      return (
                        <div
                          key={adr.id}
                          className={`rounded-lg border p-2 transition ${
                            highlighted
                              ? 'border-sky-500/60 bg-sky-500/10'
                              : `${borderClass} ${isDark ? 'bg-white/[0.02]' : 'bg-slate-50/70'}`
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <button
                              type="button"
                              onClick={() => setActiveAdrHighlight(highlighted ? null : adr.id)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              title="点击在画布瞬态高亮该 ADR 关联的实体"
                            >
                              <span className="truncate font-mono text-[10.5px] font-semibold text-sky-400">
                                {adr.id}
                              </span>
                              <span
                                className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[8.5px] uppercase ${ADR_STATUS_STYLES[adr.status]}`}
                              >
                                {adr.status}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => openAdrEditor(adr.id)}
                                className="rounded p-1 opacity-65 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                                title="编辑 ADR"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteAdr(adr.id)}
                                className="rounded p-1 opacity-65 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                                title="删除 ADR"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                          <div className="mt-1 text-[11.5px] font-medium leading-snug">
                            {adr.title}
                          </div>
                          <div className={`mt-1 line-clamp-2 text-[10.5px] leading-snug ${mutedText}`}>
                            {adr.decision}
                          </div>
                          {(adr.entityIds?.length ?? 0) > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {adr.entityIds!.map((eid) => (
                                <button
                                  key={eid}
                                  type="button"
                                  onClick={() => focusEntityInWorkspace(eid, false)}
                                  className="rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[9.5px] hover:bg-sky-500/20 hover:text-sky-400"
                                >
                                  {workspace.model.entities[eid]?.name ?? eid}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ADR 内联结构化编辑器 */}
            {leftNavTab === 'adrs' && editingAdrId !== null && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => openAdrEditor(null)}
                  className={`inline-flex items-center gap-1 text-[11px] hover:text-sky-400 ${mutedText}`}
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>返回 ADR 列表</span>
                </button>

                {adrError !== null && (
                  <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[10.5px] text-rose-400">
                    {adrError}
                  </div>
                )}

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>
                    ADR ID {editingAdrId !== '__new__' ? '（已锁定）' : ''}
                  </span>
                  <input
                    type="text"
                    value={adrId}
                    disabled={editingAdrId !== '__new__'}
                    onChange={(e) => setAdrId(e.target.value)}
                    placeholder="adr_001"
                    className={`w-full rounded border px-2 py-1 font-mono text-[11px] outline-none disabled:opacity-60 ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>标题</span>
                  <input
                    type="text"
                    value={adrTitle}
                    onChange={(e) => setAdrTitle(e.target.value)}
                    placeholder="例如：采用 Outbox 模式保障最终一致性"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className={`font-mono text-[10px] ${mutedText}`}>状态</span>
                    <select
                      value={adrStatus}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (
                          v === 'proposed' ||
                          v === 'accepted' ||
                          v === 'deprecated' ||
                          v === 'superseded'
                        ) {
                          setAdrStatus(v);
                        }
                      }}
                      className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    >
                      <option value="proposed">proposed</option>
                      <option value="accepted">accepted</option>
                      <option value="deprecated">deprecated</option>
                      <option value="superseded">superseded</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className={`font-mono text-[10px] ${mutedText}`}>日期</span>
                    <input
                      type="text"
                      value={adrDate}
                      onChange={(e) => setAdrDate(e.target.value)}
                      placeholder="YYYY-MM-DD"
                      className={`w-full rounded border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    />
                  </label>
                </div>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策背景 (Context)</span>
                  <textarea
                    rows={2}
                    value={adrContext}
                    onChange={(e) => setAdrContext(e.target.value)}
                    placeholder="面临的架构痛点与约束…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策结论 (Decision)</span>
                  <textarea
                    rows={3}
                    value={adrDecision}
                    onChange={(e) => setAdrDecision(e.target.value)}
                    placeholder="最终选型与约束规则…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>影响与权衡 (可选)</span>
                  <textarea
                    rows={2}
                    value={adrConsequences}
                    onChange={(e) => setAdrConsequences(e.target.value)}
                    placeholder="收益、风险与后续演进代价…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策人 (逗号分隔)</span>
                  <input
                    type="text"
                    value={adrDeciders}
                    onChange={(e) => setAdrDeciders(e.target.value)}
                    placeholder="Alice, Bob"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <div className="space-y-1">
                  <span className={`block font-mono text-[10px] ${mutedText}`}>
                    关联实体 ({adrEntityIds.length})
                  </span>
                  <div className={`max-h-32 space-y-0.5 overflow-y-auto rounded border p-1.5 ${borderClass}`}>
                    {Object.values(workspace.model.entities)
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((ent) => {
                        const checked = adrEntityIds.includes(ent.id);
                        return (
                          <label
                            key={ent.id}
                            className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[11px] hover:bg-slate-500/10"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setAdrEntityIds((prev) =>
                                  checked ? prev.filter((id) => id !== ent.id) : [...prev, ent.id],
                                )
                              }
                              className="h-3 w-3 accent-sky-500"
                            />
                            <span className="truncate">{ent.name}</span>
                          </label>
                        );
                      })}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={handleSaveAdr}
                    className="flex flex-1 items-center justify-center gap-1 rounded-md bg-sky-500 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>保存至 adrs.yaml</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAdrEditor(null)}
                    className={`rounded-md border px-3 py-1.5 text-[11px] ${borderClass}`}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </>
  );
}
