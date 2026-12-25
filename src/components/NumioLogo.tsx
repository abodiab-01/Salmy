import { useId } from 'react';

interface NumioLogoProps {
  size?: 'sm' | 'md';
  variant?: 'dark' | 'light';
}

export function NumioLogo({ size = 'md', variant = 'dark' }: NumioLogoProps) {
  const gradientId = useId();
  const iconSize = size === 'sm' ? 'h-7 w-7' : 'h-9 w-9';
  const textSize = size === 'sm' ? 'text-[17px]' : 'text-[20px]';
  const wordmarkColor =
    variant === 'light' ? 'text-white' : 'text-[#0D1117] dark:text-[#F1F5F9]';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0" dir="ltr">
      <svg
        className={`${iconSize} shrink-0`}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradientId} x1="6" y1="2" x2="34" y2="38" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82FF" />
            <stop offset="55%" stopColor="#1D63ED" />
            <stop offset="100%" stopColor="#1242B8" />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="12" fill={`url(#${gradientId})`} />
        <rect
          x="0.75"
          y="0.75"
          width="38.5"
          height="38.5"
          rx="11.25"
          stroke="white"
          strokeOpacity="0.24"
          strokeWidth="1.5"
        />
        <path
          d="M11.5 26.8V13.8C11.5 11.7 13.2 10 15.3 10H24.7C26.8 10 28.5 11.7 28.5 13.8V21.7C28.5 23.8 26.8 25.5 24.7 25.5H17.2L12.7 28.7C12.05 29.16 11.5 28.7 11.5 26.8Z"
          fill="white"
          fillOpacity="0.16"
        />
        <path
          d="M23.5 14.3C22.4 13.1 20.6 12.6 18.8 13C16.9 13.4 15.8 14.6 16 16.1C16.2 17.5 17.6 18.1 19.9 18.5C22.3 18.9 24.1 19.7 24.3 21.5C24.5 23.2 22.9 24.6 20.4 24.8C18.2 25 16.2 24.3 15 23"
          stroke="white"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="26.5" cy="12.5" r="2.1" fill="#A8CCFF" />
      </svg>
      <span className={`font-brand font-bold tracking-[-0.03em] ${wordmarkColor} ${textSize}`}>
        Salmy
      </span>
    </span>
  );
}
