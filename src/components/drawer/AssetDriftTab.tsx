import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  Check,
  CheckCircle2,
  Container,
  Cpu,
  FileJson,
  FolderSearch,
  GitBranch,
  GitPullRequestDraft,
  Layers,
  LayoutGrid,
  Loader2,
  Radar,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  SAMPLE_DOCKER_COMPOSE,
  SAMPLE_OPENAPI_CONTRACT,
  SAMPLE_PROTOBUF_CONTRACT,
} from '../../core/engine/assetSamples';
import { SAMPLE_K8S_MANIFEST } from '../../core/engine/k8sImport';
import { SAMPLE_MERMAID_FLOWCHART } from '../../core/engine/mermaidImport';
import { SAMPLE_PRISMA_SCHEMA } from '../../core/engine/prismaImport';
import type { AssetSourceKind, CandidateConfidence } from '../../core/engine/staging';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';

type AssetSubMode = 'compose' | 'k8s' | 'prisma' | 'mermaid' | 'api';
type RightPaneTab = 'drift' | 'staging';

const CONFIDENCE_STYLE: Record<
  CandidateConfidence,
  { label: { zh: string; en: string }; badge: string }
> = {
  high: {
    label: { zh: '高置信', en: 'High' },
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  },
  medium: {
    label: { zh: '中置信', en: 'Medium' },
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  },
  low: {
    label: { zh: '待核实', en: 'Verify' },
    badge: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
  },
};

export function AssetDriftTab() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const storageMode = useWorkspaceStore((s) => s.storageMode);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const driftReport = useWorkspaceStore((s) => s.driftReport);
  const stagingDoc = useWorkspaceStore((s) => s.stagingDoc);
  const theme = useWorkspaceStore((s) => s.theme);

  const applyComposeImport = useWorkspaceStore((s) => s.applyComposeImport);
  const applyApiContractImport = useWorkspaceStore((s) => s.applyApiContractImport);
  const applyPrismaImport = useWorkspaceStore((s) => s.applyPrismaImport);
  const applyMermaidImport = useWorkspaceStore((s) => s.applyMermaidImport);
  const runArchitectureDriftCheck = useWorkspaceStore((s) => s.runArchitectureDriftCheck);
  const scanInlineAssetsToStaging = useWorkspaceStore((s) => s.scanInlineAssetsToStaging);
  const scanMountedLocalRepoToStaging = useWorkspaceStore((s) => s.scanMountedLocalRepoToStaging);
  const reviewStagingCandidates = useWorkspaceStore((s) => s.reviewStagingCandidates);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const { tr } = useI18n();

  const archViews = useMemo(
    () => Object.values(workspace.views).filter((v) => v.kind === 'architecture'),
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
  const [rightTab, setRightTab] = useState<RightPaneTab>('drift');
  const [targetViewId, setTargetViewId] = useState<string>(
    archViews.find((v) => v.id === activeViewId)?.id ?? archViews[0]?.id ?? '',
  );
  const [targetEntityId, setTargetEntityId] = useState<string>(
    apiEntities.find((e) => e.kind === 'service')?.id ?? apiEntities[0]?.id ?? '',
  );
  const [composeText, setComposeText] = useState<string>(SAMPLE_DOCKER_COMPOSE);
  const [k8sText, setK8sText] = useState<string>(SAMPLE_K8S_MANIFEST);
  const [prismaText, setPrismaText] = useState<string>(SAMPLE_PRISMA_SCHEMA);
  const [mermaidText, setMermaidText] = useState<string>(SAMPLE_MERMAID_FLOWCHART);
  const [apiText, setApiText] = useState<string>(SAMPLE_PROTOBUF_CONTRACT);
  const [scanningRepo, setScanningRepo] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string; suggestLayout?: boolean } | null>(null);

  const isDesktopNative = isTauriDesktopRuntime() && storageMode === 'native' && nativeRootDir !== null;

  useEffect(() => {
    if (archViews.length === 0) {
      if (targetViewId !== '') setTargetViewId('');
      return;
    }
    if (!archViews.some((v) => v.id === targetViewId)) {
      setTargetViewId(archViews.find((v) => v.id === activeViewId)?.id ?? archViews[0]?.id ?? '');
    }
  }, [archViews, activeViewId, targetViewId]);

  useEffect(() => {
    if (apiEntities.length === 0) {
      if (targetEntityId !== '') setTargetEntityId('');
      return;
    }
    if (!apiEntities.some((e) => e.id === targetEntityId)) {
      setTargetEntityId(
        apiEntities.find((e) => e.kind === 'service')?.id ?? apiEntities[0]?.id ?? '',
      );
    }
  }, [apiEntities, targetEntityId]);

  const pendingCandidates = useMemo(
    () => (stagingDoc?.candidates ?? []).filter((c) => c.status === 'pending'),
    [stagingDoc],
  );
  const highPendingCount = useMemo(
    () => pendingCandidates.filter((c) => c.confidence === 'high').length,
    [pendingCandidates],
  );

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const inputBg = isDark ? 'bg-[#0B0F17] text-slate-100' : 'bg-slate-50 text-slate-900';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const handleStageCandidates = async (): Promise<void> => {
    try {
      let kind: AssetSourceKind;
      let filePath: string;
      let content: string;
      if (subMode === 'compose') {
        kind = 'docker_compose';
        filePath = 'docker-compose.yml';
        content = composeText;
      } else if (subMode === 'k8s') {
        kind = 'kubernetes';
        filePath = 'deploy/k8s/manifests.yaml';
        content = k8sText;
      } else if (subMode === 'prisma') {
        kind = 'prisma_schema';
        filePath = 'prisma/schema.prisma';
        content = prismaText;
      } else if (subMode === 'mermaid') {
        setBanner({
          type: 'ok',
          text: tr(
            'Mermaid 图可直接点击右侧「导入并同步」一次性转换为架构图 / ER 图 / 时序图。',
            'Click "Import & Sync" to migrate this Mermaid diagram directly into Architecture / ER / Sequence views.',
          ),
        });
        return;
      } else {
        const isProto = /\bservice\s+[A-Za-z0-9_]+\s*\{/.test(apiText);
        kind = isProto ? 'protobuf' : 'openapi';
        filePath = isProto ? 'proto/service.proto' : 'api/openapi.yaml';
        content = apiText;
      }

      const res = await scanInlineAssetsToStaging([
        {
          filePath,
          kind,
          content,
          ...(subMode === 'api' ? { targetEntityId } : {}),
        },
      ]);
      setRightTab('staging');
      setBanner({
        type: 'ok',
        text: tr(
          `候选扫描完成（不修改正式 model/）：生成 ${res.summary.pendingCount} 条待审候选（高置信 ${res.summary.highConfidenceCount} · 中置信 ${res.summary.mediumConfidenceCount}）。`,
          `Candidate scan complete (model/ untouched): ${res.summary.pendingCount} pending (${res.summary.highConfidenceCount} high · ${res.summary.mediumConfidenceCount} medium).`,
        ),
      });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRunDrift = (): void => {
    try {
      if (subMode === 'k8s') {
        void handleStageCandidates();
        return;
      }
      const report = runArchitectureDriftCheck(
        subMode === 'compose'
          ? { composeYaml: composeText }
          : { apiContract: { entityId: targetEntityId, content: apiText } },
      );
      setRightTab('drift');
      setBanner({
        type: 'ok',
        text:
          report.driftCount === 0
            ? tr(
                `漂移检测完成：0 项漂移，${report.inSyncCount} 项与真实工程资产完全对齐。`,
                `Drift check complete: 0 drifts, ${report.inSyncCount} items fully in sync.`,
              )
            : tr(
                `漂移检测完成：发现 ${report.driftCount} 项架构漂移（${report.inSyncCount} 项已对齐）。`,
                `Drift check complete: ${report.driftCount} drifts detected (${report.inSyncCount} in sync).`,
              ),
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
      if (subMode === 'k8s') {
        await handleStageCandidates();
        return;
      }
      if (subMode === 'prisma') {
        const res = await applyPrismaImport(prismaText);
        setBanner({
          type: 'ok',
          text: tr(
            `Prisma 导入完成：新增 ${res.createdTables.length} 张表，更新 ${res.updatedTables.length} 张表，新增 ${res.addedRelations.length} 条外键。`,
            `Prisma import done: created ${res.createdTables.length} tables, updated ${res.updatedTables.length}, added ${res.addedRelations.length} foreign keys.`,
          ),
        });
        return;
      }
      if (subMode === 'mermaid') {
        const res = await applyMermaidImport(mermaidText, { targetViewId });
        setBanner({
          type: 'ok',
          text: tr(
            `Mermaid (${res.diagramKind}) 迁移完成：新增 ${res.createdEntities.length} 个实体，${res.createdRelations.length} 条关联。`,
            `Mermaid (${res.diagramKind}) migrated: ${res.createdEntities.length} entities, ${res.createdRelations.length} relations.`,
          ),
          suggestLayout: res.diagramKind === 'flowchart',
        });
        return;
      }
      if (subMode === 'compose') {
        const res = await applyComposeImport(targetViewId, composeText);
        runArchitectureDriftCheck({ composeYaml: composeText });
        setBanner({
          type: 'ok',
          text: tr(
            `Compose 增量导入完成：新增 ${res.addedEntities.length} 个组件（${res.addedEntities.join(', ') || '无'}），更新 ${res.updatedEntities.length} 个组件，新增 ${res.addedRelations} 条依赖关系。`,
            `Compose import done: added ${res.addedEntities.length} entities (${res.addedEntities.join(', ') || 'none'}), updated ${res.updatedEntities.length}, added ${res.addedRelations} relations.`,
          ),
        });
      } else {
        const res = await applyApiContractImport(targetEntityId, apiText);
        runArchitectureDriftCheck({
          apiContract: { entityId: targetEntityId, content: apiText },
        });
        setBanner({
          type: 'ok',
          text: tr(
            `${res.format.toUpperCase()} 契约导入完成：新增 ${res.addedMembers.length} 个接口（${res.addedMembers.join(', ') || '无'}），更新 ${res.updatedMembers.length} 个接口。`,
            `${res.format.toUpperCase()} contract import done: added ${res.addedMembers.length} endpoints (${res.addedMembers.join(', ') || 'none'}), updated ${res.updatedMembers.length}.`,
          ),
        });
      }
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleReviewOne = async (candidateId: string, decision: 'accept' | 'reject'): Promise<void> => {
    const res = await reviewStagingCandidates([{ candidateId, decision }], targetViewId);
    if (res !== null) {
      setBanner({
        type: 'ok',
        text:
          decision === 'accept'
            ? tr(
                `已采纳候选 ${candidateId} 并写入正式模型。`,
                `Accepted candidate ${candidateId} into the semantic model.`,
              )
            : tr(
                `已忽略候选 ${candidateId}（后续重复扫描不会再次提示）。`,
                `Dismissed candidate ${candidateId} (suppressed in future scans).`,
              ),
      });
    }
  };

  const handleAcceptAllHigh = async (): Promise<void> => {
    const highList = pendingCandidates
      .filter((c) => c.confidence === 'high')
      .map((c) => ({ candidateId: c.id, decision: 'accept' as const }));
    if (highList.length === 0) return;
    const res = await reviewStagingCandidates(highList, targetViewId);
    if (res !== null) {
      setBanner({
        type: 'ok',
        text: tr(
          `已批量采纳 ${res.acceptedCount} 条高置信候选到正式模型（实体 ${res.appliedEntityIds.length}，关系 ${res.appliedRelationIds.length}）。`,
          `Accepted ${res.acceptedCount} high-confidence candidates (${res.appliedEntityIds.length} entities, ${res.appliedRelationIds.length} relations).`,
        ),
        suggestLayout: res.appliedEntityIds.length > 0,
      });
    }
  };

  const handleScanMountedRepo = async (): Promise<void> => {
    setScanningRepo(true);
    setBanner(null);
    try {
      const res = await scanMountedLocalRepoToStaging();
      setRightTab('staging');
      const kindSummary = Object.entries(res.scannedByKind)
        .map(([k, count]) => `${k}:${count}`)
        .join(' · ');
      setBanner({
        type: 'ok',
        text:
          res.scannedAssetCount === 0
            ? tr(
                '整仓扫描完成：未在当前仓库发现 K8s / Compose / OpenAPI / Proto / SQL 工程资产（可在 .arch/sources.yaml 自定义路径）。',
                'Repo scan complete: no K8s / Compose / OpenAPI / Proto / SQL assets found (configure custom paths in .arch/sources.yaml).',
              )
            : tr(
                `整仓扫描完成（命中 ${res.scannedAssetCount} 份资产${kindSummary !== '' ? ` · ${kindSummary}` : ''}）：产出 ${res.summary.pendingCount} 条待审候选（高置信 ${res.summary.highConfidenceCount} · 中置信 ${res.summary.mediumConfidenceCount}）。`,
                `Repo scan complete (${res.scannedAssetCount} assets${kindSummary !== '' ? ` · ${kindSummary}` : ''}): ${res.summary.pendingCount} pending candidates (${res.summary.highConfidenceCount} high · ${res.summary.mediumConfidenceCount} medium).`,
              ),
      });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setScanningRepo(false);
    }
  };

  const editorValue =
    subMode === 'compose'
      ? composeText
      : subMode === 'k8s'
        ? k8sText
        : subMode === 'prisma'
          ? prismaText
          : subMode === 'mermaid'
            ? mermaidText
            : apiText;
  const setEditorValue = (next: string): void => {
    if (subMode === 'compose') setComposeText(next);
    else if (subMode === 'k8s') setK8sText(next);
    else if (subMode === 'prisma') setPrismaText(next);
    else if (subMode === 'mermaid') setMermaidText(next);
    else setApiText(next);
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* 左侧：一键整仓扫描横条 + 工程资产编辑器 + 导入/检测/候选扫描操作 */}
      <div className={`flex min-w-0 flex-1 flex-col overflow-hidden border-r ${borderClass}`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${borderClass} ${
            isDark ? 'bg-violet-500/[0.06]' : 'bg-violet-50/70'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <FolderSearch className="h-3.5 w-3.5 shrink-0 text-violet-400" />
            <span className="shrink-0 font-semibold">{tr('本地仓库一键扫描', 'One-Click Repo Scan')}</span>
            <span className={`truncate font-mono text-[10px] ${mutedText}`} title={nativeRootDir ?? ''}>
              {isDesktopNative
                ? nativeRootDir
                : tr(
                    '当前为沙盒/浏览器模式（打开本地仓库后可直扫 K8s/Compose/Prisma/OpenAPI/Proto/SQL/包清单）',
                    'Sandbox / Browser mode (open a local repo to scan K8s/Compose/Prisma/OpenAPI/Proto/SQL/Manifests)',
                  )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {banner?.suggestLayout === true && (
              <button
                type="button"
                onClick={() => {
                  autoLayoutActiveView('auto');
                  setBanner({
                    type: 'ok',
                    text: tr('已对当前视图执行智能自动排版。', 'Auto-layout applied to current view.'),
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25"
              >
                <LayoutGrid className="h-3 w-3" />
                <span>{tr('自动排版', 'Auto Layout')}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="scan-local-repo-btn"
              disabled={!isDesktopNative || scanningRepo}
              onClick={() => void handleScanMountedRepo()}
              className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-500 px-2.5 py-1 text-[10.5px] font-semibold text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
              title={tr(
                '自动遍历当前本地仓库中的 K8s / Docker Compose / OpenAPI / Protobuf / SQL 资产并写入待审 Staging 候选层',
                'Scan local repo for K8s / Docker Compose / OpenAPI / Protobuf / SQL assets into Staging candidates',
              )}
            >
              {scanningRepo ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Radar className="h-3 w-3" />
              )}
              <span>{scanningRepo ? tr('扫描中…', 'Scanning…') : tr('一键扫描当前仓库', 'Scan Local Repo')}</span>
            </button>
          </div>
        </div>
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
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
              <span>Compose</span>
            </button>
            <button
              type="button"
              onClick={() => setSubMode('k8s')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] transition ${
                subMode === 'k8s'
                  ? 'bg-sky-500/20 text-sky-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <Boxes className="h-3 w-3" />
              <span>Kubernetes</span>
            </button>
            <button
              type="button"
              onClick={() => setSubMode('prisma')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] transition ${
                subMode === 'prisma'
                  ? 'bg-sky-500/20 text-sky-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <Layers className="h-3 w-3" />
              <span>Prisma</span>
            </button>
            <button
              type="button"
              onClick={() => setSubMode('mermaid')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] transition ${
                subMode === 'mermaid'
                  ? 'bg-sky-500/20 text-sky-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <GitBranch className="h-3 w-3" />
              <span>Mermaid</span>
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
              <span>OpenAPI / Proto</span>
            </button>

            {subMode !== 'api' ? (
              <select
                value={targetViewId}
                onChange={(e) => setTargetViewId(e.target.value)}
                className={`ml-1 max-w-[160px] truncate rounded border px-1.5 py-0.5 text-[10.5px] outline-none ${borderClass} ${inputBg}`}
                title={tr('新发现的组件自动排布到的目标视图', 'Target view for newly discovered components')}
              >
                {archViews.map((v) => (
                  <option key={v.id} value={v.id}>
                    {tr(`视图: ${v.name}`, `View: ${v.name}`)}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={targetEntityId}
                onChange={(e) => setTargetEntityId(e.target.value)}
                className={`ml-1 max-w-[160px] truncate rounded border px-1.5 py-0.5 text-[10.5px] outline-none ${borderClass} ${inputBg}`}
                title={tr('将接口清单同步到的目标实体', 'Target entity to sync API endpoints into')}
              >
                {apiEntities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {tr(`目标: ${ent.name} (${ent.id})`, `Target: ${ent.name} (${ent.id})`)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {subMode === 'compose' ? (
              <button
                type="button"
                onClick={() => setComposeText(SAMPLE_DOCKER_COMPOSE)}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                <span>{tr('示例 Compose', 'Sample Compose')}</span>
              </button>
            ) : subMode === 'k8s' ? (
              <button
                type="button"
                onClick={() => setK8sText(SAMPLE_K8S_MANIFEST)}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                <span>{tr('示例 K8s', 'Sample K8s')}</span>
              </button>
            ) : subMode === 'prisma' ? (
              <button
                type="button"
                onClick={() => setPrismaText(SAMPLE_PRISMA_SCHEMA)}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                <span>{tr('示例 Prisma', 'Sample Prisma')}</span>
              </button>
            ) : subMode === 'mermaid' ? (
              <button
                type="button"
                onClick={() => setMermaidText(SAMPLE_MERMAID_FLOWCHART)}
                className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                <span>{tr('示例 Mermaid', 'Sample Mermaid')}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const fallbackService =
                      apiEntities.find((e) => e.id === 'svc_order')?.id ??
                      apiEntities.find((e) => e.kind === 'service')?.id ??
                      apiEntities[0]?.id ??
                      '';
                    if (fallbackService !== '') setTargetEntityId(fallbackService);
                    setApiText(SAMPLE_PROTOBUF_CONTRACT);
                  }}
                  className={`rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
                >
                  {tr('示例 .proto', 'Sample .proto')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fallbackGateway =
                      apiEntities.find((e) => e.id === 'gw_api')?.id ??
                      apiEntities.find((e) => e.kind === 'gateway')?.id ??
                      apiEntities[0]?.id ??
                      '';
                    if (fallbackGateway !== '') setTargetEntityId(fallbackGateway);
                    setApiText(SAMPLE_OPENAPI_CONTRACT);
                  }}
                  className={`rounded border px-2 py-0.5 text-[10px] ${borderClass} hover:bg-slate-500/15`}
                >
                  {tr('示例 OpenAPI', 'Sample OpenAPI')}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void handleStageCandidates()}
              className="flex items-center gap-1 rounded border border-violet-500/50 bg-violet-500/15 px-2 py-0.5 text-[10.5px] font-medium text-violet-300 hover:bg-violet-500/25"
              title={tr(
                '解析为带置信度的待确认候选层（不直接改动正式 model/*.yaml）',
                'Parse into reviewable staging candidates with confidence (does not edit model/*.yaml)',
              )}
            >
              <GitPullRequestDraft className="h-3 w-3" />
              <span>{tr('生成候选', 'Stage Candidates')}</span>
            </button>

            {subMode !== 'k8s' && subMode !== 'prisma' && subMode !== 'mermaid' && (
              <button
                type="button"
                onClick={handleRunDrift}
                className="flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-400 hover:bg-amber-500/25"
              >
                <Radar className="h-3 w-3" />
                <span>{tr('检测漂移', 'Check Drift')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={openMcpConfig}
              className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] ${borderClass} text-sky-400 hover:bg-sky-500/15`}
              title={tr(
                '查看并复制本地 MCP Server 配置（Claude Code / Cursor / Antigravity）',
                'View & copy local MCP Server config (Claude Code / Cursor / Antigravity)',
              )}
            >
              <Cpu className="h-3 w-3" />
              <span>MCP</span>
            </button>

            {subMode !== 'k8s' && subMode !== 'prisma' && subMode !== 'mermaid' && (
              <button
                type="button"
                onClick={() => void handleImport()}
                className="flex items-center gap-1 rounded bg-sky-500 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Zap className="h-3 w-3" />
                <span>{tr('直接导入', 'Import Now')}</span>
              </button>
            )}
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
          value={editorValue}
          onChange={(e) => setEditorValue(e.target.value)}
          spellCheck={false}
          className={`flex-1 resize-none p-3 font-mono text-[11px] leading-relaxed outline-none ${inputBg}`}
        />
      </div>

      {/* 右侧：架构漂移报告 / Staging 待确认候选审核 */}
      <div className="flex w-96 shrink-0 flex-col overflow-hidden">
        <div
          className={`flex items-center justify-between gap-2 border-b px-2.5 py-1.5 font-mono text-[10.5px] ${borderClass}`}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRightTab('staging')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                rightTab === 'staging'
                  ? 'bg-violet-500/20 font-semibold text-violet-300'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <span>{tr('待审候选', 'Staging')}</span>
              <span className="rounded bg-violet-500/20 px-1 text-[9.5px] tabular-nums">
                {pendingCandidates.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab('drift')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                rightTab === 'drift'
                  ? 'bg-amber-500/20 font-semibold text-amber-300'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <span>{tr('漂移报告', 'Drift Report')}</span>
              {driftReport !== null && (
                <span className="rounded bg-amber-500/20 px-1 text-[9.5px] tabular-nums">
                  {driftReport.driftCount}
                </span>
              )}
            </button>
          </div>

          {rightTab === 'staging' && highPendingCount > 0 && (
            <button
              type="button"
              onClick={() => void handleAcceptAllHigh()}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
              title={tr('一键采纳全部高置信度候选并写入正式模型', 'Accept all high-confidence candidates into the model')}
            >
              {tr(`采纳高置信 (${highPendingCount})`, `Accept High (${highPendingCount})`)}
            </button>
          )}
        </div>

        <div className="scroll-stable flex-1 overflow-y-auto py-2.5 pl-2.5 pr-0.5 font-mono text-[10.5px]">
          {rightTab === 'staging' ? (
            pendingCandidates.length === 0 ? (
              <div className={`p-2 leading-relaxed ${mutedText}`}>
                {tr(
                  '当前没有待审候选。可点击左侧「生成候选」解析 K8s / Compose / OpenAPI / Proto，或在终端运行 ',
                  'No pending candidates. Click "Stage Candidates" on the left to parse K8s / Compose / OpenAPI / Proto, or run ',
                )}
                <code className="text-sky-400">arch scan</code>
                {tr(' 整仓扫描并自动写入 ', ' in your terminal to scan the repo into ')}
                <code>.arch/staging/candidates.yaml</code>
                {tr('。', '.')}
              </div>
            ) : (
              <div className="space-y-2">
                {pendingCandidates.map((cand) => {
                  const conf = CONFIDENCE_STYLE[cand.confidence];
                  return (
                    <div
                      key={cand.id}
                      className={`rounded-lg border p-2 ${borderClass} ${
                        isDark ? 'bg-white/[0.025]' : 'bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-1 py-0.5 text-[9px] font-semibold ${conf.badge}`}
                            >
                              {tr(conf.label.zh, conf.label.en)}
                            </span>
                            <span className="font-semibold">{cand.title}</span>
                          </div>
                          <div className={`mt-1 text-[10px] leading-snug ${mutedText}`}>
                            {cand.summary}
                          </div>
                          <div className="mt-1 truncate text-[9.5px] text-sky-400/80">
                            {cand.evidence.filePath} · {cand.evidence.rule}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleReviewOne(cand.id, 'accept')}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 p-1 text-emerald-400 hover:bg-emerald-500/25"
                            title={tr('采纳并写入正式模型', 'Accept into semantic model')}
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReviewOne(cand.id, 'reject')}
                            className="rounded border border-rose-500/35 bg-rose-500/10 p-1 text-rose-400 hover:bg-rose-500/20"
                            title={tr('忽略此候选', 'Dismiss candidate')}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : driftReport === null ? (
            <div className={`p-2 leading-relaxed ${mutedText}`}>
              {tr('点击左侧「检测漂移」比对当前资产，或在终端运行 ', 'Click "Check Drift" on the left to compare assets, or run ')}
              <code className="text-sky-400">arch drift --to-staging</code>
              {tr(' 基于 ', ' using ')}
              <code>.arch/sources.yaml</code>
              {tr(' 执行全仓持续漂移检测。', ' for continuous repo-wide drift detection.')}
            </div>
          ) : driftReport.items.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-400">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {tr(
                  `零架构漂移！${driftReport.inSyncCount} 项拓扑与接口契约完全对齐。`,
                  `Zero architecture drift! All ${driftReport.inSyncCount} topology & contract items are in sync.`,
                )}
              </span>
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
                          {tr('定位', 'Locate')}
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
