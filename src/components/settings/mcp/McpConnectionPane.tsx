import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  History,
  KeyRound,
  Package,
  Play,
  PlugZap,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import type {
  ArchitectureModelingDepth,
  McpInstallSource,
  McpPolicyConfig,
} from '../../../core/mcp/policyEngine';
import { generateRandomHexToken } from '../../../utils/mcpPolicyStorage';
import {
  isTauriDesktopRuntime,
  TauriNativeFsTransport,
  type McpEnvStatusInfo,
  type McpTestResultInfo,
} from '../../../utils/tauriBridge';
import { APP_VERSION } from '../../../utils/updateChecker';
import { useI18n } from '../../../utils/i18n';

interface McpConnectionPaneProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  envStatus: McpEnvStatusInfo | null;
  policy: McpPolicyConfig;
  nativeRootDir: string | null;
  onUpdatePolicy: (updater: (prev: McpPolicyConfig) => McpPolicyConfig) => void;
  onRefreshEnv: () => Promise<void>;
  onOpenAuditLog: () => void;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => JSX.Element;
}

export function McpConnectionPane({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  envStatus,
  policy,
  nativeRootDir,
  onUpdatePolicy,
  onRefreshEnv,
  onOpenAuditLog,
  renderToggle,
}: McpConnectionPaneProps) {
  const { tr } = useI18n();
  const isDesktop = isTauriDesktopRuntime();

  const [transportTab, setTransportTab] = useState<'stdio' | 'http'>('stdio');
  const [installSource, setInstallSource] = useState<McpInstallSource>('bundled');
  const [customInstallDir, setCustomInstallDir] = useState<string>(
    envStatus?.installDir ?? envStatus?.defaultInstallDir ?? '',
  );
  const userEditedInstallDirRef = useRef(false);
  const [githubTag, setGithubTag] = useState('');
  const [githubSha256, setGithubSha256] = useState('');
  const [npmPackage, setNpmPackage] = useState('archweft-mcp@latest');
  const [npmRegistry, setNpmRegistry] = useState('');

  useEffect(() => {
    const resolved = envStatus?.installDir ?? envStatus?.defaultInstallDir;
    if (resolved !== undefined && resolved.trim() !== '' && !userEditedInstallDirRef.current) {
      setCustomInstallDir(resolved);
    }
  }, [envStatus?.defaultInstallDir, envStatus?.installDir]);

  const [installing, setInstalling] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [uninstallRemoveClients, setUninstallRemoveClients] = useState(true);
  const [uninstallRemovePolicy, setUninstallRemovePolicy] = useState(false);

  const [httpBusy, setHttpBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResultInfo | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [clientScopeMode, setClientScopeMode] = useState<'hub' | 'current'>('hub');
  const [syncingClientId, setSyncingClientId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const effectiveInstallDir =
    customInstallDir.trim() !== ''
      ? customInstallDir.trim()
      : (envStatus?.installDir ?? envStatus?.defaultInstallDir ?? '<home>/.archweft/mcp');

  const activeScriptPath = useMemo(() => {
    const raw =
      envStatus?.scriptPath ??
      envStatus?.bundledScriptPath ??
      (envStatus?.defaultInstallDir !== undefined
        ? `${envStatus.defaultInstallDir}/arch-mcp-server.mjs`
        : '<path-to-archweft>/mcp/arch-mcp-server.mjs');
    return raw.replace(/\\/g, '/');
  }, [envStatus?.bundledScriptPath, envStatus?.defaultInstallDir, envStatus?.scriptPath]);

  const installCommandPreview = useMemo(() => {
    if (installSource === 'bundled') {
      return `deploy bundled arch-mcp-server.mjs -> "${effectiveInstallDir}"`;
    }
    if (installSource === 'github') {
      const tag = githubTag.trim();
      const url =
        tag !== ''
          ? `https://github.com/clover-us/arch-workbench/releases/download/${tag}/arch-mcp-server.mjs`
          : 'https://github.com/clover-us/arch-workbench/releases/latest/download/arch-mcp-server.mjs';
      return `curl -fsSL "${url}" -o "${effectiveInstallDir}/arch-mcp-server.mjs"`;
    }
    const pkg = npmPackage.trim() || 'archweft-mcp@latest';
    const reg = npmRegistry.trim() !== '' ? ` --registry ${npmRegistry.trim()}` : '';
    return `npm install --prefix "${effectiveInstallDir}" ${pkg}${reg}`;
  }, [effectiveInstallDir, githubTag, installSource, npmPackage, npmRegistry]);

  const httpUrl = `http://127.0.0.1:${policy.http.port}/mcp`;

  const clientJsonSnippet = useMemo(() => {
    if (transportTab === 'http') {
      return JSON.stringify(
        {
          mcpServers: {
            archweft: {
              url: httpUrl,
              ...(policy.http.authToken.trim() !== ''
                ? {
                    headers: {
                      Authorization: `Bearer ${policy.http.authToken.trim()}`,
                    },
                  }
                : {}),
            },
          },
        },
        null,
        2,
      );
    }
    const args: string[] = [activeScriptPath];
    if (clientScopeMode === 'current' && nativeRootDir !== null && nativeRootDir.trim() !== '') {
      args.push('--workspace', nativeRootDir.replace(/\\/g, '/'));
    } else {
      args.push('--hub');
    }
    if (policy.globalPermission === 'read_only') {
      args.push('--readonly');
    }
    return JSON.stringify(
      {
        mcpServers: {
          archweft: {
            command: 'node',
            args,
          },
        },
      },
      null,
      2,
    );
  }, [
    activeScriptPath,
    clientScopeMode,
    httpUrl,
    nativeRootDir,
    policy.globalPermission,
    policy.http.authToken,
    transportTab,
  ]);

  const copyText = async (key: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  const handlePickInstallDir = async (): Promise<void> => {
    if (!isDesktop) return;
    try {
      const picked = await new TauriNativeFsTransport().pickDirectory();
      if (picked !== null && picked.trim() !== '') {
        userEditedInstallDirRef.current = true;
        setCustomInstallDir(picked);
      }
    } catch {
      // ignore cancel
    }
  };

  const handleInstall = async (): Promise<void> => {
    if (!isDesktop) {
      setNotice({
        ok: false,
        text: tr(
          'Web 预览模式无法写入本机文件系统，请在桌面端安装或复制命令手动执行。',
          'Web preview cannot write to the local filesystem. Install in the desktop app or copy the command to run manually.',
        ),
      });
      return;
    }
    setInstalling(true);
    setNotice(null);
    try {
      const res = await new TauriNativeFsTransport().installMcpServer({
        source: installSource,
        installDir: customInstallDir.trim() !== '' ? customInstallDir.trim() : null,
        githubTag: githubTag.trim() !== '' ? githubTag.trim() : null,
        expectedSha256: githubSha256.trim() !== '' ? githubSha256.trim() : null,
        npmPackage: npmPackage.trim() !== '' ? npmPackage.trim() : null,
        npmRegistry: npmRegistry.trim() !== '' ? npmRegistry.trim() : null,
      });
      setCustomInstallDir(res.installDir);
      setNotice({ ok: true, text: res.message });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstalling(false);
    }
  };

  const handleUninstall = async (): Promise<void> => {
    if (!isDesktop) return;
    setUninstalling(true);
    setNotice(null);
    try {
      await new TauriNativeFsTransport().uninstallMcpServer({
        removeClientConfigs: uninstallRemoveClients,
        removePolicy: uninstallRemovePolicy,
      });
      setConfirmUninstall(false);
      setNotice({
        ok: true,
        text: tr('已卸载本地 MCP Server 托管安装。', 'Uninstalled managed local MCP Server.'),
      });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUninstalling(false);
    }
  };

  const handleTestConnection = async (): Promise<void> => {
    if (!isDesktop) {
      setTestResult({
        ok: false,
        transport: transportTab,
        latencyMs: 0,
        serverVersion: null,
        toolCount: null,
        promptCount: null,
        error: tr(
          'Web 预览模式不支持本机进程握手测试',
          'Local process handshake test is not available in Web preview',
        ),
      });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await new TauriNativeFsTransport().testMcpConnection({
        transport: transportTab,
        httpUrl: transportTab === 'http' ? httpUrl : null,
        httpToken: transportTab === 'http' ? policy.http.authToken : null,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        transport: transportTab,
        latencyMs: 0,
        serverVersion: null,
        toolCount: null,
        promptCount: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleStartHttp = async (): Promise<void> => {
    if (!isDesktop) return;
    setHttpBusy(true);
    setNotice(null);
    try {
      const status = await new TauriNativeFsTransport().startMcpHttpServer({
        port: policy.http.port,
        token: policy.http.authToken.trim() || null,
        readOnly: policy.globalPermission === 'read_only',
      });
      onUpdatePolicy((prev) => ({
        ...prev,
        http: { ...prev.http, enabled: true },
      }));
      setNotice({
        ok: true,
        text: tr(
          `本地 HTTP MCP 服务已启动（${status.url}）`,
          `Local HTTP MCP server started (${status.url})`,
        ),
      });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setHttpBusy(false);
    }
  };

  const handleStopHttp = async (): Promise<void> => {
    if (!isDesktop) return;
    setHttpBusy(true);
    setNotice(null);
    try {
      await new TauriNativeFsTransport().stopMcpHttpServer();
      onUpdatePolicy((prev) => ({
        ...prev,
        http: { ...prev.http, enabled: false },
      }));
      setNotice({
        ok: true,
        text: tr('已停止本地 HTTP MCP 服务', 'Local HTTP MCP server stopped'),
      });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setHttpBusy(false);
    }
  };

  const handleSyncClient = async (clientId: string): Promise<void> => {
    if (!isDesktop) return;
    setSyncingClientId(clientId);
    setNotice(null);
    try {
      const saved = await new TauriNativeFsTransport().syncMcpClientConfig({
        clientId,
        transport: transportTab,
        workspaceDir:
          transportTab === 'stdio' && clientScopeMode === 'current'
            ? nativeRootDir
            : null,
        readOnly: policy.globalPermission === 'read_only',
        httpUrl: transportTab === 'http' ? httpUrl : null,
        httpToken: transportTab === 'http' ? policy.http.authToken : null,
      });
      setNotice({
        ok: true,
        text: tr(`已写入客户端配置：${saved}`, `Client config written: ${saved}`),
      });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncingClientId(null);
    }
  };

  const handleRemoveClient = async (clientId: string): Promise<void> => {
    if (!isDesktop) return;
    setSyncingClientId(clientId);
    setNotice(null);
    try {
      await new TauriNativeFsTransport().removeMcpClientConfig(clientId);
      setNotice({
        ok: true,
        text: tr(
          '已从客户端配置移除 archweft 项',
          'Removed archweft entry from client config',
        ),
      });
      await onRefreshEnv();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncingClientId(null);
    }
  };

  const inputClass = `rounded-xl border px-3 py-1.5 font-mono text-[11px] outline-none transition ${borderClass} ${
    isDark
      ? 'bg-[#090910] text-slate-100 focus:border-violet-500/60'
      : 'bg-white text-slate-900 focus:border-violet-500'
  }`;

  const subCardBg = isDark
    ? 'border-white/[0.08] bg-[#0B0B13]/90'
    : 'border-slate-200/90 bg-white';

  const isInstalled = envStatus?.installed === true;
  const httpRunning = envStatus?.http.running === true;

  return (
    <div className="space-y-4">
      {/* 接入类型顶栏（对齐参考图 1） */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[11px] font-semibold">{tr('接入类型', 'Transport')}</div>
          <div className={`mt-1.5 flex items-center gap-4 border-b ${borderClass}`}>
            <button
              type="button"
              onClick={() => setTransportTab('stdio')}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition ${
                transportTab === 'stdio'
                  ? isDark
                    ? 'border-violet-400 text-slate-100'
                    : 'border-slate-900 text-slate-900'
                  : `border-transparent ${mutedText} hover:text-slate-300`
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>{tr('本地 stdio', 'Local stdio')}</span>
            </button>
            <button
              type="button"
              onClick={() => setTransportTab('http')}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition ${
                transportTab === 'http'
                  ? isDark
                    ? 'border-violet-400 text-slate-100'
                    : 'border-slate-900 text-slate-900'
                  : `border-transparent ${mutedText} hover:text-slate-300`
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              <span>{tr('HTTP 服务', 'HTTP Server')}</span>
              {httpRunning && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAuditLog}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-medium transition ${borderClass} ${
            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-50'
          }`}
        >
          <History className="h-3.5 w-3.5 text-sky-400" />
          <span>{tr('查看 MCP 调用记录', 'View MCP Audit Log')}</span>
        </button>
      </div>

      {/* 2x2 环境与版本状态卡片（对齐参考图 1） */}
      <div className="grid grid-cols-2 gap-3">
        <div className={`rounded-xl border p-3.5 ${subCardBg}`}>
          <div className={`text-[10.5px] font-medium ${mutedText}`}>{tr('当前版本', 'Installed Version')}</div>
          <div className="mt-1 flex items-center gap-2 font-mono text-xs font-semibold">
            {isInstalled ? (
              <>
                <span className="text-emerald-400">
                  v{envStatus?.installedVersion ?? APP_VERSION}
                </span>
                <span className={`rounded px-1.5 py-0.5 text-[9.5px] font-normal ${isDark ? 'bg-white/[0.07] text-slate-300' : 'bg-slate-100 text-slate-600'}`}>
                  {envStatus?.installSource === 'github'
                    ? 'GitHub'
                    : envStatus?.installSource === 'npm'
                      ? 'npm'
                      : tr('内置离线', 'Bundled')}
                </span>
              </>
            ) : (
              <span className={mutedText}>{tr('未检测到本地安装', 'Not installed locally')}</span>
            )}
          </div>
        </div>

        <div className={`rounded-xl border p-3.5 ${subCardBg}`}>
          <div className={`text-[10.5px] font-medium ${mutedText}`}>{tr('最新版本', 'Latest Version')}</div>
          <div className="mt-1 font-mono text-xs font-semibold">
            v{envStatus?.latestVersion ?? APP_VERSION}
          </div>
        </div>

        <div className={`rounded-xl border p-3.5 ${subCardBg}`}>
          <div className={`text-[10.5px] font-medium uppercase ${mutedText}`}>NODE.JS</div>
          <div className="mt-1 font-mono text-xs font-semibold">
            {envStatus?.nodeVersion !== null && envStatus?.nodeVersion !== undefined ? (
              <span className="text-sky-400">{envStatus.nodeVersion}</span>
            ) : (
              <span className="text-amber-400">
                {isDesktop ? tr('未检测到', 'Not detected') : tr('Web 模式未知', 'Unknown (Web)')}
              </span>
            )}
          </div>
        </div>

        <div className={`rounded-xl border p-3.5 ${subCardBg}`}>
          <div className={`text-[10.5px] font-medium uppercase ${mutedText}`}>NPM</div>
          <div className="mt-1 font-mono text-xs font-semibold">
            {envStatus?.npmVersion !== null && envStatus?.npmVersion !== undefined ? (
              <span>v{envStatus.npmVersion}</span>
            ) : (
              <span className={mutedText}>
                {isDesktop
                  ? tr('不可用（仍可离线/GitHub安装）', 'Unavailable (Bundled/GitHub still works)')
                  : tr('Web 模式未知', 'Unknown (Web)')}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 状态提示条 */}
      {notice !== null && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[11px] ${
            notice.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
          }`}
        >
          {notice.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 break-all">{notice.text}</span>
        </div>
      )}

      {testResult !== null && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[11px] ${
            testResult.ok
              ? 'border-sky-500/30 bg-sky-500/10 text-sky-400'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
          }`}
        >
          <div className="flex items-center gap-2">
            <Activity className="h-3.5 w-3.5 shrink-0" />
            {testResult.ok ? (
              <span>
                {tr(
                  `握手测试通过（${testResult.transport} · ${testResult.latencyMs}ms · v${testResult.serverVersion ?? APP_VERSION} · 暴露 ${testResult.toolCount ?? 0} 个工具${testResult.promptCount !== null ? ` / ${testResult.promptCount} 个 Prompts` : ''}）`,
                  `Handshake passed (${testResult.transport} · ${testResult.latencyMs}ms · v${testResult.serverVersion ?? APP_VERSION} · ${testResult.toolCount ?? 0} tools${testResult.promptCount !== null ? ` / ${testResult.promptCount} prompts` : ''})`,
                )}
              </span>
            ) : (
              <span>
                {tr(
                  `连通性测试失败：${testResult.error ?? '未知错误'}`,
                  `Connection test failed: ${testResult.error ?? 'Unknown error'}`,
                )}
              </span>
            )}
          </div>
        </div>
      )}

      {/* A. 本地 stdio 安装/卸载区 */}
      {transportTab === 'stdio' && (
        <div className={`space-y-3.5 rounded-2xl border p-4 ${cardBg}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <Package className="h-3.5 w-3.5 text-violet-400" />
              <span>{tr('自定义安装与卸载', 'Custom Install & Uninstall')}</span>
            </div>
            <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
              {(
                [
                  { id: 'bundled', label: tr('内置离线包', 'Bundled') },
                  { id: 'github', label: 'GitHub Release' },
                  { id: 'npm', label: tr('npm 远程包', 'npm Package') },
                ] as ReadonlyArray<{ id: McpInstallSource; label: string }>
              ).map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setInstallSource(id)}
                  className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                    installSource === id ? segActive : segIdle
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 自定义安装目录 */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className={installSource === 'bundled' ? 'sm:col-span-2' : ''}>
              <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                {tr(
                  '自定义安装目录（将生成脚本与跨平台启动器 shim）',
                  'Custom install directory (generates script & cross-platform launcher shim)',
                )}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customInstallDir}
                  onChange={(e) => {
                    userEditedInstallDirRef.current = true;
                    setCustomInstallDir(e.target.value);
                  }}
                  placeholder={envStatus?.defaultInstallDir ?? '<home>/.archweft/mcp'}
                  className={`min-w-0 flex-1 ${inputClass}`}
                />
                {isDesktop && (
                  <button
                    type="button"
                    onClick={() => void handlePickInstallDir()}
                    className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${borderClass} ${
                      isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                    }`}
                    title={tr('选择自定义目录', 'Choose custom directory')}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {installSource === 'github' && (
              <>
                <div>
                  <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                    {tr('Release 版本标签（留空拉取 latest）', 'Release tag (leave blank for latest)')}
                  </label>
                  <input
                    type="text"
                    value={githubTag}
                    onChange={(e) => setGithubTag(e.target.value)}
                    placeholder={tr('例如 v0.19.0 或留空', 'e.g. v0.19.0 or leave blank')}
                    className={`w-full ${inputClass}`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                    {tr(
                      'SHA-256 校验值（可选；留空时自动拉取同 Release 的 SHA256SUMS.txt 严格校验）',
                      'SHA-256 checksum (optional; auto-verifies via release SHA256SUMS.txt when blank)',
                    )}
                  </label>
                  <input
                    type="text"
                    value={githubSha256}
                    onChange={(e) => setGithubSha256(e.target.value)}
                    placeholder={tr(
                      '64 位十六进制摘要（留空则自动校验官方 SHA256SUMS.txt）',
                      '64-char hex digest (auto-verifies official SHA256SUMS.txt if blank)',
                    )}
                    className={`w-full ${inputClass}`}
                  />
                </div>
              </>
            )}

            {installSource === 'npm' && (
              <>
                <div>
                  <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                    {tr('npm 包名与版本', 'npm package & version')}
                  </label>
                  <input
                    type="text"
                    value={npmPackage}
                    onChange={(e) => setNpmPackage(e.target.value)}
                    placeholder="archweft-mcp@latest"
                    className={`w-full ${inputClass}`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                    {tr(
                      '自定义 npm Registry（可选，留空使用本机默认源）',
                      'Custom npm registry (optional; uses local default if blank)',
                    )}
                  </label>
                  <input
                    type="text"
                    value={npmRegistry}
                    onChange={(e) => setNpmRegistry(e.target.value)}
                    placeholder="https://registry.npmmirror.com"
                    className={`w-full ${inputClass}`}
                  />
                </div>
              </>
            )}
          </div>

          {/* 安装命令预览与安装/测试/卸载动作条（对齐参考图 1） */}
          <div>
            <div className={`mb-1 text-[10.5px] font-medium ${mutedText}`}>
              {tr('安装命令 / 部署目标', 'Install Command / Target')}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className={`min-w-0 flex-1 truncate rounded-xl border px-3 py-2 font-mono text-[11px] ${borderClass} ${
                  isDark ? 'bg-[#090910] text-slate-300' : 'bg-white text-slate-700'
                }`}
                title={installCommandPreview}
              >
                {installCommandPreview}
              </div>
              <button
                type="button"
                onClick={() => void copyText('install_cmd', installCommandPreview)}
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${borderClass} ${
                  isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                }`}
                title={tr('复制命令', 'Copy command')}
              >
                {copiedKey === 'install_cmd' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                disabled={installing}
                onClick={() => void handleInstall()}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[11px] font-semibold transition disabled:opacity-50 ${
                  isDark
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white hover:brightness-110'
                    : 'bg-slate-900 text-white hover:bg-slate-800'
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {installing
                    ? tr('安装中…', 'Installing…')
                    : isInstalled
                      ? tr('重新安装 / 更新', 'Reinstall / Update')
                      : tr('安装', 'Install')}
                </span>
              </button>
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestConnection()}
                className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-[11px] font-medium transition ${borderClass} ${
                  isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                }`}
              >
                <PlugZap className="h-3.5 w-3.5 text-sky-400" />
                <span>{testing ? tr('测试中…', 'Testing…') : tr('测试连接', 'Test Connection')}</span>
              </button>
              {isInstalled && (
                <button
                  type="button"
                  onClick={() => setConfirmUninstall((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] font-medium text-rose-400 transition hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{tr('卸载', 'Uninstall')}</span>
                </button>
              )}
            </div>
          </div>

          {/* 卸载确认选项 */}
          {confirmUninstall && (
            <div className="space-y-2.5 rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3">
              <div className="text-[11px] font-semibold text-rose-400">
                {tr(
                  '确认卸载本地 MCP Server？（将移除已部署脚本与启动器，并停止 HTTP 服务）',
                  'Confirm uninstalling local MCP Server? (Removes deployed script & launcher, and stops HTTP server)',
                )}
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[11px]">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={uninstallRemoveClients}
                    onChange={(e) => setUninstallRemoveClients(e.target.checked)}
                    className="accent-rose-500"
                  />
                  <span>{tr('同时移除已注入的 AI 客户端配置', 'Also remove injected AI client configs')}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={uninstallRemovePolicy}
                    onChange={(e) => setUninstallRemovePolicy(e.target.checked)}
                    className="accent-rose-500"
                  />
                  <span>{tr('同时清空权限与能力策略文件', 'Also delete permission & capability policy file')}</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={uninstalling}
                  onClick={() => void handleUninstall()}
                  className="rounded-lg bg-rose-500 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                >
                  {uninstalling ? tr('卸载中…', 'Uninstalling…') : tr('确认卸载', 'Confirm Uninstall')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUninstall(false)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] ${mutedText}`}
                >
                  {tr('取消', 'Cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* B. 本地 HTTP 服务控制区 */}
      {transportTab === 'http' && (
        <div className={`space-y-3.5 rounded-2xl border p-4 ${cardBg}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 font-semibold">
                <Globe className="h-3.5 w-3.5 text-cyan-400" />
                <span>{tr('本地 Streamable HTTP MCP 服务', 'Local Streamable HTTP MCP Server')}</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                    httpRunning
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-slate-500/15 text-slate-400'
                  }`}
                >
                  {httpRunning
                    ? tr(`运行中 · PID ${envStatus?.http.pid ?? ''}`, `Running · PID ${envStatus?.http.pid ?? ''}`)
                    : tr('已停止', 'Stopped')}
                </span>
              </div>
              <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                {tr('强制仅监听 ', 'Strictly binds to loopback ')}
                <code className="font-mono">127.0.0.1</code>
                {tr(
                  ' 回环接口并校验 Bearer Token，杜绝局域网暴露与跨站请求。',
                  ' with Bearer Token auth to prevent LAN exposure and CSRF.',
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {httpRunning ? (
                <button
                  type="button"
                  disabled={httpBusy}
                  onClick={() => void handleStopHttp()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-400 transition hover:bg-rose-500/25 disabled:opacity-50"
                >
                  <Square className="h-3 w-3" />
                  <span>{httpBusy ? tr('停止中…', 'Stopping…') : tr('停止服务', 'Stop Server')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={httpBusy || !isDesktop}
                  onClick={() => void handleStartHttp()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-cyan-500 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:brightness-110 disabled:opacity-45"
                >
                  <Play className="h-3 w-3" />
                  <span>{httpBusy ? tr('启动中…', 'Starting…') : tr('启动服务', 'Start Server')}</span>
                </button>
              )}
              <button
                type="button"
                disabled={testing || !httpRunning}
                onClick={() => void handleTestConnection()}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition disabled:opacity-45 ${borderClass}`}
              >
                <PlugZap className="h-3 w-3 text-sky-400" />
                <span>{tr('测试', 'Test')}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                {tr('监听端口（1024–65535）', 'Port (1024–65535)')}
              </label>
              <input
                type="number"
                min={1024}
                max={65535}
                value={policy.http.port}
                onChange={(e) => {
                  const n = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(n)) {
                    onUpdatePolicy((prev) => ({
                      ...prev,
                      http: { ...prev.http, port: Math.max(1024, Math.min(65535, n)) },
                    }));
                  }
                }}
                className={`w-full ${inputClass}`}
              />
            </div>

            <div className="sm:col-span-2">
              <label className={`mb-1 block text-[10.5px] font-medium ${mutedText}`}>
                Endpoint URL
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  value={httpUrl}
                  className={`min-w-0 flex-1 ${inputClass}`}
                />
                <button
                  type="button"
                  onClick={() => void copyText('http_url', httpUrl)}
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${borderClass}`}
                  title={tr('复制端点 URL', 'Copy endpoint URL')}
                >
                  {copiedKey === 'http_url' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className={`mb-1 flex items-center gap-1 text-[10.5px] font-medium ${mutedText}`}>
              <KeyRound className="h-3 w-3 text-amber-400" />
              <span>
                {tr(
                  'Bearer 鉴权令牌（客户端请求需携带 Authorization: Bearer <token>）',
                  'Bearer Auth Token (clients must send Authorization: Bearer <token>)',
                )}
              </span>
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type={showToken ? 'text' : 'password'}
                value={policy.http.authToken}
                onChange={(e) =>
                  onUpdatePolicy((prev) => ({
                    ...prev,
                    http: { ...prev.http, authToken: e.target.value.trim() },
                  }))
                }
                className={`min-w-0 flex-1 ${inputClass}`}
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${borderClass}`}
                title={showToken ? tr('隐藏令牌', 'Hide token') : tr('显示令牌', 'Show token')}
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => void copyText('http_token', policy.http.authToken)}
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${borderClass}`}
                title={tr('复制令牌', 'Copy token')}
              >
                {copiedKey === 'http_token' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdatePolicy((prev) => ({
                    ...prev,
                    http: { ...prev.http, authToken: generateRandomHexToken(16) },
                  }))
                }
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium ${borderClass}`}
                title={tr('重新生成随机令牌', 'Regenerate random token')}
              >
                <RefreshCw className="h-3 w-3" />
                <span>{tr('重置', 'Reset')}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <div>
              <div className="text-[11.5px] font-medium">
                {tr('随桌面端启动自动开启 HTTP 服务', 'Auto-start HTTP server on app launch')}
              </div>
              <div className={`text-[10.5px] ${mutedText}`}>
                {tr(
                  '应用启动后在后台拉起本地 MCP HTTP 服务，应用退出时自动优雅回收进程',
                  'Starts local MCP HTTP server in the background on launch and stops it cleanly on exit',
                )}
              </div>
            </div>
            {renderToggle(
              policy.http.autoStart,
              () =>
                onUpdatePolicy((prev) => ({
                  ...prev,
                  http: { ...prev.http, autoStart: !prev.http.autoStart },
                })),
              tr('自动启动 HTTP MCP 服务', 'Auto-start HTTP MCP server'),
            )}
          </div>
        </div>
      )}

      {/* AI 客户端一键写入 & 通用配置代码 */}
      <div className={`space-y-3 rounded-2xl border p-4 ${cardBg}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold">{tr('AI 客户端一键接入', 'One-Click AI Client Setup')}</div>
          {transportTab === 'stdio' && (
            <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
              <button
                type="button"
                onClick={() => setClientScopeMode('hub')}
                className={`rounded-lg px-2 py-1 text-[10.5px] font-medium transition ${
                  clientScopeMode === 'hub' ? segActive : segIdle
                }`}
              >
                {tr('多项目 Hub（推荐）', 'Multi-Project Hub (Recommended)')}
              </button>
              <button
                type="button"
                onClick={() => setClientScopeMode('current')}
                className={`rounded-lg px-2 py-1 text-[10.5px] font-medium transition ${
                  clientScopeMode === 'current' ? segActive : segIdle
                }`}
              >
                {tr('仅当前仓库', 'Current Repo Only')}
              </button>
            </div>
          )}
        </div>

        {isDesktop && envStatus !== null && envStatus.clients.length > 0 && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {envStatus.clients.map((client) => (
              <div
                key={client.id}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${subCardBg}`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
                    <span>{client.label}</span>
                    {client.registered && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-400">
                        {tr(
                          `已接入 · ${client.transport ?? 'stdio'}`,
                          `Connected · ${client.transport ?? 'stdio'}`,
                        )}
                      </span>
                    )}
                  </div>
                  <div
                    className={`truncate font-mono text-[9.5px] ${mutedText}`}
                    title={client.configPath}
                  >
                    {client.configPath}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={syncingClientId === client.id}
                    onClick={() => void handleSyncClient(client.id)}
                    className="rounded-lg border border-sky-500/35 bg-sky-500/15 px-2 py-1 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25 disabled:opacity-45"
                  >
                    {client.registered ? tr('更新', 'Update') : tr('写入', 'Install')}
                  </button>
                  {client.registered && (
                    <button
                      type="button"
                      disabled={syncingClientId === client.id}
                      onClick={() => void handleRemoveClient(client.id)}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10.5px] text-rose-400 transition hover:bg-rose-500/20 disabled:opacity-45"
                    >
                      {tr('移除', 'Remove')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className={`text-[10.5px] font-medium ${mutedText}`}>
              {tr(
                `通用 JSON 配置预览（${transportTab === 'http' ? 'HTTP 模式' : 'stdio 模式'}）`,
                `Generic JSON Config Preview (${transportTab === 'http' ? 'HTTP' : 'stdio'})`,
              )}
            </span>
            <button
              type="button"
              onClick={() => void copyText('client_json', clientJsonSnippet)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25"
            >
              {copiedKey === 'client_json' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-400">{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>{tr('复制 JSON', 'Copy JSON')}</span>
                </>
              )}
            </button>
          </div>
          <pre
            className={`max-h-36 overflow-auto rounded-xl border p-3 font-mono text-[10.5px] leading-relaxed ${borderClass} ${
              isDark ? 'bg-[#090910] text-sky-300' : 'bg-white text-slate-800'
            }`}
          >
            {clientJsonSnippet}
          </pre>
        </div>
      </div>

      {/* 运行参数区（对齐参考图 1 底部） */}
      <div className={`space-y-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('运行参数', 'Runtime Settings')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr('修改后即时写入 ', 'Changes are written immediately to ')}
            <code className="font-mono">{envStatus?.policyPath ?? '~/.archweft/mcp-policy.json'}</code>
            {tr(
              '，运行中的 MCP 进程无需重启自动热重载。',
              ' and hot-reloaded by running MCP processes without restart.',
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col justify-between gap-1.5">
            <label className="text-[11px] font-medium">{tr('调用超时（秒）', 'Call Timeout (sec)')}</label>
            <span className={`text-[10px] ${mutedText}`}>
              {tr('0 = 不限时，正数对全部工具生效', '0 = unlimited; positive applies to all tools')}
            </span>
            <input
              type="number"
              min={0}
              max={600}
              value={policy.runtime.timeoutSec}
              onChange={(e) => {
                const n = Number.parseInt(e.target.value, 10);
                onUpdatePolicy((prev) => ({
                  ...prev,
                  runtime: {
                    ...prev.runtime,
                    timeoutSec: Number.isFinite(n) ? Math.max(0, Math.min(600, n)) : 0,
                  },
                }));
              }}
              className={`w-full ${inputClass}`}
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <label className="text-[11px] font-medium">{tr('最大响应字符上限', 'Max Response Chars')}</label>
            <span className={`text-[10px] ${mutedText}`}>
              {tr('防止超大仓库输出撑爆 AI 上下文', 'Prevents large repo outputs from overflowing AI context')}
            </span>
            <input
              type="number"
              min={10000}
              max={2000000}
              step={10000}
              value={policy.runtime.maxResponseChars}
              onChange={(e) => {
                const n = Number.parseInt(e.target.value, 10);
                onUpdatePolicy((prev) => ({
                  ...prev,
                  runtime: {
                    ...prev.runtime,
                    maxResponseChars: Number.isFinite(n)
                      ? Math.max(10000, Math.min(2000000, n))
                      : 200000,
                  },
                }));
              }}
              className={`w-full ${inputClass}`}
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <label className="text-[11px] font-medium">{tr('调用记录保留条数', 'Audit Log Retention')}</label>
            <span className={`text-[10px] ${mutedText}`}>
              {tr('超出后自动环形裁剪旧记录', 'Oldest entries are trimmed automatically when exceeded')}
            </span>
            <input
              type="number"
              min={50}
              max={5000}
              step={50}
              value={policy.runtime.auditMaxEntries}
              onChange={(e) => {
                const n = Number.parseInt(e.target.value, 10);
                onUpdatePolicy((prev) => ({
                  ...prev,
                  runtime: {
                    ...prev.runtime,
                    auditMaxEntries: Number.isFinite(n)
                      ? Math.max(50, Math.min(5000, n))
                      : 500,
                  },
                }));
              }}
              className={`w-full ${inputClass}`}
            />
          </div>
        </div>

        {/* AI 建模默认深度档位（精简 / 完整 / 详细） */}
        <div className={`border-t pt-3 ${borderClass}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-medium">
                {tr('AI 默认建模深度', 'Default AI Modeling Depth')}
              </div>
              <div className={`mt-0.5 text-[10px] ${mutedText}`}>
                {tr(
                  '控制 MCP 引导指令、arch_bootstrap_architecture 剧本与完整度提示的默认档位（单次调用可传 depth 覆写）',
                  'Controls default depth for MCP instructions, arch_bootstrap_architecture prompt, and completeness hints (overridable per call via depth)',
                )}
              </div>
            </div>
            <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
              {(
                [
                  {
                    id: 'compact',
                    label: tr('精简', 'Compact'),
                    tip: tr('L1 + ER + 1~2 条主链路（快扫省 Token）', 'L1 + ER + 1-2 main flows (fast, low tokens)'),
                  },
                  {
                    id: 'standard',
                    label: tr('完整', 'Standard'),
                    tip: tr('L1 + 全部 L2 + P0 L3 + 数据视图 + 核心时序（默认）', 'L1 + all L2 + P0 L3 + data views + core flows (default)'),
                  },
                  {
                    id: 'detailed',
                    label: tr('详细', 'Detailed'),
                    tip: tr('全量 L1/L2/L3 + 全端点时序含控制流/载荷 + 治理规则', 'Full L1/L2/L3 + full endpoint flows w/ control/payload + rules'),
                  },
                ] as ReadonlyArray<{ id: ArchitectureModelingDepth; label: string; tip: string }>
              ).map(({ id, label, tip }) => (
                <button
                  key={id}
                  type="button"
                  title={tip}
                  onClick={() =>
                    onUpdatePolicy((prev) => ({
                      ...prev,
                      runtime: {
                        ...prev.runtime,
                        defaultModelingDepth: id,
                      },
                    }))
                  }
                  className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                    policy.runtime.defaultModelingDepth === id ? segActive : segIdle
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={`mt-1.5 text-[10px] ${mutedText}`}>
            {policy.runtime.defaultModelingDepth === 'compact'
              ? tr(
                  '当前档位：精简 — 仅扫配置建 L1、ER 与 1~2 条主链路，不催促 L2/L3 与全端点覆盖。',
                  'Active: Compact — fast L1, ER, and 1-2 main flows from config files without nagging for L2/L3 or full endpoint coverage.',
                )
              : policy.runtime.defaultModelingDepth === 'detailed'
                ? tr(
                    '当前档位：详细 — 要求全量 L1/L2/L3 内部组件、核心 API 全覆盖、时序 loop/condition/payloadSummary 细节与 .arch/rules.yaml 治理规则。',
                    'Active: Detailed — requires full L1/L2/L3 components, full API endpoint coverage, loop/condition/payloadSummary flow details, and .arch/rules.yaml rules.',
                  )
                : tr(
                    '当前档位：完整（默认）— L1 上下文 + 全部 L2 业务域 + P0 核心服务 L3 + 数据视图 + 核心业务时序。',
                    'Active: Standard (default) — L1 context + all L2 domains + P0 core service L3 + data views + core business flows.',
                  )}
          </div>
        </div>
      </div>
    </div>
  );
}
