// ============================================================================
// Pure TypeScript Prisma Schema Parser & Idempotent Workspace Importer
// ZERO React, Zustand, DOM, or Node.js dependencies.
// ============================================================================

import { SUPPORTED_SCHEMA_VERSION } from '../schema/constants';
import type {
  Cardinality,
  ColumnConstraint,
  Entity,
  EntityMember,
  Relation,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { computeSmartAutoLayout } from './autoLayout';
import { findNonOverlappingNodePosition, measureNodeRect } from './utils/cardMetrics';

export interface ParsedPrismaField {
  name: string;
  columnName: string;
  rawType: string;
  isList: boolean;
  isOptional: boolean;
  isRelation: boolean;
  constraints: ColumnConstraint[];
  relationTargetModel?: string;
  relationFields?: string[];
  relationReferences?: string[];
}

export interface ParsedPrismaModel {
  modelName: string;
  tableName: string;
  fields: ParsedPrismaField[];
  compositeIndexes: string[][];
}

export interface ParsedPrismaSchema {
  provider: string | null;
  enums: string[];
  models: ParsedPrismaModel[];
}

export interface PrismaImportResult {
  workspace: WorkspaceState;
  databaseEntityId: string;
  erViewId: string;
  createdTables: string[];
  updatedTables: string[];
  addedRelations: string[];
  tableCount: number;
  relationCount: number;
}

const PRISMA_SCALAR_TYPES = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
  'Unsupported',
]);

export const SAMPLE_PRISMA_SCHEMA = `// SaaS 计费与订阅核心 Prisma Schema 示例
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum PlanTier {
  FREE
  PRO
  ENTERPRISE
}

model Organization {
  id           String         @id @default(uuid())
  slug         String         @unique
  name         String
  plan         PlanTier       @default(FREE)
  createdAt    DateTime       @default(now())
  users        User[]
  subscriptions Subscription[]

  @@map("organizations")
}

model User {
  id             String       @id @default(uuid())
  email          String       @unique
  displayName    String?
  organizationId String
  organization   Organization @relation(fields: [organizationId], references: [id])
  createdAt      DateTime     @default(now())

  @@index([organizationId, email])
  @@map("users")
}

model Subscription {
  id             String       @id @default(uuid())
  organizationId String
  organization   Organization @relation(fields: [organizationId], references: [id])
  status         String
  seats          Int          @default(5)
  renewsAt       DateTime?
  invoices       Invoice[]

  @@map("subscriptions")
}

model Invoice {
  id             String       @id @default(uuid())
  subscriptionId String
  subscription   Subscription @relation(fields: [subscriptionId], references: [id])
  amountCents    BigInt
  paidAt         DateTime?

  @@index([subscriptionId, paidAt])
  @@map("invoices")
}
`;

function toSnakeCase(raw: string): string {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .toLowerCase()
    .replace(/^_+|_+$/g, '');
  if (spaced === '') return 'item';
  return /^[a-z]/.test(spaced) ? spaced : `t_${spaced}`;
}

function mapPrismaTypeToSql(rawType: string, enums: ReadonlySet<string>): string {
  if (enums.has(rawType)) return `enum(${rawType})`;
  switch (rawType) {
    case 'String':
      return 'varchar';
    case 'Boolean':
      return 'boolean';
    case 'Int':
      return 'integer';
    case 'BigInt':
      return 'bigint';
    case 'Float':
      return 'double';
    case 'Decimal':
      return 'decimal';
    case 'DateTime':
      return 'timestamptz';
    case 'Json':
      return 'jsonb';
    case 'Bytes':
      return 'bytea';
    default:
      return rawType.toLowerCase();
  }
}

function mapProviderToTech(provider: string | null): string {
  switch ((provider ?? '').toLowerCase()) {
    case 'postgresql':
    case 'postgres':
      return 'PostgreSQL';
    case 'mysql':
      return 'MySQL';
    case 'sqlite':
      return 'SQLite';
    case 'mongodb':
      return 'MongoDB';
    case 'sqlserver':
      return 'SQL Server';
    case 'cockroachdb':
      return 'CockroachDB';
    default:
      return 'PostgreSQL';
  }
}

function parseFieldListArg(attrText: string, argName: string): string[] | undefined {
  const re = new RegExp(`${argName}\\s*:\\s*\\[([^\\]]+)\\]`);
  const m = re.exec(attrText);
  if (m === null || m[1] === undefined) return undefined;
  const items = m[1]
    .split(',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter((s) => s !== '');
  return items.length > 0 ? items : undefined;
}

/**
 * 纯函数解析 Prisma Schema 文件（支持 datasource、enum、model、@id/@unique/@map/@relation/@@map/@@index/@@unique）。
 */
export function parsePrismaSchema(raw: string): ParsedPrismaSchema {
  const clean = raw.replace(/\r\n/g, '\n');

  // 1. datasource provider
  let provider: string | null = null;
  const dsMatch = /datasource\s+[A-Za-z_][A-Za-z0-9_]*\s*\{([\s\S]*?)\}/m.exec(clean);
  if (dsMatch !== null && dsMatch[1] !== undefined) {
    const provMatch = /provider\s*=\s*["']([^"']+)["']/.exec(dsMatch[1]);
    if (provMatch !== null && provMatch[1] !== undefined) {
      provider = provMatch[1].trim();
    }
  }

  // 2. enums
  const enums: string[] = [];
  const enumRe = /^\s*enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/gm;
  let em: RegExpExecArray | null = enumRe.exec(clean);
  while (em !== null) {
    if (em[1] !== undefined && !enums.includes(em[1])) {
      enums.push(em[1]);
    }
    em = enumRe.exec(clean);
  }
  const enumSet = new Set(enums);

  // 3. models (first pass collect all model names so relation fields are recognized reliably)
  const modelBlocks: Array<{ modelName: string; body: string }> = [];
  const modelRe = /^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?)^\s*\}/gm;
  let mm: RegExpExecArray | null = modelRe.exec(clean);
  while (mm !== null) {
    if (mm[1] !== undefined && mm[2] !== undefined) {
      modelBlocks.push({ modelName: mm[1], body: mm[2] });
    }
    mm = modelRe.exec(clean);
  }
  const modelNameSet = new Set(modelBlocks.map((b) => b.modelName));

  const models: ParsedPrismaModel[] = [];

  for (const block of modelBlocks) {
    let tableName = toSnakeCase(block.modelName);
    const compositeIndexes: string[][] = [];
    const compositePkFields = new Set<string>();
    const fkFieldNames = new Set<string>();
    const rawFields: ParsedPrismaField[] = [];

    const lines = block.body.split('\n');
    for (const rawLine of lines) {
      const noComment = rawLine.replace(/\/\/.*$/, '').trim();
      if (noComment === '') continue;

      // Model-level attributes
      if (noComment.startsWith('@@')) {
        const mapMatch = /^@@map\(\s*["']([^"']+)["']\s*\)/.exec(noComment);
        if (mapMatch !== null && mapMatch[1] !== undefined) {
          tableName = mapMatch[1].trim();
          continue;
        }
        const idMatch = /^@@id\(\s*\[([^\]]+)\]/.exec(noComment);
        if (idMatch !== null && idMatch[1] !== undefined) {
          for (const part of idMatch[1].split(',')) {
            const f = part.trim();
            if (f !== '') compositePkFields.add(f);
          }
          continue;
        }
        const idxMatch = /^@@(?:index|unique)\(\s*\[([^\]]+)\]/.exec(noComment);
        if (idxMatch !== null && idxMatch[1] !== undefined) {
          const cols = idxMatch[1]
            .split(',')
            .map((s) => s.trim().replace(/\(.*$/, '').trim())
            .filter((s) => s !== '');
          if (cols.length > 0) compositeIndexes.push(cols);
        }
        continue;
      }

      // Field declaration: fieldName Type[?|[]] [attributes...]
      const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\]|\?)?(.*)$/.exec(
        noComment,
      );
      if (fieldMatch === null) continue;
      const fieldName = fieldMatch[1] ?? '';
      const baseType = fieldMatch[2] ?? '';
      const modifier = fieldMatch[3] ?? '';
      const attrs = fieldMatch[4] ?? '';

      const isList = modifier === '[]';
      const isOptional = modifier === '?';
      const isScalar = PRISMA_SCALAR_TYPES.has(baseType) || enumSet.has(baseType);
      const isRelation = !isScalar && (modelNameSet.has(baseType) || /@relation\b/.test(attrs));

      const mapAttr = /@map\(\s*["']([^"']+)["']\s*\)/.exec(attrs);
      const columnName =
        mapAttr !== null && mapAttr[1] !== undefined ? mapAttr[1].trim() : toSnakeCase(fieldName);

      const constraints: ColumnConstraint[] = [];
      if (/@id\b/.test(attrs)) constraints.push('PK');
      if (/@unique\b/.test(attrs)) constraints.push('UQ');
      if (!isOptional && !isList && !isRelation) constraints.push('NN');

      const parsedField: ParsedPrismaField = {
        name: fieldName,
        columnName,
        rawType: baseType,
        isList,
        isOptional,
        isRelation,
        constraints,
      };

      if (isRelation) {
        parsedField.relationTargetModel = baseType;
        const relAttrMatch = /@relation\(([^)]*)\)/.exec(attrs);
        if (relAttrMatch !== null && relAttrMatch[1] !== undefined) {
          const relFields = parseFieldListArg(relAttrMatch[1], 'fields');
          const relRefs = parseFieldListArg(relAttrMatch[1], 'references');
          if (relFields !== undefined) {
            parsedField.relationFields = relFields;
            for (const rf of relFields) fkFieldNames.add(rf);
          }
          if (relRefs !== undefined) {
            parsedField.relationReferences = relRefs;
          }
        }
      }

      rawFields.push(parsedField);
    }

    // Backfill PK (from @@id) and FK (from @relation(fields: [...])) onto scalar fields
    for (const f of rawFields) {
      if (f.isRelation) continue;
      if (compositePkFields.has(f.name) && !f.constraints.includes('PK')) {
        f.constraints.unshift('PK');
      }
      if (fkFieldNames.has(f.name) && !f.constraints.includes('FK')) {
        f.constraints.push('FK');
      }
    }

    // Resolve index field names to mapped column names
    const fieldNameToCol = new Map<string, string>();
    for (const f of rawFields) {
      fieldNameToCol.set(f.name, f.columnName);
    }
    const mappedIndexes = compositeIndexes.map((cols) =>
      cols.map((c) => fieldNameToCol.get(c) ?? toSnakeCase(c)),
    );

    models.push({
      modelName: block.modelName,
      tableName,
      fields: rawFields,
      compositeIndexes: mappedIndexes,
    });
  }

  return { provider, enums, models };
}

/**
 * 将 Prisma Schema 幂等导入/增量同步至 WorkspaceState：
 * - 命中同名表时严格复用既有 Entity.id 与视图坐标（遵循 AGENTS.md §2.5）
 * - 自动创建/更新 database 宿主实体、table 实体、foreign_key 关系与 ER 视图
 */
export function importPrismaSchemaToWorkspace(
  workspace: WorkspaceState,
  rawPrisma: string,
  options?: {
    databaseEntityId?: string;
    erViewId?: string;
    erViewName?: string;
    autoLayout?: boolean;
  },
): PrismaImportResult {
  const parsed = parsePrismaSchema(rawPrisma);
  if (parsed.models.length === 0) {
    throw new Error('未在 Prisma Schema 中解析到任何 model 定义');
  }

  const next = structuredClone(workspace);
  const enumSet = new Set(parsed.enums);
  const dbTech = mapProviderToTech(parsed.provider);

  // 1. Ensure database entity exists
  let databaseEntityId = options?.databaseEntityId;
  if (databaseEntityId === undefined || next.model.entities[databaseEntityId] === undefined) {
    const existingDb = Object.values(next.model.entities).find((e) => e.kind === 'database');
    if (existingDb !== undefined) {
      databaseEntityId = existingDb.id;
    } else {
      databaseEntityId = 'db_prisma_main';
      next.model.entities[databaseEntityId] = {
        id: databaseEntityId,
        kind: 'database',
        name: `${dbTech} Database`,
        tech: [dbTech, 'Prisma'],
        summary: 'Imported from Prisma Schema',
      };
    }
  }

  // 2. Ensure ER view exists
  let erViewId = options?.erViewId;
  if (erViewId === undefined || next.views[erViewId] === undefined) {
    const existingEr = Object.values(next.views).find(
      (v) => v.kind === 'er' && (v.dataModelKind === undefined || v.dataModelKind === 'relational'),
    );
    if (existingEr !== undefined) {
      erViewId = existingEr.id;
    } else {
      erViewId = 'view_er_prisma';
      const newErView: ViewDocument = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: erViewId,
        name: options?.erViewName ?? 'Prisma 数据模型 ER',
        kind: 'er',
        dataModelKind: 'relational',
        rootEntityId: databaseEntityId,
        nodes: {},
      };
      next.views[erViewId] = newErView;
    }
  }

  const erView = next.views[erViewId]!;
  const existingTableByName = new Map<string, Entity>();
  for (const ent of Object.values(next.model.entities)) {
    if (ent.kind !== 'table') continue;
    existingTableByName.set(ent.name.toLowerCase(), ent);
  }

  const modelToEntityId = new Map<string, string>();
  const createdTables: string[] = [];
  const updatedTables: string[] = [];

  for (const model of parsed.models) {
    const scalarFields = model.fields.filter((f) => !f.isRelation);
    const members: EntityMember[] = scalarFields.map((f) => {
      const mem: EntityMember = {
        id: `col_${toSnakeCase(f.columnName)}`,
        kind: 'column',
        name: f.columnName,
        dataType: mapPrismaTypeToSql(f.rawType, enumSet),
      };
      if (f.constraints.length > 0) {
        mem.constraints = [...f.constraints];
      }
      return mem;
    });

    const matched =
      existingTableByName.get(model.tableName.toLowerCase()) ??
      existingTableByName.get(model.modelName.toLowerCase());

    if (matched !== undefined) {
      modelToEntityId.set(model.modelName, matched.id);
      const updatedEntity: Entity = {
        ...matched,
        members,
        parentId: matched.parentId ?? databaseEntityId,
      };
      if (model.compositeIndexes.length > 0) {
        updatedEntity.spec = {
          ...(matched.spec ?? {}),
          compositeIndexes: model.compositeIndexes,
        };
      }
      next.model.entities[matched.id] = updatedEntity;
      updatedTables.push(matched.id);
    } else {
      const baseId = `tbl_${toSnakeCase(model.tableName)}`;
      let entityId = baseId;
      let seq = 2;
      while (next.model.entities[entityId] !== undefined) {
        entityId = `${baseId}_${seq}`;
        seq += 1;
      }
      modelToEntityId.set(model.modelName, entityId);
      const newEntity: Entity = {
        id: entityId,
        kind: 'table',
        name: model.tableName,
        parentId: databaseEntityId,
        members,
        ...(model.modelName !== model.tableName ? { summary: `Prisma model ${model.modelName}` } : {}),
        ...(model.compositeIndexes.length > 0
          ? { spec: { compositeIndexes: model.compositeIndexes } }
          : {}),
      };
      next.model.entities[entityId] = newEntity;
      createdTables.push(entityId);

      if (erView.nodes[entityId] === undefined) {
        const existingRects = Object.entries(erView.nodes)
          .map(([id, proj]) => {
            const ent = next.model.entities[id];
            return ent !== undefined ? measureNodeRect(ent, proj, 'standard') : null;
          })
          .filter((r): r is NonNullable<typeof r> => r !== null);
        const bounds = measureNodeRect(newEntity, { x: 0, y: 0 }, 'standard');
        const pos = findNonOverlappingNodePosition({
          preferredX: 120 + (createdTables.length - 1) * 280,
          preferredY: 120,
          width: bounds.width,
          height: bounds.height,
          existingRects,
        });
        erView.nodes[entityId] = { x: Math.round(pos.x), y: Math.round(pos.y) };
      }
    }
  }

  // 3. Create foreign_key relations from @relation(fields: [...], references: [...])
  const addedRelations: string[] = [];
  for (const model of parsed.models) {
    const srcEntityId = modelToEntityId.get(model.modelName);
    if (srcEntityId === undefined) continue;

    for (const field of model.fields) {
      if (!field.isRelation || field.relationTargetModel === undefined) continue;
      if (field.relationFields === undefined || field.relationFields.length === 0) continue;

      const tgtEntityId = modelToEntityId.get(field.relationTargetModel);
      if (tgtEntityId === undefined) continue;

      const fkFieldName = field.relationFields[0]!;
      const refFieldName = field.relationReferences?.[0] ?? 'id';
      const srcField = model.fields.find((f) => f.name === fkFieldName);
      const srcColName = srcField?.columnName ?? toSnakeCase(fkFieldName);
      const tgtModel = parsed.models.find((m) => m.modelName === field.relationTargetModel);
      const tgtField = tgtModel?.fields.find((f) => f.name === refFieldName);
      const tgtColName = tgtField?.columnName ?? toSnakeCase(refFieldName);

      const srcMemberId = `col_${toSnakeCase(srcColName)}`;
      const tgtMemberId = `col_${toSnakeCase(tgtColName)}`;

      // Deduplicate existing FK relations
      const alreadyExists = Object.values(next.model.relations).some(
        (r) =>
          r.kind === 'foreign_key' &&
          r.source.entityId === srcEntityId &&
          r.target.entityId === tgtEntityId &&
          (r.source.memberId === srcMemberId || r.source.memberId === undefined),
      );
      if (alreadyExists) continue;

      const baseRelId = `rel_fk_${toSnakeCase(model.tableName)}_${toSnakeCase(srcColName)}`;
      let relId = baseRelId;
      let seq = 2;
      while (next.model.relations[relId] !== undefined) {
        relId = `${baseRelId}_${seq}`;
        seq += 1;
      }

      const isUniqueFk = srcField?.constraints.includes('UQ') === true;
      const cardinality: Cardinality = isUniqueFk ? '1:1' : 'N:1';

      const relation: Relation = {
        id: relId,
        kind: 'foreign_key',
        source: { entityId: srcEntityId, memberId: srcMemberId },
        target: { entityId: tgtEntityId, memberId: tgtMemberId },
        cardinality,
        label: `${srcColName} -> ${tgtColName}`,
      };
      next.model.relations[relId] = relation;
      addedRelations.push(relId);
    }
  }

  // 4. Optional clean auto-layout on ER view when freshly populated
  if (options?.autoLayout !== false && createdTables.length > 0 && updatedTables.length === 0) {
    const layout = computeSmartAutoLayout(next.model, erView, { direction: 'LR' });
    next.views[erViewId] = layout.view;
  }

  return {
    workspace: next,
    databaseEntityId,
    erViewId,
    createdTables,
    updatedTables,
    addedRelations,
    tableCount: parsed.models.length,
    relationCount: addedRelations.length,
  };
}
