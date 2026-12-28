import {
  AlertTriangle,
  CheckCircle2,
  Info,
  PauseCircle,
  WifiOff,
} from 'lucide-react';
import type {
  ShardNodeStatus,
  ShardPoolGroup,
  ShardingRebalanceJob,
  ShardingRegistryStatus,
} from '../../lib/api';
import { getLanguage, tx } from '../../lib/i18n';

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(getLanguage() === 'en' ? 'en-US' : 'ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(iso: string | null | undefined): string {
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

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const STATUS_META: Record<
  ShardNodeStatus,
  {
    label: string;
    labelEn: string;
    shortLabel: string;
    shortLabelEn: string;
    badgeClass: string;
    barClass: string;
    dotClass: string;
    icon: typeof CheckCircle2;
  }
> = {
  healthy: {
    label: 'صحية ومتاحة',
    labelEn: 'Healthy & online',
    shortLabel: 'صحية',
    shortLabelEn: 'Healthy',
    badgeClass: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
    barClass: 'bg-[#1D63ED]',
    dotClass: 'bg-[#22C55E]',
    icon: CheckCircle2,
  },
  degraded: {
    label: 'أداء متراجع',
    labelEn: 'Degraded',
    shortLabel: 'متراجعة',
    shortLabelEn: 'Degraded',
    badgeClass: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
    barClass: 'bg-[#D97706]',
    dotClass: 'bg-[#F59E0B]',
    icon: AlertTriangle,
  },
  offline: {
    label: 'متوقفة / قاطع مفتوح',
    labelEn: 'Offline / Breaker open',
    shortLabel: 'متوقفة',
    shortLabelEn: 'Offline',
    badgeClass: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
    barClass: 'bg-[#B42318]',
    dotClass: 'bg-[#EF4444]',
    icon: WifiOff,
  },
  draining: {
    label: 'وضع التفريغ (قراءة فقط)',
    labelEn: 'Draining (read-only)',
    shortLabel: 'تفريغ',
    shortLabelEn: 'Draining',
    badgeClass: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
    barClass: 'bg-[#60A5FA]',
    dotClass: 'bg-[#1D63ED]',
    icon: PauseCircle,
  },
  unconfigured: {
    label: 'غير مُعدة بعد',
    labelEn: 'Not configured',
    shortLabel: 'غير مُعدة',
    shortLabelEn: 'Unconfigured',
    badgeClass: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
    barClass: 'bg-[#94A3B8]',
    dotClass: 'bg-[#94A3B8]',
    icon: Info,
  },
};

export const CIRCUIT_STATE_META: Record<
  'closed' | 'open' | 'half_open',
  { label: string; labelEn: string; className: string }
> = {
  closed: {
    label: 'مغلق (طبيعي)',
    labelEn: 'Closed (normal)',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  half_open: {
    label: 'نصف مفتوح (تجربة تعافي)',
    labelEn: 'Half-open (probing)',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  open: {
    label: 'مفتوح (محجوب مؤقتاً)',
    labelEn: 'Open (blocked)',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const POOL_GROUP_META: Record<
  ShardPoolGroup,
  {
    label: string;
    labelEn: string;
    shortLabel: string;
    shortLabelEn: string;
    kind: 'postgres' | 'object_storage';
  }
> = {
  site_data: {
    label: 'بيانات الموقع العامة',
    labelEn: 'Site data',
    shortLabel: 'بيانات الموقع',
    shortLabelEn: 'Site data',
    kind: 'postgres',
  },
  site_media: {
    label: 'صور الملفات والوسائط',
    labelEn: 'Site media',
    shortLabel: 'وسائط الموقع',
    shortLabelEn: 'Site media',
    kind: 'object_storage',
  },
  panel_data: {
    label: 'بيانات لوحة التحكم',
    labelEn: 'Admin panel data',
    shortLabel: 'بيانات اللوحة',
    shortLabelEn: 'Panel data',
    kind: 'postgres',
  },
  panel_media: {
    label: 'مرفقات لوحة التحكم',
    labelEn: 'Admin panel media',
    shortLabel: 'مرفقات اللوحة',
    shortLabelEn: 'Panel media',
    kind: 'object_storage',
  },
};

export const REGISTRY_STATUS_META: Record<
  ShardingRegistryStatus,
  { label: string; labelEn: string; className: string }
> = {
  active: {
    label: 'نشط',
    labelEn: 'Active',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  migrating: {
    label: 'قيد النقل',
    labelEn: 'Migrating',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  deleted: {
    label: 'محذوف',
    labelEn: 'Deleted',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  tombstoned: {
    label: 'موسوم للإزالة',
    labelEn: 'Tombstoned',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const JOB_STATUS_META: Record<
  ShardingRebalanceJob['status'],
  { label: string; labelEn: string; className: string }
> = {
  planned: {
    label: 'مخطط لها',
    labelEn: 'Planned',
    className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
  },
  running: {
    label: 'قيد التنفيذ',
    labelEn: 'Running',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  verifying: {
    label: 'قيد التحقق',
    labelEn: 'Verifying',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  completed: {
    label: 'مكتملة',
    labelEn: 'Completed',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  rolled_back: {
    label: 'تم التراجع عنها',
    labelEn: 'Rolled back',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  failed: {
    label: 'فشلت',
    labelEn: 'Failed',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const SCHEMA_ACTION_META: Record<
  string,
  { label: string; labelEn: string; className: string }
> = {
  ok: {
    label: 'مطابق',
    labelEn: 'OK',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  created: {
    label: 'تم الإنشاء',
    labelEn: 'Created',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  missing: {
    label: 'مفقود',
    labelEn: 'Missing',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  type_mismatch: {
    label: 'تباين نوع',
    labelEn: 'Type mismatch',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
  skipped_destructive: {
    label: 'تم تجاهله (حماية)',
    labelEn: 'Skipped (safe)',
    className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
  },
};

export const SCHEMA_CATEGORY_LABEL: Record<string, { ar: string; en: string }> = {
  table: { ar: 'جدول', en: 'Table' },
  column: { ar: 'عمود', en: 'Column' },
  index: { ar: 'فهرس', en: 'Index' },
  constraint: { ar: 'قيد', en: 'Constraint' },
};

export const CONSISTENCY_ISSUE_LABEL: Record<string, { ar: string; en: string }> = {
  missing_replica: { ar: 'نسخة احتياطية مفقودة', en: 'Missing replica' },
  shard_mismatch: { ar: 'تباين العقدة المالكة', en: 'Shard mismatch' },
  version_conflict: { ar: 'تعارض إصدار', en: 'Version conflict' },
  orphaned_entry: { ar: 'سجل يتيم', en: 'Orphaned entry' },
};

export function authTypeLabel(authType?: string): string | null {
  if (authType === 's3_sigv4') return 'S3 SigV4';
  if (authType === 'bearer') return 'Bearer Token';
  if (authType === 'none') return tx('بدون مصادقة', 'No auth');
  return null;
}
