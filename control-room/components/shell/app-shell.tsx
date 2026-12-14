'use client';

import { AppSidebar } from '@/components/shell/app-sidebar';
import { ShellStateProvider, useShellState } from '@/components/shell/shell-state-context';

function ShellInner({
  children,
  defaultCollapsed,
}: {
  children: React.ReactNode;
  defaultCollapsed: boolean;
}) {
  const { sidebarHidden } = useShellState();
  return (
    <div className="flex h-screen overflow-hidden bg-white">
      {!sidebarHidden && (
        <AppSidebar defaultCollapsed={defaultCollapsed} />
      )}
      <main className="flex-1 min-h-0 overflow-hidden">
        {children}
      </main>
    </div>
  );
}

export function AppShell({
  children,
  defaultCollapsed = false,
  initialSidebarHidden = false,
}: {
  children: React.ReactNode;
  defaultCollapsed?: boolean;
  initialSidebarHidden?: boolean;
}) {
  return (
    <ShellStateProvider initialSidebarHidden={initialSidebarHidden}>
      <ShellInner defaultCollapsed={defaultCollapsed}>
        {children}
      </ShellInner>
    </ShellStateProvider>
  );
}
