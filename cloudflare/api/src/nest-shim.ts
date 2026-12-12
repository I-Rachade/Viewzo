import { HTTPException } from "hono/http-exception";
import type { Env } from "./env";

/**
 * The few NestJS pieces the ported payment gateways use, so their code stays
 * line for line the same as backend/src/wallet/gateways.
 */

const REASONS: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 503: "Service Unavailable" };

class NestHttpError extends HTTPException {
  constructor(status: 400 | 401 | 503, message?: string) {
    const body = { statusCode: status, message: message ?? REASONS[status], ...(message ? { error: REASONS[status] } : {}) };
    super(status, { message: body.message, res: Response.json(body, { status }) });
  }
}

export class BadRequestException extends NestHttpError {
  constructor(message?: string) {
    super(400, message);
  }
}

export class UnauthorizedException extends NestHttpError {
  constructor(message?: string) {
    super(401, message);
  }
}

export class ServiceUnavailableException extends NestHttpError {
  constructor(message?: string) {
    super(503, message);
  }
}

export class Logger {
  constructor(private readonly context: string) {}
  error(message: string, error?: unknown) {
    console.error(`[${this.context}] ${message}`, error ?? "");
  }
  warn(message: string) {
    console.warn(`[${this.context}] ${message}`);
  }
  log(message: string) {
    console.log(`[${this.context}] ${message}`);
  }
}

/** ConfigService over the Worker's vars and secrets. */
export class ConfigService {
  constructor(private readonly env: Env) {}
  get<T = string>(key: string, fallback?: T): T {
    const value = (this.env as unknown as Record<string, unknown>)[key];
    return (value === undefined || value === "" ? fallback : value) as T;
  }
}
