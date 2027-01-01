import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { archiveAuditLog, archivedMonths, auditCutoff } from "../src/audit-archive";
import { auditStatement } from "../src/audit";
import { makeUser, tokenFor } from "./helpers";

const NOW = new Date("2027-01-15T03:00:00Z");

async function clearBucket() {
  const all = (await env.BACKUPS.list()).objects.map((o) => o.key);
  if (all.length) await env.BACKUPS.delete(all);
}

async function journalRow(at: string, action = "user.note", before?: unknown) {
  await auditStatement(env, { actor: null, action, entity: "User", entityId: "u-1", before, reason: "test" }, {}, new Date(at)).run();
}

const count = async () => (await env.DB.prepare(`SELECT count(*) AS n FROM "AuditLog"`).first<{ n: number }>())!.n;

async function lines(month: string, token: string) {
  const res = await SELF.fetch(`https://api.test/staff/audit/archives/${month}`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  const text = await new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).text();
  return text.trim().split("\n").map((l) => JSON.parse(l));
}

beforeEach(async () => {
  await clearBucket();
  await env.DB.prepare(`DELETE FROM "AuditLog"`).run();
  // The day's copy of the database exists: archiving may start.
  await env.BACKUPS.put("db/2027-01-15.json", "{}");
});

describe("journal archive in R2", () => {
  it("keeps the last six whole months in D1", () => {
    expect(auditCutoff(NOW).toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("waits for the quiet hours and the day's copy of the database", async () => {
    await journalRow("2026-03-10T10:00:00Z");
    expect(await archiveAuditLog(env, new Date("2027-01-15T01:00:00Z"))).toBe("later");
    await env.BACKUPS.delete("db/2027-01-15.json");
    expect(await archiveAuditLog(env, NOW)).toBe("after backup");
    expect(await count()).toBe(1);
  });

  it("moves old months to R2, one file per month, and leaves recent rows", async () => {
    await journalRow("2026-03-10T10:00:00Z", "user.note", { note: "Séna d'Aného \"x\"\nligne 2" });
    await journalRow("2026-03-31T23:59:59Z");
    await journalRow("2026-04-02T08:00:00Z");
    await journalRow("2026-06-30T23:59:59Z");
    await journalRow("2026-07-01T00:00:00Z");
    await journalRow("2027-01-14T12:00:00Z");
    const stored = await env.DB.prepare(`SELECT * FROM "AuditLog" ORDER BY "createdAt"`).all();

    expect(await archiveAuditLog(env, NOW)).toEqual({ rows: 4, files: 3 });
    expect(await count()).toBe(2);
    expect(await archiveAuditLog(env, NOW)).toBe("nothing to archive");

    expect(await archivedMonths(env)).toEqual([
      { month: "2026-06", rows: 1, bytes: expect.any(Number) },
      { month: "2026-04", rows: 1, bytes: expect.any(Number) },
      { month: "2026-03", rows: 2, bytes: expect.any(Number) },
    ]);

    const { email } = await makeUser({ staffRole: "SUPER_ADMIN" });
    const token = await tokenFor(email);
    // Each line is the row exactly as D1 held it.
    expect(await lines("2026-03", token)).toEqual(stored.results.slice(0, 2));
    const list = await SELF.fetch("https://api.test/staff/audit/archives", { headers: { authorization: `Bearer ${token}` } });
    expect((await list.json<{ month: string }[]>()).map((m) => m.month)).toEqual(["2026-06", "2026-04", "2026-03"]);
    const none = await SELF.fetch("https://api.test/staff/audit/archives/2025-01", { headers: { authorization: `Bearer ${token}` } });
    expect(none.status).toBe(404);
    const bad = await SELF.fetch("https://api.test/staff/audit/archives/2025-13", { headers: { authorization: `Bearer ${token}` } });
    expect(bad.status).toBe(400);
  });

  it("joins the files of a big month into one download", async () => {
    const values = Array.from({ length: 2300 }, (_, i) => {
      const at = new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString().replace("Z", "+00:00");
      return `('r${String(i).padStart(5, "0")}',NULL,NULL,'user.note','User','u-1',NULL,NULL,NULL,NULL,'${at}')`;
    });
    for (let i = 0; i < values.length; i += 500) {
      await env.DB.prepare(
        `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt") VALUES ${values.slice(i, i + 500).join(",")}`,
      ).run();
    }
    expect(await archiveAuditLog(env, NOW)).toEqual({ rows: 2300, files: 2 });
    const { email } = await makeUser({ staffRole: "SUPER_ADMIN" });
    const rows = await lines("2026-03", await tokenFor(email));
    expect(rows).toHaveLength(2300);
    expect(rows[0].id).toBe("r00000");
    expect(rows.at(-1).id).toBe("r02299");
  });

  it("finishes a run cut short after the file, without a second file", async () => {
    await journalRow("2026-03-10T10:00:00Z");
    await archiveAuditLog(env, NOW);
    // As if the delete had not happened: the row is back, its file is there.
    const [file] = (await env.BACKUPS.list({ prefix: "audit/" })).objects;
    const object = await env.BACKUPS.get(file.key);
    const row = JSON.parse((await new Response(object!.body.pipeThrough(new DecompressionStream("gzip"))).text()).trim());
    await env.DB.prepare(
      `INSERT INTO "AuditLog" ("id","actorId","actorRole","action","entity","entityId","before","after","reason","ip","createdAt") VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
      .bind(row.id, row.actorId, row.actorRole, row.action, row.entity, row.entityId, row.before, row.after, row.reason, row.ip, row.createdAt)
      .run();

    expect(await archiveAuditLog(env, NOW)).toEqual({ rows: 1, files: 1 });
    expect(await count()).toBe(0);
    expect((await env.BACKUPS.list({ prefix: "audit/" })).objects).toHaveLength(1);
  });

  it("deletes nothing when the file there does not hold the same rows", async () => {
    await journalRow("2026-03-10T10:00:00Z");
    const row = await env.DB.prepare(`SELECT "id","createdAt" FROM "AuditLog"`).first<{ id: string; createdAt: string }>();
    await env.BACKUPS.put(`audit/2026-03/${row!.createdAt.replaceAll(":", "-")}_${row!.id}.jsonl.gz`, "not this");
    await expect(archiveAuditLog(env, NOW)).rejects.toThrow();
    expect(await count()).toBe(1);
  });

  it("is for super admins only", async () => {
    const { email } = await makeUser({ staffRole: "MODERATOR" });
    const res = await SELF.fetch("https://api.test/staff/audit/archives", { headers: { authorization: `Bearer ${await tokenFor(email)}` } });
    expect(res.status).toBe(403);
  });
});
