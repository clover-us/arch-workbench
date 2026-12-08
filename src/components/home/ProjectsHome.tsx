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
  Cloud,
  Cpu,
  Download,
  FolderKanban,
  FolderOpen,
  GitFork,
  LayoutTemplate,
  LogOut,
  Menu,
  Moon,
  MoreVertical,
  Network,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Settings2,
  Sun,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  PROJECT_TEMPLATES,
  type ProjectTemplateId,
} from '../../core/schema/projectTemplates';
import type { ViewKind } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import type { ProjectEntry } from '../../utils/projectRegistry';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import { APP_VERSION } from '../../utils/updateChecker';
import {
  handleNativeWindowDragDoubleClick,
  handleNativeWindowDragMouseDown,
  WindowControls,
} from '../window/WindowControls';
import { HomeCreateProjectModal } from './HomeCreateProjectModal';
import { HomeDeleteProjectModal } from './HomeDeleteProjectModal';
import { HomeImportModal } from './HomeImportModal';

type HomeScopeTab = 'active' | 'archived' | 'cloud';

const CANCEL_DIR_PICK_MESSAGE = {
  zh: '已取消选择目录',
  en: 'Directory selection cancelled',
} as const;

function isDirectoryPickCancelled(message: string): boolean {
  const trimmed = message.trim();
  return (
    trimmed === CANCEL_DIR_PICK_MESSAGE.zh ||
    trimmed === CANCEL_DIR_PICK_MESSAGE.en ||
    /^((directory|folder)\s+selection\s+cancel|cancelled?\s+(directory|folder))/i.test(trimmed)
  );
}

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
  const cloud = useWorkspaceStore((s) => s.cloud);
  const openAuthModal = useWorkspaceStore((s) => s.openAuthModal);
  const logoutCloud = useWorkspaceStore((s) => s.logoutCloud);
  const refreshCloudProjects = useWorkspaceStore((s) => s.refreshCloudProjects);
  const openCloudProject = useWorkspaceStore((s) => s.openCloudProject);
  const deleteCloudProject = useWorkspaceStore((s) => s.deleteCloudProject);
  const openTeamModal = useWorkspaceStore((s) => s.openTeamModal);
  const setActiveOrgFilter = useWorkspaceStore((s) => s.setActiveOrgFilter);
  const { locale, t, tr, setLocale } = useI18n();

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

  // 卡片更多菜单（⋮）、左上角菜单（≡）与右上角云账号浮层菜单
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [topMenuOpen, setTopMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const topMenuRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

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

  // 点击外部关闭卡片菜单、左上角菜单或账号菜单
  useEffect(() => {
    if (menuOpenId === null && !topMenuOpen && !accountMenuOpen) return;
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
      if (
        accountMenuOpen &&
        accountMenuRef.current !== null &&
        e.target instanceof Node &&
        !accountMenuRef.current.contains(e.target)
      ) {
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpenId, topMenuOpen, accountMenuOpen]);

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
        text: tr(
          '当前为浏览器模式；请在桌面端点击「打开本地目录」直接挂载本地 .arch/ 仓库。',
          'Running in browser mode; use the desktop app to mount a local .arch/ repository.',
        ),
      });
      return;
    }
    const res = await pickAndOpenLocalWorkspace();
    if (!res.ok && !isDirectoryPickCancelled(res.message)) {
      setNotice({ type: 'err', text: res.message });
    }
  };

  const openCreateModal = (tplId: ProjectTemplateId): void => {
    const isBlank = tplId === 'blank';
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === tplId);
    setCreateMode(isBlank ? 'blank' : 'template');
    setNewTemplate(isBlank ? 'blank' : tplId);
    setSelectedCanvasKinds(['architecture']);
    setNewName(
      isBlank
        ? tr('未命名架构项目', 'Untitled Architecture')
        : (tpl?.defaultProjectName ?? tr('未命名架构项目', 'Untitled Architecture')),
    );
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
          if (!isDirectoryPickCancelled(res.message)) {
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
            title={tr('导航菜单', 'Navigation Menu')}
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
                    <span className="truncate">
                      {tr(`继续：${activeProject.name}`, `Resume: ${activeProject.name}`)}
                    </span>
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
                <span>{tr('新建空白项目', 'New Blank Project')}</span>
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
                <span>{tr('从架构模板新建', 'New from Template')}</span>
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
                <span>{tr('导入工程资产', 'Import Assets')}</span>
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
                <span>{tr('打开本地目录 (.arch/)', 'Open Local Repo (.arch/)')}</span>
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
                <span>{tr('本地 MCP Server 配置', 'Local MCP Server Config')}</span>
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
                <span>
                  {isDark ? tr('切换亮色主题', 'Switch to Light Theme') : tr('切换暗色主题', 'Switch to Dark Theme')}
                </span>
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
                <span>{tr('设置', 'Settings')}</span>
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
          <span className="leading-none">ArchWeft Studio</span>
        </div>

        {/* 右侧：极简纯图标区（手动同步 + 用户账号 + MCP + 主题）+ 版本号 + 语言 */}
        <div className="flex min-w-0 items-center justify-end gap-1 justify-self-end">
          {cloud.user !== null && (
            <button
              type="button"
              data-testid="home-cloud-sync-btn"
              disabled={cloud.loadingProjects}
              onClick={() => void refreshCloudProjects()}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition disabled:opacity-45 ${
                isDark
                  ? 'text-slate-400 hover:bg-white/[0.06] hover:text-sky-300'
                  : 'text-slate-500 hover:bg-slate-200/70 hover:text-sky-700'
              }`}
              title={tr('手动同步云端项目列表', 'Manually sync cloud projects')}
              aria-label={tr('手动同步云端项目列表', 'Manually sync cloud projects')}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${cloud.loadingProjects ? 'animate-spin text-sky-400' : ''}`}
              />
            </button>
          )}

          <div ref={accountMenuRef} className="relative flex items-center">
            <button
              type="button"
              data-testid="home-cloud-auth-btn"
              onClick={() => {
                if (cloud.user !== null) {
                  setAccountMenuOpen((v) => !v);
                } else {
                  openAuthModal();
                }
              }}
              className={`relative inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
                cloud.user !== null
                  ? isDark
                    ? 'bg-sky-500/20 text-sky-300 hover:bg-sky-500/30'
                    : 'bg-sky-100 text-sky-700 hover:bg-sky-200/80'
                  : isDark
                    ? 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'
                    : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-900'
              }`}
              title={
                cloud.user !== null
                  ? tr(
                      `${cloud.user.displayName} (${cloud.user.email})`,
                      `${cloud.user.displayName} (${cloud.user.email})`,
                    )
                  : tr('登录 ArchWeft 云同步', 'Sign in to ArchWeft Cloud')
              }
              aria-label={
                cloud.user !== null
                  ? tr('云账号菜单', 'Cloud Account Menu')
                  : tr('登录 ArchWeft 云同步', 'Sign in to ArchWeft Cloud')
              }
            >
              {cloud.user !== null ? (
                <>
                  <span className="text-[10.5px] font-semibold uppercase leading-none">
                    {(cloud.user.displayName.trim()[0] ?? cloud.user.email[0] ?? 'U').toUpperCase()}
                  </span>
                  <span className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400 ring-1 ring-[#0A0A11]" />
                </>
              ) : (
                <User className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>

            {accountMenuOpen && cloud.user !== null && (
              <div
                data-testid="home-account-menu"
                className={`absolute right-0 top-8 z-50 w-56 rounded-xl border p-1.5 text-xs shadow-2xl ${
                  isDark
                    ? 'border-white/[0.12] bg-[#12131F] text-slate-200'
                    : 'border-slate-200 bg-white text-slate-800'
                }`}
              >
                <div className={`border-b px-2.5 py-2 ${borderSubtle}`}>
                  <div className="truncate font-semibold">{cloud.user.displayName}</div>
                  <div className={`truncate text-[10.5px] ${mutedText}`}>{cloud.user.email}</div>
                  <div className={`mt-1 truncate font-mono text-[9.5px] ${mutedText}`}>
                    {cloud.sourceMode === 'custom'
                      ? tr(`资源源：自有源 · ${cloud.serverUrl || '未配置'}`, `Sync: Custom · ${cloud.serverUrl || 'unset'}`)
                      : tr('资源源：官方平台', 'Sync: Official Platform')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setScopeTab('cloud');
                    void refreshCloudProjects();
                  }}
                  className={`mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                    isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                  }`}
                >
                  <RefreshCw className="h-3.5 w-3.5 text-sky-400" />
                  <span>{tr('手动同步云端项目', 'Sync Cloud Projects')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    openSettings('workspace');
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                    isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-slate-100'
                  }`}
                >
                  <Settings2 className="h-3.5 w-3.5 text-slate-400" />
                  <span>{tr('配置云同步资源源', 'Configure Sync Resource')}</span>
                </button>
                <div className={`my-1 border-t ${borderSubtle}`} />
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void logoutCloud();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{tr('退出登录', 'Sign Out')}</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={openMcpConfig}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
              isDark
                ? 'text-slate-400 hover:bg-white/[0.06] hover:text-sky-300'
                : 'text-slate-500 hover:bg-slate-200/70 hover:text-sky-700'
            }`}
            title={tr('本地 MCP Server 接入配置', 'Local MCP Server Configuration')}
            aria-label={tr('本地 MCP Server 接入配置', 'Local MCP Server Configuration')}
          >
            <Cpu className="h-3.5 w-3.5 shrink-0" />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
              isDark
                ? 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'
                : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-900'
            }`}
            title={isDark ? tr('切换亮色主题', 'Switch to Light Theme') : tr('切换暗色主题', 'Switch to Dark Theme')}
          >
            {isDark ? <Sun className="h-3.5 w-3.5 shrink-0" /> : <Moon className="h-3.5 w-3.5 shrink-0" />}
          </button>

          {updateCheckStatus === 'downloading' ? (
            <button
              type="button"
              data-testid="home-update-progress-pill"
              onClick={() => openSettings('about')}
              className="relative inline-flex h-6 items-center gap-1.5 overflow-hidden rounded-md border border-sky-500/40 bg-sky-500/12 px-2.5 font-sans text-[10.5px] font-semibold leading-none text-sky-400 transition hover:bg-sky-500/20"
              title={tr('点击查看新版安装包实时下载进度与详情', 'Click to view update download progress and details')}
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
                  ? tr('校验中…', 'Verifying…')
                  : updateDownloadProgress?.phase === 'launching'
                    ? tr('启动安装…', 'Launching…')
                    : updateDownloadProgress?.percent !== null &&
                        updateDownloadProgress?.percent !== undefined
                      ? tr(`下载中 ${updateDownloadProgress.percent}%`, `Downloading ${updateDownloadProgress.percent}%`)
                      : tr('准备下载…', 'Preparing…')}
              </span>
            </button>
          ) : updateCheckStatus === 'available' && updateInfo !== null ? (
            <div className="inline-flex items-center overflow-hidden rounded-md border border-sky-500/35 bg-sky-500/15">
              <button
                type="button"
                onClick={() => openSettings('about')}
                className="inline-flex h-6 items-center gap-1 px-2 font-sans text-[10.5px] font-semibold leading-none text-sky-400 transition hover:bg-sky-500/20"
                title={tr(
                  `发现新版本 v${updateInfo.latestVersion}，点击查看更新说明`,
                  `Update v${updateInfo.latestVersion} available — click for release notes`,
                )}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                <span>{tr(`新版本 v${updateInfo.latestVersion}`, `Update v${updateInfo.latestVersion}`)}</span>
              </button>
              <button
                type="button"
                data-testid="home-update-quick-download"
                onClick={() => {
                  openSettings('about');
                  void installLatestUpdate();
                }}
                className="inline-flex h-6 items-center justify-center border-l border-sky-500/30 px-1.5 text-sky-400 transition hover:bg-sky-500/25"
                title={isDesktop ? tr('一键下载并启动更新向导', 'Download & launch updater') : tr('前往下载新版本', 'Download latest release')}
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
            title={tr('切换界面语言', 'Switch Language')}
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
            aria-label={tr('关闭提示', 'Dismiss notice')}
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
                    src={isDark ? './icon.png' : './icon-light.png'}
                    alt="ArchWeft"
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
                    style={{
                      backgroundImage: isDark
                        ? 'linear-gradient(90deg, #7DD3FC 0%, #67E8F9 50%, #818CF8 100%)'
                        : 'linear-gradient(90deg, #0284C7 0%, #0891B2 50%, #4F46E5 100%)',
                    }}
                  >
                    ArchWeft
                  </span>
                  {locale === 'zh' ? (
                    <>
                      <span className="text-lg font-normal opacity-35">·</span>
                      <span className={isDark ? 'text-slate-100' : 'text-slate-800'}>
                        织构
                      </span>
                    </>
                  ) : null}
                </h1>
              </div>

              <p
                className={`mt-3 font-mono text-[12px] italic tracking-wide ${
                  isDark ? 'text-sky-400/90' : 'text-sky-600'
                }`}
              >
                Architecture truth, woven into Git.
              </p>
              <p className={`mt-1.5 text-[12.5px] tracking-wide ${mutedText}`}>
                {tr(
                  '经纬成构，让系统架构与代码共生。',
                  'Structure as warp, views as weft — local-first architecture woven into Git.',
                )}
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
                      ? 'bg-violet-600 bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-violet-600/30'
                      : `${mutedText} ${isDark ? 'hover:text-slate-200' : 'hover:text-slate-900'}`
                  }`}
                  style={
                    scopeTab === 'active'
                      ? { backgroundImage: 'linear-gradient(90deg, #7C3AED 0%, #6366F1 100%)' }
                      : undefined
                  }
                >
                  <FolderKanban className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('home.myProjects')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setScopeTab('archived')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium leading-none transition ${
                    scopeTab === 'archived'
                      ? 'bg-violet-600 bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-violet-600/30'
                      : `${mutedText} ${isDark ? 'hover:text-slate-200' : 'hover:text-slate-900'}`
                  }`}
                  style={
                    scopeTab === 'archived'
                      ? { backgroundImage: 'linear-gradient(90deg, #7C3AED 0%, #6366F1 100%)' }
                      : undefined
                  }
                >
                  <Archive className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {t('home.archivedProjects')}{archivedProjectsCount > 0 ? ` (${archivedProjectsCount})` : ''}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="home-tab-cloud"
                  onClick={() => {
                    setScopeTab('cloud');
                    if (cloud.user !== null) {
                      void refreshCloudProjects();
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium leading-none transition ${
                    scopeTab === 'cloud'
                      ? 'bg-sky-600 bg-gradient-to-r from-sky-600 to-indigo-500 text-white shadow-sm shadow-sky-600/30'
                      : `${mutedText} ${isDark ? 'hover:text-slate-200' : 'hover:text-slate-900'}`
                  }`}
                >
                  <Cloud className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {tr('云端项目', 'Cloud')}
                    {cloud.projects.length > 0 ? ` (${cloud.projects.length})` : ''}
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
                  title={tr(
                    '从 Docker Compose / PostgreSQL SQL / OpenAPI / Protobuf 导入并创建新项目',
                    'Import from Docker Compose / PostgreSQL SQL / OpenAPI / Protobuf to create a project',
                  )}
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
                    title={
                      isHeaderCollapsed
                        ? tr('展开顶部品牌区', 'Expand header banner')
                        : tr('收起顶部品牌区以浏览更多项目', 'Collapse header banner to browse more projects')
                    }
                    aria-label={
                      isHeaderCollapsed
                        ? tr('展开顶部品牌区', 'Expand header banner')
                        : tr('收起顶部品牌区', 'Collapse header banner')
                    }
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
          {scopeTab === 'cloud' ? (
            <div data-testid="home-cloud-projects-panel" className="space-y-3">
              {cloud.user === null ? (
                <div
                  className={`flex flex-col items-center justify-center rounded-2xl border p-8 text-center ${borderSubtle} ${
                    isDark ? 'bg-white/[0.02]' : 'bg-white/80'
                  }`}
                >
                  <Cloud className="h-8 w-8 text-sky-400" />
                  <h3 className="mt-3 text-sm font-semibold">
                    {tr('连接 ArchWeft 云端空间', 'Connect ArchWeft Cloud')}
                  </h3>
                  <p className={`mt-1 max-w-md text-xs ${mutedText}`}>
                    {tr(
                      '支持邮箱验证码/密码与 GitHub OAuth 登录，兼容官方云服务与企业内网 Docker 自建部署。本地项目始终离线完整可用。',
                      'Sign in via Email OTP/Password or GitHub OAuth (supports SaaS and self-hosted Docker). Local projects always remain 100% offline-first.',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={openAuthModal}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                  >
                    <Cloud className="h-3.5 w-3.5" />
                    <span>{tr('登录或配置云端地址', 'Sign In / Configure Cloud')}</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="cloud-scope-all"
                        onClick={() => void setActiveOrgFilter('all')}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                          cloud.activeOrgFilter === 'all'
                            ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                            : actionBtnClass
                        }`}
                      >
                        {tr('全部空间', 'All Spaces')}
                      </button>
                      <button
                        type="button"
                        data-testid="cloud-scope-personal"
                        onClick={() => void setActiveOrgFilter('personal')}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                          cloud.activeOrgFilter === 'personal'
                            ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                            : actionBtnClass
                        }`}
                      >
                        {tr('个人空间', 'Personal')}
                      </button>
                      {cloud.orgs.map((org) => (
                        <button
                          key={org.id}
                          type="button"
                          data-testid={`cloud-scope-org-${org.id}`}
                          onClick={() => void setActiveOrgFilter(org.id)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                            cloud.activeOrgFilter === org.id
                              ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-400'
                              : actionBtnClass
                          }`}
                        >
                          <Users className="h-3 w-3" />
                          <span className="max-w-[120px] truncate">{org.name}</span>
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="home-open-team-modal-btn"
                        onClick={() => void openTeamModal()}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${actionBtnClass}`}
                      >
                        <Users className="h-3 w-3 text-indigo-400" />
                        <span>{tr('团队空间', 'Teams')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void refreshCloudProjects()}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition ${actionBtnClass}`}
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${cloud.loadingProjects ? 'animate-spin' : ''}`}
                        />
                        <span>{tr('刷新', 'Refresh')}</span>
                      </button>
                    </div>
                  </div>
                  {cloud.syncError !== null && (
                    <div
                      data-testid="home-cloud-sync-error"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-[11.5px] text-rose-400"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {tr(
                            `云同步源请求失败：${cloud.syncError}`,
                            `Cloud sync error: ${cloud.syncError}`,
                          )}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => openSettings('workspace')}
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25"
                      >
                        {tr('检查同步源设置', 'Check Sync Settings')}
                      </button>
                    </div>
                  )}
                  {cloud.projects.length === 0 ? (
                    <div
                      className={`rounded-2xl border p-8 text-center text-xs ${borderSubtle} ${mutedText}`}
                    >
                      {tr(
                        '暂无云端项目。打开任意本地/沙盒项目后点击右下角「同步到云端」即可上传。',
                        'No cloud projects yet. Open any local or sandbox project and click "Save to Cloud" to upload.',
                      )}
                    </div>
                  ) : (
                    <div className="grid w-full grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                      {cloud.projects.map((cp) => (
                        <div
                          key={cp.id}
                          className={`group flex min-h-[104px] flex-col justify-between rounded-xl border px-4 py-3.5 backdrop-blur-md transition ${cardSurface}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => void openCloudProject(cp.id)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="flex items-center gap-2">
                                <Cloud className="h-4 w-4 shrink-0 text-sky-400" />
                                <span className="truncate text-[13.5px] font-semibold group-hover:text-sky-400">
                                  {cp.name}
                                </span>
                              </div>
                              <div className={`mt-1.5 font-mono text-[10.5px] ${mutedText}`}>
                                v{cp.headRevision} · {tr(`${cp.entityCount} 实体`, `${cp.entityCount} entities`)} ·{' '}
                                {tr(`${cp.viewCount} 视图`, `${cp.viewCount} views`)}
                              </div>
                              {cp.orgId !== undefined && cp.orgId !== null && (
                                <div className="mt-1.5 flex items-center gap-1 text-[10px]">
                                  <span className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-400">
                                    <Users className="h-2.5 w-2.5" />
                                    {cloud.orgs.find((o) => o.id === cp.orgId)?.name ??
                                      tr('团队项目', 'Team')}
                                  </span>
                                  {cp.role !== undefined && (
                                    <span className={`rounded bg-slate-500/15 px-1.5 py-0.5 ${mutedText}`}>
                                      {cp.role === 'owner'
                                        ? tr('管理员', 'Owner')
                                        : cp.role === 'editor'
                                          ? tr('编辑者', 'Editor')
                                          : tr('只读', 'Viewer')}
                                    </span>
                                  )}
                                </div>
                              )}
                            </button>
                            {(cp.role === undefined || cp.role === 'owner') && (
                              <button
                                type="button"
                                onClick={() => void deleteCloudProject(cp.id)}
                                title={tr('删除云端项目', 'Delete cloud project')}
                                className="rounded p-1 opacity-55 transition hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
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
                    {t('home.newBlankProject')}
                  </div>
                </div>

                <p className={`mt-2.5 truncate text-[11.5px] leading-snug ${mutedText}`}>
                  {tr('自选架构、ER 或时序画布，从零构建', 'Pick architecture, ER, or sequence views')}
                </p>
              </button>
            )}

            {visibleProjects.map((proj, idx) => {
              const isEditing = editingId === proj.id;
              const isOpening = openingId === proj.id;
              const isMenuOpen = menuOpenId === proj.id;

              const metaParts: string[] = [
                proj.kind === 'local' ? t('home.localProject') : t('home.sandboxProject'),
              ];
              if (proj.gitBranch !== undefined && proj.gitBranch !== null) {
                metaParts.push(proj.gitBranch);
              }
              metaParts.push(
                tr(
                  `${proj.entityCount} 实体`,
                  proj.entityCount === 1 ? '1 entity' : `${proj.entityCount} entities`,
                ),
              );
              metaParts.push(
                tr(
                  `${proj.viewCount} 视图`,
                  proj.viewCount === 1 ? '1 view' : `${proj.viewCount} views`,
                ),
              );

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
                  title={
                    proj.rootDir ??
                    (proj.id === 'proj_demo_commerce'
                      ? tr(
                          proj.description ?? proj.name,
                          'Built-in Commerce Microservices + Order DB ER & Core Flows Demo',
                        )
                      : (proj.description ?? proj.name))
                  }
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
                          title={tr('已置顶（点击取消置顶）', 'Pinned (click to unpin)')}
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
                        title={tr('项目操作', 'Project actions')}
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
                            <span>{proj.pinned ? tr('取消置顶', 'Unpin') : tr('置顶项目', 'Pin Project')}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => startEditing(proj)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${menuItemHover}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>{tr('重命名', 'Rename')}</span>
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
                                <span>{tr('恢复到我的项目', 'Restore to My Projects')}</span>
                              </>
                            ) : (
                              <>
                                <Archive className="h-3.5 w-3.5" />
                                <span>{tr('归档项目', 'Archive Project')}</span>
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
                              {proj.kind === 'local'
                                ? tr('移出列表', 'Remove from List')
                                : tr('删除项目', 'Delete Project')}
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
                        placeholder={tr('项目名称', 'Project name')}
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
                        placeholder={tr('项目简介（可选）', 'Description (optional)')}
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className={`rounded-md px-2 py-1 text-[11px] ${mutedText} ${
                            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-100'
                          }`}
                        >
                          {tr('取消', 'Cancel')}
                        </button>
                        <button
                          type="button"
                          onClick={() => commitEditing(proj.id)}
                          className="inline-flex items-center gap-1 rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                        >
                          <Check className="h-3 w-3" />
                          <span>{tr('保存', 'Save')}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className={`mt-2.5 truncate font-mono text-[11px] tabular-nums ${mutedText}`}>
                      {isOpening ? tr('正在载入工作区…', 'Loading workspace…') : metaParts.join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          )}

          {scopeTab === 'archived' && visibleProjects.length === 0 && (
            <div
              className={`mt-6 flex w-full flex-col items-center justify-center rounded-2xl border border-dashed py-14 text-center ${borderSubtle}`}
            >
              <Archive className={`mb-2 h-7 w-7 opacity-35 ${mutedText}`} />
              <div className="text-xs font-medium">{tr('暂无归档项目', 'No archived projects')}</div>
              <p className={`mt-1 text-[11.5px] ${mutedText}`}>
                {tr(
                  '在项目卡片右上角「⋮」菜单中可将暂不常用的项目归档。',
                  'Use the "⋮" menu on any project card to archive projects you are not actively working on.',
                )}
              </p>
            </div>
          )}
          </div>
        </div>
      </div>

      {/* 新建空白项目 / 从架构模板新建弹窗 */}
      <HomeCreateProjectModal
        open={createOpen}
        isDark={isDark}
        isDesktop={isDesktop}
        createMode={createMode}
        newName={newName}
        newDesc={newDesc}
        newTemplate={newTemplate}
        selectedCanvasKinds={selectedCanvasKinds}
        newStorageMode={newStorageMode}
        localTargetMode={localTargetMode}
        effectiveWorkspaceRoot={effectiveWorkspaceRoot}
        nonBlankTemplates={nonBlankTemplates}
        creating={creating}
        borderSubtle={borderSubtle}
        mutedText={mutedText}
        inputSurface={inputSurface}
        onNameChange={setNewName}
        onDescChange={setNewDesc}
        onTemplateChange={setNewTemplate}
        onToggleCanvasKind={toggleCanvasKind}
        onSelectAllCanvasKinds={() => setSelectedCanvasKinds(['architecture', 'er', 'flow'])}
        onStorageModeChange={setNewStorageMode}
        onLocalTargetModeChange={setLocalTargetMode}
        onOpenWorkspaceSettings={() => {
          setCreateOpen(false);
          openSettings('workspace');
        }}
        onSubmit={() => void handleCreateSubmit()}
        onClose={() => setCreateOpen(false)}
      />

      {/* 删除项目 / 移出列表二次确认弹窗 */}
      <HomeDeleteProjectModal
        project={pendingDeleteProject}
        isDark={isDark}
        borderSubtle={borderSubtle}
        mutedText={mutedText}
        onCancel={() => setPendingDeleteProject(null)}
        onConfirm={(target) => {
          setPendingDeleteProject(null);
          removeProjectFromList(target.id);
          setNotice({
            type: 'ok',
            text:
              target.kind === 'local'
                ? tr(
                    `已将「${target.name}」移出最近项目列表`,
                    `Removed "${target.name}" from recent projects`,
                  )
                : tr(
                    `已永久删除沙盒项目「${target.name}」`,
                    `Permanently deleted sandbox project "${target.name}"`,
                  ),
          });
        }}
      />

      {/* 主页独立工程资产导入弹窗（Docker Compose / PostgreSQL DDL / OpenAPI & Protobuf） */}
      <HomeImportModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
