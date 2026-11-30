import {
  ID_PATTERN,
  isDataSchemaEntityKind,
  SUPPORTED_SCHEMA_VERSION,
  WORKSPACE_FILE_PATHS,
} from '../schema/constants';
import type {
  DiagnosticItem,
  EdgeProjection,
  Entity,
  Flow,
  Relation,
  ValidationReport,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';

export interface ValidateOptions {
  /** 可选：原始文件分区映射，用于检测 W_PARTITION_MISMATCH */
  rawEntityFileSource?: Record<string, 'entities.yaml' | 'schemas.yaml'>;
  /** 可选：由反序列化层传入的额外诊断条目（如 E_YAML_SYNTAX / 跨文件 E_DUPLICATE_ID） */
  extraDiagnostics?: DiagnosticItem[];
}

export interface HealResult {
  workspace: WorkspaceState;
  fixedCount: number;
  fixedSummary: string[];
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort(compareAscii);
}

function entityFilePath(entity: Entity): string {
  return isDataSchemaEntityKind(entity.kind)
    ? WORKSPACE_FILE_PATHS.SCHEMAS
    : WORKSPACE_FILE_PATHS.ENTITIES;
}

function isValidSyntheticEdgeKey(
  edgeKey: string,
  entities: Record<string, Entity>,
  viewNodes: Record<string, unknown>,
): boolean {
  const prefixes = ['rollup:', 'consolidated:'];
  for (const prefix of prefixes) {
    if (!edgeKey.startsWith(prefix)) continue;
    const rest = edgeKey.slice(prefix.length);
    const arrowIdx = rest.indexOf('->');
    if (arrowIdx <= 0) return false;
    const sourceId = rest.slice(0, arrowIdx);
    const afterArrow = rest.slice(arrowIdx + 2);
    const colonIdx = afterArrow.indexOf(':');
    if (colonIdx <= 0) return false;
    const targetId = afterArrow.slice(0, colonIdx);
    const kind = afterArrow.slice(colonIdx + 1);
    if (!kind) return false;
    return (
      entities[sourceId] !== undefined &&
      entities[targetId] !== undefined &&
      viewNodes[sourceId] !== undefined &&
      viewNodes[targetId] !== undefined
    );
  }
  return false;
}

function isEdgeProjectionKeyValid(
  edgeKey: string,
  entities: Record<string, Entity>,
  relations: Record<string, Relation>,
  viewNodes: Record<string, unknown>,
): boolean {
  if (relations[edgeKey] !== undefined) {
    return true;
  }
  return isValidSyntheticEdgeKey(edgeKey, entities, viewNodes);
}

/**
 * 契约校验器（Phase 1）：
 * - Hard Errors（阻断写盘）：E_SCHEMA_VERSION / E_YAML_SYNTAX / E_INVALID_ID / E_DUPLICATE_ID / E_PARENT_CYCLE
 * - Soft Warnings（降级渲染 + 支持一键自愈）：W_DANGLING_PARENT / W_DANGLING_REL_REF / W_DANGLING_VIEW_NODE / W_DANGLING_VIEW_EDGE / W_PARTITION_MISMATCH
 */
export function validateWorkspace(
  workspace: WorkspaceState,
  options?: ValidateOptions,
): ValidationReport {
  const errors: DiagnosticItem[] = [];
  const warnings: DiagnosticItem[] = [];

  if (options?.extraDiagnostics) {
    for (const item of options.extraDiagnostics) {
      if (item.severity === 'error') {
        errors.push({ ...item });
      } else {
        warnings.push({ ...item });
      }
    }
  }

  const seenGlobalIds = new Map<string, string>();
  const registerGlobalId = (id: string, filePath: string, label: string): void => {
    const existingLocation = seenGlobalIds.get(id);
    if (existingLocation !== undefined) {
      errors.push({
        code: 'E_DUPLICATE_ID',
        severity: 'error',
        message: `重复标识符 "${id}"（${label}），已在 ${existingLocation} 中定义`,
        filePath,
        targetId: id,
      });
      return;
    }
    seenGlobalIds.set(id, `${filePath} (${label})`);
  };

  const checkIdFormat = (id: string, filePath: string, label: string): void => {
    if (!ID_PATTERN.test(id)) {
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `非法标识符 "${id}"（${label}），必须匹配 ${ID_PATTERN.source}`,
        filePath,
        targetId: id,
      });
    }
  };

  // 1. WorkspaceConfig 校验
  if (workspace.config.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    errors.push({
      code: 'E_SCHEMA_VERSION',
      severity: 'error',
      message: `不支持的工作区 schemaVersion "${String(workspace.config.schemaVersion)}"，仅支持 "${SUPPORTED_SCHEMA_VERSION}"`,
      filePath: WORKSPACE_FILE_PATHS.WORKSPACE,
      targetId: workspace.config.id,
    });
  }
  checkIdFormat(workspace.config.id, WORKSPACE_FILE_PATHS.WORKSPACE, 'WorkspaceConfig.id');
  registerGlobalId(workspace.config.id, WORKSPACE_FILE_PATHS.WORKSPACE, 'workspace');

  // 2. SemanticModel schemaVersion 校验
  const { entities, relations, flows } = workspace.model;
  if (workspace.model.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    errors.push({
      code: 'E_SCHEMA_VERSION',
      severity: 'error',
      message: `不支持的模型 schemaVersion "${String(workspace.model.schemaVersion)}"，仅支持 "${SUPPORTED_SCHEMA_VERSION}"`,
      filePath: WORKSPACE_FILE_PATHS.ENTITIES,
    });
  }

  // 3. Entities 校验（ID、成员 ID、悬空 parentId）
  const entityIds = sortedKeys(entities);
  for (const key of entityIds) {
    const entity = entities[key];
    if (entity === undefined) continue;
    const filePath = entityFilePath(entity);

    checkIdFormat(entity.id, filePath, 'Entity.id');
    if (key !== entity.id) {
      checkIdFormat(key, filePath, 'Entity map key');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `实体键名 "${key}" 与实体内部 id "${entity.id}" 不一致`,
        filePath,
        targetId: key,
      });
    }
    registerGlobalId(entity.id, filePath, `entity:${entity.kind}`);

    if (entity.members !== undefined) {
      const seenMemberIds = new Set<string>();
      for (const member of entity.members) {
        checkIdFormat(member.id, filePath, `Entity(${entity.id}).member.id`);
        if (seenMemberIds.has(member.id)) {
          errors.push({
            code: 'E_DUPLICATE_ID',
            severity: 'error',
            message: `实体 "${entity.id}" 内存在重复成员标识符 "${member.id}"`,
            filePath,
            targetId: member.id,
          });
        } else {
          seenMemberIds.add(member.id);
        }
      }
    }

    if (entity.parentId !== undefined && entities[entity.parentId] === undefined) {
      warnings.push({
        code: 'W_DANGLING_PARENT',
        severity: 'warning',
        message: `实体 "${entity.id}" 的 parentId "${entity.parentId}" 指向不存在的父实体`,
        filePath,
        targetId: entity.id,
      });
    }
  }

  // 4. parentId 成环检测（DFS / 链式遍历，严格维护 visited 防环保护并输出完整环路路径）
  const visitedGlobal = new Set<string>();
  for (const startId of entityIds) {
    if (visitedGlobal.has(startId)) continue;

    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let currentId: string | undefined = startId;

    while (currentId !== undefined) {
      if (visitedGlobal.has(currentId)) {
        break;
      }
      const existingIdx = pathIndex.get(currentId);
      if (existingIdx !== undefined) {
        const cyclePath = [...path.slice(existingIdx), currentId];
        const cycleEntity = entities[currentId];
        const filePath =
          cycleEntity !== undefined
            ? entityFilePath(cycleEntity)
            : WORKSPACE_FILE_PATHS.ENTITIES;
        errors.push({
          code: 'E_PARENT_CYCLE',
          severity: 'error',
          message: `检测到 parentId 层级成环：${cyclePath.join(' -> ')}`,
          filePath,
          targetId: currentId,
          cyclePath,
        });
        break;
      }

      pathIndex.set(currentId, path.length);
      path.push(currentId);

      const currentEntity: Entity | undefined = entities[currentId];
      if (currentEntity === undefined || currentEntity.parentId === undefined) {
        break;
      }
      if (entities[currentEntity.parentId] === undefined) {
        break;
      }
      currentId = currentEntity.parentId;
    }

    for (const id of path) {
      visitedGlobal.add(id);
    }
  }

  // 5. 分区错位检测（W_PARTITION_MISMATCH）
  if (options?.rawEntityFileSource !== undefined) {
    const sourceKeys = sortedKeys(options.rawEntityFileSource);
    for (const entityId of sourceKeys) {
      const actualSource = options.rawEntityFileSource[entityId];
      const entity = entities[entityId];
      if (actualSource === undefined || entity === undefined) continue;

      const expectedSource: 'entities.yaml' | 'schemas.yaml' =
        isDataSchemaEntityKind(entity.kind) ? 'schemas.yaml' : 'entities.yaml';
      if (actualSource !== expectedSource) {
        warnings.push({
          code: 'W_PARTITION_MISMATCH',
          severity: 'warning',
          message: `实体 "${entityId}"（kind: ${entity.kind}）位于 ${actualSource}，按分区契约应存放于 ${expectedSource}`,
          filePath:
            actualSource === 'schemas.yaml'
              ? WORKSPACE_FILE_PATHS.SCHEMAS
              : WORKSPACE_FILE_PATHS.ENTITIES,
          targetId: entityId,
        });
      }
    }
  }

  // 6. Relations 校验（ID & 悬空引用）
  const relationIds = sortedKeys(relations);
  for (const key of relationIds) {
    const rel = relations[key];
    if (rel === undefined) continue;

    checkIdFormat(rel.id, WORKSPACE_FILE_PATHS.RELATIONS, 'Relation.id');
    if (key !== rel.id) {
      checkIdFormat(key, WORKSPACE_FILE_PATHS.RELATIONS, 'Relation map key');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `关系键名 "${key}" 与关系内部 id "${rel.id}" 不一致`,
        filePath: WORKSPACE_FILE_PATHS.RELATIONS,
        targetId: key,
      });
    }
    registerGlobalId(rel.id, WORKSPACE_FILE_PATHS.RELATIONS, 'relation');

    const sourceEntity = entities[rel.source.entityId];
    if (sourceEntity === undefined) {
      warnings.push({
        code: 'W_DANGLING_REL_REF',
        severity: 'warning',
        message: `关系 "${rel.id}" 的 source.entityId "${rel.source.entityId}" 不存在`,
        filePath: WORKSPACE_FILE_PATHS.RELATIONS,
        targetId: rel.id,
      });
    } else if (rel.source.memberId !== undefined) {
      const hasMember =
        sourceEntity.members?.some((m) => m.id === rel.source.memberId) ?? false;
      if (!hasMember) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `关系 "${rel.id}" 的 source.memberId "${rel.source.memberId}" 在实体 "${sourceEntity.id}" 中不存在`,
          filePath: WORKSPACE_FILE_PATHS.RELATIONS,
          targetId: rel.id,
        });
      }
    }

    const targetEntity = entities[rel.target.entityId];
    if (targetEntity === undefined) {
      warnings.push({
        code: 'W_DANGLING_REL_REF',
        severity: 'warning',
        message: `关系 "${rel.id}" 的 target.entityId "${rel.target.entityId}" 不存在`,
        filePath: WORKSPACE_FILE_PATHS.RELATIONS,
        targetId: rel.id,
      });
    } else if (rel.target.memberId !== undefined) {
      const hasMember =
        targetEntity.members?.some((m) => m.id === rel.target.memberId) ?? false;
      if (!hasMember) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `关系 "${rel.id}" 的 target.memberId "${rel.target.memberId}" 在实体 "${targetEntity.id}" 中不存在`,
          filePath: WORKSPACE_FILE_PATHS.RELATIONS,
          targetId: rel.id,
        });
      }
    }
  }

  // 7. Flows 校验（ID & 悬空 relationId）
  const flowIds = sortedKeys(flows);
  for (const key of flowIds) {
    const flow = flows[key];
    if (flow === undefined) continue;

    checkIdFormat(flow.id, WORKSPACE_FILE_PATHS.FLOWS, 'Flow.id');
    if (key !== flow.id) {
      checkIdFormat(key, WORKSPACE_FILE_PATHS.FLOWS, 'Flow map key');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `链路键名 "${key}" 与链路内部 id "${flow.id}" 不一致`,
        filePath: WORKSPACE_FILE_PATHS.FLOWS,
        targetId: key,
      });
    }
    registerGlobalId(flow.id, WORKSPACE_FILE_PATHS.FLOWS, 'flow');

    // v0.11 接口级入口点校验（entryPoint.entityId & entryPoint.memberId）
    if (flow.entryPoint !== undefined) {
      const epEntity = entities[flow.entryPoint.entityId];
      if (epEntity === undefined) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `链路 "${flow.id}" 的 entryPoint 引用了不存在的实体 "${flow.entryPoint.entityId}"`,
          filePath: WORKSPACE_FILE_PATHS.FLOWS,
          targetId: flow.id,
        });
      } else if (
        flow.entryPoint.memberId !== undefined &&
        flow.entryPoint.memberId !== '' &&
        !(epEntity.members?.some((m) => m.id === flow.entryPoint?.memberId) ?? false)
      ) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `链路 "${flow.id}" 的 entryPoint 引用了不存在的成员 "${flow.entryPoint.entityId}.${flow.entryPoint.memberId}"`,
          filePath: WORKSPACE_FILE_PATHS.FLOWS,
          targetId: flow.id,
        });
      }
    }

    for (const step of flow.steps) {
      const rel = relations[step.relationId];
      if (rel === undefined) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `链路 "${flow.id}" 的步骤 #${step.order} 引用了不存在的关系 "${step.relationId}"`,
          filePath: WORKSPACE_FILE_PATHS.FLOWS,
          targetId: flow.id,
        });
      } else if (step.memberId !== undefined && step.memberId !== '') {
        const targetEnt = entities[rel.target.entityId];
        const sourceEnt = entities[rel.source.entityId];
        const foundInTarget = targetEnt?.members?.some((m) => m.id === step.memberId) ?? false;
        const foundInSource = sourceEnt?.members?.some((m) => m.id === step.memberId) ?? false;
        if (!foundInTarget && !foundInSource) {
          warnings.push({
            code: 'W_DANGLING_REL_REF',
            severity: 'warning',
            message: `链路 "${flow.id}" 的步骤 #${step.order} 引用的 memberId "${step.memberId}" 在关系两端实体中均不存在`,
            filePath: WORKSPACE_FILE_PATHS.FLOWS,
            targetId: flow.id,
          });
        }
      }
      if (step.subFlowId !== undefined && step.subFlowId !== '') {
        if (step.subFlowId === flow.id) {
          warnings.push({
            code: 'W_DANGLING_REL_REF',
            severity: 'warning',
            message: `链路 "${flow.id}" 的步骤 #${step.order} 的 subFlowId 指向自身（自递归引用）`,
            filePath: WORKSPACE_FILE_PATHS.FLOWS,
            targetId: flow.id,
          });
        } else if (flows[step.subFlowId] === undefined) {
          warnings.push({
            code: 'W_DANGLING_REL_REF',
            severity: 'warning',
            message: `链路 "${flow.id}" 的步骤 #${step.order} 引用的子链路 subFlowId "${step.subFlowId}" 不存在`,
            filePath: WORKSPACE_FILE_PATHS.FLOWS,
            targetId: flow.id,
          });
        }
      }
    }
  }

  // 7.5. ADRs 校验（ID & 关联实体/关系引用）
  const adrs = workspace.model.adrs ?? {};
  for (const key of sortedKeys(adrs)) {
    const adr = adrs[key];
    if (adr === undefined) continue;
    checkIdFormat(adr.id, WORKSPACE_FILE_PATHS.ADRS, 'ADR.id');
    if (key !== adr.id) {
      checkIdFormat(key, WORKSPACE_FILE_PATHS.ADRS, 'ADR map key');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `ADR 键名 "${key}" 与内部 id "${adr.id}" 不一致`,
        filePath: WORKSPACE_FILE_PATHS.ADRS,
        targetId: key,
      });
    }
    registerGlobalId(adr.id, WORKSPACE_FILE_PATHS.ADRS, 'adr');
    for (const eid of adr.entityIds ?? []) {
      if (entities[eid] === undefined) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `ADR "${adr.id}" 关联的实体 "${eid}" 不存在`,
          filePath: WORKSPACE_FILE_PATHS.ADRS,
          targetId: adr.id,
        });
      }
    }
    for (const rid of adr.relationIds ?? []) {
      if (relations[rid] === undefined) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `ADR "${adr.id}" 关联的关系 "${rid}" 不存在`,
          filePath: WORKSPACE_FILE_PATHS.ADRS,
          targetId: adr.id,
        });
      }
    }
    if (adr.supersededBy !== undefined && adrs[adr.supersededBy] === undefined) {
      warnings.push({
        code: 'W_DANGLING_REL_REF',
        severity: 'warning',
        message: `ADR "${adr.id}" 的 supersededBy "${adr.supersededBy}" 指向不存在的 ADR`,
        filePath: WORKSPACE_FILE_PATHS.ADRS,
        targetId: adr.id,
      });
    }
  }

  // 7.6. Overlays 校验（ID & 覆写实体引用）
  const overlays = workspace.model.overlays ?? {};
  for (const key of sortedKeys(overlays)) {
    const overlay = overlays[key];
    if (overlay === undefined) continue;
    const ovPath = WORKSPACE_FILE_PATHS.overlayPath(key);
    checkIdFormat(overlay.id, ovPath, 'Overlay.id');
    if (key !== overlay.id) {
      checkIdFormat(key, ovPath, 'Overlay file stem');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `Overlay 文件名 "${key}" 与内部 id "${overlay.id}" 不一致`,
        filePath: ovPath,
        targetId: key,
      });
    }
    registerGlobalId(overlay.id, ovPath, 'overlay');
    for (const eid of sortedKeys(overlay.entityOverrides)) {
      if (entities[eid] === undefined) {
        warnings.push({
          code: 'W_DANGLING_REL_REF',
          severity: 'warning',
          message: `环境叠加层 "${overlay.id}" 覆写了不存在的实体 "${eid}"`,
          filePath: ovPath,
          targetId: eid,
        });
      }
    }
  }

  // 8. Views 校验（schemaVersion、ID、VisualGroup ID、悬空节点、默认链路、生命线顺序与边投影）
  const viewIds = sortedKeys(workspace.views);
  if (
    workspace.config.defaultViewId !== '' &&
    viewIds.length > 0 &&
    workspace.views[workspace.config.defaultViewId] === undefined
  ) {
    warnings.push({
      code: 'W_DANGLING_VIEW_NODE',
      severity: 'warning',
      message: `工作区 defaultViewId "${workspace.config.defaultViewId}" 指向不存在的视图`,
      filePath: WORKSPACE_FILE_PATHS.WORKSPACE,
      targetId: workspace.config.defaultViewId,
    });
  }

  for (const key of viewIds) {
    const view = workspace.views[key];
    if (view === undefined) continue;
    const filePath = WORKSPACE_FILE_PATHS.viewPath(key);

    if (view.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
      errors.push({
        code: 'E_SCHEMA_VERSION',
        severity: 'error',
        message: `视图 "${key}" 的 schemaVersion "${String(view.schemaVersion)}" 不受支持，仅支持 "${SUPPORTED_SCHEMA_VERSION}"`,
        filePath,
        targetId: key,
      });
    }

    checkIdFormat(view.id, filePath, 'ViewDocument.id');
    if (key !== view.id) {
      checkIdFormat(key, filePath, 'ViewDocument file stem');
      errors.push({
        code: 'E_INVALID_ID',
        severity: 'error',
        message: `视图文件名主干 "${key}" 与视图内部 id "${view.id}" 不一致`,
        filePath,
        targetId: key,
      });
    }
    registerGlobalId(view.id, filePath, 'view');

    if (view.rootEntityId !== undefined && entities[view.rootEntityId] === undefined) {
      warnings.push({
        code: 'W_DANGLING_VIEW_NODE',
        severity: 'warning',
        message: `视图 "${view.id}" 的 rootEntityId "${view.rootEntityId}" 指向不存在的实体`,
        filePath,
        targetId: view.rootEntityId,
      });
    }

    if (view.defaultFlowId !== undefined && flows[view.defaultFlowId] === undefined) {
      warnings.push({
        code: 'W_DANGLING_REL_REF',
        severity: 'warning',
        message: `视图 "${view.id}" 的 defaultFlowId "${view.defaultFlowId}" 指向不存在的链路`,
        filePath,
        targetId: view.defaultFlowId,
      });
    }

    if (view.lifelineOrder !== undefined) {
      for (const lifelineEntityId of view.lifelineOrder) {
        if (entities[lifelineEntityId] === undefined) {
          warnings.push({
            code: 'W_DANGLING_VIEW_NODE',
            severity: 'warning',
            message: `时序视图 "${view.id}" 的 lifelineOrder 引用了不存在的实体 "${lifelineEntityId}"`,
            filePath,
            targetId: lifelineEntityId,
          });
        }
      }
    }

    if (view.visualGroups !== undefined) {
      const seenGroupIds = new Set<string>();
      for (const group of view.visualGroups) {
        checkIdFormat(group.id, filePath, `View(${view.id}).visualGroup.id`);
        if (seenGroupIds.has(group.id)) {
          errors.push({
            code: 'E_DUPLICATE_ID',
            severity: 'error',
            message: `视图 "${view.id}" 内存在重复视觉分组标识符 "${group.id}"`,
            filePath,
            targetId: group.id,
          });
        } else {
          seenGroupIds.add(group.id);
        }
      }
    }

    for (const nodeEntityId of sortedKeys(view.nodes)) {
      if (entities[nodeEntityId] === undefined) {
        warnings.push({
          code: 'W_DANGLING_VIEW_NODE',
          severity: 'warning',
          message: `视图 "${view.id}" 引用了不存在的实体节点 "${nodeEntityId}"`,
          filePath,
          targetId: nodeEntityId,
        });
      }
    }

    if (view.edges !== undefined) {
      for (const edgeKey of sortedKeys(view.edges)) {
        if (!isEdgeProjectionKeyValid(edgeKey, entities, relations, view.nodes)) {
          warnings.push({
            code: 'W_DANGLING_VIEW_EDGE',
            severity: 'warning',
            message: `视图 "${view.id}" 引用了不存在的关系边投影 "${edgeKey}"`,
            filePath,
            targetId: edgeKey,
          });
        }
      }
    }
  }

  // 8. 校验 rules.yaml 中的规则 ID 格式与全局唯一性
  if (workspace.rules !== undefined && workspace.rules.length > 0) {
    const seenRuleIds = new Set<string>();
    for (const rule of workspace.rules) {
      checkIdFormat(rule.id, WORKSPACE_FILE_PATHS.RULES, `Rule(${rule.id}).id`);
      if (seenRuleIds.has(rule.id)) {
        errors.push({
          code: 'E_DUPLICATE_ID',
          severity: 'error',
          message: `架构规则文件 rules.yaml 中存在重复规则标识符 "${rule.id}"`,
          filePath: WORKSPACE_FILE_PATHS.RULES,
          targetId: rule.id,
        });
      } else {
        seenRuleIds.add(rule.id);
      }
    }
  }

  return {
    hasHardErrors: errors.length > 0,
    errors,
    warnings,
  };
}

function cloneWorkspace(workspace: WorkspaceState): WorkspaceState {
  return structuredClone(workspace);
}

/**
 * 一键自愈（Phase 1）：
 * 仅清理可安全修复的 Soft Warnings（悬空 parentId、悬空关系/成员/链路步骤引用、悬空视图节点与边投影、分区错位归位提示），
 * 绝不静默篡改 Hard Error 语义结构。
 */
export function healWorkspace(
  workspace: WorkspaceState,
  options?: ValidateOptions,
): HealResult {
  const healed = cloneWorkspace(workspace);
  const fixedSummary: string[] = [];
  let fixedCount = 0;

  const { entities, relations, flows } = healed.model;

  // 1. 清理悬空 parentId（W_DANGLING_PARENT）
  for (const entityId of sortedKeys(entities)) {
    const entity = entities[entityId];
    if (entity === undefined) continue;
    if (entity.parentId !== undefined && entities[entity.parentId] === undefined) {
      const danglingParent = entity.parentId;
      delete entity.parentId;
      fixedCount += 1;
      fixedSummary.push(`清理实体 ${entityId} 的悬空父级引用 parentId=${danglingParent}`);
    }
  }

  // 2. 清理悬空关系与悬空成员引用（W_DANGLING_REL_REF）
  for (const relId of sortedKeys(relations)) {
    const rel = relations[relId];
    if (rel === undefined) continue;

    const sourceEntity = entities[rel.source.entityId];
    const targetEntity = entities[rel.target.entityId];
    if (sourceEntity === undefined || targetEntity === undefined) {
      delete relations[relId];
      fixedCount += 1;
      fixedSummary.push(
        `移除悬空关系 ${relId}（${rel.source.entityId} -> ${rel.target.entityId}）`,
      );
      continue;
    }

    if (rel.source.memberId !== undefined) {
      const hasSourceMember =
        sourceEntity.members?.some((m) => m.id === rel.source.memberId) ?? false;
      if (!hasSourceMember) {
        const missingMember = rel.source.memberId;
        delete rel.source.memberId;
        fixedCount += 1;
        fixedSummary.push(
          `清理关系 ${relId} 的悬空源成员引用 ${sourceEntity.id}.${missingMember}`,
        );
      }
    }

    if (rel.target.memberId !== undefined) {
      const hasTargetMember =
        targetEntity.members?.some((m) => m.id === rel.target.memberId) ?? false;
      if (!hasTargetMember) {
        const missingMember = rel.target.memberId;
        delete rel.target.memberId;
        fixedCount += 1;
        fixedSummary.push(
          `清理关系 ${relId} 的悬空目标成员引用 ${targetEntity.id}.${missingMember}`,
        );
      }
    }
  }

  // 3. 清理链路中引用已不存在关系/成员/入口点的步骤（W_DANGLING_REL_REF）
  for (const flowId of sortedKeys(flows)) {
    const flow: Flow | undefined = flows[flowId];
    if (flow === undefined) continue;

    if (flow.entryPoint !== undefined) {
      const epEnt = entities[flow.entryPoint.entityId];
      if (epEnt === undefined) {
        delete flow.entryPoint;
        fixedCount += 1;
        fixedSummary.push(`清理链路 ${flowId} 的悬空入口实体引用`);
      } else if (
        flow.entryPoint.memberId !== undefined &&
        !(epEnt.members?.some((m) => m.id === flow.entryPoint?.memberId) ?? false)
      ) {
        const missingEpMember = flow.entryPoint.memberId;
        delete flow.entryPoint.memberId;
        fixedCount += 1;
        fixedSummary.push(
          `清理链路 ${flowId} 入口点的悬空成员引用 ${epEnt.id}.${missingEpMember}`,
        );
      }
    }

    const validSteps = flow.steps.filter((step) => {
      const rel = relations[step.relationId];
      if (rel === undefined) {
        fixedCount += 1;
        fixedSummary.push(
          `移除链路 ${flowId} 步骤 #${step.order} 中的悬空关系引用 ${step.relationId}`,
        );
        return false;
      }
      if (step.memberId !== undefined) {
        const srcEnt = entities[rel.source.entityId];
        const tgtEnt = entities[rel.target.entityId];
        const hasMember =
          (srcEnt?.members?.some((m) => m.id === step.memberId) ?? false) ||
          (tgtEnt?.members?.some((m) => m.id === step.memberId) ?? false);
        if (!hasMember) {
          const missingMid = step.memberId;
          delete step.memberId;
          fixedCount += 1;
          fixedSummary.push(
            `清理链路 ${flowId} 步骤 #${step.order} 中的悬空成员引用 ${missingMid}`,
          );
        }
      }
      if (
        step.subFlowId !== undefined &&
        (flows[step.subFlowId] === undefined || step.subFlowId === flowId)
      ) {
        const missingSub = step.subFlowId;
        delete step.subFlowId;
        fixedCount += 1;
        fixedSummary.push(
          `清理链路 ${flowId} 步骤 #${step.order} 中的失效子链路引用 ${missingSub}`,
        );
      }
      return true;
    });
    flow.steps = validSteps;
  }

  // 3.5 清理 ADR 中的悬空实体/关系/替代引用
  if (healed.model.adrs !== undefined) {
    for (const adrId of sortedKeys(healed.model.adrs)) {
      const adr = healed.model.adrs[adrId];
      if (adr === undefined) continue;
      if (adr.entityIds !== undefined) {
        const nextEids = adr.entityIds.filter((eid) => entities[eid] !== undefined);
        if (nextEids.length !== adr.entityIds.length) {
          fixedCount += adr.entityIds.length - nextEids.length;
          fixedSummary.push(`清理 ADR ${adrId} 中的悬空实体引用`);
          if (nextEids.length > 0) adr.entityIds = nextEids;
          else delete adr.entityIds;
        }
      }
      if (adr.relationIds !== undefined) {
        const nextRids = adr.relationIds.filter((rid) => relations[rid] !== undefined);
        if (nextRids.length !== adr.relationIds.length) {
          fixedCount += adr.relationIds.length - nextRids.length;
          fixedSummary.push(`清理 ADR ${adrId} 中的悬空关系引用`);
          if (nextRids.length > 0) adr.relationIds = nextRids;
          else delete adr.relationIds;
        }
      }
      if (adr.supersededBy !== undefined && healed.model.adrs[adr.supersededBy] === undefined) {
        const missingSup = adr.supersededBy;
        delete adr.supersededBy;
        fixedCount += 1;
        fixedSummary.push(`清理 ADR ${adrId} 的悬空替代引用 supersededBy=${missingSup}`);
      }
    }
  }

  // 3.6 清理环境叠加层中的悬空实体覆盖键
  if (healed.model.overlays !== undefined) {
    for (const envId of sortedKeys(healed.model.overlays)) {
      const overlay = healed.model.overlays[envId];
      if (overlay === undefined) continue;
      for (const eid of sortedKeys(overlay.entityOverrides)) {
        if (entities[eid] === undefined) {
          delete overlay.entityOverrides[eid];
          fixedCount += 1;
          fixedSummary.push(`清理环境叠加层 ${envId} 中的悬空实体覆盖 ${eid}`);
        }
      }
    }
  }

  // 4. 清理悬空视图节点、rootEntityId 与悬空边投影（W_DANGLING_VIEW_NODE / W_DANGLING_VIEW_EDGE）
  for (const viewId of sortedKeys(healed.views)) {
    const view: ViewDocument | undefined = healed.views[viewId];
    if (view === undefined) continue;

    if (view.rootEntityId !== undefined && entities[view.rootEntityId] === undefined) {
      const missingRoot = view.rootEntityId;
      delete view.rootEntityId;
      fixedCount += 1;
      fixedSummary.push(`清理视图 ${viewId} 的悬空 rootEntityId=${missingRoot}`);
    }

    if (view.defaultFlowId !== undefined && flows[view.defaultFlowId] === undefined) {
      const missingFlow = view.defaultFlowId;
      delete view.defaultFlowId;
      fixedCount += 1;
      fixedSummary.push(`清理视图 ${viewId} 的悬空 defaultFlowId=${missingFlow}`);
    }

    if (view.lifelineOrder !== undefined) {
      const nextLifelines = view.lifelineOrder.filter((eid) => entities[eid] !== undefined);
      if (nextLifelines.length !== view.lifelineOrder.length) {
        fixedCount += view.lifelineOrder.length - nextLifelines.length;
        fixedSummary.push(`清理时序视图 ${viewId} 中失效的 lifelineOrder 实体引用`);
        if (nextLifelines.length > 0) view.lifelineOrder = nextLifelines;
        else delete view.lifelineOrder;
      }
    }

    for (const nodeId of sortedKeys(view.nodes)) {
      if (entities[nodeId] === undefined) {
        delete view.nodes[nodeId];
        fixedCount += 1;
        fixedSummary.push(`移除视图 ${viewId} 中的悬空节点引用 ${nodeId}`);
      }
    }

    if (view.edges !== undefined) {
      const cleanedEdges: Record<string, EdgeProjection> = {};
      for (const edgeKey of sortedKeys(view.edges)) {
        const edgeProj = view.edges[edgeKey];
        if (edgeProj === undefined) continue;
        if (!isEdgeProjectionKeyValid(edgeKey, entities, relations, view.nodes)) {
          fixedCount += 1;
          fixedSummary.push(`移除视图 ${viewId} 中的悬空边投影 ${edgeKey}`);
          continue;
        }
        cleanedEdges[edgeKey] = edgeProj;
      }

      if (Object.keys(cleanedEdges).length === 0) {
        delete view.edges;
      } else {
        view.edges = cleanedEdges;
      }
    }
  }

  // 5. 分区错位归位统计（W_PARTITION_MISMATCH）：后续序列化时自动路由至正确分区文件
  if (options?.rawEntityFileSource !== undefined) {
    for (const entityId of sortedKeys(options.rawEntityFileSource)) {
      const actualSource = options.rawEntityFileSource[entityId];
      const entity = entities[entityId];
      if (actualSource === undefined || entity === undefined) continue;
      const expectedSource: 'entities.yaml' | 'schemas.yaml' =
        isDataSchemaEntityKind(entity.kind) ? 'schemas.yaml' : 'entities.yaml';
      if (actualSource !== expectedSource) {
        fixedCount += 1;
        fixedSummary.push(
          `将实体 ${entityId}（kind: ${entity.kind}）从 ${actualSource} 归位至 ${expectedSource}`,
        );
      }
    }
  }

  return {
    workspace: healed,
    fixedCount,
    fixedSummary,
  };
}
