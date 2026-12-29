"use client";

import { FormEvent, useState } from "react";
import { capital } from "@/lib/format";
import { Modal } from "../../_ui/modal";

const NAME = new Intl.DateTimeFormat("fr-FR", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
/** "2026-12" → "décembre 2026". */
export const monthName = (month: string) =>
  NAME.format(new Date(`${month}-15T00:00:00Z`));

/** The last twelve months, this one first. Months are cut at 0 h UTC. */
function lastMonths(now = new Date()) {
  return Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 15))
      .toISOString()
      .slice(0, 7),
  );
}

/** Chooses the month of a file to download. */
export function MonthPicker({
  title,
  onPick,
  onClose,
}: {
  title: string;
  onPick: (month: string) => Promise<void>;
  onClose: () => void;
}) {
  const [months] = useState(lastMonths);
  const [month, setMonth] = useState(months[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onPick(month);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={go}>
        <label>
          Mois
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => (
              <option key={m} value={m}>
                {capital(monthName(m))}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">
          Un fichier CSV, à ouvrir avec Excel ou à envoyer au comptable.
        </p>
        {error && (
          <p className="note refused" role="alert">
            {error}
          </p>
        )}
        <button disabled={busy}>{busy ? "Un instant…" : "Télécharger"}</button>
      </form>
    </Modal>
  );
}
