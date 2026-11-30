// ============================================================================
// Arch Workbench Semantic Diff Engine (v0.8)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Compares two WorkspaceState snapshots at the semantic architecture level
// (entities, members/columns, relations, flows, and view projection summaries).
// ============================================================================

import type {
  Entity,
  EntityMember,
  Flow,
  Relation,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';

export interface EntityAddedDiff {
  id: string;
  kind: Entity['kind'];
  name: string;
  tech: string[];
}

export interface EntityRemovedDiff {
  id: string;
  kind: Entity['kind'];
  name: string;
}

export interface EntityModifiedDiff {
  id: string;
  kind: Entity['kind'];
  name: string;
  changes: string[];
}

export interface RelationDiffItem {
  id: string;
  kind: Relation['kind'];
  sourceId: string;
  targetId: string;
  protocol?: string;
  label?: string;
  changes?: string[];
}

export interface FlowDiffItem {
  id: string;
  name: string;
  stepCount: number;
  changes?: string[];
}

export interface ViewDiffItem {
  id: string;
  name: string;
  kind: ViewDocument['kind'];
  changes?: string[];
}

export interface AdrDiffItem {
  id: string;
  title: string;
  status: string;
  changes?: string[];
}

export interface OverlayDiffItem {
  id: string;
  name: string;
  overrideCount: number;
  changes?: string[];
}

export interface SemanticDiffReport {
  hasChanges: boolean;
  summary: {
    entitiesAdded: number;
    entitiesRemoved: number;
    entitiesModified: number;
    relationsAdded: number;
    relationsRemoved: number;
    relationsModified: number;
    flowsAdded: number;
    flowsRemoved: number;
    flowsModified: number;
    adrsAdded: number;
    adrsRemoved: number;
    adrsModified: number;
    overlaysAdded: number;
    overlaysRemoved: number;
    overlaysModified: number;
    viewsAdded: number;
    viewsRemoved: number;
    viewsModified: number;
  };
  entities: {
    added: EntityAddedDiff[];
    removed: EntityRemovedDiff[];
    modified: EntityModifiedDiff[];
  };
  relations: {
    added: RelationDiffItem[];
    removed: RelationDiffItem[];
    modified: RelationDiffItem[];
  };
  flows: {
    added: FlowDiffItem[];
    removed: FlowDiffItem[];
    modified: FlowDiffItem[];
  };
  adrs: {
    added: AdrDiffItem[];
    removed: AdrDiffItem[];
    modified: AdrDiffItem[];
  };
  overlays: {
    added: OverlayDiffItem[];
    removed: OverlayDiffItem[];
    modified: OverlayDiffItem[];
  };
  views: {
    added: ViewDiffItem[];
    removed: ViewDiffItem[];
    modified: ViewDiffItem[];
  };
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareAscii);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function formatEndpoint(entityId: string, memberId?: string): string {
  return memberId !== undefined && memberId !== '' ? `${entityId}.${memberId}` : entityId;
}

function diffMembers(prev: EntityMember[] | undefined, next: EntityMember[] | undefined): string[] {
  const changes: string[] = [];
  const prevMap = new Map<string, EntityMember>();
  const nextMap = new Map<string, EntityMember>();

  for (const m of prev ?? []) prevMap.set(m.id, m);
  for (const m of next ?? []) nextMap.set(m.id, m);

  const allIds = Array.from(new Set([...prevMap.keys(), ...nextMap.keys()])).sort(compareAscii);
  for (const id of allIds) {
    const a = prevMap.get(id);
    const b = nextMap.get(id);
    if (a === undefined && b !== undefined) {
      const dtype = b.dataType !== undefined ? `: ${b.dataType}` : '';
      changes.push(`+${b.kind} ${b.name}${dtype}`);
    } else if (a !== undefined && b === undefined) {
      changes.push(`-${a.kind} ${a.name}`);
    } else if (a !== undefined && b !== undefined) {
      if (stableJson(a) !== stableJson(b)) {
        const sub: string[] = [];
        if (a.name !== b.name) sub.push(`name ${a.name} -> ${b.name}`);
        if (a.dataType !== b.dataType) sub.push(`type ${a.dataType ?? '-'} -> ${b.dataType ?? '-'}`);
        if (stableJson(a.constraints ?? []) !== stableJson(b.constraints ?? [])) {
          sub.push(`constraints [${(a.constraints ?? []).join(',')}] -> [${(b.constraints ?? []).join(',')}]`);
        }
        if (a.description !== b.description) sub.push('description');
        changes.push(`~${b.kind} ${b.name}${sub.length > 0 ? ` (${sub.join('; ')})` : ''}`);
      }
    }
  }
  return changes;
}

function diffEntity(prev: Entity, next: Entity): string[] {
  const changes: string[] = [];
  if (prev.kind !== next.kind) changes.push(`kind: ${prev.kind} -> ${next.kind}`);
  if (prev.name !== next.name) changes.push(`name: "${prev.name}" -> "${next.name}"`);
  if ((prev.parentId ?? '') !== (next.parentId ?? '')) {
    changes.push(`parentId: ${prev.parentId ?? '(none)'} -> ${next.parentId ?? '(none)'}`);
  }
  if ((prev.summary ?? '') !== (next.summary ?? '')) {
    changes.push('summary updated');
  }
  if (stableJson(prev.tech ?? []) !== stableJson(next.tech ?? [])) {
    changes.push(`tech: [${(prev.tech ?? []).join(', ')}] -> [${(next.tech ?? []).join(', ')}]`);
  }
  if (stableJson(prev.spec ?? {}) !== stableJson(next.spec ?? {})) {
    changes.push('spec updated');
  }
  if (stableJson(prev.tags ?? []) !== stableJson(next.tags ?? [])) {
    changes.push(`tags: [${(prev.tags ?? []).join(', ')}] -> [${(next.tags ?? []).join(', ')}]`);
  }
  if (stableJson(prev.links ?? []) !== stableJson(next.links ?? [])) {
    changes.push('links updated');
  }
  if (stableJson(prev.meta ?? {}) !== stableJson(next.meta ?? {})) {
    changes.push('meta updated');
  }
  changes.push(...diffMembers(prev.members, next.members));
  return changes;
}

function diffRelation(prev: Relation, next: Relation): string[] {
  const changes: string[] = [];
  if (prev.kind !== next.kind) changes.push(`kind: ${prev.kind} -> ${next.kind}`);
  const prevSrc = formatEndpoint(prev.source.entityId, prev.source.memberId);
  const nextSrc = formatEndpoint(next.source.entityId, next.source.memberId);
  if (prevSrc !== nextSrc) changes.push(`source: ${prevSrc} -> ${nextSrc}`);
  const prevDst = formatEndpoint(prev.target.entityId, prev.target.memberId);
  const nextDst = formatEndpoint(next.target.entityId, next.target.memberId);
  if (prevDst !== nextDst) changes.push(`target: ${prevDst} -> ${nextDst}`);
  if ((prev.protocol ?? '') !== (next.protocol ?? '')) {
    changes.push(`protocol: ${prev.protocol ?? '-'} -> ${next.protocol ?? '-'}`);
  }
  if ((prev.label ?? '') !== (next.label ?? '')) {
    changes.push(`label: "${prev.label ?? ''}" -> "${next.label ?? ''}"`);
  }
  if ((prev.cardinality ?? '') !== (next.cardinality ?? '')) {
    changes.push(`cardinality: ${prev.cardinality ?? '-'} -> ${next.cardinality ?? '-'}`);
  }
  if (prev.timeoutMs !== next.timeoutMs) {
    changes.push(`timeoutMs: ${prev.timeoutMs ?? '-'} -> ${next.timeoutMs ?? '-'}`);
  }
  if (prev.retryable !== next.retryable) {
    changes.push(`retryable: ${String(prev.retryable ?? false)} -> ${String(next.retryable ?? false)}`);
  }
  if (prev.bidirectional !== next.bidirectional) {
    changes.push(`bidirectional: ${String(prev.bidirectional ?? false)} -> ${String(next.bidirectional ?? false)}`);
  }
  if ((prev.description ?? '') !== (next.description ?? '')) {
    changes.push('description updated');
  }
  return changes;
}

function diffFlow(prev: Flow, next: Flow): string[] {
  const changes: string[] = [];
  if (prev.name !== next.name) changes.push(`name: "${prev.name}" -> "${next.name}"`);
  if (stableJson(prev.entryPoint ?? null) !== stableJson(next.entryPoint ?? null)) {
    changes.push('entryPoint updated');
  }
  if ((prev.category ?? '') !== (next.category ?? '')) {
    changes.push(`category: ${prev.category ?? '-'} -> ${next.category ?? '-'}`);
  }
  if ((prev.criticality ?? '') !== (next.criticality ?? '')) {
    changes.push(`criticality: ${prev.criticality ?? '-'} -> ${next.criticality ?? '-'}`);
  }
  if ((prev.trigger ?? '') !== (next.trigger ?? '')) {
    changes.push(`trigger: ${prev.trigger ?? '-'} -> ${next.trigger ?? '-'}`);
  }
  if ((prev.description ?? '') !== (next.description ?? '')) {
    changes.push('description updated');
  }
  if (stableJson(prev.steps) !== stableJson(next.steps)) {
    changes.push(`steps: ${prev.steps.length} -> ${next.steps.length} (sequence updated)`);
  }
  return changes;
}

function diffView(prev: ViewDocument, next: ViewDocument): string[] {
  const changes: string[] = [];
  if (prev.name !== next.name) changes.push(`name: "${prev.name}" -> "${next.name}"`);
  if (prev.kind !== next.kind) changes.push(`kind: ${prev.kind} -> ${next.kind}`);
  if ((prev.dataModelKind ?? '') !== (next.dataModelKind ?? '')) {
    changes.push(`dataModelKind: ${prev.dataModelKind ?? '-'} -> ${next.dataModelKind ?? '-'}`);
  }
  if ((prev.rootEntityId ?? '') !== (next.rootEntityId ?? '')) {
    changes.push(`rootEntityId: ${prev.rootEntityId ?? '-'} -> ${next.rootEntityId ?? '-'}`);
  }
  if ((prev.defaultFlowId ?? '') !== (next.defaultFlowId ?? '')) {
    changes.push(`defaultFlowId: ${prev.defaultFlowId ?? '-'} -> ${next.defaultFlowId ?? '-'}`);
  }
  if (stableJson(prev.lifelineOrder ?? []) !== stableJson(next.lifelineOrder ?? [])) {
    changes.push('lifelineOrder updated');
  }
  if (prev.autoRollupEdges !== next.autoRollupEdges) {
    changes.push(`autoRollupEdges: ${String(prev.autoRollupEdges ?? true)} -> ${String(next.autoRollupEdges ?? true)}`);
  }
  if (prev.consolidateEdges !== next.consolidateEdges) {
    changes.push(`consolidateEdges: ${String(prev.consolidateEdges ?? true)} -> ${String(next.consolidateEdges ?? true)}`);
  }
  const prevNodes = Object.keys(prev.nodes).sort(compareAscii);
  const nextNodes = Object.keys(next.nodes).sort(compareAscii);
  const addedNodes = nextNodes.filter((id) => prev.nodes[id] === undefined);
  const removedNodes = prevNodes.filter((id) => next.nodes[id] === undefined);
  if (addedNodes.length > 0) changes.push(`+${addedNodes.length} node(s): ${addedNodes.slice(0, 4).join(', ')}${addedNodes.length > 4 ? '…' : ''}`);
  if (removedNodes.length > 0) changes.push(`-${removedNodes.length} node(s): ${removedNodes.slice(0, 4).join(', ')}${removedNodes.length > 4 ? '…' : ''}`);

  let movedNodes = 0;
  for (const id of nextNodes) {
    const a = prev.nodes[id];
    const b = next.nodes[id];
    if (a !== undefined && b !== undefined && stableJson(a) !== stableJson(b)) {
      movedNodes += 1;
    }
  }
  if (movedNodes > 0) changes.push(`~${movedNodes} node layout(s) updated`);

  if (stableJson(prev.edges ?? {}) !== stableJson(next.edges ?? {})) {
    changes.push('edge routing/waypoints updated');
  }
  if (stableJson(prev.visualGroups ?? []) !== stableJson(next.visualGroups ?? [])) {
    changes.push('visual groups updated');
  }
  return changes;
}

export function computeSemanticDiff(
  base: WorkspaceState | null,
  head: WorkspaceState,
): SemanticDiffReport {
  const baseEntities = base?.model.entities ?? {};
  const headEntities = head.model.entities;
  const baseRelations = base?.model.relations ?? {};
  const headRelations = head.model.relations;
  const baseFlows = base?.model.flows ?? {};
  const headFlows = head.model.flows;
  const baseAdrs = base?.model.adrs ?? {};
  const headAdrs = head.model.adrs ?? {};
  const baseOverlays = base?.model.overlays ?? {};
  const headOverlays = head.model.overlays ?? {};
  const baseViews = base?.views ?? {};
  const headViews = head.views;

  const entitiesAdded: EntityAddedDiff[] = [];
  const entitiesRemoved: EntityRemovedDiff[] = [];
  const entitiesModified: EntityModifiedDiff[] = [];

  for (const id of Array.from(new Set([...Object.keys(baseEntities), ...Object.keys(headEntities)])).sort(compareAscii)) {
    const prev = baseEntities[id];
    const next = headEntities[id];
    if (prev === undefined && next !== undefined) {
      entitiesAdded.push({
        id: next.id,
        kind: next.kind,
        name: next.name,
        tech: [...(next.tech ?? [])],
      });
    } else if (prev !== undefined && next === undefined) {
      entitiesRemoved.push({ id: prev.id, kind: prev.kind, name: prev.name });
    } else if (prev !== undefined && next !== undefined) {
      const changes = diffEntity(prev, next);
      if (changes.length > 0) {
        entitiesModified.push({ id: next.id, kind: next.kind, name: next.name, changes });
      }
    }
  }

  const relationsAdded: RelationDiffItem[] = [];
  const relationsRemoved: RelationDiffItem[] = [];
  const relationsModified: RelationDiffItem[] = [];

  for (const id of Array.from(new Set([...Object.keys(baseRelations), ...Object.keys(headRelations)])).sort(compareAscii)) {
    const prev = baseRelations[id];
    const next = headRelations[id];
    if (prev === undefined && next !== undefined) {
      const item: RelationDiffItem = {
        id: next.id,
        kind: next.kind,
        sourceId: formatEndpoint(next.source.entityId, next.source.memberId),
        targetId: formatEndpoint(next.target.entityId, next.target.memberId),
      };
      if (next.protocol !== undefined) item.protocol = next.protocol;
      if (next.label !== undefined) item.label = next.label;
      relationsAdded.push(item);
    } else if (prev !== undefined && next === undefined) {
      const item: RelationDiffItem = {
        id: prev.id,
        kind: prev.kind,
        sourceId: formatEndpoint(prev.source.entityId, prev.source.memberId),
        targetId: formatEndpoint(prev.target.entityId, prev.target.memberId),
      };
      if (prev.protocol !== undefined) item.protocol = prev.protocol;
      if (prev.label !== undefined) item.label = prev.label;
      relationsRemoved.push(item);
    } else if (prev !== undefined && next !== undefined) {
      const changes = diffRelation(prev, next);
      if (changes.length > 0) {
        const item: RelationDiffItem = {
          id: next.id,
          kind: next.kind,
          sourceId: formatEndpoint(next.source.entityId, next.source.memberId),
          targetId: formatEndpoint(next.target.entityId, next.target.memberId),
          changes,
        };
        if (next.protocol !== undefined) item.protocol = next.protocol;
        if (next.label !== undefined) item.label = next.label;
        relationsModified.push(item);
      }
    }
  }

  const flowsAdded: FlowDiffItem[] = [];
  const flowsRemoved: FlowDiffItem[] = [];
  const flowsModified: FlowDiffItem[] = [];

  for (const id of Array.from(new Set([...Object.keys(baseFlows), ...Object.keys(headFlows)])).sort(compareAscii)) {
    const prev = baseFlows[id];
    const next = headFlows[id];
    if (prev === undefined && next !== undefined) {
      flowsAdded.push({ id: next.id, name: next.name, stepCount: next.steps.length });
    } else if (prev !== undefined && next === undefined) {
      flowsRemoved.push({ id: prev.id, name: prev.name, stepCount: prev.steps.length });
    } else if (prev !== undefined && next !== undefined) {
      const changes = diffFlow(prev, next);
      if (changes.length > 0) {
        flowsModified.push({ id: next.id, name: next.name, stepCount: next.steps.length, changes });
      }
    }
  }

  const adrsAdded: AdrDiffItem[] = [];
  const adrsRemoved: AdrDiffItem[] = [];
  const adrsModified: AdrDiffItem[] = [];
  for (const id of Array.from(new Set([...Object.keys(baseAdrs), ...Object.keys(headAdrs)])).sort(compareAscii)) {
    const prev = baseAdrs[id];
    const next = headAdrs[id];
    if (prev === undefined && next !== undefined) {
      adrsAdded.push({ id: next.id, title: next.title, status: next.status });
    } else if (prev !== undefined && next === undefined) {
      adrsRemoved.push({ id: prev.id, title: prev.title, status: prev.status });
    } else if (prev !== undefined && next !== undefined && stableJson(prev) !== stableJson(next)) {
      const changes: string[] = [];
      if (prev.status !== next.status) changes.push(`status: ${prev.status} -> ${next.status}`);
      if (prev.title !== next.title) changes.push(`title updated`);
      if (prev.decision !== next.decision) changes.push(`decision updated`);
      if (changes.length === 0) changes.push('details updated');
      adrsModified.push({ id: next.id, title: next.title, status: next.status, changes });
    }
  }

  const overlaysAdded: OverlayDiffItem[] = [];
  const overlaysRemoved: OverlayDiffItem[] = [];
  const overlaysModified: OverlayDiffItem[] = [];
  for (const id of Array.from(new Set([...Object.keys(baseOverlays), ...Object.keys(headOverlays)])).sort(compareAscii)) {
    const prev = baseOverlays[id];
    const next = headOverlays[id];
    if (prev === undefined && next !== undefined) {
      overlaysAdded.push({ id: next.id, name: next.name, overrideCount: Object.keys(next.entityOverrides).length });
    } else if (prev !== undefined && next === undefined) {
      overlaysRemoved.push({ id: prev.id, name: prev.name, overrideCount: Object.keys(prev.entityOverrides).length });
    } else if (prev !== undefined && next !== undefined && stableJson(prev) !== stableJson(next)) {
      overlaysModified.push({
        id: next.id,
        name: next.name,
        overrideCount: Object.keys(next.entityOverrides).length,
        changes: [`overrides: ${Object.keys(prev.entityOverrides).length} -> ${Object.keys(next.entityOverrides).length}`],
      });
    }
  }

  const viewsAdded: ViewDiffItem[] = [];
  const viewsRemoved: ViewDiffItem[] = [];
  const viewsModified: ViewDiffItem[] = [];

  for (const id of Array.from(new Set([...Object.keys(baseViews), ...Object.keys(headViews)])).sort(compareAscii)) {
    const prev = baseViews[id];
    const next = headViews[id];
    if (prev === undefined && next !== undefined) {
      viewsAdded.push({ id: next.id, name: next.name, kind: next.kind });
    } else if (prev !== undefined && next === undefined) {
      viewsRemoved.push({ id: prev.id, name: prev.name, kind: prev.kind });
    } else if (prev !== undefined && next !== undefined) {
      const changes = diffView(prev, next);
      if (changes.length > 0) {
        viewsModified.push({ id: next.id, name: next.name, kind: next.kind, changes });
      }
    }
  }

  const summary = {
    entitiesAdded: entitiesAdded.length,
    entitiesRemoved: entitiesRemoved.length,
    entitiesModified: entitiesModified.length,
    relationsAdded: relationsAdded.length,
    relationsRemoved: relationsRemoved.length,
    relationsModified: relationsModified.length,
    flowsAdded: flowsAdded.length,
    flowsRemoved: flowsRemoved.length,
    flowsModified: flowsModified.length,
    adrsAdded: adrsAdded.length,
    adrsRemoved: adrsRemoved.length,
    adrsModified: adrsModified.length,
    overlaysAdded: overlaysAdded.length,
    overlaysRemoved: overlaysRemoved.length,
    overlaysModified: overlaysModified.length,
    viewsAdded: viewsAdded.length,
    viewsRemoved: viewsRemoved.length,
    viewsModified: viewsModified.length,
  };

  const hasChanges = Object.values(summary).some((n) => n > 0);

  return {
    hasChanges,
    summary,
    entities: { added: entitiesAdded, removed: entitiesRemoved, modified: entitiesModified },
    relations: { added: relationsAdded, removed: relationsRemoved, modified: relationsModified },
    flows: { added: flowsAdded, removed: flowsRemoved, modified: flowsModified },
    adrs: { added: adrsAdded, removed: adrsRemoved, modified: adrsModified },
    overlays: { added: overlaysAdded, removed: overlaysRemoved, modified: overlaysModified },
    views: { added: viewsAdded, removed: viewsRemoved, modified: viewsModified },
  };
}

export function formatSemanticDiffText(report: SemanticDiffReport, baseLabel: string): string {
  const lines: string[] = [`Arch Semantic Diff (base: ${baseLabel})`];
  if (!report.hasChanges) {
    lines.push('  No semantic or view changes detected.');
    return `${lines.join('\n')}\n`;
  }

  const s = report.summary;
  lines.push(
    `  Entities: +${s.entitiesAdded} -${s.entitiesRemoved} ~${s.entitiesModified} | ` +
      `Relations: +${s.relationsAdded} -${s.relationsRemoved} ~${s.relationsModified} | ` +
      `Flows: +${s.flowsAdded} -${s.flowsRemoved} ~${s.flowsModified} | ` +
      `ADRs: +${s.adrsAdded} -${s.adrsRemoved} ~${s.adrsModified} | ` +
      `Overlays: +${s.overlaysAdded} -${s.overlaysRemoved} ~${s.overlaysModified} | ` +
      `Views: +${s.viewsAdded} -${s.viewsRemoved} ~${s.viewsModified}`,
  );

  if (s.entitiesAdded + s.entitiesRemoved + s.entitiesModified > 0) {
    lines.push('', 'Entities:');
    for (const e of report.entities.added) {
      lines.push(`  + [${e.kind}] ${e.id} (${e.name})`);
    }
    for (const e of report.entities.removed) {
      lines.push(`  - [${e.kind}] ${e.id} (${e.name})`);
    }
    for (const e of report.entities.modified) {
      lines.push(`  ~ [${e.kind}] ${e.id} (${e.name}): ${e.changes.join('; ')}`);
    }
  }

  if (s.relationsAdded + s.relationsRemoved + s.relationsModified > 0) {
    lines.push('', 'Relations:');
    for (const r of report.relations.added) {
      lines.push(`  + [${r.kind}] ${r.id}: ${r.sourceId} -> ${r.targetId}${r.protocol ? ` (${r.protocol})` : ''}`);
    }
    for (const r of report.relations.removed) {
      lines.push(`  - [${r.kind}] ${r.id}: ${r.sourceId} -> ${r.targetId}`);
    }
    for (const r of report.relations.modified) {
      lines.push(`  ~ [${r.kind}] ${r.id}: ${(r.changes ?? []).join('; ')}`);
    }
  }

  if (s.flowsAdded + s.flowsRemoved + s.flowsModified > 0) {
    lines.push('', 'Flows:');
    for (const f of report.flows.added) {
      lines.push(`  + ${f.id} (${f.name}, ${f.stepCount} steps)`);
    }
    for (const f of report.flows.removed) {
      lines.push(`  - ${f.id} (${f.name})`);
    }
    for (const f of report.flows.modified) {
      lines.push(`  ~ ${f.id} (${f.name}): ${(f.changes ?? []).join('; ')}`);
    }
  }

  if (s.adrsAdded + s.adrsRemoved + s.adrsModified > 0) {
    lines.push('', 'ADRs:');
    for (const a of report.adrs.added) {
      lines.push(`  + [${a.status}] ${a.id} (${a.title})`);
    }
    for (const a of report.adrs.removed) {
      lines.push(`  - [${a.status}] ${a.id} (${a.title})`);
    }
    for (const a of report.adrs.modified) {
      lines.push(`  ~ [${a.status}] ${a.id} (${a.title}): ${(a.changes ?? []).join('; ')}`);
    }
  }

  if (s.overlaysAdded + s.overlaysRemoved + s.overlaysModified > 0) {
    lines.push('', 'Overlays:');
    for (const o of report.overlays.added) {
      lines.push(`  + ${o.id} (${o.name})`);
    }
    for (const o of report.overlays.removed) {
      lines.push(`  - ${o.id} (${o.name})`);
    }
    for (const o of report.overlays.modified) {
      lines.push(`  ~ ${o.id} (${o.name}): ${(o.changes ?? []).join('; ')}`);
    }
  }

  if (s.viewsAdded + s.viewsRemoved + s.viewsModified > 0) {
    lines.push('', 'Views (Projection Layer):');
    for (const v of report.views.added) {
      lines.push(`  + [${v.kind}] ${v.id} (${v.name})`);
    }
    for (const v of report.views.removed) {
      lines.push(`  - [${v.kind}] ${v.id} (${v.name})`);
    }
    for (const v of report.views.modified) {
      lines.push(`  ~ [${v.kind}] ${v.id} (${v.name}): ${(v.changes ?? []).join('; ')}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function escapeMd(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatSemanticDiffMarkdown(report: SemanticDiffReport, baseLabel: string): string {
  const lines: string[] = [`## Architecture Semantic Diff (\`${escapeMd(baseLabel)}\` → working tree)`];

  if (!report.hasChanges) {
    lines.push('', '_No semantic model or view projection changes detected._');
    return `${lines.join('\n')}\n`;
  }

  const s = report.summary;
  lines.push(
    '',
    '| Layer | Added | Removed | Modified |',
    '| :--- | :---: | :---: | :---: |',
    `| **Entities** | +${s.entitiesAdded} | -${s.entitiesRemoved} | ~${s.entitiesModified} |`,
    `| **Relations** | +${s.relationsAdded} | -${s.relationsRemoved} | ~${s.relationsModified} |`,
    `| **Flows** | +${s.flowsAdded} | -${s.flowsRemoved} | ~${s.flowsModified} |`,
    `| **ADRs** | +${s.adrsAdded} | -${s.adrsRemoved} | ~${s.adrsModified} |`,
    `| **Overlays** | +${s.overlaysAdded} | -${s.overlaysRemoved} | ~${s.overlaysModified} |`,
    `| **Views** | +${s.viewsAdded} | -${s.viewsRemoved} | ~${s.viewsModified} |`,
  );

  if (s.entitiesAdded + s.entitiesRemoved + s.entitiesModified > 0) {
    lines.push('', '### Entities', '', '| Op | Kind | ID | Name | Details |', '| :---: | :--- | :--- | :--- | :--- |');
    for (const e of report.entities.added) {
      lines.push(`| \`+\` | \`${e.kind}\` | \`${escapeMd(e.id)}\` | ${escapeMd(e.name)} | ${e.tech.length > 0 ? escapeMd(e.tech.join(', ')) : '—'} |`);
    }
    for (const e of report.entities.removed) {
      lines.push(`| \`-\` | \`${e.kind}\` | \`${escapeMd(e.id)}\` | ${escapeMd(e.name)} | removed |`);
    }
    for (const e of report.entities.modified) {
      lines.push(`| \`~\` | \`${e.kind}\` | \`${escapeMd(e.id)}\` | ${escapeMd(e.name)} | ${escapeMd(e.changes.join('; '))} |`);
    }
  }

  if (s.relationsAdded + s.relationsRemoved + s.relationsModified > 0) {
    lines.push('', '### Relations', '', '| Op | ID | Edge | Kind / Protocol | Details |', '| :---: | :--- | :--- | :--- | :--- |');
    for (const r of report.relations.added) {
      lines.push(`| \`+\` | \`${escapeMd(r.id)}\` | \`${escapeMd(r.sourceId)}\` → \`${escapeMd(r.targetId)}\` | \`${r.kind}\`${r.protocol ? ` · ${escapeMd(r.protocol)}` : ''} | ${r.label ? escapeMd(r.label) : '—'} |`);
    }
    for (const r of report.relations.removed) {
      lines.push(`| \`-\` | \`${escapeMd(r.id)}\` | \`${escapeMd(r.sourceId)}\` → \`${escapeMd(r.targetId)}\` | \`${r.kind}\` | removed |`);
    }
    for (const r of report.relations.modified) {
      lines.push(`| \`~\` | \`${escapeMd(r.id)}\` | \`${escapeMd(r.sourceId)}\` → \`${escapeMd(r.targetId)}\` | \`${r.kind}\` | ${escapeMd((r.changes ?? []).join('; '))} |`);
    }
  }

  if (s.flowsAdded + s.flowsRemoved + s.flowsModified > 0) {
    lines.push('', '### Flows', '', '| Op | ID | Name | Details |', '| :---: | :--- | :--- | :--- |');
    for (const f of report.flows.added) {
      lines.push(`| \`+\` | \`${escapeMd(f.id)}\` | ${escapeMd(f.name)} | ${f.stepCount} steps |`);
    }
    for (const f of report.flows.removed) {
      lines.push(`| \`-\` | \`${escapeMd(f.id)}\` | ${escapeMd(f.name)} | removed |`);
    }
    for (const f of report.flows.modified) {
      lines.push(`| \`~\` | \`${escapeMd(f.id)}\` | ${escapeMd(f.name)} | ${escapeMd((f.changes ?? []).join('; '))} |`);
    }
  }

  if (s.adrsAdded + s.adrsRemoved + s.adrsModified > 0) {
    lines.push('', '### ADRs', '', '| Op | ID | Status | Title | Details |', '| :---: | :--- | :--- | :--- | :--- |');
    for (const a of report.adrs.added) {
      lines.push(`| \`+\` | \`${escapeMd(a.id)}\` | \`${a.status}\` | ${escapeMd(a.title)} | added |`);
    }
    for (const a of report.adrs.removed) {
      lines.push(`| \`-\` | \`${escapeMd(a.id)}\` | \`${a.status}\` | ${escapeMd(a.title)} | removed |`);
    }
    for (const a of report.adrs.modified) {
      lines.push(`| \`~\` | \`${escapeMd(a.id)}\` | \`${a.status}\` | ${escapeMd(a.title)} | ${escapeMd((a.changes ?? []).join('; '))} |`);
    }
  }

  if (s.overlaysAdded + s.overlaysRemoved + s.overlaysModified > 0) {
    lines.push('', '### Overlays', '', '| Op | ID | Name | Details |', '| :---: | :--- | :--- | :--- |');
    for (const o of report.overlays.added) {
      lines.push(`| \`+\` | \`${escapeMd(o.id)}\` | ${escapeMd(o.name)} | added |`);
    }
    for (const o of report.overlays.removed) {
      lines.push(`| \`-\` | \`${escapeMd(o.id)}\` | ${escapeMd(o.name)} | removed |`);
    }
    for (const o of report.overlays.modified) {
      lines.push(`| \`~\` | \`${escapeMd(o.id)}\` | ${escapeMd(o.name)} | ${escapeMd((o.changes ?? []).join('; '))} |`);
    }
  }

  if (s.viewsAdded + s.viewsRemoved + s.viewsModified > 0) {
    lines.push('', '### Views (Projection Layer)', '', '| Op | ID | Name | Details |', '| :---: | :--- | :--- | :--- |');
    for (const v of report.views.added) {
      lines.push(`| \`+\` | \`${escapeMd(v.id)}\` | ${escapeMd(v.name)} | \`${v.kind}\` |`);
    }
    for (const v of report.views.removed) {
      lines.push(`| \`-\` | \`${escapeMd(v.id)}\` | ${escapeMd(v.name)} | removed |`);
    }
    for (const v of report.views.modified) {
      lines.push(`| \`~\` | \`${escapeMd(v.id)}\` | ${escapeMd(v.name)} | ${escapeMd((v.changes ?? []).join('; '))} |`);
    }
  }

  return `${lines.join('\n')}\n`;
}
