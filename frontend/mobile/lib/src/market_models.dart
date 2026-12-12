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
    this.more = const [],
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
  final List<MarketProduct> more;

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
  });

  factory OwnShop.fromJson(Map<String, dynamic> json) => OwnShop(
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

class ShopOrder {
  ShopOrder({
    required this.code,
    required this.name,
    required this.quantity,
    required this.unitPrice,
    required this.createdAt,
    this.variant,
  });

  factory ShopOrder.fromJson(Map<String, dynamic> json) => ShopOrder(
    code: json['code'] as String,
    name: json['name'] as String,
    variant: json['variant'] as String?,
    quantity: json['quantity'] as int,
    unitPrice: json['unitPrice'] as int,
    createdAt: _date(json['createdAt'])!,
  );

  final String code;
  final String name;
  final String? variant;
  final int quantity;
  final int unitPrice;
  final DateTime createdAt;
}
