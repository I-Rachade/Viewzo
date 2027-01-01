import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { filesForCampaigns } from "./campaign-files";
import { toAssignmentView } from "./campaigns";
import { CAPTURE_WINDOW } from "./captures";
import { dbDate, insertStatement, prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { MAX_PROOFS_PER_POST, proofSignatureMatches } from "./proof-views";
import { clientIp } from "./ratelimit";
import { scheduleFraudRead, storedReading } from "./fraud-reading";
import { hashBands, hashDistance, meaningfulHash, NEAR_DUPLICATE_BITS, visualHash } from "./image-hash";
import { assessRisk, linkMatchesNetwork } from "./risk";
import { body, check, isDateString, isInt, isUrl, max, maxLength, min, uuidParam } from "./validate";

// Proofs a creator sends for a post (backend/src/posts: proofs.service.ts,
// proof-storage.ts, posts.controller.ts). Screenshots live in R2. The room
// left for proofs and the "not refused" check are part of the INSERT, so two
// uploads at once can't pass the limit.

export const MAX_PROOF_BYTES = 8 * 1024 * 1024;
const HOUR = 3600 * 1000;
const TOO_MANY = "Trop de preuves pour cette publication, contacte le support";

/** The image type, read from the first bytes rather than trusted from the client. */
export function sniffImage(b: Uint8Array) {
  if (b.length < 12) return null;
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) {
    return { mime: "image/png", ext: "png" };
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

interface ProofSource {
  deviceId?: string;
  ip?: string;
}

/** Where a proof came from: the app's device id and the caller's address. */
function proofSource(req: Request): ProofSource {
  return {
    deviceId: req.headers.get("x-device-id")?.trim().slice(0, 100) || undefined,
    ip: clientIp(req),
  };
}

/** The proof row, inserted only while the post is open and has room. */
function proofInsert(env: Env, assignmentId: string, row: Record<string, unknown>) {
  return insertStatement(
    env,
    "PostProof",
    { id: randomUUID(), assignmentId, uploadedAt: new Date(), ...row },
    `(SELECT COUNT(*) FROM "PostProof" WHERE "assignmentId" = ?) < ${MAX_PROOFS_PER_POST}
     AND EXISTS (SELECT 1 FROM "TaskAssignment" WHERE "id" = ? AND "reviewStatus" <> 'REJECTED')`,
    [assignmentId, assignmentId],
  );
}

/**
 * Marks the post sent, after the proof of the same batch went in. A new
 * proof after "À corriger" puts the post back in the review queue.
 */
function markSubmitted(env: Env, assignmentId: string, proofId: string, postUrl?: string) {
  return env.DB.prepare(
    `UPDATE "TaskAssignment" SET
       ${postUrl === undefined ? "" : `"postUrl" = ?,`}
       "status" = 'SUBMITTED',
       "submittedAt" = COALESCE("submittedAt", ?),
       "reviewReason" = CASE WHEN "reviewStatus" = 'NEEDS_FIX' THEN NULL ELSE "reviewReason" END,
       "reviewStatus" = CASE WHEN "reviewStatus" = 'NEEDS_FIX' THEN 'TO_REVIEW' ELSE "reviewStatus" END
     WHERE "id" = ? AND EXISTS (SELECT 1 FROM "PostProof" WHERE "id" = ?)`,
  ).bind(...(postUrl === undefined ? [] : [postUrl]), dbDate(new Date()), assignmentId, proofId);
}

async function loadAssignment(env: Env, creatorId: string, id: string) {
  const assignment = await prismaFor(env).taskAssignment.findUnique({
    where: { id },
    include: { task: { include: { campaign: true } } },
  });
  if (!assignment || assignment.creatorId !== creatorId) fail(404, "Not Found");
  if (assignment.reviewStatus === "REJECTED") fail(403, "Publication refusée, envoi impossible");
  return assignment;
}

/** Why a proof INSERT changed nothing. */
async function explainRefused(env: Env, assignmentId: string): Promise<never> {
  const a = await prismaFor(env).taskAssignment.findUnique({ where: { id: assignmentId } });
  if (a?.reviewStatus === "REJECTED") fail(403, "Publication refusée, envoi impossible");
  fail(400, TOO_MANY);
}

const NEAR_WINDOW = 90 * 24 * HOUR;

/** Proofs of other posts, of the last 90 days, whose image is nearly the same. */
async function nearDuplicateProofs(env: Env, proofs: { id: string; visualHash: string | null }[], own: { assignmentId?: string; brandPostId?: string }) {
  const hashes = proofs.map((p) => p.visualHash).filter((h): h is string => !!h && meaningfulHash(h));
  if (!hashes.length) return [];
  const db = prismaFor(env);
  const bands = [...new Set(hashes.flatMap(hashBands))];
  const found = await db.visualHashBand.findMany({
    where: { value: { in: bands }, proofId: { notIn: proofs.map((p) => p.id) } },
    select: { proofId: true },
    distinct: ["proofId"],
    take: 200,
  });
  if (!found.length) return [];
  const candidates = await db.postProof.findMany({
    where: {
      id: { in: found.map((f) => f.proofId) },
      uploadedAt: { gte: new Date(Date.now() - NEAR_WINDOW) },
      NOT: own.assignmentId ? { assignmentId: own.assignmentId } : { brandPostId: own.brandPostId },
    },
    select: { id: true, assignmentId: true, visualHash: true },
  });
  return candidates.filter((c) => c.visualHash && hashes.some((h) => hashDistance(h, c.visualHash!) <= NEAR_DUPLICATE_BITS));
}

/**
 * Stores a screenshot's visual fingerprint, then scores again its post and
 * the posts whose screenshots look the same. Runs after the response.
 */
export async function fingerprintProof(env: Env, proofId: string, bytes: Uint8Array, mime: string) {
  const hash = await visualHash(bytes, mime);
  if (!hash) return;
  const proof = await prismaFor(env).postProof.findUnique({ where: { id: proofId }, select: { assignmentId: true } });
  if (!proof?.assignmentId) return;
  await env.DB.batch([
    env.DB.prepare(`UPDATE "PostProof" SET "visualHash" = ? WHERE "id" = ?`).bind(hash, proofId),
    ...hashBands(hash).map((band) =>
      env.DB.prepare(`INSERT OR IGNORE INTO "VisualHashBand" ("value", "proofId") SELECT ?, ? WHERE EXISTS (SELECT 1 FROM "PostProof" WHERE "id" = ?)`).bind(band, proofId, proofId),
    ),
  ]);
  if (!meaningfulHash(hash)) return;
  const near = await nearDuplicateProofs(env, [{ id: proofId, visualHash: hash }], { assignmentId: proof.assignmentId });
  await refreshRisk(env, proof.assignmentId);
  for (const id of new Set(near.map((n) => n.assignmentId))) if (id) await refreshRisk(env, id);
}

/** Recomputes and stores the risk score; returns the signals too. */
export async function refreshRisk(env: Env, assignmentId: string) {
  const db = prismaFor(env);
  const a = await db.taskAssignment.findUniqueOrThrow({
    where: { id: assignmentId },
    include: { task: true, proofs: true, snapshots: true },
  });
  const hashes = a.proofs.map((p) => p.sha256).filter((h): h is string => !!h);
  const devices = a.proofs.map((p) => p.deviceId).filter((d): d is string => !!d);
  const ips = a.proofs.map((p) => p.ip).filter((d): d is string => !!d);
  const [duplicateImages, shared, account, reviewed, rejected, past, near] = await Promise.all([
    hashes.length ? db.postProof.count({ where: { sha256: { in: hashes }, OR: [{ assignmentId: { not: a.id } }, { assignmentId: null }] } }) : 0,
    devices.length || ips.length
      ? db.postProof.findMany({
          where: {
            OR: [...(devices.length ? [{ deviceId: { in: devices } }] : []), ...(ips.length ? [{ ip: { in: ips } }] : [])],
            assignment: { creatorId: { not: a.creatorId } },
          },
          select: { assignment: { select: { creatorId: true } } },
          distinct: ["assignmentId"],
          take: 200,
        })
      : [],
    db.socialAccount.findUnique({
      where: { userId_network: { userId: a.creatorId, network: a.task.network } },
      select: { followers: true, avgStatusViews: true, handle: true },
    }),
    db.taskAssignment.count({
      where: { creatorId: a.creatorId, id: { not: a.id }, reviewStatus: { in: ["VALIDATED", "REJECTED"] } },
    }),
    db.taskAssignment.count({ where: { creatorId: a.creatorId, id: { not: a.id }, reviewStatus: "REJECTED" } }),
    db.taskAssignment.findMany({
      where: { creatorId: a.creatorId, id: { not: a.id }, reviewStatus: "VALIDATED", task: { network: a.task.network } },
      orderBy: { reviewedAt: "desc" },
      select: { validViews: true },
      take: 10,
    }),
    nearDuplicateProofs(env, a.proofs, { assignmentId: a.id }),
  ]);
  const sharedCreators = new Set(shared.flatMap((s) => (s.assignment ? [s.assignment.creatorId] : [])));
  const result = assessRisk({
    network: a.task.network,
    acceptedAt: a.acceptedAt,
    postUrl: a.postUrl,
    snapshots: a.snapshots,
    proofs: a.proofs,
    audience: account,
    duplicateImages,
    nearDuplicateImages: near.length,
    sharedDeviceCreators: sharedCreators.size,
    history: { reviewed, rejected },
    aiReadings: a.proofs.flatMap((p) => {
      const reading = storedReading(p.aiReading);
      return reading ? [{ declaredViews: p.declaredViews, reading }] : [];
    }),
    accountHandle: account?.handle ?? null,
    pastViews: past.map((p) => p.validViews),
  });
  if (result.score !== a.riskScore) {
    await db.taskAssignment.update({ where: { id: a.id }, data: { riskScore: result.score } });
  }
  return { ...result, sharedCreatorIds: [...sharedCreators] };
}

// ---- Routes (mounted on /) --------------------------------------------------

export const proofs = new Hono<{ Bindings: Env; Variables: AuthVars }>();

/** "J'ai publié": the post link. */
proofs.post("/me/assignments/:id/submit", requireAuth, requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const dto = await body<{ postUrl: string }>(c, { postUrl: { rules: [isUrl, maxLength(500)] } });
  const env = c.env;
  const assignment = await loadAssignment(env, c.var.userId, id);
  const { postUrl } = dto;
  if (!postUrl.startsWith("https://") || !linkMatchesNetwork(assignment.task.network, postUrl)) {
    fail(400, "Ce lien n'est pas une publication du bon réseau");
  }
  if (assignment.task.campaign.endsAt <= new Date()) fail(400, "Échéance dépassée");
  const source = proofSource(c.req.raw);
  const proofId = randomUUID();
  const [inserted] = await env.DB.batch([
    proofInsert(env, id, { id: proofId, kind: "LINK", url: postUrl, deviceId: source.deviceId, ip: source.ip }),
    markSubmitted(env, id, proofId, postUrl),
  ]);
  if (inserted.meta.changes !== 1) await explainRefused(env, id);
  await refreshRisk(env, id);
  const db = prismaFor(env);
  const updated = await db.taskAssignment.findUniqueOrThrow({
    where: { id },
    include: { proofs: { orderBy: { uploadedAt: "asc" } }, snapshots: { select: { views: true, takenAt: true } } },
  });
  const files = await filesForCampaigns(env, db, [assignment.task.campaignId]);
  return c.json(
    toAssignmentView(
      env,
      updated,
      assignment.task,
      assignment.task.campaign,
      updated.proofs,
      updated.snapshots,
      files.get(assignment.task.campaignId),
    ),
    201,
  );
});

/** A screenshot with the views it shows (multipart, field "file"). */
proofs.post("/me/assignments/:id/proofs", requireAuth, requirePhone, async (c) => {
  const id = uuidParam(c.req.param("id"));
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_PROOF_BYTES + 64 * 1024) fail(413, "File too large");
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const { file, ...fields } = form;
  const raw = fields as Record<string, unknown>;
  // Multipart sends text: declaredViews as a number, like @Type(() => Number).
  const input = check<{ declaredViews: number; capturedAt?: string }>(
    { ...raw, ...(raw.declaredViews === undefined ? {} : { declaredViews: Number(raw.declaredViews) }) },
    {
      declaredViews: { rules: [isInt, min(0), max(1_000_000_000)] },
      capturedAt: { optional: true, rules: [isDateString] },
    },
  );
  const env = c.env;
  const creatorId = c.var.userId;
  const assignment = await loadAssignment(env, creatorId, id);
  // Proofs of a statut can still come in up to a day after the campaign,
  // the dated screenshots of a post until its J+30 step closes.
  const grace = assignment.task.network === "WHATSAPP_STATUS" ? 26 * HOUR : 0;
  const datedUntil = assignment.submittedAt && !grace ? assignment.submittedAt.getTime() + CAPTURE_WINDOW : 0;
  if (Math.max(assignment.task.campaign.endsAt.getTime() + grace, datedUntil) <= Date.now()) {
    fail(400, "Échéance dépassée");
  }
  const db = prismaFor(env);
  if ((await db.postProof.count({ where: { assignmentId: id } })) >= MAX_PROOFS_PER_POST) fail(400, TOO_MANY);
  if (!(file instanceof File) || file.size === 0) fail(400, "Ajoute une capture d’écran");
  if (file.size > MAX_PROOF_BYTES) fail(413, "File too large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) fail(400, "Envoie une image JPEG, PNG ou WebP");
  const capturedAt = input.capturedAt ? new Date(input.capturedAt) : null;
  if (capturedAt && capturedAt.getTime() > Date.now() + 5 * 60 * 1000) fail(400, "Date de capture dans le futur");

  const key = `proofs/${randomUUID()}.${type.ext}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: type.mime } });
  const source = proofSource(c.req.raw);
  const proofId = randomUUID();
  const [inserted] = await env.DB.batch([
    proofInsert(env, id, {
      id: proofId,
      kind: "SCREENSHOT",
      fileKey: key,
      mimeType: type.mime,
      sizeBytes: bytes.length,
      sha256,
      capturedAt,
      declaredViews: input.declaredViews,
      deviceId: source.deviceId,
      ip: source.ip,
    }),
    insertStatement(
      env,
      "ViewSnapshot",
      { id: randomUUID(), assignmentId: id, views: input.declaredViews, source: "CREATOR", proofId, takenAt: new Date() },
      `EXISTS (SELECT 1 FROM "PostProof" WHERE "id" = ?)`,
      [proofId],
    ),
    markSubmitted(env, id, proofId),
  ]);
  if (inserted.meta.changes !== 1) {
    await env.FILES.delete(key);
    await explainRefused(env, id);
  }
  await refreshRisk(env, id);
  // The same image on other posts makes those suspicious too.
  const others = await db.postProof.findMany({
    where: { sha256, assignmentId: { not: id } },
    select: { assignmentId: true },
    distinct: ["assignmentId"],
    take: 20,
  });
  for (const o of others) if (o.assignmentId) await refreshRisk(env, o.assignmentId);
  c.executionCtx.waitUntil(
    fingerprintProof(env, proofId, bytes, type.mime).catch((e) => console.warn(`fingerprint failed: ${(e as Error).message}`)),
  );
  await scheduleFraudRead(env, proofId, (p) => c.executionCtx.waitUntil(p));
  return c.json({ ok: true }, 201);
});

/** "Mes résultats": what was validated, earned and why something was refused. */
proofs.get("/me/results", requireAuth, async (c) => {
  const creatorId = c.var.userId;
  const db = prismaFor(c.env);
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [counts, totals, month] = await Promise.all([
    db.taskAssignment.groupBy({ by: ["reviewStatus"], where: { creatorId, status: "SUBMITTED" }, _count: true }),
    db.taskAssignment.aggregate({ where: { creatorId }, _sum: { validViews: true, earned: true } }),
    db.transaction.aggregate({
      where: { userId: creatorId, type: "EARNING", status: "COMPLETED", createdAt: { gte: monthStart } },
      _sum: { amount: true },
    }),
  ]);
  const by = (s: string) => counts.find((r) => r.reviewStatus === s)?._count ?? 0;
  const validated = by("VALIDATED");
  const rejected = by("REJECTED");
  return c.json({
    validViews: totals._sum.validViews ?? 0,
    earned: totals._sum.earned ?? 0,
    earnedThisMonth: month._sum.amount ?? 0,
    toReview: by("TO_REVIEW"),
    needsFix: by("NEEDS_FIX"),
    validated,
    rejected,
    validationRate: validated + rejected ? Math.round((validated / (validated + rejected)) * 100) : null,
  });
});

/** GET /files/proofs/:id, opened from signed links (no login header on <img> tags). */
export const proofFiles = new Hono<{ Bindings: Env }>();

proofFiles.get("/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const exp = Number(c.req.query("exp"));
  const sig = c.req.query("sig") ?? "";
  if (!Number.isFinite(exp) || exp < Date.now() || !proofSignatureMatches(c.env, id, exp, sig)) fail(401, "Unauthorized");
  const proof = await prismaFor(c.env).postProof.findUnique({ where: { id } });
  if (!proof?.fileKey) fail(401, "Unauthorized");
  const object = await c.env.FILES.get(proof.fileKey);
  if (!object) fail(404, "Not Found");
  return new Response(object.body, {
    headers: {
      "Content-Type": proof.mimeType ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
