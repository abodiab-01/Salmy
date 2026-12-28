import { useEffect, useState } from 'react';
import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
  ThemeMode,
  getThemeMode,
  setThemeMode,
  subscribeThemeChange,
} from '../lib/theme';
import { useLanguage } from '../lib/i18n';

interface AppearanceSectionProps {
  onNotify?: (message: string) => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  labelEn: string;
  icon: typeof Sun;
}> = [
  { id: 'light', label: 'فاتح', labelEn: 'Light', icon: Sun },
  { id: 'dark', label: 'داكن', labelEn: 'Dark', icon: Moon },
  { id: 'system', label: 'النظام', labelEn: 'System', icon: Monitor },
];

function ThemePreviewSwatch({ mode }: { mode: ThemeMode }) {
  if (mode === 'dark') {
    return (
      <div
        data-theme-preview="true"
        className="flex h-11 w-full flex-col justify-between overflow-hidden rounded-lg border border-white/10 bg-[#0A0E17] p-1.5"
        aria-hidden="true"
      >
        <div className="flex items-center justify-between rounded bg-[#151C2B] px-1.5 py-0.5">
          <span className="h-1 w-4 rounded-full bg-white/30" />
          <span className="h-1.5 w-1.5 rounded-full bg-[#3B82FF]" />
        </div>
        <div className="flex flex-col gap-1">
          <span className="h-1.5 w-3/5 self-start rounded-full bg-[#1D63ED]" />
          <span className="h-1.5 w-2/5 self-end rounded-full bg-[#1E293B]" />
        </div>
      </div>
    );
  }

  if (mode === 'system') {
    return (
      <div
        data-theme-preview="true"
        className="grid h-11 w-full grid-cols-2 overflow-hidden rounded-lg border border-[#DCE0E7]"
        aria-hidden="true"
      >
        <div className="flex flex-col justify-between bg-[#F4F6FA] p-1.5">
          <span className="h-1 w-3.5 rounded-full bg-[#CBD5E1]" />
          <span className="h-1.5 w-full rounded-full bg-[#1D63ED]" />
        </div>
        <div className="flex flex-col justify-between bg-[#0A0E17] p-1.5">
          <span className="h-1 w-3.5 rounded-full bg-white/30" />
          <span className="h-1.5 w-full rounded-full bg-[#1E293B]" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-theme-preview="true"
      className="flex h-11 w-full flex-col justify-between overflow-hidden rounded-lg border border-[#DCE0E7] bg-[#F4F6FA] p-1.5"
      aria-hidden="true"
    >
      <div className="flex items-center justify-between rounded bg-white px-1.5 py-0.5">
        <span className="h-1 w-4 rounded-full bg-[#CBD5E1]" />
        <span className="h-1.5 w-1.5 rounded-full bg-[#1D63ED]" />
      </div>
      <div className="flex flex-col gap-1">
        <span className="h-1.5 w-3/5 self-start rounded-full bg-[#1D63ED]" />
        <span className="h-1.5 w-2/5 self-end rounded-full bg-white" />
      </div>
    </div>
  );
}

export function AppearanceSection({ onNotify }: AppearanceSectionProps) {
  const { isEn, tx } = useLanguage();
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode());

  useEffect(() => {
    return subscribeThemeChange((nextMode) => {
      setMode(nextMode);
    });
  }, []);

  const handleSelect = (nextMode: ThemeMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setThemeMode(nextMode);
    const opt = THEME_OPTIONS.find((item) => item.id === nextMode);
    const label = opt ? (isEn ? opt.labelEn : opt.label) : nextMode;
    onNotify?.(tx(`تم تفعيل المظهر: ${label}`, `Theme switched to ${label}`));
  };

  return (
    <section
      aria-labelledby="appearance-settings-heading"
      className="px-4 py-4 sm:px-5"
    >
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]">
          <Palette className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3
            id="appearance-settings-heading"
            className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]"
          >
            {tx('المظهر', 'Appearance')}
          </h3>
          <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
            {tx(
              'اختر النمط البصري المريح لعينيك',
              'Choose the visual theme that suits you best'
            )}
          </p>
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label={tx('اختيار المظهر', 'Choose theme')}
        className="mt-3.5 grid grid-cols-3 gap-2.5"
      >
        {THEME_OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const selected = mode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => handleSelect(opt.id)}
              className={`flex flex-col gap-2 rounded-xl border p-2 text-start transition-colors ${
                selected
                  ? 'border-[#1D63ED] bg-[#EEF4FF]/70 dark:border-[#3B82FF] dark:bg-[#1D63ED]/15'
                  : 'border-[#E2E8F0] bg-[#FAFBFD] hover:border-[#CBD5E1] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/[0.18]'
              }`}
            >
              <ThemePreviewSwatch mode={opt.id} />

              <div className="flex items-center justify-between gap-1.5 px-0.5">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      selected ? 'text-[#1D63ED] dark:text-[#60A5FA]' : 'text-[#64748B] dark:text-[#94A3B8]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{isEn ? opt.labelEn : opt.label}</span>
                </span>
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    selected
                      ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                      : 'border-[#CBD5E1] bg-white text-transparent dark:border-white/20 dark:bg-transparent'
                  }`}
                  aria-hidden="true"
                >
                  <Check className="h-2.5 w-2.5" />
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
