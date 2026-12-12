import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api_client.dart';
import '../market_models.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'market_screen.dart';

const _weekdays = [
  'Lundi',
  'Mardi',
  'Mercredi',
  'Jeudi',
  'Vendredi',
  'Samedi',
  'Dimanche',
];
const _months = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

String _two(int n) => n.toString().padLeft(2, '0');

String liveHour(DateTime d) => '${_two(d.hour)}h${_two(d.minute)}';

/// "Aujourd'hui", "Demain" or "Samedi 19 décembre", in the phone's time.
String liveDay(DateTime d, [DateTime? now]) {
  final today = now ?? DateTime.now();
  final day = DateTime(d.year, d.month, d.day);
  final start = DateTime(today.year, today.month, today.day);
  final diff = day.difference(start).inDays;
  if (diff == 0) return 'Aujourd’hui';
  if (diff == 1) return 'Demain';
  return '${_weekdays[d.weekday - 1]} ${d.day} ${_months[d.month - 1]}';
}

Future<bool> _openTiktok(Uri uri) =>
    launchUrl(uri, mode: LaunchMode.externalApplication);

class _OnAir extends StatelessWidget {
  const _OnAir({this.viewers});
  final int? viewers;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(
      color: const Color(0xFFEF4444),
      borderRadius: BorderRadius.circular(99),
    ),
    child: Text(
      viewers == null ? '● En direct' : '● En direct · $viewers',
      style: const TextStyle(
        color: Colors.white,
        fontSize: 12,
        fontWeight: FontWeight.w800,
      ),
    ),
  );
}

/// "En direct" or the next live, on a shop or product page.
class LiveBannerTile extends StatelessWidget {
  const LiveBannerTile({
    super.key,
    required this.badge,
    required this.shopName,
    this.launch,
  });
  final LiveBadge badge;
  final String shopName;
  final Future<bool> Function(Uri)? launch;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return GestureDetector(
      onTap: () => (launch ?? _openTiktok)(Uri.parse(badge.tiktokUrl)),
      child: ShadCard(
        padding: const EdgeInsets.all(12),
        child: Row(
          spacing: 10,
          children: [
            if (badge.live)
              const _OnAir()
            else
              const Pill('Live', tone: PillTone.pending),
            Expanded(
              child: Text(
                badge.live
                    ? '$shopName est en live sur TikTok'
                    : 'Prochain live : ${liveDay(badge.at).toLowerCase()} '
                          'à ${liveHour(badge.at)}',
                style: theme.textTheme.small,
              ),
            ),
            const Icon(LucideIcons.chevronRight, size: 18),
          ],
        ),
      ),
    );
  }
}

/// One live of the programme: the shop, when, and the products to buy.
class LiveCardView extends StatelessWidget {
  const LiveCardView({
    super.key,
    required this.api,
    required this.live,
    required this.reminded,
    required this.onRemind,
    this.launch,
  });
  final ApiClient api;
  final MarketLive live;
  final bool reminded;
  final VoidCallback onRemind;
  final Future<bool> Function(Uri)? launch;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final l = live;
    return ShadCard(
      padding: const EdgeInsets.all(14),
      border: l.live
          ? ShadBorder.all(color: const Color(0xFFEF4444), width: 1.5)
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 10,
        children: [
          Row(
            spacing: 10,
            children: [
              ClipOval(
                child: SizedBox(
                  width: 40,
                  height: 40,
                  child: MarketImage(l.shop.logoUrl),
                ),
              ),
              Expanded(
                child: GestureDetector(
                  onTap: () => openMarketShop(context, api, l.shop.slug),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.shop.name,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.p.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        l.byCreator
                            ? 'Avec ${l.hostName ?? 'un créateur'} · '
                                  '@${l.tiktokUsername}'
                            : '@${l.tiktokUsername}',
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.muted.copyWith(fontSize: 12),
                      ),
                    ],
                  ),
                ),
              ),
              if (l.live)
                _OnAir(viewers: l.viewers)
              else
                Pill(liveHour(l.at), tone: PillTone.neutral),
            ],
          ),
          Text(l.title, style: theme.textTheme.large),
          if (l.products.isNotEmpty)
            SizedBox(
              height: 164,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: l.products.length,
                separatorBuilder: (_, _) => const SizedBox(width: 10),
                itemBuilder: (context, i) {
                  final p = l.products[i];
                  return GestureDetector(
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => MarketProductScreen(
                          api: api,
                          productId: p.id,
                          sessionId: l.id,
                        ),
                      ),
                    ),
                    child: SizedBox(
                      width: 104,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(10),
                            child: SizedBox(
                              width: 104,
                              height: 88,
                              child: MarketImage(p.images.firstOrNull),
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            p.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.small,
                          ),
                          Text(
                            formatFcfa(p.price),
                            style: theme.textTheme.small.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const Text(
                            'Acheter',
                            style: TextStyle(
                              color: VzColors.violet,
                              fontWeight: FontWeight.w800,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              ShadButton(
                size: ShadButtonSize.sm,
                onPressed: () =>
                    (launch ?? _openTiktok)(Uri.parse(l.tiktokUrl)),
                child: Text(l.live ? 'Regarder sur TikTok' : 'Compte TikTok'),
              ),
              if (!l.live)
                ShadButton.outline(
                  size: ShadButtonSize.sm,
                  onPressed: onRemind,
                  child: Text(reminded ? 'Rappel activé ✓' : 'Me rappeler'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The lives of the Marché: on now, then each day of the coming week.
class MarketLivesScreen extends StatefulWidget {
  const MarketLivesScreen({super.key, required this.api, this.launch});
  final ApiClient api;
  final Future<bool> Function(Uri)? launch;

  @override
  State<MarketLivesScreen> createState() => _MarketLivesScreenState();
}

class _MarketLivesScreenState extends State<MarketLivesScreen> {
  LiveProgramme? _data;
  Set<String> _reminded = {};
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final data = await widget.api.marketLives();
      final reminded = await widget.api.liveReminders().catchError(
        (_) => <String>[],
      );
      if (!mounted) return;
      setState(() {
        _data = data;
        _reminded = reminded.toSet();
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _toggle(MarketLive live) async {
    final on = _reminded.contains(live.id);
    setState(() {
      on ? _reminded.remove(live.id) : _reminded.add(live.id);
    });
    try {
      if (on) {
        await widget.api.forgetLive(live.id);
      } else {
        await widget.api.remindLive(live.id);
        if (mounted) {
          showVzToast(context, 'On te prévient 15 minutes avant');
        }
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        on ? _reminded.add(live.id) : _reminded.remove(live.id);
      });
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(marketMessage(e))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final data = _data;
    final days = <String, List<MarketLive>>{};
    for (final l in data?.upcoming ?? const <MarketLive>[]) {
      days.putIfAbsent(liveDay(l.at), () => []).add(l);
    }
    Widget card(MarketLive l) => Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: LiveCardView(
        api: widget.api,
        live: l,
        reminded: _reminded.contains(l.id),
        onRemind: () => _toggle(l),
        launch: widget.launch,
      ),
    );
    return Scaffold(
      appBar: AppBar(title: const Text('Les lives du Marché')),
      body: data == null
          ? (_error == null
                ? const SkeletonList()
                : Padding(
                    padding: const EdgeInsets.all(16),
                    child: ShadAlert.destructive(
                      icon: const Icon(LucideIcons.circleAlert),
                      title: Text(_error!),
                    ),
                  ))
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
                children: [
                  Text(
                    'Les boutiques vendent en direct sur TikTok. Regarde le '
                    'live, puis appuie sur « Acheter » : tu reçois un code '
                    'pour le WhatsApp du vendeur.',
                    style: theme.textTheme.muted,
                  ),
                  const SizedBox(height: 16),
                  Text('En direct maintenant', style: theme.textTheme.h4),
                  const SizedBox(height: 8),
                  if (data.live.isEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(
                        'Personne n’est en direct pour l’instant.',
                        style: theme.textTheme.muted,
                      ),
                    ),
                  for (final l in data.live) card(l),
                  for (final day in days.entries) ...[
                    const SizedBox(height: 8),
                    Text(day.key, style: theme.textTheme.h4),
                    const SizedBox(height: 8),
                    for (final l in day.value) card(l),
                  ],
                  if (data.live.isEmpty && data.upcoming.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Text(
                        'Aucun live prévu cette semaine.',
                        textAlign: TextAlign.center,
                        style: theme.textTheme.muted,
                      ),
                    ),
                ],
              ),
            ),
    );
  }
}
