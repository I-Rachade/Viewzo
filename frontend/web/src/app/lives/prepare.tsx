"use client";

import { useEffect, useState } from "react";

const KEY = "viewzo.live-ready.";

/** What to have done before going live; kept on this phone only. */
export function Prepare({
  session,
  products,
}: {
  session: string;
  products: number;
}) {
  const [done, setDone] = useState<string[]>([]);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(KEY + session);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved) setDone(saved.split(","));
    } catch {
      // Private browsing: nothing kept.
    }
  }, [session]);
  function toggle(key: string) {
    const next = done.includes(key)
      ? done.filter((k) => k !== key)
      : [...done, key];
    setDone(next);
    try {
      window.localStorage.setItem(KEY + session, next.join(","));
    } catch {
      // Private browsing: nothing kept.
    }
  }
  const steps = [
    [
      "received",
      products > 1 ? `J’ai reçu les ${products} produits` : "J’ai reçu les produits",
    ],
    ["prices", "Je connais les prix et le stock"],
    ["told", "J’ai annoncé le live sur mon compte"],
  ];
  return (
    <div className="stack" role="group" aria-label="Avant le live">
      {steps.map(([key, label]) => (
        <label key={key} className="check">
          <input
            type="checkbox"
            checked={done.includes(key)}
            onChange={() => toggle(key)}
          />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}
