import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold tracking-[-0.01em]',
  {
    variants: {
      variant: {
        neutral: 'bg-slate-100 text-slate-700',
        primary: 'bg-blue-50 text-[#1D4ED8]',
        urgent: 'bg-orange-50 text-[#C2410C]',
        success: 'bg-emerald-50 text-[#047857]',
        danger: 'bg-red-50 text-[#B91C1C]',
      },
    },
    defaultVariants: {
      variant: 'neutral',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
