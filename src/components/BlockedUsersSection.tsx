import { useState } from 'react';
import { Ban, ShieldOff, UserPlus } from 'lucide-react';
import { ApiBlockedUser, ApiError } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';

interface BlockedUsersSectionProps {
  blocks: ApiBlockedUser[];
  loading: boolean;
  onBlock: (numioNumber: string, label?: string) => Promise<void>;
  onUnblock: (numioNumber: string) => Promise<void>;
}

export function BlockedUsersSection({
  blocks,
  loading,
  onBlock,
  onUnblock,
}: BlockedUsersSectionProps) {
  const [openAdd, setOpenAdd] = useState(false);
  const [numberInput, setNumberInput] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [unblockingNum, setUnblockingNum] = useState<string | null>(null);

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const clean = toEnglishDigits(numberInput).replace(/\D/g, '');
    if (!/^\d{11}$/.test(clean)) {
      setError('أدخل رقم Numio صحيحاً مكوناً من 11 رقماً.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await onBlock(clean);
      setNumberInput('');
      setOpenAdd(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر حظر الرقم.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnblock = async (numioNumber: string) => {
    setUnblockingNum(numioNumber);
    setError('');
    try {
      await onUnblock(numioNumber);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إلغاء الحظر.');
    } finally {
      setUnblockingNum(null);
    }
  };

  return (
    <section className="mt-7" aria-labelledby="blocked-users-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="blocked-users-heading" className="text-[16px] font-semibold text-[#0D1117]">
            المستخدمون المحظورون
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[#525D6A]">
            لا يمكن للمستخدمين المحظورين إرسال رسائل لك أو الاتصال بك.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setOpenAdd((prev) => !prev);
            setError('');
          }}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
        >
          <UserPlus className="h-3.5 w-3.5 text-[#DC2626]" aria-hidden="true" />
          <span>{openAdd ? 'إغلاق' : 'حظر رقم'}</span>
        </button>
      </div>

      {openAdd && (
        <form
          onSubmit={handleAddBlock}
          className="mt-3 flex flex-col gap-2 rounded-xl border border-[#EEF1F5] bg-[#FAFBFD] p-3 sm:flex-row sm:items-center"
          noValidate
        >
          <input
            type="text"
            inputMode="numeric"
            dir="ltr"
            value={numberInput}
            onChange={(e) => {
              setNumberInput(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, '').slice(0, 14));
              setError('');
            }}
            placeholder="01188265411"
            aria-label="رقم Numio المراد حظره"
            className="h-9 flex-1 rounded-lg border border-[#DCE2EA] bg-white px-3 text-left text-[13px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums focus:border-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20"
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#DC2626] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{submitting ? 'جاري الحظر...' : 'تأكيد الحظر'}</span>
          </button>
        </form>
      )}

      {error && (
        <p className="mt-2.5 text-[12px] font-medium text-[#DC2626]" role="alert">
          {error}
        </p>
      )}

      <div className="mt-3 divide-y divide-[#EEF1F5] border-y border-[#EEF1F5]">
        {loading ? (
          <p className="py-5 text-center text-[12.5px] text-[#64748B]">
            جاري تحميل قائمة المحظورين...
          </p>
        ) : blocks.length === 0 ? (
          <div className="flex items-center gap-2.5 py-4 text-[12.5px] text-[#64748B]">
            <ShieldOff className="h-4 w-4 shrink-0 text-[#94A3B8]" aria-hidden="true" />
            <span>لا يوجد مستخدمون محظورون حالياً.</span>
          </div>
        ) : (
          blocks.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#FFF1F2] text-[#DC2626]">
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold text-[#0D1117]">
                    {item.label}
                  </p>
                  {item.label !== item.numioNumber && (
                    <p className="text-[11px] text-[#64748B] tabular-nums" dir="ltr">
                      {item.numioNumber}
                    </p>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleUnblock(item.numioNumber)}
                disabled={unblockingNum === item.numioNumber}
                className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] disabled:opacity-60"
              >
                {unblockingNum === item.numioNumber ? '...' : 'إلغاء الحظر'}
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
