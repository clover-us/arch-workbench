import { measureCardBounds, resolveEffectiveLod } from '../../core/engine/utils/cardMetrics';
import type { Entity, LodLevel, ViewDocument } from '../../core/schema/types';

export interface GroupL2BadgeInfo {
  hasL2View: boolean;
  isDomain: boolean;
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

  const allEntities = Object.values(entities);
  const allViews = Object.values(views);

  for (const g of groups) {
    const lowerTitle = g.title.trim().toLowerCase();
    let matchedDomainId = allEntities.find(
      (e) => e.kind === 'domain' && e.name.trim().toLowerCase() === lowerTitle,
    )?.id;
    if (matchedDomainId === undefined) {
      for (const [nid, node] of Object.entries(activeView.nodes)) {
        const ent = entities[nid];
        if (ent?.parentId === undefined) continue;
        if (entities[ent.parentId]?.kind !== 'domain') continue;
        const effLod = resolveEffectiveLod(lod, node.lodOverride);
        const bounds = measureCardBounds(ent, node.x, node.y, effLod, node.collapsed === true);
        const cx = node.x + (node.width ?? bounds.width) / 2;
        const cy = node.y + (node.height ?? bounds.height) / 2;
        if (cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
          matchedDomainId = ent.parentId;
          break;
        }
      }
    }
    const hasL2View =
      matchedDomainId !== undefined &&
      allViews.some((v) => v.kind === 'architecture' && v.rootEntityId === matchedDomainId);
    map[g.id] = {
      hasL2View,
      isDomain: matchedDomainId !== undefined || g.tone === 'violet',
    };
  }

  return map;
}
