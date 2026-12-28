import { useLanguage } from '../lib/i18n';

interface VerifiedBadgeProps {
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<VerifiedBadgeProps['size']>, string> = {
  xs: 'h-3.5 w-3.5',
  sm: 'h-4 w-4',
  md: 'h-[18px] w-[18px]',
};

export function VerifiedBadge({ size = 'sm', className = '' }: VerifiedBadgeProps) {
  const { tx } = useLanguage();
  const label = tx('حساب موثّق', 'Verified account');
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center align-middle ${className}`}
      title={label}
      aria-label={label}
      role="img"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={SIZE_CLASSES[size]}
        aria-hidden="true"
      >
        <path
          d="M12 2.25l2.36 1.69 2.9-.12.83 2.78 2.45 1.56-.83 2.78.83 2.78-2.45 1.56-.83 2.78-2.9-.12L12 19.63l-2.36-1.69-2.9.12-.83-2.78-2.45-1.56.83-2.78-.83-2.78 2.45-1.56.83-2.78 2.9.12L12 2.25z"
          transform="translate(0 1.06)"
          className="fill-[#1D63ED] dark:fill-[#4C8DFF]"
        />
        <path
          d="M8.6 12.2l2.25 2.25 4.7-4.9"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
