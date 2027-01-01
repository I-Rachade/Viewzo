import { auditStatement, type AuditEntry } from "./audit";
import { sqlValue } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type {
  BrandAccountStatus,
  BrandContentStatus,
  BrandOrderStatus,
  BrandPostStatus,
  GuaranteeStatus,
  ProfileChangeStatus,
  WarmupStatus,
} from "./generated/prisma/client";

// Lifecycles of the Comptes Marque module (plan, part 6) and the only moves
// allowed between their states. Every change of state goes through move()
// below: a compare-and-set on the old state, and its journal row in the same
// D1 batch, so a state never changes without its reason being kept.

type Moves<S extends string> = Readonly<Record<S, readonly S[]>>;

/** Demandé → Attribué → En création → Profil à vérifier → Échauffement → Actif ⇄ En pause → Fragile → Remplacé. */
export const ACCOUNT_MOVES: Moves<BrandAccountStatus> = {
  REQUESTED: ["ASSIGNED", "CLOSED"],
  // The creator gives the place back before opening the account.
  ASSIGNED: ["CREATING", "REQUESTED", "CLOSED"],
  CREATING: ["PROFILE_REVIEW", "REQUESTED", "CLOSED"],
  // À corriger sends it back to the creator.
  PROFILE_REVIEW: ["WARMUP", "CREATING", "CLOSED"],
  WARMUP: ["ACTIVE", "PAUSED", "REPLACED", "CLOSED"],
  ACTIVE: ["PAUSED", "FRAGILE", "REPLACED", "CLOSED", "RETURNED"],
  // Back to WARMUP: a warm-up paused after missed days goes on where it stopped.
  PAUSED: ["ACTIVE", "WARMUP", "FRAGILE", "REPLACED", "CLOSED", "RETURNED"],
  FRAGILE: ["ACTIVE", "PAUSED", "REPLACED", "CLOSED", "RETURNED"],
  REPLACED: [],
  CLOSED: [],
  RETURNED: [],
};

/** Brouillon → À valider → En file → Libérée → Publiée → Vérifiée → Figée → Payée; Libérée → En retard → Réattribuée. */
export const POST_MOVES: Moves<BrandPostStatus> = {
  DRAFT: ["TO_VALIDATE", "CANCELLED"],
  TO_VALIDATE: ["QUEUED", "DRAFT", "REJECTED", "CANCELLED"],
  QUEUED: ["RELEASED", "CANCELLED"],
  RELEASED: ["PUBLISHED", "LATE", "CANCELLED"],
  // Published late: half pay. 72 h late: another account takes it over.
  LATE: ["PUBLISHED", "REASSIGNED", "CANCELLED"],
  PUBLISHED: ["VERIFIED", "REJECTED"],
  // Views read for 30 days, then the amount is fixed.
  VERIFIED: ["FROZEN", "REJECTED"],
  FROZEN: ["PAID"],
  PAID: [],
  REASSIGNED: [],
  // A contested refusal, reversed by a second member: back to verification.
  REJECTED: ["PUBLISHED"],
  CANCELLED: [],
};

export const ORDER_MOVES: Moves<BrandOrderStatus> = {
  DRAFT: ["PENDING_PAYMENT", "CANCELLED"],
  PENDING_PAYMENT: ["PENDING_REVIEW", "DRAFT", "CANCELLED"],
  // The team validates the sector, the content and the partner mention.
  PENDING_REVIEW: ["ACTIVE", "REJECTED", "CANCELLED"],
  ACTIVE: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

/** Nothing leaves without the brand's approval. */
export const CONTENT_MOVES: Moves<BrandContentStatus> = {
  DRAFT: ["TO_VALIDATE", "ARCHIVED"],
  TO_VALIDATE: ["APPROVED", "REJECTED", "DRAFT"],
  APPROVED: ["ARCHIVED"],
  REJECTED: ["DRAFT", "ARCHIVED"],
  ARCHIVED: [],
};

export const WARMUP_MOVES: Moves<WarmupStatus> = {
  STARTED: ["SUBMITTED", "REJECTED"],
  SUBMITTED: ["VALIDATED", "REJECTED"],
  VALIDATED: [],
  // A contested refusal, reversed by a second member.
  REJECTED: ["VALIDATED"],
};

export const PROFILE_CHANGE_MOVES: Moves<ProfileChangeStatus> = {
  REQUESTED: ["DONE", "REFUSED", "CANCELLED"],
  DONE: [],
  REFUSED: [],
  CANCELLED: [],
};

export const GUARANTEE_MOVES: Moves<GuaranteeStatus> = {
  REQUESTED: ["ACCEPTED", "REFUSED"],
  ACCEPTED: [],
  REFUSED: [],
};

/** Each lifecycle, the table it lives in and how people read its states. */
export const MACHINES = {
  BrandAccount: {
    moves: ACCOUNT_MOVES,
    labels: {
      REQUESTED: "Demandé",
      ASSIGNED: "Attribué",
      CREATING: "En création",
      PROFILE_REVIEW: "Profil à vérifier",
      WARMUP: "Échauffement",
      ACTIVE: "Actif",
      PAUSED: "En pause",
      FRAGILE: "Fragile",
      REPLACED: "Remplacé",
      CLOSED: "Clôturé",
      RETURNED: "Rendu à la marque",
    },
  },
  BrandPost: {
    moves: POST_MOVES,
    labels: {
      DRAFT: "Brouillon",
      TO_VALIDATE: "À valider",
      QUEUED: "En file",
      RELEASED: "Libérée",
      LATE: "En retard",
      PUBLISHED: "Publiée",
      VERIFIED: "Vérifiée",
      FROZEN: "Figée",
      PAID: "Payée",
      REASSIGNED: "Réattribuée",
      REJECTED: "Rejetée",
      CANCELLED: "Annulée",
    },
  },
  BrandAccountOrder: {
    moves: ORDER_MOVES,
    labels: {
      DRAFT: "Brouillon",
      PENDING_PAYMENT: "En attente de paiement",
      PENDING_REVIEW: "En vérification",
      ACTIVE: "En cours",
      COMPLETED: "Terminée",
      REJECTED: "Refusée",
      CANCELLED: "Annulée",
    },
  },
  BrandContent: {
    moves: CONTENT_MOVES,
    labels: { DRAFT: "Brouillon", TO_VALIDATE: "À valider", APPROVED: "Validé", REJECTED: "Refusé", ARCHIVED: "Archivé" },
  },
  WarmupSession: {
    moves: WARMUP_MOVES,
    labels: { STARTED: "En cours", SUBMITTED: "Preuve envoyée", VALIDATED: "Validée", REJECTED: "Refusée" },
  },
  ProfileChange: {
    moves: PROFILE_CHANGE_MOVES,
    labels: { REQUESTED: "Demandé", DONE: "Fait", REFUSED: "Refusé", CANCELLED: "Annulé" },
  },
  Guarantee: {
    moves: GUARANTEE_MOVES,
    labels: { REQUESTED: "Demandée", ACCEPTED: "Accordée", REFUSED: "Refusée" },
  },
} as const;

export type Machine = keyof typeof MACHINES;
export type StateOf<M extends Machine> = keyof (typeof MACHINES)[M]["moves"] & string;

/** States nothing leaves any more. */
export function isFinal<M extends Machine>(machine: M, state: StateOf<M>) {
  return ((MACHINES[machine].moves as Moves<string>)[state]?.length ?? 0) === 0;
}

export function canMove<M extends Machine>(machine: M, from: StateOf<M>, to: StateOf<M>) {
  return (MACHINES[machine].moves as Moves<string>)[from]?.includes(to) ?? false;
}

export function label<M extends Machine>(machine: M, state: StateOf<M>): string {
  return (MACHINES[machine].labels as Record<string, string>)[state] ?? state;
}

/** 409 with words people read, e.g. « Impossible de passer de Payée à Annulée ». */
export function assertMove<M extends Machine>(machine: M, from: StateOf<M>, to: StateOf<M>) {
  if (!canMove(machine, from, to)) {
    fail(409, `Impossible de passer de « ${label(machine, from)} » à « ${label(machine, to)} »`, {
      code: "BAD_TRANSITION",
    });
  }
}

const COLUMN = /^[A-Za-z][A-Za-z0-9]*$/;

export interface Move<M extends Machine> {
  machine: M;
  id: string;
  from: StateOf<M>;
  to: StateOf<M>;
  // Who decided: a team member, a person, or null for the system (jobs).
  actor: AuditEntry["actor"];
  // Why: kept in the journal and shown to whom it concerns. Required for
  // every decision of the team.
  reason?: string | null;
  // Other columns to set in the same update (statusReason, dates…).
  set?: Record<string, unknown>;
  // Journal action; default "<machine>.<to>" in lower case, e.g. "brandpost.late".
  action?: string;
  // Other columns that must still hold their value (the price a brand pays,
  // the contract it accepted): the move fails otherwise, as on a wrong status.
  unchanged?: Record<string, unknown>;
  // In a batch, moves only if the statement just before changed a row.
  afterChange?: boolean;
  // Moves only if this SQL condition holds too (an EXISTS on another row of the batch).
  guard?: { sql: string; params: unknown[] };
  // Columns written but left out of the journal (an IP address).
  private?: string[];
}

/**
 * The statements of one move, to put in a D1 batch with whatever else must
 * happen with it (money, other rows). The update only applies if the row is
 * still in `from`; the journal row is written only if it did.
 */
export function moveStatements<M extends Machine>(env: Pick<Env, "DB">, m: Move<M>, now = new Date()) {
  assertMove(m.machine, m.from, m.to);
  const isStaff = !!m.actor && "role" in m.actor;
  if (isStaff && !m.reason?.trim()) fail(400, "Écris la raison de ta décision", { code: "REASON_REQUIRED" });
  if (m.set && "status" in m.set) throw new Error("set.status: give the state in `to`");
  const set: Record<string, unknown> = { ...m.set, status: m.to, updatedAt: now };
  // Only tables with these columns.
  if (m.machine === "WarmupSession" || m.machine === "ProfileChange" || m.machine === "Guarantee") delete set.updatedAt;
  const cols = Object.keys(set);
  for (const c of cols) if (!COLUMN.test(c)) throw new Error(`bad column ${c}`);
  const kept = Object.keys(m.unchanged ?? {});
  for (const c of kept) if (!COLUMN.test(c)) throw new Error(`bad column ${c}`);
  const where = [
    `"id" = ?`,
    `"status" = ?`,
    // IS: a column that must stay null.
    ...kept.map((c) => `"${c}" IS ?`),
    ...(m.afterChange ? ["changes() = 1"] : []),
    ...(m.guard ? [`(${m.guard.sql})`] : []),
  ];
  const update = env.DB.prepare(
    `UPDATE "${m.machine}" SET ${cols.map((c) => `"${c}" = ?`).join(", ")} WHERE ${where.join(" AND ")}`,
  ).bind(...cols.map((c) => sqlValue(set[c]) ?? null), m.id, m.from, ...kept.map((c) => sqlValue(m.unchanged![c]) ?? null), ...((m.guard?.params ?? []) as never[]));
  const shown = Object.fromEntries(Object.entries(m.set ?? {}).filter(([c]) => !m.private?.includes(c)));
  const journal = auditStatement(
    env,
    {
      actor: m.actor,
      action: m.action ?? `${m.machine.toLowerCase()}.${m.to.toLowerCase()}`,
      entity: m.machine,
      entityId: m.id,
      before: { status: m.from },
      after: { ...shown, status: m.to },
      reason: m.reason?.trim() || null,
    },
    { onlyIfChanged: true },
    now,
  );
  return [update, journal];
}

/**
 * Moves one row and keeps its reason. Returns false when the row was no
 * longer in `from` (someone else moved it first): nothing changed then.
 */
export async function move<M extends Machine>(env: Pick<Env, "DB">, m: Move<M>, now = new Date()) {
  const [result] = await env.DB.batch(moveStatements(env, m, now));
  return result.meta.changes === 1;
}
