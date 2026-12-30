import { Hono } from "hono";
import { Buffer } from "node:buffer";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { requireAuth, type AuthVars } from "./auth";
import { dbDate, insertStatement, prismaFor, type Db } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import { MAX_FILE_BYTES, sniffFile } from "./file-types";
import type { CampaignFile, CampaignFileKind, CampaignFilePurpose } from "./generated/prisma/client";
import { check, isEnum, uuidParam } from "./validate";

// Campaign files (backend/src/files) in R2 instead of the server disk. Same
// rules: type read from the bytes, size per kind, links signed with
// JWT_SECRET on a 6-hour grid.

const LINK_TTL_MS = 6 * 3600 * 1000;
// Files nobody attached within a day are removed.
export const ORPHAN_AFTER_MS = 24 * 3600 * 1000;
const MAX_PENDING = 40;
export const MAX_ASSET_FILES = 20;
export const MAX_BRIEF_FILES = 2;

const SIZE_LABEL: Record<CampaignFileKind, string> = {
  IMAGE: "image (10 Mo maximum)",
  PDF: "PDF (10 Mo maximum)",
  AUDIO: "audio (20 Mo maximum)",
  VIDEO: "vidéo (100 Mo maximum)",
};

const publicUrl = (env: Env) => env.API_PUBLIC_URL ?? "http://localhost:3001";
const sign = (env: Env, id: string, exp: number) =>
  createHmac("sha256", env.JWT_SECRET).update(`campaign-file:${id}:${exp}`).digest("base64url");

export function fileView(env: Env, f: CampaignFile, now = Date.now()) {
  // Expires on a 6-hour grid so browsers and the app can cache it.
  const exp = Math.ceil((now + LINK_TTL_MS) / LINK_TTL_MS) * LINK_TTL_MS;
  return {
    id: f.id,
    purpose: f.purpose,
    kind: f.kind,
    name: f.name,
    mimeType: f.mimeType,
    sizeBytes: f.sizeBytes,
    url: `${publicUrl(env)}/files/campaign/${f.id}?exp=${exp}&sig=${sign(env, f.id, exp)}`,
  };
}
export type FileView = ReturnType<typeof fileView>;

/** The files of each campaign, oldest first, with signed links. */
export async function filesForCampaigns(env: Env, db: Db, campaignIds: string[]) {
  const files = campaignIds.length
    ? await db.campaignFile.findMany({ where: { campaignId: { in: campaignIds } }, orderBy: { createdAt: "asc" } })
    : [];
  const out = new Map<string, FileView[]>();
  for (const f of files) {
    const list = out.get(f.campaignId!) ?? [];
    list.push(fileView(env, f));
    out.set(f.campaignId!, list);
  }
  return out;
}

/**
 * Checks the files a campaign should get (the advertiser's own, not used by
 * another campaign) and returns the statements that give it exactly those,
 * for the batch that saves the campaign. Files taken off wait for the cleanup.
 */
export async function attachStatements(
  env: Env,
  db: Db,
  ownerId: string,
  campaignId: string,
  assetIds: string[],
  briefIds: string[],
  // Condition of the same batch the links depend on (the campaign was saved).
  guard: { sql: string; params: unknown[] },
) {
  const assets = [...new Set(assetIds)];
  const briefs = [...new Set(briefIds)];
  if (assets.length > MAX_ASSET_FILES) fail(400, `${MAX_ASSET_FILES} fichiers maximum par campagne`);
  if (briefs.length > MAX_BRIEF_FILES) fail(400, `${MAX_BRIEF_FILES} briefs audio ou vidéo maximum`);
  const ids = [...assets, ...briefs];
  const files = ids.length
    ? await db.campaignFile.findMany({
        where: { id: { in: ids }, ownerId, OR: [{ campaignId: null }, { campaignId }] },
      })
    : [];
  const byId = new Map(files.map((f) => [f.id, f]));
  for (const [list, purpose] of [
    [assets, "ASSET"],
    [briefs, "BRIEF"],
  ] as const) {
    for (const id of list) {
      if (byId.get(id)?.purpose !== purpose) fail(400, "Fichier introuvable : envoie-le à nouveau");
    }
  }
  const marks = ids.map(() => "?").join(",");
  const statements = [
    env.DB.prepare(
      `UPDATE "CampaignFile" SET "campaignId" = NULL WHERE "campaignId" = ?${ids.length ? ` AND "id" NOT IN (${marks})` : ""}
         AND ${guard.sql}`,
    ).bind(campaignId, ...ids, ...guard.params),
  ];
  if (ids.length) {
    statements.push(
      env.DB.prepare(
        `UPDATE "CampaignFile" SET "campaignId" = ? WHERE "id" IN (${marks}) AND "ownerId" = ?
           AND ("campaignId" IS NULL OR "campaignId" = ?) AND ${guard.sql}`,
      ).bind(campaignId, ...ids, ownerId, campaignId, ...guard.params),
    );
  }
  return statements;
}

/** Removes the files nobody attached within a day (cron). */
export async function purgeOrphanFiles(env: Env, now = new Date()) {
  const db = prismaFor(env);
  // A brand's content (Comptes Marque) keeps its files without a campaign:
  // its fileKeys hold the ids as JSON text.
  const { results } = await env.DB.prepare(
    `SELECT f."id" FROM "CampaignFile" f
     WHERE f."campaignId" IS NULL AND f."createdAt" < ?
       AND NOT EXISTS (SELECT 1 FROM "BrandContent" b WHERE instr(b."fileKeys", '"' || f."id" || '"') > 0)
       AND NOT EXISTS (SELECT 1 FROM "ContentVariant" v WHERE instr(v."fileKeys", '"' || f."id" || '"') > 0)
     LIMIT 500`,
  )
    .bind(dbDate(new Date(now.getTime() - ORPHAN_AFTER_MS)))
    .all<{ id: string }>();
  const old = results.length ? await db.campaignFile.findMany({ where: { id: { in: results.map((r) => r.id) } } }) : [];
  for (const f of old) {
    await db.campaignFile.delete({ where: { id: f.id } });
    // A campaign made again from another one shows the same file.
    if (!(await db.campaignFile.findFirst({ where: { key: f.key }, select: { id: true } }))) await env.FILES.delete(f.key);
  }
  return old.length;
}

/** The files of a campaign given to another one of the same advertiser. */
export async function copyFileStatements(env: Env, db: Db, fromId: string, toId: string) {
  const files = await db.campaignFile.findMany({ where: { campaignId: fromId }, orderBy: { createdAt: "asc" } });
  return files.map((f) => insertStatement(env, "CampaignFile", { ...f, id: randomUUID(), campaignId: toId }));
}

// Multer read the name as Latin-1; the Worker gets it as UTF-8 already.
export function fileName(original: string | undefined, ext: string) {
  const name = (original ?? "").replace(/[\\/\0\r\n]/g, "").trim().slice(0, 120);
  return name || `fichier.${ext}`;
}

export async function assertAdvertiser(db: Db, userId: string) {
  const profile = await db.userProfile.findUnique({ where: { userId_type: { userId, type: "ADVERTISER" } } });
  if (!profile) fail(403, "Active d'abord le profil Annonceur");
}

/** The type from the first bytes, when a campaign takes it at that size. */
export function acceptedType(head: Buffer, size: number, purpose: CampaignFilePurpose) {
  const type = sniffFile(head);
  if (!type) fail(400, "Format non pris en charge : image, vidéo, audio ou PDF");
  if (purpose === "BRIEF" && type.kind !== "AUDIO" && type.kind !== "VIDEO") {
    fail(400, "Le brief est un audio ou une vidéo");
  }
  if (size > MAX_FILE_BYTES[type.kind]) fail(400, `Fichier trop lourd pour une ${SIZE_LABEL[type.kind]}`);
  return type;
}

/** Files sent or being sent that no campaign uses yet. */
export async function assertRoom(db: Db, ownerId: string) {
  const [files, uploads] = await Promise.all([
    db.campaignFile.count({ where: { ownerId, campaignId: null } }),
    db.campaignUpload.count({ where: { ownerId } }),
  ]);
  if (files + uploads >= MAX_PENDING) fail(400, "Trop de fichiers en attente : enregistre ta campagne d’abord");
}

/** POST /me/campaign-files, for files small enough for one request. */
export const campaignFileUpload = new Hono<{ Bindings: Env; Variables: AuthVars }>();

campaignFileUpload.post("/", requireAuth, async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const { file, ...fields } = form;
  // An element for the creators, or the advertiser's voice or video brief.
  const dto = check<{ purpose?: CampaignFilePurpose }>(fields, {
    purpose: { optional: true, rules: [isEnum(["ASSET", "BRIEF"])] },
  });
  const purpose = dto.purpose ?? "ASSET";
  const env = c.env;
  const db = prismaFor(env);
  const ownerId = c.var.userId;
  await assertAdvertiser(db, ownerId);
  if (!(file instanceof File) || file.size === 0) fail(400, "Choisis un fichier");
  const buffer = Buffer.from(await file.arrayBuffer());
  const type = acceptedType(buffer, file.size, purpose);
  await assertRoom(db, ownerId);
  const key = `campaigns/${randomUUID()}.${type.ext}`;
  await env.FILES.put(key, buffer, { httpMetadata: { contentType: type.mime } });
  const saved = await db.campaignFile.create({
    data: {
      ownerId,
      purpose,
      kind: type.kind,
      name: fileName(file.name, type.ext),
      key,
      mimeType: type.mime,
      sizeBytes: file.size,
      sha256: createHash("sha256").update(buffer).digest("hex"),
    },
  });
  return c.json(fileView(env, saved), 201);
});

/** GET /files/campaign/:id, opened from signed links (no login header on <img> tags). */
export const campaignFileOpen = new Hono<{ Bindings: Env }>();

campaignFileOpen.get("/:id", async (c) => {
  const id = uuidParam(c.req.param("id"));
  const exp = Number(c.req.query("exp"));
  const given = Buffer.from(c.req.query("sig") ?? "");
  const valid =
    Number.isFinite(exp) &&
    exp >= Date.now() &&
    (() => {
      const expected = Buffer.from(sign(c.env, id, exp));
      return expected.length === given.length && timingSafeEqual(expected, given);
    })();
  if (!valid) fail(404, "Not Found");
  const file = await prismaFor(c.env).campaignFile.findUnique({ where: { id } });
  if (!file) fail(404, "Not Found");
  const object = await c.env.FILES.get(file.key);
  if (!object) fail(404, "Not Found");
  return new Response(object.body, {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

