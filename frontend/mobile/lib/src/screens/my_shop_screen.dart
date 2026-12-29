import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart' show siteUrl;
import '../market_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/moment.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'live_booking_screens.dart';
import 'live_screen.dart';
import 'market_parts.dart';
import 'posts_screen.dart' show SendState;
import 'product_editor_screen.dart';
import 'shop_settings.dart';

enum _Part { orders, products, lives, settings }

/// "Ma boutique": the orders first, then the products, the lives and the
/// shop itself.
class MyShopTab extends StatefulWidget {
  const MyShopTab({super.key, required this.store});
  final AppStore store;

  @override
  State<MyShopTab> createState() => _MyShopTabState();
}

class _MyShopTabState extends State<MyShopTab> {
  _Part _part = _Part.orders;
  OrderState? _state;
  // The order or the product something is being done to.
  String? _busy;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.shop.ensure();
  }

  Future<void> _run(
    String id,
    Future<void> Function() action,
    String done,
  ) async {
    setState(() => _busy = id);
    try {
      await action();
      await store.shop.load();
      store.refreshTodo();
      if (mounted) showVzToast(context, done);
    } catch (e) {
      if (mounted) showVzToast(context, marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _edit([SellerProduct? product]) async {
    final shop = store.shop.value;
    if (shop == null) return;
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ProductEditorScreen(
          store: store,
          categories: shop.categories,
          product: product,
          open: shop.shop != null,
        ),
      ),
    );
    if (saved != true || !mounted) return;
    setState(() => _part = _Part.products);
    store.shop.load();
    showVzToast(context, 'Produit enregistré');
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([store, store.shop]),
    builder: (context, _) {
      final data = store.shop.value;
      final shop = data?.shop;
      return TabPage(
        onRefresh: store.shop.load,
        head: TabHead(
          shop?.name ?? 'Ma boutique',
          actions: [
            if (shop != null) ...[
              IconButton(
                tooltip: 'Partager ma boutique',
                icon: const Icon(LucideIcons.share2, size: 20),
                onPressed: () =>
                    shareText('${shop.name} : $siteUrl/b/${shop.slug}'),
              ),
              IconButton(
                tooltip: 'Ajouter un produit',
                icon: const Icon(LucideIcons.plus, size: 22),
                onPressed: _edit,
              ),
            ],
          ],
        ),
        children: data == null
            ? [Waiting(error: store.shop.error, onRetry: store.shop.load)]
            : shop == null
            ? _opening()
            : _shop(data, shop),
      );
    },
  );

  List<Widget> _opening() => [
    const Note(
      'Une page à ton nom, tes produits sur le Marché, et un lien pour ta bio '
      'TikTok ou ton statut WhatsApp. C’est gratuit.',
      title: 'Ouvre ta boutique',
      icon: LucideIcons.store,
      margin: EdgeInsets.only(bottom: 14),
    ),
    ShopSettings(
      store: store,
      shop: null,
      onSaved: (_) {
        setState(() => _part = _Part.products);
        store.shop.load();
        store.refreshTodo();
      },
    ),
  ];

  List<Widget> _shop(Shop data, OwnShop shop) {
    final asked = data.questions.where((q) => q.answer == null).length;
    final coming = data.lives?.where(_isComing).length ?? 0;
    return [
      if (shop.suspended)
        Note(
          '${stop(shop.suspendReason ?? '')} Elle n’apparaît plus sur le '
          'Marché.',
          title: 'Boutique suspendue par l’équipe',
          tone: PillTone.refused,
          margin: const EdgeInsets.only(bottom: 14),
        ),
      if (asked > 0)
        RowPanel(
          children: [
            RowItem(
              icon: LucideIcons.messageCircle,
              tone: PillTone.pending,
              title: 'L’équipe attend ta réponse',
              subtitle: plural(asked, 'question'),
              onTap: () => store.go('/boutique/questions'),
            ),
          ],
        ),
      Segments<_Part>(
        options: [
          (
            _Part.orders,
            'Commandes',
            data.orders.where((o) => o.state == OrderState.toConfirm).length,
          ),
          (_Part.products, 'Produits', 0),
          (_Part.lives, 'Lives', coming),
          (_Part.settings, 'Réglages', 0),
        ],
        value: _part,
        onChanged: (p) => setState(() => _part = p),
      ),
      const SizedBox(height: 14),
      ...switch (_part) {
        _Part.orders => _orders(data, shop),
        _Part.products => _products(data),
        _Part.lives => _lives(data, shop),
        _Part.settings => [
          ShopSettings(
            key: ValueKey(shop.slug),
            store: store,
            shop: shop,
            onSaved: (_) => store.shop.load(),
          ),
        ],
      },
    ];
  }

  // --- Orders ---------------------------------------------------------------

  List<Widget> _orders(Shop data, OwnShop shop) {
    List<ShopOrder> by(OrderState s) => [
      for (final o in data.orders)
        if (o.state == s) o,
    ];
    final empty = data.products
        .where((p) => p.published && !p.hidden && p.stock == 0)
        .firstOrNull;
    if (data.orders.isEmpty) {
      return [
        EmptyPanel(
          icon: LucideIcons.shoppingBag,
          title: 'Aucune commande pour l’instant',
          text:
              'Partage ta boutique dans ta bio TikTok et ton statut WhatsApp. '
              'Chaque acheteur t’écrit avec un code, que tu retrouves ici.',
          action: data.products.isEmpty
              ? VzButton('Ajouter un produit', onPressed: _edit)
              : VzButton(
                  'Partager ma boutique',
                  onPressed: () =>
                      shareText('${shop.name} : $siteUrl/b/${shop.slug}'),
                ),
        ),
      ];
    }
    // What waits for the shop comes first.
    final state =
        _state ??
        OrderState.values.where((s) => by(s).isNotEmpty).firstOrNull ??
        OrderState.toConfirm;
    final list = by(state);
    return [
      FilterBar<OrderState>(
        options: [
          for (final s in OrderState.values)
            if (by(s).isNotEmpty || s == state) (s, s.filter, by(s).length),
        ],
        value: state,
        onChanged: (s) => setState(() => _state = s),
      ),
      if (list.isEmpty)
        const Padding(
          padding: EdgeInsets.all(20),
          child: Hint('Rien ici pour l’instant.', center: true),
        ),
      for (final o in list) _order(o, shop),
      if (empty != null)
        Note(
          'Il est encore visible sur le Marché.',
          title: '${empty.name} est épuisé',
          tone: PillTone.pending,
          icon: LucideIcons.triangleAlert,
          margin: const EdgeInsets.only(bottom: 14),
        ),
    ];
  }

  String? _chat(ShopOrder o, OwnShop shop) => o.buyerPhone == null
      ? null
      : whatsappLink(
          o.buyerPhone,
          'Bonjour${o.buyerName == null ? '' : ' ${o.buyerName}'}, ici '
          '${shop.name} pour ta commande ${o.code}.',
        );

  Widget _order(ShopOrder o, OwnShop shop) {
    final busy = _busy == o.id;
    return Panel(
      onTap: () => _details(o, shop),
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 12,
          children: [
            ShopThumb(o.imageUrl, size: 52),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 2,
                children: [
                  Row(
                    spacing: 8,
                    children: [
                      Expanded(
                        child: Text(
                          o.code,
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                      _statePill(o.state),
                    ],
                  ),
                  Text(
                    '${o.quantity > 1 ? '${o.quantity} × ' : ''}${o.name}'
                    '${o.variant == null ? '' : ', ${o.variant}'}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Hint(
                    [
                      ?o.buyerName,
                      if (o.state == OrderState.delivering &&
                          o.delivery?.courier != null)
                        'livreur ${o.delivery!.courier}',
                      formatFcfa(o.total),
                      nearDay(o.createdAt),
                    ].join(' · '),
                  ),
                ],
              ),
            ),
          ],
        ),
        switch (o.state) {
          OrderState.toConfirm => VzButton(
            'Confirmer la livraison',
            busy: busy,
            onPressed: () => _run(
              o.id,
              () => store.api.sendShopDelivery(o.id),
              'Livraison demandée à Zedeka',
            ),
          ),
          OrderState.whatsapp when _chat(o, shop) != null => VzButton(
            'Écrire sur WhatsApp',
            kind: ButtonKind.outline,
            icon: LucideIcons.messageCircle,
            onPressed: () => openLink(_chat(o, shop)!),
          ),
          OrderState.whatsapp => VzButton(
            'Marquer livrée',
            kind: ButtonKind.outline,
            busy: busy,
            onPressed: () => _set(o, 'DELIVERED', 'Commande livrée'),
          ),
          _ => const SizedBox.shrink(),
        },
      ],
    );
  }

  static Widget _statePill(OrderState s) => Pill(
    s.label,
    tone: switch (s) {
      OrderState.toConfirm => PillTone.pending,
      OrderState.delivering => PillTone.violet,
      OrderState.whatsapp => PillTone.neutral,
      OrderState.delivered => PillTone.paid,
      OrderState.cancelled => PillTone.refused,
    },
  );

  Future<void> _set(ShopOrder o, String state, String done) =>
      _run(o.id, () => store.api.setShopOrder(o.id, state), done);

  Future<void> _details(ShopOrder o, OwnShop shop) => openSheet<void>(
    context,
    title: 'Commande',
    child: Builder(
      builder: (context) {
        void then(VoidCallback action) {
          Navigator.pop(context);
          action();
        }

        final open =
            o.state == OrderState.toConfirm || o.state == OrderState.whatsapp;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 12,
          children: [
            CopyRow(
              text: o.code,
              hint: o.wantsDelivery
                  ? 'Le code de l’acheteur'
                  : 'Cherche ce code dans tes messages WhatsApp',
            ),
            if (o.delivery case final d?)
              Note(
                d.reason ??
                    (d.courier == null
                        ? 'Zedeka cherche un livreur.'
                        : 'Livreur : ${d.courier}'),
                title: d.label,
                icon: LucideIcons.truck,
              ),
            ValueRow(
              'Produit',
              '${o.quantity} × ${o.name}'
                  '${o.variant == null ? '' : ', ${o.variant}'}',
            ),
            if (o.buyerName case final name?) ValueRow('Acheteur', name),
            if (o.deliveryAddress case final where?) ValueRow('Adresse', where),
            if (o.delivery case final d?)
              ValueRow('Livraison, payée par l’acheteur', formatFcfa(d.fee)),
            ValueRow('Pour toi', formatFcfa(o.total)),
            if (_chat(o, shop) case final chat?)
              VzButton(
                'Écrire à l’acheteur',
                kind: ButtonKind.outline,
                icon: LucideIcons.messageCircle,
                onPressed: () => openLink(chat),
              ),
            if (open)
              VzButton(
                o.state == OrderState.toConfirm
                    ? 'Je l’ai livrée moi-même'
                    : 'Marquer livrée',
                kind: ButtonKind.outline,
                onPressed: () =>
                    then(() => _set(o, 'DELIVERED', 'Commande livrée')),
              ),
            if (o.canCancel)
              VzButton(
                'Annuler la livraison',
                kind: ButtonKind.danger,
                onPressed: () => then(() => _stopDelivery(o)),
              ),
            if (open)
              VzButton(
                'Annuler la commande',
                kind: ButtonKind.danger,
                onPressed: () => then(() => _cancel(o)),
              ),
            if (o.closedHere)
              VzButton(
                'Rouvrir la commande',
                kind: ButtonKind.outline,
                onPressed: () =>
                    then(() => _set(o, 'OPEN', 'Commande rouverte')),
              ),
          ],
        );
      },
    ),
  );

  Future<void> _cancel(ShopOrder o) async {
    if (await confirm(
      context,
      title: 'Annuler la commande ${o.code} ?',
      text: 'Préviens aussi l’acheteur. Tu pourras la rouvrir.',
      yes: 'Annuler la commande',
      no: 'Garder',
      danger: true,
    )) {
      await _set(o, 'CANCELLED', 'Commande annulée');
    }
  }

  Future<void> _stopDelivery(ShopOrder o) async {
    if (await confirm(
      context,
      title: 'Annuler la livraison de ${o.code} ?',
      text:
          'Le livreur Zedeka ne vient plus. La commande revient dans '
          '« À confirmer ».',
      yes: 'Annuler la livraison',
      no: 'Garder',
      danger: true,
    )) {
      await _run(
        o.id,
        () => store.api.cancelShopDelivery(o.id),
        'Livraison annulée',
      );
    }
  }

  // --- Products -------------------------------------------------------------

  List<Widget> _products(Shop data) {
    if (data.products.isEmpty) {
      return [
        EmptyPanel(
          icon: LucideIcons.camera,
          title: 'Aucun produit pour l’instant',
          text:
              'Une photo, un nom, un prix : ton premier produit est en ligne '
              'en une minute.',
          action: VzButton('Ajouter un produit', onPressed: _edit),
        ),
      ];
    }
    final online = data.products.where((p) => p.published).length;
    return [
      Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Hint(
          '${plural(online, 'produit')} en ligne sur ${data.products.length}',
        ),
      ),
      RowPanel(
        children: [
          for (final p in data.products)
            RowItem(
              leading: ShopThumb(p.images.firstOrNull?.url, size: 52),
              title: p.name,
              subtitle: [
                formatFcfa(p.price),
                if (p.stock case final left? when left > 0) '$left en stock',
                if (p.orders > 0) plural(p.orders, 'commande'),
              ].join(' · '),
              trailing: p.hidden
                  ? const Pill('Retiré', tone: PillTone.refused)
                  : !p.published
                  ? const Pill('Brouillon', tone: PillTone.neutral)
                  : p.stock == 0
                  ? const Pill('Épuisé', tone: PillTone.refused)
                  : const Pill('En ligne', tone: PillTone.paid),
              onTap: () => _product(p),
            ),
        ],
      ),
      VzButton(
        'Ajouter un produit',
        icon: LucideIcons.plus,
        kind: ButtonKind.outline,
        onPressed: _edit,
      ),
    ];
  }

  Future<void> _product(SellerProduct p) => openSheet<void>(
    context,
    title: p.name,
    child: Builder(
      builder: (context) {
        void then(VoidCallback action) {
          Navigator.pop(context);
          action();
        }

        Future<void> change(Map<String, dynamic> to, String done) =>
            _run(p.id, () => store.api.updateMarketProduct(p.id, to), done);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 12,
          children: [
            if (p.hidden)
              Note(
                p.hiddenReason ?? '',
                title: 'Retiré par l’équipe',
                tone: PillTone.refused,
              ),
            ValueRow('Vues', count(p.views)),
            ValueRow('Commandes', count(p.orders)),
            VzButton('Modifier', onPressed: () => then(() => _edit(p))),
            if (!p.hidden)
              VzButton(
                p.published ? 'Retirer du Marché' : 'Mettre en ligne',
                kind: ButtonKind.outline,
                onPressed: () => then(
                  () => change({
                    'published': !p.published,
                  }, p.published ? 'Retiré du Marché' : 'Produit en ligne'),
                ),
              ),
            if (p.stock != 0)
              VzButton(
                'Marquer épuisé',
                kind: ButtonKind.outline,
                onPressed: () =>
                    then(() => change({'stock': 0}, 'Produit marqué épuisé')),
              ),
            VzButton(
              'Supprimer',
              kind: ButtonKind.danger,
              onPressed: () => then(() => _remove(p)),
            ),
          ],
        );
      },
    ),
  );

  Future<void> _remove(SellerProduct p) async {
    if (await confirm(
      context,
      title: 'Supprimer « ${p.name} » ?',
      text:
          'Ses photos et sa page disparaissent. Les commandes déjà reçues '
          'restent.',
      yes: 'Supprimer',
      danger: true,
    )) {
      await _run(
        p.id,
        () => store.api.deleteMarketProduct(p.id),
        'Produit supprimé',
      );
    }
  }

  // --- Lives ----------------------------------------------------------------

  static const _coming = {'INVITED', 'ACCEPTED', 'RUNNING'};

  static bool _isComing(SellerLive l) =>
      l.sessions.any((s) => _coming.contains(s.status)) ||
      // Still open, no creator took it yet.
      {'PENDING_PAYMENT', 'PENDING_REVIEW', 'ACTIVE'}.contains(l.status);

  List<Widget> _lives(Shop data, OwnShop shop) {
    final lives = data.lives;
    if (lives == null) {
      return const [
        EmptyPanel(
          icon: LucideIcons.radio,
          title: 'La vente en live n’est pas encore ouverte',
          text: 'Elle arrive bientôt sur Viewzo.',
        ),
      ];
    }
    final onSale = [
      for (final p in data.products)
        if (p.published && p.active && !p.hidden) p,
    ];
    final past = [
      for (final l in lives)
        if (!_isComing(l)) l,
    ];
    Future<void> then(Widget screen) async {
      final made = await Navigator.of(context)
          .push<bool>(MaterialPageRoute(builder: (_) => screen));
      if (made == true) {
        store.shop.load();
        store.money.load();
      }
    }

    return [
      if (lives.isEmpty)
        const Note(
          'Il apparaît sur le Marché avec tes produits, et les acheteurs '
          'demandent un rappel.',
          title: 'Annonce ton prochain live',
          icon: LucideIcons.radio,
          margin: EdgeInsets.only(bottom: 14),
        ),
      for (final l in lives)
        if (_isComing(l)) _live(l),
      VzButton(
        'Annoncer mon live',
        icon: LucideIcons.radio,
        onPressed: () => then(
          ScheduleLiveScreen(store: store, shop: shop, products: onSale),
        ),
      ),
      const SizedBox(height: 10),
      VzButton(
        'Réserver un créateur',
        kind: ButtonKind.outline,
        onPressed: () =>
            then(BookCreatorScreen(store: store, products: onSale)),
      ),
      const SizedBox(height: 14),
      if (past.isNotEmpty) const SectionTitle('Déjà faits'),
      for (final l in past) _live(l),
    ];
  }

  static const _sessions = {
    'ACCEPTED': ('Prévu', PillTone.violet),
    'INVITED': ('Attend sa réponse', PillTone.pending),
    'RUNNING': ('En direct', PillTone.refused),
    'ENDED': ('Terminé', PillTone.neutral),
    'MISSED': ('Non fait', PillTone.refused),
    'WITHDRAWN': ('Retiré', PillTone.refused),
    'DECLINED': ('Refusé', PillTone.refused),
    'CANCELLED': ('Annulé', PillTone.refused),
  };

  Widget _live(SellerLive l) {
    final s = l.sessions.firstOrNull;
    final look = _sessions[s?.status];
    final at = s?.at ?? l.startsAt;
    final over = s != null && !_coming.contains(s.status);
    final running = l.sessions.any((s) => s.status == 'RUNNING');
    return Panel(
      border: running ? VzColors.coral : null,
      title: l.title,
      trailing: look == null ? null : Pill(look.$1, tone: look.$2),
      children: [
        Hint(
          [
            if (l.booking?.creator case final name?)
              'avec $name'
            else
              l.self ? 'ton live' : 'avec des créateurs',
            if (at != null) nearDayTime(at),
          ].map(capital).join(' · '),
        ),
        if (l.hiddenReason case final reason?)
          Note(
            reason,
            title: 'Retiré du programme par l’équipe',
            tone: PillTone.refused,
          ),
        if (l.booking case final b?)
          Text(
            [
              if (b.cost > 0)
                '${formatFcfa(b.cost)} payés au créateur'
              else if (l.cancellable)
                '${formatFcfa(b.price)} bloqués sur ton solde',
              if (s?.status == 'INVITED' && b.respondBy != null)
                'réponse avant ${nearDayTime(b.respondBy!)}',
              ?b.payoutReason,
              ?l.statusReason,
            ].join(' · '),
          ),
        if (over && s.orders + s.leads > 0)
          Text(
            '${plural(s.orders, 'commande')} (${formatFcfa(s.ordersTotal)}) · '
            '${plural(s.leads, 'acheteur')} en commentaire',
          )
        else if (s != null && s.reminders > 0)
          Text('${plural(s.reminders, 'rappel demandé', 'rappels demandés')}.'),
        VzButton(
          running
              ? 'Suivre le live'
              : _isComing(l)
              ? 'Ouvrir le live'
              : 'Voir les acheteurs',
          kind: running ? ButtonKind.coral : ButtonKind.outline,
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => LiveBoardScreen(store: store, liveId: l.id),
            ),
          ),
        ),
        if (_isComing(l))
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              if (s != null && l.public && l.hiddenReason == null)
                VzLink(
                  'Partager l’annonce',
                  onTap: () =>
                      shareText('${l.title} : $siteUrl/marche/lives/${s.id}'),
                ),
              if (l.cancellable)
                VzLink('Annuler', onTap: () => _cancelBooking(l))
              else
                VzLink(
                  l.public ? 'Cacher du Marché' : 'Montrer sur le Marché',
                  onTap: () => _run(
                    l.id,
                    () => store.api.setLivePublic(l.id, !l.public),
                    l.public ? 'Caché du Marché' : 'Visible sur le Marché',
                  ),
                ),
            ],
          ),
      ],
    );
  }

  Future<void> _cancelBooking(SellerLive l) async {
    final late =
        l.sessions.firstOrNull?.status == 'ACCEPTED' &&
        l.startsAt != null &&
        l.startsAt!.difference(DateTime.now()) < const Duration(hours: 24);
    if (await confirm(
      context,
      title: 'Annuler cette réservation ?',
      text: late
          ? 'Le live est dans moins de 24 heures : la moitié du prix revient '
                'au créateur.'
          : 'Tu es remboursé en entier.',
      yes: 'Annuler la réservation',
      no: 'Garder',
      danger: true,
    )) {
      await _run(
        l.id,
        () => store.api.cancelBooking(l.id),
        'Réservation annulée',
      );
      store.money.load();
    }
  }
}

/// "Annoncer mon live": the shop sells on its own TikTok account.
class ScheduleLiveScreen extends StatefulWidget {
  const ScheduleLiveScreen({
    super.key,
    required this.store,
    required this.shop,
    required this.products,
  });
  final AppStore store;
  final OwnShop shop;
  final List<SellerProduct> products;

  @override
  State<ScheduleLiveScreen> createState() => _ScheduleLiveScreenState();
}

class _ScheduleLiveScreenState extends State<ScheduleLiveScreen>
    with SendState {
  final _title = TextEditingController();
  late final _tiktok = TextEditingController(text: widget.shop.tiktok);
  DateTime _at = firstHour(DateTime.now().add(const Duration(days: 1)));
  Set<String> _chosen = {};
  bool _public = true;

  @override
  void dispose() {
    _title.dispose();
    _tiktok.dispose();
    super.dispose();
  }

  void _submit() {
    final problem = _title.text.trim().length < 3
        ? 'Donne un titre au live.'
        : _tiktok.text.trim().isEmpty
        ? 'Écris ton compte TikTok.'
        : null;
    if (problem != null) {
      setState(() => error = problem);
      return;
    }
    send(
      () => widget.store.api.scheduleLive(
        title: _title.text.trim(),
        startsAt: _at,
        tiktokUsername: _tiktok.text.trim(),
        productIds: _chosen.toList(),
        public: _public,
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Annoncer mon live')),
    body: SafeArea(
      child: ListView(
        padding: pagePadding,
        children: [
          Panel(
            gap: 16,
            children: [
              Field(
                'Titre',
                child: ShadInput(
                  controller: _title,
                  maxLength: 80,
                  placeholder: const Text('Nouvelle collection wax'),
                ),
              ),
              Field(
                'Quand',
                child: MomentField(
                  value: _at,
                  first: DateTime.now(),
                  last: DateTime.now().add(const Duration(days: 60)),
                  onChanged: (at) => setState(() => _at = at),
                ),
              ),
              Field(
                'Compte TikTok',
                child: ShadInput(
                  controller: _tiktok,
                  maxLength: 25,
                  placeholder: const Text('@maboutique'),
                ),
              ),
            ],
          ),
          PickProducts(
            products: widget.products,
            chosen: _chosen,
            onChanged: (ids) => setState(() => _chosen = ids),
          ),
          RowPanel(
            children: [
              SwitchRow(
                title: 'Le montrer sur le Marché',
                hint: 'Les acheteurs peuvent demander un rappel',
                value: _public,
                onChanged: (on) => setState(() => _public = on),
              ),
            ],
          ),
          const Hint(
            'Des frais de service sont pris sur ton portefeuille quand tu '
            'commences le live.',
          ),
          const SizedBox(height: 14),
          if (error != null)
            ErrorNote(error, margin: const EdgeInsets.only(bottom: 12)),
          VzButton('Annoncer mon live', busy: busy, onPressed: _submit),
        ],
      ),
    ),
  );
}

/// What the Viewzo team asks a shop after a report.
class ShopQuestionsScreen extends StatefulWidget {
  const ShopQuestionsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<ShopQuestionsScreen> createState() => _ShopQuestionsScreenState();
}

class _ShopQuestionsScreenState extends State<ShopQuestionsScreen> {
  late final _questions = Loaded(widget.store.api.shopQuestions)..load();
  final _answers = <String, TextEditingController>{};
  String? _busy;

  @override
  void dispose() {
    _questions.dispose();
    for (final c in _answers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _send(ShopQuestion q) async {
    final answer = _answers[q.id]?.text.trim() ?? '';
    if (answer.length < 2) {
      showVzToast(context, 'Écris ta réponse.');
      return;
    }
    setState(() => _busy = q.id);
    try {
      await widget.store.api.answerShopQuestion(q.id, answer);
      await _questions.load();
      if (widget.store.shop.value != null) widget.store.shop.load();
      widget.store.refreshTodo();
      if (mounted) showVzToast(context, 'Réponse envoyée');
    } catch (e) {
      if (mounted) showVzToast(context, marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Questions de l’équipe')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: _questions,
        builder: (context, _) {
          final list = _questions.value;
          return ListView(
            padding: pagePadding,
            children: [
              if (list == null)
                Waiting(error: _questions.error, onRetry: _questions.load)
              else if (list.isEmpty)
                const EmptyPanel(
                  icon: LucideIcons.messageCircle,
                  title: 'Aucune question',
                  text:
                      'Si l’équipe a besoin d’une précision, elle t’écrit ici.',
                )
              else
                for (final q in list) _question(q),
            ],
          );
        },
      ),
    ),
  );

  Widget _question(ShopQuestion q) => Panel(
    title: q.product ?? 'Ta boutique',
    trailing: q.answer == null
        ? const Pill('À répondre', tone: PillTone.pending)
        : const Pill('Répondu', tone: PillTone.paid),
    children: [
      Hint(capital(nearDayTime(q.askedAt))),
      Text(q.question),
      if (q.answer case final answer?)
        Note(answer, title: 'Ta réponse')
      else ...[
        ShadInput(
          controller: _answers.putIfAbsent(q.id, TextEditingController.new),
          maxLines: 3,
          maxLength: 1000,
          placeholder: const Text('Ta réponse, simplement'),
        ),
        VzButton('Répondre', busy: _busy == q.id, onPressed: () => _send(q)),
      ],
    ],
  );
}
