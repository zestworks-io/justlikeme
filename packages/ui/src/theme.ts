/**
 * The app's theme. The config (ui.theme) is the source of truth, so the desktop app and `jlm ui` agree; a copy in
 * localStorage lets the first paint use it before the config has loaded. "system" follows the OS setting.
 */
export type Theme = 'system' | 'light' | 'dark';
export const THEMES: Theme[] = ['system', 'light', 'dark'];

const KEY = 'jlm.theme';
const isTheme = (t: unknown): t is Theme => typeof t === 'string' && (THEMES as string[]).includes(t);

/** Sets the theme on <html> (styles.css reads data-theme) and remembers it for the next launch. */
export function applyTheme(t: unknown): void {
  const theme: Theme = isTheme(t) ? t : 'system';
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* storage blocked: the config still has it */
  }
}

/** The theme used last time, for the first paint. */
export function cachedTheme(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return isTheme(t) ? t : 'system';
  } catch {
    return 'system';
  }
}
