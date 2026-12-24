import { useState } from 'react';
import { Bell, PhoneCall, Send, Volume2 } from 'lucide-react';
import {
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
  const [prefs, setPrefs] = useState<SoundPreferences>(() => getSoundPreferences());

  const updatePref = (key: keyof SoundPreferences, value: boolean) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    saveSoundPreferences(next);
    onPrefsChanged?.(next);
  };

  return (
    <section aria-labelledby="sound-settings-heading" className="mt-7">
      <div>
        <h2 id="sound-settings-heading" className="text-[16px] font-bold text-[#080B12]">
          الأصوات والتنبيهات
        </h2>
        <p className="mt-1 text-[12.5px] text-[#525D6A]">
          تحكّم في نغمة الرسائل الجديدة ورنة المكالمات الصوتية والمرئية.
        </p>
      </div>

      <div className="mt-4 divide-y divide-[#E6EAF0] border-y border-[#E6EAF0]">
        {/* Notification chime */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]">
              <Bell className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-[#080B12]">نغمة إشعارات الرسائل</p>
              <p className="text-[12px] text-[#687382]">صوت هادئ عند وصول رسالة جديدة.</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => playMessageNotification(true)}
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
              onClick={() => updatePref('notificationsEnabled', !prefs.notificationsEnabled)}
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

        {/* Call ringtone */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]">
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-[#080B12]">رنة المكالمات</p>
              <p className="text-[12px] text-[#687382]">نغمة رنين لطيفة للمكالمات الصوتية والفيديو.</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => playRingtonePreview()}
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
              onClick={() => updatePref('ringtoneEnabled', !prefs.ringtoneEnabled)}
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

        {/* Send sound */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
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
              onClick={() => updatePref('sendSoundEnabled', !prefs.sendSoundEnabled)}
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
    </section>
  );
}
