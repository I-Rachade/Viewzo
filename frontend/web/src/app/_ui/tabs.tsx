"use client";

import { ReactNode } from "react";

export interface Tab<K extends string> {
  key: K;
  label: ReactNode;
  // Shown after the name when there is something in it.
  count?: number;
}

/** The tabs under a page's title. They scroll sideways on a phone. */
export function Tabs<K extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: Tab<K>[];
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className="page-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
        >
          {t.label}
          {!!t.count && <small>{t.count}</small>}
        </button>
      ))}
    </div>
  );
}
