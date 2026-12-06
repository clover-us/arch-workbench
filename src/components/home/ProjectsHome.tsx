import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowRight,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Download,
  FolderKanban,
  FolderOpen,
  GitFork,
  HardDrive,
  Layers,
  LayoutTemplate,
  Menu,
  Moon,
  MoreVertical,
  Network,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  BLANK_CANVAS_OPTIONS,
  PROJECT_TEMPLATES,
  type ProjectTemplateId,
} from '../../core/schema/projectTemplates';
import type { ViewKind } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import type { ProjectEntry } from '../../utils/projectRegistry';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import { joinWorkspacePreviewPath } from '../../utils/workspacePaths';
import { APP_VERSION } from '../../utils/updateChecker';
import {
  handleNativeWindowDragDoubleClick,
  handleNativeWindowDragMouseDown,
  WindowControls,
} from '../window/WindowControls';
import { HomeImportModal } from './HomeImportModal';

type HomeScopeTab = 'active' | 'archived';

export function ProjectsHome() {
  const projects = useWorkspaceStore((s) => s.projects);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const theme = useWorkspaceStore((s) => s.theme);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const recommendedWorkspaceRoot = useWorkspaceStore((s) => s.recommendedWorkspaceRoot);
  const resolveDefaultWorkspaceRoot = useWorkspaceStore((s) => s.resolveDefaultWorkspaceRoot);
  const updateCheckStatus = useWorkspaceStore((s) => s.updateCheckStatus);
  const updateInfo = useWorkspaceStore((s) => s.updateInfo);
  const updateDownloadProgress = useWorkspaceStore((s) => s.updateDownloadProgress);
  const installLatestUpdate = useWorkspaceStore((s) => s.installLatestUpdate);
  const openProject = useWorkspaceStore((s) => s.openProject);
  const enterActiveWorkspace = useWorkspaceStore((s) => s.enterActiveWorkspace);
  const pickAndOpenLocalWorkspace = useWorkspaceStore((s) => s.pickAndOpenLocalWorkspace);
  const createSandboxProject = useWorkspaceStore((s) => s.createSandboxProject);
  const createLocalProjectFromTemplate = useWorkspaceStore(
    (s) => s.createLocalProjectFromTemplate,
  );
  const toggleProjectPinned = useWorkspaceStore((s) => s.toggleProjectPinned);
  const toggleProjectArchived = useWorkspaceStore((s) => s.toggleProjectArchived);
  const renameProject = useWorkspaceStore((s) => s.renameProject);
  const removeProjectFromList = useWorkspaceStore((s) => s.removeProjectFromList);
  const { locale, t, setLocale } = useI18n();

  const isDesktop = isTauriDesktopRuntime();

  const [scopeTab, setScopeTab] = useState<HomeScopeTab>('active');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  // 顶部 Hero 品牌区按需收缩状态（向下滚动项目区自动收起，也支持手动切换）
  const [heroScrollCollapsed, setHeroScrollCollapsed] = useState(false);
  const [heroManualCollapsed, setHeroManualCollapsed] = useState(false);
  const projectScrollRef = useRef<HTMLDivElement | null>(null);
  const collapseCooldownRef = useRef<number>(0);

  // 卡片更多菜单（⋮）与左上角菜单（≡）
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [topMenuOpen, setTopMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const topMenuRef = useRef<HTMLDivElement | null>(null);

  // 内联重命名状态
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');

  // 新建项目 / 模板弹窗、独立导入弹窗 & 删除确认弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'blank' | 'template'>('blank');
  const [importOpen, setImportOpen] = useState(false);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<ProjectEntry | null>(null);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTemplate, setNewTemplate] = useState<ProjectTemplateId>('commerce_microservices');
  const [selectedCanvasKinds, setSelectedCanvasKinds] = useState<ViewKind[]>(['architecture']);
  const [newStorageMode, setNewStorageMode] = useState<'local' | 'sandbox'>(
    isDesktop ? appPreferences.defaultStorageMode : 'sandbox',
  );
  const [localTargetMode, setLocalTargetMode] = useState<'default_workspace' | 'pick_directory'>(
    'default_workspace',
  );
  const [creating, setCreating] = useState(false);

  const effectiveWorkspaceRoot =
    appPreferences.defaultWorkspaceRoot.trim() !== ''
      ? appPreferences.defaultWorkspaceRoot.trim()
      : (recommendedWorkspaceRoot ?? '');

  useEffect(() => {
    if (isDesktop) {
      void resolveDefaultWorkspaceRoot();
    }
  }, [isDesktop, resolveDefaultWorkspaceRoot]);

  const nonBlankTemplates = useMemo(
    () => PROJECT_TEMPLATES.filter((t) => t.id !== 'blank'),
    [],
  );

  // 右上角悬浮提示自动定时收起（成功 3.8s，错误 6s）
  useEffect(() => {
    if (notice === null) return;
    const durationMs = notice.type === 'err' ? 6000 : 3800;
    const timer = window.setTimeout(() => {
      setNotice((prev) => (prev === notice ? null : prev));
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // 切换标签页或筛选词时恢复项目区滚顶与自动展开态
  useEffect(() => {
    setHeroScrollCollapsed(false);
    if (projectScrollRef.current !== null) {
      projectScrollRef.current.scrollTop = 0;
    }
  }, [scopeTab, query]);

  // 点击外部关闭卡片菜单或左上角菜单
  useEffect(() => {
    if (menuOpenId === null && !topMenuOpen) return;
    const onPointerDown = (e: PointerEvent): void => {
      if (
        menuOpenId !== null &&
        menuContainerRef.current !== null &&
        e.target instanceof Node &&
        !menuContainerRef.current.contains(e.target)
      ) {
        setMenuOpenId(null);
      }
      if (
        topMenuOpen &&
        topMenuRef.current !== null &&
        e.target instanceof Node &&
        !topMenuRef.current.contains(e.target)
      ) {
        setTopMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpenId, topMenuOpen]);

  // 主页分层 Escape：优先关闭删除确认 -> 新建弹窗 -> 展开菜单
  useEffect(() => {
    if (
      pendingDeleteProject === null &&
      !createOpen &&
      menuOpenId === null &&
      !topMenuOpen
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (pendingDeleteProject !== null) {
        e.preventDefault();
        setPendingDeleteProject(null);
        return;
      }
      if (createOpen) {
        e.preventDefault();
        setCreateOpen(false);
        return;
      }
      if (menuOpenId !== null || topMenuOpen) {
        e.preventDefault();
        setMenuOpenId(null);
        setTopMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDeleteProject, createOpen, menuOpenId, topMenuOpen]);

  const activeProjectsCount = useMemo(
    () => projects.filter((p) => !p.archived).length,
    [projects],
  );
  const archivedProjectsCount = useMemo(
    () => projects.filter((p) => p.archived).length,
    [projects],
  );

  const visibleProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (scopeTab === 'active' && p.archived) return false;
      if (scopeTab === 'archived' && !p.archived) return false;
      if (q !== '') {
        const hay = [
          p.name,
          p.description ?? '',
          p.rootDir ?? '',
          p.gitBranch ?? '',
          ...p.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [projects, query, scopeTab]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId && !p.archived) ?? null,
    [activeProjectId, projects],
  );

  const isDark = theme === 'dark';
  const totalCardCount = visibleProjects.length + (scopeTab === 'active' ? 1 : 0);
  const isHeaderCollapsed = heroManualCollapsed || heroScrollCollapsed;

  const handleProjectScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    if (Date.now() < collapseCooldownRef.current) return;
    const el = e.currentTarget;
    if (!heroScrollCollapsed && el.scrollTop > 20 && el.scrollHeight - el.clientHeight > 20) {
      collapseCooldownRef.current = Date.now() + 360;
      setHeroScrollCollapsed(true);
    }
  };

  const handleProjectWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    if (Date.now() < collapseCooldownRef.current) return;
    const el = e.currentTarget;
    if (
      !heroScrollCollapsed &&
      e.deltaY > 12 &&
      el.scrollHeight - el.clientHeight > 20
    ) {
      collapseCooldownRef.current = Date.now() + 360;
      setHeroScrollCollapsed(true);
    } else if (
      heroScrollCollapsed &&
      !heroManualCollapsed &&
      el.scrollTop <= 2 &&
      e.deltaY < -8
    ) {
      collapseCooldownRef.current = Date.now() + 360;
      setHeroScrollCollapsed(false);
    }
  };

  const handleToggleHeroCollapse = (): void => {
    collapseCooldownRef.current = Date.now() + 360;
    if (isHeaderCollapsed) {
      setHeroManualCollapsed(false);
      setHeroScrollCollapsed(false);
      if (projectScrollRef.current !== null) {
        projectScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      setHeroManualCollapsed(true);
    }
  };

  const topHeaderPadding = isHeaderCollapsed
    ? '20px'
    : 'clamp(72px, 12vh, 136px)';

  const handleOpenProject = async (proj: ProjectEntry): Promise<void> => {
    if (editingId === proj.id) return;
    setMenuOpenId(null);
    setOpeningId(proj.id);
    setNotice(null);
    const res = await openProject(proj.id);
    setOpeningId(null);
    if (!res.ok) {
      setNotice({ type: 'err', text: res.message });
    }
  };

  const handlePickLocalFolder = async (): Promise<void> => {
    setNotice(null);
    if (!isDesktop) {
      setNotice({
        type: 'err',
        text: '当前为浏览器模式；请在桌面端点击「打开本地目录」直接挂载本地 .arch/ 仓库。',
      });
      return;
    }
    const res = await pickAndOpenLocalWorkspace();
    if (!res.ok && res.message !== '已取消选择目录') {
      setNotice({ type: 'err', text: res.message });
    }
  };

  const openCreateModal = (tplId: ProjectTemplateId): void => {
    const isBlank = tplId === 'blank';
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === tplId);
    setCreateMode(isBlank ? 'blank' : 'template');
    setNewTemplate(isBlank ? 'blank' : tplId);
    setSelectedCanvasKinds(['architecture']);
    setNewName(tpl?.defaultProjectName ?? '未命名架构项目');
    setNewDesc('');
    setNewStorageMode(isDesktop ? appPreferences.defaultStorageMode : 'sandbox');
    setLocalTargetMode('default_workspace');
    if (isDesktop && effectiveWorkspaceRoot === '') {
      void resolveDefaultWorkspaceRoot();
    }
    setCreateOpen(true);
  };

  const toggleCanvasKind = (kind: ViewKind): void => {
    setSelectedCanvasKinds((prev) => {
      if (prev.includes(kind)) {
        if (prev.length <= 1) return prev;
        return prev.filter((k) => k !== kind);
      }
      const order: ViewKind[] = ['architecture', 'er', 'flow'];
      const nextSet = new Set<ViewKind>([...prev, kind]);
      return order.filter((k) => nextSet.has(k));
    });
  };

  const handleCreateSubmit = async (): Promise<void> => {
    const trimmed = newName.trim();
    if (trimmed === '') return;
    if (createMode === 'blank' && selectedCanvasKinds.length === 0) return;
    setCreating(true);
    setNotice(null);
    try {
      const payload: {
        name: string;
        description?: string;
        templateId: ProjectTemplateId;
        canvasKinds?: ViewKind[];
        tags?: string[];
      } = {
        name: trimmed,
        templateId: createMode === 'blank' ? 'blank' : newTemplate,
      };
      if (createMode === 'blank') {
        payload.canvasKinds = [...selectedCanvasKinds];
        payload.tags = [...selectedCanvasKinds];
      }
      if (newDesc.trim() !== '') {
        payload.description = newDesc.trim();
      }

      if (newStorageMode === 'local') {
        const useDefaultWs =
          localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== '';
        const res = await createLocalProjectFromTemplate({
          ...payload,
          targetMode: useDefaultWs ? 'default_workspace' : 'pick_directory',
          ...(useDefaultWs ? { workspaceRootDir: effectiveWorkspaceRoot } : {}),
        });
        if (!res.ok) {
          if (res.message !== '已取消选择目录') {
            setNotice({ type: 'err', text: res.message });
          }
          setCreating(false);
          return;
        }
      } else {
        await createSandboxProject(payload);
      }
      setCreateOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const startEditing = (proj: ProjectEntry): void => {
    setMenuOpenId(null);
    setEditingId(proj.id);
    setEditName(proj.name);
    setEditDesc(proj.description ?? '');
  };

  const commitEditing = (projId: string): void => {
    if (editName.trim() !== '') {
      renameProject(projId, editName.trim(), editDesc.trim());
    }
    setEditingId(null);
  };

  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const borderSubtle = isDark ? 'border-white/[0.075]' : 'border-slate-200/90';
  const cardSurface = isDark
    ? 'bg-white/[0.026] border-white/[0.075] shadow-[inset_0_1px_0_rgba(255,255,255,0.045)] hover:border-white/[0.16] hover:bg-white/[0.048]'
    : 'bg-white/90 border-slate-200/90 hover:border-indigo-400/60 hover:shadow-md';
  const inputSurface = isDark
    ? 'bg-white/[0.028] border-white/[0.08] text-slate-100 placeholder:text-slate-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] focus:border-indigo-400/50 focus:bg-white/[0.045]'
    : 'bg-white/90 border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-indigo-500';
  const actionBtnClass = isDark
    ? 'border-white/[0.08] bg-white/[0.028] text-slate-200 hover:border-white/[0.16] hover:bg-white/[0.065]'
    : 'border-slate-200 bg-white/90 text-slate-700 hover:bg-slate-100';

  const renderCardIcon = (proj: ProjectEntry, index: number): React.ReactNode => {
    if (proj.kind === 'local') {
      return (
        <Network
          className={`h-4 w-4 ${isDark ? 'text-violet-300' : 'text-violet-500'}`}
        />
      );
    }
    if (index % 2 === 1) {
      return (
        <GitFork
          className={`h-4 w-4 ${isDark ? 'text-indigo-300' : 'text-indigo-500'}`}
        />
      );
    }
    return (
      <Boxes
        className={`h-4 w-4 ${isDark ? 'text-sky-300' : 'text-sky-500'}`}
      />
    );
  };

  return (
    <div
      data-testid="projects-home"
      style={
        isDark
          ? {
              backgroundColor: '#0A0A11',
              backgroundImage: [
                // 右上柔滑紫罗兰氛围主光源（5 级指数衰减，彻底消除生硬圆边）
                'radial-gradient(ellipse 62% 52% at 68% -4%, rgba(124, 92, 230, 0.26) 0%, rgba(98, 70, 196, 0.14) 24%, rgba(64, 45, 136, 0.055) 48%, rgba(28, 20, 62, 0.015) 68%, rgba(10, 10, 17, 0) 86%)',
                // Hero 图标后方极轻天青呼应微光（随视觉重心居中偏上落位）
                'radial-gradient(ellipse 40% 32% at 50% 34%, rgba(56, 189, 248, 0.085) 0%, rgba(56, 189, 248, 0.025) 45%, rgba(10, 10, 17, 0) 78%)',
                // 左下深靛氛围托底光
                'radial-gradient(ellipse 56% 48% at 24% 106%, rgba(88, 66, 176, 0.20) 0%, rgba(56, 42, 118, 0.08) 38%, rgba(10, 10, 17, 0) 76%)',
              ].join(', '),
            }
          : {
              backgroundColor: '#F5F6FA',
              backgroundImage:
                'radial-gradient(ellipse 65% 50% at 62% 0%, rgba(124, 58, 237, 0.09) 0%, rgba(56, 189, 248, 0.07) 42%, rgba(245, 246, 250, 0) 78%)',
            }
      }
      className={`relative flex h-screen w-screen flex-col overflow-hidden font-sans select-none ${
        isDark ? 'text-slate-100' : 'text-slate-900'
      }`}
    >
      {/* 极轻建筑感径向渐隐点阵 + 细腻防色阶断层噪点纹理 */}
      {isDark && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 overflow-hidden"
        >
          <div
            className="absolute inset-0 opacity-60"
            style={{
              backgroundImage:
                'radial-gradient(rgba(255, 255, 255, 0.085) 1px, transparent 1px)',
              backgroundSize: '26px 26px',
              maskImage:
                'radial-gradient(ellipse 68% 58% at 50% 42%, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.28) 55%, transparent 100%)',
              WebkitMaskImage:
                'radial-gradient(ellipse 68% 58% at 50% 42%, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.28) 55%, transparent 100%)',
            }}
          />
          <svg className="absolute inset-0 h-full w-full opacity-[0.03]">
            <filter id="home-grain-filter">
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.85"
                numOctaves="2"
                stitchTiles="stitch"
              />
            </filter>
            <rect width="100%" height="100%" filter="url(#home-grain-filter)" />
          </svg>
        </div>
      )}

      {/* 顶部极简 Studio 状态条（40px，桌面端兼作无边框拖拽标题区） */}
      <header
        data-tauri-drag-region
        onMouseDown={handleNativeWindowDragMouseDown}
        onDoubleClick={handleNativeWindowDragDoubleClick}
        className={`relative z-30 grid h-10 shrink-0 select-none grid-cols-[1fr_auto_1fr] items-center gap-3 border-b px-3.5 backdrop-blur-md ${
          isDark
            ? 'border-white/[0.055] bg-[#0A0A11]/65'
            : 'border-slate-200/80 bg-white/75'
        }`}
      >
        {/* 左侧：极简汉堡菜单图标（≡） */}
        <div ref={topMenuRef} className="relative flex min-w-0 items-center justify-self-start">
          <button
            type="button"
            onClick={() => setTopMenuOpen((v) => !v)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition ${
              topMenuOpen
                ? isDark
                  ? 'bg-white/[0.1] text-slate-100'
                  : 'bg-slate-200 text-slate-900'
                : isDark
                  ? 'text-slate-400 hover:bg-white/[0.07] hover:text-slate-100'
                  : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
            }`}
            title="导航菜单"
          >
            <Menu className="h-4 w-4" />
          </button>

          {topMenuOpen && (
            <div
              className={`absolute left-0 top-9 z-50 w-56 rounded-xl border p-1.5 text-xs shadow-2xl backdrop-blur-xl ${
                isDark
                  ? 'border-white/[0.1] bg-[#191528]/95 text-slate-200'
                  : 'border-slate-200 bg-white/95 text-slate-800'
              }`}
            >
              {activeProject !== null && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setTopMenuOpen(false);
                      enterActiveWorkspace();
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-violet-500/15 hover:text-violet-300"
                  >
                    <span className="truncate">继续：{activeProject.name}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  </button>
                  <div className={`my-1 border-t ${borderSubtle}`} />
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  openCreateModal('blank');
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <Plus className="h-3.5 w-3.5 text-violet-400" />
                <span>新建空白项目</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  openCreateModal('commerce_microservices');
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <LayoutTemplate className="h-3.5 w-3.5 text-sky-400" />
                <span>从架构模板新建</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  setImportOpen(true);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <Download className="h-3.5 w-3.5 text-sky-400" />
                <span>导入工程资产</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  void handlePickLocalFolder();
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
                <span>打开本地目录 (.arch/)</span>
              </button>

              <div className={`my-1 border-t ${borderSubtle}`} />

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  openMcpConfig();
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <Cpu className="h-3.5 w-3.5 text-sky-400" />
                <span>本地 MCP Server 配置</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  toggleTheme();
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                {isDark ? (
                  <Sun className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-indigo-400" />
                )}
                <span>{isDark ? '切换亮色主题' : '切换暗色主题'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTopMenuOpen(false);
                  openSettings();
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                }`}
              >
                <Settings className="h-3.5 w-3.5 text-slate-400" />
                <span>设置</span>
              </button>
            </div>
          )}
        </div>

        {/* 中央：Studio 胶囊标识 */}
        <div
          className={`inline-flex h-6 items-center gap-1.5 justify-self-center whitespace-nowrap rounded-full border px-3 font-sans text-[11px] font-medium leading-none tracking-wide ${
            isDark
              ? 'border-white/[0.09] bg-white/[0.04] text-slate-200'
              : 'border-slate-200 bg-white text-slate-700 shadow-sm'
          }`}
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
          <span className="leading-none">Arch Workbench Studio</span>
        </div>

        {/* 右侧：版本号 + MCP + 主题切换 */}
        <div className="flex min-w-0 items-center justify-end gap-1.5 justify-self-end">
          <button
            type="button"
            onClick={openMcpConfig}
            className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-sans text-[11px] font-medium leading-none transition ${
              isDark
                ? 'text-slate-400 hover:bg-white/[0.06] hover:text-sky-300'
                : 'text-slate-500 hover:bg-slate-200/70 hover:text-sky-700'
            }`}
            title="本地 MCP Server 接入配置"
          >
            <Cpu className="h-3.5 w-3.5 shrink-0" />
            <span className="leading-none">MCP</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
              isDark
                ? 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'
                : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-900'
            }`}
            title={isDark ? '切换亮色主题' : '切换暗色主题'}
          >
            {isDark ? <Sun className="h-3.5 w-3.5 shrink-0" /> : <Moon className="h-3.5 w-3.5 shrink-0" />}
          </button>

          {updateCheckStatus === 'downloading' ? (
            <button
              type="button"
              data-testid="home-update-progress-pill"
              onClick={() => openSettings('about')}
              className="relative inline-flex h-6 items-center gap-1.5 overflow-hidden rounded-md border border-sky-500/40 bg-sky-500/12 px-2.5 font-sans text-[10.5px] font-semibold leading-none text-sky-400 transition hover:bg-sky-500/20"
              title="点击查看新版安装包实时下载进度与详情"
            >
              {updateDownloadProgress?.percent !== null &&
                updateDownloadProgress?.percent !== undefined && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 bg-sky-400/20 transition-[width] duration-200"
                    style={{
                      width: `${Math.max(4, Math.min(100, updateDownloadProgress.percent))}%`,
                    }}
                  />
                )}
              <span className="relative h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
              <span className="relative tabular-nums">
                {updateDownloadProgress?.phase === 'verifying'
                  ? '校验中…'
                  : updateDownloadProgress?.phase === 'launching'
                    ? '启动安装…'
                    : updateDownloadProgress?.percent !== null &&
                        updateDownloadProgress?.percent !== undefined
                      ? `下载中 ${updateDownloadProgress.percent}%`
                      : '准备下载…'}
              </span>
            </button>
          ) : updateCheckStatus === 'available' && updateInfo !== null ? (
            <div className="inline-flex items-center overflow-hidden rounded-md border border-sky-500/35 bg-sky-500/15">
              <button
                type="button"
                onClick={() => openSettings('about')}
                className="inline-flex h-6 items-center gap-1 px-2 font-sans text-[10.5px] font-semibold leading-none text-sky-400 transition hover:bg-sky-500/20"
                title={`发现新版本 v${updateInfo.latestVersion}，点击查看更新说明`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                <span>新版本 v{updateInfo.latestVersion}</span>
              </button>
              <button
                type="button"
                data-testid="home-update-quick-download"
                onClick={() => {
                  openSettings('about');
                  void installLatestUpdate();
                }}
                className="inline-flex h-6 items-center justify-center border-l border-sky-500/30 px-1.5 text-sky-400 transition hover:bg-sky-500/25"
                title={isDesktop ? '一键下载并启动更新向导' : '前往下载新版本'}
              >
                <Download className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openSettings('about')}
              className={`inline-flex h-6 items-center rounded-md px-1.5 font-sans text-[11px] font-medium leading-none tabular-nums opacity-55 transition hover:opacity-100 ${mutedText}`}
              title={t('home.aboutAndUpdates')}
            >
              v{APP_VERSION}
            </button>
          )}

          <button
            type="button"
            data-testid="home-locale-toggle"
            onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
            className={`inline-flex h-6 items-center rounded-md border px-1.5 font-mono text-[10px] font-semibold leading-none transition ${
              isDark
                ? 'border-white/[0.1] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
            }`}
            title="Switch Language / 切换语言"
          >
            {locale === 'zh' ? 'EN' : '中文'}
          </button>

          <WindowControls theme={theme} variant="header" />
        </div>
      </header>

      {/* 右上角毛玻璃悬浮提示窗（不挤压页面排版，自动定时消隐） */}
      {notice !== null && (
        <div
          data-testid="home-floating-toast"
          role="status"
          aria-live="polite"
          className={`fixed right-4 top-[52px] z-[60] flex max-w-[360px] items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs backdrop-blur-xl transition-all duration-200 ${
            notice.type === 'err'
              ? isDark
                ? 'border-rose-500/40 bg-[#1B1320]/95 text-slate-100 shadow-[0_14px_36px_rgba(0,0,0,0.52)]'
                : 'border-rose-200 bg-white/95 text-slate-800 shadow-[0_12px_30px_rgba(15,23,42,0.14)]'
              : isDark
                ? 'border-emerald-500/35 bg-[#111927]/95 text-slate-100 shadow-[0_14px_36px_rgba(0,0,0,0.52)]'
                : 'border-emerald-200 bg-white/95 text-slate-800 shadow-[0_12px_30px_rgba(15,23,42,0.14)]'
          }`}
        >
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
              notice.type === 'err'
                ? isDark
                  ? 'bg-rose-500/15 text-rose-400'
                  : 'bg-rose-50 text-rose-600'
                : isDark
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-emerald-50 text-emerald-600'
            }`}
          >
            {notice.type === 'err' ? (
              <AlertTriangle className="h-3.5 w-3.5" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
          </span>
          <span className="min-w-0 flex-1 leading-snug">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className={`shrink-0 rounded-md p-1 transition ${
              isDark
                ? 'text-slate-400 hover:bg-white/[0.08] hover:text-slate-100'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
            }`}
            aria-label="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 主内容区：顶部品牌区与工具栏固定且支持按需平滑收缩，下方全宽独立滚动区恒定对齐 980px 卡片网格 */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          style={{ paddingTop: topHeaderPadding }}
          className="shrink-0 px-6 transition-[padding] duration-300 ease-out"
        >
          <div className="mx-auto flex w-full max-w-[980px] flex-col items-center">
            {/* 居中 Hero 品牌区（项目列表向下滚动或手动点击时平滑折叠） */}
            <div
              data-testid="home-hero-section"
              data-collapsed={isHeaderCollapsed ? 'true' : 'false'}
              className={`flex w-full flex-col items-center overflow-hidden text-center transition-all duration-300 ease-out ${
                isHeaderCollapsed
                  ? 'pointer-events-none max-h-0 -translate-y-2 opacity-0'
                  : 'max-h-[140px] translate-y-0 opacity-100'
              }`}
            >
              <div className="flex items-center gap-3.5">
                <div
                  className={`relative flex h-11 w-11 items-center justify-center overflow-hidden rounded-2xl border ${
                    isDark
                      ? 'border-white/[0.1] bg-white/[0.04] p-1 shadow-[0_0_28px_rgba(56,189,248,0.25)]'
                      : 'border-sky-200/80 bg-white shadow-[0_6px_20px_rgba(14,165,233,0.16)]'
                  }`}
                >
                  <img
                    src={isDark ? '/icon.png' : '/icon-light.png'}
                    alt="Arch Workbench"
                    className={
                      isDark
                        ? 'h-full w-full rounded-xl object-cover'
                        : 'h-full w-full object-cover'
                    }
                  />
                </div>

                <h1 className="flex items-center gap-2.5 text-[28px] font-bold tracking-tight leading-none">
                  <span
                    className={`bg-gradient-to-r bg-clip-text text-transparent ${
                      isDark
                        ? 'from-sky-300 via-cyan-300 to-indigo-400'
                        : 'from-sky-600 via-cyan-600 to-indigo-600'
                    }`}
                  >
                    Arch Workbench
                  </span>
                  <span className="text-lg font-normal opacity-35">·</span>
                  <span className={isDark ? 'text-slate-100' : 'text-slate-800'}>
                    研构
                  </span>
                </h1>
              </div>

              <p
                className={`mt-3 font-mono text-[12px] italic tracking-wide ${
                  isDark ? 'text-sky-400/90' : 'text-sky-600'
                }`}
              >
                Structure first, clarity follows.
              </p>
              <p className={`mt-1.5 text-[12.5px] tracking-wide ${mutedText}`}>
                研思成构，让复杂系统清晰可见。
              </p>
            </div>

            {/* 居中搜索栏 */}
            <div
              className={`relative w-full max-w-[620px] transition-[margin] duration-300 ease-out ${
                isHeaderCollapsed ? 'mt-0' : 'mt-7'
              }`}
            >
              <Search
                className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 opacity-55 ${mutedText}`}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('home.searchPlaceholder')}
                className={`h-10 w-full rounded-xl border pl-10 pr-9 text-[12.5px] outline-none backdrop-blur-md transition ${inputSurface}`}
              />
              {query !== '' && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 opacity-55 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* 筛选与快捷动作栏（与下方四列卡片左右严格对齐） */}
            <div
              className={`flex w-full flex-wrap items-center justify-between gap-3 transition-[margin,padding] duration-300 ease-out ${
                isHeaderCollapsed ? 'mt-3.5 pb-3' : 'mt-8 pb-4'
              }`}
            >
              {/* 左侧：活跃项目 / 归档项目 分段胶囊 */}
              <div
                className={`inline-flex items-center gap-1 rounded-xl border p-1 ${
                  isDark
                    ? 'border-white/[0.08] bg-white/[0.03]'
                    : 'border-slate-200 bg-white/80'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setScopeTab('active')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium leading-none transition ${
                    scopeTab === 'active'
                      ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-violet-600/30'
                      : `${mutedText} hover:text-slate-200`
                  }`}
                >
                  <FolderKanban className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('home.myProjects')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setScopeTab('archived')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium leading-none transition ${
                    scopeTab === 'archived'
                      ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-violet-600/30'
                      : `${mutedText} hover:text-slate-200`
                  }`}
                >
                  <Archive className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {t('home.archivedProjects')}{archivedProjectsCount > 0 ? ` (${archivedProjectsCount})` : ''}
                  </span>
                </button>
              </div>

              {/* 右侧：三个玻璃动作按钮 + 项目数 + 按需收起/展开顶部按钮 */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePickLocalFolder()}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium leading-none transition ${
                    isDark
                      ? 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-300 hover:border-emerald-400/45 hover:bg-emerald-500/[0.14]'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                  }`}
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('home.openLocalDir')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setImportOpen(true)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium leading-none transition ${actionBtnClass}`}
                  title="从 Docker Compose / PostgreSQL SQL / OpenAPI / Protobuf 导入并创建新项目"
                >
                  <Download className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>{t('home.importAssets')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => openCreateModal('commerce_microservices')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium leading-none transition ${actionBtnClass}`}
                >
                  <LayoutTemplate className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                  <span>{t('home.newFromTemplate')}</span>
                </button>

                <span className={`ml-1 text-xs leading-none tabular-nums ${mutedText}`}>
                  {t('home.projectsCount')} <strong className={isDark ? 'text-slate-200' : 'text-slate-800'}>
                    {scopeTab === 'active' ? activeProjectsCount : archivedProjectsCount}
                  </strong>
                </span>

                {(totalCardCount > 4 || isHeaderCollapsed) && (
                  <button
                    type="button"
                    data-testid="home-hero-collapse-btn"
                    onClick={handleToggleHeroCollapse}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                      isHeaderCollapsed
                        ? isDark
                          ? 'border-sky-500/35 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                          : 'border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100'
                        : isDark
                          ? 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:border-white/[0.16] hover:text-slate-200'
                          : 'border-slate-200 bg-white/80 text-slate-500 hover:text-slate-800'
                    }`}
                    title={isHeaderCollapsed ? '展开顶部品牌区' : '收起顶部品牌区以浏览更多项目'}
                    aria-label={isHeaderCollapsed ? '展开顶部品牌区' : '收起顶部品牌区'}
                  >
                    {isHeaderCollapsed ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronUp className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 全宽独立滚动的项目卡片区（对称预留滚动条槽位，消除滚动条显隐导致的横向跳动） */}
        <div
          ref={projectScrollRef}
          data-testid="home-projects-scroll"
          onScroll={handleProjectScroll}
          onWheel={handleProjectWheel}
          style={{ scrollbarGutter: 'stable both-edges' }}
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-24 pt-1"
        >
          <div className="mx-auto w-full max-w-[980px]">
          {/* 响应式紧凑项目卡片网格（桌面宽屏 4 列，首卡固定为「新建空白项目」） */}
          <div
            ref={menuContainerRef}
            className="grid w-full grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4"
          >
            {scopeTab === 'active' && (
              <button
                type="button"
                onClick={() => openCreateModal('blank')}
                className={`group flex min-h-[104px] flex-col justify-between rounded-xl border px-4 py-4 text-left backdrop-blur-md transition ${cardSurface}`}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition ${
                      isDark
                        ? 'border-indigo-400/25 bg-indigo-500/15 text-indigo-300 group-hover:border-sky-400/40 group-hover:bg-sky-500/20 group-hover:text-sky-300'
                        : 'border-indigo-200 bg-indigo-50 text-indigo-600 group-hover:border-indigo-300 group-hover:bg-indigo-100/80 group-hover:text-indigo-700'
                    }`}
                  >
                    <Plus className="h-4 w-4" />
                  </div>
                  <div
                    className={`truncate text-[13.5px] font-semibold tracking-tight transition ${
                      isDark ? 'group-hover:text-sky-400' : 'group-hover:text-indigo-600'
                    }`}
                  >
                    新建空白项目
                  </div>
                </div>

                <p className={`mt-2.5 truncate text-[11.5px] leading-snug ${mutedText}`}>
                  自选架构、ER 或时序画布，从零构建
                </p>
              </button>
            )}

            {visibleProjects.map((proj, idx) => {
              const isEditing = editingId === proj.id;
              const isOpening = openingId === proj.id;
              const isMenuOpen = menuOpenId === proj.id;

              const metaParts: string[] = [
                proj.kind === 'local' ? '本地项目' : '沙盒项目',
              ];
              if (proj.gitBranch !== undefined && proj.gitBranch !== null) {
                metaParts.push(proj.gitBranch);
              }
              metaParts.push(`${proj.entityCount} 实体`);
              metaParts.push(`${proj.viewCount} 视图`);

              const menuItemHover = isDark
                ? 'hover:bg-sky-500/15 hover:text-sky-300'
                : 'hover:bg-indigo-50 hover:text-indigo-600';

              return (
                <div
                  key={proj.id}
                  data-testid={`project-card-${proj.id}`}
                  role="button"
                  tabIndex={isEditing ? -1 : 0}
                  onClick={() => {
                    if (!isEditing) {
                      void handleOpenProject(proj);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (isEditing) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void handleOpenProject(proj);
                    }
                  }}
                  title={proj.rootDir ?? proj.description ?? proj.name}
                  className={`group relative flex min-h-[104px] cursor-pointer flex-col justify-between rounded-xl border px-4 py-4 backdrop-blur-md transition ${
                    isMenuOpen ? 'z-40' : 'hover:z-10'
                  } ${cardSurface}`}
                >
                  {/* 顶部：图标徽章 + 项目名称 + 右上角置顶微章与 ⋮ 菜单 */}
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                          isDark
                            ? 'border-white/[0.08] bg-white/[0.04]'
                            : 'border-slate-200/90 bg-slate-100/80'
                        }`}
                      >
                        {renderCardIcon(proj, idx)}
                      </div>
                      <div
                        className={`min-w-0 flex-1 truncate text-[13.5px] font-semibold tracking-tight transition ${
                          isDark ? 'group-hover:text-sky-400' : 'group-hover:text-indigo-600'
                        }`}
                      >
                        {proj.name}
                      </div>
                    </div>

                    <div
                      className="relative flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {proj.pinned && (
                        <button
                          type="button"
                          onClick={() => toggleProjectPinned(proj.id)}
                          title="已置顶（点击取消置顶）"
                          className={`flex h-6 w-6 items-center justify-center rounded-md border transition ${
                            isDark
                              ? 'border-indigo-400/25 bg-indigo-400/12 text-indigo-300 hover:border-indigo-400/45 hover:bg-indigo-400/20'
                              : 'border-indigo-200/80 bg-indigo-50/90 text-indigo-500 hover:border-indigo-300 hover:bg-indigo-100/90'
                          }`}
                        >
                          <Pin
                            className="h-3 w-3 rotate-45"
                            fill="currentColor"
                            fillOpacity={0.22}
                          />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setMenuOpenId((prev) => (prev === proj.id ? null : proj.id))
                        }
                        className={`flex h-6 w-6 items-center justify-center rounded-md transition ${
                          isMenuOpen
                            ? isDark
                              ? 'bg-white/[0.12] text-slate-100 opacity-100'
                              : 'bg-slate-200/80 text-slate-800 opacity-100'
                            : isDark
                              ? 'text-slate-400 opacity-60 hover:bg-white/[0.08] hover:text-slate-100 hover:opacity-100'
                              : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                        }`}
                        title="项目操作"
                      >
                        <MoreVertical className="h-3.5 w-3.5" />
                      </button>

                      {isMenuOpen && (
                        <div
                          className={`absolute right-0 top-7 z-50 w-40 rounded-xl border p-1 text-xs ${
                            isDark
                              ? 'border-white/[0.12] bg-[#161929] text-slate-200 shadow-[0_14px_36px_rgba(0,0,0,0.55)]'
                              : 'border-slate-200 bg-white text-slate-700 shadow-[0_12px_30px_rgba(15,23,42,0.14)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpenId(null);
                              toggleProjectPinned(proj.id);
                            }}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${menuItemHover}`}
                          >
                            <Pin className="h-3.5 w-3.5" />
                            <span>{proj.pinned ? '取消置顶' : '置顶项目'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => startEditing(proj)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${menuItemHover}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>重命名</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpenId(null);
                              toggleProjectArchived(proj.id);
                            }}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${menuItemHover}`}
                          >
                            {proj.archived ? (
                              <>
                                <ArchiveRestore className="h-3.5 w-3.5" />
                                <span>恢复到我的项目</span>
                              </>
                            ) : (
                              <>
                                <Archive className="h-3.5 w-3.5" />
                                <span>归档项目</span>
                              </>
                            )}
                          </button>

                          <div className={`my-1 border-t ${borderSubtle}`} />

                          <button
                            type="button"
                            data-testid={`project-delete-trigger-${proj.id}`}
                            onClick={() => {
                              setMenuOpenId(null);
                              setPendingDeleteProject(proj);
                            }}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                              isDark
                                ? 'text-rose-400 hover:bg-rose-500/15'
                                : 'text-rose-600 hover:bg-rose-50'
                            }`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>
                              {proj.kind === 'local' ? '移出列表' : '删除项目'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 底部：极简单行元信息 / 内联重命名 */}
                  {isEditing ? (
                    <div
                      className="mt-2.5 space-y-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitEditing(proj.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        autoFocus
                        className={`h-8 w-full rounded-lg border px-2.5 text-xs font-medium outline-none ${inputSurface}`}
                        placeholder="项目名称"
                      />
                      <input
                        type="text"
                        value={editDesc}
                        onChange={(e) => setEditDesc(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitEditing(proj.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className={`h-7 w-full rounded-lg border px-2.5 text-[11px] outline-none ${inputSurface}`}
                        placeholder="项目简介（可选）"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className={`rounded-md px-2 py-1 text-[11px] ${mutedText} ${
                            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-100'
                          }`}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => commitEditing(proj.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                        >
                          <Check className="h-3 w-3" />
                          <span>保存</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className={`mt-2.5 truncate font-mono text-[11px] tabular-nums ${mutedText}`}>
                      {isOpening ? '正在载入工作区…' : metaParts.join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {scopeTab === 'archived' && visibleProjects.length === 0 && (
            <div
              className={`mt-6 flex w-full flex-col items-center justify-center rounded-2xl border border-dashed py-14 text-center ${borderSubtle}`}
            >
              <Archive className={`mb-2 h-7 w-7 opacity-35 ${mutedText}`} />
              <div className="text-xs font-medium">暂无归档项目</div>
              <p className={`mt-1 text-[11.5px] ${mutedText}`}>
                在项目卡片右上角「⋮」菜单中可将暂不常用的项目归档。
              </p>
            </div>
          )}
          </div>
        </div>
      </div>

      {/* 新建空白项目 / 从架构模板新建弹窗 */}
      {createOpen && (
        <div
          data-testid="create-project-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              setCreateOpen(false);
            }
          }}
        >
          <div
            className={`w-full max-w-lg overflow-hidden rounded-2xl border shadow-2xl ${
              isDark
                ? 'border-white/[0.1] bg-[#131624] text-slate-100'
                : 'border-slate-200 bg-white text-slate-900'
            }`}
          >
            <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderSubtle}`}>
              <div className="flex items-center gap-2">
                {createMode === 'blank' ? (
                  <Plus className="h-4 w-4 text-sky-400" />
                ) : (
                  <LayoutTemplate className="h-4 w-4 text-indigo-400" />
                )}
                <span className="text-sm font-semibold">
                  {createMode === 'blank' ? '新建空白项目' : '从架构模板新建'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded p-1 opacity-60 hover:bg-white/[0.08] hover:opacity-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  项目名称
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateSubmit();
                  }}
                  autoFocus
                  placeholder="例如：微服务网关与 RPC 架构"
                  className={`h-9 w-full rounded-xl border px-3 text-xs outline-none ${inputSurface}`}
                />
              </div>

              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  项目说明（可选）
                </label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="简要记录系统边界或团队归属"
                  className={`h-9 w-full rounded-xl border px-3 text-xs outline-none ${inputSurface}`}
                />
              </div>

              {createMode === 'blank' ? (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className={`text-[11px] font-medium ${mutedText}`}>
                      初始画布类型（单选 / 多选）
                    </label>
                    <div className="flex items-center gap-2">
                      <span className={`font-mono text-[10.5px] tabular-nums ${mutedText}`}>
                        已选 {selectedCanvasKinds.length} / {BLANK_CANVAS_OPTIONS.length}
                      </span>
                      {selectedCanvasKinds.length < BLANK_CANVAS_OPTIONS.length && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedCanvasKinds(['architecture', 'er', 'flow'])
                          }
                          className="text-[10.5px] font-medium text-sky-400 transition hover:text-sky-300"
                        >
                          全选
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-2" data-testid="blank-canvas-kind-picker">
                    {BLANK_CANVAS_OPTIONS.map((opt) => {
                      const selected = selectedCanvasKinds.includes(opt.kind);
                      const isOnlySelected = selected && selectedCanvasKinds.length === 1;
                      const accentClasses =
                        opt.kind === 'architecture'
                          ? selected
                            ? isDark
                              ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                              : 'border-sky-500/60 bg-sky-50 text-sky-900'
                            : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`
                          : opt.kind === 'er'
                            ? selected
                              ? isDark
                                ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                                : 'border-amber-500/60 bg-amber-50 text-amber-900'
                              : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`
                            : selected
                              ? isDark
                                ? 'border-violet-500/60 bg-violet-500/15 text-violet-200'
                                : 'border-violet-500/60 bg-violet-50 text-violet-900'
                              : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`;

                      const iconBadgeClasses =
                        opt.kind === 'architecture'
                          ? isDark
                            ? 'border-sky-400/25 bg-sky-500/15 text-sky-300'
                            : 'border-sky-200 bg-sky-100/80 text-sky-600'
                          : opt.kind === 'er'
                            ? isDark
                              ? 'border-amber-400/25 bg-amber-500/15 text-amber-300'
                              : 'border-amber-200 bg-amber-100/80 text-amber-600'
                            : isDark
                              ? 'border-violet-400/25 bg-violet-500/15 text-violet-300'
                              : 'border-violet-200 bg-violet-100/80 text-violet-600';

                      const checkBoxClasses = selected
                        ? opt.kind === 'architecture'
                          ? 'border-sky-400 bg-sky-500 text-white'
                          : opt.kind === 'er'
                            ? 'border-amber-400 bg-amber-500 text-white'
                            : 'border-violet-400 bg-violet-500 text-white'
                        : isDark
                          ? 'border-white/20 bg-transparent text-transparent'
                          : 'border-slate-300 bg-white text-transparent';

                      return (
                        <button
                          key={opt.kind}
                          type="button"
                          data-testid={`canvas-kind-option-${opt.kind}`}
                          aria-pressed={selected}
                          onClick={() => toggleCanvasKind(opt.kind)}
                          title={isOnlySelected ? '至少需保留 1 种初始画布类型' : undefined}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${accentClasses}`}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${iconBadgeClasses}`}
                            >
                              {opt.kind === 'architecture' ? (
                                <Layers className="h-4 w-4" />
                              ) : opt.kind === 'er' ? (
                                <Database className="h-4 w-4" />
                              ) : (
                                <Workflow className="h-4 w-4" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold">{opt.name}</span>
                                <span className="font-mono text-[10px] opacity-65">
                                  {opt.badge}
                                </span>
                              </div>
                              <div className={`mt-0.5 truncate text-[11px] ${mutedText}`}>
                                {opt.description}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${checkBoxClasses}`}
                          >
                            <Check className="h-3 w-3 stroke-[2.5]" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div>
                  <label className={`mb-1.5 block text-[11px] font-medium ${mutedText}`}>
                    初始架构模板
                  </label>
                  <div className="space-y-1.5">
                    {nonBlankTemplates.map((tpl) => {
                      const selected = newTemplate === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setNewTemplate(tpl.id)}
                          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                            selected
                              ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                              : `${borderSubtle} hover:bg-white/[0.04]`
                          }`}
                        >
                          <div className="min-w-0 pr-3">
                            <div className="font-medium">{tpl.name}</div>
                            <div className={`mt-0.5 truncate text-[11px] ${mutedText}`}>
                              {tpl.previewStats} · {tpl.description}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-[10px] opacity-75">
                            {tpl.badge}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className={`mb-1.5 block text-[11px] font-medium ${mutedText}`}>
                  存储方式
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!isDesktop}
                    onClick={() => setNewStorageMode('local')}
                    className={`flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      newStorageMode === 'local'
                        ? 'border-emerald-500/60 bg-emerald-500/15'
                        : `${borderSubtle} hover:bg-white/[0.04]`
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
                      <HardDrive className="h-3.5 w-3.5" />
                      <span>本地磁盘目录 (.arch/)</span>
                    </div>
                    <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                      {isDesktop
                        ? '落盘 Git 友好 YAML（支持默认工作空间或指定代码仓）'
                        : '仅桌面端可用（当前为浏览器模式）'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewStorageMode('sandbox')}
                    className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                      newStorageMode === 'sandbox'
                        ? 'border-sky-500/60 bg-sky-500/15'
                        : `${borderSubtle} hover:bg-white/[0.04]`
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-sky-400">
                      <Boxes className="h-3.5 w-3.5" />
                      <span>工作台沙盒项目</span>
                    </div>
                    <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                      即开即画，自动保存在本地浏览器存储中
                    </span>
                  </button>
                </div>

                {isDesktop && newStorageMode === 'local' && (
                  <div
                    className={`mt-2.5 rounded-xl border p-3 ${borderSubtle} ${
                      isDark ? 'bg-white/[0.02]' : 'bg-slate-50/80'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setLocalTargetMode('default_workspace')}
                          className={`rounded-md px-2.5 py-1 font-medium transition ${
                            localTargetMode === 'default_workspace'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : `${mutedText} hover:text-slate-200`
                          }`}
                        >
                          默认工作空间（推荐）
                        </button>
                        <button
                          type="button"
                          onClick={() => setLocalTargetMode('pick_directory')}
                          className={`rounded-md px-2.5 py-1 font-medium transition ${
                            localTargetMode === 'pick_directory'
                              ? 'bg-violet-500/20 text-violet-300'
                              : `${mutedText} hover:text-slate-200`
                          }`}
                        >
                          手动指定代码仓目录…
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCreateOpen(false);
                          openSettings('workspace');
                        }}
                        className="text-[11px] font-medium text-sky-400 hover:underline"
                      >
                        更改默认目录
                      </button>
                    </div>
                    <div className={`mt-2 font-mono text-[10.5px] leading-relaxed ${mutedText}`}>
                      {localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== '' ? (
                        <span className="break-all">
                          将自动创建至：
                          <span className="text-emerald-400">
                            {joinWorkspacePreviewPath(
                              effectiveWorkspaceRoot,
                              newName.trim() || '未命名架构项目',
                            )}
                          </span>
                        </span>
                      ) : (
                        <span>点击下方按钮后弹出系统目录选择器，适合挂载已有业务代码仓库。</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderSubtle}`}>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className={`rounded-xl px-3.5 py-1.5 text-xs ${mutedText} hover:bg-white/[0.06]`}
              >
                取消
              </button>
              <button
                type="button"
                disabled={creating || newName.trim() === ''}
                onClick={() => void handleCreateSubmit()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-sky-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
              >
                <span>
                  {creating
                    ? '创建中…'
                    : newStorageMode === 'local'
                      ? localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== ''
                        ? '在工作空间中创建'
                        : '选择目录并创建'
                      : '创建并进入画布'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除项目 / 移出列表二次确认弹窗（防止单次误点永久清空沙盒项目） */}
      {pendingDeleteProject !== null && (
        <div
          data-testid="delete-project-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-project-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setPendingDeleteProject(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl ${
              isDark
                ? 'border-slate-700/90 bg-[#0F172A] text-slate-100'
                : 'border-slate-200 bg-white text-slate-900'
            }`}
          >
            <div className="flex items-start gap-3 px-5 py-4">
              <div
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  pendingDeleteProject.kind === 'sandbox'
                    ? 'bg-rose-500/15 text-rose-400'
                    : 'bg-amber-500/15 text-amber-400'
                }`}
              >
                <AlertTriangle className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="delete-project-confirm-title"
                  className="text-sm font-semibold leading-snug"
                >
                  {pendingDeleteProject.kind === 'local'
                    ? `移出项目「${pendingDeleteProject.name}」？`
                    : `永久删除沙盒项目「${pendingDeleteProject.name}」？`}
                </h3>
                <p className={`mt-1.5 text-xs leading-relaxed ${mutedText}`}>
                  {pendingDeleteProject.kind === 'local'
                    ? '仅会从最近项目列表中移除该快捷入口，不会删除本地磁盘上的 .arch/ 架构文件，后续可随时重新打开目录。'
                    : '此操作会永久清除浏览器沙盒中保存的全部模型、视图与草稿数据，且无法撤销。'}
                </p>
              </div>
            </div>

            <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderSubtle}`}>
              <button
                type="button"
                data-testid="delete-project-cancel-btn"
                onClick={() => setPendingDeleteProject(null)}
                className={`rounded-xl px-3.5 py-1.5 text-xs ${mutedText} hover:bg-white/[0.06]`}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="delete-project-confirm-btn"
                onClick={() => {
                  const target = pendingDeleteProject;
                  setPendingDeleteProject(null);
                  removeProjectFromList(target.id);
                  setNotice({
                    type: 'ok',
                    text:
                      target.kind === 'local'
                        ? `已将「${target.name}」移出最近项目列表`
                        : `已永久删除沙盒项目「${target.name}」`,
                  });
                }}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 ${
                  pendingDeleteProject.kind === 'sandbox'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {pendingDeleteProject.kind === 'local' ? '确认移出列表' : '确认永久删除'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 主页独立工程资产导入弹窗（Docker Compose / PostgreSQL DDL / OpenAPI & Protobuf） */}
      <HomeImportModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
