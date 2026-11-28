// ============================================================================
// Arch Workbench Local MCP Server Core (v0.7)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js imports.
// Exposes `.arch/` semantic topology, ER schema, flows, drift lint, and
// Hard-Error-guarded semantic writes to external AI coding agents.
// ============================================================================

import {
  detectArchitectureDrift,
  importDockerComposeToWorkspace,
  type ApiContractFormat,
  type DriftCheckInput,
} from '../engine/assetImport';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeStagingDocument,
  type CandidateDecisionInput,
} from '../engine/staging';
import { syncSqlDdlToWorkspace } from '../engine/ddlSync';
import {
  computeLineDiff,
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
  type SerializedWorkspaceFiles,
} from '../engine/serializer';
import { validateWorkspace } from '../engine/validator';
import { ID_PATTERN, WORKSPACE_FILE_PATHS } from '../schema/constants';
import type {
  Cardinality,
  ColumnConstraint,
  Entity,
  EntityKind,
  EntityMember,
  MemberKind,
  Relation,
  RelationKind,
  ValidationReport,
  WorkspaceState,
} from '../schema/types';
import {
  JSON_RPC_ERROR,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  isPlainObject,
  makeErrorResponse,
  makeSuccessResponse,
  makeToolJsonResult,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpResourceContent,
  type McpResourceDefinition,
  type McpToolCallResult,
  type McpToolDefinition,
  type McpWorkspaceHost,
} from './protocol';

export interface ArchMcpServerOptions {
  readOnly?: boolean;
}

interface LoadedWorkspaceContext {
  rootDir: string;
  rawFiles: Record<string, string>;
  workspace: WorkspaceState;
  rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'>;
  report: ValidationReport;
}

const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set([
  'domain',
  'gateway',
  'service',
  'component',
  'database',
  'cache',
  'queue',
  'table',
  'external',
]);

const VALID_RELATION_KINDS: ReadonlySet<string> = new Set([
  'sync',
  'async',
  'data_rw',
  'foreign_key',
  'depends',
]);

const VALID_CARDINALITIES: ReadonlySet<string> = new Set([
  '1:1',
  '1:N',
  'N:1',
  'N:M',
]);

const VALID_MEMBER_KINDS: ReadonlySet<string> = new Set([
  'endpoint',
  'topic',
  'column',
]);

const VALID_COLUMN_CONSTRAINTS: ReadonlySet<string> = new Set([
  'PK',
  'FK',
  'NN',
  'UQ',
  'IDX',
]);

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isEntityKind(value: unknown): value is EntityKind {
  return typeof value === 'string' && VALID_ENTITY_KINDS.has(value);
}

function isRelationKind(value: unknown): value is RelationKind {
  return typeof value === 'string' && VALID_RELATION_KINDS.has(value);
}

function isCardinality(value: unknown): value is Cardinality {
  return typeof value === 'string' && VALID_CARDINALITIES.has(value);
}

function isMemberKind(value: unknown): value is MemberKind {
  return typeof value === 'string' && VALID_MEMBER_KINDS.has(value);
}

function isColumnConstraint(value: unknown): value is ColumnConstraint {
  return typeof value === 'string' && VALID_COLUMN_CONSTRAINTS.has(value);
}

function createEmptyEntity(id: string, kind: EntityKind, name: string): Entity {
  switch (kind) {
    case 'domain':
      return { id, kind: 'domain', name };
    case 'gateway':
      return { id, kind: 'gateway', name };
    case 'service':
      return { id, kind: 'service', name };
    case 'component':
      return { id, kind: 'component', name };
    case 'database':
      return { id, kind: 'database', name };
    case 'cache':
      return { id, kind: 'cache', name };
    case 'queue':
      return { id, kind: 'queue', name };
    case 'table':
      return { id, kind: 'table', name };
    case 'external':
      return { id, kind: 'external', name };
  }
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' ? v : undefined;
}

function readOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  return typeof v === 'boolean' ? v : undefined;
}

function readOptionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key];
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push(item.trim());
    }
  }
  return out;
}

function parseMembersInput(raw: unknown): EntityMember[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const members: EntityMember[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    const kindRaw = item['kind'];
    if (id === '' || name === '' || !isMemberKind(kindRaw)) continue;
    const member: EntityMember = { id, name, kind: kindRaw };
    if (typeof item['dataType'] === 'string' && item['dataType'].trim() !== '') {
      member.dataType = item['dataType'].trim();
    }
    if (typeof item['defaultValue'] === 'string' && item['defaultValue'].trim() !== '') {
      member.defaultValue = item['defaultValue'].trim();
    }
    if (typeof item['description'] === 'string' && item['description'].trim() !== '') {
      member.description = item['description'].trim();
    }
    if (Array.isArray(item['constraints'])) {
      const cons: ColumnConstraint[] = [];
      for (const c of item['constraints']) {
        if (isColumnConstraint(c) && !cons.includes(c)) {
          cons.push(c);
        }
      }
      if (cons.length > 0) member.constraints = cons;
    }
    members.push(member);
  }
  return members;
}

/**
 * 沿 parentId 向上收集祖先链（严格维护 visited 防环保护）
 */
function collectAncestors(
  entityId: string,
  entities: Record<string, Entity>,
): Array<{ id: string; kind: EntityKind; name: string }> {
  const chain: Array<{ id: string; kind: EntityKind; name: string }> = [];
  const visited = new Set<string>([entityId]);
  let curr: string | undefined = entities[entityId]?.parentId;

  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const parentEnt: Entity | undefined = entities[curr];
    if (parentEnt === undefined) break;
    chain.push({ id: parentEnt.id, kind: parentEnt.kind, name: parentEnt.name });
    curr = parentEnt.parentId;
  }

  return chain;
}

function buildUnifiedDiffSnippet(before: string, after: string, maxLines = 80): string[] {
  const diff = computeLineDiff(before, after);
  const changed = diff.filter((item) => item.type !== 'context');
  const lines = changed.slice(0, maxLines).map((item) => {
    const prefix = item.type === 'add' ? '+' : '-';
    return `${prefix}${item.line}`;
  });
  if (changed.length > maxLines) {
    lines.push(`... (${changed.length - maxLines} more changed lines)`);
  }
  return lines;
}

function buildToolDefinitions(readOnly: boolean): McpToolDefinition[] {
  const readTools: McpToolDefinition[] = [
    {
      name: 'arch_get_summary',
      description:
        'Read the high-level architecture topology summary of the local .arch/ workspace: metadata, entity counts by kind, views, business flows, and current contract lint health.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'arch_query_entities',
      description:
        'Search and filter semantic entities (services, gateways, databases, caches, queues, tables, domains) in .arch/model/. Use before modifying code to understand system boundaries and APIs.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: [
              'domain',
              'gateway',
              'service',
              'component',
              'database',
              'cache',
              'queue',
              'table',
              'external',
            ],
            description: 'Optional EntityKind filter.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parentId filter (e.g. a domain or database entity id).',
          },
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring matching id, name, tech, or summary.',
          },
          includeMembers: {
            type: 'boolean',
            description: 'Include endpoints, topics, and table columns (default: true).',
          },
          includeRelations: {
            type: 'boolean',
            description: 'Include incident relation summaries per matched entity (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_entity_context',
      description:
        'Inspect the complete 1-hop neighborhood of a specific entity: ancestors, children, endpoints/columns/topics, incoming & outgoing relations, and participating business flows.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact Entity.id (e.g. svc_order, db_order_pg, tbl_orders).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_er_schema',
      description:
        'Read ER database tables, columns (dataType, PK/FK/NN/UQ/IDX constraints, defaultValue), and foreign-key relationships across .arch/model/schemas.yaml and relations.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          databaseId: {
            type: 'string',
            description: 'Optional database entity id (parentId of tables).',
          },
          tableName: {
            type: 'string',
            description: 'Optional case-insensitive substring filter on table name or id.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_flow_trace',
      description:
        'Read ordered end-to-end business flows (Flow Lens) with resolved source -> target entities, protocols, branches, and notes.',
      inputSchema: {
        type: 'object',
        properties: {
          flowId: {
            type: 'string',
            description: 'Optional Flow.id. Omit to list all flows with their ordered steps.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_validate_and_drift',
      description:
        'Run contract Lint validation (Hard Errors / Soft Warnings) and optional Architecture Drift Detection against Docker Compose and/or OpenAPI/Protobuf specs.',
      inputSchema: {
        type: 'object',
        properties: {
          composeYaml: {
            type: 'string',
            description: 'Optional inline docker-compose.yml content to compare against the model.',
          },
          composeFilePath: {
            type: 'string',
            description: 'Optional repo-relative path to a docker-compose.yml file (e.g. docker-compose.yml).',
          },
          apiContractEntityId: {
            type: 'string',
            description: 'Optional target Entity.id when checking OpenAPI/Protobuf contract drift.',
          },
          apiContractText: {
            type: 'string',
            description: 'Optional inline OpenAPI 3.x YAML/JSON or Protobuf contract text.',
          },
          apiContractFilePath: {
            type: 'string',
            description: 'Optional repo-relative path to an OpenAPI or .proto file.',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  if (readOnly) {
    return readTools;
  }

  const writeTools: McpToolDefinition[] = [
    {
      name: 'arch_upsert_entity',
      description:
        'Create or update a semantic entity in .arch/model/ (entities.yaml or schemas.yaml). Strictly preserves Model/View isolation (never modifies views/*.view.yaml), blocks writes on any Hard Error, and supports dryRun diff preview.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Stable snake_case id matching ^[a-z][a-z0-9_]{1,63}$ (e.g. svc_notification).',
          },
          kind: {
            type: 'string',
            enum: [
              'domain',
              'gateway',
              'service',
              'component',
              'database',
              'cache',
              'queue',
              'table',
              'external',
            ],
          },
          name: {
            type: 'string',
            description: 'Human-readable entity name.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parent Entity.id (domain or database).',
          },
          summary: {
            type: 'string',
            description: 'Short architectural summary.',
          },
          tech: {
            type: 'array',
            items: { type: 'string' },
            description: 'Technology tags (e.g. ["Go 1.23", "gRPC"]).',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
          },
          members: {
            type: 'array',
            description: 'Optional full replacement list of EntityMember items (endpoint / topic / column).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                kind: { type: 'string', enum: ['endpoint', 'topic', 'column'] },
                dataType: { type: 'string' },
                constraints: {
                  type: 'array',
                  items: { type: 'string', enum: ['PK', 'FK', 'NN', 'UQ', 'IDX'] },
                },
                defaultValue: { type: 'string' },
                description: { type: 'string' },
              },
              required: ['id', 'name', 'kind'],
            },
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate and return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id', 'kind', 'name'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_relation',
      description:
        'Create or update a semantic relation in .arch/model/relations.yaml. Strictly validates endpoints (blocks dangling references with Hard Error), never modifies views/*.view.yaml, and supports dryRun diff preview.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Stable snake_case relation id matching ^[a-z][a-z0-9_]{1,63}$ (e.g. rel_order_notify).',
          },
          kind: {
            type: 'string',
            enum: ['sync', 'async', 'data_rw', 'foreign_key', 'depends'],
          },
          sourceEntityId: {
            type: 'string',
            description: 'Source Entity.id.',
          },
          sourceMemberId: {
            type: 'string',
            description: 'Optional source EntityMember.id (for column-level FK or endpoint binding).',
          },
          targetEntityId: {
            type: 'string',
            description: 'Target Entity.id.',
          },
          targetMemberId: {
            type: 'string',
            description: 'Optional target EntityMember.id.',
          },
          protocol: {
            type: 'string',
            description: 'Optional protocol label (e.g. gRPC, REST, Kafka, SQL).',
          },
          label: {
            type: 'string',
            description: 'Short edge label.',
          },
          cardinality: {
            type: 'string',
            enum: ['1:1', '1:N', 'N:1', 'N:M'],
          },
          description: {
            type: 'string',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate and return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id', 'kind', 'sourceEntityId', 'targetEntityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_import_docker_compose',
      description:
        'Non-destructively import services and dependencies from docker-compose.yml into .arch/model/ (reusing existing Entity.id and coordinates). Defaults to modelOnly=true to avoid touching views/*.view.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          composeYaml: {
            type: 'string',
            description: 'Inline docker-compose.yml content.',
          },
          composeFilePath: {
            type: 'string',
            description: 'Repo-relative path to docker-compose.yml (used if composeYaml is omitted).',
          },
          targetViewId: {
            type: 'string',
            description: 'Optional architecture view id when modelOnly is false.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only commit changes to model/*.yaml and keep views/*.view.yaml untouched.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return import summary & YAML diff without writing to disk.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_sync_sql_ddl',
      description:
        'Non-destructively sync PostgreSQL CREATE TABLE / CREATE INDEX DDL into .arch/model/schemas.yaml and relations.yaml under a target database entity, reusing existing table Entity.id.',
      inputSchema: {
        type: 'object',
        properties: {
          databaseEntityId: {
            type: 'string',
            description: 'Target database Entity.id (e.g. db_order_pg).',
          },
          sql: {
            type: 'string',
            description: 'Inline PostgreSQL DDL text.',
          },
          sqlFilePath: {
            type: 'string',
            description: 'Repo-relative path to a .sql file (used if sql is omitted).',
          },
          erViewId: {
            type: 'string',
            description: 'Optional ER view id when modelOnly is false.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only write model/*.yaml and keep views/*.view.yaml untouched.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return sync summary & YAML diff without writing to disk.',
          },
        },
        required: ['databaseEntityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_review_candidates',
      description:
        'Accept or reject pending candidates from .arch/staging/candidates.yaml and merge accepted entities/members/relations into formal .arch/model/*.yaml (guarded by Hard Error validation).',
      inputSchema: {
        type: 'object',
        properties: {
          acceptIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific candidate IDs to accept (or pass ["all"] / ["high"]).',
          },
          rejectIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific candidate IDs to reject.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only write model/*.yaml and staging/candidates.yaml without touching views/*.view.yaml.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview changes without writing to disk.',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  const scanTool: McpToolDefinition = {
    name: 'arch_scan_repo',
    description:
      'Scan repository engineering assets (Kubernetes manifests, Docker Compose, OpenAPI, Protobuf, PostgreSQL DDL via .arch/sources.yaml or heuristic discovery), compute architecture drift, and stage confidence-scored candidates into .arch/staging/candidates.yaml without modifying formal model/*.yaml.',
    inputSchema: {
      type: 'object',
      properties: {
        writeStaging: {
          type: 'boolean',
          description: 'If true (default in read-write mode), write .arch/staging/candidates.yaml while leaving formal model/*.yaml clean.',
        },
      },
      additionalProperties: false,
    },
  };

  return [...readTools, scanTool, ...writeTools];
}

const RESOURCE_DEFINITIONS: McpResourceDefinition[] = [
  {
    uri: 'arch://workspace/summary',
    name: 'Workspace Architecture Summary',
    description: 'Structured JSON summary of entities, relations, flows, views, and lint status.',
    mimeType: 'application/json',
  },
  {
    uri: 'arch://model/entities.yaml',
    name: 'Canonical Semantic Entities (model/entities.yaml)',
    description: 'Non-table semantic entities (domains, gateways, services, databases, caches, queues, externals).',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/schemas.yaml',
    name: 'Canonical ER Table Schemas (model/schemas.yaml)',
    description: 'Database table entities, columns, data types, constraints, and composite indexes.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/relations.yaml',
    name: 'Canonical Semantic Relations (model/relations.yaml)',
    description: 'Service dependencies, async message flows, data read/write links, and ER foreign keys.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/flows.yaml',
    name: 'Canonical Business Flows (model/flows.yaml)',
    description: 'Ordered end-to-end call chains (Flow Lens definitions).',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/adrs.yaml',
    name: 'Architecture Decision Records (model/adrs.yaml)',
    description: 'First-class ADRs recording architectural rationale, status, and linked entities/relations.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://staging/candidates.yaml',
    name: 'Staging Candidate Proposals (staging/candidates.yaml)',
    description: 'Confidence-scored candidate entities, endpoints, and dependencies discovered from repo assets awaiting human review.',
    mimeType: 'text/yaml',
  },
];

export class ArchMcpServer {
  private readonly host: McpWorkspaceHost;
  private readonly readOnly: boolean;

  constructor(host: McpWorkspaceHost, options: ArchMcpServerOptions = {}) {
    this.host = host;
    this.readOnly = options.readOnly === true;
  }

  public getTools(): McpToolDefinition[] {
    return buildToolDefinitions(this.readOnly);
  }

  public getResources(): McpResourceDefinition[] {
    return RESOURCE_DEFINITIONS;
  }

  /**
   * 处理单条 JSON-RPC 2.0 请求。
   * 对无 `id` 的 JSON-RPC Notification 返回 `null`（协议要求不输出任何响应）。
   */
  public async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const isNotification = req.id === undefined;
    const responseId = req.id ?? null;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: MCP_SERVER_NAME,
              version: MCP_SERVER_VERSION,
            },
          });
        }

        case 'ping': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {});
        }

        case 'tools/list': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            tools: this.getTools(),
          });
        }

        case 'tools/call': {
          if (isNotification) return null;
          const params = req.params ?? {};
          const toolName = typeof params['name'] === 'string' ? params['name'] : '';
          const rawArgs = params['arguments'];
          const args = isPlainObject(rawArgs) ? rawArgs : {};
          if (toolName === '') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              'Missing required parameter: name',
            );
          }
          const result = await this.callTool(toolName, args);
          return makeSuccessResponse(responseId, result);
        }

        case 'resources/list': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            resources: this.getResources(),
          });
        }

        case 'resources/read': {
          if (isNotification) return null;
          const params = req.params ?? {};
          const uri = typeof params['uri'] === 'string' ? params['uri'] : '';
          if (uri === '') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              'Missing required parameter: uri',
            );
          }
          const content = await this.readResource(uri);
          if (content === null) {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              `Unknown resource URI: ${uri}`,
            );
          }
          return makeSuccessResponse(responseId, {
            contents: [content],
          });
        }

        default: {
          if (isNotification) return null;
          return makeErrorResponse(
            responseId,
            JSON_RPC_ERROR.METHOD_NOT_FOUND,
            `Method not found: ${req.method}`,
          );
        }
      }
    } catch (err) {
      if (isNotification) return null;
      const msg = err instanceof Error ? err.message : String(err);
      return makeErrorResponse(responseId, JSON_RPC_ERROR.INTERNAL_ERROR, msg);
    }
  }

  private async loadContext(): Promise<LoadedWorkspaceContext> {
    const loaded = await this.host.loadWorkspaceFiles();
    const { workspace, rawEntityFileSource, diagnostics } =
      deserializeWorkspaceWithDiagnostics(loaded.files);
    const report = validateWorkspace(workspace, {
      rawEntityFileSource,
      extraDiagnostics: diagnostics,
    });
    return {
      rootDir: loaded.rootDir,
      rawFiles: loaded.files,
      workspace,
      rawEntityFileSource,
      report,
    };
  }

  private buildSummaryObject(ctx: LoadedWorkspaceContext): Record<string, unknown> {
    const entityCountsByKind: Record<string, number> = {};
    for (const ent of Object.values(ctx.workspace.model.entities)) {
      entityCountsByKind[ent.kind] = (entityCountsByKind[ent.kind] ?? 0) + 1;
    }

    const views = Object.values(ctx.workspace.views)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((v) => ({
        id: v.id,
        name: v.name,
        kind: v.kind,
        nodeCount: Object.keys(v.nodes).length,
      }));

    const flows = Object.values(ctx.workspace.model.flows)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((f) => ({
        id: f.id,
        name: f.name,
        criticality: f.criticality ?? null,
        stepCount: f.steps.length,
      }));

    return {
      rootDir: ctx.rootDir,
      workspace: ctx.workspace.config,
      readOnly: this.readOnly,
      counts: {
        entities: Object.keys(ctx.workspace.model.entities).length,
        relations: Object.keys(ctx.workspace.model.relations).length,
        flows: flows.length,
        adrs: Object.keys(ctx.workspace.model.adrs ?? {}).length,
        overlays: Object.keys(ctx.workspace.model.overlays ?? {}).length,
        views: views.length,
        byEntityKind: entityCountsByKind,
      },
      overlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
      views,
      flows,
      lint: {
        errorCount: ctx.report.errors.length,
        warningCount: ctx.report.warnings.length,
        errors: ctx.report.errors,
        warnings: ctx.report.warnings,
      },
    };
  }

  private async readResource(uri: string): Promise<McpResourceContent | null> {
    const ctx = await this.loadContext();
    if (uri === 'arch://workspace/summary') {
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(this.buildSummaryObject(ctx), null, 2),
      };
    }

    const uriToPath: Record<string, string> = {
      'arch://model/entities.yaml': WORKSPACE_FILE_PATHS.ENTITIES,
      'arch://model/schemas.yaml': WORKSPACE_FILE_PATHS.SCHEMAS,
      'arch://model/relations.yaml': WORKSPACE_FILE_PATHS.RELATIONS,
      'arch://model/flows.yaml': WORKSPACE_FILE_PATHS.FLOWS,
      'arch://model/adrs.yaml': WORKSPACE_FILE_PATHS.ADRS,
      'arch://staging/candidates.yaml': WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
    };

    const relPath = uriToPath[uri];
    if (relPath === undefined) return null;

    const canonical = serializeWorkspace(ctx.workspace);
    const content = ctx.rawFiles[relPath] ?? canonical[relPath] ?? '';
    return {
      uri,
      mimeType: 'text/yaml',
      text: content,
    };
  }

  private async callTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    switch (toolName) {
      case 'arch_get_summary':
        return this.toolGetSummary();
      case 'arch_query_entities':
        return this.toolQueryEntities(args);
      case 'arch_get_entity_context':
        return this.toolGetEntityContext(args);
      case 'arch_get_er_schema':
        return this.toolGetErSchema(args);
      case 'arch_get_flow_trace':
        return this.toolGetFlowTrace(args);
      case 'arch_validate_and_drift':
        return this.toolValidateAndDrift(args);
      case 'arch_upsert_entity':
        return this.toolUpsertEntity(args);
      case 'arch_upsert_relation':
        return this.toolUpsertRelation(args);
      case 'arch_import_docker_compose':
        return this.toolImportDockerCompose(args);
      case 'arch_sync_sql_ddl':
        return this.toolSyncSqlDdl(args);
      case 'arch_scan_repo':
        return this.toolScanRepo(args);
      case 'arch_review_candidates':
        return this.toolReviewCandidates(args);
      default:
        return makeToolJsonResult(
          { error: `Unknown tool: ${toolName}` },
          true,
        );
    }
  }

  private async toolGetSummary(): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    return makeToolJsonResult(this.buildSummaryObject(ctx));
  }

  private async toolQueryEntities(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const kindFilter = args['kind'];
    const parentFilter = readOptionalString(args, 'parentId');
    const queryRaw = readOptionalString(args, 'query')?.trim().toLowerCase();
    const includeMembers = readOptionalBoolean(args, 'includeMembers') ?? true;
    const includeRelations = readOptionalBoolean(args, 'includeRelations') ?? false;

    const allRelations = Object.values(ctx.workspace.model.relations);
    const matched = Object.values(ctx.workspace.model.entities)
      .filter((ent) => {
        if (kindFilter !== undefined && (!isEntityKind(kindFilter) || ent.kind !== kindFilter)) {
          return false;
        }
        if (parentFilter !== undefined && ent.parentId !== parentFilter) {
          return false;
        }
        if (queryRaw !== undefined && queryRaw !== '') {
          const hay = [
            ent.id,
            ent.name,
            ent.summary ?? '',
            ...(ent.tech ?? []),
            ...(ent.tags ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(queryRaw)) return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((ent) => {
        const record: Record<string, unknown> = {
          id: ent.id,
          kind: ent.kind,
          name: ent.name,
          parentId: ent.parentId ?? null,
          summary: ent.summary ?? null,
          tech: ent.tech ?? [],
          tags: ent.tags ?? [],
        };
        if (includeMembers) {
          record['members'] = ent.members ?? [];
        }
        if (includeRelations) {
          record['outgoing'] = allRelations
            .filter((r) => r.source.entityId === ent.id)
            .map((r) => ({
              id: r.id,
              kind: r.kind,
              to: r.target.entityId,
              protocol: r.protocol ?? null,
              label: r.label ?? null,
            }));
          record['incoming'] = allRelations
            .filter((r) => r.target.entityId === ent.id)
            .map((r) => ({
              id: r.id,
              kind: r.kind,
              from: r.source.entityId,
              protocol: r.protocol ?? null,
              label: r.label ?? null,
            }));
        }
        return record;
      });

    return makeToolJsonResult({
      count: matched.length,
      entities: matched,
    });
  }

  private async toolGetEntityContext(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const entityId = readOptionalString(args, 'entityId')?.trim() ?? '';
    if (entityId === '') {
      return makeToolJsonResult({ error: 'entityId is required' }, true);
    }

    const ctx = await this.loadContext();
    const entity = ctx.workspace.model.entities[entityId];
    if (entity === undefined) {
      return makeToolJsonResult(
        {
          error: `Entity not found: ${entityId}`,
          availableEntityIds: Object.keys(ctx.workspace.model.entities).sort(compareAscii),
        },
        true,
      );
    }

    const ancestors = collectAncestors(entity.id, ctx.workspace.model.entities);
    const children = Object.values(ctx.workspace.model.entities)
      .filter((e) => e.parentId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((e) => ({ id: e.id, kind: e.kind, name: e.name }));

    const outgoing = Object.values(ctx.workspace.model.relations)
      .filter((r) => r.source.entityId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => ({
        ...r,
        targetName: ctx.workspace.model.entities[r.target.entityId]?.name ?? null,
      }));

    const incoming = Object.values(ctx.workspace.model.relations)
      .filter((r) => r.target.entityId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => ({
        ...r,
        sourceName: ctx.workspace.model.entities[r.source.entityId]?.name ?? null,
      }));

    const incidentRelationIds = new Set<string>([
      ...outgoing.map((r) => r.id),
      ...incoming.map((r) => r.id),
    ]);

    const participatingFlows = Object.values(ctx.workspace.model.flows)
      .filter((f) => f.steps.some((s) => incidentRelationIds.has(s.relationId)))
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((f) => ({
        id: f.id,
        name: f.name,
        criticality: f.criticality ?? null,
        matchingStepOrders: f.steps
          .filter((s) => incidentRelationIds.has(s.relationId))
          .map((s) => s.order),
      }));

    const linkedAdrs = Object.values(ctx.workspace.model.adrs ?? {})
      .filter(
        (adr) =>
          (adr.entityIds?.includes(entity.id) ?? false) ||
          (adr.relationIds?.some((rid) => incidentRelationIds.has(rid)) ?? false),
      )
      .sort((a, b) => compareAscii(a.id, b.id));

    return makeToolJsonResult({
      entity,
      ancestors,
      children,
      outgoingRelations: outgoing,
      incomingRelations: incoming,
      participatingFlows,
      adrs: linkedAdrs,
    });
  }

  private async toolGetErSchema(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const databaseId = readOptionalString(args, 'databaseId')?.trim();
    const tableNameFilter = readOptionalString(args, 'tableName')?.trim().toLowerCase();

    const tables = Object.values(ctx.workspace.model.entities)
      .filter((ent) => {
        if (ent.kind !== 'table') return false;
        if (databaseId !== undefined && databaseId !== '' && ent.parentId !== databaseId) {
          return false;
        }
        if (
          tableNameFilter !== undefined &&
          tableNameFilter !== '' &&
          !ent.name.toLowerCase().includes(tableNameFilter) &&
          !ent.id.toLowerCase().includes(tableNameFilter)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.id, b.id));

    const tableIdSet = new Set(tables.map((t) => t.id));
    const foreignKeys = Object.values(ctx.workspace.model.relations)
      .filter(
        (r) =>
          r.kind === 'foreign_key' &&
          (tableIdSet.has(r.source.entityId) || tableIdSet.has(r.target.entityId)),
      )
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => {
        const srcTbl = ctx.workspace.model.entities[r.source.entityId];
        const tgtTbl = ctx.workspace.model.entities[r.target.entityId];
        const srcCol = srcTbl?.members?.find((m) => m.id === r.source.memberId);
        const tgtCol = tgtTbl?.members?.find((m) => m.id === r.target.memberId);
        return {
          relationId: r.id,
          sourceTable: srcTbl?.name ?? r.source.entityId,
          sourceTableId: r.source.entityId,
          sourceColumn: srcCol?.name ?? r.source.memberId ?? null,
          targetTable: tgtTbl?.name ?? r.target.entityId,
          targetTableId: r.target.entityId,
          targetColumn: tgtCol?.name ?? r.target.memberId ?? null,
          cardinality: r.cardinality ?? null,
          label: r.label ?? null,
        };
      });

    return makeToolJsonResult({
      tableCount: tables.length,
      tables: tables.map((t) => ({
        id: t.id,
        name: t.name,
        databaseId: t.parentId ?? null,
        summary: t.summary ?? null,
        spec: t.spec ?? {},
        columns: (t.members ?? []).filter((m) => m.kind === 'column'),
      })),
      foreignKeys,
    });
  }

  private async toolGetFlowTrace(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const flowId = readOptionalString(args, 'flowId')?.trim();

    const flows =
      flowId !== undefined && flowId !== ''
        ? ctx.workspace.model.flows[flowId] !== undefined
          ? [ctx.workspace.model.flows[flowId]]
          : []
        : Object.values(ctx.workspace.model.flows).sort((a, b) => compareAscii(a.id, b.id));

    if (flowId !== undefined && flowId !== '' && flows.length === 0) {
      return makeToolJsonResult(
        {
          error: `Flow not found: ${flowId}`,
          availableFlowIds: Object.keys(ctx.workspace.model.flows).sort(compareAscii),
        },
        true,
      );
    }

    const traces = flows.map((flow) => ({
      id: flow.id,
      name: flow.name,
      category: flow.category ?? null,
      criticality: flow.criticality ?? null,
      trigger: flow.trigger ?? null,
      description: flow.description ?? null,
      steps: [...flow.steps]
        .sort((a, b) => a.order - b.order)
        .map((step) => {
          const rel = ctx.workspace.model.relations[step.relationId];
          const fromEnt = rel !== undefined ? ctx.workspace.model.entities[rel.source.entityId] : undefined;
          const toEnt = rel !== undefined ? ctx.workspace.model.entities[rel.target.entityId] : undefined;
          return {
            order: step.order,
            branch: step.branch ?? 'main',
            memberId: step.memberId ?? null,
            loop: step.loop ?? null,
            condition: step.condition ?? null,
            payloadSummary: step.payloadSummary ?? null,
            note: step.note ?? null,
            relationId: step.relationId,
            relationKind: rel?.kind ?? null,
            protocol: rel?.protocol ?? null,
            label: rel?.label ?? null,
            from: fromEnt !== undefined ? { id: fromEnt.id, name: fromEnt.name } : null,
            to: toEnt !== undefined ? { id: toEnt.id, name: toEnt.name } : null,
          };
        }),
    }));

    return makeToolJsonResult({
      count: traces.length,
      flows: traces,
    });
  }

  private async resolveRepoText(
    inlineText: string | undefined,
    repoFilePath: string | undefined,
  ): Promise<{ text?: string; error?: string }> {
    if (inlineText !== undefined && inlineText.trim() !== '') {
      return { text: inlineText };
    }
    if (repoFilePath !== undefined && repoFilePath.trim() !== '') {
      if (this.host.readRepoFile === undefined) {
        return { error: 'Host does not support reading repository files by path' };
      }
      const content = await this.host.readRepoFile(repoFilePath.trim());
      if (content === null) {
        return { error: `Repository file not found or unreadable: ${repoFilePath}` };
      }
      return { text: content };
    }
    return {};
  }

  private async toolValidateAndDrift(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const composeRes = await this.resolveRepoText(
      readOptionalString(args, 'composeYaml'),
      readOptionalString(args, 'composeFilePath'),
    );
    if (composeRes.error !== undefined) {
      return makeToolJsonResult({ error: composeRes.error }, true);
    }

    const contractRes = await this.resolveRepoText(
      readOptionalString(args, 'apiContractText'),
      readOptionalString(args, 'apiContractFilePath'),
    );
    if (contractRes.error !== undefined) {
      return makeToolJsonResult({ error: contractRes.error }, true);
    }

    const driftInput: DriftCheckInput = {};
    if (composeRes.text !== undefined) {
      driftInput.composeYaml = composeRes.text;
    }
    const apiEntityId = readOptionalString(args, 'apiContractEntityId')?.trim();
    if (contractRes.text !== undefined && apiEntityId !== undefined && apiEntityId !== '') {
      const formatRaw = readOptionalString(args, 'apiContractFormat');
      const apiContract: {
        entityId: string;
        content: string;
        format?: ApiContractFormat;
      } = {
        entityId: apiEntityId,
        content: contractRes.text,
      };
      if (formatRaw === 'openapi' || formatRaw === 'protobuf') {
        apiContract.format = formatRaw;
      }
      driftInput.apiContract = apiContract;
    }

    const hasDriftInput =
      driftInput.composeYaml !== undefined || driftInput.apiContract !== undefined;
    const driftReport = hasDriftInput
      ? detectArchitectureDrift(ctx.workspace, driftInput)
      : null;

    return makeToolJsonResult({
      lint: {
        ok: ctx.report.errors.length === 0,
        errorCount: ctx.report.errors.length,
        warningCount: ctx.report.warnings.length,
        errors: ctx.report.errors,
        warnings: ctx.report.warnings,
      },
      drift: driftReport,
    });
  }

  /**
   * 受控写盘核心：
   * 1. 先执行全量契约校验，存在任意 E_* Hard Error 立即硬阻断写盘。
   * 2. 计算确定性 YAML 序列化结果，仅针对有实际变更且允许写入的目标文件落盘。
   * 3. 严格执行 Model/View 物理隔离：modelOnly=true 时绝不写入任何 views/*.view.yaml。
   */
  private async commitWorkspaceMutation(
    ctx: LoadedWorkspaceContext,
    nextWorkspace: WorkspaceState,
    options: {
      dryRun: boolean;
      modelOnly: boolean;
    },
  ): Promise<{
    ok: boolean;
    dryRun: boolean;
    writtenFiles: string[];
    diffs: Record<string, string[]>;
    lint: {
      errorCount: number;
      warningCount: number;
      errors: ValidationReport['errors'];
      warnings: ValidationReport['warnings'];
    };
  }> {
    const nextReport = validateWorkspace(nextWorkspace);
    if (nextReport.errors.length > 0) {
      return {
        ok: false,
        dryRun: options.dryRun,
        writtenFiles: [],
        diffs: {},
        lint: {
          errorCount: nextReport.errors.length,
          warningCount: nextReport.warnings.length,
          errors: nextReport.errors,
          warnings: nextReport.warnings,
        },
      };
    }

    const prevCanonical: SerializedWorkspaceFiles = serializeWorkspace(ctx.workspace);
    const nextCanonical: SerializedWorkspaceFiles = serializeWorkspace(nextWorkspace);

    const writtenFiles: string[] = [];
    const diffs: Record<string, string[]> = {};

    for (const relPath of Object.keys(nextCanonical).sort(compareAscii)) {
      if (options.modelOnly && !relPath.startsWith('model/')) {
        continue;
      }
      const nextContent = nextCanonical[relPath];
      if (nextContent === undefined) continue;
      const prevCanonicalContent = prevCanonical[relPath];
      // 仅对语义内容真正变化的文件写入，避免改写未动文件的手工格式
      if (prevCanonicalContent === nextContent && ctx.rawFiles[relPath] !== undefined) {
        continue;
      }
      const beforeForDiff = ctx.rawFiles[relPath] ?? prevCanonicalContent ?? '';
      diffs[relPath] = buildUnifiedDiffSnippet(beforeForDiff, nextContent);
      writtenFiles.push(relPath);
      if (!options.dryRun) {
        await this.host.writeWorkspaceFileAtomic(relPath, nextContent);
      }
    }

    return {
      ok: true,
      dryRun: options.dryRun,
      writtenFiles,
      diffs,
      lint: {
        errorCount: nextReport.errors.length,
        warningCount: nextReport.warnings.length,
        errors: nextReport.errors,
        warnings: nextReport.warnings,
      },
    };
  }

  private async toolUpsertEntity(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const id = readOptionalString(args, 'id')?.trim() ?? '';
    const name = readOptionalString(args, 'name')?.trim() ?? '';
    const kindRaw = args['kind'];
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    if (!ID_PATTERN.test(id)) {
      return makeToolJsonResult(
        { error: `Invalid Entity.id "${id}": must match ^[a-z][a-z0-9_]{1,63}$` },
        true,
      );
    }
    if (!isEntityKind(kindRaw)) {
      return makeToolJsonResult({ error: `Invalid EntityKind: ${String(kindRaw)}` }, true);
    }
    if (name === '') {
      return makeToolJsonResult({ error: 'Entity name must be non-empty' }, true);
    }

    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const existing = nextWorkspace.model.entities[id];
    const action = existing !== undefined ? 'updated' : 'created';

    const parentId = readOptionalString(args, 'parentId');
    const summary = readOptionalString(args, 'summary');
    const tech = readOptionalStringArray(args, 'tech');
    const tags = readOptionalStringArray(args, 'tags');
    const members = parseMembersInput(args['members']);

    const merged: Entity =
      existing !== undefined && existing.kind === kindRaw
        ? { ...structuredClone(existing), name }
        : createEmptyEntity(id, kindRaw, name);

    if (parentId !== undefined) {
      if (parentId.trim() === '') {
        delete merged.parentId;
      } else {
        merged.parentId = parentId.trim();
      }
    }
    if (summary !== undefined) {
      if (summary.trim() === '') {
        delete merged.summary;
      } else {
        merged.summary = summary.trim();
      }
    }
    if (tech !== undefined) {
      merged.tech = tech;
    }
    if (tags !== undefined) {
      merged.tags = tags;
    }
    if (members !== undefined) {
      merged.members = members;
    }

    nextWorkspace.model.entities[id] = merged;

    // 严格 Model/View 隔离：语义实体更新绝不写入任何 views/*.view.yaml
    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action,
      entityId: id,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolUpsertRelation(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const id = readOptionalString(args, 'id')?.trim() ?? '';
    const kindRaw = args['kind'];
    const sourceEntityId = readOptionalString(args, 'sourceEntityId')?.trim() ?? '';
    const targetEntityId = readOptionalString(args, 'targetEntityId')?.trim() ?? '';
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    if (!ID_PATTERN.test(id)) {
      return makeToolJsonResult(
        { error: `Invalid Relation.id "${id}": must match ^[a-z][a-z0-9_]{1,63}$` },
        true,
      );
    }
    if (!isRelationKind(kindRaw)) {
      return makeToolJsonResult({ error: `Invalid RelationKind: ${String(kindRaw)}` }, true);
    }
    if (sourceEntityId === '' || targetEntityId === '') {
      return makeToolJsonResult(
        { error: 'sourceEntityId and targetEntityId are required' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const srcEnt = ctx.workspace.model.entities[sourceEntityId];
    const tgtEnt = ctx.workspace.model.entities[targetEntityId];
    if (srcEnt === undefined) {
      return makeToolJsonResult(
        { error: `Write blocked: sourceEntityId "${sourceEntityId}" does not exist in model` },
        true,
      );
    }
    if (tgtEnt === undefined) {
      return makeToolJsonResult(
        { error: `Write blocked: targetEntityId "${targetEntityId}" does not exist in model` },
        true,
      );
    }

    const nextWorkspace = structuredClone(ctx.workspace);
    const existing = nextWorkspace.model.relations[id];
    const action = existing !== undefined ? 'updated' : 'created';

    const sourceMemberId = readOptionalString(args, 'sourceMemberId')?.trim();
    const targetMemberId = readOptionalString(args, 'targetMemberId')?.trim();
    const protocol = readOptionalString(args, 'protocol')?.trim();
    const label = readOptionalString(args, 'label')?.trim();
    const description = readOptionalString(args, 'description')?.trim();
    const cardinalityRaw = args['cardinality'];

    const relation: Relation = {
      id,
      kind: kindRaw,
      source:
        sourceMemberId !== undefined && sourceMemberId !== ''
          ? { entityId: sourceEntityId, memberId: sourceMemberId }
          : { entityId: sourceEntityId },
      target:
        targetMemberId !== undefined && targetMemberId !== ''
          ? { entityId: targetEntityId, memberId: targetMemberId }
          : { entityId: targetEntityId },
    };

    if (protocol !== undefined && protocol !== '') relation.protocol = protocol;
    if (label !== undefined && label !== '') relation.label = label;
    if (description !== undefined && description !== '') relation.description = description;
    if (isCardinality(cardinalityRaw)) relation.cardinality = cardinalityRaw;

    nextWorkspace.model.relations[id] = relation;

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action,
      relationId: id,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolImportDockerCompose(
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const composeRes = await this.resolveRepoText(
      readOptionalString(args, 'composeYaml'),
      readOptionalString(args, 'composeFilePath'),
    );
    if (composeRes.error !== undefined) {
      return makeToolJsonResult({ error: composeRes.error }, true);
    }
    if (composeRes.text === undefined) {
      return makeToolJsonResult(
        { error: 'Provide either composeYaml or composeFilePath' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const requestedViewId = readOptionalString(args, 'targetViewId')?.trim();
    const fallbackArchView =
      Object.values(ctx.workspace.views).find((v) => v.kind === 'architecture')?.id ??
      Object.keys(ctx.workspace.views)[0] ??
      'view_l1_context';
    const targetViewId =
      requestedViewId !== undefined && requestedViewId !== ''
        ? requestedViewId
        : fallbackArchView;

    const imported = importDockerComposeToWorkspace(
      ctx.workspace,
      targetViewId,
      composeRes.text,
    );

    const commit = await this.commitWorkspaceMutation(ctx, imported.workspace, {
      dryRun,
      modelOnly,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      parsedServiceCount: imported.parsedServices.length,
      addedEntities: imported.addedEntities,
      updatedEntities: imported.updatedEntities,
      addedRelations: imported.addedRelations,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolSyncSqlDdl(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const databaseEntityId = readOptionalString(args, 'databaseEntityId')?.trim() ?? '';
    if (databaseEntityId === '') {
      return makeToolJsonResult({ error: 'databaseEntityId is required' }, true);
    }

    const sqlRes = await this.resolveRepoText(
      readOptionalString(args, 'sql'),
      readOptionalString(args, 'sqlFilePath'),
    );
    if (sqlRes.error !== undefined) {
      return makeToolJsonResult({ error: sqlRes.error }, true);
    }
    if (sqlRes.text === undefined) {
      return makeToolJsonResult({ error: 'Provide either sql or sqlFilePath' }, true);
    }

    const ctx = await this.loadContext();
    if (ctx.workspace.model.entities[databaseEntityId] === undefined) {
      return makeToolJsonResult(
        { error: `Database entity not found: ${databaseEntityId}` },
        true,
      );
    }

    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const requestedErViewId = readOptionalString(args, 'erViewId')?.trim();
    const fallbackErView =
      Object.values(ctx.workspace.views).find((v) => v.kind === 'er')?.id ??
      Object.keys(ctx.workspace.views)[0] ??
      'view_l3_er_order';
    const erViewId =
      requestedErViewId !== undefined && requestedErViewId !== ''
        ? requestedErViewId
        : fallbackErView;

    const synced = syncSqlDdlToWorkspace(
      ctx.workspace,
      databaseEntityId,
      erViewId,
      sqlRes.text,
    );

    const commit = await this.commitWorkspaceMutation(ctx, synced.workspace, {
      dryRun,
      modelOnly,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      databaseEntityId,
      addedTables: synced.addedTables,
      updatedTables: synced.updatedTables,
      addedForeignKeys: synced.addedForeignKeys,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolScanRepo(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.host.listRepoFiles === undefined || this.host.readRepoFile === undefined) {
      return makeToolJsonResult(
        { error: 'Current MCP host does not support repository file enumeration.' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const listRepoFiles = this.host.listRepoFiles.bind(this.host);
    const readRepoFile = this.host.readRepoFile.bind(this.host);
    const assets = await collectRepoAssets(
      { listRepoFiles, readRepoFile },
      ctx.rawFiles[WORKSPACE_FILE_PATHS.SOURCES],
    );

    const existingStagingRaw = ctx.rawFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
    const existingStaging =
      existingStagingRaw !== undefined ? parseStagingDocument(existingStagingRaw) : null;

    const scanRes = scanAssetsToStaging(ctx.workspace, assets, existingStaging);
    const shouldWrite = !this.readOnly && (readOptionalBoolean(args, 'writeStaging') ?? true);

    if (shouldWrite) {
      await this.host.writeWorkspaceFileAtomic(
        WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        serializeStagingDocument(scanRes.staging),
      );
    }

    return makeToolJsonResult({
      writtenStaging: shouldWrite,
      stagingPath: WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
      summary: scanRes.summary,
      scannedFiles: scanRes.staging.scannedFiles,
      driftItems: scanRes.driftItems,
      candidates: scanRes.staging.candidates,
    });
  }

  private async toolReviewCandidates(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const rawStaging = ctx.rawFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
    const staging = rawStaging !== undefined ? parseStagingDocument(rawStaging) : null;
    if (staging === null) {
      return makeToolJsonResult(
        { error: 'No staging candidates found (.arch/staging/candidates.yaml). Run arch_scan_repo first.' },
        true,
      );
    }

    const acceptIds = readOptionalStringArray(args, 'acceptIds') ?? [];
    const rejectIds = readOptionalStringArray(args, 'rejectIds') ?? [];
    const decisions: CandidateDecisionInput[] = [];

    if (acceptIds.includes('all')) {
      for (const c of staging.candidates) {
        if (c.status === 'pending') decisions.push({ candidateId: c.id, decision: 'accept' });
      }
    } else if (acceptIds.includes('high')) {
      for (const c of staging.candidates) {
        if (c.status === 'pending' && c.confidence === 'high') {
          decisions.push({ candidateId: c.id, decision: 'accept' });
        }
      }
    } else {
      for (const id of acceptIds) {
        decisions.push({ candidateId: id, decision: 'accept' });
      }
    }
    for (const id of rejectIds) {
      decisions.push({ candidateId: id, decision: 'reject' });
    }

    if (decisions.length === 0) {
      return makeToolJsonResult({ error: 'Provide acceptIds or rejectIds' }, true);
    }

    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const applied = applyCandidateDecisions(ctx.workspace, staging, decisions);

    const commit = await this.commitWorkspaceMutation(ctx, applied.workspace, {
      dryRun,
      modelOnly,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    if (!dryRun) {
      await this.host.writeWorkspaceFileAtomic(
        WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        serializeStagingDocument(applied.staging),
      );
    }

    return makeToolJsonResult({
      acceptedCount: applied.acceptedCount,
      rejectedCount: applied.rejectedCount,
      appliedEntityIds: applied.appliedEntityIds,
      appliedRelationIds: applied.appliedRelationIds,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      lint: commit.lint,
    });
  }
}
