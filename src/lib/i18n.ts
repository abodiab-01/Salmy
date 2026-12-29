import { useCallback, useEffect, useState } from 'react';

export type Language = 'ar' | 'en';

const LANG_STORAGE_KEY = 'salmy_lang_v1';

const listeners = new Set<(lang: Language) => void>();

export function getLanguage(): Language {
  if (typeof window === 'undefined') return 'ar';
  try {
    const raw = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === 'en' || raw === 'ar') {
      return raw;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'ar';
}

function applyLanguageToDom(lang: Language): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isEn = lang === 'en';
  root.lang = lang;
  root.dir = isEn ? 'ltr' : 'rtl';
  root.dataset.lang = lang;

  document.title = isEn
    ? 'Salmy — Your messages, fast and simple'
    : 'Salmy — رسائلك، بسرعة وببساطة';

  const desc = isEn
    ? 'A modern, fast, and simple messaging app bringing your private and group chats together with complete privacy.'
    : 'تطبيق مراسلة عصري، بسيط وسريع يجمع محادثاتك الخاصة والجماعية في مكان واحد بخصوصية كاملة.';

  const metaDesc = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (metaDesc) metaDesc.content = desc;
  const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]');
  if (ogTitle) ogTitle.content = document.title;
  const ogDesc = document.querySelector<HTMLMetaElement>('meta[property="og:description"]');
  if (ogDesc) ogDesc.content = desc;
}

export function setLanguage(lang: Language): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage access errors
    }
  }
  applyLanguageToDom(lang);
  listeners.forEach((cb) => cb(lang));
}

export function initLanguage(): void {
  if (typeof window === 'undefined') return;
  applyLanguageToDom(getLanguage());
}

export function subscribeLanguageChange(listener: (lang: Language) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function tx(ar: string, en: string, lang: Language = getLanguage()): string {
  return lang === 'en' ? en : ar;
}

export function useLanguage() {
  const [lang, setLangState] = useState<Language>(() => getLanguage());

  useEffect(() => {
    return subscribeLanguageChange((next) => {
      setLangState(next);
    });
  }, []);

  const isEn = lang === 'en';
  const dir: 'ltr' | 'rtl' = isEn ? 'ltr' : 'rtl';
  const locale = isEn ? 'en-US' : 'ar-EG';

  const translate = useCallback(
    (ar: string, en: string): string => (isEn ? en : ar),
    [isEn]
  );

  return {
    lang,
    isEn,
    dir,
    locale,
    setLanguage,
    tx: translate,
  };
}
