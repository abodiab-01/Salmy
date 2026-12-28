import { useEffect } from 'react';
import {
  Ban,
  Bell,
  BellOff,
  CheckCheck,
  Mail,
  Pin,
  PinOff,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { ApiThread } from '../lib/api';
import { VerifiedBadge } from './VerifiedBadge';
import { useLanguage } from '../lib/i18n';

interface ThreadContextMenuProps {
  thread: ApiThread | null;
  isPinned: boolean;
  isMuted: boolean;
  isBlocked: boolean;
  isSavedContact?: boolean;
  hasUnread: boolean;
  onClose: () => void;
  onSaveContact?: (thread: ApiThread) => void;
  onTogglePin: (thread: ApiThread) => void;
  onToggleMute: (thread: ApiThread) => void;
  onToggleRead: (thread: ApiThread) => void;
  onToggleBlock: (thread: ApiThread) => void;
  onDelete: (thread: ApiThread) => void;
}

export function ThreadContextMenu({
  thread,
  isPinned,
  isMuted,
  isBlocked,
  isSavedContact = true,
  hasUnread,
  onClose,
  onSaveContact,
  onTogglePin,
  onToggleMute,
  onToggleRead,
  onToggleBlock,
  onDelete,
}: ThreadContextMenuProps) {
  const { tx } = useLanguage();
  useEffect(() => {
    if (!thread) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [thread, onClose]);

  if (!thread) return null;

  const isGroup = Boolean(thread.isGroup);
  const canBlock = !isGroup && Boolean(thread.peerNumioNumber);
  const canAddContact = !isGroup && Boolean(thread.peerNumioNumber && !isSavedContact && onSaveContact);

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-label={tx('خيارات المحادثة', 'Chat options')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="animate-modal-enter flex w-full max-w-[300px] flex-col gap-2.5">
        {/* Conversation Header Preview */}
        <div className="flex items-center gap-3 rounded-2xl border border-[#E5E9F0] bg-white px-3.5 py-2.5 shadow-lg">
          {thread.avatar ? (
            <img
              src={thread.avatar}
              alt={thread.name}
              referrerPolicy="no-referrer"
              className="h-10 w-10 shrink-0 rounded-full object-cover object-top"
            />
          ) : (
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EFF4FF] text-[14px] font-bold text-[#1D63ED]">
              {thread.initials}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p
              className={`flex min-w-0 items-center gap-1 text-[13.5px] font-bold text-[#0D1117] ${
                thread.peerNumioNumber && thread.name === thread.peerNumioNumber
                  ? 'tabular-nums'
                  : ''
              }`}
              dir={
                thread.peerNumioNumber && thread.name === thread.peerNumioNumber
                  ? 'ltr'
                  : undefined
              }
            >
              <span className="truncate">{thread.name}</span>
              {thread.isVerified && <VerifiedBadge size="xs" />}
            </p>
            <p
              className="truncate text-[11.5px] text-[#64748B]"
              dir={!thread.isNamedAccount && thread.peerNumioNumber ? 'ltr' : undefined}
            >
              {thread.isNamedAccount
                ? tx('حساب بالاسم', 'Named account')
                : thread.peerNumioNumber || thread.subtitle}
            </p>
          </div>
        </div>

        {/* Action Sheet */}
        <div className="overflow-hidden rounded-2xl border border-[#E5E9F0] bg-white/95 shadow-[0_18px_40px_-12px_rgba(13,17,23,0.28)] backdrop-blur-md">
          {canAddContact && (
            <button
              type="button"
              onClick={() => onSaveContact?.(thread)}
              className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#EFF4FF]"
            >
              <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {thread.isNamedAccount ? tx('حفظ', 'Save') : tx('إضافة إلى جهات الاتصال', 'Add to contacts')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onTogglePin(thread)}
            className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF]"
          >
            {isPinned ? (
              <PinOff className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
            ) : (
              <Pin className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
            )}
            <span>{isPinned ? tx('إلغاء التثبيت من الأعلى', 'Unpin chat') : tx('تثبيت بالأعلى', 'Pin to top')}</span>
          </button>

          {(!isGroup || hasUnread) && (
            <button
              type="button"
              onClick={() => onToggleRead(thread)}
              className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF]"
            >
              {hasUnread ? (
                <CheckCheck className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
              ) : (
                <Mail className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
              )}
              <span>{hasUnread ? tx('تمييز كمقروء', 'Mark as read') : tx('تمييز كغير مقروء', 'Mark as unread')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onToggleMute(thread)}
            className="flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] active:bg-[#EFF4FF]"
          >
            {isMuted ? (
              <Bell className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
            ) : (
              <BellOff className="h-4 w-4 shrink-0 text-[#475569]" aria-hidden="true" />
            )}
            <span>{isMuted ? tx('تفعيل الإشعارات', 'Unmute notifications') : tx('كتم الإشعارات', 'Mute notifications')}</span>
          </button>

          {canBlock && (
            <button
              type="button"
              onClick={() => onToggleBlock(thread)}
              className={`flex w-full items-center gap-3 border-b border-[#F1F5F9] px-4 py-3 text-start text-[13.5px] font-medium transition-colors ${
                isBlocked
                  ? 'text-[#059669] hover:bg-[#ECFDF5]'
                  : 'text-[#B45309] hover:bg-[#FFFBEB]'
              }`}
            >
              {isBlocked ? (
                <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Ban className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{isBlocked ? tx('إلغاء حظر المستخدم', 'Unblock user') : tx('حظر المستخدم', 'Block user')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onDelete(thread)}
            className="flex w-full items-center gap-3 px-4 py-3 text-start text-[13.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4] active:bg-[#FEECEC]"
          >
            <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{isGroup ? tx('مغادرة المجموعة', 'Leave group') : tx('حذف الدردشة', 'Delete chat')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
