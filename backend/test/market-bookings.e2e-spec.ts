import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { LiveOffersService } from '../src/live/live-offers.service';
import { LiveRunnerService } from '../src/live/live-runner.service';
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

const HOUR = 3600 * 1000;
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
  day,
  from: '00:00',
  to: '24:00',
}));

interface CreatorCard {
  id: string;
  hourlyRate: number;
  followers: number;
  windows: unknown[];
}

interface CreatorHome {
  sessions: {
    id: string;
    status: string;
    offer: { id: string };
    booking: { earning: number; hourlyRate: number } | null;
  }[];
}

describe('Réserver le live d’un créateur (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let offers: LiveOffersService;
  const sms = new CapturingSmsSender();
  let admin: string;
  let seller: string;
  let sellerId: string;
  let productId: string;
  const creators: Record<string, { token: string; id: string }> = {};

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const as = (name: string) => auth(creators[name].token);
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
  const balance = async (userId: string) =>
    (
      await prisma.transaction.aggregate({
        where: { userId, status: 'COMPLETED' },
        _sum: { amount: true },
      })
    )._sum.amount ?? 0;
  // Two days ahead at 10:00 UTC (10:00 in Lomé): always more than 24 h away.
  const slot = (days = 2, hour = 10) => {
    const d = new Date(Date.now() + days * 24 * HOUR);
    d.setUTCHours(hour, 0, 0, 0);
    return d;
  };

  async function makeCreator(name: string, phone: string, tiktok = true) {
    const token = await login(phone);
    const { id } = await prisma.user.findUniqueOrThrow({ where: { phone } });
    // Level 2: the level-1 earnings cap does not get in the way here.
    await prisma.userProfile.create({
      data: { userId: id, type: 'CREATOR', level: 2 },
    });
    if (tiktok) {
      await prisma.socialAccount.create({
        data: {
          userId: id,
          network: 'TIKTOK',
          handle: `@${name}`,
          handleKey: name,
          verificationCode: `VZ-95${phone.slice(-4)}`,
          status: 'ELIGIBLE',
          followers: 8_000,
        },
      });
    }
    await prisma.creatorSkills.create({
      data: {
        userId: id,
        taskTypes: ['LIVE_SELLING'],
        showsFace: true,
        languages: ['Français'],
        countries: ['TG'],
        themes: ['Mode'],
        tasksPerWeek: 3,
      },
    });
    creators[name] = { token, id };
  }

  async function book(name: string, startsAt: Date, hours = 2) {
    const res = await http()
      .post('/me/market/bookings')
      .set(auth(seller))
      .send({
        creatorId: creators[name].id,
        startsAt: startsAt.toISOString(),
        hours,
        title: `Live avec ${name}`,
        productIds: [productId],
      })
      .expect(201);
    const id = (res.body as { id: string }).id;
    const session = await prisma.liveSession.findFirstOrThrow({
      where: { liveId: id },
    });
    return {
      id,
      sessionId: session.id,
      price: (res.body as { price: number }).price,
    };
  }

  const answer = (name: string, sessionId: string, accept: boolean) =>
    http()
      .post(`/me/live-tasks/sessions/${sessionId}/respond`)
      .set(as(name))
      .send({ accept });

  /** Moves a booked live to now, then runs it for `minutes`. */
  async function run(
    name: string,
    b: { id: string; sessionId: string },
    minutes: number,
    seenFor: number | null,
  ) {
    const now = Date.now();
    const live = await prisma.liveSale.findUniqueOrThrow({
      where: { id: b.id },
    });
    const length = live.endsAt!.getTime() - live.startsAt.getTime();
    await prisma.liveSale.update({
      where: { id: b.id },
      data: {
        startsAt: new Date(now - 10 * 60_000),
        endsAt: new Date(now - 10 * 60_000 + length),
      },
    });
    jest
      .spyOn(app.get(LiveRunnerService), 'start')
      .mockResolvedValueOnce(false);
    await http()
      .post(`/me/live-tasks/sessions/${b.sessionId}/start`)
      .set(as(name))
      .expect(200);
    await prisma.liveSession.update({
      where: { id: b.sessionId },
      data: {
        startedAt: new Date(now - minutes * 60_000),
        peakViewers: 300,
        lastSeenAt:
          seenFor == null
            ? null
            : new Date(now - minutes * 60_000 + seenFor * 60_000),
      },
    });
    return http()
      .post(`/me/live-tasks/sessions/${b.sessionId}/stop`)
      .set(as(name))
      .expect(200);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_SENDER)
      .useValue(sms)
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    offers = app.get(LiveOffersService);
    await prisma.otpChallenge.deleteMany({
      where: { target: { startsWith: '+2289432' } },
    });
    await prisma.transaction.deleteMany({
      where: { user: { phone: { startsWith: '+2289432' } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289432' } },
    });
    await prisma.liveRate.deleteMany({ where: { country: 'TG' } });
    await prisma.allowedCountry.upsert({
      where: { code: 'TG' },
      create: { code: 'TG', enabled: true },
      update: { enabled: true },
    });
    await setModule('MARKETPLACE', true);
    await setModule('LIVE_SALES', true);

    admin = await login('+22894320001');
    seller = await login('+22894320002');
    await prisma.user.update({
      where: { phone: '+22894320001' },
      data: { role: 'STAFF', staffRole: 'SUPER_ADMIN' },
    });
    sellerId = (
      await prisma.user.findUniqueOrThrow({ where: { phone: '+22894320002' } })
    ).id;
    await prisma.userProfile.create({
      data: { userId: sellerId, type: 'ADVERTISER' },
    });
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        name: 'Boutique Réservation',
        slug: 'boutique-reservation-test',
        country: 'TG',
        city: 'Lomé',
        whatsapp: '+22890111004',
      })
      .expect(200);
    productId = (
      await prisma.liveProduct.create({
        data: {
          sellerId,
          name: 'Pagne wax',
          price: 9000,
          published: true,
          active: true,
        },
      })
    ).id;
    await makeCreator('kossi', '+22894320011');
    await makeCreator('ama', '+22894320012');
    await makeCreator('notiktok', '+22894320013', false);
  });

  afterAll(async () => {
    await prisma.transaction.deleteMany({
      where: { user: { phone: { startsWith: '+2289432' } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289432' } },
    });
    await prisma.platformModule.deleteMany({
      where: { key: { in: ['MARKETPLACE', 'LIVE_SALES'] } },
    });
    await app.close();
  });

  it('lets a creator open their agenda at a price of the hour', async () => {
    const limits = await http()
      .get('/me/live-tasks/availability')
      .set(as('kossi'))
      .expect(200);
    expect(limits.body).toMatchObject({
      active: false,
      zone: 'Africa/Lome',
      limits: { min: 2_000, max: 100_000, commission: 10 },
    });
    await http()
      .put('/me/live-tasks/availability')
      .set(as('kossi'))
      .send({ hourlyRate: 500, windows: ALL_WEEK })
      .expect(400);
    await http()
      .put('/me/live-tasks/availability')
      .set(as('kossi'))
      .send({ hourlyRate: 5_000, windows: [{ day: 8, from: '10', to: '9' }] })
      .expect(400);
    // Without a TikTok account the creator cannot be booked.
    await http()
      .put('/me/live-tasks/availability')
      .set(as('notiktok'))
      .send({ hourlyRate: 5_000, windows: ALL_WEEK })
      .expect(403);
    // Saturday evenings only, to begin with.
    await http()
      .put('/me/live-tasks/availability')
      .set(as('kossi'))
      .send({
        hourlyRate: 10_000,
        windows: [{ day: 5, from: '18:00', to: '22:00' }],
      })
      .expect(200);
    await http()
      .put('/me/live-tasks/availability')
      .set(as('ama'))
      .send({ hourlyRate: 6_000, windows: ALL_WEEK })
      .expect(200);

    const list = await http()
      .get('/me/market/creators')
      .set(auth(seller))
      .expect(200);
    const cards = list.body as CreatorCard[];
    expect(cards.map((c) => c.id).sort()).toEqual(
      [creators.kossi.id, creators.ama.id].sort(),
    );
    expect(cards.find((c) => c.id === creators.kossi.id)).toMatchObject({
      hourlyRate: 10_000,
      followers: 8_000,
    });
  });

  it('books a creator with the price held in escrow', async () => {
    const send = (body: Record<string, unknown>) =>
      http()
        .post('/me/market/bookings')
        .set(auth(seller))
        .send({
          creatorId: creators.kossi.id,
          hours: 2,
          title: 'Live',
          ...body,
        });

    // Less than a day ahead.
    await send({
      startsAt: new Date(Date.now() + 5 * HOUR).toISOString(),
    }).expect(400);
    // Outside the creator's evenings.
    await send({ startsAt: slot().toISOString() }).expect(400);
    await http()
      .put('/me/live-tasks/availability')
      .set(as('kossi'))
      .send({ hourlyRate: 10_000, windows: ALL_WEEK })
      .expect(200);
    // Nothing on the wallet yet.
    const poor = await send({ startsAt: slot().toISOString() }).expect(400);
    expect((poor.body as { message: string }).message).toContain(
      'Solde insuffisant',
    );

    await prisma.transaction.create({
      data: {
        userId: sellerId,
        type: 'DEPOSIT',
        amount: 200_000,
        note: 'test',
      },
    });
    const b = await book('kossi', slot());
    expect(b.price).toBe(20_000);
    expect(await balance(sellerId)).toBe(180_000);
    // The same hour cannot be booked twice.
    await send({ startsAt: slot(2, 11).toISOString() }).expect(409);

    const home = (
      await http().get('/me/live-tasks').set(as('kossi')).expect(200)
    ).body as CreatorHome;
    const mine = home.sessions.find((s) => s.offer.id === b.id)!;
    expect(mine).toMatchObject({
      status: 'INVITED',
      booking: { earning: 18_000, hourlyRate: 10_000 },
    });

    // Refused: the shop gets its money back.
    await answer('kossi', b.sessionId, false).expect(200);
    expect(await balance(sellerId)).toBe(200_000);
    const live = await prisma.liveSale.findUniqueOrThrow({
      where: { id: b.id },
    });
    expect(live).toMatchObject({
      status: 'CANCELLED',
      statusReason: 'Refusée par le créateur',
    });
  });

  it('refunds a booking left without an answer for 12 hours', async () => {
    const b = await book('ama', slot(3));
    expect(await balance(sellerId)).toBe(188_000);
    await prisma.liveSale.update({
      where: { id: b.id },
      data: { respondBy: new Date(Date.now() - 1000) },
    });
    await answer('ama', b.sessionId, true).expect(409);
    await offers.lapseBookings();
    expect(await balance(sellerId)).toBe(200_000);
    expect(
      await prisma.liveSession.findUniqueOrThrow({
        where: { id: b.sessionId },
      }),
    ).toMatchObject({ status: 'DECLINED' });
  });

  it('pays the full price from 80 % of the booked time read on TikTok', async () => {
    const b = await book('kossi', slot(4));
    await answer('kossi', b.sessionId, true).expect(200);
    // 100 minutes read out of 120: more than 80 %.
    const res = await run('kossi', b, 110, 100);
    expect(res.body).toMatchObject({
      status: 'ENDED',
      payout: 'PAID',
      cost: 20_000,
      earned: 18_000,
    });
    expect(await balance(creators.kossi.id)).toBe(18_000);
    expect(await balance(sellerId)).toBe(180_000);
    const live = await prisma.liveSale.findUniqueOrThrow({
      where: { id: b.id },
    });
    expect(live).toMatchObject({
      status: 'COMPLETED',
      spent: 20_000,
      refunded: 0,
    });
  });

  it('pays a shorter live in proportion and gives the rest back', async () => {
    const before = await balance(sellerId);
    const b = await book('kossi', slot(5));
    await answer('kossi', b.sessionId, true).expect(200);
    // The creator kept the button on, but TikTok stopped after an hour.
    const res = await run('kossi', b, 115, 55);
    expect(res.body).toMatchObject({
      payout: 'PAID',
      cost: 10_000,
      earned: 9_000,
    });
    expect(await balance(sellerId)).toBe(before - 10_000);
  });

  it('lets the team decide when TikTok could not be read', async () => {
    const b = await book('ama', slot(6), 1);
    await answer('ama', b.sessionId, true).expect(200);
    const res = await run('ama', b, 60, null);
    expect(res.body).toMatchObject({ payout: 'TO_REVIEW', cost: 0 });
    expect(await balance(creators.ama.id)).toBe(0);

    await http()
      .post(`/staff/live/sessions/${b.sessionId}/payout`)
      .set(auth(admin))
      .send({ decision: 'PAY', minutes: 60, reason: 'Vu en replay' })
      .expect(200);
    expect(await balance(creators.ama.id)).toBe(5_400);
    const live = await prisma.liveSale.findUniqueOrThrow({
      where: { id: b.id },
    });
    expect(live.status).toBe('COMPLETED');
    const audit = await prisma.auditLog.findFirst({
      where: { entityId: b.sessionId, action: 'live.payout' },
    });
    expect(audit?.reason).toBe('Vu en replay');
  });

  it('keeps half the price when the shop cancels less than a day ahead', async () => {
    const early = await book('ama', slot(7));
    await answer('ama', early.sessionId, true).expect(200);
    const before = await balance(sellerId);
    const free = await http()
      .post(`/me/market/bookings/${early.id}/cancel`)
      .set(auth(seller))
      .expect(200);
    expect(free.body).toMatchObject({ kept: 0, refunded: 12_000 });
    expect(await balance(sellerId)).toBe(before + 12_000);

    const late = await book('ama', slot(8));
    await answer('ama', late.sessionId, true).expect(200);
    await prisma.liveSale.update({
      where: { id: late.id },
      data: {
        startsAt: new Date(Date.now() + 10 * HOUR),
        endsAt: new Date(Date.now() + 12 * HOUR),
      },
    });
    const creatorBefore = await balance(creators.ama.id);
    const res = await http()
      .post(`/me/market/bookings/${late.id}/cancel`)
      .set(auth(seller))
      .expect(200);
    expect(res.body).toMatchObject({ kept: 6_000, refunded: 6_000 });
    expect(await balance(creators.ama.id)).toBe(creatorBefore + 5_400);
    // Cancelling twice changes nothing.
    await http()
      .post(`/me/market/bookings/${late.id}/cancel`)
      .set(auth(seller))
      .expect(409);
  });

  it('refunds the shop and counts it against a creator who does not show up', async () => {
    const b = await book('kossi', slot(9));
    await answer('kossi', b.sessionId, true).expect(200);
    const before = await balance(sellerId);
    await prisma.liveSale.update({
      where: { id: b.id },
      data: {
        startsAt: new Date(Date.now() - 3 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
      },
    });
    await offers.closeDue();
    expect(await balance(sellerId)).toBe(before + 20_000);
    expect(
      await prisma.liveSession.findUniqueOrThrow({
        where: { id: b.sessionId },
      }),
    ).toMatchObject({ status: 'MISSED' });
    const standing = await prisma.liveCreatorStanding.findUniqueOrThrow({
      where: { userId: creators.kossi.id },
    });
    expect(standing.withdrawStreak).toBe(1);
    // Blocked for 10 days: off the list shops book from.
    const list = await http()
      .get('/me/market/creators')
      .set(auth(seller))
      .expect(200);
    expect((list.body as CreatorCard[]).map((c) => c.id)).toEqual([
      creators.ama.id,
    ]);
  });

  it('refunds the shop when the creator withdraws', async () => {
    const b = await book('ama', slot(10));
    await answer('ama', b.sessionId, true).expect(200);
    const before = await balance(sellerId);
    await http()
      .patch(`/me/live-tasks/sessions/${b.sessionId}`)
      .set(as('ama'))
      .send({ scheduledAt: slot(11).toISOString() })
      .expect(409);
    await http()
      .post(`/me/live-tasks/sessions/${b.sessionId}/withdraw`)
      .set(as('ama'))
      .expect(200);
    expect(await balance(sellerId)).toBe(before + 12_000);
    expect(
      await prisma.liveSale.findUniqueOrThrow({ where: { id: b.id } }),
    ).toMatchObject({ status: 'CANCELLED' });
  });

  it('lets the team set the limits and the share per country', async () => {
    await http()
      .put('/staff/live/rates/TG')
      .set(auth(admin))
      .send({
        advertiserPer100: 1_000,
        creatorPer100: 450,
        selfFee: 2_000,
        bookingMinRate: 3_000,
        bookingMaxRate: 50_000,
        bookingCommission: 15,
      })
      .expect(200);
    await http()
      .put('/staff/live/rates/TG')
      .set(auth(admin))
      .send({
        advertiserPer100: 1_000,
        creatorPer100: 450,
        selfFee: 2_000,
        bookingMinRate: 60_000,
      })
      .expect(400);
    const res = await http()
      .get('/me/live-tasks/availability')
      .set(as('ama'))
      .expect(200);
    expect(res.body).toMatchObject({
      limits: { min: 3_000, max: 50_000, commission: 15 },
    });
    await prisma.liveRate.deleteMany({ where: { country: 'TG' } });
  });
});
