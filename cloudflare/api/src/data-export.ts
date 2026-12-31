import { fileView } from "./campaign-files";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { readSettings } from "./notification-settings";
import { proofView } from "./proof-views";
import { deviceOf } from "./devices";
import { accountDb } from "./shards";
import { getById, jsonList, toView } from "./users";

/**
 * "Télécharger mes données": everything Viewzo keeps that is about this
 * person or that they gave, in one JSON file. Left out: secrets (password
 * hash, platform tokens), and what is about others (buyers of their shop,
 * who reviewed them). Links to files work for 6 hours at least.
 */
export async function exportData(env: Env, userId: string, now = new Date()) {
  const db = prismaFor(env);
  // What is about the person alone is in the base of the account (src/shards.ts).
  const own = accountDb(env, userId);
  const mine = { where: { userId }, orderBy: { createdAt: "asc" } } as const;
  // A few at a time: a Worker opens at most six connections at once anyway.
  const [user, terms, sessions, identity, accounts, skills, connections] = await Promise.all([
    getById(env, userId),
    own.termsAcceptance.findMany({ where: { userId }, orderBy: { acceptedAt: "asc" } }),
    own.session.findMany(mine),
    own.identityCheck.findMany(mine),
    db.socialAccount.findMany(mine),
    db.creatorSkills.findUnique({ where: { userId } }),
    own.socialConnection.findMany(mine),
  ]);
  const [campaigns, files, assignments, disputes, transactions, payments, notifications, notes] = await Promise.all([
    db.campaign.findMany({ where: { advertiserId: userId }, orderBy: { createdAt: "asc" }, include: { tasks: true } }),
    db.campaignFile.findMany({ where: { ownerId: userId }, orderBy: { createdAt: "asc" } }),
    db.taskAssignment.findMany({
      where: { creatorId: userId },
      orderBy: { acceptedAt: "asc" },
      include: {
        task: { select: { network: true, contentType: true, campaign: { select: { code: true, title: true } } } },
        proofs: { orderBy: { uploadedAt: "asc" } },
        snapshots: { orderBy: { takenAt: "asc" }, select: { views: true, source: true, takenAt: true } },
      },
    }),
    db.dispute.findMany({ where: { openedById: userId }, orderBy: { createdAt: "asc" } }),
    db.transaction.findMany(mine),
    db.payment.findMany(mine),
    own.notification.findMany(mine),
    own.staffNote.findMany(mine),
  ]);
  const [brandOrders, invoices] = await Promise.all([
    db.brandAccountOrder.findMany({
      where: { advertiserId: userId },
      orderBy: { createdAt: "asc" },
      include: { accounts: { select: { network: true, city: true, displayName: true, bio: true, status: true } } },
    }),
    db.invoice.findMany({ where: { advertiserId: userId }, orderBy: { createdAt: "asc" } }),
  ]);
  const [shop, products, sales, lives, orders, availability, reminders] = await Promise.all([
    db.shop.findUnique({ where: { ownerId: userId } }),
    db.liveProduct.findMany({ where: { sellerId: userId }, orderBy: { createdAt: "asc" } }),
    db.liveSale.findMany({ where: { sellerId: userId }, orderBy: { createdAt: "asc" } }),
    db.liveSession.findMany({ where: { creatorId: userId }, orderBy: { createdAt: "asc" } }),
    db.marketInquiry.findMany({ where: { buyerId: userId }, orderBy: { createdAt: "asc" } }),
    db.liveAvailability.findUnique({ where: { userId } }),
    own.liveReminder.findMany(mine),
  ]);

  return {
    exportedAt: now.toISOString(),
    account: toView(env, user),
    notificationSettings: readSettings(user.notificationSettings),
    // What the team wrote down about this person.
    teamNotes: notes.map((n) => ({ text: n.body, at: n.createdAt })),
    termsAccepted: terms.map((t) => ({ version: t.version, acceptedAt: t.acceptedAt, ip: t.ip })),
    devices: sessions.map((s) => ({
      ...deviceOf(s.userAgent),
      ip: s.ip,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      endedAt: s.revokedAt,
    })),
    identityChecks: identity.map((i) => ({
      status: i.status,
      fullName: i.fullName,
      dateOfBirth: i.dateOfBirth,
      documentType: i.documentType,
      documentCountry: i.documentCountry,
      documentNumberLast4: i.documentNumberLast4,
      reason: i.reason,
      createdAt: i.createdAt,
      reviewedAt: i.reviewedAt,
    })),
    socialAccounts: accounts.map((a) => ({
      network: a.network,
      handle: a.handle,
      status: a.status,
      statusReason: a.statusReason,
      followers: a.followers,
      avgStatusViews: a.avgStatusViews,
      createdAt: a.createdAt,
    })),
    platformConnections: connections.map((x) => ({
      network: x.network,
      handle: x.handle,
      externalId: x.externalId,
      createdAt: x.createdAt,
    })),
    creatorSkills: skills && {
      ...lists(skills, ["taskTypes", "specialties", "exampleLinks", "languages", "countries", "cities", "themes"]),
      userId: undefined,
    },
    publications: assignments.map((a) => ({
      campaign: a.task.campaign,
      network: a.task.network,
      contentType: a.task.contentType,
      status: a.status,
      reviewStatus: a.reviewStatus,
      reviewReason: a.reviewReason,
      postUrl: a.postUrl,
      acceptedAt: a.acceptedAt,
      submittedAt: a.submittedAt,
      validViews: a.validViews,
      earned: a.earned,
      views: a.snapshots,
      proofs: a.proofs.map((p) => ({ ...proofView(env, p), ip: p.ip, deviceId: p.deviceId })),
    })),
    disputes: disputes.map((d) => ({
      reason: d.reason,
      status: d.status,
      outcome: d.outcome,
      decisionReason: d.decisionReason,
      createdAt: d.createdAt,
      decidedAt: d.decidedAt,
    })),
    campaigns: campaigns.map((x) =>
      lists(x, ["countries", "cities", "assetUrls", "mandatoryElements", "forbiddenElements", "examples"]),
    ),
    // Comptes marque: the orders, what was accepted and from where, the invoices.
    brandOrders: brandOrders.map((o) => ({ ...lists(o, ["cities", "keywords"]), targeting: readJson(o.targeting) })),
    invoices: invoices.map((i) => ({ ...i, lines: readJson(i.lines) })),
    campaignFiles: files.map((f) => ({ ...fileView(env, f), campaignId: f.campaignId, createdAt: f.createdAt })),
    wallet: {
      transactions: transactions.map((t) => ({
        type: t.type,
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        availableAt: t.availableAt,
        note: t.note,
        createdAt: t.createdAt,
      })),
      payments: payments.map((p) => ({
        kind: p.kind,
        reference: p.reference,
        amount: p.amount,
        currency: p.currency,
        phone: p.phone,
        beneficiaryName: p.beneficiaryName,
        operator: p.operator,
        status: p.status,
        createdAt: p.createdAt,
        completedAt: p.completedAt,
      })),
    },
    shop,
    products,
    liveSales: sales.map((s) => lists(s, ["countries", "productIds"])),
    livesAsCreator: lives,
    liveAvailability: availability,
    liveReminders: reminders.map((r) => ({ sessionId: r.sessionId, createdAt: r.createdAt })),
    orders: orders.map((o) => ({
      code: o.code,
      name: o.name,
      variant: o.variant,
      quantity: o.quantity,
      unitPrice: o.unitPrice,
      buyerName: o.buyerName,
      buyerPhone: o.buyerPhone,
      deliveryAddress: o.deliveryAddress,
      createdAt: o.createdAt,
    })),
    notifications: notifications.map((n) => ({ type: n.type, title: n.title, body: n.body, createdAt: n.createdAt })),
  };
}

/** A row with its lists, kept as JSON text in D1, as real lists. */
function readJson(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

function lists<T extends object, K extends keyof T>(row: T, keys: K[]) {
  return { ...row, ...(Object.fromEntries(keys.map((k) => [k, jsonList(row[k] as string)])) as Record<K, string[]>) };
}
