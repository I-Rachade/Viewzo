import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../campaign_form.dart';
import '../campaign_models.dart';
import '../campaign_upload.dart';
import '../creator_models.dart';
import '../store.dart';
import '../task_models.dart';
import '../ui/country_select.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';
import 'wallet_screen.dart' show AmountInput;

/// Picks photos and videos from the phone; replaced in tests.
Future<List<XFile>> Function() pickCampaignMedia = () =>
    ImagePicker().pickMultipleMedia();

/// A new campaign, a draft to go on with ([id]), or a refused or finished
/// one made again ([copyOf]).
void openCampaignForm(
  BuildContext context,
  AppStore store, {
  CampaignModel? model,
  String? id,
  String? copyOf,
  int? step,
}) => Navigator.of(context).push(
  MaterialPageRoute(
    builder: (_) => CampaignFormScreen(
      store: store,
      model: model,
      id: id,
      copyOf: copyOf,
      step: step,
    ),
  ),
);

enum _Save { fresh, saving, saved, waiting, refused }

class CampaignFormScreen extends StatefulWidget {
  const CampaignFormScreen({
    super.key,
    required this.store,
    this.model,
    this.id,
    this.copyOf,
    this.step,
  });
  final AppStore store;
  final CampaignModel? model;
  final String? id;
  final String? copyOf;
  final int? step;

  @override
  State<CampaignFormScreen> createState() => _CampaignFormScreenState();
}

class _CampaignFormScreenState extends State<CampaignFormScreen> {
  static const _pause = Duration(milliseconds: 900);
  static const _retry = Duration(seconds: 6);

  final _scroll = ScrollController();
  CampaignForm? _form;
  Campaign? _campaign;
  String? _failed;
  int _step = 1;
  String? _problem;
  bool _uploading = false;

  // How often the form changed, and the change that was kept last.
  int _edits = 0;
  int _kept = 0;
  _Save _save = _Save.fresh;
  String _why = '';
  Timer? _saveTimer;
  Future<void> _queue = Future.value();

  Quote? _quote;
  Timer? _quoteTimer;
  String _quoteKey = '';

  AppStore get store => widget.store;
  ApiClient get api => widget.store.api;
  bool get _verified => store.levelOf(ProfileType.advertiser) >= 2;
  bool get _dirty => _edits != _kept;

  @override
  void initState() {
    super.initState();
    store.money.load();
    _open();
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    _quoteTimer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    setState(() => _failed = null);
    try {
      final campaign = widget.id != null
          ? await api.campaign(widget.id!)
          : widget.copyOf != null
          ? await api.copyCampaign(widget.copyOf!)
          : null;
      if (!mounted) return;
      if (widget.copyOf != null) _changed();
      setState(() {
        _campaign = campaign;
        _form = campaign == null
            ? CampaignForm.blank(store.user.country, widget.model)
            : CampaignForm.of(campaign);
        _save = campaign == null ? _Save.fresh : _Save.saved;
        _step =
            widget.step ??
            (campaign == null || campaign.correctsReason != null
                ? 1
                : campaign.nextStep);
      });
      _askQuote();
    } catch (e) {
      if (mounted) setState(() => _failed = messageOf(e));
    }
  }

  /// The lists and what waits for the person show this campaign too.
  void _changed() {
    store.campaigns.load();
    store.refreshTodo();
  }

  /// Every change of the form goes through here; it is kept a moment later.
  void _set(void Function(CampaignForm f) change) {
    setState(() {
      change(_form!);
      _edits++;
    });
    _askQuote();
    _saveTimer?.cancel();
    if (_form!.canKeep) _saveTimer = Timer(_pause, _saveQuietly);
  }

  void _saveQuietly() => _flush().ignore();

  /// Keeps what is typed; gives the campaign back as the API has it.
  Future<Campaign> _flush() {
    final result = _queue.then((_) => _saveNow());
    _queue = result.then((_) {}, onError: (_) {});
    return result;
  }

  Future<Campaign> _saveNow() async {
    if (!_dirty && _campaign != null) return _campaign!;
    if (!_form!.canKeep) {
      throw ApiException('Choisis les dates, le pays et le budget');
    }
    final edit = _edits;
    final first = _campaign == null;
    _saveTimer?.cancel();
    if (mounted) setState(() => _save = _Save.saving);
    try {
      final campaign = await api.saveCampaign(
        _form!.toDraft(),
        id: _campaign?.id,
      );
      _campaign = campaign;
      _kept = edit;
      if (mounted) setState(() => _save = _Save.saved);
      if (first) _changed();
      return campaign;
    } catch (e) {
      // No answer at all: the line is down, it tries again by itself.
      final down = e is! ApiException || (e.statusCode ?? 500) >= 500;
      if (mounted) {
        setState(() {
          _save = down ? _Save.waiting : _Save.refused;
          _why = messageOf(e);
        });
        if (down) _saveTimer = Timer(_retry, _saveQuietly);
      }
      rethrow;
    }
  }

  void _askQuote() {
    final form = _form!;
    final platforms = form.platforms;
    final key = '${form.budget} $platforms';
    if (key == _quoteKey && _quote != null) return;
    _quoteKey = key;
    _quoteTimer?.cancel();
    _quoteTimer = Timer(const Duration(milliseconds: 200), () async {
      try {
        final quote = await api.quote(
          package: packageFor(_verified ? 10 : 1),
          budget: form.budget,
          platforms: platforms,
        );
        if (mounted && key == _quoteKey) setState(() => _quote = quote);
      } catch (_) {
        // The estimate stays as it was; the budget is checked when paying.
      }
    });
  }

  void _show(int step) {
    FocusScope.of(context).unfocus();
    setState(() {
      _step = step;
      _problem = null;
    });
    if (_scroll.hasClients) _scroll.jumpTo(0);
  }

  /// Goes on, or says what is missing in this step.
  void _next() {
    final missing = _uploading
        ? 'Attends la fin de l’envoi du fichier'
        : _form!.problemOf(_step);
    if (missing != null) {
      setState(() => _problem = missing);
      return;
    }
    if (_dirty) _saveQuietly();
    _show(_step + 1);
  }

  /// Saves and sends the campaign, ready to be paid.
  Future<Campaign> _send() async {
    for (final step in [1, 2, 3, 4]) {
      if (_form!.problemOf(step) case final missing?) {
        throw ApiException('Étape $step : ${missing.toLowerCase()}');
      }
    }
    final now = _campaign;
    // Paid as it was sent, unless something changed since.
    if (now != null && now.status != CampaignStatus.draft && !_dirty) {
      return now;
    }
    final kept = await _flush();
    if (kept.status != CampaignStatus.draft) return kept;
    final sent = await api.sendCampaign(kept.id);
    _campaign = sent;
    return sent;
  }

  void _paid(Campaign campaign, String? checkoutUrl) {
    _changed();
    store.money.load();
    if (checkoutUrl != null) {
      openLink(checkoutUrl);
      store.go('/campaigns');
      return;
    }
    showVzToast(context, 'Payé. L’équipe vérifie la campagne.');
    store.go('/campaigns/${campaign.id}');
  }

  Future<void> _leave() async {
    if (_dirty && _form!.canKeep) _saveQuietly();
    Navigator.pop(context);
  }

  String get _saveText => switch (_save) {
    _Save.fresh => 'ton brouillon s’enregistre tout seul',
    _Save.saving => 'enregistrement…',
    _Save.saved => 'enregistré',
    _Save.waiting => 'connexion coupée, on réessaie',
    _Save.refused => 'pas encore enregistré : $_why',
  };

  @override
  Widget build(BuildContext context) {
    final form = _form;
    final campaign = _campaign;
    final closed =
        campaign != null &&
        campaign.status != CampaignStatus.draft &&
        !campaign.isToPay;
    if (form == null || closed) {
      return Scaffold(
        appBar: AppBar(title: Text(campaign?.title ?? 'Nouvelle campagne')),
        body: SafeArea(
          child: ListView(
            padding: pagePadding,
            children: [
              if (closed)
                EmptyPanel(
                  icon: LucideIcons.check,
                  title: 'Cette campagne ne se modifie plus',
                  text: 'Elle est déjà payée ou terminée.',
                  action: VzButton(
                    'Voir le rapport',
                    onPressed: () => store.go('/campaigns/${campaign.id}'),
                  ),
                )
              else
                Waiting(error: _failed, onRetry: _open),
            ],
          ),
        ),
      );
    }
    // Gone as soon as it is put right.
    final problem = _uploading || form.problemOf(_step) != null
        ? _problem
        : null;
    final warn = _save == _Save.waiting || _save == _Save.refused;
    final colors = ShadTheme.of(context).colorScheme;
    return PopScope(
      canPop: _step == 1,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) {
          _show(_step - 1);
        } else if (_dirty && form.canKeep) {
          _saveQuietly();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(campaignSteps[_step - 1]),
          actions: [
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: VzLink('Quitter', onTap: _leave),
            ),
          ],
        ),
        body: SafeArea(
          child: ListView(
            controller: _scroll,
            padding: pagePadding,
            children: [
              Semantics(
                liveRegion: true,
                child: Text(
                  'Étape $_step sur 5 · $_saveText',
                  style: TextStyle(
                    fontSize: 13.5,
                    color: warn
                        ? toneColors(context, PillTone.pending).$2
                        : colors.mutedForeground,
                  ),
                ),
              ),
              const SizedBox(height: 10),
              Meter(_step / 5, label: 'Avancement'),
              const SizedBox(height: 18),
              if (campaign?.correctsReason case final reason?)
                Note(
                  '${stop(reason)} Corrige ce point, puis renvoie-la.',
                  title: 'Refusée par l’équipe',
                  tone: PillTone.refused,
                  margin: const EdgeInsets.only(bottom: 14),
                ),
              ...switch (_step) {
                1 => _goal(form),
                2 => _content(form),
                3 => _networks(form),
                4 => _brief(form),
                _ => [
                  _PayStep(
                    store: store,
                    form: form,
                    quote: _quote,
                    goTo: _show,
                    send: _send,
                    onPaid: _paid,
                  ),
                ],
              },
              if (problem != null)
                ErrorNote(problem, margin: const EdgeInsets.only(bottom: 12)),
              if (_step < 5) VzButton('Continuer', onPressed: _next),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _pickDay({required bool start}) async {
    final form = _form!;
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final first = start || form.startsAt.isBefore(today)
        ? today
        : form.startsAt;
    final current = start ? form.startsAt : form.endsAt;
    final picked = await showDatePicker(
      context: context,
      initialDate: current.isBefore(first) ? first : current,
      firstDate: first,
      lastDate: DateTime(today.year + 1, today.month, today.day),
    );
    if (picked == null) return;
    _set((f) {
      if (!start) {
        f.endsAt = picked;
        return;
      }
      // The length stays when the start moves past the end.
      final days = f.days;
      f.startsAt = picked;
      if (!f.endsAt.isAfter(picked)) {
        f.endsAt = DateTime(
          picked.year,
          picked.month,
          picked.day + (days > 0 ? days : 14),
        );
      }
    });
  }

  List<Widget> _goal(CampaignForm form) => [
    const _Title('Que veux-tu obtenir ?'),
    for (final o in Objective.values)
      CardChoice(
        icon: o.icon,
        title: o.title,
        hint: o.hint,
        selected: form.objective == o,
        onTap: () => _set((f) => f.objective = o),
      ),
    const SizedBox(height: 10),
    _Text(
      key: const ValueKey('title'),
      'Nom de la campagne',
      initial: form.title,
      placeholder: 'Nouvelle collection Wax',
      maxLength: 80,
      onChanged: (v) => _set((f) => f.title = v),
    ),
    Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Field(
        'Pays',
        child: CountryMultiSelect(
          api: api,
          value: form.countries,
          onChanged: (v) => _set((f) => f.countries = v),
        ),
      ),
    ),
    _Text(
      key: const ValueKey('cities'),
      'Villes, si tu veux préciser',
      initial: form.cities,
      placeholder: 'Toutes les villes',
      onChanged: (v) => _set((f) => f.cities = v),
    ),
    RowPanel(
      children: [
        RowItem(
          icon: LucideIcons.calendar,
          title: 'Début',
          trailing: Text(day(form.startsAt)),
          onTap: () => _pickDay(start: true),
        ),
        RowItem(
          icon: LucideIcons.calendarCheck,
          title: 'Fin',
          trailing: Text(day(form.endsAt)),
          onTap: () => _pickDay(start: false),
        ),
      ],
    ),
    Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Hint(
        form.days < 14
            ? '${plural(form.days, 'jour')}, c’est court : l’équipe valide '
                  'la campagne, puis les créateurs préparent et publient.'
            : plural(form.days, 'jour'),
      ),
    ),
  ];

  List<Widget> _content(CampaignForm form) => [
    const _Title('Qu’as-tu déjà ?'),
    for (final c in ContentCase.values)
      CardChoice(
        icon: c.icon,
        title: c.title,
        hint: c.hint,
        selected: form.contentCase == c,
        onTap: () => _set((f) => f.contentCase = c),
      ),
    const SizedBox(height: 10),
    if (form.contentCase == ContentCase.none) ...[
      const _Title('Qui crée les vidéos ?'),
      CardChoice(
        icon: LucideIcons.users,
        title: 'Les créateurs',
        hint: 'Chacun filme à sa façon',
        selected: !form.studio,
        onTap: () => _set((f) => f.studio = false),
      ),
      CardChoice(
        icon: LucideIcons.sparkles,
        title: 'Le Studio Viewzo',
        hint: 'L’équipe prépare un visuel, les créateurs le publient',
        selected: form.studio,
        onTap: () => _set((f) => f.studio = true),
      ),
      const SizedBox(height: 10),
    ] else ...[
      _Files(
        key: const ValueKey('assets'),
        api: api,
        purpose: 'ASSET',
        label: form.contentCase == ContentCase.ready
            ? 'Ajouter tes photos ou vidéos'
            : 'Ajouter ton logo, tes photos ou tes rushes',
        hint: 'Photos 10 Mo, vidéos 100 Mo. L’envoi reprend après une coupure.',
        files: form.files,
        onChange: (change) => _set((f) => f.files = change(f.files)),
        onBusy: (busy) => setState(() => _uploading = busy),
      ),
      Panel(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        children: [
          Fold(
            title: 'Mettre un lien à la place',
            hint: 'Un PDF, un son, un dossier partagé',
            open: form.assetUrls.isNotEmpty,
            child: _Text(
              key: const ValueKey('assetUrls'),
              'Liens vers tes fichiers, un par ligne',
              initial: form.assetUrls,
              placeholder: 'https://drive.google.com/…',
              lines: 2,
              onChanged: (v) => _set((f) => f.assetUrls = v),
            ),
          ),
        ],
      ),
    ],
  ];

  // Those most campaigns use, before the others are asked for.
  static const _first = [
    SocialNetwork.tiktok,
    SocialNetwork.instagram,
    SocialNetwork.whatsappStatus,
    SocialNetwork.facebook,
    SocialNetwork.youtube,
    SocialNetwork.snapchat,
  ];
  static const _budgets = [25000, 50000, 80000, 150000, 300000, 500000];

  bool _all = false;

  int _needed(Iterable<SocialNetwork> networks) =>
      networks.fold(0, (sum, n) => sum + (_quote?.minimums[n] ?? 0));

  void _toggle(SocialNetwork network) => _set((f) {
    final chosen = f.networks.contains(network);
    f.networks = chosen
        ? [
            for (final n in f.networks)
              if (n != network) n,
          ]
        // One network at a time until the identity is checked.
        : _verified
        ? [...f.networks, network]
        : [network];
    // A budget too small for what was just added follows it.
    final needed = _needed(f.networks);
    if (!chosen && f.budget < needed) f.budget = needed;
  });

  List<Widget> _networks(CampaignForm form) {
    final rest = [
      for (final n in SocialNetwork.values)
        if (!_first.contains(n)) n,
    ];
    final more = _all || form.networks.any(rest.contains);
    final needed = _needed(form.networks);
    final quick =
        {if (needed > 0) needed, ..._budgets}
            .where((b) => b >= needed && (_verified || b <= unverifiedMax))
            .toList()
          ..sort();
    final quote = _quote;
    return [
      const _Title('Réseaux'),
      if (!_verified)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Hint(
                'Un réseau et ${formatFcfa(unverifiedMax)} par mois au '
                'maximum, tant que ton identité n’est pas vérifiée.',
              ),
              VzLink(
                'Vérifier mon identité',
                onTap: () => store.go('/identite'),
              ),
            ],
          ),
        ),
      _Pairs(
        children: [
          for (final n in [..._first, if (more) ...rest])
            NetworkChoice(
              title: n.label,
              hint: switch (quote?.minimums[n]) {
                final min? => 'dès ${count(min)} F',
                null => '',
              },
              selected: form.networks.contains(n),
              onTap: () => _toggle(n),
            ),
        ],
      ),
      if (!more)
        VzLink(
          'Voir les ${rest.length} autres réseaux',
          onTap: () => setState(() => _all = true),
        ),
      const SizedBox(height: 12),
      const _Title('Ton budget'),
      _Budget(
        key: const ValueKey('budget'),
        value: form.budget,
        onChanged: (v) => _set((f) => f.budget = v),
      ),
      const SizedBox(height: 10),
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final b in quick.take(3))
            Choice(
              count(b),
              selected: form.budget == b,
              onTap: () => _set((f) => f.budget = b),
            ),
        ],
      ),
      const SizedBox(height: 14),
      if (needed > form.budget)
        Note(
          'Il faut au moins ${formatFcfa(needed)} pour '
          '${form.networks.length > 1 ? 'ces réseaux' : 'ce réseau'}.',
          tone: PillTone.pending,
          margin: const EdgeInsets.only(bottom: 12),
        ),
      if (form.networks.isNotEmpty) _parts(form, quote),
      _Estimate(form: form, quote: quote),
    ];
  }

  /// What creators do on each network, and its part of the budget.
  Widget _parts(CampaignForm form, Quote? quote) => RowPanel(
    title: 'Ce que font les créateurs',
    children: [
      for (final n in form.networks)
        RowItem(
          title: n.label,
          subtitle: [
            form.contentTypeOf(n)?.ordered ?? 'Demande un contenu prêt',
            if (quote?.allocation[n] case final part?)
              '${formatFcfa(part.budget)}, ≈ ${count(part.views)} vues',
          ].join(' · '),
          onTap: form.contentOptions(n).length < 2
              ? null
              : () => _chooseContent(n),
        ),
    ],
  );

  Future<void> _chooseContent(SocialNetwork network) async {
    final form = _form!;
    final type = await openSheet<ContentType>(
      context,
      title: 'Sur ${network.label}, les créateurs font…',
      child: Builder(
        builder: (context) => Column(
          children: [
            for (final t in form.contentOptions(network))
              CardChoice(
                title: t.ordered,
                selected: form.contentTypeOf(network) == t,
                onTap: () => Navigator.pop(context, t),
              ),
          ],
        ),
      ),
    );
    if (type != null) {
      _set((f) => f.contentTypes = {...f.contentTypes, network: type});
    }
  }

  List<Widget> _brief(CampaignForm form) => [
    const _Title('Que doit dire la publication ?'),
    _Text(
      key: const ValueKey('keyMessage'),
      'Le message, en une phrase',
      initial: form.keyMessage,
      placeholder: 'La nouvelle collection wax est arrivée à Lomé.',
      maxLength: 300,
      lines: 2,
      onChanged: (v) => _set((f) => f.keyMessage = v),
    ),
    _Text(
      key: const ValueKey('callToAction'),
      'Ce que les gens doivent faire',
      initial: form.callToAction,
      placeholder: 'Écris-nous sur WhatsApp',
      maxLength: 120,
      onChanged: (v) => _set((f) => f.callToAction = v),
    ),
    _Words(
      label: 'À montrer',
      usual: const ['Logo visible', 'Prix à l’écran', 'Adresse'],
      value: form.mandatory,
      onChanged: (v) => _set((f) => f.mandatory = v),
    ),
    _Words(
      label: 'À éviter',
      usual: const ['Marque concurrente', 'Promesse de prix'],
      value: form.forbidden,
      onChanged: (v) => _set((f) => f.forbidden = v),
    ),
    Panel(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
      children: [
        Fold(
          title: 'Plus d’options',
          hint: 'Durée, ton, langue, musique, exemples, brief en vidéo',
          child: _options(form),
        ),
      ],
    ),
  ];

  Widget _options(CampaignForm form) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      SwitchRow(
        title: 'Le créateur doit montrer son visage',
        value: form.faceRequired,
        onChanged: (v) => _set((f) => f.faceRequired = v),
      ),
      SwitchRow(
        title: 'Je donne un produit aux créateurs',
        value: form.shipsProduct,
        onChanged: (v) => _set((f) => f.shipsProduct = v),
      ),
      const SizedBox(height: 10),
      if (form.shipsProduct)
        _Text(
          key: const ValueKey('pickup'),
          'Où récupérer le produit',
          initial: form.productPickup,
          maxLength: 300,
          onChanged: (v) => _set((f) => f.productPickup = v),
        ),
      _Text(
        key: const ValueKey('productDetails'),
        'Le produit',
        initial: form.productDetails,
        placeholder: 'Nom, prix, où l’acheter, ce qui le rend unique',
        maxLength: 500,
        lines: 2,
        onChanged: (v) => _set((f) => f.productDetails = v),
      ),
      _Text(
        key: const ValueKey('language'),
        'Langue',
        initial: form.language,
        maxLength: 40,
        onChanged: (v) => _set((f) => f.language = v),
      ),
      _Text(
        key: const ValueKey('tone'),
        'Ton',
        initial: form.tone,
        placeholder: 'Joyeux, simple',
        maxLength: 100,
        onChanged: (v) => _set((f) => f.tone = v),
      ),
      Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 12,
        children: [
          Expanded(
            child: _Text(
              key: const ValueKey('min'),
              'Durée min. (s)',
              initial: form.minDuration,
              digits: true,
              onChanged: (v) => _set((f) => f.minDuration = v),
            ),
          ),
          Expanded(
            child: _Text(
              key: const ValueKey('max'),
              'Durée max. (s)',
              initial: form.maxDuration,
              digits: true,
              onChanged: (v) => _set((f) => f.maxDuration = v),
            ),
          ),
        ],
      ),
      _Text(
        key: const ValueKey('sound'),
        'Musique ou son',
        initial: form.sound,
        placeholder: 'Nom ou lien du son',
        maxLength: 200,
        onChanged: (v) => _set((f) => f.sound = v),
      ),
      _Text(
        key: const ValueKey('caption'),
        'Texte à mettre sous la publication',
        initial: form.caption,
        maxLength: 500,
        lines: 2,
        onChanged: (v) => _set((f) => f.caption = v),
      ),
      _Text(
        key: const ValueKey('examples'),
        'Exemples de vidéos, un lien par ligne',
        initial: form.examples,
        placeholder: 'https://www.tiktok.com/…',
        lines: 2,
        onChanged: (v) => _set((f) => f.examples = v),
      ),
      _Files(
        key: const ValueKey('briefs'),
        api: api,
        purpose: 'BRIEF',
        max: 2,
        label: 'Ajouter un brief en vidéo',
        hint: 'Explique avec ta voix, comme sur WhatsApp',
        files: form.briefFiles,
        onChange: (change) => _set((f) => f.briefFiles = change(f.briefFiles)),
        onBusy: (busy) => setState(() => _uploading = busy),
      ),
    ],
  );
}

class _Title extends StatelessWidget {
  const _Title(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Semantics(
      header: true,
      child: Text(text, style: ShadTheme.of(context).textTheme.h4),
    ),
  );
}

/// A field that keeps its own text; the form only hears of the changes.
class _Text extends StatefulWidget {
  const _Text(
    this.label, {
    super.key,
    required this.initial,
    required this.onChanged,
    this.placeholder,
    this.maxLength,
    this.lines = 1,
    this.digits = false,
  });
  final String label;
  final String initial;
  final ValueChanged<String> onChanged;
  final String? placeholder;
  final int? maxLength;
  final int lines;
  final bool digits;

  @override
  State<_Text> createState() => _TextState();
}

class _TextState extends State<_Text> {
  late final _text = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Field(
      widget.label,
      child: ShadInput(
        controller: _text,
        minLines: widget.lines,
        maxLines: widget.lines == 1 ? 1 : 5,
        maxLength: widget.maxLength,
        keyboardType: widget.digits
            ? TextInputType.number
            : widget.lines > 1
            ? TextInputType.multiline
            : null,
        inputFormatters: widget.digits
            ? [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(4),
              ]
            : null,
        placeholder: widget.placeholder == null
            ? null
            : Text(widget.placeholder!),
        onChanged: widget.onChanged,
      ),
    ),
  );
}

/// The budget, typed or set by the quick choices beside it.
class _Budget extends StatefulWidget {
  const _Budget({super.key, required this.value, required this.onChanged});
  final int value;
  final ValueChanged<int> onChanged;

  @override
  State<_Budget> createState() => _BudgetState();
}

class _BudgetState extends State<_Budget> {
  late final _text = TextEditingController(text: '${widget.value}');

  int get _typed => int.tryParse(_text.text) ?? 0;

  @override
  void didUpdateWidget(_Budget old) {
    super.didUpdateWidget(old);
    if (widget.value != _typed) _text.text = '${widget.value}';
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      AmountInput(controller: _text, onChanged: () => widget.onChanged(_typed));
}

/// One of a few things to choose, on a row of its own.
class CardChoice extends StatelessWidget {
  const CardChoice({
    super.key,
    this.icon,
    required this.title,
    this.hint,
    required this.selected,
    required this.onTap,
  });
  final IconData? icon;
  final String title;
  final String? hint;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    return Semantics(
      selected: selected,
      child: Panel(
        color: selected ? colors.secondary : null,
        border: selected ? colors.primary : null,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        onTap: onTap,
        children: [
          Row(
            spacing: 12,
            children: [
              if (icon != null) IconTile(icon!),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 1,
                  children: [
                    Text(
                      title,
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 15,
                      ),
                    ),
                    if (hint != null) Hint(hint!),
                  ],
                ),
              ),
              Icon(
                selected ? LucideIcons.circleCheckBig : LucideIcons.circle,
                size: 20,
                color: selected ? colors.primary : colors.border,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A network and its smallest budget, two on a row.
class NetworkChoice extends StatelessWidget {
  const NetworkChoice({
    super.key,
    required this.title,
    required this.hint,
    required this.selected,
    required this.onTap,
  });
  final String title;
  final String hint;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    return Semantics(
      selected: selected,
      child: Panel(
        color: selected ? colors.secondary : null,
        border: selected ? colors.primary : null,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        gap: 1,
        onTap: onTap,
        children: [
          Text(
            title,
            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
          ),
          Hint(hint),
        ],
      ),
    );
  }
}

/// Children two by two, each pair as high as its taller half.
class _Pairs extends StatelessWidget {
  const _Pairs({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Column(
    children: [
      for (var i = 0; i < children.length; i += 2)
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 10,
          children: [
            Expanded(child: children[i]),
            Expanded(
              child: i + 1 < children.length
                  ? children[i + 1]
                  : const SizedBox.shrink(),
            ),
          ],
        ),
    ],
  );
}

/// The views to expect, on dark.
class _Estimate extends StatelessWidget {
  const _Estimate({required this.form, required this.quote});
  final CampaignForm form;
  final Quote? quote;

  @override
  Widget build(BuildContext context) {
    final views = quote?.estimatedViews ?? 0;
    return DarkPanel(
      children: [
        const Text('Estimation'),
        BigAmount(views > 0 ? '≈ ${count(views)} vues' : '…'),
        if (views > 0)
          Text(
            'soit ${formatFcfa((form.budget * 1000 / views).round())} pour '
            '1 000 vues',
            style: const TextStyle(fontSize: 13),
          ),
        const Text(
          'L’argent reste en séquestre jusqu’à la vérification des vues.',
          style: TextStyle(fontSize: 13),
        ),
      ],
    );
  }
}

/// Words to choose from, and one's own.
class _Words extends StatefulWidget {
  const _Words({
    required this.label,
    required this.usual,
    required this.value,
    required this.onChanged,
  });
  final String label;
  final List<String> usual;
  final List<String> value;
  final ValueChanged<List<String>> onChanged;

  @override
  State<_Words> createState() => _WordsState();
}

class _WordsState extends State<_Words> {
  final _own = TextEditingController();
  bool _typing = false;

  @override
  void dispose() {
    _own.dispose();
    super.dispose();
  }

  void _add() {
    final word = _own.text.trim();
    if (word.isNotEmpty && !widget.value.contains(word)) {
      widget.onChanged([...widget.value, word]);
    }
    _own.clear();
    setState(() => _typing = false);
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Field(
      widget.label,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 8,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final w in {...widget.usual, ...widget.value})
                Choice(
                  w,
                  selected: widget.value.contains(w),
                  onTap: () => widget.onChanged(
                    widget.value.contains(w)
                        ? [
                            for (final v in widget.value)
                              if (v != w) v,
                          ]
                        : [...widget.value, w],
                  ),
                ),
              if (!_typing)
                Choice(
                  '+ Ajouter',
                  selected: false,
                  onTap: () => setState(() => _typing = true),
                ),
            ],
          ),
          if (_typing)
            Row(
              spacing: 8,
              children: [
                Expanded(
                  child: ShadInput(
                    controller: _own,
                    autofocus: true,
                    maxLength: 60,
                    onSubmitted: (_) => _add(),
                  ),
                ),
                VzButton.small('Ajouter', onPressed: _add),
              ],
            ),
        ],
      ),
    ),
  );
}

/// Files sent as soon as they are chosen, one after the other.
class _Files extends StatefulWidget {
  const _Files({
    super.key,
    required this.api,
    required this.purpose,
    required this.label,
    required this.hint,
    this.max,
    required this.files,
    required this.onChange,
    required this.onBusy,
  });
  final ApiClient api;
  final String purpose;
  final String label;
  final String hint;
  final int? max;
  final List<CampaignFile> files;

  /// Gets a function: files can arrive while others are taken off.
  final void Function(
    List<CampaignFile> Function(List<CampaignFile> files) change,
  )
  onChange;
  final ValueChanged<bool> onBusy;

  @override
  State<_Files> createState() => _FilesState();
}

class _FilesState extends State<_Files> {
  ({String name, double done, bool waiting})? _sending;
  bool _cancelled = false;
  String? _error;

  @override
  void dispose() {
    _cancelled = true;
    super.dispose();
  }

  Future<void> _add() async {
    final List<XFile> picked;
    try {
      picked = await pickCampaignMedia();
    } on PlatformException {
      setState(
        () => _error = 'Autorise l’accès à tes photos dans les réglages.',
      );
      return;
    }
    if (picked.isEmpty || !mounted) return;
    final room = widget.max == null
        ? picked.length
        : widget.max! - widget.files.length;
    _cancelled = false;
    setState(() => _error = null);
    widget.onBusy(true);
    try {
      for (final file in picked.take(room)) {
        final sent = await sendCampaignFile(
          widget.api,
          file,
          purpose: widget.purpose,
          cancelled: () => _cancelled,
          onProgress: (done, waiting) {
            if (mounted) {
              setState(
                () =>
                    _sending = (name: file.name, done: done, waiting: waiting),
              );
            }
          },
        );
        if (!mounted) return;
        widget.onChange((files) => [...files, sent]);
      }
    } on UploadCancelled {
      // Asked by the person.
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) {
        setState(() => _sending = null);
        widget.onBusy(false);
      }
    }
  }

  static String _size(int bytes) => bytes >= 1024 * 1024
      ? '${(bytes / 1024 / 1024).toStringAsFixed(1).replaceFirst('.', ',')} Mo'
      : '${(bytes / 1024).ceil()} Ko';

  @override
  Widget build(BuildContext context) {
    final sending = _sending;
    final colors = ShadTheme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (widget.files.isNotEmpty)
          RowPanel(
            children: [
              for (final f in widget.files)
                RowItem(
                  leading: f.kind == 'IMAGE'
                      ? ClipRRect(
                          borderRadius: BorderRadius.circular(12),
                          child: Image.network(
                            f.url,
                            width: 40,
                            height: 40,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) =>
                                const IconTile(LucideIcons.image),
                          ),
                        )
                      : IconTile(switch (f.kind) {
                          'VIDEO' => LucideIcons.play,
                          'AUDIO' => LucideIcons.mic,
                          _ => LucideIcons.fileText,
                        }),
                  title: f.name,
                  subtitle: _size(f.sizeBytes),
                  trailing: VzLink(
                    'Retirer',
                    onTap: () => widget.onChange(
                      (files) => [
                        for (final x in files)
                          if (x.id != f.id) x,
                      ],
                    ),
                  ),
                ),
            ],
          ),
        if (sending != null)
          Panel(
            gap: 8,
            children: [
              Text(
                sending.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
              Meter(sending.done, label: 'Envoi du fichier'),
              Row(
                children: [
                  Expanded(
                    child: Hint(
                      sending.waiting
                          ? 'Connexion coupée : l’envoi reprend tout seul.'
                          : '${(sending.done * 100).floor()} %',
                    ),
                  ),
                  VzLink('Annuler', onTap: () => _cancelled = true),
                ],
              ),
            ],
          )
        else if (widget.max == null || widget.files.length < widget.max!)
          Panel(
            onTap: _add,
            color: colors.secondary,
            children: [
              Row(
                spacing: 12,
                children: [
                  Icon(LucideIcons.upload, color: colors.primary),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      spacing: 2,
                      children: [
                        Text(
                          widget.label,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        Hint(widget.hint),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
        if (_error != null)
          ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
      ],
    );
  }
}

/// The last look, then the payment.
class _PayStep extends StatefulWidget {
  const _PayStep({
    required this.store,
    required this.form,
    required this.quote,
    required this.goTo,
    required this.send,
    required this.onPaid,
  });
  final AppStore store;
  final CampaignForm form;
  final Quote? quote;
  final ValueChanged<int> goTo;
  final Future<Campaign> Function() send;
  final void Function(Campaign campaign, String? checkoutUrl) onPaid;

  @override
  State<_PayStep> createState() => _PayStepState();
}

class _PayStepState extends State<_PayStep> {
  bool? _wallet;
  bool _busy = false;
  String? _error;

  String get _content {
    final f = widget.form;
    if (f.contentCase == ContentCase.none) {
      return f.studio ? 'Créé par le Studio Viewzo' : 'Créé par les créateurs';
    }
    final links = splitLines(f.assetUrls).length;
    final parts = [
      if (f.files.isNotEmpty) plural(f.files.length, 'fichier'),
      if (links > 0) plural(links, 'lien'),
    ];
    return parts.isEmpty ? 'À ajouter' : parts.join(' et ');
  }

  Future<void> _pay(bool fromWallet) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final campaign = await widget.send();
      final url = await widget.store.api.payCampaign(
        campaign.id,
        fromWallet: fromWallet,
      );
      if (mounted) widget.onPaid(campaign, url);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.store.money,
    builder: (context, _) {
      final f = widget.form;
      final available = widget.store.money.value?.wallet.available;
      final enough = available != null && available >= f.budget;
      final fromWallet = enough && (_wallet ?? true);
      Widget row(String name, String value, int step) => RowItem(
        title: value,
        subtitle: name,
        trailing: Text(
          'Modifier',
          style: TextStyle(
            color: ShadTheme.of(context).colorScheme.primary,
            fontWeight: FontWeight.w700,
            fontSize: 14,
          ),
        ),
        onTap: () => widget.goTo(step),
      );
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const _Title('Tout est bon ?'),
          RowPanel(
            children: [
              row(
                'But',
                '${f.objective.title}, '
                    '${f.countries.map(countryName).join(', ')}',
                1,
              ),
              row('Dates', '${day(f.startsAt)} au ${day(f.endsAt)}', 1),
              row('Contenu', _content, 2),
              row('Réseaux', f.networks.map((n) => n.label).join(', '), 3),
              row('Budget', formatFcfa(f.budget), 3),
              row('Message', f.keyMessage, 4),
            ],
          ),
          _Estimate(form: f, quote: widget.quote),
          const _Title('Payer avec'),
          if (enough)
            CardChoice(
              icon: LucideIcons.wallet,
              title: 'Mon solde',
              hint:
                  '${formatFcfa(available)}, il restera '
                  '${formatFcfa(available - f.budget)}',
              selected: fromWallet,
              onTap: () => setState(() => _wallet = true),
            ),
          CardChoice(
            icon: LucideIcons.creditCard,
            title: 'Mobile Money',
            hint: 'Tu confirmes sur ton téléphone',
            selected: !fromWallet,
            onTap: () => setState(() => _wallet = false),
          ),
          if (available != null && available > 0 && !enough)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Hint(
                'Ton solde de ${formatFcfa(available)} ne suffit pas pour '
                'cette campagne.',
              ),
            ),
          if (_error != null)
            ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
          VzButton(
            'Payer ${formatFcfa(f.budget)}',
            kind: ButtonKind.coral,
            busy: _busy,
            onPressed: available == null ? null : () => _pay(fromWallet),
          ),
          const SizedBox(height: 10),
          const Hint(
            'L’équipe vérifie la campagne, puis les créateurs publient. Le '
            'budget non utilisé te revient.',
            center: true,
          ),
        ],
      );
    },
  );
}
