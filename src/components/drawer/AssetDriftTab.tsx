import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Container,
  Cpu,
  FileJson,
  Radar,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  SAMPLE_DOCKER_COMPOSE,
  SAMPLE_OPENAPI_CONTRACT,
  SAMPLE_PROTOBUF_CONTRACT,
} from '../../core/engine/assetSamples';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

type AssetSubMode = 'compose' | 'api';

export function AssetDriftTab() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const driftReport = useWorkspaceStore((s) => s.driftReport);
  const theme = useWorkspaceStore((s) => s.theme);

  const applyComposeImport = useWorkspaceStore((s) => s.applyComposeImport);
  const applyApiContractImport = useWorkspaceStore((s) => s.applyApiContractImport);
  const runArchitectureDriftCheck = useWorkspaceStore((s) => s.runArchitectureDriftCheck);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);

  const archViews = useMemo(
    () => Object.values(workspace.views).filter((v) => v.kind !== 'er'),
    [workspace.views],
  );
  const apiEntities = useMemo(
    () =>
      Object.values(workspace.model.entities).filter(
        (e) => e.kind === 'service' || e.kind === 'gateway' || e.kind === 'component',
      ),
    [workspace.model.entities],
  );

  const [subMode, setSubMode] = useState<AssetSubMode>('compose');
  const [targetViewId, setTargetViewId] = useState<string>(
    archViews.find((v) => v.id === activeViewId)?.id ?? archViews[0]?.id ?? 'view_l1_system',
  );
  const [targetEntityId, setTargetEntityId] = useState<string>(
    apiEntities.find((e) => e.id === 'svc_order')?.id ?? apiEntities[0]?.id ?? 'svc_order',
  );
  const [composeText, setComposeText] = useState<string>(SAMPLE_DOCKER_COMPOSE);
  const [apiText, setApiText] = useState<string>(SAMPLE_PROTOBUF_CONTRACT);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const inputBg = isDark ? 'bg-[#0B0F17] text-slate-100' : 'bg-slate-50 text-slate-900';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const handleRunDrift = (): void => {
    try {
      const report = runArchitectureDriftCheck(
        subMode === 'compose'
          ? { composeYaml: composeText }
          : { apiContract: { entityId: targetEntityId, content: apiText } },
      );
      setBanner({
        type: 'ok',
        text:
          report.driftCount === 0
            ? `漂移检测完成：0 项漂移，${report.inSyncCount} 项与真实工程资产完全对齐。`
            : `漂移检测完成：发现 ${report.driftCount} 项架构漂移（${report.inSyncCount} 项已对齐）。`,
      });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleImport = async (): Promise<void> => {
    try {
      if (subMode === 'compose') {
        const res = await applyComposeImport(targetViewId, composeText);
        runArchitectureDriftCheck({ composeYaml: composeText });
        setBanner({
          type: 'ok',
          text: `Compose 增量导入完成：新增 ${res.addedEntities.length} 个组件（${res.addedEntities.join(', ') || '无'}），更新 ${res.updatedEntities.length} 个组件，新增 ${res.addedRelations} 条依赖关系。`,
        });
      } else {
        const res = await applyApiContractImport(targetEntityId, apiText);
        runArchitectureDriftCheck({
          apiContract: { entityId: targetEntityId, content: apiText },
        });
        setBanner({
          type: 'ok',
          text: `${res.format.toUpperCase()} 契约导入完成：新增 ${res.addedMembers.length} 个接口（${res.addedMembers.join(', ') || '无'}），更新 ${res.updatedMembers.length} 个接口。`,
        });
      }
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* 左侧：工程资产编辑器 + 导入/检测操作 */}
      <div className={`flex min-w-0 flex-1 flex-col border-r ${borderClass}`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSubMode('compose')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] transition ${
                subMode === 'compose'
                  ? 'bg-sky-500/20 text-sky-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <Container className="h-3 w-3" />
              <span>Docker Compose</span>
            </button>
            <button
              type="button"
              onClick={() => setSubMode('api')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] transition ${
                subMode === 'api'
                  ? 'bg-sky-500/20 text-sky-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <FileJson className="h-3 w-3" />
              <span>OpenAPI / Protobuf</span>
            </button>

            {subMode === 'compose' ? (
              <select
                value={targetViewId}
                onChange={(e) => setTargetViewId(e.target.value)}
                className={`ml-1 rounded border px-1.5 py-0.5 text-[10.5px] outline-none ${borderClass} ${inputBg}`}
                title="新发现的组件自动排布到的目标视图"
              >
                {archViews.map((v) => (
                  <option key={v.id} value={v.id}>
                    视图: {v.name}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={targetEntityId}
                onChange={(e) => setTargetEntityId(e.target.value)}
                className={`ml-1 rounded border px-1.5 py-0.5 text-[10.5px] outline-none ${borderClass} ${inputBg}`}
                title="将接口清单同步到的目标实体"
              >
                {apiEntities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    目标: {ent.name} ({ent.id})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {subMode === 'compose' ? (
              <button
                type="button"
                onClick={() => setComposeText(SAMPLE_DOCKER_COMPOSE)}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                <span>示例 Compose</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTargetEntityId('svc_order');
                    setApiText(SAMPLE_PROTOBUF_CONTRACT);
                  }}
                  className={`rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
                >
                  示例 .proto
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetEntityId('gw_api');
                    setApiText(SAMPLE_OPENAPI_CONTRACT);
                  }}
                  className={`rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
                >
                  示例 OpenAPI
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleRunDrift}
              className="flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-400 hover:bg-amber-500/25"
            >
              <Radar className="h-3 w-3" />
              <span>检测架构漂移</span>
            </button>

            <button
              type="button"
              onClick={openMcpConfig}
              className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] ${borderClass} text-sky-400 hover:bg-sky-500/15`}
              title="查看并复制本地 MCP Server 配置（Claude Code / Cursor / Antigravity）"
            >
              <Cpu className="h-3 w-3" />
              <span>MCP 接入</span>
            </button>

            <button
              type="button"
              onClick={() => void handleImport()}
              className="flex items-center gap-1 rounded bg-sky-500 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Zap className="h-3 w-3" />
              <span>增量导入至模型</span>
            </button>
          </div>
        </div>

        {banner !== null && (
          <div
            className={`border-b px-3 py-1 font-mono text-[10.5px] ${borderClass} ${
              banner.type === 'err' ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            {banner.text}
          </div>
        )}

        <textarea
          value={subMode === 'compose' ? composeText : apiText}
          onChange={(e) =>
            subMode === 'compose'
              ? setComposeText(e.target.value)
              : setApiText(e.target.value)
          }
          spellCheck={false}
          className={`flex-1 resize-none p-3 font-mono text-[11px] leading-relaxed outline-none ${inputBg}`}
        />
      </div>

      {/* 右侧：架构漂移检测报告（Drift Lint） */}
      <div className="flex w-80 shrink-0 flex-col overflow-hidden">
        <div
          className={`flex items-center justify-between border-b px-3 py-1.5 font-mono text-[10.5px] ${borderClass}`}
        >
          <span className="font-semibold">架构漂移报告 (Drift Lint)</span>
          {driftReport !== null && (
            <span
              className={
                driftReport.driftCount > 0 ? 'text-amber-400' : 'text-emerald-400'
              }
            >
              {driftReport.driftCount} 漂移 / {driftReport.inSyncCount} 对齐
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[10.5px]">
          {driftReport === null ? (
            <div className={`p-2 leading-relaxed ${mutedText}`}>
              点击左侧「检测架构漂移」，即可将真实 Docker Compose / OpenAPI / Protobuf 资产与当前{' '}
              <code>.arch/model/</code> 进行差异比对。
            </div>
          ) : driftReport.items.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-400">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>零架构漂移！{driftReport.inSyncCount} 项拓扑与接口契约完全对齐。</span>
            </div>
          ) : (
            <div className="space-y-2">
              {driftReport.items.map((item, idx) => {
                const isWarn = item.severity === 'warning';
                return (
                  <div
                    key={`${item.kind}-${idx}`}
                    className={`rounded-lg border p-2 ${
                      isWarn
                        ? 'border-amber-500/35 bg-amber-500/10'
                        : 'border-sky-500/30 bg-sky-500/10'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <div
                        className={`flex items-center gap-1.5 font-semibold ${
                          isWarn ? 'text-amber-400' : 'text-sky-400'
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>{item.title}</span>
                      </div>
                      {item.entityId !== undefined && (
                        <button
                          type="button"
                          onClick={() => focusEntityInWorkspace(item.entityId ?? '', false)}
                          className="shrink-0 rounded bg-slate-500/20 px-1.5 py-0.5 text-[9.5px] hover:bg-sky-500/30"
                        >
                          定位
                        </button>
                      )}
                    </div>
                    <div className={`mt-1 leading-relaxed opacity-85 ${mutedText}`}>
                      {item.detail}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
