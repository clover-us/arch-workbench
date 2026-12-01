import { measureCardBounds, resolveEffectiveLod } from '../../core/engine/utils/cardMetrics';
import type { Entity, LodLevel, ViewDocument } from '../../core/schema/types';

export interface GroupL2BadgeInfo {
  hasL2View: boolean;
  isDomain: boolean;
  /** 若该分组映射到语义业务域实体，直接透传实时域名称（不脏标视图文件） */
  domainName?: string;
}

/**
 * 纯函数：统一解析 VisualGroup 对应的语义业务域（Domain）实体 ID。
 * 渲染层（VisualGroupLayer）与写操作层（updateVisualGroup）共用同一判定口径，
 * 杜绝 L1 重命名分组时因判定不一致导致“改名后又被旧域名称覆写弹回”。
 * 纯视觉分组（非紫域样式、无 L2 视图且标题未命中业务域）严格返回 undefined，严守 Model/View 隔离。
 */
export function resolveVisualGroupLinkedDomainId(
  view: ViewDocument,
  group: NonNullable<ViewDocument['visualGroups']>[number],
  entities: Record<string, Entity>,
  views: Record<string, ViewDocument>,
  lod: LodLevel = 'standard',
): string | undefined {
  const allEntities = Object.values(entities);
  const allViews = Object.values(views);
  const lowerTitle = group.title.trim().toLowerCase();

  // 1. 统计分组框内节点的 domain parentId 多数归属（容忍个别跨归属节点，避免 size !== 1 导致失效）
  const domainCounts = new Map<string, number>();
  for (const [nid, node] of Object.entries(view.nodes)) {
    const ent = entities[nid];
    if (ent?.parentId === undefined) continue;
    if (entities[ent.parentId]?.kind !== 'domain') continue;
    const effLod = resolveEffectiveLod(lod, node.lodOverride);
    const bounds = measureCardBounds(ent, node.x, node.y, effLod, node.collapsed === true);
    const cx = node.x + (node.width ?? bounds.width) / 2;
    const cy = node.y + (node.height ?? bounds.height) / 2;
    if (cx >= group.x && cx <= group.x + group.width && cy >= group.y && cy <= group.y + group.height) {
      domainCounts.set(ent.parentId, (domainCounts.get(ent.parentId) ?? 0) + 1);
    }
  }

  let dominantDomainId: string | undefined;
  let dominantCount = 0;
  for (const [domId, cnt] of domainCounts.entries()) {
    if (cnt > dominantCount || (cnt === dominantCount && dominantDomainId !== undefined && domId < dominantDomainId)) {
      dominantDomainId = domId;
      dominantCount = cnt;
    }
  }

  if (dominantDomainId !== undefined) {
    const domEnt = entities[dominantDomainId];
    const hasL2View = allViews.some(
      (v) => v.kind === 'architecture' && v.rootEntityId === dominantDomainId,
    );
    const titleMatchesDom =
      domEnt !== undefined && domEnt.name.trim().toLowerCase() === lowerTitle;
    if (group.tone === 'violet' || hasL2View || titleMatchesDom) {
      return dominantDomainId;
    }
  }

  // 2. 回退：按分组标题精确匹配 domain 实体名称
  if (lowerTitle !== '') {
    const nameMatch = allEntities.find(
      (e) => e.kind === 'domain' && e.name.trim().toLowerCase() === lowerTitle,
    );
    if (nameMatch !== undefined) {
      return nameMatch.id;
    }
  }

  return undefined;
}

/**
 * 纯函数：为当前视图内每个 VisualGroup 计算其对应的 L2 业务域下钻徽章状态
 */
export function computeGroupL2BadgeMap(
  activeView: ViewDocument | undefined,
  entities: Record<string, Entity>,
  views: Record<string, ViewDocument>,
  lod: LodLevel,
): Record<string, GroupL2BadgeInfo> {
  const map: Record<string, GroupL2BadgeInfo> = {};
  if (activeView === undefined) return map;
  const groups = activeView.visualGroups ?? [];
  if (groups.length === 0) return map;

  const allViews = Object.values(views);

  for (const g of groups) {
    const matchedDomainId = resolveVisualGroupLinkedDomainId(activeView, g, entities, views, lod);
    const matchedDomainName =
      matchedDomainId !== undefined ? entities[matchedDomainId]?.name : undefined;
    const hasL2View =
      matchedDomainId !== undefined &&
      allViews.some((v) => v.kind === 'architecture' && v.rootEntityId === matchedDomainId);
    map[g.id] = {
      hasL2View,
      isDomain: matchedDomainId !== undefined || g.tone === 'violet',
      ...(matchedDomainName !== undefined ? { domainName: matchedDomainName } : {}),
    };
  }

  return map;
}
