import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  LiveMode,
  LiveSaleStatus,
  LiveSessionStatus,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { assertCountry, countryScope } from '../auth/staff';
import type { StaffActor } from '../auth/staff';
import type { BookLiveDto } from '../live/dto/booking.dto';
import { LiveBookingsService } from '../live/live-bookings.service';
import { LiveOffersService } from '../live/live-offers.service';
import { ModulesService } from '../modules/modules.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ScheduleLiveDto } from './dto/market-lives.dto';
import {
  LATE_START_MS,
  MarketService,
  PRODUCT_FIELDS,
  PUBLIC_LIVE,
  SHOP_CARD,
  tiktokLiveUrl,
  VISIBLE,
} from './market.service';

const DAY_MS = 24 * 3600 * 1000;
// The public programme covers the lives on now and the next 7 days.
const PROGRAMME_DAYS = 7;
// Products shown on a live's card.
const LIVE_PRODUCTS = 12;
// "Me rappeler" sends its notification this long before the live.
export const REMIND_BEFORE_MS = 15 * 60 * 1000;
const REMIND_EVERY_MS = 60 * 1000;
// "Programmer mon live": at most this far ahead.
const MAX_AHEAD_DAYS = 60;

const SESSION_FIELDS = {
  id: true,
  status: true,
  scheduledAt: true,
  startedAt: true,
  endedAt: true,
  viewers: true,
  tiktokUsername: true,
  creatorId: true,
  live: {
    select: {
      id: true,
      title: true,
      mode: true,
      productIds: true,
      sellerId: true,
      seller: { select: { shop: { select: SHOP_CARD } } },
    },
  },
} as const;

type SessionRow = Prisma.LiveSessionGetPayload<{
  select: typeof SESSION_FIELDS;
}>;

/**
 * The lives of the Marché: the public programme, "Me rappeler",
 * "Programmer mon live" from the shop, and the team's view of it.
 * Needs the Marché and the live module both switched on.
 */
@Injectable()
export class MarketLivesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketLivesService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly market: MarketService,
    private readonly offers: LiveOffersService,
    private readonly bookings: LiveBookingsService,
    private readonly modules: ModulesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (
      this.config.get('NODE_ENV') === 'test' ||
      this.config.get('JOBS_DISABLED') === 'true'
    ) {
      return;
    }
    this.timer = setInterval(() => {
      this.sendReminders().catch((err: Error) =>
        this.logger.warn(`Rappels de live : ${err.message}`),
      );
    }, REMIND_EVERY_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** The live module answers like a switched-off module when it is off. */
  private async assertLivesOn() {
    if (!(await this.modules.isEnabled('LIVE_SALES'))) {
      throw new NotFoundException({
        code: 'MODULE_OFF',
        message: 'Fonctionnalité indisponible',
      });
    }
  }

  // --- The public programme ------------------------------------------------

  private programmeWhere(now: number): Prisma.LiveSessionWhereInput {
    return {
      live: PUBLIC_LIVE,
      OR: [
        { status: LiveSessionStatus.RUNNING },
        {
          status: LiveSessionStatus.ACCEPTED,
          scheduledAt: {
            gte: new Date(now - LATE_START_MS),
            lte: new Date(now + PROGRAMME_DAYS * DAY_MS),
          },
        },
      ],
    };
  }

  /** Lives on now, then the next ones in time order. */
  async programme(query: { country?: string }) {
    await this.assertLivesOn();
    const now = Date.now();
    const where = this.programmeWhere(now);
    if (query.country) {
      where.live = {
        ...PUBLIC_LIVE,
        seller: {
          shop: {
            is: { suspendedAt: null, country: query.country.toUpperCase() },
          },
        },
      };
    }
    const rows = await this.prisma.liveSession.findMany({
      where,
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      take: 200,
      select: SESSION_FIELDS,
    });
    const cards = await this.cards(rows);
    return {
      live: cards.filter((c) => c.status === 'LIVE'),
      upcoming: cards.filter((c) => c.status === 'SCHEDULED'),
    };
  }

  async one(sessionId: string) {
    await this.assertLivesOn();
    const row = await this.prisma.liveSession.findFirst({
      where: { id: sessionId, live: PUBLIC_LIVE },
      select: SESSION_FIELDS,
    });
    if (!row) throw new NotFoundException('Live introuvable');
    const [card] = await this.cards([row]);
    return card;
  }

  /** Each live with its shop and the products it puts forward. */
  private async cards(rows: SessionRow[]) {
    const sellerIds = [...new Set(rows.map((r) => r.live.sellerId))];
    const products = await this.prisma.liveProduct.findMany({
      where: { ...VISIBLE, sellerId: { in: sellerIds } },
      orderBy: [{ orders: 'desc' }, { createdAt: 'desc' }],
      select: { ...PRODUCT_FIELDS, sellerId: true },
    });
    const creatorIds = rows
      .map((r) => r.creatorId)
      .filter((id): id is string => Boolean(id));
    const creators = await this.prisma.user.findMany({
      where: { id: { in: creatorIds } },
      select: { id: true, firstName: true },
    });
    return rows.map((r) => {
      const shop = r.live.seller.shop!;
      const chosen = r.live.productIds;
      const own = products.filter(
        (p) =>
          p.sellerId === r.live.sellerId &&
          (!chosen.length || chosen.includes(p.id)),
      );
      const running = r.status === LiveSessionStatus.RUNNING;
      const creator = creators.find((c) => c.id === r.creatorId);
      return {
        id: r.id,
        title: r.live.title,
        status: running ? ('LIVE' as const) : ('SCHEDULED' as const),
        at: (running ? r.startedAt : r.scheduledAt) ?? r.scheduledAt,
        viewers: running ? (r.viewers ?? null) : null,
        host: {
          kind: r.creatorId ? ('CREATOR' as const) : ('SHOP' as const),
          name: creator?.firstName ?? null,
          tiktokUsername: r.tiktokUsername,
          tiktokUrl: tiktokLiveUrl(r.tiktokUsername),
        },
        shop: this.market.shopCard(shop),
        productCount: own.length,
        products: own
          .slice(0, LIVE_PRODUCTS)
          .map((p) => this.market.publicProduct(p, shop)),
      };
    });
  }

  // --- "Me rappeler" -------------------------------------------------------

  async remind(userId: string, sessionId: string) {
    await this.assertLivesOn();
    const session = await this.prisma.liveSession.findFirst({
      where: { id: sessionId, ...this.programmeWhere(Date.now()) },
      select: { id: true, status: true },
    });
    if (!session) throw new NotFoundException('Live introuvable');
    if (session.status === LiveSessionStatus.RUNNING) {
      throw new ConflictException('Ce live a déjà commencé');
    }
    await this.prisma.liveReminder.upsert({
      where: { sessionId_userId: { sessionId, userId } },
      create: { sessionId, userId },
      update: {},
    });
    return { reminded: true };
  }

  async forget(userId: string, sessionId: string) {
    await this.prisma.liveReminder.deleteMany({
      where: { sessionId, userId },
    });
    return { reminded: false };
  }

  /** Lives the user asked to be reminded of, still to come. */
  async myReminders(userId: string) {
    const rows = await this.prisma.liveReminder.findMany({
      where: { userId, sentAt: null },
      select: { sessionId: true },
    });
    return rows.map((r) => r.sessionId);
  }

  /** Sends the notifications due: 15 minutes before, or once it starts. */
  async sendReminders(now = Date.now()) {
    const due = await this.prisma.liveReminder.findMany({
      where: {
        sentAt: null,
        session: {
          live: PUBLIC_LIVE,
          OR: [
            { status: LiveSessionStatus.RUNNING },
            {
              status: LiveSessionStatus.ACCEPTED,
              scheduledAt: {
                gte: new Date(now - LATE_START_MS),
                lte: new Date(now + REMIND_BEFORE_MS),
              },
            },
          ],
        },
      },
      take: 500,
      select: {
        id: true,
        userId: true,
        session: {
          select: {
            id: true,
            status: true,
            live: {
              select: {
                title: true,
                seller: { select: { shop: { select: { name: true } } } },
              },
            },
          },
        },
      },
    });
    let sent = 0;
    for (const r of due) {
      // Mark first, so two workers never send the same reminder twice.
      const marked = await this.prisma.liveReminder.updateMany({
        where: { id: r.id, sentAt: null },
        data: { sentAt: new Date(now) },
      });
      if (!marked.count) continue;
      const shop = r.session.live.seller.shop?.name ?? '';
      const running = r.session.status === LiveSessionStatus.RUNNING;
      await this.notifications.notify(r.userId, {
        type: NotificationType.LIVE_REMINDER,
        title: running
          ? `${shop} est en direct`
          : `${shop} passe en live dans 15 minutes`,
        body: r.session.live.title,
        link: `/marche/lives/${r.session.id}`,
      });
      sent++;
    }
    return sent;
  }

  // --- The seller ----------------------------------------------------------

  /** The seller's lives with what each one brought in on the Marché. */
  async mine(sellerId: string) {
    await this.assertLivesOn();
    const lives = await this.prisma.liveSale.findMany({
      where: { sellerId },
      orderBy: { startsAt: 'desc' },
      take: 50,
      select: {
        id: true,
        title: true,
        mode: true,
        status: true,
        startsAt: true,
        endsAt: true,
        public: true,
        hiddenAt: true,
        hiddenReason: true,
        productIds: true,
        statusReason: true,
        budget: true,
        hourlyRate: true,
        respondBy: true,
        sessions: {
          orderBy: { scheduledAt: 'asc' },
          select: {
            id: true,
            status: true,
            scheduledAt: true,
            startedAt: true,
            endedAt: true,
            peakViewers: true,
            tiktokUsername: true,
            cost: true,
            payout: true,
            payoutReason: true,
            creator: { select: { firstName: true } },
            _count: { select: { leads: true, reminders: true } },
          },
        },
      },
    });
    const sessionIds = lives.flatMap((l) => l.sessions.map((s) => s.id));
    const orders = await this.prisma.marketInquiry.groupBy({
      by: ['sessionId'],
      where: { sessionId: { in: sessionIds } },
      _count: { _all: true },
    });
    const totals = await this.prisma.marketInquiry.findMany({
      where: { sessionId: { in: sessionIds } },
      select: { sessionId: true, unitPrice: true, quantity: true },
    });
    return lives.map(({ budget, hourlyRate, respondBy, ...l }) => ({
      ...l,
      // A creator's live booked by the hour: price, answer, what it cost.
      booking:
        l.mode === LiveMode.BOOKING
          ? {
              price: budget,
              hourlyRate: hourlyRate ?? 0,
              respondBy,
              creator: l.sessions[0]?.creator?.firstName ?? null,
              cost: l.sessions[0]?.cost ?? 0,
              payout: l.sessions[0]?.payout ?? null,
              payoutReason: l.sessions[0]?.payoutReason ?? null,
            }
          : null,
      sessions: l.sessions.map(({ _count, ...s }) => ({
        ...s,
        leads: _count.leads,
        reminders: _count.reminders,
        orders: orders.find((o) => o.sessionId === s.id)?._count._all ?? 0,
        ordersTotal: totals
          .filter((t) => t.sessionId === s.id)
          .reduce((sum, t) => sum + t.unitPrice * t.quantity, 0),
        tiktokUrl: tiktokLiveUrl(s.tiktokUsername),
      })),
    }));
  }

  // --- Booking a creator by the hour --------------------------------------

  async bookableCreators(sellerId: string) {
    await this.assertLivesOn();
    return this.bookings.creators(sellerId);
  }

  async book(sellerId: string, dto: BookLiveDto) {
    await this.assertLivesOn();
    return this.bookings.book(sellerId, dto);
  }

  async cancelBooking(sellerId: string, liveId: string) {
    await this.assertLivesOn();
    return this.bookings.cancel(sellerId, liveId);
  }

  /** "Programmer mon live": the seller's own live, from their shop. */
  async schedule(sellerId: string, dto: ScheduleLiveDto) {
    await this.assertLivesOn();
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId: sellerId },
      select: { whatsapp: true, tiktok: true, suspendedAt: true },
    });
    if (!shop) {
      throw new BadRequestException('Crée d’abord ta boutique');
    }
    if (shop.suspendedAt) {
      throw new ConflictException('Ta boutique est suspendue');
    }
    const tiktok = (dto.tiktokUsername ?? shop.tiktok ?? '')
      .replace(/^@/, '')
      .trim();
    if (!tiktok) {
      throw new BadRequestException('Indique ton compte TikTok');
    }
    const startsAt = new Date(dto.startsAt);
    const now = Date.now();
    if (startsAt.getTime() < now - 5 * 60 * 1000) {
      throw new BadRequestException('Choisis une heure à venir');
    }
    if (startsAt.getTime() > now + MAX_AHEAD_DAYS * DAY_MS) {
      throw new BadRequestException(
        `Programme ton live au plus ${MAX_AHEAD_DAYS} jours à l’avance`,
      );
    }
    if (dto.productIds?.length) {
      const visible = await this.prisma.liveProduct.count({
        where: { id: { in: dto.productIds }, sellerId, ...VISIBLE },
      });
      if (visible !== new Set(dto.productIds).size) {
        throw new BadRequestException(
          'Choisis des produits publiés sur le Marché',
        );
      }
    }
    const created = await this.offers.createOffer(sellerId, {
      title: dto.title,
      mode: LiveMode.SELF,
      whatsapp: shop.whatsapp,
      startsAt: startsAt.toISOString(),
      tiktokUsername: tiktok,
      productIds: dto.productIds ?? [],
    });
    if (dto.public === false) {
      await this.prisma.liveSale.update({
        where: { id: created.id },
        data: { public: false },
        select: { id: true },
      });
    }
    const serviceFee = 'serviceFee' in created ? created.serviceFee : null;
    return { id: created.id, serviceFee: serviceFee ?? 0 };
  }

  async setPublic(sellerId: string, liveId: string, value: boolean) {
    await this.assertLivesOn();
    const found = await this.prisma.liveSale.updateMany({
      where: { id: liveId, sellerId },
      data: { public: value },
    });
    if (!found.count) throw new NotFoundException('Live introuvable');
    return { id: liveId, public: value };
  }

  // --- Back-office ---------------------------------------------------------

  /** Every live of the programme, the ones taken out of it included. */
  async staffProgramme(actor: StaffActor) {
    const now = Date.now();
    const scope = countryScope(actor);
    const rows = await this.prisma.liveSession.findMany({
      where: {
        live: {
          status: LiveSaleStatus.ACTIVE,
          public: true,
          demo: false,
          seller: {
            shop: { is: scope ? { country: { in: scope } } : {} },
          },
        },
        OR: [
          { status: LiveSessionStatus.RUNNING },
          {
            status: LiveSessionStatus.ACCEPTED,
            scheduledAt: {
              gte: new Date(now - LATE_START_MS),
              lte: new Date(now + PROGRAMME_DAYS * DAY_MS),
            },
          },
        ],
      },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      take: 300,
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        startedAt: true,
        tiktokUsername: true,
        creatorId: true,
        live: {
          select: {
            id: true,
            title: true,
            hiddenAt: true,
            hiddenReason: true,
            seller: {
              select: {
                shop: {
                  select: { slug: true, name: true, country: true },
                },
              },
            },
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      liveId: r.live.id,
      title: r.live.title,
      status: r.status,
      at: r.startedAt ?? r.scheduledAt,
      tiktokUsername: r.tiktokUsername,
      tiktokUrl: tiktokLiveUrl(r.tiktokUsername),
      byCreator: Boolean(r.creatorId),
      shop: r.live.seller.shop,
      hiddenAt: r.live.hiddenAt,
      hiddenReason: r.live.hiddenReason,
    }));
  }

  /** Takes a live out of the public programme, or puts it back. */
  async setHidden(
    actor: StaffActor,
    liveId: string,
    hide: boolean,
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const live = await tx.liveSale.findUnique({
        where: { id: liveId },
        select: {
          id: true,
          hiddenAt: true,
          seller: { select: { shop: { select: { country: true } } } },
        },
      });
      const country = live?.seller.shop?.country;
      if (!live || !country) throw new NotFoundException('Live introuvable');
      assertCountry(actor, country);
      const after = {
        hiddenAt: hide ? new Date() : null,
        hiddenReason: hide ? reason : null,
      };
      await tx.liveSale.update({
        where: { id: liveId },
        data: after,
        select: { id: true },
      });
      await this.audit.record(tx, {
        actor,
        action: hide ? 'market.live.hide' : 'market.live.show',
        entity: 'LiveSale',
        entityId: liveId,
        before: { hiddenAt: live.hiddenAt },
        after,
        reason,
      });
      return { id: liveId, ...after };
    });
  }
}
