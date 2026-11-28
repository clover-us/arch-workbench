// ============================================================================
// Arch Workbench Environment / Deployment Overlay Projection (v0.8)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Non-destructively overlays environment-specific specs (dev / prod / k8s)
// onto the canonical SemanticModel without mutating or dirtying base files.
// ============================================================================

import type {
  Entity,
  SemanticModel,
  WorkspaceState,
} from '../schema/types';

/**
 * 将指定环境叠加层（Overlay）非破坏性地投影到 SemanticModel 上。
 * 若 envId 为 null 或未找到对应 overlay，直接原样返回 baseModel（零拷贝）。
 */
export function applyEnvironmentOverlayToModel(
  baseModel: SemanticModel,
  envId: string | null | undefined,
): SemanticModel {
  if (envId === null || envId === undefined || envId === '') {
    return baseModel;
  }
  const overlay = baseModel.overlays?.[envId];
  if (overlay === undefined) {
    return baseModel;
  }

  const nextEntities: Record<string, Entity> = {};
  const disabledIds = new Set<string>();

  for (const [eid, ent] of Object.entries(baseModel.entities)) {
    const patch = overlay.entityOverrides[eid];
    if (patch === undefined) {
      nextEntities[eid] = ent;
      continue;
    }
    if (patch.disabled === true) {
      disabledIds.add(eid);
      continue;
    }

    const mergedSpec: Record<string, unknown> = {
      ...(ent.spec ?? {}),
      ...(patch.spec ?? {}),
    };
    const mergedTech = patch.tech !== undefined ? [...patch.tech] : [...(ent.tech ?? [])];
    if (patch.replicas !== undefined) {
      const replicaTag = `×${Math.round(patch.replicas)}`;
      if (!mergedTech.some((t) => t.startsWith('×'))) {
        if (mergedTech.length >= 2) {
          mergedTech.splice(1, 0, replicaTag);
        } else {
          mergedTech.push(replicaTag);
        }
      }
    }

    const updated: Entity = {
      ...ent,
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(mergedTech.length > 0 ? { tech: mergedTech } : {}),
      ...(Object.keys(mergedSpec).length > 0 ? { spec: mergedSpec } : {}),
    } as Entity;

    nextEntities[eid] = updated;
  }

  if (disabledIds.size === 0) {
    return {
      ...baseModel,
      entities: nextEntities,
    };
  }

  const nextRelations: SemanticModel['relations'] = {};
  for (const [rid, rel] of Object.entries(baseModel.relations)) {
    if (disabledIds.has(rel.source.entityId) || disabledIds.has(rel.target.entityId)) {
      continue;
    }
    nextRelations[rid] = rel;
  }

  return {
    ...baseModel,
    entities: nextEntities,
    relations: nextRelations,
  };
}

/**
 * 将环境叠加层应用到整个 WorkspaceState（供 CLI `arch export --env <id>` 与桌面画布瞬态预览复用）。
 */
export function applyEnvironmentOverlayToWorkspace(
  workspace: WorkspaceState,
  envId: string | null | undefined,
): WorkspaceState {
  if (envId === null || envId === undefined || envId === '') {
    return workspace;
  }
  const overlay = workspace.model.overlays?.[envId];
  if (overlay === undefined) {
    return workspace;
  }
  const overlaidModel = applyEnvironmentOverlayToModel(workspace.model, envId);
  return {
    ...workspace,
    model: overlaidModel,
  };
}
