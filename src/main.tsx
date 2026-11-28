import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Tauri 桌面端首帧绘制完毕后再显现窗口，彻底消除 WebView2 启动闪白
if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__ !== undefined) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      void window.__TAURI_INTERNALS__?.invoke('arch_show_main_window');
    });
  });
}
