// Phase 8, step 80: the wallet's earnings by source. Campaigns and lives are
// told apart by the links the ledger already keeps (campaignId, liveId);
// brand accounts by the brandPostId of phase 4. Clips and referrals come with
// phase 9 and show once their ledger entries carry their own link.

export type EarningSource = "CAMPAIGN" | "LIVE" | "BRAND_ACCOUNT" | "CLIP" | "REFERRAL" | "OTHER";

export const SOURCE_LABELS: Record<EarningSource, string> = {
  CAMPAIGN: "Campagnes",
  LIVE: "Lives",
  BRAND_ACCOUNT: "Comptes marque",
  CLIP: "Clips",
  REFERRAL: "Parrainage",
  OTHER: "Autres",
};

export interface LedgerEntry {
  type: string;
  status: string;
  amount: number;
  campaignId?: string | null;
  liveId?: string | null;
  liveSessionId?: string | null;
  brandPostId?: string | null;
}

export function sourceOf(t: LedgerEntry): EarningSource {
  if (t.brandPostId) return "BRAND_ACCOUNT";
  if (t.liveId || t.liveSessionId) return "LIVE";
  if (t.campaignId) return "CAMPAIGN";
  return "OTHER";
}

/** Completed earnings (taken-back ones are negative entries and count too), by source. */
export function earningsBySource(entries: LedgerEntry[], shown: EarningSource[]) {
  const totals = new Map<EarningSource, number>(shown.map((s) => [s, 0]));
  for (const t of entries) {
    if (t.type !== "EARNING" || t.status !== "COMPLETED") continue;
    const s = sourceOf(t);
    totals.set(s, (totals.get(s) ?? 0) + t.amount);
  }
  return [...totals]
    .filter(([s, amount]) => shown.includes(s) || amount !== 0)
    .map(([source, amount]) => ({ source, label: SOURCE_LABELS[source], amount }));
}
