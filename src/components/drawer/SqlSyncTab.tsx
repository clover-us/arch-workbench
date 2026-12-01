import { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, PlusCircle, Zap } from 'lucide-react';
import { exportDatabaseToSqlDdl } from '../../core/engine/ddlSync';
import { resolveDataModelKind } from '../../core/engine/viewRules';
import { SAMPLE_APPEND_DDL } from '../../core/schema/seedWorkspace';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

export function SqlSyncTab() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const theme = useWorkspaceStore((s) => s.theme);
  const applySqlDdlSync = useWorkspaceStore((s) => s.applySqlDdlSync);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);

  const databases = useMemo(
    () => Object.values(workspace.model.entities).filter((e) => e.kind === 'database'),
    [workspace.model.entities],
  );
  // 仅列举关系型 ER 视图，排除 Redis 缓存键空间 (cache) 与事件契约 (event) 数据视图
  const erViews = useMemo(
    () =>
      Object.values(workspace.views).filter(
        (v) => v.kind === 'er' && resolveDataModelKind(workspace.model, v) === 'relational',
      ),
    [workspace.model, workspace.views],
  );

  const [targetDbId, setTargetDbId] = useState<string>(databases[0]?.id ?? '');
  const [targetErViewId, setTargetErViewId] = useState<string>(() => {
    const db0 = databases[0]?.id;
    const matched = db0 !== undefined ? erViews.find((v) => v.rootEntityId === db0) : undefined;
    return matched?.id ?? erViews[0]?.id ?? '';
  });
  const [sqlText, setSqlText] = useState<string>(() =>
    databases[0]?.id !== undefined ? exportDatabaseToSqlDdl(workspace, databases[0].id) : '',
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (databases.length === 0) {
      if (targetDbId !== '') setTargetDbId('');
      return;
    }
    if (!databases.some((db) => db.id === targetDbId)) {
      const nextDbId = databases[0]?.id ?? '';
      setTargetDbId(nextDbId);
      if (nextDbId !== '') {
        setSqlText(exportDatabaseToSqlDdl(workspace, nextDbId));
      }
    }
  }, [databases, targetDbId, workspace]);

  useEffect(() => {
    if (erViews.length === 0) {
      if (targetErViewId !== '') setTargetErViewId('');
      return;
    }
    if (!erViews.some((v) => v.id === targetErViewId)) {
      setTargetErViewId(erViews[0]?.id ?? '');
    }
  }, [erViews, targetErViewId]);

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const inputBg = isDark ? 'bg-[#0B0F17] text-slate-100' : 'bg-slate-50 text-slate-900';

  const handleAppendSample = (): void => {
    setSqlText((prev) =>
      prev.includes('CREATE TABLE shipments')
        ? prev
        : `${prev.trimEnd()}\n\n${SAMPLE_APPEND_DDL}`,
    );
    setStatusMsg('已追加 shipments & coupons 示例 DDL，点击「解析并同步至模型」即可增量导入。');
  };

  const handleSyncToModel = async (): Promise<void> => {
    const res = await applySqlDdlSync(targetDbId, targetErViewId, sqlText);
    setStatusMsg(
      `同步成功：新增 ${res.addedTables.length} 张表（${res.addedTables.join(', ') || '无'}），更新 ${res.updatedTables.length} 张表，新增 ${res.addedForeignKeys} 条外键。`,
    );
  };

  const handleExportFromModel = (): void => {
    const generated = exportDatabaseToSqlDdl(workspace, targetDbId);
    setSqlText(generated);
    setStatusMsg('已按外键拓扑排序（主表先于子表）从模型反向生成 PostgreSQL DDL。');
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* 顶部工具条 */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}>
        <div className="flex items-center gap-2">
          <span className="opacity-60">目标库:</span>
          <select
            value={targetDbId}
            onChange={(e) => {
              const nextDb = e.target.value;
              setTargetDbId(nextDb);
              const matchedEr = erViews.find((v) => v.rootEntityId === nextDb);
              if (matchedEr !== undefined) {
                setTargetErViewId(matchedEr.id);
              }
              if (nextDb !== '') {
                setSqlText(exportDatabaseToSqlDdl(workspace, nextDb));
              }
            }}
            className={`rounded border px-2 py-0.5 text-[11px] outline-none ${borderClass} ${inputBg}`}
          >
            {databases.map((db) => (
              <option key={db.id} value={db.id}>
                {db.name} ({db.id})
              </option>
            ))}
          </select>

          <span className="opacity-60">ER 视图:</span>
          <select
            value={targetErViewId}
            onChange={(e) => setTargetErViewId(e.target.value)}
            className={`rounded border px-2 py-0.5 text-[11px] outline-none ${borderClass} ${inputBg}`}
          >
            {erViews.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleAppendSample}
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] transition ${borderClass} hover:bg-slate-500/15`}
          >
            <PlusCircle className="h-3 w-3 text-amber-400" />
            <span>追加 shipments &amp; coupons 示例</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSyncToModel()}
            className="flex items-center gap-1 rounded bg-sky-500 px-2.5 py-1 text-[10.5px] font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Zap className="h-3 w-3" />
            <span>解析并同步至模型</span>
          </button>

          <button
            type="button"
            onClick={handleExportFromModel}
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] transition ${borderClass} hover:bg-slate-500/15`}
          >
            <ArrowDownLeft className="h-3 w-3" />
            <span>从模型反向生成 SQL</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveView(targetErViewId)}
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] text-sky-400 transition ${borderClass} hover:bg-sky-500/15`}
          >
            <ArrowUpRight className="h-3 w-3" />
            <span>查看 ER 图</span>
          </button>
        </div>
      </div>

      {statusMsg !== null && (
        <div className={`border-b px-3 py-1 font-mono text-[10.5px] text-emerald-400 ${borderClass}`}>
          {statusMsg}
        </div>
      )}

      {/* SQL 编辑器 */}
      <textarea
        value={sqlText}
        onChange={(e) => setSqlText(e.target.value)}
        spellCheck={false}
        className={`flex-1 resize-none p-3 font-mono text-[11.5px] leading-relaxed outline-none ${inputBg}`}
      />
    </div>
  );
}
