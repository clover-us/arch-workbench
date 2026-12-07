// ============================================================================
// Arch Workbench Architecture RFC / Design Doc Bundle Exporter (v0.13)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Generates deterministic:
//   1. GitHub/Notion-ready Markdown RFC (`ARCHITECTURE.md`)
//   2. Self-contained interactive HTML Review Document (`ARCHITECTURE.html`)
//   3. All view SVGs (`assets/<viewId>-<theme>.svg`) covering L1/L2/L3,
//      multi-model data schemas (ER/Cache/Event/Lineage), Sequence diagrams,
//      API contracts, and ADR ledgers.
// ============================================================================

import { isDataSchemaEntityKind } from '../schema/constants';
import type {
  Entity,
  Flow,
  RouterOptions,
  WorkspaceState,
} from '../schema/types';
import {
  generateSequenceMermaid,
  generateViewMermaid,
} from './mermaidExporter';
import {
  generateSequenceSvg,
  generateStandaloneSvg,
  type ExportTheme,
} from './svgExporter';
import { validateWorkspace } from './validator';
import {
  buildArchitectureViewTree,
  resolveDataModelKind,
} from './viewRules';

export type RfcSvgMode = 'files' | 'inline_data_uri' | 'mermaid' | 'none';
export type RfcFlowAssetNaming = 'flow' | 'seq_view';

export interface RfcExportOptions {
  /** 导出矢量图主题（默认 light，更适合文档评审与打印） */
  theme?: ExportTheme;
  /** Markdown 中引用 SVG 的方式（默认 files；inline_data_uri 可单文件自包含） */
  svgMode?: RfcSvgMode;
  /** SVG 资源相对目录（默认 assets） */
  svgDir?: string;
  /** 时序图 SVG 资源命名风格：flow（默认 flow-<flowId>-<theme>.svg）或 seq_view（若存在绑定时序视图则采用 <seqViewId>-<theme>.svg） */
  flowAssetNaming?: RfcFlowAssetNaming;
  /** 可选自定义路由参数 */
  routerOptions?: Partial<RouterOptions>;
  /** 可选文档标题覆盖 */
  title?: string;
}

export interface RfcAssetDescriptor {
  assetPath: string;
  sourceKind: 'view' | 'flow';
  sourceId: string;
  viewId?: string;
  theme: ExportTheme;
}

export interface RfcExportStats {
  viewCount: number;
  svgCount: number;
  entityCount: number;
  serviceCount: number;
  tableCount: number;
  cacheKeyCount: number;
  eventSchemaCount: number;
  relationCount: number;
  flowCount: number;
  adrCount: number;
  hardErrorCount: number;
  warningCount: number;
}

export interface RfcBundleResult {
  markdown: string;
  html: string;
  /** 相对路径 -> SVG 文本内容（如 assets/view_l1_system-light.svg） */
  assets: Record<string, string>;
  /** 结构化资产清单（关联每份导出 SVG 的 sourceKind / sourceId，供 MCP 资产自洽校验与补齐） */
  assetManifest: RfcAssetDescriptor[];
  stats: RfcExportStats;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 转义 Markdown 表格单元格 / 图片 alt 文本中的危险字符：
 * - `\` 先行转义，避免后续转义序列被二次解释；
 * - `|` 转义为 `\|`，防止截断表格列；
 * - 反引号、方括号转义，防止提前闭合 code span / link；
 * - 换行与连续空白折叠为单个空格，保证单行表格单元格仍然合法。
 */
export function escapeMd(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function formatSpecSummary(ent: Entity): string {
  if (ent.spec === undefined) return '-';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(ent.spec).sort(([a], [b]) => compareAscii(a, b))) {
    if (v === undefined || v === '' || Array.isArray(v)) continue;
    parts.push(`${k}: ${String(v)}`);
  }
  return parts.length > 0 ? parts.slice(0, 4).join(' · ') : '-';
}

/**
 * 确定性生成整套架构设计评审文档包（Markdown RFC + 自包含交互 HTML + 全视图 SVG 资源）
 */
export function generateArchitectureRfcBundle(
  workspace: WorkspaceState,
  options: RfcExportOptions = {},
): RfcBundleResult {
  const theme: ExportTheme = options.theme ?? 'light';
  const svgMode: RfcSvgMode = options.svgMode ?? 'files';
  const svgDir = (options.svgDir ?? 'assets').replace(/^\/+|\/+$/g, '') || 'assets';
  const flowAssetNaming: RfcFlowAssetNaming = options.flowAssetNaming ?? 'flow';
  const docTitle = options.title?.trim() || `${workspace.config.name} · 架构设计文档 (RFC)`;
  const validation = validateWorkspace(workspace);

  const entities = Object.values(workspace.model.entities).sort((a, b) => compareAscii(a.id, b.id));
  const relations = Object.values(workspace.model.relations).sort((a, b) => compareAscii(a.id, b.id));
  const flows = Object.values(workspace.model.flows).sort((a, b) => compareAscii(a.id, b.id));
  const adrs = Object.values(workspace.model.adrs ?? {}).sort((a, b) => compareAscii(a.id, b.id));

  const archTree = buildArchitectureViewTree(workspace.model, workspace.views);
  const dataViews = Object.values(workspace.views)
    .filter((v) => v.kind === 'er')
    .sort((a, b) => {
      const rank = { relational: 0, cache: 1, event: 2, lineage: 3 };
      const ra = rank[resolveDataModelKind(workspace.model, a)];
      const rb = rank[resolveDataModelKind(workspace.model, b)];
      if (ra !== rb) return ra - rb;
      return compareAscii(a.id, b.id);
    });
  const seqViews = Object.values(workspace.views)
    .filter((v) => v.kind === 'flow')
    .sort((a, b) => compareAscii(a.id, b.id));

  const assets: Record<string, string> = {};
  const assetManifest: RfcAssetDescriptor[] = [];
  const svgByKey = new Map<string, string>();
  const svgOpts = options.routerOptions !== undefined ? { routerOptions: options.routerOptions } : undefined;

  const renderViewAsset = (viewId: string): { relPath: string; svg: string } => {
    const res = generateStandaloneSvg(workspace, viewId, theme, svgOpts);
    const relPath = `${svgDir}/${viewId}-${theme}.svg`;
    if (svgMode !== 'none') {
      assets[relPath] = res.svg;
      assetManifest.push({
        assetPath: relPath,
        sourceKind: 'view',
        sourceId: viewId,
        viewId,
        theme,
      });
    }
    svgByKey.set(viewId, res.svg);
    return { relPath, svg: res.svg };
  };

  const renderFlowAsset = (flow: Flow): { relPath: string; svg: string } => {
    const matchingSeqView = seqViews.find((v) => v.defaultFlowId === flow.id);
    const res = generateSequenceSvg(
      workspace,
      flow.id,
      theme,
      matchingSeqView !== undefined
        ? {
            ...(matchingSeqView.lifelineOrder !== undefined && matchingSeqView.lifelineOrder.length > 0
              ? { participantOrder: matchingSeqView.lifelineOrder }
              : {}),
            ...(matchingSeqView.foldedLifelineGroups !== undefined &&
            matchingSeqView.foldedLifelineGroups.length > 0
              ? { foldedLifelineGroups: matchingSeqView.foldedLifelineGroups }
              : {}),
          }
        : undefined,
    );
    const useSeqViewName = flowAssetNaming === 'seq_view' && matchingSeqView !== undefined;
    const relPath = useSeqViewName
      ? `${svgDir}/${matchingSeqView.id}-${theme}.svg`
      : `${svgDir}/flow-${flow.id}-${theme}.svg`;
    if (svgMode !== 'none') {
      assets[relPath] = res.svg;
      assetManifest.push({
        assetPath: relPath,
        sourceKind: useSeqViewName ? 'view' : 'flow',
        sourceId: useSeqViewName ? matchingSeqView.id : flow.id,
        ...(matchingSeqView !== undefined ? { viewId: matchingSeqView.id } : {}),
        theme,
      });
    }
    svgByKey.set(`flow:${flow.id}`, res.svg);
    return { relPath, svg: res.svg };
  };

  const mdImageLine = (
    alt: string,
    relPath: string,
    svg: string,
    mermaidCode?: string,
  ): string => {
    if (svgMode === 'none') return '';
    if (svgMode === 'mermaid') {
      return mermaidCode !== undefined && mermaidCode.trim() !== ''
        ? `\`\`\`mermaid\n${mermaidCode}\n\`\`\``
        : '';
    }
    if (svgMode === 'inline_data_uri') return `![${escapeMd(alt)}](${svgToDataUri(svg)})`;
    return `![${escapeMd(alt)}](./${relPath})`;
  };

  const servicesAndInfra = entities.filter((e) => !isDataSchemaEntityKind(e.kind));
  const tables = entities.filter((e) => e.kind === 'table');
  const cacheKeys = entities.filter((e) => e.kind === 'cache_key');
  const eventSchemas = entities.filter((e) => e.kind === 'event_schema');
  const lineageRelations = relations.filter((r) => {
    const src = workspace.model.entities[r.source.entityId];
    const tgt = workspace.model.entities[r.target.entityId];
    return src !== undefined && tgt !== undefined && isDataSchemaEntityKind(src.kind) && isDataSchemaEntityKind(tgt.kind);
  });

  // ---------------- 1. 组装确定性 Markdown RFC ----------------
  const md: string[] = [
    `# ${docTitle}`,
    '',
    `> Workspace ID: \`${workspace.config.id}\` · Schema \`v${workspace.config.schemaVersion}\` · Lint: ${validation.errors.length === 0 ? '✅ 0 Hard Errors' : `❌ ${validation.errors.length} Hard Errors`} / ${validation.warnings.length} Warnings`,
    '',
  ];

  if (workspace.config.description !== undefined && workspace.config.description.trim() !== '') {
    md.push(workspace.config.description.trim(), '');
  }

  md.push(
    '## 1. 架构资产总览',
    '',
    '| 维度 | 数量 | 说明 |',
    '| --- | :---: | --- |',
    `| 架构视图 (L1/L2/L3) | ${archTree.length} | 系统上下文、业务域边界与服务内部组件拆解 |`,
    `| 数据模型视图 | ${dataViews.length} | ER 关系表 (${tables.length}) · Cache 键 (${cacheKeys.length}) · Event 契约 (${eventSchemas.length}) |`,
    `| 业务与接口时序 (Flows) | ${flows.length} | 端到端调用链路与时序图视图 (${seqViews.length}) |`,
    `| 服务与基础设施实体 | ${servicesAndInfra.length} | 含网关、微服务、组件、数据库、缓存、队列、外部系统 |`,
    `| 语义关系连线 | ${relations.length} | 同步调用、异步事件、数据读写、外键与跨存储血缘 |`,
    `| 架构决策记录 (ADR) | ${adrs.length} | 已沉淀的技术选型与演进约束 |`,
    '',
  );

  // 第 2 节：架构视图（L1 -> L2 -> L3）
  md.push('## 2. 系统架构视图（L1 → L2 → L3）', '');
  for (const row of archTree) {
    const levelTag = row.level.toUpperCase();
    const { relPath, svg } = renderViewAsset(row.view.id);
    const headingPrefix = row.depth === 0 ? '###' : '####';
    md.push(`${headingPrefix} [${levelTag}] ${row.view.name} (\`${row.view.id}\`)`, '');
    const img = mdImageLine(
      row.view.name,
      relPath,
      svg,
      svgMode === 'mermaid' ? generateViewMermaid(workspace, row.view.id).code : undefined,
    );
    if (img !== '') md.push(img, '');

    const viewEnts = Object.keys(row.view.nodes)
      .sort(compareAscii)
      .map((id) => workspace.model.entities[id])
      .filter((e): e is Entity => e !== undefined);
    if (viewEnts.length > 0) {
      md.push('| 实体 | 类型 | 技术栈 | 关键规格 / 职责 |', '| --- | --- | --- | --- |');
      for (const ent of viewEnts) {
        const tech = (ent.tech ?? []).join(', ') || '-';
        const desc = ent.summary ?? formatSpecSummary(ent);
        md.push(`| **${escapeMd(ent.name)}** (\`${ent.id}\`) | \`${ent.kind}\` | ${escapeMd(tech)} | ${escapeMd(desc)} |`);
      }
      md.push('');
    }
  }

  // 服务对外接口清单
  const endpointRows: Array<{ entity: Entity; memberName: string; memberId: string; dataType: string; idempotent: boolean }> = [];
  for (const ent of servicesAndInfra) {
    for (const m of ent.members ?? []) {
      if (m.kind === 'endpoint' || m.kind === 'topic') {
        endpointRows.push({
          entity: ent,
          memberName: m.name,
          memberId: m.id,
          dataType: m.dataType ?? m.kind,
          idempotent: m.idempotent === true,
        });
      }
    }
  }
  if (endpointRows.length > 0) {
    md.push(
      '### 核心 API 接口与消息入口清单',
      '',
      '| 所属实体 | 接口 / 主题 | 类型 / 契约 | 幂等 |',
      '| --- | --- | --- | :---: |',
    );
    for (const ep of endpointRows) {
      md.push(
        `| ${escapeMd(ep.entity.name)} (\`${ep.entity.id}\`) | \`${escapeMd(ep.memberName)}\` | ${escapeMd(ep.dataType)} | ${ep.idempotent ? '✅' : '-'} |`,
      );
    }
    md.push('');
  }

  // 第 3 节：多形态数据模型与跨存储血缘
  md.push('## 3. 多形态数据模型与跨存储血缘', '');
  for (const dv of dataViews) {
    const dk = resolveDataModelKind(workspace.model, dv);
    const dkLabel =
      dk === 'cache' ? 'CACHE' : dk === 'event' ? 'EVENT' : dk === 'lineage' ? 'LINEAGE' : 'ER';
    const { relPath, svg } = renderViewAsset(dv.id);
    md.push(`### [${dkLabel}] ${dv.name} (\`${dv.id}\`)`, '');
    const img = mdImageLine(
      dv.name,
      relPath,
      svg,
      svgMode === 'mermaid' ? generateViewMermaid(workspace, dv.id).code : undefined,
    );
    if (img !== '') md.push(img, '');
  }

  if (tables.length > 0) {
    md.push('### 3.1 关系型数据表契约 (ER Tables)', '');
    for (const tbl of tables) {
      const schemaName = tbl.kind === 'table' ? (tbl.spec?.schemaName ?? 'public') : 'public';
      const tblKind = tbl.kind === 'table' ? (tbl.spec?.tableKind ?? 'entity') : 'entity';
      md.push(`#### \`${schemaName}.${tbl.name}\` (\`${tbl.id}\` · ${tblKind})`, '');
      const cols = (tbl.members ?? []).filter((m) => m.kind === 'column');
      if (cols.length > 0) {
        md.push('| 列名 | 类型 | 约束 | 默认值 | 敏感 |', '| --- | --- | --- | --- | :---: |');
        for (const c of cols) {
          md.push(
            `| \`${escapeMd(c.name)}\` | \`${escapeMd(c.dataType ?? '-')}\` | ${(c.constraints ?? []).join(', ') || '-'} | ${escapeMd(c.defaultValue ?? '-')} | ${c.sensitive ? '🔒 PII' : '-'} |`,
          );
        }
        md.push('');
      }
    }
  }

  if (cacheKeys.length > 0) {
    md.push(
      '### 3.2 缓存键空间规范 (Redis Cache Key-Space)',
      '',
      '| 名称 / ID | Key Pattern | 数据结构 | TTL | 缓存模式 | 允许淘汰 |',
      '| --- | --- | :---: | :---: | --- | :---: |',
    );
    for (const ck of cacheKeys) {
      const spec = ck.kind === 'cache_key' ? ck.spec : undefined;
      md.push(
        `| ${escapeMd(ck.name)} (\`${ck.id}\`) | \`${escapeMd(spec?.keyPattern ?? ck.name)}\` | \`${spec?.dataStructure ?? 'string'}\` | \`${spec?.ttl ?? '-'}\` | \`${spec?.cachePattern ?? '-'}\` | ${spec?.evictionSafe === false ? '❌ 不可淘汰' : '✅'} |`,
      );
    }
    md.push('');
  }

  if (eventSchemas.length > 0) {
    md.push(
      '### 3.3 异步事件与 Topic 契约 (Event Schemas)',
      '',
      '| 名称 / ID | Topic | 序列化格式 | Partition Key | 幂等键 | 死信队列 (DLQ) |',
      '| --- | --- | :---: | --- | --- | --- |',
    );
    for (const ev of eventSchemas) {
      const spec = ev.kind === 'event_schema' ? ev.spec : undefined;
      md.push(
        `| ${escapeMd(ev.name)} (\`${ev.id}\`) | \`${escapeMd(spec?.topicName ?? ev.name)}\` | \`${spec?.format ?? 'json'}\` | \`${spec?.partitionKey ?? '-'}\` | \`${spec?.idempotencyKey ?? '-'}\` | \`${spec?.dlqTopic ?? '-'}\` |`,
      );
    }
    md.push('');
  }

  if (lineageRelations.length > 0) {
    md.push(
      '### 3.4 跨存储数据血缘与表关联 (Data Lineage)',
      '',
      '| 源数据模型 | 目标数据模型 | 关系类型 | 协议 / 机制 | 说明 |',
      '| --- | --- | :---: | --- | --- |',
    );
    for (const r of lineageRelations) {
      const s = workspace.model.entities[r.source.entityId];
      const t = workspace.model.entities[r.target.entityId];
      md.push(
        `| ${escapeMd(s?.name ?? r.source.entityId)} (\`${r.source.entityId}\`) | ${escapeMd(t?.name ?? r.target.entityId)} (\`${r.target.entityId}\`) | \`${r.kind}\` | ${escapeMd(r.protocol ?? r.cardinality ?? '-')} | ${escapeMd(r.label ?? '-')} |`,
      );
    }
    md.push('');
  }

  // 第 4 节：核心业务链路与时序图
  if (flows.length > 0) {
    md.push('## 4. 核心业务链路与时序图 (Sequence Diagrams)', '');
    for (const flow of flows) {
      const { relPath, svg } = renderFlowAsset(flow);
      const metaParts = [
        flow.criticality !== undefined ? `等级: **${flow.criticality}**` : undefined,
        flow.category !== undefined ? `分类: ${flow.category}` : undefined,
        flow.trigger !== undefined ? `触发: \`${flow.trigger}\`` : undefined,
      ].filter((p): p is string => p !== undefined);

      md.push(`### ${flow.name} (\`${flow.id}\`)`, '');
      if (metaParts.length > 0) md.push(metaParts.join(' · '), '');
      const matchingSeqView = seqViews.find((v) => v.defaultFlowId === flow.id);
      const img = mdImageLine(
        flow.name,
        relPath,
        svg,
        svgMode === 'mermaid'
          ? generateSequenceMermaid(
              workspace,
              flow.id,
              matchingSeqView !== undefined
                ? {
                    ...(matchingSeqView.lifelineOrder !== undefined &&
                    matchingSeqView.lifelineOrder.length > 0
                      ? { participantOrder: matchingSeqView.lifelineOrder }
                      : {}),
                    ...(matchingSeqView.foldedLifelineGroups !== undefined &&
                    matchingSeqView.foldedLifelineGroups.length > 0
                      ? { foldedLifelineGroups: matchingSeqView.foldedLifelineGroups }
                      : {}),
                  }
                : undefined,
            ).code
          : undefined,
      );
      if (img !== '') md.push(img, '');

      if (flow.steps.length > 0) {
        md.push('| 步骤 | 调用方向 | 协议 / 动作 | 分支 / 控制 | 备注 |', '| :---: | --- | --- | --- | --- |');
        const sortedSteps = [...flow.steps].sort((a, b) => a.order - b.order);
        for (const st of sortedSteps) {
          const rel = workspace.model.relations[st.relationId];
          const srcName = rel ? (workspace.model.entities[rel.source.entityId]?.name ?? rel.source.entityId) : '?';
          const tgtName = rel ? (workspace.model.entities[rel.target.entityId]?.name ?? rel.target.entityId) : '?';
          const ctrlParts = [
            st.branch !== undefined && st.branch !== 'main' ? st.branch : undefined,
            st.loop !== undefined ? `loop:${st.loop.kind}` : undefined,
            st.condition !== undefined ? `if(${st.condition})` : undefined,
          ].filter((x): x is string => x !== undefined);
          md.push(
            `| #${st.order} | ${escapeMd(srcName)} → ${escapeMd(tgtName)} | ${escapeMd([rel?.protocol, rel?.label].filter(Boolean).join(' · ') || '-')} | ${escapeMd(ctrlParts.join(', ') || 'main')} | ${escapeMd(st.note ?? '-')} |`,
          );
        }
        md.push('');
      }
    }
  }

  // 第 5 节：架构决策记录（ADR）
  if (adrs.length > 0) {
    md.push('## 5. 架构决策记录 (ADR Ledger)', '');
    for (const adr of adrs) {
      md.push(
        `### ${adr.id}: ${adr.title}`,
        '',
        `- **状态**：\`${adr.status}\` · **日期**：\`${adr.date}\`${adr.deciders !== undefined && adr.deciders.length > 0 ? ` · **决策人**：${adr.deciders.join(', ')}` : ''}`,
        `- **背景**：${adr.context}`,
        `- **决策**：${adr.decision}`,
      );
      if (adr.consequences !== undefined && adr.consequences.trim() !== '') {
        md.push(`- **影响与权衡**：${adr.consequences}`);
      }
      if (adr.entityIds !== undefined && adr.entityIds.length > 0) {
        md.push(`- **关联实体**：${adr.entityIds.map((id) => `\`${id}\``).join(', ')}`);
      }
      md.push('');
    }
  }

  const markdown = md.join('\n');

  // ---------------- 2. 组装单文件自包含交互 HTML 评审文档 ----------------
  const isDarkHtml = theme === 'dark';
  const htmlSections: string[] = [];

  htmlSections.push(`
    <section id="sec-overview" class="card">
      <h2>1. 架构资产总览</h2>
      <div class="kpi-grid">
        <div class="kpi"><span class="kpi-val">${archTree.length}</span><span class="kpi-label">架构视图 (L1/L2/L3)</span></div>
        <div class="kpi"><span class="kpi-val">${dataViews.length}</span><span class="kpi-label">多形态数据视图</span></div>
        <div class="kpi"><span class="kpi-val">${flows.length}</span><span class="kpi-label">核心时序链路</span></div>
        <div class="kpi"><span class="kpi-val">${servicesAndInfra.length}</span><span class="kpi-label">服务与基础设施</span></div>
        <div class="kpi"><span class="kpi-val">${tables.length + cacheKeys.length + eventSchemas.length}</span><span class="kpi-label">数据契约实体</span></div>
        <div class="kpi"><span class="kpi-val">${adrs.length}</span><span class="kpi-label">架构决策 ADR</span></div>
      </div>
    </section>
  `);

  htmlSections.push(`
    <section id="sec-arch" class="card">
      <h2>2. 系统架构视图（L1 → L2 → L3）</h2>
      ${archTree
        .map((row) => {
          const svg = svgByKey.get(row.view.id) ?? '';
          return `
            <div class="diagram-block">
              <div class="diagram-head">
                <span class="badge badge-${row.level}">${row.level.toUpperCase()}</span>
                <h3>${escapeHtml(row.view.name)}</h3>
                <code>${escapeHtml(row.view.id)}</code>
              </div>
              <div class="svg-frame">${svg}</div>
            </div>
          `;
        })
        .join('\n')}
    </section>
  `);

  htmlSections.push(`
    <section id="sec-data" class="card">
      <h2>3. 多形态数据模型与跨存储血缘</h2>
      ${dataViews
        .map((dv) => {
          const dk = resolveDataModelKind(workspace.model, dv);
          const svg = svgByKey.get(dv.id) ?? '';
          return `
            <div class="diagram-block">
              <div class="diagram-head">
                <span class="badge badge-${dk}">${dk.toUpperCase()}</span>
                <h3>${escapeHtml(dv.name)}</h3>
                <code>${escapeHtml(dv.id)}</code>
              </div>
              <div class="svg-frame">${svg}</div>
            </div>
          `;
        })
        .join('\n')}
      ${
        tables.length > 0
          ? `<h3>关系型数据表 (${tables.length})</h3>
             <table><thead><tr><th>表名</th><th>Schema / 类型</th><th>关键字段</th></tr></thead><tbody>
             ${tables
               .map((t) => {
                 const cols = (t.members ?? [])
                   .filter((m) => m.kind === 'column')
                   .map((c) => `<code>${escapeHtml(c.name)}:${escapeHtml(c.dataType ?? '')}${c.sensitive ? ' 🔒' : ''}</code>`)
                   .join(' ');
                 const tSpec = t.kind === 'table' ? t.spec : undefined;
                 return `<tr><td><strong>${escapeHtml(t.name)}</strong><br/><code>${escapeHtml(t.id)}</code></td><td>${escapeHtml(tSpec?.schemaName ?? 'public')} · ${escapeHtml(tSpec?.tableKind ?? 'entity')}</td><td>${cols || '-'}</td></tr>`;
               })
               .join('')}
             </tbody></table>`
          : ''
      }
      ${
        cacheKeys.length > 0
          ? `<h3>Redis 缓存键空间 (${cacheKeys.length})</h3>
             <table><thead><tr><th>Key Pattern</th><th>结构</th><th>TTL</th><th>模式</th></tr></thead><tbody>
             ${cacheKeys
               .map((c) => {
                 const s = c.kind === 'cache_key' ? c.spec : undefined;
                 return `<tr><td><code>${escapeHtml(s?.keyPattern ?? c.name)}</code></td><td><code>${escapeHtml(s?.dataStructure ?? 'string')}</code></td><td><code>${escapeHtml(s?.ttl ?? '-')}</code></td><td><code>${escapeHtml(s?.cachePattern ?? '-')}</code></td></tr>`;
               })
               .join('')}
             </tbody></table>`
          : ''
      }
      ${
        eventSchemas.length > 0
          ? `<h3>异步事件与 Topic 契约 (${eventSchemas.length})</h3>
             <table><thead><tr><th>Topic</th><th>格式</th><th>Partition Key</th><th>DLQ</th></tr></thead><tbody>
             ${eventSchemas
               .map((ev) => {
                 const s = ev.kind === 'event_schema' ? ev.spec : undefined;
                 return `<tr><td><code>${escapeHtml(s?.topicName ?? ev.name)}</code></td><td><code>${escapeHtml(s?.format ?? 'json')}</code></td><td><code>${escapeHtml(s?.partitionKey ?? '-')}</code></td><td><code>${escapeHtml(s?.dlqTopic ?? '-')}</code></td></tr>`;
               })
               .join('')}
             </tbody></table>`
          : ''
      }
    </section>
  `);

  if (flows.length > 0) {
    htmlSections.push(`
      <section id="sec-flows" class="card">
        <h2>4. 核心业务链路与时序图 (${flows.length})</h2>
        ${flows
          .map((fl) => {
            const svg = svgByKey.get(`flow:${fl.id}`) ?? '';
            return `
              <div class="diagram-block">
                <div class="diagram-head">
                  <span class="badge badge-seq">${escapeHtml(fl.criticality ?? 'FLOW')}</span>
                  <h3>${escapeHtml(fl.name)}</h3>
                  <code>${escapeHtml(fl.id)}</code>
                </div>
                <div class="svg-frame">${svg}</div>
              </div>
            `;
          })
          .join('\n')}
      </section>
    `);
  }

  if (adrs.length > 0) {
    htmlSections.push(`
      <section id="sec-adrs" class="card">
        <h2>5. 架构决策记录 ADR (${adrs.length})</h2>
        ${adrs
          .map(
            (adr) => `
          <div class="adr-item">
            <div class="diagram-head">
              <span class="badge badge-adr">${escapeHtml(adr.status.toUpperCase())}</span>
              <h3>${escapeHtml(adr.id)}: ${escapeHtml(adr.title)}</h3>
              <code>${escapeHtml(adr.date)}</code>
            </div>
            <p><strong>背景：</strong>${escapeHtml(adr.context)}</p>
            <p><strong>决策：</strong>${escapeHtml(adr.decision)}</p>
            ${adr.consequences ? `<p><strong>影响：</strong>${escapeHtml(adr.consequences)}</p>` : ''}
          </div>`,
          )
          .join('\n')}
      </section>
    `);
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(docTitle)}</title>
<style>
  :root {
    --bg: ${isDarkHtml ? '#0B0F17' : '#F8FAFC'};
    --card: ${isDarkHtml ? '#111827' : '#FFFFFF'};
    --border: ${isDarkHtml ? '#1F2937' : '#E2E8F0'};
    --text: ${isDarkHtml ? '#F1F5F9' : '#0F172A'};
    --muted: ${isDarkHtml ? '#94A3B8' : '#64748B'};
    --code-bg: ${isDarkHtml ? '#0F172A' : '#F1F5F9'};
    --accent: ${isDarkHtml ? '#38BDF8' : '#0284C7'};
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); line-height: 1.6; }
  .layout { display: grid; grid-template-columns: 220px 1fr; max-width: 1400px; margin: 0 auto; gap: 24px; padding: 24px; }
  nav { position: sticky; top: 24px; align-self: start; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
  nav h4 { margin: 0 0 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  nav a { display: block; padding: 6px 8px; border-radius: 6px; color: var(--text); text-decoration: none; font-size: 13px; }
  nav a:hover { background: var(--code-bg); color: var(--accent); }
  main { min-width: 0; display: flex; flex-direction: column; gap: 20px; }
  header.hero { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 22px 24px; }
  header.hero h1 { margin: 0 0 6px; font-size: 22px; }
  header.hero p { margin: 0; color: var(--muted); font-size: 13px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px 24px; }
  h2 { margin: 0 0 16px; font-size: 17px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
  h3 { margin: 14px 0 8px; font-size: 14px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .kpi { background: var(--code-bg); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; }
  .kpi-val { font-size: 22px; font-weight: 700; color: var(--accent); font-family: ui-monospace, SFMono-Regular, monospace; }
  .kpi-label { font-size: 11.5px; color: var(--muted); }
  .diagram-block { margin-bottom: 22px; }
  .diagram-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
  .diagram-head h3 { margin: 0; }
  .svg-frame { border: 1px solid var(--border); border-radius: 10px; overflow: auto; background: ${isDarkHtml ? '#0B0F17' : '#FFFFFF'}; padding: 8px; }
  .svg-frame svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
  .badge { font-family: ui-monospace, monospace; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 5px; background: rgba(56, 189, 248, 0.16); color: var(--accent); }
  .badge-l2 { background: rgba(139, 92, 246, 0.18); color: #A78BFA; }
  .badge-l3 { background: rgba(99, 102, 241, 0.18); color: #818CF8; }
  .badge-cache { background: rgba(244, 63, 94, 0.16); color: #FB7185; }
  .badge-event { background: rgba(16, 185, 129, 0.16); color: #34D399; }
  .badge-lineage { background: rgba(20, 184, 166, 0.16); color: #2DD4BF; }
  .badge-relational { background: rgba(245, 158, 11, 0.16); color: #FBBF24; }
  .badge-seq { background: rgba(139, 92, 246, 0.16); color: #C084FC; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; background: var(--code-bg); padding: 1px 5px; border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; color: var(--muted); }
  .adr-item { border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; margin-bottom: 12px; }
  .adr-item p { margin: 6px 0 0; font-size: 13px; }
  @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } nav { position: static; } }
  @media print { nav { display: none; } .layout { grid-template-columns: 1fr; padding: 0; } .card { break-inside: avoid; } }
</style>
</head>
<body>
  <div class="layout">
    <nav>
      <h4>目录索引</h4>
      <a href="#sec-overview">1. 架构资产总览</a>
      <a href="#sec-arch">2. 系统架构视图 (${archTree.length})</a>
      <a href="#sec-data">3. 多形态数据模型 (${dataViews.length})</a>
      ${flows.length > 0 ? `<a href="#sec-flows">4. 核心时序链路 (${flows.length})</a>` : ''}
      ${adrs.length > 0 ? `<a href="#sec-adrs">5. 架构决策 ADR (${adrs.length})</a>` : ''}
    </nav>
    <main>
      <header class="hero">
        <h1>${escapeHtml(docTitle)}</h1>
        <p>Workspace <code>${escapeHtml(workspace.config.id)}</code> · Schema <code>v${escapeHtml(workspace.config.schemaVersion)}</code> · Contract Lint: ${validation.errors.length} Hard Errors / ${validation.warnings.length} Warnings · Generated by ArchWeft</p>
      </header>
      ${htmlSections.join('\n')}
    </main>
  </div>
</body>
</html>`;

  return {
    markdown,
    html,
    assets,
    assetManifest,
    stats: {
      viewCount: archTree.length + dataViews.length + seqViews.length,
      svgCount: Object.keys(assets).length,
      entityCount: entities.length,
      serviceCount: servicesAndInfra.length,
      tableCount: tables.length,
      cacheKeyCount: cacheKeys.length,
      eventSchemaCount: eventSchemas.length,
      relationCount: relations.length,
      flowCount: flows.length,
      adrCount: adrs.length,
      hardErrorCount: validation.errors.length,
      warningCount: validation.warnings.length,
    },
  };
}
