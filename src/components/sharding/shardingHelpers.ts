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
  return d.toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(iso: string | null | undefined): string {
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
    shortLabel: string;
    badgeClass: string;
    barClass: string;
    dotClass: string;
    icon: typeof CheckCircle2;
  }
> = {
  healthy: {
    label: 'صحية ومتاحة',
    shortLabel: 'صحية',
    badgeClass: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
    barClass: 'bg-[#1D63ED]',
    dotClass: 'bg-[#22C55E]',
    icon: CheckCircle2,
  },
  degraded: {
    label: 'أداء متراجع',
    shortLabel: 'متراجعة',
    badgeClass: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
    barClass: 'bg-[#D97706]',
    dotClass: 'bg-[#F59E0B]',
    icon: AlertTriangle,
  },
  offline: {
    label: 'متوقفة / قاطع مفتوح',
    shortLabel: 'متوقفة',
    badgeClass: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
    barClass: 'bg-[#B42318]',
    dotClass: 'bg-[#EF4444]',
    icon: WifiOff,
  },
  draining: {
    label: 'وضع التفريغ (قراءة فقط)',
    shortLabel: 'تفريغ',
    badgeClass: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
    barClass: 'bg-[#60A5FA]',
    dotClass: 'bg-[#1D63ED]',
    icon: PauseCircle,
  },
  unconfigured: {
    label: 'غير مُعدة بعد',
    shortLabel: 'غير مُعدة',
    badgeClass: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
    barClass: 'bg-[#94A3B8]',
    dotClass: 'bg-[#94A3B8]',
    icon: Info,
  },
};

export const CIRCUIT_STATE_META: Record<
  'closed' | 'open' | 'half_open',
  { label: string; className: string }
> = {
  closed: {
    label: 'مغلق (طبيعي)',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  half_open: {
    label: 'نصف مفتوح (تجربة تعافي)',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  open: {
    label: 'مفتوح (محجوب مؤقتاً)',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const POOL_GROUP_META: Record<
  ShardPoolGroup,
  { label: string; shortLabel: string; kind: 'postgres' | 'object_storage' }
> = {
  site_data: {
    label: 'بيانات الموقع العامة',
    shortLabel: 'بيانات الموقع',
    kind: 'postgres',
  },
  site_media: {
    label: 'صور الملفات والوسائط',
    shortLabel: 'وسائط الموقع',
    kind: 'object_storage',
  },
  panel_data: {
    label: 'بيانات لوحة التحكم',
    shortLabel: 'بيانات اللوحة',
    kind: 'postgres',
  },
  panel_media: {
    label: 'مرفقات لوحة التحكم',
    shortLabel: 'مرفقات اللوحة',
    kind: 'object_storage',
  },
};

export const REGISTRY_STATUS_META: Record<
  ShardingRegistryStatus,
  { label: string; className: string }
> = {
  active: {
    label: 'نشط',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  migrating: {
    label: 'قيد النقل',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  deleted: {
    label: 'محذوف',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  tombstoned: {
    label: 'موسوم للإزالة',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const JOB_STATUS_META: Record<
  ShardingRebalanceJob['status'],
  { label: string; className: string }
> = {
  planned: {
    label: 'مخطط لها',
    className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
  },
  running: {
    label: 'قيد التنفيذ',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  verifying: {
    label: 'قيد التحقق',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  completed: {
    label: 'مكتملة',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  rolled_back: {
    label: 'تم التراجع عنها',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  failed: {
    label: 'فشلت',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
};

export const SCHEMA_ACTION_META: Record<string, { label: string; className: string }> = {
  ok: {
    label: 'مطابق',
    className: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
  },
  created: {
    label: 'تم الإنشاء',
    className: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
  },
  missing: {
    label: 'مفقود',
    className: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
  },
  type_mismatch: {
    label: 'تباين نوع',
    className: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
  },
  skipped_destructive: {
    label: 'تم تجاهله (حماية)',
    className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
  },
};

export const SCHEMA_CATEGORY_LABEL: Record<string, string> = {
  table: 'جدول',
  column: 'عمود',
  index: 'فهرس',
  constraint: 'قيد',
};

export const CONSISTENCY_ISSUE_LABEL: Record<string, string> = {
  missing_replica: 'نسخة احتياطية مفقودة',
  shard_mismatch: 'تباين العقدة المالكة',
  version_conflict: 'تعارض إصدار',
  orphaned_entry: 'سجل يتيم',
};

export function authTypeLabel(authType?: string): string | null {
  if (authType === 's3_sigv4') return 'S3 SigV4';
  if (authType === 'bearer') return 'Bearer Token';
  if (authType === 'none') return 'بدون مصادقة';
  return null;
}
