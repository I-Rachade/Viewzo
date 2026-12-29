"use client";

import { useState } from "react";
import { count, formatFcfa } from "@/lib/format";
import styles from "./page.module.css";

// What a creator gets for 1,000 checked views (cloudflare/api/src/pricing.ts).
const RATES = [
  { label: "Publier un visuel fourni", rate: 450 },
  { label: "Vidéo face caméra", rate: 585 },
  { label: "Montage complet", rate: 720 },
];

/** "Combien je peux gagner ?": move the views, pick the kind of post. */
export function GainCard() {
  const [views, setViews] = useState(10_000);
  const [pick, setPick] = useState(0);
  return (
    <div className={styles.gain}>
      <p>Combien je peux gagner ?</p>
      <div className={styles.gainBox}>
        <label htmlFor="views">{count(views)} vues sur TikTok</label>
        <output htmlFor="views">
          {formatFcfa(Math.floor((views * RATES[pick].rate) / 1000))}
        </output>
        <input
          id="views"
          type="range"
          min={1000}
          max={25_000}
          step={1000}
          value={views}
          style={{ ["--at" as string]: `${((views - 1000) / 24_000) * 100}%` }}
          onChange={(e) => setViews(Number(e.target.value))}
        />
      </div>
      {RATES.map((r, i) => (
        <button
          key={r.label}
          type="button"
          aria-pressed={pick === i}
          onClick={() => setPick(i)}
        >
          <span>{r.label}</span>
          <strong>{r.rate} F / 1 000 vues</strong>
        </button>
      ))}
    </div>
  );
}
