"use client";

import { useEffect, useState } from "react";

/**
 * Two-click guard for destructive buttons (stopping a run): the first click arms it, a second click within
 * `ms` runs `action`, otherwise it disarms. `left` is the whole seconds remaining while armed.
 */
export function useConfirm(action: () => void, ms = 5000) {
  const [until, setUntil] = useState<number>();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (until === undefined) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= until) setUntil(undefined);
    }, 200);
    return () => clearInterval(t);
  }, [until]);

  const armed = until !== undefined && now < until;
  return {
    armed,
    left: armed ? Math.ceil((until - now) / 1000) : 0,
    click: () => {
      if (armed) {
        setUntil(undefined);
        action();
      } else {
        const n = Date.now();
        setNow(n);
        setUntil(n + ms);
      }
    },
    cancel: () => setUntil(undefined),
  };
}

/** `useConfirm` for buttons rendered conditionally or in lists: `<Confirm action={stop}>{(c) => <button onClick={c.click}>…}</Confirm>`. */
export function Confirm({ action, ms, children }: { action: () => void; ms?: number; children: (c: ReturnType<typeof useConfirm>) => React.ReactNode }) {
  return children(useConfirm(action, ms));
}

/** Tailwind classes for an armed button. */
export const armedClass = "bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700";
