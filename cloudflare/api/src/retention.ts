import { prismaFor } from "./db";
import type { Env } from "./env";

// Screenshots show the creator's phone: names, messages, contacts. They are
// kept while they can still prove something, then erased; the figures read
// from them, the dates and the SHA-256 (the same image sent twice) stay.
// The time is written in viewzo.app/confidentialite: change both together.
export const KEEP_CAPTURES_DAYS = 90;
const DAY = 24 * 3600 * 1000;
const PER_RUN = 200;

/**
 * Erases the screenshots sent, and whose campaign ended (or brand post was
 * paid or refused), more than 90 days ago. Never while the team still has to look at the post or decide a dispute.
 */
export async function eraseOldCaptures(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const before = new Date(now.getTime() - KEEP_CAPTURES_DAYS * DAY);
  const old = await db.postProof.findMany({
    where: {
      fileKey: { not: null },
      uploadedAt: { lt: before },
      OR: [
        {
          assignment: {
            task: { campaign: { endsAt: { lt: before } } },
            NOT: { status: "SUBMITTED", reviewStatus: "TO_REVIEW" },
            disputes: { none: { status: "OPEN" } },
          },
        },
        // Comptes marque: a post paid or refused more than 90 days ago.
        { brandPost: { status: { in: ["PAID", "REJECTED"] }, updatedAt: { lt: before } } },
      ],
    },
    select: { id: true, fileKey: true },
    orderBy: { uploadedAt: "asc" },
    take: PER_RUN,
  });
  if (!old.length) return 0;
  // The file first: a run that stops here finds the same rows again.
  await env.FILES.delete(old.map((p) => p.fileKey!));
  for (let i = 0; i < old.length; i += 50) {
    await db.postProof.updateMany({
      where: { id: { in: old.slice(i, i + 50).map((p) => p.id) } },
      data: { fileKey: null, fileErasedAt: now },
    });
  }
  return old.length;
}
