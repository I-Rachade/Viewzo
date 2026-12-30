import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../brand_measure_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

/// Comptes marque, step 74: the creator sees the earnings of their brand
/// posts move, refreshed every hour, then fixed at day 30.
class BrandEarningsScreen extends StatefulWidget {
  const BrandEarningsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<BrandEarningsScreen> createState() => _BrandEarningsScreenState();
}

class _BrandEarningsScreenState extends State<BrandEarningsScreen> {
  BrandEarnings? _data;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final data = await widget.store.api.brandEarnings();
      if (!mounted) return;
      setState(() {
        _data = data;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _data;
    return Scaffold(
      appBar: AppBar(title: const Text('Gains comptes marque')),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            padding: pagePadding,
            children: d == null
                ? [Waiting(error: _error, onRetry: _load)]
                : [
                    DarkPanel(
                      children: [
                        const Text('Déjà crédité'),
                        Text(
                          formatFcfa(d.credited),
                          style: const TextStyle(
                            fontFamily: 'Sora',
                            fontWeight: FontWeight.w800,
                            fontSize: 28,
                            color: Colors.white,
                          ),
                        ),
                        Text(
                          '+${formatFcfa(d.estimated)} encore estimés · '
                          '${ago(d.refreshedAt)}',
                          style: const TextStyle(fontSize: 13),
                        ),
                      ],
                    ),
                    const Hint(
                      'Chaque publication rapporte sa paie, puis un bonus pour '
                      'ses vues vérifiées pendant 30 jours. En retard, la '
                      'publication est payée moitié prix.',
                    ),
                    const SizedBox(height: 12),
                    const SectionTitle('Mes publications'),
                    if (d.posts.isEmpty)
                      const EmptyPanel(
                        icon: LucideIcons.megaphone,
                        title: 'Pas encore de publication',
                        text:
                            'Tes gains arrivent ici dès ta première '
                            'publication pour une marque.',
                      )
                    else
                      RowPanel(
                        children: [for (final p in d.posts) _PostRow(p)],
                      ),
                  ],
          ),
        ),
      ),
    );
  }
}

class _PostRow extends StatelessWidget {
  const _PostRow(this.p);
  final BrandEarningPost p;

  @override
  Widget build(BuildContext context) {
    final amount = p.running && p.estimated != null ? p.estimated! : p.earned;
    final tone = switch (p.status) {
      'PAID' => PillTone.paid,
      'REJECTED' => PillTone.refused,
      _ when p.checkResult == 'RED' => PillTone.refused,
      _ when p.checkResult == 'ORANGE' => PillTone.pending,
      _ => PillTone.neutral,
    };
    // A published post waiting for the check says what the check found.
    final label = p.status == 'PUBLISHED' && p.checkResult == 'RED'
        ? 'À corriger'
        : p.status == 'PUBLISHED' && p.checkResult == 'ORANGE'
        ? 'En contrôle'
        : p.statusLabel;
    final detail = [
      day(p.publishedAt),
      '${count(p.views)} vues',
      if (p.late) 'en retard',
      if (p.running && p.countsUntil != null) 'jusqu’au ${day(p.countsUntil!)}',
      if (p.statusReason != null) p.statusReason!,
    ].join(' · ');
    return RowItem(
      icon: LucideIcons.play,
      tone: tone,
      title: '@${p.handle ?? '–'} · ${p.network.label}',
      subtitle: detail,
      trailing: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.end,
        spacing: 4,
        children: [
          Text(
            p.running ? '≈ ${formatFcfa(amount)}' : formatFcfa(amount),
            style: TextStyle(
              fontWeight: FontWeight.w700,
              color: moneyColor(context),
            ),
          ),
          Pill(label, tone: tone),
        ],
      ),
    );
  }
}
