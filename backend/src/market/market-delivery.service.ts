import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeliveryStatus,
  NotificationType,
  Prisma,
  TransactionType,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { parsePhone } from '../auth/phone';
import { assertCountry, countryScope } from '../auth/staff';
import type { StaffActor } from '../auth/staff';
import { ModulesService } from '../modules/modules.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { OrderDeliveryDto } from './dto/market.dto';
import {
  DELIVERY_CREDIT_HOLD_MS,
  formatFcfa,
  inZedekaArea,
} from './market-rules';
import { ZedekaClient } from './zedeka.client';
import type { ZedekaDelivery, ZedekaStatus } from './zedeka.client';

const STATUS: Record<ZedekaStatus, DeliveryStatus> = {
  pending: DeliveryStatus.PENDING,
  accepted: DeliveryStatus.ACCEPTED,
  picked_up: DeliveryStatus.PICKED_UP,
  delivered: DeliveryStatus.DELIVERED,
  cancelled: DeliveryStatus.CANCELLED,
  released: DeliveryStatus.RELEASED,
};

// A delivery that still counts: no second one can be sent meanwhile.
const ACTIVE: DeliveryStatus[] = [
  DeliveryStatus.PENDING,
  DeliveryStatus.ACCEPTED,
  DeliveryStatus.PICKED_UP,
  DeliveryStatus.DELIVERED,
];
const OPEN: DeliveryStatus[] = [
  DeliveryStatus.PENDING,
  DeliveryStatus.ACCEPTED,
  DeliveryStatus.PICKED_UP,
];

// Missed webhooks: open deliveries are re-read from Zedeka this often.
const SYNC_EVERY_MS = 5 * 60 * 1000;

type ShopForDelivery = {
  country: string;
  zedeka: boolean;
  pickupAddress: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
};

/** What the shop and the buyer see of a delivery. */
export function deliveryView(d: {
  id: string;
  status: DeliveryStatus;
  zedekaCode: string | null;
  fee: number;
  codAmount: number;
  cashToCollect: number;
  courierName: string | null;
  reason: string | null;
  acceptBy: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: d.id,
    status: d.status,
    code: d.zedekaCode,
    fee: d.fee,
    codAmount: d.codAmount,
    cashToCollect: d.cashToCollect,
    courier: d.courierName,
    reason: d.reason,
    acceptBy: d.acceptBy,
    pickedUpAt: d.pickedUpAt,
    deliveredAt: d.deliveredAt,
    cancelledAt: d.cancelledAt,
    createdAt: d.createdAt,
  };
}

/**
 * Marché orders delivered by Zedeka (module ZEDEKA). The buyer leaves a
 * drop-off point with the order, the shop confirms and sends it to Zedeka,
 * a Zedeka courier collects the items' price and the delivery in cash. When
 * delivered, the items' price goes to the shop's wallet; Zedeka pays the
 * cash to Viewzo, which the team marks in the back-office.
 */
@Injectable()
export class MarketDeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketDeliveryService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly zedeka: ZedekaClient,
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
      this.syncOpen().catch((err: Error) =>
        this.logger.warn(`Livraisons Zedeka : ${err.message}`),
      );
    }, SYNC_EVERY_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Module on and Zedeka's key set. */
  async enabled() {
    return this.zedeka.configured && (await this.modules.isEnabled('ZEDEKA'));
  }

  /** Whether buyers of this shop can ask for a Zedeka delivery. */
  offeredBy(shop: ShopForDelivery, enabled: boolean) {
    return (
      enabled &&
      shop.zedeka &&
      shop.country === 'TG' &&
      Boolean(shop.pickupAddress) &&
      inZedekaArea(shop.pickupLatitude, shop.pickupLongitude)
    );
  }

  /** Checks the shop's own settings before they are saved. */
  assertPickup(shop: ShopForDelivery) {
    if (!shop.zedeka) return;
    if (shop.country !== 'TG') {
      throw new BadRequestException(
        'La livraison Zedeka n’existe qu’à Lomé pour l’instant',
      );
    }
    if (
      !shop.pickupAddress ||
      !inZedekaArea(shop.pickupLatitude, shop.pickupLongitude)
    ) {
      throw new BadRequestException(
        'Indique ton point de retrait à Lomé : adresse, repère et position',
      );
    }
  }

  /** The buyer's drop-off point for a new order, cleaned. */
  async buyerDelivery(shop: ShopForDelivery, dto?: OrderDeliveryDto) {
    if (!dto) return null;
    if (!this.offeredBy(shop, await this.enabled())) {
      throw new BadRequestException(
        'Cette boutique ne livre pas avec Zedeka : commande sur WhatsApp',
      );
    }
    if (!inZedekaArea(dto.latitude, dto.longitude)) {
      throw new BadRequestException(
        'Zedeka livre seulement à Lomé : vérifie ta position',
      );
    }
    let phone: string;
    try {
      phone = parsePhone(dto.phone, 'TG').e164;
    } catch {
      throw new BadRequestException('Numéro de téléphone invalide');
    }
    return {
      buyerName: dto.name.trim(),
      buyerPhone: phone,
      deliveryAddress: dto.address.trim(),
      deliveryLatitude: dto.latitude,
      deliveryLongitude: dto.longitude,
    };
  }

  // --- The shop --------------------------------------------------------------

  private async ownInquiry(ownerId: string, inquiryId: string) {
    const inquiry = await this.prisma.marketInquiry.findUnique({
      where: { id: inquiryId },
      include: {
        shop: true,
        deliveries: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!inquiry || inquiry.shop.ownerId !== ownerId) {
      throw new NotFoundException('Commande introuvable');
    }
    return inquiry;
  }

  /** "Confirmer et envoyer à Zedeka", also after a cancellation or release. */
  async send(ownerId: string, inquiryId: string) {
    const inquiry = await this.ownInquiry(ownerId, inquiryId);
    const shop = inquiry.shop;
    if (shop.suspendedAt) {
      throw new ForbiddenException('Ta boutique est suspendue');
    }
    if (
      inquiry.deliveryLatitude == null ||
      inquiry.deliveryLongitude == null ||
      !inquiry.buyerPhone ||
      !inquiry.deliveryAddress
    ) {
      throw new BadRequestException(
        'L’acheteur n’a pas demandé de livraison Zedeka',
      );
    }
    if (!this.offeredBy(shop, await this.enabled())) {
      throw new BadRequestException(
        'Active la livraison Zedeka et ton point de retrait dans ta boutique',
      );
    }
    if (inquiry.deliveries.some((d) => ACTIVE.includes(d.status))) {
      throw new ConflictException('Cette commande est déjà chez Zedeka');
    }
    const codAmount = inquiry.unitPrice * inquiry.quantity;
    const ref = `${inquiry.code}-${inquiry.deliveries.length + 1}`;
    let row;
    try {
      row = await this.prisma.marketDelivery.create({
        data: { inquiryId, ref, codAmount },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('Envoi déjà en cours : patiente');
      }
      throw e;
    }
    let sent: ZedekaDelivery;
    try {
      sent = await this.zedeka.create({
        ref,
        pickup: {
          address: shop.pickupAddress!,
          latitude: shop.pickupLatitude!,
          longitude: shop.pickupLongitude!,
          name: shop.name.slice(0, 80),
          phone: shop.whatsapp,
        },
        dropoff: {
          address: inquiry.deliveryAddress,
          latitude: inquiry.deliveryLatitude,
          longitude: inquiry.deliveryLongitude,
          name: (inquiry.buyerName ?? 'Client').slice(0, 80),
          phone: inquiry.buyerPhone,
        },
        codAmount,
        payer: 'CUSTOMER',
        paymentMethod: 'CASH',
        note: `Viewzo ${inquiry.code} · ${inquiry.quantity} × ${inquiry.name}${
          inquiry.variant ? ` (${inquiry.variant})` : ''
        }`.slice(0, 500),
      });
    } catch (err) {
      // Nothing was created at Zedeka: the reference can be used again.
      await this.prisma.marketDelivery.delete({ where: { id: row.id } });
      throw err;
    }
    const saved = await this.apply(row.id, sent);
    return deliveryView(saved);
  }

  /** Cancelled by the shop while the parcel is not picked up. */
  async cancel(ownerId: string, inquiryId: string) {
    const inquiry = await this.ownInquiry(ownerId, inquiryId);
    const current = inquiry.deliveries.find((d) => OPEN.includes(d.status));
    if (!current) throw new ConflictException('Aucune livraison à annuler');
    if (current.status === DeliveryStatus.PICKED_UP) {
      throw new ConflictException(
        'Le colis est déjà récupéré : appelle le support Zedeka',
      );
    }
    const view = await this.zedeka.cancel(
      current.ref,
      'Annulée par la boutique',
    );
    return deliveryView(await this.apply(current.id, view));
  }

  // --- Zedeka's messages -----------------------------------------------------

  /**
   * Webhook: the signature is checked, then the delivery is always re-read
   * from Zedeka, so a forged or replayed body changes nothing.
   */
  async webhook(
    body: unknown,
    raw: Buffer | undefined,
    timestamp?: string,
    signature?: string,
  ) {
    if (!this.zedeka.verify(raw, timestamp, signature)) {
      throw new ForbiddenException('Signature invalide');
    }
    const ref = (body as { delivery?: { ref?: unknown } })?.delivery?.ref;
    if (typeof ref !== 'string' || ref.length > 64) return;
    const row = await this.prisma.marketDelivery.findUnique({
      where: { ref },
      select: { id: true },
    });
    if (!row) return;
    await this.refresh(row.id, ref);
  }

  private async refresh(id: string, ref: string) {
    const view = await this.zedeka.get(ref);
    await this.apply(id, view);
  }

  /** Re-reads the open deliveries (webhooks can be missed). */
  async syncOpen() {
    if (!(await this.enabled())) return;
    const open = await this.prisma.marketDelivery.findMany({
      where: {
        status: { in: OPEN },
        createdAt: { gte: new Date(Date.now() - 48 * 3600 * 1000) },
      },
      select: { id: true, ref: true },
      take: 100,
    });
    for (const d of open) {
      await this.refresh(d.id, d.ref).catch((err: Error) =>
        this.logger.warn(`Livraison ${d.ref} : ${err.message}`),
      );
    }
  }

  /** Saves what Zedeka says; credits the shop once when delivered. */
  async apply(id: string, view: ZedekaDelivery) {
    const status = STATUS[view.status] ?? DeliveryStatus.PENDING;
    const before = await this.prisma.marketDelivery.findUniqueOrThrow({
      where: { id },
      include: {
        inquiry: {
          select: { code: true, shop: { select: { ownerId: true } } },
        },
      },
    });
    // A late message never brings a finished delivery back.
    const finished =
      before.status === DeliveryStatus.DELIVERED ||
      before.status === DeliveryStatus.CANCELLED ||
      before.status === DeliveryStatus.RELEASED;
    const date = (v: string | null) => (v ? new Date(v) : null);
    const saved = await this.prisma.marketDelivery.update({
      where: { id },
      data: {
        ...(finished ? {} : { status }),
        zedekaCode: view.code ?? before.zedekaCode,
        fee: Number.isInteger(view.fee) ? view.fee : before.fee,
        cashToCollect: Number.isInteger(view.cashToCollect)
          ? view.cashToCollect
          : before.cashToCollect,
        courierName:
          view.courier?.firstName?.slice(0, 40) ?? before.courierName,
        reason: view.reason?.slice(0, 300) ?? before.reason,
        acceptBy: date(view.acceptBy) ?? before.acceptBy,
        pickedUpAt: date(view.pickedUpAt) ?? before.pickedUpAt,
        deliveredAt: date(view.deliveredAt) ?? before.deliveredAt,
        cancelledAt: date(view.cancelledAt) ?? before.cancelledAt,
      },
    });
    if (finished || status === before.status) return saved;
    const ownerId = before.inquiry.shop.ownerId;
    const code = before.inquiry.code;
    if (status === DeliveryStatus.DELIVERED) {
      await this.credit(id, ownerId, code, before.codAmount);
    } else if (status === DeliveryStatus.RELEASED) {
      await this.notifications.notify(ownerId, {
        type: NotificationType.MARKET_DELIVERY,
        title: `Commande ${code} : aucun livreur Zedeka libre`,
        body: 'Renvoie-la à Zedeka ou livre-la toi-même.',
        link: '/boutique',
      });
    } else if (status === DeliveryStatus.CANCELLED) {
      await this.notifications.notify(ownerId, {
        type: NotificationType.MARKET_DELIVERY,
        title: `Livraison ${code} annulée`,
        body: saved.reason ?? 'La livraison Zedeka a été annulée.',
        link: '/boutique',
      });
    } else if (status === DeliveryStatus.ACCEPTED) {
      await this.notifications.notify(ownerId, {
        type: NotificationType.MARKET_DELIVERY,
        title: `Commande ${code} : livreur en route`,
        body: `${saved.courierName ?? 'Un livreur Zedeka'} vient récupérer le colis.`,
        link: '/boutique',
      });
    }
    return saved;
  }

  private async credit(
    id: string,
    ownerId: string,
    code: string,
    amount: number,
  ) {
    const now = new Date();
    const credited = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.marketDelivery.updateMany({
        where: { id, creditedAt: null },
        data: { creditedAt: now },
      });
      if (!count || amount <= 0) return false;
      await tx.transaction.create({
        data: {
          userId: ownerId,
          type: TransactionType.EARNING,
          amount,
          availableAt: new Date(now.getTime() + DELIVERY_CREDIT_HOLD_MS),
          note: `Vente ${code} livrée par Zedeka`,
        },
      });
      return true;
    });
    if (credited) {
      await this.notifications.notify(ownerId, {
        type: NotificationType.MARKET_DELIVERY,
        title: `Commande ${code} livrée`,
        body: `${formatFcfa(amount)} sur ton solde, retirables dans 3 jours.`,
        link: '/portefeuille',
      });
    }
  }

  // --- The buyer -------------------------------------------------------------

  /** Tracking page: the order code and the phone number given with it. */
  async track(code: string, phone: string) {
    const inquiry = await this.prisma.marketInquiry.findUnique({
      where: { code: code.trim().toUpperCase() },
      include: {
        shop: { select: { name: true, slug: true, whatsapp: true } },
        deliveries: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    let e164: string | null = null;
    try {
      e164 = parsePhone(phone, 'TG').e164;
    } catch {
      e164 = null;
    }
    if (!inquiry || !inquiry.buyerPhone || inquiry.buyerPhone !== e164) {
      throw new NotFoundException('Commande introuvable avec ce numéro');
    }
    const d = inquiry.deliveries[0];
    return {
      code: inquiry.code,
      name: inquiry.name,
      variant: inquiry.variant,
      quantity: inquiry.quantity,
      total: inquiry.unitPrice * inquiry.quantity,
      address: inquiry.deliveryAddress,
      shop: inquiry.shop,
      createdAt: inquiry.createdAt,
      delivery: d ? deliveryView(d) : null,
    };
  }

  // --- The team --------------------------------------------------------------

  async staffList(actor: StaffActor, filter: 'open' | 'due' | 'all') {
    const scope = countryScope(actor);
    const where: Prisma.MarketDeliveryWhereInput = {
      ...(scope ? { inquiry: { shop: { country: { in: scope } } } } : {}),
      ...(filter === 'open'
        ? { status: { in: [...OPEN, DeliveryStatus.RELEASED] } }
        : filter === 'due'
          ? { status: DeliveryStatus.DELIVERED, remittedAt: null }
          : {}),
    };
    const [rows, due] = await Promise.all([
      this.prisma.marketDelivery.findMany({
        where,
        include: {
          inquiry: {
            select: {
              code: true,
              name: true,
              quantity: true,
              shop: { select: { name: true, slug: true, country: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      this.prisma.marketDelivery.aggregate({
        where: {
          ...(scope ? { inquiry: { shop: { country: { in: scope } } } } : {}),
          status: DeliveryStatus.DELIVERED,
          remittedAt: null,
        },
        _sum: { cashToCollect: true },
        _count: true,
      }),
    ]);
    return {
      due: { count: due._count, amount: due._sum.cashToCollect ?? 0 },
      deliveries: rows.map((r) => ({
        ...deliveryView(r),
        ref: r.ref,
        remittedAt: r.remittedAt,
        remittedBy: r.remittedBy,
        order: {
          code: r.inquiry.code,
          name: r.inquiry.name,
          quantity: r.inquiry.quantity,
        },
        shop: r.inquiry.shop,
      })),
    };
  }

  /** Zedeka paid Viewzo the cash of a delivery (or a mistake is undone). */
  async markRemitted(actor: StaffActor, id: string, paid: boolean) {
    const row = await this.prisma.marketDelivery.findUnique({
      where: { id },
      include: { inquiry: { select: { shop: { select: { country: true } } } } },
    });
    if (!row || row.status !== DeliveryStatus.DELIVERED) {
      throw new NotFoundException('Livraison livrée introuvable');
    }
    assertCountry(actor, row.inquiry.shop.country);
    return this.prisma.$transaction(async (tx) => {
      const after = await tx.marketDelivery.update({
        where: { id },
        data: paid
          ? { remittedAt: new Date(), remittedBy: actor.userId }
          : { remittedAt: null, remittedBy: null },
      });
      await this.audit.record(tx, {
        actor,
        action: paid
          ? 'market.delivery.remitted'
          : 'market.delivery.unremitted',
        entity: 'MarketDelivery',
        entityId: id,
        before: { remittedAt: row.remittedAt },
        after: { remittedAt: after.remittedAt },
      });
      return { id, remittedAt: after.remittedAt };
    });
  }
}
