import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { inZedekaArea } from './market-rules';
import { ZedekaClient } from './zedeka.client';

const client = (env: Record<string, string>) =>
  new ZedekaClient(new ConfigService(env));

describe('ZedekaClient', () => {
  const secret = 'whsec_test';
  const body = Buffer.from('{"event":"delivery.status"}');
  const sign = (ts: string, raw = body) =>
    'sha256=' +
    createHmac('sha256', secret)
      .update(`${ts}.${raw.toString()}`)
      .digest('hex');

  it('is configured only with an address and a zdk_ key', () => {
    expect(client({}).configured).toBe(false);
    expect(
      client({ ZEDEKA_API_URL: 'https://z', ZEDEKA_API_KEY: 'abc' }).configured,
    ).toBe(false);
    expect(
      client({ ZEDEKA_API_URL: 'https://z', ZEDEKA_API_KEY: 'zdk_x' })
        .configured,
    ).toBe(true);
  });

  it('checks the webhook signature and its age', () => {
    const z = client({ ZEDEKA_WEBHOOK_SECRET: secret });
    const now = String(Math.floor(Date.now() / 1000));
    expect(z.verify(body, now, sign(now))).toBe(true);
    expect(z.verify(Buffer.from('{}'), now, sign(now))).toBe(false);
    expect(z.verify(body, now, 'sha256=00')).toBe(false);
    expect(z.verify(undefined, now, sign(now))).toBe(false);
    const old = String(Math.floor(Date.now() / 1000) - 600);
    expect(z.verify(body, old, sign(old))).toBe(false);
  });

  it('trusts nothing from the body without a secret (re-read anyway)', () => {
    expect(client({}).verify(undefined)).toBe(true);
  });
});

describe('inZedekaArea', () => {
  it('keeps Lomé and leaves out the rest', () => {
    expect(inZedekaArea(6.1319, 1.2228)).toBe(true); // Bè
    expect(inZedekaArea(6.2, 1.18)).toBe(true); // Agoè
    expect(inZedekaArea(9.55, 1.19)).toBe(false); // Kara
    expect(inZedekaArea(6.37, 2.39)).toBe(false); // Cotonou
    expect(inZedekaArea(null, 1.2)).toBe(false);
  });
});
