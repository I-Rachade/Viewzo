import { HTTPException } from "hono/http-exception";

const REASONS: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  413: "Payload Too Large",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

export type FailStatus = 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503;

/**
 * Same shape as NestJS errors, so the web and the app read them unchanged.
 * A plain message gives { statusCode, message, error }, like
 * `new UnauthorizedException('…')`; an object with a code gives
 * { statusCode, message, code, … }, like `new ForbiddenException({ code, … })`.
 */
export function fail(
  status: FailStatus,
  message: string | string[],
  codeOrExtra?: string | Record<string, unknown>,
): never {
  const extra = typeof codeOrExtra === "string" ? { code: codeOrExtra } : codeOrExtra;
  const body = extra
    ? { message, ...extra }
    : { statusCode: status, message, error: REASONS[status] };
  throw new HTTPException(status, { res: Response.json(body, { status }) });
}
