import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { evalCases, runAskedEval, scoreModel } from "../src/ai-eval";
import type { Env } from "../src/env";
import { feedD1 } from "../src/shards";

// A fake Claude that gives every comment the expected answer.
function perfectClient() {
  const cases = evalCases();
  return {
    beta: {
      messages: {
        create: async (req: { messages: { content: { text: string }[] }[] }) => {
          const text = req.messages[0].content.map((b) => b.text).join("\n");
          const batch = JSON.parse(text.slice(text.lastIndexOf("Commentaires à analyser (JSON) :\n") + 33)) as { id: string }[];
          return {
            stop_reason: "end_turn",
            usage: { input_tokens: 2_000, output_tokens: 500 },
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  results: batch.map(({ id }) => {
                    const c = cases[Number(id.slice(1))];
                    const cart = c.product ? [{ product_id: c.product, product: c.product, quantity: 1, variant: null }] : [];
                    return { id, intent: c.intent, cart_changed: cart.length > 0, cart, reply: null };
                  }),
                }),
              },
            ],
          };
        },
      },
    },
  };
}

describe("contrôle de qualité des modèles (bêta)", () => {
  it("note chaque modèle sur les mêmes commentaires, coût compris", async () => {
    expect(evalCases().length).toBeGreaterThanOrEqual(200);
    const perfect = await scoreModel(perfectClient() as never, "claude-haiku-5-5");
    expect(perfect).toMatchObject({ intent: 100, cart: 100, errors: 0 });
    expect(perfect.costUsd).toBeGreaterThan(0);
    const keywords = await scoreModel(null, "mots-clés");
    expect(keywords.intent).toBeLessThan(100);
    expect(keywords.costUsd).toBe(0);
  });

  it("ne tourne que sur la bêta, une demande à la fois", async () => {
    const db = feedD1(env);
    await db.prepare(`INSERT INTO "AiEval" ("id", "models", "status") VALUES ('t1', 'claude-haiku-5-5, pas un modèle;', 'asked')`).run();
    expect(await runAskedEval({ ...env, ENVIRONMENT: "production" } as Env, new Date(), perfectClient() as never)).toBe("off");
    const out = await runAskedEval({ ...env, ENVIRONMENT: "beta" } as Env, new Date(), perfectClient() as never);
    expect(out).toContain("claude-haiku-5-5: 100 %");
    const row = await db.prepare(`SELECT "status", "result" FROM "AiEval" WHERE "id" = 't1'`).first<{ status: string; result: string }>();
    expect(row?.status).toBe("done");
    expect((JSON.parse(row!.result) as { model: string }[]).map((s) => s.model)).toEqual(["mots-clés", "claude-haiku-5-5"]);
    expect(await runAskedEval({ ...env, ENVIRONMENT: "beta" } as Env, new Date(), perfectClient() as never)).toBe("none");
  });
});
