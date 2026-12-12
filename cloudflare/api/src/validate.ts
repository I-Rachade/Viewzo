import type { Context } from "hono";
import { fail } from "./errors";

/**
 * Request bodies checked like the backend's ValidationPipe (whitelist,
 * forbidNonWhitelisted): every field has rules, unknown fields are refused,
 * and all problems come back together as a 400 with a list of messages.
 */
export type Rule = (value: unknown, field: string) => string | null;
export type Spec = Record<string, { optional?: boolean; rules: Rule[] }>;

export const isString: Rule = (v, f) => (typeof v === "string" ? null : `${f} must be a string`);

export const length =
  (min: number, max: number, message?: string): Rule =>
  (v, f) =>
    typeof v === "string" && v.length >= min && v.length <= max
      ? null
      : (message ?? `${f} must be longer than or equal to ${min} and shorter than or equal to ${max} characters`);

export const matches =
  (re: RegExp, message?: string): Rule =>
  (v, f) =>
    typeof v === "string" && re.test(v) ? null : (message ?? `${f} must match ${re} regular expression`);

export const oneOf =
  (values: readonly string[]): Rule =>
  (v, f) =>
    typeof v === "string" && values.includes(v) ? null : `${f} must be one of the following values: ${values.join(", ")}`;

/** At least 8 characters with a letter and a digit (IsPassword). */
export const password: Rule[] = [
  isString,
  length(8, 128, "Le mot de passe doit contenir au moins 8 caractères"),
  matches(/[A-Za-z]/, "Le mot de passe doit contenir au moins une lettre"),
  matches(/\d/, "Le mot de passe doit contenir au moins un chiffre"),
];

export const identifier = { rules: [isString, length(6, 254)] };
export const sixDigits = (message?: string) => ({ rules: [matches(/^\d{6}$/, message)] });

export function check<T>(body: unknown, spec: Spec): T {
  const input = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const messages: string[] = [];
  for (const key of Object.keys(input)) {
    if (!(key in spec)) messages.push(`property ${key} should not exist`);
  }
  for (const [field, { optional, rules }] of Object.entries(spec)) {
    const value = input[field];
    if (value === undefined || value === null) {
      if (optional) continue;
    }
    for (const rule of rules) {
      const message = rule(value, field);
      if (message) messages.push(message);
    }
  }
  if (messages.length) fail(400, messages);
  return input as T;
}

/** The JSON body (an empty or unreadable body counts as {}), checked. */
export async function body<T>(c: Context, spec: Spec): Promise<T> {
  const text = await c.req.text();
  let parsed: unknown = {};
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      fail(400, "Unexpected token in JSON body");
    }
  }
  return check<T>(parsed, spec);
}
