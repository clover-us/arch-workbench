import type { CrossingStyle, ViewStylePreset } from '../core/schema/types';
import { parseBooleanFlag } from './ime';

export type ThemePreference = 'system' | 'dark' | 'light';
export type AppLocale = 'zh' | 'en';
export type StartupRoutePref = 'home' | 'last_workspace';
export type ZoomSensitivity = 'fine' | 'standard' | 'fast';
export type PersistDebounceMs = 150 | 300 | 800;
export type AiBriefDepth = 1 | 2 | 3 | 4 | 5;
export type AiBriefDirection = 'both' | 'upstream' | 'downstream';
export type AiReloadNotifyMode = 'toast' | 'statusbar' | 'silent';

export interface AppPreferences {
  locale: AppLocale;
  themePreference: ThemePreference;
  styleMode: ViewStylePreset;
  crossingStyle: CrossingStyle;
  showGrid: boolean;
  zoomSensitivity: ZoomSensitivity;
  persistDebounceMs: PersistDebounceMs;
  startupRoute: StartupRoutePref;
  defaultStorageMode: 'local' | 'sandbox';
  /** 桌面端默认工作空间根目录（留空时自动使用系统推荐路径 ~/Documents/ArchWorkbench） */
  defaultWorkspaceRoot: string;
  mcpDefaultReadOnly: boolean;
  autoUpdate: boolean;
  aiBriefMaxDepth: AiBriefDepth;
  aiBriefDirection: AiBriefDirection;
  aiBriefIncludeRules: boolean;
  aiBriefIncludeAdrs: boolean;
  aiExternalReloadNotify: AiReloadNotifyMode;
  aiMaskSensitiveFields: boolean;
}

const PREFS_STORAGE_KEY = 'arch_workbench_prefs_v1';

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  locale: 'zh',
  themePreference: 'dark',
  styleMode: 'engineering',
  crossingStyle: 'arc',
  showGrid: true,
  zoomSensitivity: 'standard',
  persistDebounceMs: 300,
  startupRoute: 'home',
  defaultStorageMode: 'local',
  defaultWorkspaceRoot: '',
  mcpDefaultReadOnly: false,
  autoUpdate: true,
  aiBriefMaxDepth: 2,
  aiBriefDirection: 'both',
  aiBriefIncludeRules: true,
  aiBriefIncludeAdrs: true,
  aiExternalReloadNotify: 'toast',
  aiMaskSensitiveFields: true,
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

    const rawDepth = parsed['aiBriefMaxDepth'];
    const aiBriefMaxDepth: AiBriefDepth =
      rawDepth === 1 || rawDepth === 2 || rawDepth === 3 || rawDepth === 4 || rawDepth === 5
        ? rawDepth
        : 2;

    const rawDir = parsed['aiBriefDirection'];
    const aiBriefDirection: AiBriefDirection =
      rawDir === 'upstream' || rawDir === 'downstream' || rawDir === 'both'
        ? rawDir
        : 'both';

    const rawNotify = parsed['aiExternalReloadNotify'];
    const aiExternalReloadNotify: AiReloadNotifyMode =
      rawNotify === 'statusbar' || rawNotify === 'silent' || rawNotify === 'toast'
        ? rawNotify
        : 'toast';

    return {
      locale: parsed['locale'] === 'en' ? 'en' : 'zh',
      themePreference,
      styleMode:
        parsed['styleMode'] === 'sketch'
          ? 'sketch'
          : parsed['styleMode'] === 'editorial'
            ? 'editorial'
            : 'engineering',
      crossingStyle: parsed['crossingStyle'] === 'gap' ? 'gap' : 'arc',
      showGrid: parseBooleanFlag(parsed['showGrid'], true),
      zoomSensitivity,
      persistDebounceMs,
      startupRoute:
        parsed['startupRoute'] === 'last_workspace' ? 'last_workspace' : 'home',
      defaultStorageMode:
        parsed['defaultStorageMode'] === 'sandbox' ? 'sandbox' : 'local',
      defaultWorkspaceRoot:
        typeof parsed['defaultWorkspaceRoot'] === 'string'
          ? parsed['defaultWorkspaceRoot'].trim()
          : '',
      mcpDefaultReadOnly: parsed['mcpDefaultReadOnly'] === true,
      autoUpdate: parseBooleanFlag(parsed['autoUpdate'], true),
      aiBriefMaxDepth,
      aiBriefDirection,
      aiBriefIncludeRules: parseBooleanFlag(parsed['aiBriefIncludeRules'], true),
      aiBriefIncludeAdrs: parseBooleanFlag(parsed['aiBriefIncludeAdrs'], true),
      aiExternalReloadNotify,
      aiMaskSensitiveFields: parseBooleanFlag(parsed['aiMaskSensitiveFields'], true),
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
