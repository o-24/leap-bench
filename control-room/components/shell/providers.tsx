'use client';

import { Toaster } from 'sonner';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <Toaster
        position="bottom-right"
        toastOptions={{
          className: 'text-sm',
          style: {
            borderRadius: '0.625rem',
            border: '1px solid #e4e4e7',
            boxShadow: '0 4px 16px 0 rgba(24,24,27,0.08)',
            color: '#27272a',
          },
        }}
      />
    </>
  );
}
