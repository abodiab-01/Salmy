import { useState } from 'react';
import { Bell, Check, ChevronDown, PhoneCall, Send, Volume2 } from 'lucide-react';
import {
  NOTIFICATION_TONES,
  NotificationToneId,
  RINGTONE_OPTIONS,
  RingtoneId,
  SoundPreferences,
  getSoundPreferences,
  playMessageNotification,
  playMessageSent,
  playRingtonePreview,
  saveSoundPreferences,
} from '../lib/sounds';

interface SoundSettingsSectionProps {
  onPrefsChanged?: (prefs: SoundPreferences) => void;
}

export function SoundSettingsSection({ onPrefsChanged }: SoundSettingsSectionProps) {
  const [menuOpen, setMenuOpen] = useState(false);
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

  const activeNotificationTone =
    NOTIFICATION_TONES.find((t) => t.id === prefs.notificationTone) ?? NOTIFICATION_TONES[0];
  const activeRingtone =
    RINGTONE_OPTIONS.find((t) => t.id === prefs.ringtone) ?? RINGTONE_OPTIONS[0];

  return (
    <section aria-labelledby="sound-settings-heading">
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-expanded={menuOpen}
        aria-controls="sound-settings-panel"
        className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#DCE0E7] bg-white px-4 py-3.5 text-right transition-colors hover:border-[#080B12]/40 hover:bg-[#FAFBFD]"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#080B12] text-white">
            <Bell className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="sound-settings-heading" className="text-[15.5px] font-bold text-[#080B12]">
              الإشعارات والأصوات
            </h2>
            <p className="mt-0.5 truncate text-[12.5px] text-[#525D6A]">
              النغمة الحالية: {activeNotificationTone.label} · رنة المكالمات: {activeRingtone.label}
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
          id="sound-settings-panel"
          className="mt-3 divide-y divide-[#E6EAF0] rounded-xl border border-[#DCE0E7] bg-white px-4"
        >
          {/* Notification chime + tone picker */}
          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]">
                  <Bell className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold text-[#080B12]">نغمة إشعارات الرسائل</p>
                  <p className="text-[12px] text-[#687382]">
                    {prefs.notificationsEnabled
                      ? `مفعّلة — ${activeNotificationTone.label}`
                      : 'مكتومة حالياً'}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => playMessageNotification(true, prefs.notificationTone)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#CFD6E0] bg-white px-2.5 text-[12px] font-medium text-[#525D6A] transition-colors hover:border-[#080B12] hover:text-[#080B12]"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>تجربة</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.notificationsEnabled}
                  aria-label="تفعيل نغمة الإشعارات"
                  onClick={() =>
                    updatePrefs({ notificationsEnabled: !prefs.notificationsEnabled })
                  }
                  className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${
                    prefs.notificationsEnabled ? 'bg-[#1D63ED]' : 'bg-[#CBD2DC]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      prefs.notificationsEnabled ? '-translate-x-5' : '-translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Selectable notification tone grid */}
            <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {NOTIFICATION_TONES.map((tone) => {
                const selected = prefs.notificationTone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => selectNotificationTone(tone.id)}
                    aria-pressed={selected}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2.5 text-right transition-colors ${
                      selected
                        ? 'border-[#1D63ED] bg-[#EEF4FF] text-[#080B12]'
                        : 'border-[#DCE0E7] bg-white text-[#080B12] hover:border-[#9AA6B8] hover:bg-[#FAFBFD]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold leading-snug">{tone.label}</p>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-[#687382]">
                        {tone.description}
                      </p>
                    </div>
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        selected
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#CBD2DC] bg-white text-[#687382]'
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

          {/* Call ringtone + picker */}
          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]">
                  <PhoneCall className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold text-[#080B12]">رنة المكالمات</p>
                  <p className="text-[12px] text-[#687382]">
                    {prefs.ringtoneEnabled ? `مفعّلة — ${activeRingtone.label}` : 'مكتومة حالياً'}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => playRingtonePreview(prefs.ringtone)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#CFD6E0] bg-white px-2.5 text-[12px] font-medium text-[#525D6A] transition-colors hover:border-[#080B12] hover:text-[#080B12]"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>تجربة</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.ringtoneEnabled}
                  aria-label="تفعيل رنة المكالمات"
                  onClick={() => updatePrefs({ ringtoneEnabled: !prefs.ringtoneEnabled })}
                  className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${
                    prefs.ringtoneEnabled ? 'bg-[#1D63ED]' : 'bg-[#CBD2DC]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      prefs.ringtoneEnabled ? '-translate-x-5' : '-translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Selectable ringtone grid */}
            <div className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {RINGTONE_OPTIONS.map((tone) => {
                const selected = prefs.ringtone === tone.id;
                return (
                  <button
                    key={tone.id}
                    type="button"
                    onClick={() => selectRingtone(tone.id)}
                    aria-pressed={selected}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2.5 text-right transition-colors ${
                      selected
                        ? 'border-[#1D63ED] bg-[#EEF4FF] text-[#080B12]'
                        : 'border-[#DCE0E7] bg-white text-[#080B12] hover:border-[#9AA6B8] hover:bg-[#FAFBFD]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold leading-snug">{tone.label}</p>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-[#687382]">
                        {tone.description}
                      </p>
                    </div>
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                        selected
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#CBD2DC] bg-white text-[#687382]'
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

          {/* Send sound */}
          <div className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]">
                <Send className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-[#080B12]">صوت إرسال الرسائل</p>
                <p className="text-[12px] text-[#687382]">نقرة صوتية خفيفة عند إرسال رسالة.</p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => playMessageSent(true)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#CFD6E0] bg-white px-2.5 text-[12px] font-medium text-[#525D6A] transition-colors hover:border-[#080B12] hover:text-[#080B12]"
              >
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>تجربة</span>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.sendSoundEnabled}
                aria-label="تفعيل صوت الإرسال"
                onClick={() => updatePrefs({ sendSoundEnabled: !prefs.sendSoundEnabled })}
                className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${
                  prefs.sendSoundEnabled ? 'bg-[#1D63ED]' : 'bg-[#CBD2DC]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    prefs.sendSoundEnabled ? '-translate-x-5' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
