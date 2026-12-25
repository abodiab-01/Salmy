import { useEffect, useState } from 'react';
import { Check, ChevronDown, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
  ThemeMode,
  getThemeMode,
  setThemeMode,
  subscribeThemeChange,
} from '../lib/theme';

interface AppearanceSectionProps {
  onNotify?: (message: string) => void;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  description: string;
  icon: typeof Sun;
}> = [
  {
    id: 'light',
    label: 'الوضع الفاتح',
    description: 'مظهر نقي وواضح للإضاءة النهارية',
    icon: Sun,
  },
  {
    id: 'dark',
    label: 'الوضع الداكن',
    description: 'مريح للعين في الإضاءة المنخفضة',
    icon: Moon,
  },
  {
    id: 'system',
    label: 'حسب النظام',
    description: 'يتطابق تلقائياً مع إعداد جهازك',
    icon: Monitor,
  },
];

function ThemePreviewSwatch({ mode }: { mode: ThemeMode }) {
  if (mode === 'dark') {
    return (
      <div
        data-theme-preview="true"
        className="flex h-12 w-full flex-col justify-between overflow-hidden rounded-lg border border-white/10 bg-[#0A0E17] p-1.5"
        aria-hidden="true"
      >
        <div className="flex items-center justify-between rounded bg-[#0F141F] px-1.5 py-0.5">
          <span className="h-1 w-5 rounded-full bg-white/30" />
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
        className="grid h-12 w-full grid-cols-2 overflow-hidden rounded-lg border border-[#DCE0E7]"
        aria-hidden="true"
      >
        <div className="flex flex-col justify-between bg-[#F4F6FA] p-1.5">
          <span className="h-1 w-4 rounded-full bg-[#CBD5E1]" />
          <span className="h-1.5 w-full rounded-full bg-[#1D63ED]" />
        </div>
        <div className="flex flex-col justify-between bg-[#0A0E17] p-1.5">
          <span className="h-1 w-4 rounded-full bg-white/30" />
          <span className="h-1.5 w-full rounded-full bg-[#1E293B]" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-theme-preview="true"
      className="flex h-12 w-full flex-col justify-between overflow-hidden rounded-lg border border-[#DCE0E7] bg-[#F4F6FA] p-1.5"
      aria-hidden="true"
    >
      <div className="flex items-center justify-between rounded bg-white px-1.5 py-0.5">
        <span className="h-1 w-5 rounded-full bg-[#CBD5E1]" />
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode());

  useEffect(() => {
    return subscribeThemeChange((nextMode) => {
      setMode(nextMode);
    });
  }, []);

  const activeOption = THEME_OPTIONS.find((opt) => opt.id === mode) ?? THEME_OPTIONS[0];

  const handleSelect = (nextMode: ThemeMode) => {
    setMode(nextMode);
    setThemeMode(nextMode);
    const label = THEME_OPTIONS.find((opt) => opt.id === nextMode)?.label ?? nextMode;
    onNotify?.(`تم تفعيل ${label}`);
  };

  return (
    <section aria-labelledby="appearance-settings-heading">
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-expanded={menuOpen}
        aria-controls="appearance-settings-panel"
        className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#DCE0E7] bg-white px-4 py-3.5 text-right transition-colors hover:border-[#080B12]/40 hover:bg-[#FAFBFD]"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#080B12] text-white">
            <Palette className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="appearance-settings-heading" className="text-[15.5px] font-bold text-[#080B12]">
              تخصيص المظهر
            </h2>
            <p className="mt-0.5 truncate text-[12.5px] text-[#525D6A]">
              المظهر الحالي: {activeOption.label}
            </p>
          </div>
        </div>

        <ChevronDown
          className={`h-5 w-5 shrink-0 text-[#525D6A] transition-transform duration-150 ${
            menuOpen ? 'rotate-180 text-[#1D63ED]' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {menuOpen && (
        <div
          id="appearance-settings-panel"
          className="mt-3 rounded-xl border border-[#DCE0E7] bg-white p-3.5"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelect(opt.id)}
                  aria-pressed={selected}
                  className={`flex flex-col gap-2.5 rounded-xl border p-3 text-right transition-all ${
                    selected
                      ? 'border-[#1D63ED] bg-[#EEF4FF] ring-1 ring-[#1D63ED]/25'
                      : 'border-[#DCE0E7] bg-white hover:border-[#9AA6B8] hover:bg-[#FAFBFD]'
                  }`}
                >
                  <ThemePreviewSwatch mode={opt.id} />

                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[#080B12]">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
                        <span>{opt.label}</span>
                      </p>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-[#687382]">
                        {opt.description}
                      </p>
                    </div>
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        selected
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#CBD2DC] bg-white text-transparent'
                      }`}
                      aria-hidden="true"
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
