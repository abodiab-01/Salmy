import { useEffect } from 'react';
import { Ban, Copy, Download, Pin, PinOff, Trash2 } from 'lucide-react';
import type { ApiMessage } from '../lib/api';
import { getAttachmentPreviewLabel } from './MessageAttachment';
import { useLanguage } from '../lib/i18n';

interface MessageContextMenuProps {
  message: ApiMessage | null;
  isPinned: boolean;
  saving: boolean;
  pinBusy: boolean;
  onClose: () => void;
  onCopy: (msg: ApiMessage) => void;
  onSave: (msg: ApiMessage) => void;
  onTogglePin: (msg: ApiMessage) => void;
  onDelete: (msg: ApiMessage) => void;
}

export function MessageContextMenu({
  message,
  isPinned,
  saving,
  pinBusy,
  onClose,
  onCopy,
  onSave,
  onTogglePin,
  onDelete,
}: MessageContextMenuProps) {
  const { tx } = useLanguage();
  useEffect(() => {
    if (!message) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [message, onClose]);

  if (!message) return null;

  const isDeleted = Boolean(message.deletedForAll);
  const hasText = Boolean(message.text && message.text.trim().length > 0);
  const canCopy = !isDeleted && hasText;
  const canSave = !isDeleted && !message.attachment?.isViewOnce && (Boolean(message.attachment) || hasText);
  const canPin = !isDeleted;

  const previewText = isDeleted
    ? tx('تم حذف هذه الرسالة', 'This message was deleted')
    : hasText
      ? message.text
      : message.attachment
        ? getAttachmentPreviewLabel(message.attachment)
        : '';

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-label={tx('خيارات الرسالة', 'Message options')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="animate-modal-enter flex w-full max-w-[300px] flex-col gap-2.5">
        {/* Compact message preview bubble */}
        <div
          className={`flex max-w-full flex-col ${
            message.sender === 'me' ? 'items-start' : 'items-end'
          }`}
        >
          <div
            className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-[1.55] shadow-lg ${
              isDeleted
                ? 'border border-dashed border-[#CBD5E1] bg-[#F8FAFC] italic text-[#64748B]'
                : message.sender === 'me'
                  ? 'rounded-ss-sm bg-[#1D63ED] text-white'
                  : 'rounded-se-sm border border-[#E5E9F0] bg-white text-[#0D1117]'
            }`}
          >
            <p className="line-clamp-3 break-words">
              {isDeleted && (
                <Ban className="me-1.5 inline h-3.5 w-3.5 align-text-bottom" aria-hidden="true" />
              )}
              {previewText}
            </p>
            <p
              className={`mt-1 text-[10.5px] tabular-nums ${
                message.sender === 'me' && !isDeleted ? 'text-white/75' : 'text-[#7A8699]'
              }`}
            >
              {message.time}
            </p>
          </div>
        </div>

        {/* Action Sheet Menu */}
        <div className="overflow-hidden rounded-2xl border border-[#E5E9F0] bg-white/95 shadow-[0_18px_40px_-12px_rgba(13,17,23,0.28)] backdrop-blur-md">
          {canCopy && (
            <button
              type="button"
              onClick={() => onCopy(message)}
              className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF]"
            >
              <Copy className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
              <span>{tx('نسخ', 'Copy')}</span>
            </button>
          )}

          {canSave && (
            <button
              type="button"
              disabled={saving}
              onClick={() => onSave(message)}
              className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF] disabled:opacity-60"
            >
              <Download className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
              <span>{saving ? tx('جاري الحفظ...', 'Saving...') : tx('حفظ', 'Save')}</span>
            </button>
          )}

          {canPin && (
            <button
              type="button"
              disabled={pinBusy}
              onClick={() => onTogglePin(message)}
              className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF] disabled:opacity-60"
            >
              {isPinned ? (
                <PinOff className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
              ) : (
                <Pin className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
              )}
              <span>{isPinned ? tx('إلغاء التثبيت', 'Unpin') : tx('تثبيت', 'Pin')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onDelete(message)}
            className="flex w-full items-center gap-3 px-4 py-3 text-start text-[13.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4] active:bg-[#FEECEC]"
          >
            <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{tx('حذف', 'Delete')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
