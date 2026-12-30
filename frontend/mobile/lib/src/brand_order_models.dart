// Comptes Marque (module COMPTES_MARQUE): orders of accounts that Viewzo
// creators open and run for a brand. The app follows them; ordering and
// paying happen on the site.

enum BrandOrderStatus {
  draft('DRAFT', 'Brouillon'),
  toPay('PENDING_PAYMENT', 'À payer'),
  review('PENDING_REVIEW', 'Vérification par l’équipe'),
  active('ACTIVE', 'En cours'),
  rejected('REJECTED', 'Refusée'),
  cancelled('CANCELLED', 'Annulée'),
  completed('COMPLETED', 'Terminée');

  const BrandOrderStatus(this.api, this.label);
  final String api;
  final String label;

  static BrandOrderStatus of(String? value) => values.firstWhere(
    (s) => s.api == value,
    orElse: () => BrandOrderStatus.draft,
  );

  /// Still to finish on the site.
  bool get onSite => this == draft || this == toPay;
}

const brandPlanLabels = {
  'TRIAL': 'Essai',
  'GROWTH': 'Croissance',
  'SME_PACK': 'Pack PME',
};

class BrandInvoiceLine {
  const BrandInvoiceLine(this.number, this.amount, this.issuedAt);
  final String number;
  final int amount;
  final DateTime issuedAt;
}

class BrandOrder {
  const BrandOrder({
    required this.id,
    required this.code,
    required this.brandName,
    required this.network,
    required this.country,
    required this.cities,
    required this.quantity,
    required this.niche,
    required this.plan,
    required this.months,
    required this.status,
    required this.statusReason,
    required this.total,
    required this.spent,
    required this.refunded,
    required this.funded,
    required this.assigned,
    required this.remaining,
    required this.profiles,
    required this.invoices,
  });

  factory BrandOrder.fromJson(Map<String, dynamic> j) {
    final places = j['places'] as Map<String, dynamic>? ?? const {};
    return BrandOrder(
      id: j['id'] as String,
      code: j['code'] as String? ?? '',
      brandName: j['brandName'] as String? ?? '',
      network: j['network'] as String? ?? '',
      country: j['country'] as String? ?? '',
      cities: [for (final c in j['cities'] as List? ?? const []) c as String],
      quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      niche: j['niche'] as String? ?? '',
      plan: j['plan'] as String? ?? '',
      months: (j['months'] as num?)?.toInt() ?? 1,
      status: BrandOrderStatus.of(j['status'] as String?),
      statusReason: j['statusReason'] as String?,
      total: (j['total'] as num?)?.toInt() ?? 0,
      spent: (j['spent'] as num?)?.toInt() ?? 0,
      refunded: (j['refunded'] as num?)?.toInt() ?? 0,
      funded: j['fundedAt'] != null,
      assigned: (places['assigned'] as num?)?.toInt() ?? 0,
      remaining: (places['remaining'] as num?)?.toInt() ?? 0,
      profiles: [
        for (final p in j['profiles'] as List? ?? const [])
          (p as Map<String, dynamic>)['name'] as String? ?? '',
      ],
      invoices: [
        for (final i in j['invoices'] as List? ?? const [])
          BrandInvoiceLine(
            (i as Map<String, dynamic>)['number'] as String,
            (i['amount'] as num).toInt(),
            DateTime.parse(i['issuedAt'] as String).toLocal(),
          ),
      ],
    );
  }

  final String id;
  final String code;
  final String brandName;
  final String network;
  final String country;
  final List<String> cities;
  final int quantity;
  final String niche;
  final String plan;
  final int months;
  final BrandOrderStatus status;
  final String? statusReason;
  final int total;
  final int spent;
  final int refunded;
  final bool funded;
  final int assigned;
  final int remaining;
  final List<String> profiles;
  final List<BrandInvoiceLine> invoices;

  /// Still held in escrow for the creators.
  int get held => funded ? total - spent - refunded : 0;
}
