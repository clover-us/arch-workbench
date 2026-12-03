import { useMemo, useState } from 'react';
import { GitCommitHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useWorkspaceStore } from '../../../store/useWorkspaceStore';
import { isImeComposing } from '../../../utils/ime';
import type { LeftNavPaneProps } from './navIcons';

export function FlowsTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
  inputClass,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const openFlowSequenceView = useWorkspaceStore((s) => s.openFlowSequenceView);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);

  const [flowGroupMode, setFlowGroupMode] = useState<'endpoint' | 'category'>('endpoint');
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCrit, setNewFlowCrit] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [pendingDeleteFlowId, setPendingDeleteFlowId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();

  const flowGroups = useMemo(() => {
    const map = new Map<string, Array<(typeof workspace.model.flows)[string]>>();
    for (const flow of Object.values(workspace.model.flows)) {
      if (
        q !== '' &&
        !flow.name.toLowerCase().includes(q) &&
        !flow.id.toLowerCase().includes(q) &&
        !(flow.category ?? '').toLowerCase().includes(q)
      ) {
        continue;
      }
      const cat = flow.category ?? '未分组';
      const list = map.get(cat) ?? [];
      list.push(flow);
      map.set(cat, list);
    }
    return Array.from(map.entries());
  }, [workspace.model.flows, q]);

  const displayedGroups: Array<[string, Array<(typeof workspace.model.flows)[string]>]> =
    flowGroupMode === 'category'
      ? flowGroups
      : (() => {
          const map = new Map<string, Array<(typeof workspace.model.flows)[string]>>();
          const allMatching = flowGroups.flatMap(([, list]) => list);
          for (const fl of allMatching) {
            const groupLabel =
              fl.entryPoint !== undefined
                ? (workspace.model.entities[fl.entryPoint.entityId]?.name ??
                    fl.entryPoint.entityId)
                : '跨服务全局场景链路';
            const list = map.get(groupLabel) ?? [];
            list.push(fl);
            map.set(groupLabel, list);
          }
          return Array.from(map.entries()).sort(([a], [b]) => {
            if (a === '跨服务全局场景链路') return 1;
            if (b === '跨服务全局场景链路') return -1;
            return a.localeCompare(b);
          });
        })();

  return (
    <div className="space-y-3">
      <div className={`flex items-center justify-between text-[10px] ${mutedText}`}>
        <span>共 {Object.keys(workspace.model.flows).length} 条链路/时序</span>
        <div className={`inline-flex rounded border p-0.5 font-mono ${borderClass}`}>
          <button
            type="button"
            data-testid="flows-group-endpoint-btn"
            onClick={() => setFlowGroupMode('endpoint')}
            className={`rounded px-1.5 py-0.5 ${
              flowGroupMode === 'endpoint' ? 'bg-sky-500/20 text-sky-400' : ''
            }`}
          >
            按服务/接口
          </button>
          <button
            type="button"
            data-testid="flows-group-category-btn"
            onClick={() => setFlowGroupMode('category')}
            className={`rounded px-1.5 py-0.5 ${
              flowGroupMode === 'category' ? 'bg-sky-500/20 text-sky-400' : ''
            }`}
          >
            按场景
          </button>
        </div>
      </div>

      {displayedGroups.length === 0 ? (
        <div className={`py-4 text-center text-[11px] ${mutedText}`}>暂无匹配的业务链路</div>
      ) : (
        displayedGroups.map(([cat, flows]) => (
          <div key={cat}>
            <div className={`mb-1 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
              {cat} ({flows.length})
            </div>
            <div className="space-y-1">
              {flows.map((flow) => {
                const active = activeFlowId === flow.id;
                const epEntity =
                  flow.entryPoint !== undefined
                    ? workspace.model.entities[flow.entryPoint.entityId]
                    : undefined;
                const epMember =
                  flow.entryPoint?.memberId !== undefined
                    ? epEntity?.members?.find((m) => m.id === flow.entryPoint?.memberId)
                    : undefined;
                return (
                  <div
                    key={flow.id}
                    className={`group flex items-center justify-between rounded-lg border px-2 py-1.5 transition ${
                      active
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                        : `${borderClass} ${isDark ? 'hover:bg-slate-800/70' : 'hover:bg-slate-100'}`
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveFlow(active ? null : flow.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[11.5px] font-medium">{flow.name}</span>
                        {flow.criticality !== undefined && (
                          <span className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[9px] text-amber-400">
                            {flow.criticality}
                          </span>
                        )}
                      </div>
                      <div className={`mt-0.5 flex items-center gap-1.5 font-mono text-[10px] ${mutedText}`}>
                        <span>{flow.steps.length} 步骤</span>
                        {epMember !== undefined && (
                          <span className="truncate rounded bg-violet-500/15 px-1 text-[9px] text-violet-400">
                            {epMember.name}
                          </span>
                        )}
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        data-testid={`flow-seq-btn-${flow.id}`}
                        onClick={() => {
                          openFlowSequenceView(flow.id);
                        }}
                        className="rounded p-1 opacity-70 hover:bg-violet-500/20 hover:text-violet-400 hover:opacity-100"
                        title="以时序图查看该链路"
                      >
                        <GitCommitHorizontal className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveFlow(flow.id);
                          setFlowEditorOpen(true);
                        }}
                        className="rounded p-1 opacity-70 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                        title="编排/录制链路步骤"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      {pendingDeleteFlowId === flow.id ? (
                        <div className="flex shrink-0 items-center gap-0.5 rounded bg-rose-500/10 px-1 py-0.5">
                          <span className="text-[8.5px] font-medium text-rose-300">不可撤销</span>
                          <button
                            type="button"
                            onClick={() => {
                              deleteFlow(flow.id);
                              setPendingDeleteFlowId(null);
                            }}
                            className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                          >
                            确认
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteFlowId(null)}
                            className="rounded px-1 py-0.5 text-[9px] opacity-70 hover:bg-white/10"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPendingDeleteFlowId(flow.id)}
                          className="rounded p-1 opacity-0 transition group-hover:opacity-65 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                          title={`删除链路 ${flow.name}（需二次确认，删除后不可撤销）`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {/* 内联新建链路 */}
      <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
        <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
          新建业务链路
        </div>
        <input
          type="text"
          value={newFlowName}
          onChange={(e) => setNewFlowName(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter' && newFlowName.trim() !== '') {
              e.preventDefault();
              createFlow({
                name: newFlowName.trim(),
                category: '自定义链路',
                criticality: newFlowCrit,
              });
              setFlowEditorOpen(true);
              setNewFlowName('');
            }
          }}
          placeholder="链路名称…"
          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
        />
        <div className="flex items-center gap-1">
          <select
            value={newFlowCrit}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'P0' || v === 'P1' || v === 'P2') setNewFlowCrit(v);
            }}
            className={`rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
          >
            <option value="P0">P0</option>
            <option value="P1">P1</option>
            <option value="P2">P2</option>
          </select>
          <button
            type="button"
            disabled={newFlowName.trim() === ''}
            onClick={() => {
              if (newFlowName.trim() === '') return;
              createFlow({
                name: newFlowName.trim(),
                category: '自定义链路',
                criticality: newFlowCrit,
              });
              setFlowEditorOpen(true);
              setNewFlowName('');
            }}
            className="flex flex-1 items-center justify-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3 w-3" />
            <span>新建并编排</span>
          </button>
        </div>
      </div>
    </div>
  );
}
