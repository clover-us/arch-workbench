import { useEffect, useRef, useState } from 'react';
import type { ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

interface HsvColor {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

const EXTENDED_SWATCHES: ReadonlyArray<string> = [
  '#F8FAFC',
  '#94A3B8',
  '#EC4899',
  '#F97316',
  '#EAB308',
  '#22C55E',
  '#06B6D4',
  '#6366F1',
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function hexToHsv(hex: string): HsvColor {
  const clean = hex.trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return { h: 160, s: 0.91, v: 0.72 };
  }
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const val = clamp(v, 0, 1);
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toByte = (n: number): string =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

interface FreehandColorPopoverProps {
  color: string;
  onChange: (hex: string) => void;
  onClose: () => void;
  theme: ThemeMode;
}

/**
 * 自研深黑曜石 / 亮色玻璃自定义取色弹窗（2D 饱和度明度画板 + 彩虹色相滑条 + Hex 输入 + 扩展色点，0 外部依赖）
 */
export function FreehandColorPopover({
  color,
  onChange,
  onClose,
  theme,
}: FreehandColorPopoverProps) {
  const { tr } = useI18n();
  const isDark = theme === 'dark';
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(color));
  const [hexDraft, setHexDraft] = useState<string>(color.toUpperCase());
  const svBoxRef = useRef<HTMLDivElement | null>(null);
  const hueBarRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const draggingSvRef = useRef(false);
  const draggingHueRef = useRef(false);
  // 取色板屏幕矩形缓存：只在 pointerdown（起手）读取一次，pointermove 全程只用缓存，
  // 满足“严禁在 pointermove 中 getBoundingClientRect”的性能红线。
  const svRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const hueRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  // 外部点选预设色时同步内部 HSV 与 Hex 草稿
  useEffect(() => {
    const normalized = color.toUpperCase();
    setHexDraft(normalized);
    setHsv((prev) => {
      if (hsvToHex(prev.h, prev.s, prev.v) === normalized) return prev;
      return hexToHsv(normalized);
    });
  }, [color]);

  // 点击外部或按 Esc 关闭弹窗
  useEffect(() => {
    const onPointerDown = (e: PointerEvent): void => {
      if (
        popoverRef.current !== null &&
        e.target instanceof Node &&
        !popoverRef.current.contains(e.target)
      ) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const updateSvFromClient = (
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
  ): void => {
    const s = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const v = clamp(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const nextHsv = { h: hsv.h, s, v };
    setHsv(nextHsv);
    const nextHex = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const updateHueFromClient = (
    clientX: number,
    rect: { left: number; top: number; width: number; height: number },
  ): void => {
    const h = clamp(((clientX - rect.left) / Math.max(1, rect.width)) * 360, 0, 360);
    const nextHsv = { h, s: hsv.s, v: hsv.v };
    setHsv(nextHsv);
    const nextHex = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    setHexDraft(nextHex);
    onChange(nextHex);
  };

  const pureHueHex = hsvToHex(hsv.h, 1, 1);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);

  return (
    <div
      ref={popoverRef}
      data-testid="freehand-color-popover"
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute left-1/2 top-10 z-50 w-[224px] -translate-x-1/2 rounded-2xl border p-3 select-none ${
        isDark
          ? 'border-white/[0.12] bg-[#131826] text-slate-200 shadow-[0_18px_48px_rgba(0,0,0,0.65)]'
          : 'border-slate-200 bg-white text-slate-800 shadow-[0_16px_40px_rgba(15,23,42,0.16)]'
      }`}
    >
      {/* 2D 饱和度 × 明度取色画板 */}
      <div
        ref={svBoxRef}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingSvRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          svRectRef.current = {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          };
          updateSvFromClient(e.clientX, e.clientY, svRectRef.current);
        }}
        onPointerMove={(e) => {
          if (!draggingSvRef.current) return;
          const rect = svRectRef.current;
          if (rect === null) return;
          updateSvFromClient(e.clientX, e.clientY, rect);
        }}
        onPointerUp={(e) => {
          draggingSvRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={(e) => {
          draggingSvRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        className="relative h-[116px] w-full cursor-crosshair overflow-hidden rounded-xl border border-white/[0.08]"
        style={{ backgroundColor: pureHueHex }}
      >
        <div
          className="absolute inset-0"
          style={{
            background: 'linear-gradient(to right, #FFFFFF 0%, rgba(255,255,255,0) 100%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background: 'linear-gradient(to top, #000000 0%, rgba(0,0,0,0) 100%)',
          }}
        />
        <div
          className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45),0_2px_6px_rgba(0,0,0,0.5)]"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            backgroundColor: currentHex,
          }}
        />
      </div>

      {/* 彩虹色相滑条 */}
      <div
        ref={hueBarRef}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingHueRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          hueRectRef.current = {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          };
          updateHueFromClient(e.clientX, hueRectRef.current);
        }}
        onPointerMove={(e) => {
          if (!draggingHueRef.current) return;
          const rect = hueRectRef.current;
          if (rect === null) return;
          updateHueFromClient(e.clientX, rect);
        }}
        onPointerUp={(e) => {
          draggingHueRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={(e) => {
          draggingHueRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        className="relative mt-2.5 h-3 w-full cursor-pointer rounded-full border border-white/[0.1]"
        style={{
          background:
            'linear-gradient(to right, #FF0000 0%, #FFFF00 17%, #00FF00 33%, #00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)',
        }}
      >
        <div
          className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),0_1px_4px_rgba(0,0,0,0.5)]"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            backgroundColor: pureHueHex,
          }}
        />
      </div>

      {/* 当前色预览 + Hex 精确输入 */}
      <div className="mt-2.5 flex items-center gap-2">
        <span
          className={`h-6 w-6 shrink-0 rounded-lg border ${
            isDark ? 'border-white/[0.14]' : 'border-slate-300'
          }`}
          style={{ backgroundColor: currentHex }}
        />
        <input
          type="text"
          value={hexDraft}
          onChange={(e) => {
            const raw = e.target.value.toUpperCase();
            setHexDraft(raw);
            const cleaned = raw.startsWith('#') ? raw : `#${raw}`;
            if (/^#[0-9A-F]{6}$/.test(cleaned)) {
              setHsv(hexToHsv(cleaned));
              onChange(cleaned);
            }
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              const cleaned = hexDraft.startsWith('#') ? hexDraft : `#${hexDraft}`;
              if (/^#[0-9A-F]{6}$/.test(cleaned)) {
                setHsv(hexToHsv(cleaned));
                onChange(cleaned);
                onClose();
              } else {
                setHexDraft(currentHex);
              }
            } else if (e.key === 'Escape') {
              setHexDraft(currentHex);
              onClose();
            }
          }}
          onBlur={() => {
            const cleaned = hexDraft.startsWith('#') ? hexDraft : `#${hexDraft}`;
            if (!/^#[0-9A-F]{6}$/.test(cleaned)) {
              setHexDraft(currentHex);
            }
          }}
          spellCheck={false}
          maxLength={7}
          className={`h-6 min-w-0 flex-1 rounded-lg border px-2 font-mono text-[11px] font-medium tracking-wider outline-none transition ${
            !/^#?[0-9A-F]{6}$/.test(hexDraft)
              ? 'border-amber-500/70 bg-amber-500/10 text-amber-300'
              : isDark
                ? 'border-white/[0.1] bg-[#0B0F17] text-slate-100 focus:border-sky-400/60'
                : 'border-slate-200 bg-slate-50 text-slate-900 focus:border-indigo-400'
          }`}
          aria-label={tr('自定义 Hex 颜色值', 'Custom Hex color value')}
        />
      </div>

      {/* 8 颗扩展快捷色点 */}
      <div
        className={`mt-2.5 flex items-center justify-between border-t pt-2.5 ${
          isDark ? 'border-white/[0.07]' : 'border-slate-200/80'
        }`}
      >
        {EXTENDED_SWATCHES.map((hex) => {
          const active = currentHex === hex.toUpperCase();
          return (
            <button
              key={hex}
              type="button"
              onClick={() => {
                setHsv(hexToHsv(hex));
                setHexDraft(hex.toUpperCase());
                onChange(hex);
              }}
              title={hex}
              className={`h-4 w-4 rounded-full border transition hover:scale-110 ${
                active
                  ? isDark
                    ? 'scale-110 border-white ring-1 ring-white/70'
                    : 'scale-110 border-slate-800 ring-1 ring-slate-700/60'
                  : isDark
                    ? 'border-white/[0.15]'
                    : 'border-slate-300/80'
              }`}
              style={{ backgroundColor: hex }}
            />
          );
        })}
      </div>
    </div>
  );
}
