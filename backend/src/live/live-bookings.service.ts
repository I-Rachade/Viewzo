import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  CreatorTaskType,
  LiveMode,
  LiveSaleStatus,
  LiveSessionStatus,
  NotificationType,
  Prisma,
  ProfileType,
  SocialNetwork,
  TransactionType,
} from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import {
  BOOKING_ANSWER_MS,
  BOOKING_LEAD_MS,
  BOOKING_MAX_AHEAD_DAYS,
  bookingSplit,
  type BookingWindow,
  countryZone,
  fitsWindows,
  MIN_LIVE_FOLLOWERS,
  validWindows,
} from './billing';
import type { AvailabilityDto, BookLiveDto } from './dto/booking.dto';
import { LiveOffersService } from './live-offers.service';

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const fcfa = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;

// A creator's sessions that hold their time.
const BUSY: LiveSessionStatus[] = [
  LiveSessionStatus.INVITED,
  LiveSessionStatus.ACCEPTED,
  LiveSessionStatus.RUNNING,
];

// Market products a booked live may show: published, active, not hidden.
const VISIBLE_PRODUCT = {
  active: true,
  published: true,
  hiddenAt: null,
} satisfies Prisma.LiveProductWhereInput;

/**
 * Lives booked by the hour: the creators' agenda and price, the list shops
 * choose from, and the booking with its money in escrow. Answering, the live
 * itself and the money afterwards are in LiveOffersService.
 */
@Injectable()
export class LiveBookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly offers: LiveOffersService,
    private readonly wallet: WalletService,
    private readonly notifications: NotificationsService,
  ) {}

  // --- Creator ---------------------------------------------------------------

  async availability(userId: string) {
    const [row, user] = await Promise.all([
      this.prisma.liveAvailability.findUnique({ where: { userId } }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { country: true },
      }),
    ]);
    const rates = await this.offers.rates(user.country);
    return {
      hourlyRate: row?.hourlyRate ?? null,
      windows: (row?.windows as unknown as BookingWindow[]) ?? [],
      active: row?.active ?? false,
      zone: countryZone(user.country),
      limits: {
        min: rates.bookingMinRate,
        max: rates.bookingMaxRate,
        commission: rates.bookingCommission,
      },
    };
  }

  async setAvailability(userId: string, dto: AvailabilityDto) {
    if (!validWindows(dto.windows)) {
      throw new BadRequestException('Créneaux invalides');
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { country: true },
    });
    const rates = await this.offers.rates(user.country);
    if (
      dto.hourlyRate < rates.bookingMinRate ||
      dto.hourlyRate > rates.bookingMaxRate
    ) {
      throw new BadRequestException(
        `Le prix de l’heure va de ${fcfa(rates.bookingMinRate)} à ${fcfa(rates.bookingMaxRate)}`,
      );
    }
    const active = dto.active ?? true;
    if (active) {
      const ctx = await this.offers.eligibility(userId);
      if (!ctx.eligible) {
        throw new ForbiddenException(ctx.reason ?? 'Live indisponible');
      }
    }
    const windows = dto.windows as unknown as Prisma.InputJsonValue;
    await this.prisma.liveAvailability.upsert({
      where: { userId },
      create: { userId, hourlyRate: dto.hourlyRate, windows, active },
      update: { hourlyRate: dto.hourlyRate, windows, active },
    });
    return this.availability(userId);
  }

  // --- Shop ------------------------------------------------------------------

  /** Creators a shop can book: open agenda, eligible, in the shop's country. */
  async creators(sellerId: string) {
    const shop = await this.shopOf(sellerId);
    const now = new Date();
    const rows = await this.prisma.liveAvailability.findMany({
      where: {
        active: true,
        userId: { not: sellerId },
        user: {
          country: shop.country,
          profiles: { some: { type: ProfileType.CREATOR } },
          skills: { taskTypes: { has: CreatorTaskType.LIVE_SELLING } },
          accounts: {
            some: {
              network: SocialNetwork.TIKTOK,
              status: AccountStatus.ELIGIBLE,
              followers: { gte: MIN_LIVE_FOLLOWERS },
            },
          },
          OR: [
            { liveStanding: { is: null } },
            {
              liveStanding: {
                bannedAt: null,
                OR: [{ blockedUntil: null }, { blockedUntil: { lte: now } }],
              },
            },
          ],
        },
      },
      select: {
        hourlyRate: true,
        windows: true,
        user: {
          select: {
            id: true,
            firstName: true,
            country: true,
            skills: { select: { specialties: true } },
            accounts: {
              where: {
                network: SocialNetwork.TIKTOK,
                status: AccountStatus.ELIGIBLE,
              },
              select: { handleKey: true, followers: true },
              orderBy: { followers: 'desc' },
              take: 1,
            },
            _count: {
              select: {
                liveSessions: {
                  where: { status: LiveSessionStatus.ENDED, earned: { gt: 0 } },
                },
              },
            },
          },
        },
      },
      take: 200,
    });
    return rows
      .map((r) => ({
        id: r.user.id,
        firstName: r.user.firstName,
        country: r.user.country,
        zone: countryZone(r.user.country),
        tiktokUsername: r.user.accounts[0]?.handleKey ?? '',
        followers: r.user.accounts[0]?.followers ?? 0,
        specialties: r.user.skills?.specialties ?? [],
        livesDone: r.user._count.liveSessions,
        hourlyRate: r.hourlyRate,
        windows: r.windows as unknown as BookingWindow[],
      }))
      .filter((c) => c.windows.length > 0)
      .sort((a, b) => b.followers - a.followers);
  }

  /** Books a creator's live: the price goes in escrow, the creator answers. */
  async book(sellerId: string, dto: BookLiveDto) {
    const shop = await this.shopOf(sellerId);
    if (dto.creatorId === sellerId) {
      throw new ForbiddenException('Tu ne peux pas te réserver toi-même');
    }
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(startsAt.getTime() + dto.hours * HOUR_MS);
    const now = Date.now();
    if (startsAt.getTime() < now + BOOKING_LEAD_MS) {
      throw new BadRequestException('Réserve au moins 24 heures avant le live');
    }
    if (startsAt.getTime() > now + BOOKING_MAX_AHEAD_DAYS * DAY_MS) {
      throw new BadRequestException(
        `Réserve au plus ${BOOKING_MAX_AHEAD_DAYS} jours à l’avance`,
      );
    }
    const productIds = [...new Set(dto.productIds ?? [])];
    if (productIds.length) {
      const visible = await this.prisma.liveProduct.count({
        where: { id: { in: productIds }, sellerId, ...VISIBLE_PRODUCT },
      });
      if (visible !== productIds.length) {
        throw new BadRequestException(
          'Choisis des produits publiés sur le Marché',
        );
      }
    }
    const ctx = await this.offers.eligibility(dto.creatorId);
    const agenda = await this.prisma.liveAvailability.findUnique({
      where: { userId: dto.creatorId },
    });
    if (!ctx.eligible || !ctx.tiktok || !agenda?.active) {
      throw new ConflictException('Ce créateur ne prend pas de réservation');
    }
    if (ctx.country !== shop.country) {
      throw new ForbiddenException('Ce créateur n’est pas dans ton pays');
    }
    const windows = agenda.windows as unknown as BookingWindow[];
    if (!fitsWindows(windows, startsAt, dto.hours, countryZone(ctx.country))) {
      throw new BadRequestException(
        'Ce créateur n’est pas disponible à cette heure',
      );
    }
    const rates = await this.offers.rates(ctx.country);
    const price = agenda.hourlyRate * dto.hours;
    const live = await this.prisma.$transaction(async (tx) => {
      // One booking at a time per creator, so two shops never get the same hour.
      await this.wallet.lock(tx, `live-agenda:${dto.creatorId}`);
      await this.wallet.lock(tx, sellerId);
      const clash = await tx.liveSession.count({
        where: {
          creatorId: dto.creatorId,
          status: { in: BUSY },
          OR: [
            {
              live: {
                mode: LiveMode.BOOKING,
                startsAt: { lt: endsAt },
                endsAt: { gt: startsAt },
              },
            },
            {
              live: { mode: LiveMode.CREATORS },
              scheduledAt: {
                gt: new Date(startsAt.getTime() - HOUR_MS),
                lt: endsAt,
              },
            },
          ],
        },
      });
      if (clash) {
        throw new ConflictException('Ce créateur a déjà un live à cette heure');
      }
      const balance = await this.wallet.spendable(tx, sellerId);
      if (balance < price) {
        throw new BadRequestException(
          `Solde insuffisant : recharge ${fcfa(price - balance)}`,
        );
      }
      const created = await tx.liveSale.create({
        data: {
          sellerId,
          title: dto.title.trim(),
          mode: LiveMode.BOOKING,
          whatsapp: shop.whatsapp,
          startsAt,
          endsAt,
          slots: 1,
          countries: [ctx.country],
          productIds,
          budget: price,
          fundedAt: new Date(),
          hourlyRate: agenda.hourlyRate,
          commissionPct: rates.bookingCommission,
          respondBy: new Date(
            Math.min(now + BOOKING_ANSWER_MS, startsAt.getTime()),
          ),
          status: LiveSaleStatus.ACTIVE,
          sessions: {
            create: {
              creatorId: dto.creatorId,
              tiktokUsername: ctx.tiktok!.username,
              followers: ctx.tiktok!.followers,
              status: LiveSessionStatus.INVITED,
              scheduledAt: startsAt,
              invitedAt: new Date(),
            },
          },
        },
        select: { id: true, budget: true, respondBy: true, startsAt: true },
      });
      await tx.transaction.create({
        data: {
          userId: sellerId,
          type: TransactionType.ESCROW,
          amount: -price,
          currency: 'XOF',
          liveId: created.id,
          note: `Séquestre live réservé « ${dto.title.trim()} »`,
        },
      });
      return created;
    });
    const earning = bookingSplit(price, rates.bookingCommission).earned;
    await this.notifications.notify(dto.creatorId, {
      type: NotificationType.LIVE_UPDATED,
      title: `${shop.name} veut réserver ton live`,
      body: `${dto.hours} h · ${fcfa(earning)} pour toi. Réponds sous 12 heures.`,
      link: '/lives',
    });
    return {
      id: live.id,
      price: live.budget,
      respondBy: live.respondBy,
      startsAt: live.startsAt,
    };
  }

  async cancel(sellerId: string, liveId: string) {
    const live = await this.prisma.liveSale.findFirst({
      where: { id: liveId, sellerId, mode: LiveMode.BOOKING },
      select: { id: true },
    });
    if (!live) throw new NotFoundException('Réservation introuvable');
    return this.offers.cancelBooking(sellerId, liveId);
  }

  private async shopOf(sellerId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId: sellerId },
      select: { name: true, country: true, whatsapp: true, suspendedAt: true },
    });
    if (!shop) throw new BadRequestException('Crée d’abord ta boutique');
    if (shop.suspendedAt) {
      throw new ConflictException('Ta boutique est suspendue');
    }
    return shop;
  }
}
