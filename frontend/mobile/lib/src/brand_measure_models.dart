// Comptes marque, phase 8: what the creator earns with brand posts, and the
// wallet's earnings by source.

import 'creator_models.dart';

DateTime? _date(Object? v) =>
    v == null ? null : DateTime.parse(v as String).toLocal();

class BrandEarningPost {
  BrandEarningPost({
    required this.id,
    required this.handle,
    required this.network,
    required this.city,
    required this.status,
    required this.statusLabel,
    required this.statusReason,
    required this.publishedAt,
    required this.late,
    required this.views,
    required this.estimated,
    required this.estimatedAt,
    required this.earned,
    required this.countsUntil,
    required this.checkResult,
  });

  factory BrandEarningPost.fromJson(Map<String, dynamic> j) {
    final account = j['account'] as Map<String, dynamic>;
    return BrandEarningPost(
      id: j['id'] as String,
      handle: account['handle'] as String?,
      network: SocialNetwork.fromCode(account['network'] as String),
      city: account['city'] as String?,
      status: j['status'] as String,
      statusLabel: j['statusLabel'] as String,
      statusReason: j['statusReason'] as String?,
      publishedAt: _date(j['publishedAt'])!,
      late: j['late'] as bool? ?? false,
      views: (j['views'] as num?)?.toInt() ?? 0,
      estimated: (j['estimated'] as num?)?.toInt(),
      estimatedAt: _date(j['estimatedAt']),
      earned: (j['earned'] as num?)?.toInt() ?? 0,
      countsUntil: _date(j['countsUntil']),
      checkResult: j['checkResult'] as String?,
    );
  }

  final String id;
  final String? handle;
  final SocialNetwork network;
  final String? city;
  final String status;
  final String statusLabel;
  final String? statusReason;
  final DateTime publishedAt;
  final bool late;
  final int views;
  final int? estimated;
  final DateTime? estimatedAt;
  final int earned;
  final DateTime? countsUntil;
  final String? checkResult;

  /// Still earning: its views count until day 30.
  bool get running => status == 'PUBLISHED' || status == 'VERIFIED';
}

class BrandEarnings {
  BrandEarnings({
    required this.credited,
    required this.estimated,
    required this.refreshedAt,
    required this.posts,
  });

  factory BrandEarnings.fromJson(Map<String, dynamic> j) => BrandEarnings(
    credited: (j['credited'] as num).toInt(),
    estimated: (j['estimated'] as num).toInt(),
    refreshedAt: _date(j['refreshedAt']),
    posts: [
      for (final p in j['posts'] as List)
        BrandEarningPost.fromJson(p as Map<String, dynamic>),
    ],
  );

  final int credited;
  final int estimated;
  final DateTime? refreshedAt;
  final List<BrandEarningPost> posts;
}

class EarningSource {
  EarningSource({
    required this.source,
    required this.label,
    required this.amount,
  });

  factory EarningSource.fromJson(Map<String, dynamic> j) => EarningSource(
    source: j['source'] as String,
    label: j['label'] as String,
    amount: (j['amount'] as num).toInt(),
  );

  final String source;
  final String label;
  final int amount;
}

/// « il y a 12 min », for the hourly estimates.
String ago(DateTime? at, {DateTime? now}) {
  if (at == null) return 'calculé chaque heure';
  final m = (now ?? DateTime.now()).difference(at).inMinutes;
  if (m < 1) return 'à l’instant';
  if (m < 60) return 'il y a $m min';
  return 'il y a ${m ~/ 60} h';
}
