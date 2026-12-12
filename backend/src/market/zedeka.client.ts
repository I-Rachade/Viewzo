import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

// Zedeka's partner API (I-Rachade/ZEDEKA, backend/API-PARTENAIRES.md, "API 1"):
// Viewzo hands a Marché order to Zedeka, a Zedeka courier picks it up at the
// shop, delivers it and collects the cash. Statuses come back on our webhook.

export type ZedekaStatus =
  'pending' | 'accepted' | 'picked_up' | 'delivered' | 'cancelled' | 'released';

export type ZedekaDelivery = {
  ref: string;
  code: string;
  status: ZedekaStatus;
  acceptBy: string | null;
  courier: { firstName: string } | null;
  fee: number;
  cashToCollect: number;
  codAmount: number;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  reason: string | null;
};

export type ZedekaPlace = {
  address: string;
  latitude: number;
  longitude: number;
  name: string;
  phone: string;
};

export type ZedekaDeliveryInput = {
  ref: string;
  pickup: ZedekaPlace;
  dropoff: ZedekaPlace;
  codAmount: number;
  payer: 'MERCHANT' | 'CUSTOMER';
  paymentMethod: 'CASH' | 'MOBILE_MONEY';
  weightKg?: number;
  note?: string;
};

const TIMEOUT_MS = 10_000;
// Zedeka signs its calls; an older message is refused (replay).
const MAX_AGE_S = 300;

@Injectable()
export class ZedekaClient {
  private readonly logger = new Logger(ZedekaClient.name);

  constructor(private readonly config: ConfigService) {}

  private get base() {
    const url = (this.config.get<string>('ZEDEKA_API_URL') ?? '').trim();
    return url.replace(/\/+$/, '');
  }

  private get key() {
    return (this.config.get<string>('ZEDEKA_API_KEY') ?? '').trim();
  }

  /** The key and the address are set: deliveries can be sent. */
  get configured() {
    return Boolean(this.base && this.key.startsWith('zdk_'));
  }

  create(input: ZedekaDeliveryInput) {
    return this.call('POST', '/livraisons', input);
  }

  get(ref: string) {
    return this.call('GET', `/livraisons/${encodeURIComponent(ref)}`);
  }

  cancel(ref: string, reason?: string) {
    return this.call('POST', `/livraisons/${encodeURIComponent(ref)}/annuler`, {
      reason,
    });
  }

  /**
   * Checks the X-Zedeka-Signature of a webhook: HMAC-SHA256 of
   * "timestamp.raw body" with our secret. Without a secret nothing is
   * trusted from the body anyway: the delivery is re-read from Zedeka.
   */
  verify(rawBody: Buffer | undefined, timestamp?: string, signature?: string) {
    const secret = (
      this.config.get<string>('ZEDEKA_WEBHOOK_SECRET') ?? ''
    ).trim();
    if (!secret) return true;
    if (!rawBody || !timestamp || !signature) return false;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > MAX_AGE_S) {
      return false;
    }
    const expected =
      'sha256=' +
      createHmac('sha256', secret)
        .update(`${timestamp}.${rawBody.toString('utf8')}`)
        .digest('hex');
    return (
      signature.length === expected.length &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    );
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<ZedekaDelivery> {
    if (!this.configured) {
      throw new ServiceUnavailableException('Livraison Zedeka indisponible');
    }
    let res: Response;
    try {
      res = await fetch(`${this.base}/api/partenaires/v1${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.warn(`Zedeka ${method} ${path} : ${(err as Error).message}`);
      throw new ServiceUnavailableException(
        'Zedeka ne répond pas : réessaie dans un instant',
      );
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
    } & Partial<ZedekaDelivery>;
    if (res.ok) return data as ZedekaDelivery;
    const message = data.error ?? `Erreur Zedeka ${res.status}`;
    this.logger.warn(`Zedeka ${method} ${path} : ${res.status} ${message}`);
    if (res.status === 409) throw new ConflictException(message);
    if (res.status === 400) throw new BadRequestException(message);
    // 401 (our key), 404, 429, 5xx: nothing the shop can fix.
    throw new ServiceUnavailableException(
      'Zedeka n’a pas pu traiter la demande : réessaie plus tard',
    );
  }
}
