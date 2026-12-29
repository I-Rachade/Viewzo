import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../market_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'live_parts.dart' show OnAir;
import 'market_parts.dart';
import 'market_screen.dart';

/// Turns the reminder of a live on or off; returns the lives reminded now.
Future<Set<String>> toggleReminder(
  BuildContext context,
  AppStore store,
  MarketLive live,
  Set<String> reminded,
) async {
  final on = reminded.contains(live.id);
  try {
    on
        ? await store.api.forgetLive(live.id)
        : await store.api.remindLive(live.id);
    if (context.mounted) {
      showVzToast(
        context,
        on ? 'Rappel enlevé' : 'Tu reçois une notification au début du live',
      );
    }
    return on ? ({...reminded}..remove(live.id)) : {...reminded, live.id};
  } catch (e) {
    if (context.mounted) showVzToast(context, marketMessage(e));
    return reminded;
  }
}

/// The lives of the Marché: on now, then each day to come.
class MarketLivesScreen extends StatefulWidget {
  const MarketLivesScreen({super.key, required this.store, this.live});
  final AppStore store;

  /// The live a link is about: it comes first.
  final String? live;

  @override
  State<MarketLivesScreen> createState() => _MarketLivesScreenState();
}

class _MarketLivesScreenState extends State<MarketLivesScreen> {
  late final _data = Loaded(widget.store.api.marketLives)..load();
  Set<String> _reminded = {};

  @override
  void initState() {
    super.initState();
    widget.store.api.liveReminders().then((ids) {
      if (mounted) setState(() => _reminded = ids.toSet());
    }, onError: (_) {});
  }

  @override
  void dispose() {
    _data.dispose();
    super.dispose();
  }

  Future<void> _remind(MarketLive live) async {
    final now = await toggleReminder(context, widget.store, live, _reminded);
    if (mounted) setState(() => _reminded = now);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Les lives du Marché')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: _data,
        builder: (context, _) {
          final data = _data.value;
          return RefreshIndicator(
            onRefresh: _data.load,
            child: ListView(
              padding: pagePadding,
              children: data == null
                  ? [Waiting(error: _data.error, onRetry: _data.load)]
                  : _lives(data),
            ),
          );
        },
      ),
    ),
  );

  List<Widget> _lives(LiveProgramme data) {
    final all = [...data.live, ...data.upcoming];
    if (all.isEmpty) {
      return const [
        EmptyPanel(
          icon: LucideIcons.radio,
          title: 'Aucun live prévu',
          text: 'Les prochains lives des boutiques s’affichent ici.',
        ),
      ];
    }
    final first = all.where((l) => l.id == widget.live).firstOrNull;
    final days = <String, List<MarketLive>>{};
    for (final l in data.upcoming) {
      if (l != first) days.putIfAbsent(nearDay(l.at), () => []).add(l);
    }
    final now = [
      for (final l in data.live)
        if (l != first) l,
    ];
    return [
      if (first != null) _card(first),
      if (now.isNotEmpty) const SectionTitle('En direct maintenant'),
      for (final l in now) _card(l),
      for (final MapEntry(key: day, value: lives) in days.entries) ...[
        SectionTitle(capital(day)),
        for (final l in lives) _card(l),
      ],
    ];
  }

  Widget _card(MarketLive l) {
    final reminded = _reminded.contains(l.id);
    return Panel(
      border: l.live ? VzColors.coral : null,
      children: [
        Row(
          spacing: 12,
          children: [
            ShopThumb(l.shop.logoUrl, round: true),
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => openMarketShop(context, widget.store, l.shop.slug),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l.title,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    Hint(
                      [
                        l.shop.name,
                        if (l.byCreator) 'avec ${l.hostName ?? 'un créateur'}',
                      ].join(', '),
                    ),
                  ],
                ),
              ),
            ),
            if (!l.live) Pill(hour(l.at)),
          ],
        ),
        if (l.live) OnAir(viewers: l.viewers),
        if (l.products.isNotEmpty)
          SizedBox(
            height: 110 + MediaQuery.textScalerOf(context).scale(42),
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: l.products.length,
              separatorBuilder: (_, _) => const SizedBox(width: 10),
              itemBuilder: (context, i) => _product(l, l.products[i]),
            ),
          ),
        if (l.live)
          VzButton(
            'Regarder sur TikTok',
            kind: ButtonKind.coral,
            onPressed: () => openLink(l.tiktokUrl),
          )
        else
          VzButton(
            reminded ? 'Rappel prêt' : 'Me rappeler',
            icon: reminded ? LucideIcons.check : LucideIcons.bell,
            kind: ButtonKind.outline,
            onPressed: () => _remind(l),
          ),
      ],
    );
  }

  Widget _product(MarketLive l, MarketProduct p) => Semantics(
    button: true,
    child: GestureDetector(
      onTap: () =>
          openMarketProduct(context, widget.store, p.id, sessionId: l.id),
      child: SizedBox(
        width: 104,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ShopThumb(p.images.firstOrNull, size: 104),
            const SizedBox(height: 6),
            Text(
              p.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 13),
            ),
            Text(
              formatFcfa(p.price),
              maxLines: 1,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
            ),
          ],
        ),
      ),
    ),
  );
}
