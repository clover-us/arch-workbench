import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Search,
  Shield,
  Trash2,
} from 'lucide-react';
import {
  formatPermissionLabel,
  normalizeMcpPath,
  resolveEffectiveProjectAccess,
  type McpPolicyConfig,
  type McpProjectAccessRule,
} from '../../../core/mcp/policyEngine';
import type {
  McpPermissionLevel,
  McpProjectPermissionSetting,
} from '../../../core/mcp/toolCatalog';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../../utils/tauriBridge';

interface McpPermissionsPaneProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  policy: McpPolicyConfig;
  sandboxProjectCount: number;
  onUpdatePolicy: (updater: (prev: McpPolicyConfig) => McpPolicyConfig) => void;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => JSX.Element;
}

const GLOBAL_PERMISSION_DESCRIPTIONS: Record<
  Exclude<McpPermissionLevel, 'deny'>,
  string
> = {
  read_only:
    '仅允许查询拓扑、数据模型、影响面、语义 Diff 与导出文档，严禁任何对 .arch/ 文件的修改、Staging 写入或删除。',
  safe_write:
    '允许常规增量建模（upsert 实体/关系/链路/ADR）、视图排版、仓库扫描与规则维护（均受 Hard Error 门禁与原子回滚保护）；阻止删除实体/关系与工作区自愈等高危操作。',
  full_access:
    '开放全部已开启的读、写与高危能力（含受控删除与一键自愈）；仍严格执行 Hard Error 门禁、符号链接防逃逸与 Model/View 隔离。',
};

export function McpPermissionsPane({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  policy,
  sandboxProjectCount,
  onUpdatePolicy,
  renderToggle,
}: McpPermissionsPaneProps) {
  const isDesktop = isTauriDesktopRuntime();

  const [showLegend, setShowLegend] = useState(false);
  const [filterScope, setFilterScope] = useState<'all' | 'visible'>('all');
  const [onlyOverrides, setOnlyOverrides] = useState(false);
  const [search, setSearch] = useState('');
  const [addingManual, setAddingManual] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualPath, setManualPath] = useState('');

  const allRules = useMemo(
    () =>
      Object.values(policy.projects).sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-Hans-CN'),
      ),
    [policy.projects],
  );

  const visibleCount = allRules.filter((r) => r.visible).length;
  const overrideCount = allRules.filter(
    (r) => !r.visible || r.permission !== 'inherit',
  ).length;

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRules.filter((rule) => {
      if (filterScope === 'visible' && !rule.visible) return false;
      if (onlyOverrides && rule.visible && rule.permission === 'inherit') return false;
      if (q !== '') {
        const hay = `${rule.name} ${rule.rootDir} ${rule.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRules, filterScope, onlyOverrides, search]);

  const updateProjectRule = (
    id: string,
    patch: Partial<Pick<McpProjectAccessRule, 'visible' | 'permission'>>,
  ): void => {
    onUpdatePolicy((prev) => {
      const existing = prev.projects[id];
      if (existing === undefined) return prev;
      return {
        ...prev,
        projects: {
          ...prev.projects,
          [id]: { ...existing, ...patch },
        },
      };
    });
  };

  const removeProjectRule = (id: string): void => {
    onUpdatePolicy((prev) => {
      const next = { ...prev.projects };
      delete next[id];
      return { ...prev, projects: next };
    });
  };

  const handleAddManualProject = (): void => {
    const cleanPath = manualPath.trim();
    if (cleanPath === '') return;
    const norm = normalizeMcpPath(cleanPath);
    const derivedName =
      manualName.trim() !== ''
        ? manualName.trim()
        : cleanPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Local Repo';
    const id = `custom_${norm.replace(/[^a-z0-9]+/g, '_').slice(-32)}`;
    onUpdatePolicy((prev) => ({
      ...prev,
      projects: {
        ...prev.projects,
        [id]: {
          id,
          name: derivedName,
          rootDir: cleanPath,
          visible: true,
          permission: 'inherit',
        },
      },
    }));
    setManualName('');
    setManualPath('');
    setAddingManual(false);
  };

  const handlePickManualDir = async (): Promise<void> => {
    if (!isDesktop) return;
    try {
      const picked = await new TauriNativeFsTransport().pickDirectory();
      if (picked !== null && picked.trim() !== '') {
        setManualPath(picked);
        if (manualName.trim() === '') {
          setManualName(picked.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '');
        }
      }
    } catch {
      // ignore cancel
    }
  };

  const effectiveGlobalLevel: Exclude<McpPermissionLevel, 'deny'> =
    policy.globalPermission === 'deny' ? 'read_only' : policy.globalPermission;

  const subCardBg = isDark
    ? 'border-white/[0.08] bg-[#0B0B13]/85'
    : 'border-slate-200/90 bg-white';

  return (
    <div className="space-y-4">
      {/* 1. MCP 全局默认权限（对齐参考图 3） */}
      <div className={`space-y-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">MCP 全局默认权限</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            未单独设置权限的项目使用此默认值；需要不同权限时，在下方访问控制中设置。
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { id: 'read_only', label: '只读' },
              { id: 'safe_write', label: '安全读写' },
              { id: 'full_access', label: '完全访问' },
            ] as ReadonlyArray<{ id: Exclude<McpPermissionLevel, 'deny'>; label: string }>
          ).map(({ id, label }) => {
            const active = policy.globalPermission === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() =>
                  onUpdatePolicy((prev) => ({
                    ...prev,
                    globalPermission: id,
                  }))
                }
                className={`rounded-xl border px-3 py-2.5 text-center text-xs font-semibold transition ${
                  active
                    ? isDark
                      ? 'border-violet-500/70 bg-violet-500/18 text-violet-100 shadow-sm'
                      : 'border-slate-900 bg-slate-900 text-white shadow-sm'
                    : `${subCardBg} ${mutedText} ${isDark ? 'hover:text-slate-100' : 'hover:text-slate-900'}`
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <p className={`text-[11px] leading-relaxed ${mutedText}`}>
          {GLOBAL_PERMISSION_DESCRIPTIONS[effectiveGlobalLevel]}
        </p>

        <div>
          <button
            type="button"
            onClick={() => setShowLegend((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 hover:underline"
          >
            {showLegend ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>权限说明</span>
          </button>

          {showLegend && (
            <div className={`mt-2 overflow-hidden rounded-xl border text-[11px] ${borderClass}`}>
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className={isDark ? 'bg-white/[0.04]' : 'bg-slate-100/80'}>
                    <th className="px-3 py-2 font-semibold">权限级别</th>
                    <th className="px-3 py-2 font-semibold">读（查询/导出）</th>
                    <th className="px-3 py-2 font-semibold">写（增量建模/布局/扫描）</th>
                    <th className="px-3 py-2 font-semibold">高危（删除/自愈）</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200'}`}>
                  <tr>
                    <td className="px-3 py-1.5 font-medium">只读</td>
                    <td className="px-3 py-1.5 text-emerald-400">允许</td>
                    <td className="px-3 py-1.5 text-rose-400">阻断</td>
                    <td className="px-3 py-1.5 text-rose-400">阻断</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-medium">安全读写</td>
                    <td className="px-3 py-1.5 text-emerald-400">允许</td>
                    <td className="px-3 py-1.5 text-emerald-400">允许（受 Hard Error 门禁保护）</td>
                    <td className="px-3 py-1.5 text-rose-400">阻断</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-medium">完全访问</td>
                    <td className="px-3 py-1.5 text-emerald-400">允许</td>
                    <td className="px-3 py-1.5 text-emerald-400">允许</td>
                    <td className="px-3 py-1.5 text-amber-400">允许（支持 dryRun 预检）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* 2. 项目级访问控制（对齐参考图 3 下半区） */}
      <div className={`space-y-3 rounded-2xl border p-4 ${cardBg}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold">访问控制（按项目管控）</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              为每个本地项目单独设置可见性与权限。选择「继承」时使用全局默认设置，「生效」列显示最终权限及来源。
            </div>
            <div className={`mt-1 font-mono text-[10.5px] ${mutedText}`}>
              可见项目 {visibleCount}/{allRules.length} · 例外：{overrideCount} 个项目
              {sandboxProjectCount > 0 ? ` · （${sandboxProjectCount} 个沙盒项目仅存浏览器缓存，不参与本地 MCP）` : ''}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
              <button
                type="button"
                onClick={() => setFilterScope('all')}
                className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                  filterScope === 'all' ? segActive : segIdle
                }`}
              >
                全部项目
              </button>
              <button
                type="button"
                onClick={() => setFilterScope('visible')}
                className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                  filterScope === 'visible' ? segActive : segIdle
                }`}
              >
                仅可见
              </button>
            </div>
            <button
              type="button"
              onClick={() => setAddingManual((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-sky-500/35 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>添加目录</span>
            </button>
          </div>
        </div>

        {/* 手动新增本地仓库目录规则 */}
        {addingManual && (
          <div className={`grid grid-cols-1 gap-2 rounded-xl border p-3 sm:grid-cols-12 ${subCardBg}`}>
            <input
              type="text"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="项目名称（可选）"
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] outline-none sm:col-span-3 ${borderClass} ${
                isDark ? 'bg-[#090910] text-slate-100' : 'bg-slate-50 text-slate-900'
              }`}
            />
            <div className="flex items-center gap-1.5 sm:col-span-6">
              <input
                type="text"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="本地代码仓库路径（含 .arch/ 目录）"
                className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${borderClass} ${
                  isDark ? 'bg-[#090910] text-slate-100' : 'bg-slate-50 text-slate-900'
                }`}
              />
              {isDesktop && (
                <button
                  type="button"
                  onClick={() => void handlePickManualDir()}
                  className={`rounded-lg border px-2 py-1.5 text-[10.5px] ${borderClass}`}
                >
                  浏览
                </button>
              )}
            </div>
            <div className="flex items-center justify-end gap-1.5 sm:col-span-3">
              <button
                type="button"
                onClick={handleAddManualProject}
                disabled={manualPath.trim() === ''}
                className="rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                添加
              </button>
              <button
                type="button"
                onClick={() => setAddingManual(false)}
                className={`rounded-lg px-2 py-1.5 text-[11px] ${mutedText}`}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* 搜索 + 仅显示单独设置 */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className={`pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${mutedText}`} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索项目名或本地路径..."
              className={`w-full rounded-xl border py-1.5 pl-8 pr-3 text-xs outline-none ${borderClass} ${
                isDark
                  ? 'bg-[#090910] text-slate-100 placeholder:text-slate-500'
                  : 'bg-white text-slate-900 placeholder:text-slate-400'
              }`}
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={onlyOverrides}
              onChange={(e) => setOnlyOverrides(e.target.checked)}
              className="accent-violet-500"
            />
            <span>仅显示单独设置</span>
          </label>
        </div>

        {/* 访问控制表（资源 | 可见 | 权限 | 生效） */}
        <div className={`overflow-x-auto rounded-xl border ${borderClass}`}>
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className={`border-b ${borderClass} ${isDark ? 'bg-white/[0.03]' : 'bg-slate-100/80'}`}>
                <th className="px-3 py-2 font-medium">项目 / 本地路径</th>
                <th className="w-16 px-3 py-2 text-center font-medium">可见</th>
                <th className="w-32 px-3 py-2 font-medium">权限</th>
                <th className="w-36 px-3 py-2 font-medium">生效</th>
                <th className="w-10 px-2 py-2" />
              </tr>
            </thead>
            <tbody className={`divide-y ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
              {filteredRules.length === 0 ? (
                <tr>
                  <td colSpan={5} className={`px-4 py-8 text-center text-[11px] ${mutedText}`}>
                    {allRules.length === 0
                      ? '还没有已登记的本地仓库项目。可在项目主页打开本地仓库，或点击右上角「添加目录」手动授权。'
                      : '当前筛选条件下没有匹配的项目'}
                  </td>
                </tr>
              ) : (
                filteredRules.map((rule) => {
                  const eff = resolveEffectiveProjectAccess(policy, {
                    projectId: rule.id,
                    rootDir: rule.rootDir,
                  });
                  const badgeCls =
                    eff.permission === 'deny'
                      ? 'bg-rose-500/15 text-rose-400'
                      : eff.permission === 'read_only'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : eff.permission === 'safe_write'
                          ? 'bg-sky-500/15 text-sky-400'
                          : 'bg-amber-500/15 text-amber-400';
                  const sourceText =
                    eff.source === 'project_hidden'
                      ? '已隐藏'
                      : eff.source === 'project_override'
                        ? '单独设置'
                        : '继承';

                  return (
                    <tr
                      key={rule.id}
                      className={isDark ? 'hover:bg-white/[0.02]' : 'hover:bg-slate-50/80'}
                    >
                      <td className="max-w-[230px] px-3 py-2.5">
                        <div className="truncate font-medium">{rule.name}</div>
                        <div
                          className={`truncate font-mono text-[10px] ${mutedText}`}
                          title={rule.rootDir}
                        >
                          {rule.rootDir}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        {renderToggle(
                          rule.visible,
                          () => updateProjectRule(rule.id, { visible: !rule.visible }),
                          `项目 ${rule.name} 可见性`,
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={rule.permission}
                          disabled={!rule.visible}
                          onChange={(e) =>
                            updateProjectRule(rule.id, {
                              permission: e.target.value as McpProjectPermissionSetting,
                            })
                          }
                          className={`w-full rounded-lg border px-2 py-1 text-[11px] outline-none disabled:opacity-40 ${borderClass} ${
                            isDark ? 'bg-[#090910] text-slate-100' : 'bg-white text-slate-900'
                          }`}
                        >
                          <option value="inherit">继承全局</option>
                          <option value="read_only">只读</option>
                          <option value="safe_write">安全读写</option>
                          <option value="full_access">完全访问</option>
                          <option value="deny">禁止访问</option>
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium ${badgeCls}`}>
                          <span>{formatPermissionLabel(eff.permission)}</span>
                          <span className="opacity-75">· {sourceText}</span>
                        </span>
                      </td>
                      <td className="px-2 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => removeProjectRule(rule.id)}
                          className={`rounded-lg p-1 opacity-50 transition hover:text-rose-400 hover:opacity-100`}
                          title="从 MCP 访问列表移除该记录"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 未登记目录默认安全边界 */}
        <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 ${subCardBg}`}>
          <div className="flex items-start gap-2">
            <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <div>
              <div className="text-[11.5px] font-medium">未登记目录访问策略</div>
              <div className={`text-[10.5px] ${mutedText}`}>
                当外部 AI 直接传入未列在上方表格的本地仓库路径时如何处理
              </div>
            </div>
          </div>
          <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
            <button
              type="button"
              onClick={() =>
                onUpdatePolicy((prev) => ({
                  ...prev,
                  unknownProjectPolicy: 'inherit_global',
                }))
              }
              className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                policy.unknownProjectPolicy === 'inherit_global' ? segActive : segIdle
              }`}
            >
              按全局默认放行
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdatePolicy((prev) => ({
                  ...prev,
                  unknownProjectPolicy: 'deny',
                }))
              }
              className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                policy.unknownProjectPolicy === 'deny' ? segActive : segIdle
              }`}
            >
              严格白名单拦截
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
