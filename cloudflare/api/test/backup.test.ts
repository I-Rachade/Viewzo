import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupDatabase, backupFiles, dumpDatabase } from "../src/backup";
import type { Env } from "../src/env";
import { prismaFor } from "../src/db";
import { makeUser } from "./helpers";

const at = (day: string, time = "03:00") => new Date(`${day}T${time}:00Z`);
const DAY = 24 * 3600 * 1000;

async function keys(bucket: R2Bucket, prefix = "") {
  return (await bucket.list({ prefix })).objects.map((o) => o.key);
}

async function unpacked(key: string) {
  const o = await env.BACKUPS.get(key);
  return new Response(o!.body.pipeThrough(new DecompressionStream("gzip"))).text();
}

beforeEach(async () => {
  for (const bucket of [env.FILES, env.BACKUPS]) {
    const all = await keys(bucket);
    if (all.length) await bucket.delete(all);
  }
});

describe("daily copy of the database", () => {
  it("puts everything back into an empty database, money and guards included", async () => {
    const { user } = await makeUser({ level: 2, balance: 5000 });
    const db = prismaFor(env);
    await db.user.update({
      where: { id: user.id },
      data: { firstName: "Séna d'Aného; -- \"x\"\nligne 2 😀", staffCountries: '["TG","BJ"]' },
    });
    // A withdrawal the guard would refuse today: old rows are never judged again.
    await env.DB.prepare(`UPDATE "Transaction" SET "availableAt" = '2999-01-01T00:00:00.000+00:00' WHERE "userId" = ?`)
      .bind(user.id)
      .run();
    await db.transaction.create({
      data: { userId: user.id, type: "PURCHASE" as never, amount: 0.1 + 0.2, status: "COMPLETED", availableAt: new Date() },
    }).catch(() => undefined);

    const before = await dumpDatabase(env.DB);
    expect(before.tables.User).toBeGreaterThan(0);
    expect(before.tables.d1_migrations).toBeGreaterThanOrEqual(3);
    expect(await backupDatabase(env, at("2026-12-25"))).toMatchObject({ rows: expect.any(Number) });

    const description = await (await env.BACKUPS.get("db/2026-12-25.json"))!.json<{ key: string; tables: object }>();
    const sql = await unpacked(description.key);

    // Everything is dropped, children first, then the file is played.
    const names = Object.keys(before.tables).reverse();
    await env.DB.batch(names.map((n) => env.DB.prepare(`DROP TABLE "${n}"`)));
    const { results: left } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'`,
    ).all();
    expect(left).toEqual([]);
    await env.DB.batch(statements(sql).map((s) => env.DB.prepare(s)));

    const after = await dumpDatabase(env.DB);
    expect(after.tables).toEqual(description.tables);
    // The report of the first copy is the only thing that came after the dump.
    expect(after.sql).toBe(sql);
    const back = await prismaFor(env).user.findUniqueOrThrow({ where: { id: user.id } });
    expect(back.firstName).toBe("Séna d'Aného; -- \"x\"\nligne 2 😀");

    // The wallet guard is back: nothing available, so nothing to withdraw.
    await expect(
      env.DB.prepare(
        `INSERT INTO "Transaction" ("id","userId","type","amount","status","availableAt","updatedAt")
         VALUES ('x', ?, 'WITHDRAWAL', -1000, 'PENDING', '2026-01-01T00:00:00.000+00:00', '2026-01-01T00:00:00.000+00:00')`,
      )
        .bind(user.id)
        .run(),
    ).rejects.toThrow("INSUFFICIENT_BALANCE");
  });

  it("makes one copy a day, after 2:00 UTC, and finishes one that was cut short", async () => {
    expect(await backupDatabase(env, at("2026-12-26", "01:50"))).toBe("later");
    // A run that stopped before its description.
    await env.BACKUPS.put("db/2026-12-26.sql.gz", "cut short");
    expect(await backupDatabase(env, at("2026-12-26"))).toMatchObject({ rows: expect.any(Number) });
    expect(await backupDatabase(env, at("2026-12-26", "03:10"))).toBe("done");
    const { key, sha256 } = await (await env.BACKUPS.get("db/2026-12-26.json"))!.json<{ key: string; sha256: string }>();
    expect(key).not.toBe("db/2026-12-26.sql.gz");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(await unpacked(key)));
    expect([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")).toBe(sha256);
    expect((await keys(env.BACKUPS, "db/")).length).toBe(3);
  });
});

describe("daily copy through the export of D1", () => {
  const withExport = () => ({ ...env, D1_EXPORT_TOKEN: "d1-token", CLOUDFLARE_ACCOUNT_ID: "acc", D1_DATABASE_ID: "db-id" }) as Env;
  const hexOf = async (bytes: Uint8Array) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

  afterEach(() => vi.restoreAllMocks());

  /** A fake Cloudflare: "active" on the first ask, then the file. */
  function cloudflare(dump: Uint8Array, polls = 1) {
    const asked: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://export.test/dump.sql") return new Response(dump);
      expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/d1/database/db-id/export");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer d1-token");
      asked.push(JSON.parse(String(init?.body)));
      const ready = asked.length > polls;
      return Response.json({
        success: true,
        result: ready
          ? { at_bookmark: "b1", status: "complete", signed_url: "https://export.test/dump.sql" }
          : { at_bookmark: "b1", status: "active" },
      });
    });
    return asked;
  }

  it("asks Cloudflare, comes back for the file, and keeps it gzipped with its description", async () => {
    const sql = [
      'PRAGMA defer_foreign_keys=TRUE;',
      'CREATE TABLE "User" ("id" TEXT);',
      `INSERT INTO "User" VALUES('a');`,
      `INSERT INTO "User" VALUES(replace('x\\ny','\\n',char(10)));`,
      'CREATE TABLE "Transaction" ("id" TEXT);',
      `INSERT INTO "Transaction" VALUES('t');`,
      `INSERT INTO d1_migrations VALUES(1,'0001_init.sql','2026-12-13');`,
      "",
    ].join("\n");
    const bytes = new TextEncoder().encode(sql);
    const asked = cloudflare(bytes);

    const e = withExport();
    expect(await backupDatabase(e, at("2026-12-27"))).toBe("exporting");
    expect(await env.BACKUPS.head("state/export.json")).not.toBeNull();
    expect(await backupDatabase(e, at("2026-12-27", "03:10"))).toMatchObject({ rows: 4, parts: 1 });
    expect(asked).toEqual([{ output_format: "polling" }, { output_format: "polling", current_bookmark: "b1" }]);

    const description = await (await env.BACKUPS.get("db/2026-12-27.json"))!.json<Record<string, unknown>>();
    expect(description).toMatchObject({
      key: "db/2026-12-27.sql.gz",
      bytes: bytes.length,
      sha256: await hexOf(bytes),
      tables: { User: 2, Transaction: 1, d1_migrations: 1 },
      source: "d1-export",
    });
    expect(await unpacked("db/2026-12-27.sql.gz")).toBe(sql);
    expect(await env.BACKUPS.head("state/export.json")).toBeNull();
    expect(await backupDatabase(e, at("2026-12-27", "03:20"))).toBe("done");
  });

  it("sends a large file in several parts, never whole in memory", async () => {
    // Random hex barely compresses: about 12 MB once gzipped, so two parts.
    const line = (i: number) => {
      const r = new Uint8Array(512);
      crypto.getRandomValues(r);
      return `INSERT INTO "Post" VALUES(${i},'${[...r].map((b) => b.toString(16).padStart(2, "0")).join("")}');\n`;
    };
    const lines: string[] = [];
    for (let i = 0; i < 24_000; i++) lines.push(line(i));
    const bytes = new TextEncoder().encode(lines.join(""));
    cloudflare(bytes, 0);

    const result = await backupDatabase(withExport(), at("2026-12-28"));
    expect(result).toMatchObject({ rows: 24_000 });
    expect((result as { parts: number }).parts).toBeGreaterThanOrEqual(2);
    const description = await (await env.BACKUPS.get("db/2026-12-28.json"))!.json<{ sha256: string; tables: object }>();
    expect(description.tables).toEqual({ Post: 24_000 });
    expect(description.sha256).toBe(await hexOf(bytes));
  });

  it("starts over the next run when Cloudflare reports an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ success: true, result: { status: "error", error: "Database locked" } }),
    );
    await env.BACKUPS.put("state/export.json", JSON.stringify({ day: "2026-12-29", bookmark: "old" }));
    await expect(backupDatabase(withExport(), at("2026-12-29"))).rejects.toThrow("Database locked");
    expect(await env.BACKUPS.head("state/export.json")).toBeNull();
    expect(await env.BACKUPS.head("db/2026-12-29.json")).toBeNull();
  });

  it("does not follow yesterday's bookmark", async () => {
    await env.BACKUPS.put("state/export.json", JSON.stringify({ day: "2026-12-29", bookmark: "old" }));
    const asked = cloudflare(new Uint8Array(), 5);
    expect(await backupDatabase(withExport(), at("2026-12-30"))).toBe("exporting");
    expect(asked).toEqual([{ output_format: "polling" }]);
  });
});

describe("daily copy of the files", () => {
  it("copies what is new, keeps a deleted file for 30 days, then drops it", async () => {
    await env.FILES.put("proofs/a.png", "aaa", { httpMetadata: { contentType: "image/png" } });
    await env.FILES.put("campaign/b.mp4", "bbbb");
    expect(await backupFiles(env, at("2026-12-01"))).toMatchObject({ copied: 2 });
    const copy = await env.BACKUPS.get("files/proofs/a.png");
    expect(copy!.httpMetadata?.contentType).toBe("image/png");
    expect(await copy!.text()).toBe("aaa");
    expect(await backupFiles(env, at("2026-12-01", "04:00"))).toBe("done");

    await env.FILES.delete("proofs/a.png");
    await env.FILES.put("shop/c.jpg", "c");
    expect(await backupFiles(env, at("2026-12-02"))).toMatchObject({ copied: 1, missing: 1, kept: 1 });
    expect(await keys(env.BACKUPS, "gone/")).toEqual(["gone/2026-12-02/proofs/a.png"]);

    const later = (days: number) => new Date(at("2026-12-02").getTime() + days * DAY);
    expect(await backupFiles(env, later(30))).toMatchObject({ removed: 0 });
    expect(await env.BACKUPS.head("files/proofs/a.png")).not.toBeNull();
    expect(await backupFiles(env, later(31))).toMatchObject({ removed: 1 });
    expect(await keys(env.BACKUPS, "files/")).toEqual(["files/campaign/b.mp4", "files/shop/c.jpg"]);
    expect(await keys(env.BACKUPS, "gone/")).toEqual([]);
  });

  it("forgets that a file was gone when it comes back", async () => {
    await env.FILES.put("proofs/a.png", "aaa");
    await backupFiles(env, at("2026-12-01"));
    await env.FILES.delete("proofs/a.png");
    await backupFiles(env, at("2026-12-02"));
    await env.FILES.put("proofs/a.png", "aaa");
    await backupFiles(env, at("2026-12-03"));
    expect(await keys(env.BACKUPS, "gone/")).toEqual([]);
  });

  it("goes on where it stopped when there is too much for one run, and says when many files vanish", async () => {
    const all = Array.from({ length: 25 }, (_, i) => `proofs/${String(i).padStart(2, "0")}.png`);
    await Promise.all(all.map((k) => env.FILES.put(k, k)));
    expect(await backupFiles(env, at("2026-12-01"), 10)).toMatchObject({ copied: 10, unfinished: true });
    expect(await backupFiles(env, at("2026-12-01", "03:10"), 10)).toMatchObject({ copied: 10, unfinished: true });
    expect(await backupFiles(env, at("2026-12-01", "03:20"), 10)).toEqual({ copied: 5, missing: 0, removed: 0, kept: 20 });
    expect((await keys(env.BACKUPS, "files/")).length).toBe(25);

    await env.FILES.delete(all.slice(0, 24));
    for (const t of ["03:00", "03:10", "03:20"]) await backupFiles(env, at("2026-12-02", t), 10);
    const alert = await prismaFor(env).opsAlert.findUniqueOrThrow({ where: { key: "backup.vanished" } });
    expect(alert.message).toContain("24 fichiers ont disparu");
    expect((await keys(env.BACKUPS, "files/")).length).toBe(25);
  });
});

/** The statements of a dump: a line that ends one, outside quotes and triggers. */
function statements(sql: string) {
  const out: string[] = [];
  let current = "";
  for (const line of sql.split("\n")) {
    current += (current ? "\n" : "") + line;
    const quotes = current.split("'").length - 1;
    const open = /^CREATE TRIGGER/.test(current) && !/\nEND;$/.test(current);
    if (current.endsWith(";") && quotes % 2 === 0 && !open) {
      out.push(current);
      current = "";
    }
  }
  return out;
}
