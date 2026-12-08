// ============================================================================
// Arch Workbench MCP Tool & Resource Schema Definitions
// Pure TypeScript — ZERO framework, DOM, or Node.js dependencies.
// ============================================================================

import type { McpResourceDefinition, McpToolDefinition } from './protocol';
import {
  evaluateToolAccess,
  type EffectiveProjectAccess,
  type McpPolicyConfig,
} from './policyEngine';
import { getToolMeta } from './toolCatalog';

const PROJECT_SELECTOR_SCHEMA: Record<string, unknown> = {
  type: 'string',
  description:
    'Optional project selector (registered project id, name, or local directory path) for multi-project Hub mode. Omit when bound to a single --workspace.',
};

function attachProjectProperty(tools: McpToolDefinition[]): McpToolDefinition[] {
  return tools.map((tool) => {
    const meta = getToolMeta(tool.name);
    if (meta?.globalScope === true) return tool;
    if (tool.inputSchema.properties['project'] !== undefined) return tool;
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          project: PROJECT_SELECTOR_SCHEMA,
        },
      },
    };
  });
}

export function buildToolDefinitions(readOnly: boolean): McpToolDefinition[] {
  const readTools: McpToolDefinition[] = [
    {
      name: 'arch_list_projects',
      description:
        'List all local ArchWeft projects visible and authorized for MCP access, including project IDs, root directories, effective permission levels, and topology metrics.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring matching project id, name, or rootDir.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_list_views',
      description:
        'List all canvas views (.arch/views/*.view.yaml) with kind, dataModelKind, displayMode, rootEntityId, defaultFlowId, and projected node IDs.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['architecture', 'er', 'flow'],
            description: 'Optional filter by view kind.',
          },
          includeNodes: {
            type: 'boolean',
            description: 'Include projected entity IDs and coordinates per view (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_summary',
      description:
        'Read the high-level architecture topology summary of the local .arch/ workspace: metadata, entity counts by kind, views, business flows, current contract lint health, and depth-aware architecture completeness hints (compact | standard | detailed).',
      inputSchema: {
        type: 'object',
        properties: {
          depth: {
            type: 'string',
            enum: ['compact', 'standard', 'detailed'],
            description:
              'Optional target modeling depth for completeness hints: compact (L1 + ER + 1-2 main flows), standard (L1 + L2 + P0 L3 + core flows, default from MCP settings), or detailed (exhaustive L1/L2/L3 + full endpoint coverage + flow control details + rules).',
          },
        },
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
              'cache_key',
              'event_schema',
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
      name: 'arch_get_data_models',
      description:
        'Read all multi-model data schemas in .arch/model/schemas.yaml (relational tables, Redis cache_key specs/TTLs, and MQ event_schema topic contracts) plus cross-storage data lineage relations (foreign_key, Redis cache-aside data_rw, CDC/Outbox async).',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['table', 'cache_key', 'event_schema'],
            description: 'Optional filter by data schema entity kind.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parent storage Entity.id (database, cache, or queue).',
          },
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring matching id, name, keyPattern, or topicName.',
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
        'Run contract Lint validation (Hard Errors / Soft Warnings), raw YAML text health checks (UTF-8 BOM, U+FFFD replacement chars, NUL bytes, double-encoding mojibake, overly long lines), optional Architecture Drift Detection against Docker Compose and/or OpenAPI/Protobuf specs, and Architecture Completeness Hints.',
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
          apiContractFormat: {
            type: 'string',
            enum: ['openapi', 'protobuf'],
            description: 'Optional explicit format override (openapi | protobuf).',
          },
          depth: {
            type: 'string',
            enum: ['compact', 'standard', 'detailed'],
            description:
              'Optional target modeling depth for completeness hints: compact | standard | detailed (defaults to MCP runtime defaultModelingDepth).',
          },
          maxLineLength: {
            type: 'number',
            description: 'Optional max recommended line length for YAML text health checks (default: 500).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_lint_canvas',
      description:
        'Run pre-render canvas readability lint across one or all views (architecture, ER, AND sequence flow views): detects overlapping cards (W_CANVAS_NODE_OVERLAP), edges penetrating third-party cards (W_CANVAS_EDGE_CROSSES_CARD), colliding edge labels (W_CANVAS_LABEL_OVERLAP), coordinate outliers (W_CANVAS_NODE_OUTLIER), overcrowded/mixed L1 views (W_CANVAS_L1_OVERCROWDED), and sequence diagram defects (W_CANVAS_SEQ_NO_FLOW, W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE, W_CANVAS_SEQ_BACKWARD_FLOW, W_CANVAS_SEQ_TOO_WIDE) without needing to inspect rendered PNGs.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description: 'Optional single View.id to check (omit to check all views).',
          },
          lod: {
            type: 'string',
            enum: ['macro', 'standard', 'detail'],
            description: 'Optional target LOD level (defaults to standard for architecture, detail for ER).',
          },
          maxSeqLifelines: {
            type: 'number',
            description: 'Optional recommended sequence lifeline threshold (default: workspace preference or 8).',
          },
          maxSeqWidth: {
            type: 'number',
            description: 'Optional recommended sequence canvas max width in px (default: workspace preference or 2400).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_analyze_impact',
      description:
        'Analyze multi-hop change impact (Blast Radius) for any Entity.id (service, database, table, cache_key, event_schema, domain): computes directional upstream callers, downstream dependencies, impacted P0/P1/P2 business flows (sequence diagrams), impacted views, linked ADRs, PII exposure, and deterministic risk level.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact target Entity.id to analyze (e.g. tbl_orders, svc_order, ck_order_detail).',
          },
          maxDepth: {
            type: 'number',
            description: 'Maximum traversal hops (1..5, default: 3).',
          },
          direction: {
            type: 'string',
            enum: ['both', 'upstream', 'downstream'],
            description: 'Propagation direction (default: both).',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include formatted Markdown impact report ready for PR comments (default: true).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_export_rfc',
      description:
        'Generate a complete, deterministic Architecture Design Document (RFC) covering L1/L2/L3 architecture views, API endpoints, multi-model data schemas, sequence diagrams, and ADRs. Supports writing the full bundle (ARCHITECTURE.md + all SVG assets) directly to outDir, or returns missingAssets[] with exact arch_export_diagram calls when files are not yet materialized.',
      inputSchema: {
        type: 'object',
        properties: {
          theme: {
            type: 'string',
            enum: ['light', 'dark'],
            description: 'SVG theme for exported diagrams (default: light).',
          },
          svgMode: {
            type: 'string',
            enum: ['files', 'inline_data_uri', 'mermaid', 'none'],
            description: 'How Markdown references diagrams: files (./assets/*.svg, default), inline_data_uri, mermaid, or none.',
          },
          flowAssetNaming: {
            type: 'string',
            enum: ['flow', 'seq_view'],
            description: 'Flow SVG filename style: flow (flow-<flowId>-<theme>.svg, default) or seq_view (<seqViewId>-<theme>.svg when bound).',
          },
          svgDir: {
            type: 'string',
            description: 'Relative asset subdirectory inside outDir / Markdown links (default: assets).',
          },
          outDir: {
            type: 'string',
            description: 'Optional repo-relative directory (outside .arch/.git) to write ARCHITECTURE.md, optional ARCHITECTURE.html, and all referenced SVG assets directly to disk.',
          },
          title: {
            type: 'string',
            description: 'Optional custom RFC title.',
          },
          env: {
            type: 'string',
            description: 'Optional environment overlay ID (from model/overlays/<env>.yaml) to apply before exporting.',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include full Markdown body in the JSON response (defaults to true when outDir is omitted, false when outDir is set).',
          },
          includeHtml: {
            type: 'boolean',
            description: 'Include or write self-contained interactive HTML document (default: false).',
          },
          includeSvgAssets: {
            type: 'boolean',
            description: 'Include full SVG source texts map in the JSON response (default: false; prefer outDir for large workspaces).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_pre_change_brief',
      description:
        'Single-call Pre-Change Architecture Brief optimized for AI Coding Agents BEFORE editing code: aggregates target entity definition, API/column/PII contracts, 1-hop neighborhood, related ER/Cache/Event schema constraints, multi-hop Blast Radius, impacted P0/P1/P2 business flows, linked ADRs, active/violated Architecture Fitness Rules (.arch/rules.yaml), and an actionable checklist.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact target Entity.id to inspect before code changes (e.g. svc_order, tbl_orders, db_order).',
          },
          maxDepth: {
            type: 'number',
            description: 'Maximum Blast Radius propagation hops (1..5, default: 2).',
          },
          direction: {
            type: 'string',
            enum: ['both', 'upstream', 'downstream'],
            description: 'Impact propagation direction (default: both).',
          },
          env: {
            type: 'string',
            description: 'Optional environment overlay ID (e.g. prod, staging) to apply before building the brief.',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include formatted Markdown brief ready for prompt injection (default: true).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_check_rules',
      description:
        'Evaluate declarative Architecture Fitness Rules defined in .arch/rules.yaml (forbid_relation, require_fields, forbid_cycle, max_degree, require_relation_policy) against the workspace model and return structured violations, pass/fail status, and remediation suggestions.',
      inputSchema: {
        type: 'object',
        properties: {
          env: {
            type: 'string',
            description: 'Optional environment overlay ID to apply before evaluating rules.',
          },
          includePresets: {
            type: 'boolean',
            description: 'If true, also return built-in starter rule presets for reference (default: false).',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include formatted Markdown compliance table (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_semantic_diff',
      description:
        'Compute a semantic architecture diff comparing the current .arch/ workspace against a Git ref baseline (default: HEAD): reports added/removed/modified entities, columns/endpoints, relations, flows, ADRs, overlays, and views, with optional PR-ready Markdown.',
      inputSchema: {
        type: 'object',
        properties: {
          baseRef: {
            type: 'string',
            description: 'Git ref baseline to compare against (default: HEAD).',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include formatted Markdown diff report ready for PR comments (default: true).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_export_diagram',
      description:
        'Deterministically export one or more views (architecture, ER, sequence) and/or business flows (flowId / flowIds / all) as Mermaid, SVG, or PNG. Pass outDir to batch-write files directly to disk and receive a compact file manifest (avoiding 200KB+ inline response payloads).',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description: 'Optional single View.id to export.',
          },
          flowId: {
            type: 'string',
            description: 'Optional single Flow.id to export directly as a sequence diagram (flow-<flowId>-<theme>.svg / .mmd).',
          },
          viewIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of View.ids to batch-export.',
          },
          flowIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of Flow.ids to batch-export.',
          },
          all: {
            type: 'boolean',
            description: 'If true, batch-export every view and flow in the workspace.',
          },
          format: {
            type: 'string',
            enum: ['mermaid', 'svg', 'png'],
            description: 'Output format: mermaid (default), svg, or png (requires host PNG rasterizer).',
          },
          theme: {
            type: 'string',
            enum: ['light', 'dark'],
            description: 'Diagram theme when format is svg or png (default: light).',
          },
          direction: {
            type: 'string',
            enum: ['LR', 'TD'],
            description: 'Mermaid flowchart direction when format="mermaid" (default: LR).',
          },
          env: {
            type: 'string',
            description: 'Optional environment overlay ID to apply before exporting.',
          },
          outDir: {
            type: 'string',
            description: 'Optional repo-relative directory (outside .arch/.git) to write exported diagram files directly to disk and return a compact file manifest.',
          },
          includeContent: {
            type: 'boolean',
            description: 'Whether to include raw diagram text in the JSON response (defaults to false when outDir is set, true otherwise).',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  if (readOnly) {
    return attachProjectProperty(readTools);
  }

  const writeTools: McpToolDefinition[] = [
    {
      name: 'arch_init',
      description:
        'Initialize a new ArchWeft .arch/ workspace scaffold (workspace.yaml, model/*.yaml, views/view_l1_system.view.yaml) in a target repository directory so AI agents can bootstrap new repos directly via MCP without running external CLI commands.',
      inputSchema: {
        type: 'object',
        properties: {
          directory: {
            type: 'string',
            description:
              'Absolute path to the target repository root (or .arch directory). Optional when bound to a single --workspace directory; required in --hub mode.',
          },
          name: {
            type: 'string',
            description: 'Optional human-readable workspace display name (defaults to directory basename).',
          },
          id: {
            type: 'string',
            description: 'Optional canonical workspace id (defaults to ws_<slug>).',
          },
          force: {
            type: 'boolean',
            description:
              'If true, overwrite an existing .arch/workspace.yaml after backing up the prior .arch/ directory (default: false).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview the files that would be created without writing to disk (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_entity',
      description:
        'Create or update a semantic entity in .arch/model/ (entities.yaml or schemas.yaml). Preserves existing fields/members by default (merges members by id unless replaceMembers: true; merges spec/meta), rejects unknown arguments loudly, strictly preserves Model/View isolation, blocks writes on any Hard Error, and supports dryRun diff preview.',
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
              'cache_key',
              'event_schema',
              'external',
            ],
          },
          name: {
            type: 'string',
            description: 'Human-readable entity name.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parent Entity.id (domain or database). Pass "" to clear.',
          },
          summary: {
            type: 'string',
            description: 'Short architectural summary. Pass "" to clear.',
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
          spec: {
            type: 'object',
            description:
              'Optional kind-specific spec object (merged by default unless replace: true; pass null or "" for fields to clear, or use specRemovals; unknown keys or invalid enums return an error). Allowed keys & enums by kind: ' +
              'domain: { boundaryType?: business_domain|vpc|k8s_namespace, owner?, securityZone?: public|dmz|internal|restricted }; ' +
              'gateway: { runtime?, authMode?: JWT|mTLS|API_Key|OAuth2|None, rateLimit?, sla? }; ' +
              'service: { runtime?, deployKind?: Stateless|Worker|CronJob|Daemon, tier?: P0|P1|P2, sla?, owner? }; ' +
              'component: { modulePath?, responsibility? }; ' +
              'database: { engine?, topology?: Single|Primary-Replica|Multi-AZ|Sharded, backupPolicy?, owner? }; ' +
              'cache: { engine?, topology?: Standalone|Sentinel|Cluster, evictionPolicy? }; ' +
              'queue: { engine?, deliverySemantics?: At-least-once|At-most-once|Exactly-once, retention? }; ' +
              'table: { schemaName?, tableKind?: entity|junction|log|partitioned, compositeIndexes?: string[][] }; ' +
              'cache_key: { keyPattern?, dataStructure?: string|hash|zset|list|set|stream|bitmap, ttl?, cachePattern?: cache_aside|write_through|write_behind|distributed_lock|rate_limit, evictionSafe?: boolean }; ' +
              'event_schema: { topicName?, format?: json|protobuf|avro, partitionKey?, idempotencyKey?, dlqTopic?, retention? }; ' +
              'external: { vendor?, degradable?: boolean, rateLimit? }.',
          },
          specRemovals: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of spec field names to delete from the entity (e.g. ["sla", "tier"]).',
          },
          replace: {
            type: 'boolean',
            description: 'PUT semantics: if true, replace the entire entity payload (clearing omitted optional fields, spec, meta, and members) instead of merging with prior values (default: false).',
          },
          meta: {
            type: 'object',
            description:
              'Optional arbitrary string metadata map (merged into existing meta; pass "" for a key to delete it).',
          },
          members: {
            type: 'array',
            description:
              'Optional EntityMember items (endpoint / topic / column). Merged by member.id by default; pass replaceMembers: true to replace the entire list.',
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
                sensitive: { type: 'boolean' },
                idempotent: { type: 'boolean' },
                partitions: { type: 'number' },
                description: { type: 'string' },
                contractRef: { type: 'string' },
                requestFields: { type: 'array', items: { type: 'object' } },
                responseFields: { type: 'array', items: { type: 'object' } },
              },
              required: ['id', 'name', 'kind'],
            },
          },
          replaceMembers: {
            type: 'boolean',
            description: 'If true, replace existing members completely instead of merging by member.id (default: false).',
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
        'Create or update a semantic relation in .arch/model/relations.yaml. Preserves omitted fields (sourceMemberId, targetMemberId, protocol, label, description, cardinality, timeoutMs, retryable, bidirectional) when updating an existing relation unless replace: true is passed. Strictly validates endpoints, rejects unknown arguments, never modifies views/*.view.yaml, and supports dryRun diff preview.',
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
            description: 'Optional source EntityMember.id (pass "" to clear).',
          },
          targetEntityId: {
            type: 'string',
            description: 'Target Entity.id.',
          },
          targetMemberId: {
            type: 'string',
            description: 'Optional target EntityMember.id (pass "" to clear).',
          },
          protocol: {
            type: 'string',
            description: 'Optional protocol label (e.g. gRPC, REST, Kafka, SQL).',
          },
          label: {
            type: 'string',
            description: 'Short edge label.',
          },
          timeoutMs: {
            type: 'number',
          },
          retryable: {
            type: 'boolean',
          },
          bidirectional: {
            type: 'boolean',
          },
          cardinality: {
            type: 'string',
            enum: ['1:1', '1:N', 'N:1', 'N:M'],
          },
          description: {
            type: 'string',
          },
          replace: {
            type: 'boolean',
            description: 'If true, overwrite all optional fields instead of preserving omitted existing fields (default: false).',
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
      name: 'arch_apply_batch',
      description:
        'Atomically apply a batch of entity, relation, flow, and ADR upserts in one transaction (entities -> relations -> flows -> adrs). Validates EVERY item across all sections and returns ALL aggregated validation errors at once (unknown keys, invalid enums, missing endpoints, Hard Errors), aborting with ZERO files written if any item fails.',
      inputSchema: {
        type: 'object',
        properties: {
          entities: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of entity upsert payloads (same schema as arch_upsert_entity).',
          },
          relations: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of relation upsert payloads (same schema as arch_upsert_relation).',
          },
          flows: {
            type: 'array',
            items: { type: 'object' },
            description:
              'Array of flow upsert payloads ({ id, name, entryPoint?: { entityId, memberId? } | null, category?, criticality?: P0|P1|P2, trigger?, description?, steps: [{ order: number, relationId: string, memberId?: string, branch?: main|fallback|async, loop?: { kind: for_each|retry|while, over?: string, maxAttempts?: number }, condition?: string, payloadSummary?: string, note?: string }] }).',
          },
          adrs: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of ADR upsert/delete payloads (same schema as arch_upsert_adr).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate the entire batch and return YAML diff preview without writing to disk (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_flow',
      description:
        'Create, update, or delete a semantic business flow in .arch/model/flows.yaml without touching any views/*.view.yaml. Validates step order, relationId, branch enum, and loop structure strictly before writing.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Canonical flow ID (e.g. flow_place_order).' },
          name: { type: 'string', description: 'Display name of the business flow.' },
          entryPoint: {
            type: ['object', 'null'],
            description: 'Optional entry endpoint binding ({ entityId, memberId? }) to associate this sequence flow with a specific service/gateway API endpoint. Pass null to clear.',
            properties: {
              entityId: { type: 'string' },
              memberId: { type: 'string' },
            },
            required: ['entityId'],
          },
          category: { type: 'string', description: 'Optional flow category grouping.' },
          criticality: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          trigger: { type: 'string', description: 'Optional trigger entry point (e.g. POST /v1/orders).' },
          description: { type: 'string' },
          steps: {
            type: 'array',
            description:
              'Ordered list of FlowStep items. Steps sharing the same numeric order render inside a parallel PAR block.',
            items: {
              type: 'object',
              properties: {
                order: {
                  type: 'number',
                  description: '1-based execution order; identical order numbers on consecutive steps form a parallel PAR block.',
                },
                relationId: {
                  type: 'string',
                  description: 'Exact Relation.id from model/relations.yaml.',
                },
                memberId: {
                  type: 'string',
                  description: 'Optional target or source EntityMember.id (endpoint/topic/column) invoked in this step.',
                },
                branch: {
                  type: 'string',
                  enum: ['main', 'fallback', 'async'],
                  description: 'Execution branch: main (default), fallback (renders FALLBACK frame), or async.',
                },
                loop: {
                  type: 'object',
                  description:
                    'Optional LOOP control-flow frame object (MUST be an object, not a string). Use kind="for_each" with over="items", kind="retry" with maxAttempts=3, or kind="while" with over="condition".',
                  properties: {
                    kind: {
                      type: 'string',
                      enum: ['for_each', 'retry', 'while'],
                      description: 'Loop kind: for_each | retry | while.',
                    },
                    over: {
                      type: 'string',
                      description: 'Optional iteration target or loop condition label (e.g. "cart.items").',
                    },
                    maxAttempts: {
                      type: 'number',
                      description: 'Optional maximum retry count when kind="retry" (e.g. 3).',
                    },
                  },
                  required: ['kind'],
                  additionalProperties: false,
                },
                condition: {
                  type: 'string',
                  description: 'Optional guard condition label (renders ALT frame, or describes FALLBACK trigger).',
                },
                payloadSummary: {
                  type: 'string',
                  description: 'Optional concise request/response payload summary shown on the sequence message.',
                },
                note: {
                  type: 'string',
                  description: 'Optional sequence diagram Note annotation attached to this step.',
                },
              },
              required: ['order', 'relationId'],
              additionalProperties: false,
            },
          },
          delete: {
            type: 'boolean',
            description: 'If true, delete the flow identified by id from model/flows.yaml.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_adr',
      description:
        'Create, update, or delete an Architecture Decision Record (ADR) in .arch/model/adrs.yaml without touching any views/*.view.yaml. Validates status enum and linked entityIds/relationIds.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Canonical ADR ID (e.g. adr_001).' },
          title: { type: 'string', description: 'Decision title.' },
          status: { type: 'string', enum: ['proposed', 'accepted', 'deprecated', 'superseded'] },
          date: { type: 'string', description: 'Decision date (YYYY-MM-DD).' },
          deciders: { type: 'array', items: { type: 'string' } },
          context: { type: 'string', description: 'Architectural background and constraints.' },
          decision: { type: 'string', description: 'Chosen decision and rules.' },
          consequences: { type: 'string', description: 'Trade-offs and downstream impact.' },
          entityIds: { type: 'array', items: { type: 'string' } },
          relationIds: { type: 'array', items: { type: 'string' } },
          supersededBy: { type: 'string' },
          delete: { type: 'boolean', description: 'If true, delete this ADR from model/adrs.yaml.' },
          dryRun: {
            type: 'boolean',
            description: 'If true, return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_manage_view',
      description:
        'Create or update a canvas view document (.arch/views/<viewId>.view.yaml): manage L1 system context views (kind="architecture", omit rootEntityId), L2 business domain views (kind="architecture", rootEntityId="dom_*"), L3 service internal component views (kind="architecture", rootEntityId="svc_*"|"gw_*"), data views (kind="er" with dataModelKind=relational|cache|event|lineage), and sequence views (kind="flow" with defaultFlowId & lifelineOrder). Enforces 7-context View-Entity Governance rules (viewRules) and strictly writes ONLY views/*.view.yaml without touching model/*.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description:
              'Canonical view ID (e.g. view_l1_system, view_l2_checkout, view_l3_checkout, view_er_main, view_cache_redis, view_lineage_order, view_seq_checkout).',
          },
          name: { type: 'string', description: 'View display name (required when creating a new view).' },
          kind: { type: 'string', enum: ['architecture', 'er', 'flow'] },
          dataModelKind: {
            type: 'string',
            enum: ['relational', 'cache', 'event', 'lineage', ''],
            description: 'Optional data view subtype (valid when kind="er"): relational | cache | event | lineage. Pass "" to clear.',
          },
          rootEntityId: {
            type: 'string',
            description:
              'Optional drill-down root Entity.id: pass domain ("dom_*") for an L2 Domain architecture view; service/gateway ("svc_*"/"gw_*") for an L3 Service Component view; database ("db_*") for an ER Table view; cache ("cache_*") for a Cache Key-Space view; queue ("mq_*") for an Event Schema view. Omit or pass "" for an L1 System Context view or Cross-Storage Data Lineage view.',
          },
          defaultFlowId: {
            type: 'string',
            description: 'Optional Flow.id bound to a sequence view (kind="flow"). Pass "" to clear.',
          },
          lifelineOrder: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional custom left-to-right participant Entity.id order for a sequence view (kind="flow"). Pass [] to clear.',
          },
          autoRollupEdges: { type: 'boolean' },
          consolidateEdges: { type: 'boolean' },
          addNodeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Entity IDs to project into this view at safe non-overlapping slots.',
          },
          removeNodeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Entity IDs to remove from this view projection (model entities remain intact).',
          },
          nodePositions: {
            type: 'object',
            description: 'Optional map of entityId -> { x, y, pinned?, collapsed? } to place or move nodes.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview YAML diff without writing to disk (default: false).',
          },
        },
        required: ['viewId'],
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
    {
      name: 'arch_auto_layout',
      description:
        'Deterministically auto-layout one or all views: optimizes card positions on architecture/ER views using exact measureCardBounds() sizes and layered crossing minimization, and optimizes lifelineOrder on kind="flow" sequence views (grouping same-domain participants contiguously and ordering calls left-to-right). Strictly preserves Model/View isolation (ONLY modifies views/*.view.yaml, NEVER touches model/*.yaml) and returns before/after canvas readability metrics.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description: 'Optional View.id to layout (omit or pass "all" to layout all views).',
          },
          direction: {
            type: 'string',
            enum: ['LR', 'TB'],
            description: 'Primary flow direction: LR (left-to-right, default) or TB (top-to-bottom).',
          },
          strategy: {
            type: 'string',
            enum: ['auto', 'layered', 'architectural', 'semantic', 'compact_bfs', 'topo', 'cluster', 'compact'],
            description:
              'Optional layout strategy: auto (default), layered (ELK-style Sugiyama Dummy Nodes + Brandes-Köpf straight alignment), cluster (ER FK/schema clusters or domain blocks), compact (tighter packing + auto-fold sequence views exceeding maxSeqLifelines into REF), architectural, semantic, compact_bfs, or topo.',
          },
          lod: {
            type: 'string',
            enum: ['macro', 'standard', 'detail'],
            description: 'Card size LOD used for collision avoidance.',
          },
          maxSeqLifelines: {
            type: 'number',
            description: 'Optional sequence lifeline threshold for lint and REF auto-folding (default: workspace preference or 8).',
          },
          maxSeqWidth: {
            type: 'number',
            description: 'Optional sequence canvas max width threshold in px (default: workspace preference or 2400).',
          },
          autoFoldLifelines: {
            type: 'boolean',
            description: 'For kind="flow" sequence views exceeding maxSeqLifelines, automatically fold tail participants into a REF lifeline group (default: true for strategy="compact"|"cluster").',
          },
          populateMissing: {
            type: 'boolean',
            description: 'If true, add eligible model entities not yet present in the view before laying out (default: false).',
          },
          keepPinned: {
            type: 'boolean',
            description: 'If true, preserve coordinates of pinned: true nodes (default: false).',
          },
          resetWaypoints: {
            type: 'boolean',
            description: 'If true (default), clear stale manual edge waypoints so A* routes cleanly on the new layout.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview diff and readability metrics without writing to disk (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_rule',
      description:
        'Create, update, or delete an Architecture Fitness Rule in .arch/rules.yaml (or load built-in starter rule presets via loadPresets: true). Strictly writes ONLY rules.yaml without touching model/*.yaml or views/*.view.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Rule ID (snake_case, e.g. rule_no_external_to_db). Required unless loadPresets is true.',
          },
          delete: {
            type: 'boolean',
            description: 'If true, delete the rule with matching id from .arch/rules.yaml.',
          },
          loadPresets: {
            type: 'boolean',
            description: 'If true, merge built-in starter governance rules (layered isolation, P0 owner/sla, no sync cycles, cache TTL) without overwriting existing rule IDs.',
          },
          name: {
            type: 'string',
            description: 'Human-readable rule title.',
          },
          description: {
            type: 'string',
            description: 'Optional rationale for the rule.',
          },
          severity: {
            type: 'string',
            enum: ['error', 'warning'],
            description: 'Violation severity (error fails CI arch validate; warning fails --strict).',
          },
          enabled: {
            type: 'boolean',
            description: 'Whether rule is active (default: true).',
          },
          kind: {
            type: 'string',
            enum: [
              'forbid_relation',
              'require_fields',
              'forbid_cycle',
              'max_degree',
              'require_relation_policy',
            ],
            description: 'Rule evaluation kind.',
          },
          from: {
            type: 'object',
            description: 'Source EntityRuleSelector ({ kinds, ids, excludeIds, parentIds, tiers, securityZones, namePattern }).',
          },
          to: {
            type: 'object',
            description: 'Target EntityRuleSelector for forbid_relation / require_relation_policy.',
          },
          target: {
            type: 'object',
            description: 'Target EntityRuleSelector for require_fields / max_degree.',
          },
          scope: {
            type: 'object',
            description: 'Graph scope EntityRuleSelector for forbid_cycle.',
          },
          relationKinds: {
            type: 'array',
            items: { type: 'string', enum: ['sync', 'async', 'data_rw', 'foreign_key', 'depends'] },
            description: 'Optional relation kinds filter.',
          },
          crossDomainOnly: {
            type: 'boolean',
            description: 'If true, only evaluate relations crossing distinct top-level Domains.',
          },
          protocols: {
            type: 'array',
            items: { type: 'string' },
            description: 'For forbid_relation: restrict to specific protocols (case-insensitive).',
          },
          requiredFields: {
            type: 'array',
            items: { type: 'string' },
            description: 'For require_fields: required dot-paths (e.g. spec.owner, spec.sla, spec.ttl, summary, tech).',
          },
          direction: {
            type: 'string',
            enum: ['in', 'out', 'total'],
            description: 'For max_degree: degree direction (default: out).',
          },
          max: {
            type: 'number',
            description: 'For max_degree: maximum allowed relation count.',
          },
          allowedRelationKinds: {
            type: 'array',
            items: { type: 'string', enum: ['sync', 'async', 'data_rw', 'foreign_key', 'depends'] },
            description: 'For require_relation_policy: whitelist of allowed RelationKind values.',
          },
          allowedProtocols: {
            type: 'array',
            items: { type: 'string' },
            description: 'For require_relation_policy: whitelist of allowed protocols (case-insensitive).',
          },
          requireTimeoutMs: {
            type: 'boolean',
            description: 'For require_relation_policy: require timeoutMs to be declared.',
          },
          maxTimeoutMs: {
            type: 'number',
            description: 'For require_relation_policy: maximum allowed timeoutMs.',
          },
          requireLabel: {
            type: 'boolean',
            description: 'For require_relation_policy: require non-empty relation label.',
          },
          suggestion: {
            type: 'string',
            description: 'Optional remediation hint shown on violations.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview resulting rules.yaml diff and evaluation report without writing to disk.',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  const scanTool: McpToolDefinition = {
    name: 'arch_scan_repo',
    description:
      'Scan repository engineering assets (Kubernetes manifests, Docker Compose, OpenAPI, Protobuf, PostgreSQL DDL, Prisma, app manifests, and lightweight source-code HTTP/MQ/Redis signals via .arch/sources.yaml or heuristic discovery), compute architecture drift, and stage confidence-scored candidates into .arch/staging/candidates.yaml without modifying formal model/*.yaml. Pass paths for fast incremental/targeted scans, or summaryOnly/limit/offset to keep responses compact for LLM context windows.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional repo-relative files, directories, or glob patterns to restrict scanning (e.g. ["services/order", "pb/*.proto"]) for fast incremental scans.',
        },
        writeStaging: {
          type: 'boolean',
          description: 'If true (default in read-write mode), write .arch/staging/candidates.yaml while leaving formal model/*.yaml clean.',
        },
        summaryOnly: {
          type: 'boolean',
          description: 'If true, omit full candidates and driftItems arrays and return only summary counts, breakdowns by kind/source, and scannedFiles (recommended for initial large-repo scans).',
        },
        limit: {
          type: 'number',
          description: 'Optional maximum number of candidates and driftItems to return in this response (pagination page size, 1..500).',
        },
        offset: {
          type: 'number',
          description: 'Optional zero-based offset for paginating candidates and driftItems (default: 0).',
        },
        confidence: {
          type: 'string',
          enum: ['high', 'medium', 'low'],
          description: 'Optional filter to return only candidates matching this confidence level (staging file still stores all candidates).',
        },
        itemKind: {
          type: 'string',
          enum: ['entity', 'relation', 'member'],
          description: 'Optional filter to return only candidates matching this itemKind.',
        },
      },
      additionalProperties: false,
    },
  };

  const highRiskTools: McpToolDefinition[] = [
    {
      name: 'arch_delete_entity',
      description:
        '[HIGH RISK] Delete a semantic entity from .arch/model/. By default (cascade=false), refuses deletion if the entity still has child entities, incident relations, or flow references; pass cascade=true to cleanly prune dependent relations, flow steps, ADR links, and view projections. Supports dryRun preview.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact Entity.id to delete.',
          },
          cascade: {
            type: 'boolean',
            description: 'If true, also remove incident relations, view projections, and clear child parentId (default: false).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview impacted relations/views/flows and YAML diff without writing (default: false).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_delete_relation',
      description:
        '[HIGH RISK] Delete a semantic relation from .arch/model/relations.yaml. By default (cascade=false), refuses deletion if referenced by any FlowStep; pass cascade=true to also prune referencing flow steps and view edge projections. Supports dryRun preview.',
      inputSchema: {
        type: 'object',
        properties: {
          relationId: {
            type: 'string',
            description: 'Exact Relation.id to delete.',
          },
          cascade: {
            type: 'boolean',
            description: 'If true, also remove referencing flow steps, ADR relation links, and view edge projections (default: false).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview impacted flows and YAML diff without writing (default: false).',
          },
        },
        required: ['relationId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_heal_workspace',
      description:
        '[HIGH RISK] Run deterministic workspace self-healing (healWorkspace) to prune dangling references (W_DANGLING_*) and normalize misplaced entity partitions (W_PARTITION_MISMATCH). Supports dryRun preview.',
      inputSchema: {
        type: 'object',
        properties: {
          dryRun: {
            type: 'boolean',
            description: 'If true, preview healing actions and YAML diff without writing to disk (default: true).',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  return attachProjectProperty([...readTools, scanTool, ...writeTools, ...highRiskTools]);
}

export function buildPolicyFilteredToolDefinitions(
  policy: McpPolicyConfig,
  effectiveAccess: EffectiveProjectAccess,
): McpToolDefinition[] {
  const all = buildToolDefinitions(false);
  return all
    .filter((def) => evaluateToolAccess(policy, def.name, effectiveAccess).allowed)
    .map((def) => {
      if (!policy.runtime.preferDryRunHint) return def;
      const meta = getToolMeta(def.name);
      if (meta?.supportsDryRun === true && !def.description.includes('[Tip:')) {
        return {
          ...def,
          description: `${def.description} [Tip: Prefer dryRun=true first to preview diffs before committing.]`,
        };
      }
      return def;
    });
}

export const RESOURCE_DEFINITIONS: McpResourceDefinition[] = [
  {
    uri: 'arch://workspace/summary',
    name: 'Workspace Architecture Summary',
    description: 'Structured JSON summary of entities, relations, flows, views, rules, and lint status.',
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
    name: 'Canonical Multi-Model Data Schemas (model/schemas.yaml)',
    description: 'Relational ER tables (table), Redis cache key-space specs (cache_key), and MQ event/topic payload contracts (event_schema).',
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
    uri: 'arch://rules.yaml',
    name: 'Architecture Fitness Rules (rules.yaml)',
    description: 'Declarative governance constraints evaluated across UI Lint, CLI validate/rules, and MCP.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://staging/candidates.yaml',
    name: 'Staging Candidate Proposals (staging/candidates.yaml)',
    description: 'Confidence-scored candidate entities, endpoints, and dependencies discovered from repo assets awaiting human review.',
    mimeType: 'text/yaml',
  },
];
