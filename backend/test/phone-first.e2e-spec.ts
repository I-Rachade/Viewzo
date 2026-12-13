import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { GoogleIdentityService } from '../src/auth/google-identity.service';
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

// Each token is "google:<email>:<first name>".
class FakeGoogle {
  webClientId() {
    return 'web-client.apps.googleusercontent.com';
  }
  verify(idToken: string) {
    const [, email, firstName] = idToken.split(':');
    return Promise.resolve({ email, firstName });
  }
}

describe('Phone-first sign-in and Google (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const codes = new Capture();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_SENDER)
      .useValue(codes)
      .overrideProvider(MAIL_SENDER)
      .useValue(codes)
      .overrideProvider(GoogleIdentityService)
      .useValue(new FakeGoogle())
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

  async function phoneTicket(phone: string) {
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

    const ticket = await phoneTicket(phone);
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
    const ticket = await phoneTicket('+22890000102');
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

  it('signs in with Google, or hands a sign-up ticket for a new address', async () => {
    const config = await http().get('/auth/google/config').expect(200);
    expect(config.body).toEqual({
      webClientId: 'web-client.apps.googleusercontent.com',
    });

    const known = await http()
      .post('/auth/google')
      .send({ idToken: 'google:kofi@example.com:Kofi' })
      .expect(200);
    expect(known.body).toMatchObject({
      isNew: false,
      user: { phone: '+22890000101' },
    });

    const fresh = await http()
      .post('/auth/google')
      .send({ idToken: 'google:ama@example.com:Ama' })
      .expect(200);
    const signup = (
      fresh.body as {
        signup: { ticket: string; email: string; firstName: string };
      }
    ).signup;
    expect(signup).toMatchObject({
      email: 'ama@example.com',
      firstName: 'Ama',
    });

    const created = await http()
      .post('/auth/register/complete')
      .send({
        ticket: signup.ticket,
        role: 'CREATOR',
        country: 'TG',
        firstName: 'Ama',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      isNew: true,
      user: {
        email: 'ama@example.com',
        hasPassword: false,
        // Creators still add their number before anything else.
        phoneRequired: true,
      },
    });
  });

  it('lets the real owner of an e-mail take it from an account that only typed it', async () => {
    const ticket = await phoneTicket('+22890000103');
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

    const google = await http()
      .post('/auth/google')
      .send({ idToken: 'google:yao@example.com:Yao' })
      .expect(200);
    const { ticket: googleTicket } = (
      google.body as { signup: { ticket: string } }
    ).signup;
    await http()
      .post('/auth/register/complete')
      .send({ ticket: googleTicket, role: 'ADVERTISER', country: 'TG' })
      .expect(201);

    const token = {
      Authorization: `Bearer ${(squatter.body as { accessToken: string }).accessToken}`,
    };
    const me = await http().get('/me').set(token).expect(200);
    expect(me.body).toMatchObject({ email: null, pendingEmail: null });
  });
});
