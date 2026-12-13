import { verifyWithJwks } from "hono/jwt";
import type { Env } from "./env";
import { fail } from "./errors";

// Same checks as backend/src/auth/google-identity.service.ts: Google's
// signature, one of our client ids, Google as issuer, a verified e-mail.
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";

export function googleClientIds(env: Env) {
  return (env.GOOGLE_CLIENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export async function verifyGoogleToken(env: Env, idToken: string) {
  const audience = googleClientIds(env);
  if (!audience.length) fail(503, "La connexion avec Google n’est pas encore disponible");
  let payload: Record<string, unknown>;
  try {
    payload = (await verifyWithJwks(idToken, {
      jwks_uri: GOOGLE_CERTS,
      allowedAlgorithms: ["RS256"],
      verification: { aud: audience, iss: /^(https:\/\/)?accounts\.google\.com$/ },
    })) as Record<string, unknown>;
  } catch {
    fail(401, "Connexion Google refusée, réessaie");
  }
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (!email || payload.email_verified !== true) {
    fail(401, "Ce compte Google n’a pas d’adresse e-mail vérifiée");
  }
  return { email, firstName: typeof payload.given_name === "string" ? payload.given_name : undefined };
}
