import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { aiAllowed, capMicros, costMicros, forgetAiTotal, recordAiUsage } from "../src/ai-budget";
import type { Env } from "../src/env";
import { feedD1 } from "../src/shards";

const now = new Date("2031-03-15T10:00:00Z");
const withCap = (usd: string) => ({ ...env, AI_MONTHLY_CAP_USD: usd }) as Env;
const alert = (key: string) => feedD1(env).prepare(`SELECT "key" FROM "OpsAlert" WHERE "key" = ?`).bind(key).first();

describe("plafond mensuel de l'IA", () => {
  beforeEach(async () => {
    forgetAiTotal();
    await feedD1(env).prepare(`DELETE FROM "AiUsage" WHERE "month" = '2031-03'`).run();
    await feedD1(env).prepare(`DELETE FROM "OpsAlert" WHERE "key" LIKE 'ia.%'`).run();
  });

  it("compte le prix de chaque modèle, cache compris", () => {
    // Haiku 5.5: 0.10 $ in, 0.50 $ out per million tokens.
    expect(costMicros("claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(600_000);
    // Opus: 4 $ in, 20 $ out; cache reads 10 %, cache writes 125 %.
    expect(costMicros("claude-opus-5-5", { input_tokens: 1_000, output_tokens: 500, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 2_000 })).toBe(
      4_000 + 10_000 + 4_000 + 10_000,
    );
    // An unknown model counts at the Opus price.
    expect(costMicros("claude-nouveau", { output_tokens: 1_000 })).toBe(20_000);
  });

  it("300 $ par défaut, 0 coupe l'IA", async () => {
    expect(capMicros({})).toBe(300_000_000);
    expect(capMicros({ AI_MONTHLY_CAP_USD: "abc" })).toBe(300_000_000);
    expect(await aiAllowed(withCap("0"), "capture", now)).toBe(false);
  });

  it("prévient à 80 %, puis bascule sans IA à 100 %, jusqu'au mois suivant", async () => {
    const e = withCap("1"); // 1 $
    expect(await aiAllowed(e, "live-intent", now)).toBe(true);
    // 0.70 $ of Opus output, then 0.20 $: crosses 80 %.
    await recordAiUsage(e, "live-intent", "claude-opus-5-5", { output_tokens: 35_000 }, now);
    expect(await alert("ia.plafond80.2031-03")).toBeNull();
    await recordAiUsage(e, "brand-replies", "claude-opus-5-5", { output_tokens: 10_000 }, now);
    expect(await alert("ia.plafond80.2031-03")).not.toBeNull();
    expect(await aiAllowed(e, "live-intent", now)).toBe(true);
    await recordAiUsage(e, "live-intent", "claude-opus-5-5", { output_tokens: 5_000 }, now);
    expect(await aiAllowed(e, "live-intent", now)).toBe(false);
    expect(await alert("ia.plafond.2031-03")).not.toBeNull();
    // Another Worker, without the kept total, reads the same from the base.
    forgetAiTotal();
    expect(await aiAllowed(e, "capture", now)).toBe(false);
    expect(await aiAllowed(e, "capture", new Date("2031-04-01T00:00:00Z"))).toBe(true);
    const rows = await feedD1(env).prepare(`SELECT "feature", "calls", "outputTokens", "costMicros" FROM "AiUsage" WHERE "month" = '2031-03' ORDER BY "feature"`).all();
    expect(rows.results).toEqual([
      { feature: "brand-replies", calls: 1, outputTokens: 10_000, costMicros: 200_000 },
      { feature: "live-intent", calls: 2, outputTokens: 40_000, costMicros: 800_000 },
    ]);
  });
});
