import { PaymentView, TransactionType, WalletTransaction } from "./api";
import { downloadCsv } from "./csv";
import { count, day } from "./format";

const OTHER_TITLES: Record<TransactionType, string> = {
  DEPOSIT: "Recharge Mobile Money",
  ESCROW: "Budget mis de côté",
  EARNING: "Gain",
  COMMISSION: "Commission",
  WITHDRAWAL: "Retrait vers ton Mobile Money",
  REFUND: "Remboursement",
};

/** « Soldes de janvier » out of the note of a live's escrow. */
const liveTitle = (t: WalletTransaction) => t.note?.match(/« (.+) »/)?.[1];

/** What a line of the history is about: the campaign's name when there is one. */
export function lineTitle(t: WalletTransaction) {
  if (t.type === "EARNING") return t.campaign?.title ?? t.note ?? "Gain";
  if (t.type === "REFUND" && t.campaign) return `Remboursement · ${t.campaign.title}`;
  if (t.type === "ESCROW") return t.campaign?.title ?? liveTitle(t) ?? OTHER_TITLES.ESCROW;
  return OTHER_TITLES[t.type];
}

/** "21 déc. · 14 200 vues · disponible le 1er janv." */
export function lineDetail(t: WalletTransaction) {
  return [
    t.type === "ESCROW"
      ? t.note?.startsWith("Budget ajouté")
        ? "Budget ajouté"
        : t.campaign
          ? "Campagne"
          : "Live"
      : null,
    t.type === "DEPOSIT" && t.campaign ? `pour ${t.campaign.title}` : null,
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

/** The receipt of a line, for those that have one. */
export function receiptLink(t: WalletTransaction) {
  if (t.status !== "COMPLETED") return null;
  if (t.payment) {
    return t.payment.status === "SUCCEEDED"
      ? `/portefeuille/recu?ref=${t.payment.reference}`
      : null;
  }
  return t.type === "ESCROW" || t.type === "REFUND"
    ? `/portefeuille/recu?ligne=${t.id}`
    : null;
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

/** Saves the lines as a file a spreadsheet opens. */
export function exportLines(lines: WalletTransaction[]) {
  downloadCsv(`viewzo-${new Date().toISOString().slice(0, 10)}`, [
    ["Date", "Opération", "Détail", "Montant (FCFA)", "Référence"],
    ...lines.map((t) => [
      t.createdAt.slice(0, 10),
      lineTitle(t),
      lineDetail(t),
      t.amount,
      t.payment?.reference ?? t.campaign?.code ?? "",
    ]),
  ]);
}

// Operator codes of the payment provider, as people call them.
const OPERATOR_LABELS: Record<string, string> = {
  MTN: "MTN MoMo",
  ORANGE: "Orange Money",
  ORANGEMONEY: "Orange Money",
  MOOV: "Moov Money",
  WAVE: "Wave",
  AIRTEL: "Airtel Money",
  AIRTELTIGO: "AirtelTigo Money",
  VODAFONE: "Telecel Cash",
  MPS: "M-Pesa",
};

/** "ORANGEMONEY" → "Orange Money"; unknown codes as they are. */
export const operatorLabel = (code: string | null | undefined) =>
  code ? (OPERATOR_LABELS[code] ?? code) : "Mobile Money";
