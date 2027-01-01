import { describe, expect, it } from "vitest";
import { accountVerdict, detectBreakout, healthScore, median, type JudgedPost } from "../src/brand-health";
import {
  brandPostCharge,
  countedViews,
  creatorPostPay,
  DEFAULT_CREATOR_RATES,
  estimateCreatorPay,
  estimateDue,
  isEarningClosed,
  regularityBonus,
} from "../src/brand-pay";
import { handleFromUrl, precheck, type PrecheckInput } from "../src/brand-precheck";
import { compareViews, parseReading, readCapture } from "../src/capture-reading";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const GROWTH = DEFAULT_CREATOR_RATES.GROWTH;
const TRIAL = DEFAULT_CREATOR_RATES.TRIAL;

describe("72 · gains sur 30 jours", () => {
  const pub = new Date("2027-01-01T10:00:00Z");

  it("garde la plus haute lecture des 30 jours et ignore la suite", () => {
    const readings = [
      { views: 800, takenAt: new Date(pub.getTime() + DAY) },
      { views: 2_400, takenAt: new Date(pub.getTime() + 29 * DAY) },
      { views: 2_300, takenAt: new Date(pub.getTime() + 29.5 * DAY) },
      { views: 9_000, takenAt: new Date(pub.getTime() + 31 * DAY) },
      { views: 5_000, takenAt: new Date(pub.getTime() - HOUR) },
    ];
    expect(countedViews(readings, pub)).toBe(2_400);
  });

  it("ne paie jamais sur un chiffre lu par l'IA sur une capture", () => {
    const readings = [
      { views: 50_000, takenAt: new Date(pub.getTime() + HOUR), source: "AI" },
      { views: 1_200, takenAt: new Date(pub.getTime() + 2 * HOUR), source: "API" },
    ];
    expect(countedViews(readings, pub)).toBe(1_200);
    expect(countedViews([readings[0]], pub)).toBe(0);
  });

  it("ferme la publication au jour 30 pile", () => {
    expect(isEarningClosed(pub, new Date(pub.getTime() + 30 * DAY - 1))).toBe(false);
    expect(isEarningClosed(pub, new Date(pub.getTime() + 30 * DAY))).toBe(true);
  });

  it("paie 400 à l'heure, 200 en retard, 150 pour 1 000 vues, sans plafond sauf réglage", () => {
    expect(creatorPostPay({ views: 0, late: false }, GROWTH)).toEqual({ base: 400, viewBonus: 0, total: 400 });
    expect(creatorPostPay({ views: 1_500, late: true }, GROWTH)).toEqual({ base: 200, viewBonus: 225, total: 425 });
    expect(creatorPostPay({ views: 999, late: false }, TRIAL)).toEqual({ base: 400, viewBonus: 149, total: 549 });
    expect(creatorPostPay({ views: 5_000_000, late: false }, GROWTH).viewBonus).toBe(750_000);
    expect(creatorPostPay({ views: 5_000_000, late: false }, { ...GROWTH, viewBonusCap: 15_000 }).viewBonus).toBe(15_000);
  });

  it("donne le bonus réglé seulement si tout le mois est à l'heure, 0 par défaut", () => {
    expect(regularityBonus([{ late: false, pay: 400 }, { late: false, pay: 625 }], GROWTH)).toBe(0);
    const ten = { ...GROWTH, regularityBonusPercent: 10 };
    expect(regularityBonus([{ late: false, pay: 400 }, { late: false, pay: 625 }], ten)).toBe(102);
    expect(regularityBonus([{ late: false, pay: 400 }, { late: true, pay: 200 }], ten)).toBe(0);
    expect(regularityBonus([], GROWTH)).toBe(0);
  });

  it("facture 800 + 400 pour 1 000 vues en Essai, les vues au-delà de 3 000 en Croissance", () => {
    expect(brandPostCharge("TRIAL", 1_500)).toBe(1_400);
    expect(brandPostCharge("GROWTH", 3_000)).toBe(0);
    expect(brandPostCharge("GROWTH", 4_500)).toBe(600);
    expect(brandPostCharge("TRIAL", 1_000, { post: 960, per1000: 480, includedViews: 0, viewsCap: null })).toBe(1_440);
  });

  it("ne fait jamais perdre d'argent sur les vues : la marque paie plus que le bonus au-delà du forfait", () => {
    for (const views of [0, 3_000, 4_400, 10_000, 1_000_000]) {
      const pay = creatorPostPay({ views, late: false }, GROWTH).total;
      expect(1_333 + brandPostCharge("GROWTH", views) - pay).toBeGreaterThan(0);
    }
  });
});

describe("74 · gains rafraîchis chaque heure", () => {
  const pub = new Date("2027-01-01T10:00:00Z");
  it("recalcule au bout d'une heure, puis plus après le jour 30", () => {
    const now = new Date(pub.getTime() + 5 * HOUR);
    expect(estimateDue(null, pub, now)).toBe(true);
    expect(estimateDue(new Date(now.getTime() - 59 * 60_000), pub, now)).toBe(false);
    expect(estimateDue(new Date(now.getTime() - HOUR), pub, now)).toBe(true);
    const after = new Date(pub.getTime() + 31 * DAY);
    expect(estimateDue(new Date(pub.getTime() + 30 * DAY), pub, after)).toBe(false);
    expect(estimateDue(new Date(pub.getTime() + 29 * DAY), pub, after)).toBe(true);
  });
  it("montre le gain estimé avec les vues du moment", () => {
    const e = estimateCreatorPay(
      { readings: [{ views: 3_210, takenAt: new Date(pub.getTime() + 2 * HOUR) }], publishedAt: pub, late: false },
      GROWTH,
      new Date(pub.getTime() + 3 * HOUR),
    );
    expect(e).toMatchObject({ views: 3_210, base: 400, viewBonus: 481, total: 881, closed: false });
  });
});

describe("76 · détecteur de percées", () => {
  it("alerte au-delà de 3 fois la médiane et 1 000 vues", () => {
    expect(median([100, 300, 200])).toBe(200);
    expect(median([100, 200, 300, 400])).toBe(250);
    expect(detectBreakout(1_200, [300, 350, 400])?.ratio).toBe(3.4);
    expect(detectBreakout(1_000, [300, 350, 400])).toBeNull();
    expect(detectBreakout(900, [100, 100, 100])).toBeNull();
    expect(detectBreakout(50_000, [100, 100])).toBeNull();
  });
});

describe("77 · score de santé", () => {
  it("note sur 100 avec vues, retards, fraude, réseau", () => {
    const perfect = healthScore({ medianViews: 3_000, targetViews: 1_500, posts: 20, latePosts: 0, fraudAlerts: 0, networkWarnings: 0, networkBlocks: 0 });
    expect(perfect).toMatchObject({ score: 100, color: "GREEN" });
    const mid = healthScore({ medianViews: 750, targetViews: 1_500, posts: 20, latePosts: 5, fraudAlerts: 1, networkWarnings: 1, networkBlocks: 0 });
    expect(mid.parts).toEqual({ views: 20, punctuality: 15, fraud: 10, network: 10 });
    expect(mid).toMatchObject({ score: 55, color: "ORANGE" });
    const bad = healthScore({ medianViews: 0, targetViews: 1_500, posts: 4, latePosts: 4, fraudAlerts: 3, networkWarnings: 0, networkBlocks: 1 });
    expect(bad).toMatchObject({ score: 0, color: "RED" });
  });
});

describe("78 · pauses et garanties", () => {
  const p = (id: string, views: number, creatorFault = false, charge = 350): JudgedPost => ({ id, views, creatorFault, charge });

  it("met en pause après 2 publications sous 50 vues", () => {
    expect(accountVerdict([p("a", 500), p("b", 40), p("c", 12)])).toMatchObject({ action: "PAUSE", postIds: ["b", "c"] });
    expect(accountVerdict([p("a", 40), p("b", 50)])).toEqual({ action: "NONE" });
  });

  it("garantit après 3 sous 100 sans faute et rend les crédits", () => {
    const v = accountVerdict([p("a", 99, false, 380), p("b", 60, false, 374), p("c", 0, false, 350)]);
    expect(v).toMatchObject({ action: "GUARANTEE", postIds: ["a", "b", "c"], refund: 1_104 });
  });

  it("remplace le créateur, sans garantie, s'il est en faute", () => {
    expect(accountVerdict([p("a", 10), p("b", 10, true), p("c", 10)])).toMatchObject({ action: "REPLACE_CREATOR" });
  });
});

describe("71 · contrôle automatique", () => {
  const base: PrecheckInput = {
    network: "TIKTOK",
    handle: "@kiosque.kara",
    postUrl: "https://www.tiktok.com/@kiosque.kara/video/7300000000000000000",
    windowStart: new Date("2027-01-01T11:00:00Z"),
    windowEnd: new Date("2027-01-01T14:00:00Z"),
    publishedAt: new Date("2027-01-01T12:00:00Z"),
    brandedContentDeclared: true,
    read: { partnerMention: true, brandedLabel: true, handle: "kiosque.kara" },
    duplicateImage: false,
    riskScore: 0,
  };

  it("lit le compte dans le lien quand le réseau l'y met", () => {
    expect(handleFromUrl("TIKTOK", base.postUrl!)).toBe("kiosque.kara");
    expect(handleFromUrl("X", "https://x.com/Kiosque/status/1")).toBe("kiosque");
    expect(handleFromUrl("THREADS", "https://www.threads.net/@abc/post/x")).toBe("abc");
    expect(handleFromUrl("INSTAGRAM", "https://www.instagram.com/reel/xyz/")).toBeNull();
  });

  it("vert quand tout va", () => {
    expect(precheck(base)).toMatchObject({ color: "GREEN", late: false });
  });

  it("orange et en retard après la fenêtre", () => {
    const r = precheck({ ...base, publishedAt: new Date("2027-01-01T15:30:00Z") });
    expect(r).toMatchObject({ color: "ORANGE", late: true });
    expect(r.checks.find((c) => c.code === "TIME")?.message).toBe("Publié 1 h 30 après la fin de la fenêtre");
  });

  it("rouge : mauvais compte, mention absente, étiquette oubliée, capture réutilisée, mauvais réseau", () => {
    expect(precheck({ ...base, postUrl: "https://www.tiktok.com/@autre/video/1" }).color).toBe("RED");
    expect(precheck({ ...base, read: { ...base.read!, partnerMention: false } }).color).toBe("RED");
    expect(precheck({ ...base, brandedContentDeclared: false }).color).toBe("RED");
    expect(precheck({ ...base, duplicateImage: true }).color).toBe("RED");
    expect(precheck({ ...base, postUrl: "https://www.instagram.com/reel/x" }).color).toBe("RED");
  });

  it("orange quand la capture n'est pas lue ou que la fraude dépasse 50", () => {
    expect(precheck({ ...base, read: null }).color).toBe("ORANGE");
    expect(precheck({ ...base, riskScore: 50 }).color).toBe("ORANGE");
  });

  it("statut WhatsApp : pas de lien ni d'étiquette, le compte lu sur la capture", () => {
    const r = precheck({ ...base, network: "WHATSAPP_STATUS", handle: "Savane Lomé", postUrl: null, brandedContentDeclared: false, read: { partnerMention: true, brandedLabel: null, handle: "savane lomé" } });
    expect(r.color).toBe("GREEN");
  });
});

describe("75 · lecture des captures", () => {
  it("accepte une réponse propre et refuse le reste", () => {
    expect(parseReading('{"views":1200,"shown_time":"il y a 3 h","handle":"@kara","partner_mention":true,"branded_label":null}')).toEqual({
      views: 1200,
      shownTime: "il y a 3 h",
      handle: "kara",
      partnerMention: true,
      brandedLabel: null,
    });
    expect(parseReading('{"views":-3,"handle":5}')).toMatchObject({ views: null, handle: null });
    expect(parseReading("pas du json")).toBeNull();
  });

  it("compare vues déclarées et lues à 10 % près, garde la plus basse", () => {
    expect(compareViews(1_000, 950)).toEqual({ agree: true, kept: 950 });
    expect(compareViews(1_500, 1_000)).toEqual({ agree: false, kept: 1_000 });
    expect(compareViews(null, 700)).toEqual({ agree: null, kept: 700 });
  });

  it("ne lit rien sans clé, et passe l'image au modèle sinon", async () => {
    expect(await readCapture(null, "m", { base64: "x", mediaType: "image/png" })).toBeNull();
    let sent: any;
    const client = {
      beta: {
        messages: {
          create: async (req: unknown) => {
            sent = req;
            return { stop_reason: "end_turn", content: [{ type: "text", text: '{"views":321,"shown_time":null,"handle":null,"partner_mention":null,"branded_label":null}' }] };
          },
        },
      },
    } as never;
    const r = await readCapture(client, "claude-haiku-5-5", { base64: "aGVsbG8=", mediaType: "image/png" });
    expect(r?.views).toBe(321);
    expect(sent.model).toBe("claude-haiku-5-5");
    expect(sent.messages[0].content[0]).toMatchObject({ type: "image", source: { data: "aGVsbG8=" } });
  });
});

describe("point de contrôle 8 · 200 publications, paie au franc près", () => {
  // A fixed pseudo-random series, so the test is the same on every run.
  function* series(seed: number) {
    let s = seed;
    for (;;) {
      s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
      yield s;
    }
  }

  it("retrouve la même paie qu'un calcul fait à part", () => {
    const rnd = series(42);
    const next = () => rnd.next().value as number;
    let creatorTotal = 0;
    let brandTotal = 0;
    let expectedCreator = 0;
    let expectedBrand = 0;
    for (let i = 0; i < 200; i++) {
      const plan = i % 2 ? "GROWTH" : "TRIAL";
      const late = next() % 7 === 0;
      const views = next() % 400_000;
      const rates = DEFAULT_CREATOR_RATES[plan];
      creatorTotal += creatorPostPay({ views, late }, rates).total;
      brandTotal += brandPostCharge(plan, views);
      // Independent arithmetic, written from the plan's table.
      const post = 400;
      const basePay = late ? post / 2 : post;
      const bonus = Math.trunc((views * 15) / 100);
      expectedCreator += basePay + bonus;
      expectedBrand += plan === "TRIAL" ? 800 + Math.round(views * 0.4) : Math.round(Math.max(0, views - 3_000) * 0.4);
    }
    expect(creatorTotal).toBe(expectedCreator);
    expect(brandTotal).toBe(expectedBrand);
  });
});

import { brandReport, mondaySummary, nextMondayEight, reportCsv, type ReportPost } from "../src/brand-report";
import { earningsBySource } from "../src/wallet-sources";

describe("79 · rapport de la marque", () => {
  const at = (d: string) => new Date(`2027-01-0${d}T10:00:00Z`);
  const posts: ReportPost[] = [
    { accountHandle: "kara", network: "TIKTOK", city: "Kara", publishedAt: at("4"), views: 2_000, messages: 3, cost: 1_333 },
    { accountHandle: "kara", network: "TIKTOK", city: "Kara", publishedAt: at("5"), views: 6_000, messages: 1, cost: 2_533 },
    { accountHandle: "lome", network: "INSTAGRAM", city: "Lomé", publishedAt: at("6"), views: 0, messages: 0, cost: 1_333 },
    { accountHandle: "=cmd", network: "X", city: "Lomé", publishedAt: at("9"), views: 9, messages: 0, cost: 1 },
  ];
  it("additionne, calcule le coût pour 1 000 vues et trie par vues", () => {
    const r = brandReport(posts, at("4"), at("8"));
    expect(r.total).toMatchObject({ posts: 3, views: 8_000, messages: 4, cost: 5_199, costPer1000: 650 });
    expect(r.byAccount[0]).toMatchObject({ key: "@kara · TIKTOK", views: 8_000 });
    expect(r.byCity.map((l) => l.key)).toEqual(["Kara", "Lomé"]);
    expect(r.byCity[1].costPer1000).toBeNull();
  });
  it("exporte en CSV sans formule exécutable", () => {
    const csv = reportCsv(posts);
    expect(csv.split("\r\n")[1]).toBe("2027-01-04 10:00;kara;TIKTOK;Kara;2000;3;1333");
    expect(csv).toContain(";'=cmd;");
  });
  it("résume la semaine et vise lundi 8 h à Lomé", () => {
    const text = mondaySummary("Savane", brandReport(posts, at("4"), at("8")), ["@lome"]);
    expect(text).toContain("3 publications, 8 000 vues vérifiées, 4 messages.");
    expect(text).toContain("Coût pour 1 000 vues : 650 FCFA.");
    expect(nextMondayEight("Africa/Lome", new Date("2027-01-06T12:00:00Z")).toISOString()).toBe("2027-01-11T08:00:00.000Z");
    expect(nextMondayEight("Africa/Lagos", new Date("2027-01-11T06:59:00Z")).toISOString()).toBe("2027-01-11T07:00:00.000Z");
    expect(nextMondayEight("Africa/Lome", new Date("2027-01-11T08:00:00Z")).toISOString()).toBe("2027-01-18T08:00:00.000Z");
  });
});

describe("80 · wallet par source", () => {
  it("range les gains par source et garde les sources demandées même à zéro", () => {
    const r = earningsBySource(
      [
        { type: "EARNING", status: "COMPLETED", amount: 1_000, campaignId: "c" },
        { type: "EARNING", status: "COMPLETED", amount: -200, campaignId: "c" },
        { type: "EARNING", status: "COMPLETED", amount: 3_000, liveId: "l" },
        { type: "EARNING", status: "COMPLETED", amount: 625, brandPostId: "b", campaignId: null },
        { type: "EARNING", status: "PENDING", amount: 9_999, campaignId: "c" },
        { type: "WITHDRAWAL", status: "COMPLETED", amount: -500 },
      ],
      ["CAMPAIGN", "LIVE", "BRAND_ACCOUNT"],
    );
    expect(r).toEqual([
      { source: "CAMPAIGN", label: "Campagnes", amount: 800 },
      { source: "LIVE", label: "Lives", amount: 3_000 },
      { source: "BRAND_ACCOUNT", label: "Comptes marque", amount: 625 },
    ]);
  });
});
