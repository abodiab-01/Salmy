import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Delete,
  Loader2,
  MessageSquare,
  Phone,
  ScanLine,
  UserPlus,
  X,
} from 'lucide-react';
import { ApiContact, ApiError, ContactLookupResult } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { VerifiedBadge } from './VerifiedBadge';
import { useLanguage } from '../lib/i18n';

interface DialpadModalProps {
  isOpen: boolean;
  ownNumioNumber: string;
  contacts: ApiContact[];
  onlineUserIds: Set<string>;
  onClose: () => void;
  onOpenQrScanner: () => void;
  onLookupNumber?: (numioNumber: string) => Promise<ContactLookupResult>;
  onSaveContact: (numioNumber: string, nickname?: string) => Promise<ApiContact>;
  onDirectMessage: (numioNumber: string) => Promise<void>;
  onCall: (numioNumber: string) => Promise<void>;
}

const MAX_DIGITS = 20;
const METER_SLOTS = 11;

const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

function formatDialDisplay(digits: string): string {
  if (!digits) return '';
  if (digits.length === 11) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)}`;
  }
  return digits;
}

function triggerTapHaptic(): void {
  try {
    navigator.vibrate?.(8);
  } catch {
    // Ignore unsupported vibration API
  }
}

export function DialpadModal({
  isOpen,
  ownNumioNumber,
  contacts,
  onlineUserIds,
  onClose,
  onOpenQrScanner,
  onLookupNumber,
  onSaveContact,
  onDirectMessage,
  onCall,
}: DialpadModalProps) {
  const { tx } = useLanguage();
  const [digits, setDigits] = useState('');
  const [saveExpanded, setSaveExpanded] = useState(false);
  const [nickname, setNickname] = useState('');
  const [busyAction, setBusyAction] = useState<'save' | 'message' | 'call' | null>(null);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [lookupResult, setLookupResult] = useState<ContactLookupResult | null>(null);

  const backspaceHoldRef = useRef<number | null>(null);
  const nicknameInputRef = useRef<HTMLInputElement>(null);

  // Reset state whenever the dialpad closes/opens cleanly
  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setSavedNotice(false);
    setSaveExpanded(false);
    setNickname('');
    setBusyAction(null);
  }, [isOpen]);

  useEffect(() => {
    if (!saveExpanded) return;
    const t = window.setTimeout(() => {
      nicknameInputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(t);
  }, [saveExpanded]);

  const matchedContact = useMemo(() => {
    if (digits.length === 0) return null;
    return contacts.find((c) => c.numioNumber === digits) ?? null;
  }, [contacts, digits]);

  const isOwnNumber = digits.length > 0 && digits === ownNumioNumber;
  const isComplete = digits.length >= 1;
  const isNamedPeer = Boolean(lookupResult?.isNamedAccount && lookupResult?.officialName);
  const isMatchedOnline = Boolean(
    matchedContact?.peerUserId && onlineUserIds.has(matchedContact.peerUserId)
  );
  const canAct = isComplete && !isOwnNumber && busyAction === null;

  // Lookup entered numbers to detect official named or verified accounts before saving
  useEffect(() => {
    if (!isOpen || !isComplete || isOwnNumber || !onLookupNumber) {
      setLookupResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      onLookupNumber(digits)
        .then((res) => {
          if (!cancelled) {
            setLookupResult(res);
            if (res.isNamedAccount) {
              setSaveExpanded(false);
            }
          }
        })
        .catch(() => {
          if (!cancelled) setLookupResult(null);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [digits, isComplete, isOpen, isOwnNumber, onLookupNumber]);

  const appendDigit = useCallback(
    (d: string) => {
      if (busyAction !== null) return;
      setError('');
      setSavedNotice(false);
      setDigits((prev) => {
        if (prev.length >= MAX_DIGITS) return prev;
        triggerTapHaptic();
        return `${prev}${d}`;
      });
    },
    [busyAction]
  );

  const removeLastDigit = useCallback(() => {
    if (busyAction !== null) return;
    setError('');
    setSavedNotice(false);
    setSaveExpanded(false);
    setDigits((prev) => {
      if (!prev) return prev;
      triggerTapHaptic();
      return prev.slice(0, -1);
    });
  }, [busyAction]);

  const clearAllDigits = useCallback(() => {
    if (busyAction !== null) return;
    setDigits('');
    setNickname('');
    setSaveExpanded(false);
    setError('');
    setSavedNotice(false);
  }, [busyAction]);

  const stopBackspaceHold = useCallback(() => {
    if (backspaceHoldRef.current !== null) {
      window.clearTimeout(backspaceHoldRef.current);
      backspaceHoldRef.current = null;
    }
  }, []);

  const startBackspaceHold = useCallback(() => {
    stopBackspaceHold();
    backspaceHoldRef.current = window.setTimeout(() => {
      clearAllDigits();
      backspaceHoldRef.current = null;
    }, 520);
  }, [clearAllDigits, stopBackspaceHold]);

  useEffect(() => stopBackspaceHold, [stopBackspaceHold]);

  // Support physical keyboard input & paste while dialpad is open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.hasAttribute('readonly');

      if (event.key === 'Escape') {
        event.preventDefault();
        if (saveExpanded) {
          setSaveExpanded(false);
        } else {
          onClose();
        }
        return;
      }

      if (inEditable) return;

      const normalizedKey = toEnglishDigits(event.key);
      if (/^[0-9]$/.test(normalizedKey)) {
        event.preventDefault();
        appendDigit(normalizedKey);
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        removeLastDigit();
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        clearAllDigits();
      }
    };

    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        target.id !== 'dialpad-number-input' &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.hasAttribute('readonly')
      ) {
        return;
      }
      const raw = event.clipboardData?.getData('text') ?? '';
      const clean = toEnglishDigits(raw).replace(/\D/g, '').slice(0, MAX_DIGITS);
      if (!clean) return;
      event.preventDefault();
      setDigits(clean);
      setError('');
      setSavedNotice(false);
      setSaveExpanded(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handlePaste);
    };
  }, [appendDigit, clearAllDigits, isOpen, onClose, removeLastDigit, saveExpanded]);

  if (!isOpen) return null;

  const handleSaveTrigger = () => {
    if (!canAct || matchedContact) return;
    // Named accounts cannot be renamed by the other party — save directly with one click
    if (isNamedPeer) {
      void handleDirectNamedSave();
      return;
    }
    setError('');
    setSavedNotice(false);
    setSaveExpanded((prev) => !prev);
  };

  const handleDirectNamedSave = async () => {
    if (!canAct || matchedContact) return;
    setBusyAction('save');
    setError('');
    try {
      await onSaveContact(digits);
      setSaveExpanded(false);
      setNickname('');
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tx('تعذر حفظ الحساب.', 'Could not save account.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canAct || matchedContact) return;
    setBusyAction('save');
    setError('');
    try {
      await onSaveContact(digits, isNamedPeer ? undefined : nickname.trim() || undefined);
      setSaveExpanded(false);
      setNickname('');
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tx('تعذر حفظ جهة الاتصال.', 'Could not save contact.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleMessageClick = async () => {
    if (!canAct) return;
    setBusyAction('message');
    setError('');
    try {
      await onDirectMessage(digits);
      setDigits('');
      setNickname('');
      setSaveExpanded(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tx('تعذر فتح المحادثة.', 'Could not open chat.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCallClick = async () => {
    if (!canAct) return;
    setBusyAction('call');
    setError('');
    try {
      await onCall(digits);
      setDigits('');
      setNickname('');
      setSaveExpanded(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tx('تعذر بدء المكالمة.', 'Could not start call.'));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0D1117]/45 backdrop-blur-[2px] sm:items-center sm:px-4 sm:py-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dialpad-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && busyAction === null) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[390px] overflow-hidden rounded-t-[24px] border border-[#DCE0E7] bg-white shadow-[0_32px_70px_-20px_rgba(8,11,18,0.42)] sm:rounded-2xl">
        {/* Obsidian Laser-Etched Readout Band */}
        <div className="relative bg-[#080B12] pb-4 pt-2.5 text-white sm:pt-4">
          <div
            className="numio-obsidian-grid pointer-events-none absolute inset-0 opacity-35"
            aria-hidden="true"
          />
          {/* Mobile grab indicator */}
          <div className="relative flex justify-center pb-2 sm:hidden" aria-hidden="true">
            <span className="h-1 w-10 rounded-full bg-white/25" />
          </div>

          {/* Header */}
          <div className="relative flex items-center justify-between gap-3 px-5 pb-3">
            <h2
              id="dialpad-modal-title"
              className="text-[15.5px] font-bold text-white"
            >
              {tx('لوحة الأرقام', 'Dialpad')}
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.readText()
                    .then((raw) => {
                      const clean = toEnglishDigits(raw || '').replace(/\D/g, '').slice(0, MAX_DIGITS);
                      if (!clean) {
                        setError(tx('الحافظة لا تحتوي على رقم صالح.', 'Clipboard has no valid number.'));
                        return;
                      }
                      setDigits(clean);
                      setError('');
                      setSavedNotice(false);
                      setSaveExpanded(false);
                    })
                    .catch(() => {
                      setError(tx('اضغط مطولاً داخل خانة الرقم للصق.', 'Long-press the number field to paste.'));
                    });
                }}
                disabled={busyAction !== null}
                title={tx('لصق الرقم من الحافظة', 'Paste number from clipboard')}
                aria-label={tx('لصق الرقم', 'Paste number')}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/14 bg-white/[0.06] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:bg-white/14 hover:text-white disabled:opacity-50"
              >
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('لصق', 'Paste')}</span>
              </button>
              {digits.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllDigits}
                  disabled={busyAction !== null}
                  className="inline-flex h-8 items-center justify-center rounded-lg px-2.5 text-[12px] font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  {tx('مسح', 'Clear')}
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={busyAction !== null}
                aria-label={tx('إغلاق لوحة الأرقام', 'Close dialpad')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/14 text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Number Display Panel */}
          <div className="relative px-5">
            <div className="rounded-xl border border-white/14 bg-white/[0.04] px-4 pb-3 pt-4 text-center">
              <input
                id="dialpad-number-input"
                type="text"
                inputMode="none"
                dir="ltr"
                value={digits.length === 11 ? formatDialDisplay(digits) : digits}
                onChange={(e) => {
                  const clean = toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, MAX_DIGITS);
                  setDigits(clean);
                  setError('');
                  setSavedNotice(false);
                  setSaveExpanded(false);
                }}
                onPaste={(e) => {
                  const raw = e.clipboardData?.getData('text') ?? '';
                  const clean = toEnglishDigits(raw).replace(/\D/g, '').slice(0, MAX_DIGITS);
                  if (!clean) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setDigits(clean);
                  setError('');
                  setSavedNotice(false);
                  setSaveExpanded(false);
                }}
                placeholder={tx('أدخل رقم Salmy (0-9)', 'Enter Salmy number (0-9)')}
                aria-label={tx('رقم Salmy المدخل', 'Entered Salmy number')}
                className={`min-h-[42px] w-full bg-transparent text-center tracking-[0.06em] caret-[#60A5FA] select-text [-webkit-touch-callout:default] focus:outline-none ${
                  digits.length === 0
                    ? 'text-[16px] font-normal tracking-normal placeholder:text-white/45'
                    : digits.length >= 10
                      ? 'font-id text-[25px] font-medium text-white sm:text-[27px]'
                      : 'font-id text-[28px] font-medium text-white sm:text-[30px]'
                }`}
              />

              {/* Minimal progress meter */}
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="flex flex-1 items-center gap-1" dir="ltr" aria-hidden="true">
                  {Array.from({ length: METER_SLOTS }).map((_, idx) => {
                    const filled = idx < Math.min(digits.length, METER_SLOTS);
                    return (
                      <span
                        key={idx}
                        className={`h-[2px] flex-1 transition-colors duration-150 ${
                          filled
                            ? isOwnNumber
                              ? 'bg-[#EF4444]'
                              : matchedContact
                                ? 'bg-[#10B981]'
                                : 'bg-[#3B82FF]'
                            : 'bg-white/18'
                        }`}
                      />
                    );
                  })}
                </div>
                <span
                  dir="ltr"
                  className="font-id shrink-0 text-[11px] font-medium text-white/60"
                >
                  {digits.length > 0 ? tx(`${digits.length} خانة`, `${digits.length} digits`) : '0-9'}
                </span>
              </div>
            </div>

            {/* Live Status Line */}
            <div className="mt-2.5 flex min-h-[20px] items-center justify-center text-center">
              {error ? (
                <p className="text-[12px] font-medium text-[#FCA5A5]" role="alert">
                  {error}
                </p>
              ) : savedNotice ? (
                <p className="flex items-center gap-1 text-[12px] font-medium text-[#6EE7B7]">
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{tx('تم حفظ الرقم في جهات اتصالك', 'Number saved to your contacts')}</span>
                </p>
              ) : isOwnNumber ? (
                <p className="text-[12px] font-medium text-[#FCA5A5]">
                  {tx('هذا رقمك الشخصي في Salmy', 'This is your own Salmy number')}
                </p>
              ) : matchedContact ? (
                <p className="flex items-center gap-1.5 text-[12px] font-medium text-[#6EE7B7]">
                  {isMatchedOnline && (
                    <span className="h-2 w-2 rounded-full bg-[#10B981]" aria-hidden="true" />
                  )}
                  <span className="inline-flex items-center gap-1">
                    <span>
                      {tx('محفوظ:', 'Saved:')}{' '}
                      <strong className="font-semibold text-white">
                        {matchedContact.nickname === matchedContact.numioNumber
                          ? formatDialDisplay(matchedContact.numioNumber)
                          : matchedContact.nickname}
                      </strong>
                    </span>
                    {(matchedContact.isVerified || lookupResult?.isVerified) && (
                      <VerifiedBadge size="xs" />
                    )}
                  </span>
                </p>
              ) : isNamedPeer ? (
                <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#93C5FD]">
                  <span className="inline-flex items-center gap-1">
                    <span>
                      {tx('حساب بالاسم:', 'Named account:')}{' '}
                      <strong className="font-semibold text-white">
                        {lookupResult?.officialName}
                      </strong>
                    </span>
                    {lookupResult?.isVerified && <VerifiedBadge size="xs" />}
                  </span>
                </p>
              ) : isComplete ? (
                <p className="text-[12px] text-white/75">
                  {tx('جاهز للمراسلة المباشرة أو الاتصال أو الحفظ', 'Ready to message, call, or save')}
                </p>
              ) : (
                <p className="text-[11.5px] text-white/50">
                  {digits.length === 0
                    ? tx('اضغط مطولاً على زر الحذف لمسح الرقم بالكامل', 'Hold backspace to clear the entire number')
                    : tx(`تبقى ${MAX_DIGITS - digits.length} أرقام`, `${MAX_DIGITS - digits.length} digits remaining`)}
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="pt-3" aria-hidden="true" />

        {/* Inline Save Nickname Step (hidden for official named accounts) */}
        {saveExpanded && !matchedContact && !isNamedPeer && isComplete && !isOwnNumber && (
          <form
            onSubmit={handleConfirmSave}
            className="mx-5 mb-3 rounded-2xl border border-[#DCE5F5] bg-[#F4F8FF] p-3"
          >
            <label
              htmlFor="dialpad-contact-name"
              className="mb-1.5 block text-[12px] font-medium text-[#0D1117]"
            >
              {tx('اسم جهة الاتصال (اختياري)', 'Contact name (optional)')}
            </label>
            <div className="flex items-center gap-2">
              <input
                ref={nicknameInputRef}
                id="dialpad-contact-name"
                type="text"
                maxLength={50}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder={tx('مثال: أحمد', 'e.g. Alex')}
                className="h-10 min-w-0 flex-1 rounded-xl border border-[#DCE2EA] bg-white px-3 text-[13.5px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              />
              <button
                type="submit"
                disabled={busyAction !== null}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
              >
                {busyAction === 'save' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{tx('حفظ', 'Save')}</span>
              </button>
            </div>
          </form>
        )}

        {/* Tactile 3x4 Numeric Keypad */}
        <div
          dir="ltr"
          className="grid grid-cols-3 gap-2.5 px-5 pb-3"
          aria-label={tx('أزرار الأرقام', 'Numeric keypad')}
        >
          {KEYPAD_DIGITS.map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => appendDigit(digit)}
              disabled={busyAction !== null || digits.length >= MAX_DIGITS}
              className="flex h-[56px] items-center justify-center rounded-2xl bg-[#F6F8FB] text-[24px] font-medium text-[#0D1117] tabular-nums transition-all duration-100 hover:bg-[#EDF1F7] active:scale-[0.95] active:bg-[#DCE8FF] active:text-[#1D63ED] disabled:opacity-45 sm:h-[58px]"
            >
              {digit}
            </button>
          ))}

          {/* Bottom-left: QR Scanner */}
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenQrScanner();
            }}
            disabled={busyAction !== null}
            aria-label={tx('مسح رمز QR', 'Scan QR code')}
            title={tx('مسح رمز QR', 'Scan QR code')}
            className="flex h-[56px] flex-col items-center justify-center gap-0.5 rounded-2xl bg-[#F0F5FF] text-[#1D63ED] transition-all duration-100 hover:bg-[#E2ECFF] active:scale-[0.95] disabled:opacity-45 sm:h-[58px]"
          >
            <ScanLine className="h-5 w-5" aria-hidden="true" />
            <span className="text-[10.5px] font-semibold">QR</span>
          </button>

          {/* Bottom-center: Zero */}
          <button
            type="button"
            onClick={() => appendDigit('0')}
            disabled={busyAction !== null || digits.length >= MAX_DIGITS}
            className="flex h-[56px] items-center justify-center rounded-2xl bg-[#F6F8FB] text-[24px] font-medium text-[#0D1117] tabular-nums transition-all duration-100 hover:bg-[#EDF1F7] active:scale-[0.95] active:bg-[#DCE8FF] active:text-[#1D63ED] disabled:opacity-45 sm:h-[58px]"
          >
            0
          </button>

          {/* Bottom-right: Backspace (long press clears all) */}
          <button
            type="button"
            onClick={removeLastDigit}
            onPointerDown={startBackspaceHold}
            onPointerUp={stopBackspaceHold}
            onPointerLeave={stopBackspaceHold}
            onPointerCancel={stopBackspaceHold}
            disabled={busyAction !== null || digits.length === 0}
            aria-label={tx('حذف آخر رقم', 'Delete last digit')}
            title={tx('حذف (ضغط مطول لمسح الكل)', 'Delete (hold to clear all)')}
            className="flex h-[56px] items-center justify-center rounded-2xl bg-[#F6F8FB] text-[#475569] transition-all duration-100 hover:bg-[#EDF1F7] hover:text-[#0D1117] active:scale-[0.95] active:bg-[#FEE2E2] active:text-[#DC2626] disabled:opacity-35 sm:h-[58px]"
          >
            <Delete className="h-5.5 w-5.5" aria-hidden="true" />
          </button>
        </div>

        {/* Integrated Action Bar: Save · Direct Message · Call */}
        <div className="border-t border-[#EEF1F5] bg-[#FAFBFD] px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3.5 sm:pb-4">
          <div className="grid grid-cols-3 gap-2">
            {/* Voice Call */}
            <button
              type="button"
              onClick={() => void handleCallClick()}
              disabled={!canAct}
              className="inline-flex h-12 flex-col items-center justify-center gap-0.5 rounded-xl bg-[#059669] px-2 text-white transition-all hover:bg-[#047857] active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#94A3B8]"
            >
              {busyAction === 'call' ? (
                <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
              ) : (
                <Phone className="h-4.5 w-4.5" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap text-[11.5px] font-semibold">{tx('اتصال', 'Call')}</span>
            </button>

            {/* Direct Message */}
            <button
              type="button"
              onClick={() => void handleMessageClick()}
              disabled={!canAct}
              className="inline-flex h-12 flex-col items-center justify-center gap-0.5 rounded-xl bg-[#1D63ED] px-2 text-white transition-all hover:bg-[#1652C9] active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-[#E2E8F0] disabled:text-[#94A3B8]"
            >
              {busyAction === 'message' ? (
                <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
              ) : (
                <MessageSquare className="h-4.5 w-4.5" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap text-[11.5px] font-semibold">{tx('رسالة مباشرة', 'Message')}</span>
            </button>

            {/* Save Contact */}
            <button
              type="button"
              onClick={handleSaveTrigger}
              disabled={!canAct || Boolean(matchedContact)}
              className={`inline-flex h-12 flex-col items-center justify-center gap-0.5 rounded-xl border px-2 transition-all active:scale-[0.97] ${
                matchedContact
                  ? 'cursor-default border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                  : saveExpanded
                    ? 'border-[#1D63ED] bg-[#EFF4FF] text-[#1D63ED]'
                    : 'border-[#DCE2EA] bg-white text-[#0D1117] hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:cursor-not-allowed disabled:border-[#E5E9F0] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]'
              }`}
            >
              {matchedContact ? (
                <Check className="h-4.5 w-4.5" aria-hidden="true" />
              ) : (
                <UserPlus className="h-4.5 w-4.5" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap text-[11.5px] font-semibold">
                {matchedContact ? tx('محفوظ', 'Saved') : tx('حفظ', 'Save')}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
