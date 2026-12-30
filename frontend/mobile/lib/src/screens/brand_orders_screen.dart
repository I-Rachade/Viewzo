import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../brand_order_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

PillTone _tone(BrandOrderStatus s) => switch (s) {
  BrandOrderStatus.active || BrandOrderStatus.completed => PillTone.paid,
  BrandOrderStatus.review || BrandOrderStatus.toPay => PillTone.pending,
  BrandOrderStatus.rejected || BrandOrderStatus.cancelled => PillTone.refused,
  BrandOrderStatus.draft => PillTone.neutral,
};

String _network(String n) => switch (n) {
  'TIKTOK' => 'TikTok',
  'INSTAGRAM' => 'Instagram',
  'FACEBOOK' => 'Facebook',
  'WHATSAPP_STATUS' => 'WhatsApp Statut',
  _ => n,
};

/// The brand's account orders. Ordering and paying happen on the site; the
/// app follows them.
class BrandOrdersScreen extends StatefulWidget {
  const BrandOrdersScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<BrandOrdersScreen> createState() => _BrandOrdersScreenState();
}

class _BrandOrdersScreenState extends State<BrandOrdersScreen> {
  late final _orders = Loaded(widget.store.api.brandOrders)..load();

  @override
  void dispose() {
    _orders.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _orders,
    builder: (context, _) {
      final orders = _orders.value;
      return Scaffold(
        appBar: AppBar(title: const Text('Comptes marque')),
        body: SafeArea(
          child: RefreshIndicator(
            onRefresh: _orders.load,
            child: ListView(
              padding: pagePadding,
              children: [
                const Note(
                  'Des créateurs Viewzo ouvrent et animent des comptes à '
                  'votre marque. La commande et le paiement se font sur le '
                  'site.',
                  icon: LucideIcons.badgeCheck,
                ),
                const SizedBox(height: 12),
                VzButton(
                  'Commander sur le site',
                  icon: LucideIcons.externalLink,
                  onPressed: () => openSite('/comptes-marque/commander'),
                ),
                const SizedBox(height: 16),
                if (orders == null)
                  Waiting(error: _orders.error, onRetry: _orders.load)
                else if (orders.isEmpty)
                  const EmptyPanel(
                    icon: LucideIcons.users,
                    title: 'Aucune commande',
                    text: 'Vos commandes de comptes marque apparaîtront ici.',
                  )
                else
                  RowPanel(
                    children: [
                      for (final o in orders)
                        RowItem(
                          icon: LucideIcons.users,
                          tone: _tone(o.status),
                          title: '${o.brandName} · ${_network(o.network)}',
                          subtitle:
                              '${plural(o.quantity, 'compte')} · '
                              '${formatFcfa(o.total)}',
                          trailing: Pill(o.status.label, tone: _tone(o.status)),
                          onTap: () => o.status.onSite
                              ? openSite('/comptes-marque/commander?id=${o.id}')
                              : Navigator.of(context).push(
                                  MaterialPageRoute(
                                    builder: (_) => BrandOrderScreen(
                                      store: widget.store,
                                      id: o.id,
                                    ),
                                  ),
                                ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ),
      );
    },
  );
}

/// One order: places taken, money held for the creators, invoices.
class BrandOrderScreen extends StatefulWidget {
  const BrandOrderScreen({super.key, required this.store, required this.id});
  final AppStore store;
  final String id;

  @override
  State<BrandOrderScreen> createState() => _BrandOrderScreenState();
}

class _BrandOrderScreenState extends State<BrandOrderScreen> {
  late final _order = Loaded(() => widget.store.api.brandOrder(widget.id))
    ..load();

  @override
  void dispose() {
    _order.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _order,
    builder: (context, _) {
      final o = _order.value;
      return Scaffold(
        appBar: AppBar(title: Text(o?.code ?? 'Commande')),
        body: SafeArea(
          child: RefreshIndicator(
            onRefresh: _order.load,
            child: ListView(
              padding: pagePadding,
              children: o == null
                  ? [Waiting(error: _order.error, onRetry: _order.load)]
                  : _body(o),
            ),
          ),
        ),
      );
    },
  );

  List<Widget> _body(BrandOrder o) => [
    Panel(
      title: '${o.brandName} · ${_network(o.network)}',
      trailing: Pill(o.status.label, tone: _tone(o.status)),
      children: [
        ValueRow('Formule', brandPlanLabels[o.plan] ?? o.plan),
        ValueRow('Durée', plural(o.months, 'mois', 'mois')),
        ValueRow('Villes', o.cities.join(', ')),
        if (o.niche.isNotEmpty) ValueRow('Thème', o.niche),
      ],
    ),
    if (o.statusReason case final reason?
        when o.status == BrandOrderStatus.rejected)
      Note(reason, title: 'Raison du refus', tone: PillTone.refused),
    if (o.status == BrandOrderStatus.review)
      const Note(
        'L’équipe vérifie la commande. Les créateurs la verront dès '
        'qu’elle est validée.',
        icon: LucideIcons.clock,
        tone: PillTone.pending,
      ),
    Panel(
      title: 'Places',
      children: [
        ValueRow('Comptes commandés', count(o.quantity)),
        ValueRow('Pris par un créateur', count(o.assigned)),
        ValueRow('Encore libres', count(o.remaining)),
      ],
    ),
    Panel(
      title: 'Argent',
      children: [
        ValueRow('Total payé (hors taxes)', formatFcfa(o.funded ? o.total : 0)),
        ValueRow('En séquestre', formatFcfa(o.held)),
        ValueRow('Versé aux créateurs', formatFcfa(o.spent)),
        if (o.refunded > 0) ValueRow('Remboursé', formatFcfa(o.refunded)),
      ],
    ),
    if (o.profiles.any((p) => p.isNotEmpty))
      Panel(
        title: 'Profils',
        children: [
          for (final p in o.profiles)
            if (p.isNotEmpty) ValueRow(p, ''),
        ],
      ),
    if (o.invoices.isNotEmpty)
      RowPanel(
        children: [
          for (final i in o.invoices)
            RowItem(
              icon: LucideIcons.fileText,
              title: 'Facture ${i.number}',
              subtitle: '${day(i.issuedAt)} · ${formatFcfa(i.amount)}',
              trailing: const Icon(LucideIcons.externalLink, size: 16),
              onTap: () => openSite('/comptes-marque/facture/${i.number}'),
            ),
        ],
      ),
  ];
}
