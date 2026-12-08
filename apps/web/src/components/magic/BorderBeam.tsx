import type * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Magic UI inspired BorderBeam — restrained, GPU-composited light beam
 * used sparingly on the urgent Semi-Auto Pending Answer Card.
 */
export function BorderBeam({
  className,
  size = 110,
  duration = 7,
  colorFrom = '#ea580c',
  colorTo = '#2563eb',
}: {
  className?: string;
  size?: number;
  duration?: number;
  colorFrom?: string;
  colorTo?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 rounded-[inherit] border-2 border-transparent [mask-clip:padding-box,border-box] [mask-composite:intersect] [mask-image:linear-gradient(transparent,transparent),linear-gradient(#000,#000)]',
        className,
      )}
    >
      <div
        style={
          {
            width: `${size}px`,
            height: `${size}px`,
            '--beam-duration': `${duration}s`,
            background: `linear-gradient(to left, ${colorFrom}, ${colorTo}, transparent)`,
            offsetPath: 'rect(0 auto auto 0 round 16px)',
          } as React.CSSProperties
        }
        className="animate-border-beam absolute aspect-square"
      />
    </div>
  );
}
