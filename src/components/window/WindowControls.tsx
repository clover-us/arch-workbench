import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Minus, X } from 'lucide-react';
import { useWorkspaceStore, type ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [data-no-drag="true"]';

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(INTERACTIVE_SELECTOR) !== null;
}

/**
 * 在自定义无边框标题区按下左键时启动原生窗口拖拽（自动放行按钮/输入框，并避开双击最大化）
 */
export function handleNativeWindowDragMouseDown(e: ReactMouseEvent<HTMLElement>): void {
  if (!isTauriDesktopRuntime()) return;
  if (e.button !== 0 || e.detail >= 2) return;
  if (isInteractiveTarget(e.target)) return;
  void new TauriNativeFsTransport().startWindowDragging().catch(() => undefined);
}

/**
 * 在自定义无边框标题区双击空白处时切换窗口最大化 / 还原
 */
export function handleNativeWindowDragDoubleClick(e: ReactMouseEvent<HTMLElement>): void {
  if (!isTauriDesktopRuntime()) return;
  if (isInteractiveTarget(e.target)) return;
  void new TauriNativeFsTransport().toggleWindowMaximize().catch(() => undefined);
}

interface WindowControlsProps {
  theme: ThemeMode;
  variant?: 'header' | 'capsule';
  withDivider?: boolean;
}

/**
 * 桌面端无边框沉浸窗口控制按钮（最小化 / 最大化还原 / 关闭）。
 * 在 Web 浏览器模式下自动返回 null，零占位、零干扰。
 */
export function WindowControls({
  theme,
  variant = 'header',
  withDivider = true,
}: WindowControlsProps) {
  const isDesktop = isTauriDesktopRuntime();
  const [maximized, setMaximized] = useState(false);
  const { tr } = useI18n();

  useEffect(() => {
    if (!isDesktop) return;
    const transport = new TauriNativeFsTransport();
    let cancelled = false;
    void transport
      .isWindowMaximized()
      .then((val) => {
        if (!cancelled) setMaximized(val);
      })
      .catch(() => undefined);

    const unsubscribe = transport.subscribeWindowMaximized((val) => {
      setMaximized(val);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isDesktop]);

  if (!isDesktop) return null;

  const isDark = theme === 'dark';
  const btnShape =
    variant === 'capsule'
      ? 'h-7 w-7 rounded-full'
      : 'h-6 w-7 rounded-md';
  const idleClass = isDark
    ? 'text-slate-400 hover:bg-white/[0.09] hover:text-slate-100'
    : 'text-slate-500 hover:bg-slate-200/80 hover:text-slate-900';
  const dividerClass = isDark ? 'bg-white/[0.12]' : 'bg-slate-300';

  const handleMinimize = (): void => {
    void new TauriNativeFsTransport().minimizeWindow().catch(() => undefined);
  };

  const handleToggleMaximize = (): void => {
    void new TauriNativeFsTransport()
      .toggleWindowMaximize()
      .then((val) => setMaximized(val))
      .catch(() => undefined);
  };

  const handleClose = (): void => {
    void (async () => {
      try {
        await useWorkspaceStore.getState().flushPersistNow();
      } catch {
        // 落盘异常不阻断用户关闭窗口
      }
      await new TauriNativeFsTransport().closeWindow().catch(() => undefined);
    })();
  };

  return (
    <div
      data-testid="desktop-window-controls"
      data-no-drag="true"
      className="flex shrink-0 items-center gap-0.5"
    >
      {withDivider && <span className={`mx-1 h-3.5 w-px shrink-0 ${dividerClass}`} />}

      <button
        type="button"
        onClick={handleMinimize}
        className={`inline-flex items-center justify-center transition ${btnShape} ${idleClass}`}
        title={tr('最小化', 'Minimize')}
        aria-label={tr('最小化窗口', 'Minimize window')}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={handleToggleMaximize}
        className={`inline-flex items-center justify-center transition ${btnShape} ${idleClass}`}
        title={maximized ? tr('向下还原', 'Restore') : tr('最大化', 'Maximize')}
        aria-label={maximized ? tr('还原窗口', 'Restore window') : tr('最大化窗口', 'Maximize window')}
      >
        {maximized ? (
          <svg
            viewBox="0 0 12 12"
            fill="none"
            className="h-3 w-3"
            aria-hidden="true"
          >
            <path
              d="M3.5 3.5V2.25C3.5 1.84 3.84 1.5 4.25 1.5H9.75C10.16 1.5 10.5 1.84 10.5 2.25V7.75C10.5 8.16 10.16 8.5 9.75 8.5H8.5"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <rect
              x="1.5"
              y="3.5"
              width="7"
              height="7"
              rx="1"
              stroke="currentColor"
              strokeWidth="1.2"
            />
          </svg>
        ) : (
          <svg
            viewBox="0 0 12 12"
            fill="none"
            className="h-3 w-3"
            aria-hidden="true"
          >
            <rect
              x="2"
              y="2"
              width="8"
              height="8"
              rx="1.2"
              stroke="currentColor"
              strokeWidth="1.2"
            />
          </svg>
        )}
      </button>

      <button
        type="button"
        onClick={handleClose}
        className={`inline-flex items-center justify-center transition ${btnShape} ${
          isDark
            ? 'text-slate-400 hover:bg-rose-500/85 hover:text-white'
            : 'text-slate-500 hover:bg-rose-500 hover:text-white'
        }`}
        title={tr('关闭', 'Close')}
        aria-label={tr('关闭窗口', 'Close window')}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
