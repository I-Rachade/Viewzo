import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LiveSaleStatus,
  LiveSessionStatus,
  Prisma,
  ProfileType,
} from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { parsePhone } from '../auth/phone';
import { assertCountry, assertNotSelf, countryScope } from '../auth/staff';
import type { StaffActor } from '../auth/staff';
import { CountriesService } from '../countries/countries.service';
import { FILE_STORAGE } from '../files/file-storage';
import type { FileStorage } from '../files/file-storage';
import { sniffFile } from '../files/file-types';
import { ModulesService } from '../modules/modules.service';
import { deliveryView, MarketDeliveryService } from './market-delivery.service';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CategoryDto,
  MarketProductDto,
  MarketQueryDto,
  OrderDto,
  ReportDto,
  ShopDto,
  UpdateCategoryDto,
  UpdateMarketProductDto,
} from './dto/market.dto';
import {
  cleanVariants,
  isReservedSlug,
  newOrderCode,
  normalizeTiktok,
  orderMessage,
  slugify,
  Variant,
  whatsappOrderLink,
} from './market-rules';

// Pictures: JPEG, PNG or WebP up to 8 MB, 300 per seller.
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 300;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PAGE_SIZE = 24;
// "Commander" presses per visitor address and hour, to slow down fake orders.
const ORDERS_PER_HOUR = 20;
const REPORTS_PER_HOUR = 10;
// "Acheter" pressed just after a live still counts for that live.
const ORDER_AFTER_LIVE_MS = 6 * 3600 * 1000;
// A planned live that has not started yet stays shown this long.
export const LATE_START_MS = 60 * 60 * 1000;
// Shop and product pages announce a live up to a week ahead.
const BADGE_AHEAD_MS = 7 * 24 * 3600 * 1000;

// Lives the Marché may show: approved, public, not demos, not hidden by
// the team, from a shop that is not suspended.
export const PUBLIC_LIVE: Prisma.LiveSaleWhereInput = {
  status: LiveSaleStatus.ACTIVE,
  public: true,
  hiddenAt: null,
  demo: false,
  seller: { shop: { is: { suspendedAt: null } } },
};

export const tiktokLiveUrl = (username: string) =>
  `https://www.tiktok.com/@${encodeURIComponent(username)}/live`;

export interface UploadedImage {
  buffer: Buffer;
  size: number;
}

// A product the Marché shows: published, on sale, not hidden by the team,
// in a shop that is not suspended.
export const VISIBLE: Prisma.LiveProductWhereInput = {
  published: true,
  active: true,
  hiddenAt: null,
  seller: { shop: { suspendedAt: null } },
};

export const SHOP_CARD = {
  id: true,
  slug: true,
  name: true,
  tagline: true,
  logoId: true,
  coverId: true,
  country: true,
  city: true,
  tiktok: true,
  createdAt: true,
  owner: { select: { profiles: { select: { level: true } } } },
} as const;

// What decides whether buyers can ask for a delivery by Zedeka.
const DELIVERY_FIELDS = {
  country: true,
  zedeka: true,
  pickupAddress: true,
  pickupLatitude: true,
  pickupLongitude: true,
} as const;

export const PRODUCT_FIELDS = {
  id: true,
  name: true,
  price: true,
  stock: true,
  active: true,
  description: true,
  categoryId: true,
  condition: true,
  images: true,
  variants: true,
  published: true,
  hiddenAt: true,
  hiddenReason: true,
  views: true,
  orders: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type ProductRow = Prisma.LiveProductGetPayload<{
  select: typeof PRODUCT_FIELDS;
}>;
export type ShopCardRow = Prisma.ShopGetPayload<{ select: typeof SHOP_CARD }>;

const ids = (value: Prisma.JsonValue): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : [];

const variantsOf = (value: Prisma.JsonValue): Variant[] =>
  Array.isArray(value) ? (value as unknown as Variant[]) : [];

@Injectable()
export class MarketService {
  private readonly publicUrl: string;
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly countries: CountriesService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly modules: ModulesService,
    private readonly delivery: MarketDeliveryService,
    config: ConfigService,
  ) {
    this.publicUrl = config.get<string>(
      'API_PUBLIC_URL',
      'http://localhost:3001',
    );
    this.secret = config.getOrThrow<string>('JWT_SECRET');
  }

  // --- Pictures ------------------------------------------------------------

  imageUrl(id: string | null | undefined) {
    return id ? `${this.publicUrl}/files/shop/${id}` : null;
  }

  async uploadImage(ownerId: string, file: UploadedImage | undefined) {
    await this.assertSeller(ownerId);
    if (!file?.buffer?.length) {
      throw new BadRequestException('Choisis une photo');
    }
    const type = sniffFile(file.buffer);
    if (!type || !IMAGE_TYPES.includes(type.mime)) {
      throw new BadRequestException('Photo JPEG, PNG ou WebP uniquement');
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Photo trop lourde (8 Mo maximum)');
    }
    const count = await this.prisma.shopImage.count({ where: { ownerId } });
    if (count >= MAX_IMAGES) {
      throw new BadRequestException(
        'Tu as atteint 300 photos : supprime des produits avant d’en ajouter',
      );
    }
    const id = randomUUID();
    const key = `shop/${id}.${type.ext}`;
    await this.storage.put(key, file.buffer, type.mime);
    await this.prisma.shopImage.create({
      data: { id, ownerId, key, mimeType: type.mime, size: file.size },
    });
    return { id, url: this.imageUrl(id) };
  }

  async openImage(id: string) {
    const image = await this.prisma.shopImage.findUnique({ where: { id } });
    if (!image) throw new NotFoundException();
    return {
      mimeType: image.mimeType,
      body: await this.storage.get(image.key),
    };
  }

  private async assertOwnImages(ownerId: string, list: (string | null)[]) {
    const wanted = [...new Set(list.filter((v): v is string => !!v))];
    if (!wanted.length) return;
    const found = await this.prisma.shopImage.count({
      where: { id: { in: wanted }, ownerId },
    });
    if (found !== wanted.length) {
      throw new BadRequestException('Photo introuvable : renvoie-la');
    }
  }

  // --- The seller's shop ---------------------------------------------------

  async assertSeller(userId: string) {
    const profile = await this.prisma.userProfile.findUnique({
      where: { userId_type: { userId, type: ProfileType.ADVERTISER } },
      select: { id: true },
    });
    if (!profile) {
      throw new ForbiddenException("Active d'abord le profil Annonceur");
    }
  }

  async myShop(ownerId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { ownerId } });
    if (!shop) return { shop: null, stats: null };
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [products, published, orders, views] = await Promise.all([
      this.prisma.liveProduct.count({ where: { sellerId: ownerId } }),
      this.prisma.liveProduct.count({
        where: { sellerId: ownerId, ...VISIBLE },
      }),
      this.prisma.marketInquiry.count({
        where: { shopId: shop.id, createdAt: { gte: since } },
      }),
      this.prisma.liveProduct.aggregate({
        where: { sellerId: ownerId },
        _sum: { views: true },
      }),
    ]);
    return {
      shop: await this.ownShopView(shop),
      stats: {
        products,
        published,
        orders30d: orders,
        views: views._sum.views ?? 0,
      },
    };
  }

  async saveShop(ownerId: string, dto: ShopDto) {
    await this.assertSeller(ownerId);
    const country = dto.country.toUpperCase();
    await this.countries.assertAllowed(country);
    const whatsapp = parsePhone(dto.whatsapp, country).e164;
    await this.assertOwnImages(ownerId, [
      dto.logoId ?? null,
      dto.coverId ?? null,
    ]);
    const existing = await this.prisma.shop.findUnique({ where: { ownerId } });
    const slug = dto.slug ?? existing?.slug ?? slugify(dto.name);
    if (isReservedSlug(slug)) {
      throw new BadRequestException(
        'Ce lien est réservé : choisis-en un autre',
      );
    }
    const taken = await this.prisma.shop.findUnique({
      where: { slug },
      select: { ownerId: true },
    });
    if (taken && taken.ownerId !== ownerId) {
      throw new ConflictException({
        code: 'SLUG_TAKEN',
        message: 'Ce lien est déjà pris : choisis-en un autre',
      });
    }
    const data = {
      name: dto.name.trim(),
      slug,
      tagline: dto.tagline?.trim() || null,
      description: dto.description?.trim() || null,
      logoId: dto.logoId ?? null,
      coverId: dto.coverId ?? null,
      country,
      city: dto.city?.trim() || null,
      address: dto.address?.trim() || null,
      whatsapp,
      tiktok: normalizeTiktok(dto.tiktok),
      zedeka: dto.zedeka ?? existing?.zedeka ?? false,
      pickupAddress:
        dto.pickupAddress === undefined
          ? (existing?.pickupAddress ?? null)
          : dto.pickupAddress?.trim() || null,
      pickupLatitude:
        dto.pickupLatitude === undefined
          ? (existing?.pickupLatitude ?? null)
          : dto.pickupLatitude,
      pickupLongitude:
        dto.pickupLongitude === undefined
          ? (existing?.pickupLongitude ?? null)
          : dto.pickupLongitude,
    };
    this.delivery.assertPickup(data);
    const shop = await this.prisma.shop.upsert({
      where: { ownerId },
      create: { ownerId, ...data },
      update: data,
    });
    return this.ownShopView(shop);
  }

  private async ownShopView(shop: Prisma.ShopGetPayload<object>) {
    return {
      ...shop,
      // The module is on and Zedeka's key is set: the shop can offer it.
      zedekaAvailable: await this.delivery.enabled(),
      logoUrl: this.imageUrl(shop.logoId),
      coverUrl: this.imageUrl(shop.coverId),
    };
  }

  // --- The seller's products -----------------------------------------------

  async myProducts(sellerId: string) {
    const rows = await this.prisma.liveProduct.findMany({
      where: { sellerId },
      select: PRODUCT_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((p) => this.productView(p));
  }

  async createProduct(sellerId: string, dto: MarketProductDto) {
    await this.assertSeller(sellerId);
    const data = await this.productData(sellerId, dto);
    // Checked before saving, so a refused product is not kept half-made.
    await this.assertPublishable(sellerId, {
      published: dto.published ?? false,
      images: data.images ?? [],
      categoryId: data.categoryId ?? null,
    });
    const created = await this.prisma.liveProduct.create({
      data: {
        sellerId,
        name: dto.name.trim(),
        price: dto.price,
        stock: dto.stock ?? null,
        active: dto.active ?? true,
        ...data,
      },
      select: PRODUCT_FIELDS,
    });
    return this.productView(created);
  }

  async updateProduct(
    sellerId: string,
    id: string,
    dto: UpdateMarketProductDto,
  ) {
    const before = await this.prisma.liveProduct.findFirst({
      where: { id, sellerId },
      select: PRODUCT_FIELDS,
    });
    if (!before) throw new NotFoundException('Produit introuvable');
    const data = await this.productData(sellerId, dto);
    // undefined = unchanged.
    await this.assertPublishable(sellerId, {
      published: data.published ?? before.published,
      images: data.images ?? before.images,
      categoryId:
        data.categoryId === undefined ? before.categoryId : data.categoryId,
    });
    const updated = await this.prisma.liveProduct.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        price: dto.price,
        stock: dto.stock,
        active: dto.active,
        ...data,
      },
      select: PRODUCT_FIELDS,
    });
    return this.productView(updated);
  }

  async deleteProduct(sellerId: string, id: string) {
    const found = await this.prisma.liveProduct.findFirst({
      where: { id, sellerId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Produit introuvable');
    await this.prisma.liveProduct.delete({ where: { id } });
  }

  private async productData(
    sellerId: string,
    dto: MarketProductDto | UpdateMarketProductDto,
  ) {
    if (dto.categoryId) {
      const category = await this.prisma.marketCategory.findFirst({
        where: { id: dto.categoryId, active: true },
        select: { id: true },
      });
      if (!category) throw new BadRequestException('Catégorie inconnue');
    }
    if (dto.images) await this.assertOwnImages(sellerId, dto.images);
    return {
      description:
        dto.description === undefined
          ? undefined
          : dto.description?.trim() || null,
      categoryId: dto.categoryId,
      condition: dto.condition,
      images: dto.images ? [...new Set(dto.images)] : undefined,
      variants: dto.variants
        ? (cleanVariants(dto.variants) as unknown as Prisma.InputJsonValue)
        : undefined,
      published: dto.published,
    };
  }

  // Publishing needs a shop, a photo and a category, so the Marché stays tidy.
  private async assertPublishable(
    sellerId: string,
    p: Pick<ProductRow, 'published' | 'images' | 'categoryId'>,
  ) {
    if (!p.published) return;
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId: sellerId },
      select: { id: true },
    });
    if (!shop) {
      throw new BadRequestException(
        'Crée d’abord ta boutique pour publier sur le Marché',
      );
    }
    if (!ids(p.images).length) {
      throw new BadRequestException('Ajoute au moins une photo pour publier');
    }
    if (!p.categoryId) {
      throw new BadRequestException('Choisis une catégorie pour publier');
    }
  }

  private productView(p: ProductRow) {
    const images = ids(p.images);
    return {
      ...p,
      images: images.map((id) => ({ id, url: this.imageUrl(id) })),
      variants: variantsOf(p.variants),
    };
  }

  async myOrders(ownerId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId },
      select: { id: true },
    });
    if (!shop) return [];
    return this.prisma.marketInquiry
      .findMany({
        where: { shopId: shop.id },
        select: {
          id: true,
          code: true,
          productId: true,
          name: true,
          variant: true,
          quantity: true,
          unitPrice: true,
          createdAt: true,
          buyerName: true,
          buyerPhone: true,
          deliveryAddress: true,
          deliveryLatitude: true,
          deliveryLongitude: true,
          deliveries: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      })
      .then((rows) =>
        rows.map(({ deliveries, ...o }) => ({
          ...o,
          delivery: deliveries[0] ? deliveryView(deliveries[0]) : null,
        })),
      );
  }

  // --- The public Marché ---------------------------------------------------

  async categories() {
    const [rows, counts] = await Promise.all([
      this.prisma.marketCategory.findMany({
        where: { active: true },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, emoji: true },
      }),
      this.prisma.liveProduct.groupBy({
        by: ['categoryId'],
        where: VISIBLE,
        _count: { _all: true },
      }),
    ]);
    return rows.map((c) => ({
      ...c,
      count: counts.find((x) => x.categoryId === c.id)?._count._all ?? 0,
    }));
  }

  async stats() {
    const [shops, products, sellers] = await Promise.all([
      this.prisma.shop.count({ where: { suspendedAt: null } }),
      this.prisma.liveProduct.count({ where: VISIBLE }),
      this.prisma.shop.findMany({
        where: { suspendedAt: null },
        select: {
          owner: { select: { profiles: { select: { level: true } } } },
        },
      }),
    ]);
    return {
      shops,
      products,
      verifiedShops: sellers.filter((s) =>
        s.owner.profiles.some((p) => p.level >= 2),
      ).length,
    };
  }

  async products(query: MarketQueryDto) {
    const page = query.page ?? 1;
    const where: Prisma.LiveProductWhereInput = {
      ...VISIBLE,
      ...(query.category ? { categoryId: query.category } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q.trim(), mode: 'insensitive' } },
              {
                description: { contains: query.q.trim(), mode: 'insensitive' },
              },
            ],
          }
        : {}),
      ...(query.min !== undefined || query.max !== undefined
        ? { price: { gte: query.min, lte: query.max } }
        : {}),
      seller: {
        shop: {
          suspendedAt: null,
          ...(query.country ? { country: query.country.toUpperCase() } : {}),
          ...(query.city
            ? { city: { equals: query.city.trim(), mode: 'insensitive' } }
            : {}),
        },
      },
    };
    const orderBy: Prisma.LiveProductOrderByWithRelationInput[] =
      query.sort === 'price_asc'
        ? [{ price: 'asc' }]
        : query.sort === 'price_desc'
          ? [{ price: 'desc' }]
          : query.sort === 'popular'
            ? [{ orders: 'desc' }, { views: 'desc' }]
            : [{ createdAt: 'desc' }];
    const [total, rows] = await Promise.all([
      this.prisma.liveProduct.count({ where }),
      this.prisma.liveProduct.findMany({
        where,
        orderBy: [...orderBy, { id: 'asc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          ...PRODUCT_FIELDS,
          seller: { select: { shop: { select: SHOP_CARD } } },
        },
      }),
    ]);
    return {
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      items: rows.map((p) => this.publicProduct(p, p.seller.shop!)),
    };
  }

  async product(id: string) {
    const p = await this.prisma.liveProduct.findFirst({
      where: { id, ...VISIBLE },
      select: {
        ...PRODUCT_FIELDS,
        sellerId: true,
        category: { select: { id: true, name: true, emoji: true } },
        seller: {
          select: { shop: { select: { ...SHOP_CARD, ...DELIVERY_FIELDS } } },
        },
      },
    });
    if (!p) throw new NotFoundException('Produit introuvable');
    await this.prisma.liveProduct.update({
      where: { id },
      data: { views: { increment: 1 } },
      select: { id: true },
    });
    const more = await this.prisma.liveProduct.findMany({
      where: { ...VISIBLE, sellerId: p.sellerId, id: { not: id } },
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: PRODUCT_FIELDS,
    });
    const shop = p.seller.shop!;
    const lives = await this.liveBadges([p.sellerId]);
    return {
      ...this.publicProduct(p, shop),
      description: p.description,
      category: p.category,
      zedeka: this.delivery.offeredBy(shop, await this.delivery.enabled()),
      live: lives.get(p.sellerId) ?? null,
      more: more.map((m) => this.publicProduct(m, shop)),
    };
  }

  async shops(query: { country?: string; q?: string; page?: number }) {
    const page = query.page ?? 1;
    const where: Prisma.ShopWhereInput = {
      suspendedAt: null,
      owner: { liveProducts: { some: VISIBLE } },
      ...(query.country ? { country: query.country.toUpperCase() } : {}),
      ...(query.q
        ? { name: { contains: query.q.trim(), mode: 'insensitive' } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.shop.count({ where }),
      this.prisma.shop.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * 12,
        take: 12,
        select: {
          ...SHOP_CARD,
          owner: {
            select: {
              profiles: { select: { level: true } },
              liveProducts: {
                where: VISIBLE,
                orderBy: { createdAt: 'desc' },
                take: 6,
                select: PRODUCT_FIELDS,
              },
              _count: { select: { liveProducts: { where: VISIBLE } } },
            },
          },
        },
      }),
    ]);
    return {
      total,
      page,
      pages: Math.max(1, Math.ceil(total / 12)),
      items: rows.map((s) => ({
        ...this.shopCard(s),
        productCount: s.owner._count.liveProducts,
        products: s.owner.liveProducts.map((p) => this.publicProduct(p, s)),
      })),
    };
  }

  async shop(slug: string) {
    const s = await this.prisma.shop.findFirst({
      where: { slug, suspendedAt: null },
      select: {
        ...SHOP_CARD,
        ...DELIVERY_FIELDS,
        ownerId: true,
        description: true,
        address: true,
        whatsapp: true,
        owner: {
          select: {
            profiles: { select: { level: true } },
            liveProducts: {
              where: VISIBLE,
              orderBy: { createdAt: 'desc' },
              take: 200,
              select: PRODUCT_FIELDS,
            },
          },
        },
      },
    });
    if (!s) throw new NotFoundException('Boutique introuvable');
    const lives = await this.liveBadges([s.ownerId]);
    return {
      ...this.shopCard(s),
      live: lives.get(s.ownerId) ?? null,
      description: s.description,
      address: s.address,
      zedeka: this.delivery.offeredBy(s, await this.delivery.enabled()),
      whatsappUrl: whatsappOrderLink(
        s.whatsapp,
        `Bonjour, je viens de votre boutique sur Viewzo Marché.`,
      ),
      products: s.owner.liveProducts.map((p) => this.publicProduct(p, s)),
    };
  }

  /**
   * "Commander": a code for the shop's WhatsApp. Nothing about the buyer,
   * unless they ask for a delivery by Zedeka (name, phone, drop-off point).
   */
  async order(id: string, dto: OrderDto, ip?: string) {
    const p = await this.prisma.liveProduct.findFirst({
      where: { id, ...VISIBLE },
      select: {
        id: true,
        name: true,
        price: true,
        stock: true,
        variants: true,
        sellerId: true,
        seller: {
          select: {
            shop: { select: { id: true, whatsapp: true, ...DELIVERY_FIELDS } },
          },
        },
      },
    });
    if (!p) throw new NotFoundException('Produit introuvable');
    const sessionId = await this.orderSession(dto.sessionId, p.sellerId);
    const quantity = dto.quantity ?? 1;
    if (p.stock !== null && p.stock < quantity) {
      throw new BadRequestException(
        p.stock === 0
          ? 'Ce produit est en rupture de stock'
          : `Il n’en reste que ${p.stock}`,
      );
    }
    const variants = variantsOf(p.variants);
    const variant = dto.variant?.trim() || null;
    if (variants.length && !variant) {
      throw new BadRequestException(
        `Choisis : ${variants.map((v) => v.name.toLowerCase()).join(', ')}`,
      );
    }
    const ipHash = this.hashIp(ip);
    if (ipHash) {
      const recent = await this.prisma.marketInquiry.count({
        where: {
          ipHash,
          createdAt: { gte: new Date(Date.now() - 3600 * 1000) },
        },
      });
      if (recent >= ORDERS_PER_HOUR) {
        throw new HttpException(
          'Trop de commandes en peu de temps : réessaie plus tard',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    const shop = p.seller.shop!;
    const delivery = await this.delivery.buyerDelivery(shop, dto.delivery);
    for (let attempt = 0; ; attempt++) {
      try {
        const inquiry = await this.prisma.$transaction(async (tx) => {
          const created = await tx.marketInquiry.create({
            data: {
              code: newOrderCode(),
              shopId: shop.id,
              productId: p.id,
              name: p.name,
              variant: variants.length ? variant : null,
              quantity,
              unitPrice: p.price,
              ipHash,
              sessionId,
              ...delivery,
            },
          });
          await tx.liveProduct.update({
            where: { id: p.id },
            data: { orders: { increment: 1 } },
            select: { id: true },
          });
          return created;
        });
        const message = orderMessage(inquiry);
        return {
          code: inquiry.code,
          delivery: Boolean(delivery),
          message,
          total: inquiry.unitPrice * inquiry.quantity,
          whatsappUrl: whatsappOrderLink(shop.whatsapp, message),
        };
      } catch (e) {
        // Another order took the same code: draw again.
        if (
          attempt < 4 &&
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002'
        ) {
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * The live an order came from: only a live of the same seller that is on
   * now or ended in the last hours counts. Anything else is ignored, the
   * order still goes through.
   */
  private async orderSession(sessionId: string | undefined, sellerId: string) {
    if (!sessionId) return null;
    const session = await this.prisma.liveSession.findUnique({
      where: { id: sessionId },
      select: {
        status: true,
        endedAt: true,
        live: { select: { sellerId: true } },
      },
    });
    if (!session || session.live.sellerId !== sellerId) return null;
    if (session.status === LiveSessionStatus.RUNNING) return sessionId;
    const recent = Date.now() - ORDER_AFTER_LIVE_MS;
    return session.status === LiveSessionStatus.ENDED &&
      session.endedAt &&
      session.endedAt.getTime() > recent
      ? sessionId
      : null;
  }

  /**
   * "En direct" or the next live of each seller, for the shop and product
   * pages. Empty while the live module is off.
   */
  async liveBadges(sellerIds: string[]) {
    const badges = new Map<
      string,
      {
        sessionId: string;
        status: 'LIVE' | 'SCHEDULED';
        at: Date;
        tiktokUrl: string;
      }
    >();
    if (!sellerIds.length || !(await this.modules.isEnabled('LIVE_SALES'))) {
      return badges;
    }
    const now = Date.now();
    const sessions = await this.prisma.liveSession.findMany({
      where: {
        live: {
          sellerId: { in: sellerIds },
          ...PUBLIC_LIVE,
        },
        OR: [
          { status: LiveSessionStatus.RUNNING },
          {
            status: LiveSessionStatus.ACCEPTED,
            scheduledAt: {
              gte: new Date(now - LATE_START_MS),
              lte: new Date(now + BADGE_AHEAD_MS),
            },
          },
        ],
      },
      orderBy: [{ startedAt: 'desc' }, { scheduledAt: 'asc' }],
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        startedAt: true,
        tiktokUsername: true,
        live: { select: { sellerId: true } },
      },
    });
    for (const s of sessions) {
      const current = badges.get(s.live.sellerId);
      const running = s.status === LiveSessionStatus.RUNNING;
      if (current && (current.status === 'LIVE' || !running)) continue;
      badges.set(s.live.sellerId, {
        sessionId: s.id,
        status: running ? 'LIVE' : 'SCHEDULED',
        at: (running ? s.startedAt : s.scheduledAt) ?? new Date(),
        tiktokUrl: tiktokLiveUrl(s.tiktokUsername),
      });
    }
    return badges;
  }

  async report(dto: ReportDto, ip?: string, reporterId?: string) {
    let shopId = dto.shopId;
    if (dto.productId) {
      const p = await this.prisma.liveProduct.findUnique({
        where: { id: dto.productId },
        select: { seller: { select: { shop: { select: { id: true } } } } },
      });
      shopId = p?.seller.shop?.id;
    }
    if (!shopId) throw new NotFoundException('Introuvable');
    const ipHash = this.hashIp(ip);
    if (ipHash) {
      const recent = await this.prisma.marketReport.count({
        where: {
          ipHash,
          createdAt: { gte: new Date(Date.now() - 3600 * 1000) },
        },
      });
      if (recent >= REPORTS_PER_HOUR) {
        throw new HttpException(
          'Trop de signalements : réessaie plus tard',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    await this.prisma.marketReport.create({
      data: {
        shopId,
        productId: dto.productId ?? null,
        reason: dto.reason.trim(),
        reporterId: reporterId ?? null,
        ipHash,
      },
    });
    return { ok: true };
  }

  private hashIp(ip?: string) {
    return ip
      ? createHmac('sha256', this.secret).update(`market:${ip}`).digest('hex')
      : null;
  }

  shopCard(s: ShopCardRow) {
    return {
      id: s.id,
      slug: s.slug,
      name: s.name,
      tagline: s.tagline,
      country: s.country,
      city: s.city,
      tiktok: s.tiktok,
      logoUrl: this.imageUrl(s.logoId),
      coverUrl: this.imageUrl(s.coverId),
      verified: s.owner.profiles.some((p) => p.level >= 2),
      since: s.createdAt,
    };
  }

  publicProduct(p: ProductRow, shop: ShopCardRow) {
    const images = ids(p.images);
    return {
      id: p.id,
      name: p.name,
      price: p.price,
      // Only "how many are left" matters to a buyer.
      stock: p.stock,
      condition: p.condition,
      categoryId: p.categoryId,
      images: images.map((id) => this.imageUrl(id)!),
      variants: variantsOf(p.variants),
      createdAt: p.createdAt,
      shop: {
        slug: shop.slug,
        name: shop.name,
        city: shop.city,
        country: shop.country,
        logoUrl: this.imageUrl(shop.logoId),
        verified: shop.owner.profiles.some((x) => x.level >= 2),
      },
    };
  }

  // --- Back-office ---------------------------------------------------------

  async staffShops(
    actor: StaffActor,
    filter: { status?: 'active' | 'suspended'; q?: string },
  ) {
    const scope = countryScope(actor);
    const rows = await this.prisma.shop.findMany({
      where: {
        ...(scope ? { country: { in: scope } } : {}),
        ...(filter.status === 'suspended'
          ? { suspendedAt: { not: null } }
          : filter.status === 'active'
            ? { suspendedAt: null }
            : {}),
        ...(filter.q
          ? {
              OR: [
                { name: { contains: filter.q, mode: 'insensitive' } },
                { slug: { contains: filter.q.toLowerCase() } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        ...SHOP_CARD,
        whatsapp: true,
        suspendedAt: true,
        suspendReason: true,
        ownerId: true,
        owner: {
          select: {
            phone: true,
            profiles: { select: { level: true } },
            _count: { select: { liveProducts: { where: VISIBLE } } },
          },
        },
        _count: {
          select: {
            reports: { where: { resolvedAt: null } },
            inquiries: true,
          },
        },
      },
    });
    return rows.map((s) => ({
      ...this.shopCard(s),
      ownerId: s.ownerId,
      ownerPhone: s.owner.phone,
      whatsapp: s.whatsapp,
      suspendedAt: s.suspendedAt,
      suspendReason: s.suspendReason,
      products: s.owner._count.liveProducts,
      openReports: s._count.reports,
      orders: s._count.inquiries,
    }));
  }

  async suspendShop(
    actor: StaffActor,
    id: string,
    suspend: boolean,
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.shop.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Boutique introuvable');
      assertCountry(actor, before.country);
      assertNotSelf(actor, before.ownerId);
      const after = await tx.shop.update({
        where: { id },
        data: suspend
          ? { suspendedAt: new Date(), suspendReason: reason }
          : { suspendedAt: null, suspendReason: null },
      });
      await this.audit.record(tx, {
        actor,
        action: suspend ? 'market.shop.suspend' : 'market.shop.restore',
        entity: 'Shop',
        entityId: id,
        before: { suspendedAt: before.suspendedAt },
        after: { suspendedAt: after.suspendedAt },
        reason,
      });
      return {
        id,
        suspendedAt: after.suspendedAt,
        suspendReason: after.suspendReason,
      };
    });
  }

  async staffProducts(
    actor: StaffActor,
    filter: { status?: 'visible' | 'hidden' | 'reported'; q?: string },
  ) {
    const scope = countryScope(actor);
    const rows = await this.prisma.liveProduct.findMany({
      where: {
        seller: {
          shop: scope ? { country: { in: scope } } : { isNot: null },
        },
        ...(filter.status === 'hidden'
          ? { hiddenAt: { not: null } }
          : filter.status === 'visible'
            ? VISIBLE
            : filter.status === 'reported'
              ? { reports: { some: { resolvedAt: null } } }
              : { published: true }),
        ...(filter.q
          ? { name: { contains: filter.q, mode: 'insensitive' } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        ...PRODUCT_FIELDS,
        seller: { select: { shop: { select: SHOP_CARD } } },
        _count: { select: { reports: { where: { resolvedAt: null } } } },
      },
    });
    return rows.map((p) => ({
      ...this.publicProduct(p, p.seller.shop!),
      published: p.published,
      active: p.active,
      hiddenAt: p.hiddenAt,
      hiddenReason: p.hiddenReason,
      views: p.views,
      orders: p.orders,
      openReports: p._count.reports,
    }));
  }

  async hideProduct(
    actor: StaffActor,
    id: string,
    hide: boolean,
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.liveProduct.findUnique({
        where: { id },
        select: {
          sellerId: true,
          hiddenAt: true,
          seller: { select: { shop: { select: { country: true } } } },
        },
      });
      if (!before?.seller.shop)
        throw new NotFoundException('Produit introuvable');
      assertCountry(actor, before.seller.shop.country);
      assertNotSelf(actor, before.sellerId);
      const after = await tx.liveProduct.update({
        where: { id },
        data: hide
          ? { hiddenAt: new Date(), hiddenReason: reason }
          : { hiddenAt: null, hiddenReason: null },
        select: { hiddenAt: true, hiddenReason: true },
      });
      await this.audit.record(tx, {
        actor,
        action: hide ? 'market.product.hide' : 'market.product.show',
        entity: 'LiveProduct',
        entityId: id,
        before: { hiddenAt: before.hiddenAt },
        after: { hiddenAt: after.hiddenAt },
        reason,
      });
      return { id, ...after };
    });
  }

  async staffReports(actor: StaffActor, open = true) {
    const scope = countryScope(actor);
    const rows = await this.prisma.marketReport.findMany({
      where: {
        ...(open ? { resolvedAt: null } : { resolvedAt: { not: null } }),
        ...(scope ? { shop: { country: { in: scope } } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        reason: true,
        createdAt: true,
        resolvedAt: true,
        shop: { select: { id: true, slug: true, name: true, country: true } },
        product: { select: { id: true, name: true, hiddenAt: true } },
      },
    });
    return rows;
  }

  async resolveReport(actor: StaffActor, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const report = await tx.marketReport.findUnique({
        where: { id },
        select: { resolvedAt: true, shop: { select: { country: true } } },
      });
      if (!report) throw new NotFoundException('Signalement introuvable');
      assertCountry(actor, report.shop.country);
      // Compare-and-set: two clicks resolve it once.
      const done = await tx.marketReport.updateMany({
        where: { id, resolvedAt: null },
        data: { resolvedAt: new Date(), resolvedBy: actor.userId },
      });
      if (done.count) {
        await this.audit.record(tx, {
          actor,
          action: 'market.report.resolve',
          entity: 'MarketReport',
          entityId: id,
        });
      }
      return { id, resolved: true };
    });
  }

  staffCategories() {
    return this.prisma.marketCategory.findMany({
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
  }

  async createCategory(actor: StaffActor, dto: CategoryDto) {
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.marketCategory.findUnique({
        where: { id: dto.id },
      });
      if (exists) throw new ConflictException('Cette catégorie existe déjà');
      const created = await tx.marketCategory.create({
        data: {
          id: dto.id,
          name: dto.name.trim(),
          emoji: dto.emoji?.trim() || null,
          position: dto.position ?? 0,
          active: dto.active ?? true,
        },
      });
      await this.audit.record(tx, {
        actor,
        action: 'market.category.create',
        entity: 'MarketCategory',
        entityId: created.id,
        after: created,
      });
      return created;
    });
  }

  async updateCategory(actor: StaffActor, id: string, dto: UpdateCategoryDto) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.marketCategory.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Catégorie introuvable');
      const after = await tx.marketCategory.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          emoji:
            dto.emoji === undefined ? undefined : dto.emoji?.trim() || null,
          position: dto.position,
          active: dto.active,
        },
      });
      await this.audit.record(tx, {
        actor,
        action: 'market.category.update',
        entity: 'MarketCategory',
        entityId: id,
        before,
        after,
      });
      return after;
    });
  }
}
