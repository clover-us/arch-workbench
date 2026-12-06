import { describe, expect, it } from 'vitest';
import { parseAppManifest } from '../core/engine/manifestScanner';
import {
  detectMermaidDiagramKind,
  importMermaidToWorkspace,
  SAMPLE_MERMAID_ER,
  SAMPLE_MERMAID_FLOWCHART,
  SAMPLE_MERMAID_SEQUENCE,
} from '../core/engine/mermaidImport';
import {
  importPrismaSchemaToWorkspace,
  parsePrismaSchema,
  SAMPLE_PRISMA_SCHEMA,
} from '../core/engine/prismaImport';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  scanAssetsToStaging,
} from '../core/engine/staging';
import { validateWorkspace } from '../core/engine/validator';
import { createWorkspaceFromTemplate } from '../core/schema/projectTemplates';

describe('v0.20 · 冷启动源码扫描与老图迁移（Prisma / Mermaid / 多语言应用清单）', () => {
  it('Prisma Schema 解析与幂等增量导入：复用既有表 Entity.id 与坐标且 0 校验错误', () => {
    const parsed = parsePrismaSchema(SAMPLE_PRISMA_SCHEMA);
    expect(parsed.provider).toBe('postgresql');
    expect(parsed.enums).toContain('PlanTier');
    expect(parsed.models.map((m) => m.tableName)).toEqual([
      'organizations',
      'users',
      'subscriptions',
      'invoices',
    ]);

    const blank = createWorkspaceFromTemplate('blank', 'Prisma Test');
    const first = importPrismaSchemaToWorkspace(blank, SAMPLE_PRISMA_SCHEMA);
    expect(first.createdTables.length).toBe(4);
    expect(first.addedRelations.length).toBe(3);

    const validation = validateWorkspace(first.workspace);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);

    // 调整用户表坐标后再次增量同步同一 Prisma Schema（新增一列），严守 AGENTS.md §2.5 复用 Entity.id 与坐标
    const usersTableId = first.createdTables.find(
      (id) => first.workspace.model.entities[id]?.name === 'users',
    )!;
    const erView = first.workspace.views[first.erViewId]!;
    erView.nodes[usersTableId] = { x: 777, y: 333 };

    const updatedPrisma = SAMPLE_PRISMA_SCHEMA.replace(
      'displayName    String?',
      'displayName    String?\n  avatarUrl      String?',
    );
    const second = importPrismaSchemaToWorkspace(first.workspace, updatedPrisma, {
      databaseEntityId: first.databaseEntityId,
      erViewId: first.erViewId,
    });
    expect(second.createdTables).toEqual([]);
    expect(second.updatedTables).toContain(usersTableId);
    expect(second.workspace.views[first.erViewId]?.nodes[usersTableId]).toEqual({ x: 777, y: 333 });
    expect(
      second.workspace.model.entities[usersTableId]?.members?.some((m) => m.name === 'avatar_url'),
    ).toBe(true);
  });

  it('Mermaid 迁移导入器支持 Flowchart（含 Markdown 代码块与 Subgraph）、erDiagram 与 sequenceDiagram', () => {
    const fencedFlow = `\`\`\`mermaid\n${SAMPLE_MERMAID_FLOWCHART}\n\`\`\``;
    expect(detectMermaidDiagramKind(fencedFlow)).toBe('flowchart');
    const flowRes = importMermaidToWorkspace(
      createWorkspaceFromTemplate('blank', 'Mermaid Flow'),
      fencedFlow,
    );
    expect(flowRes.diagramKind).toBe('flowchart');
    expect(flowRes.createdEntities.length).toBeGreaterThanOrEqual(7);
    expect(flowRes.createdRelations.length).toBe(6);
    expect(
      Object.values(flowRes.workspace.model.entities).some((e) => e.kind === 'domain'),
    ).toBe(true);
    expect(
      Object.values(flowRes.workspace.model.entities).some((e) => e.kind === 'database'),
    ).toBe(true);
    expect(
      Object.values(flowRes.workspace.model.entities).some((e) => e.kind === 'queue'),
    ).toBe(true);
    expect(validateWorkspace(flowRes.workspace).errors).toEqual([]);

    // ER Diagram
    expect(detectMermaidDiagramKind(SAMPLE_MERMAID_ER)).toBe('er');
    const erRes = importMermaidToWorkspace(
      createWorkspaceFromTemplate('blank', 'Mermaid ER'),
      SAMPLE_MERMAID_ER,
    );
    expect(erRes.diagramKind).toBe('er');
    expect(
      Object.values(erRes.workspace.model.entities).filter((e) => e.kind === 'table').length,
    ).toBe(3);
    expect(
      Object.values(erRes.workspace.model.relations).filter((r) => r.kind === 'foreign_key').length,
    ).toBe(2);
    expect(validateWorkspace(erRes.workspace).errors).toEqual([]);

    // Sequence Diagram (含 -->> 虚线返回箭头，严禁产生 PaySvc- / OrderSvc- 幻影参与者)
    expect(detectMermaidDiagramKind(SAMPLE_MERMAID_SEQUENCE)).toBe('sequence');
    const seqRes = importMermaidToWorkspace(
      createWorkspaceFromTemplate('blank', 'Mermaid Seq'),
      SAMPLE_MERMAID_SEQUENCE,
    );
    expect(seqRes.diagramKind).toBe('sequence');
    expect(seqRes.createdFlowId).toBeDefined();
    expect(seqRes.createdEntities).toHaveLength(5);
    const seqParticipantNames = seqRes.createdEntities.map(
      (id) => seqRes.workspace.model.entities[id]?.name ?? '',
    );
    expect(seqParticipantNames.some((n) => n.endsWith('-'))).toBe(false);
    expect(seqRes.workspace.model.flows[seqRes.createdFlowId!]?.steps.length).toBe(5);
    expect(seqRes.workspace.views[seqRes.targetViewId]?.kind).toBe('flow');
    expect(validateWorkspace(seqRes.workspace).errors).toEqual([]);
  });

  it('多语言应用清单扫描器精确识别 Node / Go / Java / Python 后端与基础设施，且零误报纯前端包', () => {
    const frontendPkg = parseAppManifest(
      'web/package.json',
      JSON.stringify({
        name: 'arch-workbench-web',
        dependencies: { react: '^18.3.1', zustand: '^5.0.0', 'lucide-react': '^0.460.0' },
        devDependencies: { vite: '^6.0.0', typescript: '^5.6.0' },
      }),
    );
    expect(frontendPkg).toBeNull();

    const nestPkg = parseAppManifest(
      'services/billing/package.json',
      JSON.stringify({
        name: '@acme/billing-api',
        dependencies: {
          '@nestjs/core': '^10.0.0',
          '@prisma/client': '^5.0.0',
          pg: '^8.12.0',
          ioredis: '^5.4.0',
          kafkajs: '^2.2.4',
        },
        devDependencies: { typescript: '^5.6.0' },
      }),
    );
    expect(nestPkg).not.toBeNull();
    expect(nestPkg?.serviceName).toBe('billing-api');
    expect(nestPkg?.tech).toEqual(expect.arrayContaining(['TypeScript', 'NestJS', 'Prisma']));
    expect(nestPkg?.dependencies.map((d) => d.kind)).toEqual(
      expect.arrayContaining(['database', 'cache', 'queue']),
    );

    const goMod = parseAppManifest(
      'services/order/go.mod',
      `module github.com/acme/order-svc\n\ngo 1.22\n\nrequire (\n  github.com/gin-gonic/gin v1.10.0\n  github.com/jackc/pgx/v5 v5.6.0\n  github.com/redis/go-redis/v9 v9.5.0\n)\n`,
    );
    expect(goMod?.serviceName).toBe('order-svc');
    expect(goMod?.tech).toEqual(expect.arrayContaining(['Go', 'Gin']));
    expect(goMod?.dependencies.map((d) => d.name)).toEqual(
      expect.arrayContaining(['PostgreSQL', 'Redis']),
    );

    const pomXml = parseAppManifest(
      'services/payment/pom.xml',
      `<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent><artifactId>payment-service</artifactId><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency><dependency><groupId>org.springframework.kafka</groupId><artifactId>spring-kafka</artifactId></dependency><dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId></dependency></dependencies></project>`,
    );
    expect(pomXml?.serviceName).toBe('payment-service');
    expect(pomXml?.tech).toEqual(expect.arrayContaining(['Java', 'Spring Boot']));
    expect(pomXml?.dependencies.map((d) => d.name)).toEqual(
      expect.arrayContaining(['PostgreSQL', 'Kafka']),
    );

    const pyProj = parseAppManifest(
      'services/ai-worker/pyproject.toml',
      `[project]\nname = "ai-worker"\ndependencies = ["fastapi>=0.115", "asyncpg>=0.29", "celery>=5.4"]\n`,
    );
    expect(pyProj?.serviceName).toBe('ai-worker');
    expect(pyProj?.tech).toEqual(expect.arrayContaining(['Python', 'FastAPI']));
    expect(pyProj?.dependencies.map((d) => d.name)).toEqual(
      expect.arrayContaining(['PostgreSQL', 'RabbitMQ']),
    );
  });

  it('collectRepoAssets + scanAssetsToStaging + applyCandidateDecisions 端到端扫描 Prisma 与多语言应用清单', async () => {
    const repoFiles: Record<string, string> = {
      'web/package.json': JSON.stringify({
        name: 'frontend-ui',
        dependencies: { react: '^18.3.1' },
      }),
      'services/order/go.mod': `module github.com/acme/order-service\nrequire (\n  github.com/gin-gonic/gin v1.10.0\n  github.com/jackc/pgx/v5 v5.6.0\n  github.com/redis/go-redis/v9 v9.5.0\n)\n`,
      'prisma/schema.prisma': SAMPLE_PRISMA_SCHEMA,
    };

    const assets = await collectRepoAssets({
      listRepoFiles: async () => Object.keys(repoFiles),
      readRepoFile: async (rel) => repoFiles[rel] ?? null,
    });

    // 纯前端 package.json 必须被噪声过滤器丢弃，仅采集 go.mod 与 schema.prisma
    expect(assets.map((a) => a.filePath).sort()).toEqual([
      'prisma/schema.prisma',
      'services/order/go.mod',
    ]);

    const blank = createWorkspaceFromTemplate('blank', 'Coldstart Repo');
    const scanRes = scanAssetsToStaging(blank, assets);
    expect(scanRes.summary.pendingCount).toBeGreaterThanOrEqual(8);

    const acceptAll = scanRes.staging.candidates.map((c) => ({
      candidateId: c.id,
      decision: 'accept' as const,
    }));
    const applied = applyCandidateDecisions(blank, scanRes.staging, acceptAll);
    expect(validateWorkspace(applied.workspace).errors).toEqual([]);
    expect(
      Object.values(applied.workspace.model.entities).some((e) => e.name === 'order-service'),
    ).toBe(true);
    expect(
      Object.values(applied.workspace.model.entities).some((e) => e.name === 'subscriptions'),
    ).toBe(true);
  });
});
