import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { Mail, MAIL_SENDER, MailSender } from '../src/mail/mail-sender';
import { PrismaService } from '../src/prisma/prisma.service';
import { setupApp } from '../src/setup-app';
import { SMS_SENDER, SmsSender } from '../src/sms/sms-sender';

class Capture implements SmsSender, MailSender {
  last = new Map<string, string>();
  send(to: string | Mail, message?: string) {
    const [target, text] =
      typeof to === 'string' ? [to, message!] : [to.to, to.text];
    this.last.set(target, text.match(/\d{6}/)![0]);
    return Promise.resolve();
  }
}

describe('Phone-first sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const codes = new Capture();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_SENDER)
      .useValue(codes)
      .overrideProvider(MAIL_SENDER)
      .useValue(codes)
      .compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.userProfile.deleteMany();
    await prisma.transaction.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.user.deleteMany();
    await prisma.countryCounter.deleteMany();
    await prisma.otpChallenge.deleteMany();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function skipCooldown() {
    await prisma.otpChallenge.updateMany({
      data: { createdAt: new Date(Date.now() - 2 * 60_000) },
    });
  }

  async function ticketFor(phone: string) {
    await skipCooldown();
    await http()
      .post('/auth/register/start')
      .send({ identifier: phone })
      .expect(200);
    const verified = await http()
      .post('/auth/register/verify')
      .send({ identifier: phone, code: codes.last.get(phone) })
      .expect(200);
    return (verified.body as { ticket: string }).ticket;
  }

  it('starts with the phone: a new number signs up with an e-mail to confirm later', async () => {
    const phone = '+22890000101';
    const before = await http()
      .post('/auth/phone/check')
      .send({ identifier: '90 00 01 01' })
      .expect(200);
    expect(before.body).toEqual({ phone, exists: false, hasPassword: false });

    const ticket = await ticketFor(phone);
    const res = await http()
      .post('/auth/register/complete')
      .send({
        ticket,
        password: 'motdepasse1',
        role: 'CREATOR',
        firstName: 'Kofi',
        email: 'Kofi@Example.com',
      })
      .expect(201);
    expect(res.body).toMatchObject({
      user: {
        phone,
        email: null,
        pendingEmail: 'kofi@example.com',
        phoneRequired: false,
        country: 'TG',
      },
    });

    const after = await http()
      .post('/auth/phone/check')
      .send({ identifier: phone })
      .expect(200);
    expect(after.body).toEqual({ phone, exists: true, hasPassword: true });

    // The pending address does not open the account until it is confirmed.
    await http()
      .post('/auth/login')
      .send({ identifier: 'kofi@example.com', password: 'motdepasse1' })
      .expect(401);
    const token = {
      Authorization: `Bearer ${(res.body as { accessToken: string }).accessToken}`,
    };
    await http()
      .post('/auth/contact/request')
      .set(token)
      .send({ identifier: 'kofi@example.com' })
      .expect(200);
    const confirmed = await http()
      .post('/auth/contact/verify')
      .set(token)
      .send({
        identifier: 'kofi@example.com',
        code: codes.last.get('kofi@example.com'),
      })
      .expect(200);
    expect(confirmed.body).toMatchObject({
      email: 'kofi@example.com',
      pendingEmail: null,
    });
    await http()
      .post('/auth/login')
      .send({ identifier: 'kofi@example.com', password: 'motdepasse1' })
      .expect(200);
  });

  it('refuses an e-mail that already belongs to an account, and a missing password', async () => {
    const ticket = await ticketFor('+22890000102');
    await http()
      .post('/auth/register/complete')
      .send({ ticket, role: 'CREATOR', email: 'kofi@example.com' })
      .expect(400);
    const taken = await http()
      .post('/auth/register/complete')
      .send({
        ticket,
        password: 'motdepasse1',
        role: 'CREATOR',
        email: 'kofi@example.com',
      })
      .expect(409);
    expect((taken.body as { message: string }).message).toContain('e-mail');
  });

  it('only takes a phone number on the first screen', async () => {
    await http()
      .post('/auth/phone/check')
      .send({ identifier: 'awa@example.com' })
      .expect(400);
  });

  it('lets the real owner of an e-mail take it from an account that only typed it', async () => {
    const ticket = await ticketFor('+22890000103');
    const squatter = await http()
      .post('/auth/register/complete')
      .send({
        ticket,
        password: 'motdepasse1',
        role: 'CREATOR',
        email: 'yao@example.com',
      })
      .expect(201);
    expect(squatter.body).toMatchObject({
      user: { pendingEmail: 'yao@example.com' },
    });

    const owner = await ticketFor('yao@example.com');
    await http()
      .post('/auth/register/complete')
      .send({
        ticket: owner,
        password: 'motdepasse1',
        role: 'ADVERTISER',
        country: 'TG',
      })
      .expect(201);

    const token = {
      Authorization: `Bearer ${(squatter.body as { accessToken: string }).accessToken}`,
    };
    const me = await http().get('/me').set(token).expect(200);
    expect(me.body).toMatchObject({ email: null, pendingEmail: null });
  });
});
