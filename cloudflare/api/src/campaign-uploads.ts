import { Hono } from "hono";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { requireAuth, type AuthVars } from "./auth";
import { acceptedType, assertAdvertiser, assertRoom, fileName, fileView, ORPHAN_AFTER_MS } from "./campaign-files";
import { prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { MAX_UPLOAD_BYTES } from "./file-types";
import type { CampaignFilePurpose } from "./generated/prisma/client";
import { isUniqueViolation } from "./users";
import { body, isEnum, isInt, isString, maxLength, min, uuidParam } from "./validate";

// A big campaign file in parts, straight into an R2 multipart upload: the
// Worker holds one part at a time, never the whole video, and after a cut the
// browser sends only the parts that are missing.
//
//   POST   /me/campaign-uploads                 { name, sizeBytes, purpose }
//   PUT    /me/campaign-uploads/:id/parts/:n    the bytes of part n (from 1)
//   GET    /me/campaign-uploads/:id             which parts have arrived
//   POST   /me/campaign-uploads/:id/complete    the campaign file
//   DELETE /me/campaign-uploads/:id             forget it

// R2's smallest part: on a slow line a cut costs little.
export const PART_BYTES = 5 * 1024 * 1024;

export const campaignUploads = new Hono<{ Bindings: Env; Variables: AuthVars }>();
campaignUploads.use("*", requireAuth);

const partCount = (size: number) => Math.ceil(size / PART_BYTES);
const partSize = (size: number, n: number) => Math.min(PART_BYTES, size - (n - 1) * PART_BYTES);

const GONE = "Envoi introuvable : recommence l’envoi du fichier";

async function own(db: Db, id: string, ownerId: string) {
  const upload = await db.campaignUpload.findFirst({
    where: { id, ownerId },
    include: { parts: { orderBy: { number: "asc" } } },
  });
  if (!upload) fail(404, GONE);
  return upload;
}

const view = (u: { id: string; sizeBytes: number; parts?: { number: number }[] }) => ({
  id: u.id,
  sizeBytes: u.sizeBytes,
  partBytes: PART_BYTES,
  parts: partCount(u.sizeBytes),
  received: (u.parts ?? []).map((p) => p.number),
});

campaignUploads.post("/", async (c) => {
  const dto = await body<{ name: string; sizeBytes: number; purpose?: CampaignFilePurpose }>(c, {
    name: { rules: [isString, maxLength(500)] },
    sizeBytes: { rules: [isInt, min(1)] },
    purpose: { optional: true, rules: [isEnum(["ASSET", "BRIEF"])] },
  });
  if (dto.sizeBytes > MAX_UPLOAD_BYTES) fail(400, "Fichier trop lourd : 100 Mo maximum");
  const db = prismaFor(c.env);
  const ownerId = c.var.userId;
  await assertAdvertiser(db, ownerId);
  await assertRoom(db, ownerId);
  const key = `campaigns/${randomUUID()}`;
  const multipart = await c.env.FILES.createMultipartUpload(key);
  const upload = await db.campaignUpload.create({
    data: {
      ownerId,
      purpose: dto.purpose ?? "ASSET",
      name: dto.name,
      sizeBytes: dto.sizeBytes,
      key,
      uploadId: multipart.uploadId,
    },
  });
  return c.json(view(upload), 201);
});

campaignUploads.get("/:id", async (c) =>
  c.json(view(await own(prismaFor(c.env), uuidParam(c.req.param("id")), c.var.userId))),
);

campaignUploads.put("/:id/parts/:number", async (c) => {
  const db = prismaFor(c.env);
  const upload = await own(db, uuidParam(c.req.param("id")), c.var.userId);
  const number = Number(c.req.param("number"));
  if (!Number.isInteger(number) || number < 1 || number > partCount(upload.sizeBytes)) fail(400, "Morceau inconnu");
  // Before reading: a part is never bigger than PART_BYTES.
  if (Number(c.req.header("content-length") ?? 0) > PART_BYTES) fail(413, "File too large");
  const bytes = Buffer.from(await c.req.arrayBuffer());
  // Cut on the way: the browser sends it again.
  if (bytes.length !== partSize(upload.sizeBytes, number)) fail(400, "Morceau incomplet");
  // The file says what it is in its first bytes; a wrong one stops here.
  const type = number === 1 ? acceptedType(bytes, upload.sizeBytes, upload.purpose) : null;
  const { etag } = await c.env.FILES.resumeMultipartUpload(upload.key, upload.uploadId).uploadPart(number, bytes);
  await db.campaignUploadPart.upsert({
    where: { uploadId_number: { uploadId: upload.id, number } },
    create: { uploadId: upload.id, number, etag },
    update: { etag },
  });
  // Also moves updatedAt: an upload that advances is not dropped.
  await db.campaignUpload.update({
    where: { id: upload.id },
    data: { updatedAt: new Date(), ...(type ? { kind: type.kind, mimeType: type.mime } : {}) },
  });
  return c.json({ received: number });
});

campaignUploads.post("/:id/complete", async (c) => {
  const env = c.env;
  const db = prismaFor(env);
  const id = uuidParam(c.req.param("id"));
  const ownerId = c.var.userId;
  // The answer of the first try got lost: same file, same answer.
  const done = await db.campaignFile.findFirst({ where: { id, ownerId } });
  if (done) return c.json(fileView(env, done), 201);
  const upload = await own(db, id, ownerId);
  if (upload.parts.length !== partCount(upload.sizeBytes) || !upload.kind || !upload.mimeType) {
    fail(409, "Il manque une partie du fichier", { code: "UPLOAD_INCOMPLETE", received: upload.parts.map((p) => p.number) });
  }
  let object: R2Object | null;
  try {
    object = await env.FILES.resumeMultipartUpload(upload.key, upload.uploadId).complete(
      upload.parts.map((p) => ({ partNumber: p.number, etag: p.etag })),
    );
  } catch (e) {
    // Already put together by a try that stopped before the lines below.
    object = await env.FILES.head(upload.key);
    if (!object) throw e;
  }
  const file = {
    id,
    ownerId,
    purpose: upload.purpose,
    kind: upload.kind,
    name: fileName(upload.name, upload.mimeType.split("/")[1]),
    key: upload.key,
    mimeType: upload.mimeType,
    sizeBytes: object.size,
    sha256: `etag:${object.etag}`,
  };
  const saved = await db.campaignFile.create({ data: file }).catch(async (e) => {
    // Two tries at once: the other one saved it.
    if (isUniqueViolation(e)) return db.campaignFile.findUniqueOrThrow({ where: { id } });
    throw e;
  });
  await db.campaignUpload.deleteMany({ where: { id } });
  return c.json(fileView(env, saved), 201);
});

campaignUploads.delete("/:id", async (c) => {
  const db = prismaFor(c.env);
  const upload = await db.campaignUpload.findFirst({ where: { id: uuidParam(c.req.param("id")), ownerId: c.var.userId } });
  if (upload) await drop(c.env, db, upload);
  return c.body(null, 204);
});

async function drop(env: Env, db: Db, upload: { id: string; key: string; uploadId: string }) {
  // Unknown to R2 when it was already ended: nothing left to free.
  await env.FILES.resumeMultipartUpload(upload.key, upload.uploadId)
    .abort()
    .catch(() => undefined);
  await db.campaignUpload.deleteMany({ where: { id: upload.id } });
}

/** Uploads that have not moved for a day (cron). */
export async function purgeStaleUploads(env: Env, now = new Date()) {
  const db = prismaFor(env);
  const old = await db.campaignUpload.findMany({
    where: { updatedAt: { lt: new Date(now.getTime() - ORPHAN_AFTER_MS) } },
    take: 100,
  });
  for (const u of old) {
    // Put together but never saved as a file: the object itself goes too.
    await drop(env, db, u);
    if (!(await db.campaignFile.findUnique({ where: { key: u.key }, select: { id: true } }))) await env.FILES.delete(u.key);
  }
  return old.length;
}
