#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { computeAutoLayout, type LayoutDirection } from '../core/engine/autoLayout';
import { lintWorkspaceCanvas } from '../core/engine/canvasLint';
import { applyEnvironmentOverlayToWorkspace } from '../core/engine/overlays';
import {
  computeSemanticDiff,
  formatSemanticDiffMarkdown,
  formatSemanticDiffText,
} from '../core/engine/semanticDiff';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeStagingDocument,
  type CandidateDecisionInput,
} from '../core/engine/staging';
import { generateStandaloneSvg, type ExportTheme } from '../core/engine/svgExporter';
import { validateWorkspace } from '../core/engine/validator';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  parseJsonRpcLine,
} from '../core/mcp/protocol';
import type { LodLevel, WorkspaceState } from '../core/schema/types';
import {
  NodeMcpWorkspaceHost,
  discoverArchWorkspaces,
  resolveArchWorkspace,
} from '../mcp/nodeHost';
import { loadArchFilesFromDir, loadArchFilesFromGitRef } from './gitLoader';
import { rasterizeSvgToPng } from './svgRasterizer';

const CLI_VERSION = '0.10.0';

interface ParsedFlags {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedFlags {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (
          next !== undefined &&
          !next.startsWith('-') &&
          ![
            'strict',
            'json',
            'readonly',
            'read-only',
            'help',
            'version',
            'dry-run',
            'apply-high',
            'fail-on-drift',
            'to-staging',
            'force',
            'canvas-lint',
            'populate',
            'keep-pinned',
            'keep-waypoints',
          ].includes(key)
        ) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      const shortKey = token.slice(1);
      const next = argv[i + 1];
      if (shortKey === 'h') {
        flags['help'] = true;
      } else if (shortKey === 'v') {
        flags['version'] = true;
      } else if (next !== undefined && !next.startsWith('-')) {
        flags[shortKey] = next;
        i += 1;
      } else {
        flags[shortKey] = true;
      }
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = flags[name];
    if (typeof val === 'string' && val.trim() !== '') {
      return val;
    }
  }
  return undefined;
}

function getBoolFlag(flags: Record<string, string | boolean>, ...names: string[]): boolean {
  return names.some((name) => flags[name] === true);
}

function printHelp(): void {
  process.stdout.write(
    [
      `Arch Workbench CLI (arch) v${CLI_VERSION}`,
      '',
      'Usage:',
      '  arch <command> [dir] [options]',
      '',
      'Commands:',
      '  init       [dir]    初始化标准 .arch/ 最小合法骨架（零 Error / 零 Warning，可直接 arch scan）',
      '  workspaces [dir]    扫描并列出目录下所有 .arch/ 架构工作区（支持多项目大仓）',
      '  validate   [dir]    校验 .arch/ 契约、语义一致性及可选画布可读性（CI 门禁）',
      '  layout     [dir]    纯 TS 确定性自动分层排版（按真实卡片宽高避障，仅更新 views/*.view.yaml）',
      '  summary    [dir]    输出工作区拓扑、视图、链路与健康摘要',
      '  diff     [dir]      计算架构语义级 Diff（默认对比 Git HEAD，支持 Markdown 贴 PR）',
      '  export   [dir]      Headless 确定性导出视图为 SVG 或 PNG',
      '  scan     [dir]      整仓扫描 K8s/Compose/OpenAPI/Proto/DDL 并产出待审候选层',
      '  drift    [dir]      持续漂移检测（对比代码仓库资产与正式 .arch/model/）',
      '  review   [dir]      采纳或忽略 .arch/staging/candidates.yaml 中的候选变更',
      '  mcp      [dir]      启动本地 stdio MCP Server（统一 AI 助手接入入口）',
      '',
      'Common Options:',
      '  -w, --workspace <dir>   指定包含 .arch/ 的仓库目录或 .arch/ 目录本身（默认当前目录）',
      '  --json                  以机器可读 JSON 格式输出结果',
      '  -h, --help              显示帮助信息',
      '  -v, --version           显示版本号',
      '',
      'Command Options:',
      '  init:      --name <name>                 工作区显示名称（默认取目录名）',
      '             --id <id>                     工作区标识符（snake_case，默认自动推导）',
      '             --force                       覆盖已有 .arch/ 目录中的基础骨架文件',
      '  validate:  --strict                      将 Soft Warning (W_*) 也视为失败（退出码 1）',
      '             --canvas-lint                 附加渲染前画布可读性检查（节点重叠/边穿卡/标签遮挡/离群）',
      '  layout:    --view <viewId|all>           排版指定视图或全部视图（默认 all）',
      '             --direction <LR|TB>           主流向（默认 LR）',
      '             --lod <macro|standard|detail> 卡片尺寸基准粒度（默认 architecture=standard / er=detail）',
      '             --populate                    将 model 中尚未入图的合适实体补入视图后一起排版',
      '             --keep-pinned                 保留 pinned: true 节点坐标不移动',
      '             --keep-waypoints              保留既有手工 waypoints（默认清理失效拐点以便 A* 重算）',
      '             --dry-run                     仅预览重排结果与可读性改善，不写盘',
      '  diff:      --base <git-ref>              Git 基准引用（默认 HEAD）',
      '             --base-dir <dir>              直接对比另一本地 .arch/ 目录（无需 Git）',
      '             --format <text|markdown|json> 输出格式（默认 text）',
      '  export:    --view <viewId|all>           导出指定视图或全部视图（默认 all）',
      '             --format <svg|png>            导出格式（默认 svg）',
      '             --theme <dark|light>          画布主题（默认 dark）',
      '             --env <overlayId>             可选：叠加指定环境/部署视角（model/overlays/<env>.yaml）',
      '             --lod <macro|standard|detail> 节点详情粒度（默认 standard）',
      '             --scale <number>              PNG 缩放倍率（默认 2）',
      '             -o, --out <path>              输出目录或单视图输出文件路径',
      '  scan:      --dry-run                     仅打印扫描结果，不写入 .arch/staging/candidates.yaml',
      '             --apply-high                  自动采纳高置信候选到正式 model/（经 Hard Error 校验）',
      '  drift:     --fail-on-drift               发现任意漂移时返回退出码 1（CI 守门）',
      '             --to-staging                  同步将漂移项写入 .arch/staging/candidates.yaml',
      '  review:    --accept <id|all|high>        采纳指定候选 ID、全部（all）或高置信（high）',
      '             --reject <id>                 忽略指定候选 ID',
      '  mcp:       --readonly                    严格只读模式（仅暴露查询与漂移检测工具）',
      '',
    ].join('\n'),
  );
}

function resolveTargetDir(parsed: ParsedFlags): string {
  return (
    getStringFlag(parsed.flags, 'workspace', 'w') ??
    parsed.positionals[0] ??
    process.env['ARCH_WORKBENCH_WORKSPACE'] ??
    process.cwd()
  );
}

async function loadValidatedWorkspace(targetDir: string) {
  const host = new NodeMcpWorkspaceHost(targetDir);
  const loaded = await host.loadWorkspaceFiles();
  const parsed = deserializeWorkspaceWithDiagnostics(loaded.files);
  const report = validateWorkspace(parsed.workspace, {
    rawEntityFileSource: parsed.rawEntityFileSource,
    extraDiagnostics: parsed.diagnostics,
  });
  return {
    host,
    workspace: parsed.workspace,
    report,
    fileCount: Object.keys(loaded.files).length,
  };
}

async function cmdValidate(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const strict = getBoolFlag(parsed.flags, 'strict');
  const canvasLint = getBoolFlag(parsed.flags, 'canvas-lint');
  const asJson = getBoolFlag(parsed.flags, 'json');

  const { host, workspace, report } = await loadValidatedWorkspace(targetDir);
  const canvasResult = canvasLint ? lintWorkspaceCanvas(workspace) : null;
  const allWarnings = canvasResult !== null ? [...report.warnings, ...canvasResult.warnings] : report.warnings;
  const failed = report.errors.length > 0 || (strict && allWarnings.length > 0);

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: !failed,
          strict,
          canvasLint,
          workspaceName: workspace.config.name,
          archDir: host.getArchDir(),
          errorCount: report.errors.length,
          warningCount: allWarnings.length,
          errors: report.errors,
          warnings: allWarnings,
          ...(canvasResult !== null ? { canvasViews: canvasResult.views } : {}),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const status = failed ? 'FAIL' : 'PASS';
    process.stdout.write(
      `[${status}] ${workspace.config.name} (${host.getArchDir()})\n` +
        `  Errors: ${report.errors.length} | Warnings: ${allWarnings.length}${strict ? ' (strict mode)' : ''}${canvasLint ? ' (+canvas-lint)' : ''}\n`,
    );
    for (const err of report.errors) {
      process.stdout.write(`  [ERROR ${err.code}] ${err.message} (${err.filePath ?? '-'})\n`);
    }
    for (const warn of allWarnings) {
      process.stdout.write(`  [WARN  ${warn.code}] ${warn.message} (${warn.filePath ?? '-'})\n`);
    }
  }

  return failed ? 1 : 0;
}

async function cmdWorkspaces(parsed: ParsedFlags): Promise<number> {
  const searchDir = path.resolve(
    getStringFlag(parsed.flags, 'workspace', 'w') ?? parsed.positionals[0] ?? process.cwd(),
  );
  const asJson = getBoolFlag(parsed.flags, 'json');
  const discovered = discoverArchWorkspaces(searchDir, 4);

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({ searchDir, count: discovered.length, workspaces: discovered }, null, 2)}\n`,
    );
    return 0;
  }

  process.stdout.write(`=== Discovered .arch/ Workspaces under ${searchDir} (${discovered.length}) ===\n`);
  if (discovered.length === 0) {
    process.stdout.write('  (未发现任何 .arch/ 工作区；可运行 `arch init <dir>` 创建)\n');
    return 0;
  }
  for (const ws of discovered) {
    process.stdout.write(`  - ${ws.relativePath} | ${ws.name}\n    ${ws.archDir}\n`);
  }
  return 0;
}

async function cmdLayout(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const viewSelector = getStringFlag(parsed.flags, 'view') ?? 'all';
  const dirRaw = (getStringFlag(parsed.flags, 'direction') ?? 'LR').toUpperCase();
  const lodRaw = getStringFlag(parsed.flags, 'lod');
  const populateMissing = getBoolFlag(parsed.flags, 'populate');
  const keepPinned = getBoolFlag(parsed.flags, 'keep-pinned');
  const resetWaypoints = !getBoolFlag(parsed.flags, 'keep-waypoints');
  const dryRun = getBoolFlag(parsed.flags, 'dry-run');
  const asJson = getBoolFlag(parsed.flags, 'json');

  if (dirRaw !== 'LR' && dirRaw !== 'TB') {
    throw new Error(`不支持的排版方向 "${dirRaw}"，仅支持 LR 或 TB`);
  }
  if (lodRaw !== undefined && lodRaw !== 'macro' && lodRaw !== 'standard' && lodRaw !== 'detail') {
    throw new Error(`不支持的 LOD "${lodRaw}"，仅支持 macro / standard / detail`);
  }

  const direction: LayoutDirection = dirRaw;
  const { host, workspace } = await loadValidatedWorkspace(targetDir);
  const viewIds =
    viewSelector === 'all'
      ? Object.keys(workspace.views).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      : [viewSelector];

  for (const vid of viewIds) {
    if (workspace.views[vid] === undefined) {
      throw new Error(
        `未找到视图 "${vid}"，可选视图：${Object.keys(workspace.views).sort().join(', ')}`,
      );
    }
  }

  const nextWorkspace = structuredClone(workspace);
  const results: Array<{
    viewId: string;
    movedCount: number;
    addedCount: number;
    layerCount: number;
    beforeOverlaps: number;
    afterOverlaps: number;
    beforePenetrations: number;
    afterPenetrations: number;
    beforeWarnings: number;
    afterWarnings: number;
  }> = [];

  for (const vid of viewIds) {
    const view = nextWorkspace.views[vid];
    if (view === undefined) continue;
    const effectiveLod: LodLevel =
      lodRaw === 'macro' || lodRaw === 'standard' || lodRaw === 'detail'
        ? lodRaw
        : view.kind === 'er'
          ? 'detail'
          : 'standard';

    const beforeLint = lintWorkspaceCanvas(nextWorkspace, { viewId: vid, lod: effectiveLod });
    const laidOut = computeAutoLayout(nextWorkspace.model, view, {
      direction,
      lod: effectiveLod,
      gridSize: nextWorkspace.config.preferences.gridSize,
      populateMissing,
      keepPinned,
      resetWaypoints,
    });
    nextWorkspace.views[vid] = laidOut.view;
    const afterLint = lintWorkspaceCanvas(nextWorkspace, { viewId: vid, lod: effectiveLod });

    results.push({
      viewId: vid,
      movedCount: laidOut.movedCount,
      addedCount: laidOut.addedCount,
      layerCount: laidOut.layerCount,
      beforeOverlaps: beforeLint.views[0]?.overlapCount ?? 0,
      afterOverlaps: afterLint.views[0]?.overlapCount ?? 0,
      beforePenetrations: beforeLint.views[0]?.cardPenetrationCount ?? 0,
      afterPenetrations: afterLint.views[0]?.cardPenetrationCount ?? 0,
      beforeWarnings: beforeLint.totalWarnings,
      afterWarnings: afterLint.totalWarnings,
    });
  }

  // 严格 Model/View 物理隔离：arch layout 仅写入 views/*.view.yaml，绝不碰 model/*.yaml
  const prevFiles = serializeWorkspace(workspace);
  const nextFiles = serializeWorkspace(nextWorkspace);
  const writtenFiles: string[] = [];

  for (const relPath of Object.keys(nextFiles).sort()) {
    if (!relPath.startsWith('views/')) continue;
    const nextContent = nextFiles[relPath];
    if (nextContent === undefined || nextContent === prevFiles[relPath]) continue;
    writtenFiles.push(relPath);
    if (!dryRun) {
      await host.writeWorkspaceFileAtomic(relPath, nextContent);
    }
  }

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, dryRun, direction, archDir: host.getArchDir(), views: results, writtenFiles }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(
      `[LAYOUT${dryRun ? ' DRY-RUN' : ''}] ${workspace.config.name} (${direction}) · 仅更新视图文件 (${writtenFiles.length})\n`,
    );
    for (const r of results) {
      process.stdout.write(
        `  - ${r.viewId}: ${r.layerCount} 层, 移动 ${r.movedCount} 节点` +
          `${r.addedCount > 0 ? `, 补入 ${r.addedCount} 节点` : ''}` +
          ` | 重叠 ${r.beforeOverlaps}→${r.afterOverlaps}, 穿卡 ${r.beforePenetrations}→${r.afterPenetrations}, 告警 ${r.beforeWarnings}→${r.afterWarnings}\n`,
      );
    }
  }

  return 0;
}

async function cmdSummary(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const asJson = getBoolFlag(parsed.flags, 'json');
  const { host, workspace, report, fileCount } = await loadValidatedWorkspace(targetDir);

  const entities = Object.values(workspace.model.entities);
  const kindCounts: Record<string, number> = {};
  for (const e of entities) {
    kindCounts[e.kind] = (kindCounts[e.kind] ?? 0) + 1;
  }

  const views = Object.values(workspace.views)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((v) => ({
      id: v.id,
      kind: v.kind,
      name: v.name,
      nodeCount: Object.keys(v.nodes).length,
    }));

  const payload = {
    name: workspace.config.name,
    id: workspace.config.id,
    schemaVersion: workspace.config.schemaVersion,
    archDir: host.getArchDir(),
    fileCount,
    entityCount: entities.length,
    kindCounts,
    relationCount: Object.keys(workspace.model.relations).length,
    flowCount: Object.keys(workspace.model.flows).length,
    adrCount: Object.keys(workspace.model.adrs ?? {}).length,
    overlays: Object.keys(workspace.model.overlays ?? {}).sort(),
    views,
    validation: {
      ok: report.errors.length === 0,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
    },
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      [
        `Workspace: ${payload.name} (${payload.id}, schema v${payload.schemaVersion})`,
        `Path:      ${payload.archDir} (${payload.fileCount} files)`,
        `Model:     ${payload.entityCount} entities · ${payload.relationCount} relations · ${payload.flowCount} flows`,
        `Health:    ${payload.validation.errorCount} errors · ${payload.validation.warningCount} warnings`,
        'Views:',
        ...views.map((v) => `  - ${v.id} [${v.kind}] ${v.name} (${v.nodeCount} nodes)`),
        '',
      ].join('\n'),
    );
  }

  return 0;
}

async function cmdDiff(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const baseDir = getStringFlag(parsed.flags, 'base-dir');
  const baseRef = getStringFlag(parsed.flags, 'base') ?? 'HEAD';
  const formatRaw =
    getBoolFlag(parsed.flags, 'json')
      ? 'json'
      : (getStringFlag(parsed.flags, 'format', 'f') ?? 'text').toLowerCase();

  const { host, workspace: headWorkspace } = await loadValidatedWorkspace(targetDir);

  let baseWorkspace: WorkspaceState | null = null;
  let baseLabel = baseRef;

  if (baseDir !== undefined) {
    const baseFiles = loadArchFilesFromDir(baseDir);
    baseWorkspace = deserializeWorkspaceWithDiagnostics(baseFiles).workspace;
    baseLabel = path.resolve(baseDir);
  } else {
    const baseFiles = loadArchFilesFromGitRef(host.getRepoRoot(), baseRef);
    if (baseFiles !== null) {
      baseWorkspace = deserializeWorkspaceWithDiagnostics(baseFiles).workspace;
    }
  }

  const diffReport = computeSemanticDiff(baseWorkspace, headWorkspace);

  if (formatRaw === 'json') {
    process.stdout.write(
      `${JSON.stringify({ base: baseLabel, archDir: host.getArchDir(), ...diffReport }, null, 2)}\n`,
    );
  } else if (formatRaw === 'markdown' || formatRaw === 'md') {
    process.stdout.write(formatSemanticDiffMarkdown(diffReport, baseLabel));
  } else {
    process.stdout.write(formatSemanticDiffText(diffReport, baseLabel));
  }

  return 0;
}

async function cmdExport(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const viewSelector = getStringFlag(parsed.flags, 'view') ?? 'all';
  const formatRaw = (getStringFlag(parsed.flags, 'format', 'f') ?? 'svg').toLowerCase();
  const themeRaw = (getStringFlag(parsed.flags, 'theme') ?? 'dark').toLowerCase();
  const lodRaw = (getStringFlag(parsed.flags, 'lod') ?? 'standard').toLowerCase();
  const envOverlay = getStringFlag(parsed.flags, 'env');
  const scaleRaw = Number(getStringFlag(parsed.flags, 'scale') ?? '2');
  const asJson = getBoolFlag(parsed.flags, 'json');

  if (formatRaw !== 'svg' && formatRaw !== 'png') {
    throw new Error(`不支持的导出格式 "${formatRaw}"，仅支持 svg 或 png`);
  }
  const theme: ExportTheme = themeRaw === 'light' ? 'light' : 'dark';
  const lod: LodLevel =
    lodRaw === 'macro' || lodRaw === 'detail' ? lodRaw : 'standard';
  const scale = Number.isFinite(scaleRaw) && scaleRaw > 0 && scaleRaw <= 4 ? scaleRaw : 2;

  const { host, workspace: rawWorkspace } = await loadValidatedWorkspace(targetDir);
  if (envOverlay !== undefined && rawWorkspace.model.overlays?.[envOverlay] === undefined) {
    const avail = Object.keys(rawWorkspace.model.overlays ?? {}).sort().join(', ') || '(无)';
    throw new Error(`未找到环境叠加层 "${envOverlay}"。可用环境：${avail}`);
  }
  const workspace = applyEnvironmentOverlayToWorkspace(rawWorkspace, envOverlay);
  const allViewIds = Object.keys(workspace.views).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const targetViewIds =
    viewSelector === 'all'
      ? allViewIds
      : allViewIds.includes(viewSelector)
        ? [viewSelector]
        : [];

  if (targetViewIds.length === 0) {
    throw new Error(
      `未找到视图 "${viewSelector}"。可用视图：${allViewIds.join(', ') || '(无)'}`,
    );
  }

  const outArg = getStringFlag(parsed.flags, 'out', 'o');
  const defaultOutDir = path.join(host.getRepoRoot(), 'arch-exports');
  const singleDirectFile =
    targetViewIds.length === 1 &&
    outArg !== undefined &&
    (outArg.toLowerCase().endsWith('.svg') || outArg.toLowerCase().endsWith('.png'));

  const outDir = singleDirectFile
    ? path.dirname(path.resolve(outArg))
    : path.resolve(outArg ?? defaultOutDir);

  fs.mkdirSync(outDir, { recursive: true });

  const exported: Array<{
    viewId: string;
    format: 'svg' | 'png';
    path: string;
    width: number;
    height: number;
    engine?: string;
  }> = [];

  for (const viewId of targetViewIds) {
    const doc = generateStandaloneSvg(workspace, viewId, theme, { lod });
    const outPath = singleDirectFile
      ? path.resolve(outArg)
      : path.join(outDir, `${viewId}.${formatRaw}`);

    if (formatRaw === 'svg') {
      fs.writeFileSync(outPath, doc.svg, 'utf8');
      exported.push({
        viewId,
        format: 'svg',
        path: outPath,
        width: doc.width,
        height: doc.height,
      });
    } else {
      const res = rasterizeSvgToPng({
        svg: doc.svg,
        width: doc.width,
        height: doc.height,
        outPngPath: outPath,
        scale,
      });
      exported.push({
        viewId,
        format: 'png',
        path: res.outPngPath,
        width: Math.round(doc.width * scale),
        height: Math.round(doc.height * scale),
        engine: res.engine,
      });
    }
  }

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, theme, lod, format: formatRaw, exported }, null, 2)}\n`,
    );
  } else {
    for (const item of exported) {
      const eng = item.engine !== undefined ? ` via ${item.engine}` : '';
      process.stdout.write(
        `Exported ${item.viewId} (${item.width}x${item.height}${eng}) -> ${item.path}\n`,
      );
    }
  }

  return 0;
}

async function cmdScan(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const dryRun = getBoolFlag(parsed.flags, 'dry-run');
  const applyHigh = getBoolFlag(parsed.flags, 'apply-high');
  const asJson = getBoolFlag(parsed.flags, 'json');

  const { host, workspace } = await loadValidatedWorkspace(targetDir);
  const loaded = await host.loadWorkspaceFiles();
  const assets = await collectRepoAssets(
    {
      listRepoFiles: () => host.listRepoFiles(),
      readRepoFile: (p) => host.readRepoFile(p),
    },
    loaded.files[WORKSPACE_FILE_PATHS.SOURCES],
  );
  const prevRaw = loaded.files[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
  const prevStaging = prevRaw !== undefined ? parseStagingDocument(prevRaw) : null;
  const scanRes = scanAssetsToStaging(workspace, assets, prevStaging);

  let finalStaging = scanRes.staging;
  let appliedHighCount = 0;
  const writtenFiles: string[] = [];

  if (applyHigh && !dryRun) {
    const highDecisions: CandidateDecisionInput[] = finalStaging.candidates
      .filter((c) => c.status === 'pending' && c.confidence === 'high')
      .map((c) => ({ candidateId: c.id, decision: 'accept' }));
    if (highDecisions.length > 0) {
      const applied = applyCandidateDecisions(workspace, finalStaging, highDecisions);
      const report = validateWorkspace(applied.workspace);
      if (report.errors.length > 0) {
        throw new Error(
          `高置信候选合并触发 Hard Error，已阻断写入正式模型：${report.errors[0]?.message ?? ''}`,
        );
      }
      const nextSerialized = serializeWorkspace(applied.workspace);
      const prevSerialized = serializeWorkspace(workspace);
      for (const [rel, content] of Object.entries(nextSerialized)) {
        if (rel.startsWith('views/')) continue;
        if (prevSerialized[rel] !== content) {
          await host.writeWorkspaceFileAtomic(rel, content);
          writtenFiles.push(rel);
        }
      }
      finalStaging = applied.staging;
      appliedHighCount = applied.acceptedCount;
    }
  }

  if (!dryRun) {
    await host.writeWorkspaceFileAtomic(
      WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
      serializeStagingDocument(finalStaging),
    );
    writtenFiles.push(WORKSPACE_FILE_PATHS.STAGING_CANDIDATES);
  }

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          dryRun,
          appliedHighCount,
          writtenFiles,
          summary: scanRes.summary,
          scannedFiles: finalStaging.scannedFiles,
          candidates: finalStaging.candidates,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(
      `[SCAN] Scanned ${scanRes.summary.scannedFileCount} asset file(s) -> ` +
        `${scanRes.summary.pendingCount} pending candidate(s) ` +
        `(high=${scanRes.summary.highConfidenceCount}, medium=${scanRes.summary.mediumConfidenceCount}, low=${scanRes.summary.lowConfidenceCount})\n`,
    );
    for (const c of finalStaging.candidates) {
      process.stdout.write(
        `  [${c.status.toUpperCase()} · ${c.confidence.toUpperCase()}] ${c.id}: ${c.title} (${c.evidence.filePath})\n`,
      );
    }
    if (!dryRun) {
      process.stdout.write(`  Written: ${writtenFiles.join(', ')}\n`);
    }
  }

  return 0;
}

async function cmdDrift(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const failOnDrift = getBoolFlag(parsed.flags, 'fail-on-drift');
  const toStaging = getBoolFlag(parsed.flags, 'to-staging');
  const asJson = getBoolFlag(parsed.flags, 'json');

  const { host, workspace } = await loadValidatedWorkspace(targetDir);
  const loaded = await host.loadWorkspaceFiles();
  const assets = await collectRepoAssets(
    {
      listRepoFiles: () => host.listRepoFiles(),
      readRepoFile: (p) => host.readRepoFile(p),
    },
    loaded.files[WORKSPACE_FILE_PATHS.SOURCES],
  );
  const prevRaw = loaded.files[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
  const prevStaging = prevRaw !== undefined ? parseStagingDocument(prevRaw) : null;
  const scanRes = scanAssetsToStaging(workspace, assets, prevStaging);

  if (toStaging) {
    await host.writeWorkspaceFileAtomic(
      WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
      serializeStagingDocument(scanRes.staging),
    );
  }

  const failed = failOnDrift && scanRes.driftItems.length > 0;
  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: !failed,
          driftCount: scanRes.driftItems.length,
          scannedFiles: scanRes.staging.scannedFiles,
          toStaging,
          driftItems: scanRes.driftItems,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(
      `[DRIFT] Scanned ${scanRes.staging.scannedFiles.length} asset(s) · Drift items: ${scanRes.driftItems.length}\n`,
    );
    for (const d of scanRes.driftItems) {
      process.stdout.write(`  [${d.severity.toUpperCase()} ${d.code}] ${d.title} (${d.filePath})\n`);
    }
    if (toStaging) {
      process.stdout.write(`  Staged candidates -> ${WORKSPACE_FILE_PATHS.STAGING_CANDIDATES}\n`);
    }
  }

  return failed ? 1 : 0;
}

async function cmdReview(parsed: ParsedFlags): Promise<number> {
  const targetDir = resolveTargetDir(parsed);
  const acceptArg = getStringFlag(parsed.flags, 'accept');
  const rejectArg = getStringFlag(parsed.flags, 'reject');
  const asJson = getBoolFlag(parsed.flags, 'json');

  const { host, workspace } = await loadValidatedWorkspace(targetDir);
  const loaded = await host.loadWorkspaceFiles();
  const rawStaging = loaded.files[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
  const staging = rawStaging !== undefined ? parseStagingDocument(rawStaging) : null;
  if (staging === null) {
    throw new Error('未找到候选文件 .arch/staging/candidates.yaml，请先运行 `arch scan`。');
  }

  const decisions: CandidateDecisionInput[] = [];
  if (acceptArg === 'all') {
    for (const c of staging.candidates) {
      if (c.status === 'pending') decisions.push({ candidateId: c.id, decision: 'accept' });
    }
  } else if (acceptArg === 'high') {
    for (const c of staging.candidates) {
      if (c.status === 'pending' && c.confidence === 'high') {
        decisions.push({ candidateId: c.id, decision: 'accept' });
      }
    }
  } else if (acceptArg !== undefined) {
    for (const id of acceptArg.split(',').map((s) => s.trim()).filter((s) => s !== '')) {
      decisions.push({ candidateId: id, decision: 'accept' });
    }
  }
  if (rejectArg !== undefined) {
    for (const id of rejectArg.split(',').map((s) => s.trim()).filter((s) => s !== '')) {
      decisions.push({ candidateId: id, decision: 'reject' });
    }
  }

  if (decisions.length === 0) {
    throw new Error('请通过 --accept <id|all|high> 或 --reject <id> 指定审核动作。');
  }

  const applied = applyCandidateDecisions(workspace, staging, decisions);
  const report = validateWorkspace(applied.workspace);
  if (report.errors.length > 0) {
    throw new Error(`审核合入被 Hard Error 阻断：${report.errors[0]?.message ?? ''}`);
  }

  const prevSerialized = serializeWorkspace(workspace);
  const nextSerialized = serializeWorkspace(applied.workspace);
  const writtenFiles: string[] = [];
  for (const [rel, content] of Object.entries(nextSerialized)) {
    if (prevSerialized[rel] !== content) {
      await host.writeWorkspaceFileAtomic(rel, content);
      writtenFiles.push(rel);
    }
  }
  await host.writeWorkspaceFileAtomic(
    WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
    serializeStagingDocument(applied.staging),
  );
  writtenFiles.push(WORKSPACE_FILE_PATHS.STAGING_CANDIDATES);

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          acceptedCount: applied.acceptedCount,
          rejectedCount: applied.rejectedCount,
          appliedEntityIds: applied.appliedEntityIds,
          appliedRelationIds: applied.appliedRelationIds,
          writtenFiles,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(
      `[REVIEW] Accepted: ${applied.acceptedCount} | Rejected: ${applied.rejectedCount} | Written: ${writtenFiles.join(', ')}\n`,
    );
  }

  return 0;
}

function cmdMcp(parsed: ParsedFlags): void {
  const targetDir = resolveTargetDir(parsed);
  const readOnly = getBoolFlag(parsed.flags, 'readonly', 'read-only');

  const resolved = resolveArchWorkspace(targetDir);
  const host = new NodeMcpWorkspaceHost(resolved.archDir);
  const server = new ArchMcpServer(host, { readOnly });

  process.stderr.write(
    `[${MCP_SERVER_NAME}] Ready (v${MCP_SERVER_VERSION}) · workspace=${host.getArchDir()} · mode=${readOnly ? 'readonly' : 'read-write'}\n`,
  );

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue: Promise<void> = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === '') return;

    queue = queue.then(async () => {
      const reqParsed = parseJsonRpcLine(trimmed);
      if (reqParsed.errorResponse !== undefined) {
        process.stdout.write(`${JSON.stringify(reqParsed.errorResponse)}\n`);
        return;
      }
      if (reqParsed.request === undefined) return;
      const response = await server.handleRequest(reqParsed.request);
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    });
  });

  rl.on('close', () => {
    void queue.then(() => {
      process.exit(0);
    });
  });
}

async function cmdInit(parsed: ParsedFlags): Promise<number> {
  const targetDir = path.resolve(
    getStringFlag(parsed.flags, 'workspace', 'w') ?? parsed.positionals[0] ?? process.cwd(),
  );
  const archDir = path.basename(targetDir) === '.arch' ? targetDir : path.join(targetDir, '.arch');
  const repoRoot = path.basename(targetDir) === '.arch' ? path.dirname(targetDir) : targetDir;
  const force = getBoolFlag(parsed.flags, 'force');
  const asJson = getBoolFlag(parsed.flags, 'json');

  const workspaceYamlPath = path.join(archDir, WORKSPACE_FILE_PATHS.WORKSPACE);
  if (fs.existsSync(workspaceYamlPath) && !force) {
    throw new Error(
      `目标目录已存在 .arch/workspace.yaml（${workspaceYamlPath}）；如需重新初始化请追加 --force。`,
    );
  }

  const rawName = getStringFlag(parsed.flags, 'name') ?? (path.basename(repoRoot) || 'Arch Workspace');
  const rawSlug = (getStringFlag(parsed.flags, 'id') ?? rawName)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const wsId =
    rawSlug !== '' && /^[a-z]/.test(rawSlug)
      ? `ws_${rawSlug}`.slice(0, 60)
      : 'ws_workspace';

  const initialWorkspace: WorkspaceState = {
    config: {
      schemaVersion: '0.2',
      id: wsId,
      name: rawName,
      defaultViewId: 'view_l1_system',
      preferences: {
        theme: 'dark',
        styleMode: 'engineering',
        gridSize: 20,
      },
    },
    model: {
      schemaVersion: '0.2',
      entities: {},
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: 'L1 System Topology',
        kind: 'architecture',
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: {},
      },
    },
  };

  const files = serializeWorkspace(initialWorkspace);
  const writtenFiles: string[] = [];
  for (const [relPath, content] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const outPath = path.join(archDir, relPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content, 'utf8');
    writtenFiles.push(relPath);
  }

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, archDir, workspaceId: wsId, name: rawName, writtenFiles }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(
      `[INIT] 已初始化标准 .arch/ 骨架: ${archDir}\n` +
        `       workspaceId: ${wsId} | name: ${rawName} | files: ${writtenFiles.length}\n` +
        `       下一步可运行: arch scan "${repoRoot}"\n`,
    );
  }
  return 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    printHelp();
    process.exit(0);
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`${CLI_VERSION}\n`);
    process.exit(0);
  }

  const command = argv[0];
  const parsed = parseArgs(argv.slice(1));
  if (getBoolFlag(parsed.flags, 'help')) {
    printHelp();
    process.exit(0);
  }

  try {
    switch (command) {
      case 'init': {
        const code = await cmdInit(parsed);
        process.exit(code);
        break;
      }
      case 'workspaces': {
        const code = await cmdWorkspaces(parsed);
        process.exit(code);
        break;
      }
      case 'validate': {
        const code = await cmdValidate(parsed);
        process.exit(code);
        break;
      }
      case 'layout': {
        const code = await cmdLayout(parsed);
        process.exit(code);
        break;
      }
      case 'summary': {
        const code = await cmdSummary(parsed);
        process.exit(code);
        break;
      }
      case 'diff': {
        const code = await cmdDiff(parsed);
        process.exit(code);
        break;
      }
      case 'export': {
        const code = await cmdExport(parsed);
        process.exit(code);
        break;
      }
      case 'scan': {
        const code = await cmdScan(parsed);
        process.exit(code);
        break;
      }
      case 'drift': {
        const code = await cmdDrift(parsed);
        process.exit(code);
        break;
      }
      case 'review': {
        const code = await cmdReview(parsed);
        process.exit(code);
        break;
      }
      case 'mcp': {
        cmdMcp(parsed);
        break;
      }
      default: {
        process.stderr.write(`未知子命令: "${command}"。运行 \`arch --help\` 查看全部命令。\n`);
        process.exit(2);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (getBoolFlag(parsed.flags, 'json')) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
    } else {
      process.stderr.write(`[arch] 错误: ${msg}\n`);
    }
    process.exit(1);
  }
}

void main();
