"use client";

import { ReactNode, useEffect, useRef } from "react";

/** "⋯": the rare actions of a line, out of the way of a slip. */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const box = ref.current;
      if (!box?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        box.open = false;
        box.querySelector("summary")?.focus();
      } else if (!box.contains(e.target as Node)) {
        box.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className="menu">
      <summary aria-label={label}>⋯</summary>
      <div
        onClick={() => {
          if (ref.current) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}
