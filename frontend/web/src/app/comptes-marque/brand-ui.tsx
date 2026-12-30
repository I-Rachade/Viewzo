import { CheckColor } from "@/lib/api";

// Small pieces shared by the Comptes marque pages of phase 8.

const CHECK: Record<CheckColor, { label: string; tone: string }> = {
  GREEN: { label: "Contrôle vert", tone: "paid" },
  ORANGE: { label: "À regarder", tone: "pending" },
  RED: { label: "À corriger", tone: "refused" },
};

export function CheckPill({ color }: { color: CheckColor | null }) {
  if (!color) return <span className="pill neutral">Pas encore contrôlée</span>;
  return <span className={`pill ${CHECK[color].tone}`}>{CHECK[color].label}</span>;
}

/** Health on 100: green from 70, orange from 40, red below. */
export function HealthPill({ score }: { score: number | null }) {
  if (score === null) return <span className="pill neutral">Pas encore notée</span>;
  const tone = score >= 70 ? "paid" : score >= 40 ? "pending" : "refused";
  return <span className={`pill ${tone}`}>Santé {score}/100</span>;
}

export const minutesAgo = (iso: string | null, now = Date.now()) => {
  if (!iso) return null;
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  return m < 1 ? "à l’instant" : m < 60 ? `il y a ${m} min` : `il y a ${Math.floor(m / 60)} h`;
};
