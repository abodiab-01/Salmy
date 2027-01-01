import { useEffect, useState } from 'react';
import { Crown, Users, X } from 'lucide-react';
import { ApiError, ApiGroupInvitePreview, joinGroupByInvite } from '../lib/api';
import { VerifiedBadge } from './VerifiedBadge';
import { useLanguage } from '../lib/i18n';

interface GroupInvitePreviewModalProps {
  isOpen: boolean;
  token: string;
  preview: ApiGroupInvitePreview | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onJoined: (groupId: string, alreadyMember: boolean) => void;
}

export function GroupInvitePreviewModal({
  isOpen,
  token,
  preview,
  loading,
  error,
  onClose,
  onJoined,
}: GroupInvitePreviewModalProps) {
  const { tx } = useLanguage();
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setJoining(false);
      setJoinError('');
    }
  }, [isOpen, preview?.inviteCode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleJoin = async () => {
    if (!preview) return;
    if (preview.isMember) {
      onJoined(preview.id, true);
      return;
    }
    setJoining(true);
    setJoinError('');
    try {
      const res = await joinGroupByInvite(token, preview.inviteCode);
      onJoined(res.groupId, res.alreadyMember);
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : tx('تعذر الانضمام إلى المجموعة.', 'Could not join group.'));
    } finally {
      setJoining(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#080B12]/65 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-preview-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[390px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.5)]">
        <div className="flex items-center justify-between border-b border-[#E5E9F0] px-5 py-3.5">
          <h2 id="group-preview-title" className="text-[15.5px] font-bold text-[#0D1117]">
            {tx('تفاصيل المجموعة', 'Group details')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('إغلاق', 'Close')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-6 text-center">
          {loading ? (
            <p className="py-10 text-[13px] text-[#64748B]">{tx('جاري قراءة تفاصيل المجموعة...', 'Loading group details...')}</p>
          ) : error ? (
            <div className="py-6">
              <p className="text-[13.5px] font-medium text-[#DC2626]" role="alert">
                {error}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-[#F5F7FA] px-5 text-[13px] font-medium text-[#0D1117] hover:bg-[#E5E9F0]"
              >
                {tx('إغلاق', 'Close')}
              </button>
            </div>
          ) : preview ? (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#1D63ED] text-[22px] font-bold text-white shadow-[0_10px_24px_-10px_rgba(29,99,237,0.55)]">
                {preview.initials}
              </div>

              <h3 className="mt-4 text-[19px] font-bold text-[#0D1117]">{preview.name}</h3>
              {preview.description && (
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#525D6A]">
                  {preview.description}
                </p>
              )}

              <div className="mt-4 grid grid-cols-2 gap-2.5 text-start">
                <div className="rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] px-3.5 py-2.5">
                  <p className="flex items-center gap-1 text-[11px] font-medium text-[#64748B]">
                    <Users className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('الأعضاء', 'Members')}</span>
                  </p>
                  <p className="mt-0.5 text-[14px] font-bold text-[#0D1117] tabular-nums">
                    {preview.memberCount} {preview.memberCount === 1 ? tx('عضو', 'member') : tx('أعضاء', 'members')}
                  </p>
                </div>

                <div className="rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] px-3.5 py-2.5">
                  <p className="flex items-center gap-1 text-[11px] font-medium text-[#64748B]">
                    <Crown className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                    <span>{tx('المشرف الأساسي', 'Owner')}</span>
                  </p>
                  <p className="mt-0.5 flex items-center gap-1 truncate text-[13px] font-bold text-[#0D1117]">
                    <span className="truncate">{preview.ownerLabel}</span>
                    {preview.ownerIsVerified && <VerifiedBadge size="xs" />}
                  </p>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-center gap-2 text-[12px] text-[#64748B]">
                <span>{tx('كود المجموعة:', 'Group code:')}</span>
                <span dir="ltr" className="font-id font-bold tracking-[0.06em] text-[#0D1117]">
                  {preview.inviteCode}
                </span>
              </div>

              <p className="mt-2 text-[11.5px] text-[#64748B]">
                {tx('لا يتم عرض محادثات المجموعة إلا بعد الانضمام إليها.', 'Group messages are only visible after you join.')}
              </p>

              {joinError && (
                <p className="mt-2.5 text-[12.5px] font-medium text-[#DC2626]" role="alert">
                  {joinError}
                </p>
              )}

              <div className="mt-5 flex flex-col gap-2">
                <button
                  type="button"
                  disabled={joining}
                  onClick={() => void handleJoin()}
                  className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#1D63ED] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-55"
                >
                  {preview.isMember
                    ? tx('أنت عضو بالفعل — فتح المحادثة', 'Already a member — open chat')
                    : joining
                      ? tx('جاري الانضمام...', 'Joining...')
                      : tx('انضمام إلى المجموعة', 'Join group')}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-[#F5F7FA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#E5E9F0]"
                >
                  {tx('إلغاء', 'Cancel')}
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
