import { useState } from 'react';
import {
  Check,
  ChevronDown,
  Eye,
  Globe,
  PhoneOff,
  Users,
} from 'lucide-react';
import {
  ApiError,
  ApiUser,
  CallPrivacySetting,
  updateAccountSettings,
} from '../lib/api';

interface PrivacySectionProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
  onNotify?: (message: string) => void;
}

const CALL_PRIVACY_OPTIONS: ReadonlyArray<{
  value: CallPrivacySetting;
  label: string;
  description: string;
  icon: typeof PhoneOff;
}> = [
  {
    value: 'nobody',
    label: 'لا أحد',
    description: 'منع جميع المكالمات الصوتية والمرئية الواردة.',
    icon: PhoneOff,
  },
  {
    value: 'contacts',
    label: 'جهات اتصالي فقط',
    description: 'السماح بالمكالمات من الأرقام المحفوظة لديك فقط.',
    icon: Users,
  },
  {
    value: 'everyone',
    label: 'الجميع',
    description: 'السماح لأي مستخدم في Salmy بالاتصال بك.',
    icon: Globe,
  },
];

export function PrivacySection({
  token,
  user,
  onUserUpdated,
  onNotify,
}: PrivacySectionProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');

  const currentValue: CallPrivacySetting =
    user.whoCanCall === 'nobody' || user.whoCanCall === 'everyone'
      ? user.whoCanCall
      : 'contacts';

  const currentOption =
    CALL_PRIVACY_OPTIONS.find((opt) => opt.value === currentValue) ??
    CALL_PRIVACY_OPTIONS[1];

  const handleSelect = async (next: CallPrivacySetting) => {
    if (saving || next === currentValue) return;
    setError('');
    setSavedMessage('');
    setSaving(true);
    try {
      const updated = await updateAccountSettings(token, { whoCanCall: next });
      onUserUpdated(updated);
      setSavedMessage('تم حفظ إعدادات الخصوصية.');
      onNotify?.('تم تحديث خصوصية المكالمات');
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'تعذر حفظ إعدادات الخصوصية حالياً.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="privacy-settings-heading">
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-expanded={menuOpen}
        aria-controls="privacy-settings-panel"
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-[#DCE0E7] bg-white px-3 py-2.5 text-right transition-colors hover:border-[#080B12]/40 hover:bg-[#FAFBFD]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#080B12] text-white">
            <Eye className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="privacy-settings-heading" className="text-[13px] font-bold text-[#080B12]">
              إعدادات الخصوصية
            </h2>
            <p className="mt-0.5 truncate text-[11.5px] text-[#525D6A]">
              من يمكنه الاتصال بك: {currentOption.label}
            </p>
          </div>
        </div>

        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#525D6A] transition-transform duration-150 ${
            menuOpen ? 'rotate-180 text-[#1D63ED]' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {menuOpen && (
        <div
          id="privacy-settings-panel"
          className="mt-2 rounded-lg border border-[#DCE0E7] bg-white p-3"
        >
          <div>
            <h3 className="text-[13px] font-semibold text-[#080B12]">
              من يمكنه الاتصال بك
            </h3>
            <p className="mt-0.5 text-[11.5px] text-[#687382]">
              اختر من يُسمح له بإجراء مكالمات صوتية أو مرئية إليك.
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label="من يمكنه الاتصال بك"
            className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3"
          >
            {CALL_PRIVACY_OPTIONS.map((option) => {
              const Icon = option.icon;
              const selected = currentValue === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={saving}
                  onClick={() => void handleSelect(option.value)}
                  className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-right transition-colors disabled:opacity-65 ${
                    selected
                      ? 'border-[#1D63ED] bg-[#EEF4FF] text-[#080B12]'
                      : 'border-[#DCE0E7] bg-white text-[#080B12] hover:border-[#9AA6B8] hover:bg-[#FAFBFD]'
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <Icon
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                        selected ? 'text-[#1D63ED]' : 'text-[#525D6A]'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold leading-snug">{option.label}</p>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#687382]">
                        {option.description}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      selected
                        ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                        : 'border-[#CBD2DC] bg-white'
                    }`}
                    aria-hidden="true"
                  >
                    {selected && <Check className="h-2.5 w-2.5" />}
                  </span>
                </button>
              );
            })}
          </div>

          {error && (
            <p className="mt-3 text-[12.5px] font-medium text-[#C0362C]" role="alert">
              {error}
            </p>
          )}
          {!error && savedMessage && (
            <p className="mt-3 text-[12.5px] font-medium text-[#1D63ED]" role="status">
              {savedMessage}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
