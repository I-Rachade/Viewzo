import { dbDate, prismaFor } from "./db";
import type { Env } from "./env";
import { allAccountD1s } from "./shards";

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

// Identity checks that opened nothing (declined, abandoned, or never
// answered) keep the name, birth date and document only this long. The status
// and the dates stay: they count the tries (src/identity.ts). An approved check
// stays with the account, for the finance team's name check on withdrawals.
// The time is written in viewzo.app/confidentialite: change both together.
export const KEEP_UNVERIFIED_IDENTITY_DAYS = 90;

/**
 * Empties the identity checks that opened nothing, 90 days after their last
 * change. Off until IDENTITY_ERASE is "on": its first run also empties the
 * checks made before it, which cannot be undone. Plain SQL, because Prisma
 * would move updatedAt, and the tries of the last 30 days are counted on it.
 */
export async function eraseOldIdentityChecks(env: Env, now = new Date()) {
  if (env.IDENTITY_ERASE !== "on") return "off";
  const before = dbDate(new Date(now.getTime() - KEEP_UNVERIFIED_IDENTITY_DAYS * DAY));
  let erased = 0;
  for (const d1 of allAccountD1s(env)) {
    const res = await d1
      .prepare(
        `UPDATE "IdentityCheck" SET "fullName" = NULL, "dateOfBirth" = NULL, "documentType" = NULL, "documentCountry" = NULL,
           "documentNumberLast4" = NULL, "documentNumberHash" = NULL, "livenessScore" = NULL, "faceMatchScore" = NULL,
           "providerStatus" = NULL, "reason" = NULL, "sessionId" = NULL, "url" = NULL
         WHERE "status" IN ('DECLINED', 'ABANDONED', 'STARTED') AND "updatedAt" < ?
           AND ("fullName" IS NOT NULL OR "dateOfBirth" IS NOT NULL OR "documentType" IS NOT NULL OR "documentCountry" IS NOT NULL
             OR "documentNumberLast4" IS NOT NULL OR "documentNumberHash" IS NOT NULL OR "livenessScore" IS NOT NULL
             OR "faceMatchScore" IS NOT NULL OR "reason" IS NOT NULL OR "sessionId" IS NOT NULL OR "url" IS NOT NULL)`,
      )
      .bind(before)
      .run();
    erased += res.meta.changes;
  }
  return erased;
}
