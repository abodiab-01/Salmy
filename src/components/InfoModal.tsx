import { useEffect } from 'react';
import { X } from 'lucide-react';
import { INFO_MODAL_CONTENT, INFO_MODAL_CONTENT_EN, InfoModalType } from '../data/numioData';
import { useLanguage } from '../lib/i18n';

interface InfoModalProps {
  type: InfoModalType | null;
  onClose: () => void;
}

export function InfoModal({ type, onClose }: InfoModalProps) {
  const { isEn, tx } = useLanguage();

  useEffect(() => {
    if (!type) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [type, onClose]);

  if (!type) return null;

  const content = (isEn ? INFO_MODAL_CONTENT_EN : INFO_MODAL_CONTENT)[type];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B12]/60 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-info-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter w-full max-w-[460px] overflow-hidden rounded-xl border border-[#DCE0E7] bg-white shadow-[0_32px_70px_-24px_rgba(8,11,18,0.45)]">
        {/* Obsidian editorial header */}
        <div className="relative bg-[#080B12] px-6 py-5 text-white">
          <div className="numio-obsidian-grid pointer-events-none absolute inset-0 opacity-35" aria-hidden="true" />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <h2 id="numio-info-title" className="text-[20px] font-bold tracking-[-0.015em] text-white">
                {content.title}
              </h2>
              <p className="mt-1.5 text-[13.5px] leading-[1.65] text-white/70">{content.lead}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={tx('إغلاق', 'Close')}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/14 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="px-6 pb-6 pt-2">
          <div className="divide-y divide-[#E6EAF0]">
            {content.items.map((item, idx) => (
              <div key={item.heading} className="flex gap-3.5 py-4">
                <span className="font-id mt-0.5 shrink-0 text-[12px] font-medium text-[#1D63ED]">
                  0{idx + 1}.
                </span>
                <div>
                  <h3 className="text-[14px] font-bold text-[#080B12]">{item.heading}</h3>
                  <p className="mt-1 text-[13.5px] leading-[1.7] text-[#525D6A]">{item.body}</p>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="mt-3 h-11 w-full rounded-lg bg-[#080B12] text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1D63ED]"
          >
            {tx('إغلاق', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
}

