import type { CrossingStyle } from '../core/schema/types';
import { parseBooleanFlag } from './ime';

export type ThemePreference = 'system' | 'dark' | 'light';
export type StartupRoutePref = 'home' | 'last_workspace';
export type ZoomSensitivity = 'fine' | 'standard' | 'fast';
export type PersistDebounceMs = 150 | 300 | 800;

export interface AppPreferences {
  themePreference: ThemePreference;
  styleMode: 'engineering' | 'sketch';
  crossingStyle: CrossingStyle;
  showGrid: boolean;
  zoomSensitivity: ZoomSensitivity;
  persistDebounceMs: PersistDebounceMs;
  startupRoute: StartupRoutePref;
  defaultStorageMode: 'local' | 'sandbox';
  mcpDefaultReadOnly: boolean;
  autoUpdate: boolean;
}

const PREFS_STORAGE_KEY = 'arch_workbench_prefs_v1';

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  themePreference: 'dark',
  styleMode: 'engineering',
  crossingStyle: 'arc',
  showGrid: true,
  zoomSensitivity: 'standard',
  persistDebounceMs: 300,
  startupRoute: 'home',
  defaultStorageMode: 'local',
  mcpDefaultReadOnly: false,
  autoUpdate: true,
};

export function resolveEffectiveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

export function getZoomFactorForSensitivity(sensitivity: ZoomSensitivity): number {
  switch (sensitivity) {
    case 'fine':
      return 1.05;
    case 'fast':
      return 1.18;
    case 'standard':
      return 1.1;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function loadAppPreferences(): AppPreferences {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_APP_PREFERENCES };
  }
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw === null || raw.trim() === '') {
      return { ...DEFAULT_APP_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return { ...DEFAULT_APP_PREFERENCES };
    }

    const rawThemePref = parsed['themePreference'] ?? parsed['theme'];
    const themePreference: ThemePreference =
      rawThemePref === 'system' || rawThemePref === 'light' || rawThemePref === 'dark'
        ? rawThemePref
        : 'dark';

    const rawZoom = parsed['zoomSensitivity'];
    const zoomSensitivity: ZoomSensitivity =
      rawZoom === 'fine' || rawZoom === 'fast' || rawZoom === 'standard'
        ? rawZoom
        : 'standard';

    const rawDebounce = parsed['persistDebounceMs'];
    const persistDebounceMs: PersistDebounceMs =
      rawDebounce === 150 || rawDebounce === 300 || rawDebounce === 800
        ? rawDebounce
        : 300;

    return {
      themePreference,
      styleMode: parsed['styleMode'] === 'sketch' ? 'sketch' : 'engineering',
      crossingStyle: parsed['crossingStyle'] === 'gap' ? 'gap' : 'arc',
      showGrid: parseBooleanFlag(parsed['showGrid'], true),
      zoomSensitivity,
      persistDebounceMs,
      startupRoute:
        parsed['startupRoute'] === 'last_workspace' ? 'last_workspace' : 'home',
      defaultStorageMode:
        parsed['defaultStorageMode'] === 'sandbox' ? 'sandbox' : 'local',
      mcpDefaultReadOnly: parsed['mcpDefaultReadOnly'] === true,
      autoUpdate: parseBooleanFlag(parsed['autoUpdate'], true),
    };
  } catch {
    return { ...DEFAULT_APP_PREFERENCES };
  }
}

export function saveAppPreferences(prefs: AppPreferences): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}
