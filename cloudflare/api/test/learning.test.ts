import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { evalCases } from "../src/ai-eval";
import { dbDate } from "../src/db";
import type { Env } from "../src/env";
import { liveLearner, modelResult, type Guess } from "../src/learning/live-intent";
import { features, predict, trainNaiveBayes } from "../src/learning/naive-bayes";
import { forgetActive, journalStats, readState, recordDecisions, writeState } from "../src/learning/store";
import { calibrate, ceilingAllowed, isAudit, nextTier, NEVER, tierAfterCeiling } from "../src/learning/tiers";
import { keptAside, MIN_EXAMPLES, nightlyLearning, trainTask } from "../src/learning/train";
import { IntentClassifier, type CatalogEntry, type IntentResult, type LiveCommentIn } from "../src/live-intent";
import { feedD1 } from "../src/shards";
import { makeUser, tokenFor } from "./helpers";

const RULES = { target: 0.97, minSure: 500, coverageFor2: 0.8, daysFor2: 28, audit: 0.02 };
const now = new Date("2031-05-10T03:00:00Z");
const DAY = 24 * 3600 * 1000;

const examples = () => evalCases().map((c) => ({ text: c.text, label: c.intent }));

describe("classeur de texte", () => {
  it("apprend les intentions et dit à quel point il est sûr", () => {
    const model = trainNaiveBayes([...examples(), ...examples()]);
    const p = predict(model, "je prends le sac noir svp");
    expect(p.label).toBe("achat");
    expect(p.confidence).toBeGreaterThan(0.5);
    expect(predict(model, "c'est combien le pagne ?").label).toBe("question_prix");
    // A text always seen with one label, three times or more, comes from the memory.
    const memo = trainNaiveBayes([...examples(), ...examples(), ...examples()]);
    const remembered = predict(memo, "finalement non merci");
    expect(remembered).toEqual({ label: "annulation", confidence: 1, remembered: true });
  });

  it("lit les mots, les paires et les morceaux de mots, sans accents ni lettres répétées", () => {
    const f = features("Réservéééé 2 SACS 🔥");
    expect(f).toContain("w:reservee");
    expect(f).toContain("w:<n>");
    expect(f).toContain("b:<n>_sacs");
    expect(f).toContain("w:🔥");
    expect(f).toContain("c:^re");
    expect(features("   ")).toEqual(["vide"]);
  });

  it("met toujours un même texte du même côté (apprentissage ou test)", () => {
    expect(keptAside("Je prends le SAC")).toBe(keptAside("je prends le sac"));
    const aside = examples().filter((e) => keptAside(e.text)).length;
    expect(aside).toBeGreaterThan(examples().length * 0.1);
    expect(aside).toBeLessThan(examples().length * 0.35);
  });
});

describe("seuil de confiance et paliers", () => {
  it("choisit la confiance la plus basse qui garde la précision visée", () => {
    const scored = [
      ...Array.from({ length: 80 }, () => ({ confidence: 0.99, right: true })),
      ...Array.from({ length: 20 }, (_, i) => ({ confidence: 0.9, right: i < 19 })),
      ...Array.from({ length: 50 }, (_, i) => ({ confidence: 0.6, right: i < 25 })),
    ];
    const cal = calibrate(scored, 0.97);
    expect(cal.threshold).toBe(0.9);
    expect(cal.coverage).toBeCloseTo(100 / 150);
    expect(cal.precision).toBeCloseTo(99 / 100);
    // Too few sure answers: never sure.
    expect(calibrate(scored.slice(0, 30), 0.97).threshold).toBe(NEVER);
  });

  it("monte, redescend et respecte le plafond ; le palier 3 reste un choix humain", () => {
    const at0 = { tier: 0, ceiling: 2, tierSince: new Date(now.getTime() - DAY) };
    expect(nextTier(at0, { sure: 499, sureRight: 499, coverage: 0.9 }, RULES, now)).toBeNull();
    expect(nextTier(at0, { sure: 600, sureRight: 590, coverage: 0.9 }, RULES, now)?.tier).toBe(1);
    expect(nextTier({ ...at0, ceiling: 0 }, { sure: 600, sureRight: 600, coverage: 1 }, RULES, now)).toBeNull();
    const at1 = { tier: 1, ceiling: 2, tierSince: new Date(now.getTime() - 10 * DAY) };
    // Tier 2 waits 28 days at tier 1.
    expect(nextTier(at1, { sure: 900, sureRight: 895, coverage: 0.9 }, RULES, now)).toBeNull();
    const held = { ...at1, tierSince: new Date(now.getTime() - 30 * DAY) };
    expect(nextTier(held, { sure: 900, sureRight: 895, coverage: 0.9 }, RULES, now)?.tier).toBe(2);
    expect(nextTier(held, { sure: 900, sureRight: 895, coverage: 0.5 }, RULES, now)).toBeNull();
    // A drop sends it back one tier.
    expect(nextTier({ ...held, tier: 2 }, { sure: 200, sureRight: 180, coverage: 0.9 }, RULES, now)?.tier).toBe(1);
    // Never up to 3 by itself.
    expect(nextTier({ ...held, tier: 2, ceiling: 3 }, { sure: 900, sureRight: 900, coverage: 1 }, RULES, now)).toBeNull();
    // A ceiling lowered under the tier applies.
    expect(nextTier({ ...held, tier: 2, ceiling: 1 }, { sure: 0, sureRight: 0, coverage: 0 }, RULES, now)?.tier).toBe(1);
    expect(ceilingAllowed(at0, 3)).toMatch(/palier 2/);
    expect(ceilingAllowed({ ...at0, tier: 2 }, 3)).toBeNull();
    expect(ceilingAllowed(at0, 4)).not.toBeNull();
    expect(tierAfterCeiling({ ...at0, tier: 2 }, 3)).toBe(3);
    expect(tierAfterCeiling({ ...at0, tier: 2 }, 0)).toBe(0);
    expect(isAudit(RULES, 1, 0.01)).toBe(true);
    expect(isAudit(RULES, 1, 0.5)).toBe(false);
    expect(isAudit(RULES, 0, 0.01)).toBe(false);
    expect(isAudit(RULES, 3, 0.01)).toBe(false);
  });
});

describe("ce que le modèle prend dans un live, selon le palier", () => {
  const catalog: CatalogEntry[] = [
    { id: "p1", nom: "Sac noir", prix: 4500, stock_restant: 3 },
    { id: "p2", nom: "Pagne wax", prix: 6000 },
    { id: "p3", nom: "Montre dorée", prix: 9000, stock_restant: 0 },
  ];
  const c = (text: string): LiveCommentIn => ({ id: "c1", user: "ama", nickname: "Ama", text, at: 0 });
  const g = (label: string, confidence = 0.99): Guess => ({ label, confidence, remembered: false, version: 1 });

  it("rien au palier 0 ni sous le seuil", () => {
    expect(modelResult(0, 0.9, c("bonsoir"), g("autre"), catalog)).toBeNull();
    expect(modelResult(1, 0.9, c("bonsoir"), g("autre", 0.8), catalog)).toBeNull();
  });

  it("palier 1 : les bavardages, et le prix d'un produit de la liste", () => {
    expect(modelResult(1, 0.9, c("bonsoir"), g("autre"), catalog)).toMatchObject({ intent: "autre", reply: null, by: "modèle" });
    expect(modelResult(1, 0.9, c("le sac noir c'est combien"), g("question_prix"), catalog)?.reply).toBe("@ama Sac noir : 4\u00a0500\u00a0F");
    // Unknown product, stock question, purchase: still the AI.
    expect(modelResult(1, 0.9, c("la robe c'est combien"), g("question_prix"), catalog)).toBeNull();
    expect(modelResult(1, 0.9, c("il reste le sac noir ?"), g("question_produit"), catalog)).toBeNull();
    expect(modelResult(1, 0.9, c("je prends le sac noir"), g("achat"), catalog)).toBeNull();
  });

  it("palier 2 : le stock et les achats simples, jamais ceux qui demandent le contexte", () => {
    expect(modelResult(2, 0.9, c("il reste le sac noir ?"), g("question_produit"), catalog)?.reply).toBe("@ama Sac noir est disponible (encore 3)");
    expect(modelResult(2, 0.9, c("la montre dorée dispo ?"), g("question_produit"), catalog)?.reply).toBe("@ama Montre dorée est épuisé pour ce live");
    expect(modelResult(2, 0.9, c("je prends le pagne wax"), g("achat"), catalog)).toMatchObject({ intent: "achat", reply: null });
    expect(modelResult(2, 0.9, c("je prends le pagne wax en bleu"), g("achat"), catalog)).toBeNull();
    expect(modelResult(2, 0.9, c("moi aussi le pagne wax"), g("achat"), catalog)).toBeNull();
    expect(modelResult(2, 0.9, c("je prends la montre dorée"), g("achat"), catalog)).toBeNull();
    expect(modelResult(2, 0.9, c("vous livrez ?"), g("question_livraison"), catalog)).toBeNull();
  });

  it("palier 3 : tout ce dont il est sûr", () => {
    expect(modelResult(3, 0.9, c("vous livrez ?"), g("question_livraison"), catalog)).toMatchObject({ intent: "question_livraison" });
  });
});

const d1 = () => feedD1(env);

async function resetLearning() {
  forgetActive();
  await d1().batch([
    d1().prepare(`DELETE FROM "LearnedModel"`),
    d1().prepare(`DELETE FROM "LearningState"`),
    d1().prepare(`DELETE FROM "LearnedDecision"`),
    d1().prepare(`DELETE FROM "LiveComment" WHERE "liveId" = 'learning-test'`),
  ]);
}

let liveReady = false;
async function seedLive() {
  if (liveReady) return;
  const { user } = await makeUser();
  const at = dbDate(now);
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO "LiveSale" ("id", "sellerId", "title", "startsAt", "updatedAt") VALUES ('learning-test', ?, 'Test', ?, ?)`).bind(user.id, at, at),
    env.DB.prepare(`INSERT OR IGNORE INTO "LiveSession" ("id", "liveId", "tiktokUsername", "updatedAt") VALUES ('learning-session', 'learning-test', 'test', ?)`).bind(at),
  ]);
  liveReady = true;
}

async function seedComments(times: number, at = new Date(now.getTime() - DAY)) {
  await seedLive();
  const rows = Array.from({ length: times }, () => evalCases()).flat();
  for (let i = 0; i < rows.length; i += 50) {
    await d1().batch(
      rows.slice(i, i + 50).map((r, j) =>
        d1()
          .prepare(
            `INSERT INTO "LiveComment" ("id", "liveId", "sessionId", "externalId", "tiktokUser", "nickname", "text", "intent", "by", "at")
             VALUES (?, 'learning-test', 'learning-session', ?, 'u', 'U', ?, ?, 'IA', ?)`,
          )
          .bind(crypto.randomUUID(), `e${i + j}`, r.text, r.intent, dbDate(at)),
      ),
    );
  }
  return rows.length;
}

describe("entraînement de nuit", () => {
  beforeEach(resetLearning);

  it("attend d'avoir assez d'exemples", async () => {
    const r = await trainTask(env as Env, "live-intent", now);
    expect(r.version).toBeUndefined();
    expect(r.note).toMatch(`sur ${MIN_EXAMPLES}`);
    expect((await readState(env as Env, "live-intent")).trainedAt).not.toBeNull();
  });

  it("apprend des commentaires lus par l'IA, garde la version et la remplace seulement si elle fait aussi bien", async () => {
    await seedComments(2);
    // Comments read by the keywords or by the model are not examples.
    await d1()
      .prepare(
        `INSERT INTO "LiveComment" ("id", "liveId", "sessionId", "externalId", "tiktokUser", "nickname", "text", "intent", "by", "at")
         VALUES (?, 'learning-test', 'learning-session', 'k1', 'u', 'U', 'ceci vient des mots-clés', 'achat', 'mots-clés', ?)`,
      )
      .bind(crypto.randomUUID(), dbDate(now))
      .run();
    const first = await trainTask(env as Env, "live-intent", now);
    expect(first.examples).toBe(evalCases().length * 2);
    expect(first).toMatchObject({ version: 1, kept: true, tier: 0 });
    expect(first.accuracy).toBeGreaterThan(0.6);
    const state = await readState(env as Env, "live-intent");
    expect(state.activeVersion).toBe(1);
    const second = await trainTask(env as Env, "live-intent", new Date(now.getTime() + DAY));
    expect(second).toMatchObject({ version: 2, kept: true });
    const versions = await d1().prepare(`SELECT "version", "status", length("weights") AS size FROM "LearnedModel" ORDER BY "version"`).all();
    expect(versions.results).toEqual([
      { version: 1, status: "RETIRED", size: 2 },
      { version: 2, status: "ACTIVE", size: expect.any(Number) },
    ]);
    expect((versions.results[1] as { size: number }).size).toBeGreaterThan(1000);
  });

  it("passe au palier 1 quand les vrais lives prouvent la précision, et prévient l'équipe s'il redescend", async () => {
    await seedComments(2);
    await trainTask(env as Env, "live-intent", now);
    const rows = Array.from({ length: 600 }, (_, i) => ({
      key: `k${i}`,
      modelVersion: 1,
      modelAnswer: "autre",
      confidence: 1,
      aiAnswer: i < 590 ? "autre" : "achat",
      chosen: "ai" as const,
    }));
    for (let i = 0; i < rows.length; i += 50) await recordDecisions(env as Env, "live-intent", rows.slice(i, i + 50), now);
    const up = await trainTask(env as Env, "live-intent", new Date(now.getTime() + 3600_000));
    expect(up.tier).toBe(1);
    expect(up.note).toMatch(/Palier 0 → 1/);
    // Then the model gets worse.
    await d1().prepare(`DELETE FROM "LearnedDecision"`).run();
    const bad = rows.slice(0, 150).map((r, i) => ({ ...r, aiAnswer: i < 120 ? "autre" : "achat" }));
    for (let i = 0; i < bad.length; i += 50) await recordDecisions(env as Env, "live-intent", bad.slice(i, i + 50), now);
    const down = await trainTask(env as Env, "live-intent", new Date(now.getTime() + 2 * 3600_000));
    expect(down.tier).toBe(0);
    const alert = await d1().prepare(`SELECT "message" FROM "OpsAlert" WHERE "key" = 'apprentissage.live-intent.baisse'`).first<{ message: string }>();
    expect(alert?.message).toMatch(/retour au palier 0/);
  });

  it("tourne la nuit vers 03:00 UTC seulement, et oublie le journal de plus de 90 jours", async () => {
    expect(await nightlyLearning(env as Env, new Date("2031-05-10T14:00:00Z"))).toBe("not now");
    await recordDecisions(env as Env, "live-intent", [{ key: "old", modelVersion: null, modelAnswer: null, confidence: null, aiAnswer: "autre", chosen: "ai" }], new Date(now.getTime() - 100 * DAY));
    expect(await nightlyLearning(env as Env, now)).toMatch(/live-intent: palier 0.*1 décisions oubliées/);
  });
});

// A fake Claude that answers "autre" for every comment it is sent, and remembers them.
function fakeClaude() {
  const seen: string[] = [];
  return {
    seen,
    client: {
      beta: {
        messages: {
          create: async (req: { messages: { content: { text: string }[] }[] }) => {
            const text = req.messages[0].content.map((b) => b.text).join("\n");
            const batch = JSON.parse(text.slice(text.lastIndexOf("Commentaires à analyser (JSON) :\n") + 33)) as { id: string; texte: string }[];
            seen.push(...batch.map((b) => b.texte));
            return {
              stop_reason: "end_turn",
              usage: { input_tokens: 100, output_tokens: 50 },
              content: [{ type: "text", text: JSON.stringify({ results: batch.map(({ id }) => ({ id, intent: "autre", cart_changed: false, cart: [], reply: null })) }) }],
            };
          },
        },
      },
    },
  };
}

function reader(client: ReturnType<typeof fakeClaude>["client"], out: IntentResult[], random = () => 0.5) {
  return new IntentClassifier({
    client: client as never,
    model: "claude-sonnet-5-6",
    batchMs: 1,
    getCatalog: async () => [{ id: "p1", nom: "Sac noir", prix: 4500 }],
    getCustomers: async () => [],
    onResult: async (_c, r) => void out.push(r),
    learner: liveLearner(env as Env, random),
  });
}

const comment = (id: string, text: string): LiveCommentIn => ({ id, user: `u${id}`, nickname: "N", text, at: Date.now() });

describe("le modèle dans un live", () => {
  beforeEach(async () => {
    await resetLearning();
    await seedComments(3);
    await trainTask(env as Env, "live-intent", now);
    forgetActive();
  });

  it("palier 0 : l'IA lit tout, le modèle répond en silence dans le journal", async () => {
    const claude = fakeClaude();
    const out: IntentResult[] = [];
    const r = reader(claude.client, out);
    r.add(comment("1", "bonsoir tout le monde"));
    r.add(comment("2", "je prends le sac noir"));
    await r.stop();
    expect(claude.seen).toEqual(["bonsoir tout le monde", "je prends le sac noir"]);
    expect(out.every((o) => o.by === "IA")).toBe(true);
    const journal = await d1().prepare(`SELECT "key", "modelAnswer", "aiAnswer", "chosen" FROM "LearnedDecision" ORDER BY "key"`).all();
    expect(journal.results).toEqual([
      { key: "1", modelAnswer: expect.any(String), aiAnswer: "autre", chosen: "ai" },
      { key: "2", modelAnswer: "achat", aiAnswer: "autre", chosen: "ai" },
    ]);
    const stats = await journalStats(env as Env, "live-intent", new Date(Date.now() - DAY), 0);
    expect(stats).toMatchObject({ total: 2, byAi: 2, compared: 2 });
  });

  it("palier 1 : ce dont il est sûr ne part plus à l'IA, sauf le contrôle au hasard", async () => {
    await writeState(env as Env, "live-intent", { tier: 1 });
    await d1().prepare(`UPDATE "LearnedModel" SET "threshold" = 0.5 WHERE "status" = 'ACTIVE'`).run();
    forgetActive();
    const claude = fakeClaude();
    const out: IntentResult[] = [];
    const r = reader(claude.client, out);
    // In the memory (seen 3 times, always "annulation"): but only "autre" and prices are taken at tier 1.
    r.add(comment("1", "finalement non merci"));
    r.add(comment("2", "prix de le sac noir svp"));
    await r.stop();
    expect(claude.seen).toEqual(["finalement non merci"]);
    expect(out.find((o) => o.id === "2")).toMatchObject({ by: "modèle", intent: "question_prix", reply: "@u2 Sac noir : 4\u00a0500\u00a0F" });
    const chosen = await d1().prepare(`SELECT "key", "chosen", "audit" FROM "LearnedDecision" ORDER BY "key"`).all();
    expect(chosen.results).toEqual([
      { key: "1", chosen: "ai", audit: 0 },
      { key: "2", chosen: "model", audit: 0 },
    ]);
    // Drawn for the check: it goes to the AI although the model was sure.
    await d1().prepare(`DELETE FROM "LearnedDecision"`).run();
    const audited = fakeClaude();
    const r2 = reader(audited.client, [], () => 0.001);
    r2.add(comment("3", "prix de le sac noir svp"));
    await r2.stop();
    expect(audited.seen).toEqual(["prix de le sac noir svp"]);
    expect(await d1().prepare(`SELECT "chosen", "audit" FROM "LearnedDecision"`).first()).toEqual({ chosen: "ai", audit: 1 });
  });

  it("palier 3 : plus d'IA, les mots-clés lisent ce dont il n'est pas sûr", async () => {
    await writeState(env as Env, "live-intent", { tier: 3, ceiling: 3 });
    await d1().prepare(`UPDATE "LearnedModel" SET "threshold" = 1.01 WHERE "status" = 'ACTIVE'`).run();
    forgetActive();
    const claude = fakeClaude();
    const out: IntentResult[] = [];
    const r = reader(claude.client, out);
    r.add(comment("1", "je prends le sac noir"));
    await r.stop();
    expect(claude.seen).toEqual([]);
    expect(out[0]).toMatchObject({ by: "mots-clés", intent: "achat" });
  });
});

describe("back-office Apprentissage", () => {
  beforeEach(resetLearning);

  it("réservé aux super admins ; montre le palier et règle le plafond", async () => {
    const { email: adminEmail } = await makeUser({ staffRole: "SUPER_ADMIN" });
    const { email: modEmail } = await makeUser({ staffRole: "MODERATOR" });
    const admin = { authorization: `Bearer ${await tokenFor(adminEmail)}`, "content-type": "application/json" };
    const mod = { authorization: `Bearer ${await tokenFor(modEmail)}` };
    expect((await SELF.fetch("https://api.test/staff/learning", { headers: mod })).status).toBe(403);

    const res = await SELF.fetch("https://api.test/staff/learning", { headers: admin });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tasks: { key: string; tier: number; ceiling: number; model: unknown }[] };
    expect(body.tasks[0]).toMatchObject({ key: "live-intent", tier: 0, ceiling: 2, model: null });

    const three = await SELF.fetch("https://api.test/staff/learning/live-intent/ceiling", { method: "PUT", headers: admin, body: JSON.stringify({ ceiling: 3 }) });
    expect(three.status).toBe(400);

    await writeState(env as Env, "live-intent", { tier: 2 });
    const down = await SELF.fetch("https://api.test/staff/learning/live-intent/ceiling", { method: "PUT", headers: admin, body: JSON.stringify({ ceiling: 1 }) });
    expect(down.status).toBe(200);
    expect(await down.json()).toMatchObject({ tier: 1, ceiling: 1 });
    const logged = await env.DB.prepare(`SELECT "after" FROM "AuditLog" WHERE "action" = 'learning.ceiling' ORDER BY "createdAt" DESC`).first<{ after: string }>();
    expect(JSON.parse(logged!.after)).toEqual({ ceiling: 1, tier: 1 });

    await seedComments(2);
    const trained = await SELF.fetch("https://api.test/staff/learning/live-intent/train", { method: "POST", headers: admin });
    expect(trained.status).toBe(200);
    expect(await trained.json()).toMatchObject({ result: { version: 1, kept: true }, task: { model: { version: 1 } } });
  });
});
