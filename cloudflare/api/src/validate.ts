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

/** Every problem of the body against the spec, without throwing. */
export function problems(body: unknown, spec: Spec): string[] {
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
  return messages;
}

export function check<T>(body: unknown, spec: Spec): T {
  const messages = problems(body, spec);
  if (messages.length) fail(400, messages);
  return (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as T;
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

export const isBoolean: Rule = (v, f) => (typeof v === "boolean" ? null : `${f} must be a boolean value`);

export const maxLength =
  (max: number): Rule =>
  (v, f) =>
    typeof v === "string" && v.length <= max ? null : `${f} must be shorter than or equal to ${max} characters`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid: Rule = (v, f) => (typeof v === "string" && UUID.test(v) ? null : `${f} must be a UUID`);

/** IsEnum: the message lists the values like class-validator. */
export const isEnum =
  (values: readonly string[]): Rule =>
  (v, f) =>
    typeof v === "string" && values.includes(v) ? null : `${f} must be one of the following values: ${values.join(", ")}`;

export const isArray: Rule = (v, f) => (Array.isArray(v) ? null : `${f} must be an array`);

export const arrayMaxSize =
  (max: number, message?: string): Rule =>
  (v, f) =>
    Array.isArray(v) && v.length <= max ? null : (message ?? `${f} must contain no more than ${max} elements`);

export const arrayMinSize =
  (min: number): Rule =>
  (v, f) =>
    Array.isArray(v) && v.length >= min ? null : `${f} must contain at least ${min} elements`;

/**
 * A rule applied to every element of a list (class-validator's each: true).
 * The message gets "each value in " in front, as class-validator does.
 */
export const each =
  (rule: Rule): Rule =>
  (v, f) => {
    if (!Array.isArray(v)) return rule(v, f) && `each value in ${rule(v, f)}`;
    const bad = v.map((item) => rule(item, f)).find((m) => m);
    return bad ? `each value in ${bad}` : null;
  };

/** Path parameter checked like ParseUUIDPipe. */
export function uuidParam(value: string) {
  if (!UUID.test(value)) fail(400, "Validation failed (uuid is expected)");
  return value;
}

export const isInt: Rule = (v, f) => (typeof v === "number" && Number.isInteger(v) ? null : `${f} must be an integer number`);
export const min =
  (n: number): Rule =>
  (v, f) =>
    typeof v === "number" && v >= n ? null : `${f} must not be less than ${n}`;
export const max =
  (n: number): Rule =>
  (v, f) =>
    typeof v === "number" && v <= n ? null : `${f} must not be greater than ${n}`;
export const minLength =
  (n: number): Rule =>
  (v, f) =>
    typeof v === "string" && v.length >= n ? null : `${f} must be longer than or equal to ${n} characters`;

/** IsUrl({ require_protocol: true }): http(s) with a dotted host. */
export const isUrl: Rule = (v, f) => {
  if (typeof v !== "string") return `${f} must be a URL address`;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".") && !/\s/.test(v) ? null : `${f} must be a URL address`;
  } catch {
    return `${f} must be a URL address`;
  }
};

/** A rule with the DTO's own message instead of class-validator's. */
export const withMessage =
  (rule: Rule, message: string): Rule =>
  (v, f) =>
    rule(v, f) ? message : null;

export const equals =
  (expected: unknown, message?: string): Rule =>
  (v, f) =>
    v === expected ? null : (message ?? `${f} must be equal to ${String(expected)}`);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
/** IsDateString: an ISO 8601 date. */
export const isDateString: Rule = (v, f) =>
  typeof v === "string" && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v)) ? null : `${f} must be a valid ISO 8601 date string`;
