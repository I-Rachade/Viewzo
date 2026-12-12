import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { MarketLivesService } from '../src/market/market-lives.service';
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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface LiveCard {
  id: string;
  title: string;
  status: 'LIVE' | 'SCHEDULED';
  host: { kind: string; tiktokUsername: string; tiktokUrl: string };
  shop: { slug: string; name: string };
  products: { id: string; name: string }[];
}

interface Programme {
  live: LiveCard[];
  upcoming: LiveCard[];
}

describe('Lives du Marché (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let lives: MarketLivesService;
  const sms = new CapturingSmsSender();
  let admin: string;
  let seller: string;
  let buyer: string;
  let sellerId: string;
  let buyerId: string;
  let productId: string;
  let otherProductId: string;
  let liveId: string;
  let sessionId: string;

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
  const programme = async () =>
    (await http().get('/market/lives').expect(200)).body as Programme;
  const setModule = (key: string, enabled: boolean) =>
    prisma.platformModule.upsert({
      where: { key },
      create: { key, enabled },
      update: { enabled },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_SENDER)
      .useValue(sms)
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    lives = app.get(MarketLivesService);
    await prisma.otpChallenge.deleteMany({
      where: { target: { startsWith: '+2289431' } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289431' } },
    });
    await prisma.allowedCountry.upsert({
      where: { code: 'TG' },
      create: { code: 'TG', enabled: true },
      update: { enabled: true },
    });
    await setModule('MARKETPLACE', true);
    await setModule('LIVE_SALES', true);

    admin = await login('+22894310001');
    seller = await login('+22894310002');
    buyer = await login('+22894310003');
    await prisma.user.update({
      where: { phone: '+22894310001' },
      data: { role: 'STAFF', staffRole: 'SUPER_ADMIN' },
    });
    sellerId = (
      await prisma.user.findUniqueOrThrow({ where: { phone: '+22894310002' } })
    ).id;
    buyerId = (
      await prisma.user.findUniqueOrThrow({ where: { phone: '+22894310003' } })
    ).id;
    await prisma.userProfile.create({
      data: { userId: sellerId, type: 'ADVERTISER' },
    });

    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        name: 'Live Couture Test',
        slug: 'live-couture-test',
        country: 'TG',
        city: 'Lomé',
        whatsapp: '+22890111003',
        tiktok: '@livecouture',
      })
      .expect(200);
    const photo = await http()
      .post('/me/market/images')
      .set(auth(seller))
      .attach('file', PNG, 'photo.png')
      .expect(201);
    const photoId = (photo.body as { id: string }).id;
    const product = async (name: string) =>
      (
        await http()
          .post('/me/market/products')
          .set(auth(seller))
          .send({
            name,
            price: 12000,
            categoryId: 'mode',
            images: [photoId],
            published: true,
          })
          .expect(201)
      ).body as { id: string };
    productId = (await product('Robe de live')).id;
    otherProductId = (await product('Sac hors live')).id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289431' } },
    });
    await prisma.platformModule.deleteMany({
      where: { key: { in: ['MARKETPLACE', 'LIVE_SALES'] } },
    });
    await app.close();
  });

  it('lets a shop programme its own live with chosen products', async () => {
    await http()
      .post('/me/market/lives')
      .set(auth(seller))
      .send({
        title: 'Soldes de fin d’année',
        startsAt: new Date(Date.now() - 3600 * 1000).toISOString(),
      })
      .expect(400);
    await http()
      .post('/me/market/lives')
      .set(auth(buyer))
      .send({
        title: 'Pas de boutique',
        startsAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      })
      .expect(400);

    const res = await http()
      .post('/me/market/lives')
      .set(auth(seller))
      .send({
        title: 'Soldes de fin d’année',
        startsAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        productIds: [productId],
      })
      .expect(201);
    liveId = (res.body as { id: string }).id;
    const session = await prisma.liveSession.findFirstOrThrow({
      where: { liveId },
    });
    sessionId = session.id;
    // The shop's TikTok account by default.
    expect(session.tiktokUsername).toBe('livecouture');

    const list = await programme();
    const card = list.upcoming.find((c) => c.id === sessionId)!;
    expect(card).toMatchObject({
      title: 'Soldes de fin d’année',
      status: 'SCHEDULED',
      host: {
        kind: 'SHOP',
        tiktokUsername: 'livecouture',
        tiktokUrl: 'https://www.tiktok.com/@livecouture/live',
      },
      shop: { slug: 'live-couture-test', name: 'Live Couture Test' },
    });
    expect(card.products.map((p) => p.name)).toEqual(['Robe de live']);

    const shop = await http()
      .get('/market/shops/live-couture-test')
      .expect(200);
    expect(shop.body).toMatchObject({
      live: { sessionId, status: 'SCHEDULED' },
    });
  });

  it('reminds signed-in visitors once, before the live', async () => {
    await http().post(`/me/market/reminders/${sessionId}`).expect(401);
    await http()
      .post(`/me/market/reminders/${sessionId}`)
      .set(auth(buyer))
      .expect(200, { reminded: true });
    const mine = await http()
      .get('/me/market/reminders')
      .set(auth(buyer))
      .expect(200);
    expect(mine.body).toEqual([sessionId]);

    // Too early: the live is in 10 minutes but checked an hour before.
    expect(await lives.sendReminders(Date.now() - 3600 * 1000)).toBe(0);
    expect(await lives.sendReminders()).toBe(1);
    expect(await lives.sendReminders()).toBe(0);
    const notes = await prisma.notification.findMany({
      where: { userId: buyerId, type: 'LIVE_REMINDER' },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      title: 'Live Couture Test passe en live dans 15 minutes',
      link: `/marche/lives/${sessionId}`,
    });
  });

  it('ties "Acheter" during the live to that live', async () => {
    await prisma.liveSession.update({
      where: { id: sessionId },
      data: { status: 'RUNNING', startedAt: new Date(), viewers: 42 },
    });
    const list = await programme();
    expect(list.live.map((c) => c.id)).toContain(sessionId);
    expect(list.upcoming.map((c) => c.id)).not.toContain(sessionId);

    const product = await http().get(`/market/products/${productId}`);
    expect(product.body).toMatchObject({
      live: { sessionId, status: 'LIVE' },
    });

    const order = await http()
      .post(`/market/products/${productId}/order`)
      .send({ quantity: 2, sessionId })
      .expect(200);
    const code = (order.body as { code: string }).code;
    expect(
      (await prisma.marketInquiry.findUniqueOrThrow({ where: { code } }))
        .sessionId,
    ).toBe(sessionId);

    // A live of another seller never takes the order.
    const stranger = await http()
      .post(`/market/products/${otherProductId}/order`)
      .send({ sessionId: '00000000-0000-4000-8000-000000000000' })
      .expect(200);
    expect(
      (
        await prisma.marketInquiry.findUniqueOrThrow({
          where: { code: (stranger.body as { code: string }).code },
        })
      ).sessionId,
    ).toBeNull();

    const mine = await http()
      .get('/me/market/lives')
      .set(auth(seller))
      .expect(200);
    const live = (
      mine.body as {
        id: string;
        sessions: { orders: number; ordersTotal: number; reminders: number }[];
      }[]
    ).find((l) => l.id === liveId)!;
    expect(live.sessions[0]).toMatchObject({
      orders: 1,
      ordersTotal: 24000,
      reminders: 1,
    });
  });

  it('lets the seller and the team take a live out of the programme', async () => {
    await http()
      .patch(`/me/market/lives/${liveId}`)
      .set(auth(buyer))
      .send({ public: false })
      .expect(404);
    await http()
      .patch(`/me/market/lives/${liveId}`)
      .set(auth(seller))
      .send({ public: false })
      .expect(200);
    expect((await programme()).live.map((c) => c.id)).not.toContain(sessionId);
    await http()
      .patch(`/me/market/lives/${liveId}`)
      .set(auth(seller))
      .send({ public: true })
      .expect(200);

    await http()
      .post(`/staff/market/lives/${liveId}/hide`)
      .set(auth(admin))
      .send({ reason: 'Produits interdits montrés en live' })
      .expect(200);
    expect((await programme()).live.map((c) => c.id)).not.toContain(sessionId);
    await http().get(`/market/lives/${sessionId}`).expect(404);
    const staff = await http()
      .get('/staff/market/lives')
      .set(auth(admin))
      .expect(200);
    expect(
      (staff.body as { id: string; hiddenReason: string }[]).find(
        (s) => s.id === sessionId,
      ),
    ).toMatchObject({ hiddenReason: 'Produits interdits montrés en live' });
    const logged = await prisma.auditLog.count({
      where: { action: 'market.live.hide', entityId: liveId },
    });
    expect(logged).toBe(1);

    await http()
      .post(`/staff/market/lives/${liveId}/show`)
      .set(auth(admin))
      .send({ reason: 'Vérifié avec la boutique' })
      .expect(200);
    await http().get(`/market/lives/${sessionId}`).expect(200);
  });

  it('stays off while the live module is off', async () => {
    await setModule('LIVE_SALES', false);
    const res = await http().get('/market/lives').expect(404);
    expect(res.body).toMatchObject({ code: 'MODULE_OFF' });
    const shop = await http()
      .get('/market/shops/live-couture-test')
      .expect(200);
    expect((shop.body as { live: unknown }).live).toBeNull();
    await setModule('LIVE_SALES', true);
  });
});
