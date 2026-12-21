interface NumioLogoProps {
  size?: 'sm' | 'md';
}

export function NumioLogo({ size = 'md' }: NumioLogoProps) {
  const iconSize = size === 'sm' ? 'h-7 w-7' : 'h-8 w-8';
  const textSize = size === 'sm' ? 'text-[17px]' : 'text-[19px]';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0" dir="ltr">
      <svg
        className={iconSize}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect width="36" height="36" rx="11" fill="#1D63ED" />
        <path
          d="M11 24.5V12.5C11 11.6716 11.6716 11 12.5 11H23.5C24.3284 11 25 11.6716 25 12.5V20.5C25 21.3284 24.3284 22 23.5 22H15.2L11.7 25.1C11.35 25.41 11 25.16 11 24.5Z"
          fill="white"
        />
        <path
          d="M15.2 17.9V15.1L20.8 18.7V15.1"
          stroke="#1D63ED"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className={`font-brand font-bold tracking-[-0.02em] text-[#0D1117] ${textSize}`}>
        Numio
      </span>
    </span>
  );
}
