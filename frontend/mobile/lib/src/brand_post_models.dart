// Comptes Marque, phase 7: the posts a creator publishes for a brand.
// API: cloudflare/api/src/brand-publish.ts (/me/brand-posts).

const brandPostLabels = {
  'QUEUED': 'Bientôt',
  'RELEASED': 'À publier',
  'LATE': 'En retard',
  'PUBLISHED': 'Publiée',
  'VERIFIED': 'Vérifiée',
};

class BrandPostFile {
  BrandPostFile({
    required this.name,
    required this.url,
    required this.kind,
    required this.sizeBytes,
  });

  factory BrandPostFile.fromJson(Map<String, dynamic> j) => BrandPostFile(
    name: j['name'] as String,
    url: j['url'] as String,
    kind: j['kind'] as String,
    sizeBytes: j['sizeBytes'] as int,
  );

  final String name;
  final String url;

  /// VIDEO or IMAGE.
  final String kind;
  final int sizeBytes;
}

class BrandPost {
  BrandPost({
    required this.id,
    required this.status,
    required this.windowStart,
    required this.windowEnd,
    required this.canPublish,
    required this.reassignAt,
    required this.publishedAt,
    required this.repliesUntil,
    required this.replies,
    required this.handle,
    required this.network,
    required this.city,
    required this.brand,
    required this.title,
    required this.caption,
    required this.hook,
    required this.sound,
    required this.aiGenerated,
    required this.files,
  });

  factory BrandPost.fromJson(Map<String, dynamic> j) {
    final account = j['account'] as Map<String, dynamic>;
    final content = j['content'] as Map<String, dynamic>?;
    DateTime? at(String key) =>
        j[key] == null ? null : DateTime.parse(j[key] as String).toLocal();
    return BrandPost(
      id: j['id'] as String,
      status: j['status'] as String,
      windowStart: at('windowStart'),
      windowEnd: at('windowEnd'),
      canPublish: j['canPublish'] as bool? ?? false,
      reassignAt: at('reassignAt'),
      publishedAt: at('publishedAt'),
      repliesUntil: at('repliesUntil'),
      replies: j['replies'] as int? ?? 0,
      handle: account['handle'] as String?,
      network: account['network'] as String,
      city: account['city'] as String?,
      brand: account['brand'] as String,
      title: content?['title'] as String? ?? '',
      caption: content?['caption'] as String?,
      hook: content?['hook'] as String?,
      sound: content?['sound'] as String?,
      aiGenerated: content?['aiGenerated'] as bool? ?? false,
      files: [
        for (final f in (content?['files'] as List? ?? const []))
          BrandPostFile.fromJson(f as Map<String, dynamic>),
      ],
    );
  }

  final String id;

  /// QUEUED, RELEASED, LATE, PUBLISHED or VERIFIED.
  final String status;
  final DateTime? windowStart;
  final DateTime? windowEnd;
  final bool canPublish;

  /// When a late post makes the creator lose the account.
  final DateTime? reassignAt;
  final DateTime? publishedAt;
  final DateTime? repliesUntil;
  final int replies;
  final String? handle;
  final String network;
  final String? city;
  final String brand;
  final String title;
  final String? caption;
  final String? hook;
  final String? sound;
  final bool aiGenerated;
  final List<BrandPostFile> files;

  bool get toPublish => status == 'RELEASED' || status == 'LATE';
  bool get openForReplies =>
      (status == 'PUBLISHED' || status == 'VERIFIED') &&
      repliesUntil != null &&
      repliesUntil!.isAfter(DateTime.now());

  /// Hook, then caption, as the creator pastes them.
  String get fullCaption => [
    hook,
    caption,
  ].whereType<String>().where((s) => s.isNotEmpty).join('\n\n');

  String get at => handle == null ? 'compte' : '@$handle';
}

class ReplySuggestions {
  ReplySuggestions(this.replies, {required this.byAi});

  factory ReplySuggestions.fromJson(Map<String, dynamic> j) => ReplySuggestions(
    [for (final r in j['replies'] as List) r as String],
    byAi: j['by'] == 'IA',
  );

  final List<String> replies;
  final bool byAi;
}

/// "14 h – 17 h".
String windowText(DateTime? start, DateTime? end) {
  if (start == null || end == null) return '';
  String h(DateTime d) => d.minute == 0
      ? '${d.hour} h'
      : '${d.hour} h ${d.minute.toString().padLeft(2, '0')}';
  return '${h(start)} – ${h(end)}';
}
