export type Theme = 'dark' | 'light';

export const DEFAULT_THEME: Theme = 'light';

const STORAGE_KEY = 'liverguard.theme.v1';

export function isTheme(value: unknown): value is Theme {
  return value === 'dark' || value === 'light';
}

export function loadTheme(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): Theme {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    return isTheme(raw) ? raw : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function saveTheme(theme: Theme, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()) {
  try {
    storage?.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage can be full or blocked; falling back to default on restart is harmless.
  }
}

export function applyTheme(theme: Theme) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
