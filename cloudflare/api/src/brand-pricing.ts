import type { BrandSettings } from "./brand-settings";

// Price of a brand account order (Comptes Marque, phase 5). Pure functions:
// the server always recomputes the amount from the country's settings and
// never takes a price from the browser. Prices are before tax (phase 1,
// step 9): the country's VAT is added on top and paid with the order, but
// only the amount before tax goes into escrow.

export type OrderPlan = "TRIAL" | "GROWTH" | "SME_PACK";
export type OrderPayMode = "PER_POST" | "PER_VIEWS" | "MONTHLY" | "SHARED_POOL";

/** Plans a brand orders online; Multi-pays and Service complet are on quote. */
export const ONLINE_PLANS: OrderPlan[] = ["TRIAL", "GROWTH", "SME_PACK"];

/** Payment modes each plan offers (Content Rewards' choices). */
export const PLAN_MODES: Record<OrderPlan, OrderPayMode[]> = {
  TRIAL: ["PER_POST", "PER_VIEWS", "SHARED_POOL"],
  GROWTH: ["MONTHLY"],
  SME_PACK: ["MONTHLY"],
};

// Pack PME, validated by the user on 30/12/2026; to move into the country
// settings with the phase 4 keys smeMonthly, smeMaxAccounts and maxMonths.
const SME_MONTHLY = 75_000;
const SME_MAX_ACCOUNTS = 2;
const MAX_MONTHS = 12;

export type PricingSettings = Pick<
  BrandSettings,
  "trialMinMonthly" | "trialCreationFee" | "trialMaxAccounts" | "growthMonthly" | "growthMaxAccounts"
> &
  Partial<{ vatPct: number }> &
  Partial<{ smeMonthly: number; smeMaxAccounts: number; maxMonths: number }>;

export const smeMonthly = (s: PricingSettings) => s.smeMonthly ?? SME_MONTHLY;
export const maxMonths = (s: PricingSettings) => s.maxMonths ?? MAX_MONTHS;

export function maxAccounts(plan: OrderPlan, s: PricingSettings) {
  return { TRIAL: s.trialMaxAccounts, GROWTH: s.growthMaxAccounts, SME_PACK: s.smeMaxAccounts ?? SME_MAX_ACCOUNTS }[plan];
}

export interface QuoteInput {
  plan: OrderPlan;
  payMode: OrderPayMode;
  quantity: number;
  months: number;
  /** Essai only: budget per month for posts and views, at least the minimum. */
  monthlyBudget?: number | null;
  /** Pack PME only: sales aimed at each month. */
  salesGoal?: number | null;
}

export interface QuoteLine {
  label: string;
  amount: number;
}

export interface Quote {
  lines: QuoteLine[];
  /** Before tax: what goes into escrow when the brand pays. */
  total: number;
  vatPct: number;
  /** The VAT on the total, rounded to the franc. */
  vat: number;
  /** What the brand pays: the total and its VAT. */
  toPay: number;
}

/** VAT on an amount before tax, rounded to the nearest franc. */
export const vatOn = (amount: number, pct: number) => Math.round((amount * pct) / 100);

export class QuoteError extends Error {}

const fcfa = (n: number) => `${n.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} FCFA`;
const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);

export function quote(input: QuoteInput, s: PricingSettings): Quote {
  const { plan, payMode, quantity, months } = input;
  if (!ONLINE_PLANS.includes(plan)) throw new QuoteError("Cette formule se fait sur devis : écris à l’équipe Viewzo");
  if (!PLAN_MODES[plan].includes(payMode)) throw new QuoteError("Ce mode de paiement n’existe pas pour cette formule");
  const most = maxAccounts(plan, s);
  if (!whole(quantity) || quantity < 1 || quantity > most) throw new QuoteError(`Entre 1 et ${most} comptes pour cette formule`);
  const longest = maxMonths(s);
  if (!whole(months) || months < 1 || months > longest) throw new QuoteError(`Entre 1 et ${longest} mois`);

  const lines: QuoteLine[] = [];
  if (plan === "TRIAL") {
    const budget = input.monthlyBudget ?? s.trialMinMonthly;
    if (!whole(budget) || budget < s.trialMinMonthly) {
      throw new QuoteError(`Budget minimum : ${fcfa(s.trialMinMonthly)} par mois`);
    }
    // Off unless the team sets a fee for the country.
    if (s.trialCreationFee > 0) {
      lines.push({
        label: `Création et échauffement, ${quantity} × ${fcfa(s.trialCreationFee)}`,
        amount: quantity * s.trialCreationFee,
      });
    }
    lines.push({ label: `Publications et vues, ${months} × ${fcfa(budget)}`, amount: months * budget });
  } else if (plan === "GROWTH") {
    lines.push({ label: `Formule Croissance, ${months} × ${fcfa(s.growthMonthly)}`, amount: months * s.growthMonthly });
  } else {
    if (!whole(input.salesGoal) || input.salesGoal < 1) throw new QuoteError("Indique ton objectif de ventes par mois");
    lines.push({ label: `Pack PME, ${months} × ${fcfa(smeMonthly(s))}`, amount: months * smeMonthly(s) });
  }
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  const vatPct = s.vatPct ?? 0;
  const vat = vatOn(total, vatPct);
  return { lines, total, vatPct, vat, toPay: total + vat };
}

/** Accounts given to a creator, and those still to fill. */
export function places(ordered: number, assigned: number) {
  const taken = Math.min(Math.max(assigned, 0), ordered);
  return { ordered, assigned: taken, remaining: ordered - taken };
}

/** Invoice numbers: VZF-2026-000042, one sequence per year. */
export const invoiceNumber = (year: number, seq: number) => `VZF-${year}-${String(seq).padStart(6, "0")}`;
