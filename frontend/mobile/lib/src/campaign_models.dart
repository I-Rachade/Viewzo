import 'package:flutter/widgets.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import 'creator_models.dart';
import 'task_models.dart';
import 'ui/widgets.dart';

// What the advertiser's screens show, and the rules of the site
// (frontend/web/src/lib/campaigns.ts).

DateTime? _date(Object? value) =>
    value == null ? null : DateTime.parse(value as String).toLocal();

List<String> _strings(Object? value) => [
  for (final v in value as List? ?? const []) v as String,
];

enum CampaignStatus {
  draft('DRAFT', 'Brouillon', PillTone.neutral),
  toPay('PENDING_PAYMENT', 'À payer', PillTone.pending),
  review('PENDING_REVIEW', 'En vérification', PillTone.pending),
  active('ACTIVE', 'Active', PillTone.paid),
  paused('PAUSED', 'En pause', PillTone.neutral),
  rejected('REJECTED', 'Refusée', PillTone.refused),
  completed('COMPLETED', 'Terminée', PillTone.neutral);

  const CampaignStatus(this.code, this.label, this.tone);
  final String code;
  final String label;
  final PillTone tone;

  static CampaignStatus fromCode(String code) =>
      values.firstWhere((s) => s.code == code);
}

enum Objective {
  awareness(
    'AWARENESS',
    'Être connu',
    'Beaucoup de vues',
    LucideIcons.megaphone,
  ),
  sales('SALES', 'Vendre', 'Des messages et des commandes', LucideIcons.store),
  downloads(
    'DOWNLOADS',
    'Des téléchargements',
    'Faire installer ton app',
    LucideIcons.download,
  ),
  traffic('TRAFFIC', 'Des visites', 'Envoyer vers ton site', LucideIcons.globe);

  const Objective(this.code, this.title, this.hint, this.icon);
  final String code;
  final String title;
  final String hint;
  final IconData icon;

  static Objective fromCode(String code) =>
      values.firstWhere((o) => o.code == code);
}

/// What the advertiser already has to publish.
enum ContentCase {
  ready(
    'READY',
    'Tout est prêt',
    'Les créateurs publient tes visuels tels quels',
    LucideIcons.image,
  ),
  partial(
    'PARTIAL',
    'Une partie',
    'Logo, photos ou rushes à monter',
    LucideIcons.layers,
  ),
  none(
    'NONE',
    'Rien encore',
    'Les créateurs filment d’après ton brief',
    LucideIcons.video,
  );

  const ContentCase(this.code, this.title, this.hint, this.icon);
  final String code;
  final String title;
  final String hint;
  final IconData icon;

  static ContentCase fromCode(String code) =>
      values.firstWhere((c) => c.code == code);
}

/// A file of a campaign, opened through a link that ends after some hours.
class CampaignFile {
  CampaignFile({
    required this.id,
    required this.kind,
    required this.purpose,
    required this.name,
    required this.sizeBytes,
    required this.url,
  });

  factory CampaignFile.fromJson(Map<String, dynamic> json) => CampaignFile(
    id: json['id'] as String,
    kind: json['kind'] as String,
    purpose: json['purpose'] as String,
    name: json['name'] as String,
    sizeBytes: json['sizeBytes'] as int? ?? 0,
    url: json['url'] as String,
  );

  final String id;

  /// IMAGE, VIDEO, AUDIO or PDF.
  final String kind;

  /// ASSET for the content, BRIEF for a voice or video brief.
  final String purpose;
  final String name;
  final int sizeBytes;
  final String url;
}

class CampaignPlatform {
  CampaignPlatform.fromJson(Map<String, dynamic> json)
    : network = SocialNetwork.fromCode(json['network'] as String),
      contentType = ContentType.fromCode(json['contentType'] as String),
      creators = json['creators'] as int? ?? 0;

  final SocialNetwork network;
  final ContentType contentType;
  final int creators;
}

class Campaign {
  Campaign({
    required this.id,
    required this.title,
    required this.status,
    required this.budget,
    required this.startsAt,
    required this.endsAt,
    this.json = const {},
    this.objective = Objective.awareness,
    this.statusReason,
    this.funded = false,
    this.spent = 0,
    this.refunded = 0,
    this.verifiedViews = 0,
    this.completedAt,
    this.correctsReason,
    this.copyId,
    this.platforms = const [],
    this.contentCase = ContentCase.ready,
    this.assetUrls = const [],
    this.files = const [],
    this.keyMessage,
  });

  factory Campaign.fromJson(Map<String, dynamic> json) => Campaign(
    json: json,
    id: json['id'] as String,
    title: json['title'] as String,
    objective: Objective.fromCode(json['objective'] as String),
    status: CampaignStatus.fromCode(json['status'] as String),
    statusReason: json['statusReason'] as String?,
    budget: json['budget'] as int,
    startsAt: _date(json['startsAt'])!,
    endsAt: _date(json['endsAt'])!,
    funded: json['fundedAt'] != null,
    spent: json['spent'] as int? ?? 0,
    refunded: json['refunded'] as int? ?? 0,
    verifiedViews: json['verifiedViews'] as int? ?? 0,
    completedAt: _date(json['completedAt']),
    correctsReason:
        (json['corrects'] as Map<String, dynamic>?)?['reason'] as String?,
    copyId: json['copyId'] as String?,
    platforms: [
      for (final p in json['platforms'] as List? ?? const [])
        CampaignPlatform.fromJson(p as Map<String, dynamic>),
    ],
    contentCase: ContentCase.fromCode(json['contentCase'] as String),
    assetUrls: _strings(json['assetUrls']),
    files: [
      for (final f in json['files'] as List? ?? const [])
        CampaignFile.fromJson(f as Map<String, dynamic>),
    ],
    keyMessage: json['keyMessage'] as String?,
  );

  /// As the API sent it, for the form that goes on with a draft.
  final Map<String, dynamic> json;
  final String id;
  final String title;
  final Objective objective;
  final CampaignStatus status;
  final String? statusReason;
  final int budget;
  final DateTime startsAt;
  final DateTime endsAt;

  /// The budget is in escrow.
  final bool funded;
  final int spent;

  /// Given back when it closed.
  final int refunded;

  /// Paid so far.
  final int verifiedViews;
  final DateTime? completedAt;

  /// Why the campaign this one corrects was refused.
  final String? correctsReason;

  /// The campaign made again from this one.
  final String? copyId;
  final List<CampaignPlatform> platforms;
  final ContentCase contentCase;
  final List<String> assetUrls;
  final List<CampaignFile> files;
  final String? keyMessage;

  int get creators => platforms.fold(0, (sum, p) => sum + p.creators);

  int? get costPer1000 =>
      verifiedViews > 0 ? (spent * 1000 / verifiedViews).round() : null;

  double get used => budget > 0 ? (spent / budget).clamp(0, 1).toDouble() : 0;

  /// Not paid yet, and still payable.
  bool get isToPay =>
      !funded &&
      const {
        CampaignStatus.toPay,
        CampaignStatus.review,
        CampaignStatus.active,
      }.contains(status);

  bool get running =>
      status == CampaignStatus.active || status == CampaignStatus.paused;

  /// Can still be changed or thrown away: nothing was paid.
  bool get editable =>
      !funded &&
      (status == CampaignStatus.draft || status == CampaignStatus.toPay);

  /// The first step a draft still needs, from 1 to 5.
  int get nextStep {
    if (title.trim().length < 3) return 1;
    if (contentCase != ContentCase.none &&
        assetUrls.isEmpty &&
        !files.any((f) => f.purpose == 'ASSET')) {
      return 2;
    }
    if (platforms.isEmpty) return 3;
    if ((keyMessage ?? '').trim().length < 3) return 4;
    return 5;
  }
}

/// What a budget brings on the chosen networks.
class Quote {
  Quote.fromJson(Map<String, dynamic> json)
    : minimums = {
        for (final o in json['options'] as List)
          SocialNetwork.fromCode(o['network'] as String): o['minBudget'] as int,
      },
      allocation = {
        for (final a in json['allocation'] as List)
          SocialNetwork.fromCode(a['network'] as String): (
            budget: a['budget'] as int,
            views: a['estimatedViews'] as int,
          ),
      },
      estimatedViews = json['estimatedViews'] as int;

  final Map<SocialNetwork, int> minimums;
  final Map<SocialNetwork, ({int budget, int views})> allocation;
  final int estimatedViews;
}

class CampaignPost {
  CampaignPost.fromJson(Map<String, dynamic> json)
    : id = json['id'] as String,
      network = SocialNetwork.fromCode(json['network'] as String),
      handle = json['handle'] as String?,
      postUrl = json['postUrl'] as String?,
      views = json['views'] as int,
      imageUrl = json['imageUrl'] as String?,
      dispute = json['dispute'] == null
          ? null
          : Dispute.fromJson(json['dispute'] as Map<String, dynamic>);

  final String id;
  final SocialNetwork network;
  final String? handle;
  final String? postUrl;
  final int views;
  final String? imageUrl;
  final Dispute? dispute;

  /// The advertiser may contest a validated post, once.
  bool get canDispute =>
      dispute == null || (!dispute!.open && dispute!.side != 'ADVERTISER');
}

/// The live report of a campaign.
class CampaignReport {
  CampaignReport.fromJson(Map<String, dynamic> json)
    : id = json['id'] as String,
      title = json['title'] as String,
      status = CampaignStatus.fromCode(json['status'] as String),
      startsAt = _date(json['startsAt'])!,
      endsAt = _date(json['endsAt'])!,
      budget = json['budget'] as int,
      spent = json['spent'] as int,
      completedAt = _date(json['completedAt']),
      refunded = json['refunded'] as int? ?? 0,
      verifiedViews = json['verifiedViews'] as int,
      unbilledViews = json['unbilledViews'] as int? ?? 0,
      costPer1000 = json['costPer1000'] as int?,
      validated = (json['posts'] as Map)['validated'] as int,
      toReview = (json['posts'] as Map)['toReview'] as int,
      byNetwork = [
        for (final n in json['byNetwork'] as List)
          (
            network: SocialNetwork.fromCode(n['network'] as String),
            views: n['views'] as int,
          ),
      ],
      daily = [
        for (final d in json['daily'] as List)
          (date: _date(d['date'])!, views: d['views'] as int),
      ],
      gallery = [
        for (final p in json['gallery'] as List)
          CampaignPost.fromJson(p as Map<String, dynamic>),
      ];

  final String id;
  final String title;
  final CampaignStatus status;
  final DateTime startsAt;
  final DateTime endsAt;
  final int budget;
  final int spent;
  final DateTime? completedAt;
  final int refunded;
  final int verifiedViews;

  /// Declared by the creators, never billed.
  final int unbilledViews;
  final int? costPer1000;
  final int validated;
  final int toReview;
  final List<({SocialNetwork network, int views})> byNetwork;
  final List<({DateTime date, int views})> daily;
  final List<CampaignPost> gallery;

  bool get running =>
      status == CampaignStatus.active || status == CampaignStatus.paused;
}

/// Ways to begin, with a price and what to expect of it.
enum CampaignModel {
  boutique(
    'Faire connaître ma boutique',
    'Des créateurs publient ton visuel sur TikTok.',
    LucideIcons.store,
    Objective.awareness,
    ContentCase.ready,
    SocialNetwork.tiktok,
    ContentType.providedAssets,
    25000,
    25000,
  ),
  produit(
    'Montrer un produit',
    'Des créateurs en parlent face caméra sur Instagram.',
    LucideIcons.video,
    Objective.sales,
    ContentCase.none,
    SocialNetwork.instagram,
    ContentType.facecam,
    65000,
    50000,
  ),
  contacts(
    'Toucher les contacts',
    'Ton visuel dans des statuts WhatsApp.',
    LucideIcons.messageCircle,
    Objective.sales,
    ContentCase.ready,
    SocialNetwork.whatsappStatus,
    ContentType.providedAssets,
    20000,
    20000,
  );

  const CampaignModel(
    this.title,
    this.text,
    this.icon,
    this.objective,
    this.contentCase,
    this.network,
    this.contentType,
    this.budget,
    this.views,
  );
  final String title;
  final String text;
  final IconData icon;
  final Objective objective;
  final ContentCase contentCase;
  final SocialNetwork network;
  final ContentType contentType;
  final int budget;
  final int views;
}
