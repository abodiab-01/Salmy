export type ThemeMode = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'numio_theme_v1';

const listeners = new Set<(mode: ThemeMode, isDark: boolean) => void>();
let mediaQuery: MediaQueryList | null = null;
let initialized = false;

export function getThemeMode(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light' || raw === 'system') {
      return raw;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyThemeToDom(isDark: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.style.colorScheme = isDark ? 'dark' : 'light';

  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = isDark ? '#0F141F' : '#FFFFFF';
}

function notify(mode: ThemeMode, isDark: boolean): void {
  listeners.forEach((cb) => cb(mode, isDark));
}

export function setThemeMode(mode: ThemeMode): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage access errors
    }
  }
  const isDark = resolveIsDark(mode);
  applyThemeToDom(isDark);
  notify(mode, isDark);
}

export function initTheme(): void {
  if (typeof window === 'undefined') return;
  const mode = getThemeMode();
  applyThemeToDom(resolveIsDark(mode));

  if (!initialized && typeof window.matchMedia === 'function') {
    initialized = true;
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = () => {
      const current = getThemeMode();
      if (current === 'system') {
        const isDark = resolveIsDark('system');
        applyThemeToDom(isDark);
        notify('system', isDark);
      }
    };
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemChange);
    }
  }
}

export function subscribeThemeChange(
  listener: (mode: ThemeMode, isDark: boolean) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
