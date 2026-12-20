import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const KEY = 'lob-theme';

// Starts from the saved choice, else the system setting; sets data-theme on <html> for the CSS.
function initial(): Theme {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(initial);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const choose = (t: Theme) => {
    localStorage.setItem(KEY, t);
    setTheme(t);
  };
  return [theme, choose];
}
