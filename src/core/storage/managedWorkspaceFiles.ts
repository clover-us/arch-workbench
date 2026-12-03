import { WORKSPACE_FILE_PATHS } from '../schema/constants';

const MANAGED_WORKSPACE_FILES: ReadonlySet<string> = new Set([
  WORKSPACE_FILE_PATHS.WORKSPACE,
  WORKSPACE_FILE_PATHS.ENTITIES,
  WORKSPACE_FILE_PATHS.SCHEMAS,
  WORKSPACE_FILE_PATHS.RELATIONS,
  WORKSPACE_FILE_PATHS.FLOWS,
  WORKSPACE_FILE_PATHS.ADRS,
  WORKSPACE_FILE_PATHS.RULES,
]);

/**
 * 判定某路径是否由序列化器完全托管（因而允许在整份写盘时清理）。
 *
 * 只有 `.arch/` 下的「工作区/模型/规则/视图/环境覆盖层」这五类文件由应用独占生成；
 * `sources.yaml`、`staging/candidates.yaml`、`model/flows/*.yaml` 分片以及用户自建 YAML
 * 属于 CLI / MCP / 人工维护的资产，序列化器从不产出它们 —— 绝不能在保存时被删除。
 */
export function isManagedWorkspaceFilePath(normalizedPath: string): boolean {
  if (MANAGED_WORKSPACE_FILES.has(normalizedPath)) return true;
  if (/^views\/[^/]+\.view\.yaml$/.test(normalizedPath)) return true;
  if (/^model\/overlays\/[^/]+\.yaml$/.test(normalizedPath)) return true;
  return false;
}