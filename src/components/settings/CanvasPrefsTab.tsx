import type { ReactNode } from 'react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type { ZoomSensitivity } from '../../utils/appPreferences';
import { parseBooleanFlag } from '../../utils/ime';
import { useI18n } from '../../utils/i18n';

interface CanvasPrefsTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => ReactNode;
}

export function CanvasPrefsTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  renderToggle,
}: CanvasPrefsTabProps) {
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const gridSize = useWorkspaceStore((s) => s.workspace.config.preferences.gridSize);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const setRouterOptions = useWorkspaceStore((s) => s.setRouterOptions);
  const setGridSize = useWorkspaceStore((s) => s.setGridSize);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const { tr } = useI18n();

  return (
    <div className="space-y-3.5">
      {/* 点阵网格显隐 */}
      <div className={`flex items-center justify-between gap-4 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('显示画布点阵网格', 'Show Canvas Dot Grid')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '辅助视觉对齐的背景点阵，不影响导出的矢量图',
              'Background alignment dots (excluded from vector exports)',
            )}
          </div>
        </div>
        {renderToggle(
          parseBooleanFlag(appPreferences.showGrid, true),
          () =>
            updateAppPreferences({
              showGrid: !parseBooleanFlag(appPreferences.showGrid, true),
            }),
          tr('显示画布点阵网格', 'Show Canvas Dot Grid'),
        )}
      </div>

      {/* 对齐网格步长 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('网格吸附步长', 'Snap Grid Step')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '影响点阵密度与 Shift + 拖拽时的网格对齐粒度',
              'Controls dot density and Shift+Drag grid snapping granularity',
            )}
          </div>
        </div>
        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          {[10, 20, 40].map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => setGridSize(size)}
              className={`rounded-lg px-3 py-1.5 font-mono text-[11px] font-medium leading-none transition ${
                gridSize === size ? segActive : segIdle
              }`}
            >
              {size}px
            </button>
          ))}
        </div>
      </div>

      {/* 滚轮缩放灵敏度 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
        <div>
          <div className="font-semibold">{tr('滚轮缩放灵敏度', 'Wheel Zoom Sensitivity')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '控制每次滚轮缩放的步进幅度（触控板推荐「精细」）',
              'Step size per wheel tick ("Fine" recommended for trackpads)',
            )}
          </div>
        </div>
        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          {(
            [
              { id: 'fine', label: tr('精细 5%', 'Fine 5%') },
              { id: 'standard', label: tr('标准 10%', 'Standard 10%') },
              { id: 'fast', label: tr('快速 18%', 'Fast 18%') },
            ] as ReadonlyArray<{ id: ZoomSensitivity; label: string }>
          ).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => updateAppPreferences({ zoomSensitivity: id })}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                appPreferences.zoomSensitivity === id ? segActive : segIdle
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 连线交叉样式（带 SVG 直观示意） */}
      <div className={`rounded-2xl border p-4 ${cardBg}`}>
        <div className="mb-3">
          <div className="font-semibold">{tr('正交连线交叉样式', 'Orthogonal Edge Crossing Style')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '两条正交路由线段相交时的视觉区分方式',
              'Visual cue when two orthogonal routed edges cross',
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              setRouterOptions({ crossingStyle: 'arc' });
              updateAppPreferences({ crossingStyle: 'arc' });
            }}
            className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
              routerOptions.crossingStyle === 'arc'
                ? isDark
                  ? 'border-violet-500/60 bg-violet-500/12'
                  : 'border-violet-500 bg-violet-50/70'
                : `${borderClass} hover:bg-white/[0.04]`
            }`}
          >
            <svg viewBox="0 0 44 32" className="h-8 w-11 shrink-0 rounded-md bg-[#0B0F17]/80">
              <line x1="22" y1="3" x2="22" y2="29" stroke="#64748B" strokeWidth="1.6" />
              <path d="M4 16 H17 A5 5 0 0 1 27 16 H40" fill="none" stroke="#38BDF8" strokeWidth="1.6" />
            </svg>
            <div>
              <div className="font-semibold">{tr('跨线小弧 (Arc)', 'Bridge Arc')}</div>
              <div className={`text-[10.5px] ${mutedText}`}>{tr('工程桥接弧线', 'Engineering jump arc')}</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setRouterOptions({ crossingStyle: 'gap' });
              updateAppPreferences({ crossingStyle: 'gap' });
            }}
            className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
              routerOptions.crossingStyle === 'gap'
                ? isDark
                  ? 'border-violet-500/60 bg-violet-500/12'
                  : 'border-violet-500 bg-violet-50/70'
                : `${borderClass} hover:bg-white/[0.04]`
            }`}
          >
            <svg viewBox="0 0 44 32" className="h-8 w-11 shrink-0 rounded-md bg-[#0B0F17]/80">
              <line x1="22" y1="3" x2="22" y2="29" stroke="#64748B" strokeWidth="1.6" />
              <line x1="4" y1="16" x2="17" y2="16" stroke="#38BDF8" strokeWidth="1.6" />
              <line x1="27" y1="16" x2="40" y2="16" stroke="#38BDF8" strokeWidth="1.6" />
            </svg>
            <div>
              <div className="font-semibold">{tr('断线留空 (Gap)', 'Clean Gap')}</div>
              <div className={`text-[10.5px] ${mutedText}`}>{tr('简洁无重叠留白', 'Minimal break whitespace')}</div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
