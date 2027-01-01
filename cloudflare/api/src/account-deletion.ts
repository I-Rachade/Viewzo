import { auditStatement } from "./audit";
import { dbDate, prismaFor, type Db } from "./db";
import { releaseAllStatement } from "./directory";
import type { Env } from "./env";
import { fail } from "./errors";
import { identityProvider } from "./identity";
import { sendMail } from "./mail";
import { accountD1, accountDb, feedD1, shardsOn } from "./shards";
import { balance, currentMinWithdrawal } from "./wallet";
import { fcfa } from "./french";

// "Supprimer mon compte". The User row stays, emptied of everything that
// names the person, because the wallet history, the campaigns other people
// worked on and the journal point to it; the rest is deleted. What is kept
// and why is written for the public in viewzo.app/confidentialite: change
// both together.

const DAY = 24 * 3600 * 1000;
// A checkout page left open; the providers close theirs well before.
const PAYIN_OPEN_MS = DAY;
const DELETED = "Compte supprimé";
const DATE = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" });
const count = (n: number, one: string, many: string) => (n === 1 ? one : many.replace("%", String(n)));

export interface DeletionState {
  // What the person has to finish first, in their words.
  blockers: { message: string; link: string | null }[];
  // Money below the minimum withdrawal, given up with the account.
  forfeited: number;
}

/** What stands between an account and its deletion. */
export async function deletionState(env: Env, db: Db, userId: string, now = new Date()): Promise<DeletionState> {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  const [
    available,
    held,
    frozen,
    withdrawals,
    payins,
    campaigns,
    posts,
    disputes,
    lives,
    liveSessions,
    deliveries,
    brandOrders,
  ] = await Promise.all([
    balance(db, userId, now),
    db.transaction.aggregate({
      where: { userId, status: "COMPLETED", frozen: false, availableAt: { gt: now }, amount: { gt: 0 } },
      _sum: { amount: true },
      _max: { availableAt: true },
    }),
    db.transaction.count({ where: { userId, status: "COMPLETED", frozen: true, amount: { gt: 0 } } }),
    db.payment.count({ where: { userId, kind: "PAYOUT", status: { in: ["REQUESTED", "PROCESSING"] } } }),
    db.payment.count({
      where: { userId, kind: "PAYIN", status: "PROCESSING", createdAt: { gt: new Date(now.getTime() - PAYIN_OPEN_MS) } },
    }),
    db.campaign.count({ where: { advertiserId: userId, status: { in: ["PENDING_REVIEW", "ACTIVE", "PAUSED"] } } }),
    // Sent and still able to earn, or waiting for the team.
    db.taskAssignment.count({
      where: {
        creatorId: userId,
        status: "SUBMITTED",
        OR: [{ reviewStatus: "TO_REVIEW" }, { task: { campaign: { status: { in: ["ACTIVE", "PAUSED"] } } } }],
        reviewStatus: { not: "REJECTED" },
      },
    }),
    db.dispute.count({
      where: {
        status: "OPEN",
        assignment: { OR: [{ creatorId: userId }, { task: { campaign: { advertiserId: userId } } }] },
      },
    }),
    db.liveSale.count({ where: { sellerId: userId, status: { in: ["PENDING_REVIEW", "ACTIVE"] } } }),
    db.liveSession.count({
      where: {
        creatorId: userId,
        OR: [{ status: { in: ["INVITED", "ACCEPTED", "RUNNING"] } }, { payout: "TO_REVIEW" }],
      },
    }),
    db.marketDelivery.count({
      where: {
        inquiry: { shop: { ownerId: userId } },
        OR: [{ status: { in: ["PENDING", "ACCEPTED", "PICKED_UP"] } }, { status: "DELIVERED", creditedAt: null }],
      },
    }),
    // Paid and not over: creators are working on it, the money is held.
    db.brandAccountOrder.count({ where: { advertiserId: userId, status: { in: ["PENDING_REVIEW", "ACTIVE"] } } }),
  ]);

  const minimum = await currentMinWithdrawal(env);
  const blockers: DeletionState["blockers"] = [];
  const add = (when: unknown, message: string, link: string | null = null) => {
    if (when) blockers.push({ message, link });
  };
  add(user.role === "STAFF", "Tu fais partie de l’équipe : un super admin doit d’abord te retirer de l’équipe");
  add(available >= minimum, `Retire d’abord ton argent : ${fcfa(available)} disponibles`, "/wallet");
  add(
    held._sum.amount,
    `${fcfa(held._sum.amount ?? 0)} de gains arrivent encore, le ${DATE.format(held._max.availableAt ?? now)} au plus tard`,
    "/wallet",
  );
  add(withdrawals, "Un retrait est en cours : attends qu’il soit payé", "/wallet");
  add(payins, "Un paiement est en cours : attends sa confirmation", "/wallet");
  add(
    campaigns,
    count(campaigns, "Une de tes campagnes n’est pas terminée", "% de tes campagnes ne sont pas terminées"),
    "/campaigns",
  );
  add(
    posts,
    count(
      posts,
      "Une de tes publications est encore vérifiée ou peut encore gagner",
      "% de tes publications sont encore vérifiées ou peuvent encore gagner",
    ),
    "/resultats",
  );
  add(disputes || frozen, "Un litige est ouvert : attends la décision de l’équipe");
  add(lives, "Une de tes ventes en live n’est pas terminée", "/live");
  add(liveSessions, "Un live que tu as accepté n’est pas terminé");
  add(deliveries, "Une livraison de ta boutique n’est pas terminée", "/boutique");
  add(brandOrders, "Une de tes commandes de comptes marque n’est pas terminée", "/comptes-marque/commandes");
  return { blockers, forfeited: Math.max(0, available < minimum ? available : 0) };
}

/** Deletes the account for good. The caller has checked the password. */
export async function deleteAccount(env: Env, userId: string, now = new Date()) {
  const db = prismaFor(env);
  const { blockers, forfeited } = await deletionState(env, db, userId, now);
  if (blockers.length) fail(409, blockers[0].message, { code: "DELETION_BLOCKED", blockers });
  const user = await accountDb(env, userId).user.findUniqueOrThrow({ where: { id: userId } });
  const at = dbDate(now);
  // What the identity provider still keeps (photos): erased there after the answer.
  const identityRefs = (
    await accountDb(env, userId).identityCheck.findMany({ where: { userId, sessionId: { not: null } }, select: { sessionId: true } })
  ).flatMap((c) => c.sessionId!.split(" ").filter(Boolean));

  // Somebody the team shut out must not come back with a new account: the
  // refused accounts' names and a fingerprint of the ID stay, nothing readable.
  const excluded =
    (await db.socialAccount.count({ where: { userId, status: "SUSPENDED" } })) > 0 ||
    (await db.liveCreatorStanding.count({ where: { userId, bannedAt: { not: null } } })) > 0;

  // Multipart uploads are not files yet: R2 ends them, or drops them after 7 days.
  for (const u of await db.campaignUpload.findMany({ where: { ownerId: userId }, select: { key: true, uploadId: true } })) {
    await env.FILES.resumeMultipartUpload(u.key, u.uploadId)
      .abort()
      .catch(() => undefined);
  }

  const run = (sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params);
  const mine = `SELECT "id" FROM "TaskAssignment" WHERE "creatorId" = ?`;
  const myShop = `SELECT "id" FROM "Shop" WHERE "ownerId" = ?`;
  const myLives = `SELECT "id" FROM "LiveSale" WHERE "sellerId" = ?`;
  const delivered = `SELECT "inquiryId" FROM "MarketDelivery"`;
  const statements = [
    // Files first in the list to erase, while their rows still exist.
    run(
      `INSERT OR IGNORE INTO "FileToErase" ("key","createdAt")
         SELECT "key", ? FROM "CampaignFile" WHERE "ownerId" = ?
         UNION SELECT "key", ? FROM "ShopImage" WHERE "ownerId" = ?
         UNION SELECT "fileKey", ? FROM "PostProof" WHERE "fileKey" IS NOT NULL AND "assignmentId" IN (${mine})`,
      at,
      userId,
      at,
      userId,
      at,
      userId,
    ),
    ...["CampaignFile", "CampaignUpload", "ShopImage"].map((t) => run(`DELETE FROM "${t}" WHERE "ownerId" = ?`, userId)),

    // As a creator: results stay for the advertisers who paid, without the
    // links, the screenshots and the devices.
    run(`DELETE FROM "PostProof" WHERE "assignmentId" IN (${mine})`, userId),
    run(`DELETE FROM "TaskAssignment" WHERE "creatorId" = ? AND "status" = 'ACCEPTED'`, userId),
    run(`UPDATE "TaskAssignment" SET "postUrl" = NULL WHERE "creatorId" = ?`, userId),
    run(`UPDATE "Dispute" SET "reason" = ? WHERE "openedById" = ?`, DELETED, userId),
    run(`UPDATE "LiveSession" SET "tiktokUsername" = 'compte-supprime' WHERE "creatorId" = ?`, userId),
    run(`UPDATE "LiveSession" SET "tiktokUsername" = 'compte-supprime' WHERE "creatorId" IS NULL AND "liveId" IN (${myLives})`, userId),

    // As an advertiser: campaigns never paid go; the others keep their figures.
    run(`DELETE FROM "Campaign" WHERE "advertiserId" = ? AND "fundedAt" IS NULL`, userId),
    run(
      `UPDATE "Campaign" SET "assetUrls" = '[]', "examples" = '[]', "productPickup" = NULL, "productDetails" = NULL,
         "updatedAt" = ? WHERE "advertiserId" = ?`,
      at,
      userId,
    ),

    // Comptes marque: orders never paid go; the others keep their figures and
    // invoices, without the WhatsApp number and the address they were accepted from.
    run(`DELETE FROM "BrandAccountOrder" WHERE "advertiserId" = ? AND "fundedAt" IS NULL`, userId),
    run(
      `UPDATE "BrandAccountOrder" SET "whatsapp" = NULL, "contractIp" = NULL, "updatedAt" = ? WHERE "advertiserId" = ?`,
      at,
      userId,
    ),

    // As a seller. A shop with Zedeka deliveries keeps its orders' money
    // (cash Zedeka owes Viewzo), under no name.
    // The comments and buyers of their lives: in the feed base when there are
    // several (below), here otherwise.
    ...(shardsOn(env)
      ? []
      : [
          run(`DELETE FROM "LiveComment" WHERE "liveId" IN (${myLives})`, userId),
          run(`DELETE FROM "LiveLead" WHERE "liveId" IN (${myLives})`, userId),
        ]),
    run(`DELETE FROM "LiveSale" WHERE "sellerId" = ? AND "fundedAt" IS NULL AND "serviceFee" IS NULL`, userId),
    run(`UPDATE "LiveSale" SET "whatsapp" = NULL, "public" = 0, "updatedAt" = ? WHERE "sellerId" = ?`, at, userId),
    run(`DELETE FROM "MarketInquiry" WHERE "shopId" IN (${myShop}) AND "id" NOT IN (${delivered})`, userId),
    run(
      `UPDATE "MarketInquiry" SET "buyerId" = NULL, "buyerName" = NULL, "buyerPhone" = NULL, "deliveryAddress" = NULL,
         "deliveryLatitude" = NULL, "deliveryLongitude" = NULL WHERE "buyerId" = ?1 OR "shopId" IN (SELECT "id" FROM "Shop" WHERE "ownerId" = ?1)`,
      userId,
    ),
    run(`DELETE FROM "LiveProduct" WHERE "sellerId" = ?`, userId),
    run(`DELETE FROM "Shop" WHERE "ownerId" = ? AND "id" NOT IN (SELECT "shopId" FROM "MarketInquiry")`, userId),
    run(
      `UPDATE "Shop" SET "slug" = 'supprimee-' || "id", "name" = 'Boutique supprimée', "tagline" = NULL, "description" = NULL,
         "logoId" = NULL, "coverId" = NULL, "city" = NULL, "address" = NULL, "whatsapp" = '', "tiktok" = NULL, "zedeka" = 0,
         "pickupAddress" = NULL, "pickupLatitude" = NULL, "pickupLongitude" = NULL, "suspendedAt" = ?, "suspendReason" = ?,
         "updatedAt" = ? WHERE "ownerId" = ?`,
      at,
      DELETED,
      at,
      userId,
    ),
    run(`UPDATE "MarketReport" SET "reporterId" = NULL WHERE "reporterId" = ?`, userId),

    run(`DELETE FROM "SocialAccount" WHERE "userId" = ? AND "status" <> 'SUSPENDED'`, userId),
    ...["CreatorSkills", "LiveAvailability"].map((t) => run(`DELETE FROM "${t}" WHERE "userId" = ?`, userId)),
    run(`DELETE FROM "LiveCreatorStanding" WHERE "userId" = ? AND "bannedAt" IS NULL`, userId),
    // Its e-mail and phone become free for a new account (src/directory.ts).
    releaseAllStatement(env, userId),
  ];

  // The person, in the base of the account (src/shards.ts).
  const inAccount = (d1: D1Database) => {
    const own = (sql: string, ...params: unknown[]) => d1.prepare(sql).bind(...params);
    return [
      excluded
        ? own(
            `UPDATE "IdentityCheck" SET "fullName" = NULL, "dateOfBirth" = NULL, "documentType" = NULL, "documentNumberLast4" = NULL,
               "sessionId" = NULL, "url" = NULL, "reason" = NULL, "updatedAt" = ? WHERE "userId" = ?`,
            at,
            userId,
          )
        : own(`DELETE FROM "IdentityCheck" WHERE "userId" = ?`, userId),
      ...["SocialConnection", "Notification", "StaffNote", "LiveReminder", "Session", "UserProfile"].map((t) =>
        own(`DELETE FROM "${t}" WHERE "userId" = ?`, userId),
      ),
      own(`UPDATE "TermsAcceptance" SET "ip" = NULL, "userAgent" = NULL WHERE "userId" = ?`, userId),
      own(
        `UPDATE "User" SET "firstName" = NULL, "phone" = NULL, "email" = NULL, "phoneVerifiedAt" = NULL, "emailVerifiedAt" = NULL,
           "passwordHash" = NULL, "tokenVersion" = "tokenVersion" + 1, "failedLogins" = 0, "lockedUntil" = NULL,
           "notificationSettings" = NULL, "deletedAt" = ?, "updatedAt" = ? WHERE "id" = ? AND "deletedAt" IS NULL`,
        at,
        at,
        userId,
      ),
    ];
  };
  // Codes are in a base chosen by the phone or e-mail (src/otp.ts).
  const codes = [user.phone, user.email].filter((t): t is string => !!t);
  const audit = auditStatement(
    env,
    { actor: { userId }, action: "ACCOUNT_DELETE", entity: "User", entityId: userId, after: { forfeited } },
    { onlyIfChanged: true },
    now,
  );

  if (!shardsOn(env)) {
    // One base: one batch, all or nothing, the journal row right after the account.
    await env.DB.batch([
      ...statements,
      run(`DELETE FROM "OtpChallenge" WHERE "target" IN (?, ?)`, user.phone ?? "", user.email ?? ""),
      ...inAccount(env.DB),
      audit,
    ]);
  } else {
    // The feed base before the common one, while the lives are still listed there.
    const lives = (await env.DB.prepare(myLives).bind(userId).all<{ id: string }>()).results.map((l) => l.id);
    const feed = feedD1(env);
    for (let i = 0; i < lives.length; i += 90) {
      const ids = lives.slice(i, i + 90);
      const list = ids.map(() => "?").join(",");
      await feed.batch([
        feed.prepare(`DELETE FROM "LiveComment" WHERE "liveId" IN (${list})`).bind(...ids),
        feed.prepare(`DELETE FROM "LiveLead" WHERE "liveId" IN (${list})`).bind(...ids),
      ]);
    }
    // The common base first, with the card and the journal row: if the base of
    // the account then fails, asking again finishes it (every statement can run twice).
    await env.DB.batch([
      ...statements,
      run(`DELETE FROM "UserProfile" WHERE "userId" = ?`, userId),
      run(
        `UPDATE "User" SET "firstName" = NULL, "lockedUntil" = NULL, "deletedAt" = ?, "updatedAt" = ? WHERE "id" = ? AND "deletedAt" IS NULL`,
        at,
        at,
        userId,
      ),
      audit,
    ]);
    const d1 = accountD1(env, userId);
    await d1.batch(inAccount(d1));
    for (const t of codes) await accountD1(env, t).prepare(`DELETE FROM "OtpChallenge" WHERE "target" = ?`).bind(t).run();
  }
  return { email: user.emailVerifiedAt ? user.email : null, identityRefs };
}

/**
 * After the answer: the mail that confirms it, the files, and the identity
 * photos at the provider. The jobs erase the files this run misses; photos
 * Didit could not erase now go by themselves at the end of its retention (30 days).
 */
export async function afterDeletion(env: Env, email: string | null, identityRefs: string[] = []) {
  await eraseFiles(env).catch((e) => console.error("files of a deleted account wait for the jobs", e));
  const provider = identityRefs.length ? identityProvider(env) : null;
  if (provider?.erase) {
    await provider.erase(identityRefs).catch((e) => console.error("identity photos wait for the provider's retention", e));
  }
  if (!email) return;
  const text =
    "Ton compte Viewzo est supprimé.\n\nTes informations personnelles, tes photos et tes fichiers sont effacés. " +
    "Les opérations d’argent sont gardées, comme la loi le demande. Les copies de sécurité s’effacent d’elles-mêmes " +
    "en 35 jours environ.";
  await sendMail(env, { to: email, subject: "Ton compte Viewzo est supprimé", text }).catch((e) =>
    console.error("deletion mail not sent", e),
  );
}

/** Removes from FILES what deleted accounts left there (also a job). */
export async function eraseFiles(env: Env) {
  const { results } = await env.DB.prepare(`SELECT "key" FROM "FileToErase" ORDER BY "createdAt" LIMIT 500`).all<{ key: string }>();
  if (!results.length) return 0;
  await env.FILES.delete(results.map((r) => r.key));
  // One at a time in a batch: D1 takes at most 100 values per statement.
  await env.DB.batch(results.map((r) => env.DB.prepare(`DELETE FROM "FileToErase" WHERE "key" = ?`).bind(r.key)));
  return results.length;
}
