import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

// Minimal i18n for the main process (native dialogs), reusing the renderer's locale files.

let translations: Record<string, string> = {};

function resolveLocale(preferred?: string): string {
  const locale = (preferred || app.getLocale()).trim();
  if (locale === 'de_CH' || locale === 'de-CH') return 'de_CH';
  if (locale.startsWith('es')) return 'es';
  if (locale.startsWith('de')) return 'de';
  return 'en';
}

function localesDir(): string {
  // Packaged: Vite copies public/ into the renderer build inside app.asar. Dev: read public/ directly.
  return app.isPackaged
    ? path.join(app.getAppPath(), '.vite', 'renderer', MAIN_WINDOW_VITE_NAME, 'locales')
    : path.join(app.getAppPath(), 'public', 'locales');
}

function readLocale(locale: string): Record<string, string> | null {
  const filePath = path.join(localesDir(), locale, 'translation.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function loadTranslations(locale?: string): void {
  try {
    translations = readLocale(resolveLocale(locale)) ?? readLocale('en') ?? {};
  } catch (err) {
    console.error('Failed to load translations:', err);
  }
}

/**
 * Returns the translated value for the given key, or the key itself if missing.
 * @param vars - values substituted for `{{name}}` placeholders
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  let text = translations[key] || key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
    }
  }
  return text;
}
