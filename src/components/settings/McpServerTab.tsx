import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  HelpCircle,
  RefreshCw,
} from 'lucide-react';
import {
  createDefaultMcpPolicy,
  type McpPolicyConfig,
} from '../../core/mcp/policyEngine';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  loadMcpPolicySynced,
  saveMcpPolicySynced,
} from '../../utils/mcpPolicyStorage';
import {
  isTauriDesktopRuntime,
  TauriNativeFsTransport,
  type McpEnvStatusInfo,
} from '../../utils/tauriBridge';
import { useI18n } from '../../utils/i18n';
import { McpAuditLogModal } from './mcp/McpAuditLogModal';
import { McpCapabilitiesPane } from './mcp/McpCapabilitiesPane';
import { McpConnectionPane } from './mcp/McpConnectionPane';
import { McpPermissionsPane } from './mcp/McpPermissionsPane';

type McpSubTab = 'connection' | 'capabilities' | 'permissions';

interface McpServerTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => JSX.Element;
}

export function McpServerTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  renderToggle,
}: McpServerTabProps) {
  const projects = useWorkspaceStore((s) => s.projects);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const { t, tr } = useI18n();

  const [subTab, setSubTab] = useState<McpSubTab>('connection');
  const [envStatus, setEnvStatus] = useState<McpEnvStatusInfo | null>(null);
  const [policy, setPolicy] = useState<McpPolicyConfig>(() => createDefaultMcpPolicy());
  const [loadingEnv, setLoadingEnv] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const policyRef = useRef<McpPolicyConfig>(policy);
  const saveTimerRef = useRef<number | null>(null);
  const isDesktop = isTauriDesktopRuntime();

  const refreshEnv = useCallback(async (): Promise<void> => {
    if (!isDesktop) return;
    setLoadingEnv(true);
    try {
      const info = await new TauriNativeFsTransport().getMcpEnvStatus();
      setEnvStatus(info);
    } catch {
      // ignore probe failure
    } finally {
      setLoadingEnv(false);
    }
  }, [isDesktop]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await loadMcpPolicySynced(projects);
      if (!cancelled) {
        policyRef.current = loaded;
        setPolicy(loaded);
      }
      await refreshEnv();
    })();
    return () => {
      cancelled = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [projects, refreshEnv]);

  const handleUpdatePolicy = useCallback(
    (updater: (prev: McpPolicyConfig) => McpPolicyConfig): void => {
      const prev = policyRef.current;
      const next = updater(prev);
      policyRef.current = next;
      setPolicy(next);

      // 同步只读偏好与敏感字段脱敏到 AppPreferences（位于 setState 外部，严禁在渲染/updater 内触发其他组件状态更新）
      if (next.globalPermission !== prev.globalPermission) {
        updateAppPreferences({
          mcpDefaultReadOnly: next.globalPermission === 'read_only',
        });
      }
      if (next.runtime.maskSensitiveFields !== prev.runtime.maskSensitiveFields) {
        updateAppPreferences({
          aiMaskSensitiveFields: next.runtime.maskSensitiveFields,
        });
      }
      setSaveState('saving');
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        void saveMcpPolicySynced(next)
          .then(() => {
            setSaveState('saved');
            window.setTimeout(() => {
              setSaveState((cur) => (cur === 'saved' ? 'idle' : cur));
            }, 1600);
          })
          .catch(() => {
            setSaveState('error');
          });
      }, 180);
    },
    [updateAppPreferences],
  );

  const sandboxProjectCount = projects.filter((p) => p.kind === 'sandbox').length;
  const isInstalled = envStatus?.installed === true;
  const httpRunning = envStatus?.http.running === true;
  const hasNewerVersion =
    isInstalled &&
    envStatus?.installedVersion !== null &&
    envStatus?.installedVersion !== undefined &&
    envStatus.installedVersion !== envStatus.latestVersion;

  return (
    <div className="space-y-4">
      {/* 顶部 MCP Server 状态头卡（对齐三张参考图统一顶部） */}
      <div className={`rounded-2xl border px-4 py-3 ${cardBg}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Box className="h-4 w-4 text-violet-400" />
            <span className="text-sm font-semibold">MCP Server</span>
            <button
              type="button"
              onClick={() => setShowHelp((v) => !v)}
              className={`rounded-full p-0.5 transition ${mutedText} hover:text-sky-400`}
              title={tr('什么是 Arch Workbench MCP Server？', 'What is Arch Workbench MCP Server?')}
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
            {saveState === 'saved' && (
              <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                {tr('策略已即时生效', 'Policy saved & live')}
              </span>
            )}
            {saveState === 'error' && (
              <span className="rounded-md bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-400">
                {tr('策略保存失败', 'Failed to save policy')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {httpRunning ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 font-mono text-[10.5px] font-medium text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                <span>
                  {tr(
                    `HTTP 运行中 :${envStatus?.http.port}`,
                    `HTTP Running :${envStatus?.http.port}`,
                  )}
                </span>
              </span>
            ) : isInstalled ? (
              <span
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-[10.5px] font-medium ${
                  hasNewerVersion
                    ? 'border-sky-500/35 bg-sky-500/12 text-sky-400'
                    : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-400'
                }`}
              >
                <CheckCircle2 className="h-3 w-3" />
                <span>
                  {hasNewerVersion
                    ? tr(
                        `v${envStatus?.installedVersion} · 有新版`,
                        `v${envStatus?.installedVersion} · Update`,
                      )
                    : tr(
                        `已安装 · v${envStatus?.installedVersion ?? ''}`,
                        `Installed · v${envStatus?.installedVersion ?? ''}`,
                      )}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10.5px] font-medium text-amber-400">
                <AlertTriangle className="h-3 w-3" />
                <span>
                  {isDesktop ? tr('未安装', 'Not Installed') : tr('Web 预览', 'Web Preview')}
                </span>
              </span>
            )}

            {isDesktop && (
              <button
                type="button"
                onClick={() => void refreshEnv()}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${borderClass} ${mutedText} ${
                  isDark ? 'hover:bg-white/[0.06] hover:text-slate-100' : 'hover:bg-white hover:text-slate-900'
                }`}
                title={tr('刷新本机 MCP 状态', 'Refresh local MCP status')}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingEnv ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {showHelp && (
          <div className={`mt-2.5 border-t pt-2.5 text-[11px] leading-relaxed ${borderClass} ${mutedText}`}>
            {tr(
              'Arch Workbench MCP Server 通过标准 Model Context Protocol（JSON-RPC 2.0，支持本地 stdio 与本机回环 Streamable HTTP）向 Claude Code、Cursor、Antigravity 等外部 AI 助手暴露多项目架构拓扑、数据模型、规则校验、变更简报与受控写入能力。所有能力开关与项目权限均写入用户级 ',
              'Arch Workbench MCP Server exposes multi-project architecture topology, data models, fitness rules, pre-change briefs, and controlled writes to external AI agents (Claude Code, Cursor, Antigravity, etc.) via standard Model Context Protocol (JSON-RPC 2.0 over local stdio or loopback Streamable HTTP). All tool toggles and project permissions are stored in user-level ',
            )}
            <code className="font-mono text-sky-400">~/.arch-workbench/mcp-policy.json</code>
            {tr(
              '，热重载免重启且绝不污染任何代码仓库的 ',
              ' with instant hot reload, without polluting any repository ',
            )}
            <code className="font-mono">.arch/</code>
            {tr(' 文件。', ' files.')}
          </div>
        )}
      </div>

      {/* 三段式主导航：接入方式 | 能力 | 权限管理（对齐三张参考图） */}
      <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 ${segWrap}`}>
        {(
          [
            { id: 'connection', label: t('mcp.tab.connection') },
            { id: 'capabilities', label: t('mcp.tab.capabilities') },
            { id: 'permissions', label: t('mcp.tab.permissions') },
          ] as ReadonlyArray<{ id: McpSubTab; label: string }>
        ).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`rounded-lg py-1.5 text-center text-xs font-medium transition ${
              subTab === id ? segActive : segIdle
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 子页签内容 */}
      {subTab === 'connection' && (
        <McpConnectionPane
          isDark={isDark}
          cardBg={cardBg}
          borderClass={borderClass}
          mutedText={mutedText}
          segWrap={segWrap}
          segActive={segActive}
          segIdle={segIdle}
          envStatus={envStatus}
          policy={policy}
          nativeRootDir={nativeRootDir}
          onUpdatePolicy={handleUpdatePolicy}
          onRefreshEnv={refreshEnv}
          onOpenAuditLog={() => setAuditOpen(true)}
          renderToggle={renderToggle}
        />
      )}

      {subTab === 'capabilities' && (
        <McpCapabilitiesPane
          isDark={isDark}
          cardBg={cardBg}
          borderClass={borderClass}
          mutedText={mutedText}
          segWrap={segWrap}
          segActive={segActive}
          segIdle={segIdle}
          policy={policy}
          onUpdatePolicy={handleUpdatePolicy}
          renderToggle={renderToggle}
        />
      )}

      {subTab === 'permissions' && (
        <McpPermissionsPane
          isDark={isDark}
          cardBg={cardBg}
          borderClass={borderClass}
          mutedText={mutedText}
          segWrap={segWrap}
          segActive={segActive}
          segIdle={segIdle}
          policy={policy}
          sandboxProjectCount={sandboxProjectCount}
          onUpdatePolicy={handleUpdatePolicy}
          renderToggle={renderToggle}
        />
      )}

      <McpAuditLogModal
        open={auditOpen}
        isDark={isDark}
        onClose={() => setAuditOpen(false)}
      />
    </div>
  );
}
