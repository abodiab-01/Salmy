export type AttachmentKind = 'image' | 'file' | 'audio';

export interface ApiAttachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  url: string;
}

export interface ApiMessage {
  id: string;
  sender: 'me' | 'them';
  text: string;
  time: string;
  read?: boolean;
  createdAt?: string;
  attachment?: ApiAttachment | null;
}

export interface ApiThread {
  id: string;
  name: string;
  initials: string;
  avatar: string;
  subtitle: string;
  peerNumioNumber?: string | null;
  messages: ApiMessage[];
}

export interface ApiContact {
  id: string;
  numioNumber: string;
  nickname: string;
  registered: boolean;
  createdAt: string;
}

export interface ApiUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled?: boolean;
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
  allowedPrefixes: string[];
  verifiedUnique: boolean;
}

export interface AdminStatusResponse {
  configured: boolean;
  source: 'env' | 'database' | 'none';
  databaseConfigured: boolean;
}

export interface AdminOverviewResponse {
  allowedPrefixes: string[];
  stats: {
    totalUsers: number;
    usersWithEmail: number;
    usersWithPassword: number;
    totalMessages: number;
    totalContacts: number;
  };
  recentUsers: Array<{
    id: string;
    numioNumber: string;
    displayName: string;
    hasEmail: boolean;
    hasPassword: boolean;
    createdAt: string;
  }>;
}

export interface ForgotLookupResponse {
  found: boolean;
  hasEmail: boolean;
  maskedEmail?: string;
}

export interface SendResetCodeResponse {
  ok: boolean;
  maskedEmail: string;
  expiresInMinutes: number;
  deliveryConfigured: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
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
      'X-Requested-With': 'Numio',
      ...(options.headers ?? {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new ApiError(payload.error || 'حدث خطأ أثناء الاتصال بالخادم.', response.status);
  }
  return payload;
}

export async function fetchPreviewThreads(): Promise<ApiThread[]> {
  const data = await requestJson<{ threads: ApiThread[] }>('/api/preview/threads');
  return data.threads;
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

export async function lookupForgotPassword(numioNumber: string): Promise<ForgotLookupResponse> {
  return requestJson<ForgotLookupResponse>('/api/auth/forgot/lookup', {
    method: 'POST',
    body: JSON.stringify({ numioNumber }),
  });
}

export async function sendForgotResetCode(numioNumber: string): Promise<SendResetCodeResponse> {
  return requestJson<SendResetCodeResponse>('/api/auth/forgot/send-code', {
    method: 'POST',
    body: JSON.stringify({ numioNumber }),
  });
}

export async function resetPasswordWithCode(payload: {
  numioNumber: string;
  code: string;
  newPassword: string;
}): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/auth/forgot/reset', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAccountSettings(
  token: string,
  payload: { displayName?: string; password?: string; email?: string }
): Promise<ApiUser> {
  const data = await requestJson<{ user: ApiUser }>('/api/auth/account', {
    method: 'PATCH',
    headers: buildAuthHeaders(token),
    body: JSON.stringify(payload),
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
  }
): Promise<ApiMessage> {
  const data = await requestJson<{ message: ApiMessage }>(
    `/api/threads/${encodeURIComponent(threadId)}/attachments`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token),
      body: JSON.stringify(payload),
    }
  );
  return data.message;
}

export async function fetchAttachmentBlob(token: string, url: string): Promise<Blob> {
  const response = await fetch(url, {
    credentials: 'include',
    headers: {
      'X-Requested-With': 'Numio',
      ...buildAuthHeaders(token),
    },
  });
  if (!response.ok) {
    throw new ApiError('تعذر تحميل المرفق.', response.status);
  }
  return response.blob();
}

export async function fetchContacts(token: string): Promise<ApiContact[]> {
  const data = await requestJson<{ contacts: ApiContact[] }>('/api/contacts', {
    headers: buildAuthHeaders(token),
  });
  return data.contacts;
}

export async function addContact(
  token: string,
  payload: { numioNumber: string; nickname?: string }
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
