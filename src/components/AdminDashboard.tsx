import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  AdminOverviewResponse,
  AdminStatusResponse,
  ApiError,
  fetchAdminOverview,
  fetchAdminStatus,
  loginAdmin,
  logoutAdmin,
  saveAdminPrefixes,
  setupAdminPasscode,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { NumioLogo } from './NumioLogo';

interface AdminDashboardProps {
  onBackToApp: () => void;
}

const SAMPLE_SUFFIXES = ['482910374', '751039482', '918304721', '360482915', '824195063'];
const MAX_PREFIXES = 50;

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      numberingSystem: 'latn',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function AdminDashboard({ onBackToApp }: AdminDashboardProps) {
  const [status, setStatus] = useState<AdminStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState('');

  // Admin session token strictly in React memory (never persisted to storage)
  const [token, setToken] = useState<string | null>(null);

  // Auth form state
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');

  // Overview & prefix editor state
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState('');

  const [savedPrefixes, setSavedPrefixes] = useState<string[]>([]);
  const [draftPrefixes, setDraftPrefixes] = useState<string[]>([]);
  const [prefixInput, setPrefixInput] = useState('');
  const [prefixError, setPrefixError] = useState('');
  const [prefixSuccess, setPrefixSuccess] = useState('');
  const [savingPrefixes, setSavingPrefixes] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError('');
    try {
      const result = await fetchAdminStatus();
      setStatus(result);
    } catch (err) {
      setStatusError(
        err instanceof ApiError ? err.message : 'تعذر التحقق من حالة لوحة التحكم حالياً.'
      );
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadOverview = useCallback(async (adminToken: string) => {
    setLoadingOverview(true);
    setOverviewError('');
    try {
      const data = await fetchAdminOverview(adminToken);
      setOverview(data);
      setSavedPrefixes(data.allowedPrefixes);
      setDraftPrefixes(data.allowedPrefixes);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        setOverview(null);
        setAuthError('انتهت جلسة الإدارة. يرجى تسجيل الدخول مرة أخرى.');
      } else {
        setOverviewError(
          err instanceof ApiError ? err.message : 'تعذر تحميل بيانات لوحة التحكم حالياً.'
        );
      }
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (token) {
      void loadOverview(token);
    }
  }, [token, loadOverview]);

  const hasPrefixChanges = useMemo(() => {
    if (draftPrefixes.length !== savedPrefixes.length) return true;
    return draftPrefixes.some((prefix, index) => prefix !== savedPrefixes[index]);
  }, [draftPrefixes, savedPrefixes]);

  const previewExamples = useMemo(() => {
    return draftPrefixes.slice(0, 6).map((prefix, index) => {
      const suffix = SAMPLE_SUFFIXES[index % SAMPLE_SUFFIXES.length];
      return `${prefix}${suffix}`;
    });
  }, [draftPrefixes]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;

    if (passcode.length < 6) {
      setAuthError('كلمة مرور لوحة التحكم يجب أن تتكون من 6 أحرف على الأقل.');
      return;
    }
    if (passcode !== confirmPasscode) {
      setAuthError('تأكيد كلمة المرور غير مطابق.');
      return;
    }

    setAuthError('');
    setAuthSubmitting(true);
    try {
      const newToken = await setupAdminPasscode(passcode);
      setPasscode('');
      setConfirmPasscode('');
      setShowPasscode(false);
      setStatus((prev) =>
        prev ? { ...prev, configured: true, source: 'database' } : prev
      );
      setToken(newToken);
    } catch (err) {
      setAuthError(
        err instanceof ApiError ? err.message : 'تعذر إعداد كلمة مرور لوحة التحكم.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;

    if (!passcode) {
      setAuthError('يرجى إدخال كلمة مرور لوحة التحكم.');
      return;
    }

    setAuthError('');
    setAuthSubmitting(true);
    try {
      const newToken = await loginAdmin(passcode);
      setPasscode('');
      setShowPasscode(false);
      setToken(newToken);
    } catch (err) {
      setAuthError(
        err instanceof ApiError ? err.message : 'كلمة مرور لوحة التحكم غير صحيحة.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    const current = token;
    setToken(null);
    setOverview(null);
    setPrefixError('');
    setPrefixSuccess('');
    if (current) {
      await logoutAdmin(current).catch(() => {
        // Clear session locally even if network fails.
      });
    }
  };

  const handleAddPrefix = (e: React.FormEvent) => {
    e.preventDefault();
    setPrefixSuccess('');
    const cleaned = toEnglishDigits(prefixInput).replace(/\D/g, '');
    if (!/^\d{2}$/.test(cleaned)) {
      setPrefixError('أدخل خانتين رقميتين بالضبط (مثال: 01 أو 02 أو 55).');
      return;
    }
    if (draftPrefixes.includes(cleaned)) {
      setPrefixError(`الخانة ${cleaned} مضافة بالفعل.`);
      return;
    }
    if (draftPrefixes.length >= MAX_PREFIXES) {
      setPrefixError(`يمكنك إضافة حتى ${MAX_PREFIXES} خانة كحد أقصى.`);
      return;
    }

    setDraftPrefixes((prev) => [...prev, cleaned]);
    setPrefixInput('');
    setPrefixError('');
  };

  const handleRemovePrefix = (prefixToRemove: string) => {
    setPrefixSuccess('');
    if (draftPrefixes.length <= 1) {
      setPrefixError('يجب الإبقاء على خانة واحدة مسموحة على الأقل.');
      return;
    }
    setDraftPrefixes((prev) => prev.filter((item) => item !== prefixToRemove));
    setPrefixError('');
  };

  const handleSavePrefixes = async () => {
    if (!token || savingPrefixes) return;
    if (draftPrefixes.length === 0) {
      setPrefixError('يجب تحديد خانة واحدة مسموحة على الأقل.');
      return;
    }

    setSavingPrefixes(true);
    setPrefixError('');
    setPrefixSuccess('');
    try {
      const updated = await saveAdminPrefixes(token, draftPrefixes);
      setSavedPrefixes(updated);
      setDraftPrefixes(updated);
      setOverview((prev) => (prev ? { ...prev, allowedPrefixes: updated } : prev));
      setPrefixSuccess('تم حفظ الخانات المسموحة. ستُطبّق فوراً على الأرقام الجديدة.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        setOverview(null);
        setAuthError('انتهت جلسة الإدارة. يرجى تسجيل الدخول مرة أخرى.');
      } else {
        setPrefixError(
          err instanceof ApiError ? err.message : 'تعذر حفظ الخانات المسموحة حالياً.'
        );
      }
    } finally {
      setSavingPrefixes(false);
    }
  };

  // Unauthenticated full-screen split view
  if (!token) {
    const needsSetup = status && !status.configured;

    return (
      <div className="flex min-h-screen w-full flex-col bg-white text-[#0D1117]">
        <header className="w-full border-b border-[#EEF1F5] bg-white">
          <div className="flex h-16 w-full items-center justify-between gap-6 px-5 sm:px-10 lg:px-14">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={onBackToApp}
                className="shrink-0 whitespace-nowrap"
                aria-label="العودة إلى الرئيسية"
              >
                <NumioLogo />
              </button>
              <span aria-hidden="true" className="text-[#D4DBE5]">
                /
              </span>
              <span className="truncate text-[15px] font-semibold text-[#0D1117]">
                لوحة التحكم
              </span>
            </div>

            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[14px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <span>العودة للتطبيق</span>
            </button>
          </div>
        </header>

        <main className="grid w-full flex-1 grid-cols-1 lg:grid-cols-2">
          <div className="flex items-center justify-center px-5 py-12 sm:px-12 lg:px-16">
            <div className="w-full max-w-[440px]">
              <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D63ED]">
                <ShieldCheck className="h-6 w-6" aria-hidden="true" />
              </div>

              {loadingStatus ? (
                <div className="space-y-2">
                  <h1 className="text-[24px] font-bold text-[#0D1117]">لوحة التحكم</h1>
                  <p className="text-[14px] text-[#525D6A]">جاري التحقق من إعدادات الإدارة...</p>
                </div>
              ) : statusError ? (
                <div className="space-y-4">
                  <h1 className="text-[24px] font-bold text-[#0D1117]">لوحة التحكم</h1>
                  <p className="text-[14px] font-medium text-[#C0362C]" role="alert">
                    {statusError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadStatus()}
                    className="inline-flex h-11 items-center justify-center rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : status && !status.databaseConfigured ? (
                <div className="space-y-3">
                  <h1 className="text-[24px] font-bold text-[#0D1117]">
                    قاعدة البيانات غير متصلة
                  </h1>
                  <p className="text-[14px] leading-[1.7] text-[#525D6A]">
                    يرجى إضافة متغير{' '}
                    <span className="font-medium text-[#0D1117]" dir="ltr">
                      DATABASE_URL
                    </span>{' '}
                    في إعدادات البيئة لتفعيل حفظ إعدادات الخانات المسموحة وإدارة الحسابات.
                  </p>
                </div>
              ) : needsSetup ? (
                <form onSubmit={handleSetup} className="space-y-5" noValidate>
                  <div>
                    <h1 className="text-[24px] font-bold text-[#0D1117]">
                      إعداد كلمة مرور لوحة التحكم
                    </h1>
                    <p className="mt-2 text-[14px] leading-[1.7] text-[#525D6A]">
                      هذه المرة الأولى لفتح لوحة التحكم. اختر كلمة مرور لحماية إعدادات بدايات
                      الأرقام في Numio.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-setup-passcode"
                      className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                    >
                      كلمة مرور الإدارة
                    </label>
                    <div className="relative" dir="ltr">
                      <input
                        id="admin-setup-passcode"
                        type={showPasscode ? 'text' : 'password'}
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        placeholder="6 أحرف على الأقل"
                        autoComplete="new-password"
                        maxLength={128}
                        className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasscode((prev) => !prev)}
                        aria-label={showPasscode ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#687382] hover:text-[#0D1117]"
                      >
                        {showPasscode ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-setup-confirm"
                      className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                    >
                      تأكيد كلمة مرور الإدارة
                    </label>
                    <input
                      id="admin-setup-confirm"
                      type={showPasscode ? 'text' : 'password'}
                      dir="ltr"
                      value={confirmPasscode}
                      onChange={(e) => setConfirmPasscode(e.target.value)}
                      placeholder="أعد إدخال كلمة المرور"
                      autoComplete="new-password"
                      maxLength={128}
                      className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                    />
                  </div>

                  {authError && (
                    <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                      {authError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                  >
                    {authSubmitting ? 'جاري الحفظ...' : 'حفظ والدخول للوحة التحكم'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleLogin} className="space-y-5" noValidate>
                  <div>
                    <h1 className="text-[24px] font-bold text-[#0D1117]">دخول لوحة التحكم</h1>
                    <p className="mt-2 text-[14px] leading-[1.7] text-[#525D6A]">
                      أدخل كلمة مرور الإدارة للتحكم في الخانات المسموحة لبداية أرقام المستخدمين.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-login-passcode"
                      className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                    >
                      كلمة مرور الإدارة
                    </label>
                    <div className="relative" dir="ltr">
                      <input
                        id="admin-login-passcode"
                        type={showPasscode ? 'text' : 'password'}
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="current-password"
                        maxLength={128}
                        className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasscode((prev) => !prev)}
                        aria-label={showPasscode ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#687382] hover:text-[#0D1117]"
                      >
                        {showPasscode ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  {authError && (
                    <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                      {authError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                  >
                    {authSubmitting ? 'جاري التحقق...' : 'دخول'}
                  </button>
                </form>
              )}
            </div>
          </div>

          <div className="hidden flex-col justify-center border-r border-[#EEF1F5] bg-[#F5F7FA] px-12 py-16 lg:flex xl:px-20">
            <div className="max-w-[460px]">
              <h2 className="text-balance text-[30px] font-bold leading-[1.3] tracking-[-0.02em] text-[#0D1117]">
                تحكّم كامل في بدايات أرقام Numio.
              </h2>
              <p className="mt-4 text-[15px] leading-[1.75] text-[#525D6A]">
                حدد الخانات المسموحة لأول رقمين (مثل 01 أو 02 أو 55) ليتم توليد أرقام المستخدمين
                الجدد من خلالها فقط، مع بقاء الحسابات الحالية تعمل بشكل طبيعي دون تأثر.
              </p>
              <div className="mt-8 space-y-3 border-t border-[#E4E8EE] pt-6 text-[14px] text-[#525D6A] tabular-nums">
                <p>
                  <span className="font-semibold text-[#0D1117]" dir="ltr">
                    01
                  </span>{' '}
                  — مثال:{' '}
                  <span className="text-[#0D1117]" dir="ltr">
                    01482910374
                  </span>
                </p>
                <p>
                  <span className="font-semibold text-[#0D1117]" dir="ltr">
                    02
                  </span>{' '}
                  — مثال:{' '}
                  <span className="text-[#0D1117]" dir="ltr">
                    02751039482
                  </span>
                </p>
                <p>
                  <span className="font-semibold text-[#0D1117]" dir="ltr">
                    55
                  </span>{' '}
                  — مثال:{' '}
                  <span className="text-[#0D1117]" dir="ltr">
                    55918304721
                  </span>
                </p>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Authenticated full-screen Admin Dashboard (Edge-to-Edge, Zero Cards)
  return (
    <div className="flex min-h-screen w-full flex-col bg-white text-[#0D1117]">
      <header className="sticky top-0 z-20 w-full border-b border-[#E4E8EE] bg-white">
        <div className="flex h-16 w-full items-center justify-between gap-4 px-5 sm:px-8 lg:px-12">
          <div className="flex min-w-0 items-center gap-3">
            <NumioLogo size="sm" />
            <span aria-hidden="true" className="text-[#D4DBE5]">
              /
            </span>
            <h1 className="truncate text-[16px] font-semibold text-[#0D1117]">لوحة التحكم</h1>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview(token)}
              aria-label="تحديث البيانات"
              disabled={loadingOverview}
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${loadingOverview ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">العودة للتطبيق</span>
            </button>

            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[13px] font-medium text-[#C0362C] transition-colors hover:border-[#F3D3CF] hover:bg-[#FFF6F5]"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">تسجيل الخروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="w-full flex-1">
        {overviewError && (
          <div
            className="border-b border-[#F3D3CF] bg-[#FFF6F5] px-5 py-3 text-[14px] font-medium text-[#C0362C] sm:px-8 lg:px-12"
            role="alert"
          >
            {overviewError}
          </div>
        )}

        {/* Full-Width 4-Column KPI Strip */}
        <section
          aria-label="ملخص التطبيق"
          className="grid w-full grid-cols-2 divide-y divide-[#E4E8EE] border-b border-[#E4E8EE] bg-white lg:grid-cols-4 lg:divide-x lg:divide-x-reverse lg:divide-y-0"
        >
          <div className="px-5 py-6 sm:px-8 lg:px-12">
            <p className="text-[13px] text-[#687382]">إجمالي المستخدمين</p>
            <p className="mt-2 text-[30px] font-bold text-[#0D1117] tabular-nums">
              {overview ? overview.stats.totalUsers : '—'}
            </p>
          </div>
          <div className="border-r border-[#E4E8EE] px-5 py-6 sm:px-8 lg:border-r-0 lg:px-12">
            <p className="text-[13px] text-[#687382]">الخانات المسموحة</p>
            <p className="mt-2 text-[30px] font-bold text-[#1D63ED] tabular-nums">
              {overview ? overview.allowedPrefixes.length : '—'}
            </p>
          </div>
          <div className="px-5 py-6 sm:px-8 lg:px-12">
            <p className="text-[13px] text-[#687382]">إجمالي الرسائل</p>
            <p className="mt-2 text-[30px] font-bold text-[#0D1117] tabular-nums">
              {overview ? overview.stats.totalMessages : '—'}
            </p>
          </div>
          <div className="border-r border-[#E4E8EE] px-5 py-6 sm:px-8 lg:border-r-0 lg:px-12">
            <p className="text-[13px] text-[#687382]">جهات الاتصال</p>
            <p className="mt-2 text-[30px] font-bold text-[#0D1117] tabular-nums">
              {overview ? overview.stats.totalContacts : '—'}
            </p>
          </div>
        </section>

        {/* Full-Width Split: Allowed 2-Digit Prefixes & Live Examples */}
        <section
          aria-labelledby="prefixes-heading"
          className="grid w-full grid-cols-1 divide-y divide-[#E4E8EE] border-b border-[#E4E8EE] lg:grid-cols-12 lg:divide-x lg:divide-x-reverse lg:divide-y-0"
        >
          <div className="px-5 py-7 sm:px-8 lg:col-span-7 lg:px-12 lg:py-9">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2
                  id="prefixes-heading"
                  className="text-[19px] font-semibold text-[#0D1117]"
                >
                  الخانات المسموحة لبداية الأرقام
                </h2>
                <p className="mt-1.5 max-w-[56ch] text-[14px] leading-[1.7] text-[#525D6A]">
                  أول خانتين من كل رقم Numio جديد يتم اختيارهما حصراً من هذه القائمة (مثال: 01،
                  02، 55).
                </p>
              </div>
              {hasPrefixChanges && (
                <span className="text-[13px] font-medium text-[#1D63ED]">تعديلات غير محفوظة</span>
              )}
            </div>

            {/* Add 2-digit prefix form */}
            <form
              onSubmit={handleAddPrefix}
              className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-end"
              noValidate
            >
              <div className="flex-1 max-w-xs">
                <label
                  htmlFor="new-prefix-input"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  إضافة بداية جديدة (خانتين)
                </label>
                <input
                  id="new-prefix-input"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  maxLength={2}
                  value={prefixInput}
                  onChange={(e) => {
                    setPrefixInput(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 2));
                    setPrefixError('');
                  }}
                  placeholder="55"
                  className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-4 text-left text-[16px] font-semibold tracking-[0.14em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                />
              </div>
              <button
                type="submit"
                className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-[#F5F7FA] px-5 text-[14px] font-medium text-[#0D1117] transition-colors hover:border-[#B9C3D1] hover:bg-[#ECEFF4]"
              >
                <Plus className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                <span>إضافة خانة</span>
              </button>
            </form>

            {/* Interactive Removable Prefix List */}
            <div className="mt-6">
              <div className="mb-2.5 flex items-center justify-between gap-2 text-[13px]">
                <span className="font-medium text-[#525D6A]">
                  الخانات المفعّلة حالياً ({draftPrefixes.length})
                </span>
                {hasPrefixChanges && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftPrefixes(savedPrefixes);
                      setPrefixError('');
                      setPrefixSuccess('');
                    }}
                    className="whitespace-nowrap font-medium text-[#525D6A] hover:text-[#0D1117]"
                  >
                    تراجع عن التعديلات
                  </button>
                )}
              </div>

              {draftPrefixes.length === 0 ? (
                <p className="border-y border-dashed border-[#D4DBE5] px-4 py-6 text-center text-[13px] text-[#687382]">
                  {loadingOverview ? 'جاري تحميل الخانات...' : 'لا توجد خانات مضافة بعد.'}
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-7">
                  {draftPrefixes.map((prefix) => (
                    <button
                      key={prefix}
                      type="button"
                      onClick={() => handleRemovePrefix(prefix)}
                      aria-label={`إزالة الخانة ${prefix}`}
                      className="group flex h-11 items-center justify-between gap-2 rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-3 text-[15px] font-bold text-[#0D1117] tabular-nums transition-colors hover:border-[#F3D3CF] hover:bg-[#FFF6F5]"
                    >
                      <span dir="ltr" className="tracking-[0.06em]">
                        {prefix}
                      </span>
                      <X
                        className="h-3.5 w-3.5 shrink-0 text-[#687382] transition-colors group-hover:text-[#C0362C]"
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {prefixError && (
              <p className="mt-4 text-[13px] font-medium text-[#C0362C]" role="alert">
                {prefixError}
              </p>
            )}

            {prefixSuccess && (
              <p
                className="mt-4 flex items-center gap-1.5 text-[13px] font-medium text-[#1D63ED]"
                role="status"
              >
                <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{prefixSuccess}</span>
              </p>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[#EEF1F5] pt-5">
              <p className="text-[12px] text-[#687382]">
                الحسابات المسجلة سابقاً تواصل تسجيل الدخول بشكل طبيعي حتى لو أُزيلت بدايتها.
              </p>
              <button
                type="button"
                onClick={() => void handleSavePrefixes()}
                disabled={savingPrefixes || loadingOverview || !hasPrefixChanges}
                className="inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-6 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#DCE3ED] disabled:text-[#7D8896]"
              >
                {savingPrefixes ? 'جاري الحفظ...' : 'حفظ الخانات المسموحة'}
              </button>
            </div>
          </div>

          {/* Live Preview of Generated Numbers */}
          <div className="flex flex-col bg-[#FAFBFD] px-5 py-7 sm:px-8 lg:col-span-5 lg:px-12 lg:py-9">
            <h2 className="text-[16px] font-semibold text-[#0D1117]">
              معاينة الأرقام المولّدة للمستخدمين
            </h2>
            <p className="mt-1.5 text-[13px] leading-[1.7] text-[#525D6A]">
              كل رقم جديد يتكون من 11 رقماً: أول خانتين من القائمة المحددة + 9 أرقام عشوائية
              فريدة.
            </p>

            <div className="mt-5 flex-1 divide-y divide-[#E4E8EE] border-t border-[#E4E8EE]">
              {previewExamples.length === 0 ? (
                <p className="py-6 text-[13px] text-[#687382]">
                  أضف خانة واحدة على الأقل لمعاينة شكل الأرقام.
                </p>
              ) : (
                previewExamples.map((sample) => (
                  <div
                    key={sample}
                    className="flex items-center justify-between gap-3 py-3.5 text-[14px]"
                  >
                    <span className="text-[#687382]">
                      بداية{' '}
                      <strong className="font-semibold text-[#0D1117] tabular-nums" dir="ltr">
                        {sample.slice(0, 2)}
                      </strong>
                    </span>
                    <span
                      dir="ltr"
                      className="text-[17px] font-bold tracking-[0.06em] text-[#0D1117] tabular-nums"
                    >
                      <span className="text-[#1D63ED]">{sample.slice(0, 2)}</span>
                      {sample.slice(2)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Full-Width Recent Users Table */}
        <section aria-labelledby="recent-users-heading" className="w-full bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E8EE] px-5 py-4 sm:px-8 lg:px-12">
            <h2 id="recent-users-heading" className="text-[16px] font-semibold text-[#0D1117]">
              أحدث الحسابات المسجلة
            </h2>
            <span className="text-[13px] text-[#687382] tabular-nums">
              {overview ? `${overview.recentUsers.length} حساب` : '—'}
            </span>
          </div>

          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[640px] text-right text-[14px]">
              <thead className="border-b border-[#EEF1F5] bg-[#FAFBFD] text-[12px] font-medium text-[#687382]">
                <tr>
                  <th className="px-5 py-3.5 sm:px-8 lg:px-12">رقم Numio</th>
                  <th className="px-5 py-3.5">الاسم</th>
                  <th className="px-5 py-3.5">كلمة المرور</th>
                  <th className="px-5 py-3.5">بريد الاسترداد</th>
                  <th className="px-5 py-3.5 sm:px-8 lg:px-12">تاريخ الإنشاء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF1F5]">
                {loadingOverview && !overview ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-12 text-center text-[#687382]">
                      جاري تحميل قائمة الحسابات...
                    </td>
                  </tr>
                ) : !overview || overview.recentUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-12 text-center text-[#687382]">
                      لا توجد حسابات مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  overview.recentUsers.map((account) => (
                    <tr key={account.id} className="hover:bg-[#FAFBFD]">
                      <td
                        className="px-5 py-3.5 font-semibold tracking-[0.04em] text-[#0D1117] tabular-nums sm:px-8 lg:px-12"
                        dir="ltr"
                      >
                        <span className="text-[#1D63ED]">{account.numioNumber.slice(0, 2)}</span>
                        {account.numioNumber.slice(2)}
                      </td>
                      <td className="px-5 py-3.5 text-[#0D1117]">{account.displayName}</td>
                      <td className="px-5 py-3.5 text-[#525D6A]">
                        {account.hasPassword ? 'مفعّلة' : 'غير معيّنة'}
                      </td>
                      <td className="px-5 py-3.5 text-[#525D6A]">
                        {account.hasEmail ? 'مربوط' : 'غير مربوط'}
                      </td>
                      <td className="px-5 py-3.5 text-[#687382] tabular-nums sm:px-8 lg:px-12">
                        {formatDate(account.createdAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
