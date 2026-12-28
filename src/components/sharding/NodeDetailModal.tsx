import {
  Activity,
  AlertTriangle,
  Database,
  HardDrive,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ShardNodeSnapshot } from '../../lib/api';
import { useLanguage } from '../../lib/i18n';
import {
  CIRCUIT_STATE_META,
  STATUS_META,
  authTypeLabel,
  formatBytes,
  formatDateTime,
} from './shardingHelpers';

interface NodeDetailModalProps {
  node: ShardNodeSnapshot | null;
  probing: boolean;
  drainingBusy: boolean;
  isLastWritable: boolean;
  onClose: () => void;
  onProbe: (nodeId: string) => void;
  onRequestToggleDrain: (node: ShardNodeSnapshot) => void;
}

export function NodeDetailModal({
  node,
  probing,
  drainingBusy,
  isLastWritable,
  onClose,
  onProbe,
  onRequestToggleDrain,
}: NodeDetailModalProps) {
  const { isEn, tx } = useLanguage();
  if (!node) return null;

  const isPg = node.config.backendKind === 'postgres';
  const statusMeta = STATUS_META[node.status];
  const StatusIcon = statusMeta.icon;
  const breakerMeta = CIRCUIT_STATE_META[node.circuitBreaker.state];
  const authLabel = authTypeLabel(node.config.authType);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/55 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="node-detail-title"
    >
      <div className="animate-modal-enter w-full max-w-[680px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#EEF1F5] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#1D63ED]">
              {isPg ? <Database className="h-5 w-5" /> : <HardDrive className="h-5 w-5" />}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id="node-detail-title" className="font-mono text-[15px] font-bold text-[#0D1117]">
                  {node.config.envKey}
                </h3>
                <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[#525D6A]">
                  #{node.config.envSlot ?? node.config.slotIndex}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${statusMeta.badgeClass}`}
                >
                  <StatusIcon className="h-3 w-3" />
                  {isEn ? statusMeta.labelEn : statusMeta.label}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-[#687382]" dir="ltr">
                {node.config.redactedEndpoint}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('إغلاق التفاصيل', 'Close details')}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[72vh] space-y-4 overflow-y-auto p-5">
          {/* Availability & Quick Metadata */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
              <span className="block text-[10.5px] text-[#687382]">
                {tx('صلاحية القراءة', 'Read access')}
              </span>
              <span
                className={`mt-0.5 block text-[12px] font-bold ${
                  node.availableForRead ? 'text-[#17693E]' : 'text-[#B42318]'
                }`}
              >
                {node.availableForRead ? tx('متاحة', 'Available') : tx('متوقفة', 'Offline')}
              </span>
            </div>
            <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
              <span className="block text-[10.5px] text-[#687382]">
                {tx('صلاحية الكتابة', 'Write access')}
              </span>
              <span
                className={`mt-0.5 block text-[12px] font-bold ${
                  node.availableForWrite ? 'text-[#17693E]' : 'text-[#9A5800]'
                }`}
              >
                {node.availableForWrite
                  ? tx('متاحة', 'Available')
                  : node.draining
                    ? tx('متوقفة (تفريغ)', 'Paused (draining)')
                    : tx('غير متاحة', 'Unavailable')}
              </span>
            </div>
            <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
              <span className="block text-[10.5px] text-[#687382]">
                {tx('الوزن / VNodes', 'Weight / VNodes')}
              </span>
              <span className="mt-0.5 block font-mono text-[12px] font-bold text-[#0D1117] tabular-nums">
                w{node.config.weight} · {node.config.virtualShardCount}
              </span>
            </div>
            <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
              <span className="block text-[10.5px] text-[#687382]">
                {isPg ? tx('إصدار المخطط', 'Schema version') : tx('نوع المصادقة', 'Auth type')}
              </span>
              <span className="mt-0.5 block font-mono text-[12px] font-bold text-[#0D1117]">
                {isPg
                  ? node.schemaVersion > 0
                    ? `v${node.schemaVersion}`
                    : tx('غير مفحوص', 'Unchecked')
                  : (authLabel ?? '—')}
              </span>
            </div>
          </div>

          {!isPg && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] px-3 py-2">
                <span className="block text-[10.5px] text-[#687382]">S3 Bucket</span>
                <span className="font-mono text-[12.5px] font-semibold text-[#17693E]">
                  {node.config.bucket ?? '—'}
                </span>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] px-3 py-2">
                <span className="block text-[10.5px] text-[#687382]">AWS Region</span>
                <span className="font-mono text-[12.5px] font-semibold text-[#0D1117]">
                  {node.config.region ?? '—'}
                </span>
              </div>
            </div>
          )}

          {/* Performance Metrics */}
          <div>
            <h4 className="mb-2 flex items-center gap-1.5 text-[12.5px] font-bold text-[#0D1117]">
              <Activity className="h-3.5 w-3.5 text-[#1D63ED]" />
              {tx('مؤشرات الأداء والحركة', 'Performance & traffic metrics')}
            </h4>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {[
                {
                  label: isPg
                    ? tx('السجلات المتتبَّعة', 'Tracked records')
                    : tx('الملفات المتتبَّعة', 'Tracked files'),
                  value: node.metrics.recordCount.toLocaleString('en-US'),
                },
                {
                  label: tx('حجم التخزين', 'Storage size'),
                  value: node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—',
                },
                {
                  label: tx('نسبة التوزيع', 'Distribution share'),
                  value: `${node.metrics.distributionPercent.toFixed(1)}%`,
                },
                {
                  label: tx('متوسط الاستجابة', 'Avg latency'),
                  value: node.metrics.avgLatencyMs > 0 ? `${node.metrics.avgLatencyMs}ms` : '—',
                },
                {
                  label: tx('P95 الاستجابة', 'P95 latency'),
                  value: node.metrics.p95LatencyMs > 0 ? `${node.metrics.p95LatencyMs}ms` : '—',
                },
                {
                  label: tx('آخر استجابة', 'Last latency'),
                  value: node.metrics.lastLatencyMs !== null ? `${node.metrics.lastLatencyMs}ms` : '—',
                },
                {
                  label: tx('قراءة / كتابة', 'Reads / Writes'),
                  value: `${node.metrics.reads.toLocaleString('en-US')} / ${node.metrics.writes.toLocaleString('en-US')}`,
                },
                {
                  label: tx('أخطاء / إعادة محاولة', 'Errors / Retries'),
                  value: `${node.metrics.errors} / ${node.metrics.retries}`,
                },
                {
                  label: isPg
                    ? tx('اتصالات نشطة / ذروة', 'Active / Peak connections')
                    : tx('إزالة التكرار (Dedup)', 'Dedup hits'),
                  value: isPg
                    ? `${node.metrics.activeConnections} / ${node.metrics.peakActiveConnections}`
                    : node.metrics.dedupHits.toLocaleString('en-US'),
                },
              ].map((m) => (
                <div key={m.label} className="rounded-lg border border-[#E4E8EE] bg-white px-3 py-2">
                  <span className="block text-[10.5px] text-[#687382]">{m.label}</span>
                  <span className="mt-0.5 block text-[13px] font-bold text-[#0D1117] tabular-nums">
                    {m.value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Circuit Breaker & Timestamps */}
          <div className="rounded-xl border border-[#E4E8EE] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[#0D1117]">
                <ShieldAlert className="h-3.5 w-3.5 text-[#525D6A]" />
                {tx('قاطع الدائرة (Circuit Breaker)', 'Circuit Breaker')}
              </div>
              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${breakerMeta.className}`}>
                {isEn ? breakerMeta.labelEn : breakerMeta.label}
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2 text-[11.5px] sm:grid-cols-2">
              <div className="flex justify-between gap-2">
                <span className="text-[#687382]">{tx('أخطاء متتالية:', 'Consecutive failures:')}</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.circuitBreaker.consecutiveFailures}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#687382]">{tx('آخر فحص اتصال:', 'Last health check:')}</span>
                <span className="font-medium text-[#0D1117]">
                  {formatDateTime(node.metrics.lastHealthCheckAt)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#687382]">{tx('آخر نجاح:', 'Last success:')}</span>
                <span className="font-medium text-[#0D1117]">
                  {formatDateTime(node.metrics.lastSuccessAt)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#687382]">{tx('آخر فشل:', 'Last failure:')}</span>
                <span className="font-medium text-[#0D1117]">
                  {formatDateTime(node.metrics.lastFailureAt)}
                </span>
              </div>
              {node.circuitBreaker.nextProbeAt && (
                <div className="flex justify-between gap-2 sm:col-span-2">
                  <span className="text-[#687382]">{tx('موعد إعادة الاختبار التلقائي:', 'Next automatic probe:')}</span>
                  <span className="font-medium text-[#9A5800]">
                    {formatDateTime(node.circuitBreaker.nextProbeAt)}
                  </span>
                </div>
              )}
            </div>

            {node.circuitBreaker.lastErrorMessage && (
              <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-[#F5C7C2] bg-[#FFF2F0] px-3 py-2 text-[11.5px] text-[#B42318]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-all font-mono" dir="ltr">
                  {node.circuitBreaker.lastErrorCode ? `[${node.circuitBreaker.lastErrorCode}] ` : ''}
                  {node.circuitBreaker.lastErrorMessage}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF1F5] bg-[#F8FAFC] px-5 py-3">
          <span className="font-mono text-[10.5px] text-[#687382]" dir="ltr">
            id: {node.config.id}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={probing}
              onClick={() => onProbe(node.config.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
              {tx('فحص هذه العقدة', 'Probe node')}
            </button>
            <button
              type="button"
              disabled={drainingBusy}
              onClick={() => onRequestToggleDrain(node)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition disabled:opacity-50 ${
                node.draining
                  ? 'bg-[#1D63ED] text-white hover:bg-[#1652C9]'
                  : isLastWritable
                    ? 'border border-[#F4D9A6] bg-[#FFF5E8] text-[#9A5800] hover:bg-[#FEECC8]'
                    : 'border border-[#C8DAFC] bg-[#EEF4FF] text-[#1D63ED] hover:bg-[#E0EBFF]'
              }`}
            >
              {node.draining ? (
                <>
                  <PlayCircle className="h-3.5 w-3.5" />
                  {tx('إعادة تفعيل الكتابة', 'Resume writes')}
                </>
              ) : (
                <>
                  <PauseCircle className="h-3.5 w-3.5" />
                  {tx('وضع التفريغ', 'Drain mode')}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
