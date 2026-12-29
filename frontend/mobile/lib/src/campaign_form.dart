import 'campaign_models.dart';
import 'creator_models.dart';
import 'task_models.dart';
import 'ui/format.dart';

// The five steps of a campaign, with the same rules as the site
// (frontend/web/src/app/campaigns/new/form.ts).

const campaignSteps = [
  'But et dates',
  'Ton contenu',
  'Réseaux et budget',
  'Consignes',
  'Vérifier et payer',
];

/// The most an advertiser spends a month before their ID is checked.
const unverifiedMax = 100000;
const minTopUp = 5000;

/// The smallest package that takes this many networks.
String packageFor(int networks) => networks <= 1
    ? 'BASIC'
    : networks <= 3
    ? 'PRO'
    : networks <= 6
    ? 'PREMIUM'
    : 'ELITE';

List<String> splitLines(String value) => [
  for (final part in value.split(RegExp(r'[\n,]')))
    if (part.trim().isNotEmpty) part.trim(),
];

bool _isLink(String value) {
  final uri = Uri.tryParse(value);
  return uri != null &&
      (uri.scheme == 'http' || uri.scheme == 'https') &&
      uri.host.isNotEmpty;
}

/// What the five steps ask, as it is typed.
class CampaignForm {
  CampaignForm({
    this.title = '',
    this.objective = Objective.awareness,
    required this.countries,
    this.cities = '',
    DateTime? startsAt,
    DateTime? endsAt,
    this.contentCase = ContentCase.ready,
    this.studio = false,
    List<CampaignFile>? files,
    this.assetUrls = '',
    List<SocialNetwork>? networks,
    Map<SocialNetwork, ContentType>? contentTypes,
    this.budget = 25000,
    this.keyMessage = '',
    this.callToAction = '',
    List<String>? mandatory,
    List<String>? forbidden,
    this.caption = '',
    this.sound = '',
    this.productDetails = '',
    this.shipsProduct = false,
    this.productPickup = '',
    this.faceRequired = false,
    this.language = 'Français',
    this.tone = '',
    this.minDuration = '',
    this.maxDuration = '',
    this.examples = '',
    List<CampaignFile>? briefFiles,
  }) : startsAt = startsAt ?? _inDays(1),
       endsAt = endsAt ?? _inDays(15),
       files = files ?? [],
       networks = networks ?? [],
       contentTypes = contentTypes ?? {},
       mandatory = mandatory ?? [],
       forbidden = forbidden ?? [],
       briefFiles = briefFiles ?? [];

  factory CampaignForm.blank(String country, [CampaignModel? model]) =>
      model == null
      ? CampaignForm(countries: [country])
      : CampaignForm(
          countries: [country],
          objective: model.objective,
          contentCase: model.contentCase,
          networks: [model.network],
          contentTypes: {model.network: model.contentType},
          budget: model.budget,
        );

  factory CampaignForm.of(Campaign c) {
    final json = c.json;
    String text(String key) => json[key] as String? ?? '';
    String number(String key) => '${json[key] ?? ''}';
    List<String> list(String key) => [
      for (final v in json[key] as List? ?? const []) v as String,
    ];
    return CampaignForm(
      title: c.title,
      objective: c.objective,
      countries: list('countries'),
      cities: list('cities').join(', '),
      startsAt: _dayOf(c.startsAt),
      endsAt: _dayOf(c.endsAt),
      contentCase: c.contentCase,
      studio: json['noAssetsChoice'] == 'STUDIO',
      files: [
        for (final f in c.files)
          if (f.purpose == 'ASSET') f,
      ],
      assetUrls: c.assetUrls.join('\n'),
      networks: [for (final p in c.platforms) p.network],
      contentTypes: {for (final p in c.platforms) p.network: p.contentType},
      budget: c.budget,
      keyMessage: c.keyMessage ?? '',
      callToAction: text('callToAction'),
      mandatory: list('mandatoryElements'),
      forbidden: list('forbiddenElements'),
      caption: text('caption'),
      sound: text('sound'),
      productDetails: text('productDetails'),
      shipsProduct: json['shipsProduct'] as bool? ?? false,
      productPickup: text('productPickup'),
      faceRequired: json['faceRequired'] as bool? ?? false,
      language: json['language'] as String? ?? 'Français',
      tone: text('tone'),
      minDuration: number('minDurationSec'),
      maxDuration: number('maxDurationSec'),
      examples: list('examples').join('\n'),
      briefFiles: [
        for (final f in c.files)
          if (f.purpose == 'BRIEF') f,
      ],
    );
  }

  String title;
  Objective objective;
  List<String> countries;
  String cities;

  /// Days, at midnight on this phone.
  DateTime startsAt;
  DateTime endsAt;
  ContentCase contentCase;

  /// Nothing to publish yet: Viewzo's studio makes it, not the creators.
  bool studio;
  List<CampaignFile> files;
  String assetUrls;

  /// In the order they were chosen.
  List<SocialNetwork> networks;
  Map<SocialNetwork, ContentType> contentTypes;
  int budget;
  String keyMessage;
  String callToAction;
  List<String> mandatory;
  List<String> forbidden;
  String caption;
  String sound;
  String productDetails;
  bool shipsProduct;
  String productPickup;
  bool faceRequired;
  String language;
  String tone;
  String minDuration;
  String maxDuration;
  String examples;
  List<CampaignFile> briefFiles;

  static DateTime _dayOf(DateTime d) => DateTime(d.year, d.month, d.day);
  static DateTime _inDays(int days) {
    final now = DateTime.now();
    return DateTime(now.year, now.month, now.day + days);
  }

  DateTime get _end =>
      DateTime(endsAt.year, endsAt.month, endsAt.day, 23, 59, 59);

  int get days => daysFromToday(endsAt, now: startsAt);

  /// What creators can be asked to do on a network with this content.
  List<ContentType> contentOptions(SocialNetwork network) {
    final byStudio = contentCase == ContentCase.none && studio;
    // Statuts show what they are given: ready content, or the studio's.
    if (network == SocialNetwork.whatsappStatus &&
        contentCase != ContentCase.ready &&
        !byStudio) {
      return const [];
    }
    return [
      for (final type in ContentType.values)
        if (switch (type) {
          ContentType.providedAssets => contentCase == ContentCase.ready,
          ContentType.videoWithPosters => contentCase != ContentCase.none,
          _ => true,
        })
          type,
    ];
  }

  ContentType? contentTypeOf(SocialNetwork network) {
    final options = contentOptions(network);
    final chosen = contentTypes[network];
    return options.contains(chosen) ? chosen : options.firstOrNull;
  }

  /// The networks with what creators do there, without the impossible ones.
  List<({SocialNetwork network, ContentType contentType})> get platforms => [
    for (final n in networks)
      if (contentTypeOf(n) case final type?) (network: n, contentType: type),
  ];

  /// The API keeps an unfinished campaign, but not without these.
  bool get canKeep =>
      countries.isNotEmpty && budget > 0 && _end.isAfter(startsAt);

  Map<String, Object?> toDraft() {
    String? text(String v) => v.trim().isEmpty ? null : v.trim();
    int? seconds(String v) => switch (int.tryParse(v.trim())) {
      final int n when n > 0 => n,
      _ => null,
    };
    final none = contentCase == ContentCase.none;
    return {
      'draft': true,
      'title': title.trim(),
      'objective': objective.code,
      'countries': countries,
      'cities': splitLines(cities),
      'startsAt': startsAt.toUtc().toIso8601String(),
      'endsAt': _end.toUtc().toIso8601String(),
      'package': packageFor(networks.length),
      'budget': budget,
      'platforms': [
        for (final p in platforms)
          {'network': p.network.code, 'contentType': p.contentType.code},
      ],
      'contentCase': contentCase.code,
      if (none) 'noAssetsChoice': studio ? 'STUDIO' : 'CREATOR_VIDEOS',
      if (!none) 'fileIds': [for (final f in files) f.id],
      if (!none) 'assetUrls': splitLines(assetUrls),
      'briefFileIds': [for (final f in briefFiles) f.id],
      'keyMessage': keyMessage.trim(),
      'callToAction': ?text(callToAction),
      'caption': ?text(caption),
      'sound': ?text(sound),
      'productDetails': ?text(productDetails),
      'shipsProduct': shipsProduct,
      if (shipsProduct) 'productPickup': ?text(productPickup),
      'faceRequired': faceRequired,
      'language': language.trim().length > 1 ? language.trim() : 'Français',
      'minDurationSec': ?seconds(minDuration),
      'maxDurationSec': ?seconds(maxDuration),
      'tone': ?text(tone),
      'mandatoryElements': mandatory,
      'forbiddenElements': forbidden,
      'examples': splitLines(examples),
    };
  }

  /// What a step still needs before the next one; null when it is complete.
  String? problemOf(int step) {
    String? wrongLink(String typed) {
      final wrong = splitLines(typed).where((l) => !_isLink(l)).firstOrNull;
      return wrong == null
          ? null
          : '« $wrong » n’est pas un lien : il commence par https://';
    }

    switch (step) {
      case 1:
        if (title.trim().length < 3) return 'Donne un nom à ta campagne';
        if (countries.isEmpty) return 'Choisis au moins un pays';
        if (!_end.isAfter(startsAt)) {
          return 'La fin doit venir après le début';
        }
        if (!_end.isAfter(DateTime.now())) return 'La date de fin est passée';
      case 2:
        if (contentCase == ContentCase.none) return null;
        if (wrongLink(assetUrls) case final wrong?) return wrong;
        if (files.isEmpty && splitLines(assetUrls).isEmpty) {
          return contentCase == ContentCase.ready
              ? 'Ajoute au moins un fichier à publier, ou un lien'
              : 'Ajoute ce que tu as : logo, photos, rushes, ou un lien';
        }
      case 3:
        if (networks.isEmpty) return 'Choisis au moins un réseau';
        final without = networks
            .where((n) => contentTypeOf(n) == null)
            .firstOrNull;
        if (without != null) {
          return '${without.label} demande un contenu prêt : retire ce '
              'réseau, ou ajoute ton contenu à l’étape 2';
        }
        if (budget <= 0) return 'Écris ton budget';
      case 4:
        if (keyMessage.trim().length < 3) {
          return 'Écris le message de ta campagne';
        }
        if (wrongLink(examples) case final wrong?) return wrong;
        final min = int.tryParse(minDuration) ?? 0;
        final max = int.tryParse(maxDuration) ?? 0;
        if (min > 0 && max > 0 && min > max) {
          return 'La durée minimum dépasse la durée maximum';
        }
    }
    return null;
  }
}
