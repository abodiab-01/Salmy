import { useState } from 'react';
import { Bell, Check, ChevronDown, PhoneCall, Volume2 } from 'lucide-react';
import {
  NOTIFICATION_TONES,
  NotificationToneId,
  RINGTONE_OPTIONS,
  RingtoneId,
  SoundPreferences,
  getSoundPreferences,
  playMessageNotification,
  playRingtonePreview,
  saveSoundPreferences,
} from '../lib/sounds';
import { useLanguage } from '../lib/i18n';

interface SoundSettingsSectionProps {
  onPrefsChanged?: (prefs: SoundPreferences) => void;
  standalone?: boolean;
}

type SoundCategory = 'messages' | 'ringtone' | null;

export function SoundSettingsSection({
  onPrefsChanged,
  standalone = false,
}: SoundSettingsSectionProps) {
  const { isEn, tx } = useLanguage();
  const [openCategory, setOpenCategory] = useState<SoundCategory>(null);
  const [prefs, setPrefs] = useState<SoundPreferences>(() => getSoundPreferences());

  const updatePrefs = (patch: Partial<SoundPreferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveSoundPreferences(next);
    onPrefsChanged?.(next);
  };

  const selectNotificationTone = (toneId: NotificationToneId) => {
    updatePrefs({ notificationTone: toneId });
    playMessageNotification(true, toneId);
  };

  const selectRingtone = (ringtoneId: RingtoneId) => {
    updatePrefs({ ringtone: ringtoneId });
    playRingtonePreview(ringtoneId);
  };

  const toggleCategory = (category: Exclude<SoundCategory, null>) => {
    setOpenCategory((prev) => (prev === category ? null : category));
  };

  const activeNotificationTone =
    NOTIFICATION_TONES.find((t) => t.id === prefs.notificationTone) ?? NOTIFICATION_TONES[0];
  const activeRingtone =
    RINGTONE_OPTIONS.find((t) => t.id === prefs.ringtone) ?? RINGTONE_OPTIONS[0];

  const messagesExpanded = standalone || openCategory === 'messages';
  const ringtoneExpanded = standalone || openCategory === 'ringtone';

  return (
    <>
      {/* Row 1: Message Notifications */}
      <div className="px-4 py-4 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => toggleCategory('messages')}
            aria-expanded={messagesExpanded}
            aria-controls="notification-tones-list"
            className="flex min-w-0 flex-1 items-center gap-3 text-start"
          >
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                prefs.notificationsEnabled
                  ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]'
                  : 'bg-[#F1F5F9] text-[#64748B] dark:bg-white/[0.07] dark:text-[#94A3B8]'
              }`}
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                {tx('إشعارات الرسائل', 'Message notifications')}
              </h3>
              <p className="mt-0.5 truncate text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                {prefs.notificationsEnabled
                  ? isEn
                    ? activeNotificationTone.labelEn
                    : activeNotificationTone.label
                  : tx('مكتومة حالياً', 'Muted')}
                {!standalone && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className="text-[#1D63ED] dark:text-[#60A5FA]">
                      {messagesExpanded
                        ? tx('إخفاء النغمات', 'Hide tones')
                        : tx('تغيير النغمة', 'Change tone')}
                    </span>
                  </>
                )}
              </p>
            </div>
            {!standalone && (
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#64748B] transition-transform duration-150 dark:text-[#94A3B8] ${
                  messagesExpanded ? 'rotate-180 text-[#1D63ED] dark:text-[#60A5FA]' : ''
                }`}
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={prefs.notificationsEnabled}
            aria-label={tx('تفعيل إشعارات الرسائل', 'Toggle message notifications')}
            onClick={() =>
              updatePrefs({ notificationsEnabled: !prefs.notificationsEnabled })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              prefs.notificationsEnabled ? 'bg-[#1D63ED]' : 'bg-[#CBD5E1] dark:bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                prefs.notificationsEnabled
                  ? isEn
                    ? 'translate-x-5.5'
                    : '-translate-x-5.5'
                  : isEn
                    ? 'translate-x-1'
                    : '-translate-x-1'
              }`}
            />
          </button>
        </div>

        {messagesExpanded && (
          <div
            id="notification-tones-list"
            className="mt-3.5 border-t border-[#EEF1F5] pt-3.5 dark:border-white/[0.07]"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {NOTIFICATION_TONES.map((tone) => {
                const selected = prefs.notificationTone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => selectNotificationTone(tone.id)}
                    aria-pressed={selected}
                    className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-start transition-colors ${
                      selected
                        ? 'border-[#1D63ED] bg-[#EEF4FF]/70 dark:border-[#3B82FF] dark:bg-[#1D63ED]/15'
                        : 'border-[#E2E8F0] bg-[#FAFBFD] hover:border-[#CBD5E1] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/[0.18]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold leading-snug text-[#0D1117] dark:text-[#F1F5F9]">
                        {isEn ? tone.labelEn : tone.label}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                        {isEn ? tone.descriptionEn : tone.description}
                      </p>
                    </div>
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        selected
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#CBD5E1] bg-white text-[#64748B] dark:border-white/20 dark:bg-transparent dark:text-[#94A3B8]'
                      }`}
                      aria-hidden="true"
                    >
                      {selected ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Volume2 className="h-2.5 w-2.5" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Row 2: Call Ringtone */}
      <div className="px-4 py-4 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => toggleCategory('ringtone')}
            aria-expanded={ringtoneExpanded}
            aria-controls="ringtone-options-list"
            className="flex min-w-0 flex-1 items-center gap-3 text-start"
          >
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                prefs.ringtoneEnabled
                  ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]'
                  : 'bg-[#F1F5F9] text-[#64748B] dark:bg-white/[0.07] dark:text-[#94A3B8]'
              }`}
            >
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-[13.5px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                {tx('نغمة المكالمة', 'Call ringtone')}
              </h3>
              <p className="mt-0.5 truncate text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                {prefs.ringtoneEnabled
                  ? isEn
                    ? activeRingtone.labelEn
                    : activeRingtone.label
                  : tx('مكتومة حالياً', 'Muted')}
                {!standalone && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className="text-[#1D63ED] dark:text-[#60A5FA]">
                      {ringtoneExpanded
                        ? tx('إخفاء النغمات', 'Hide tones')
                        : tx('تغيير النغمة', 'Change tone')}
                    </span>
                  </>
                )}
              </p>
            </div>
            {!standalone && (
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#64748B] transition-transform duration-150 dark:text-[#94A3B8] ${
                  ringtoneExpanded ? 'rotate-180 text-[#1D63ED] dark:text-[#60A5FA]' : ''
                }`}
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={prefs.ringtoneEnabled}
            aria-label={tx('تفعيل نغمة المكالمة', 'Toggle call ringtone')}
            onClick={() => updatePrefs({ ringtoneEnabled: !prefs.ringtoneEnabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              prefs.ringtoneEnabled ? 'bg-[#1D63ED]' : 'bg-[#CBD5E1] dark:bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                prefs.ringtoneEnabled
                  ? isEn
                    ? 'translate-x-5.5'
                    : '-translate-x-5.5'
                  : isEn
                    ? 'translate-x-1'
                    : '-translate-x-1'
              }`}
            />
          </button>
        </div>

        {ringtoneExpanded && (
          <div
            id="ringtone-options-list"
            className="mt-3.5 border-t border-[#EEF1F5] pt-3.5 dark:border-white/[0.07]"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {RINGTONE_OPTIONS.map((tone) => {
                const selected = prefs.ringtone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => selectRingtone(tone.id)}
                    aria-pressed={selected}
                    className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-start transition-colors ${
                      selected
                        ? 'border-[#1D63ED] bg-[#EEF4FF]/70 dark:border-[#3B82FF] dark:bg-[#1D63ED]/15'
                        : 'border-[#E2E8F0] bg-[#FAFBFD] hover:border-[#CBD5E1] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/[0.18]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold leading-snug text-[#0D1117] dark:text-[#F1F5F9]">
                        {isEn ? tone.labelEn : tone.label}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                        {isEn ? tone.descriptionEn : tone.description}
                      </p>
                    </div>
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        selected
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#CBD5E1] bg-white text-[#64748B] dark:border-white/20 dark:bg-transparent dark:text-[#94A3B8]'
                      }`}
                      aria-hidden="true"
                    >
                      {selected ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Volume2 className="h-2.5 w-2.5" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
