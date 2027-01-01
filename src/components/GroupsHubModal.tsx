import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, QrCode, Search, Users, X } from 'lucide-react';
import type { ApiThread } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { UserAvatar } from './UserAvatar';
import { getAttachmentPreviewLabel } from './MessageAttachment';

interface GroupsHubModalProps {
  isOpen: boolean;
  token: string;
  groups: ApiThread[];
  onClose: () => void;
  onSelectGroup: (group: ApiThread) => void;
  onCreateGroup: () => void;
  onScanGroupQr: () => void;
}

export function GroupsHubModal({
  isOpen,
  token,
  groups,
  onClose,
  onSelectGroup,
  onCreateGroup,
  onScanGroupQr,
}: GroupsHubModalProps) {
  const { isEn, tx } = useLanguage();
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setSearch('');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.groupDescription ?? '').toLowerCase().includes(q)
    );
  }, [groups, search]);

  if (!isOpen) return null;

  const ChevronIcon = isEn ? ChevronRight : ChevronLeft;

  const getGroupPreviewText = (group: ApiThread): string => {
    const lastMsg = group.messages[group.messages.length - 1];
    if (lastMsg) {
      if (lastMsg.deletedForAll) {
        return tx('تم حذف هذه الرسالة', 'This message was deleted');
      }
      if (lastMsg.text && lastMsg.text.trim()) {
        return lastMsg.text.trim();
      }
      if (lastMsg.attachment) {
        return getAttachmentPreviewLabel(lastMsg.attachment);
      }
    }
    if (group.groupDescription && group.groupDescription.trim()) {
      return group.groupDescription.trim();
    }
    return tx('لا توجد رسائل بعد', 'No messages yet');
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-[#080B12]/60 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="groups-hub-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative flex max-h-[85vh] w-full max-w-[440px] flex-col overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.45)]">
        <div className="flex items-center justify-between border-b border-[#E5E9F0] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED]">
              <Users className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="flex items-center gap-2">
              <h2 id="groups-hub-title" className="text-[15.5px] font-bold text-[#0D1117]">
                {tx('المجموعات', 'Groups')}
              </h2>
              {groups.length > 0 && (
                <span className="font-id inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#EFF4FF] px-1.5 text-[11px] font-semibold text-[#1D63ED]">
                  {groups.length}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('إغلاق', 'Close')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5 border-b border-[#E5E9F0] bg-[#FAFBFD] p-4">
          <button
            type="button"
            onClick={onCreateGroup}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-3 text-[13px] font-semibold text-white shadow-[0_8px_20px_-10px_rgba(29,99,237,0.65)] transition-colors hover:bg-[#1755CF]"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{tx('إنشاء مجموعة', 'Create group')}</span>
          </button>
          <button
            type="button"
            onClick={onScanGroupQr}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-3 text-[13px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF]"
          >
            <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{tx('مسح QR', 'Scan QR')}</span>
          </button>
        </div>

        {groups.length > 0 && (
          <div className="px-4 pt-3 pb-1">
            <div className="relative">
              <Search
                className={`pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8] ${
                  isEn ? 'left-3' : 'right-3'
                }`}
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tx('ابحث في المجموعات المتاحة...', 'Search available groups...')}
                className={`h-9 w-full rounded-xl border border-[#E4E8EE] bg-[#F8FAFC] text-[12.5px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none ${
                  isEn ? 'pl-9 pr-3' : 'pr-9 pl-3'
                }`}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between px-4 pt-2.5 pb-1">
          <span className="text-[11.5px] font-semibold text-[#64748B]">
            {tx('المجموعات المتاحة', 'Available groups')}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto px-3 pb-4">
          {groups.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EFF4FF] text-[#1D63ED]">
                <Users className="h-6 w-6" aria-hidden="true" />
              </span>
              <p className="mt-3 text-[13.5px] font-semibold text-[#0D1117]">
                {tx('لا توجد مجموعات متاحة حالياً', 'No available groups yet')}
              </p>
              <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[#64748B]">
                {tx(
                  'يمكنك إنشاء مجموعة جديدة أو مسح رمز QR للانضمام إلى مجموعة.',
                  'Create a new group or scan a QR code to join one.'
                )}
              </p>
            </div>
          ) : filteredGroups.length === 0 ? (
            <p className="px-4 py-8 text-center text-[12.5px] text-[#64748B]">
              {tx('لا توجد نتائج مطابقة للبحث.', 'No groups match your search.')}
            </p>
          ) : (
            <div className="space-y-1">
              {filteredGroups.map((group) => {
                const unread = group.unreadCount ?? 0;
                const memberCount = group.memberCount ?? 0;
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => onSelectGroup(group)}
                    className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-start transition-colors hover:bg-[#F5F7FA]"
                  >
                    <UserAvatar
                      token={token}
                      src={group.avatarUrl ?? group.avatar}
                      alt={group.name}
                      initials={group.initials}
                      sizeClass="h-10 w-10"
                      roundedClass="rounded-xl"
                      toneClass="bg-[#EBF2FF] text-[#1D63ED]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-[13.5px] font-semibold text-[#0D1117]">
                          {group.name}
                        </p>
                        {memberCount > 0 && (
                          <span className="shrink-0 text-[11px] text-[#64748B]">
                            {tx(`${memberCount} عضو`, `${memberCount} members`)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-[#64748B]">
                        {getGroupPreviewText(group)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {unread > 0 && (
                        <span className="font-id inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#1D63ED] px-1.5 text-[10.5px] font-semibold text-white">
                          {unread}
                        </span>
                      )}
                      <ChevronIcon className="h-4 w-4 text-[#94A3B8]" aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
