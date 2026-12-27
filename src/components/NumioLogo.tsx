interface NumioLogoProps {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'dark' | 'light';
  showWordmark?: boolean;
  className?: string;
}

const ICON_SIZES = {
  sm: 'h-[26px] w-[26px]',
  md: 'h-[32px] w-[32px]',
  lg: 'h-[44px] w-[44px]',
} as const;

const TEXT_SIZES = {
  sm: 'text-[17.5px]',
  md: 'text-[21px]',
  lg: 'text-[28px]',
} as const;

const GAP_SIZES = {
  sm: 'gap-2',
  md: 'gap-2.5',
  lg: 'gap-3',
} as const;

// Precision Swiss architectural half-S with uniform 6px ribbon weight and parallel 21.8° miter cuts.
// The second half is an exact 180° rotation around (18, 18), separated by a crisp 3.2px diagonal void.
const HALF_S_PATH =
  'M14.5 5 H29.2 L26.8 11 H14.5 A2 2 0 0 0 14.5 15 H17.6 L15.2 21 H14.5 A8 8 0 0 1 14.5 5 Z';

export function NumioLogo({
  size = 'md',
  variant = 'dark',
  showWordmark = true,
  className = '',
}: NumioLogoProps) {
  const isLight = variant === 'light';
  const primaryColorClass = isLight
    ? 'fill-white'
    : 'fill-[#0D1117] dark:fill-[#F1F5F9]';
  const accentColorClass = isLight
    ? 'fill-[#4C8DFF]'
    : 'fill-[#1D63ED] dark:fill-[#4C8DFF]';
  const wordmarkColor = isLight
    ? 'text-white'
    : 'text-[#0D1117] dark:text-[#F1F5F9]';

  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap ${GAP_SIZES[size]} ${className}`}
      dir="ltr"
    >
      <svg
        className={`${ICON_SIZES[size]} shrink-0`}
        viewBox="2 2 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path d={HALF_S_PATH} className={primaryColorClass} />
        <path
          d={HALF_S_PATH}
          transform="rotate(180 18 18)"
          className={accentColorClass}
        />
      </svg>

      {showWordmark && (
        <span
          className={`font-brand font-bold leading-none tracking-[-0.045em] ${wordmarkColor} ${TEXT_SIZES[size]}`}
        >
          Salmy
        </span>
      )}
    </span>
  );
}
