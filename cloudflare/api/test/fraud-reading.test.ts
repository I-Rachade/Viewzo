import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { prismaFor } from "../src/db";
import { parseFraudReading, readCampaignProof, readForFraud, type FraudReading } from "../src/fraud-reading";
import { aiSignals, assessRisk, handleKey } from "../src/risk";
import { makeUser, tokenFor } from "./helpers";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);

const reading = (r: Partial<FraudReading> = {}): FraudReading => ({
  views: 1000,
  handle: "ama",
  shownTime: "il y a 3 h",
  isPostCapture: true,
  editSigns: false,
  editReason: null,
  model: "claude-haiku-5-5",
  checkedBy: null,
  ...r,
});

describe("AI fraud signals", () => {
  it("flags declared views well above what the capture shows, never the other way", () => {
    const over = aiSignals({ network: "TIKTOK", aiReadings: [{ declaredViews: 5000, reading: reading({ views: 1000 }) }] });
    expect(over).toEqual([expect.objectContaining({ code: "AI_VIEWS_MISMATCH", level: "HIGH" })]);
    expect(over[0].message).toMatch(/5\s000/);
    // Within 10 %, or fewer views declared than read: nothing.
    expect(aiSignals({ network: "TIKTOK", aiReadings: [{ declaredViews: 1050, reading: reading({ views: 1000 }) }] })).toEqual([]);
    expect(aiSignals({ network: "TIKTOK", aiReadings: [{ declaredViews: 800, reading: reading({ views: 1000 }) }] })).toEqual([]);
    expect(aiSignals({ network: "TIKTOK", aiReadings: [{ declaredViews: 800, reading: reading({ views: null }) }] })).toEqual([]);
  });

  it("flags another account's capture, but not a statut nor a handle it cannot see", () => {
    const at = (handle: string | null, accountHandle: string, network = "TIKTOK" as const) =>
      aiSignals({ network, accountHandle, aiReadings: [{ declaredViews: 1000, reading: reading({ handle }) }] }).map((s) => s.code);
    expect(at("kofi.star", "@ama_lome")).toEqual(["AI_HANDLE_MISMATCH"]);
    expect(at("Ama_Lome", "https://www.tiktok.com/@ama.lome")).toEqual([]);
    expect(at("amalome228", "@ama.lome")).toEqual([]);
    expect(at(null, "@ama_lome")).toEqual([]);
    expect(aiSignals({ network: "WHATSAPP_STATUS", accountHandle: "+22890000000", aiReadings: [{ declaredViews: 1000, reading: reading({ handle: "Mon statut" }) }] })).toEqual([]);
    expect(handleKey("https://instagram.com/ama.lome/")).toBe("amalome");
  });

  it("adds editing and not-a-capture as medium signals that raise the score", () => {
    const input = {
      network: "TIKTOK" as const,
      acceptedAt: new Date(0),
      postUrl: "https://www.tiktok.com/@ama/video/1",
      snapshots: [],
      proofs: [],
      audience: null,
      duplicateImages: 0,
      sharedDeviceCreators: 0,
      history: { reviewed: 0, rejected: 0 },
    };
    expect(assessRisk(input).score).toBe(0);
    const flagged = assessRisk({
      ...input,
      aiReadings: [{ declaredViews: null, reading: reading({ editSigns: true, editReason: "Chiffres d'une autre police", isPostCapture: false }) }],
    });
    expect(flagged.signals.map((s) => s.code)).toEqual(["AI_EDIT_SUSPECTED", "AI_NOT_A_CAPTURE"]);
    expect(flagged.signals[0].message).toContain("autre police");
    expect(flagged.score).toBe(30);
  });

  it("flags views far above the creator's usual results, from 3 validated posts and 1 000 views", () => {
    const input = {
      network: "TIKTOK" as const,
      acceptedAt: new Date(0),
      postUrl: null,
      snapshots: [{ views: 12_000, source: "API" as const, takenAt: new Date() }],
      proofs: [],
      audience: null,
      duplicateImages: 0,
      sharedDeviceCreators: 0,
      history: { reviewed: 0, rejected: 0 },
    };
    const codes = (pastViews: number[], views = 12_000) =>
      assessRisk({ ...input, pastViews, snapshots: [{ ...input.snapshots[0], views }] }).signals.map((s) => s.code);
    expect(codes([1500, 2000, 1800])).toEqual(["ABOVE_HISTORY"]);
    expect(codes([1500, 2000])).toEqual([]);
    expect(codes([3000, 2500, 2400])).toEqual([]);
    expect(codes([100, 120, 90], 900)).toEqual([]);
  });

  it("keeps only well-shaped answers", () => {
    expect(parseFraudReading("pas du json")).toBeNull();
    expect(
      parseFraudReading(JSON.stringify({ views: 12.5, handle: "@ama", shown_time: "", is_post_capture: true, edit_signs: false, edit_reason: "x" })),
    ).toEqual({ views: null, handle: "ama", shownTime: null, isPostCapture: true, editSigns: false, editReason: null });
  });
});

/** A fake Anthropic client answering each model with the given JSON. */
function fakeClient(answers: Record<string, object>) {
  const calls: string[] = [];
  const client = {
    beta: {
      messages: {
        create: async (req: { model: string }) => {
          calls.push(req.model);
          return {
            stop_reason: "end_turn",
            usage: { input_tokens: 2000, output_tokens: 100 },
            content: [{ type: "text", text: JSON.stringify(answers[req.model]) }],
          };
        },
      },
    },
  };
  return { client: client as never, calls };
}

const answer = (edit: boolean, reason: string | null = null) => ({
  views: 900,
  handle: "ama",
  shown_time: "14:05",
  is_post_capture: true,
  edit_signs: edit,
  edit_reason: reason,
});
const models = { read: "haiku", check: "sonnet" };
const image = { base64: "AAAA", mediaType: "image/png" as const };

describe("reading for fraud", () => {
  it("asks the stronger model only for signs of editing, and keeps them when both agree", async () => {
    const plain = fakeClient({ haiku: answer(false) });
    expect(await readForFraud(plain.client, models, image)).toMatchObject({ views: 900, editSigns: false, checkedBy: null });
    expect(plain.calls).toEqual(["haiku"]);

    const both = fakeClient({ haiku: answer(true, "flou"), sonnet: answer(true, "Chiffres mal alignés") });
    expect(await readForFraud(both.client, models, image)).toMatchObject({ editSigns: true, editReason: "Chiffres mal alignés", checkedBy: "sonnet" });
    expect(both.calls).toEqual(["haiku", "sonnet"]);

    const disagree = fakeClient({ haiku: answer(true, "flou"), sonnet: answer(false) });
    expect(await readForFraud(disagree.client, models, image)).toMatchObject({ editSigns: false, editReason: null });
  });

  it("reads nothing once the budget says no, and records what each call used", async () => {
    const used: string[] = [];
    const closed = fakeClient({ haiku: answer(false) });
    const no = { allowed: async () => false, record: async () => {} };
    expect(await readForFraud(closed.client, models, image, no)).toBeNull();
    expect(closed.calls).toEqual([]);

    const once = fakeClient({ haiku: answer(true, "flou"), sonnet: answer(true) });
    let left = 1;
    const gate = {
      allowed: async () => left-- > 0,
      record: async (_f: string, model: string, usage?: { input_tokens: number }) => void used.push(`${model}:${usage?.input_tokens}`),
    };
    // Budget for one call only: no second look, so no editing sign.
    expect(await readForFraud(once.client, models, image, gate)).toMatchObject({ editSigns: false });
    expect(used).toEqual(["haiku:2000"]);
  });
});

describe("reading campaign proofs", () => {
  beforeEach(async () => {
    await prismaFor(env).allowedCountry.upsert({ where: { code: "TG" }, create: { code: "TG" }, update: { enabled: true } });
  });

  async function sentProof() {
    const db = prismaFor(env);
    const owner = await makeUser();
    const campaign = await db.campaign.create({
      data: {
        code: `VZ${Math.floor(Math.random() * 1e6)}`,
        advertiserId: owner.user.id,
        title: "Lancement",
        objective: "AWARENESS",
        package: "BASIC",
        contentCase: "READY",
        budget: 40_000,
        language: "fr",
        status: "ACTIVE",
        fundedAt: new Date(),
        startsAt: new Date(Date.now() - 60_000),
        endsAt: new Date(Date.now() + 7 * 86_400_000),
        countries: JSON.stringify(["TG"]),
        tasks: { create: { network: "TIKTOK", contentType: "PROVIDED_ASSETS", budget: 40_000, position: 0, creatorRatePer1000: 450 } },
      },
      include: { tasks: true },
    });
    const creator = await makeUser();
    await db.socialAccount.create({
      data: {
        userId: creator.user.id,
        network: "TIKTOK",
        handle: "@ama_lome",
        handleKey: `ama${crypto.randomUUID().slice(0, 6)}`,
        verificationCode: crypto.randomUUID(),
        status: "ELIGIBLE",
      },
    });
    const assignment = await db.taskAssignment.create({ data: { taskId: campaign.tasks[0].id, creatorId: creator.user.id } });
    const form = new FormData();
    form.append("file", new File([PNG], "capture.png", { type: "image/png" }));
    form.append("declaredViews", "5000");
    form.append("capturedAt", new Date().toISOString());
    const res = await SELF.fetch(`https://api.test/me/assignments/${assignment.id}/proofs`, {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenFor(creator.email)}` },
      body: form,
    });
    expect(res.status).toBe(201);
    const proof = await db.postProof.findFirstOrThrow({ where: { assignmentId: assignment.id } });
    return { db, assignment, proof };
  }

  it("stores the reading once and raises the post's fraud score", async () => {
    const { db, assignment, proof } = await sentProof();
    // No AI key in tests: the upload read nothing.
    expect(proof.aiReadAt).toBeNull();
    const before = (await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).riskScore;

    let reads = 0;
    const read = async () => {
      reads++;
      return reading({ views: 1000, handle: "kofi.star" });
    };
    expect(await readCampaignProof(env, proof.id, { read })).toBe(true);
    expect(await readCampaignProof(env, proof.id, { read })).toBe(false);
    expect(reads).toBe(1);

    const stored = await db.postProof.findUniqueOrThrow({ where: { id: proof.id } });
    expect(JSON.parse(stored.aiReading!)).toMatchObject({ views: 1000, handle: "kofi.star" });
    const after = await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } });
    // Views 5 000 declared for 1 000 read, and another account: two strong signals.
    expect(after.riskScore).toBe(before + 70);
    // Nothing is decided: the post still waits for the team.
    expect(after.reviewStatus).toBe(assignment.reviewStatus);
  });

  it("leaves the post as it is when the AI reads nothing", async () => {
    const { db, assignment, proof } = await sentProof();
    const before = (await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).riskScore;
    expect(await readCampaignProof(env, proof.id, { read: async () => null })).toBe(false);
    expect((await db.postProof.findUniqueOrThrow({ where: { id: proof.id } })).aiReadAt).toBeNull();
    expect((await db.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).riskScore).toBe(before);
  });
});
