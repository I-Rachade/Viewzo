import { describe, expect, it } from "vitest";
import {
  autoValidates,
  creationKey,
  datesBetween,
  guidedSteps,
  ineligibleReasons,
  ineligibleText,
  localDate,
  missionPay,
  missionRules,
  owedEarnings,
  partnerBio,
  sessionMinutes,
  validatedDays,
  warmupDayKey,
  warmupProgress,
  type CreatorFacts,
  type MissionFacts,
  type SessionFact,
} from "../src/brand-missions-rules";
import { BRAND_SETTING_DEFAULTS } from "../src/brand-settings";

const r = missionRules(BRAND_SETTING_DEFAULTS);

const creator = (over: Partial<CreatorFacts> = {}): CreatorFacts => ({
  userId: "c1",
  level: 2,
  phoneVerified: true,
  validatedPosts: 19,
  rejectedPosts: 1,
  hasSkill: true,
  country: "TG",
  cities: ["Lomé"],
  accountsByNetwork: {},
  orderIds: [],
  whatsappContacts: null,
  ...over,
});

const mission = (over: Partial<MissionFacts> = {}): MissionFacts => ({
  orderId: "o1",
  advertiserId: "adv",
  network: "TIKTOK",
  country: "TG",
  city: "Lomé",
  ...over,
});

describe("Comptes Marque · éligibilité (étapes 52 et 53)", () => {
  it("lets a reliable level 2 creator take the mission", () => {
    expect(ineligibleReasons(creator(), mission(), r)).toEqual([]);
  });

  it("asks for level 2, a verified phone and the skill", () => {
    expect(ineligibleReasons(creator({ level: 1, phoneVerified: false, hasSkill: false }), mission(), r)).toEqual([
      "LEVEL",
      "PHONE",
      "SKILL",
    ]);
  });

  it("asks for 90 % validated posts, exactly", () => {
    expect(ineligibleReasons(creator({ validatedPosts: 8, rejectedPosts: 2 }), mission(), r)).toEqual(["VALIDATION_RATE"]);
    expect(ineligibleReasons(creator({ validatedPosts: 9, rejectedPosts: 1 }), mission(), r)).toEqual([]);
  });

  it("does not let 1 validated post out of 1 pass for 100 %", () => {
    expect(ineligibleReasons(creator({ validatedPosts: 1, rejectedPosts: 0 }), mission(), r)).toEqual(["HISTORY"]);
  });

  it("caps accounts per network and allows one per brand", () => {
    expect(
      ineligibleReasons(creator({ accountsByNetwork: { TIKTOK: 3, INSTAGRAM: 1 }, orderIds: ["o1"] }), mission(), r),
    ).toEqual(["NETWORK_CAP", "SAME_BRAND"]);
    expect(ineligibleReasons(creator({ accountsByNetwork: { TIKTOK: 3 } }), mission({ network: "INSTAGRAM" }), r)).toEqual([]);
  });

  it("never lets a creator run their own brand", () => {
    expect(ineligibleReasons(creator(), mission({ advertiserId: "c1" }), r)).toContain("OWN_BRAND");
  });

  it("matches the country, then the city without case or spaces", () => {
    expect(ineligibleReasons(creator(), mission({ country: "BJ", city: null }), r)).toEqual(["COUNTRY"]);
    expect(ineligibleReasons(creator(), mission({ city: "Kara" }), r)).toEqual(["CITY"]);
    expect(ineligibleReasons(creator(), mission({ city: " lomé " }), r)).toEqual([]);
    expect(ineligibleReasons(creator(), mission({ city: null }), r)).toEqual([]);
  });

  it("opens WhatsApp Statut missions from 250 contacts, without campaign history", () => {
    const wa = mission({ network: "WHATSAPP_STATUS" });
    expect(ineligibleReasons(creator({ validatedPosts: 0, rejectedPosts: 0, whatsappContacts: 250 }), wa, r)).toEqual([]);
    expect(ineligibleReasons(creator({ whatsappContacts: 249 }), wa, r)).toEqual(["WHATSAPP_CONTACTS"]);
    expect(ineligibleReasons(creator({ whatsappContacts: null }), wa, r)).toEqual(["WHATSAPP_CONTACTS"]);
    expect(ineligibleReasons(creator({ level: 1, whatsappContacts: 900 }), wa, r)).toEqual(["LEVEL"]);
  });

  it("follows the country settings", () => {
    const strict = missionRules({ ...BRAND_SETTING_DEFAULTS, minValidationPct: 96, maxAccountsPerNetwork: 1 });
    expect(ineligibleReasons(creator({ accountsByNetwork: { TIKTOK: 1 } }), mission(), strict)).toEqual([
      "VALIDATION_RATE",
      "NETWORK_CAP",
    ]);
    expect(ineligibleReasons(creator({ validatedPosts: 24, rejectedPosts: 1 }), mission(), strict)).toEqual([]);
  });

  it("explains every reason in a sentence", () => {
    expect(ineligibleText("VALIDATION_RATE", r)).toContain("90 %");
    expect(ineligibleText("WHATSAPP_CONTACTS", r)).toContain("250");
    expect(ineligibleText("LEVEL", r)).toContain("niveau 2");
  });
});

describe("Comptes Marque · création guidée (étape 55)", () => {
  it("adds the partner mention and the VZ code to the bio", () => {
    expect(partnerBio("INSTAGRAM", "Livraison à Lomé", "Kiosque", "VZ-123456")).toBe(
      "Livraison à Lomé · Partenaire de Kiosque · VZ-123456",
    );
    expect(partnerBio("TIKTOK", "  ", "Kiosque", "VZ-123456")).toBe("Partenaire de Kiosque · VZ-123456");
  });

  it("shortens the brand's text, never the mention or the code", () => {
    const bio = partnerBio(
      "TIKTOK",
      "Les meilleures offres de fin d’année, livrées gratuitement partout à Lomé et Kara",
      "Kiosque",
      "VZ-123456",
    );
    expect([...bio].length).toBeLessThanOrEqual(80);
    expect(bio.endsWith("Partenaire de Kiosque · VZ-123456")).toBe(true);
  });

  it("gives five steps and says the account is the brand's from the start", () => {
    const steps = guidedSteps({
      brandName: "Kiosque",
      username: "kiosque.lome",
      displayName: "Kiosque Lomé",
      bio: "Partenaire de Kiosque · VZ-123456",
      loginEmail: "kiosque.lome.k3x9t@comptes.viewzo.app",
    });
    expect(steps.map((s) => s.key)).toEqual(["EMAIL", "CREATE", "BIO", "PHOTO", "LINK"]);
    const text = steps.map((s) => s.body).join(" ");
    expect(text).toContain("celui de Kiosque dès sa création");
    expect(text).not.toMatch(/transf/i);
    expect(text).not.toMatch(/ton compte/i);
  });
});

describe("Comptes Marque · échauffement (étape 56)", () => {
  const start = "2027-01-04";
  const two = (date: string, day: number, minutes = 15, proofs = false): SessionFact[] => [
    { date, minutes, status: "VALIDATED", day, hasFeed: proofs, hasVideo: false },
    { date, minutes, status: "SUBMITTED", day, hasFeed: false, hasVideo: proofs },
  ];

  it("counts a day with two full sessions", () => {
    const p = warmupProgress({ startDate: start, today: start, sessions: two(start, 1) }, r);
    expect(p).toMatchObject({ completedDays: 1, currentDay: 2 });
    expect(p.days[0]).toMatchObject({ status: "DONE", warmupDay: 1 });
  });

  it("ignores short, running and refused sessions", () => {
    const sessions: SessionFact[] = [
      ...two(start, 1, 14),
      { date: start, minutes: null, status: "STARTED", day: 1, hasFeed: false, hasVideo: false },
      { date: start, minutes: 20, status: "REJECTED", day: 1, hasFeed: false, hasVideo: false },
    ];
    const p = warmupProgress({ startDate: start, today: start, sessions }, r);
    expect(p.completedDays).toBe(0);
    expect(p.sessionsToday).toBe(0);
  });

  it("asks for the feed screenshot and the screen video on day 3", () => {
    const dates = datesBetween(start, "2027-01-06");
    const base = [...two(dates[0], 1), ...two(dates[1], 2)];
    const without = warmupProgress({ startDate: start, today: dates[2], sessions: [...base, ...two(dates[2], 3)] }, r);
    expect(without).toMatchObject({ completedDays: 2, proofNeededToday: true, feedSent: false, videoSent: false });
    const done = warmupProgress({ startDate: start, today: dates[2], sessions: [...base, ...two(dates[2], 3, 15, true)] }, r);
    expect(done).toMatchObject({ completedDays: 3, proofNeededToday: false });
  });

  it("pushes the end back by a missed day", () => {
    const dates = datesBetween(start, "2027-01-11");
    const sessions = dates.filter((_, i) => i !== 1).flatMap((d, i) => two(d, i + 1, 15, true));
    const p = warmupProgress({ startDate: start, today: dates[7], sessions }, r);
    expect(p.days[1].status).toBe("MISSED");
    expect(p).toMatchObject({ completedDays: 7, finished: true, currentDay: null, needsReview: false });
  });

  it("sends the account to the team after two missed days in a row", () => {
    const p = warmupProgress({ startDate: start, today: "2027-01-07", sessions: two(start, 1) }, r);
    expect(p).toMatchObject({ consecutiveMissed: 2, needsReview: true });
  });

  it("caps a forgotten timer at an hour and reads the local date", () => {
    const t = new Date("2027-01-04T08:00:00Z");
    expect(sessionMinutes(t, new Date("2027-01-04T08:15:30Z"))).toBe(15);
    expect(sessionMinutes(t, new Date("2027-01-04T12:00:00Z"))).toBe(60);
    expect(localDate(new Date("2027-01-04T23:30:00Z"), "Africa/Lome")).toBe("2027-01-04");
    expect(localDate(new Date("2027-01-04T23:30:00Z"), "Africa/Lagos")).toBe("2027-01-05");
  });

  it("validates full sessions on its own, except on proof days", () => {
    expect(autoValidates(1, 15, r)).toBe(true);
    expect(autoValidates(1, 14, r)).toBe(false);
    expect(autoValidates(3, 30, r)).toBe(false);
    expect(autoValidates(7, 30, r)).toBe(false);
  });
});

describe("Comptes Marque · paie (étape 59)", () => {
  const base = { accountId: "a1", brandName: "Kiosque", paidKeys: [] as string[] };
  const pay = { creationPay: 1500, warmupDayPay: 300, warmupDays: 7 };

  it("pays 1 500 FCFA for the validated profile, nothing before", () => {
    expect(owedEarnings({ ...base, profileValidated: true, validatedDays: [] }, pay)).toEqual([
      { key: creationKey("a1"), amount: 1500, note: "Compte Kiosque créé et validé" },
    ]);
    expect(owedEarnings({ ...base, profileValidated: false, validatedDays: [1] }, pay)).toEqual([]);
  });

  it("pays 300 FCFA per validated day, never twice", () => {
    const owed = owedEarnings(
      { ...base, profileValidated: true, validatedDays: [2, 1, 2, 9, 0], paidKeys: [creationKey("a1"), warmupDayKey("a1", 1)] },
      pay,
    );
    expect(owed).toEqual([{ key: warmupDayKey("a1", 2), amount: 300, note: "Échauffement Kiosque, jour 2", day: 2 }]);
  });

  it("totals 3 600 FCFA for a full mission", () => {
    const owed = owedEarnings({ ...base, profileValidated: true, validatedDays: [1, 2, 3, 4, 5, 6, 7] }, pay);
    expect(owed.reduce((t, e) => t + e.amount, 0)).toBe(3600);
    expect(missionPay(r).total).toBe(3600);
  });

  it("counts a day once enough of its full sessions are validated", () => {
    const sessions = [
      { day: 1, status: "VALIDATED", minutes: 15 },
      { day: 1, status: "VALIDATED", minutes: 20 },
      { day: 2, status: "VALIDATED", minutes: 15 },
      { day: 2, status: "SUBMITTED", minutes: 15 },
      { day: 3, status: "VALIDATED", minutes: 15 },
      { day: 3, status: "VALIDATED", minutes: 10 },
    ];
    expect(validatedDays(sessions, r)).toEqual([1]);
  });
});
