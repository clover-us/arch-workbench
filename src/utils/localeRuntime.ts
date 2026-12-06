import { loadAppPreferences, type AppLocale } from './appPreferences';

let activeLocale: AppLocale | null = null;

export function setActiveLocale(locale: AppLocale): void {
  activeLocale = locale;
}

export function getActiveLocale(): AppLocale {
  if (activeLocale !== null) return activeLocale;
  try {
    return loadAppPreferences().locale;
  } catch {
    return 'zh';
  }
}

export function trNow(zh: string, en: string): string {
  return getActiveLocale() === 'en' ? en : zh;
}

export function trLocale(locale: AppLocale, zh: string, en: string): string {
  return locale === 'en' ? en : zh;
}
