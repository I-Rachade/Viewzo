import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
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

// The smallest valid PNG: one transparent pixel.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface PublicProduct {
  id: string;
  name: string;
  price: number;
  images: string[];
  shop: { slug: string; verified: boolean };
}

describe('Viewzo Marché (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const sms = new CapturingSmsSender();
  let admin: string;
  let moderator: string;
  let seller: string;
  let creator: string;
  let sellerUserId: string;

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

  async function upload(token: string) {
    const res = await http()
      .post('/me/market/images')
      .set(auth(token))
      .attach('file', PNG, 'photo.png')
      .expect(201);
    return res.body as { id: string; url: string };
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
    await prisma.otpChallenge.deleteMany({
      where: { target: { startsWith: '+2289430' } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: '+2289430' } },
    });
    await prisma.platformModule.deleteMany({ where: { key: 'MARKETPLACE' } });
    await prisma.allowedCountry.upsert({
      where: { code: 'TG' },
      create: { code: 'TG', enabled: true },
      update: { enabled: true },
    });

    admin = await login('+22894300001');
    moderator = await login('+22894300002');
    seller = await login('+22894300003');
    creator = await login('+22894300004');
    await prisma.user.update({
      where: { phone: '+22894300001' },
      data: { role: 'STAFF', staffRole: 'SUPER_ADMIN' },
    });
    await prisma.user.update({
      where: { phone: '+22894300002' },
      data: { role: 'STAFF', staffRole: 'MODERATOR' },
    });
    const sellerUser = await prisma.user.findUniqueOrThrow({
      where: { phone: '+22894300003' },
    });
    sellerUserId = sellerUser.id;
    await prisma.userProfile.upsert({
      where: { userId_type: { userId: sellerUserId, type: 'ADVERTISER' } },
      create: { userId: sellerUserId, type: 'ADVERTISER' },
      update: {},
    });
  });

  afterAll(async () => {
    await prisma.platformModule.deleteMany({ where: { key: 'MARKETPLACE' } });
    await app.close();
  });

  it('stays hidden until a super admin switches it on', async () => {
    const off = await http().get('/market/products').expect(404);
    expect((off.body as { code: string }).code).toBe('MODULE_OFF');
    await http().get('/me/market/shop').set(auth(seller)).expect(404);
    await http()
      .patch('/staff/modules/MARKETPLACE')
      .set(auth(moderator))
      .send({ enabled: true })
      .expect(403);
    await http()
      .patch('/staff/modules/MARKETPLACE')
      .set(auth(admin))
      .send({ enabled: true })
      .expect(200, { key: 'MARKETPLACE', enabled: true });
    const res = await http().get('/modules').expect(200);
    expect(res.body).toContain('MARKETPLACE');
  });

  it('lets only advertisers open a shop, with a free link', async () => {
    await http()
      .put('/me/market/shop')
      .set(auth(creator))
      .send({ name: 'Ma boutique', country: 'TG', whatsapp: '90000001' })
      .expect(403);
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        name: 'Admin',
        slug: 'admin',
        country: 'TG',
        whatsapp: '90000001',
      })
      .expect(400);
    await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({ name: 'Mode', country: 'TG', whatsapp: '123' })
      .expect(400);

    const logo = await upload(seller);
    const res = await http()
      .put('/me/market/shop')
      .set(auth(seller))
      .send({
        name: 'Mode & Beauté Lomé',
        tagline: 'Robes et sacs',
        country: 'TG',
        city: 'Lomé',
        whatsapp: '90 00 00 01',
        tiktok: '@modelome',
        logoId: logo.id,
      })
      .expect(200);
    expect(res.body).toMatchObject({
      slug: 'mode-beaute-lome',
      whatsapp: '+22890000001',
      tiktok: 'modelome',
      logoUrl: expect.stringContaining(`/files/shop/${logo.id}`) as unknown,
    });

    // Someone else's photo can't be used.
    await prisma.userProfile.create({
      data: {
        userId: (
          await prisma.user.findUniqueOrThrow({
            where: { phone: '+22894300004' },
          })
        ).id,
        type: 'ADVERTISER',
      },
    });
    await http()
      .put('/me/market/shop')
      .set(auth(creator))
      .send({
        name: 'Autre',
        slug: 'mode-beaute-lome',
        country: 'TG',
        whatsapp: '90000002',
      })
      .expect(409);
    await http()
      .put('/me/market/shop')
      .set(auth(creator))
      .send({
        name: 'Autre',
        country: 'TG',
        whatsapp: '90000002',
        logoId: logo.id,
      })
      .expect(400);

    const img = await http().get(`/files/shop/${logo.id}`).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
  });

  it('publishes products with a photo and a category', async () => {
    await http()
      .post('/me/market/products')
      .set(auth(seller))
      .send({ name: 'Robe', price: 7500, published: true })
      .expect(400);
    const photo = await upload(seller);
    await http()
      .post('/me/market/products')
      .set(auth(seller))
      .send({
        name: 'Robe',
        price: 7500,
        categoryId: 'nope',
        images: [photo.id],
        published: true,
      })
      .expect(400);
    const robe = await http()
      .post('/me/market/products')
      .set(auth(seller))
      .send({
        name: 'Robe pagne',
        description: 'Robe en pagne wax',
        price: 7500,
        stock: 3,
        categoryId: 'mode',
        condition: 'NEW',
        images: [photo.id],
        variants: [{ name: 'Taille', values: ['S', 'M', 'M'] }],
        published: true,
      })
      .expect(201);
    expect(robe.body).toMatchObject({
      published: true,
      variants: [{ name: 'Taille', values: ['S', 'M'] }],
      images: [{ id: photo.id }],
    });
    // A draft stays off the Marché until it has what publishing needs.
    const draft = await http()
      .post('/me/market/products')
      .set(auth(seller))
      .send({ name: 'Sac brouillon', price: 3000, categoryId: 'mode' })
      .expect(201);
    const draftId = (draft.body as { id: string }).id;
    await http()
      .patch(`/me/market/products/${draftId}`)
      .set(auth(seller))
      .send({ published: true })
      .expect(400);
    await http()
      .patch(`/me/market/products/${draftId}`)
      .set(auth(seller))
      .send({ price: 3500 })
      .expect(200);

    const list = await http().get('/market/products?category=mode').expect(200);
    const items = (list.body as { items: PublicProduct[] }).items;
    expect(items.map((p) => p.name)).toEqual(['Robe pagne']);
    expect(items[0].shop).toMatchObject({
      slug: 'mode-beaute-lome',
      verified: false,
    });
    const search = await http().get('/market/products?q=WAX').expect(200);
    expect((search.body as { total: number }).total).toBe(1);
    const cheap = await http().get('/market/products?max=5000').expect(200);
    expect((cheap.body as { items: PublicProduct[] }).items).toEqual([]);

    const cats = await http().get('/market/categories').expect(200);
    expect(cats.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'mode', count: 1 }),
      ]),
    );
    const shop = await http().get('/market/shops/Mode-Beaute-Lome').expect(200);
    expect(shop.body).toMatchObject({
      name: 'Mode & Beauté Lomé',
      whatsappUrl: expect.stringContaining(
        'https://wa.me/22890000001',
      ) as unknown,
      products: [expect.objectContaining({ name: 'Robe pagne' })],
    });
    const shops = await http().get('/market/shops').expect(200);
    expect(
      (shops.body as { items: { slug: string }[] }).items.map((s) => s.slug),
    ).toContain('mode-beaute-lome');
  });

  it('gives buyers a code for the shop’s WhatsApp', async () => {
    const list = await http().get('/market/products?q=robe').expect(200);
    const robe = (list.body as { items: PublicProduct[] }).items[0];
    const page = await http().get(`/market/products/${robe.id}`).expect(200);
    expect(page.body).toMatchObject({
      description: 'Robe en pagne wax',
      category: { id: 'mode' },
    });

    await http()
      .post(`/market/products/${robe.id}/order`)
      .send({ quantity: 1 })
      .expect(400); // the size is missing
    await http()
      .post(`/market/products/${robe.id}/order`)
      .send({ quantity: 4, variant: 'Taille : M' })
      .expect(400); // only 3 left
    const res = await http()
      .post(`/market/products/${robe.id}/order`)
      .send({ quantity: 2, variant: 'Taille : M' })
      .expect(200);
    const order = res.body as {
      code: string;
      total: number;
      whatsappUrl: string;
    };
    expect(order.code).toMatch(/^VZ[2-9A-HJ-NP-Z]{5}$/);
    expect(order.total).toBe(15000);
    expect(decodeURIComponent(order.whatsappUrl)).toContain(order.code);

    const orders = await http()
      .get('/me/market/orders')
      .set(auth(seller))
      .expect(200);
    expect(orders.body).toEqual([
      expect.objectContaining({ code: order.code, quantity: 2 }),
    ]);
    const mine = await http()
      .get('/me/market/shop')
      .set(auth(seller))
      .expect(200);
    expect(mine.body).toMatchObject({
      stats: { products: 2, published: 1, orders30d: 1, views: 1 },
    });
  });

  it('lets the team hide products and suspend shops, with a reason', async () => {
    const list = await http().get('/market/products').expect(200);
    const robe = (list.body as { items: PublicProduct[] }).items[0];
    await http()
      .post('/market/reports')
      .send({ productId: robe.id, reason: 'Photo volée sur Instagram' })
      .expect(200);

    const reports = await http()
      .get('/staff/market/reports')
      .set(auth(moderator))
      .expect(200);
    const report = (
      reports.body as { id: string; product: { id: string } }[]
    ).find((r) => r.product?.id === robe.id)!;
    expect(report).toBeDefined();

    await http()
      .post(`/staff/market/products/${robe.id}/hide`)
      .set(auth(seller))
      .send({ reason: 'Photo volée' })
      .expect(403);
    await http()
      .post(`/staff/market/products/${robe.id}/hide`)
      .set(auth(moderator))
      .send({ reason: 'Photo volée, à remplacer' })
      .expect(200);
    await http().get(`/market/products/${robe.id}`).expect(404);
    const products = await http()
      .get('/me/market/products')
      .set(auth(seller))
      .expect(200);
    expect(products.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: robe.id,
          hiddenReason: 'Photo volée, à remplacer',
        }),
      ]),
    );
    await http()
      .post(`/staff/market/products/${robe.id}/show`)
      .set(auth(moderator))
      .send({ reason: 'Photo remplacée' })
      .expect(200);
    await http()
      .post(`/staff/market/reports/${report.id}/resolve`)
      .set(auth(moderator))
      .expect(200);

    const shops = await http()
      .get('/staff/market/shops?q=mode')
      .set(auth(moderator))
      .expect(200);
    const shop = (shops.body as { id: string; slug: string }[]).find(
      (s) => s.slug === 'mode-beaute-lome',
    )!;
    await http()
      .post(`/staff/market/shops/${shop.id}/suspend`)
      .set(auth(moderator))
      .send({ reason: 'Plaintes de clients' })
      .expect(200);
    await http().get('/market/shops/mode-beaute-lome').expect(404);
    await http().get(`/market/products/${robe.id}`).expect(404);
    await http()
      .post(`/staff/market/shops/${shop.id}/restore`)
      .set(auth(moderator))
      .send({ reason: 'Clients remboursés' })
      .expect(200);
    await http().get(`/market/products/${robe.id}`).expect(200);

    const journal = await prisma.auditLog.findMany({
      where: { entityId: { in: [robe.id, shop.id] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(journal.map((j) => j.action)).toEqual([
      'market.product.hide',
      'market.product.show',
      'market.shop.suspend',
      'market.shop.restore',
    ]);
  });

  it('lets only super admins edit the categories', async () => {
    await http()
      .post('/staff/market/categories')
      .set(auth(moderator))
      .send({ id: 'livres', name: 'Livres' })
      .expect(403);
    await http()
      .post('/staff/market/categories')
      .set(auth(admin))
      .send({ id: 'livres', name: 'Livres', emoji: '📚', position: 12 })
      .expect(201);
    await http()
      .patch('/staff/market/categories/livres')
      .set(auth(admin))
      .send({ active: false })
      .expect(200);
    const cats = await http().get('/market/categories').expect(200);
    expect((cats.body as { id: string }[]).map((c) => c.id)).not.toContain(
      'livres',
    );
    await prisma.marketCategory.delete({ where: { id: 'livres' } });
  });
});
