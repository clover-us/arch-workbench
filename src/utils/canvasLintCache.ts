import { lintViewCanvas, type ViewCanvasLintResult } from '../core/engine/canvasLint';
import type { SemanticModel, ViewDocument } from '../core/schema/types';

/**
 * 按 (SemanticModel, ViewDocument) 引用双层 WeakMap 缓存单视图画布可读性诊断结果：
 * - BottomStatusBar 与 LintDiagnosticsTab 共享同一份结果，避免同一帧重复执行多遍 A* 路由；
 * - Flow 时序视图直接返回空结果（不跑拓扑卡片 A* 路由）；
 * - 依赖不可变对象引用，零手动失效负担、零内存泄漏。
 */
const lintCacheByModel = new WeakMap<SemanticModel, WeakMap<ViewDocument, ViewCanvasLintResult>>();

export function getCachedViewCanvasLint(
  model: SemanticModel,
  view: ViewDocument | undefined,
): ViewCanvasLintResult | null {
  if (view === undefined || view.kind === 'flow') {
    return null;
  }
  let byView = lintCacheByModel.get(model);
  if (byView === undefined) {
    byView = new WeakMap<ViewDocument, ViewCanvasLintResult>();
    lintCacheByModel.set(model, byView);
  }
  const hit = byView.get(view);
  if (hit !== undefined) {
    return hit;
  }
  const computed = lintViewCanvas(model, view);
  byView.set(view, computed);
  return computed;
}
