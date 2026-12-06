import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Boxes,
  CheckCircle2,
  Container,
  Database,
  FileCode2,
  GitBranch,
  HardDrive,
  Layers,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  detectApiContractFormat,
  importApiContractToEntity,
  importDockerComposeToWorkspace,
  parseDockerComposeServices,
  parseOpenApiEndpoints,
  parseProtobufEndpoints,
} from '../../core/engine/assetImport';
import {
  SAMPLE_DOCKER_COMPOSE,
  SAMPLE_OPENAPI_CONTRACT,
  SAMPLE_PROTOBUF_CONTRACT,
} from '../../core/engine/assetSamples';
import { syncSqlDdlToWorkspace } from '../../core/engine/ddlSync';
import {
  detectMermaidDiagramKind,
  importMermaidToWorkspace,
  SAMPLE_MERMAID_ER,
  SAMPLE_MERMAID_FLOWCHART,
  SAMPLE_MERMAID_SEQUENCE,
} from '../../core/engine/mermaidImport';
import {
  importPrismaSchemaToWorkspace,
  parsePrismaSchema,
  SAMPLE_PRISMA_SCHEMA,
} from '../../core/engine/prismaImport';
import { ID_PATTERN } from '../../core/schema/constants';
import type { WorkspaceState } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type { AppLocale } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';
import { trLocale } from '../../utils/localeRuntime';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import { joinWorkspacePreviewPath } from '../../utils/workspacePaths';

type ImportSourceKind = 'compose' | 'sql' | 'prisma' | 'mermaid' | 'api';

const CANCEL_DIR_PICK_MESSAGE = {
  zh: '已取消选择目录',
  en: 'Directory selection cancelled',
} as const;

function isDirectoryPickCancelled(message: string): boolean {
  const trimmed = message.trim();
  return (
    trimmed === CANCEL_DIR_PICK_MESSAGE.zh ||
    trimmed === CANCEL_DIR_PICK_MESSAGE.en ||
    /^((directory|folder)\s+selection\s+cancel|cancelled?\s+(directory|folder))/i.test(trimmed)
  );
}

function getSampleStandaloneDdl(locale: AppLocale): string {
  const header = trLocale(
    locale,
    '-- 电商订单与物流 PostgreSQL Schema 示例',
    '-- E-commerce Orders & Shipments PostgreSQL Schema Sample',
  );
  return `${header}
CREATE TABLE users (
  id uuid PRIMARY KEY,
  email varchar(120) UNIQUE NOT NULL,
  tier varchar(24) NOT NULL DEFAULT 'FREE',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  status varchar(24) NOT NULL DEFAULT 'PENDING',
  total_cents bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_orders_user_id ON orders (user_id);

CREATE TABLE shipments (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  carrier varchar(32) NOT NULL,
  tracking_no varchar(64) UNIQUE NOT NULL,
  shipped_at timestamptz
);
`;
}

function toValidWorkspaceId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const candidate = slug !== '' ? `ws_${slug}` : 'ws_imported';
  return ID_PATTERN.test(candidate) ? candidate : 'ws_imported';
}

function buildImportedWorkspace(
  kind: ImportSourceKind,
  projectName: string,
  rawContent: string,
  locale: 'zh' | 'en' = 'zh',
): WorkspaceState {
  const tr = (zh: string, en: string): string => (locale === 'en' ? en : zh);
  const wsId = toValidWorkspaceId(projectName);

  if (kind === 'compose') {
    const base: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: wsId,
        name: projectName,
        defaultViewId: 'view_l1_system',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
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
          name: tr('L1 系统拓扑', 'L1 System Topology'),
          kind: 'architecture',
          consolidateEdges: true,
          nodes: {},
        },
      },
    };
    const imported = importDockerComposeToWorkspace(base, 'view_l1_system', rawContent);
    if (imported.parsedServices.length === 0) {
      throw new Error(
        tr(
          '未解析到任何 Docker Compose 服务，请检查 services: 字段',
          'No Docker Compose services parsed. Please check the services: section',
        ),
      );
    }
    return imported.workspace;
  }

  if (kind === 'sql') {
    const base: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: wsId,
        name: projectName,
        defaultViewId: 'view_l3_er',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
      },
      model: {
        schemaVersion: '0.2',
        entities: {
          db_primary: {
            id: 'db_primary',
            kind: 'database',
            name: 'Primary Database',
            summary: tr(
              '从 PostgreSQL DDL 导入的关系型数据库',
              'Relational database imported from PostgreSQL DDL',
            ),
            tech: ['PostgreSQL'],
            spec: { engine: 'PostgreSQL', topology: 'Primary-Replica' },
          },
        },
        relations: {},
        flows: {},
      },
      views: {
        view_l1_system: {
          schemaVersion: '0.2',
          id: 'view_l1_system',
          name: tr('L1 系统上下文', 'L1 System Context'),
          kind: 'architecture',
          consolidateEdges: true,
          nodes: {
            db_primary: { x: 420, y: 240 },
          },
        },
        view_l3_er: {
          schemaVersion: '0.2',
          id: 'view_l3_er',
          name: tr('Primary Database · ER 模型', 'Primary Database · ER Model'),
          kind: 'er',
          rootEntityId: 'db_primary',
          consolidateEdges: false,
          nodes: {},
        },
      },
    };
    const synced = syncSqlDdlToWorkspace(base, 'db_primary', 'view_l3_er', rawContent);
    if (synced.addedTables.length === 0 && synced.updatedTables.length === 0) {
      throw new Error(
        tr(
          '未解析到任何 CREATE TABLE 语句，请检查 SQL 内容',
          'No CREATE TABLE statements parsed. Please check the SQL content',
        ),
      );
    }
    return synced.workspace;
  }

  // OpenAPI / Protobuf
  const format = detectApiContractFormat(rawContent);
  if (kind === 'prisma') {
    const base: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: wsId,
        name: projectName,
        defaultViewId: 'view_er_prisma',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
      },
      model: {
        schemaVersion: '0.2',
        entities: {},
        relations: {},
        flows: {},
      },
      views: {},
    };
    const imported = importPrismaSchemaToWorkspace(base, rawContent, {
      autoLayout: true,
      erViewName: tr('Prisma 数据模型 ER', 'Prisma Data Model ER'),
    });
    imported.workspace.config.defaultViewId = imported.erViewId;
    return imported.workspace;
  }

  if (kind === 'mermaid') {
    const base: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: wsId,
        name: projectName,
        defaultViewId: 'view_l1_system',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
      },
      model: {
        schemaVersion: '0.2',
        entities: {},
        relations: {},
        flows: {},
      },
      views: {},
    };
    const imported = importMermaidToWorkspace(base, rawContent, { flowName: projectName });
    imported.workspace.config.defaultViewId = imported.targetViewId;
    return imported.workspace;
  }

  const base: WorkspaceState = {
    config: {
      schemaVersion: '0.2',
      id: wsId,
      name: projectName,
      defaultViewId: 'view_l1_system',
      preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
    },
    model: {
      schemaVersion: '0.2',
      entities: {
        svc_api: {
          id: 'svc_api',
          kind: 'service',
          name: projectName,
          summary: tr(
            `从 ${format.toUpperCase()} 契约导入的服务接口清单`,
            `Service endpoints imported from ${format.toUpperCase()} contract`,
          ),
          tech: [format === 'protobuf' ? 'gRPC / Protobuf' : 'OpenAPI 3.x'],
          spec: { deployKind: 'Stateless', tier: 'P1' },
          members: [],
        },
      },
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: tr('L1 服务契约视图', 'L1 Service Contract View'),
        kind: 'architecture',
        consolidateEdges: true,
        nodes: {
          svc_api: { x: 420, y: 220 },
        },
      },
    },
  };
  const imported = importApiContractToEntity(base, 'svc_api', rawContent);
  if (imported.addedMembers.length === 0 && imported.updatedMembers.length === 0) {
    throw new Error(
      tr(
        '未在契约中解析到任何 API / RPC 接口定义',
        'No API / RPC endpoints parsed from the contract',
      ),
    );
  }
  return imported.workspace;
}

interface HomeImportModalProps {
  open: boolean;
  onClose: () => void;
}

export function HomeImportModal({ open, onClose }: HomeImportModalProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const defaultStorageMode = useWorkspaceStore((s) => s.appPreferences.defaultStorageMode);
  const configuredWorkspaceRoot = useWorkspaceStore((s) => s.appPreferences.defaultWorkspaceRoot);
  const recommendedWorkspaceRoot = useWorkspaceStore((s) => s.recommendedWorkspaceRoot);
  const resolveDefaultWorkspaceRoot = useWorkspaceStore((s) => s.resolveDefaultWorkspaceRoot);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const createProjectFromImportedWorkspace = useWorkspaceStore(
    (s) => s.createProjectFromImportedWorkspace,
  );
  const { tr, locale } = useI18n();
  const isDesktop = isTauriDesktopRuntime();

  const [sourceKind, setSourceKind] = useState<ImportSourceKind>('compose');
  const [projectName, setProjectName] = useState('Compose Architecture');
  const [content, setContent] = useState(SAMPLE_DOCKER_COMPOSE);
  const [storageMode, setStorageMode] = useState<'local' | 'sandbox'>(
    isDesktop ? defaultStorageMode : 'sandbox',
  );
  const [localTargetMode, setLocalTargetMode] = useState<'default_workspace' | 'pick_directory'>(
    'default_workspace',
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveWorkspaceRoot =
    configuredWorkspaceRoot.trim() !== ''
      ? configuredWorkspaceRoot.trim()
      : (recommendedWorkspaceRoot ?? '');

  useEffect(() => {
    if (open && isDesktop) {
      void resolveDefaultWorkspaceRoot();
    }
  }, [open, isDesktop, resolveDefaultWorkspaceRoot]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const preview = useMemo<{ ok: boolean; summary: string }>(() => {
    if (content.trim() === '') {
      return { ok: false, summary: tr('请粘贴或选择工程文件', 'Paste or select an engineering file') };
    }
    try {
      if (sourceKind === 'compose') {
        const services = parseDockerComposeServices(content);
        const deps = services.reduce((acc, s) => acc + s.dependencies.length, 0);
        if (services.length === 0) {
          return { ok: false, summary: tr('未识别到 services 定义', 'No services definition detected') };
        }
        return {
          ok: true,
          summary: tr(
            `实时解析：识别 ${services.length} 个服务/中间件 · ${deps} 条依赖关系`,
            `Live parse: ${services.length} services/middleware · ${deps} dependencies`,
          ),
        };
      }
      if (sourceKind === 'sql') {
        const ws = buildImportedWorkspace('sql', 'Preview', content, locale);
        const tableCount = Object.values(ws.model.entities).filter((e) => e.kind === 'table').length;
        const fkCount = Object.values(ws.model.relations).filter((r) => r.kind === 'foreign_key').length;
        return {
          ok: true,
          summary: tr(
            `实时解析：识别 ${tableCount} 张数据表 · ${fkCount} 条外键关联`,
            `Live parse: ${tableCount} tables · ${fkCount} foreign keys`,
          ),
        };
      }
      if (sourceKind === 'prisma') {
        const parsed = parsePrismaSchema(content);
        if (parsed.models.length === 0) {
          return {
            ok: false,
            summary: tr('未识别到 Prisma model 定义', 'No Prisma model definitions detected'),
          };
        }
        const ws = buildImportedWorkspace('prisma', 'Preview', content, locale);
        const fkCount = Object.values(ws.model.relations).filter((r) => r.kind === 'foreign_key').length;
        return {
          ok: true,
          summary: tr(
            `实时解析 (Prisma)：识别 ${parsed.models.length} 个模型表 · ${fkCount} 条外键关联`,
            `Live parse (Prisma): ${parsed.models.length} models · ${fkCount} foreign keys`,
          ),
        };
      }
      if (sourceKind === 'mermaid') {
        const kindDetected = detectMermaidDiagramKind(content);
        if (kindDetected === 'unknown') {
          return {
            ok: false,
            summary: tr(
              '请粘贴 Mermaid flowchart / graph / erDiagram / sequenceDiagram',
              'Paste a Mermaid flowchart / graph / erDiagram / sequenceDiagram',
            ),
          };
        }
        const ws = buildImportedWorkspace('mermaid', 'Preview', content, locale);
        const entCount = Object.keys(ws.model.entities).length;
        const relCount = Object.keys(ws.model.relations).length;
        return {
          ok: true,
          summary: tr(
            `实时解析 (Mermaid ${kindDetected})：识别 ${entCount} 个实体 · ${relCount} 条关联`,
            `Live parse (Mermaid ${kindDetected}): ${entCount} entities · ${relCount} relations`,
          ),
        };
      }
      const fmt = detectApiContractFormat(content);
      const eps = fmt === 'protobuf' ? parseProtobufEndpoints(content) : parseOpenApiEndpoints(content);
      if (eps.length === 0) {
        return { ok: false, summary: tr('未识别到有效接口定义', 'No valid endpoint definitions detected') };
      }
      return {
        ok: true,
        summary: tr(
          `实时解析 (${fmt.toUpperCase()})：识别 ${eps.length} 个接口端点`,
          `Live parse (${fmt.toUpperCase()}): ${eps.length} endpoints`,
        ),
      };
    } catch (err) {
      return {
        ok: false,
        summary: err instanceof Error ? err.message : String(err),
      };
    }
  }, [content, locale, sourceKind, tr]);

  if (!open) return null;

  const isDark = theme === 'dark';
  const borderSubtle = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputSurface = isDark
    ? 'bg-white/[0.03] border-white/[0.09] text-slate-100 placeholder:text-slate-500 focus:border-violet-400/55'
    : 'bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-indigo-500';

  const switchSourceKind = (nextKind: ImportSourceKind): void => {
    setSourceKind(nextKind);
    setSubmitError(null);
    if (nextKind === 'compose') {
      setProjectName('Compose Architecture');
      setContent(SAMPLE_DOCKER_COMPOSE);
    } else if (nextKind === 'sql') {
      setProjectName('PostgreSQL ER Schema');
      setContent(getSampleStandaloneDdl(locale));
    } else if (nextKind === 'prisma') {
      setProjectName('Prisma Billing Schema');
      setContent(SAMPLE_PRISMA_SCHEMA);
    } else if (nextKind === 'mermaid') {
      setProjectName('Migrated Mermaid Architecture');
      setContent(SAMPLE_MERMAID_FLOWCHART);
    } else {
      setProjectName('Service API Contract');
      setContent(SAMPLE_PROTOBUF_CONTRACT);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (file === undefined) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setContent(text);
      setSubmitError(null);
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.sql')) {
        setSourceKind('sql');
      } else if (lower.endsWith('.prisma')) {
        setSourceKind('prisma');
      } else if (lower.endsWith('.mmd') || lower.endsWith('.mermaid') || lower.endsWith('.md')) {
        setSourceKind('mermaid');
      } else if (lower.endsWith('.proto') || lower.endsWith('.json')) {
        setSourceKind('api');
      } else if (lower.includes('compose')) {
        setSourceKind('compose');
      }
      const stem = file.name.replace(/\.[^.]+$/, '');
      if (stem.trim() !== '') {
        setProjectName(stem);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleImportSubmit = async (): Promise<void> => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      const name = projectName.trim() || 'Imported Architecture';
      const ws = buildImportedWorkspace(sourceKind, name, content, locale);
      const useDefaultWs =
        storageMode === 'local' &&
        localTargetMode === 'default_workspace' &&
        effectiveWorkspaceRoot !== '';
      const res = await createProjectFromImportedWorkspace({
        name,
        description: preview.ok
          ? preview.summary.replace(/^(实时解析[^：]*：|Live parse[^:]*:\s*)/, '')
          : tr('导入生成的架构项目', 'Imported architecture project'),
        workspace: ws,
        storageMode,
        tags: ['imported', sourceKind],
        ...(storageMode === 'local'
          ? {
              targetMode: useDefaultWs ? 'default_workspace' : 'pick_directory',
              ...(useDefaultWs ? { workspaceRootDir: effectiveWorkspaceRoot } : {}),
            }
          : {}),
      });
      if (!res.ok) {
        if (!isDirectoryPickCancelled(res.message)) {
          setSubmitError(res.message);
        }
        return;
      }
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="home-import-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${
          isDark
            ? 'border-white/[0.1] bg-[#13131F] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        {/* 顶栏 */}
        <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderSubtle}`}>
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-sky-400" />
            <span className="text-sm font-semibold">
              {tr('导入工程资产并创建项目', 'Import Engineering Assets & Create Project')}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 opacity-60 hover:bg-white/[0.08] hover:opacity-100"
            title={tr('关闭 (Esc)', 'Close (Esc)')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 主内容 */}
        <div className="scroll-stable flex-1 space-y-4 overflow-y-auto py-5 pl-5 pr-3 text-xs">
          {/* 资产类型切换 + 选择本地文件 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className={`inline-flex items-center gap-1 rounded-xl border p-1 ${borderSubtle}`}>
              <button
                type="button"
                onClick={() => switchSourceKind('compose')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium leading-none transition ${
                  sourceKind === 'compose'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                <Container className="h-3.5 w-3.5" />
                <span>Docker Compose</span>
              </button>
              <button
                type="button"
                data-testid="import-tab-sql"
                onClick={() => switchSourceKind('sql')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium leading-none transition ${
                  sourceKind === 'sql'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                <span>SQL DDL</span>
              </button>
              <button
                type="button"
                data-testid="import-tab-prisma"
                onClick={() => switchSourceKind('prisma')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium leading-none transition ${
                  sourceKind === 'prisma'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Prisma</span>
              </button>
              <button
                type="button"
                data-testid="import-tab-mermaid"
                onClick={() => switchSourceKind('mermaid')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium leading-none transition ${
                  sourceKind === 'mermaid'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span>Mermaid</span>
              </button>
              <button
                type="button"
                data-testid="import-tab-api"
                onClick={() => switchSourceKind('api')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium leading-none transition ${
                  sourceKind === 'api'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span>OpenAPI / Proto</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".yml,.yaml,.sql,.prisma,.mmd,.mermaid,.md,.proto,.json,.txt"
                onChange={handleFileChange}
                className="hidden"
              />
              {sourceKind === 'mermaid' && (
                <>
                  <button
                    type="button"
                    onClick={() => setContent(SAMPLE_MERMAID_FLOWCHART)}
                    className={`rounded-lg border px-2 py-1 text-[10.5px] leading-none transition ${borderSubtle} hover:bg-white/[0.06]`}
                  >
                    Flowchart
                  </button>
                  <button
                    type="button"
                    onClick={() => setContent(SAMPLE_MERMAID_ER)}
                    className={`rounded-lg border px-2 py-1 text-[10.5px] leading-none transition ${borderSubtle} hover:bg-white/[0.06]`}
                  >
                    ER
                  </button>
                  <button
                    type="button"
                    onClick={() => setContent(SAMPLE_MERMAID_SEQUENCE)}
                    className={`rounded-lg border px-2 py-1 text-[10.5px] leading-none transition ${borderSubtle} hover:bg-white/[0.06]`}
                  >
                    Sequence
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] leading-none transition ${borderSubtle} hover:bg-white/[0.06]`}
              >
                <Upload className="h-3 w-3 text-sky-400" />
                <span>{tr('选择文件', 'Choose File')}</span>
              </button>
              {sourceKind === 'api' && (
                <button
                  type="button"
                  onClick={() => setContent(SAMPLE_OPENAPI_CONTRACT)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] leading-none transition ${borderSubtle} hover:bg-white/[0.06]`}
                >
                  <Sparkles className="h-3 w-3 text-amber-400" />
                  <span>{tr('OpenAPI 示例', 'OpenAPI Sample')}</span>
                </button>
              )}
            </div>
          </div>

          {/* 项目名称 */}
          <div>
            <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
              {tr('生成项目名称', 'Project Name')}
            </label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder={tr('例如：Order System Architecture', 'e.g. Order System Architecture')}
              className={`h-9 w-full rounded-xl border px-3 text-xs outline-none ${inputSurface}`}
            />
          </div>

          {/* 代码粘贴区 */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className={`text-[11px] font-medium ${mutedText}`}>
                {sourceKind === 'compose'
                  ? tr('docker-compose.yml 内容', 'docker-compose.yml Content')
                  : sourceKind === 'sql'
                    ? 'PostgreSQL DDL (CREATE TABLE / CREATE INDEX)'
                    : sourceKind === 'prisma'
                      ? 'Prisma Schema (schema.prisma)'
                      : sourceKind === 'mermaid'
                        ? tr(
                            'Mermaid 图源码（支持 flowchart / erDiagram / sequenceDiagram 或 Markdown 代码块）',
                            'Mermaid source (flowchart / erDiagram / sequenceDiagram or Markdown code fence)',
                          )
                        : tr('OpenAPI 3.x (YAML/JSON) 或 Protobuf (.proto)', 'OpenAPI 3.x (YAML/JSON) or Protobuf (.proto)')}
              </label>
              <span
                className={`inline-flex items-center gap-1 font-mono text-[10.5px] ${
                  preview.ok ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {preview.ok ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : (
                  <AlertCircle className="h-3 w-3 shrink-0" />
                )}
                <span>{preview.summary}</span>
              </span>
            </div>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              spellCheck={false}
              rows={10}
              className={`w-full resize-none rounded-xl border p-3 font-mono text-[11.5px] leading-relaxed outline-none ${inputSurface}`}
            />
          </div>

          {/* 存储方式 */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!isDesktop}
              onClick={() => setStorageMode('local')}
              className={`flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                storageMode === 'local'
                  ? 'border-emerald-500/60 bg-emerald-500/15'
                  : `${borderSubtle} hover:bg-white/[0.04]`
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
                <HardDrive className="h-3.5 w-3.5" />
                <span>{tr('落盘到本地目录 (.arch/)', 'Save to Local Directory (.arch/)')}</span>
              </div>
              <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                {isDesktop
                  ? tr('选择空白目录自动生成 .arch/ YAML 文件', 'Pick an empty folder to generate .arch/ YAML files')
                  : tr('仅桌面端可用（当前为浏览器模式）', 'Desktop only (currently in browser mode)')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setStorageMode('sandbox')}
              className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                storageMode === 'sandbox'
                  ? 'border-sky-500/60 bg-sky-500/15'
                  : `${borderSubtle} hover:bg-white/[0.04]`
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold text-sky-400">
                <Boxes className="h-3.5 w-3.5" />
                <span>{tr('保存为工作台沙盒项目', 'Save as Workbench Sandbox')}</span>
              </div>
              <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                {tr('立即渲染架构图 / ER 图并自动本地持久化', 'Render architecture / ER diagrams immediately with local persistence')}
              </span>
            </button>
          </div>

          {isDesktop && storageMode === 'local' && (
            <div
              className={`rounded-xl border p-3 ${borderSubtle} ${
                isDark ? 'bg-white/[0.02]' : 'bg-slate-50/80'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLocalTargetMode('default_workspace')}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      localTargetMode === 'default_workspace'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : `${mutedText} hover:text-slate-200`
                    }`}
                  >
                    {tr('默认工作空间（推荐）', 'Default Workspace (Recommended)')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalTargetMode('pick_directory')}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      localTargetMode === 'pick_directory'
                        ? 'bg-violet-500/20 text-violet-300'
                        : `${mutedText} hover:text-slate-200`
                    }`}
                  >
                    {tr('手动指定目录…', 'Choose Directory…')}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    openSettings('workspace');
                  }}
                  className="text-[11px] font-medium text-sky-400 hover:underline"
                >
                  {tr('更改默认目录', 'Change Default')}
                </button>
              </div>
              <div className={`mt-2 font-mono text-[10.5px] leading-relaxed ${mutedText}`}>
                {localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== '' ? (
                  <span className="break-all">
                    {tr('将自动导入至：', 'Will import to: ')}
                    <span className="text-emerald-400">
                      {joinWorkspacePreviewPath(
                        effectiveWorkspaceRoot,
                        projectName.trim() || 'Imported Architecture',
                      )}
                    </span>
                  </span>
                ) : (
                  <span>
                    {tr(
                      '点击下方按钮后手动选择空白目标目录。',
                      'Click below to choose an empty target directory.',
                    )}
                  </span>
                )}
              </div>
            </div>
          )}

          {submitError !== null && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {submitError}
            </div>
          )}
        </div>

        {/* 底栏 */}
        <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderSubtle}`}>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-xl px-3.5 py-1.5 text-xs ${mutedText} hover:bg-white/[0.06]`}
          >
            {tr('取消', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={submitting || !preview.ok || projectName.trim() === ''}
            onClick={() => void handleImportSubmit()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-45"
          >
            <span>
              {submitting
                ? tr('导入中…', 'Importing…')
                : storageMode === 'local'
                  ? localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== ''
                    ? tr('导入至工作空间', 'Import to Workspace')
                    : tr('选择目录并导入', 'Choose Folder & Import')
                  : tr('导入并进入画布', 'Import & Open Canvas')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
