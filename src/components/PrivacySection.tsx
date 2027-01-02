import { useState } from 'react';
import {
  Check,
  Clock,
  Crown,
  Eye,
  EyeOff,
  Globe,
  Info,
  Keyboard,
  Newspaper,
  PhoneOff,
  Radio,
  UserCircle2,
  Users,
} from 'lucide-react';
import {
  ApiError,
  ApiUser,
  PrivacyAudience,
  updateAccountSettings,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';

interface PrivacySectionProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
  onNotify?: (message: string) => void;
}

type PrivacyFieldKey =
  | 'whoCanSeeOnline'
  | 'whoCanSeeLastSeen'
  | 'whoCanSeeTyping'
  | 'whoCanSeeFeed'
  | 'whoCanCall'
  | 'whoCanSeeAvatar';

interface PrivacyChoice {
  value: PrivacyAudience;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  icon: typeof EyeOff;
}

interface PrivacyConfig {
  key: PrivacyFieldKey;
  headingId: string;
  icon: typeof Eye;
  titleAr: string;
  titleEn: string;
  subtitleAr: string;
  subtitleEn: string;
  reciprocalNoteAr?: string;
  reciprocalNoteEn?: string;
  nobodyWarningAr?: string;
  nobodyWarningEn?: string;
  savedAr: string;
  savedEn: string;
  notifyAr: string;
  notifyEn: string;
  defaultValue: PrivacyAudience;
  options: ReadonlyArray<PrivacyChoice>;
}

const PRIVACY_CONFIGS: ReadonlyArray<PrivacyConfig> = [
  {
    key: 'whoCanSeeOnline',
    headingId: 'privacy-online-heading',
    icon: Radio,
    titleAr: 'من يمكنه رؤية حالتي عندما أكون متصلاً',
    titleEn: 'Who can see when I am online',
    subtitleAr: 'التحكم في ظهور مؤشر «متصل الآن» داخل الدردشات وجهات الاتصال',
    subtitleEn: 'Control who sees your online indicator in chats and contacts',
    reciprocalNoteAr:
      'ينطبق مبدأ المعاملة بالمثل: إذا أخفيت حالة «متصل الآن» عن الآخرين (لا أحد)، فلن تظهر لهم حالة نشاطك ولا آخر ظهورك، ولن تظهر لك أنت أيضاً حالة نشاط الآخرين ولا حتى آخر ظهورهم. وإذا اخترت «جهات اتصالي»، فستظهر الحالة بين جهات الاتصال المتبادلة فقط.',
    reciprocalNoteEn:
      'Reciprocal rule: if you set Online status to Nobody, neither online status nor last seen will be visible both ways. Contacts only applies mutually.',
    nobodyWarningAr:
      'حالة النشاط وآخر ظهور مخفيان حالياً للطرفين — لا تظهر لك حالة نشاط الآخرين ولا آخر ظهورهم.',
    nobodyWarningEn:
      'Online status and last seen are currently hidden both ways — you cannot see others’ online status or last seen.',
    savedAr: 'تم حفظ خصوصية حالة الاتصال.',
    savedEn: 'Online status privacy saved.',
    notifyAr: 'تم تحديث خصوصية حالة الاتصال',
    notifyEn: 'Online status privacy updated',
    defaultValue: 'everyone',
    options: [
      {
        value: 'nobody',
        label: 'لا أحد',
        labelEn: 'Nobody',
        description: 'إخفاء للطرفين تماماً',
        descriptionEn: 'Hidden both ways',
        icon: EyeOff,
      },
      {
        value: 'contacts',
        label: 'جهات اتصالي',
        labelEn: 'My contacts',
        description: 'جهات الاتصال المتبادلة',
        descriptionEn: 'Mutual contacts only',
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
    ],
  },
  {
    key: 'whoCanSeeLastSeen',
    headingId: 'privacy-last-seen-heading',
    icon: Clock,
    titleAr: 'من يمكنه رؤية آخر ظهور لي',
    titleEn: 'Who can see my last seen',
    subtitleAr: 'تحديد من يمكنه معرفة وقت آخر نشاط لك في التطبيق',
    subtitleEn: 'Choose who can see when you were last active',
    reciprocalNoteAr:
      'مبدأ المعاملة بالمثل: إذا أخفيت آخر ظهور وجعلته «لا أحد»، فلن يظهر وقت آخر ظهورك لأي مستخدم ولن يظهر لك وقت آخر ظهور أي مستخدم أيضاً، ويظهر فقط عندما يكون المستخدمون «متصل الآن».',
    reciprocalNoteEn:
      'Reciprocal rule: if you set Last seen to Nobody, you will not see others’ last seen either — only when they are currently online.',
    nobodyWarningAr:
      'آخر ظهور مخفي حالياً للطرفين — لن يظهر لك إلا عندما يكون الآخرون «متصل الآن» (إذا كانت حالة الاتصال ظاهرة).',
    nobodyWarningEn:
      'Last seen is hidden both ways — you will only see when others are currently online (if online status is enabled).',
    savedAr: 'تم حفظ خصوصية آخر ظهور.',
    savedEn: 'Last seen privacy saved.',
    notifyAr: 'تم تحديث خصوصية آخر ظهور',
    notifyEn: 'Last seen privacy updated',
    defaultValue: 'everyone',
    options: [
      {
        value: 'nobody',
        label: 'لا أحد',
        labelEn: 'Nobody',
        description: 'إخفاء للطرفين تماماً',
        descriptionEn: 'Hidden both ways',
        icon: EyeOff,
      },
      {
        value: 'contacts',
        label: 'جهات اتصالي',
        labelEn: 'My contacts',
        description: 'جهات الاتصال المتبادلة',
        descriptionEn: 'Mutual contacts only',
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
    ],
  },
  {
    key: 'whoCanSeeTyping',
    headingId: 'privacy-typing-heading',
    icon: Keyboard,
    titleAr: 'من يمكنه رؤية حالتي عند الكتابة',
    titleEn: 'Who can see when I am typing',
    subtitleAr: 'التحكم في مؤشر «يكتب الآن...» داخل المحادثات',
    subtitleEn: 'Control the “typing...” indicator in conversations',
    reciprocalNoteAr:
      'مبدأ المعاملة بالمثل: عند إخفاء حالة الكتابة وجعلها «لا أحد»، لن يرى الآخرون عندما تكتب ولن ترى أنت أيضاً مؤشر الكتابة عند أي مستخدم.',
    reciprocalNoteEn:
      'Reciprocal rule: if you hide typing status (Nobody), others will not see when you type and you will not see when they type either.',
    nobodyWarningAr:
      'حالة الكتابة مخفية حالياً للطرفين — لا يظهر مؤشر الكتابة لك أو للآخرين.',
    nobodyWarningEn:
      'Typing indicator is currently hidden both ways.',
    savedAr: 'تم حفظ خصوصية حالة الكتابة.',
    savedEn: 'Typing privacy saved.',
    notifyAr: 'تم تحديث خصوصية حالة الكتابة',
    notifyEn: 'Typing privacy updated',
    defaultValue: 'everyone',
    options: [
      {
        value: 'nobody',
        label: 'لا أحد',
        labelEn: 'Nobody',
        description: 'إخفاء للطرفين تماماً',
        descriptionEn: 'Hidden both ways',
        icon: EyeOff,
      },
      {
        value: 'contacts',
        label: 'جهات اتصالي',
        labelEn: 'My contacts',
        description: 'جهات الاتصال المتبادلة',
        descriptionEn: 'Mutual contacts only',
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
    ],
  },
  {
    key: 'whoCanSeeFeed',
    headingId: 'privacy-feed-heading',
    icon: Newspaper,
    titleAr: 'من يمكنه رؤية مستجداتي',
    titleEn: 'Who can see my updates',
    subtitleAr: 'تحديد من يمكنه مشاهدة منشوراتك والتفاعل والتعليق عليها في المستجدات',
    subtitleEn: 'Choose who can view, react to, and comment on your updates',
    reciprocalNoteAr:
      'مبدأ المعاملة بالمثل: إذا أخفيت مستجداتك وجعلتها «لا أحد»، فلن تظهر منشوراتك لأي مستخدم ولن تظهر لك مستجدات الآخرين أيضاً (ستظل ترى منشوراتك أنت فقط). وإذا اخترت «جهات اتصالي»، تقتصر المستجدات على جهات الاتصال المتبادلة.',
    reciprocalNoteEn:
      'Reciprocal rule: if you set Updates to Nobody, others cannot see your posts and you cannot see anyone else’s posts (you will still see your own). Contacts only applies mutually.',
    nobodyWarningAr:
      'المستجدات مخفية حالياً للطرفين — تظهر لك منشوراتك أنت فقط.',
    nobodyWarningEn:
      'Updates are currently hidden both ways — only your own posts are visible to you.',
    savedAr: 'تم حفظ خصوصية المستجدات.',
    savedEn: 'Updates privacy saved.',
    notifyAr: 'تم تحديث خصوصية المستجدات',
    notifyEn: 'Updates privacy updated',
    defaultValue: 'everyone',
    options: [
      {
        value: 'nobody',
        label: 'لا أحد',
        labelEn: 'Nobody',
        description: 'منشوراتك لك فقط وتُخفى مستجدات الغير',
        descriptionEn: 'Hidden both ways (own posts only)',
        icon: EyeOff,
      },
      {
        value: 'contacts',
        label: 'جهات اتصالي',
        labelEn: 'My contacts',
        description: 'جهات الاتصال المتبادلة',
        descriptionEn: 'Mutual contacts only',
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
    ],
  },
  {
    key: 'whoCanCall',
    headingId: 'privacy-calls-heading',
    icon: Eye,
    titleAr: 'من يمكنه الاتصال بك',
    titleEn: 'Who can call you',
    subtitleAr: 'التحكم في استقبال المكالمات الصوتية والمرئية',
    subtitleEn: 'Control who can place voice or video calls to you',
    savedAr: 'تم حفظ إعدادات المكالمات.',
    savedEn: 'Call privacy saved.',
    notifyAr: 'تم تحديث خصوصية المكالمات',
    notifyEn: 'Call privacy updated',
    defaultValue: 'contacts',
    options: [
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
    ],
  },
  {
    key: 'whoCanSeeAvatar',
    headingId: 'privacy-avatar-heading',
    icon: UserCircle2,
    titleAr: 'من يمكنه رؤية صورة ملفي الشخصي',
    titleEn: 'Who can see my profile photo',
    subtitleAr: 'تحديد من تظهر له صورتك الشخصية في الدردشات وجهات الاتصال',
    subtitleEn: 'Choose who can see your avatar in chats and contacts',
    savedAr: 'تم حفظ خصوصية الصورة الشخصية.',
    savedEn: 'Profile photo privacy saved.',
    notifyAr: 'تم تحديث خصوصية الصورة الشخصية',
    notifyEn: 'Profile photo privacy updated',
    defaultValue: 'everyone',
    options: [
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
    ],
  },
];

function resolveSetting(value: unknown, fallback: PrivacyAudience): PrivacyAudience {
  if (value === 'nobody' || value === 'contacts' || value === 'everyone') {
    return value;
  }
  return fallback;
}

export function PrivacySection({
  token,
  user,
  onUserUpdated,
  onNotify,
}: PrivacySectionProps) {
  const { isEn, tx } = useLanguage();
  const [savingKey, setSavingKey] = useState<PrivacyFieldKey | null>(null);
  const [errors, setErrors] = useState<Partial<Record<PrivacyFieldKey, string>>>({});
  const [savedMessages, setSavedMessages] = useState<Partial<Record<PrivacyFieldKey, string>>>({});

  const handleSelect = async (config: PrivacyConfig, next: PrivacyAudience) => {
    const current = resolveSetting(user[config.key], config.defaultValue);
    if (savingKey === config.key || next === current) return;

    setErrors((prev) => ({ ...prev, [config.key]: '' }));
    setSavedMessages((prev) => ({ ...prev, [config.key]: '' }));
    setSavingKey(config.key);
    try {
      const updated = await updateAccountSettings(token, { [config.key]: next });
      onUserUpdated(updated);
      setSavedMessages((prev) => ({
        ...prev,
        [config.key]: isEn ? config.savedEn : config.savedAr,
      }));
      onNotify?.(isEn ? config.notifyEn : config.notifyAr);
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [config.key]:
          err instanceof ApiError
            ? err.message
            : tx('تعذر حفظ إعدادات الخصوصية حالياً.', 'Could not save privacy settings right now.'),
      }));
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="divide-y divide-[#EEF1F5] dark:divide-white/[0.07]">
      {/* Reciprocal privacy explanation banner */}
      <div className="bg-[#EEF4FF]/60 px-4 py-3.5 sm:px-5 dark:bg-[#1D63ED]/10">
        <div className="flex items-start gap-2.5">
          <Info
            className="mt-0.5 h-4 w-4 shrink-0 text-[#1D63ED] dark:text-[#60A5FA]"
            aria-hidden="true"
          />
          <div className="min-w-0 text-[12px] leading-relaxed text-[#1E3A8A] dark:text-[#BFDBFE]">
            <p className="font-semibold">
              {tx('كيف تعمل الخصوصية بالمثل في Salmy؟', 'How reciprocal privacy works')}
            </p>
            <p className="mt-1 opacity-90">
              {tx(
                'عند إيقاف أي حالة من حالات النشاط أو إخفائها وجعلها «لا أحد» (متصل الآن، آخر ظهور، جاري الكتابة، أو المستجدات)، يتم إلغاؤها وإخفاؤها لدى الطرفين: لن يراها الآخرون لديك ولن تتمكن أنت أيضاً من رؤيتها لديهم.',
                'When you turn off or set any activity status to Nobody (Online, Last seen, Typing, or Updates), it is hidden on both sides: others cannot see yours and you cannot see theirs.'
              )}
            </p>
          </div>
        </div>
      </div>

      {user.isVip && (
        <div className="bg-[#FFFBEB] px-4 py-3.5 sm:px-5 dark:bg-[#F59E0B]/10">
          <div className="flex items-start gap-2.5">
            <Crown
              className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706] dark:text-[#FBBF24]"
              aria-hidden="true"
            />
            <div className="min-w-0 text-[12px] leading-relaxed text-[#92400E] dark:text-[#FDE68A]">
              <p className="font-semibold">
                {tx('مزايا VIP مفعّلة في حسابك', 'VIP features are active on your account')}
              </p>
              <p className="mt-1 opacity-90">
                {tx(
                  'يمكنك رؤية حالة «متصل الآن» و«آخر ظهور» و«يكتب الآن...» لدى الآخرين حتى لو كانت خصوصيتهم مضبوطة على «لا أحد»، بينما تبقى خصوصيتك محمية أمام الحسابات العادية.',
                  'You can view others’ online status, last seen, and typing indicator even when their privacy is set to Nobody, while your own privacy remains protected from non-VIP accounts.'
                )}
              </p>
            </div>
          </div>
        </div>
      )}

      {PRIVACY_CONFIGS.map((config) => {
        const HeaderIcon = config.icon;
        const currentValue = resolveSetting(user[config.key], config.defaultValue);
        const isSaving = savingKey === config.key;
        const errText = errors[config.key];
        const savedText = savedMessages[config.key];
        const showNobodyWarning = currentValue === 'nobody' && Boolean(config.nobodyWarningAr);

        return (
          <section key={config.key} aria-labelledby={config.headingId} className="px-4 py-4 sm:px-5">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]">
                <HeaderIcon className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3
                  id={config.headingId}
                  className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]"
                >
                  {isEn ? config.titleEn : config.titleAr}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {isEn ? config.subtitleEn : config.subtitleAr}
                </p>
              </div>
            </div>

            {config.reciprocalNoteAr && (
              <p className="mt-2.5 text-[11.5px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                {isEn ? config.reciprocalNoteEn : config.reciprocalNoteAr}
              </p>
            )}

            <div
              role="radiogroup"
              aria-label={isEn ? config.titleEn : config.titleAr}
              className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              {config.options.map((option) => {
                const Icon = option.icon;
                const selected = currentValue === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={isSaving}
                    onClick={() => void handleSelect(config, option.value)}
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

            {showNobodyWarning && (
              <p className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-[#FEF3C7]/70 px-2.5 py-1.5 text-[11.5px] font-medium text-[#92400E] dark:bg-[#78350F]/25 dark:text-[#FCD34D]">
                <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{isEn ? config.nobodyWarningEn : config.nobodyWarningAr}</span>
              </p>
            )}

            {errText && (
              <p className="mt-2.5 text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
                {errText}
              </p>
            )}
            {!errText && savedText && (
              <p className="mt-2.5 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
                {savedText}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
