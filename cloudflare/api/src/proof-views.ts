import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { capturePlan } from "./captures";
import type { Env } from "./env";
import type { Dispute, PostProof, SocialNetwork } from "./generated/prisma/client";

// What the creator's app shows about a post's proofs, and a dispute, as
// backend/src/posts (proofs.service.ts, proof-storage.ts, disputes.service.ts).

const LINK_TTL_MS = 6 * 3600 * 1000;

const proofSign = (env: Env, proofId: string, exp: number) =>
  createHmac("sha256", env.JWT_SECRET).update(`proof:${proofId}:${exp}`).digest("base64url");

/** Link for <img> tags and the app; expires on a 6-hour grid so it caches. */
export function proofSignedUrl(env: Env, proofId: string, now = Date.now()) {
  const exp = Math.ceil((now + LINK_TTL_MS) / LINK_TTL_MS) * LINK_TTL_MS;
  return `${env.API_PUBLIC_URL ?? "http://localhost:3001"}/files/proofs/${proofId}?exp=${exp}&sig=${proofSign(env, proofId, exp)}`;
}

export function proofSignatureMatches(env: Env, proofId: string, exp: number, sig: string) {
  const expected = Buffer.from(proofSign(env, proofId, exp));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const HOUR = 3600 * 1000;

// When a WhatsApp Statut needs a screenshot, counted from the first one.
// A statut disappears after 24 h, so the last one comes just before.
export const STATUS_PROOF_STEPS = [
  { label: "Au départ", at: 0, from: -Infinity, to: 11 },
  { label: 'Après 12 h', at: 12, from: 11, to: 20 },
  { label: 'Avant 24 h', at: 23, from: 20, to: 25 },
] as const;

/** Where the creator is in the screenshot schedule of a statut. */
export function proofPlan(
  screenshots: { uploadedAt: Date }[],
  now = new Date(),
) {
  const times = screenshots
    .map((p) => p.uploadedAt.getTime())
    .sort((a, b) => a - b);
  const t0 = times[0];
  if (t0 === undefined) {
    return {
      steps: STATUS_PROOF_STEPS.map((s) => ({
        label: s.label,
        dueAt: null,
        doneAt: null,
      })),
      nextDueAt: now,
    };
  }
  const steps = STATUS_PROOF_STEPS.map((step) => {
    const done = times.find((t) => {
      const h = (t - t0) / HOUR;
      return h >= step.from && h < step.to;
    });
    return {
      label: step.label,
      dueAt: new Date(t0 + step.at * HOUR),
      doneAt: done === undefined ? null : new Date(done),
      closesAt: t0 + step.to * HOUR,
    };
  });
  // The next step still open: not done and its window not closed yet.
  const next = steps.find((s) => !s.doneAt && now.getTime() < s.closesAt);
  return {
    steps: steps.map((s) => ({
      label: s.label,
      dueAt: s.dueAt,
      doneAt: s.doneAt,
    })),
    nextDueAt: next?.dueAt ?? null,
  };
}

export const MAX_PROOFS_PER_POST = 20;

export function proofView(env: Env, p: PostProof) {
  return {
    id: p.id,
    kind: p.kind,
    url: p.url,
    fileUrl: p.fileKey ? proofSignedUrl(env, p.id) : null,
    // The image was there and is erased now (src/retention.ts).
    fileErasedAt: p.fileErasedAt,
    capturedAt: p.capturedAt,
    declaredViews: p.declaredViews,
    uploadedAt: p.uploadedAt,
  };
}

/** Proofs and progress as the creator's app shows them. */
export function creatorProofView(
  env: Env,
  network: SocialNetwork,
  proofs: PostProof[],
  snapshots: { views: number; takenAt: Date }[],
  submittedAt: Date | null = null,
) {
  const screenshots = proofs.filter((p) => p.kind === "SCREENSHOT");
  const latest = [...snapshots].sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime())[0];
  return {
    proofs: proofs.map((p) => proofView(env, p)),
    declaredViews: latest?.views ?? null,
    proofPlan: network === "WHATSAPP_STATUS" ? proofPlan(screenshots) : null,
    // Dated screenshots (H+1 to J+30) for every other network.
    capturePlan: network === "WHATSAPP_STATUS" ? null : capturePlan(submittedAt, screenshots),
  };
}

/** A dispute as the creator or the advertiser sees it. */
export function disputeView(d: Dispute | undefined) {
  if (!d) return null;
  return {
    id: d.id,
    side: d.side,
    reason: d.reason,
    status: d.status,
    outcome: d.outcome,
    decisionReason: d.decisionReason,
    createdAt: d.createdAt,
    decidedAt: d.decidedAt,
  };
}
