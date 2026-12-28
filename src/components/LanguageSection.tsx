import { Globe } from 'lucide-react';
import { Language, useLanguage } from '../lib/i18n';

interface LanguageSectionProps {
  onNotify?: (message: string) => void;
}

const LANGUAGE_OPTIONS: ReadonlyArray<{
  id: Language;
  label: string;
  dir: 'rtl' | 'ltr';
}> = [
  { id: 'ar', label: 'العربية', dir: 'rtl' },
  { id: 'en', label: 'English', dir: 'ltr' },
];

export function LanguageSection({ onNotify }: LanguageSectionProps) {
  const { lang, setLanguage, tx } = useLanguage();

  const handleSelect = (nextLang: Language) => {
    if (nextLang === lang) return;
    setLanguage(nextLang);
    onNotify?.(
      nextLang === 'en'
        ? 'Language switched to English'
        : 'تم تغيير اللغة إلى العربية'
    );
  };

  return (
    <section
      aria-labelledby="language-settings-heading"
      className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]">
          <Globe className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3
            id="language-settings-heading"
            className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]"
          >
            {tx('اللغة', 'Language')}
          </h3>
          <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
            {tx(
              'لغة الواجهة واتجاه العرض في التطبيق',
              'Interface language and reading direction'
            )}
          </p>
        </div>
      </div>

      <div
        role="group"
        aria-label={tx('اختيار اللغة', 'Select language')}
        className="grid shrink-0 grid-cols-2 gap-1 rounded-xl bg-[#F1F5F9] p-1 dark:bg-white/[0.06] sm:inline-flex"
      >
        {LANGUAGE_OPTIONS.map((opt) => {
          const selected = lang === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              dir={opt.dir}
              onClick={() => handleSelect(opt.id)}
              aria-pressed={selected}
              className={`inline-flex h-8 min-w-[84px] items-center justify-center whitespace-nowrap rounded-lg px-3.5 text-[12.5px] font-medium transition-colors ${
                selected
                  ? 'bg-white text-[#0D1117] shadow-xs dark:bg-[#1E293B] dark:text-white'
                  : 'text-[#525D6A] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </section>
  );
}
