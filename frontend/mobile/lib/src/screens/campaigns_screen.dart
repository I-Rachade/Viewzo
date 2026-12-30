import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../campaign_form.dart' show minTopUp;
import '../campaign_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/verified_seal.dart';
import '../ui/widgets.dart';
import 'campaign_form_screen.dart';
import 'posts_screen.dart' show DisputeNote, SendState, openDispute;
import 'wallet_screen.dart';

// The states that wait for the advertiser first.
const _order = [
  CampaignStatus.toPay,
  CampaignStatus.active,
  CampaignStatus.review,
  CampaignStatus.paused,
  CampaignStatus.draft,
  CampaignStatus.rejected,
  CampaignStatus.completed,
];

String _titleOf(Campaign c) => c.title.isEmpty ? 'Brouillon sans nom' : c.title;

/// The advertiser's campaigns, each with the one thing to do with it.
class CampaignsTab extends StatefulWidget {
  const CampaignsTab({super.key, required this.store});
  final AppStore store;

  @override
  State<CampaignsTab> createState() => _CampaignsTabState();
}

class _CampaignsTabState extends State<CampaignsTab> {
  CampaignStatus? _status;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.campaigns.ensure();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store.campaigns,
    builder: (context, _) {
      final campaigns = store.campaigns.value;
      return TabPage(
        onRefresh: store.campaigns.load,
        head: TabHead(
          'Campagnes',
          actions: [
            if (campaigns != null && campaigns.isNotEmpty)
              VzButton.small(
                'Créer',
                icon: LucideIcons.plus,
                kind: ButtonKind.coral,
                onPressed: () => store.go('/campaigns/new'),
              ),
          ],
        ),
        children: campaigns == null
            ? [
                Waiting(
                  error: store.campaigns.error,
                  onRetry: store.campaigns.load,
                ),
              ]
            : _body(campaigns),
      );
    },
  );

  List<Widget> _body(List<Campaign> campaigns) {
    if (campaigns.isEmpty) {
      return [
        EmptyPanel(
          icon: LucideIcons.megaphone,
          title: 'Ta première campagne en cinq étapes',
          text:
              'Tu dis ce que tu veux montrer, des créateurs le publient, et '
              'tu ne paies que les vues vérifiées.',
          action: VzButton(
            'Créer une campagne',
            kind: ButtonKind.coral,
            onPressed: () => store.go('/campaigns/new'),
          ),
        ),
      ];
    }
    int of(CampaignStatus s) => campaigns.where((c) => c.status == s).length;
    final states = _order.where((s) => of(s) > 0).toList();
    final status = states.contains(_status) ? _status : null;
    final shown = [
      for (final s in _order)
        for (final c in campaigns)
          if (c.status == s && (status == null || status == s)) c,
    ];
    return [
      if (states.length > 1)
        FilterBar<CampaignStatus?>(
          value: status,
          onChanged: (s) => setState(() => _status = s),
          options: [
            (null, 'Toutes', campaigns.length),
            for (final s in states) (s, s.label, of(s)),
          ],
        ),
      for (final c in shown)
        _CampaignCard(key: ValueKey(c.id), store: store, campaign: c),
    ];
  }
}

class _CampaignCard extends StatelessWidget {
  const _CampaignCard({super.key, required this.store, required this.campaign});
  final AppStore store;
  final Campaign campaign;

  String get _detail {
    final c = campaign;
    final networks = switch (c.platforms.length) {
      0 => 'Réseau à choisir',
      1 => c.platforms.first.network.label,
      final n => '$n réseaux',
    };
    final when = c.status == CampaignStatus.completed
        ? 'terminée le ${day(c.completedAt ?? c.endsAt)}'
        : c.startsAt.isAfter(DateTime.now())
        ? 'dès le ${day(c.startsAt)}'
        : 'jusqu’au ${day(c.endsAt)}';
    return '$networks · $when';
  }

  Future<void> _delete(BuildContext context) async {
    if (!await confirm(
      context,
      title: 'Supprimer la campagne ?',
      text:
          '« ${_titleOf(campaign)} » et ses fichiers seront effacés. Rien '
          'n’a été payé.',
      yes: 'Supprimer',
      no: 'Garder',
      danger: true,
    )) {
      return;
    }
    try {
      await store.api.deleteCampaign(campaign.id);
      store.campaigns.load();
      store.refreshTodo();
      if (context.mounted) showVzToast(context, 'Campagne supprimée');
    } catch (e) {
      if (context.mounted) showVzToast(context, messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = campaign;
    final step = c.nextStep;
    void edit([int? at]) =>
        openCampaignForm(context, store, id: c.id, step: at ?? step);
    void again() => openCampaignForm(context, store, copyOf: c.id);
    void report() => store.go('/campaigns/${c.id}');
    final (String, ButtonKind, VoidCallback)? action = c.isToPay
        ? ('Payer ${formatFcfa(c.budget)}', ButtonKind.primary, () => edit(5))
        : switch (c.status) {
            CampaignStatus.draft => (
              'Reprendre à l’étape $step sur 5',
              ButtonKind.outline,
              edit,
            ),
            CampaignStatus.rejected =>
              c.copyId == null
                  ? ('Corriger et renvoyer', ButtonKind.primary, again)
                  : null,
            CampaignStatus.completed => ('Refaire', ButtonKind.outline, again),
            _ => ('Rapport', ButtonKind.outline, report),
          };
    return Panel(
      title: _titleOf(c),
      trailing: Pill(c.status.label, tone: c.status.tone),
      onTap: c.editable ? null : report,
      children: [
        Hint(_detail),
        if (c.status == CampaignStatus.rejected) ...[
          if (c.statusReason != null)
            Note(c.statusReason!, tone: PillTone.refused),
          if (c.copyId != null)
            const Hint('Déjà corrigée dans une nouvelle campagne')
          else if (c.funded)
            const Hint('Budget rendu sur ton solde'),
        ] else if (c.isToPay)
          const Hint('Elle commence après le paiement.')
        else if (c.status == CampaignStatus.review)
          const Hint('Payée, l’équipe la vérifie.')
        else if (c.status != CampaignStatus.draft) ...[
          Meter(c.used, label: 'Budget dépensé'),
          Text(
            [
              '${formatFcfa(c.spent)} sur ${formatFcfa(c.budget)}',
              '${count(c.verifiedViews)} vues',
            ].join(' · '),
            style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
          ),
        ],
        if (action != null || c.editable)
          Row(
            spacing: 10,
            children: [
              if (action != null)
                Expanded(
                  child: VzButton(
                    action.$1,
                    kind: action.$2,
                    height: 44,
                    onPressed: action.$3,
                  ),
                ),
              if (c.editable)
                ShadIconButton.ghost(
                  width: 44,
                  height: 44,
                  icon: Icon(
                    LucideIcons.trash2,
                    size: 19,
                    semanticLabel: 'Supprimer ${_titleOf(c)}',
                  ),
                  onPressed: () => _delete(context),
                ),
            ],
          ),
      ],
    );
  }
}

/// The live report: verified views, their cost and the posts behind them.
class CampaignReportScreen extends StatefulWidget {
  const CampaignReportScreen({
    super.key,
    required this.store,
    required this.id,
  });
  final AppStore store;
  final String id;

  @override
  State<CampaignReportScreen> createState() => _CampaignReportScreenState();
}

class _CampaignReportScreenState extends State<CampaignReportScreen> {
  late final _report = Loaded(() => store.api.campaignReport(widget.id))
    ..load();
  bool _busy = false;

  AppStore get store => widget.store;

  @override
  void dispose() {
    _report.dispose();
    super.dispose();
  }

  Future<void> _act(Future<void> Function() action, String done) async {
    setState(() => _busy = true);
    try {
      await action();
      await _report.load();
      store.campaigns.load();
      if (mounted) showVzToast(context, done);
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _addBudget(CampaignReport r) async {
    final done = await openSheet<String>(
      context,
      title: 'Ajouter du budget',
      child: _TopUpForm(store: store, report: r),
    );
    if (done == null) return;
    _report.load();
    store.campaigns.load();
    store.money.load();
    if (mounted) showVzToast(context, done);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _report,
    builder: (context, _) {
      final r = _report.value;
      return Scaffold(
        appBar: AppBar(title: Text(r?.title ?? 'Rapport')),
        body: SafeArea(
          child: RefreshIndicator(
            onRefresh: _report.load,
            child: ListView(
              padding: pagePadding,
              children: r == null
                  ? [Waiting(error: _report.error, onRetry: _report.load)]
                  : _body(r),
            ),
          ),
        ),
      );
    },
  );

  List<Widget> _body(CampaignReport r) {
    final best = r.byNetwork.fold(1, (m, n) => n.views > m ? n.views : m);
    final left = r.budget - r.spent - r.refunded;
    return [
      if (r.status == CampaignStatus.review)
        Note(
          '${formatFcfa(r.budget)} sont en séquestre. L’équipe vérifie la '
          'campagne, puis les créateurs la voient. Tu reçois une '
          'notification.',
          title: 'Campagne payée',
          margin: const EdgeInsets.only(bottom: 12),
        ),
      if (r.status == CampaignStatus.paused)
        const Note(
          'Aucun nouveau créateur ne prend de tâche. Les publications déjà '
          'commencées continuent.',
          title: 'En pause',
          margin: EdgeInsets.only(bottom: 12),
        ),
      if (r.completedAt != null)
        Note(
          [
            'Terminée le ${stop(day(r.completedAt!))}',
            if (r.refunded > 0)
              '${formatFcfa(r.refunded)} non utilisés sont revenus sur ton '
                  'solde.',
          ].join(' '),
          tone: PillTone.paid,
          margin: const EdgeInsets.only(bottom: 12),
        ),
      DarkPanel(
        children: [
          Row(
            spacing: 8,
            children: [
              const VerifiedSeal(size: 44),
              const Expanded(child: Text('Vues vérifiées')),
              Pill(r.status.label, tone: r.status.tone),
            ],
          ),
          BigAmount(count(r.verifiedViews)),
          Text(
            [
              if (r.costPer1000 != null)
                '${formatFcfa(r.costPer1000!)} pour 1 000 vues',
              if (r.unbilledViews > 0)
                '${count(r.unbilledViews)} autres déclarées, non facturées',
              if (r.costPer1000 == null && r.unbilledViews == 0)
                'par l’équipe Viewzo',
            ].join(' · '),
            style: const TextStyle(fontSize: 13),
          ),
        ],
      ),
      Panel(
        title: 'Budget',
        children: [
          Meter(r.budget > 0 ? r.spent / r.budget : 0, label: 'Budget dépensé'),
          ValueRow('Dépensé', formatFcfa(r.spent)),
          if (r.running) ValueRow('Restant', formatFcfa(left)),
          ValueRow(
            'Publications',
            [
              plural(r.validated, 'validée'),
              if (r.toReview > 0) '${count(r.toReview)} en vérification',
            ].join(' · '),
          ),
          if (r.running) ...[
            const Hint('Ce qui n’est pas utilisé te revient à la fin.'),
            VzButton('Ajouter du budget', onPressed: () => _addBudget(r)),
          ],
        ],
      ),
      if (r.running || r.status == CampaignStatus.completed)
        Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Row(
            spacing: 10,
            children: [
              if (r.running)
                Expanded(
                  child: VzButton(
                    r.status == CampaignStatus.active
                        ? 'Mettre en pause'
                        : 'Reprendre',
                    kind: ButtonKind.outline,
                    busy: _busy,
                    onPressed: () => r.status == CampaignStatus.active
                        ? _act(
                            () => store.api.pauseCampaign(r.id),
                            'Campagne en pause',
                          )
                        : _act(
                            () => store.api.resumeCampaign(r.id),
                            'La campagne a repris',
                          ),
                  ),
                )
              else
                Expanded(
                  child: VzButton(
                    'Refaire',
                    onPressed: () =>
                        openCampaignForm(context, store, copyOf: r.id),
                  ),
                ),
              Expanded(
                child: VzButton(
                  'Partager',
                  icon: LucideIcons.share2,
                  kind: ButtonKind.outline,
                  onPressed: () => openSheet<void>(
                    context,
                    title: 'Partager le rapport',
                    child: _ShareForm(store: store, report: r),
                  ),
                ),
              ),
            ],
          ),
        ),
      if (r.byNetwork.isNotEmpty)
        Panel(
          title: 'Par réseau',
          children: [
            for (final n in r.byNetwork)
              Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 6,
                children: [
                  ValueRow(n.network.label, '${count(n.views)} vues'),
                  Meter(n.views / best, label: n.network.label),
                ],
              ),
          ],
        ),
      const SectionTitle('Publications'),
      if (r.gallery.isEmpty)
        const EmptyPanel(
          icon: LucideIcons.image,
          title: 'Pas encore de publication validée',
          text: 'Elles arrivent ici dès que l’équipe a vérifié leurs vues.',
        )
      else
        for (final p in r.gallery) _post(p),
    ];
  }

  Widget _post(CampaignPost p) => Panel(
    children: [
      Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 14,
        children: [
          if (p.imageUrl case final url?)
            Semantics(
              button: true,
              label: 'Ouvrir la capture des vues',
              child: GestureDetector(
                onTap: () => openLink(url),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.network(
                    url,
                    width: 72,
                    height: 96,
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) =>
                        const IconTile(LucideIcons.image),
                  ),
                ),
              ),
            )
          else
            const IconTile(LucideIcons.play),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 3,
              children: [
                Text(
                  [
                    p.network.label,
                    if (p.handle != null) p.handle!.replaceFirst('@', ''),
                  ].join(' · '),
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                VerifiedTag('${count(p.views)} vues vérifiées'),
                if (p.postUrl case final url?)
                  VzLink('Voir la publication', onTap: () => openLink(url)),
                if (p.canDispute)
                  VzLink(
                    'Contester',
                    onTap: () async {
                      final sent = await openDispute(
                        context,
                        store: store,
                        postId: p.id,
                        prompt: 'Qu’est-ce qui ne respecte pas tes consignes ?',
                      );
                      if (sent) _report.load();
                    },
                  ),
              ],
            ),
          ),
        ],
      ),
      if (p.dispute case final dispute?) DisputeNote(dispute: dispute),
    ],
  );
}

const _quickTopUps = [10000, 25000, 50000];

/// More money for a campaign that runs, taken from the wallet.
class _TopUpForm extends StatefulWidget {
  const _TopUpForm({required this.store, required this.report});
  final AppStore store;
  final CampaignReport report;

  @override
  State<_TopUpForm> createState() => _TopUpFormState();
}

class _TopUpFormState extends State<_TopUpForm> with SendState {
  final _amount = TextEditingController(text: '25000');

  int get _typed => int.tryParse(_amount.text) ?? 0;

  @override
  void initState() {
    super.initState();
    widget.store.money.load();
  }

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.store.api.addCampaignBudget(widget.report.id, _typed);
      if (mounted) {
        Navigator.pop(context, '${formatFcfa(_typed)} ajoutés à la campagne');
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.store.money,
    builder: (context, _) {
      final available = widget.store.money.value?.wallet.available;
      final short = available != null && _typed > available;
      final cost = widget.report.costPer1000;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          Hint(
            '« ${widget.report.title} » continue tout de suite, sans '
            'nouvelle vérification.',
          ),
          Field(
            'Montant',
            child: AmountInput(
              key: const Key('amount'),
              controller: _amount,
              onChanged: () => setState(() {}),
            ),
          ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final q in _quickTopUps)
                Choice(
                  count(q),
                  selected: _typed == q,
                  onTap: () => setState(() => _amount.text = '$q'),
                ),
            ],
          ),
          if (cost != null && cost > 0 && _typed > 0)
            ValueRow(
              'Au prix d’aujourd’hui',
              '≈ ${count((_typed * 1000 / cost).round())} vues',
            ),
          if (available != null) ValueRow('Ton solde', formatFcfa(available)),
          if (error != null) ErrorNote(error),
          if (short) ...[
            Note(
              'Il manque ${formatFcfa(_typed - available)} sur ton solde.',
              tone: PillTone.pending,
            ),
            VzButton(
              'Recharger',
              onPressed: () => openDeposit(
                context,
                widget.store,
                wanted: _typed - available,
              ),
            ),
          ] else
            VzButton(
              _typed >= minTopUp
                  ? 'Ajouter ${formatFcfa(_typed)}'
                  : 'Minimum ${formatFcfa(minTopUp)}',
              busy: busy,
              onPressed: available != null && _typed >= minTopUp
                  ? _submit
                  : null,
            ),
        ],
      );
    },
  );
}

/// A link to the report for someone without an account.
class _ShareForm extends StatefulWidget {
  const _ShareForm({required this.store, required this.report});
  final AppStore store;
  final CampaignReport report;

  @override
  State<_ShareForm> createState() => _ShareFormState();
}

class _ShareFormState extends State<_ShareForm> {
  bool _amounts = false;
  ({String url, DateTime until})? _link;
  String? _error;

  @override
  void initState() {
    super.initState();
    _ask();
  }

  Future<void> _ask() async {
    final amounts = _amounts;
    try {
      final link = await widget.store.api.shareReport(
        widget.report.id,
        amounts: amounts,
      );
      // The switch may have moved since.
      if (mounted && amounts == _amounts) setState(() => _link = link);
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final link = _link;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        const Hint(
          'Pour ton associé ou ton client. Toute personne qui a le lien voit '
          'les résultats, sans compte Viewzo.',
        ),
        SwitchRow(
          title: 'Montrer les montants',
          hint: 'Budget, dépenses et coût des vues',
          value: _amounts,
          onChanged: (on) {
            // The link of before must not be sent.
            setState(() {
              _amounts = on;
              _link = null;
              _error = null;
            });
            _ask();
          },
        ),
        if (_error != null) ErrorNote(_error),
        VzButton(
          'Envoyer le lien',
          icon: LucideIcons.share2,
          onPressed: link == null
              ? null
              : () => shareText(
                  'Rapport de la campagne « ${widget.report.title} » : '
                  '${link.url}',
                ),
        ),
        VzButton(
          'Copier le lien',
          icon: LucideIcons.copy,
          kind: ButtonKind.outline,
          onPressed: link == null
              ? null
              : () async {
                  await Clipboard.setData(ClipboardData(text: link.url));
                  if (context.mounted) showVzToast(context, 'Lien copié');
                },
        ),
        if (link != null)
          Hint(
            'Le lien marche jusqu’au ${stop(day(link.until))}',
            center: true,
          ),
      ],
    );
  }
}
