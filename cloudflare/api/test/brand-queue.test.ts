import { describe, expect, it } from "vitest";
import {
  addDays,
  canPublish,
  canReply,
  isDueForRelease,
  lateActions,
  localDayOf,
  localToUtc,
  pickReplies,
  placementProblem,
  planQueue,
  proofProblem,
  publishedOnTime,
  replyPrompt,
  repliesUntilFor,
  schedulableVariants,
  slotsFor,
  windowFor,
  type QueueAccount,
  type QueueContent,
} from "../src/brand-queue";

const H = 3600 * 1000;
const content = (id: string, langs = ["fr"], status: "DRAFT" | "APPROVED" = "APPROVED"): QueueContent => ({
  id,
  status,
  variants: langs.map((language, i) => ({ id: `${id}-${language}-${i}`, language, status: "APPROVED" as const })),
});
const account = (id: string, city: string, extra: Partial<QueueAccount> = {}): QueueAccount => ({
  id,
  city,
  language: "fr",
  timeZone: "Africa/Lome",
  perDay: 3,
  slots: slotsFor(false),
  ...extra,
});
const NOW = new Date("2027-01-03T12:00:00Z");

describe("fenêtres à l'heure locale", () => {
  it("Lomé est à UTC, Lagos à UTC+1, Paris passe à l'heure d'été", () => {
    expect(localToUtc("2027-01-04", 8, "Africa/Lome").toISOString()).toBe("2027-01-04T08:00:00.000Z");
    expect(localToUtc("2027-01-04", 8, "Africa/Lagos").toISOString()).toBe("2027-01-04T07:00:00.000Z");
    expect(localToUtc("2027-01-04", 14, "Europe/Paris").toISOString()).toBe("2027-01-04T13:00:00.000Z");
    expect(localToUtc("2027-07-05", 14, "Europe/Paris").toISOString()).toBe("2027-07-05T12:00:00.000Z");
  });

  it("une fenêtre dure 3 heures", () => {
    const w = windowFor("2027-01-04", 17, "Africa/Abidjan");
    expect(w.end.getTime() - w.start.getTime()).toBe(3 * H);
  });

  it("le jour local suit le fuseau", () => {
    expect(localDayOf(new Date("2027-01-04T23:30:00Z"), "Africa/Lagos")).toBe("2027-01-05");
    expect(localDayOf(new Date("2027-01-04T23:30:00Z"), "Africa/Lome")).toBe("2027-01-04");
    expect(addDays("2027-12-31", 1)).toBe("2028-01-01");
  });

  it("8 h, 11 h, 14 h, 17 h, et 20 h seulement si la marque l'active", () => {
    expect(slotsFor(false)).toEqual([8, 11, 14, 17]);
    expect(slotsFor(true)).toEqual([8, 11, 14, 17, 20]);
    // De 6 h à minuit seulement, sans doublon.
    expect(slotsFor(false, [22, 8, 8, 5])).toEqual([8]);
    expect(slotsFor(true, [8], 19, 4)).toEqual([8, 19]);
    expect(slotsFor(true, [8], 22, 3)).toEqual([8]);
  });
});

describe("validation par la marque", () => {
  it("un brouillon n'entre jamais dans la file", () => {
    expect(schedulableVariants(content("a", ["fr"], "DRAFT"))).toEqual([]);
    const c = content("b", ["fr", "en"]);
    c.variants[1].status = "DRAFT";
    expect(schedulableVariants(c).map((v) => v.language)).toEqual(["fr"]);
    const { posts, shortages } = planQueue({
      accounts: [account("acc1", "lome")],
      contents: [content("a", ["fr"], "DRAFT")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts).toEqual([]);
    expect(shortages).toEqual([{ accountId: "acc1", localDay: "2027-01-04", missing: 3 }]);
  });
});

describe("rythme et répartition", () => {
  it("3 publications par jour au plus, même si la marque en demande plus", () => {
    const { posts } = planQueue({
      accounts: [account("acc1", "lome", { perDay: 5, slots: slotsFor(true) })],
      contents: ["a", "b", "c", "d", "e", "f"].map((id) => content(id)),
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
      maxPerDay: 9,
    });
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map((p) => p.slotHour)).size).toBe(3);
  });

  it("planifie sur plusieurs semaines et respecte les jours choisis", () => {
    const contents = Array.from({ length: 40 }, (_, i) => content(`c${String(i).padStart(2, "0")}`));
    const { posts } = planQueue({
      accounts: [account("acc1", "lome", { perDay: 1, weekdays: [1, 3, 5] })],
      contents,
      fromDay: "2027-01-04", // lundi
      days: 21,
      now: NOW,
    });
    expect(posts).toHaveLength(9);
    expect(new Set(posts.map((p) => new Date(`${p.localDay}T00:00:00Z`).getUTCDay()))).toEqual(new Set([1, 3, 5]));
  });

  it("jamais le même contenu sur deux comptes de la même ville le même jour", () => {
    const accounts = ["a1", "a2", "a3", "a4"].map((id) => account(id, "lome", { perDay: 2 }));
    accounts.push(account("k1", "kara", { perDay: 2 }));
    const contents = ["x", "y", "z", "w", "v", "u", "t", "s"].map((id) => content(id));
    const { posts } = planQueue({ accounts, contents, fromDay: "2027-01-04", days: 7, now: NOW });
    const keys = posts.map((p) => `${p.contentId}|${p.city}|${p.localDay}`);
    expect(new Set(keys).size).toBe(keys.length);
    // Et jamais deux fois le même contenu sur un même compte.
    const perAccount = posts.map((p) => `${p.accountId}|${p.contentId}`);
    expect(new Set(perAccount).size).toBe(perAccount.length);
  });

  it("une autre ville peut publier le même contenu le même jour", () => {
    const { posts } = planQueue({
      accounts: [account("a1", "lome", { perDay: 1 }), account("k1", "kara", { perDay: 1 })],
      contents: [content("x")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts.map((p) => p.contentId)).toEqual(["x", "x"]);
  });

  it("signale le manque de contenus au lieu de doubler", () => {
    const { posts, shortages } = planQueue({
      accounts: [account("a1", "lome", { perDay: 2 }), account("a2", "lome", { perDay: 2 })],
      contents: [content("x"), content("y"), content("z")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts).toHaveLength(3);
    expect(shortages).toEqual([{ accountId: "a2", localDay: "2027-01-04", missing: 1 }]);
  });

  it("tient compte des publications déjà en file", () => {
    const { posts } = planQueue({
      accounts: [account("a2", "lome", { perDay: 1 })],
      contents: [content("x"), content("y")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
      existing: [{ accountId: "a1", contentId: "x", variantId: "x-fr-0", city: "lome", localDay: "2027-01-04", slotHour: 8 }],
    });
    expect(posts.map((p) => p.contentId)).toEqual(["y"]);
  });

  it("saute les fenêtres déjà commencées", () => {
    const { posts } = planQueue({
      accounts: [account("a1", "lome", { perDay: 3 })],
      contents: ["x", "y", "z"].map((id) => content(id)),
      fromDay: "2027-01-03",
      days: 1,
      now: NOW, // 12 h à Lomé
    });
    expect(posts.map((p) => p.slotHour)).toEqual([14, 17]);
  });

  it("donne la variante de la langue du compte, puis fait tourner", () => {
    const multi = content("x", ["fr", "en", "fr"]);
    const { posts } = planQueue({
      accounts: [
        account("en1", "accra", { language: "en", perDay: 1, timeZone: "Africa/Accra" }),
        account("fr1", "lome", { perDay: 1 }),
        account("fr2", "kara", { perDay: 1 }),
      ],
      contents: [multi],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    const byAccount = Object.fromEntries(posts.map((p) => [p.accountId, p.variantId]));
    expect(byAccount.en1).toBe("x-en-1");
    expect(new Set([byAccount.fr1, byAccount.fr2])).toEqual(new Set(["x-fr-0", "x-fr-2"]));
  });

  it("ne donne jamais une variante d’une autre langue (revue)", () => {
    const neutral: QueueContent = { id: "n", status: "APPROVED", variants: [{ id: "n-0", language: null, status: "APPROVED" }] };
    const { posts } = planQueue({
      accounts: [account("fr1", "lome", { perDay: 2 })],
      contents: [content("en-only", ["en"]), neutral],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts.map((p) => p.variantId)).toEqual(["n-0"]);
  });

  it("même entrée, même plan", () => {
    const input = {
      accounts: [account("b", "lome"), account("a", "lome")],
      contents: ["x", "y", "z", "w"].map((id) => content(id)),
      fromDay: "2027-01-04",
      days: 2,
      now: NOW,
    };
    expect(planQueue(input)).toEqual(planQueue(input));
  });
});

describe("ajout à la main", () => {
  const base = { accountId: "a1", contentId: "x", variantId: "x-fr-0", city: "lome", localDay: "2027-01-04", slotHour: 8 };
  it("refuse le doublon de ville, le même contenu sur le compte, la fenêtre prise et le 4e du jour", () => {
    expect(placementProblem({ ...base, accountId: "a2" }, [base])).toMatch(/même jour/);
    expect(placementProblem({ ...base, localDay: "2027-01-05" }, [base])).toMatch(/déjà prévu/);
    expect(placementProblem({ ...base, contentId: "y" }, [base])).toMatch(/fenêtre/);
    const three = [8, 11, 14].map((h, i) => ({ ...base, contentId: `c${i}`, slotHour: h }));
    expect(placementProblem({ ...base, contentId: "z", slotHour: 17 }, three)).toMatch(/3 publications/);
    expect(placementProblem({ ...base, accountId: "k1", city: "kara" }, [base])).toBeNull();
  });
});

describe("libération et retards", () => {
  const windowStart = new Date("2027-01-04T14:00:00Z");
  const windowEnd = new Date("2027-01-04T17:00:00Z");
  it("libère au début de la fenêtre", () => {
    expect(isDueForRelease({ status: "QUEUED", windowStart }, new Date(windowStart.getTime() - 1))).toBe(false);
    expect(isDueForRelease({ status: "QUEUED", windowStart }, windowStart)).toBe(true);
    expect(isDueForRelease({ status: "CANCELLED", windowStart }, windowStart)).toBe(false);
  });

  it("en retard à la fin de la fenêtre, rappel à 24 h, réattribution à 72 h, une seule fois chacun", () => {
    const at = (h: number) => new Date(windowEnd.getTime() + h * H);
    expect(lateActions({ status: "RELEASED", windowEnd }, at(-0.1))).toEqual([]);
    expect(lateActions({ status: "RELEASED", windowEnd }, at(0))).toEqual(["MARK_LATE"]);
    expect(lateActions({ status: "LATE", windowEnd }, at(23))).toEqual([]);
    expect(lateActions({ status: "LATE", windowEnd }, at(24))).toEqual(["REMIND_24H"]);
    expect(lateActions({ status: "LATE", windowEnd, remindedWaAt: at(24) }, at(30))).toEqual([]);
    expect(lateActions({ status: "LATE", windowEnd, remindedWaAt: at(24) }, at(72))).toEqual(["FLAG_REASSIGN"]);
    expect(lateActions({ status: "REASSIGNED", windowEnd, remindedWaAt: at(24) }, at(80))).toEqual([]);
    // Un passage manqué rattrape tout d'un coup, sans rappel inutile.
    expect(lateActions({ status: "RELEASED", windowEnd }, at(73))).toEqual(["MARK_LATE", "FLAG_REASSIGN"]);
    expect(lateActions({ status: "PUBLISHED", windowEnd }, at(73))).toEqual([]);
    // Délais du pays.
    expect(lateActions({ status: "LATE", windowEnd }, at(12), { remindAfterHours: 12, reassignAfterHours: 48 })).toEqual(["REMIND_24H"]);
  });

  it("publiable en retard jusqu'à 72 h, à l'heure seulement dans la fenêtre", () => {
    const p = { status: "LATE" as const, windowStart, windowEnd };
    expect(canPublish(p, new Date(windowEnd.getTime() + 71 * H))).toBe(true);
    expect(canPublish(p, new Date(windowEnd.getTime() + 72 * H))).toBe(false);
    expect(canPublish({ ...p, status: "RELEASED" }, new Date(windowStart.getTime() - 1))).toBe(false);
    expect(publishedOnTime(windowEnd, windowEnd)).toBe(true);
    expect(publishedOnTime(windowEnd, new Date(windowEnd.getTime() + 1))).toBe(false);
  });
});

describe("preuve de la publication guidée", () => {
  const ok = {
    network: "TIKTOK" as const,
    handle: "@kiosque.lome",
    url: "https://www.tiktok.com/@kiosque.lome/video/7312345678901234567",
    brandedContent: true,
    aiLabel: false,
    aiVideo: false,
  };
  it("accepte un lien du bon compte avec contenu de marque", () => {
    expect(proofProblem(ok)).toBeNull();
    expect(proofProblem({ ...ok, url: "https://vm.tiktok.com/ZMabc123/" })).toBeNull();
  });
  it("refuse un autre réseau, un autre compte, sans contenu de marque ou sans étiquette IA", () => {
    expect(proofProblem({ ...ok, url: "http://www.tiktok.com/@kiosque.lome/video/1" })).toMatch(/https/);
    expect(proofProblem({ ...ok, url: "https://instagram.com/p/abc" })).toMatch(/réseau/);
    expect(proofProblem({ ...ok, url: "https://www.tiktok.com/@moi.perso/video/1" })).toMatch(/@moi.perso/);
    expect(proofProblem({ ...ok, brandedContent: false })).toMatch(/contenu de marque/);
    expect(proofProblem({ ...ok, aiVideo: true })).toMatch(/étiquette IA/);
    expect(proofProblem({ ...ok, aiVideo: true, aiLabel: true })).toBeNull();
  });
});

describe("réponses aux commentaires", () => {
  const voice = { brand: "Kiosque", tone: "chaleureux", avoid: ["gratuit"], stockReplies: ["Merci ! Écris-nous sur WhatsApp."] };
  it("pendant 48 h après la publication", () => {
    const at = new Date("2027-01-04T10:00:00Z");
    const until = repliesUntilFor(at);
    expect(canReply(null, null, at)).toBe(false);
    expect(canReply(at, until, new Date(at.getTime() + 47 * H))).toBe(true);
    expect(canReply(at, until, new Date(at.getTime() + 48 * H))).toBe(false);
  });
  it("3 réponses, sans les mots à éviter, réponses types sans IA", () => {
    expect(replyPrompt(voice, "C'est combien ?")).toContain("Mots à éviter : gratuit");
    const ai = "1. Merci beaucoup !\n- C'est gratuit pour toi\n« Passe en boutique à Lomé »\nOn te répond en privé";
    expect(pickReplies(voice, ai)).toEqual(["Merci beaucoup !", "Passe en boutique à Lomé", "On te répond en privé"]);
    expect(pickReplies(voice, null)).toEqual(["Merci ! Écris-nous sur WhatsApp."]);
    expect(pickReplies({ brand: "Kiosque" }, "")).toHaveLength(1);
  });
});

describe("relecture indépendante : cas limites", () => {
  it("un lien illisible est refusé sans planter, même pour WhatsApp", () => {
    const base = { handle: "x", brandedContent: true, aiLabel: false, aiVideo: false };
    expect(proofProblem({ ...base, network: "WHATSAPP_STATUS", url: "https://" })).toMatch(/pas valide/);
    expect(proofProblem({ ...base, network: "TIKTOK", url: "https://[::1" })).toMatch(/pas valide/);
    expect(proofProblem({ ...base, network: "TIKTOK", url: "HTTPS://www.tiktok.com/@x/video/1" })).toBeNull();
  });

  it("handle accentué et espace en trop", () => {
    const base = { network: "YOUTUBE" as const, brandedContent: true, aiLabel: false, aiVideo: false };
    expect(proofProblem({ ...base, handle: "@josé ", url: "https://www.youtube.com/@josé/shorts" })).toBeNull();
  });

  it("des fenêtres en double ou hors limites ne donnent pas deux publications à la même heure", () => {
    const { posts } = planQueue({
      accounts: [account("a1", "lome", { slots: [8, 8, 8, 23] })],
      contents: ["x", "y", "z"].map((id) => content(id)),
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts.map((p) => p.slotHour)).toEqual([8]);
  });

  it("le manque compte seulement les fenêtres encore ouvertes", () => {
    const { shortages } = planQueue({
      accounts: [account("a1", "lome")],
      contents: [],
      fromDay: "2027-01-04",
      days: 1,
      now: new Date("2027-01-04T15:00:00Z"),
    });
    expect(shortages).toEqual([{ accountId: "a1", localDay: "2027-01-04", missing: 1 }]);
  });

  it("un rythme à virgule est arrondi vers le bas", () => {
    const { posts, shortages } = planQueue({
      accounts: [account("a1", "lome", { perDay: 2.5 })],
      contents: [content("x")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts).toHaveLength(1);
    expect(shortages[0].missing).toBe(1);
  });

  it("« Lome » et « lome » sont la même ville", () => {
    const { posts } = planQueue({
      accounts: [account("a1", "Lome", { perDay: 1 }), account("a2", " lome", { perDay: 1 })],
      contents: [content("x")],
      fromDay: "2027-01-04",
      days: 1,
      now: NOW,
    });
    expect(posts).toHaveLength(1);
  });

  it("déplacer une publication ne la compare pas à son ancienne place", () => {
    const saved = { id: "p1", accountId: "a1", contentId: "x", variantId: "v", city: "lome", localDay: "2027-01-04", slotHour: 8 };
    expect(placementProblem({ ...saved, slotHour: 11 }, [saved])).toBeNull();
    expect(placementProblem({ ...saved, localDay: "2027-01-05" }, [saved])).toBeNull();
  });

  it("réponses : préambule de l'IA, gras, mots entiers, réponses types filtrées", () => {
    const voice = { brand: "Kiosque", avoid: ["art", "prix"], stockReplies: ["Bon prix !", ""] };
    const ai = "Voici 3 réponses :\n1. Merci beaucoup !\n**2.** Super partenaire\n3) À bientôt";
    expect(pickReplies(voice, ai)).toEqual(["Merci beaucoup !", "Super partenaire", "À bientôt"]);
    expect(pickReplies(voice, null)).toEqual(["Merci pour ton message ! L’équipe Kiosque te répond vite."]);
  });
});
