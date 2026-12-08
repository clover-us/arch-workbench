import { useEffect, useState } from 'react';
import {
  Boxes,
  Cloud,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  LogOut,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type { PersistDebounceMs } from '../../utils/appPreferences';
import { OFFICIAL_CLOUD_API_URL, pingCloudServerHealth } from '../../utils/cloudClient';
import { useI18n } from '../../utils/i18n';
import {
  isTauriDesktopRuntime,
  tauriEnsureWorkspaceRoot,
  tauriPickWorkspaceDirectory,
  tauriRevealInExplorer,
} from '../../utils/tauriBridge';

interface WorkspaceStorageTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
}

export function WorkspaceStorageTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
}: WorkspaceStorageTabProps) {
  const projects = useWorkspaceStore((s) => s.projects);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const recommendedWorkspaceRoot = useWorkspaceStore((s) => s.recommendedWorkspaceRoot);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const clearSandboxProjects = useWorkspaceStore((s) => s.clearSandboxProjects);
  const resolveDefaultWorkspaceRoot = useWorkspaceStore((s) => s.resolveDefaultWorkspaceRoot);
  const scanWorkspaceRoot = useWorkspaceStore((s) => s.scanWorkspaceRoot);
  const cloud = useWorkspaceStore((s) => s.cloud);
  const setCloudSourceConfig = useWorkspaceStore((s) => s.setCloudSourceConfig);
  const openAuthModal = useWorkspaceStore((s) => s.openAuthModal);
  const logoutCloud = useWorkspaceStore((s) => s.logoutCloud);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);

  const [confirmClear, setConfirmClear] = useState(false);
  const [wsRootStatus, setWsRootStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [scanningWsRoot, setScanningWsRoot] = useState(false);
  const [customCloudInput, setCustomCloudInput] = useState(cloud.customServerUrl);
  const [customTokenInput, setCustomTokenInput] = useState(cloud.customSyncToken);
  const [draftCloudMode, setDraftCloudMode] = useState<'official' | 'custom'>(cloud.sourceMode);
  const [testingCloud, setTestingCloud] = useState(false);
  const [cloudPingNotice, setCloudPingNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const { tr } = useI18n();

  useEffect(() => {
    setDraftCloudMode(cloud.sourceMode);
  }, [cloud.sourceMode]);

  useEffect(() => {
    setCustomCloudInput(cloud.customServerUrl);
  }, [cloud.customServerUrl]);

  useEffect(() => {
    setCustomTokenInput(cloud.customSyncToken);
  }, [cloud.customSyncToken]);

  const handleTestCloudHealth = async (): Promise<void> => {
    const targetUrl =
      draftCloudMode === 'custom'
        ? customCloudInput.trim() || cloud.customServerUrl
        : OFFICIAL_CLOUD_API_URL;
    if (
      draftCloudMode === 'custom' &&
      (cloud.sourceMode !== 'custom' ||
        customCloudInput.trim() !== cloud.customServerUrl ||
        customTokenInput.trim() !== cloud.customSyncToken)
    ) {
      setCloudSourceConfig({
        sourceMode: 'custom',
        customServerUrl: customCloudInput.trim(),
        customSyncToken: customTokenInput.trim(),
      });
    }
    setTestingCloud(true);
    setCloudPingNotice(null);
    try {
      const res = await pingCloudServerHealth(targetUrl);
      if (res.ok) {
        const metaParts: string[] = [`${res.latencyMs}ms`];
        if (res.version !== undefined) metaParts.push(`v${res.version}`);
        if (res.remoteJwksConfigured === true) {
          metaParts.push('JWKS');
        } else if (res.jwksEnabled === true || res.authAlg === 'RS256') {
          metaParts.push('RS256/JWKS');
        }
        const tokenHint =
          res.syncTokenRequired === true && customTokenInput.trim() === ''
            ? tr(' · 服务端要求填写自有源访问令牌', ' · Sync token required by server')
            : '';
        setCloudPingNotice({
          ok: true,
          text: tr(
            `连通正常（${metaParts.join(' · ')}）${tokenHint}`,
            `Connected (${metaParts.join(' · ')})${tokenHint}`,
          ),
        });
      } else {
        setCloudPingNotice({
          ok: false,
          text: tr(
            `连接失败：${res.error ?? '未知错误'}`,
            `Connection failed: ${res.error ?? 'Unknown error'}`,
          ),
        });
      }
    } finally {
      setTestingCloud(false);
    }
  };

  const isDesktop = isTauriDesktopRuntime();
  const localCount = projects.filter((p) => p.kind === 'local').length;
  const sandboxCount = projects.filter((p) => p.kind === 'sandbox').length;

  useEffect(() => {
    if (isDesktop) {
      void resolveDefaultWorkspaceRoot();
    }
  }, [isDesktop, resolveDefaultWorkspaceRoot]);

  const handleExportProjectList = (): void => {
    const blob = new Blob([JSON.stringify(projects, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `arch-workbench-projects-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const configuredRoot = appPreferences.defaultWorkspaceRoot.trim();
  const effectiveRoot = configuredRoot !== '' ? configuredRoot : (recommendedWorkspaceRoot ?? '');
  const isCustomRoot = configuredRoot !== '';

  return (
    <div className="space-y-3.5">
      {/* 启动默认页 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('应用启动默认入口', 'Startup Entry Screen')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '选择启动时先进入项目主页，或直接恢复最近编辑的画布',
              'Open Projects Home on launch or jump straight back to your last canvas',
            )}
          </div>
        </div>
        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          <button
            type="button"
            onClick={() => updateAppPreferences({ startupRoute: 'home' })}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
              appPreferences.startupRoute === 'home' ? segActive : segIdle
            }`}
          >
            {tr('项目主页', 'Projects Home')}
          </button>
          <button
            type="button"
            onClick={() => updateAppPreferences({ startupRoute: 'last_workspace' })}
            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
              appPreferences.startupRoute === 'last_workspace' ? segActive : segIdle
            }`}
          >
            {tr('恢复上次画布', 'Resume Last Canvas')}
          </button>
        </div>
      </div>

      {/* 默认新建存储方式 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('新建项目默认存储', 'Default Storage for New Projects')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {isDesktop
              ? tr(
                  '桌面端推荐直接落盘到本地代码仓库 .arch/ 目录',
                  'Desktop recommends local .arch/ YAML files for Git-friendly versioning',
                )
              : tr(
                  '当前为浏览器环境，仅支持沙盒模式',
                  'Browser preview supports localStorage sandbox only',
                )}
          </div>
        </div>
        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          <button
            type="button"
            disabled={!isDesktop}
            onClick={() => updateAppPreferences({ defaultStorageMode: 'local' })}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition disabled:opacity-40 ${
              appPreferences.defaultStorageMode === 'local' ? segActive : segIdle
            }`}
          >
            <HardDrive className="h-3 w-3" />
            <span>{tr('本地目录', 'Local Folder')}</span>
          </button>
          <button
            type="button"
            onClick={() => updateAppPreferences({ defaultStorageMode: 'sandbox' })}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
              appPreferences.defaultStorageMode === 'sandbox' ? segActive : segIdle
            }`}
          >
            <Boxes className="h-3 w-3" />
            <span>{tr('沙盒项目', 'Sandbox')}</span>
          </button>
        </div>
      </div>

      {/* 默认工作空间根目录 */}
      <div
        data-testid="default-workspace-root-card"
        className={`rounded-2xl border p-4 ${cardBg}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 font-semibold">
              <span>{tr('默认工作空间目录', 'Default Workspace Root')}</span>
              {isCustomRoot ? (
                <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                  {tr('已自定义', 'Custom')}
                </span>
              ) : isDesktop ? (
                <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                  {tr('系统默认', 'System Default')}
                </span>
              ) : null}
            </div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              {isDesktop
                ? tr(
                    '纯新建或导入本地项目时，将自动在此目录下创建独立子文件夹与 .arch/ 工作区（仍可随时手动挂载已有代码仓）',
                    'New or imported local projects automatically create a dedicated subfolder + .arch/ here (you can still pick any repo manually)',
                  )
                : tr(
                    '当前为浏览器预览环境，项目保存在浏览器 localStorage 沙盒；在桌面端将自动落盘到此目录',
                    'Browser preview stores projects in localStorage; Desktop persists directly under this root folder',
                  )}
            </div>
          </div>
        </div>

        <div
          className={`mt-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${borderClass} ${
            isDark ? 'bg-[#090A12]' : 'bg-white'
          }`}
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span
            data-testid="default-workspace-root-path"
            className="min-w-0 flex-1 truncate font-mono text-[11px]"
            title={effectiveRoot || tr('未解析（仅桌面端生效）', 'Unresolved (Desktop only)')}
          >
            {effectiveRoot !== ''
              ? effectiveRoot
              : isDesktop
                ? tr('正在解析系统默认目录…', 'Resolving default folder…')
                : tr('~/Documents/ArchWeft（桌面端生效）', '~/Documents/ArchWeft (Desktop only)')}
          </span>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!isDesktop}
            onClick={() => {
              void (async () => {
                setWsRootStatus(null);
                const picked = await tauriPickWorkspaceDirectory();
                if (picked !== null && picked.trim() !== '') {
                  updateAppPreferences({ defaultWorkspaceRoot: picked.trim() });
                  setWsRootStatus({
                    ok: true,
                    text: tr(
                      `已将默认工作空间设为：${picked.trim()}`,
                      `Default workspace root set to: ${picked.trim()}`,
                    ),
                  });
                }
              })();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
              isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
            }`}
          >
            <FolderOpen className="h-3 w-3 text-violet-400" />
            <span>{tr('选择目录', 'Choose Folder')}</span>
          </button>

          <button
            type="button"
            disabled={!isDesktop || effectiveRoot === ''}
            onClick={() => {
              void (async () => {
                setWsRootStatus(null);
                try {
                  const ensured = await tauriEnsureWorkspaceRoot(effectiveRoot);
                  await tauriRevealInExplorer(ensured);
                } catch (err) {
                  setWsRootStatus({
                    ok: false,
                    text: err instanceof Error ? err.message : String(err),
                  });
                }
              })();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
              isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
            }`}
          >
            <ExternalLink className="h-3 w-3 text-sky-400" />
            <span>{tr('打开目录', 'Open Folder')}</span>
          </button>

          <button
            type="button"
            disabled={!isDesktop || effectiveRoot === '' || scanningWsRoot}
            onClick={() => {
              void (async () => {
                setScanningWsRoot(true);
                setWsRootStatus(null);
                try {
                  const res = await scanWorkspaceRoot(effectiveRoot);
                  setWsRootStatus({ ok: res.ok, text: res.message });
                } finally {
                  setScanningWsRoot(false);
                }
              })();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
              isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
            }`}
          >
            <RefreshCw className={`h-3 w-3 text-emerald-400 ${scanningWsRoot ? 'animate-spin' : ''}`} />
            <span>
              {scanningWsRoot
                ? tr('扫描中…', 'Scanning…')
                : tr('扫描工作空间项目', 'Scan Workspace Projects')}
            </span>
          </button>

          {isCustomRoot && (
            <button
              type="button"
              onClick={() => {
                updateAppPreferences({ defaultWorkspaceRoot: '' });
                setWsRootStatus({
                  ok: true,
                  text: tr('已恢复为系统推荐工作空间目录。', 'Restored system recommended workspace root.'),
                });
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] transition ${mutedText} hover:text-slate-200`}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{tr('恢复默认', 'Reset Default')}</span>
            </button>
          )}
        </div>

        {wsRootStatus !== null && (
          <div
            className={`mt-2.5 rounded-lg border px-2.5 py-1.5 text-[11px] ${
              wsRootStatus.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
            }`}
          >
            {wsRootStatus.text}
          </div>
        )}
      </div>

      {/* 自动落盘防抖 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('自动落盘防抖间隔', 'Auto-Save Debounce')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '连续编辑属性时合并写盘，减少无谓磁盘 IO 与文件监听抖动',
              'Coalesces rapid edits to minimize disk IO and file watcher churn',
            )}
          </div>
        </div>
        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          {(
            [
              { ms: 150, label: tr('即时 150ms', 'Instant 150ms') },
              { ms: 300, label: tr('标准 300ms', 'Standard 300ms') },
              { ms: 800, label: tr('节能 800ms', 'Eco 800ms') },
            ] as ReadonlyArray<{ ms: PersistDebounceMs; label: string }>
          ).map(({ ms, label }) => (
            <button
              key={ms}
              type="button"
              onClick={() => updateAppPreferences({ persistDebounceMs: ms })}
              className={`rounded-lg px-2.5 py-1.5 font-mono text-[10.5px] font-medium leading-none transition ${
                appPreferences.persistDebounceMs === ms ? segActive : segIdle
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 项目数据与备份 */}
      <div className={`rounded-2xl border p-4 ${cardBg}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold">{tr('项目清单与沙盒缓存', 'Project Registry & Sandbox Cache')}</div>
            <div className={`mt-1 font-mono text-[11px] tabular-nums ${mutedText}`}>
              {tr(
                `已登记：本地仓库 ${localCount} 个 · 沙盒项目 ${sandboxCount} 个`,
                `Registered: ${localCount} local repos · ${sandboxCount} sandbox projects`,
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportProjectList}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${borderClass} ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
              }`}
            >
              <Download className="h-3 w-3 text-sky-400" />
              <span>{tr('备份清单 JSON', 'Export Registry JSON')}</span>
            </button>

            {sandboxCount > 0 &&
              (confirmClear ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className={`rounded-lg px-2 py-1 text-[11px] ${mutedText}`}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearSandboxProjects();
                      setConfirmClear(false);
                    }}
                    className="rounded-lg bg-rose-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-400"
                  >
                    {tr('确认清空', 'Confirm Clear')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-400 transition hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>{tr('清空沙盒缓存', 'Clear Sandboxes')}</span>
                </button>
              ))}
          </div>
        </div>
        <div className={`mt-2.5 text-[10.5px] leading-relaxed ${mutedText}`}>
          {tr(
            '清空沙盒缓存仅移除浏览器本地沙盒快照，绝不会删除硬盘中任何本地代码仓库的 .arch/ 文件。',
            'Clearing sandbox cache only removes browser localStorage snapshots and never touches disk .arch/ files.',
          )}
        </div>
      </div>

      {/* 云同步资源平台配置（账号登录固定官方，仅云同步资源存储平台可替换自有源） */}
      <div
        data-testid="settings-cloud-source-card"
        className={`rounded-2xl border p-4 ${cardBg}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 font-semibold">
              <Cloud className="h-4 w-4 text-sky-400" />
              <span>{tr('云同步资源平台', 'Cloud Sync Resource Platform')}</span>
            </div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              {tr(
                '账号登录固定使用 ArchWeft 官方认证；此处仅替换云端项目与只读分享的资源存储源（默认官方平台，可切换为自有源）',
                'Sign-in always uses Official ArchWeft Auth; configure only the project sync & share resource platform here (Official by default, or self-hosted)',
              )}
            </div>
          </div>

          <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
            <button
              type="button"
              data-testid="settings-cloud-mode-official"
              onClick={() => {
                setDraftCloudMode('official');
                setCloudSourceConfig({ sourceMode: 'official' });
                setCloudPingNotice(null);
              }}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                draftCloudMode === 'official' ? segActive : segIdle
              }`}
            >
              {tr('官方平台', 'Official')}
            </button>
            <button
              type="button"
              data-testid="settings-cloud-mode-custom"
              onClick={() => {
                // 仅切换为自有源编辑草稿，待用户填完地址与可选令牌并点击「保存」后再正式切换并拉取，避免未填令牌即触发 401
                setDraftCloudMode('custom');
                setCloudPingNotice(null);
              }}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                draftCloudMode === 'custom' ? segActive : segIdle
              }`}
            >
              {tr('自有源', 'Custom Source')}
            </button>
          </div>
        </div>

        <div className={`mt-3 space-y-2.5 border-t pt-3 ${borderClass}`}>
          {draftCloudMode === 'official' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5 text-sky-400" />
                <span className={mutedText}>{tr('官方资源地址：', 'Official resource endpoint:')}</span>
                <code className="font-mono text-sky-400">{OFFICIAL_CLOUD_API_URL}</code>
              </div>
              <button
                type="button"
                data-testid="settings-cloud-test-btn"
                disabled={testingCloud}
                onClick={() => void handleTestCloudHealth()}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                  isDark
                    ? 'border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <RefreshCw className={`h-3 w-3 ${testingCloud ? 'animate-spin' : ''}`} />
                <span>{tr('测试连通性', 'Test Connection')}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  data-testid="settings-cloud-custom-url-input"
                  value={customCloudInput}
                  onChange={(e) => setCustomCloudInput(e.target.value)}
                  placeholder="http://localhost:8787"
                  className={`h-8 flex-1 rounded-lg border px-2.5 font-mono text-[11px] outline-none ${
                    isDark
                      ? 'border-white/[0.1] bg-[#0A0A11] text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60'
                      : 'border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-sky-500'
                  }`}
                />
                <button
                  type="button"
                  data-testid="settings-cloud-save-custom-btn"
                  onClick={() => {
                    setCloudSourceConfig({
                      sourceMode: 'custom',
                      customServerUrl: customCloudInput,
                      customSyncToken: customTokenInput,
                    });
                    setCloudPingNotice({
                      ok: true,
                      text: tr('已保存自有同步源配置', 'Custom sync source saved'),
                    });
                  }}
                  className="rounded-lg bg-sky-500 px-3 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
                >
                  {tr('保存', 'Save')}
                </button>
                <button
                  type="button"
                  data-testid="settings-cloud-test-btn"
                  disabled={testingCloud}
                  onClick={() => void handleTestCloudHealth()}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                    isDark
                      ? 'border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <RefreshCw className={`h-3 w-3 ${testingCloud ? 'animate-spin' : ''}`} />
                  <span>{tr('测试', 'Ping')}</span>
                </button>
              </div>
              <input
                type="password"
                data-testid="settings-cloud-custom-token-input"
                value={customTokenInput}
                onChange={(e) => setCustomTokenInput(e.target.value)}
                placeholder={tr(
                  '自有源附加访问令牌（可选，仅以 X-ArchWeft-Sync-Token 发送给自有源）',
                  'Optional custom sync token (sent only as X-ArchWeft-Sync-Token to your custom source)',
                )}
                className={`h-8 w-full rounded-lg border px-2.5 font-mono text-[11px] outline-none ${
                  isDark
                    ? 'border-white/[0.1] bg-[#0A0A11] text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60'
                    : 'border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-sky-500'
                }`}
              />
              <div className={`text-[10.5px] ${mutedText}`}>
                {tr(
                  '自有源仅托管项目快照与只读分享资源，通过 AUTH_JWKS_URL=https://cloud.archweft.com/.well-known/jwks.json 零密钥共享验证官方账号态。',
                  'Custom source hosts only project snapshots & shares; set AUTH_JWKS_URL=https://cloud.archweft.com/.well-known/jwks.json to verify Official Auth with zero shared secret.',
                )}
              </div>
            </div>
          )}

          {cloudPingNotice !== null && (
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                cloudPingNotice.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-400'
              }`}
            >
              {cloudPingNotice.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
            <div className={mutedText}>
              {cloud.user !== null
                ? tr(
                    `官方账号：${cloud.user.displayName} (${cloud.user.email})`,
                    `Official account: ${cloud.user.displayName} (${cloud.user.email})`,
                  )
                : tr('当前未登录官方账号（离线本地模式完整可用）', 'Not signed in to Official Account (local offline mode fully available)')}
            </div>
            {cloud.user !== null ? (
              <button
                type="button"
                onClick={() => void logoutCloud()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-400 hover:bg-rose-500/20"
              >
                <LogOut className="h-3 w-3" />
                <span>{tr('退出登录', 'Sign Out')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  closeSettings();
                  openAuthModal();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-400 hover:bg-sky-500/25"
              >
                <Cloud className="h-3 w-3" />
                <span>{tr('登录 / 注册', 'Sign In / Up')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
