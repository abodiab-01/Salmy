import { useState } from 'react';
import { Check, Eye, EyeOff, Globe, PhoneOff, UserCircle2, Users } from 'lucide-react';
import {
  ApiError,
  ApiUser,
  AvatarPrivacySetting,
  CallPrivacySetting,
  updateAccountSettings,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';

interface PrivacySectionProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
  onNotify?: (message: string) => void;
}

const CALL_PRIVACY_OPTIONS: ReadonlyArray<{
  value: CallPrivacySetting;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  icon: typeof PhoneOff;
}> = [
  {
    value: 'nobody',
    label: 'لا أحد',
    labelEn: 'Nobody',
    description: 'منع جميع المكالمات الواردة',
    descriptionEn: 'Block all incoming calls',
    icon: PhoneOff,
  },
  {
    value: 'contacts',
    label: 'جهات اتصالي',
    labelEn: 'My contacts',
    description: 'الأرقام المحفوظة لديك فقط',
    descriptionEn: 'Saved contacts only',
    icon: Users,
  },
  {
    value: 'everyone',
    label: 'الجميع',
    labelEn: 'Everyone',
    description: 'أي مستخدم في Salmy',
    descriptionEn: 'Any Salmy user',
    icon: Globe,
  },
];

const AVATAR_PRIVACY_OPTIONS: ReadonlyArray<{
  value: AvatarPrivacySetting;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  icon: typeof EyeOff;
}> = [
  {
    value: 'nobody',
    label: 'لا أحد',
    labelEn: 'Nobody',
    description: 'إخفاء صورتك عن الجميع',
    descriptionEn: 'Hide your photo from others',
    icon: EyeOff,
  },
  {
    value: 'contacts',
    label: 'جهات اتصالي',
    labelEn: 'My contacts',
    description: 'الأشخاص المحفوظون لديك فقط',
    descriptionEn: 'Only people you saved',
    icon: Users,
  },
  {
    value: 'everyone',
    label: 'الجميع',
    labelEn: 'Everyone',
    description: 'أي مستخدم في Salmy',
    descriptionEn: 'Any Salmy user',
    icon: Globe,
  },
];

export function PrivacySection({
  token,
  user,
  onUserUpdated,
  onNotify,
}: PrivacySectionProps) {
  const { isEn, tx } = useLanguage();
  const [savingCall, setSavingCall] = useState(false);
  const [callError, setCallError] = useState('');
  const [callSavedMessage, setCallSavedMessage] = useState('');

  const [savingAvatar, setSavingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const [avatarSavedMessage, setAvatarSavedMessage] = useState('');

  const currentCallValue: CallPrivacySetting =
    user.whoCanCall === 'nobody' || user.whoCanCall === 'everyone'
      ? user.whoCanCall
      : 'contacts';

  const currentAvatarValue: AvatarPrivacySetting =
    user.whoCanSeeAvatar === 'nobody' || user.whoCanSeeAvatar === 'contacts'
      ? user.whoCanSeeAvatar
      : 'everyone';

  const handleSelectCall = async (next: CallPrivacySetting) => {
    if (savingCall || next === currentCallValue) return;
    setCallError('');
    setCallSavedMessage('');
    setSavingCall(true);
    try {
      const updated = await updateAccountSettings(token, { whoCanCall: next });
      onUserUpdated(updated);
      setCallSavedMessage(tx('تم حفظ إعدادات المكالمات.', 'Call privacy saved.'));
      onNotify?.(tx('تم تحديث خصوصية المكالمات', 'Call privacy updated'));
    } catch (err) {
      setCallError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حفظ إعدادات الخصوصية حالياً.', 'Could not save privacy settings right now.')
      );
    } finally {
      setSavingCall(false);
    }
  };

  const handleSelectAvatar = async (next: AvatarPrivacySetting) => {
    if (savingAvatar || next === currentAvatarValue) return;
    setAvatarError('');
    setAvatarSavedMessage('');
    setSavingAvatar(true);
    try {
      const updated = await updateAccountSettings(token, { whoCanSeeAvatar: next });
      onUserUpdated(updated);
      setAvatarSavedMessage(tx('تم حفظ خصوصية الصورة الشخصية.', 'Profile photo privacy saved.'));
      onNotify?.(tx('تم تحديث خصوصية الصورة الشخصية', 'Profile photo privacy updated'));
    } catch (err) {
      setAvatarError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حفظ إعدادات الخصوصية حالياً.', 'Could not save privacy settings right now.')
      );
    } finally {
      setSavingAvatar(false);
    }
  };

  return (
    <div className="divide-y divide-[#EEF1F5] dark:divide-white/[0.07]">
      {/* Call privacy */}
      <section aria-labelledby="privacy-calls-heading" className="px-4 py-4 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]">
            <Eye className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3
              id="privacy-calls-heading"
              className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]"
            >
              {tx('من يمكنه الاتصال بك', 'Who can call you')}
            </h3>
            <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
              {tx(
                'التحكم في استقبال المكالمات الصوتية والمرئية',
                'Control who can place voice or video calls to you'
              )}
            </p>
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label={tx('من يمكنه الاتصال بك', 'Who can call you')}
          className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {CALL_PRIVACY_OPTIONS.map((option) => {
            const Icon = option.icon;
            const selected = currentCallValue === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={savingCall}
                onClick={() => void handleSelectCall(option.value)}
                className={`flex items-start justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-start transition-colors disabled:opacity-60 ${
                  selected
                    ? 'border-[#1D63ED] bg-[#EEF4FF]/70 dark:border-[#3B82FF] dark:bg-[#1D63ED]/15'
                    : 'border-[#E2E8F0] bg-[#FAFBFD] hover:border-[#CBD5E1] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/[0.18]'
                }`}
              >
                <div className="flex min-w-0 items-start gap-2">
                  <Icon
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      selected
                        ? 'text-[#1D63ED] dark:text-[#60A5FA]'
                        : 'text-[#64748B] dark:text-[#94A3B8]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-semibold leading-snug text-[#0D1117] dark:text-[#F1F5F9]">
                      {isEn ? option.labelEn : option.label}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                      {isEn ? option.descriptionEn : option.description}
                    </p>
                  </div>
                </div>
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    selected
                      ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                      : 'border-[#CBD5E1] bg-white text-transparent dark:border-white/20 dark:bg-transparent'
                  }`}
                  aria-hidden="true"
                >
                  <Check className="h-2.5 w-2.5" />
                </span>
              </button>
            );
          })}
        </div>

        {callError && (
          <p className="mt-2.5 text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
            {callError}
          </p>
        )}
        {!callError && callSavedMessage && (
          <p className="mt-2.5 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
            {callSavedMessage}
          </p>
        )}
      </section>

      {/* Profile photo privacy */}
      <section aria-labelledby="privacy-avatar-heading" className="px-4 py-4 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]">
            <UserCircle2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3
              id="privacy-avatar-heading"
              className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]"
            >
              {tx('من يمكنه رؤية صورة ملفي الشخصي', 'Who can see my profile photo')}
            </h3>
            <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
              {tx(
                'تحديد من تظهر له صورتك الشخصية في الدردشات وجهات الاتصال',
                'Choose who can see your avatar in chats and contacts'
              )}
            </p>
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label={tx('من يمكنه رؤية صورة ملفي الشخصي', 'Who can see my profile photo')}
          className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {AVATAR_PRIVACY_OPTIONS.map((option) => {
            const Icon = option.icon;
            const selected = currentAvatarValue === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={savingAvatar}
                onClick={() => void handleSelectAvatar(option.value)}
                className={`flex items-start justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-start transition-colors disabled:opacity-60 ${
                  selected
                    ? 'border-[#1D63ED] bg-[#EEF4FF]/70 dark:border-[#3B82FF] dark:bg-[#1D63ED]/15'
                    : 'border-[#E2E8F0] bg-[#FAFBFD] hover:border-[#CBD5E1] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/[0.18]'
                }`}
              >
                <div className="flex min-w-0 items-start gap-2">
                  <Icon
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      selected
                        ? 'text-[#1D63ED] dark:text-[#60A5FA]'
                        : 'text-[#64748B] dark:text-[#94A3B8]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-semibold leading-snug text-[#0D1117] dark:text-[#F1F5F9]">
                      {isEn ? option.labelEn : option.label}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                      {isEn ? option.descriptionEn : option.description}
                    </p>
                  </div>
                </div>
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    selected
                      ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                      : 'border-[#CBD5E1] bg-white text-transparent dark:border-white/20 dark:bg-transparent'
                  }`}
                  aria-hidden="true"
                >
                  <Check className="h-2.5 w-2.5" />
                </span>
              </button>
            );
          })}
        </div>

        {avatarError && (
          <p className="mt-2.5 text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
            {avatarError}
          </p>
        )}
        {!avatarError && avatarSavedMessage && (
          <p className="mt-2.5 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
            {avatarSavedMessage}
          </p>
        )}
      </section>
    </div>
  );
}
