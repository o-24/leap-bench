'use client';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { ComponentProps } from 'react';

export function GhostButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn('h-8 gap-1.5 text-zinc-500 hover:text-zinc-700 transition-colors', className)}
      {...props}
    />
  );
}
