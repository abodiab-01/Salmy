import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Crown,
  Download,
  LogOut,
  QrCode,
  RefreshCw,
  Shield,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  ApiError,
  ApiGroupDetails,
  ApiGroupMember,
  addGroupMember,
  fetchGroupDetails,
  leaveGroup,
  regenerateGroupInvite,
  removeGroupMember,
  transferGroupOwnership,
  updateGroupInfo,
  updateGroupMemberRole,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { VerifiedBadge } from './VerifiedBadge';

interface GroupInfoModalProps {
  isOpen: boolean;
  groupId: string | null;
  token: string;
  currentUserId: string;
  onlineUserIds: Set<string>;
  onClose: () => void;
  onGroupUpdated: () => void;
  onLeftGroup: (groupId: string) => void;
  onNotify: (msg: string) => void;
}

export function GroupInfoModal({
  isOpen,
  groupId,
  token,
  currentUserId,
  onlineUserIds,
  onClose,
  onGroupUpdated,
  onLeftGroup,
  onNotify,
}: GroupInfoModalProps) {
  const [group, setGroup] = useState<ApiGroupDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeSection, setActiveSection] = useState<'members' | 'qr'>('members');

  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editing, setEditing] = useState(false);
  const [savingInfo, setSavingInfo] = useState(false);

  const [newMemberNum, setNewMemberNum] = useState('');
  const [addingMember, setAddingMember] = useState(false);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);

  const [confirmTransferTarget, setConfirmTransferTarget] = useState<ApiGroupMember | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const loadDetails = useCallback(async () => {
    if (!groupId) return;
    setLoading(true);
    setError('');
    try {
      const data = await fetchGroupDetails(token, groupId);
      setGroup(data);
      setEditName(data.name);
      setEditDesc(data.description);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحميل تفاصيل المجموعة.');
    } finally {
      setLoading(false);
    }
  }, [groupId, token]);

  useEffect(() => {
    if (!isOpen || !groupId) return;
    setActiveSection('members');
    setEditing(false);
    setConfirmTransferTarget(null);
    setConfirmLeave(false);
    setNewMemberNum('');
    void loadDetails();
  }, [isOpen, groupId, loadDetails]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!group?.inviteCode) return;
    let active = true;
    QRCode.toDataURL(`salmy://group/${group.inviteCode}`, {
      width: 480,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#080B12', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [group?.inviteCode]);

  if (!isOpen || !groupId) return null;

  const isOwner = group?.myRole === 'owner';
  const isAdmin = group?.myRole === 'admin';
  const canManage = isOwner || isAdmin;

  const handleSaveInfo = async () => {
    if (!group || editName.trim().length < 2) return;
    setSavingInfo(true);
    setError('');
    try {
      const updated = await updateGroupInfo(token, group.id, {
        name: editName.trim(),
        description: editDesc.trim(),
      });
      setGroup(updated);
      setEditing(false);
      onGroupUpdated();
      onNotify('تم تحديث بيانات المجموعة');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحديث البيانات.');
    } finally {
      setSavingInfo(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!group) return;
    const digits = toEnglishDigits(newMemberNum).replace(/\D/g, '');
    if (!digits) {
      setError('أدخل رقم Salmy صحيحاً.');
      return;
    }
    setAddingMember(true);
    setError('');
    try {
      const updated = await addGroupMember(token, group.id, digits);
      setGroup(updated);
      setNewMemberNum('');
      onGroupUpdated();
      onNotify('تمت إضافة العضو إلى المجموعة');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إضافة العضو.');
    } finally {
      setAddingMember(false);
    }
  };

  const handleToggleAdmin = async (member: ApiGroupMember) => {
    if (!group || !isOwner || member.role === 'owner') return;
    const nextRole = member.role === 'admin' ? 'member' : 'admin';
    setBusyMemberId(member.userId);
    setError('');
    try {
      const updated = await updateGroupMemberRole(token, group.id, member.userId, nextRole);
      setGroup(updated);
      onGroupUpdated();
      onNotify(
        nextRole === 'admin'
          ? `تم تعيين ${member.label} مشرفاً`
          : `تم إلغاء إشراف ${member.label}`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحديث الصلاحية.');
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRemoveMember = async (member: ApiGroupMember) => {
    if (!group || member.role === 'owner') return;
    setBusyMemberId(member.userId);
    setError('');
    try {
      const updated = await removeGroupMember(token, group.id, member.userId);
      setGroup(updated);
      onGroupUpdated();
      onNotify(`تمت إزالة ${member.label}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إزالة العضو.');
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleTransferOwnership = async () => {
    if (!group || !confirmTransferTarget) return;
    setBusyMemberId(confirmTransferTarget.userId);
    setError('');
    try {
      const updated = await transferGroupOwnership(
        token,
        group.id,
        confirmTransferTarget.userId
      );
      setGroup(updated);
      setConfirmTransferTarget(null);
      onGroupUpdated();
      onNotify(`تم نقل ملكية المجموعة إلى ${confirmTransferTarget.label}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر نقل الملكية.');
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleLeave = async () => {
    if (!group) return;
    setLeaving(true);
    setError('');
    try {
      const result = await leaveGroup(token, group.id);
      if (result.groupDeleted) {
        onNotify('تمت مغادرة المجموعة وحذفها لعدم وجود أعضاء آخرين');
      } else if (result.newOwnerLabel) {
        onNotify(`غادرت المجموعة وتم نقل الملكية عشوائياً إلى ${result.newOwnerLabel}`);
      } else {
        onNotify('تمت مغادرة المجموعة');
      }
      onLeftGroup(group.id);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر مغادرة المجموعة.');
    } finally {
      setLeaving(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!group?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(`salmy://group/${group.inviteCode}`);
      setCopiedInvite(true);
      onNotify('تم نسخ رمز دعوة المجموعة');
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      onNotify('تعذر نسخ رمز الدعوة');
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl || !group) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = `salmy-group-${group.id.slice(0, 12)}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleRegenerateInvite = async () => {
    if (!group || !isOwner) return;
    setRegenerating(true);
    setError('');
    try {
      const nextCode = await regenerateGroupInvite(token, group.id);
      setGroup({ ...group, inviteCode: nextCode });
      onGroupUpdated();
      onNotify('تم تجديد رمز QR للمجموعة');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تجديد الرمز.');
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#080B12]/60 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-info-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative flex max-h-[90dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.45)]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E5E9F0] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1D63ED] text-[15px] font-bold text-white">
              {group?.initials ?? 'م'}
            </span>
            <div className="min-w-0">
              <h2 id="group-info-title" className="truncate text-[16px] font-bold text-[#0D1117]">
                {group?.name ?? 'تفاصيل المجموعة'}
              </h2>
              <p className="text-[11.5px] text-[#64748B]">
                {group ? `${group.memberCount} ${group.memberCount === 1 ? 'عضو' : 'أعضاء'}` : '...'}
                {isOwner ? ' · أنت المشرف الأساسي' : isAdmin ? ' · أنت مشرف' : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Section Tabs */}
        <div className="grid shrink-0 grid-cols-2 border-b border-[#E5E9F0] bg-[#FAFBFD] px-5">
          <button
            type="button"
            onClick={() => setActiveSection('members')}
            className={`inline-flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-[12.5px] font-semibold transition-colors ${
              activeSection === 'members'
                ? 'border-[#1D63ED] text-[#1D63ED]'
                : 'border-transparent text-[#64748B] hover:text-[#0D1117]'
            }`}
          >
            <Users className="h-4 w-4" aria-hidden="true" />
            <span>الأعضاء والإشراف</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('qr')}
            className={`inline-flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-[12.5px] font-semibold transition-colors ${
              activeSection === 'qr'
                ? 'border-[#1D63ED] text-[#1D63ED]'
                : 'border-transparent text-[#64748B] hover:text-[#0D1117]'
            }`}
          >
            <QrCode className="h-4 w-4" aria-hidden="true" />
            <span>رمز QR الدعوة</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {loading && !group ? (
            <p className="py-12 text-center text-[13px] text-[#64748B]">جاري التحميل...</p>
          ) : group ? (
            activeSection === 'qr' ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-white/12 bg-[#080B12] p-5 text-center text-white">
                  <p className="text-[15px] font-bold">{group.name}</p>
                  {group.description && (
                    <p className="mt-1 text-[12px] text-white/65">{group.description}</p>
                  )}
                  <div className="mx-auto mt-4 flex h-[210px] w-[210px] items-center justify-center overflow-hidden rounded-xl bg-white p-2.5">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt={`رمز QR لمجموعة ${group.name}`}
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <span className="text-[12px] text-[#64748B]">جاري التجهيز...</span>
                    )}
                  </div>
                  <p className="mt-3 text-[11.5px] text-white/65">
                    يمكن لأي مستخدم مسح هذا الرمز من تبويب «حسابي» لعرض التفاصيل والانضمام.
                  </p>
                  <p
                    dir="ltr"
                    className="font-id mt-2 truncate rounded-lg bg-white/[0.08] px-3 py-1.5 text-[11px] text-[#93C5FD]"
                  >
                    salmy://group/{group.inviteCode}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                  >
                    {copiedInvite ? (
                      <>
                        <Check className="h-4 w-4 text-[#059669]" aria-hidden="true" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" aria-hidden="true" />
                        <span>نسخ الرمز</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadQr}
                    disabled={!qrDataUrl}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-3 text-[12.5px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-50"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>حفظ الصورة</span>
                  </button>
                </div>

                {isOwner && (
                  <button
                    type="button"
                    disabled={regenerating}
                    onClick={() => void handleRegenerateInvite()}
                    className="inline-flex h-9.5 w-full items-center justify-center gap-1.5 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] text-[12px] font-medium text-[#475569] hover:bg-[#F1F5F9] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span>تجديد رمز QR (إلغاء الرمز السابق)</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {/* Group name/desc edit */}
                <div className="rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] p-3.5">
                  {editing && canManage ? (
                    <div className="space-y-2.5">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        maxLength={60}
                        placeholder="اسم المجموعة"
                        className="h-9.5 w-full rounded-lg border border-[#DCE2EA] bg-white px-3 text-[13px] focus:border-[#1D63ED] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={editDesc}
                        onChange={(e) => setEditDesc(e.target.value)}
                        maxLength={240}
                        placeholder="وصف المجموعة"
                        className="h-9.5 w-full rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12.5px] focus:border-[#1D63ED] focus:outline-none"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={savingInfo || editName.trim().length < 2}
                          onClick={() => void handleSaveInfo()}
                          className="inline-flex h-8.5 items-center justify-center rounded-lg bg-[#1D63ED] px-3.5 text-[12px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-50"
                        >
                          {savingInfo ? 'جاري الحفظ...' : 'حفظ'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(false);
                            setEditName(group.name);
                            setEditDesc(group.description);
                          }}
                          className="inline-flex h-8.5 items-center justify-center rounded-lg bg-white px-3 text-[12px] font-medium text-[#475569] hover:bg-[#F1F5F9]"
                        >
                          إلغاء
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-[#0D1117]">{group.name}</p>
                        <p className="mt-0.5 text-[12px] text-[#64748B]">
                          {group.description || 'لا يوجد وصف للمجموعة'}
                        </p>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => setEditing(true)}
                          className="shrink-0 rounded-lg border border-[#DCE2EA] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#1D63ED] hover:bg-[#EFF4FF]"
                        >
                          تعديل
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Add member by number (admin/owner) */}
                {canManage && (
                  <form onSubmit={(e) => void handleAddMember(e)} className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      value={newMemberNum}
                      onChange={(e) =>
                        setNewMemberNum(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, ''))
                      }
                      placeholder="أضف رقم Salmy..."
                      className="font-id h-9.5 flex-1 rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-left text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={addingMember || !newMemberNum.trim()}
                      className="inline-flex h-9.5 shrink-0 items-center gap-1 rounded-xl bg-[#1D63ED] px-3.5 text-[12px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-50"
                    >
                      <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>إضافة</span>
                    </button>
                  </form>
                )}

                {/* Transfer ownership confirmation */}
                {confirmTransferTarget && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
                    <p className="text-[12.5px] font-semibold text-amber-900">
                      تأكيد نقل الملكية إلى {confirmTransferTarget.label}؟
                    </p>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-amber-800">
                      سيصبح {confirmTransferTarget.label} المشرف الأساسي المحمي للمجموعة، وستتحول
                      صلاحيتك إلى مشرف.
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyMemberId === confirmTransferTarget.userId}
                        onClick={() => void handleTransferOwnership()}
                        className="inline-flex h-8.5 items-center justify-center rounded-lg bg-amber-600 px-3 text-[12px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        تأكيد النقل
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmTransferTarget(null)}
                        className="inline-flex h-8.5 items-center justify-center rounded-lg bg-white px-3 text-[12px] font-medium text-[#475569] hover:bg-[#F1F5F9]"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}

                {/* Members List */}
                <div className="space-y-1.5">
                  {group.members.map((member) => {
                    const isMe = member.userId === currentUserId;
                    const isOnline = onlineUserIds.has(member.userId);
                    const memberIsOwner = member.role === 'owner';
                    const memberIsAdmin = member.role === 'admin';
                    const busy = busyMemberId === member.userId;
                    const canKick =
                      !isMe &&
                      !memberIsOwner &&
                      (isOwner || (isAdmin && !memberIsAdmin));
                    const canPromoteOrDemote = isOwner && !isMe && !memberIsOwner;
                    const canTransferTo = isOwner && !isMe && !memberIsOwner;

                    return (
                      <div
                        key={member.userId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EEF1F5] bg-white px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EFF4FF] text-[13px] font-bold text-[#1D63ED]">
                            {member.label.slice(0, 1) || 'S'}
                            {isOnline && (
                              <span
                                className="absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#10B981]"
                                aria-hidden="true"
                              />
                            )}
                          </span>
                          <div className="min-w-0">
                            <p className="flex items-center gap-1 text-[13px] font-semibold text-[#0D1117]">
                              <span className="truncate">
                                {member.label}
                                {isMe ? ' (أنت)' : ''}
                              </span>
                              {member.isVerified && <VerifiedBadge size="xs" />}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span
                                dir="ltr"
                                className="font-id text-[11px] text-[#64748B]"
                              >
                                {member.numioNumber}
                              </span>
                              {memberIsOwner && (
                                <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  <Crown className="h-2.5 w-2.5" aria-hidden="true" />
                                  المشرف الأساسي · محمي
                                </span>
                              )}
                              {memberIsAdmin && (
                                <span className="inline-flex items-center gap-1 rounded bg-[#EFF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                  <Shield className="h-2.5 w-2.5" aria-hidden="true" />
                                  مشرف
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {(canPromoteOrDemote || canTransferTo || canKick) && (
                          <div className="flex shrink-0 items-center gap-1">
                            {canPromoteOrDemote && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleAdmin(member)}
                                title={memberIsAdmin ? 'إلغاء مشرف' : 'تعيين مشرف'}
                                aria-label={memberIsAdmin ? 'إلغاء مشرف' : 'تعيين مشرف'}
                                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                                  memberIsAdmin
                                    ? 'border-[#E5E9F0] bg-[#FAFBFD] text-[#475569] hover:bg-[#F1F5F9]'
                                    : 'border-[#DCE6FA] bg-[#EFF4FF] text-[#1D63ED] hover:bg-[#DCE9FF]'
                                }`}
                              >
                                {memberIsAdmin ? (
                                  <>
                                    <ShieldOff className="h-3 w-3" aria-hidden="true" />
                                    <span>إلغاء مشرف</span>
                                  </>
                                ) : (
                                  <>
                                    <Shield className="h-3 w-3" aria-hidden="true" />
                                    <span>تعيين مشرف</span>
                                  </>
                                )}
                              </button>
                            )}

                            {canTransferTo && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmTransferTarget(member)}
                                title="نقل ملكية المجموعة"
                                aria-label={`نقل ملكية المجموعة إلى ${member.label}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}

                            {canKick && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleRemoveMember(member)}
                                title="إزالة من المجموعة"
                                aria-label={`إزالة ${member.label}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Leave Group section */}
                <div className="border-t border-[#E5E9F0] pt-4">
                  {confirmLeave ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3.5">
                      <p className="text-[12.5px] font-semibold text-red-900">
                        هل تريد مغادرة المجموعة؟
                      </p>
                      {isOwner && group.memberCount > 1 && (
                        <p className="mt-1 text-[11.5px] leading-relaxed text-red-800">
                          بصفتك المشرف الأساسي، سيتم نقل ملكية المجموعة تلقائياً إلى عضو آخر عشوائي
                          ومنحه صلاحية المشرف الأساسي.
                        </p>
                      )}
                      {isOwner && group.memberCount <= 1 && (
                        <p className="mt-1 text-[11.5px] leading-relaxed text-red-800">
                          أنت العضو الوحيد المتبقي، لذا سيتم حذف المجموعة عند المغادرة.
                        </p>
                      )}
                      <div className="mt-2.5 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={leaving}
                          onClick={() => void handleLeave()}
                          className="inline-flex h-8.5 items-center justify-center rounded-lg bg-[#DC2626] px-3.5 text-[12px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50"
                        >
                          {leaving ? 'جاري المغادرة...' : 'تأكيد المغادرة'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmLeave(false)}
                          className="inline-flex h-8.5 items-center justify-center rounded-lg bg-white px-3 text-[12px] font-medium text-[#475569] hover:bg-[#F1F5F9]"
                        >
                          إلغاء
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmLeave(true)}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#EBC7C3] bg-white text-[13px] font-semibold text-[#C0362C] transition-colors hover:bg-[#FFF5F4]"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>مغادرة المجموعة</span>
                    </button>
                  )}
                </div>
              </div>
            )
          ) : null}

          {error && (
            <p className="mt-3 text-[12.5px] font-medium text-[#DC2626]" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
