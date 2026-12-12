import type { MiddlewareHandler } from "hono";
import type { AuthVars } from "./auth";
import { prismaFor } from "./db";
import type { Env } from "./env";
import { fail } from "./errors";
import type { StaffRole } from "./generated/prisma/client";
import { clientIp } from "./ratelimit";
import { jsonList } from "./users";

/** The team member behind a back-office request, set by requireStaff. */
export interface StaffActor {
  userId: string;
  role: StaffRole;
  // Empty: every country.
  countries: string[];
  ip?: string;
}

export type StaffVars = AuthVars & { staff: StaffActor };

// Who may take which decision, from the specification's roles table.
export const MODERATION: StaffRole[] = ["SUPER_ADMIN", "COUNTRY_MANAGER", "MODERATOR"];
export const FINANCE: StaffRole[] = ["SUPER_ADMIN", "FINANCE"];

/**
 * After requireAuth: only Viewzo team members with an allowed role go
 * through. Without roles, every role may read (as StaffGuard without
 * @StaffRoles).
 */
export function requireStaff(roles?: StaffRole[]): MiddlewareHandler<{ Bindings: Env; Variables: StaffVars }> {
  return async (c, next) => {
    const found = await prismaFor(c.env).user.findUnique({
      where: { id: c.var.userId },
      select: { role: true, staffRole: true, staffCountries: true },
    });
    if (found?.role !== "STAFF" || !found.staffRole) fail(403, "Forbidden");
    if (roles && !roles.includes(found.staffRole)) fail(403, "Ton rôle ne permet pas cette action");
    c.set("staff", {
      userId: c.var.userId,
      role: found.staffRole,
      countries: jsonList(found.staffCountries),
      ip: clientIp(c.req.raw),
    });
    await next();
  };
}

/** Countries the member is limited to, or null for all of them. */
export function countryScope(actor: StaffActor): string[] | null {
  if (actor.role === "SUPER_ADMIN" || actor.countries.length === 0) return null;
  return actor.countries;
}

/** Throws unless the member works on (one of) the given countries. */
export function assertCountry(actor: StaffActor, country: string | string[]) {
  const scope = countryScope(actor);
  if (!scope) return;
  const wanted = Array.isArray(country) ? country : [country];
  if (!wanted.some((c) => scope.includes(c))) fail(403, "Hors de tes pays");
}

/** No one decides on their own account, campaign, post or money. */
export function assertNotSelf(actor: StaffActor, ownerId: string) {
  if (actor.userId === ownerId) {
    fail(403, "Tu ne peux pas décider sur ton propre compte : demande à un collègue");
  }
}
