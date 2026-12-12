import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { makeUser, tokenFor } from "./helpers";

const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(1)])], "a.jpg");

function submit(token: string, parts: Record<string, File | string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(parts)) form.append(k, v);
  return SELF.fetch("https://api.test/me/identity", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.test${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

describe("identity", () => {
  it("sends the photos to the team, and an approval opens level 2 once", async () => {
    const { email, user } = await makeUser();
    const token = await tokenFor(email);
    const before = await call("GET", "/me/identity", token);
    expect(before.body).toMatchObject({ available: true, verified: false, needsProfile: false, check: null, retryAfter: null });

    const missing = await submit(token, { front: jpeg() });
    expect(((await missing.json()) as any).message).toBe("Ajoute ton selfie");
    const notImage = await submit(token, { front: new File(["hello world, not a photo"], "a.txt"), selfie: jpeg() });
    expect(((await notImage.json()) as any).message).toBe(
      "Photo non reconnue pour le recto de ta pièce : envoie une image JPEG ou PNG",
    );

    const sent = await submit(token, { front: jpeg(), selfie: jpeg() });
    expect(sent.status).toBe(200);
    const check = (await sent.json()) as any;
    expect(check).toMatchObject({ status: "IN_REVIEW", fullName: "Démo Viewzo", reason: "Mode démo : aucune pièce lue" });
    expect((await submit(token, { front: jpeg(), selfie: jpeg() })).status).toBe(409);

    const moderator = await makeUser({ staffRole: "MODERATOR" });
    const modToken = await tokenFor(moderator.email);
    const queue = await call("GET", "/staff/identity", modToken);
    expect(queue.body.find((q: { id: string }) => q.id === check.id)).toMatchObject({ userId: user.id, livenessScore: 90 });
    expect((await call("POST", `/staff/identity/${check.id}/review`, modToken, { decision: "DECLINE" })).body.message).toBe(
      "Indique le motif du refus",
    );

    const approve = () => call("POST", `/staff/identity/${check.id}/review`, modToken, { decision: "APPROVE" });
    const results = await Promise.all([approve(), approve()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const db = prismaFor(env);
    const profile = await db.userProfile.findFirstOrThrow({ where: { userId: user.id, type: "CREATOR" } });
    expect(profile.level).toBe(2);
    expect(await db.auditLog.count({ where: { entityId: check.id, action: "identity.approve" } })).toBe(1);
    const notes = await db.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    expect(notes.map((n) => n.title)).toEqual(["Vérification d’identité en examen", "Identité vérifiée"]);
    expect((await call("GET", "/me/identity", token)).body.verified).toBe(true);
    expect((await submit(token, { front: jpeg(), selfie: jpeg() })).status).toBe(409);
  });

  it("waits after three refusals in 30 days", async () => {
    const { email, user } = await makeUser();
    const db = prismaFor(env);
    for (let i = 0; i < 3; i++) {
      await db.identityCheck.create({ data: { userId: user.id, provider: "local", status: "DECLINED" } });
    }
    const token = await tokenFor(email);
    const res = await submit(token, { front: jpeg(), selfie: jpeg() });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).code).toBe("IDENTITY_RETRY_LATER");
    expect((await call("GET", "/me/identity", token)).body.retryAfter).not.toBeNull();
  });
});
