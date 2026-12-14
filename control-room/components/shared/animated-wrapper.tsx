"use client";

/**
 * This component provides lightweight enter animations for screen or panel transitions.
 * It accepts a direction flag and animates opacity/translate so child content feels responsive during navigation.
 */
import { useState, useEffect } from "react";
export type Direction = "forward" | "backward";

export function AnimatedWrapper({
  direction,
  className,
  children,
}: {
  direction: Direction;
  className?: string;
  children: React.ReactNode;
}) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const xFrom = direction === "forward" ? "20px" : "-20px";

  return (
    <div
      className={className}
      style={{
        opacity: ready ? 1 : 0,
        transform: ready ? "translateX(0)" : `translateX(${xFrom})`,
        transition: "opacity 0.2s ease-out, transform 0.22s cubic-bezier(0.25, 0.46, 0.45, 0.94)",
      }}
    >
      {children}
    </div>
  );
}
