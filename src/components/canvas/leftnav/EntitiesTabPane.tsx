import { useMemo, useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { canPlaceEntityInView } from '../../../core/engine/viewRules';
import { ENTITY_ACCENT_COLORS } from '../../../core/schema/constants';
import type { Entity, EntityKind } from '../../../core/schema/types';
import { useWorkspaceStore } from '../../../store/useWorkspaceStore';
import { useI18n } from '../../../utils/i18n';
import { ENTITY_KIND_LABELS } from '../palettePresets';
import { DND_EXISTING_ENTITY_MIME, type LeftNavPaneProps } from './navIcons';

const ENTITY_KIND_LABELS_EN: Record<EntityKind, string> = {
  domain: 'Domain',
  gateway: 'Gateway',
  service: 'Service',
  component: 'Component',
  database: 'Database',
  cache: 'Cache',
  queue: 'Queue',
  table: 'Table',
  cache_key: 'Cache Key',
  event_schema: 'Event Schema',
  external: 'External',
};

interface EntityTreeRow {
  entity: Entity;
  depth: number;
}

/** 沿 parentId 构建安全层级树，强制维护 visited 防环 */
function buildEntityTree(entities: Entity[]): EntityTreeRow[] {
  const byId = new Map<string, Entity>();
  for (const e of entities) byId.set(e.id, e);

  const childrenMap = new Map<string, Entity[]>();
  const roots: Entity[] = [];
  for (const e of entities) {
    if (e.parentId !== undefined && byId.has(e.parentId) && e.parentId !== e.id) {
      const list = childrenMap.get(e.parentId) ?? [];
      list.push(e);
      childrenMap.set(e.parentId, list);
    } else {
      roots.push(e);
    }
  }

  const rows: EntityTreeRow[] = [];
  const visited = new Set<string>();
  const visit = (ent: Entity, depth: number): void => {
    if (visited.has(ent.id)) return;
    visited.add(ent.id);
    rows.push({ entity: ent, depth });
    const kids = (childrenMap.get(ent.id) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    for (const kid of kids) {
      visit(kid, Math.min(depth + 1, 4));
    }
  };
  for (const root of roots.sort((a, b) => a.name.localeCompare(b.name))) {
    visit(root, 0);
  }
  for (const e of entities) {
    if (!visited.has(e.id)) {
      visit(e, 0);
    }
  }
  return rows;
}

export function EntitiesTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const addEntityToActiveView = useWorkspaceStore((s) => s.addEntityToActiveView);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);
  const { tr } = useI18n();

  const [entityDisplayMode, setEntityDisplayMode] = useState<'kind' | 'tree'>('kind');

  const activeView = workspace.views[activeViewId];
  const q = query.trim().toLowerCase();

  const filteredEntities = useMemo(() => {
    const list = Object.values(workspace.model.entities).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    if (q === '') return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        e.kind.toLowerCase().includes(q) ||
        (e.tech ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }, [workspace.model.entities, q]);

  const entityTreeRows = useMemo(() => buildEntityTree(filteredEntities), [filteredEntities]);

  const groupedEntities = useMemo(() => {
    const map = new Map<EntityKind, Entity[]>();
    for (const ent of filteredEntities) {
      const list = map.get(ent.kind) ?? [];
      list.push(ent);
      map.set(ent.kind, list);
    }
    return Array.from(map.entries());
  }, [filteredEntities]);

  return (
    <div className="space-y-2">
      <div className={`flex items-center justify-between text-[10px] ${mutedText}`}>
        <span>
          {tr(
            `视图内 ${Object.keys(activeView?.nodes ?? {}).length} / 模型 ${Object.keys(workspace.model.entities).length}`,
            `In view ${Object.keys(activeView?.nodes ?? {}).length} / Model ${Object.keys(workspace.model.entities).length}`,
          )}
        </span>
        <div className={`inline-flex rounded border p-0.5 font-mono ${borderClass}`}>
          <button
            type="button"
            onClick={() => setEntityDisplayMode('kind')}
            className={`rounded px-1.5 py-0.5 ${
              entityDisplayMode === 'kind' ? 'bg-sky-500/20 text-sky-400' : ''
            }`}
          >
            {tr('类型', 'Type')}
          </button>
          <button
            type="button"
            onClick={() => setEntityDisplayMode('tree')}
            className={`rounded px-1.5 py-0.5 ${
              entityDisplayMode === 'tree' ? 'bg-sky-500/20 text-sky-400' : ''
            }`}
          >
            {tr('层级', 'Tree')}
          </button>
        </div>
      </div>

      {entityDisplayMode === 'kind' ? (
        <div className="space-y-2.5">
          {groupedEntities.map(([kind, ents]) => (
            <div key={kind}>
              <div
                className={`mb-1 flex items-center gap-1.5 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: ENTITY_ACCENT_COLORS[kind] }}
                />
                <span>{tr(ENTITY_KIND_LABELS[kind], ENTITY_KIND_LABELS_EN[kind])}</span>
                <span className="opacity-60">({ents.length})</span>
              </div>
              <div className="space-y-0.5">
                {ents.map((ent) => {
                  const inView = activeView?.nodes[ent.id] !== undefined;
                  const isSel = selectedEntityId === ent.id;
                  const placement =
                    activeView !== undefined
                      ? canPlaceEntityInView(workspace.model, activeView, ent.kind, ent)
                      : { allowed: false, reason: tr('未选择有效视图', 'No active view selected') };
                  const canPlace = inView || placement.allowed;
                  return (
                    <div
                      key={ent.id}
                      draggable={canPlace}
                      onDragStart={(e) => {
                        if (!canPlace) {
                          e.preventDefault();
                          return;
                        }
                        e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                        e.dataTransfer.setData('text/plain', ent.id);
                        e.dataTransfer.effectAllowed = 'copyMove';
                      }}
                      className={`group flex items-center justify-between rounded-md px-1.5 py-1 transition ${
                        canPlace
                          ? 'cursor-grab active:cursor-grabbing'
                          : 'cursor-not-allowed opacity-50'
                      } ${
                        isSel
                          ? 'bg-sky-500/15 text-sky-400'
                          : isDark
                            ? 'hover:bg-slate-800/70'
                            : 'hover:bg-slate-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (inView) focusEntityInWorkspace(ent.id, false);
                          else if (placement.allowed) addEntityToActiveView(ent.id);
                          else focusEntityInWorkspace(ent.id, false);
                        }}
                        className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                          inView ? '' : 'opacity-65'
                        }`}
                        title={
                          inView
                            ? tr(`点击聚焦 ${ent.name} (${ent.id})`, `Click to focus ${ent.name} (${ent.id})`)
                            : placement.allowed
                              ? tr(
                                  `当前视图已隐藏，点击取消隐藏 (${ent.id})`,
                                  `Hidden in current view, click to show (${ent.id})`,
                                )
                              : tr(
                                  `${placement.reason ?? '受当前视图规则限制'}（点击将跳转至对应视图）`,
                                  `${placement.reason ?? 'Restricted by current view rules'} (click to jump to matching view)`,
                                )
                        }
                      >
                        <span
                          className="h-3 w-[3px] shrink-0 rounded-full"
                          style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                        />
                        <span className="truncate text-[11.5px]">{ent.name}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {inView ? (
                          <button
                            type="button"
                            data-testid={`entity-visibility-toggle-${ent.id}`}
                            aria-label={tr('隐藏', 'Hide')}
                            onClick={() => removeEntityFromActiveView(ent.id)}
                            className="rounded p-1 opacity-0 transition group-hover:opacity-70 hover:!bg-amber-500/15 hover:!text-amber-400 hover:!opacity-100"
                            title={tr(
                              '当前视图已显示（点击隐藏，保留原位且不删除模型实体）',
                              'Visible in current view (click to hide without deleting model entity)',
                            )}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        ) : placement.allowed ? (
                          <button
                            type="button"
                            data-testid={`entity-visibility-toggle-${ent.id}`}
                            aria-label={tr('取消隐藏', 'Unhide')}
                            onClick={() => addEntityToActiveView(ent.id)}
                            className={`rounded p-1 transition ${
                              isDark
                                ? 'text-slate-500 hover:bg-sky-500/15 hover:text-sky-400'
                                : 'text-slate-400 hover:bg-sky-100 hover:text-sky-600'
                            }`}
                            title={tr(
                              '当前视图已隐藏（点击取消隐藏并恢复原位）',
                              'Hidden in current view (click to unhide and restore position)',
                            )}
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[9px] ${mutedText}`}
                            title={placement.reason}
                          >
                            <Lock className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-0.5">
          {entityTreeRows.map(({ entity: ent, depth }) => {
            const inView = activeView?.nodes[ent.id] !== undefined;
            const isSel = selectedEntityId === ent.id;
            const placement =
              activeView !== undefined
                ? canPlaceEntityInView(workspace.model, activeView, ent.kind, ent)
                : { allowed: false, reason: tr('未选择有效视图', 'No active view selected') };
            const canPlace = inView || placement.allowed;
            return (
              <div
                key={ent.id}
                draggable={canPlace}
                onDragStart={(e) => {
                  if (!canPlace) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                  e.dataTransfer.setData('text/plain', ent.id);
                  e.dataTransfer.effectAllowed = 'copyMove';
                }}
                style={{ paddingLeft: `${depth * 12 + 4}px` }}
                className={`group flex items-center justify-between rounded-md py-1 pr-1 transition ${
                  canPlace
                    ? 'cursor-grab active:cursor-grabbing'
                    : 'cursor-not-allowed opacity-50'
                } ${
                  isSel
                    ? 'bg-sky-500/15 text-sky-400'
                    : isDark
                      ? 'hover:bg-slate-800/70'
                      : 'hover:bg-slate-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (inView) focusEntityInWorkspace(ent.id, false);
                    else if (placement.allowed) addEntityToActiveView(ent.id);
                    else focusEntityInWorkspace(ent.id, false);
                  }}
                  className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                    inView ? '' : 'opacity-65'
                  }`}
                  title={
                    inView
                      ? tr(`点击聚焦 ${ent.name}`, `Click to focus ${ent.name}`)
                      : placement.allowed
                        ? tr('当前视图已隐藏，点击取消隐藏', 'Hidden in current view, click to show')
                        : tr(
                            `${placement.reason ?? '受当前视图规则限制'}（点击将跳转至对应视图）`,
                            `${placement.reason ?? 'Restricted by current view rules'} (click to jump to matching view)`,
                          )
                  }
                >
                  <span
                    className="h-3 w-[3px] shrink-0 rounded-full"
                    style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                  />
                  <span className="truncate text-[11.5px]">{ent.name}</span>
                </button>
                {inView ? (
                  <button
                    type="button"
                    data-testid={`entity-visibility-toggle-${ent.id}`}
                    aria-label={tr('隐藏', 'Hide')}
                    onClick={() => removeEntityFromActiveView(ent.id)}
                    className="rounded p-1 opacity-0 transition group-hover:opacity-70 hover:!bg-amber-500/15 hover:!text-amber-400 hover:!opacity-100"
                    title={tr(
                      '当前视图已显示（点击隐藏，保留原位且不删除模型实体）',
                      'Visible in current view (click to hide without deleting model entity)',
                    )}
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                ) : placement.allowed ? (
                  <button
                    type="button"
                    data-testid={`entity-visibility-toggle-${ent.id}`}
                    aria-label={tr('取消隐藏', 'Unhide')}
                    onClick={() => addEntityToActiveView(ent.id)}
                    className={`rounded p-1 transition ${
                      isDark
                        ? 'text-slate-500 hover:bg-sky-500/15 hover:text-sky-400'
                        : 'text-slate-400 hover:bg-sky-100 hover:text-sky-600'
                    }`}
                    title={tr(
                      '当前视图已隐藏（点击取消隐藏并恢复原位）',
                      'Hidden in current view (click to unhide and restore position)',
                    )}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <span
                    className={`inline-flex items-center px-1 ${mutedText}`}
                    title={placement.reason}
                  >
                    <Lock className="h-2.5 w-2.5" />
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
