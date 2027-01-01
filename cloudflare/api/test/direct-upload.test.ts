import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PART_BYTES } from "../src/campaign-uploads";
import { prismaFor } from "../src/db";
import { signedPartUrl } from "../src/direct-upload";
import worker from "../src/index";
import { makeUser, tokenFor } from "./helpers";

// With the R2 token set, the browser sends each part straight to R2. Here R2's
// S3 API is played by the FILES binding itself: same multipart upload, same ETag.
const DIRECT = {
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  CLOUDFLARE_ACCOUNT_ID: "acc123",
  R2_FILES_BUCKET: "viewzo-beta-files",
  R2_JURISDICTION: "eu",
};

async function call(method: string, path: string, token: string, body?: unknown, extra: object = DIRECT) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://api.test${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, ...extra } as never,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const mp4 = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom")]);
  return bytes;
};

async function advertiser() {
  const { user, email } = await makeUser();
  await prismaFor(env).userProfile.create({ data: { userId: user.id, type: "ADVERTISER" } });
  return tokenFor(email);
}

/** What the browser does with the signed URL: the bytes into R2, the ETag back to the API. */
async function sendPart(token: string, id: string, n: number, bytes: Uint8Array) {
  const signed = await call("POST", `/me/campaign-uploads/${id}/parts/${n}/url`, token);
  expect(signed.status).toBe(200);
  // The URL is signed for the part's announced size; R2 refuses another one.
  expect(signed.body.size).toBeGreaterThanOrEqual(bytes.length);
  const upload = await prismaFor(env).campaignUpload.findUniqueOrThrow({ where: { id } });
  const { etag } = await env.FILES.resumeMultipartUpload(upload.key, upload.uploadId).uploadPart(n, bytes);
  return call("POST", `/me/campaign-uploads/${id}/parts/${n}/done`, token, { etag: `"${etag}"` });
}

describe("parts sent straight to R2", () => {
  it("signs a PUT of one part, for its exact size, for 15 minutes, in the EU endpoint", async () => {
    const { url, expiresAt } = await signedPartUrl(DIRECT, { key: "campaigns/abc", uploadId: "up/1" }, 3, 1234, new Date("2027-01-01T10:00:00Z"));
    const u = new URL(url);
    expect(u.host).toBe("acc123.eu.r2.cloudflarestorage.com");
    expect(u.pathname).toBe("/viewzo-beta-files/campaigns/abc");
    expect(u.searchParams.get("partNumber")).toBe("3");
    expect(u.searchParams.get("uploadId")).toBe("up/1");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toContain("content-length");
    expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(expiresAt.toISOString()).toBe("2027-01-01T10:15:00.000Z");
  });

  it("puts a 12 MB video together from parts the Worker never saw", async () => {
    const token = await advertiser();
    const video = mp4(12 * 1024 * 1024);
    const start = await call("POST", "/me/campaign-uploads", token, { name: "pub.mp4", sizeBytes: video.length });
    expect(start.body).toMatchObject({ direct: true, parts: 3 });
    const id = start.body.id;
    for (let n = 1; n <= 3; n++) {
      expect((await sendPart(token, id, n, video.slice((n - 1) * PART_BYTES, n * PART_BYTES))).status).toBe(200);
    }
    expect((await call("GET", `/me/campaign-uploads/${id}`, token)).body.received).toEqual([1, 2, 3]);
    const done = await call("POST", `/me/campaign-uploads/${id}/complete`, token);
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ kind: "VIDEO", mimeType: "video/mp4", sizeBytes: video.length, name: "pub.mp4" });
  });

  it("throws away a finished file that is not what a campaign takes", async () => {
    const token = await advertiser();
    const start = await call("POST", "/me/campaign-uploads", token, { name: "x.mp4", sizeBytes: 1000 });
    await sendPart(token, start.body.id, 1, new Uint8Array(1000).fill(65));
    const done = await call("POST", `/me/campaign-uploads/${start.body.id}/complete`, token);
    expect(done.body.message).toContain("Format non pris en charge");
    const upload = await prismaFor(env).campaignUpload.findUnique({ where: { id: start.body.id } });
    expect(upload).toBeNull();
    expect((await env.FILES.list({ prefix: "campaigns/" })).objects.every((o) => o.size !== 1000)).toBe(true);
  });

  it("throws away a file of another size than announced", async () => {
    const token = await advertiser();
    const start = await call("POST", "/me/campaign-uploads", token, { name: "x.mp4", sizeBytes: 2000 });
    await sendPart(token, start.body.id, 1, mp4(1500));
    const done = await call("POST", `/me/campaign-uploads/${start.body.id}/complete`, token);
    expect(done).toMatchObject({ status: 400, body: { message: "Le fichier reçu n’a pas la taille annoncée" } });
  });

  it("asks for the parts again when an ETag is wrong", async () => {
    const token = await advertiser();
    const start = await call("POST", "/me/campaign-uploads", token, { name: "x.mp4", sizeBytes: 1000 });
    await call("POST", `/me/campaign-uploads/${start.body.id}/parts/1/done`, token, { etag: "not-an-etag" });
    const done = await call("POST", `/me/campaign-uploads/${start.body.id}/complete`, token);
    expect(done).toMatchObject({ status: 409, body: { code: "UPLOAD_INCOMPLETE", received: [] } });
  });

  it("goes through the Worker as before without the token, or with DIRECT_UPLOADS=off", async () => {
    const token = await advertiser();
    const plain = await call("POST", "/me/campaign-uploads", token, { name: "x.mp4", sizeBytes: 1000 }, {});
    expect(plain.body.direct).toBe(false);
    expect((await call("POST", `/me/campaign-uploads/${plain.body.id}/parts/1/url`, token, undefined, {})).body.code).toBe("DIRECT_OFF");
    const off = await call("POST", "/me/campaign-uploads", token, { name: "y.mp4", sizeBytes: 1000 }, { ...DIRECT, DIRECT_UPLOADS: "off" });
    expect(off.body.direct).toBe(false);
  });

  it("refuses parts of another person's upload", async () => {
    const token = await advertiser();
    const start = await call("POST", "/me/campaign-uploads", token, { name: "x.mp4", sizeBytes: 1000 });
    const other = await advertiser();
    expect((await call("POST", `/me/campaign-uploads/${start.body.id}/parts/1/url`, other)).status).toBe(404);
    expect((await call("POST", `/me/campaign-uploads/${start.body.id}/parts/2/url`, token)).body.message).toBe("Morceau inconnu");
  });
});
