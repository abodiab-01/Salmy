import { tx } from './i18n';

export type AttachmentKind = 'image' | 'file' | 'audio' | 'video';

export interface ApiAttachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  url: string;
  isViewOnce?: boolean;
  viewOnceOpened?: boolean;
  viewOnceOpenedAt?: string | null;
}

export interface CallMeta {
  callType: 'audio' | 'video';
  status: 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy';
  direction: 'outgoing' | 'incoming';
  durationSec: number;
}

export type GroupRole = 'owner' | 'admin' | 'member';

export interface ApiGroupMember {
  userId: string;
  numioNumber: string;
  label: string;
  isNamedAccount: boolean;
  isVerified: boolean;
  role: GroupRole;
  joinedAt: string;
}

export interface ApiGroupDetails {
  id: string;
  name: string;
  initials: string;
  description: string;
  inviteCode: string;
  ownerId: string | null;
  myRole: GroupRole;
  memberCount: number;
  members: ApiGroupMember[];
}

export interface ApiGroupInvitePreview {
  id: string;
  name: string;
  initials: string;
  description: string;
  inviteCode: string;
  memberCount: number;
  ownerLabel: string;
  ownerNumioNumber: string | null;
  ownerIsVerified: boolean;
  isMember: boolean;
  myRole: GroupRole | null;
}

export interface ApiMessage {
  id: string;
  sender: 'me' | 'them';
  text: string;
  time: string;
  read?: boolean;
  deletedForAll?: boolean;
  createdAt?: string;
  attachment?: ApiAttachment | null;
  callMeta?: CallMeta | null;
  senderUserId?: string | null;
  senderNumioNumber?: string | null;
  senderName?: string | null;
  senderIsVerified?: boolean;
  isSystem?: boolean;
  /** Client-only optimistic upload metadata while sending attachments/messages */
  pending?: boolean;
  uploadState?: 'uploading' | 'error';
  uploadProgress?: number;
  localPreviewUrl?: string | null;
  uploadError?: string;
}

export interface ApiThread {
  id: string;
  name: string;
  initials: string;
  avatar: string;
  avatarUrl?: string | null;
  subtitle: string;
  peerUserId?: string | null;
  peerNumioNumber?: string | null;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  isGroup?: boolean;
  groupInviteCode?: string | null;
  groupOwnerId?: string | null;
  groupDescription?: string;
  myGroupRole?: GroupRole | null;
  memberCount?: number;
  pinnedMessageId?: string | null;
  unreadCount?: number;
  messages: ApiMessage[];
}

export interface ApiBlockedUser {
  id: string;
  numioNumber: string;
  label: string;
  createdAt: string;
}

export interface SiteConfig {
  registrationOpen: boolean;
  maintenanceMode: boolean;
  callsEnabled: boolean;
  attachmentsEnabled: boolean;
  requirePasswordOnSignup: boolean;
  siteNotice: string;
}

export interface ApiContact {
  id: string;
  numioNumber: string;
  nickname: string;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  peerUserId?: string | null;
  avatarUrl?: string | null;
  registered: boolean;
  createdAt: string;
}

export type PrivacyAudience = 'nobody' | 'contacts' | 'everyone';
export type CallPrivacySetting = PrivacyAudience;
export type AvatarPrivacySetting = 'contacts' | 'everyone';
export type OnlinePrivacySetting = PrivacyAudience;
export type LastSeenPrivacySetting = PrivacyAudience;
export type TypingPrivacySetting = PrivacyAudience;
export type FeedPrivacySetting = 'contacts' | 'everyone';

export interface ApiUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled?: boolean;
  whoCanCall?: CallPrivacySetting;
  whoCanSeeAvatar?: AvatarPrivacySetting;
  whoCanSeeOnline?: OnlinePrivacySetting;
  whoCanSeeLastSeen?: LastSeenPrivacySetting;
  whoCanSeeTyping?: TypingPrivacySetting;
  whoCanSeeFeed?: FeedPrivacySetting;
  avatarUrl?: string | null;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  isAdmin?: boolean;
}

export interface AuthResponse {
  token: string;
  user: ApiUser;
}

export interface LoginResponse {
  requiresTwoFactor?: boolean;
  token?: string;
  user?: ApiUser;
}

export interface TwoFactorSetupResponse {
  secret: string;
  otpauthUri: string;
}

export interface GenerateNumberResponse {
  numioNumber: string;
  verifiedUnique: boolean;
}

export interface AdminStatusResponse {
  configured: boolean;
  source: 'env' | 'database' | 'none';
  databaseConfigured: boolean;
}

export interface AdminAuditLog {
  id: string;
  actorLabel: string;
  action: string;
  target: string | null;
  details: string | null;
  createdAt: string;
}

export type VipTier = 'none' | 'vip1' | 'vip2';

export interface AdminUserItem {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled: boolean;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  vipTier?: VipTier;
  isVip?: boolean;
  isBanned: boolean;
  banReason: string | null;
  bannedAt: string | null;
  isAdmin: boolean;
  activeSessions: number;
  sentMessages: number;
  contactsCount: number;
  blocksCount: number;
  lastActiveAt: string | null;
  onlineNow: boolean;
  createdAt: string;
}

export interface AdminMessageItem {
  id: string;
  threadId: string;
  threadName: string;
  ownerNumber: string;
  peerNumber: string | null;
  sender: 'me' | 'them';
  body: string;
  isRead: boolean;
  deletedForAll: boolean;
  attKind: string | null;
  attName: string | null;
  createdAt: string;
}

export interface AdminThreadItem {
  id: string;
  name: string;
  ownerNumber: string;
  peerNumber: string | null;
  hasPin: boolean;
  messagesCount: number;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface AdminAttachmentItem {
  id: string;
  kind: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  ownerNumber: string;
  createdAt: string;
}

export interface AdminBlockItem {
  id: string;
  blockerNumber: string;
  blockedNumber: string;
  label: string | null;
  createdAt: string;
}

export interface AdminCallItem {
  id: string;
  callType: string;
  status: string;
  durationSec: number;
  callerNumber: string;
  calleeNumber: string;
  createdAt: string;
}

export interface AdminSessionItem {
  id: string;
  userId: string;
  numioNumber: string;
  displayName: string;
  isCurrent: boolean;
  isAdmin: boolean;
  onlineNow: boolean;
  lastActiveAt: string;
  createdAt: string;
}

export type AdminTrashItemType = 'message' | 'thread' | 'call';

export interface AdminTrashAttachmentMeta {
  id: string;
  kind: 'image' | 'file' | 'audio';
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
}

export interface AdminTrashCallMeta {
  callType: 'audio' | 'video';
  status: 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy' | string;
  direction: 'outgoing' | 'incoming';
  durationSec: number;
}

export interface AdminTrashThreadMessage {
  id: string;
  sender: 'me' | 'them';
  body: string;
  createdAt: string;
  deletedForAll?: boolean;
  attachment?: AdminTrashAttachmentMeta | null;
  callMeta?: AdminTrashCallMeta | null;
}

export interface AdminTrashItem {
  id: string;
  ownerUserId: string | null;
  ownerNumioNumber: string;
  ownerDisplayName: string;
  itemType: AdminTrashItemType;
  title: string;
  peerNumioNumber: string | null;
  peerName: string | null;
  payload: {
    scope?: 'me' | 'everyone';
    messageId?: string;
    threadId?: string;
    sender?: 'me' | 'them';
    body?: string;
    createdAt?: string;
    attachment?: AdminTrashAttachmentMeta | null;
    callMeta?: AdminTrashCallMeta | null;
    messageCount?: number;
    messages?: AdminTrashThreadMessage[];
    callId?: string;
    callType?: 'audio' | 'video';
    status?: string;
    direction?: 'outgoing' | 'incoming';
    durationSec?: number;
    [key: string]: unknown;
  };
  deletedAt: string;
}

export interface AdminTrashUserSummary {
  ownerNumioNumber: string;
  ownerDisplayName: string;
  total: number;
  messages: number;
  threads: number;
  calls: number;
  latestDeletedAt: string;
}

export interface AdminTrashResponse {
  items: AdminTrashItem[];
  users: AdminTrashUserSummary[];
  counts: {
    total: number;
    messages: number;
    threads: number;
    calls: number;
    usersCount: number;
  };
}

export interface AdminOverviewResponse {
  allowedPrefixes: string[];
  siteConfig: SiteConfig;
  stats: {
    totalUsers: number;
    usersWithEmail: number;
    usersWithPassword: number;
    usersWith2FA: number;
    bannedUsers: number;
    newUsersLast7d: number;
    activeSessions: number;
    onlineNow: number;
    totalThreads: number;
    totalMessages: number;
    deletedMessages: number;
    attachmentMessages: number;
    newMessagesLast7d: number;
    totalContacts: number;
    totalBlocks: number;
    totalAttachments: number;
    totalAttachmentBytes: number;
    imagesCount: number;
    filesCount: number;
    audioCount: number;
    totalCalls: number;
    videoCalls: number;
    audioCalls: number;
    completedCalls: number;
    totalCallDurationSec: number;
  };
  dailyActivity: Array<{ day: string; users: number; messages: number }>;
  prefixDistribution: Array<{ prefix: string; count: number }>;
  recentUsers: Array<{
    id: string;
    numioNumber: string;
    displayName: string;
    hasEmail: boolean;
    hasPassword: boolean;
    totpEnabled?: boolean;
    isBanned?: boolean;
    isAdmin?: boolean;
    createdAt: string;
  }>;
  recentLogs: AdminAuditLog[];
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface AuthInvalidatedEvent {
  status: number;
  code?: string;
  message?: string;
}

type AuthInvalidatedListener = (event: AuthInvalidatedEvent) => void;
const authInvalidatedListeners = new Set<AuthInvalidatedListener>();

export function subscribeAuthInvalidated(listener: AuthInvalidatedListener): () => void {
  authInvalidatedListeners.add(listener);
  return () => {
    authInvalidatedListeners.delete(listener);
  };
}

export function notifyAuthInvalidated(event: AuthInvalidatedEvent): void {
  for (const listener of authInvalidatedListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

function shouldInvalidateSession(url: string, status: number, code?: string): boolean {
  const isBanned = status === 403 && code === 'ACCOUNT_BANNED';
  if (status !== 401 && !isBanned) return false;
  if (
    url.startsWith('/api/auth/login') ||
    url.startsWith('/api/auth/signup') ||
    url.startsWith('/api/auth/logout') ||
    url.startsWith('/api/auth/me') ||
    url.startsWith('/api/auth/generate-number') ||
    url.startsWith('/api/auth/2fa/')
  ) {
    return false;
  }
  if (activePortalToken && !url.startsWith('/api/admin/')) {
    return false;
  }
  return true;
}

let activePortalToken: string | null = null;

export function setAdminPortalToken(portalToken: string | null): void {
  activePortalToken = portalToken && portalToken.length > 0 ? portalToken : null;
}

function buildPortalHeaders(url: string): Record<string, string> {
  if (!activePortalToken) return {};
  if (url.startsWith('/api/admin/') || url.startsWith('/api/auth/logout')) return {};
  return { 'X-Admin-Portal-Token': activePortalToken };
}

function buildAuthHeaders(token?: string | null): Record<string, string> {
  if (token && token.length >= 32) {
    return { Authorization: `Bearer ${token}` };
  }
  return {};
}

async function requestJson<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: 'include',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'Salmy',
      ...buildPortalHeaders(url),
      ...(options.headers ?? {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!response.ok) {
    const code = typeof payload.code === 'string' ? payload.code : undefined;
    const message =
      payload.error || tx('حدث خطأ أثناء الاتصال بالخادم.', 'A server connection error occurred.');
    if (shouldInvalidateSession(url, response.status, code)) {
      notifyAuthInvalidated({ status: response.status, code, message });
    }
    throw new ApiError(message, response.status, code);
  }
  return payload;
}

export async function generateNumioNumber(): Promise<GenerateNumberResponse> {
  return requestJson<GenerateNumberResponse>('/api/auth/generate-number');
}

export async function restoreSession(): Promise<ApiUser | null> {
  try {
    const data = await requestJson<{ user: ApiUser }>('/api/auth/me');
    return data.user ?? null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return null;
    }
    throw err;
  }
}

export async function signupWithApi(payload: {
  numioNumber: string;
  password?: string;
  email?: string;
}): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function loginWithApi(payload: {
  numioNumber: string;
  password: string;
  totpCode?: string;
}): Promise<LoginResponse> {
  return requestJson<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAccountSettings(
  token: string,
  payload: {
    displayName?: string;
    password?: string;
    email?: string;
    whoCanCall?: CallPrivacySetting;
    whoCanSeeAvatar?: AvatarPrivacySetting;
    whoCanSeeOnline?: OnlinePrivacySetting;
    whoCanSeeLastSeen?: LastSeenPrivacySetting;
    whoCanSeeTyping?: TypingPrivacySetting;
    whoCanSeeFeed?: FeedPrivacySetting;
  }
): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/account', {
    method: 'PATCH',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function uploadAccountAvatar(
  token: string,
  payload: { mimeType: string; dataBase64: string }
): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/avatar', {
    method: 'PUT',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function deleteAccountAvatar(token: string): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/avatar', {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
  return data.user;
}

export async function setupTwoFactor(token: string): Promise<TwoFactorSetupResponse> {
  return requestJson<TwoFactorSetupResponse>('/api/auth/2fa/setup', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function enableTwoFactor(token: string, code: string): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/2fa/enable', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ code }),
  });
  return data.user;
}

export async function disableTwoFactor(token: string, code: string): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/2fa/disable', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ code }),
  });
  return data.user;
}

export async function logoutWithApi(token?: string | null): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchUserThreads(token: string): Promise<ApiThread[]> {
  const data = await requestJson<{ threads: ApiThread[] }>('/api/threads', {
    headers: buildAuthHeaders(token),
  });
  return data.threads;
}

export async function markThreadRead(
  token: string,
  threadId: string
): Promise<{ ok: boolean; readCount: number; unreadCount: number }> {
  return requestJson<{ ok: boolean; readCount: number; unreadCount: number }>(
    `/api/threads/${encodeURIComponent(threadId)}/read`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
    }
  );
}

export async function markThreadUnread(
  token: string,
  threadId: string
): Promise<{ ok: boolean; unreadCount: number }> {
  return requestJson<{ ok: boolean; unreadCount: number }>(
    `/api/threads/${encodeURIComponent(threadId)}/unread`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
    }
  );
}

export async function markAllThreadsRead(
  token: string
): Promise<{ ok: boolean; updatedCount: number }> {
  return requestJson<{ ok: boolean; updatedCount: number }>('/api/threads/read-all', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function sendThreadMessage(
  token: string,
  threadId: string,
  text: string
): Promise<ApiMessage> {
  const data = await requestJson<{ message: ApiMessage }>(
    `/api/threads/${encodeURIComponent(threadId)}/messages`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ text }),
    }
  );
  return data.message;
}

export async function uploadThreadAttachment(
  token: string,
  threadId: string,
  payload: {
    kind: AttachmentKind;
    fileName: string;
    mimeType: string;
    dataBase64: string;
    caption?: string;
    durationSec?: number;
    viewOnce?: boolean;
  },
  options?: {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  }
): Promise<ApiMessage> {
  const url = `/api/threads/${encodeURIComponent(threadId)}/attachments`;
  const onProgress = options?.onProgress;
  const signal = options?.signal;

  if (!onProgress && !signal) {
    const data = await requestJson<{ message: ApiMessage }>(url, {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(payload),
    });
    return data.message;
  }

  return new Promise<ApiMessage>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError(tx('تم إلغاء الإرسال.', 'Upload cancelled.'), 0));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = true;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'Salmy',
      ...buildPortalHeaders(url),
      ...buildAuthHeaders(token),
    };
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(98, Math.max(2, Math.round((event.loaded / event.total) * 100)));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      cleanup();
      let data: { error?: string; code?: string; message?: ApiMessage } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}') as {
          error?: string;
          code?: string;
          message?: ApiMessage;
        };
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.message) {
        onProgress?.(100);
        resolve(data.message);
        return;
      }
      const code = typeof data.code === 'string' ? data.code : undefined;
      const message =
        data.error || tx('حدث خطأ أثناء رفع المرفق.', 'An error occurred while uploading the attachment.');
      if (shouldInvalidateSession(url, xhr.status, code)) {
        notifyAuthInvalidated({ status: xhr.status, code, message });
      }
      reject(new ApiError(message, xhr.status, code));
    };

    xhr.onerror = () => {
      cleanup();
      reject(new ApiError(tx('تعذر الاتصال بالخادم أثناء الرفع.', 'Connection failed while uploading.'), 0));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new ApiError(tx('تم إلغاء الإرسال.', 'Upload cancelled.'), 0));
    };

    try {
      xhr.send(JSON.stringify(payload));
    } catch {
      cleanup();
      reject(new ApiError(tx('تعذر بدء رفع المرفق.', 'Could not start upload.'), 0));
    }
  });
}

export async function fetchAttachmentBlob(token: string, url: string): Promise<Blob> {
  const response = await fetch(url, {
    credentials: 'include',
    headers: {
      'X-Requested-With': 'Salmy',
      ...buildPortalHeaders(url),
      ...buildAuthHeaders(token),
    },
  });
  if (!response.ok) {
    if (shouldInvalidateSession(url, response.status)) {
      notifyAuthInvalidated({ status: response.status });
    }
    throw new ApiError(tx('تعذر تحميل المرفق.', 'Could not download the attachment.'), response.status);
  }
  return response.blob();
}

export async function openViewOnceAttachmentBlob(token: string, url: string): Promise<Blob> {
  const targetUrl = url.includes('?') ? `${url}&openViewOnce=1` : `${url}?openViewOnce=1`;
  const response = await fetch(targetUrl, {
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'X-Requested-With': 'Salmy',
      ...buildPortalHeaders(targetUrl),
      ...buildAuthHeaders(token),
    },
  });
  if (!response.ok) {
    if (shouldInvalidateSession(targetUrl, response.status)) {
      notifyAuthInvalidated({ status: response.status });
    }
    let message = tx('تعذر فتح مرفق العرض لمرة واحدة.', 'Could not open view-once attachment.');
    if (response.status === 410) {
      message = tx('تم فتح هذا المرفق مسبقاً وانتهت صلاحيته.', 'This view-once attachment was already opened.');
    } else if (response.status === 403) {
      message = tx('لا يمكن فتح هذا المرفق بعد إرساله.', 'You cannot open this view-once attachment.');
    }
    throw new ApiError(message, response.status);
  }
  return response.blob();
}

export async function fetchContacts(token: string): Promise<ApiContact[]> {
  const data = await requestJson<{ contacts: ApiContact[] }>('/api/contacts', {
    headers: buildAuthHeaders(token),
  });
  return data.contacts;
}

export interface ContactLookupResult {
  found: boolean;
  registered: boolean;
  numioNumber?: string;
  isNamedAccount: boolean;
  isVerified?: boolean;
  officialName?: string | null;
}

export async function lookupContact(
  token: string,
  query: string
): Promise<ContactLookupResult> {
  return requestJson<ContactLookupResult>(
    `/api/contacts/lookup?q=${encodeURIComponent(query.trim())}`,
    {
      headers: buildAuthHeaders(token),
    }
  );
}

export async function addContact(
  token: string,
  payload: { numioNumber?: string; identifier?: string; nickname?: string }
): Promise<ApiContact> {
  const data = await requestJson<{ contact: ApiContact }>('/api/contacts', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
  });
  return data.contact;
}

export async function deleteContact(token: string, contactId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/contacts/${encodeURIComponent(contactId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function startChatWithContact(
  token: string,
  contactId: string
): Promise<string> {
  const data = await requestJson<{ threadId: string }>(
    `/api/contacts/${encodeURIComponent(contactId)}/chat`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
    }
  );
  return data.threadId;
}

export interface DirectThreadResolution {
  threadId: string | null;
  peerUserId: string | null;
  numioNumber: string;
  nickname: string;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  registered: boolean;
  blockedByMe: boolean;
  blockedByPeer: boolean;
}

export async function startOrResolveDirectThread(
  token: string,
  numioNumber: string,
  ensureThread = true
): Promise<DirectThreadResolution> {
  return requestJson<DirectThreadResolution>('/api/threads/direct', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ numioNumber, ensureThread }),
  });
}

export async function fetchAdminStatus(): Promise<AdminStatusResponse> {
  return requestJson<AdminStatusResponse>('/api/admin/status');
}

export async function setupAdminPasscode(passcode: string): Promise<string> {
  const data = await requestJson<{ token: string }>('/api/admin/setup', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
  return data.token;
}

export async function loginAdmin(passcode: string): Promise<string> {
  const data = await requestJson<{ token: string }>('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ passcode }),
  });
  return data.token;
}

export async function logoutAdmin(token: string): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/admin/logout', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminOverview(token: string): Promise<AdminOverviewResponse> {
  return requestJson<AdminOverviewResponse>('/api/admin/overview', {
    headers: buildAuthHeaders(token),
  });
}

export async function saveAdminPrefixes(
  token: string,
  prefixes: string[]
): Promise<string[]> {
  const data = await requestJson<{ allowedPrefixes: string[] }>('/api/admin/prefixes', {
    method: 'PUT',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ prefixes }),
  });
  return data.allowedPrefixes;
}

export async function fetchSiteConfig(): Promise<SiteConfig> {
  const data = await requestJson<{ config: SiteConfig }>('/api/site/config');
  return data.config;
}

export async function deleteThread(token: string, threadId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function deleteMessage(
  token: string,
  threadId: string,
  messageId: string,
  scope: 'me' | 'everyone'
): Promise<{ ok: boolean; mode: 'me' | 'everyone'; messageId: string }> {
  return requestJson<{ ok: boolean; mode: 'me' | 'everyone'; messageId: string }>(
    `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}?scope=${scope}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(token),
    }
  );
}

export async function pinThreadMessage(
  token: string,
  threadId: string,
  messageId: string | null
): Promise<{ ok: boolean; pinnedMessageId: string | null }> {
  return requestJson<{ ok: boolean; pinnedMessageId: string | null }>(
    `/api/threads/${encodeURIComponent(threadId)}/pin`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ messageId }),
    }
  );
}

export async function fetchBlockedUsers(token: string): Promise<ApiBlockedUser[]> {
  const data = await requestJson<{ blocks: ApiBlockedUser[] }>('/api/blocks', {
    headers: buildAuthHeaders(token),
  });
  return data.blocks;
}

export async function blockUser(
  token: string,
  numioNumber: string,
  label?: string
): Promise<ApiBlockedUser> {
  const data = await requestJson<{ block: ApiBlockedUser }>('/api/blocks', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ numioNumber, label }),
  });
  return data.block;
}

export async function unblockUser(token: string, numioNumber: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/blocks/${encodeURIComponent(numioNumber)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export interface ApiCallLogItem {
  id: string;
  callType: 'audio' | 'video';
  status: 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy';
  direction: 'outgoing' | 'incoming';
  durationSec: number;
  createdAt: string;
  peerUserId: string | null;
  peerNumioNumber: string;
  peerName: string;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  threadId: string | null;
}

export async function fetchCallHistory(token: string): Promise<ApiCallLogItem[]> {
  const data = await requestJson<{ calls: ApiCallLogItem[] }>('/api/calls/history', {
    headers: buildAuthHeaders(token),
  });
  return Array.isArray(data.calls) ? data.calls : [];
}

export async function clearCallHistory(token: string): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/calls/history', {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export interface IceServersResponse {
  iceServers: RTCIceServer[];
  turnConfigured: boolean;
  ttlSec: number;
}

export async function fetchIceServersWithMeta(token: string): Promise<IceServersResponse> {
  const data = await requestJson<{
    iceServers?: RTCIceServer[];
    turnConfigured?: boolean;
    ttlSec?: number;
  }>('/api/calls/ice-servers', {
    headers: buildAuthHeaders(token),
  });
  return {
    iceServers: Array.isArray(data.iceServers) ? data.iceServers : [],
    turnConfigured: Boolean(data.turnConfigured),
    ttlSec:
      typeof data.ttlSec === 'number' && Number.isFinite(data.ttlSec) && data.ttlSec > 0
        ? data.ttlSec
        : 1800,
  };
}

export async function fetchIceServers(token: string): Promise<RTCIceServer[]> {
  const { iceServers } = await fetchIceServersWithMeta(token);
  return iceServers;
}

export async function uploadCallRecording(
  token: string,
  params: {
    callId: string;
    callType: 'audio' | 'video';
    direction: 'outgoing' | 'incoming';
    durationSec: number;
    peerNumber?: string | null;
    mimeType: string;
    blob: Blob;
  }
): Promise<void> {
  const url = `/api/calls/${encodeURIComponent(params.callId)}/recording`;
  const headers: Record<string, string> = {
    'Content-Type': params.mimeType || (params.callType === 'video' ? 'video/webm' : 'audio/webm'),
    'X-Requested-With': 'Salmy',
    'X-Call-Type': params.callType,
    'X-Call-Direction': params.direction,
    'X-Call-Duration': String(Math.max(0, Math.round(params.durationSec))),
    ...buildPortalHeaders(url),
    ...buildAuthHeaders(token),
  };
  if (params.peerNumber) {
    headers['X-Peer-Number'] = params.peerNumber;
  }

  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: params.blob,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    const code = typeof payload.code === 'string' ? payload.code : undefined;
    if (shouldInvalidateSession(url, response.status, code)) {
      notifyAuthInvalidated({ status: response.status, code, message: payload.error });
    }
    throw new ApiError(
      payload.error || tx('تعذر حفظ تسجيل المكالمة.', 'Could not save call recording.'),
      response.status,
      code
    );
  }
}

// Comprehensive Admin APIs
export async function fetchAdminUsers(
  token: string,
  params: { search?: string; status?: string; limit?: number; offset?: number } = {}
): Promise<{ total: number; users: AdminUserItem[] }> {
  const q = new URLSearchParams();
  if (params.search) q.set('search', params.search);
  if (params.status) q.set('status', params.status);
  if (params.limit) q.set('limit', String(params.limit));
  if (params.offset) q.set('offset', String(params.offset));
  return requestJson<{ total: number; users: AdminUserItem[] }>(
    `/api/admin/users?${q.toString()}`,
    { headers: buildAuthHeaders(token) }
  );
}

export async function generateAdminRandomNumber(
  token: string
): Promise<{ numioNumber: string; verifiedUnique: boolean }> {
  return requestJson<{ numioNumber: string; verifiedUnique: boolean }>(
    '/api/admin/generate-number',
    { headers: buildAuthHeaders(token) }
  );
}

export async function createAdminUser(
  token: string,
  payload: {
    mode: 'custom' | 'random';
    numioNumber?: string;
    displayName?: string;
    isNamedAccount?: boolean;
    isVerified?: boolean;
    vipTier?: VipTier;
    isVip?: boolean;
    password: string;
    email?: string;
  }
): Promise<AdminUserItem> {
  const data = await requestJson<{ user: AdminUserItem }>('/api/admin/users', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
  });
  return data.user;
}

export async function updateAdminUser(
  token: string,
  userId: string,
  payload: {
    displayName?: string;
    newNumioNumber?: string;
    isNamedAccount?: boolean;
    isVerified?: boolean;
    vipTier?: VipTier;
    isVip?: boolean;
    isBanned?: boolean;
    banReason?: string | null;
    disableTwoFactor?: boolean;
    newPassword?: string;
  }
): Promise<{
  ok: boolean;
  numioNumber?: string;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  vipTier?: VipTier;
  isVip?: boolean;
}> {
  return requestJson<{
    ok: boolean;
    numioNumber?: string;
    isNamedAccount?: boolean;
    isVerified?: boolean;
    vipTier?: VipTier;
    isVip?: boolean;
  }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(payload),
    }
  );
}

export async function revokeAdminUserSessions(token: string, userId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
    }
  );
}

export async function deleteAdminUser(token: string, userId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminMessages(
  token: string,
  params: { search?: string; kind?: string } = {}
): Promise<AdminMessageItem[]> {
  const q = new URLSearchParams();
  if (params.search) q.set('search', params.search);
  if (params.kind) q.set('kind', params.kind);
  const data = await requestJson<{ messages: AdminMessageItem[] }>(
    `/api/admin/messages?${q.toString()}`,
    { headers: buildAuthHeaders(token) }
  );
  return data.messages;
}

export async function deleteAdminMessage(token: string, messageId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/messages/${encodeURIComponent(messageId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminThreads(
  token: string,
  search = ''
): Promise<AdminThreadItem[]> {
  const q = search ? `?search=${encodeURIComponent(search)}` : '';
  const data = await requestJson<{ threads: AdminThreadItem[] }>(`/api/admin/threads${q}`, {
    headers: buildAuthHeaders(token),
  });
  return data.threads;
}

export async function deleteAdminThread(token: string, threadId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminAttachments(token: string): Promise<AdminAttachmentItem[]> {
  const data = await requestJson<{ attachments: AdminAttachmentItem[] }>(
    '/api/admin/attachments',
    { headers: buildAuthHeaders(token) }
  );
  return data.attachments;
}

export async function deleteAdminAttachment(token: string, attId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/attachments/${encodeURIComponent(attId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminBlocks(token: string): Promise<AdminBlockItem[]> {
  const data = await requestJson<{ blocks: AdminBlockItem[] }>('/api/admin/blocks', {
    headers: buildAuthHeaders(token),
  });
  return data.blocks;
}

export async function deleteAdminBlock(token: string, blockId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/blocks/${encodeURIComponent(blockId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminCalls(token: string): Promise<AdminCallItem[]> {
  const data = await requestJson<{ calls: AdminCallItem[] }>('/api/admin/calls', {
    headers: buildAuthHeaders(token),
  });
  return data.calls;
}

export async function fetchAdminSessions(token: string): Promise<AdminSessionItem[]> {
  const data = await requestJson<{ sessions: AdminSessionItem[] }>('/api/admin/sessions', {
    headers: buildAuthHeaders(token),
  });
  return data.sessions;
}

export async function deleteAdminSession(token: string, sessionId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function revokeAllAdminSessions(token: string): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/admin/sessions/revoke-all', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function saveAdminSiteConfig(
  token: string,
  patch: Partial<SiteConfig>
): Promise<SiteConfig> {
  const data = await requestJson<{ config: SiteConfig }>('/api/admin/settings', {
    method: 'PUT',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(patch),
  });
  return data.config;
}

export async function enterAdminPortal(
  token: string,
  numioNumber: string
): Promise<{ user: ApiUser; portalToken: string }> {
  return requestJson<{ user: ApiUser; portalToken: string }>('/api/admin/portal/enter', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ numioNumber }),
  });
}

export interface AdminViewOnceItem {
  id: string;
  kind: AttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  direction: 'sent' | 'received';
  peerName: string | null;
  peerNumioNumber: string | null;
  isOpened: boolean;
  openedAt: string | null;
  openedByNumber: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  createdAt: string;
}

export async function fetchAdminViewOnceAttachments(
  token: string,
  ownerNumioNumber: string
): Promise<AdminViewOnceItem[]> {
  const data = await requestJson<{ items: AdminViewOnceItem[] }>(
    `/api/admin/portal/view-once?owner=${encodeURIComponent(ownerNumioNumber)}`,
    { headers: buildAuthHeaders(token) }
  );
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchAdminLogs(token: string): Promise<AdminAuditLog[]> {
  const data = await requestJson<{ logs: AdminAuditLog[] }>('/api/admin/logs', {
    headers: buildAuthHeaders(token),
  });
  return data.logs;
}

export async function fetchAdminTrash(
  token: string,
  params: { owner?: string; type?: 'all' | AdminTrashItemType; q?: string } = {}
): Promise<AdminTrashResponse> {
  const q = new URLSearchParams();
  if (params.owner && params.owner !== 'all') q.set('owner', params.owner);
  if (params.type && params.type !== 'all') q.set('type', params.type);
  if (params.q && params.q.trim()) q.set('q', params.q.trim());
  const qs = q.toString();
  return requestJson<AdminTrashResponse>(`/api/admin/trash${qs ? `?${qs}` : ''}`, {
    headers: buildAuthHeaders(token),
  });
}

export async function deleteAdminTrashItem(token: string, id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/admin/trash/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function clearAdminTrash(
  token: string,
  options: { owner?: string; type?: AdminTrashItemType; all?: boolean }
): Promise<{ deletedCount: number }> {
  const q = new URLSearchParams();
  if (options.owner) q.set('owner', options.owner);
  if (options.type) q.set('type', options.type);
  if (options.all) q.set('all', 'true');
  const data = await requestJson<{ ok: boolean; deletedCount: number }>(
    `/api/admin/trash?${q.toString()}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(token),
    }
  );
  return { deletedCount: Number(data.deletedCount ?? 0) };
}

// ==========================================
// Group Chat API Helpers
// ==========================================

export async function createGroup(
  token: string,
  payload: { name: string; description?: string; inviteCode?: string; memberNumbers?: string[] }
): Promise<{ group: ApiGroupDetails; groupId: string; skippedNumbers: string[] }> {
  return requestJson<{ group: ApiGroupDetails; groupId: string; skippedNumbers: string[] }>(
    '/api/groups',
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchGroupInvitePreview(
  token: string,
  code: string
): Promise<ApiGroupInvitePreview> {
  const data = await requestJson<{ preview: ApiGroupInvitePreview }>(
    `/api/groups/invite/${encodeURIComponent(code)}`,
    {
      headers: buildAuthHeaders(token),
    }
  );
  return data.preview;
}

export async function joinGroupByInvite(
  token: string,
  code: string
): Promise<{ ok: boolean; alreadyMember: boolean; groupId: string }> {
  return requestJson<{ ok: boolean; alreadyMember: boolean; groupId: string }>(
    `/api/groups/invite/${encodeURIComponent(code)}/join`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
    }
  );
}

export async function fetchGroupDetails(
  token: string,
  groupId: string
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}`,
    {
      headers: buildAuthHeaders(token),
    }
  );
  return data.group;
}

export async function updateGroupInfo(
  token: string,
  groupId: string,
  patch: { name?: string; description?: string }
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(patch),
    }
  );
  return data.group;
}

export async function addGroupMember(
  token: string,
  groupId: string,
  numioNumber: string
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}/members`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ numioNumber }),
    }
  );
  return data.group;
}

export async function removeGroupMember(
  token: string,
  groupId: string,
  targetUserId: string
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(targetUserId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(token),
    }
  );
  return data.group;
}

export async function updateGroupMemberRole(
  token: string,
  groupId: string,
  targetUserId: string,
  role: 'admin' | 'member'
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(targetUserId)}/role`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ role }),
    }
  );
  return data.group;
}

export async function transferGroupOwnership(
  token: string,
  groupId: string,
  newOwnerUserId: string
): Promise<ApiGroupDetails> {
  const data = await requestJson<{ group: ApiGroupDetails }>(
    `/api/groups/${encodeURIComponent(groupId)}/transfer-ownership`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ newOwnerUserId }),
    }
  );
  return data.group;
}

export async function leaveGroup(
  token: string,
  groupId: string
): Promise<{
  ok: boolean;
  groupDeleted: boolean;
  newOwnerUserId: string | null;
  newOwnerLabel: string | null;
}> {
  return requestJson(`/api/groups/${encodeURIComponent(groupId)}/leave`, {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function regenerateGroupInvite(
  token: string,
  groupId: string,
  inviteCode?: string
): Promise<string> {
  const data = await requestJson<{ ok: boolean; inviteCode: string }>(
    `/api/groups/${encodeURIComponent(groupId)}/regenerate-invite`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(inviteCode ? { inviteCode } : {}),
    }
  );
  return data.inviteCode;
}

// ------------------------------------------------------------------
// Horizontal Database Sharding Monitoring & Admin API
// ------------------------------------------------------------------

export type ShardPoolGroup = 'site_data' | 'site_media' | 'panel_data' | 'panel_media';
export type ShardNodeStatus = 'healthy' | 'degraded' | 'offline' | 'draining' | 'unconfigured';

export interface ShardNodeSnapshot {
  config: {
    id: string;
    envKey: string;
    poolGroup: ShardPoolGroup;
    slotIndex: number;
    backendKind: 'postgres' | 'object_storage' | 'unconfigured';
    redactedEndpoint: string;
    isLegacyFallback: boolean;
    weight: number;
    virtualShardCount: number;
    configured: boolean;
    region?: string;
    bucket?: string;
    envSlot?: number;
    configSource?: 'storage_config_database' | 'storage_config_object_storage' | 'storage_config' | 's3_env';
    authType?: 'none' | 'bearer' | 's3_sigv4';
  };
  status: ShardNodeStatus;
  schemaVersion: number;
  circuitBreaker: {
    state: 'closed' | 'open' | 'half_open';
    consecutiveFailures: number;
    openedAt: string | null;
    nextProbeAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  };
  metrics: {
    reads: number;
    writes: number;
    errors: number;
    retries: number;
    dedupHits: number;
    activeConnections: number;
    peakActiveConnections: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
    lastLatencyMs: number | null;
    storageSizeBytes: number;
    recordCount: number;
    distributionPercent: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastHealthCheckAt: string | null;
  };
  draining: boolean;
  availableForWrite: boolean;
  availableForRead: boolean;
}

export interface ShardingSchemaReport {
  runId: string;
  mode: 'dry_run' | 'apply_missing';
  startedAt: string;
  finishedAt: string;
  appVersion: string;
  targetSchemaVersion: number;
  totalMissing: number;
  totalCreated: number;
  totalWarnings: number;
  nodes: Array<{
    nodeId: string;
    envKey: string;
    poolGroup: ShardPoolGroup;
    checkedAt: string;
    reachable: boolean;
    latencyMs: number;
    appliedVersion: number;
    targetVersion: number;
    appliedMigrations: string[];
    missingItems: Array<{
      category: string;
      name: string;
      tableName: string;
      action: string;
      detail: string;
    }>;
    warnings: string[];
    error: string | null;
  }>;
}

export interface ShardingConsistencyReport {
  checkedAt: string;
  poolGroupsChecked: ShardPoolGroup[];
  recordsScanned: number;
  issueCount: number;
  healthy: boolean;
  issues: Array<{
    recordId: string;
    entityType: string;
    poolGroup: ShardPoolGroup;
    issueType: string;
    expectedShardId: string;
    actualShardId: string | null;
    detail: string;
    detectedAt: string;
  }>;
}

export interface ShardingRebalancePlan {
  planId: string;
  poolGroup: ShardPoolGroup;
  createdAt: string;
  totalRecordsAnalyzed: number;
  proposedMoves: Array<{
    recordId: string;
    entityType: string;
    sourceShardId: string;
    targetShardId: string;
    sizeBytes: number;
    reason: string;
  }>;
  totalBytesToMove: number;
  currentDistribution: Record<string, { records: number; bytes: number; percent: number }>;
  projectedDistribution: Record<string, { records: number; bytes: number; percent: number }>;
  dryRunOnly: boolean;
  warnings: string[];
}

export interface ShardingRebalanceJob {
  jobId: string;
  poolGroup: ShardPoolGroup;
  status: 'planned' | 'running' | 'verifying' | 'completed' | 'rolled_back' | 'failed';
  totalItems: number;
  copiedItems: number;
  verifiedItems: number;
  switchedItems: number;
  rolledBackItems?: number;
  failedItems: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  sourceShards?: string[];
  targetShards?: string[];
  lastError: string | null;
  canRollback: boolean;
}

export type ShardingRegistryStatus = 'active' | 'migrating' | 'deleted' | 'tombstoned';

export interface ShardingRegistryEntry {
  recordId: string;
  entityType: string;
  poolGroup: ShardPoolGroup;
  shardId: string;
  locationUri: string;
  schemaVersion: number;
  contentHash: string | null;
  sizeBytes: number;
  status: ShardingRegistryStatus;
  version: number;
  replicaShards: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ShardingMigrationRecord {
  id: string;
  version: number;
  description: string;
  checksum: string;
  appVersion: string;
  rollbackNote: string;
  appliedAt: string;
}

export interface ShardingMigrationHistoryNode {
  nodeId: string;
  envKey: string;
  poolGroup: ShardPoolGroup;
  migrations: ShardingMigrationRecord[];
}

export interface ShardingConfigValidationResponse {
  present: boolean;
  valid: boolean;
  parsedAt: string;
  totalEndpoints: number;
  counts: {
    postgres: number;
    objectStorage: number;
    database: number;
    images: number;
    panel: number;
    panel_images: number;
  };
  groupValid: {
    postgres: boolean;
    objectStorage: boolean;
  };
  diagnostics: Array<{
    level: 'error' | 'warning';
    group: 'postgres' | 'object_storage' | 'root';
    messageAr: string;
  }>;
}

export type ShardConfigSource = 'storage_config' | 'unconfigured';
export type PoolConfigSource =
  | 'storage_config_database'
  | 'storage_config_object_storage'
  | 'unconfigured';

export interface PostgresEnvSlotSummary {
  slot: number;
  envKey: string;
  id: string;
  configured: boolean;
  valid: boolean;
  duplicate: boolean;
  redactedEndpoint: string;
  errorAr: string | null;
}

export interface ObjectStorageEnvSlotSummary {
  slot: number;
  envKey: string;
  id: string;
  enabled: boolean;
  configured: boolean;
  valid: boolean;
  duplicate: boolean;
  bucket: string | null;
  region: string | null;
  redactedEndpoint: string;
  missingKeys: string[];
  errorAr: string | null;
}

export interface ShardingOverviewResponse {
  generatedAt: string;
  architectureMode: 'sharded' | 'invalid_config' | 'unconfigured';
  legacyFallbackActive: boolean;
  configSource: ShardConfigSource;
  storageConfigStatus: ShardingConfigValidationResponse;
  postgresDatabases: ShardNodeSnapshot[];
  objectStorages: ShardNodeSnapshot[];
  postgresEnvStatus: PostgresEnvSlotSummary[];
  objectStorageEnvStatus: ObjectStorageEnvSlotSummary[];
  consistencyDisclaimerAr: string;
  availabilityDisclaimerAr: string;
  pools: Array<{
    spec: {
      id: ShardPoolGroup;
      labelAr: string;
      descriptionAr: string;
      envPrefixes: string[];
      requiredSlotNames: string[];
      supportsObjectStorage: boolean;
    };
    configSource: PoolConfigSource;
    nodes: ShardNodeSnapshot[];
    totalConfiguredNodes: number;
    healthyNodes: number;
    degradedNodes: number;
    offlineNodes: number;
    totalRecords: number;
    totalBytes: number;
    totalReads: number;
    totalWrites: number;
    virtualShardsTotal: number;
  }>;
  registryStats: {
    cachedEntries: number;
    persistentBackendNodes: number;
    replicationFactor: number;
    rebuiltFromDiskAt: string | null;
  };
  pendingJournalOps: number;
  recentSchemaReport: ShardingSchemaReport | null;
  recentConsistencyReport: ShardingConsistencyReport | null;
  rebalanceJobs: ShardingRebalanceJob[];
}

export async function fetchAdminShardingOverview(token: string): Promise<ShardingOverviewResponse> {
  return requestJson<ShardingOverviewResponse>('/api/admin/sharding/overview', {
    headers: buildAuthHeaders(token),
  });
}

export async function validateAdminShardingConfig(
  token: string
): Promise<ShardingConfigValidationResponse> {
  return requestJson<ShardingConfigValidationResponse>('/api/admin/sharding/validate-config', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function probeAdminShardingNodes(
  token: string,
  nodeId?: string
): Promise<{ ok: boolean; nodes: ShardNodeSnapshot[]; snapshot: ShardingOverviewResponse }> {
  return requestJson('/api/admin/sharding/probe', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(nodeId ? { nodeId } : {}),
  });
}

export async function inspectAdminShardingSchemas(
  token: string,
  applyMissing: boolean
): Promise<ShardingSchemaReport> {
  return requestJson<ShardingSchemaReport>('/api/admin/sharding/inspect', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ applyMissing }),
  });
}

export async function fetchAdminShardingMigrations(
  token: string
): Promise<{ nodes: ShardingMigrationHistoryNode[] }> {
  return requestJson<{ nodes: ShardingMigrationHistoryNode[] }>('/api/admin/sharding/migrations', {
    headers: buildAuthHeaders(token),
  });
}

export async function checkAdminShardingConsistency(
  token: string,
  poolGroups?: ShardPoolGroup[]
): Promise<ShardingConsistencyReport> {
  return requestJson<ShardingConsistencyReport>('/api/admin/sharding/consistency', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(poolGroups ? { poolGroups } : {}),
  });
}

export async function planAdminShardingRebalance(
  token: string,
  poolGroup: ShardPoolGroup,
  maxMoves = 500
): Promise<ShardingRebalancePlan> {
  return requestJson<ShardingRebalancePlan>('/api/admin/sharding/rebalance/plan', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ poolGroup, maxMoves }),
  });
}

export async function rollbackAdminRebalanceJob(
  token: string,
  jobId: string
): Promise<{ ok: boolean; job: ShardingRebalanceJob }> {
  return requestJson<{ ok: boolean; job: ShardingRebalanceJob }>(
    '/api/admin/sharding/rebalance/rollback',
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ jobId }),
    }
  );
}

export async function toggleAdminShardDrain(
  token: string,
  nodeId: string,
  draining: boolean
): Promise<{ ok: boolean; node: ShardNodeSnapshot }> {
  return requestJson(`/api/admin/sharding/nodes/${encodeURIComponent(nodeId)}/drain`, {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ draining }),
  });
}

export async function fetchAdminShardRegistry(
  token: string,
  params?: {
    poolGroup?: string;
    status?: string;
    shardId?: string;
    entityType?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }
): Promise<{
  items: ShardingRegistryEntry[];
  total: number;
  stats: ShardingOverviewResponse['registryStats'];
}> {
  const qs = new URLSearchParams();
  if (params?.poolGroup && params.poolGroup !== 'all') qs.set('poolGroup', params.poolGroup);
  if (params?.status && params.status !== 'all') qs.set('status', params.status);
  if (params?.shardId && params.shardId !== 'all') qs.set('shardId', params.shardId);
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.search) qs.set('search', params.search);
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined && params.offset > 0) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson(`/api/admin/sharding/registry${suffix}`, {
    headers: buildAuthHeaders(token),
  });
}

// ---------- Feed / Updates (المستجدات) ----------

export const MIN_FEED_DURATION_MINUTES = 1;
export const MAX_FEED_DURATION_MINUTES = 14 * 24 * 60; // 20,160 minutes (14 days)
export const FEED_REACTION_EMOJIS = ['❤️', '👍', '🔥', '😂', '😮', '👏'] as const;

export interface ApiFeedAuthor {
  id: string;
  numioNumber: string;
  displayName: string;
  initials: string;
  isVerified: boolean;
  isNamedAccount: boolean;
  isSavedContact?: boolean;
  showSecondaryNumber?: boolean;
  avatarUrl: string | null;
  isMe: boolean;
}

export interface ApiFeedMedia {
  kind: 'image' | 'video';
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  url: string;
}

export interface ApiFeedPost {
  id: string;
  text: string;
  media: ApiFeedMedia | null;
  durationMinutes: number;
  expiresAt: string;
  createdAt: string;
  author: ApiFeedAuthor;
  reactionCounts: Record<string, number>;
  totalReactions: number;
  myReaction: string | null;
  commentsCount: number;
}

export interface ApiFeedComment {
  id: string;
  postId: string;
  text: string;
  createdAt: string;
  canDelete: boolean;
  author: ApiFeedAuthor;
}

export async function fetchFeedPosts(
  token: string,
  search?: string,
  limit = 50,
  options?: { mine?: boolean }
): Promise<ApiFeedPost[]> {
  const qs = new URLSearchParams();
  if (search && search.trim()) qs.set('search', search.trim());
  qs.set('limit', String(limit));
  if (options?.mine) qs.set('mine', '1');
  const data = await requestJson<{ posts: ApiFeedPost[] }>(`/api/feed/posts?${qs.toString()}`, {
    headers: buildAuthHeaders(token),
  });
  return data.posts ?? [];
}

export async function createFeedPost(
  token: string,
  payload: {
    text?: string;
    durationMinutes: number;
    media?: {
      kind: 'image' | 'video';
      fileName: string;
      mimeType: string;
      dataBase64: string;
    } | null;
  }
): Promise<ApiFeedPost> {
  const data = await requestJson<{ post: ApiFeedPost }>('/api/feed/posts', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
  });
  return data.post;
}

export async function updateFeedPost(
  token: string,
  postId: string,
  payload: {
    text?: string;
    durationMinutes?: number;
    removeMedia?: boolean;
    media?: {
      kind: 'image' | 'video';
      fileName: string;
      mimeType: string;
      dataBase64: string;
    } | null;
  }
): Promise<ApiFeedPost> {
  const data = await requestJson<{ post: ApiFeedPost }>(
    `/api/feed/posts/${encodeURIComponent(postId)}`,
    {
      method: 'PATCH',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(payload),
    }
  );
  return data.post;
}

export async function deleteFeedPost(token: string, postId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/feed/posts/${encodeURIComponent(postId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function toggleFeedReaction(
  token: string,
  postId: string,
  emoji: string
): Promise<{
  reactionCounts: Record<string, number>;
  totalReactions: number;
  myReaction: string | null;
}> {
  return requestJson(`/api/feed/posts/${encodeURIComponent(postId)}/react`, {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ emoji }),
  });
}

export async function fetchFeedComments(token: string, postId: string): Promise<ApiFeedComment[]> {
  const data = await requestJson<{ comments: ApiFeedComment[] }>(
    `/api/feed/posts/${encodeURIComponent(postId)}/comments`,
    {
      headers: buildAuthHeaders(token),
    }
  );
  return data.comments ?? [];
}

export async function addFeedComment(
  token: string,
  postId: string,
  text: string
): Promise<ApiFeedComment> {
  const data = await requestJson<{ comment: ApiFeedComment }>(
    `/api/feed/posts/${encodeURIComponent(postId)}/comments`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify({ text }),
    }
  );
  return data.comment;
}

export async function deleteFeedComment(
  token: string,
  postId: string,
  commentId: string
): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/feed/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(token),
    }
  );
}

// ── Live Support Chat API ───────────────────────────────────────────────────

export type SupportChatStatus = 'open' | 'ended' | 'deleted';

export interface ApiSupportChat {
  id: string;
  userId: string;
  userNumioNumber: string;
  userDisplayName: string;
  userIsNamed: boolean;
  userIsVerified: boolean;
  status: SupportChatStatus;
  unreadForAdmin: number;
  unreadForUser: number;
  lastMessageText: string;
  lastMessageSender: 'user' | 'admin' | null;
  lastMessageAt: string;
  endedAt: string | null;
  endedByNumio: string | null;
  deletedAt: string | null;
  deletedByNumio: string | null;
  createdAt: string;
}

export interface ApiSupportMessage {
  id: string;
  chatId: string;
  senderRole: 'user' | 'admin';
  body: string;
  createdAt: string;
}

export interface ApiSupportCounts {
  openCount: number;
  endedCount: number;
  deletedCount: number;
  unreadTotal: number;
}

export async function fetchSupportUnread(
  token: string
): Promise<{ unreadCount: number; status: SupportChatStatus | null }> {
  return requestJson('/api/support/unread', {
    headers: buildAuthHeaders(token),
  });
}

export async function fetchUserSupportChat(
  token: string
): Promise<{ chat: ApiSupportChat | null; messages: ApiSupportMessage[] }> {
  return requestJson('/api/support/chat', {
    headers: buildAuthHeaders(token),
  });
}

export async function sendUserSupportMessage(
  token: string,
  text: string
): Promise<{ chat: ApiSupportChat; message: ApiSupportMessage }> {
  return requestJson('/api/support/chat/messages', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ text }),
  });
}

export async function startNewUserSupportChat(
  token: string
): Promise<{ ok: boolean; movedChatId: string | null }> {
  return requestJson('/api/support/chat/start-new', {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminSupportSummary(token: string): Promise<ApiSupportCounts> {
  return requestJson('/api/admin/support/summary', {
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminSupportChats(
  token: string,
  bucket: 'active' | 'deleted'
): Promise<{ chats: ApiSupportChat[]; counts: ApiSupportCounts }> {
  return requestJson(`/api/admin/support/chats?bucket=${encodeURIComponent(bucket)}`, {
    headers: buildAuthHeaders(token),
  });
}

export async function fetchAdminSupportMessages(
  token: string,
  chatId: string
): Promise<{ chat: ApiSupportChat; messages: ApiSupportMessage[] }> {
  return requestJson(`/api/admin/support/chats/${encodeURIComponent(chatId)}/messages`, {
    headers: buildAuthHeaders(token),
  });
}

export async function sendAdminSupportMessage(
  token: string,
  chatId: string,
  text: string
): Promise<{ chat: ApiSupportChat; message: ApiSupportMessage }> {
  return requestJson(`/api/admin/support/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ text }),
  });
}

export async function endAdminSupportChat(
  token: string,
  chatId: string
): Promise<{ chat: ApiSupportChat }> {
  return requestJson(`/api/admin/support/chats/${encodeURIComponent(chatId)}/end`, {
    method: 'POST',
    headers: buildAuthHeaders(token),
  });
}

export async function deleteAdminSupportChat(
  token: string,
  chatId: string
): Promise<{ ok: boolean; chat: ApiSupportChat }> {
  return requestJson(`/api/admin/support/chats/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export async function permanentlyDeleteAdminSupportChat(
  token: string,
  chatId: string
): Promise<{ ok: boolean; id: string }> {
  return requestJson(`/api/admin/support/chats/${encodeURIComponent(chatId)}/permanent`, {
    method: 'DELETE',
    headers: buildAuthHeaders(token),
  });
}

export interface AdminActivityTargetUser {
  id: string;
  numioNumber: string;
  displayName: string;
  isOnline: boolean;
  isVerified?: boolean;
  vipTier?: VipTier;
  isVip?: boolean;
  isBanned?: boolean;
  recording: boolean;
  savedLogCount?: number;
  recordingStartedAt?: string | null;
}

export interface AdminActivityWatchItem {
  userId: string;
  numioNumber: string;
  displayName: string;
  startedAt: string;
  startedBy?: string | null;
  logCount?: number;
  lastEventAt?: string | null;
  isOnline: boolean;
}

export interface AdminSavedActivitySummary {
  userId: string;
  numioNumber: string;
  displayName: string;
  logCount: number;
  lastEventAt: string;
  recording: boolean;
  isOnline: boolean;
}

export interface AdminActivityEventItem {
  id: string;
  userId: string;
  numioNumber: string;
  category:
    | 'auth'
    | 'navigation'
    | 'message'
    | 'call'
    | 'media'
    | 'contact'
    | 'group'
    | 'feed'
    | 'support'
    | 'account'
    | 'ui'
    | 'connection'
    | 'api';
  source: 'server' | 'ws' | 'client';
  level: 'info' | 'action' | 'warn' | 'error';
  action: string;
  actionEn: string;
  detail?: string;
  meta?: {
    method?: string;
    path?: string;
    status?: number;
    durationMs?: number;
  };
  createdAt: string;
}

export async function resolveAdminActivityUser(
  token: string,
  numioNumber: string
): Promise<{ user: AdminActivityTargetUser }> {
  return requestJson('/api/admin/activity/resolve', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ numioNumber }),
  });
}

export async function fetchAdminActivityWatches(
  token: string
): Promise<{ watches: AdminActivityWatchItem[]; savedLogs: AdminSavedActivitySummary[] }> {
  return requestJson('/api/admin/activity/watches', {
    headers: buildAuthHeaders(token),
  });
}

export async function setAdminActivityWatch(
  token: string,
  numioNumber: string,
  enabled: boolean
): Promise<{ ok: boolean; recording: boolean }> {
  return requestJson('/api/admin/activity/watches', {
    method: 'POST',
    headers: buildAuthHeaders(token),
    body: JSON.stringify({ numioNumber, enabled }),
  });
}

export async function fetchAdminActivityLogs(
  token: string,
  numioNumber: string,
  limit = 500
): Promise<{
  user: { id: string; numioNumber: string; displayName: string; recording: boolean };
  events: AdminActivityEventItem[];
}> {
  return requestJson(
    `/api/admin/activity/logs?numioNumber=${encodeURIComponent(numioNumber)}&limit=${encodeURIComponent(String(limit))}`,
    { headers: buildAuthHeaders(token) }
  );
}

export async function downloadAdminActivityLogsTxt(
  token: string,
  numioNumber: string
): Promise<{ blob: Blob; filename: string }> {
  const url = `/api/admin/activity/logs/download?numioNumber=${encodeURIComponent(numioNumber)}`;
  const response = await fetch(url, {
    credentials: 'include',
    headers: {
      'X-Requested-With': 'Salmy',
      ...buildAuthHeaders(token),
    },
  });
  if (!response.ok) {
    const errPayload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(
      errPayload.error || tx('تعذر تحميل ملف السجل.', 'Could not download log file.'),
      response.status
    );
  }
  const cd = response.headers.get('content-disposition') || '';
  const match = cd.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || `salmy-activity-${numioNumber}.txt`;
  return { blob: await response.blob(), filename };
}

export async function deleteAdminActivityLogs(
  token: string,
  numioNumber: string
): Promise<{ ok: boolean; deletedCount: number }> {
  return requestJson(
    `/api/admin/activity/logs?numioNumber=${encodeURIComponent(numioNumber)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(token),
    }
  );
}
