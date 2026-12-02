import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  Check,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  GitCommitHorizontal,
  Lock,
  Pencil,
  Plus,
  Radar,
  Route,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
  type ImpactRiskLevel,
} from '../../core/engine/impactAnalysis';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import { ENTITY_ACCENT_COLORS, ID_PATTERN, isDataSchemaEntityKind } from '../../core/schema/constants';
import type {
  CacheDataStructure,
  CachePattern,
  Cardinality,
  Entity,
  EntityMember,
  EventFormat,
  Flow,
  MemberKind,
  ProjectionFilterOptions,
  RelationKind,
  RenderedEdge,
} from '../../core/schema/types';
import { projectView } from '../../core/engine/projection';
import { computeEndpointCallStats } from '../../core/engine/sequenceLayout';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

function sanitizeMemberSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (slug === '') return 'item';
  return /^[a-z]/.test(slug) ? slug : `m_${slug}`;
}

function defaultMemberKindForEntity(entity: Entity): MemberKind {
  if (isDataSchemaEntityKind(entity.kind)) return 'column';
  if (entity.kind === 'queue') return 'topic';
  return 'endpoint';
}

function defaultMemberPrefix(kind: MemberKind): string {
  if (kind === 'column') return 'col_';
  if (kind === 'topic') return 'top_';
  return 'ep_';
}

/**
 * 收集某个实体的所有后代实体 ID（含自身），带 visited 防环保护
 */
function collectEntityFamily(
  rootId: string,
  entities: Record<string, Entity>,
): Set<string> {
  const family = new Set<string>([rootId]);
  for (const candidate of Object.values(entities)) {
    const visited = new Set<string>();
    let curr: string | undefined = candidate.id;
    while (curr !== undefined) {
      if (curr === rootId) {
        family.add(candidate.id);
        break;
      }
      if (visited.has(curr)) break;
      visited.add(curr);
      const ent: Entity | undefined = entities[curr];
      curr = ent?.parentId;
    }
  }
  return family;
}

/**
 * 外层薄壳：未选中任何节点/连线或处于 Zen 模式时直接卸载内层面板，
 * 避免平时拖拽、平移、缩放时订阅整个 workspace 或重跑 projectView/impactAnalysis。
 */
export function FloatingInspector() {
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const selectedEdgeId = useWorkspaceStore((s) => s.selectedEdgeId);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  if (zenMode || !inspectorOpen || (selectedEntityId === null && selectedEdgeId === null)) {
    return null;
  }

  return (
    <FloatingInspectorContent
      selectedEntityId={selectedEntityId}
      selectedEdgeId={selectedEdgeId}
    />
  );
}

function FloatingInspectorContent({
  selectedEntityId,
  selectedEdgeId,
}: {
  selectedEntityId: string | null;
  selectedEdgeId: string | null;
}) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const lockedEntityIds = useWorkspaceStore((s) => s.lockedEntityIds);
  const egoFocus = useWorkspaceStore((s) => s.egoFocus);
  const impactFocus = useWorkspaceStore((s) => s.impactFocus);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const theme = useWorkspaceStore((s) => s.theme);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);

  const closeInspector = useWorkspaceStore((s) => s.closeInspector);
  const updateEntity = useWorkspaceStore((s) => s.updateEntity);
  const updateRelation = useWorkspaceStore((s) => s.updateRelation);
  const addStepToFlow = useWorkspaceStore((s) => s.addStepToFlow);
  const removeStepFromFlow = useWorkspaceStore((s) => s.removeStepFromFlow);
  const createView = useWorkspaceStore((s) => s.createView);
  const toggleNodeLock = useWorkspaceStore((s) => s.toggleNodeLock);
  const toggleEdgeHidden = useWorkspaceStore((s) => s.toggleEdgeHidden);
  const setEgoFocus = useWorkspaceStore((s) => s.setEgoFocus);
  const setImpactFocus = useWorkspaceStore((s) => s.setImpactFocus);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const openOrCreateEndpointFlow = useWorkspaceStore((s) => s.openOrCreateEndpointFlow);
  const drillDownEntity = useWorkspaceStore((s) => s.drillDownEntity);

  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberType, setNewMemberType] = useState('');
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberType, setEditMemberType] = useState('');
  const [editMemberConstraints, setEditMemberConstraints] = useState('');
  const [editMemberPii, setEditMemberPii] = useState(false);
  const [stepFlowDraftByRel, setStepFlowDraftByRel] = useState<Record<string, string>>({});
  const [stepOrderDraftByRel, setStepOrderDraftByRel] = useState<Record<string, string>>({});
  const [impactCopied, setImpactCopied] = useState(false);

  const activeView = workspace.views[activeViewId];
  const selectedEntity =
    selectedEntityId !== null ? workspace.model.entities[selectedEntityId] : undefined;

  // 实体名称本地草稿：清空时不写入空字符串触发 Hard Error 写盘阻断，失焦若为空自动恢复原名
  const [entityNameDraft, setEntityNameDraft] = useState(selectedEntity?.name ?? '');
  useEffect(() => {
    setEntityNameDraft(selectedEntity?.name ?? '');
    setEditingMemberId(null);
  }, [selectedEntity?.id, selectedEntity?.name]);

  // tech 输入框本地草稿态，防止输入逗号时被 .split(',').filter(Boolean) 瞬间吞掉
  const techSerialized = (selectedEntity?.tech ?? []).join(', ');
  const [techDraft, setTechDraft] = useState(techSerialized);
  useEffect(() => {
    setTechDraft(techSerialized);
  }, [selectedEntity?.id, techSerialized]);

  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );

  // 若选中边，按与画布完全一致的投影参数解析对应的 RenderedEdge（兼容域摘要与环境叠加层）
  const selectedEdge: RenderedEdge | undefined = useMemo(() => {
    if (selectedEdgeId === null || activeView === undefined) return undefined;
    const opts: ProjectionFilterOptions = {
      enabledChannels,
      domainSummaryMode,
    };
    if (consolidateEdgesOverride !== null) {
      opts.consolidateEdgesOverride = consolidateEdgesOverride;
    }
    if (activeFlowId !== null) {
      opts.activeFlowId = activeFlowId;
      if (activeFlowStepOrder !== null) {
        opts.activeFlowStepOrder = activeFlowStepOrder;
      }
    }
    if (egoFocus !== null) {
      opts.egoFocus = egoFocus;
    }
    const proj = projectView(effectiveModel, activeView, opts);
    return proj.edges.find((e) => e.id === selectedEdgeId);
  }, [
    selectedEdgeId,
    activeView,
    effectiveModel,
    enabledChannels,
    domainSummaryMode,
    consolidateEdgesOverride,
    activeFlowId,
    activeFlowStepOrder,
    egoFocus,
  ]);

  // 反向链路索引（Reverse Flow Index）
  const participatingFlows = useMemo(() => {
    if (selectedEntity === undefined) return [];
    const family = collectEntityFamily(selectedEntity.id, workspace.model.entities);
    const hits: Array<{ flow: Flow; orders: number[] }> = [];

    for (const flow of Object.values(workspace.model.flows)) {
      const orders = new Set<number>();
      for (const step of flow.steps) {
        const rel = workspace.model.relations[step.relationId];
        if (rel === undefined) continue;
        if (family.has(rel.source.entityId) || family.has(rel.target.entityId)) {
          orders.add(step.order);
        }
      }
      if (orders.size > 0) {
        hits.push({
          flow,
          orders: Array.from(orders).sort((a, b) => a - b),
        });
      }
    }
    return hits;
  }, [selectedEntity, workspace.model.entities, workspace.model.flows, workspace.model.relations]);

  const drillView = useMemo(() => {
    if (selectedEntity === undefined) return undefined;
    return Object.values(workspace.views).find((v) => v.rootEntityId === selectedEntity.id);
  }, [selectedEntity, workspace.views]);

  const impactReport = useMemo(() => {
    if (impactFocus === null) {
      return null;
    }
    return analyzeEntityImpact(workspace, impactFocus.entityId, {
      maxDepth: impactFocus.maxDepth,
      direction: impactFocus.direction,
    });
  }, [workspace, impactFocus]);

  // 若选中实体或边已失效，不渲染
  if (selectedEntity === undefined && selectedEdge === undefined) {
    return null;
  }

  const isDark = theme === 'dark';
  const panelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/50'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const inputClass = isDark
    ? 'bg-[#0B0F17] border-[#1F2937] text-slate-100 focus:border-sky-500'
    : 'bg-slate-50 border-slate-200 text-slate-900 focus:border-sky-600';
  const sectionBorder = isDark ? 'border-slate-800' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const bottomOffset = drawerOpen ? drawerHeight + 40 : 40;

  const renderSpecForm = (entity: Entity): React.ReactNode => {
    switch (entity.kind) {
      case 'domain':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>边界类型</span>
              <select
                value={entity.spec?.boundaryType ?? 'business_domain'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'business_domain' || val === 'vpc' || val === 'k8s_namespace') {
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'domain') return prev;
                      return { ...prev, spec: { ...prev.spec, boundaryType: val } };
                    });
                  }
                }}
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              >
                <option value="business_domain">business_domain</option>
                <option value="vpc">vpc</option>
                <option value="k8s_namespace">k8s_namespace</option>
              </select>
            </label>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>负责人</span>
              <input
                type="text"
                value={entity.spec?.owner ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'domain') return prev;
                    return { ...prev, spec: { ...prev.spec, owner: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>安全域</span>
              <select
                value={entity.spec?.securityZone ?? 'internal'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'public' || val === 'dmz' || val === 'internal' || val === 'restricted') {
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'domain') return prev;
                      return { ...prev, spec: { ...prev.spec, securityZone: val } };
                    });
                  }
                }}
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              >
                <option value="public">public</option>
                <option value="dmz">dmz</option>
                <option value="internal">internal</option>
                <option value="restricted">restricted</option>
              </select>
            </label>
          </div>
        );

      case 'gateway':
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>运行时</span>
                <input
                  type="text"
                  value={entity.spec?.runtime ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'gateway') return prev;
                      return { ...prev, spec: { ...prev.spec, runtime: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>鉴权方式</span>
                <select
                  value={entity.spec?.authMode ?? 'JWT'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'JWT' || v === 'mTLS' || v === 'API_Key' || v === 'OAuth2' || v === 'None') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'gateway') return prev;
                        return { ...prev, spec: { ...prev.spec, authMode: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="JWT">JWT</option>
                  <option value="mTLS">mTLS</option>
                  <option value="API_Key">API_Key</option>
                  <option value="OAuth2">OAuth2</option>
                  <option value="None">None</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>限流策略</span>
                <input
                  type="text"
                  value={entity.spec?.rateLimit ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'gateway') return prev;
                      return { ...prev, spec: { ...prev.spec, rateLimit: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>SLA 目标</span>
                <input
                  type="text"
                  value={entity.spec?.sla ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'gateway') return prev;
                      return { ...prev, spec: { ...prev.spec, sla: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
          </div>
        );

      case 'service':
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>运行时</span>
                <input
                  type="text"
                  value={entity.spec?.runtime ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'service') return prev;
                      return { ...prev, spec: { ...prev.spec, runtime: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>服务分级</span>
                <select
                  value={entity.spec?.tier ?? 'P0'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'P0' || v === 'P1' || v === 'P2') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'service') return prev;
                        return { ...prev, spec: { ...prev.spec, tier: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>部署形态</span>
                <select
                  value={entity.spec?.deployKind ?? 'Stateless'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'Stateless' || v === 'Worker' || v === 'CronJob' || v === 'Daemon') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'service') return prev;
                        return { ...prev, spec: { ...prev.spec, deployKind: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="Stateless">Stateless</option>
                  <option value="Worker">Worker</option>
                  <option value="CronJob">CronJob</option>
                  <option value="Daemon">Daemon</option>
                </select>
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>SLA 目标</span>
                <input
                  type="text"
                  value={entity.spec?.sla ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'service') return prev;
                      return { ...prev, spec: { ...prev.spec, sla: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>负责人</span>
              <input
                type="text"
                value={entity.spec?.owner ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'service') return prev;
                    return { ...prev, spec: { ...prev.spec, owner: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          </div>
        );

      case 'database':
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>存储引擎</span>
                <input
                  type="text"
                  value={entity.spec?.engine ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'database') return prev;
                      return { ...prev, spec: { ...prev.spec, engine: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>部署拓扑</span>
                <select
                  value={entity.spec?.topology ?? 'Single'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'Single' || v === 'Primary-Replica' || v === 'Multi-AZ' || v === 'Sharded') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'database') return prev;
                        return { ...prev, spec: { ...prev.spec, topology: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="Single">Single</option>
                  <option value="Primary-Replica">Primary-Replica</option>
                  <option value="Multi-AZ">Multi-AZ</option>
                  <option value="Sharded">Sharded</option>
                </select>
              </label>
            </div>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>备份策略</span>
              <input
                type="text"
                value={entity.spec?.backupPolicy ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'database') return prev;
                    return { ...prev, spec: { ...prev.spec, backupPolicy: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          </div>
        );

      case 'queue':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>存储引擎</span>
              <input
                type="text"
                value={entity.spec?.engine ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'queue') return prev;
                    return { ...prev, spec: { ...prev.spec, engine: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>投递语义</span>
                <select
                  value={entity.spec?.deliverySemantics ?? 'At-least-once'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'At-least-once' || v === 'At-most-once' || v === 'Exactly-once') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'queue') return prev;
                        return { ...prev, spec: { ...prev.spec, deliverySemantics: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="At-least-once">At-least-once</option>
                  <option value="At-most-once">At-most-once</option>
                  <option value="Exactly-once">Exactly-once</option>
                </select>
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>留存周期</span>
                <input
                  type="text"
                  value={entity.spec?.retention ?? ''}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'queue') return prev;
                      return { ...prev, spec: { ...prev.spec, retention: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
          </div>
        );

      case 'cache':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>存储引擎</span>
              <input
                type="text"
                value={entity.spec?.engine ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache') return prev;
                    return { ...prev, spec: { ...prev.spec, engine: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>淘汰策略</span>
              <input
                type="text"
                value={entity.spec?.evictionPolicy ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache') return prev;
                    return { ...prev, spec: { ...prev.spec, evictionPolicy: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          </div>
        );

      case 'table':
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>Schema 名称</span>
                <input
                  type="text"
                  value={entity.spec?.schemaName ?? 'public'}
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'table') return prev;
                      return { ...prev, spec: { ...prev.spec, schemaName: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>数据表类型</span>
                <select
                  value={entity.spec?.tableKind ?? 'entity'}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'entity' || v === 'junction' || v === 'log' || v === 'partitioned') {
                      updateEntity(entity.id, (prev) => {
                        if (prev.kind !== 'table') return prev;
                        return { ...prev, spec: { ...prev.spec, tableKind: v } };
                      });
                    }
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="entity">entity</option>
                  <option value="junction">junction</option>
                  <option value="log">log</option>
                  <option value="partitioned">partitioned</option>
                </select>
              </label>
            </div>
            {(entity.spec?.compositeIndexes?.length ?? 0) > 0 && (
              <div>
                <span className={`text-[10px] font-mono ${mutedText}`}>联合索引</span>
                <div className="mt-1 space-y-1">
                  {entity.spec?.compositeIndexes?.map((cols, idx) => (
                    <div
                      key={`${cols.join('_')}_${idx}`}
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] ${inputClass}`}
                    >
                      ({cols.join(', ')})
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );

      case 'cache_key':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>键命名模式</span>
              <input
                type="text"
                value={entity.spec?.keyPattern ?? ''}
                placeholder="order:detail:{order_id}"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache_key') return prev;
                    return { ...prev, spec: { ...prev.spec, keyPattern: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>数据结构</span>
                <select
                  value={entity.spec?.dataStructure ?? 'hash'}
                  onChange={(e) => {
                    const v = e.target.value as CacheDataStructure;
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'cache_key') return prev;
                      return { ...prev, spec: { ...prev.spec, dataStructure: v } };
                    });
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="string">string</option>
                  <option value="hash">hash</option>
                  <option value="zset">zset</option>
                  <option value="list">list</option>
                  <option value="set">set</option>
                  <option value="stream">stream</option>
                  <option value="bitmap">bitmap</option>
                </select>
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>TTL 过期时间</span>
                <input
                  type="text"
                  value={entity.spec?.ttl ?? ''}
                  placeholder="30m / 24h / persistent"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'cache_key') return prev;
                      return { ...prev, spec: { ...prev.spec, ttl: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>缓存模式</span>
              <select
                value={entity.spec?.cachePattern ?? 'cache_aside'}
                onChange={(e) => {
                  const v = e.target.value as CachePattern;
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache_key') return prev;
                    return { ...prev, spec: { ...prev.spec, cachePattern: v } };
                  });
                }}
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              >
                <option value="cache_aside">cache_aside</option>
                <option value="write_through">write_through</option>
                <option value="write_behind">write_behind</option>
                <option value="distributed_lock">distributed_lock</option>
                <option value="rate_limit">rate_limit</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={entity.spec?.evictionSafe !== false}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'cache_key') return prev;
                    return { ...prev, spec: { ...prev.spec, evictionSafe: e.target.checked } };
                  })
                }
              />
              <span>允许 LRU 淘汰回源 (evictionSafe)</span>
            </label>
          </div>
        );

      case 'event_schema':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>主题名称</span>
              <input
                type="text"
                value={entity.spec?.topicName ?? ''}
                placeholder="trade.order.created.v1"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'event_schema') return prev;
                    return { ...prev, spec: { ...prev.spec, topicName: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>消息格式</span>
                <select
                  value={entity.spec?.format ?? 'json'}
                  onChange={(e) => {
                    const v = e.target.value as EventFormat;
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, format: v } };
                    });
                  }}
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                >
                  <option value="json">json</option>
                  <option value="protobuf">protobuf</option>
                  <option value="avro">avro</option>
                </select>
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>留存周期</span>
                <input
                  type="text"
                  value={entity.spec?.retention ?? ''}
                  placeholder="7d"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, retention: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>分区键</span>
                <input
                  type="text"
                  value={entity.spec?.partitionKey ?? ''}
                  placeholder="order_id"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, partitionKey: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
              <label className="block">
                <span className={`text-[10px] font-mono ${mutedText}`}>幂等键</span>
                <input
                  type="text"
                  value={entity.spec?.idempotencyKey ?? ''}
                  placeholder="event_id"
                  onChange={(e) =>
                    updateEntity(entity.id, (prev) => {
                      if (prev.kind !== 'event_schema') return prev;
                      return { ...prev, spec: { ...prev.spec, idempotencyKey: e.target.value } };
                    })
                  }
                  className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
                />
              </label>
            </div>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>死信主题 (DLQ)</span>
              <input
                type="text"
                value={entity.spec?.dlqTopic ?? ''}
                placeholder="trade.order.created.dlq"
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'event_schema') return prev;
                    const nextSpec = { ...prev.spec };
                    if (e.target.value.trim() === '') delete nextSpec.dlqTopic;
                    else nextSpec.dlqTopic = e.target.value;
                    return { ...prev, spec: nextSpec };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          </div>
        );

      case 'component':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>模块路径</span>
              <input
                type="text"
                value={entity.spec?.modulePath ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'component') return prev;
                    return { ...prev, spec: { ...prev.spec, modulePath: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>模块职责</span>
              <input
                type="text"
                value={entity.spec?.responsibility ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'component') return prev;
                    return { ...prev, spec: { ...prev.spec, responsibility: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          </div>
        );

      case 'external':
        return (
          <div className="space-y-2">
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>外部提供方</span>
              <input
                type="text"
                value={entity.spec?.vendor ?? ''}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'external') return prev;
                    return { ...prev, spec: { ...prev.spec, vendor: e.target.value } };
                  })
                }
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={entity.spec?.degradable === true}
                onChange={(e) =>
                  updateEntity(entity.id, (prev) => {
                    if (prev.kind !== 'external') return prev;
                    return { ...prev, spec: { ...prev.spec, degradable: e.target.checked } };
                  })
                }
              />
              <span>可降级 (degradable)</span>
            </label>
          </div>
        );
    }
  };

  const handleAddMember = (entity: Entity): void => {
    const trimmed = newMemberName.trim();
    if (trimmed === '') return;
    const memberKind = defaultMemberKindForEntity(entity);
    const prefix = defaultMemberPrefix(memberKind);
    const existingIds = new Set((entity.members ?? []).map((m) => m.id));
    let candidateId = `${prefix}${sanitizeMemberSlug(trimmed)}`.slice(0, 56);
    if (!ID_PATTERN.test(candidateId)) {
      candidateId = `${prefix}item`;
    }
    let idx = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `${candidateId.slice(0, 52)}_${idx}`;
      idx += 1;
    }

    const nextMember: EntityMember = {
      id: candidateId,
      name: trimmed,
      kind: memberKind,
    };
    const dtype = newMemberType.trim();
    if (dtype !== '') {
      nextMember.dataType = dtype;
    }

    updateEntity(
      entity.id,
      (prev) => ({
        ...prev,
        members: [...(prev.members ?? []), nextMember],
      }),
      `新增成员 ${trimmed}`,
    );
    setNewMemberName('');
    setNewMemberType('');
  };

  // ---------------- 边检查器 ----------------
  if (selectedEdge !== undefined) {
    const srcName = workspace.model.entities[selectedEdge.sourceEntityId]?.name ?? selectedEdge.sourceEntityId;
    const tgtName = workspace.model.entities[selectedEdge.targetEntityId]?.name ?? selectedEdge.targetEntityId;
    const isEdgeHidden = activeView?.edges?.[selectedEdge.id]?.hidden === true;

    return (
      <aside
        data-testid="floating-inspector"
        style={{ bottom: `${bottomOffset}px` }}
        className={`fixed right-3 top-[52px] z-30 flex w-[280px] flex-col overflow-hidden rounded-xl border backdrop-blur-xl ${panelClass}`}
      >
        <div className={`flex items-center justify-between border-b px-3 py-2.5 ${sectionBorder}`}>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-sky-400">
                {selectedEdge.kind}
              </span>
              {selectedEdge.isRolledUp && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-400">
                  上卷
                </span>
              )}
              {selectedEdge.isConsolidated && (
                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-400">
                  折叠
                </span>
              )}
            </div>
            <div className="mt-1 truncate text-xs font-semibold">
              {srcName} → {tgtName}
            </div>
          </div>
          <button
            type="button"
            onClick={closeInspector}
            className="rounded p-1 opacity-60 hover:bg-slate-500/15 hover:opacity-100"
            title="关闭检查器 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className={`font-mono text-[11px] ${mutedText}`}>
              徽章：{selectedEdge.badgeText}
            </span>
            <button
              type="button"
              onClick={() => toggleEdgeHidden(selectedEdge.id)}
              className="flex items-center gap-1 rounded border border-slate-700/60 px-2 py-1 font-mono text-[10px] hover:bg-slate-500/15"
            >
              {isEdgeHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              <span>{isEdgeHidden ? '恢复主干边' : '隐藏主干边'}</span>
            </button>
          </div>

          <div className={`border-t pt-3 ${sectionBorder}`}>
            <div className={`mb-2 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
              底层 Relation 明细 ({selectedEdge.underlyingRelationIds.length})
            </div>
            <div className="space-y-2.5">
              {selectedEdge.underlyingRelationIds.map((relId) => {
                const rel = workspace.model.relations[relId];
                if (rel === undefined) return null;
                const relHidden = activeView?.edges?.[relId]?.hidden === true;
                const rSrc = workspace.model.entities[rel.source.entityId]?.name ?? rel.source.entityId;
                const rTgt = workspace.model.entities[rel.target.entityId]?.name ?? rel.target.entityId;
                const allFlows = Object.values(workspace.model.flows);
                const linkedSteps = allFlows.flatMap((fl) =>
                  fl.steps
                    .filter((s) => s.relationId === rel.id)
                    .map((s) => ({ flowId: fl.id, flowName: fl.name, order: s.order })),
                );
                const rawStepFlow = stepFlowDraftByRel[rel.id] ?? '';
                const targetFlowId =
                  rawStepFlow !== '' && workspace.model.flows[rawStepFlow] !== undefined
                    ? rawStepFlow
                    : (allFlows[0]?.id ?? '');
                const relOrderDraft = stepOrderDraftByRel[rel.id] ?? '1';

                return (
                  <div
                    key={relId}
                    className={`space-y-2 rounded-lg border p-2.5 ${sectionBorder} ${relHidden ? 'opacity-55' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-mono text-[10px] text-sky-400">
                        {rel.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleEdgeHidden(relId)}
                        className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] hover:bg-slate-500/20"
                        title="在当前视图中单独隐藏/恢复此关系"
                      >
                        {relHidden ? '恢复' : '隐藏'}
                      </button>
                    </div>
                    <div className={`font-mono text-[10px] ${mutedText}`}>
                      {rSrc} → {rTgt}
                    </div>

                    {/* 关系语义实时编辑（仅脏标 model/relations.yaml） */}
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block">
                        <span className={`text-[9.5px] font-mono ${mutedText}`}>关系类型</span>
                        <select
                          value={rel.kind}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (
                              v === 'sync' ||
                              v === 'async' ||
                              v === 'data_rw' ||
                              v === 'foreign_key' ||
                              v === 'depends'
                            ) {
                              const nextKind: RelationKind = v;
                              updateRelation(rel.id, (prev) => ({ ...prev, kind: nextKind }));
                            }
                          }}
                          className={`mt-0.5 w-full rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${inputClass}`}
                        >
                          <option value="sync">sync</option>
                          <option value="async">async</option>
                          <option value="data_rw">data_rw</option>
                          <option value="foreign_key">foreign_key</option>
                          <option value="depends">depends</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className={`text-[9.5px] font-mono ${mutedText}`}>通信协议</span>
                        <input
                          type="text"
                          value={rel.protocol ?? ''}
                          placeholder="HTTP/2 / gRPC"
                          onChange={(e) =>
                            updateRelation(rel.id, (prev) => {
                              const next = { ...prev };
                              if (e.target.value !== '') next.protocol = e.target.value;
                              else delete next.protocol;
                              return next;
                            })
                          }
                          className={`mt-0.5 w-full rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${inputClass}`}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block">
                        <span className={`text-[9.5px] font-mono ${mutedText}`}>调用标签</span>
                        <input
                          type="text"
                          value={rel.label ?? ''}
                          placeholder="动作描述"
                          onChange={(e) =>
                            updateRelation(rel.id, (prev) => {
                              const next = { ...prev };
                              if (e.target.value !== '') next.label = e.target.value;
                              else delete next.label;
                              return next;
                            })
                          }
                          className={`mt-0.5 w-full rounded border px-1.5 py-0.5 text-[10.5px] outline-none ${inputClass}`}
                        />
                      </label>
                      {rel.kind === 'foreign_key' ? (
                        <label className="block">
                          <span className={`text-[9.5px] font-mono ${mutedText}`}>基数关系</span>
                          <select
                            value={rel.cardinality ?? 'N:1'}
                            onChange={(e) => {
                              const v = e.target.value;
                              if (v === '1:1' || v === '1:N' || v === 'N:1' || v === 'N:M') {
                                const nextCard: Cardinality = v;
                                updateRelation(rel.id, (prev) => ({
                                  ...prev,
                                  cardinality: nextCard,
                                }));
                              }
                            }}
                            className={`mt-0.5 w-full rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${inputClass}`}
                          >
                            <option value="N:1">N:1</option>
                            <option value="1:N">1:N</option>
                            <option value="1:1">1:1</option>
                            <option value="N:M">N:M</option>
                          </select>
                        </label>
                      ) : (
                        <label className="block">
                          <span className={`text-[9.5px] font-mono ${mutedText}`}>超时 (ms)</span>
                          <input
                            type="number"
                            value={rel.timeoutMs ?? ''}
                            placeholder="1000"
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              updateRelation(rel.id, (prev) => {
                                const next = { ...prev };
                                const num = Number(raw);
                                if (raw !== '' && Number.isFinite(num) && num >= 0) {
                                  next.timeoutMs = Math.round(num);
                                } else {
                                  delete next.timeoutMs;
                                }
                                return next;
                              });
                            }}
                            className={`mt-0.5 w-full rounded border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${inputClass}`}
                          />
                        </label>
                      )}
                    </div>

                    {rel.kind !== 'foreign_key' && (
                      <label className="flex items-center gap-1.5 font-mono text-[10px]">
                        <input
                          type="checkbox"
                          checked={rel.retryable === true}
                          onChange={(e) =>
                            updateRelation(rel.id, (prev) => {
                              const next = { ...prev };
                              if (e.target.checked) next.retryable = true;
                              else delete next.retryable;
                              return next;
                            })
                          }
                        />
                        <span>幂等可重试 (retryable)</span>
                      </label>
                    )}

                    {/* 所属链路编排（直接将关系加入/移出 Flow） */}
                    {allFlows.length > 0 && (
                      <div className={`border-t pt-2 ${sectionBorder}`}>
                        {linkedSteps.length > 0 && (
                          <div className="mb-1.5 flex flex-wrap gap-1">
                            {linkedSteps.map((st, sIdx) => (
                              <span
                                key={`${st.flowId}-${st.order}-${sIdx}`}
                                className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-400"
                              >
                                <span>
                                  {st.flowName} #{st.order}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => removeStepFromFlow(st.flowId, rel.id, st.order)}
                                  className="hover:text-rose-400"
                                  title="从该链路移除此步骤"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center gap-1">
                          <select
                            value={targetFlowId}
                            onChange={(e) =>
                              setStepFlowDraftByRel((prev) => ({
                                ...prev,
                                [rel.id]: e.target.value,
                              }))
                            }
                            className={`min-w-0 flex-1 rounded border px-1.5 py-0.5 text-[10px] outline-none ${inputClass}`}
                          >
                            {allFlows.map((fl) => (
                              <option key={fl.id} value={fl.id}>
                                {fl.name}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min={1}
                            value={relOrderDraft}
                            onChange={(e) =>
                              setStepOrderDraftByRel((prev) => ({
                                ...prev,
                                [rel.id]: e.target.value,
                              }))
                            }
                            className={`w-11 rounded border px-1 py-0.5 font-mono text-[10px] outline-none ${inputClass}`}
                            title="步骤序号"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (targetFlowId === '') return;
                              const ord = Math.max(1, Math.round(Number(relOrderDraft) || 1));
                              addStepToFlow(targetFlowId, {
                                order: ord,
                                relationId: rel.id,
                                branch: rel.kind === 'async' ? 'async' : 'main',
                              });
                            }}
                            className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                            title="将此关系追加至所选业务链路"
                          >
                            +链路
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // ---------------- 实体检查器 ----------------
  if (selectedEntity === undefined) return null;
  const accent = ENTITY_ACCENT_COLORS[selectedEntity.kind];
  const isLocked = lockedEntityIds.includes(selectedEntity.id);
  const isEgoFocused = egoFocus?.entityId === selectedEntity.id;
  const isImpactActive = impactFocus?.entityId === selectedEntity.id;

  const riskBadgeClass = (level: ImpactRiskLevel): string => {
    switch (level) {
      case 'critical':
        return 'border-rose-500/50 bg-rose-500/15 text-rose-400';
      case 'high':
        return 'border-amber-500/50 bg-amber-500/15 text-amber-400';
      case 'medium':
        return 'border-sky-500/50 bg-sky-500/15 text-sky-400';
      case 'low':
        return 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400';
    }
  };

  return (
    <aside
      data-testid="floating-inspector"
      style={{ bottom: `${bottomOffset}px` }}
      className={`fixed right-3 top-[52px] z-30 flex w-[280px] flex-col overflow-hidden rounded-xl border backdrop-blur-xl ${panelClass}`}
    >
      {/* 头部：语义色点 + 类型 + 只读 ID */}
      <div className={`flex items-start justify-between border-b px-3 py-2.5 ${sectionBorder}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-sm"
              style={{ backgroundColor: accent }}
            />
            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider opacity-80">
              {selectedEntity.kind}
            </span>
          </div>
          <div className={`mt-0.5 truncate font-mono text-[11px] ${mutedText}`}>
            {selectedEntity.id}
          </div>
        </div>
        <button
          type="button"
          onClick={closeInspector}
          className="rounded p-1 opacity-60 hover:bg-slate-500/15 hover:opacity-100"
          title="关闭检查器 (Esc)"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 space-y-3.5 overflow-y-auto p-3 text-xs">
        {/* 快捷视图操作：1-Hop 聚焦 / 锁定位置 / 下钻 */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() =>
              setEgoFocus(isEgoFocused ? null : { entityId: selectedEntity.id, hops: 1 })
            }
            className={`flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10px] transition ${
              isEgoFocused
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                : `${sectionBorder} hover:bg-slate-500/15`
            }`}
          >
            <Crosshair className="h-3 w-3" />
            <span>{isEgoFocused ? '取消 1-Hop' : '1-Hop 聚焦'}</span>
          </button>

          <button
            type="button"
            data-testid="inspector-impact-btn"
            onClick={() =>
              setImpactFocus(
                isImpactActive
                  ? null
                  : { entityId: selectedEntity.id, maxDepth: 3, direction: 'both' },
              )
            }
            className={`flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10px] transition ${
              isImpactActive
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-400'
                : `${sectionBorder} hover:bg-slate-500/15`
            }`}
          >
            <Radar className="h-3 w-3" />
            <span>{isImpactActive ? '退出影响面' : '影响面分析'}</span>
          </button>

          <button
            type="button"
            onClick={() => toggleNodeLock(selectedEntity.id)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10px] transition ${
              isLocked
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-400'
                : `${sectionBorder} hover:bg-slate-500/15`
            }`}
          >
            {isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            <span>{isLocked ? '已锁定位置' : '锁定位置'}</span>
          </button>

          {drillView !== undefined ? (
            <button
              type="button"
              onClick={() => drillDownEntity(selectedEntity.id)}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 font-mono text-[11px] font-medium text-sky-400 hover:bg-sky-500/25"
            >
              <ArrowDownRight className="h-3.5 w-3.5" />
              <span>下钻：{drillView.name}</span>
            </button>
          ) : (
            (selectedEntity.kind === 'domain' ||
              selectedEntity.kind === 'service' ||
              selectedEntity.kind === 'gateway' ||
              selectedEntity.kind === 'database' ||
              selectedEntity.kind === 'cache' ||
              selectedEntity.kind === 'queue') && (
              <button
                type="button"
                data-testid={`inspector-create-drilldown-${selectedEntity.id}`}
                onClick={() => {
                  if (selectedEntity.kind === 'database') {
                    createView({
                      name: `${selectedEntity.name} · ER 模型`,
                      kind: 'er',
                      dataModelKind: 'relational',
                      rootEntityId: selectedEntity.id,
                    });
                  } else if (selectedEntity.kind === 'cache') {
                    createView({
                      name: `${selectedEntity.name} · Cache Key-Space`,
                      kind: 'er',
                      dataModelKind: 'cache',
                      rootEntityId: selectedEntity.id,
                    });
                  } else if (selectedEntity.kind === 'queue') {
                    createView({
                      name: `${selectedEntity.name} · Event 契约`,
                      kind: 'er',
                      dataModelKind: 'event',
                      rootEntityId: selectedEntity.id,
                    });
                  } else {
                    createView({
                      name: selectedEntity.name,
                      kind: 'architecture',
                      rootEntityId: selectedEntity.id,
                    });
                  }
                }}
                className={`flex w-full items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10.5px] transition ${sectionBorder} hover:border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-400`}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {selectedEntity.kind === 'database'
                    ? '创建 ER 下钻视图'
                    : selectedEntity.kind === 'cache'
                      ? '创建缓存 Key-Space 视图'
                      : selectedEntity.kind === 'queue'
                        ? '创建事件契约视图 (Event Schema)'
                        : selectedEntity.kind === 'service' || selectedEntity.kind === 'gateway'
                          ? '创建服务内部组件视图 (L3)'
                          : '创建 L2 域架构视图'}
                </span>
              </button>
            )
          )}
        </div>

        {/* 变更影响面分析（Blast Radius）瞬态详情面板 */}
        {impactReport !== null && impactFocus !== null && (
          <div
            data-testid="inspector-impact-panel"
            className={`space-y-2.5 rounded-lg border p-2.5 ${
              theme === 'dark'
                ? 'border-rose-500/30 bg-rose-950/15'
                : 'border-rose-300/70 bg-rose-50/70'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase ${riskBadgeClass(impactReport.riskLevel)}`}
                >
                  {impactReport.riskLevel}
                </span>
                {(impactReport.target.hasPii ||
                  impactReport.upstream.some((u) => u.hasPii) ||
                  impactReport.downstream.some((d) => d.hasPii)) && (
                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-rose-400">
                    PII
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  const md = formatImpactReportMarkdown(impactReport);
                  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
                    void navigator.clipboard.writeText(md);
                    setImpactCopied(true);
                    setTimeout(() => setImpactCopied(false), 1600);
                  }
                }}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[9.5px] opacity-80 hover:bg-slate-500/20 hover:opacity-100"
                title="复制 PR 评审用 Markdown 报告"
              >
                {impactCopied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{impactCopied ? '已复制' : '复制 MD'}</span>
              </button>
            </div>

            {selectedEntity !== undefined &&
              impactFocus !== null &&
              impactFocus.entityId !== selectedEntity.id && (
                <div
                  className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[10.5px] ${
                    isDark
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                      : 'border-rose-300/70 bg-rose-50 text-rose-800'
                  }`}
                >
                  <span className="truncate">
                    当前分析源：<strong>{impactReport.target.name}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => focusEntityInWorkspace(impactFocus.entityId, false)}
                    className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-rose-400 hover:bg-rose-500/30"
                  >
                    回到源节点
                  </button>
                </div>
              )}

            {impactReport.riskReasons.length > 0 && (
              <div className={`text-[10.5px] leading-relaxed ${mutedText}`}>
                {impactReport.riskReasons.join(' · ')}
              </div>
            )}

            <div className="grid grid-cols-4 gap-1 text-center font-mono">
              <div className={`rounded border py-1 ${sectionBorder}`}>
                <div className="text-[11px] font-bold text-amber-400">
                  {impactReport.upstream.length}
                </div>
                <div className="text-[9px] opacity-60">上游</div>
              </div>
              <div className={`rounded border py-1 ${sectionBorder}`}>
                <div className="text-[11px] font-bold text-sky-400">
                  {impactReport.downstream.length}
                </div>
                <div className="text-[9px] opacity-60">下游</div>
              </div>
              <div className={`rounded border py-1 ${sectionBorder}`}>
                <div className="text-[11px] font-bold text-violet-400">
                  {impactReport.impactedFlows.length}
                </div>
                <div className="text-[9px] opacity-60">链路</div>
              </div>
              <div className={`rounded border py-1 ${sectionBorder}`}>
                <div className="text-[11px] font-bold text-emerald-400">
                  {impactReport.impactedAdrs.length}
                </div>
                <div className="text-[9px] opacity-60">ADR</div>
              </div>
            </div>

            {impactReport.upstream.length > 0 && (
              <div className="space-y-1">
                <div className={`font-mono text-[9.5px] uppercase tracking-wider ${mutedText}`}>
                  上游调用方 ({impactReport.upstream.length})
                </div>
                <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                  {impactReport.upstream.map((item) => (
                    <button
                      key={`up-${item.entityId}`}
                      type="button"
                      onClick={() => focusEntityInWorkspace(item.entityId, false)}
                      className={`flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left font-mono text-[10px] transition hover:bg-slate-500/15 ${sectionBorder} border`}
                      title={`点击定位 ${item.name}`}
                    >
                      <span className="truncate font-sans font-medium">{item.name}</span>
                      <span className="shrink-0 text-[9px] text-amber-400">{item.hop}跳</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {impactReport.downstream.length > 0 && (
              <div className="space-y-1">
                <div className={`font-mono text-[9.5px] uppercase tracking-wider ${mutedText}`}>
                  下游依赖 ({impactReport.downstream.length})
                </div>
                <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                  {impactReport.downstream.map((item) => (
                    <button
                      key={`dn-${item.entityId}`}
                      type="button"
                      onClick={() => focusEntityInWorkspace(item.entityId, false)}
                      className={`flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left font-mono text-[10px] transition hover:bg-slate-500/15 ${sectionBorder} border`}
                      title={`点击定位 ${item.name}`}
                    >
                      <span className="truncate font-sans font-medium">{item.name}</span>
                      <span className="shrink-0 text-[9px] text-sky-400">{item.hop}跳</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {impactReport.impactedFlows.length > 0 && (
              <div className="space-y-1">
                <div className={`font-mono text-[9.5px] uppercase tracking-wider ${mutedText}`}>
                  受影响业务链路 ({impactReport.impactedFlows.length})
                </div>
                <div className="space-y-1">
                  {impactReport.impactedFlows.map((fl) => (
                    <button
                      key={`imp-fl-${fl.flowId}`}
                      type="button"
                      onClick={() => setActiveFlow(fl.flowId)}
                      className={`flex w-full items-center justify-between gap-1 rounded border px-1.5 py-1 text-left text-[10px] transition hover:bg-violet-500/15 ${sectionBorder}`}
                    >
                      <span className="truncate font-medium">{fl.name}</span>
                      <span className="shrink-0 rounded bg-violet-500/20 px-1 py-0.5 font-mono text-[9px] text-violet-400">
                        {fl.criticality ?? 'P2'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 基础语义字段（严格仅脏标 model/*.yaml） */}
        <div className={`space-y-2 border-t pt-3 ${sectionBorder}`}>
          <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            基础信息 (Model)
          </div>
          <label className="block">
            <span className={`text-[10px] font-mono ${mutedText}`}>实体名称</span>
            <input
              data-testid="inspector-entity-name-input"
              type="text"
              value={entityNameDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setEntityNameDraft(raw);
                const trimmed = raw.trim();
                if (trimmed !== '' && trimmed !== selectedEntity.name) {
                  updateEntity(
                    selectedEntity.id,
                    (prev) => ({ ...prev, name: raw }),
                    `重命名实体 ${selectedEntity.id}`,
                  );
                }
              }}
              onBlur={() => {
                if (entityNameDraft.trim() === '') {
                  setEntityNameDraft(selectedEntity.name);
                }
              }}
              className={`mt-1 w-full rounded border px-2 py-1 text-xs outline-none ${
                entityNameDraft.trim() === ''
                  ? 'border-amber-500/70 focus:border-amber-400 ' + inputClass
                  : inputClass
              }`}
            />
            {entityNameDraft.trim() === '' && (
              <span className="mt-0.5 block text-[10px] text-amber-400">
                名称不能为空（失焦将自动恢复原名）
              </span>
            )}
          </label>
          <label className="block">
            <span className={`text-[10px] font-mono ${mutedText}`}>简要描述</span>
            <textarea
              rows={2}
              value={selectedEntity.summary ?? ''}
              onChange={(e) =>
                updateEntity(selectedEntity.id, (prev) => ({
                  ...prev,
                  summary: e.target.value,
                }))
              }
              className={`mt-1 w-full resize-none rounded border px-2 py-1 text-xs outline-none ${inputClass}`}
            />
          </label>
          {!isDataSchemaEntityKind(selectedEntity.kind) && (
            <label className="block">
              <span className={`text-[10px] font-mono ${mutedText}`}>技术栈（逗号分隔，回车或失焦生效）</span>
              <input
                type="text"
                value={techDraft}
                onChange={(e) => setTechDraft(e.target.value)}
                onBlur={() => {
                  const list = techDraft
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter((s) => s !== '');
                  const prevSerialized = (selectedEntity.tech ?? []).join(', ');
                  const nextSerialized = list.join(', ');
                  setTechDraft(nextSerialized);
                  if (nextSerialized === prevSerialized) return;
                  updateEntity(selectedEntity.id, (prev) => {
                    const next = { ...prev };
                    if (list.length > 0) next.tech = list;
                    else delete next.tech;
                    return next;
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className={`mt-1 w-full rounded border px-2 py-1 font-mono text-xs outline-none ${inputClass}`}
              />
            </label>
          )}
        </div>

        {/* 强类型 Spec 表单 */}
        <div className={`space-y-2 border-t pt-3 ${sectionBorder}`}>
          <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            强类型规格 ({selectedEntity.kind}.spec)
          </div>
          {renderSpecForm(selectedEntity)}
        </div>

        {/* 成员列表编辑器（Endpoint / Topic / Column） */}
        <div className={`space-y-2 border-t pt-3 ${sectionBorder}`}>
          <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            成员列表 ({selectedEntity.members?.length ?? 0})
          </div>
          <div className="space-y-1.5">
            {(selectedEntity.members ?? []).map((member) => {
              const isCallable = member.kind === 'endpoint' || member.kind === 'topic';
              const isEditingThis = editingMemberId === member.id;
              const epStats = isCallable
                ? computeEndpointCallStats(workspace.model, selectedEntity.id, member.id)
                : null;
              const commitMemberEdit = (): void => {
                const trimmedName = editMemberName.trim();
                if (trimmedName === '') return;
                const trimmedType = editMemberType.trim();
                const parsedConstraints = editMemberConstraints
                  .split(/[,，/\s]+/)
                  .map((s) => s.trim().toUpperCase())
                  .filter(
                    (s): s is 'PK' | 'FK' | 'NN' | 'UQ' | 'IDX' =>
                      s === 'PK' || s === 'FK' || s === 'NN' || s === 'UQ' || s === 'IDX',
                  );
                updateEntity(
                  selectedEntity.id,
                  (prev) => ({
                    ...prev,
                    members: (prev.members ?? []).map((m) => {
                      if (m.id !== member.id) return m;
                      const updated: EntityMember = {
                        ...m,
                        name: trimmedName,
                      };
                      if (trimmedType !== '') updated.dataType = trimmedType;
                      else delete updated.dataType;
                      if (parsedConstraints.length > 0) updated.constraints = parsedConstraints;
                      else delete updated.constraints;
                      if (editMemberPii) updated.sensitive = true;
                      else delete updated.sensitive;
                      return updated;
                    }),
                  }),
                  `更新成员 ${trimmedName}`,
                );
                setEditingMemberId(null);
              };

              return (
                <div
                  key={member.id}
                  className={`rounded border px-2 py-1.5 ${sectionBorder}`}
                >
                  {isEditingThis ? (
                    <div className="space-y-1.5">
                      <div className="flex gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={editMemberName}
                          onChange={(e) => setEditMemberName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitMemberEdit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditingMemberId(null);
                            }
                          }}
                          placeholder="成员名称"
                          className={`min-w-0 flex-1 rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none ${inputClass}`}
                        />
                        <input
                          type="text"
                          value={editMemberType}
                          onChange={(e) => setEditMemberType(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitMemberEdit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditingMemberId(null);
                            }
                          }}
                          placeholder="类型"
                          className={`w-20 rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none ${inputClass}`}
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editMemberConstraints}
                          onChange={(e) => setEditMemberConstraints(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitMemberEdit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditingMemberId(null);
                            }
                          }}
                          placeholder="约束 PK/FK/NN/UQ/IDX"
                          className={`min-w-0 flex-1 rounded border px-1.5 py-0.5 font-mono text-[10px] outline-none ${inputClass}`}
                        />
                        <label className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                          <input
                            type="checkbox"
                            checked={editMemberPii}
                            onChange={(e) => setEditMemberPii(e.target.checked)}
                          />
                          <span>PII</span>
                        </label>
                      </div>
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingMemberId(null)}
                          className="rounded px-1.5 py-0.5 text-[10px] opacity-65 hover:bg-slate-500/20 hover:opacity-100"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={editMemberName.trim() === ''}
                          onClick={commitMemberEdit}
                          className="rounded bg-sky-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-400 hover:bg-sky-500/30 disabled:opacity-40"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[11px] font-medium">
                            {member.name}
                          </div>
                          <div className={`truncate font-mono text-[9.5px] ${mutedText}`}>
                            {member.dataType ?? member.kind}
                            {member.constraints !== undefined && member.constraints.length > 0
                              ? ` · ${member.constraints.join('/')}`
                              : ''}
                            {member.sensitive ? ' · PII' : ''}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {isCallable && epStats !== null && (
                            <button
                              type="button"
                              data-testid={`inspector-endpoint-seq-${member.id}`}
                              onClick={() => openOrCreateEndpointFlow(selectedEntity.id, member.id)}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9.5px] transition ${
                                epStats.boundFlow !== undefined
                                  ? 'border-violet-500/40 bg-violet-500/15 text-violet-400 hover:bg-violet-500/25'
                                  : 'border-sky-500/35 bg-sky-500/10 text-sky-400 hover:bg-sky-500/20'
                              }`}
                              title={
                                epStats.boundFlow !== undefined
                                  ? `打开已绑定的接口时序图：${epStats.boundFlow.name}`
                                  : `基于模型拓扑为接口 ${member.name} 自动生成时序图`
                              }
                            >
                              <GitCommitHorizontal className="h-2.5 w-2.5" />
                              <span>{epStats.boundFlow !== undefined ? '时序图' : '生成时序'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`inspector-edit-member-${member.id}`}
                            onClick={() => {
                              setEditingMemberId(member.id);
                              setEditMemberName(member.name);
                              setEditMemberType(member.dataType ?? '');
                              setEditMemberConstraints((member.constraints ?? []).join('/'));
                              setEditMemberPii(member.sensitive === true);
                            }}
                            className="shrink-0 rounded p-1 opacity-55 hover:bg-sky-500/15 hover:text-sky-400 hover:opacity-100"
                            title="编辑成员"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateEntity(
                                selectedEntity.id,
                                (prev) => ({
                                  ...prev,
                                  members: (prev.members ?? []).filter((m) => m.id !== member.id),
                                }),
                                `删除成员 ${member.name}`,
                              )
                            }
                            className="shrink-0 rounded p-1 opacity-50 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title="删除成员"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      {isCallable && epStats !== null && (epStats.upstreamRelations.length > 0 || epStats.downstreamRelations.length > 0 || epStats.upstreamFlowIds.length > 0) && (
                        <div className={`mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[9px] ${mutedText}`}>
                          {epStats.upstreamRelations.length > 0 && (
                            <span className="rounded bg-slate-500/15 px-1 py-0.5">
                              ← {epStats.upstreamRelations.length} 调用方
                            </span>
                          )}
                          {epStats.downstreamRelations.length > 0 && (
                            <span className="rounded bg-slate-500/15 px-1 py-0.5">
                              → {epStats.downstreamRelations.length} 下游
                            </span>
                          )}
                          {epStats.upstreamFlowIds.length > 0 && (
                            <span className="rounded bg-sky-500/10 px-1 py-0.5 text-sky-400">
                              {epStats.upstreamFlowIds.length} 链路引用
                            </span>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex gap-1">
            <input
              type="text"
              placeholder={
                selectedEntity.kind === 'table'
                  ? '列名'
                  : isDataSchemaEntityKind(selectedEntity.kind)
                    ? '字段名'
                    : '接口/主题名'
              }
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newMemberName.trim() !== '') {
                  e.preventDefault();
                  handleAddMember(selectedEntity);
                }
              }}
              className={`min-w-0 flex-1 rounded border px-2 py-1 font-mono text-[11px] outline-none ${inputClass}`}
            />
            <input
              type="text"
              placeholder="类型"
              value={newMemberType}
              onChange={(e) => setNewMemberType(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newMemberName.trim() !== '') {
                  e.preventDefault();
                  handleAddMember(selectedEntity);
                }
              }}
              className={`w-16 rounded border px-1.5 py-1 font-mono text-[11px] outline-none ${inputClass}`}
            />
            <button
              type="button"
              disabled={newMemberName.trim() === ''}
              onClick={() => handleAddMember(selectedEntity)}
              className="flex shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/15 px-2 text-sky-400 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
              title="新增成员"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 参与的链路（Reverse Flow Index） */}
        <div className={`space-y-2 border-t pt-3 ${sectionBorder}`}>
          <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            参与的链路 ({participatingFlows.length})
          </div>
          {participatingFlows.length === 0 ? (
            <div className={`text-[11px] ${mutedText}`}>暂未参与任何已定义业务链路</div>
          ) : (
            <div className="space-y-1.5">
              {participatingFlows.map(({ flow, orders }) => {
                const isActive = activeFlowId === flow.id;
                return (
                  <button
                    key={flow.id}
                    type="button"
                    onClick={() => setActiveFlow(isActive ? null : flow.id)}
                    className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition ${
                      isActive
                        ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                        : `${sectionBorder} hover:bg-slate-500/15`
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Route className="h-3 w-3 shrink-0" />
                      <span className="truncate text-[11px] font-medium">{flow.name}</span>
                    </div>
                    <span className="ml-1 shrink-0 font-mono text-[10px] opacity-75">
                      #{orders.join(',')}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {/* 架构决策记录（Linked ADRs） */}
        {(() => {
          const linkedAdrs = Object.values(workspace.model.adrs ?? {}).filter(
            (adr) => adr.entityIds?.includes(selectedEntity.id) ?? false,
          );
          const openAdrEditor = useWorkspaceStore.getState().openAdrEditor;
          const unlinkAdrFromEntity = useWorkspaceStore.getState().unlinkAdrFromEntity;
          return (
            <div className={`space-y-2 border-t pt-3 ${sectionBorder}`}>
              <div className="flex items-center justify-between">
                <span className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                  关联架构决策 ADR ({linkedAdrs.length})
                </span>
                <button
                  type="button"
                  onClick={() => openAdrEditor('__new__', selectedEntity.id)}
                  className="inline-flex items-center gap-0.5 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-400 hover:bg-sky-500/25"
                  title="新建并关联到当前实体的 ADR"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>新建 ADR</span>
                </button>
              </div>
              {linkedAdrs.length === 0 ? (
                <div className={`text-[11px] ${mutedText}`}>暂无关联的架构决策记录</div>
              ) : (
                <div className="space-y-1.5">
                  {linkedAdrs.map((adr) => (
                    <div
                      key={adr.id}
                      className={`rounded-lg border p-2 ${sectionBorder} ${
                        isDark ? 'bg-white/[0.025]' : 'bg-slate-50/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-mono text-[10.5px] font-semibold text-sky-400">
                          {adr.id}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                              adr.status === 'accepted'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : adr.status === 'proposed'
                                  ? 'bg-amber-500/15 text-amber-400'
                                  : 'bg-slate-500/15 text-slate-400'
                            }`}
                          >
                            {adr.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => openAdrEditor(adr.id)}
                            className="rounded p-0.5 opacity-65 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                            title="在左侧导航栏编辑该 ADR"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => unlinkAdrFromEntity(adr.id, selectedEntity.id)}
                            className="rounded p-0.5 opacity-65 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title="解除与当前实体的关联"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 text-[11px] font-medium leading-snug">{adr.title}</div>
                      <div className={`mt-1 text-[10.5px] leading-snug ${mutedText}`}>
                        {adr.decision}
                      </div>
                      <div className={`mt-1 font-mono text-[9.5px] opacity-60 ${mutedText}`}>
                        {adr.date}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </aside>
  );
}
