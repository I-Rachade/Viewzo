import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  ZedekaClient,
  ZedekaDelivery,
  ZedekaDeliveryInput,
  ZedekaStatus,
} from '../src/market/zedeka.client';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';
import { SMS_SENDER, SmsSender } from '../src/sms/sms-sender';

class CapturingSmsSender implements SmsSender {
  last = new Map<string, string>();
  send(phone: string, message: string) {
    this.last.set(phone, message.match(/\d{6}/)![0]);
    return Promise.resolve();
  }
}

/** Zedeka's partner API, in memory. */
class FakeZedeka {
  configured = true;
  sent: ZedekaDeliveryInput[] = [];
  deliveries = new Map<string, ZedekaDelivery>();
  signatureOk = true;

  create(input: ZedekaDeliveryInput) {
    this.sent.push(input);
    const existing = this.deliveries.get(input.ref);
    if (existing) return Promise.resolve(existing);
    const d: ZedekaDelivery = {
      ref: input.ref,
      code: `ZD-TEST-${this.deliveries.size + 1}`.padEnd(12, 'X'),
      status: 'pending',
      acceptBy: new Date(Date.now() + 900_000).toISOString(),
      courier: null,
      fee: 700,
      cashToCollect: input.codAmount + 700,
      codAmount: input.codAmount,
      pickedUpAt: null,
      deliveredAt: null,
      cancelledAt: null,
      reason: null,
    };
    this.deliveries.set(input.ref, d);
    return Promise.resolve(d);
  }

  get(ref: string) {
    return Promise.resolve(this.deliveries.get(ref)!);
  }

  cancel(ref: string, reason?: string) {
    return Promise.resolve(this.move(ref, 'cancelled', reason));
  }

  move(ref: string, status: ZedekaStatus, reason?: string) {
    const d = this.deliveries.get(ref)!;
    const now = new Date().toISOString();
    Object.assign(d, {
      status,
      courier: status === 'pending' ? null : { firstName: 'Komi' },
      pickedUpAt: status === 'picked_up' ? now : d.pickedUpAt,
      deliveredAt: status === 'delivered' ? now : d.deliveredAt,
      cancelledAt: status === 'cancelled' ? now : d.cancelledAt,
      reason: reason ?? d.reason,
    });
    return d;
  }

  verify() {
    return this.signatureOk;
  }
}

// Bè, Lomé, and a point in Kara (out of Zedeka's area).
const LOME = { latitude: 6.1319, longitude: 1.2228 };
const KARA = { latitude: 9.5511, longitude: 1.1861 };

describe('Livraison des commandes du Marché par Zedeka (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const sms = new CapturingSmsSender();
  const zedeka = new FakeZedeka();
  let admin: string;
  let seller: string;
  let sellerId: string;
  let productId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  async function login(phone: string) {
    await http().post('/auth/otp/request').send({ phone }).expect(200);
    const res = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: sms.last.get(phone) })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }
  const setModule = (key: string, enabled: boolean) =>
    prisma.platformModule.upsert({
      where: { key },
      create: { key, enabled },
      update: { enabled },
    });
  const shop = {
    name: 'Boutique Livraison',
    slug: 'boutique-livraison-test',
    country: 'TG',
    city: 'Lomé',
    whatsapp: '+22890111005',
  };
  const buyer = {
    name: 'Kofi',
    phone: '90 11 22 33',
    address: 'Bè Kpota, près de la pharmacie',
    ...LOME,
  };

  async function order(delivery: object | null = buyer, expect = 200) {
    const res = await http()
      .post(`/market/products/${productId}/order`)
      .send({ quantity: 2, delivery: delivery ?? undefined })
      .expect(expect);
    const code = (res.body as { code: string }).code;
    if (!code) return { code, id: '' };
    const { id } = await prisma.marketInquiry.findUniqueOrThrow({
      where: { code },
    });
    return { code, id };
  }
  const send = (id: string) =>
    http().post(`/me/market/orders/${id}/delivery`).set(auth(seller));
  const webhook = (ref: string, status = 'delivered') =>
    http()
      .post('/webhooks/zedeka')
      .send({ event: 'delivery.status', delivery: { ref, status } });
  const balance = async () =>
    (
      await prisma.transaction.aggregate({
        where: { userId: sellerId, status: 'COMPLETED' },
        _sum: { amount: true },
      })
    )._sum.amount ?? 0;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_SENDER)
      .useValue(sms)
      .overrideProvider(ZedekaClient)
      .useValue(zedeka)
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.otpChallenge.deleteMany({
      where: { target: { startsWith: '+2289433' } },
    });
    await prisma.transaction.deleteMany({
      where: { user: { phone: { startsWith: '+2289433' } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289433' } },
    });
    await prisma.allowedCountry.upsert({
      where: { code: 'TG' },
      create: { code: 'TG', enabled: true },
      update: { enabled: true },
    });
    await prisma.allowedCountry.upsert({
      where: { code: 'BJ' },
      create: { code: 'BJ', enabled: true },
      update: { enabled: true },
    });
    await setModule('MARKETPLACE', true);
    await setModule('ZEDEKA', true);

    admin = await login('+22894330001');
    seller = await login('+22894330002');
    await prisma.user.update({
      where: { phone: '+22894330001' },
      data: { role: 'STAFF', staffRole: 'SUPER_ADMIN' },
    });
    sellerId = (
      await prisma.user.findUniqueOrThrow({ where: { phone: '+22894330002' } })
    ).id;
    await prisma.userProfile.create({
      data: { userId: sellerId, type: 'ADVERTISER' },
    });
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send(shop)
      .expect(200);
    productId = (
      await prisma.liveProduct.create({
        data: {
          sellerId,
          name: 'Sac en cuir',
          price: 12_000,
          published: true,
          active: true,
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.transaction.deleteMany({
      where: { user: { phone: { startsWith: '+2289433' } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289433' } },
    });
    await prisma.platformModule.deleteMany({
      where: { key: { in: ['MARKETPLACE', 'ZEDEKA'] } },
    });
    await app.close();
  });

  it('lets a shop of Lomé turn on Zedeka with a pickup point', async () => {
    // Off by default: buyers only get the WhatsApp order.
    const page = await http().get(`/market/products/${productId}`).expect(200);
    expect(page.body).toMatchObject({ zedeka: false });
    await order(buyer, 400);

    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({ ...shop, zedeka: true })
      .expect(400);
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        ...shop,
        country: 'BJ',
        whatsapp: '+22997000000',
        zedeka: true,
        pickupAddress: 'Cotonou',
        pickupLatitude: 6.37,
        pickupLongitude: 2.39,
      })
      .expect(400);
    const saved = await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        ...shop,
        zedeka: true,
        pickupAddress: 'Grand marché, porte 3',
        pickupLatitude: 6.1286,
        pickupLongitude: 1.2229,
      })
      .expect(200);
    expect(saved.body).toMatchObject({ zedeka: true, zedekaAvailable: true });
    // Saving without the fields keeps them.
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send(shop)
      .expect(200);
    const again = await http().get(`/market/products/${productId}`).expect(200);
    expect(again.body).toMatchObject({ zedeka: true });
  });

  it('takes the buyer’s drop-off point in Lomé only', async () => {
    await order({ ...buyer, ...KARA }, 400);
    await order({ ...buyer, phone: '12' }, 400);
    const plain = await order(null);
    expect(
      await prisma.marketInquiry.findUniqueOrThrow({ where: { id: plain.id } }),
    ).toMatchObject({ buyerPhone: null, deliveryAddress: null });
    // An order without a delivery cannot be sent to Zedeka.
    await send(plain.id).expect(400);

    const res = await http()
      .post(`/market/products/${productId}/order`)
      .send({ quantity: 2, delivery: buyer })
      .expect(200);
    expect(res.body).toMatchObject({ delivery: true });
    expect((res.body as { message: string }).message).toContain(
      'Livraison Zedeka à : Bè Kpota',
    );
    const saved = await prisma.marketInquiry.findUniqueOrThrow({
      where: { code: (res.body as { code: string }).code },
    });
    expect(saved).toMatchObject({
      buyerName: 'Kofi',
      buyerPhone: '+22890112233',
      deliveryLatitude: LOME.latitude,
    });
  });

  it('sends a confirmed order to Zedeka, then credits the shop once delivered', async () => {
    const o = await order();
    const sent = await send(o.id).expect(201);
    expect(sent.body).toMatchObject({
      status: 'PENDING',
      fee: 700,
      codAmount: 24_000,
      cashToCollect: 24_700,
    });
    expect(zedeka.sent.at(-1)).toMatchObject({
      ref: `${o.code}-1`,
      codAmount: 24_000,
      payer: 'CUSTOMER',
      paymentMethod: 'CASH',
      pickup: {
        address: 'Grand marché, porte 3',
        name: 'Boutique Livraison',
        phone: '+22890111005',
      },
      dropoff: { name: 'Kofi', phone: '+22890112233' },
    });
    await send(o.id).expect(409);

    // The body is not trusted: the status is read again from Zedeka.
    await webhook(`${o.code}-1`, 'delivered').expect(200);
    let row = await prisma.marketDelivery.findUniqueOrThrow({
      where: { ref: `${o.code}-1` },
    });
    expect(row.status).toBe('PENDING');

    zedeka.move(`${o.code}-1`, 'accepted');
    await webhook(`${o.code}-1`).expect(200);
    const mine = await http()
      .get('/me/market/orders')
      .set(auth(seller))
      .expect(200);
    expect(
      (mine.body as { code: string }[]).find((x) => x.code === o.code),
    ).toMatchObject({
      buyerPhone: '+22890112233',
      delivery: { status: 'ACCEPTED', courier: 'Komi' },
    });

    zedeka.move(`${o.code}-1`, 'picked_up');
    await webhook(`${o.code}-1`).expect(200);
    await http()
      .post(`/me/market/orders/${o.id}/delivery/cancel`)
      .set(auth(seller))
      .expect(409);

    const before = await balance();
    zedeka.move(`${o.code}-1`, 'delivered');
    await webhook(`${o.code}-1`).expect(200);
    await webhook(`${o.code}-1`).expect(200);
    expect((await balance()) - before).toBe(24_000);
    const earning = await prisma.transaction.findFirstOrThrow({
      where: { userId: sellerId, note: { contains: o.code } },
    });
    expect(earning.availableAt.getTime()).toBeGreaterThan(
      Date.now() + 2.9 * 24 * 3600 * 1000,
    );
    row = await prisma.marketDelivery.findUniqueOrThrow({
      where: { ref: `${o.code}-1` },
    });
    expect(row).toMatchObject({ status: 'DELIVERED' });
    expect(row.creditedAt).not.toBeNull();

    // A late message never brings it back.
    zedeka.move(`${o.code}-1`, 'cancelled');
    await webhook(`${o.code}-1`).expect(200);
    expect(
      (await prisma.marketDelivery.findUniqueOrThrow({ where: { id: row.id } }))
        .status,
    ).toBe('DELIVERED');
  });

  it('lets the shop cancel, and send again after a release', async () => {
    const o = await order();
    await send(o.id).expect(201);
    const cancelled = await http()
      .post(`/me/market/orders/${o.id}/delivery/cancel`)
      .set(auth(seller))
      .expect(200);
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED' });

    const again = await send(o.id).expect(201);
    expect(again.body).toMatchObject({ status: 'PENDING' });
    expect(zedeka.sent.at(-1)!.ref).toBe(`${o.code}-2`);
    zedeka.move(`${o.code}-2`, 'released');
    await webhook(`${o.code}-2`).expect(200);
    const note = await prisma.notification.findFirst({
      where: { userId: sellerId, title: { contains: 'aucun livreur' } },
    });
    expect(note).not.toBeNull();
    await send(o.id).expect(201);
    expect(zedeka.sent.at(-1)!.ref).toBe(`${o.code}-3`);
  });

  it('shows the tracking only with the phone given with the order', async () => {
    const o = await order();
    await send(o.id).expect(201);
    await http()
      .post('/market/orders/track')
      .send({ code: o.code, phone: '+22890000000' })
      .expect(404);
    const res = await http()
      .post('/market/orders/track')
      .send({ code: o.code.toLowerCase(), phone: '90112233' })
      .expect(200);
    expect(res.body).toMatchObject({
      code: o.code,
      total: 24_000,
      shop: { name: 'Boutique Livraison' },
      delivery: { status: 'PENDING', fee: 700 },
    });
  });

  it('refuses a webhook with a bad signature', async () => {
    zedeka.signatureOk = false;
    await webhook('VZNOPE1-1').expect(403);
    zedeka.signatureOk = true;
    await webhook('VZNOPE1-1').expect(200);
  });

  it('lists what Zedeka owes Viewzo and marks it paid', async () => {
    const due = await http()
      .get('/staff/market/deliveries?filter=due')
      .set(auth(admin))
      .expect(200);
    const body = due.body as {
      due: { count: number; amount: number };
      deliveries: { id: string; shop: { name: string } }[];
    };
    expect(body.due).toEqual({ count: 1, amount: 24_700 });
    const id = body.deliveries[0].id;
    await http()
      .post(`/staff/market/deliveries/${id}/remitted`)
      .set(auth(seller))
      .send({ paid: true })
      .expect(403);
    await http()
      .post(`/staff/market/deliveries/${id}/remitted`)
      .set(auth(admin))
      .send({ paid: true })
      .expect(200);
    const after = await http()
      .get('/staff/market/deliveries?filter=due')
      .set(auth(admin))
      .expect(200);
    expect((after.body as typeof body).due).toEqual({ count: 0, amount: 0 });
  });
});
