import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, loadTheme, saveTheme } from './theme';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe('theme persistence', () => {
  it('defaults to light when nothing is saved', () => {
    expect(DEFAULT_THEME).toBe('light');
    expect(loadTheme(memoryStorage())).toBe(DEFAULT_THEME);
  });

  it('round-trips light and dark themes', () => {
    const storage = memoryStorage();
    saveTheme('light', storage);
    expect(loadTheme(storage)).toBe('light');
    saveTheme('dark', storage);
    expect(loadTheme(storage)).toBe('dark');
  });

  it('falls back to default for unknown stored values', () => {
    const storage = memoryStorage({ 'liverguard.theme.v1': 'sepia' });
    expect(loadTheme(storage)).toBe(DEFAULT_THEME);
  });
});
