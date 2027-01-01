import { env, SELF } from "cloudflare:test";
import { encode as encodeJpeg } from "jpeg-js";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { dHash, hashDistance, visualHash } from "../src/image-hash";
import { fingerprintProof, refreshRisk } from "../src/proofs";
import { makeUser, tokenFor } from "./helpers";

const W = 90;
const H = 160;

/** A made-up screenshot: blocks of grey that differ per seed. */
function pixels(seed: number) {
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) g[y * W + x] = (((x * 7 + seed * 31) ^ (y * 3 + seed * 17)) * 13 + seed * 50) & 0xff;
  return g;
}

function crc32(bytes: Uint8Array) {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

async function deflate(bytes: Uint8Array) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** PNG writer: grey (type 0) or colour (type 2) rows, filter 0 or 1 (sub). */
async function png(grey: Uint8Array, colour = false, sub = false) {
  const ch = colour ? 3 : 1;
  const raw = new Uint8Array((W * ch + 1) * H);
  for (let y = 0; y < H; y++) {
    const at = y * (W * ch + 1);
    raw[at] = sub ? 1 : 0;
    for (let x = 0; x < W; x++)
      for (let c = 0; c < ch; c++) {
        const v = grey[y * W + x];
        const left = x > 0 ? grey[y * W + x - 1] : 0;
        raw[at + 1 + x * ch + c] = sub ? (v - left) & 0xff : v;
      }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, W);
  new DataView(ihdr.buffer).setUint32(4, H);
  ihdr.set([8, colour ? 2 : 0, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function jpeg(grey: Uint8Array, quality: number) {
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < grey.length; i++) rgba.set([grey[i], grey[i], grey[i], 255], i * 4);
  return new Uint8Array(encodeJpeg({ data: rgba, width: W, height: H }, quality).data);
}

describe("visual fingerprint", () => {
  it("is the same for the same image saved another way, and far for another image", async () => {
    const a = await visualHash(await png(pixels(1)), "image/png");
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(dHash({ width: W, height: H, data: pixels(1) }));
    expect(await visualHash(await png(pixels(1), true, true), "image/png")).toBe(a);
    const recompressed = await visualHash(jpeg(pixels(1), 40), "image/jpeg");
    expect(hashDistance(a!, recompressed!)).toBeLessThanOrEqual(5);
    const other = await visualHash(await png(pixels(2)), "image/png");
    expect(hashDistance(a!, other!)).toBeGreaterThan(10);
  });

  it("gives up quietly on what it cannot decode", async () => {
    expect(await visualHash(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), "image/png")).toBeNull();
    expect(await visualHash(new Uint8Array([1, 2, 3]), "image/jpeg")).toBeNull();
    expect(await visualHash(await png(pixels(1)), "image/webp")).toBeNull();
  });
});

describe("near-duplicate screenshots", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  async function post(bytes: Uint8Array, type: string) {
    const db = prismaFor(env);
    const owner = await makeUser();
    const campaign = await db.campaign.create({
      data: {
        code: `VZ${Math.floor(Math.random() * 1e6)}`,
        advertiserId: owner.user.id,
        title: "Lancement",
        objective: "AWARENESS",
        package: "BASIC",
        contentCase: "READY",
        budget: 40_000,
        language: "fr",
        status: "ACTIVE",
        fundedAt: new Date(),
        startsAt: new Date(Date.now() - 60_000),
        endsAt: new Date(Date.now() + 7 * 86_400_000),
        countries: JSON.stringify(["TG"]),
        tasks: { create: { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
      },
      include: { tasks: true },
    });
    const creator = await makeUser();
    const assignment = await db.taskAssignment.create({ data: { taskId: campaign.tasks[0].id, creatorId: creator.user.id } });
    const form = new FormData();
    form.append("file", new File([bytes], "capture", { type }));
    form.append("declaredViews", "1200");
    form.append("capturedAt", new Date().toISOString());
    const res = await SELF.fetch(`https://api.test/me/assignments/${assignment.id}/proofs`, {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenFor(creator.email)}` },
      body: form,
    });
    expect(res.status).toBe(201);
    const proof = await db.postProof.findFirstOrThrow({ where: { assignmentId: assignment.id } });
    // The upload fingerprints after its response; here we wait for it.
    await fingerprintProof(env, proof.id, bytes, type);
    return assignment.id;
  }

  it("flags the same image sent again as a JPEG for another post, not a different image", async () => {
    const seed = 100 + Math.floor(Math.random() * 1e5);
    const first = await post(await png(pixels(seed)), "image/png");
    const again = await post(jpeg(pixels(seed), 50), "image/jpeg");
    const other = await post(await png(pixels(seed + 1)), "image/png");

    const codes = async (id: string) => (await refreshRisk(env, id)).signals.map((s) => s.code);
    expect(await codes(again)).toContain("NEAR_DUPLICATE_IMAGE");
    expect(await codes(first)).toContain("NEAR_DUPLICATE_IMAGE");
    expect(await codes(other)).not.toContain("NEAR_DUPLICATE_IMAGE");
    const stored = await prismaFor(env).visualHashBand.count({ where: { proof: { assignmentId: first } } });
    expect(stored).toBe(4);
    // Three uploads and a JPEG coded and decoded in JavaScript: slow beside the other tests.
  }, 20_000);
});
