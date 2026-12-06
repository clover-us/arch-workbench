import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { McpAuditEntry } from '../../../core/mcp/policyEngine';
import { isImeComposing } from '../../../utils/ime';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../../utils/tauriBridge';
import { useI18n } from '../../../utils/i18n';

interface McpAuditLogModalProps {
  open: boolean;
  isDark: boolean;
  onClose: () => void;
}

function formatTs(ts: number): string {
  try {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return String(ts);
  }
}

export function McpAuditLogModal({ open, isDark, onClose }: McpAuditLogModalProps) {
  const { tr } = useI18n();
  const [logs, setLogs] = useState<McpAuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'ok' | 'denied' | 'error'>('all');
  const [search, setSearch] = useState('');

  const loadLogs = async (): Promise<void> => {
    if (!isTauriDesktopRuntime()) {
      setLogs([]);
      return;
    }
    setLoading(true);
    try {
      const items = await new TauriNativeFsTransport().readMcpAuditLogs(300);
      setLogs(items);
    } catch {
      setLogs([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadLogs();
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (q !== '') {
        const hay = `${item.tool} ${item.projectName ?? ''} ${item.summary ?? ''} ${item.error ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, search, statusFilter]);

  if (!open) return null;

  const borderClass = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const panelBg = isDark
    ? 'border-white/[0.1] bg-[#12121E] text-slate-100'
    : 'border-slate-200 bg-white text-slate-900';

  const handleClear = async (): Promise<void> => {
    if (!isTauriDesktopRuntime()) return;
    await new TauriNativeFsTransport().clearMcpAuditLogs();
    setLogs([]);
  };

  return (
    <div
      data-testid="mcp-audit-modal"
      data-nested-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`flex h-[540px] max-h-[84vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${panelBg}`}>
        <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderClass}`}>
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-sky-400" />
            <span className="text-sm font-semibold">{tr('MCP 调用记录', 'MCP Audit Log')}</span>
            <span className={`font-mono text-[11px] ${mutedText}`}>({filtered.length})</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLogs()}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition ${borderClass} ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-slate-50'
              }`}
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              <span>{tr('刷新', 'Refresh')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleClear()}
              disabled={logs.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-400 transition hover:bg-rose-500/20 disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
              <span>{tr('清空', 'Clear')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 opacity-60 hover:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5 ${borderClass}`}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr('搜索工具名、项目或拦截原因...', 'Search tool, project, or denial reason...')}
            className={`w-64 rounded-lg border px-2.5 py-1 text-xs outline-none ${borderClass} ${
              isDark ? 'bg-[#090910] text-slate-100 placeholder:text-slate-500' : 'bg-slate-50 text-slate-900 placeholder:text-slate-400'
            }`}
          />
          <div className="inline-flex items-center gap-1 text-[11px]">
            {(
              [
                { id: 'all', label: tr('全部', 'All') },
                { id: 'ok', label: tr('成功', 'Success') },
                { id: 'denied', label: tr('权限拦截', 'Denied') },
                { id: 'error', label: tr('执行异常', 'Error') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  statusFilter === opt.id
                    ? isDark
                      ? 'bg-violet-500/20 text-violet-300'
                      : 'bg-slate-900 text-white'
                    : mutedText
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="scroll-stable flex-1 overflow-y-auto p-4 text-xs">
          {!isTauriDesktopRuntime() ? (
            <div className={`py-14 text-center ${mutedText}`}>
              {tr(
                '当前为 Web 预览模式，调用审计日志仅在桌面端读写 `~/.arch-workbench/mcp-audit.jsonl` 时可用。',
                'Web preview mode: audit logs are only available in the desktop app, which reads and writes `~/.arch-workbench/mcp-audit.jsonl`.',
              )}
            </div>
          ) : filtered.length === 0 ? (
            <div className={`py-14 text-center ${mutedText}`}>
              {tr(
                '暂无匹配的 MCP 调用记录。外部 AI 代理调用本地 stdio 或 HTTP MCP 工具后会自动记录于此。',
                'No matching MCP audit entries yet. Calls from external AI agents over local stdio or HTTP will appear here.',
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((item, idx) => (
                <div
                  key={`${item.ts}-${idx}`}
                  className={`rounded-xl border px-3.5 py-2.5 ${borderClass} ${
                    isDark ? 'bg-white/[0.02]' : 'bg-slate-50/70'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {item.status === 'ok' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : item.status === 'denied' ? (
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      )}
                      <code className="font-mono text-[11px] font-semibold text-sky-400">
                        {item.tool}
                      </code>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${
                          item.transport === 'http'
                            ? 'bg-cyan-500/15 text-cyan-400'
                            : 'bg-slate-500/15 text-slate-400'
                        }`}
                      >
                        {item.transport}
                      </span>
                      {item.projectName !== null && (
                        <span className={`rounded px-1.5 py-0.5 text-[10px] ${isDark ? 'bg-white/[0.06] text-slate-300' : 'bg-slate-200/80 text-slate-700'}`}>
                          {item.projectName}
                        </span>
                      )}
                    </div>
                    <div className={`flex items-center gap-2 font-mono text-[10.5px] ${mutedText}`}>
                      <span>{item.durationMs}ms</span>
                      <span>{formatTs(item.ts)}</span>
                    </div>
                  </div>
                  {(item.error !== undefined || item.summary !== undefined) && (
                    <div
                      className={`mt-1.5 text-[11px] leading-snug ${
                        item.status === 'ok'
                          ? mutedText
                          : item.status === 'denied'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      {item.error ?? item.summary}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
