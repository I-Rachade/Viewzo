import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbDate, prismaFor } from "../src/db";
import { DiditIdentityProvider, mapDiditDecision } from "../src/didit-identity.provider";
import { ConfigService } from "../src/nest-shim";
import { eraseOldIdentityChecks, KEEP_UNVERIFIED_IDENTITY_DAYS } from "../src/retention";
import { makeUser } from "./helpers";

const DAY = 24 * 3600 * 1000;
const FACTS = {
  provider: "didit",
  fullName: "Ama Mensah",
  dateOfBirth: "1995-01-01",
  documentType: "Identity Card",
  documentCountry: "TGO",
  documentNumberLast4: "1234",
  documentNumberHash: "h",
  livenessScore: 90,
  faceMatchScore: 90,
  sessionId: "a b c",
};

/** A check whose last change was [daysAgo] days ago, written as the API writes it. */
async function checkOf(userId: string, status: string, daysAgo: number) {
  const check = await prismaFor(env).identityCheck.create({
    data: { userId, status: status as never, ...FACTS, documentNumberHash: `${FACTS.documentNumberHash}-${crypto.randomUUID()}`, sessionId: crypto.randomUUID() },
  });
  const at = dbDate(new Date(Date.now() - daysAgo * DAY));
  await env.DB.prepare(`UPDATE "IdentityCheck" SET "updatedAt" = ? WHERE "id" = ?`).bind(at, check.id).run();
  return { id: check.id, at };
}

afterEach(() => vi.restoreAllMocks());

describe("identity retention", () => {
  it("is off until IDENTITY_ERASE is on", async () => {
    const { user } = await makeUser();
    const old = await checkOf(user.id, "DECLINED", KEEP_UNVERIFIED_IDENTITY_DAYS + 10);
    expect(await eraseOldIdentityChecks({ ...env, IDENTITY_ERASE: undefined })).toBe("off");
    expect((await prismaFor(env).identityCheck.findUniqueOrThrow({ where: { id: old.id } })).fullName).toBe("Ama Mensah");
  });

  it("empties old checks that opened nothing, keeps approved and recent ones, and their dates", async () => {
    const { user } = await makeUser();
    const declined = await checkOf(user.id, "DECLINED", KEEP_UNVERIFIED_IDENTITY_DAYS + 1);
    const abandoned = await checkOf(user.id, "ABANDONED", KEEP_UNVERIFIED_IDENTITY_DAYS + 1);
    const recent = await checkOf(user.id, "DECLINED", KEEP_UNVERIFIED_IDENTITY_DAYS - 1);
    const approved = await checkOf(user.id, "APPROVED", KEEP_UNVERIFIED_IDENTITY_DAYS + 100);
    const inReview = await checkOf(user.id, "IN_REVIEW", KEEP_UNVERIFIED_IDENTITY_DAYS + 100);

    const on = { ...env, IDENTITY_ERASE: "on" };
    expect(await eraseOldIdentityChecks(on)).toBeGreaterThanOrEqual(2);
    expect(await eraseOldIdentityChecks(on)).toBe(0);

    const db = prismaFor(env);
    for (const gone of [declined, abandoned]) {
      const row = await db.identityCheck.findUniqueOrThrow({ where: { id: gone.id } });
      expect(row).toMatchObject({
        fullName: null,
        dateOfBirth: null,
        documentType: null,
        documentCountry: null,
        documentNumberLast4: null,
        documentNumberHash: null,
        livenessScore: null,
        faceMatchScore: null,
        sessionId: null,
      });
      // The tries of the last 30 days are counted on updatedAt.
      const raw = await env.DB.prepare(`SELECT "updatedAt", "status" FROM "IdentityCheck" WHERE "id" = ?`).bind(gone.id).first();
      expect(raw?.updatedAt).toBe(gone.at);
    }
    for (const kept of [recent, approved, inReview]) {
      expect((await db.identityCheck.findUniqueOrThrow({ where: { id: kept.id } })).fullName).toBe("Ama Mensah");
    }
  });
});

describe("Didit sessions", () => {
  it("keeps the request ids of the three calls", () => {
    const d = mapDiditDecision({
      id: { request_id: "r1", id_verification: { status: "Approved" } },
      liveness: { request_id: "r2", liveness: { status: "Approved" } },
      face: { request_id: "r3", face_match: { status: "Approved" } },
    });
    expect(d.providerRefs).toEqual(["r1", "r2", "r3"]);
  });

  it("erases each session for privacy, a missing one included", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response("{}", { status: calls.length === 2 ? 404 : 200 });
    });
    const provider = new DiditIdentityProvider(new ConfigService({ ...env, DIDIT_API_KEY: "key" }));
    await provider.erase(["r1", "r2"]);
    expect(calls.map((c) => [c.url, c.init?.method])).toEqual([
      ["https://verification.didit.me/v3/session/r1/delete/", "DELETE"],
      ["https://verification.didit.me/v3/session/r2/delete/", "DELETE"],
    ]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ deletion_instruction: "privacy_erasure" });
  });

  it("says when Didit refuses, so the caller can report it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 403 }));
    const provider = new DiditIdentityProvider(new ConfigService({ ...env, DIDIT_API_KEY: "key" }));
    await expect(provider.erase(["r1"])).rejects.toThrow("Didit delete answered 403");
  });
});
