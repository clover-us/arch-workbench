import { useEffect, useMemo, useState } from 'react';
import { Check, CheckCircle2, Copy, Cpu, Shield, Terminal, X } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  isTauriDesktopRuntime,
  TauriNativeFsTransport,
  type BundledMcpInfo,
} from '../../utils/tauriBridge';
import { isImeComposing } from '../../utils/ime';

const MCP_TOOLS_SUMMARY: Array<{ name: string; mode: 'read' | 'write'; desc: string }> = [
  { name: 'arch_get_summary', mode: 'read', desc: '读取拓扑总览、视图/链路清单与 Lint 健康状态' },
  { name: 'arch_query_entities', mode: 'read', desc: '按类型、父域、关键词检索服务/数据库/表与成员' },
  { name: 'arch_get_entity_context', mode: 'read', desc: '读取单实体 1 跳上下文（上下游依赖、祖先域、参与链路）' },
  { name: 'arch_get_er_schema', mode: 'read', desc: '读取数据库表结构、列约束（PK/FK/UQ）与外键关系' },
  { name: 'arch_get_flow_trace', mode: 'read', desc: '读取端到端业务链路调用步骤与协议说明' },
  { name: 'arch_validate_and_drift', mode: 'read', desc: '执行契约 Lint 与 Compose/OpenAPI/Protobuf 漂移检测' },
  { name: 'arch_upsert_entity', mode: 'write', desc: '受控创建/更新语义实体（仅写 model/，Hard Error 硬阻断）' },
  { name: 'arch_upsert_relation', mode: 'write', desc: '受控创建/更新语义关系（阻断悬空引用，支持 dryRun）' },
  { name: 'arch_import_docker_compose', mode: 'write', desc: '无损增量导入 docker-compose.yml（复用旧 Entity.id）' },
  { name: 'arch_sync_sql_ddl', mode: 'write', desc: '无损同步 PostgreSQL DDL 到 schemas.yaml / relations.yaml' },
  { name: 'arch_scan_repo', mode: 'write', desc: '整仓扫描 K8s/Compose/OpenAPI/Proto/DDL 并产出待审候选层' },
  { name: 'arch_review_candidates', mode: 'write', desc: '采纳或忽略 .arch/staging/candidates.yaml 中的待确认候选' },
];

export function McpConfigModal() {
  const open = useWorkspaceStore((s) => s.mcpConfigOpen);
  const closeMcpConfig = useWorkspaceStore((s) => s.closeMcpConfig);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const theme = useWorkspaceStore((s) => s.theme);
  const defaultReadOnly = useWorkspaceStore((s) => s.appPreferences.mcpDefaultReadOnly);

  const [readOnly, setReadOnly] = useState(defaultReadOnly);
  const [clientTab, setClientTab] = useState<'json' | 'cli'>('json');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [bundledMcp, setBundledMcp] = useState<BundledMcpInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setReadOnly(defaultReadOnly);
    if (isTauriDesktopRuntime()) {
      let cancelled = false;
      void (async () => {
        try {
          const info = await new TauriNativeFsTransport().getBundledMcpInfo();
          if (!cancelled) {
            setBundledMcp(info);
          }
        } catch {
          if (!cancelled) {
            setBundledMcp(null);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [defaultReadOnly, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      // 组词中的 Esc 用于取消候选词，不关闭 MCP 配置弹窗
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // 捕获阶段拦截并阻止冒泡，避免同一次 Esc 同时清空画布选中态
        e.stopPropagation();
        closeMcpConfig();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, closeMcpConfig]);

  const workspacePath = useMemo(() => {
    if (nativeRootDir !== null && nativeRootDir.trim() !== '') {
      return nativeRootDir.replace(/\\/g, '/');
    }
    return '<path-to-your-repo>';
  }, [nativeRootDir]);

  const serverScriptPath = useMemo(() => {
    if (bundledMcp?.exists && bundledMcp.scriptPath !== null) {
      return bundledMcp.scriptPath.replace(/\\/g, '/');
    }
    return '<path-to-arch-workbench>/mcp/arch-mcp-server.mjs';
  }, [bundledMcp]);

  const configSnippet = useMemo(() => {
    const args = [serverScriptPath, '--workspace', workspacePath];
    if (readOnly) args.push('--readonly');

    if (clientTab === 'cli') {
      const flagStr = readOnly ? ' --readonly' : '';
      return `claude mcp add arch-workbench -- node "${serverScriptPath}" --workspace "${workspacePath}"${flagStr}`;
    }

    return JSON.stringify(
      {
        mcpServers: {
          'arch-workbench': {
            command: 'node',
            args,
          },
        },
      },
      null,
      2,
    );
  }, [clientTab, readOnly, serverScriptPath, workspacePath]);

  if (!open) return null;

  const isDark = theme === 'dark';
  const modalClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-100 shadow-2xl shadow-black/70'
    : 'bg-white/95 border-slate-200 text-slate-900 shadow-2xl shadow-slate-900/15';
  const borderClass = isDark ? 'border-slate-800' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const codeBg = isDark ? 'bg-[#0B0F17] text-sky-300' : 'bg-slate-50 text-slate-800';

  const handleCopy = async (): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) {
        throw new Error('Clipboard API unavailable');
      }
      // 仅在 await 成功后再提示已复制
      await navigator.clipboard.writeText(configSnippet);
      setCopyError(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
      setCopyError(true);
      window.setTimeout(() => setCopyError(false), 2200);
    }
  };

  return (
    <div
      data-testid="mcp-config-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          closeMcpConfig();
        }
      }}
    >
      <div
        className={`flex max-h-[84vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border backdrop-blur-xl ${modalClass}`}
      >
        {/* 顶栏 */}
        <div className={`flex items-center justify-between border-b px-4 py-3 ${borderClass}`}>
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-sky-400" />
            <span className="text-sm font-semibold">本地 MCP Server 接入配置（v0.8）</span>
            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
              stdio · JSON-RPC 2.0
            </span>
          </div>
          <button
            type="button"
            onClick={closeMcpConfig}
            className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="scroll-stable flex-1 space-y-3 overflow-y-auto py-4 pl-4 pr-2 text-xs">
          <p className={`leading-relaxed ${mutedText}`}>
            将当前代码仓库的 <code className="font-mono text-sky-400">.arch/</code> 语义模型暴露给{' '}
            <strong className="font-medium text-slate-200">Claude Code / Cursor / Antigravity</strong>。
            AI 写回 <code className="font-mono">model/*.yaml</code> 时自动经过 Hard Error 硬阻断与原子落盘，
            打开桌面端时画布会通过 Rust 文件监听即时热重载。
          </p>

          {/* 切换项 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setClientTab('json')}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  clientTab === 'json'
                    ? 'bg-sky-500/20 text-sky-400'
                    : `${mutedText} hover:bg-slate-500/15`
                }`}
              >
                Antigravity / Cursor / Claude Desktop (JSON)
              </button>
              <button
                type="button"
                onClick={() => setClientTab('cli')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  clientTab === 'cli'
                    ? 'bg-sky-500/20 text-sky-400'
                    : `${mutedText} hover:bg-slate-500/15`
                }`}
              >
                <Terminal className="h-3 w-3" />
                <span>Claude Code CLI</span>
              </button>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="accent-sky-500"
              />
              <Shield className="h-3.5 w-3.5 text-emerald-400" />
              <span>严格只读模式 (--readonly)</span>
            </label>
          </div>

          {/* 配置代码框 */}
          <div className={`relative rounded-xl border ${borderClass} ${codeBg}`}>
            <button
              type="button"
              onClick={() => {
                void handleCopy();
              }}
              className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/25"
            >
              {copyError ? (
                <X className="h-3.5 w-3.5 text-rose-400" />
              ) : copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span className={copyError ? 'text-rose-400' : ''}>
                {copyError ? '复制失败' : copied ? '已复制' : '复制配置'}
              </span>
            </button>
            <pre className="overflow-x-auto p-3.5 pr-28 font-mono text-[11px] leading-relaxed">
              {configSnippet}
            </pre>
          </div>

          <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px] ${borderClass} ${mutedText}`}>
            {bundledMcp?.exists ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>
                  已自动定位本机内置 <code className="font-mono">arch-mcp-server.mjs</code>，复制即可直接使用
                </span>
              </span>
            ) : (
              <span>
                桌面端安装包默认内置 <code className="font-mono text-sky-400">mcp/arch-mcp-server.mjs</code>；源码开发模式可先运行{' '}
                <code className="font-mono text-sky-400">npm run build:mcp</code>。
              </span>
            )}
            {bundledMcp?.nodeVersion !== null && bundledMcp?.nodeVersion !== undefined && (
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                Node {bundledMcp.nodeVersion}
              </span>
            )}
          </div>

          {/* 工具清单 */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold">
              <span>暴露的 MCP 工具清单（{readOnly ? '6 只读' : '6 只读 + 6 扫描/受控写入'}）</span>
              <span className={`font-mono text-[10px] font-normal ${mutedText}`}>
                + 6 个 arch:// 资源 URI
              </span>
            </div>
            <div className={`grid grid-cols-1 gap-1.5 sm:grid-cols-2`}>
              {MCP_TOOLS_SUMMARY.filter((t) => !readOnly || t.mode === 'read').map((tool) => (
                <div
                  key={tool.name}
                  className={`rounded-lg border px-2.5 py-1.5 ${borderClass}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] font-medium text-sky-400">
                      {tool.name}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] uppercase ${
                        tool.mode === 'read'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-amber-500/15 text-amber-400'
                      }`}
                    >
                      {tool.mode}
                    </span>
                  </div>
                  <div className={`mt-0.5 text-[10.5px] leading-snug ${mutedText}`}>
                    {tool.desc}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
