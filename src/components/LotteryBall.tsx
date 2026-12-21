import React from 'react';

interface LotteryBallProps {
  number: number;
  variant?: 'white' | 'mega' | 'power';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  sublabel?: string;
  matched?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<LotteryBallProps['size']>, string> = {
  xs: 'w-7 h-7 text-xs',
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 sm:w-14 sm:h-14 text-base sm:text-lg',
};

const VARIANT_CLASSES: Record<NonNullable<LotteryBallProps['variant']>, string> = {
  white: 'lottery-ball-white text-slate-950',
  mega: 'lottery-ball-mega text-slate-950',
  power: 'lottery-ball-power text-white',
};

export const LotteryBall: React.FC<LotteryBallProps> = ({
  number,
  variant = 'white',
  size = 'md',
  sublabel,
  matched = false,
}) => {
  const formatted = number < 10 ? `0${number}` : String(number);

  return (
    <div className="inline-flex flex-col items-center gap-1 shrink-0">
      <div
        className={`rounded-full flex items-center justify-center font-mono font-bold tabular-nums select-none transition-transform duration-150 ${SIZE_CLASSES[size]} ${VARIANT_CLASSES[variant]} ${
          matched ? 'ring-2 ring-emerald-400 ring-offset-2 ring-offset-[#0D131F]' : ''
        }`}
        aria-label={
          variant === 'mega'
            ? `Mega Ball ${number}${matched ? ' (matched)' : ''}`
            : variant === 'power'
              ? `Powerball ${number}${matched ? ' (matched)' : ''}`
              : `White ball ${number}${matched ? ' (matched)' : ''}`
        }
      >
        {formatted}
      </div>
      {sublabel && (
        <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">
          {sublabel}
        </span>
      )}
    </div>
  );
};
