import {
  sortProjectSummaries,
  type ProjectTemplateId,
} from '../core/schema/projectTemplates';
import type { WorkspaceState } from '../core/schema/types';

export type ProjectKind = 'local' | 'sandbox';

export interface ProjectEntry {
  id: string;
  name: string;
  description?: string;
  kind: ProjectKind;
  /** 本地磁盘工作区根路径（仅 kind === 'local' 时存在） */
  rootDir?: string;
  templateId?: ProjectTemplateId;
  pinned: boolean;
  archived: boolean;
  tags: string[];
  entityCount: number;
  relationCount: number;
  viewCount: number;
  gitBranch?: string | null;
  lastOpenedAt: number;
  createdAt: number;
}

const REGISTRY_STORAGE_KEY = 'arch_workbench_projects_v1';
const SANDBOX_FILES_PREFIX = 'arch_workbench_sandbox_files_v1:';

export function normalizeDirKey(rawDir: string): string {
  return rawDir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function extractWorkspaceMetrics(ws: WorkspaceState): {
  entityCount: number;
  relationCount: number;
  viewCount: number;
} {
  return {
    entityCount: Object.keys(ws.model.entities).length,
    relationCount: Object.keys(ws.model.relations).length,
    viewCount: Object.keys(ws.views).length,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseProjectEntry(raw: unknown): ProjectEntry | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw['id'] === 'string' ? raw['id'] : '';
  const name = typeof raw['name'] === 'string' ? raw['name'] : '';
  const kind = raw['kind'] === 'local' || raw['kind'] === 'sandbox' ? raw['kind'] : null;
  if (id === '' || name === '' || kind === null) return null;

  const entry: ProjectEntry = {
    id,
    name,
    kind,
    pinned: raw['pinned'] === true,
    archived: raw['archived'] === true,
    tags: Array.isArray(raw['tags'])
      ? raw['tags'].filter((t): t is string => typeof t === 'string')
      : [],
    entityCount: typeof raw['entityCount'] === 'number' ? raw['entityCount'] : 0,
    relationCount: typeof raw['relationCount'] === 'number' ? raw['relationCount'] : 0,
    viewCount: typeof raw['viewCount'] === 'number' ? raw['viewCount'] : 0,
    lastOpenedAt: typeof raw['lastOpenedAt'] === 'number' ? raw['lastOpenedAt'] : Date.now(),
    createdAt: typeof raw['createdAt'] === 'number' ? raw['createdAt'] : Date.now(),
  };

  if (typeof raw['description'] === 'string' && raw['description'].trim() !== '') {
    entry.description = raw['description'];
  }
  if (typeof raw['rootDir'] === 'string' && raw['rootDir'].trim() !== '') {
    entry.rootDir = raw['rootDir'];
  }
  const tpl = raw['templateId'];
  if (tpl === 'blank' || tpl === 'commerce_microservices' || tpl === 'saas_multi_tenant') {
    entry.templateId = tpl;
  }
  if (typeof raw['gitBranch'] === 'string' || raw['gitBranch'] === null) {
    entry.gitBranch = raw['gitBranch'];
  }

  return entry;
}

export function loadProjectRegistry(): ProjectEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: ProjectEntry[] = [];
    for (const item of parsed) {
      const entry = parseProjectEntry(item);
      if (entry !== null) entries.push(entry);
    }
    return sortProjectSummaries(entries);
  } catch {
    return [];
  }
}

export function saveProjectRegistry(entries: readonly ProjectEntry[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      REGISTRY_STORAGE_KEY,
      JSON.stringify(sortProjectSummaries(entries)),
    );
  } catch {
    // 忽略浏览器隐私模式或配额限制
  }
}

export function loadSandboxWorkspaceFiles(
  projectId: string,
): Record<string, string> | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${SANDBOX_FILES_PREFIX}${projectId}`);
    if (raw === null || raw.trim() === '') return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const files: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') {
        files[k] = v;
      }
    }
    return Object.keys(files).length > 0 ? files : null;
  } catch {
    return null;
  }
}

export function saveSandboxWorkspaceFiles(
  projectId: string,
  files: Record<string, string>,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      `${SANDBOX_FILES_PREFIX}${projectId}`,
      JSON.stringify(files),
    );
  } catch {
    // 忽略浏览器存储配额异常
  }
}

export function deleteSandboxWorkspaceFiles(projectId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(`${SANDBOX_FILES_PREFIX}${projectId}`);
  } catch {
    // ignore
  }
}

export function createDefaultDemoProjectEntry(seedWs: WorkspaceState): ProjectEntry {
  const now = Date.now();
  const metrics = extractWorkspaceMetrics(seedWs);
  return {
    id: 'proj_demo_commerce',
    name: seedWs.config.name,
    description: '内置电商核心微服务 + Order DB ER 模型与主链路示例工作区',
    kind: 'sandbox',
    templateId: 'commerce_microservices',
    pinned: false,
    archived: false,
    tags: ['demo', 'microservices', 'er'],
    ...metrics,
    lastOpenedAt: now,
    createdAt: now,
  };
}
