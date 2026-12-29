import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../live_models.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'market_parts.dart';

// Pieces of a live shared by the shop and the creators.

/// How often a screen reads the live again while it runs.
const livePollEvery = Duration(seconds: 3);

PillTone liveTone(String status) => switch (status) {
  'PENDING_PAYMENT' || 'PENDING_REVIEW' => PillTone.pending,
  'ACTIVE' => PillTone.paid,
  'REJECTED' || 'CANCELLED' => PillTone.refused,
  _ => PillTone.neutral,
};

PillTone sessionTone(String status) => switch (status) {
  'INVITED' => PillTone.pending,
  'RUNNING' || 'WITHDRAWN' || 'MISSED' || 'CANCELLED' => PillTone.refused,
  'ACCEPTED' => PillTone.violet,
  _ => PillTone.neutral,
};

String liveMessage(Object e) => e is ApiException && e.code == 'MODULE_OFF'
    ? 'La vente en live n’est pas disponible pour le moment.'
    : messageOf(e);

/// Reads a live again and again while it runs, and runs its actions.
mixin LiveReader<W extends StatefulWidget> on State<W> {
  Timer? _timer;
  bool busy = false;
  String? error;

  /// Reads the live; tells how long to wait before the next time, or null.
  Future<Duration?> read();

  Future<void> reload() async {
    Duration? next;
    try {
      next = await read();
      error = null;
    } catch (e) {
      // What was read stays on screen.
      error = liveMessage(e);
      next = _timer == null ? null : livePollEvery;
    }
    if (!mounted) return;
    setState(() {});
    _timer?.cancel();
    _timer = next == null ? null : Timer(next, reload);
  }

  Future<bool> act(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
      await reload();
      return true;
    } catch (e) {
      if (mounted) setState(() => error = liveMessage(e));
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}

/// "● En direct · 42 min".
class OnAir extends StatelessWidget {
  const OnAir({super.key, this.since, this.viewers});
  final DateTime? since;
  final int? viewers;

  @override
  Widget build(BuildContext context) {
    final from = since;
    final n = from == null ? 0 : DateTime.now().difference(from).inMinutes;
    final text = [
      'En direct',
      if (from != null) n < 60 ? '$n min' : '${n ~/ 60} h ${n % 60}',
      if (viewers case final v?) plural(v, 'spectateur'),
    ].join(' · ');
    return Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 7,
      children: [
        const DecoratedBox(
          decoration: BoxDecoration(
            color: VzColors.coral,
            shape: BoxShape.circle,
          ),
          child: SizedBox.square(dimension: 9),
        ),
        Flexible(
          child: Text(
            text,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: toneColors(context, PillTone.refused).$2,
            ),
          ),
        ),
      ],
    );
  }
}

const _wants = {
  'achat': 'veut acheter',
  'question_prix': 'demande le prix',
  'question_produit': 'pose une question',
  'question_livraison': 'demande la livraison',
  'annulation': 'annule',
};

/// Two numbers side by side: the buyers, and what they should bring.
class LiveNumbers extends StatelessWidget {
  const LiveNumbers({super.key, required this.stats});
  final LiveStats stats;

  @override
  Widget build(BuildContext context) => IntrinsicHeight(
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        Expanded(child: NumberTile('Acheteurs', count(stats.interested))),
        Expanded(
          child: NumberTile('Ventes prévues', formatFcfa(stats.forecast)),
        ),
      ],
    ),
  );
}

class NumberTile extends StatelessWidget {
  const NumberTile(this.label, this.value, {super.key, this.hint});
  final String label;
  final String value;
  final String? hint;

  @override
  Widget build(BuildContext context) => Panel(
    padding: const EdgeInsets.all(14),
    gap: 3,
    children: [
      Hint(label),
      FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text(
          value,
          style: ShadTheme.of(context).textTheme.h3.copyWith(fontSize: 20),
        ),
      ),
      if (hint != null) Hint(hint!),
    ],
  );
}

/// The screen to keep under the eyes during a live: one buyer at a time and
/// what to say.
class DirectMode extends StatefulWidget {
  const DirectMode({
    super.key,
    required this.leads,
    required this.products,
    required this.stats,
  });
  final List<LiveLead> leads;
  final List<LiveProduct> products;
  final LiveStats stats;

  @override
  State<DirectMode> createState() => _DirectModeState();
}

class _DirectModeState extends State<DirectMode> {
  // Buyers already answered on this screen; a new comment brings one back.
  final _seen = <String>{};

  static String _key(LiveLead l) => '${l.id} ${l.lastAt}';

  @override
  Widget build(BuildContext context) {
    final first = DateTime(2000);
    final queue = [
      for (final l in widget.leads)
        if (l.status == 'NEW' && l.reply != null && !_seen.contains(_key(l))) l,
    ]..sort((a, b) => (a.lastAt ?? first).compareTo(b.lastAt ?? first));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LiveNumbers(stats: widget.stats),
        if (queue.isEmpty)
          const EmptyPanel(
            icon: LucideIcons.messageCircle,
            title: 'Personne n’attend de réponse',
            text:
                'Le prochain acheteur s’affiche ici, avec ce qu’il faut dire.',
          )
        else
          _buyer(queue),
        if (widget.products.isNotEmpty) LiveStock(products: widget.products),
      ],
    );
  }

  Widget _buyer(List<LiveLead> queue) {
    final lead = queue.first;
    final reply = lead.reply!;
    return Panel(
      border: VzColors.violet,
      title: lead.nickname,
      trailing: _wants[lead.intent] == null
          ? null
          : Pill(_wants[lead.intent]!, tone: PillTone.violet),
      children: [
        if (lead.comment case final said?)
          Text('« $said »', style: const TextStyle(fontSize: 16)),
        for (final item in lead.items) _item(item),
        Note('« $reply »', title: 'Dis :'),
        VzButton(
          'Copier la réponse',
          kind: ButtonKind.coral,
          icon: LucideIcons.copy,
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: reply));
            if (mounted) showVzToast(context, 'Réponse copiée');
          },
        ),
        VzButton(
          queue.length > 1
              ? 'Acheteur suivant (${queue.length - 1})'
              : 'Acheteur suivant',
          kind: ButtonKind.outline,
          onPressed: () => setState(() => _seen.add(_key(lead))),
        ),
      ],
    );
  }

  Widget _item(LeadItem item) {
    final product = widget.products
        .where((p) => p.id == item.productId)
        .firstOrNull;
    return Row(
      spacing: 12,
      children: [
        ShopThumb(product?.imageUrl),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${item.quantity > 1 ? '${item.quantity} × ' : ''}'
                '${item.label}',
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
              if (product?.left case final left?) Hint('$left en stock'),
            ],
          ),
        ),
        Text(
          item.unitPrice == null
              ? 'prix à dire'
              : formatFcfa(item.unitPrice! * item.quantity),
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ],
    );
  }
}

/// What is sold in the live, and what is left of it.
class LiveStock extends StatelessWidget {
  const LiveStock({super.key, required this.products});
  final List<LiveProduct> products;

  @override
  Widget build(BuildContext context) => RowPanel(
    title: 'Produits',
    children: [
      for (final p in products)
        RowItem(
          leading: ShopThumb(p.imageUrl),
          title: p.name,
          subtitle: switch (p.left) {
            null => 'Sans limite de stock',
            0 => 'Épuisé',
            final n => plural(n, 'restant'),
          },
          trailing: Text(
            formatFcfa(p.price),
            style: const TextStyle(fontWeight: FontWeight.w700),
          ),
        ),
    ],
  );
}
