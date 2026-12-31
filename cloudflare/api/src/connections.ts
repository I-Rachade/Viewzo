import { Hono } from "hono";
import { Buffer } from "node:buffer";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { requireAuth, requirePhone, type AuthVars } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { SocialConnection, SocialNetwork } from "./generated/prisma/client";
import { OAUTH_PROVIDERS, type OAuthApp, type OAuthProvider, type OAuthTokens } from "./oauth-providers";
import { accountDb, accountDbOf, allAccountD1s } from "./shards";
import { TokenCrypto } from "./token-crypto";
import type { ConnectionsService } from "./view-counters";

// Creators connect their TikTok, Instagram, Facebook or Threads account so
// Viewzo reads their posts' views itself (backend/src/connections).

const STATE_TTL_MS = 15 * 60 * 1000;
// Refresh a little before the platform says the token expires.
const REFRESH_MARGIN_MS = 10 * 60 * 1000;
// Networks whose login gives a username to compare with the declared one.
const HANDLE_CHECKED: SocialNetwork[] = ["TIKTOK", "INSTAGRAM", "THREADS"];
const NETWORKS: SocialNetwork[] = [
  "TIKTOK",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "SNAPCHAT",
  "X",
  "LINKEDIN",
  "THREADS",
  "TELEGRAM",
  "WHATSAPP_STATUS",
];

/** "@Kossi_TG", "https://www.tiktok.com/@kossi_tg/" → "kossi_tg". */
export function normalizeHandle(raw: string) {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const last = trimmed.split("/").pop() ?? trimmed;
  return last.replace(/^@/, "").split("?")[0].toLowerCase();
}

/** A refusal shown to the creator by its code (see the callback). */
class ConnectionRefused extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function tokenCrypto(env: Env) {
  // Tokens sealed before TOKEN_ENCRYPTION_KEY was set used JWT_SECRET; they
  // stay readable until the creator reconnects.
  return new TokenCrypto(env.TOKEN_ENCRYPTION_KEY || env.JWT_SECRET, [
    ...(env.TOKEN_ENCRYPTION_KEY_PREVIOUS ?? "").split(",").map((k) => k.trim()),
    env.JWT_SECRET,
  ]);
}

/**
 * Connecting by login is hidden for now: creators add their accounts by hand
 * and the team checks them. OAUTH_CONNECTIONS_ENABLED=1 turns it back on.
 */
function app(env: Env, p: OAuthProvider): OAuthApp | null {
  if (env.OAUTH_CONNECTIONS_ENABLED !== "1") return null;
  const vars = env as unknown as Record<string, string | undefined>;
  const clientId = vars[p.env[0]];
  const clientSecret = vars[p.env[1]];
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function provider(network: SocialNetwork) {
  const p = OAUTH_PROVIDERS.find((x) => x.network === network);
  if (!p) fail(404, "Not Found");
  return p;
}

const redirectUri = (env: Env, network: SocialNetwork) =>
  `${env.API_PUBLIC_URL ?? "http://localhost:3001"}/connections/${network.toLowerCase()}/callback`;

const sign = (env: Env, payload: string) => createHmac("sha256", env.JWT_SECRET).update(`connect:${payload}`).digest("base64url");

// Signed so nobody can attach their platform account to someone else.
export function state(env: Env, userId: string, network: SocialNetwork) {
  const payload = `${userId}.${network}.${Date.now() + STATE_TTL_MS}.${randomBytes(6).toString("hex")}`;
  return `${Buffer.from(payload).toString("base64url")}.${sign(env, payload)}`;
}

function readState(env: Env, value: string, network: SocialNetwork) {
  const [encoded, sig] = (value ?? "").split(".");
  const payload = Buffer.from(encoded ?? "", "base64url").toString();
  const expected = Buffer.from(sign(env, payload));
  const given = Buffer.from(sig ?? "");
  const [userId, net, exp] = payload.split(".");
  if (expected.length !== given.length || !timingSafeEqual(expected, given) || net !== network || Number(exp) < Date.now()) {
    throw new ConnectionRefused("Lien de connexion expiré, recommence");
  }
  return userId;
}

function seal(env: Env, t: OAuthTokens) {
  const crypto = tokenCrypto(env);
  return {
    accessToken: crypto.encrypt(t.accessToken),
    refreshToken: t.refreshToken ? crypto.encrypt(t.refreshToken) : null,
    expiresAt: t.expiresAt ?? null,
    refreshExpiresAt: t.refreshExpiresAt ?? null,
    externalId: t.externalId ?? null,
    handle: t.handle ?? null,
    extra: t.extra ? crypto.encrypt(JSON.stringify(t.extra)) : null,
  };
}

function open(env: Env, row: SocialConnection): OAuthTokens {
  const crypto = tokenCrypto(env);
  return {
    accessToken: crypto.decrypt(row.accessToken),
    refreshToken: row.refreshToken ? crypto.decrypt(row.refreshToken) : undefined,
    expiresAt: row.expiresAt ?? undefined,
    refreshExpiresAt: row.refreshExpiresAt ?? undefined,
    externalId: row.externalId ?? undefined,
    handle: row.handle ?? undefined,
    extra: row.extra ? (JSON.parse(crypto.decrypt(row.extra)) as Record<string, string>) : undefined,
  };
}

/**
 * The platform account must be the one the creator declared in "Mes
 * comptes", and not linked to another Viewzo account: otherwise someone could
 * send their login link to a big creator and count that creator's views.
 */
async function assertSameAccount(env: Env, userId: string, network: SocialNetwork, tokens: OAuthTokens) {
  const db = prismaFor(env);
  const account = await db.socialAccount.findUnique({ where: { userId_network: { userId, network } } });
  if (!account || account.status === "SUSPENDED") {
    throw new ConnectionRefused("Ajoute d’abord ce compte dans « Mes comptes »", "NOT_DECLARED");
  }
  const declared = normalizeHandle(account.handle);
  const connected = tokens.handle ? normalizeHandle(tokens.handle) : null;
  if (HANDLE_CHECKED.includes(network) && connected && declared && connected !== declared) {
    throw new ConnectionRefused(`Ce compte (@${connected}) n’est pas celui déclaré (@${declared})`, "OTHER_ACCOUNT");
  }
  if (tokens.externalId) {
    // Connections are in the base of each account (src/shards.ts): all are asked.
    let other = null;
    for (const d1 of allAccountD1s(env)) {
      other ??= await accountDbOf(d1).socialConnection.findFirst({
        where: { network, externalId: tokens.externalId, userId: { not: userId } },
        select: { id: true },
      });
    }
    if (other) throw new ConnectionRefused("Ce compte est déjà relié à un autre compte Viewzo", "LINKED_ELSEWHERE");
  }
}

/** The platform sent the creator back: trade the code for tokens. */
export async function connectionCallback(env: Env, network: SocialNetwork, code: string, stateValue: string) {
  const userId = readState(env, stateValue, network);
  const p = provider(network);
  const a = app(env, p);
  if (!a) throw new ConnectionRefused("Réseau non configuré");
  const tokens = await p.exchange(a, code, redirectUri(env, network));
  await assertSameAccount(env, userId, network, tokens);
  const data = seal(env, tokens);
  await accountDb(env, userId).socialConnection.upsert({
    where: { userId_network: { userId, network } },
    create: { userId, network, ...data },
    update: { ...data, lastError: null },
  });
}

/** Working tokens for the view counters, refreshed when needed. */
export function connectionsFor(env: Env): ConnectionsService {
  const failWith = async (userId: string, network: SocialNetwork, message: string) => {
    console.warn(`${network} connection of ${userId}: ${message}`);
    await accountDb(env, userId).socialConnection.updateMany({
      where: { userId, network },
      data: { lastError: message.slice(0, 300) },
    });
  };
  return {
    fail: failWith,
    async usable(userId, network) {
      const db = accountDb(env, userId);
      const row = await db.socialConnection.findUnique({ where: { userId_network: { userId, network } } });
      if (!row) return null;
      let tokens = open(env, row);
      const p = provider(network);
      const a = app(env, p);
      if (p.refresh && a && row.expiresAt && row.expiresAt.getTime() - REFRESH_MARGIN_MS < Date.now()) {
        try {
          tokens = { ...tokens, ...(await p.refresh(a, tokens)) };
          await db.socialConnection.update({ where: { id: row.id }, data: { ...seal(env, tokens), lastError: null } });
        } catch (e) {
          await failWith(userId, network, (e as Error).message);
          return null;
        }
      }
      return { accessToken: tokens.accessToken, externalId: row.externalId, extra: tokens.extra ?? {} };
    },
  };
}

function networkParam(value: string) {
  if (!NETWORKS.includes(value as SocialNetwork)) {
    fail(400, `Validation failed (enum string is expected)`);
  }
  return value as SocialNetwork;
}

/** /me/connections */
export const connections = new Hono<{ Bindings: Env; Variables: AuthVars }>();
connections.use("*", requireAuth, requirePhone);

/** Every platform, whether it can be connected here and if it is. */
connections.get("/", async (c) => {
  const rows = await accountDb(c.env, c.var.userId).socialConnection.findMany({ where: { userId: c.var.userId } });
  return c.json(
    OAUTH_PROVIDERS.map((p) => {
      const row = rows.find((r) => r.network === p.network);
      return {
        network: p.network,
        available: !!app(c.env, p),
        connected: !!row,
        handle: row?.handle ?? null,
        lastError: row?.lastError ?? null,
        connectedAt: row?.createdAt ?? null,
      };
    }),
  );
});

// The app or the website opens this URL in the browser.
connections.get("/:network/start", (c) => {
  const network = networkParam(c.req.param("network"));
  const p = provider(network);
  const a = app(c.env, p);
  if (!a) fail(400, "Connexion pas encore disponible pour ce réseau");
  return c.json({ url: p.authorizeUrl(a, redirectUri(c.env, network), state(c.env, c.var.userId, network)) });
});

connections.delete("/:network", async (c) => {
  const network = networkParam(c.req.param("network"));
  await accountDb(c.env, c.var.userId).socialConnection.deleteMany({ where: { userId: c.var.userId, network } });
  return c.body(null, 204);
});

/** /connections/:network/callback: where the platforms send the creator back. */
export const connectionCallbacks = new Hono<{ Bindings: Env }>();

connectionCallbacks.get("/:network/callback", async (c) => {
  const network = c.req.param("network").toUpperCase() as SocialNetwork;
  const web = (c.env.WEB_ORIGIN ?? "http://localhost:3000").split(",")[0];
  const back = (status: string, reason?: string) =>
    c.redirect(`${web}/connexions?${new URLSearchParams({ network, status, ...(reason ? { reason } : {}) })}`, 302);
  const code = c.req.query("code");
  if (!NETWORKS.includes(network) || c.req.query("error") || !code) return back("cancelled");
  try {
    await connectionCallback(c.env, network, code, c.req.query("state") ?? "");
    return back("ok");
  } catch (e) {
    console.warn(`${network} callback: ${(e as Error).message}`);
    // Our own refusals (wrong account) are shown to the creator, as a code:
    // free text in the link could be used to show anything on our page.
    return back("error", e instanceof ConnectionRefused ? e.code : undefined);
  }
});
