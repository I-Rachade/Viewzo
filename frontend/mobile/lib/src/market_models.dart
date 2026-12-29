// Viewzo Marché (module MARKETPLACE): shops, their products and the
// "Commander" code that the buyer sends to the shop on WhatsApp.

const conditionLabels = {
  'NEW': 'Neuf',
  'LIKE_NEW': 'Comme neuf',
  'GOOD': 'Bon état',
  'FAIR': 'État correct',
};

DateTime? _date(Object? value) =>
    value == null ? null : DateTime.parse(value as String).toLocal();

class MarketCategory {
  MarketCategory({
    required this.id,
    required this.name,
    this.emoji,
    this.count = 0,
  });

  factory MarketCategory.fromJson(Map<String, dynamic> json) => MarketCategory(
    id: json['id'] as String,
    name: json['name'] as String,
    emoji: json['emoji'] as String?,
    count: json['count'] as int? ?? 0,
  );

  final String id;
  final String name;
  final String? emoji;
  final int count;

  String get label => emoji == null ? name : '$emoji $name';
}

class ProductVariant {
  ProductVariant({required this.name, required this.values});

  factory ProductVariant.fromJson(Map<String, dynamic> json) => ProductVariant(
    name: json['name'] as String,
    values: [for (final v in json['values'] as List<dynamic>) v as String],
  );

  final String name;
  final List<String> values;

  Map<String, dynamic> toJson() => {'name': name, 'values': values};
}

List<ProductVariant> _variants(Object? value) => [
  for (final v in (value as List<dynamic>? ?? const []))
    ProductVariant.fromJson(v as Map<String, dynamic>),
];

/// The shop as shown beside a product.
class ShopRef {
  ShopRef({
    required this.slug,
    required this.name,
    required this.country,
    required this.verified,
    this.city,
    this.logoUrl,
  });

  factory ShopRef.fromJson(Map<String, dynamic> json) => ShopRef(
    slug: json['slug'] as String,
    name: json['name'] as String,
    country: json['country'] as String,
    city: json['city'] as String?,
    logoUrl: json['logoUrl'] as String?,
    verified: json['verified'] as bool? ?? false,
  );

  final String slug;
  final String name;
  final String country;
  final String? city;
  final String? logoUrl;
  final bool verified;
}

class MarketProduct {
  MarketProduct({
    required this.id,
    required this.name,
    required this.price,
    required this.images,
    required this.variants,
    required this.shop,
    this.stock,
    this.condition,
    this.categoryId,
    this.description,
    this.category,
    this.liveBadge,
    this.more = const [],
    this.zedeka = false,
    this.deliveryInfo,
    this.deliveryDelay,
    this.exchangePolicy,
  });

  factory MarketProduct.fromJson(Map<String, dynamic> json) => MarketProduct(
    id: json['id'] as String,
    name: json['name'] as String,
    price: json['price'] as int,
    stock: json['stock'] as int?,
    condition: json['condition'] as String?,
    categoryId: json['categoryId'] as String?,
    images: [for (final i in json['images'] as List<dynamic>) i as String],
    variants: _variants(json['variants']),
    shop: ShopRef.fromJson(json['shop'] as Map<String, dynamic>),
    description: json['description'] as String?,
    category: json['category'] == null
        ? null
        : MarketCategory.fromJson(json['category'] as Map<String, dynamic>),
    liveBadge: _badge(json['live']),
    zedeka: json['zedeka'] as bool? ?? false,
    deliveryInfo: _term(json, 'deliveryInfo'),
    deliveryDelay: _term(json, 'deliveryDelay'),
    exchangePolicy: _term(json, 'exchangePolicy'),
    more: [
      for (final m in (json['more'] as List<dynamic>? ?? const []))
        MarketProduct.fromJson(m as Map<String, dynamic>),
    ],
  );

  final String id;
  final String name;
  final int price;
  final int? stock;
  final String? condition;
  final String? categoryId;
  final List<String> images;
  final List<ProductVariant> variants;
  final ShopRef shop;
  final String? description;
  final MarketCategory? category;
  final LiveBadge? liveBadge;
  final List<MarketProduct> more;

  /// The shop delivers in Lomé with Zedeka (ordered on the website).
  final bool zedeka;

  /// What the shop says about its deliveries and exchanges.
  final String? deliveryInfo;
  final String? deliveryDelay;
  final String? exchangePolicy;

  static String? _term(Map<String, dynamic> json, String key) =>
      (json['terms'] as Map<String, dynamic>?)?[key] as String?;

  bool get soldOut => stock != null && stock! <= 0;
}

class MarketPage {
  MarketPage({required this.total, required this.pages, required this.items});

  factory MarketPage.fromJson(Map<String, dynamic> json) => MarketPage(
    total: json['total'] as int,
    pages: json['pages'] as int,
    items: [
      for (final p in json['items'] as List<dynamic>)
        MarketProduct.fromJson(p as Map<String, dynamic>),
    ],
  );

  final int total;
  final int pages;
  final List<MarketProduct> items;
}

class MarketShop {
  MarketShop({
    required this.slug,
    required this.name,
    required this.country,
    required this.verified,
    required this.products,
    this.tagline,
    this.city,
    this.logoUrl,
    this.coverUrl,
    this.description,
    this.address,
    this.tiktok,
    this.whatsappUrl,
    this.liveBadge,
  });

  factory MarketShop.fromJson(Map<String, dynamic> json) => MarketShop(
    slug: json['slug'] as String,
    name: json['name'] as String,
    tagline: json['tagline'] as String?,
    country: json['country'] as String,
    city: json['city'] as String?,
    logoUrl: json['logoUrl'] as String?,
    coverUrl: json['coverUrl'] as String?,
    verified: json['verified'] as bool? ?? false,
    description: json['description'] as String?,
    address: json['address'] as String?,
    tiktok: json['tiktok'] as String?,
    whatsappUrl: json['whatsappUrl'] as String?,
    liveBadge: _badge(json['live']),
    products: [
      for (final p in (json['products'] as List<dynamic>? ?? const []))
        MarketProduct.fromJson(p as Map<String, dynamic>),
    ],
  );

  final String slug;
  final String name;
  final String? tagline;
  final String country;
  final String? city;
  final String? logoUrl;
  final String? coverUrl;
  final bool verified;
  final String? description;
  final String? address;
  final String? tiktok;
  final String? whatsappUrl;
  final LiveBadge? liveBadge;
  final List<MarketProduct> products;
}

/// What "Commander" returns: the code and the WhatsApp link to the shop.
class MarketOrder {
  MarketOrder({
    required this.code,
    required this.message,
    required this.total,
    required this.whatsappUrl,
  });

  factory MarketOrder.fromJson(Map<String, dynamic> json) => MarketOrder(
    code: json['code'] as String,
    message: json['message'] as String,
    total: json['total'] as int,
    whatsappUrl: json['whatsappUrl'] as String,
  );

  final String code;
  final String message;
  final int total;
  final String whatsappUrl;
}

// --- The seller's side ------------------------------------------------------

class OwnShop {
  OwnShop({
    required this.slug,
    required this.name,
    required this.country,
    required this.whatsapp,
    this.tagline,
    this.description,
    this.city,
    this.address,
    this.tiktok,
    this.logoId,
    this.logoUrl,
    this.suspendReason,
    this.suspended = false,
    this.zedeka = false,
    this.json = const {},
  });

  factory OwnShop.fromJson(Map<String, dynamic> json) => OwnShop(
    json: json,
    zedeka: json['zedeka'] as bool? ?? false,
    slug: json['slug'] as String,
    name: json['name'] as String,
    tagline: json['tagline'] as String?,
    description: json['description'] as String?,
    country: json['country'] as String,
    city: json['city'] as String?,
    address: json['address'] as String?,
    whatsapp: json['whatsapp'] as String,
    tiktok: json['tiktok'] as String?,
    logoId: json['logoId'] as String?,
    logoUrl: json['logoUrl'] as String?,
    suspended: json['suspendedAt'] != null,
    suspendReason: json['suspendReason'] as String?,
  );

  final String slug;
  final String name;
  final String? tagline;
  final String? description;
  final String country;
  final String? city;
  final String? address;
  final String whatsapp;
  final String? tiktok;
  final String? logoId;
  final String? logoUrl;
  final bool suspended;
  final String? suspendReason;

  /// Zedeka fetches the orders at the shop.
  final bool zedeka;

  /// As the API sent it: what this app does not change is sent back as is.
  final Map<String, dynamic> json;
}

class ShopStats {
  ShopStats({
    required this.products,
    required this.published,
    required this.orders30d,
    required this.views,
  });

  factory ShopStats.fromJson(Map<String, dynamic> json) => ShopStats(
    products: json['products'] as int,
    published: json['published'] as int,
    orders30d: json['orders30d'] as int,
    views: json['views'] as int,
  );

  final int products;
  final int published;
  final int orders30d;
  final int views;
}

class ShopImage {
  ShopImage({required this.id, required this.url});

  factory ShopImage.fromJson(Map<String, dynamic> json) =>
      ShopImage(id: json['id'] as String, url: json['url'] as String);

  final String id;
  final String url;
}

class SellerProduct {
  SellerProduct({
    required this.id,
    required this.name,
    required this.price,
    required this.images,
    required this.variants,
    required this.published,
    required this.active,
    this.stock,
    this.description,
    this.categoryId,
    this.condition,
    this.hiddenReason,
    this.hidden = false,
    this.views = 0,
    this.orders = 0,
  });

  factory SellerProduct.fromJson(Map<String, dynamic> json) => SellerProduct(
    id: json['id'] as String,
    name: json['name'] as String,
    price: json['price'] as int,
    stock: json['stock'] as int?,
    description: json['description'] as String?,
    categoryId: json['categoryId'] as String?,
    condition: json['condition'] as String?,
    images: [
      for (final i in json['images'] as List<dynamic>)
        ShopImage.fromJson(i as Map<String, dynamic>),
    ],
    variants: _variants(json['variants']),
    published: json['published'] as bool? ?? false,
    active: json['active'] as bool? ?? true,
    hidden: json['hiddenAt'] != null,
    hiddenReason: json['hiddenReason'] as String?,
    views: json['views'] as int? ?? 0,
    orders: json['orders'] as int? ?? 0,
  );

  final String id;
  final String name;
  final int price;
  final int? stock;
  final String? description;
  final String? categoryId;
  final String? condition;
  final List<ShopImage> images;
  final List<ProductVariant> variants;
  final bool published;
  final bool active;
  final bool hidden;
  final String? hiddenReason;
  final int views;
  final int orders;
}

/// Where an order stands for the shop.
enum OrderState {
  toConfirm('TO_CONFIRM', 'À confirmer', 'À confirmer'),
  delivering('DELIVERING', 'En livraison', 'En livraison'),
  whatsapp('WHATSAPP', 'À convenir', 'Sur WhatsApp'),
  delivered('DELIVERED', 'Livrée', 'Livrées'),
  cancelled('CANCELLED', 'Annulée', 'Annulées');

  const OrderState(this.code, this.label, this.filter);
  final String code;
  final String label;
  final String filter;

  static OrderState fromCode(String? code) =>
      values.firstWhere((s) => s.code == code, orElse: () => whatsapp);
}

/// What the team asked a shop about a report.
class ShopQuestion {
  ShopQuestion.fromJson(Map<String, dynamic> json)
    : id = json['id'] as String,
      question = json['question'] as String,
      askedAt = _date(json['askedAt'])!,
      answer = json['answer'] as String?,
      product = (json['product'] as Map<String, dynamic>?)?['name'] as String?;

  final String id;
  final String question;
  final DateTime askedAt;
  final String? answer;
  final String? product;
}

class ShopOrder {
  ShopOrder({
    required this.id,
    this.state = OrderState.whatsapp,
    this.closedHere = false,
    this.imageUrl,
    required this.code,
    required this.name,
    required this.quantity,
    required this.unitPrice,
    required this.createdAt,
    this.variant,
    this.buyerName,
    this.buyerPhone,
    this.deliveryAddress,
    this.delivery,
  });

  factory ShopOrder.fromJson(Map<String, dynamic> json) => ShopOrder(
    id: json['id'] as String,
    state: OrderState.fromCode(json['state'] as String?),
    closedHere: json['handedOverAt'] != null || json['cancelledAt'] != null,
    imageUrl: json['imageUrl'] as String?,
    code: json['code'] as String,
    name: json['name'] as String,
    variant: json['variant'] as String?,
    quantity: json['quantity'] as int,
    unitPrice: json['unitPrice'] as int,
    createdAt: _date(json['createdAt'])!,
    buyerName: json['buyerName'] as String?,
    buyerPhone: json['buyerPhone'] as String?,
    deliveryAddress: json['deliveryAddress'] as String?,
    delivery: json['delivery'] == null
        ? null
        : ShopDelivery.fromJson(json['delivery'] as Map<String, dynamic>),
  );

  final String id;
  final OrderState state;

  /// The shop itself said delivered or cancelled: it can take that back.
  final bool closedHere;
  final String? imageUrl;
  final String code;
  final String name;
  final String? variant;
  final int quantity;
  final int unitPrice;
  final DateTime createdAt;
  final String? buyerName;
  final String? buyerPhone;
  final String? deliveryAddress;
  final ShopDelivery? delivery;

  /// The buyer asked for a delivery by Zedeka.
  bool get wantsDelivery => deliveryAddress != null;

  int get total => quantity * unitPrice;

  bool get canSend =>
      wantsDelivery &&
      (delivery == null ||
          delivery!.status == 'CANCELLED' ||
          delivery!.status == 'RELEASED');

  bool get canCancel =>
      delivery != null &&
      (delivery!.status == 'PENDING' || delivery!.status == 'ACCEPTED');
}

/// A delivery of an order by Zedeka.
class ShopDelivery {
  ShopDelivery({
    required this.status,
    required this.fee,
    required this.cashToCollect,
    this.courier,
    this.reason,
  });

  factory ShopDelivery.fromJson(Map<String, dynamic> json) => ShopDelivery(
    status: json['status'] as String,
    fee: json['fee'] as int? ?? 0,
    cashToCollect: json['cashToCollect'] as int? ?? 0,
    courier: json['courier'] as String?,
    reason: json['reason'] as String?,
  );

  final String status;
  final int fee;
  final int cashToCollect;
  final String? courier;
  final String? reason;

  String get label => switch (status) {
    'PENDING' => 'En attente d’un livreur Zedeka',
    'ACCEPTED' => 'Livreur en route vers toi',
    'PICKED_UP' => 'Colis récupéré, en livraison',
    'DELIVERED' => 'Livré',
    'CANCELLED' => 'Livraison annulée',
    'RELEASED' => 'Aucun livreur libre',
    _ => status,
  };
}

// --- Lives of the Marché ----------------------------------------------------

/// "En direct" or the next live of a shop, on its pages.
class LiveBadge {
  LiveBadge({
    required this.sessionId,
    required this.live,
    required this.at,
    required this.tiktokUrl,
  });

  factory LiveBadge.fromJson(Map<String, dynamic> json) => LiveBadge(
    sessionId: json['sessionId'] as String,
    live: json['status'] == 'LIVE',
    at: _date(json['at'])!,
    tiktokUrl: json['tiktokUrl'] as String,
  );

  final String sessionId;
  final bool live;
  final DateTime at;
  final String tiktokUrl;
}

LiveBadge? _badge(Object? value) =>
    value == null ? null : LiveBadge.fromJson(value as Map<String, dynamic>);

/// One live of the public programme.
class MarketLive {
  MarketLive({
    required this.id,
    required this.title,
    required this.live,
    required this.at,
    required this.byCreator,
    required this.tiktokUsername,
    required this.tiktokUrl,
    required this.shop,
    required this.productCount,
    required this.products,
    this.viewers,
    this.hostName,
  });

  factory MarketLive.fromJson(Map<String, dynamic> json) {
    final host = json['host'] as Map<String, dynamic>;
    final shop = json['shop'] as Map<String, dynamic>;
    return MarketLive(
      id: json['id'] as String,
      title: json['title'] as String,
      live: json['status'] == 'LIVE',
      at: _date(json['at'])!,
      viewers: json['viewers'] as int?,
      byCreator: host['kind'] == 'CREATOR',
      hostName: host['name'] as String?,
      tiktokUsername: host['tiktokUsername'] as String,
      tiktokUrl: host['tiktokUrl'] as String,
      shop: ShopRef.fromJson(shop),
      productCount: json['productCount'] as int? ?? 0,
      products: [
        for (final p in json['products'] as List<dynamic>)
          MarketProduct.fromJson(p as Map<String, dynamic>),
      ],
    );
  }

  final String id;
  final String title;
  final bool live;
  final DateTime at;
  final int? viewers;
  final bool byCreator;
  final String? hostName;
  final String tiktokUsername;
  final String tiktokUrl;
  final ShopRef shop;
  final int productCount;
  final List<MarketProduct> products;
}

class LiveProgramme {
  LiveProgramme({required this.live, required this.upcoming});

  factory LiveProgramme.fromJson(Map<String, dynamic> json) => LiveProgramme(
    live: [
      for (final l in json['live'] as List<dynamic>)
        MarketLive.fromJson(l as Map<String, dynamic>),
    ],
    upcoming: [
      for (final l in json['upcoming'] as List<dynamic>)
        MarketLive.fromJson(l as Map<String, dynamic>),
    ],
  );

  final List<MarketLive> live;
  final List<MarketLive> upcoming;
}

/// One TikTok live of the seller, with what it brought in.
class SellerLiveSession {
  SellerLiveSession({
    required this.id,
    required this.status,
    required this.tiktokUsername,
    required this.orders,
    required this.ordersTotal,
    required this.leads,
    required this.reminders,
    this.at,
  });

  factory SellerLiveSession.fromJson(Map<String, dynamic> json) =>
      SellerLiveSession(
        id: json['id'] as String,
        status: json['status'] as String,
        at: _date(json['startedAt'] ?? json['scheduledAt']),
        tiktokUsername: json['tiktokUsername'] as String,
        orders: json['orders'] as int? ?? 0,
        ordersTotal: json['ordersTotal'] as int? ?? 0,
        leads: json['leads'] as int? ?? 0,
        reminders: json['reminders'] as int? ?? 0,
      );

  final String id;
  final String status;
  final DateTime? at;
  final String tiktokUsername;
  final int orders;
  final int ordersTotal;
  final int leads;
  final int reminders;
}

class SellerLive {
  SellerLive({
    required this.id,
    required this.title,
    required this.self,
    required this.public,
    required this.sessions,
    this.hiddenReason,
    this.status = 'ACTIVE',
    this.statusReason,
    this.startsAt,
    this.booking,
  });

  factory SellerLive.fromJson(Map<String, dynamic> json) => SellerLive(
    id: json['id'] as String,
    title: json['title'] as String,
    self: json['mode'] == 'SELF',
    public: json['public'] as bool? ?? true,
    status: json['status'] as String? ?? 'ACTIVE',
    statusReason: json['statusReason'] as String?,
    startsAt: _date(json['startsAt']),
    booking: switch (json['booking']) {
      final Map<String, dynamic> b => SellerBooking(
        price: b['price'] as int,
        creator: b['creator'] as String?,
        respondBy: _date(b['respondBy']),
        cost: b['cost'] as int? ?? 0,
        payoutReason: b['payoutReason'] as String?,
      ),
      _ => null,
    },
    hiddenReason: json['hiddenAt'] == null
        ? null
        : (json['hiddenReason'] as String? ?? ''),
    sessions: [
      for (final s in json['sessions'] as List<dynamic>)
        SellerLiveSession.fromJson(s as Map<String, dynamic>),
    ],
  );

  final String id;
  final String title;
  final bool self;
  final bool public;

  /// Set when the team took the live out of the programme.
  final String? hiddenReason;
  final List<SellerLiveSession> sessions;
  final String status;
  final String? statusReason;
  final DateTime? startsAt;

  /// Set for a creator's live booked by the hour.
  final SellerBooking? booking;

  /// A booking the shop can still cancel.
  bool get cancellable =>
      booking != null &&
      status == 'ACTIVE' &&
      {'INVITED', 'ACCEPTED'}.contains(sessions.firstOrNull?.status);
}

class SellerBooking {
  SellerBooking({
    required this.price,
    required this.cost,
    this.creator,
    this.respondBy,
    this.payoutReason,
  });

  final int price;
  final int cost;
  final String? creator;
  final DateTime? respondBy;
  final String? payoutReason;
}
