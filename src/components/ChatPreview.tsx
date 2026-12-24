import { MessageSquarePlus, Phone, QrCode, ShieldCheck } from 'lucide-react';

interface ChatPreviewProps {
  onStartSignup: () => void;
  onStartLogin: () => void;
}

const HIGHLIGHTS = [
  {
    icon: QrCode,
    title: 'إضافة فورية بالرقم أو QR',
    description: 'شارك رقمك المكون من 11 رقماً أو رمز QR لبدء المحادثة دون مشاركة رقم هاتفك.',
  },
  {
    icon: MessageSquarePlus,
    title: 'مساحة نظيفة من اللحظة الأولى',
    description: 'لا توجد محادثات افتراضية أو جهات اتصال تجريبية. حسابك يبدأ فارغاً بالكامل لك.',
  },
  {
    icon: Phone,
    title: 'رسائل ومكالمات مباشرة',
    description: 'أرسل الرسائل والملفات وابدأ مكالمات الصوت والفيديو من نفس النافذة.',
  },
  {
    icon: ShieldCheck,
    title: 'حماية وتحكم كامل',
    description: 'أضف كلمة مرور، تحققاً ثنائياً، أو بريداً اختيارياً لاسترداد حسابك وقتما تشاء.',
  },
];

export function ChatPreview({ onStartSignup, onStartLogin }: ChatPreviewProps) {
  return (
    <div
      className="flex h-full w-full flex-col justify-between bg-[#F5F7FA] px-5 py-8 sm:px-9 lg:px-12 lg:py-12"
      aria-label="ملخص تجربة Numio"
    >
      <div className="my-auto w-full max-w-[520px] lg:mx-auto">
        <div className="space-y-6">
          <div className="space-y-2 border-b border-[#E4E8EE] pb-5">
            <p className="text-[12.5px] font-semibold text-[#1D63ED]">كيف تبدأ في Numio</p>
            <h2 className="text-[22px] font-bold leading-[1.3] text-[#0D1117] sm:text-[24px]">
              حساب خاص بك، جاهز في ثوانٍ.
            </h2>
          </div>

          <div className="divide-y divide-[#E4E8EE]">
            {HIGHLIGHTS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3.5 py-4 first:pt-0 last:pb-0">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E4E8EE] bg-white text-[#1D63ED]">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-[#0D1117]">{item.title}</h3>
                    <p className="mt-1 text-[13px] leading-[1.65] text-[#525D6A]">
                      {item.description}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 border-t border-[#E4E8EE] pt-5">
            <button
              type="button"
              onClick={onStartSignup}
              className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[13.5px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              إنشاء حساب الآن
            </button>
            <button
              type="button"
              onClick={onStartLogin}
              className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-5 text-[13.5px] font-medium text-[#0D1117] transition-colors duration-150 hover:bg-[#FAFBFD]"
            >
              لدي حساب بالفعل
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
