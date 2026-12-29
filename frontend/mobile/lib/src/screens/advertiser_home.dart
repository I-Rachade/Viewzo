import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../campaign_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';
import 'campaign_form_screen.dart';
import 'creator_home.dart' show MorePanel;
import 'home_head.dart';
import 'todo_rows.dart';
import 'wallet_screen.dart';

/// The advertiser's home: the campaign that runs, what to do now, the
/// balance. Before the first campaign, three ready ones.
class AdvertiserHome extends StatefulWidget {
  const AdvertiserHome({super.key, required this.store});
  final AppStore store;

  @override
  State<AdvertiserHome> createState() => _AdvertiserHomeState();
}

class _AdvertiserHomeState extends State<AdvertiserHome> {
  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.openHome();
  }

  Future<void> _refresh() async {
    store.refreshTodo();
    await Future.wait([
      store.campaigns.load(),
      store.money.load(),
      if (store.marketOn) store.shop.load(),
    ]);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      store,
      store.campaigns,
      store.money,
      store.shop,
      store.todo,
      store.unread,
    ]),
    builder: (context, _) {
      final campaigns = store.campaigns.value;
      final shop = store.shop.value;
      final started =
          campaigns == null ||
          campaigns.isNotEmpty ||
          (shop != null &&
              (shop.orders.isNotEmpty || (shop.lives ?? const []).isNotEmpty));
      final name = store.user.firstName;
      return TabPage(
        onRefresh: _refresh,
        head: HomeHead(
          store: store,
          title: [started ? 'Bonjour' : 'Bienvenue', ?name].join(' '),
        ),
        children: [
          FirstNamePanel(store: store),
          if (campaigns == null)
            Waiting(error: store.campaigns.error, onRetry: _refresh)
          else if (started)
            ..._home(context, campaigns)
          else
            ..._start(context),
        ],
      );
    },
  );

  List<Widget> _home(BuildContext context, List<Campaign> campaigns) {
    // The one that brings the most; the others are a tap away.
    final running = [
      for (final c in campaigns)
        if (c.status == CampaignStatus.active) c,
    ]..sort((a, b) => b.verifiedViews - a.verifiedViews);
    final money = store.money.value;
    return [
      Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: VzButton(
          'Créer une campagne',
          icon: LucideIcons.plus,
          kind: ButtonKind.coral,
          onPressed: () => store.go('/campaigns/new'),
        ),
      ),
      if (running.firstOrNull case final main?)
        CampaignProgress(
          campaign: main,
          onTap: () => store.go('/campaigns/${main.id}'),
        ),
      TodoPanel(store: store),
      if (money != null)
        Panel(
          children: [
            Row(
              spacing: 10,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Hint('Solde'),
                      Text(
                        formatFcfa(money.wallet.available),
                        style: ShadTheme.of(context).textTheme.h4,
                      ),
                    ],
                  ),
                ),
                VzButton.small(
                  'Recharger',
                  onPressed: () => openDeposit(context, store),
                ),
              ],
            ),
          ],
        ),
      MorePanel(store: store),
    ];
  }

  List<Widget> _start(BuildContext context) => [
    const Padding(
      padding: EdgeInsets.only(bottom: 14),
      child: Text('Choisis un modèle. Tu pourras tout changer.'),
    ),
    for (final m in CampaignModel.values)
      Panel(
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 12,
            children: [
              IconTile(m.icon),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 2,
                  children: [
                    Text(m.title, style: ShadTheme.of(context).textTheme.h4),
                    Hint(m.text),
                  ],
                ),
              ),
            ],
          ),
          Row(
            spacing: 10,
            children: [
              Expanded(
                child: Text(
                  formatFcfa(m.budget),
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
              Text(
                '≈ ${count(m.views)} vues',
                style: TextStyle(
                  fontWeight: FontWeight.w700,
                  color: moneyColor(context),
                ),
              ),
            ],
          ),
          VzButton(
            'Choisir ce modèle',
            kind: ButtonKind.outline,
            onPressed: () => openCampaignForm(context, store, model: m),
          ),
        ],
      ),
    const Note(
      'Il reste en séquestre et ne part que pour des vues vérifiées. Le '
      'reste te revient.',
      title: 'Ton argent est protégé',
      icon: LucideIcons.lock,
      tone: PillTone.paid,
      margin: EdgeInsets.only(bottom: 12),
    ),
    VzButton(
      'Partir de zéro',
      kind: ButtonKind.outline,
      onPressed: () => store.go('/campaigns/new'),
    ),
    const SizedBox(height: 14),
    TodoPanel(store: store),
    MorePanel(store: store),
  ];
}

/// A campaign that runs: its views, their price and what is spent.
class CampaignProgress extends StatelessWidget {
  const CampaignProgress({super.key, required this.campaign, this.onTap});
  final Campaign campaign;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final cost = campaign.costPer1000;
    return Panel(
      title: campaign.title,
      trailing: Pill(campaign.status.label, tone: campaign.status.tone),
      onTap: onTap,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          spacing: 10,
          children: [
            Expanded(
              child: BigAmount(
                '${count(campaign.verifiedViews)} vues',
                size: 24,
                color: ShadTheme.of(context).colorScheme.foreground,
              ),
            ),
            if (cost != null)
              Flexible(child: Hint('${formatFcfa(cost)} pour 1 000 vues')),
          ],
        ),
        Meter(campaign.used, label: 'Budget dépensé'),
        Row(
          spacing: 10,
          children: [
            Expanded(child: Hint('${count(campaign.spent)} F dépensés')),
            Hint('sur ${count(campaign.budget)} F'),
          ],
        ),
      ],
    );
  }
}
