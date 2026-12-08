import {
  sortProjectSummaries,
  type ProjectTemplateId,
} from '../core/schema/projectTemplates';
import type { WorkspaceState } from '../core/schema/types';
import { trNow } from './localeRuntime';

export type ProjectKind = 'local' | 'sandbox';

/** 本地项目与云端项目的持久化关联元信息（仅存于本机注册表，绝不污染 .arch/ 与 Git Diff） */
export interface ProjectCloudLink {
  projectId: string;
  serverUrl: string;
  lastSyncedRevision: number;
  lastSyncedHash: string;
  lastSyncedAt: number;
}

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
  cloudLink?: ProjectCloudLink;
  lastOpenedAt: number;
  createdAt: number;
}

const REGISTRY_STORAGE_KEY = 'arch_workbench_projects_v1';
const REGISTRY_BACKUP_STORAGE_KEY = 'arch_workbench_projects_v1_backup';
const SANDBOX_FILES_PREFIX = 'arch_workbench_sandbox_files_v1:';

/**
 * 注册表解析失败时先把原始字符串备份到独立键，避免随后一次 save 用空数组永久覆盖。
 * 备份保留最近一份损坏原文，供「项目列表变空」后人工恢复。
 */
function preserveCorruptRegistry(raw: string): void {
  try {
    localStorage.setItem(
      REGISTRY_BACKUP_STORAGE_KEY,
      JSON.stringify({ backedUpAt: Date.now(), raw }),
    );
  } catch {
    // 隐私模式或配额不足时放弃备份，但不能影响主流程
  }
}

/** 读取上一次损坏注册表的原始 JSON（用于诊断与恢复），无则返回 null */
export function loadProjectRegistryBackupRaw(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(REGISTRY_BACKUP_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return null;
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed['raw'] === 'string') {
      return parsed['raw'];
    }
    return null;
  } catch {
    return null;
  }
}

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
  const rawCloud = raw['cloudLink'];
  if (
    isRecord(rawCloud) &&
    typeof rawCloud['projectId'] === 'string' &&
    rawCloud['projectId'].trim() !== '' &&
    typeof rawCloud['serverUrl'] === 'string' &&
    typeof rawCloud['lastSyncedRevision'] === 'number' &&
    typeof rawCloud['lastSyncedHash'] === 'string'
  ) {
    entry.cloudLink = {
      projectId: rawCloud['projectId'].trim(),
      serverUrl: rawCloud['serverUrl'].trim(),
      lastSyncedRevision: rawCloud['lastSyncedRevision'],
      lastSyncedHash: rawCloud['lastSyncedHash'],
      lastSyncedAt:
        typeof rawCloud['lastSyncedAt'] === 'number' ? rawCloud['lastSyncedAt'] : Date.now(),
    };
  }

  return entry;
}

export function loadProjectRegistry(): ProjectEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      preserveCorruptRegistry(raw);
      return [];
    }
    const entries: ProjectEntry[] = [];
    for (const item of parsed) {
      const entry = parseProjectEntry(item);
      if (entry !== null) entries.push(entry);
    }
    // 原文非空却一条都解析不出来，说明结构已损坏：备份原文，等待恢复而不是静默清空
    if (entries.length === 0 && parsed.length > 0) {
      preserveCorruptRegistry(raw);
    }
    return sortProjectSummaries(entries);
  } catch {
    const raw = (() => {
      try {
        return localStorage.getItem(REGISTRY_STORAGE_KEY) ?? '';
      } catch {
        return '';
      }
    })();
    if (raw.trim() !== '') preserveCorruptRegistry(raw);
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
    description: trNow(
      '内置电商核心微服务 + Order DB ER 模型与主链路示例工作区',
      'Built-in e-commerce microservices + Order DB ER model & primary flow demo workspace',
    ),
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
