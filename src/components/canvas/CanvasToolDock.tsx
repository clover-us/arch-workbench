import { useState } from 'react';
import {
  Eraser,
  GitCommitHorizontal,
  MousePointer2,
  PenTool,
  Undo2,
} from 'lucide-react';
import type { CanvasToolMode, ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { FreehandColorPopover } from './FreehandColorPopover';

export const FREEHAND_COLOR_SWATCHES: ReadonlyArray<{ color: string; zh: string; en: string }> = [
  { color: '#10B981', zh: '翡翠绿', en: 'Emerald' },
  { color: '#8B5CF6', zh: '紫罗兰', en: 'Violet' },
  { color: '#38BDF8', zh: '天青蓝', en: 'Sky Blue' },
  { color: '#F59E0B', zh: '琥珀黄', en: 'Amber' },
  { color: '#F43F5E', zh: '珊瑚红', en: 'Coral Red' },
];

export const FREEHAND_STROKE_PRESETS: ReadonlyArray<{
  width: number;
  zh: string;
  en: string;
  dotPx: number;
}> = [
  { width: 1.8, zh: '细笔触', en: 'Fine Stroke', dotPx: 4 },
  { width: 3.2, zh: '常规笔触', en: 'Regular Stroke', dotPx: 6 },
  { width: 5.5, zh: '粗笔触', en: 'Bold Stroke', dotPx: 9 },
  { width: 9, zh: '强调粗笔', en: 'Heavy Marker', dotPx: 12 },
];

interface TopbarToolSwitcherProps {
  mode: CanvasToolMode;
  onChangeMode: (mode: CanvasToolMode) => void;
  theme: ThemeMode;
}

/**
 * 嵌入 40px 顶栏正中央的画布创作模式切换胶囊（选择 / 推演连线 / 自由落绘）
 */
export function TopbarToolSwitcher({
  mode,
  onChangeMode,
  theme,
}: TopbarToolSwitcherProps) {
  const { tr } = useI18n();
  const isDark = theme === 'dark';
  const trackClass = isDark
    ? 'border-white/[0.08] bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
    : 'border-slate-200/90 bg-slate-100/85 shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)]';
  const idleBtn = isDark
    ? 'text-slate-300 hover:bg-white/[0.07] hover:text-slate-100'
    : 'text-slate-700 hover:bg-white/80 hover:text-slate-900';

  return (
    <div
      data-testid="canvas-tool-dock"
      className={`inline-flex h-8 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border p-0.5 font-sans text-[11.5px] ${trackClass}`}
    >
      <button
        type="button"
        data-testid="tool-mode-select"
        onClick={() => onChangeMode('select')}
        title={tr('选择与编排 (V)', 'Select & Arrange (V)')}
        aria-label={tr('选择', 'Select')}
        className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
          mode === 'select'
            ? 'bg-violet-600 bg-gradient-to-r from-violet-600 to-purple-500 text-white shadow-sm shadow-violet-600/35'
            : idleBtn
        }`}
        style={
          mode === 'select'
            ? { backgroundImage: 'linear-gradient(90deg, #7C3AED 0%, #A855F7 100%)' }
            : undefined
        }
      >
        <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden md:inline">{tr('选择', 'Select')}</span>
      </button>

      <button
        type="button"
        data-testid="tool-mode-connect"
        onClick={() => onChangeMode('connect')}
        title={tr(
          '推演连线：依次点击源与目标节点快速建立语义关系 (L)',
          'Connect: click source and target nodes to create a semantic relation (L)',
        )}
        aria-label={tr('推演连线', 'Connect')}
        className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
          mode === 'connect'
            ? 'bg-violet-600 bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-indigo-600/35'
            : idleBtn
        }`}
        style={
          mode === 'connect'
            ? { backgroundImage: 'linear-gradient(90deg, #7C3AED 0%, #6366F1 100%)' }
            : undefined
        }
      >
        <GitCommitHorizontal
          className={`h-3.5 w-3.5 shrink-0 ${
            mode === 'connect' ? 'text-white' : isDark ? 'text-violet-400' : 'text-violet-500'
          }`}
        />
        <span className="hidden md:inline">{tr('推演连线', 'Connect')}</span>
      </button>

      <button
        type="button"
        data-testid="tool-mode-draw"
        onClick={() => onChangeMode('draw')}
        title={tr(
          '自由落绘：纯瞬态推演草图笔，零写盘零污染模型 (P)',
          'Freehand Sketch: transient canvas pen, zero disk writes (P)',
        )}
        aria-label={tr('自由落绘', 'Sketch')}
        className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
          mode === 'draw'
            ? 'bg-emerald-600 bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow-sm shadow-emerald-600/35'
            : idleBtn
        }`}
        style={
          mode === 'draw'
            ? { backgroundImage: 'linear-gradient(90deg, #10B981 0%, #14B8A6 100%)' }
            : undefined
        }
      >
        <PenTool
          className={`h-3.5 w-3.5 shrink-0 ${
            mode === 'draw' ? 'text-white' : isDark ? 'text-emerald-400' : 'text-emerald-500'
          }`}
        />
        <span className="hidden md:inline">{tr('自由落绘', 'Sketch')}</span>
      </button>
    </div>
  );
}

interface FreehandPalettePillProps {
  mode: CanvasToolMode;
  drawColor: string;
  onChangeDrawColor: (color: string) => void;
  strokeWidth: number;
  onChangeStrokeWidth: (width: number) => void;
  strokeCount: number;
  onUndoStroke: () => void;
  onClearStrokes: () => void;
  theme: ThemeMode;
}

/**
 * 自由落绘上下文小副条：位于顶栏正中央下方，提供预设色 + 自定义调色板 + 4 档笔触粗细 + 撤销/一键清空（纯瞬态零写盘）
 */
export function FreehandPalettePill({
  mode,
  drawColor,
  onChangeDrawColor,
  strokeWidth,
  onChangeStrokeWidth,
  strokeCount,
  onUndoStroke,
  onClearStrokes,
  theme,
}: FreehandPalettePillProps) {
  const { tr } = useI18n();
  const [customPickerOpen, setCustomPickerOpen] = useState(false);

  if (mode !== 'draw' && strokeCount === 0) return null;

  const isDark = theme === 'dark';
  const pillShell = isDark
    ? 'border-[#1F2937] bg-[#111827]/92 text-slate-300 shadow-[0_8px_24px_rgba(0,0,0,0.45)]'
    : 'border-slate-200/90 bg-white/95 text-slate-700 shadow-[0_8px_24px_rgba(15,23,42,0.10)]';
  const idleBtn = isDark
    ? 'text-slate-300 hover:bg-white/[0.08] hover:text-slate-100'
    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900';
  const dividerClass = isDark ? 'bg-slate-700/80' : 'bg-slate-200';
  const isCustomColor = !FREEHAND_COLOR_SWATCHES.some(
    (s) => s.color.toLowerCase() === drawColor.toLowerCase(),
  );

  return (
    <div
      data-testid="freehand-sub-toolbar"
      className={`pointer-events-auto relative flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 backdrop-blur-xl ${pillShell}`}
    >
      {mode === 'draw' && (
        <>
          {/* 5 预设色 + 自研玻璃取色器触发点 */}
          <div className="flex shrink-0 items-center gap-1.5">
            {FREEHAND_COLOR_SWATCHES.map((swatch) => {
              const active = drawColor.toLowerCase() === swatch.color.toLowerCase();
              return (
                <button
                  key={swatch.color}
                  type="button"
                  onClick={() => {
                    onChangeDrawColor(swatch.color);
                    setCustomPickerOpen(false);
                  }}
                  title={tr(`画笔颜色：${swatch.zh}`, `Brush color: ${swatch.en}`)}
                  aria-label={tr(`画笔颜色 ${swatch.zh}`, `Brush color ${swatch.en}`)}
                  className={`flex h-4 w-4 items-center justify-center rounded-full transition ${
                    active ? 'scale-110' : 'opacity-75 hover:scale-110 hover:opacity-100'
                  }`}
                >
                  <span
                    className={`h-3 w-3 rounded-full ${
                      active
                        ? isDark
                          ? 'ring-[1.5px] ring-white/85 ring-offset-[1.5px] ring-offset-[#111827]'
                          : 'ring-[1.5px] ring-slate-700/80 ring-offset-[1.5px] ring-offset-white'
                        : ''
                    }`}
                    style={{ backgroundColor: swatch.color }}
                  />
                </button>
              );
            })}

            <button
              type="button"
              data-testid="freehand-custom-color-picker"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setCustomPickerOpen((v) => !v)}
              title={tr(
                `自定义画笔颜色（当前 ${drawColor.toUpperCase()}）`,
                `Custom brush color (${drawColor.toUpperCase()})`,
              )}
              aria-label={tr('自定义画笔颜色', 'Custom brush color')}
              className={`relative flex h-4 w-4 items-center justify-center rounded-full transition ${
                isCustomColor || customPickerOpen
                  ? 'scale-110'
                  : 'opacity-80 hover:scale-110 hover:opacity-100'
              }`}
            >
              <span
                className={`flex h-3.5 w-3.5 items-center justify-center rounded-full p-[1.5px] ${
                  isCustomColor || customPickerOpen
                    ? isDark
                      ? 'ring-[1.5px] ring-white/85 ring-offset-[1px] ring-offset-[#111827]'
                      : 'ring-[1.5px] ring-slate-700/80 ring-offset-[1px] ring-offset-white'
                    : ''
                }`}
                style={{
                  background:
                    'conic-gradient(from 0deg, #F43F5E, #F59E0B, #10B981, #38BDF8, #8B5CF6, #F43F5E)',
                }}
              >
                <span
                  className="h-full w-full rounded-full"
                  style={{
                    backgroundColor: isCustomColor
                      ? drawColor
                      : isDark
                        ? '#111827'
                        : '#FFFFFF',
                  }}
                />
              </span>
            </button>
          </div>

          {customPickerOpen && (
            <FreehandColorPopover
              color={drawColor}
              onChange={onChangeDrawColor}
              onClose={() => setCustomPickerOpen(false)}
              theme={theme}
            />
          )}

          <span className={`h-3.5 w-px shrink-0 ${dividerClass}`} />

          {/* 4 档笔触粗细选择器（圆点实时同步当前画笔色） */}
          <div
            data-testid="freehand-stroke-width-picker"
            className="flex shrink-0 items-center gap-0.5"
          >
            {FREEHAND_STROKE_PRESETS.map((preset) => {
              const active = Math.abs(strokeWidth - preset.width) < 0.2;
              return (
                <button
                  key={preset.width}
                  type="button"
                  data-testid={`freehand-width-${preset.width}`}
                  onClick={() => onChangeStrokeWidth(preset.width)}
                  title={tr(`${preset.zh} (${preset.width}px)`, `${preset.en} (${preset.width}px)`)}
                  aria-label={tr(preset.zh, preset.en)}
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition ${
                    active
                      ? isDark
                        ? 'bg-white/[0.12]'
                        : 'bg-slate-200/80'
                      : idleBtn
                  }`}
                >
                  <span
                    className="rounded-full transition-colors"
                    style={{
                      width: `${preset.dotPx}px`,
                      height: `${preset.dotPx}px`,
                      backgroundColor: active
                        ? drawColor
                        : isDark
                          ? 'rgba(203, 213, 225, 0.72)'
                          : 'rgba(71, 85, 105, 0.72)',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </>
      )}

      {mode === 'draw' && strokeCount > 0 && (
        <span className={`h-3.5 w-px shrink-0 ${dividerClass}`} />
      )}

      {strokeCount > 0 && (
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="freehand-undo-btn"
            onClick={onUndoStroke}
            title={tr('撤销上一笔落绘', 'Undo last stroke')}
            className={`flex h-6 w-6 items-center justify-center rounded-full transition ${idleBtn}`}
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            data-testid="freehand-clear-btn"
            onClick={onClearStrokes}
            title={tr(
              `清空当前视图全部 ${strokeCount} 笔瞬态落绘`,
              `Clear all ${strokeCount} transient strokes in this view`,
            )}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-1.5 font-mono text-[10.5px] transition ${
              isDark
                ? 'text-slate-400 hover:bg-rose-500/15 hover:text-rose-300'
                : 'text-slate-500 hover:bg-rose-50 hover:text-rose-600'
            }`}
          >
            <Eraser className="h-3 w-3 shrink-0" />
            <span className="tabular-nums">{strokeCount}</span>
          </button>
        </div>
      )}
    </div>
  );
}
