import { useEffect } from 'react';
import { X } from 'lucide-react';
import { INFO_MODAL_CONTENT, InfoModalType } from '../data/numioData';

interface InfoModalProps {
  type: InfoModalType | null;
  onClose: () => void;
}

export function InfoModal({ type, onClose }: InfoModalProps) {
  useEffect(() => {
    if (!type) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [type, onClose]);

  if (!type) return null;

  const content = INFO_MODAL_CONTENT[type];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-info-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter w-full max-w-[460px] rounded-[24px] border border-[#E4E8EE] bg-white p-6 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)] sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="numio-info-title" className="text-[20px] font-semibold text-[#0D1117]">
              {content.title}
            </h2>
            <p className="mt-1.5 text-[14px] leading-relaxed text-[#525D6A]">{content.lead}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 divide-y divide-[#EEF1F5] border-t border-[#EEF1F5]">
          {content.items.map((item) => (
            <div key={item.heading} className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D1117]">{item.heading}</h3>
              <p className="mt-1 text-[14px] leading-relaxed text-[#525D6A]">{item.body}</p>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="mt-2 h-10 w-full rounded-xl bg-[#F5F7FA] text-[14px] font-medium text-[#0D1117] transition-colors hover:bg-[#E9EDF3]"
        >
          حسناً
        </button>
      </div>
    </div>
  );
}
