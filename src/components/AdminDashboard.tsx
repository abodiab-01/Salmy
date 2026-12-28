import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  AtSign,
  Ban,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Dices,
  Eye,
  EyeOff,
  FileAudio,
  FileText,
  HardDrive,
  Hash,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  Phone,
  PhoneCall,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  AdminAttachmentItem,
  AdminAuditLog,
  AdminBlockItem,
  AdminCallItem,
  AdminMessageItem,
  AdminOverviewResponse,
  AdminSessionItem,
  AdminThreadItem,
  AdminTrashItem,
  AdminTrashItemType,
  AdminTrashUserSummary,
  AdminUserItem,
  ApiError,
  SiteConfig,
  clearAdminTrash,
  createAdminUser,
  deleteAdminAttachment,
  deleteAdminBlock,
  deleteAdminMessage,
  deleteAdminSession,
  deleteAdminThread,
  deleteAdminTrashItem,
  deleteAdminUser,
  fetchAdminAttachments,
  fetchAdminBlocks,
  fetchAdminCalls,
  fetchAdminLogs,
  fetchAdminMessages,
  fetchAdminOverview,
  fetchAdminSessions,
  fetchAdminThreads,
  fetchAdminTrash,
  fetchAdminUsers,
  generateAdminRandomNumber,
  revokeAdminUserSessions,
  revokeAllAdminSessions,
  saveAdminPrefixes,
  saveAdminSiteConfig,
  updateAdminUser,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { AdminShardingSection } from './AdminShardingSection';
import { AdminTrashSection } from './AdminTrashSection';
import { NumioLogo } from './NumioLogo';
import { VerifiedBadge } from './VerifiedBadge';

interface AdminDashboardProps {
  onBackToApp: () => void;
  sessionAuthenticated?: boolean;
  authToken?: string;
}

type AdminTab =
  | 'overview'
  | 'users'
  | 'moderation'
  | 'storage'
  | 'sharding'
  | 'calls'
  | 'sessions'
  | 'settings'
  | 'trash'
  | 'logs';

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

const NAV_ITEMS: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'نظرة عامة', icon: LayoutDashboard },
  { id: 'users', label: 'المستخدمون', icon: Users },
  { id: 'moderation', label: 'المحادثات والرسائل', icon: MessageSquare },
  { id: 'storage', label: 'المرفقات والتخزين', icon: HardDrive },
  { id: 'sharding', label: 'قواعد البيانات والتوزيع', icon: Database },
  { id: 'calls', label: 'المكالمات والحظر', icon: PhoneCall },
  { id: 'sessions', label: 'الجلسات النشطة', icon: Activity },
  { id: 'settings', label: 'الأرقام والإعدادات', icon: Settings },
  { id: 'trash', label: 'المهملات', icon: Trash2 },
  { id: 'logs', label: 'سجل العمليات', icon: Shield },
];

const USERS_PAGE_SIZE = 20;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatShortDay(dayStr: string): string {
  const parts = dayStr.split('-');
  if (parts.length !== 3) return dayStr;
  return `${Number(parts[2])}/${Number(parts[1])}`;
}

function callStatusLabel(status: string): { text: string; tone: string } {
  switch (status) {
    case 'completed':
      return { text: 'مكتملة', tone: 'bg-[#EEF6F0] text-[#17693E]' };
    case 'missed':
      return { text: 'فائتة', tone: 'bg-[#FFF5E8] text-[#9A5800]' };
    case 'rejected':
      return { text: 'مرفوضة', tone: 'bg-[#FFF2F0] text-[#B42318]' };
    case 'busy':
      return { text: 'مشغول', tone: 'bg-[#F3F5F8] text-[#525D6A]' };
    default:
      return { text: status, tone: 'bg-[#F3F5F8] text-[#525D6A]' };
  }
}

function actionLabel(action: string): string {
  const map: Record<string, string> = {
    'user.ban': 'حظر مستخدم',
    'user.unban': 'رفع حظر',
    'user.update': 'تعديل مستخدم',
    'user.delete': 'حذف مستخدم',
    'user.reset_password': 'تصفير كلمة المرور',
    'user.disable_2fa': 'تعطيل 2FA',
    'user.revoke_sessions': 'إنهاء جلسات مستخدم',
    'message.delete': 'حذف رسالة',
    'thread.delete': 'حذف محادثة',
    'attachment.delete': 'حذف مرفق',
    'block.delete': 'رفع حظر بين مستخدمين',
    'session.revoke': 'إنهاء جلسة',
    'sessions.revoke_all': 'إنهاء جميع الجلسات',
    'prefixes.update': 'تحديث البدايات',
    'settings.update': 'تحديث الإعدادات',
  };
  return map[action] ?? action;
}

function generatePreviewNumber(prefixes: string[]): string {
  const valid = prefixes.filter((p) => /^\d{1,3}$/.test(p));
  const list = valid.length > 0 ? valid : ['01'];
  const prefix = list[Math.floor(Math.random() * list.length)];
  const remaining = Math.max(0, 11 - prefix.length);
  let rest = '';
  for (let i = 0; i < remaining; i++) {
    rest += Math.floor(Math.random() * 10).toString();
  }
  return `${prefix}${rest}`;
}

function ToggleSwitch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 disabled:opacity-50 ${
        checked ? 'bg-[#1D63ED]' : 'bg-[#CBD5E1]'
      }`}
    >
      <span
        className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform duration-150 ${
          checked ? '-translate-x-1' : '-translate-x-5.5'
        }`}
      />
    </button>
  );
}

export function AdminDashboard({
  onBackToApp,
  authToken = '',
}: AdminDashboardProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Overview
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [globalError, setGlobalError] = useState('');
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [hoveredDay, setHoveredDay] = useState<{ day: string; users: number; messages: number } | null>(null);

  // Users
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState('all');
  const [usersPage, setUsersPage] = useState(0);
  const [selectedUser, setSelectedUser] = useState<AdminUserItem | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editNumioNumber, setEditNumioNumber] = useState('');
  const [generatingEditNum, setGeneratingEditNum] = useState(false);
  const [editBanReason, setEditBanReason] = useState('');
  const [editNewPassword, setEditNewPassword] = useState('');
  const [editIsNamedAccount, setEditIsNamedAccount] = useState(false);
  const [editIsVerified, setEditIsVerified] = useState(false);
  const [userActionBusy, setUserActionBusy] = useState(false);

  // Create new account modal
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'custom' | 'random'>('custom');
  const [createIsNamed, setCreateIsNamed] = useState(false);
  const [createIsVerified, setCreateIsVerified] = useState(false);
  const [createNumber, setCreateNumber] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [generatingCreateNum, setGeneratingCreateNum] = useState(false);
  const [createError, setCreateError] = useState('');

  // Moderation (messages + threads)
  const [modSubTab, setModSubTab] = useState<'messages' | 'threads'>('messages');
  const [messages, setMessages] = useState<AdminMessageItem[]>([]);
  const [msgSearch, setMsgSearch] = useState('');
  const [msgKind, setMsgKind] = useState('all');
  const [threads, setThreads] = useState<AdminThreadItem[]>([]);
  const [threadSearch, setThreadSearch] = useState('');
  const [modLoading, setModLoading] = useState(false);

  // Storage
  const [attachments, setAttachments] = useState<AdminAttachmentItem[]>([]);
  const [storageLoading, setStorageLoading] = useState(false);

  // Calls & Blocks
  const [callsSubTab, setCallsSubTab] = useState<'calls' | 'blocks'>('calls');
  const [calls, setCalls] = useState<AdminCallItem[]>([]);
  const [blocks, setBlocks] = useState<AdminBlockItem[]>([]);
  const [callsLoading, setCallsLoading] = useState(false);

  // Sessions
  const [sessions, setSessions] = useState<AdminSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  // Settings & Prefixes
  const [prefixesDraft, setPrefixesDraft] = useState<string[]>([]);
  const [newPrefix, setNewPrefix] = useState('');
  const [previewNumber, setPreviewNumber] = useState('');
  const [savingPrefixes, setSavingPrefixes] = useState(false);
  const [configDraft, setConfigDraft] = useState<SiteConfig>({
    registrationOpen: true,
    maintenanceMode: false,
    callsEnabled: true,
    attachmentsEnabled: true,
    requirePasswordOnSignup: false,
    siteNotice: '',
  });
  const [savingConfig, setSavingConfig] = useState(false);

  // Audit logs
  const [logs, setLogs] = useState<AdminAuditLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // Trash archive
  const [trashItems, setTrashItems] = useState<AdminTrashItem[]>([]);
  const [trashUsers, setTrashUsers] = useState<AdminTrashUserSummary[]>([]);
  const [trashCounts, setTrashCounts] = useState({
    total: 0,
    messages: 0,
    threads: 0,
    calls: 0,
    usersCount: 0,
  });
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashOwnerFilter, setTrashOwnerFilter] = useState<string>('all');
  const [trashTypeFilter, setTrashTypeFilter] = useState<'all' | AdminTrashItemType>('all');
  const [trashSearch, setTrashSearch] = useState<string>('');

  // Confirm Dialog
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3200);
  }, []);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setGlobalError('');
    try {
      const data = await fetchAdminOverview(authToken);
      setOverview(data);
      setPrefixesDraft(data.allowedPrefixes);
      setConfigDraft(data.siteConfig);
      setPreviewNumber(generatePreviewNumber(data.allowedPrefixes));
    } catch (err) {
      setGlobalError(err instanceof ApiError ? err.message : 'تعذر تحميل بيانات لوحة التحكم.');
    } finally {
      setLoadingOverview(false);
    }
  }, [authToken]);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const data = await fetchAdminUsers(authToken, {
        search: userSearch.trim() || undefined,
        status: userStatusFilter !== 'all' ? userStatusFilter : undefined,
        limit: USERS_PAGE_SIZE,
        offset: usersPage * USERS_PAGE_SIZE,
      });
      setUsers(data.users);
      setUsersTotal(data.total);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب المستخدمين.', 'err');
    } finally {
      setUsersLoading(false);
    }
  }, [authToken, userSearch, userStatusFilter, usersPage, showToast]);

  const loadModeration = useCallback(async () => {
    setModLoading(true);
    try {
      if (modSubTab === 'messages') {
        const list = await fetchAdminMessages(authToken, {
          search: msgSearch.trim() || undefined,
          kind: msgKind !== 'all' ? msgKind : undefined,
        });
        setMessages(list);
      } else {
        const list = await fetchAdminThreads(authToken, threadSearch.trim());
        setThreads(list);
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب بيانات المحادثات.', 'err');
    } finally {
      setModLoading(false);
    }
  }, [authToken, modSubTab, msgSearch, msgKind, threadSearch, showToast]);

  const loadStorage = useCallback(async () => {
    setStorageLoading(true);
    try {
      const list = await fetchAdminAttachments(authToken);
      setAttachments(list);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب المرفقات.', 'err');
    } finally {
      setStorageLoading(false);
    }
  }, [authToken, showToast]);

  const loadCallsAndBlocks = useCallback(async () => {
    setCallsLoading(true);
    try {
      if (callsSubTab === 'calls') {
        const list = await fetchAdminCalls(authToken);
        setCalls(list);
      } else {
        const list = await fetchAdminBlocks(authToken);
        setBlocks(list);
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب السجل.', 'err');
    } finally {
      setCallsLoading(false);
    }
  }, [authToken, callsSubTab, showToast]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const list = await fetchAdminSessions(authToken);
      setSessions(list);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب الجلسات.', 'err');
    } finally {
      setSessionsLoading(false);
    }
  }, [authToken, showToast]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const list = await fetchAdminLogs(authToken);
      setLogs(list);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب سجل العمليات.', 'err');
    } finally {
      setLogsLoading(false);
    }
  }, [authToken, showToast]);

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    try {
      const data = await fetchAdminTrash(authToken, {
        owner: trashOwnerFilter,
        type: trashTypeFilter,
        q: trashSearch,
      });
      setTrashItems(data.items);
      setTrashUsers(data.users);
      setTrashCounts(data.counts);
      if (
        trashOwnerFilter !== 'all' &&
        !data.users.some((u) => u.ownerNumioNumber === trashOwnerFilter)
      ) {
        setTrashOwnerFilter('all');
      }
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر جلب قسم المهملات.', 'err');
    } finally {
      setTrashLoading(false);
    }
  }, [authToken, trashOwnerFilter, trashTypeFilter, trashSearch, showToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (activeTab === 'users') void loadUsers();
    if (activeTab === 'moderation') void loadModeration();
    if (activeTab === 'storage') void loadStorage();
    if (activeTab === 'calls') void loadCallsAndBlocks();
    if (activeTab === 'sessions') void loadSessions();
    if (activeTab === 'trash') void loadTrash();
    if (activeTab === 'logs') void loadLogs();
  }, [
    activeTab,
    loadUsers,
    loadModeration,
    loadStorage,
    loadCallsAndBlocks,
    loadSessions,
    loadTrash,
    loadLogs,
  ]);

  const refreshActiveTab = () => {
    void loadOverview();
    if (activeTab === 'users') void loadUsers();
    if (activeTab === 'moderation') void loadModeration();
    if (activeTab === 'storage') void loadStorage();
    if (activeTab === 'calls') void loadCallsAndBlocks();
    if (activeTab === 'sessions') void loadSessions();
    if (activeTab === 'trash') void loadTrash();
    if (activeTab === 'logs') void loadLogs();
  };

  const generateStrongPassword = () => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$';
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  };

  const handleGenerateCreateNumber = async () => {
    setGeneratingCreateNum(true);
    setCreateError('');
    try {
      const res = await generateAdminRandomNumber(authToken);
      setCreateNumber(res.numioNumber);
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : 'تعذر توليد رقم عشوائي.');
    } finally {
      setGeneratingCreateNum(false);
    }
  };

  const openCreateUserModal = () => {
    setCreateMode('custom');
    setCreateIsNamed(false);
    setCreateIsVerified(false);
    setCreateNumber('');
    setCreateDisplayName('');
    setCreateEmail('');
    setCreatePassword('');
    setShowCreatePassword(false);
    setCreateError('');
    setCreateModalOpen(true);
  };

  const handleCreateUserSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingUser) return;
    setCreateError('');

    const cleanNum = toEnglishDigits(createNumber).replace(/\D/g, '');
    if (createMode === 'custom' && !/^\d{1,20}$/.test(cleanNum)) {
      setCreateError('يرجى إدخال رقم يحتوي على أرقام (0-9) فقط — خانة واحدة على الأقل.');
      return;
    }
    if (cleanNum && !/^\d{1,20}$/.test(cleanNum)) {
      setCreateError('الرقم يجب أن يحتوي على أرقام (0-9) فقط بحد أقصى 20 خانة.');
      return;
    }
    if (createIsNamed && createDisplayName.trim().length < 2) {
      setCreateError('يرجى إدخال الاسم الرسمي للحساب (حرفين على الأقل).');
      return;
    }
    if (createPassword.length < 6) {
      setCreateError('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.');
      return;
    }
    if (!createIsNamed && createDisplayName.trim() && createDisplayName.trim().length < 2) {
      setCreateError('الاسم الظاهر يجب أن يتكون من حرفين على الأقل.');
      return;
    }

    setCreatingUser(true);
    try {
      const created = await createAdminUser(authToken, {
        mode: createMode,
        isNamedAccount: createIsNamed,
        isVerified: createIsVerified,
        ...(cleanNum ? { numioNumber: cleanNum } : {}),
        ...(createDisplayName.trim() ? { displayName: createDisplayName.trim() } : {}),
        ...(createEmail.trim() ? { email: createEmail.trim() } : {}),
        password: createPassword,
      });
      setCreateModalOpen(false);
      showToast(
        created.isNamedAccount
          ? `تم إنشاء الحساب بالاسم «${created.displayName}» بنجاح.`
          : `تم إنشاء الحساب ${created.numioNumber} بنجاح.`
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : 'تعذر إنشاء الحساب.');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleGenerateEditNumber = async () => {
    setGeneratingEditNum(true);
    try {
      const res = await generateAdminRandomNumber(authToken);
      setEditNumioNumber(res.numioNumber);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر توليد رقم عشوائي.', 'err');
    } finally {
      setGeneratingEditNum(false);
    }
  };

  const openUserInspector = (u: AdminUserItem) => {
    setSelectedUser(u);
    setEditDisplayName(u.displayName);
    setEditNumioNumber(u.numioNumber);
    setEditIsNamedAccount(Boolean(u.isNamedAccount));
    setEditIsVerified(Boolean(u.isVerified));
    setEditBanReason(u.banReason ?? '');
    setEditNewPassword('');
  };

  const handleSaveUserProfile = async () => {
    if (!selectedUser || userActionBusy) return;
    if (editIsNamedAccount && editDisplayName.trim().length < 2) {
      showToast('يجب إدخال اسم رسمي لا يقل عن حرفين للحساب بالاسم.', 'err');
      return;
    }
    setUserActionBusy(true);
    try {
      const payload: Parameters<typeof updateAdminUser>[2] = {
        displayName: editDisplayName.trim(),
        isNamedAccount: editIsNamedAccount,
        isVerified: editIsVerified,
      };
      const cleanNewNumber = toEnglishDigits(editNumioNumber).replace(/\D/g, '');
      const wantsNumberChange =
        !selectedUser.isAdmin && cleanNewNumber !== selectedUser.numioNumber;

      if (wantsNumberChange) {
        if (!/^\d{1,20}$/.test(cleanNewNumber)) {
          showToast('رقم Salmy الجديد يجب أن يحتوي على أرقام (0-9) فقط (خانة واحدة على الأقل).', 'err');
          setUserActionBusy(false);
          return;
        }
        payload.newNumioNumber = cleanNewNumber;
      }

      if (editNewPassword.trim()) {
        if (editNewPassword.trim().length < 6) {
          showToast('كلمة المرور يجب أن لا تقل عن 6 أحرف.', 'err');
          setUserActionBusy(false);
          return;
        }
        payload.newPassword = editNewPassword.trim();
      }
      const res = await updateAdminUser(authToken, selectedUser.id, payload);
      const updatedNumber = res.numioNumber ?? selectedUser.numioNumber;
      const updatedIsNamed = res.isNamedAccount ?? editIsNamedAccount;
      const updatedIsVerified = res.isVerified ?? editIsVerified;
      const oldNum = selectedUser.numioNumber;
      showToast(
        wantsNumberChange
          ? `تم تغيير رقم المستخدم إلى ${updatedNumber} بنجاح.`
          : 'تم تحديث بيانات المستخدم بنجاح.'
      );
      setEditNewPassword('');
      setEditNumioNumber(updatedNumber);
      setEditIsNamedAccount(updatedIsNamed);
      setEditIsVerified(updatedIsVerified);
      setSelectedUser((prev) =>
        prev
          ? {
              ...prev,
              numioNumber: updatedNumber,
              isNamedAccount: updatedIsNamed,
              isVerified: updatedIsVerified,
              displayName:
                wantsNumberChange &&
                editDisplayName.trim() === oldNum &&
                prev.displayName === oldNum
                  ? updatedNumber
                  : editDisplayName.trim() || prev.displayName,
              hasPassword: payload.newPassword ? true : prev.hasPassword,
              activeSessions:
                wantsNumberChange || payload.newPassword ? 0 : prev.activeSessions,
              onlineNow: wantsNumberChange || payload.newPassword ? false : prev.onlineNow,
            }
          : null
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر تحديث المستخدم.', 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleToggleBan = async (u: AdminUserItem, nextBanned: boolean, reason?: string) => {
    setUserActionBusy(true);
    try {
      await updateAdminUser(authToken, u.id, {
        isBanned: nextBanned,
        banReason: nextBanned ? (reason?.trim() || 'إيقاف من قبل الإدارة') : null,
      });
      showToast(nextBanned ? 'تم حظر المستخدم وإنهاء جلساته.' : 'تم رفع الحظر عن المستخدم.');
      setSelectedUser((prev) =>
        prev && prev.id === u.id
          ? { ...prev, isBanned: nextBanned, banReason: nextBanned ? (reason?.trim() || 'إيقاف من قبل الإدارة') : null, onlineNow: nextBanned ? false : prev.onlineNow }
          : prev
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر تغيير حالة الحظر.', 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleDisableUser2FA = async (u: AdminUserItem) => {
    setUserActionBusy(true);
    try {
      await updateAdminUser(authToken, u.id, { disableTwoFactor: true });
      showToast('تم تعطيل المصادقة الثنائية للمستخدم.');
      setSelectedUser((prev) => (prev && prev.id === u.id ? { ...prev, totpEnabled: false } : prev));
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر تعطيل 2FA.', 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleRevokeUserSessions = async (u: AdminUserItem) => {
    setUserActionBusy(true);
    try {
      await revokeAdminUserSessions(authToken, u.id);
      showToast('تم إنهاء جميع جلسات المستخدم.');
      setSelectedUser((prev) => (prev && prev.id === u.id ? { ...prev, activeSessions: 0, onlineNow: false } : prev));
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر إنهاء الجلسات.', 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleAddPrefix = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = toEnglishDigits(newPrefix).replace(/\D/g, '');
    if (!/^\d{1,3}$/.test(clean)) {
      showToast('أدخل من رقم واحد إلى 3 أرقام فقط (مثل 5 أو 05 أو 550).', 'err');
      return;
    }
    if (prefixesDraft.includes(clean)) {
      showToast(`البداية ${clean} مضافة بالفعل.`, 'err');
      return;
    }
    const next = [...prefixesDraft, clean].sort((a, b) => a.length - b.length || a.localeCompare(b));
    setPrefixesDraft(next);
    setNewPrefix('');
    setPreviewNumber(generatePreviewNumber(next));
  };

  const handleRemovePrefix = (p: string) => {
    if (prefixesDraft.length <= 1) {
      showToast('يجب الإبقاء على بداية واحدة على الأقل.', 'err');
      return;
    }
    const next = prefixesDraft.filter((item) => item !== p);
    setPrefixesDraft(next);
    setPreviewNumber(generatePreviewNumber(next));
  };

  const handleSavePrefixes = async () => {
    setSavingPrefixes(true);
    try {
      const saved = await saveAdminPrefixes(authToken, prefixesDraft);
      setPrefixesDraft(saved);
      setPreviewNumber(generatePreviewNumber(saved));
      showToast('تم حفظ بدايات الأرقام بنجاح.');
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر حفظ البدايات.', 'err');
    } finally {
      setSavingPrefixes(false);
    }
  };

  const handleSaveSiteConfig = async () => {
    setSavingConfig(true);
    try {
      const saved = await saveAdminSiteConfig(authToken, configDraft);
      setConfigDraft(saved);
      setOverview((prev) => (prev ? { ...prev, siteConfig: saved } : prev));
      showToast('تم حفظ إعدادات الموقع بنجاح.');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'تعذر حفظ الإعدادات.', 'err');
    } finally {
      setSavingConfig(false);
    }
  };

  const runConfirm = async () => {
    if (!confirmState || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
      setConfirmState(null);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'فشل تنفيذ العملية.', 'err');
    } finally {
      setConfirmBusy(false);
    }
  };

  const maxActivity = useMemo(() => {
    if (!overview?.dailyActivity?.length) return 1;
    return Math.max(
      1,
      ...overview.dailyActivity.map((d) => Math.max(d.messages, d.users))
    );
  }, [overview]);

  const maxPrefixCount = useMemo(() => {
    if (!overview?.prefixDistribution?.length) return 1;
    return Math.max(1, ...overview.prefixDistribution.map((p) => p.count));
  }, [overview]);

  const stats = overview?.stats;
  const currentTabMeta = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-[#0F172A] text-[#CBD5E1]">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#1D63ED] text-white">
            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="leading-tight">
            <p className="text-[12.5px] font-bold text-white">إدارة Salmy</p>
            <p className="text-[10px] text-[#94A3B8]">لوحة التحكم التنفيذية</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(false)}
          aria-label="إغلاق القائمة"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/10 hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2" aria-label="أقسام لوحة التحكم">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                setMobileSidebarOpen(false);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                active
                  ? 'bg-[#1D63ED] text-white'
                  : 'text-[#CBD5E1] hover:bg-white/8 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
              {item.id === 'users' && stats && stats.bannedUsers > 0 && (
                <span className="mr-auto rounded-md bg-[#EF4444]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCA5A5] tabular-nums">
                  {stats.bannedUsers}
                </span>
              )}
              {item.id === 'sessions' && stats && stats.onlineNow > 0 && (
                <span className="mr-auto inline-flex items-center gap-1 text-[10px] font-semibold text-[#6EE7B7] tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
                  {stats.onlineNow}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="shrink-0 space-y-1.5 border-t border-white/10 p-2">
        {configDraft.maintenanceMode && (
          <div className="flex items-center gap-2 rounded-lg bg-[#F59E0B]/15 px-2.5 py-1 text-[11px] font-medium text-[#FCD34D]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>وضع الصيانة مفعّل</span>
          </div>
        )}
        <button
          type="button"
          onClick={onBackToApp}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-white/12"
        >
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span>العودة إلى التطبيق</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full bg-[#F5F7FA] text-[#0D1117]" dir="rtl">
      {/* Desktop Sidebar */}
      <aside className="hidden w-[212px] shrink-0 lg:sticky lg:top-0 lg:block lg:h-[100dvh]">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-[#0D1117]/50 backdrop-blur-[1px] lg:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSidebarOpen(false);
          }}
        >
          <div className="h-full w-[236px] max-w-[82vw] shadow-2xl">
            {renderSidebarContent()}
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#E4E8EE] bg-white px-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="فتح القائمة"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E4E8EE] text-[#525D6A] hover:bg-[#F5F7FA] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-[13.5px] font-bold text-[#0D1117]">
              {currentTabMeta.label}
            </h1>
            {stats && (
              <span className="hidden items-center gap-1 rounded-md bg-[#EEF6F0] px-1.5 py-0.5 text-[11px] font-medium text-[#17693E] tabular-nums sm:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                {stats.onlineNow} متصل الآن
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={refreshActiveTab}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-[#525D6A] ${loadingOverview ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">تحديث</span>
            </button>
            <div className="hidden h-5 w-px bg-[#E4E8EE] sm:block" />
            <div className="hidden sm:block">
              <NumioLogo size="sm" />
            </div>
          </div>
        </header>

        {/* Global Toast */}
        {toast && (
          <div className="fixed bottom-5 left-5 z-50">
            <div
              role="status"
              className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-[13px] font-medium shadow-lg ${
                toast.tone === 'ok'
                  ? 'border-[#DCE6FA] bg-[#0F172A] text-white'
                  : 'border-[#F5C6C2] bg-[#B42318] text-white'
              }`}
            >
              {toast.tone === 'ok' ? (
                <Check className="h-4 w-4 text-[#60A5FA]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#FECACA]" />
              )}
              <span>{toast.text}</span>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-3 sm:p-4">
          {globalError && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#F0D4D1] bg-[#FFF5F4] px-4 py-3 text-[13px] text-[#B42318]">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 shrink-0" />
                <span>{globalError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadOverview()}
                className="shrink-0 rounded-lg border border-[#E5B8B3] bg-white px-3 py-1 text-[12px] font-medium hover:bg-[#FFF0EE]"
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {/* 1. OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* 8 KPI Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  {
                    label: 'إجمالي المستخدمين',
                    value: stats?.totalUsers ?? 0,
                    sub: `+${stats?.newUsersLast7d ?? 0} آخر 7 أيام`,
                    icon: Users,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: 'متصلون الآن',
                    value: stats?.onlineNow ?? 0,
                    sub: `${stats?.activeSessions ?? 0} جلسة نشطة`,
                    icon: Activity,
                    accent: 'text-[#17693E] bg-[#EEF6F0]',
                  },
                  {
                    label: 'إجمالي الرسائل',
                    value: stats?.totalMessages ?? 0,
                    sub: `+${stats?.newMessagesLast7d ?? 0} آخر 7 أيام`,
                    icon: MessageSquare,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: 'المكالمات المسجلة',
                    value: stats?.totalCalls ?? 0,
                    sub: `${stats?.completedCalls ?? 0} مكتملة · ${formatDuration(stats?.totalCallDurationSec ?? 0)}`,
                    icon: PhoneCall,
                    accent: 'text-[#0F766E] bg-[#ECFDF5]',
                  },
                  {
                    label: 'حجم المرفقات',
                    value: formatBytes(stats?.totalAttachmentBytes ?? 0),
                    sub: `${stats?.totalAttachments ?? 0} مرفق`,
                    icon: HardDrive,
                    accent: 'text-[#5B21B6] bg-[#F5F3FF]',
                    raw: true,
                  },
                  {
                    label: 'المصادقة الثنائية (2FA)',
                    value: stats?.usersWith2FA ?? 0,
                    sub: `${stats?.usersWithEmail ?? 0} بريد مربوط`,
                    icon: ShieldCheck,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: 'الحسابات المحظورة',
                    value: stats?.bannedUsers ?? 0,
                    sub: `${stats?.deletedMessages ?? 0} رسالة محذوفة`,
                    icon: Ban,
                    accent: 'text-[#B42318] bg-[#FFF2F0]',
                  },
                  {
                    label: 'عمليات الحظر',
                    value: stats?.totalBlocks ?? 0,
                    sub: `${stats?.totalContacts ?? 0} جهة اتصال`,
                    icon: ShieldOff,
                    accent: 'text-[#9A5800] bg-[#FFF5E8]',
                  },
                ].map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <div
                      key={kpi.label}
                      className="rounded-xl border border-[#E4E8EE] bg-white p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-medium text-[#525D6A]">
                          {kpi.label}
                        </span>
                        <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${kpi.accent}`}>
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      </div>
                      <p className="mt-2 text-[22px] font-bold leading-none text-[#0D1117] tabular-nums">
                        {loadingOverview && !overview ? '—' : kpi.raw ? kpi.value : Number(kpi.value).toLocaleString('en-US')}
                      </p>
                      <p className="mt-1.5 truncate text-[11px] text-[#687382] tabular-nums">
                        {kpi.sub}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Activity Chart + Prefix Distribution */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <section className="rounded-xl border border-[#E4E8EE] bg-white p-4 xl:col-span-8">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
                    <div>
                      <h2 className="text-[14px] font-bold text-[#0D1117]">نشاط آخر 14 يوماً</h2>
                      <p className="text-[11.5px] text-[#687382]">عدد الرسائل والمستخدمين الجدد يومياً</p>
                    </div>
                    <div className="flex items-center gap-4 text-[11.5px] text-[#525D6A]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-[#1D63ED]" />
                        رسائل
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-[#10B981]" />
                        مستخدمون جدد
                      </span>
                    </div>
                  </div>

                  {hoveredDay ? (
                    <div className="mt-2 flex items-center gap-3 text-[12px] text-[#0D1117] tabular-nums">
                      <span className="font-semibold">{formatShortDay(hoveredDay.day)}</span>
                      <span className="text-[#1D63ED]">رسائل: {hoveredDay.messages}</span>
                      <span className="text-[#059669]">مستخدمون: {hoveredDay.users}</span>
                    </div>
                  ) : (
                    <div className="mt-2 h-[18px] text-[11.5px] text-[#687382]">
                      مرّر فوق الأعمدة لعرض التفاصيل اليومية
                    </div>
                  )}

                  <div className="mt-3 flex h-[180px] items-end gap-1.5 border-b border-[#EEF1F5] pb-2 pt-4">
                    {(overview?.dailyActivity ?? []).map((item) => {
                      const msgPct = Math.max(3, Math.round((item.messages / maxActivity) * 100));
                      const userPct = item.users > 0 ? Math.max(5, Math.round((item.users / maxActivity) * 100)) : 2;
                      return (
                        <div
                          key={item.day}
                          onMouseEnter={() => setHoveredDay(item)}
                          onMouseLeave={() => setHoveredDay(null)}
                          className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                        >
                          <div className="flex h-full w-full items-end justify-center gap-0.5">
                            <div
                              style={{ height: `${msgPct}%` }}
                              className="w-full max-w-[14px] rounded-t-sm bg-[#1D63ED]/85 transition-colors group-hover:bg-[#1D63ED]"
                              title={`${item.messages} رسالة`}
                            />
                            <div
                              style={{ height: `${userPct}%` }}
                              className="w-full max-w-[10px] rounded-t-sm bg-[#10B981]/85 transition-colors group-hover:bg-[#059669]"
                              title={`${item.users} مستخدم`}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {!overview?.dailyActivity?.length && (
                      <div className="flex h-full w-full items-center justify-center text-[12.5px] text-[#687382]">
                        لا توجد بيانات نشاط بعد
                      </div>
                    )}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[#687382] tabular-nums">
                    {(overview?.dailyActivity ?? [])
                      .filter((_, idx, arr) => idx === 0 || idx === arr.length - 1 || idx % 3 === 0)
                      .map((item) => (
                        <span key={item.day}>{formatShortDay(item.day)}</span>
                      ))}
                  </div>
                </section>

                <section className="rounded-xl border border-[#E4E8EE] bg-white p-4 xl:col-span-4">
                  <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-3">
                    <div>
                      <h2 className="text-[14px] font-bold text-[#0D1117]">توزيع بدايات الأرقام</h2>
                      <p className="text-[11.5px] text-[#687382]">عدد الحسابات لكل بادئة</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      إدارة
                    </button>
                  </div>

                  <div className="mt-3 space-y-2.5">
                    {(overview?.prefixDistribution ?? []).map((row) => {
                      const pct = Math.max(4, Math.round((row.count / maxPrefixCount) * 100));
                      return (
                        <div key={row.prefix} className="space-y-1">
                          <div className="flex items-center justify-between text-[12px] tabular-nums">
                            <span dir="ltr" className="font-semibold text-[#0D1117]">
                              {row.prefix}{'•'.repeat(Math.max(0, 11 - row.prefix.length))}
                            </span>
                            <span className="text-[#525D6A]">{row.count} حساب</span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-[#EEF1F5]">
                            <div
                              style={{ width: `${pct}%` }}
                              className="h-full rounded-full bg-[#1D63ED]"
                            />
                          </div>
                        </div>
                      );
                    })}
                    {!overview?.prefixDistribution?.length && (
                      <p className="py-8 text-center text-[12.5px] text-[#687382]">لا توجد حسابات بعد</p>
                    )}
                  </div>
                </section>
              </div>

              {/* Recent Users & Recent Logs */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <section className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white xl:col-span-7">
                  <div className="flex items-center justify-between border-b border-[#EEF1F5] px-4 py-3">
                    <h2 className="text-[14px] font-bold text-[#0D1117]">أحدث المستخدمين</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('users')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      عرض الكل
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2 font-medium">الرقم</th>
                          <th className="px-4 py-2 font-medium">الاسم</th>
                          <th className="px-4 py-2 font-medium">الحماية</th>
                          <th className="px-4 py-2 font-medium">تاريخ التسجيل</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F5]">
                        {(overview?.recentUsers ?? []).map((u) => (
                          <tr key={u.id} className="hover:bg-[#FAFBFD]">
                            <td className="px-4 py-2.5 font-semibold text-[#0D1117] tabular-nums" dir="ltr">
                              {u.numioNumber}
                            </td>
                            <td className="px-4 py-2.5">
                              <span className="text-[#0D1117]">{u.displayName}</span>
                              {u.isAdmin && (
                                <span className="mr-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                  أدمن
                                </span>
                              )}
                              {u.isBanned && (
                                <span className="mr-1.5 rounded bg-[#FFF2F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#B42318]">
                                  محظور
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-[11.5px] text-[#525D6A]">
                              {u.totpEnabled ? '2FA مفعّل' : u.hasEmail ? 'بريد مربوط' : u.hasPassword ? 'كلمة مرور' : 'بدون حماية'}
                            </td>
                            <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                              {formatDateTime(u.createdAt)}
                            </td>
                          </tr>
                        ))}
                        {!overview?.recentUsers?.length && (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-[#687382]">
                              لا يوجد مستخدمون مسجلون حالياً
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="rounded-xl border border-[#E4E8EE] bg-white xl:col-span-5">
                  <div className="flex items-center justify-between border-b border-[#EEF1F5] px-4 py-3">
                    <h2 className="text-[14px] font-bold text-[#0D1117]">آخر العمليات الإدارية</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('logs')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      السجل الكامل
                    </button>
                  </div>
                  <div className="divide-y divide-[#EEF1F5]">
                    {(overview?.recentLogs ?? []).slice(0, 6).map((log) => (
                      <div key={log.id} className="px-4 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[#0D1117]">
                            {actionLabel(log.action)}
                          </span>
                          <span className="text-[11px] text-[#687382] tabular-nums">
                            {formatDateTime(log.createdAt)}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11.5px] text-[#525D6A]">
                          {log.target ? `${log.target} · ` : ''}
                          {log.details || log.actorLabel}
                        </p>
                      </div>
                    ))}
                    {!overview?.recentLogs?.length && (
                      <p className="px-4 py-8 text-center text-[12.5px] text-[#687382]">
                        لا توجد عمليات مسجلة بعد
                      </p>
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* 2. USERS */}
          {activeTab === 'users' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E4E8EE] bg-white p-3.5">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setUsersPage(0);
                    void loadUsers();
                  }}
                  className="relative w-full max-w-sm"
                >
                  <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687382]" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="ابحث بالرقم أو الاسم أو البريد..."
                    className="h-9 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pl-3 pr-9 text-[13px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </form>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#F5F7FA] p-1">
                    {[
                      { id: 'all', label: 'الكل' },
                      { id: 'active', label: 'نشط' },
                      { id: 'verified', label: 'موثّق' },
                      { id: 'named', label: 'بالاسم' },
                      { id: 'banned', label: 'محظور' },
                      { id: 'email', label: 'بريد مربوط' },
                      { id: '2fa', label: '2FA' },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          setUserStatusFilter(f.id);
                          setUsersPage(0);
                        }}
                        className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                          userStatusFilter === f.id
                            ? 'bg-white text-[#0D1117] shadow-xs'
                            : 'text-[#525D6A] hover:text-[#0D1117]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={openCreateUserModal}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#1D63ED] px-3.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
                  >
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    <span>إنشاء حساب</span>
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">المستخدم</th>
                        <th className="px-4 py-2.5 font-medium">البريد</th>
                        <th className="px-4 py-2.5 font-medium">الحالة</th>
                        <th className="px-4 py-2.5 font-medium">الرسائل</th>
                        <th className="px-4 py-2.5 font-medium">الجلسات</th>
                        <th className="px-4 py-2.5 font-medium">آخر نشاط</th>
                        <th className="px-4 py-2.5 font-medium text-left">إدارة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F5]">
                      {users.map((u) => (
                        <tr key={u.id} className="hover:bg-[#FAFBFD]">
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  u.isBanned ? 'bg-[#EF4444]' : u.onlineNow ? 'bg-[#22C55E]' : 'bg-[#CBD5E1]'
                                }`}
                              />
                              <div>
                                <p className="flex flex-wrap items-center gap-1 font-semibold text-[#0D1117]">
                                  <span>{u.displayName}</span>
                                  {u.isVerified && <VerifiedBadge size="xs" />}
                                  {u.isNamedAccount && (
                                    <span className="mr-1.5 inline-flex items-center gap-0.5 rounded bg-[#F5F3FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#6D28D9]">
                                      <AtSign className="h-2.5 w-2.5" aria-hidden="true" />
                                      بالاسم
                                    </span>
                                  )}
                                  {u.isAdmin && (
                                    <span className="mr-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                      أدمن
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11.5px] text-[#687382] tabular-nums" dir="ltr">
                                  {u.numioNumber}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-[#525D6A]" dir="ltr">
                            {u.email || '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1">
                              {u.isBanned ? (
                                <span className="rounded bg-[#FFF2F0] px-1.5 py-0.5 text-[11px] font-medium text-[#B42318]">
                                  محظور
                                </span>
                              ) : (
                                <span className="rounded bg-[#EEF6F0] px-1.5 py-0.5 text-[11px] font-medium text-[#17693E]">
                                  نشط
                                </span>
                              )}
                              {u.totpEnabled && (
                                <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1D63ED]">
                                  2FA
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-[#0D1117] tabular-nums">{u.sentMessages}</td>
                          <td className="px-4 py-2.5 text-[#0D1117] tabular-nums">{u.activeSessions}</td>
                          <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                            {formatDateTime(u.lastActiveAt || u.createdAt)}
                          </td>
                          <td className="px-4 py-2.5 text-left">
                            <button
                              type="button"
                              onClick={() => openUserInspector(u)}
                              className="inline-flex h-7 items-center rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                            >
                              إدارة
                            </button>
                          </td>
                        </tr>
                      ))}
                      {!usersLoading && users.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-[#687382]">
                            لا يوجد مستخدمون مطابقون للبحث
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between border-t border-[#EEF1F5] bg-[#FAFBFD] px-4 py-2.5 text-[12px] text-[#525D6A]">
                  <span className="tabular-nums">
                    إجمالي النتائج: <strong className="text-[#0D1117]">{usersTotal}</strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={usersPage === 0}
                      onClick={() => setUsersPage((p) => Math.max(0, p - 1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white disabled:opacity-40"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                    <span className="px-2 tabular-nums">صفحة {usersPage + 1}</span>
                    <button
                      type="button"
                      disabled={(usersPage + 1) * USERS_PAGE_SIZE >= usersTotal}
                      onClick={() => setUsersPage((p) => p + 1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white disabled:opacity-40"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 3. MODERATION */}
          {activeTab === 'moderation' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E4E8EE] bg-white p-3.5">
                <div className="flex items-center gap-1 rounded-lg bg-[#F5F7FA] p-1">
                  <button
                    type="button"
                    onClick={() => setModSubTab('messages')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      modSubTab === 'messages' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    الرسائل
                  </button>
                  <button
                    type="button"
                    onClick={() => setModSubTab('threads')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      modSubTab === 'threads' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    المحادثات
                  </button>
                </div>

                {modSubTab === 'messages' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void loadModeration();
                      }}
                      className="relative"
                    >
                      <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687382]" />
                      <input
                        type="text"
                        value={msgSearch}
                        onChange={(e) => setMsgSearch(e.target.value)}
                        placeholder="بحث في نص الرسائل أو الرقم..."
                        className="h-8.5 w-56 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pl-3 pr-8 text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                      />
                    </form>
                    <select
                      value={msgKind}
                      onChange={(e) => setMsgKind(e.target.value)}
                      aria-label="نوع الرسالة"
                      className="h-8.5 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12.5px] text-[#0D1117]"
                    >
                      <option value="all">جميع الأنواع</option>
                      <option value="text">نص فقط</option>
                      <option value="image">صور</option>
                      <option value="file">ملفات</option>
                      <option value="audio">صوتيات</option>
                      <option value="deleted">محذوفة</option>
                    </select>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void loadModeration();
                    }}
                    className="relative"
                  >
                    <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687382]" />
                    <input
                      type="text"
                      value={threadSearch}
                      onChange={(e) => setThreadSearch(e.target.value)}
                      placeholder="بحث باسم المحادثة أو الرقم..."
                      className="h-8.5 w-60 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pl-3 pr-8 text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                    />
                  </form>
                )}
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                {modSubTab === 'messages' ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">المرسل / الطرف</th>
                          <th className="px-4 py-2.5 font-medium">المحتوى</th>
                          <th className="px-4 py-2.5 font-medium">المرفق</th>
                          <th className="px-4 py-2.5 font-medium">التاريخ</th>
                          <th className="px-4 py-2.5 font-medium text-left">إجراء</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F5]">
                        {messages.map((m) => (
                          <tr key={m.id} className="hover:bg-[#FAFBFD]">
                            <td className="px-4 py-2.5">
                              <p className="font-medium text-[#0D1117] tabular-nums" dir="ltr">
                                {m.ownerNumber}
                              </p>
                              <p className="text-[11px] text-[#687382]">{m.threadName}</p>
                            </td>
                            <td className="max-w-[360px] px-4 py-2.5">
                              {m.deletedForAll ? (
                                <span className="italic text-[#687382]">تم حذف هذه الرسالة</span>
                              ) : (
                                <p className="truncate text-[#0D1117]">{m.body || '—'}</p>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-[11.5px] text-[#525D6A]">
                              {m.attKind ? `${m.attKind}: ${m.attName || ''}` : '—'}
                            </td>
                            <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                              {formatDateTime(m.createdAt)}
                            </td>
                            <td className="px-4 py-2.5 text-left">
                              {!m.deletedForAll && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmState({
                                      title: 'حذف الرسالة لدى الجميع',
                                      description: 'سيتم إخفاء محتوى هذه الرسالة لدى جميع الأطراف بشكل دائم.',
                                      confirmLabel: 'حذف الرسالة',
                                      danger: true,
                                      onConfirm: async () => {
                                        await deleteAdminMessage(authToken, m.id);
                                        showToast('تم حذف الرسالة بنجاح.');
                                        void loadModeration();
                                        void loadOverview();
                                      },
                                    })
                                  }
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#F0D4D1] text-[#C0362C] hover:bg-[#FFF5F4]"
                                  title="حذف الرسالة"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                        {!modLoading && messages.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                              لا توجد رسائل مطابقة
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">المحادثة</th>
                          <th className="px-4 py-2.5 font-medium">المالك</th>
                          <th className="px-4 py-2.5 font-medium">الطرف الآخر</th>
                          <th className="px-4 py-2.5 font-medium">الرسائل</th>
                          <th className="px-4 py-2.5 font-medium">آخر رسالة</th>
                          <th className="px-4 py-2.5 font-medium text-left">إجراء</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F5]">
                        {threads.map((t) => (
                          <tr key={t.id} className="hover:bg-[#FAFBFD]">
                            <td className="px-4 py-2.5 font-medium text-[#0D1117]">
                              <span className="inline-flex items-center gap-1.5">
                                {t.name}
                                {t.hasPin && <Pin className="h-3 w-3 text-[#1D63ED]" />}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-[#525D6A] tabular-nums" dir="ltr">
                              {t.ownerNumber}
                            </td>
                            <td className="px-4 py-2.5 text-[#525D6A] tabular-nums" dir="ltr">
                              {t.peerNumber || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-[#0D1117] tabular-nums">{t.messagesCount}</td>
                            <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                              {formatDateTime(t.lastMessageAt || t.createdAt)}
                            </td>
                            <td className="px-4 py-2.5 text-left">
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: 'حذف المحادثة نهائياً',
                                    description: `سيتم حذف المحادثة "${t.name}" وجميع رسائلها لدى مالكها.`,
                                    confirmLabel: 'حذف المحادثة',
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteAdminThread(authToken, t.id);
                                      showToast('تم حذف المحادثة.');
                                      void loadModeration();
                                      void loadOverview();
                                    },
                                  })
                                }
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#F0D4D1] text-[#C0362C] hover:bg-[#FFF5F4]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                        {!modLoading && threads.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-4 py-10 text-center text-[#687382]">
                              لا توجد محادثات مطابقة
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. STORAGE */}
          {activeTab === 'storage' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  { label: 'الصور', value: stats?.imagesCount ?? 0, icon: ImageIcon, tone: 'text-[#1D63ED] bg-[#EEF4FF]' },
                  { label: 'الملفات', value: stats?.filesCount ?? 0, icon: FileText, tone: 'text-[#0F766E] bg-[#ECFDF5]' },
                  { label: 'الصوتيات', value: stats?.audioCount ?? 0, icon: FileAudio, tone: 'text-[#5B21B6] bg-[#F5F3FF]' },
                  { label: 'إجمالي الحجم', value: formatBytes(stats?.totalAttachmentBytes ?? 0), icon: HardDrive, tone: 'text-[#0D1117] bg-[#F1F5F9]', raw: true },
                ].map((c) => {
                  const Icon = c.icon;
                  return (
                    <div key={c.label} className="rounded-xl border border-[#E4E8EE] bg-white p-3.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] text-[#525D6A]">{c.label}</span>
                        <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${c.tone}`}>
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                      </div>
                      <p className="mt-2 text-[20px] font-bold text-[#0D1117] tabular-nums">
                        {c.raw ? c.value : Number(c.value).toLocaleString('en-US')}
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">الملف</th>
                        <th className="px-4 py-2.5 font-medium">النوع</th>
                        <th className="px-4 py-2.5 font-medium">الحجم</th>
                        <th className="px-4 py-2.5 font-medium">المالك</th>
                        <th className="px-4 py-2.5 font-medium">التاريخ</th>
                        <th className="px-4 py-2.5 font-medium text-left">حذف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F5]">
                      {attachments.map((att) => (
                        <tr key={att.id} className="hover:bg-[#FAFBFD]">
                          <td className="max-w-[260px] truncate px-4 py-2.5 font-medium text-[#0D1117]" dir="auto">
                            {att.name}
                          </td>
                          <td className="px-4 py-2.5 text-[#525D6A]">{att.kind}</td>
                          <td className="px-4 py-2.5 text-[#0D1117] tabular-nums" dir="ltr">
                            {formatBytes(att.sizeBytes)}
                          </td>
                          <td className="px-4 py-2.5 text-[#525D6A] tabular-nums" dir="ltr">
                            {att.ownerNumber}
                          </td>
                          <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                            {formatDateTime(att.createdAt)}
                          </td>
                          <td className="px-4 py-2.5 text-left">
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  title: 'حذف المرفق نهائياً',
                                  description: `سيتم حذف "${att.name}" من قاعدة البيانات بشكل دائم.`,
                                  confirmLabel: 'حذف المرفق',
                                  danger: true,
                                  onConfirm: async () => {
                                    await deleteAdminAttachment(authToken, att.id);
                                    showToast('تم حذف المرفق بنجاح.');
                                    void loadStorage();
                                    void loadOverview();
                                  },
                                })
                              }
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#F0D4D1] text-[#C0362C] hover:bg-[#FFF5F4]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {!storageLoading && attachments.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-10 text-center text-[#687382]">
                            لا توجد مرفقات مخزنة حالياً
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 5. CALLS & BLOCKS */}
          {activeTab === 'calls' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-[#E4E8EE] bg-white p-3.5">
                <div className="flex items-center gap-1 rounded-lg bg-[#F5F7FA] p-1">
                  <button
                    type="button"
                    onClick={() => setCallsSubTab('calls')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      callsSubTab === 'calls' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    سجل المكالمات ({stats?.totalCalls ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCallsSubTab('blocks')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      callsSubTab === 'blocks' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    عمليات الحظر ({stats?.totalBlocks ?? 0})
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                {callsSubTab === 'calls' ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">النوع</th>
                          <th className="px-4 py-2.5 font-medium">المتصل</th>
                          <th className="px-4 py-2.5 font-medium">المستقبل</th>
                          <th className="px-4 py-2.5 font-medium">الحالة</th>
                          <th className="px-4 py-2.5 font-medium">المدة</th>
                          <th className="px-4 py-2.5 font-medium">التاريخ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F5]">
                        {calls.map((c) => {
                          const st = callStatusLabel(c.status);
                          return (
                            <tr key={c.id} className="hover:bg-[#FAFBFD]">
                              <td className="px-4 py-2.5">
                                <span className="inline-flex items-center gap-1.5 text-[#0D1117]">
                                  {c.callType === 'video' ? (
                                    <Video className="h-3.5 w-3.5 text-[#1D63ED]" />
                                  ) : (
                                    <Phone className="h-3.5 w-3.5 text-[#0F766E]" />
                                  )}
                                  {c.callType === 'video' ? 'فيديو' : 'صوتية'}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 font-medium text-[#0D1117] tabular-nums" dir="ltr">
                                {c.callerNumber}
                              </td>
                              <td className="px-4 py-2.5 font-medium text-[#0D1117] tabular-nums" dir="ltr">
                                {c.calleeNumber}
                              </td>
                              <td className="px-4 py-2.5">
                                <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${st.tone}`}>
                                  {st.text}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 text-[#525D6A] tabular-nums" dir="ltr">
                                {formatDuration(c.durationSec)}
                              </td>
                              <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                                {formatDateTime(c.createdAt)}
                              </td>
                            </tr>
                          );
                        })}
                        {!callsLoading && calls.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-4 py-10 text-center text-[#687382]">
                              لا توجد مكالمات مسجلة بعد
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">الحاظر</th>
                          <th className="px-4 py-2.5 font-medium">المحظور</th>
                          <th className="px-4 py-2.5 font-medium">ملاحظة</th>
                          <th className="px-4 py-2.5 font-medium">التاريخ</th>
                          <th className="px-4 py-2.5 font-medium text-left">إلغاء</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF1F5]">
                        {blocks.map((b) => (
                          <tr key={b.id} className="hover:bg-[#FAFBFD]">
                            <td className="px-4 py-2.5 font-medium text-[#0D1117] tabular-nums" dir="ltr">
                              {b.blockerNumber}
                            </td>
                            <td className="px-4 py-2.5 font-medium text-[#B42318] tabular-nums" dir="ltr">
                              {b.blockedNumber}
                            </td>
                            <td className="px-4 py-2.5 text-[#525D6A]">{b.label || '—'}</td>
                            <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                              {formatDateTime(b.createdAt)}
                            </td>
                            <td className="px-4 py-2.5 text-left">
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: 'إلغاء الحظر',
                                    description: `إزالة الحظر بين ${b.blockerNumber} و ${b.blockedNumber}؟`,
                                    confirmLabel: 'إزالة الحظر',
                                    onConfirm: async () => {
                                      await deleteAdminBlock(authToken, b.id);
                                      showToast('تم رفع الحظر.');
                                      void loadCallsAndBlocks();
                                      void loadOverview();
                                    },
                                  })
                                }
                                className="rounded-lg border border-[#DCE2EA] px-2.5 py-1 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                              >
                                رفع الحظر
                              </button>
                            </td>
                          </tr>
                        ))}
                        {!callsLoading && blocks.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                              لا توجد عمليات حظر حالياً
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 6. SESSIONS */}
          {activeTab === 'sessions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E4E8EE] bg-white p-3.5">
                <p className="text-[13px] text-[#525D6A] tabular-nums">
                  إجمالي الجلسات النشطة: <strong className="text-[#0D1117]">{sessions.length}</strong>
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'إنهاء جميع الجلسات الأخرى',
                      description: 'سيتم تسجيل خروج جميع المستخدمين الآخرين فوراً مع بقاء جلستك الحالية نشطة.',
                      confirmLabel: 'إنهاء الجلسات',
                      danger: true,
                      onConfirm: async () => {
                        await revokeAllAdminSessions(authToken);
                        showToast('تم إنهاء جميع الجلسات الأخرى.');
                        void loadSessions();
                        void loadOverview();
                      },
                    })
                  }
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-3 text-[12.5px] font-medium text-[#B42318] hover:bg-[#FFEAE7]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>إنهاء جميع الجلسات الأخرى</span>
                </button>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">المستخدم</th>
                        <th className="px-4 py-2.5 font-medium">الحالة</th>
                        <th className="px-4 py-2.5 font-medium">آخر نشاط</th>
                        <th className="px-4 py-2.5 font-medium">بدء الجلسة</th>
                        <th className="px-4 py-2.5 font-medium text-left">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F5]">
                      {sessions.map((s) => (
                        <tr key={s.id} className="hover:bg-[#FAFBFD]">
                          <td className="px-4 py-2.5">
                            <p className="font-semibold text-[#0D1117]">
                              {s.displayName}
                              {s.isCurrent && (
                                <span className="mr-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                  جلستك
                                </span>
                              )}
                            </p>
                            <p className="text-[11.5px] text-[#687382] tabular-nums" dir="ltr">
                              {s.numioNumber}
                            </p>
                          </td>
                          <td className="px-4 py-2.5">
                            {s.onlineNow ? (
                              <span className="inline-flex items-center gap-1 rounded bg-[#EEF6F0] px-2 py-0.5 text-[11px] font-medium text-[#17693E]">
                                <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                                متصل
                              </span>
                            ) : (
                              <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[11px] text-[#525D6A]">
                                غير متصل
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-[#525D6A] tabular-nums">
                            {formatDateTime(s.lastActiveAt)}
                          </td>
                          <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                            {formatDateTime(s.createdAt)}
                          </td>
                          <td className="px-4 py-2.5 text-left">
                            {!s.isCurrent && (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: 'إنهاء الجلسة',
                                    description: `تسجيل خروج ${s.displayName} (${s.numioNumber}) من هذا الجهاز؟`,
                                    confirmLabel: 'إنهاء',
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteAdminSession(authToken, s.id);
                                      showToast('تم إنهاء الجلسة.');
                                      void loadSessions();
                                      void loadOverview();
                                    },
                                  })
                                }
                                className="rounded-lg border border-[#F0D4D1] px-2.5 py-1 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                              >
                                إنهاء
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {!sessionsLoading && sessions.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                            لا توجد جلسات نشطة حالياً
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 7. PREFIXES & SITE SETTINGS */}
          {activeTab === 'settings' && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Prefixes */}
              <section className="rounded-xl border border-[#E4E8EE] bg-white p-5 lg:col-span-6">
                <div className="flex items-center gap-2 border-b border-[#EEF1F5] pb-3">
                  <Hash className="h-4 w-4 text-[#1D63ED]" />
                  <div>
                    <h2 className="text-[14.5px] font-bold text-[#0D1117]">بدايات الأرقام المسموحة</h2>
                    <p className="text-[12px] text-[#687382]">
                      الأرقام الجديدة تُولَّد حصراً باستخدام هذه البادئات (خانة واحدة أو خانتين أو 3 خانات).
                    </p>
                  </div>
                </div>

                <form onSubmit={handleAddPrefix} className="mt-4 flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    maxLength={3}
                    value={newPrefix}
                    onChange={(e) => setNewPrefix(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 3))}
                    placeholder="550"
                    className="h-9.5 w-28 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] text-center text-[15px] font-bold tracking-[0.12em] tabular-nums focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="inline-flex h-9.5 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3.5 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                  >
                    <Plus className="h-4 w-4 text-[#1D63ED]" />
                    إضافة بادئة
                  </button>
                </form>

                <div className="mt-4 flex flex-wrap gap-2">
                  {prefixesDraft.map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE6FA] bg-[#F4F8FF] px-3 py-1.5 text-[13px] font-bold text-[#0D1117] tabular-nums"
                      dir="ltr"
                    >
                      <span>{p}</span>
                      <button
                        type="button"
                        onClick={() => handleRemovePrefix(p)}
                        aria-label={`حذف البداية ${p}`}
                        className="text-[#687382] hover:text-[#C0362C]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="mt-5 flex items-center justify-between rounded-xl border border-[#E4E8EE] bg-[#FAFBFD] px-4 py-3">
                  <div>
                    <p className="text-[11px] text-[#687382]">معاينة رقم عشوائي جديد</p>
                    <p dir="ltr" className="text-[18px] font-bold tracking-[0.06em] text-[#0D1117] tabular-nums">
                      {previewNumber || '01000000000'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewNumber(generatePreviewNumber(prefixesDraft))}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white text-[#525D6A] hover:text-[#0D1117]"
                    title="توليد معاينة جديدة"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={savingPrefixes}
                  onClick={() => void handleSavePrefixes()}
                  className="mt-4 h-9.5 w-full rounded-lg bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
                >
                  {savingPrefixes ? 'جاري الحفظ...' : 'حفظ بدايات الأرقام'}
                </button>
              </section>

              {/* Site-wide settings */}
              <section className="rounded-xl border border-[#E4E8EE] bg-white p-5 lg:col-span-6">
                <div className="flex items-center gap-2 border-b border-[#EEF1F5] pb-3">
                  <Settings className="h-4 w-4 text-[#1D63ED]" />
                  <div>
                    <h2 className="text-[14.5px] font-bold text-[#0D1117]">إعدادات الموقع العامة</h2>
                    <p className="text-[12px] text-[#687382]">تحكم فوري بالمزايا وسياسات التسجيل والصيانة.</p>
                  </div>
                </div>

                <div className="mt-3 divide-y divide-[#EEF1F5]">
                  {[
                    {
                      key: 'registrationOpen' as const,
                      title: 'فتح التسجيل الجديد',
                      desc: 'السماح للمستخدمين الجدد بإنشاء أرقام Salmy.',
                    },
                    {
                      key: 'requirePasswordOnSignup' as const,
                      title: 'إلزام كلمة المرور عند التسجيل',
                      desc: 'منع تخطي خطوة كلمة المرور للحسابات الجديدة.',
                    },
                    {
                      key: 'callsEnabled' as const,
                      title: 'تفعيل المكالمات الصوتية والفيديو',
                      desc: 'إيقافها يمنع بدء أي مكالمات جديدة عبر الخادم.',
                    },
                    {
                      key: 'attachmentsEnabled' as const,
                      title: 'تفعيل رفع المرفقات',
                      desc: 'الصور والملفات والتسجيلات الصوتية داخل المحادثات.',
                    },
                    {
                      key: 'maintenanceMode' as const,
                      title: 'وضع الصيانة',
                      desc: 'إخفاء الموقع عن الزوار وإبقاء الدخول متاحاً للإدارة فقط.',
                    },
                  ].map((item) => (
                    <div key={item.key} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <p className="text-[13px] font-semibold text-[#0D1117]">{item.title}</p>
                        <p className="text-[11.5px] text-[#687382]">{item.desc}</p>
                      </div>
                      <ToggleSwitch
                        label={item.title}
                        checked={configDraft[item.key]}
                        onChange={(next) =>
                          setConfigDraft((prev) => ({ ...prev, [item.key]: next }))
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-4">
                  <label htmlFor="admin-site-notice" className="mb-1.5 block text-[12.5px] font-semibold text-[#0D1117]">
                    شريط تنبيه عام للمستخدمين (اختياري)
                  </label>
                  <input
                    id="admin-site-notice"
                    type="text"
                    maxLength={240}
                    value={configDraft.siteNotice}
                    onChange={(e) => setConfigDraft((prev) => ({ ...prev, siteNotice: e.target.value }))}
                    placeholder="مثال: تحديث جديد للمكالمات متاح الآن..."
                    className="h-9.5 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[13px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void handleSaveSiteConfig()}
                  className="mt-4 h-9.5 w-full rounded-lg bg-[#0F172A] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1E293B] disabled:opacity-60"
                >
                  {savingConfig ? 'جاري الحفظ...' : 'حفظ إعدادات الموقع'}
                </button>
              </section>
            </div>
          )}

          {/* 8. AUDIT LOGS */}
          {activeTab === 'logs' && (
            <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-right text-[12.5px]">
                  <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">الإجراء</th>
                      <th className="px-4 py-2.5 font-medium">الهدف</th>
                      <th className="px-4 py-2.5 font-medium">التفاصيل</th>
                      <th className="px-4 py-2.5 font-medium">المنفّذ</th>
                      <th className="px-4 py-2.5 font-medium">الوقت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF1F5]">
                    {logs.map((l) => (
                      <tr key={l.id} className="hover:bg-[#FAFBFD]">
                        <td className="px-4 py-2.5 font-semibold text-[#0D1117]">
                          {actionLabel(l.action)}
                        </td>
                        <td className="px-4 py-2.5 text-[#525D6A] tabular-nums" dir="ltr">
                          {l.target || '—'}
                        </td>
                        <td className="max-w-[340px] truncate px-4 py-2.5 text-[#525D6A]">
                          {l.details || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-[#687382]">{l.actorLabel}</td>
                        <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                          {formatDateTime(l.createdAt)}
                        </td>
                      </tr>
                    ))}
                    {!logsLoading && logs.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                          لا توجد عمليات مسجلة بعد
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'sharding' && (
            <AdminShardingSection authToken={authToken} onToast={showToast} />
          )}

          {activeTab === 'trash' && (
            <AdminTrashSection
              authToken={authToken}
              items={trashItems}
              users={trashUsers}
              counts={trashCounts}
              loading={trashLoading}
              ownerFilter={trashOwnerFilter}
              typeFilter={trashTypeFilter}
              searchQuery={trashSearch}
              onOwnerFilterChange={setTrashOwnerFilter}
              onTypeFilterChange={setTrashTypeFilter}
              onSearchQueryChange={setTrashSearch}
              onRefresh={() => void loadTrash()}
              onDeleteItem={async (id) => {
                await deleteAdminTrashItem(authToken, id);
                showToast('تم حذف العنصر نهائياً من المهملات.');
                await loadTrash();
              }}
              onClearUser={async (ownerNumioNumber) => {
                const res = await clearAdminTrash(authToken, { owner: ownerNumioNumber });
                showToast(`تم حذف ${res.deletedCount} عنصر نهائياً.`);
                if (trashOwnerFilter === ownerNumioNumber) setTrashOwnerFilter('all');
                await loadTrash();
                return res.deletedCount;
              }}
              onClearAll={async () => {
                const res = await clearAdminTrash(authToken, { all: true });
                showToast(`تم إفراغ المهملات (${res.deletedCount} عنصر).`);
                setTrashOwnerFilter('all');
                await loadTrash();
                return res.deletedCount;
              }}
              onRequestConfirm={(state) => setConfirmState(state)}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* User Inspector Modal */}
      {selectedUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/45 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedUser(null);
          }}
        >
          <div className="w-full max-w-[480px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#EEF1F5] px-5 py-3.5">
              <div>
                <h2 className="flex items-center gap-1.5 text-[15px] font-bold text-[#0D1117]">
                  <span>{selectedUser.displayName}</span>
                  {selectedUser.isVerified && <VerifiedBadge size="sm" />}
                </h2>
                <p dir="ltr" className="text-right text-[12px] text-[#687382] tabular-nums">
                  {selectedUser.numioNumber}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-[#F5F7FA] p-2.5">
                  <p className="text-[16px] font-bold text-[#0D1117] tabular-nums">{selectedUser.sentMessages}</p>
                  <p className="text-[11px] text-[#687382]">رسالة</p>
                </div>
                <div className="rounded-lg bg-[#F5F7FA] p-2.5">
                  <p className="text-[16px] font-bold text-[#0D1117] tabular-nums">{selectedUser.contactsCount}</p>
                  <p className="text-[11px] text-[#687382]">جهة اتصال</p>
                </div>
                <div className="rounded-lg bg-[#F5F7FA] p-2.5">
                  <p className="text-[16px] font-bold text-[#0D1117] tabular-nums">{selectedUser.activeSessions}</p>
                  <p className="text-[11px] text-[#687382]">جلسة</p>
                </div>
              </div>

              <div className="space-y-3 border-t border-[#EEF1F5] pt-4">
                {!selectedUser.isAdmin && (
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                      رقم Salmy (أرقام 0-9)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        dir="ltr"
                        inputMode="numeric"
                        maxLength={20}
                        value={editNumioNumber}
                        onChange={(e) =>
                          setEditNumioNumber(
                            toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 20)
                          )
                        }
                        placeholder="مثال: 1 أو 550 أو 01234567890"
                        className="h-9.5 flex-1 rounded-lg border border-[#DCE2EA] px-3 text-left text-[13px] font-medium tracking-wider tabular-nums focus:border-[#1D63ED] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={generatingEditNum || userActionBusy}
                        onClick={() => void handleGenerateEditNumber()}
                        title="توليد رقم عشوائي متاح"
                        className="inline-flex h-9.5 shrink-0 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50"
                      >
                        <Dices
                          className={`h-3.5 w-3.5 ${generatingEditNum ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>عشوائي</span>
                      </button>
                    </div>
                    {toEnglishDigits(editNumioNumber).replace(/\D/g, '') !==
                      selectedUser.numioNumber && (
                      <p className="mt-1 text-[11px] text-[#1D4ED8]">
                        سيتم تحديث الرقم في جهات الاتصال والمحادثات والحظر وإنهاء الجلسات القديمة تلقائياً.
                      </p>
                    )}
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    {editIsNamedAccount ? 'الاسم الرسمي (مقفل للآخرين)' : 'الاسم الظاهر'}
                  </label>
                  <input
                    type="text"
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="h-9.5 w-full rounded-lg border border-[#DCE2EA] px-3 text-[13px] focus:border-[#1D63ED] focus:outline-none"
                  />
                </div>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#E4E8EE] bg-[#FAFBFD] p-3">
                  <input
                    type="checkbox"
                    checked={editIsNamedAccount}
                    onChange={(e) => setEditIsNamedAccount(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] accent-[#1D63ED]"
                  />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0D1117]">
                      <Lock className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                      <span>استخدام الاسم بدلاً من الرقم</span>
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#687382]">
                      يظهر هذا الاسم للطرف الآخر بدلاً من الرقم، ولا يملك الطرف الآخر إلا زر «حفظ» دون إمكانية تعديل الاسم.
                    </p>
                  </div>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#DCE6FA] bg-[#F4F8FF] p-3">
                  <input
                    type="checkbox"
                    checked={editIsVerified}
                    onChange={(e) => setEditIsVerified(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] accent-[#1D63ED]"
                  />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0D1117]">
                      <VerifiedBadge size="xs" />
                      <span>توثيق الحساب بالعلامة الزرقاء</span>
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#525D6A]">
                      تظهر شارة التوثيق الزرقاء بجانب اسم الحساب في المحادثات وجهات الاتصال والمكالمات (متاح من لوحة التحكم فقط).
                    </p>
                  </div>
                </label>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    تعيين كلمة مرور جديدة (اختياري)
                  </label>
                  <input
                    type="password"
                    dir="ltr"
                    value={editNewPassword}
                    onChange={(e) => setEditNewPassword(e.target.value)}
                    placeholder="اتركه فارغاً للإبقاء على الحالية"
                    className="h-9.5 w-full rounded-lg border border-[#DCE2EA] px-3 text-left text-[13px] focus:border-[#1D63ED] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={userActionBusy}
                  onClick={() => void handleSaveUserProfile()}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#1D63ED] text-[13px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>حفظ التعديلات</span>
                </button>
              </div>

              <div className="space-y-2 border-t border-[#EEF1F5] pt-4">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={userActionBusy}
                    onClick={() => void handleRevokeUserSessions(selectedUser)}
                    className="inline-flex h-8.5 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    إنهاء الجلسات
                  </button>
                  {selectedUser.totpEnabled && (
                    <button
                      type="button"
                      disabled={userActionBusy}
                      onClick={() => void handleDisableUser2FA(selectedUser)}
                      className="inline-flex h-8.5 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <ShieldOff className="h-3.5 w-3.5" />
                      تعطيل 2FA
                    </button>
                  )}
                </div>

                {!selectedUser.isAdmin && (
                  <div className="space-y-2 rounded-xl border border-[#F2E0DE] bg-[#FFFAFA] p-3">
                    {!selectedUser.isBanned ? (
                      <>
                        <input
                          type="text"
                          value={editBanReason}
                          onChange={(e) => setEditBanReason(e.target.value)}
                          placeholder="سبب الحظر (اختياري)..."
                          className="h-8.5 w-full rounded-lg border border-[#E5C5C1] bg-white px-3 text-[12.5px] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={userActionBusy}
                          onClick={() => void handleToggleBan(selectedUser, true, editBanReason)}
                          className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg bg-[#C0362C] text-[12.5px] font-semibold text-white hover:bg-[#A52D24]"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          حظر الحساب
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={userActionBusy}
                        onClick={() => void handleToggleBan(selectedUser, false)}
                        className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg bg-[#17693E] text-[12.5px] font-semibold text-white hover:bg-[#145834]"
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        رفع الحظر عن الحساب
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={userActionBusy}
                      onClick={() =>
                        setConfirmState({
                          title: 'حذف الحساب نهائياً',
                          description: `سيتم حذف حساب ${selectedUser.displayName} (${selectedUser.numioNumber}) وجميع بياناته نهائياً.`,
                          confirmLabel: 'حذف نهائي',
                          danger: true,
                          onConfirm: async () => {
                            await deleteAdminUser(authToken, selectedUser.id);
                            showToast('تم حذف الحساب نهائياً.');
                            setSelectedUser(null);
                            void loadUsers();
                            void loadOverview();
                          },
                        })
                      }
                      className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5B8B3] bg-white text-[12px] font-medium text-[#B42318] hover:bg-[#FFF0EE]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      حذف الحساب نهائياً
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create New User Account Modal */}
      {createModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/45 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="إنشاء حساب جديد"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creatingUser) setCreateModalOpen(false);
          }}
        >
          <div className="w-full max-w-[460px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#EEF1F5] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EFF4FF] text-[#1D63ED]">
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-[15px] font-bold text-[#0D1117]">إنشاء حساب جديد</h2>
                  <p className="text-[11.5px] text-[#687382]">
                    حدد رقماً فورياً أو ولّد رقماً عشوائياً مع تعيين كلمة مرور
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={creatingUser}
                onClick={() => setCreateModalOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateUserSubmit(e)} className="max-h-[82vh] space-y-4 overflow-y-auto p-5">
              {/* Account Identity Type: Number vs Name */}
              <div>
                <label className="mb-1.5 block text-[12px] font-semibold text-[#0D1117]">
                  طريقة الظهور للآخرين
                </label>
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#F1F5F9] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreateIsNamed(false);
                      setCreateError('');
                    }}
                    className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-colors ${
                      !createIsNamed
                        ? 'bg-white text-[#0D1117] shadow-xs'
                        : 'text-[#525D6A] hover:text-[#0D1117]'
                    }`}
                  >
                    <Hash className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>حساب برقم</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateIsNamed(true);
                      setCreateError('');
                    }}
                    className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-colors ${
                      createIsNamed
                        ? 'bg-white text-[#1D63ED] shadow-xs'
                        : 'text-[#525D6A] hover:text-[#0D1117]'
                    }`}
                  >
                    <AtSign className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>حساب بالاسم</span>
                  </button>
                </div>
                {createIsNamed && (
                  <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[#DCE6FA] bg-[#F4F8FF] px-2.5 py-2 text-[11.5px] leading-relaxed text-[#1E40AF]">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      يُخصّص لهذا الحساب رقم داخلي، ولكن عند إضافته أو مراسلته يظهر الاسم الرسمي بدلاً من الرقم، ويظهر للطرف الآخر زر «حفظ» فقط دون تعديل الاسم.
                    </span>
                  </p>
                )}
              </div>

              {/* Official Name first when Named Account */}
              {createIsNamed && (
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    الاسم الرسمي للحساب <span className="text-[#DC2626]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={createDisplayName}
                    onChange={(e) => setCreateDisplayName(e.target.value)}
                    placeholder="مثال: الدعم الفني أو Salmy Official"
                    maxLength={50}
                    className="h-10 w-full rounded-lg border border-[#DCE2EA] px-3 text-[13.5px] font-medium focus:border-[#1D63ED] focus:outline-none"
                  />
                </div>
              )}

              {/* Mode Toggle */}
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                  {createMode === 'random'
                    ? 'تعيين الرقم الداخلي (11 رقماً عشوائياً)'
                    : 'تعيين الرقم الداخلي (أي رقم 0-9)'}
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#F1F5F9] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreateMode('custom');
                      setCreateError('');
                    }}
                    className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-colors ${
                      createMode === 'custom'
                        ? 'bg-white text-[#0D1117] shadow-xs'
                        : 'text-[#525D6A] hover:text-[#0D1117]'
                    }`}
                  >
                    <Hash className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>كتابة يدوياً</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateMode('random');
                      setCreateError('');
                      if (!createNumber) void handleGenerateCreateNumber();
                    }}
                    className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-colors ${
                      createMode === 'random'
                        ? 'bg-white text-[#0D1117] shadow-xs'
                        : 'text-[#525D6A] hover:text-[#0D1117]'
                    }`}
                  >
                    <Dices className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>توليد عشوائي</span>
                  </button>
                </div>
              </div>

              {/* Numio Number */}
              <div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    dir="ltr"
                    inputMode="numeric"
                    maxLength={createMode === 'random' ? 11 : 20}
                    readOnly={createMode === 'random'}
                    value={createNumber}
                    onChange={(e) =>
                      setCreateNumber(
                        toEnglishDigits(e.target.value)
                          .replace(/\D/g, '')
                          .slice(0, createMode === 'random' ? 11 : 20)
                      )
                    }
                    placeholder={
                      createMode === 'random'
                        ? 'اضغط توليد عشوائي'
                        : 'مثال: 1 أو 550 أو 01234567890'
                    }
                    className={`h-10 flex-1 rounded-lg border border-[#DCE2EA] px-3 text-left text-[13.5px] font-semibold tracking-wider tabular-nums focus:border-[#1D63ED] focus:outline-none ${
                      createMode === 'random' ? 'bg-[#F8FAFC] text-[#1D4ED8]' : 'bg-white text-[#0D1117]'
                    }`}
                  />
                  {createMode === 'random' && (
                    <button
                      type="button"
                      disabled={generatingCreateNum}
                      onClick={() => void handleGenerateCreateNumber()}
                      className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[12px] font-semibold text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${generatingCreateNum ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>توليد</span>
                    </button>
                  )}
                  {createNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(createNumber).catch(() => {});
                        showToast('تم نسخ الرقم.');
                      }}
                      title="نسخ الرقم"
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white text-[#475569] hover:bg-[#F5F7FA]"
                    >
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {/* Display Name (only shown here when regular account) & Email */}
              <div className={`grid grid-cols-1 gap-3 ${createIsNamed ? '' : 'sm:grid-cols-2'}`}>
                {!createIsNamed && (
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                      الاسم الظاهر (اختياري)
                    </label>
                    <input
                      type="text"
                      value={createDisplayName}
                      onChange={(e) => setCreateDisplayName(e.target.value)}
                      placeholder="افتراضياً: نفس الرقم"
                      maxLength={50}
                      className="h-9.5 w-full rounded-lg border border-[#DCE2EA] px-3 text-[13px] focus:border-[#1D63ED] focus:outline-none"
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    البريد الإلكتروني (اختياري)
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={createEmail}
                    onChange={(e) => setCreateEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="h-9.5 w-full rounded-lg border border-[#DCE2EA] px-3 text-left text-[13px] focus:border-[#1D63ED] focus:outline-none"
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[12px] font-semibold text-[#0D1117]">
                    كلمة المرور (6 أحرف على الأقل)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const pw = generateStrongPassword();
                      setCreatePassword(pw);
                      setShowCreatePassword(true);
                    }}
                    className="text-[11.5px] font-semibold text-[#1D63ED] hover:underline"
                  >
                    توليد كلمة مرور قوية
                  </button>
                </div>
                <div className="relative flex items-center">
                  <input
                    type={showCreatePassword ? 'text' : 'password'}
                    dir="ltr"
                    value={createPassword}
                    onChange={(e) => setCreatePassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    minLength={6}
                    className="h-10 w-full rounded-lg border border-[#DCE2EA] pl-10 pr-3 text-left text-[13px] focus:border-[#1D63ED] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword((s) => !s)}
                    aria-label={showCreatePassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute left-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-[#687382] hover:bg-[#F1F5F9]"
                  >
                    {showCreatePassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#DCE6FA] bg-[#F4F8FF] p-3">
                <input
                  type="checkbox"
                  checked={createIsVerified}
                  onChange={(e) => setCreateIsVerified(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] accent-[#1D63ED]"
                />
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0D1117]">
                    <VerifiedBadge size="xs" />
                    <span>توثيق الحساب بالعلامة الزرقاء</span>
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#525D6A]">
                    تُمنح هذه الشارة من لوحة التحكم فقط وتظهر بجانب اسم الحساب في جميع أقسام التطبيق.
                  </p>
                </div>
              </label>

              {createError && (
                <div
                  className="rounded-lg border border-[#F0C7C3] bg-[#FFF5F4] px-3 py-2 text-[12.5px] font-medium text-[#B42318]"
                  role="alert"
                >
                  {createError}
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{creatingUser ? 'جاري الإنشاء...' : 'إنشاء الحساب الآن'}</span>
                </button>
                <button
                  type="button"
                  disabled={creatingUser}
                  onClick={() => setCreateModalOpen(false)}
                  className="inline-flex h-10 items-center justify-center rounded-lg border border-[#DCE2EA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom Confirmation Modal */}
      {confirmState && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0D1117]/50 p-4 backdrop-blur-[1px]"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-[380px] rounded-2xl border border-[#E4E8EE] bg-white p-5 shadow-2xl">
            <h3 className="text-[15px] font-bold text-[#0D1117]">{confirmState.title}</h3>
            <p className="mt-2 text-[13px] leading-[1.6] text-[#525D6A]">
              {confirmState.description}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmState(null)}
                className="h-9 rounded-lg border border-[#DCE2EA] px-4 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => void runConfirm()}
                className={`h-9 rounded-lg px-4 text-[12.5px] font-semibold text-white disabled:opacity-60 ${
                  confirmState.danger
                    ? 'bg-[#C0362C] hover:bg-[#A62D24]'
                    : 'bg-[#1D63ED] hover:bg-[#1652C9]'
                }`}
              >
                {confirmBusy ? 'جاري التنفيذ...' : confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
