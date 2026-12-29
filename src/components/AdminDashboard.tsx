import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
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
  HeartPulse,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogIn,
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
  ApiUser,
  SiteConfig,
  enterAdminPortal,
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
import { getLanguage, tx as txGlobal, useLanguage } from '../lib/i18n';
import { AdminShardingSection } from './AdminShardingSection';
import { AdminTrashSection } from './AdminTrashSection';
import { NumioLogo } from './NumioLogo';
import { VerifiedBadge } from './VerifiedBadge';

interface AdminDashboardProps {
  onBackToApp: () => void;
  sessionAuthenticated?: boolean;
  authToken?: string;
  initialTab?: AdminTab;
  onEnterPortal?: (targetUser: ApiUser, portalToken: string) => void;
}

export type AdminTab =
  | 'overview'
  | 'users'
  | 'moderation'
  | 'storage'
  | 'sharding'
  | 'health'
  | 'portal'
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

const NAV_ITEMS: Array<{ id: AdminTab; label: string; labelEn: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'نظرة عامة', labelEn: 'Overview', icon: LayoutDashboard },
  { id: 'users', label: 'المستخدمون', labelEn: 'Users', icon: Users },
  { id: 'moderation', label: 'المحادثات والرسائل', labelEn: 'Chats & Messages', icon: MessageSquare },
  { id: 'storage', label: 'المرفقات والتخزين', labelEn: 'Attachments & Storage', icon: HardDrive },
  { id: 'sharding', label: 'قواعد البيانات والتوزيع', labelEn: 'Databases & Sharding', icon: Database },
  { id: 'health', label: 'سلامة الأنظمة ومراقبة الأداء', labelEn: 'System Health & Performance', icon: HeartPulse },
  { id: 'portal', label: 'بوابة الدخول', labelEn: 'Login Portal', icon: LogIn },
  { id: 'calls', label: 'المكالمات والحظر', labelEn: 'Calls & Blocks', icon: PhoneCall },
  { id: 'sessions', label: 'الجلسات النشطة', labelEn: 'Active Sessions', icon: Activity },
  { id: 'settings', label: 'الأرقام والإعدادات', labelEn: 'Numbers & Settings', icon: Settings },
  { id: 'trash', label: 'المهملات', labelEn: 'Trash', icon: Trash2 },
  { id: 'logs', label: 'سجل العمليات', labelEn: 'Audit Logs', icon: Shield },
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
  return d.toLocaleString(getLanguage() === 'en' ? 'en-US' : 'ar-EG', {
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
      return { text: txGlobal('مكتملة', 'Completed'), tone: 'bg-[#EEF6F0] text-[#17693E]' };
    case 'missed':
      return { text: txGlobal('فائتة', 'Missed'), tone: 'bg-[#FFF5E8] text-[#9A5800]' };
    case 'rejected':
      return { text: txGlobal('مرفوضة', 'Rejected'), tone: 'bg-[#FFF2F0] text-[#B42318]' };
    case 'busy':
      return { text: txGlobal('مشغول', 'Busy'), tone: 'bg-[#F3F5F8] text-[#525D6A]' };
    default:
      return { text: status, tone: 'bg-[#F3F5F8] text-[#525D6A]' };
  }
}

function actionLabel(action: string): string {
  const map: Record<string, [string, string]> = {
    'user.ban': ['حظر مستخدم', 'User banned'],
    'user.unban': ['رفع حظر', 'User unbanned'],
    'user.update': ['تعديل مستخدم', 'User updated'],
    'user.delete': ['حذف مستخدم', 'User deleted'],
    'user.reset_password': ['تصفير كلمة المرور', 'Password reset'],
    'user.disable_2fa': ['تعطيل 2FA', '2FA disabled'],
    'user.revoke_sessions': ['إنهاء جلسات مستخدم', 'User sessions revoked'],
    'message.delete': ['حذف رسالة', 'Message deleted'],
    'thread.delete': ['حذف محادثة', 'Chat deleted'],
    'attachment.delete': ['حذف مرفق', 'Attachment deleted'],
    'block.delete': ['رفع حظر بين مستخدمين', 'Block removed'],
    'session.revoke': ['إنهاء جلسة', 'Session revoked'],
    'sessions.revoke_all': ['إنهاء جميع الجلسات', 'All sessions revoked'],
    'prefixes.update': ['تحديث البدايات', 'Prefixes updated'],
    'settings.update': ['تحديث الإعدادات', 'Settings updated'],
  };
  const pair = map[action];
  return pair ? txGlobal(pair[0], pair[1]) : action;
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
  isEn = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  isEn?: boolean;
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
          isEn
            ? checked ? 'translate-x-5.5' : 'translate-x-1'
            : checked ? '-translate-x-1' : '-translate-x-5.5'
        }`}
      />
    </button>
  );
}

export function AdminDashboard({
  onBackToApp,
  authToken = '',
  initialTab = 'overview',
  onEnterPortal,
}: AdminDashboardProps) {
  const { isEn, dir, tx } = useLanguage();
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Login Portal
  const [portalNumber, setPortalNumber] = useState('');
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalError, setPortalError] = useState('');

  const handlePortalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = toEnglishDigits(portalNumber).replace(/\D/g, '');
    if (!clean) {
      setPortalError(tx('يرجى إدخال رقم الحساب أولاً.', 'Please enter the account number first.'));
      return;
    }
    if (!onEnterPortal) {
      setPortalError(tx('بوابة الدخول غير متاحة حالياً.', 'Login Portal is not available right now.'));
      return;
    }
    setPortalBusy(true);
    setPortalError('');
    try {
      const res = await enterAdminPortal(authToken, clean);
      setPortalNumber('');
      onEnterPortal(res.user, res.portalToken);
    } catch (err) {
      setPortalError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر فتح الحساب المطلوب.', 'Could not open the requested account.')
      );
    } finally {
      setPortalBusy(false);
    }
  };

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
  const prefixesDirtyRef = useRef(false);
  const configDirtyRef = useRef(false);
  const overviewReqIdRef = useRef(0);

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
    const reqId = ++overviewReqIdRef.current;
    setLoadingOverview(true);
    setGlobalError('');
    try {
      const data = await fetchAdminOverview(authToken);
      if (reqId !== overviewReqIdRef.current) return;
      setOverview(data);
      if (!prefixesDirtyRef.current) {
        setPrefixesDraft(data.allowedPrefixes);
        setPreviewNumber(generatePreviewNumber(data.allowedPrefixes));
      }
      if (!configDirtyRef.current) {
        setConfigDraft(data.siteConfig);
      }
    } catch (err) {
      if (reqId !== overviewReqIdRef.current) return;
      setGlobalError(
        err instanceof ApiError
          ? err.message
          : txGlobal('تعذر تحميل بيانات لوحة التحكم.', 'Could not load admin dashboard data.')
      );
    } finally {
      if (reqId === overviewReqIdRef.current) {
        setLoadingOverview(false);
      }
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب المستخدمين.', 'Could not load users.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب بيانات المحادثات.', 'Could not load chats data.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب المرفقات.', 'Could not load attachments.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب السجل.', 'Could not load records.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب الجلسات.', 'Could not load sessions.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب سجل العمليات.', 'Could not load audit logs.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : txGlobal('تعذر جلب قسم المهملات.', 'Could not load trash.'), 'err');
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
      setCreateError(err instanceof ApiError ? err.message : tx('تعذر توليد رقم عشوائي.', 'Could not generate a random number.'));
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
      setCreateError(tx('يرجى إدخال رقم يحتوي على أرقام (0-9) فقط — خانة واحدة على الأقل.', 'Enter digits (0-9) only — at least 1 digit.'));
      return;
    }
    if (cleanNum && !/^\d{1,20}$/.test(cleanNum)) {
      setCreateError(tx('الرقم يجب أن يحتوي على أرقام (0-9) فقط بحد أقصى 20 خانة.', 'The number must contain digits (0-9) only, up to 20 digits.'));
      return;
    }
    if (createIsNamed && createDisplayName.trim().length < 2) {
      setCreateError(tx('يرجى إدخال الاسم الرسمي للحساب (حرفين على الأقل).', 'Please enter the official account name (at least 2 characters).'));
      return;
    }
    if (createPassword.length < 6) {
      setCreateError(tx('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.', 'Password must be at least 6 characters.'));
      return;
    }
    if (!createIsNamed && createDisplayName.trim() && createDisplayName.trim().length < 2) {
      setCreateError(tx('الاسم الظاهر يجب أن يتكون من حرفين على الأقل.', 'Display name must be at least 2 characters.'));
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
          ? tx(`تم إنشاء الحساب بالاسم «${created.displayName}» بنجاح.`, `Named account "${created.displayName}" created successfully.`)
          : tx(`تم إنشاء الحساب ${created.numioNumber} بنجاح.`, `Account ${created.numioNumber} created successfully.`)
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : tx('تعذر إنشاء الحساب.', 'Could not create account.'));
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
      showToast(err instanceof ApiError ? err.message : tx('تعذر توليد رقم عشوائي.', 'Could not generate a random number.'), 'err');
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
      showToast(tx('يجب إدخال اسم رسمي لا يقل عن حرفين للحساب بالاسم.', 'Official name must be at least 2 characters for named accounts.'), 'err');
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
          showToast(tx('رقم Salmy الجديد يجب أن يحتوي على أرقام (0-9) فقط (خانة واحدة على الأقل).', 'New Salmy number must contain digits (0-9) only (at least 1 digit).'), 'err');
          setUserActionBusy(false);
          return;
        }
        payload.newNumioNumber = cleanNewNumber;
      }

      if (editNewPassword.trim()) {
        if (editNewPassword.trim().length < 6) {
          showToast(tx('كلمة المرور يجب أن لا تقل عن 6 أحرف.', 'Password must be at least 6 characters.'), 'err');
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
          ? tx(`تم تغيير رقم المستخدم إلى ${updatedNumber} بنجاح.`, `User number changed to ${updatedNumber} successfully.`)
          : tx('تم تحديث بيانات المستخدم بنجاح.', 'User details updated successfully.')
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
      showToast(err instanceof ApiError ? err.message : tx('تعذر تحديث المستخدم.', 'Could not update user.'), 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleToggleBan = async (u: AdminUserItem, nextBanned: boolean, reason?: string) => {
    setUserActionBusy(true);
    try {
      await updateAdminUser(authToken, u.id, {
        isBanned: nextBanned,
        banReason: nextBanned ? (reason?.trim() || tx('إيقاف من قبل الإدارة', 'Suspended by admin')) : null,
      });
      showToast(nextBanned ? tx('تم حظر المستخدم وإنهاء جلساته.', 'User banned and sessions revoked.') : tx('تم رفع الحظر عن المستخدم.', 'User unbanned.'));
      setSelectedUser((prev) =>
        prev && prev.id === u.id
          ? { ...prev, isBanned: nextBanned, banReason: nextBanned ? (reason?.trim() || tx('إيقاف من قبل الإدارة', 'Suspended by admin')) : null, onlineNow: nextBanned ? false : prev.onlineNow }
          : prev
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : tx('تعذر تغيير حالة الحظر.', 'Could not update ban status.'), 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleDisableUser2FA = async (u: AdminUserItem) => {
    setUserActionBusy(true);
    try {
      await updateAdminUser(authToken, u.id, { disableTwoFactor: true });
      showToast(tx('تم تعطيل المصادقة الثنائية للمستخدم.', 'Two-factor authentication disabled for user.'));
      setSelectedUser((prev) => (prev && prev.id === u.id ? { ...prev, totpEnabled: false } : prev));
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : tx('تعذر تعطيل 2FA.', 'Could not disable 2FA.'), 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleRevokeUserSessions = async (u: AdminUserItem) => {
    setUserActionBusy(true);
    try {
      await revokeAdminUserSessions(authToken, u.id);
      showToast(tx('تم إنهاء جميع جلسات المستخدم.', 'All user sessions revoked.'));
      setSelectedUser((prev) => (prev && prev.id === u.id ? { ...prev, activeSessions: 0, onlineNow: false } : prev));
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : tx('تعذر إنهاء الجلسات.', 'Could not revoke sessions.'), 'err');
    } finally {
      setUserActionBusy(false);
    }
  };

  const handleAddPrefix = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = toEnglishDigits(newPrefix).replace(/\D/g, '');
    if (!/^\d{1,3}$/.test(clean)) {
      showToast(tx('أدخل من رقم واحد إلى 3 أرقام فقط (مثل 5 أو 05 أو 550).', 'Enter 1 to 3 digits only (e.g. 5, 05, or 550).'), 'err');
      return;
    }
    if (prefixesDraft.includes(clean)) {
      showToast(tx(`البداية ${clean} مضافة بالفعل.`, `Prefix ${clean} is already added.`), 'err');
      return;
    }
    const next = [...prefixesDraft, clean].sort((a, b) => a.length - b.length || a.localeCompare(b));
    prefixesDirtyRef.current = true;
    setPrefixesDraft(next);
    setNewPrefix('');
    setPreviewNumber(generatePreviewNumber(next));
  };

  const handleRemovePrefix = (p: string) => {
    if (prefixesDraft.length <= 1) {
      showToast(tx('يجب الإبقاء على بداية واحدة على الأقل.', 'At least one prefix must remain.'), 'err');
      return;
    }
    const next = prefixesDraft.filter((item) => item !== p);
    prefixesDirtyRef.current = true;
    setPrefixesDraft(next);
    setPreviewNumber(generatePreviewNumber(next));
  };

  const handleSavePrefixes = async () => {
    if (savingPrefixes) return;
    if (prefixesDraft.length === 0) {
      showToast(tx('يجب الإبقاء على بداية واحدة على الأقل.', 'At least one prefix must remain.'), 'err');
      return;
    }
    setSavingPrefixes(true);
    try {
      const saved = await saveAdminPrefixes(authToken, prefixesDraft);
      overviewReqIdRef.current += 1;
      prefixesDirtyRef.current = false;
      setPrefixesDraft(saved);
      setPreviewNumber(generatePreviewNumber(saved));
      setOverview((prev) => (prev ? { ...prev, allowedPrefixes: saved } : prev));
      showToast(tx('تم حفظ بدايات الأرقام بنجاح.', 'Number prefixes saved successfully.'));
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : tx('تعذر حفظ البدايات.', 'Could not save prefixes.'), 'err');
    } finally {
      setSavingPrefixes(false);
    }
  };

  const handleSaveSiteConfig = async () => {
    if (savingConfig) return;
    setSavingConfig(true);
    try {
      const saved = await saveAdminSiteConfig(authToken, configDraft);
      overviewReqIdRef.current += 1;
      configDirtyRef.current = false;
      setConfigDraft(saved);
      setOverview((prev) => (prev ? { ...prev, siteConfig: saved } : prev));
      showToast(tx('تم حفظ إعدادات الموقع بنجاح.', 'Site settings saved successfully.'));
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : tx('تعذر حفظ الإعدادات.', 'Could not save settings.'), 'err');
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
      showToast(err instanceof ApiError ? err.message : tx('فشل تنفيذ العملية.', 'Action failed.'), 'err');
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
            <p className="text-[12.5px] font-bold text-white">{tx('إدارة Salmy', 'Salmy Admin')}</p>
            <p className="text-[10px] text-[#94A3B8]">{tx('لوحة التحكم التنفيذية', 'Control Panel')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(false)}
          aria-label={tx('إغلاق القائمة', 'Close menu')}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-white/10 hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2" aria-label={tx('أقسام لوحة التحكم', 'Admin sections')}>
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
              <span className="truncate">{isEn ? item.labelEn : item.label}</span>
              {item.id === 'users' && stats && stats.bannedUsers > 0 && (
                <span className="ms-auto rounded-md bg-[#EF4444]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCA5A5] tabular-nums">
                  {stats.bannedUsers}
                </span>
              )}
              {item.id === 'sessions' && stats && stats.onlineNow > 0 && (
                <span className="ms-auto inline-flex items-center gap-1 text-[10px] font-semibold text-[#6EE7B7] tabular-nums">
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
            <span>{tx('وضع الصيانة مفعّل', 'Maintenance mode on')}</span>
          </div>
        )}
        <button
          type="button"
          onClick={onBackToApp}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-white/12"
        >
          {isEn ? <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> : <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{tx('العودة إلى التطبيق', 'Back to App')}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full bg-[#F5F7FA] text-[#0D1117]" dir={dir}>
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
              aria-label={tx('فتح القائمة', 'Open menu')}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E4E8EE] text-[#525D6A] hover:bg-[#F5F7FA] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-[13.5px] font-bold text-[#0D1117]">
              {isEn ? currentTabMeta.labelEn : currentTabMeta.label}
            </h1>
            {stats && (
              <span className="hidden items-center gap-1 rounded-md bg-[#EEF6F0] px-1.5 py-0.5 text-[11px] font-medium text-[#17693E] tabular-nums sm:inline-flex">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                {tx(`${stats.onlineNow} متصل الآن`, `${stats.onlineNow} online`)}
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
              <span className="hidden sm:inline">{tx('تحديث', 'Refresh')}</span>
            </button>
            <div className="hidden h-5 w-px bg-[#E4E8EE] sm:block" />
            <div className="hidden sm:block">
              <NumioLogo size="sm" />
            </div>
          </div>
        </header>

        {/* Global Toast */}
        {toast && (
          <div className="fixed bottom-5 end-5 z-50">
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
                {tx('إعادة المحاولة', 'Retry')}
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
                    label: tx('إجمالي المستخدمين', 'Total Users'),
                    value: stats?.totalUsers ?? 0,
                    sub: tx(`+${stats?.newUsersLast7d ?? 0} آخر 7 أيام`, `+${stats?.newUsersLast7d ?? 0} last 7d`),
                    icon: Users,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: tx('متصلون الآن', 'Online Now'),
                    value: stats?.onlineNow ?? 0,
                    sub: tx(`${stats?.activeSessions ?? 0} جلسة نشطة`, `${stats?.activeSessions ?? 0} active sessions`),
                    icon: Activity,
                    accent: 'text-[#17693E] bg-[#EEF6F0]',
                  },
                  {
                    label: tx('إجمالي الرسائل', 'Total Messages'),
                    value: stats?.totalMessages ?? 0,
                    sub: tx(`+${stats?.newMessagesLast7d ?? 0} آخر 7 أيام`, `+${stats?.newMessagesLast7d ?? 0} last 7d`),
                    icon: MessageSquare,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: tx('المكالمات المسجلة', 'Recorded Calls'),
                    value: stats?.totalCalls ?? 0,
                    sub: tx(`${stats?.completedCalls ?? 0} مكتملة · ${formatDuration(stats?.totalCallDurationSec ?? 0)}`, `${stats?.completedCalls ?? 0} completed · ${formatDuration(stats?.totalCallDurationSec ?? 0)}`),
                    icon: PhoneCall,
                    accent: 'text-[#0F766E] bg-[#ECFDF5]',
                  },
                  {
                    label: tx('حجم المرفقات', 'Attachments Size'),
                    value: formatBytes(stats?.totalAttachmentBytes ?? 0),
                    sub: tx(`${stats?.totalAttachments ?? 0} مرفق`, `${stats?.totalAttachments ?? 0} files`),
                    icon: HardDrive,
                    accent: 'text-[#5B21B6] bg-[#F5F3FF]',
                    raw: true,
                  },
                  {
                    label: tx('المصادقة الثنائية (2FA)', 'Two-Factor Auth (2FA)'),
                    value: stats?.usersWith2FA ?? 0,
                    sub: tx(`${stats?.usersWithEmail ?? 0} بريد مربوط`, `${stats?.usersWithEmail ?? 0} linked emails`),
                    icon: ShieldCheck,
                    accent: 'text-[#1D63ED] bg-[#EEF4FF]',
                  },
                  {
                    label: tx('الحسابات المحظورة', 'Banned Accounts'),
                    value: stats?.bannedUsers ?? 0,
                    sub: tx(`${stats?.deletedMessages ?? 0} رسالة محذوفة`, `${stats?.deletedMessages ?? 0} deleted messages`),
                    icon: Ban,
                    accent: 'text-[#B42318] bg-[#FFF2F0]',
                  },
                  {
                    label: tx('عمليات الحظر', 'User Blocks'),
                    value: stats?.totalBlocks ?? 0,
                    sub: tx(`${stats?.totalContacts ?? 0} جهة اتصال`, `${stats?.totalContacts ?? 0} contacts`),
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
                      <h2 className="text-[14px] font-bold text-[#0D1117]">{tx('نشاط آخر 14 يوماً', 'Last 14 Days Activity')}</h2>
                      <p className="text-[11.5px] text-[#687382]">{tx('عدد الرسائل والمستخدمين الجدد يومياً', 'Daily messages and new users')}</p>
                    </div>
                    <div className="flex items-center gap-4 text-[11.5px] text-[#525D6A]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-[#1D63ED]" />
                        {tx('رسائل', 'Messages')}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-xs bg-[#10B981]" />
                        {tx('مستخدمون جدد', 'New users')}
                      </span>
                    </div>
                  </div>

                  {hoveredDay ? (
                    <div className="mt-2 flex items-center gap-3 text-[12px] text-[#0D1117] tabular-nums">
                      <span className="font-semibold">{formatShortDay(hoveredDay.day)}</span>
                      <span className="text-[#1D63ED]">{tx('رسائل', 'Messages')}: {hoveredDay.messages}</span>
                      <span className="text-[#059669]">{tx('مستخدمون', 'Users')}: {hoveredDay.users}</span>
                    </div>
                  ) : (
                    <div className="mt-2 h-[18px] text-[11.5px] text-[#687382]">
                      {tx('مرّر فوق الأعمدة لعرض التفاصيل اليومية', 'Hover over bars for daily details')}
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
                              title={tx(`${item.messages} رسالة`, `${item.messages} messages`)}
                            />
                            <div
                              style={{ height: `${userPct}%` }}
                              className="w-full max-w-[10px] rounded-t-sm bg-[#10B981]/85 transition-colors group-hover:bg-[#059669]"
                              title={tx(`${item.users} مستخدم`, `${item.users} users`)}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {!overview?.dailyActivity?.length && (
                      <div className="flex h-full w-full items-center justify-center text-[12.5px] text-[#687382]">
                        {tx('لا توجد بيانات نشاط بعد', 'No activity data yet')}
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
                      <h2 className="text-[14px] font-bold text-[#0D1117]">{tx('توزيع بدايات الأرقام', 'Number Prefix Distribution')}</h2>
                      <p className="text-[11.5px] text-[#687382]">{tx('عدد الحسابات لكل بادئة', 'Accounts per prefix')}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      {tx('إدارة', 'Manage')}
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
                            <span className="text-[#525D6A]">{tx(`${row.count} حساب`, `${row.count} accounts`)}</span>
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
                      <p className="py-8 text-center text-[12.5px] text-[#687382]">{tx('لا توجد حسابات بعد', 'No accounts yet')}</p>
                    )}
                  </div>
                </section>
              </div>

              {/* Recent Users & Recent Logs */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <section className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white xl:col-span-7">
                  <div className="flex items-center justify-between border-b border-[#EEF1F5] px-4 py-3">
                    <h2 className="text-[14px] font-bold text-[#0D1117]">{tx('أحدث المستخدمين', 'Recent Users')}</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('users')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      {tx('عرض الكل', 'View all')}
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2 font-medium">{tx('الرقم', 'Number')}</th>
                          <th className="px-4 py-2 font-medium">{tx('الاسم', 'Name')}</th>
                          <th className="px-4 py-2 font-medium">{tx('الحماية', 'Security')}</th>
                          <th className="px-4 py-2 font-medium">{tx('تاريخ التسجيل', 'Joined')}</th>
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
                                <span className="ms-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                  {tx('أدمن', 'Admin')}
                                </span>
                              )}
                              {u.isBanned && (
                                <span className="ms-1.5 rounded bg-[#FFF2F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#B42318]">
                                  {tx('محظور', 'Banned')}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-[11.5px] text-[#525D6A]">
                              {u.totpEnabled ? tx('2FA مفعّل', '2FA on') : u.hasEmail ? tx('بريد مربوط', 'Email linked') : u.hasPassword ? tx('كلمة مرور', 'Password') : tx('بدون حماية', 'None')}
                            </td>
                            <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                              {formatDateTime(u.createdAt)}
                            </td>
                          </tr>
                        ))}
                        {!overview?.recentUsers?.length && (
                          <tr>
                            <td colSpan={4} className="px-4 py-8 text-center text-[#687382]">
                              {tx('لا يوجد مستخدمون مسجلون حالياً', 'No registered users yet')}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="rounded-xl border border-[#E4E8EE] bg-white xl:col-span-5">
                  <div className="flex items-center justify-between border-b border-[#EEF1F5] px-4 py-3">
                    <h2 className="text-[14px] font-bold text-[#0D1117]">{tx('آخر العمليات الإدارية', 'Recent Admin Actions')}</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('logs')}
                      className="text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      {tx('السجل الكامل', 'Full log')}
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
                        {tx('لا توجد عمليات مسجلة بعد', 'No logged actions yet')}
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
                  <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687382]" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder={tx('ابحث بالرقم أو الاسم أو البريد...', 'Search by number, name, or email...')}
                    className="h-9 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-9 text-[13px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </form>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#F5F7FA] p-1">
                    {[
                      { id: 'all', label: tx('الكل', 'All') },
                      { id: 'active', label: tx('نشط', 'Active') },
                      { id: 'verified', label: tx('موثّق', 'Verified') },
                      { id: 'named', label: tx('بالاسم', 'Named') },
                      { id: 'banned', label: tx('محظور', 'Banned') },
                      { id: 'email', label: tx('بريد مربوط', 'Email') },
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
                    <span>{tx('إنشاء حساب', 'Create account')}</span>
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">{tx('المستخدم', 'User')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('البريد', 'Email')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('الحالة', 'Status')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('الرسائل', 'Messages')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('الجلسات', 'Sessions')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('آخر نشاط', 'Last active')}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{tx('إدارة', 'Manage')}</th>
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
                                    <span className="ms-1.5 inline-flex items-center gap-0.5 rounded bg-[#F5F3FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#6D28D9]">
                                      <AtSign className="h-2.5 w-2.5" aria-hidden="true" />
                                      {tx('بالاسم', 'Named')}
                                    </span>
                                  )}
                                  {u.isAdmin && (
                                    <span className="ms-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                      {tx('أدمن', 'Admin')}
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
                                  {tx('محظور', 'Banned')}
                                </span>
                              ) : (
                                <span className="rounded bg-[#EEF6F0] px-1.5 py-0.5 text-[11px] font-medium text-[#17693E]">
                                  {tx('نشط', 'Active')}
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
                          <td className="px-4 py-2.5 text-end">
                            <button
                              type="button"
                              onClick={() => openUserInspector(u)}
                              className="inline-flex h-7 items-center rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                            >
                              {tx('إدارة', 'Manage')}
                            </button>
                          </td>
                        </tr>
                      ))}
                      {!usersLoading && users.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-[#687382]">
                            {tx('لا يوجد مستخدمون مطابقون للبحث', 'No users match your search')}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between border-t border-[#EEF1F5] bg-[#FAFBFD] px-4 py-2.5 text-[12px] text-[#525D6A]">
                  <span className="tabular-nums">
                    {tx('إجمالي النتائج:', 'Total results:')} <strong className="text-[#0D1117]">{usersTotal}</strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={usersPage === 0}
                      onClick={() => setUsersPage((p) => Math.max(0, p - 1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white disabled:opacity-40"
                    >
                      {isEn ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                    <span className="px-2 tabular-nums">{tx(`صفحة ${usersPage + 1}`, `Page ${usersPage + 1}`)}</span>
                    <button
                      type="button"
                      disabled={(usersPage + 1) * USERS_PAGE_SIZE >= usersTotal}
                      onClick={() => setUsersPage((p) => p + 1)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white disabled:opacity-40"
                    >
                      {isEn ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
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
                    {tx('الرسائل', 'Messages')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setModSubTab('threads')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      modSubTab === 'threads' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    {tx('المحادثات', 'Chats')}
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
                      <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687382]" />
                      <input
                        type="text"
                        value={msgSearch}
                        onChange={(e) => setMsgSearch(e.target.value)}
                        placeholder={tx('بحث في نص الرسائل أو الرقم...', 'Search message text or number...')}
                        className="h-8.5 w-56 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-8 text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                      />
                    </form>
                    <select
                      value={msgKind}
                      onChange={(e) => setMsgKind(e.target.value)}
                      aria-label={tx('نوع الرسالة', 'Message type')}
                      className="h-8.5 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12.5px] text-[#0D1117]"
                    >
                      <option value="all">{tx('جميع الأنواع', 'All types')}</option>
                      <option value="text">{tx('نص فقط', 'Text only')}</option>
                      <option value="image">{tx('صور', 'Images')}</option>
                      <option value="file">{tx('ملفات', 'Files')}</option>
                      <option value="audio">{tx('صوتيات', 'Audio')}</option>
                      <option value="deleted">{tx('محذوفة', 'Deleted')}</option>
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
                    <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687382]" />
                    <input
                      type="text"
                      value={threadSearch}
                      onChange={(e) => setThreadSearch(e.target.value)}
                      placeholder={tx('بحث باسم المحادثة أو الرقم...', 'Search chat name or number...')}
                      className="h-8.5 w-60 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-8 text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                    />
                  </form>
                )}
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                {modSubTab === 'messages' ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">{tx('المرسل / الطرف', 'Sender / Peer')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المحتوى', 'Content')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المرفق', 'Attachment')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('التاريخ', 'Date')}</th>
                          <th className="px-4 py-2.5 text-end font-medium">{tx('إجراء', 'Action')}</th>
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
                                <span className="italic text-[#687382]">{tx('تم حذف هذه الرسالة', 'This message was deleted')}</span>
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
                            <td className="px-4 py-2.5 text-end">
                              {!m.deletedForAll && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmState({
                                      title: tx('حذف الرسالة لدى الجميع', 'Delete message for everyone'),
                                      description: tx('سيتم إخفاء محتوى هذه الرسالة لدى جميع الأطراف بشكل دائم.', 'This message will be permanently hidden for all participants.'),
                                      confirmLabel: tx('حذف الرسالة', 'Delete message'),
                                      danger: true,
                                      onConfirm: async () => {
                                        await deleteAdminMessage(authToken, m.id);
                                        showToast(tx('تم حذف الرسالة بنجاح.', 'Message deleted successfully.'));
                                        void loadModeration();
                                        void loadOverview();
                                      },
                                    })
                                  }
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#F0D4D1] text-[#C0362C] hover:bg-[#FFF5F4]"
                                  title={tx('حذف الرسالة', 'Delete message')}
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
                              {tx('لا توجد رسائل مطابقة', 'No matching messages')}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">{tx('المحادثة', 'Chat')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المالك', 'Owner')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('الطرف الآخر', 'Peer')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('الرسائل', 'Messages')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('آخر رسالة', 'Last message')}</th>
                          <th className="px-4 py-2.5 text-end font-medium">{tx('إجراء', 'Action')}</th>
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
                            <td className="px-4 py-2.5 text-end">
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: tx('حذف المحادثة نهائياً', 'Delete chat permanently'),
                                    description: tx(`سيتم حذف المحادثة "${t.name}" وجميع رسائلها لدى مالكها.`, `Chat "${t.name}" and all its messages will be deleted for its owner.`),
                                    confirmLabel: tx('حذف المحادثة', 'Delete chat'),
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteAdminThread(authToken, t.id);
                                      showToast(tx('تم حذف المحادثة.', 'Chat deleted.'));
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
                              {tx('لا توجد محادثات مطابقة', 'No matching chats')}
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
                  { label: tx('الصور', 'Images'), value: stats?.imagesCount ?? 0, icon: ImageIcon, tone: 'text-[#1D63ED] bg-[#EEF4FF]' },
                  { label: tx('الملفات', 'Files'), value: stats?.filesCount ?? 0, icon: FileText, tone: 'text-[#0F766E] bg-[#ECFDF5]' },
                  { label: tx('الصوتيات', 'Audio'), value: stats?.audioCount ?? 0, icon: FileAudio, tone: 'text-[#5B21B6] bg-[#F5F3FF]' },
                  { label: tx('إجمالي الحجم', 'Total Size'), value: formatBytes(stats?.totalAttachmentBytes ?? 0), icon: HardDrive, tone: 'text-[#0D1117] bg-[#F1F5F9]', raw: true },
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
                  <table className="w-full text-start text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">{tx('الملف', 'File')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('النوع', 'Type')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('الحجم', 'Size')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('المالك', 'Owner')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('التاريخ', 'Date')}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{tx('حذف', 'Delete')}</th>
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
                          <td className="px-4 py-2.5 text-end">
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  title: tx('حذف المرفق نهائياً', 'Delete attachment permanently'),
                                  description: tx(`سيتم حذف "${att.name}" من قاعدة البيانات بشكل دائم.`, `"${att.name}" will be permanently deleted from the database.`),
                                  confirmLabel: tx('حذف المرفق', 'Delete attachment'),
                                  danger: true,
                                  onConfirm: async () => {
                                    await deleteAdminAttachment(authToken, att.id);
                                    showToast(tx('تم حذف المرفق بنجاح.', 'Attachment deleted successfully.'));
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
                            {tx('لا توجد مرفقات مخزنة حالياً', 'No stored attachments yet')}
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
                    {tx('سجل المكالمات', 'Call log')} ({stats?.totalCalls ?? 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCallsSubTab('blocks')}
                    className={`rounded-md px-3 py-1.5 text-[12.5px] font-medium ${
                      callsSubTab === 'blocks' ? 'bg-white text-[#0D1117] shadow-xs' : 'text-[#525D6A]'
                    }`}
                  >
                    {tx('عمليات الحظر', 'Blocks')} ({stats?.totalBlocks ?? 0})
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                {callsSubTab === 'calls' ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">{tx('النوع', 'Type')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المتصل', 'Caller')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المستقبل', 'Recipient')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('الحالة', 'Status')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المدة', 'Duration')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('التاريخ', 'Date')}</th>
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
                                  {c.callType === 'video' ? tx('فيديو', 'Video') : tx('صوتية', 'Audio')}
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
                              {tx('لا توجد مكالمات مسجلة بعد', 'No recorded calls yet')}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-[12.5px]">
                      <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">{tx('الحاظر', 'Blocker')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('المحظور', 'Blocked')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('ملاحظة', 'Note')}</th>
                          <th className="px-4 py-2.5 font-medium">{tx('التاريخ', 'Date')}</th>
                          <th className="px-4 py-2.5 text-end font-medium">{tx('إلغاء', 'Action')}</th>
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
                            <td className="px-4 py-2.5 text-end">
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: tx('إلغاء الحظر', 'Unblock user'),
                                    description: tx(`إزالة الحظر بين ${b.blockerNumber} و ${b.blockedNumber}؟`, `Remove block between ${b.blockerNumber} and ${b.blockedNumber}?`),
                                    confirmLabel: tx('إزالة الحظر', 'Remove block'),
                                    onConfirm: async () => {
                                      await deleteAdminBlock(authToken, b.id);
                                      showToast(tx('تم رفع الحظر.', 'Block removed.'));
                                      void loadCallsAndBlocks();
                                      void loadOverview();
                                    },
                                  })
                                }
                                className="rounded-lg border border-[#DCE2EA] px-2.5 py-1 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                              >
                                {tx('رفع الحظر', 'Unblock')}
                              </button>
                            </td>
                          </tr>
                        ))}
                        {!callsLoading && blocks.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                              {tx('لا توجد عمليات حظر حالياً', 'No blocks currently')}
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
                  {tx('إجمالي الجلسات النشطة:', 'Total active sessions:')} <strong className="text-[#0D1117]">{sessions.length}</strong>
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: tx('إنهاء جميع الجلسات الأخرى', 'Revoke all other sessions'),
                      description: tx('سيتم تسجيل خروج جميع المستخدمين الآخرين فوراً مع بقاء جلستك الحالية نشطة.', 'All other users will be signed out immediately while your current session stays active.'),
                      confirmLabel: tx('إنهاء الجلسات', 'Revoke sessions'),
                      danger: true,
                      onConfirm: async () => {
                        await revokeAllAdminSessions(authToken);
                        showToast(tx('تم إنهاء جميع الجلسات الأخرى.', 'All other sessions revoked.'));
                        void loadSessions();
                        void loadOverview();
                      },
                    })
                  }
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-3 text-[12.5px] font-medium text-[#B42318] hover:bg-[#FFEAE7]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{tx('إنهاء جميع الجلسات الأخرى', 'Revoke all other sessions')}</span>
                </button>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-[12.5px]">
                    <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">{tx('المستخدم', 'User')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('الحالة', 'Status')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('آخر نشاط', 'Last active')}</th>
                        <th className="px-4 py-2.5 font-medium">{tx('بدء الجلسة', 'Started')}</th>
                        <th className="px-4 py-2.5 text-end font-medium">{tx('إجراء', 'Action')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF1F5]">
                      {sessions.map((s) => (
                        <tr key={s.id} className="hover:bg-[#FAFBFD]">
                          <td className="px-4 py-2.5">
                            <p className="font-semibold text-[#0D1117]">
                              {s.displayName}
                              {s.isCurrent && (
                                <span className="ms-1.5 rounded bg-[#EEF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED]">
                                  {tx('جلستك', 'You')}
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
                                {tx('متصل', 'Online')}
                              </span>
                            ) : (
                              <span className="rounded bg-[#F1F5F9] px-2 py-0.5 text-[11px] text-[#525D6A]">
                                {tx('غير متصل', 'Offline')}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-[#525D6A] tabular-nums">
                            {formatDateTime(s.lastActiveAt)}
                          </td>
                          <td className="px-4 py-2.5 text-[#687382] tabular-nums">
                            {formatDateTime(s.createdAt)}
                          </td>
                          <td className="px-4 py-2.5 text-end">
                            {!s.isCurrent && (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    title: tx('إنهاء الجلسة', 'Revoke session'),
                                    description: tx(`تسجيل خروج ${s.displayName} (${s.numioNumber}) من هذا الجهاز؟`, `Sign out ${s.displayName} (${s.numioNumber}) from this device?`),
                                    confirmLabel: tx('إنهاء', 'Revoke'),
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteAdminSession(authToken, s.id);
                                      showToast(tx('تم إنهاء الجلسة.', 'Session revoked.'));
                                      void loadSessions();
                                      void loadOverview();
                                    },
                                  })
                                }
                                className="rounded-lg border border-[#F0D4D1] px-2.5 py-1 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                              >
                                {tx('إنهاء', 'Revoke')}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {!sessionsLoading && sessions.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-4 py-10 text-center text-[#687382]">
                            {tx('لا توجد جلسات نشطة حالياً', 'No active sessions')}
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
                    <h2 className="text-[14.5px] font-bold text-[#0D1117]">{tx('بدايات الأرقام المسموحة', 'Allowed Number Prefixes')}</h2>
                    <p className="text-[12px] text-[#687382]">
                      {tx('الأرقام الجديدة تُولَّد حصراً باستخدام هذه البادئات (خانة واحدة أو خانتين أو 3 خانات).', 'New numbers are generated exclusively using these prefixes (1 to 3 digits).')}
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
                    {tx('إضافة بادئة', 'Add prefix')}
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
                        aria-label={tx(`حذف البداية ${p}`, `Remove prefix ${p}`)}
                        className="text-[#687382] hover:text-[#C0362C]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="mt-5 flex items-center justify-between rounded-xl border border-[#E4E8EE] bg-[#FAFBFD] px-4 py-3">
                  <div>
                    <p className="text-[11px] text-[#687382]">{tx('معاينة رقم عشوائي جديد', 'Random new number preview')}</p>
                    <p dir="ltr" className="text-[18px] font-bold tracking-[0.06em] text-[#0D1117] tabular-nums">
                      {previewNumber || '01000000000'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewNumber(generatePreviewNumber(prefixesDraft))}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white text-[#525D6A] hover:text-[#0D1117]"
                    title={tx('توليد معاينة جديدة', 'Generate new preview')}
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
                  {savingPrefixes ? tx('جاري الحفظ...', 'Saving...') : tx('حفظ بدايات الأرقام', 'Save prefixes')}
                </button>
              </section>

              {/* Site-wide settings */}
              <section className="rounded-xl border border-[#E4E8EE] bg-white p-5 lg:col-span-6">
                <div className="flex items-center gap-2 border-b border-[#EEF1F5] pb-3">
                  <Settings className="h-4 w-4 text-[#1D63ED]" />
                  <div>
                    <h2 className="text-[14.5px] font-bold text-[#0D1117]">{tx('إعدادات الموقع العامة', 'General Site Settings')}</h2>
                    <p className="text-[12px] text-[#687382]">{tx('تحكم فوري بالمزايا وسياسات التسجيل والصيانة.', 'Live control of features, signup policies, and maintenance.')}</p>
                  </div>
                </div>

                <div className="mt-3 divide-y divide-[#EEF1F5]">
                  {[
                    {
                      key: 'registrationOpen' as const,
                      title: tx('فتح التسجيل الجديد', 'Open new registrations'),
                      desc: tx('السماح للمستخدمين الجدد بإنشاء أرقام Salmy.', 'Allow new users to create Salmy numbers.'),
                    },
                    {
                      key: 'requirePasswordOnSignup' as const,
                      title: tx('إلزام كلمة المرور عند التسجيل', 'Require password on signup'),
                      desc: tx('منع تخطي خطوة كلمة المرور للحسابات الجديدة.', 'Prevent skipping password setup for new accounts.'),
                    },
                    {
                      key: 'callsEnabled' as const,
                      title: tx('تفعيل المكالمات الصوتية والفيديو', 'Enable voice and video calls'),
                      desc: tx('إيقافها يمنع بدء أي مكالمات جديدة عبر الخادم.', 'Disabling blocks starting any new calls on the server.'),
                    },
                    {
                      key: 'attachmentsEnabled' as const,
                      title: tx('تفعيل رفع المرفقات', 'Enable attachment uploads'),
                      desc: tx('الصور والملفات والتسجيلات الصوتية داخل المحادثات.', 'Images, files, and voice notes inside chats.'),
                    },
                    {
                      key: 'maintenanceMode' as const,
                      title: tx('وضع الصيانة', 'Maintenance mode'),
                      desc: tx('إخفاء الموقع عن الزوار وإبقاء الدخول متاحاً للإدارة فقط.', 'Hide the site from visitors and keep access admin-only.'),
                    },
                  ].map((item) => (
                    <div key={item.key} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <p className="text-[13px] font-semibold text-[#0D1117]">{item.title}</p>
                        <p className="text-[11.5px] text-[#687382]">{item.desc}</p>
                      </div>
                      <ToggleSwitch
                        label={item.title}
                        isEn={isEn}
                        checked={configDraft[item.key]}
                        onChange={(next) => {
                          configDirtyRef.current = true;
                          setConfigDraft((prev) => ({ ...prev, [item.key]: next }));
                        }}
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-4">
                  <label htmlFor="admin-site-notice" className="mb-1.5 block text-[12.5px] font-semibold text-[#0D1117]">
                    {tx('شريط تنبيه عام للمستخدمين (اختياري)', 'Global notice banner (optional)')}
                  </label>
                  <input
                    id="admin-site-notice"
                    type="text"
                    maxLength={240}
                    value={configDraft.siteNotice}
                    onChange={(e) => {
                      configDirtyRef.current = true;
                      setConfigDraft((prev) => ({ ...prev, siteNotice: e.target.value }));
                    }}
                    placeholder={tx('مثال: تحديث جديد للمكالمات متاح الآن...', 'Example: A new calling update is live...')}
                    className="h-9.5 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[13px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void handleSaveSiteConfig()}
                  className="mt-4 h-9.5 w-full rounded-lg bg-[#0F172A] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1E293B] disabled:opacity-60"
                >
                  {savingConfig ? tx('جاري الحفظ...', 'Saving...') : tx('حفظ إعدادات الموقع', 'Save site settings')}
                </button>
              </section>
            </div>
          )}

          {/* 8. AUDIT LOGS */}
          {activeTab === 'logs' && (
            <div className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-start text-[12.5px]">
                  <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[11.5px] text-[#687382]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">{tx('الإجراء', 'Action')}</th>
                      <th className="px-4 py-2.5 font-medium">{tx('الهدف', 'Target')}</th>
                      <th className="px-4 py-2.5 font-medium">{tx('التفاصيل', 'Details')}</th>
                      <th className="px-4 py-2.5 font-medium">{tx('المنفّذ', 'Actor')}</th>
                      <th className="px-4 py-2.5 font-medium">{tx('الوقت', 'Time')}</th>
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
                          {tx('لا توجد عمليات مسجلة بعد', 'No logged actions yet')}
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

          {activeTab === 'health' && (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-[#E4E8EE] bg-white px-6 py-16 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#DCE6FA] bg-[#F4F8FF] text-[#1D63ED]">
                <HeartPulse className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-[17px] font-bold text-[#0D1117]">
                {tx('سلامة الأنظمة ومراقبة الأداء', 'System Health & Performance')}
              </h2>
              <p className="mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-[#687382]">
                {tx(
                  'هذا القسم مضاف حالياً كواجهة فارغة دون أي ميزات بعد.',
                  'This section is currently added as a placeholder with no features yet.'
                )}
              </p>
            </div>
          )}

          {activeTab === 'portal' && (
            <div className="mx-auto w-full max-w-[520px] py-4">
              <section className="rounded-xl border border-[#E4E8EE] bg-white p-5 sm:p-6">
                <div className="flex items-center gap-3 border-b border-[#EEF1F5] pb-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#DCE6FA] bg-[#F4F8FF] text-[#1D63ED]">
                    <LogIn className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-[15.5px] font-bold text-[#0D1117]">
                      {tx('بوابة الدخول', 'Login Portal')}
                    </h2>
                    <p className="text-[12px] text-[#687382]">
                      {tx(
                        'التبديل مباشرة إلى أي حساب موجود بإدخال رقمه فقط دون إنشاء جلسة للمستخدم.',
                        'Switch directly into any existing account by number without creating a user session.'
                      )}
                    </p>
                  </div>
                </div>

                <form onSubmit={(e) => void handlePortalSubmit(e)} className="mt-5 space-y-4">
                  <div>
                    <label
                      htmlFor="admin-portal-number"
                      className="mb-1.5 block text-[12.5px] font-semibold text-[#0D1117]"
                    >
                      {tx('رقم الحساب', 'Account number')}
                    </label>
                    <input
                      id="admin-portal-number"
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      maxLength={20}
                      autoComplete="off"
                      value={portalNumber}
                      onChange={(e) => {
                        setPortalNumber(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 20));
                        if (portalError) setPortalError('');
                      }}
                      placeholder="01012345678"
                      className="font-id h-11 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3.5 text-center text-[16px] font-semibold tracking-[0.08em] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
                    />
                  </div>

                  {portalError && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-3 py-2 text-[12.5px] font-medium text-[#B42318]"
                    >
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{portalError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={portalBusy}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
                  >
                    <LogIn className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {portalBusy
                        ? tx('جاري فتح الحساب...', 'Opening account...')
                        : tx('دخول إلى الحساب', 'Enter account')}
                    </span>
                  </button>
                </form>

                <p className="mt-4 rounded-lg bg-[#F4F6FA] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[#525D6A]">
                  {tx(
                    'يفتح التطبيق مباشرة ببيانات الحساب المدخل دون تسجيل دخول أو إضافة أي جلسة جديدة إلى قائمة أجهزة المستخدم، ويظهر في الأعلى زر «العودة إلى لوحة التحكم» طوال فترة العرض.',
                    'The app opens fresh with the entered account data without logging in or creating any session on the user’s devices, and a "Return to Admin Dashboard" button remains at the top.'
                  )}
                </p>
              </section>
            </div>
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
                showToast(tx('تم حذف العنصر نهائياً من المهملات.', 'Item permanently deleted from trash.'));
                await loadTrash();
              }}
              onClearUser={async (ownerNumioNumber) => {
                const res = await clearAdminTrash(authToken, { owner: ownerNumioNumber });
                showToast(tx(`تم حذف ${res.deletedCount} عنصر نهائياً.`, `Permanently deleted ${res.deletedCount} item(s).`));
                if (trashOwnerFilter === ownerNumioNumber) setTrashOwnerFilter('all');
                await loadTrash();
                return res.deletedCount;
              }}
              onClearAll={async () => {
                const res = await clearAdminTrash(authToken, { all: true });
                showToast(tx(`تم إفراغ المهملات (${res.deletedCount} عنصر).`, `Trash emptied (${res.deletedCount} item(s)).`));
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
                <p dir="ltr" className="text-start text-[12px] text-[#687382] tabular-nums">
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
                  <p className="text-[11px] text-[#687382]">{tx('رسالة', 'Messages')}</p>
                </div>
                <div className="rounded-lg bg-[#F5F7FA] p-2.5">
                  <p className="text-[16px] font-bold text-[#0D1117] tabular-nums">{selectedUser.contactsCount}</p>
                  <p className="text-[11px] text-[#687382]">{tx('جهة اتصال', 'Contacts')}</p>
                </div>
                <div className="rounded-lg bg-[#F5F7FA] p-2.5">
                  <p className="text-[16px] font-bold text-[#0D1117] tabular-nums">{selectedUser.activeSessions}</p>
                  <p className="text-[11px] text-[#687382]">{tx('جلسة', 'Sessions')}</p>
                </div>
              </div>

              <div className="space-y-3 border-t border-[#EEF1F5] pt-4">
                {!selectedUser.isAdmin && (
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                      {tx('رقم Salmy (أرقام 0-9)', 'Salmy Number (digits 0-9)')}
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
                        placeholder={tx('مثال: 1 أو 550 أو 01234567890', 'e.g. 1, 550, or 01234567890')}
                        className="h-9.5 flex-1 rounded-lg border border-[#DCE2EA] px-3 text-left text-[13px] font-medium tracking-wider tabular-nums focus:border-[#1D63ED] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={generatingEditNum || userActionBusy}
                        onClick={() => void handleGenerateEditNumber()}
                        title={tx('توليد رقم عشوائي متاح', 'Generate available random number')}
                        className="inline-flex h-9.5 shrink-0 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50"
                      >
                        <Dices
                          className={`h-3.5 w-3.5 ${generatingEditNum ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{tx('عشوائي', 'Random')}</span>
                      </button>
                    </div>
                    {toEnglishDigits(editNumioNumber).replace(/\D/g, '') !==
                      selectedUser.numioNumber && (
                      <p className="mt-1 text-[11px] text-[#1D4ED8]">
                        {tx('سيتم تحديث الرقم في جهات الاتصال والمحادثات والحظر وإنهاء الجلسات القديمة تلقائياً.', 'The number will update across contacts, chats, and blocks, and old sessions will end automatically.')}
                      </p>
                    )}
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    {editIsNamedAccount ? tx('الاسم الرسمي (مقفل للآخرين)', 'Official name (locked for others)') : tx('الاسم الظاهر', 'Display name')}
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
                      <span>{tx('استخدام الاسم بدلاً من الرقم', 'Use name instead of number')}</span>
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#687382]">
                      {tx('يظهر هذا الاسم للطرف الآخر بدلاً من الرقم، ولا يملك الطرف الآخر إلا زر «حفظ» دون إمكانية تعديل الاسم.', 'Others see this official name instead of the number and can only save it without renaming.')}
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
                      <span>{tx('توثيق الحساب بالعلامة الزرقاء', 'Verify account with blue badge')}</span>
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#525D6A]">
                      {tx('تظهر شارة التوثيق الزرقاء بجانب اسم الحساب في المحادثات وجهات الاتصال والمكالمات (متاح من لوحة التحكم فقط).', 'Shows the blue verified badge next to the account name across chats, contacts, and calls (admin only).')}
                    </p>
                  </div>
                </label>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    {tx('تعيين كلمة مرور جديدة (اختياري)', 'Set new password (optional)')}
                  </label>
                  <input
                    type="password"
                    dir="ltr"
                    value={editNewPassword}
                    onChange={(e) => setEditNewPassword(e.target.value)}
                    placeholder={tx('اتركه فارغاً للإبقاء على الحالية', 'Leave blank to keep current')}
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
                  <span>{tx('حفظ التعديلات', 'Save changes')}</span>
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
                    {tx('إنهاء الجلسات', 'Revoke sessions')}
                  </button>
                  {selectedUser.totpEnabled && (
                    <button
                      type="button"
                      disabled={userActionBusy}
                      onClick={() => void handleDisableUser2FA(selectedUser)}
                      className="inline-flex h-8.5 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <ShieldOff className="h-3.5 w-3.5" />
                      {tx('تعطيل 2FA', 'Disable 2FA')}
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
                          placeholder={tx('سبب الحظر (اختياري)...', 'Ban reason (optional)...')}
                          className="h-8.5 w-full rounded-lg border border-[#E5C5C1] bg-white px-3 text-[12.5px] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={userActionBusy}
                          onClick={() => void handleToggleBan(selectedUser, true, editBanReason)}
                          className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg bg-[#C0362C] text-[12.5px] font-semibold text-white hover:bg-[#A52D24]"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          {tx('حظر الحساب', 'Ban account')}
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
                        {tx('رفع الحظر عن الحساب', 'Unban account')}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={userActionBusy}
                      onClick={() =>
                        setConfirmState({
                          title: tx('حذف الحساب نهائياً', 'Delete account permanently'),
                          description: tx(`سيتم حذف حساب ${selectedUser.displayName} (${selectedUser.numioNumber}) وجميع بياناته نهائياً.`, `Account ${selectedUser.displayName} (${selectedUser.numioNumber}) and all its data will be permanently deleted.`),
                          confirmLabel: tx('حذف نهائي', 'Delete permanently'),
                          danger: true,
                          onConfirm: async () => {
                            await deleteAdminUser(authToken, selectedUser.id);
                            showToast(tx('تم حذف الحساب نهائياً.', 'Account permanently deleted.'));
                            setSelectedUser(null);
                            void loadUsers();
                            void loadOverview();
                          },
                        })
                      }
                      className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5B8B3] bg-white text-[12px] font-medium text-[#B42318] hover:bg-[#FFF0EE]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {tx('حذف الحساب نهائياً', 'Delete account permanently')}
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
          aria-label={tx('إنشاء حساب جديد', 'Create new account')}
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
                  <h2 className="text-[15px] font-bold text-[#0D1117]">{tx('إنشاء حساب جديد', 'Create new account')}</h2>
                  <p className="text-[11.5px] text-[#687382]">
                    {tx('حدد رقماً فورياً أو ولّد رقماً عشوائياً مع تعيين كلمة مرور', 'Pick a custom number or generate a random one with a password')}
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
                  {tx('طريقة الظهور للآخرين', 'How it appears to others')}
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
                    <span>{tx('حساب برقم', 'Number account')}</span>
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
                    <span>{tx('حساب بالاسم', 'Named account')}</span>
                  </button>
                </div>
                {createIsNamed && (
                  <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[#DCE6FA] bg-[#F4F8FF] px-2.5 py-2 text-[11.5px] leading-relaxed text-[#1E40AF]">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {tx('يُخصّص لهذا الحساب رقم داخلي، ولكن عند إضافته أو مراسلته يظهر الاسم الرسمي بدلاً من الرقم، ويظهر للطرف الآخر زر «حفظ» فقط دون تعديل الاسم.', 'An internal number is assigned, but others see the official name instead and can only save it without editing.')}
                    </span>
                  </p>
                )}
              </div>

              {/* Official Name first when Named Account */}
              {createIsNamed && (
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    {tx('الاسم الرسمي للحساب', 'Official account name')} <span className="text-[#DC2626]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={createDisplayName}
                    onChange={(e) => setCreateDisplayName(e.target.value)}
                    placeholder={tx('مثال: الدعم الفني أو Salmy Official', 'e.g. Support or Salmy Official')}
                    maxLength={50}
                    className="h-10 w-full rounded-lg border border-[#DCE2EA] px-3 text-[13.5px] font-medium focus:border-[#1D63ED] focus:outline-none"
                  />
                </div>
              )}

              {/* Mode Toggle */}
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                  {createMode === 'random'
                    ? tx('تعيين الرقم الداخلي (11 رقماً عشوائياً)', 'Internal number (11 random digits)')
                    : tx('تعيين الرقم الداخلي (أي رقم 0-9)', 'Internal number (any digits 0-9)')}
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
                    <span>{tx('كتابة يدوياً', 'Custom')}</span>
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
                    <span>{tx('توليد عشوائي', 'Random')}</span>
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
                        ? tx('اضغط توليد عشوائي', 'Click generate')
                        : tx('مثال: 1 أو 550 أو 01234567890', 'e.g. 1, 550, or 01234567890')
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
                      <span>{tx('توليد', 'Generate')}</span>
                    </button>
                  )}
                  {createNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(createNumber).catch(() => {});
                        showToast(tx('تم نسخ الرقم.', 'Number copied.'));
                      }}
                      title={tx('نسخ الرقم', 'Copy number')}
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
                      {tx('الاسم الظاهر (اختياري)', 'Display name (optional)')}
                    </label>
                    <input
                      type="text"
                      value={createDisplayName}
                      onChange={(e) => setCreateDisplayName(e.target.value)}
                      placeholder={tx('افتراضياً: نفس الرقم', 'Default: same as number')}
                      maxLength={50}
                      className="h-9.5 w-full rounded-lg border border-[#DCE2EA] px-3 text-[13px] focus:border-[#1D63ED] focus:outline-none"
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-[#0D1117]">
                    {tx('البريد الإلكتروني (اختياري)', 'Email (optional)')}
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
                    {tx('كلمة المرور (6 أحرف على الأقل)', 'Password (at least 6 characters)')}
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
                    {tx('توليد كلمة مرور قوية', 'Generate strong password')}
                  </button>
                </div>
                <div className="relative flex items-center" dir="ltr">
                  <input
                    type={showCreatePassword ? 'text' : 'password'}
                    dir="ltr"
                    value={createPassword}
                    onChange={(e) => setCreatePassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    minLength={6}
                    className="h-10 w-full rounded-lg border border-[#DCE2EA] pl-3 pr-10 text-left text-[13px] focus:border-[#1D63ED] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword((s) => !s)}
                    aria-label={showCreatePassword ? tx('إخفاء كلمة المرور', 'Hide password') : tx('إظهار كلمة المرور', 'Show password')}
                    className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-[#687382] hover:bg-[#F1F5F9]"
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
                    <span>{tx('توثيق الحساب بالعلامة الزرقاء', 'Verify account with blue badge')}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#525D6A]">
                    {tx('تُمنح هذه الشارة من لوحة التحكم فقط وتظهر بجانب اسم الحساب في جميع أقسام التطبيق.', 'Granted from the admin panel only and displayed next to the account across the app.')}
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
                  <span>{creatingUser ? tx('جاري الإنشاء...', 'Creating...') : tx('إنشاء الحساب الآن', 'Create account now')}</span>
                </button>
                <button
                  type="button"
                  disabled={creatingUser}
                  onClick={() => setCreateModalOpen(false)}
                  className="inline-flex h-10 items-center justify-center rounded-lg border border-[#DCE2EA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                >
                  {tx('إلغاء', 'Cancel')}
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
                {tx('إلغاء', 'Cancel')}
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
                {confirmBusy ? tx('جاري التنفيذ...', 'Processing...') : confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
