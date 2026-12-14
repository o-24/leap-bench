'use client';

import { createContext, useContext, useState } from 'react';

interface ShellState {
  sidebarHidden: boolean;
  setSidebarHidden: (v: boolean) => void;
}

const ShellStateContext = createContext<ShellState>({
  sidebarHidden: false,
  setSidebarHidden: () => {},
});

export function ShellStateProvider({
  initialSidebarHidden = false,
  children,
}: {
  initialSidebarHidden?: boolean;
  children: React.ReactNode;
}) {
  const [sidebarHidden, setSidebarHidden] = useState(initialSidebarHidden);
  return (
    <ShellStateContext.Provider value={{ sidebarHidden, setSidebarHidden }}>
      {children}
    </ShellStateContext.Provider>
  );
}

export function useShellState() {
  return useContext(ShellStateContext);
}
