import { PaymentView, TransactionType, WalletTransaction } from "./api";
import { count, day } from "./format";

const OTHER_TITLES: Record<TransactionType, string> = {
  DEPOSIT: "Recharge",
  ESCROW: "Budget mis de côté",
  EARNING: "Gain",
  COMMISSION: "Commission",
  WITHDRAWAL: "Retrait vers ton Mobile Money",
  REFUND: "Remboursement",
};

/** What a line of the history is about: the campaign's name when there is one. */
export function lineTitle(t: WalletTransaction) {
  if (t.type === "EARNING") return t.campaign?.title ?? t.note ?? "Gain";
  if (t.type === "REFUND" && t.campaign) return `Remboursement · ${t.campaign.title}`;
  if (t.type === "ESCROW" && t.campaign) return t.campaign.title;
  return OTHER_TITLES[t.type];
}

/** "21 déc. · 14 200 vues · disponible le 1er janv." */
export function lineDetail(t: WalletTransaction) {
  return [
    day(t.createdAt),
    t.type === "EARNING" && t.views ? `${count(t.views)} vues` : null,
    t.amount < 0 && t.type === "EARNING" ? "gain repris" : null,
    t.frozen ? "bloqué, litige en cours" : null,
    t.type === "WITHDRAWAL" && t.status === "PENDING" ? "en cours" : null,
    t.status === "CANCELLED" ? "annulé, l’argent est revenu" : null,
    t.type === "EARNING" && !t.frozen && new Date(t.availableAt) > new Date()
      ? `disponible le ${day(t.availableAt)}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Where a withdrawal stands: asked, checked, sent. */
export function payoutSteps(p: PaymentView) {
  const at = p.status === "REQUESTED" ? 1 : p.status === "PROCESSING" ? 2 : 3;
  const state = (i: number) => (i < at ? "done" : i === at ? "now" : "next") as
    | "done"
    | "now"
    | "next";
  return [
    { label: "Demandé", hint: `le ${day(p.createdAt)}`, state: state(0) },
    { label: "Contrôlé par l’équipe", state: state(1) },
    {
      label: "Envoyé sur ton Mobile Money",
      hint: p.completedAt ? `le ${day(p.completedAt)}` : undefined,
      state: state(2),
    },
  ];
}

const cell = (v: string | number) => {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const text = typeof v === "number" ? String(v) : v.replace(/^[=+\-@]/, "'$&");
  return `"${text.replaceAll('"', '""')}"`;
};

/** Saves the lines as a file a spreadsheet opens. */
export function exportLines(lines: WalletTransaction[]) {
  const rows = [
    ["Date", "Opération", "Détail", "Montant (FCFA)", "Référence"],
    ...lines.map((t) => [
      t.createdAt.slice(0, 10),
      lineTitle(t),
      lineDetail(t),
      t.amount,
      t.payment?.reference ?? t.campaign?.code ?? "",
    ]),
  ];
  // The mark in front tells Excel that the text is UTF-8.
  const text = "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `viewzo-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
