import type { Env } from "./env";
import { fail } from "./errors";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Cloudflare Email Sending over its REST API, as backend/src/mail. Without
 * MAIL_PROVIDER the mail goes to the log (development only: the config check
 * refuses that in production).
 */
/** Simulated accounts of the load test: their address is on loadtest.invalid. */
const FAKE_DOMAIN = "@loadtest.invalid";
const FAKE_DELAY_MS = 100;

/** Beta load test only (FAKE_MAIL=on): a mail to a simulated account is not sent, only waited for. */
export const isFakeMail = (env: Env, to: string) =>
  env.FAKE_MAIL === "on" && env.ENVIRONMENT !== "production" && to.endsWith(FAKE_DOMAIN);

export async function sendMail(env: Env, mail: Mail) {
  if (isFakeMail(env, mail.to)) {
    await new Promise((r) => setTimeout(r, FAKE_DELAY_MS));
    return;
  }
  if (env.MAIL_PROVIDER !== "cloudflare") {
    console.log(`[mail] to ${mail.to}: ${mail.subject}`);
    return;
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/email/sending/send`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_EMAIL_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: env.MAIL_FROM || "noreply@viewzo.app", ...mail }),
    });
  } catch (e) {
    console.error("Cloudflare mail unreachable", e);
    fail(503, "Envoi de l'e-mail impossible");
  }
  if (!res.ok) {
    console.error(`Cloudflare mail ${res.status}: ${await res.text()}`);
    fail(503, "Envoi de l'e-mail impossible");
  }
}
