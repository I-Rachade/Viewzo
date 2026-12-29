"use client";

import { useId, useState } from "react";
import { MIN_PAID_VIEWS, SocialNetwork } from "@/lib/api";
import { gain } from "@/lib/creator";
import { count, formatFcfa } from "@/lib/format";

/** "Combien je peux gagner ?": move the views, the amount follows. */
export function GainBox({
  rate,
  network,
  usual,
}: {
  rate: number;
  network: SocialNetwork;
  usual: { views: number; from: string } | null;
}) {
  const id = useId();
  const [views, setViews] = useState(usual?.views ?? 5000);
  const top = Math.max(20_000, Math.ceil(((usual?.views ?? 0) * 1.5) / 5000) * 5000);
  const statut = network === "WHATSAPP_STATUS";
  const step = statut ? 50 : 100;
  const max = statut ? Math.max(3000, (usual?.views ?? 0) * 2) : top;
  return (
    <div className="inset gain-box">
      <h3>Combien je peux gagner ?</h3>
      <label htmlFor={id}>
        <span className="muted">Vues espérées</span>
        <strong>{count(views)}</strong>
      </label>
      <input
        id={id}
        className="slider"
        type="range"
        min={0}
        max={max}
        step={step}
        value={views}
        style={{ ["--at" as string]: `${(views / max) * 100}%` }}
        onChange={(e) => setViews(Number(e.target.value))}
      />
      <output htmlFor={id}>
        {formatFcfa(views < MIN_PAID_VIEWS ? 0 : gain(views, rate))}
      </output>
      <p className="hint">
        Payé à partir de {MIN_PAID_VIEWS} vues validées.{" "}
        {statut
          ? "Garde ton statut 24 heures."
          : "Garde la publication en ligne 30 jours."}
      </p>
    </div>
  );
}
