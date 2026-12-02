import { useEffect, useState } from 'react';
import { api } from './api.js';

export type ThemeMode = 'system' | 'light' | 'dark';

const media = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

export function getTheme(): ThemeMode {
  const t = localStorage.getItem('theme');
  return t === 'light' || t === 'dark' ? t : 'system';
}

export function isDark(): boolean {
  const t = getTheme();
  return t === 'dark' || (t === 'system' && media.matches);
}

/** Apply a theme to the page and to native widgets (scrollbars, selects, dialogs) via nativeTheme. */
export function setTheme(t: ThemeMode): void {
  localStorage.setItem('theme', t);
  if (t === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = t;
  void api.setNativeTheme(t).catch(() => undefined);
  listeners.forEach((l) => l());
}

/** Whether the app is dark now; follows theme switches and the system setting. */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(isDark());
  useEffect(() => onThemeChange(() => setDark(isDark())), []);
  return dark;
}

export function onThemeChange(cb: () => void): () => void {
  listeners.add(cb);
  media.addEventListener('change', cb);
  return () => {
    listeners.delete(cb);
    media.removeEventListener('change', cb);
  };
}
