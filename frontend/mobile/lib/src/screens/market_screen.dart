import 'dart:async';

import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart' show siteUrl;
import '../market_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'market_lives_screen.dart';
import 'market_parts.dart';

void openMarketProduct(
  BuildContext context,
  AppStore store,
  String id, {
  String? sessionId,
}) => Navigator.of(context).push(
  MaterialPageRoute<void>(
    builder: (_) =>
        MarketProductScreen(store: store, productId: id, sessionId: sessionId),
  ),
);

void openMarketShop(BuildContext context, AppStore store, String slug) =>
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MarketShopScreen(store: store, slug: slug),
      ),
    );

const _sorts = {
  'recent': 'Nouveautés',
  'popular': 'Populaires',
  'price_asc': 'Prix croissant',
  'price_desc': 'Prix décroissant',
};

/// Viewzo Marché: every published product, by city, category or search.
class MarketScreen extends StatefulWidget {
  const MarketScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<MarketScreen> createState() => _MarketScreenState();
}

class _MarketScreenState extends State<MarketScreen> {
  final _search = TextEditingController();
  List<MarketCategory> _categories = const [];
  List<String> _cities = const [];
  MarketLive? _live;
  Set<String> _reminded = {};
  String? _category;
  String? _city;
  String _sort = 'recent';
  List<MarketProduct>? _products;
  int _page = 1;
  int _pages = 1;
  bool _loadingMore = false;
  String? _error;
  Timer? _debounce;
  // Only the answer to the last question is shown.
  int _asked = 0;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    _around();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  /// The categories, the cities and the next live; the products don't wait.
  Future<void> _around() async {
    void show(VoidCallback change) {
      if (mounted) setState(change);
    }

    Future<void> read<T>(Future<T> from, void Function(T) use) async {
      try {
        final value = await from;
        show(() => use(value));
      } catch (_) {
        // The page works without it.
      }
    }

    await Future.wait([
      read(store.api.marketCategories(), (v) => _categories = v),
      read(store.api.marketCities(), (v) => _cities = v),
      read(store.api.liveReminders(), (v) => _reminded = v.toSet()),
      read(
        store.api.marketLives(),
        (v) => _live = [...v.live, ...v.upcoming].firstOrNull,
      ),
    ]);
  }

  Future<void> _load({bool more = false}) async {
    final asked = ++_asked;
    setState(() {
      _error = null;
      _loadingMore = more;
    });
    try {
      final page = await store.api.marketProducts(
        category: _category,
        city: _city,
        q: _search.text,
        sort: _sort,
        page: more ? _page + 1 : 1,
      );
      if (!mounted || asked != _asked) return;
      setState(() {
        _products = [if (more) ...?_products, ...page.items];
        _page = more ? _page + 1 : 1;
        _pages = page.pages;
      });
    } catch (e) {
      if (mounted && asked == _asked) {
        setState(() => _error = marketMessage(e));
      }
    } finally {
      if (mounted && asked == _asked) setState(() => _loadingMore = false);
    }
  }

  void _pick(VoidCallback change) {
    setState(change);
    _load();
  }

  Future<void> _remind(MarketLive live) async {
    final on = await toggleReminder(context, store, live, _reminded);
    if (mounted) setState(() => _reminded = on);
  }

  Future<void> _chooseCity() async {
    final picked = await openSheet<String>(
      context,
      title: 'Où cherches-tu ?',
      child: Builder(
        builder: (context) => RowList(
          indent: 0,
          children: [
            for (final city in ['', ..._cities])
              RowItem(
                title: city.isEmpty ? 'Toutes les villes' : city,
                trailing: city == (_city ?? '')
                    ? const Icon(LucideIcons.check, size: 18)
                    : const SizedBox.shrink(),
                onTap: () => Navigator.pop(context, city),
              ),
          ],
        ),
      ),
    );
    if (picked != null) _pick(() => _city = picked.isEmpty ? null : picked);
  }

  @override
  Widget build(BuildContext context) {
    final products = _products;
    final live = _live;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Le Marché'),
        actions: [
          if (_cities.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: TextButton.icon(
                onPressed: _chooseCity,
                iconAlignment: IconAlignment.end,
                icon: const Icon(LucideIcons.chevronDown, size: 16),
                label: Text(_city ?? 'Partout'),
              ),
            ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: () => Future.wait([_around(), _load()]),
          child: ListView(
            padding: pagePadding,
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            children: [
              ShadInput(
                controller: _search,
                placeholder: const Text('Un produit, une boutique'),
                leading: const Icon(LucideIcons.search, size: 18),
                textInputAction: TextInputAction.search,
                onChanged: (_) {
                  _debounce?.cancel();
                  _debounce = Timer(const Duration(milliseconds: 350), _load);
                },
              ),
              const SizedBox(height: 14),
              if (live != null)
                LiveBand(
                  title: live.live
                      ? 'En direct maintenant'
                      : 'Live ${nearDayTime(live.at)}',
                  detail: '${live.title} · ${live.shop.name}',
                  imageUrl:
                      live.products.firstOrNull?.images.firstOrNull ??
                      live.shop.logoUrl,
                  action: live.live
                      ? 'Regarder'
                      : _reminded.contains(live.id)
                      ? 'Rappel prêt'
                      : 'Rappel',
                  onAction: live.live
                      ? () => openLink(live.tiktokUrl)
                      : () => _remind(live),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => MarketLivesScreen(store: store),
                    ),
                  ),
                ),
              if (_categories.isNotEmpty)
                FilterBar<String?>(
                  options: [
                    (null, 'Tout', null),
                    for (final c in _categories)
                      if (c.count > 0 || c.id == _category)
                        (c.id, c.name, null),
                  ],
                  value: _category,
                  onChanged: (v) => _pick(() => _category = v),
                ),
              if (_error != null)
                ErrorNote(_error, margin: const EdgeInsets.only(bottom: 14)),
              if (products == null)
                if (_error == null)
                  const Waiting()
                else
                  VzButton('Réessayer', onPressed: _load)
              else if (products.isEmpty)
                EmptyPanel(
                  icon: LucideIcons.search,
                  title: 'Aucun produit trouvé',
                  text: 'Essaie un autre mot ou une autre catégorie.',
                  action: _category == null && _city == null
                      ? null
                      : VzButton(
                          'Tout voir',
                          kind: ButtonKind.outline,
                          onPressed: () => _pick(() {
                            _category = null;
                            _city = null;
                          }),
                        ),
                )
              else ...[
                ProductGrid(
                  products: products,
                  onOpen: (p) => openMarketProduct(context, store, p.id),
                ),
                const SizedBox(height: 16),
                if (_page < _pages)
                  VzButton(
                    'Voir plus',
                    kind: ButtonKind.outline,
                    busy: _loadingMore,
                    onPressed: () => _load(more: true),
                  ),
                VzLink('Trier : ${_sorts[_sort]}', center: true, onTap: _order),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _order() async {
    final picked = await openSheet<String>(
      context,
      title: 'Trier les produits',
      child: Builder(
        builder: (context) => RowList(
          indent: 0,
          children: [
            for (final MapEntry(:key, :value) in _sorts.entries)
              RowItem(
                title: value,
                trailing: key == _sort
                    ? const Icon(LucideIcons.check, size: 18)
                    : const SizedBox.shrink(),
                onTap: () => Navigator.pop(context, key),
              ),
          ],
        ),
      ),
    );
    if (picked != null) _pick(() => _sort = picked);
  }
}

/// One product: its photos over the whole width, and the price beside
/// "Commander" always in reach.
class MarketProductScreen extends StatefulWidget {
  const MarketProductScreen({
    super.key,
    required this.store,
    required this.productId,
    this.sessionId,
  });
  final AppStore store;
  final String productId;

  /// The live the buyer came from.
  final String? sessionId;

  @override
  State<MarketProductScreen> createState() => _MarketProductScreenState();
}

class _MarketProductScreenState extends State<MarketProductScreen> {
  MarketProduct? _product;
  String? _error;
  final Map<String, String> _choice = {};
  int _quantity = 1;
  int _photo = 0;
  bool _busy = false;
  // The buyer tapped "Commander" before choosing: say what is missing.
  bool _asked = false;
  final _options = GlobalKey();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_error != null) setState(() => _error = null);
    try {
      final p = await widget.store.api.marketProduct(widget.productId);
      if (mounted) setState(() => _product = p);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  List<String> get _missing => [
    for (final v in _product!.variants)
      if (!_choice.containsKey(v.name)) v.name.toLowerCase(),
  ];

  Future<void> _order() async {
    final p = _product!;
    if (_missing.isNotEmpty) {
      setState(() => _asked = true);
      if (_options.currentContext case final at?) {
        Scrollable.ensureVisible(
          at,
          alignment: 0.5,
          duration: VzMotion.of(context, VzMotion.standard),
        );
      }
      return;
    }
    setState(() => _busy = true);
    try {
      final variant = p.variants
          .map((v) => '${v.name} : ${_choice[v.name]}')
          .join(', ');
      final order = await widget.store.api.marketOrder(
        p.id,
        quantity: _quantity,
        variant: variant.isEmpty ? null : variant,
        sessionId:
            widget.sessionId ??
            (p.liveBadge?.live == true ? p.liveBadge!.sessionId : null),
      );
      if (!mounted) return;
      await openSheet<void>(
        context,
        title: 'Ton code de commande',
        child: _OrderDone(order: order, shop: p.shop.name),
      );
    } catch (e) {
      if (mounted) showVzToast(context, marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _product;
    if (p == null) {
      return Scaffold(
        appBar: AppBar(),
        body: Padding(
          padding: pagePadding,
          child: Waiting(error: _error, onRetry: _load),
        ),
      );
    }
    return Scaffold(
      body: ListView(
        padding: const EdgeInsets.only(bottom: 24),
        children: [
          _gallery(context, p),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: _about(context, p),
          ),
        ],
      ),
      bottomNavigationBar: _bar(context, p),
    );
  }

  Widget _gallery(BuildContext context, MarketProduct p) => SizedBox(
    height: (MediaQuery.sizeOf(context).width * 0.95).clamp(240, 460),
    child: Stack(
      fit: StackFit.expand,
      children: [
        if (p.images.isEmpty)
          const MarketImage(null)
        else
          PageView(
            onPageChanged: (i) => setState(() => _photo = i),
            children: [for (final url in p.images) MarketImage(url)],
          ),
        Positioned(
          left: 12,
          right: 12,
          top: MediaQuery.paddingOf(context).top + 8,
          child: Row(
            children: [
              _RoundButton(
                LucideIcons.chevronLeft,
                'Retour',
                () => Navigator.of(context).maybePop(),
              ),
              const Spacer(),
              _RoundButton(
                LucideIcons.share2,
                'Partager',
                () => shareText('${p.name} : $siteUrl/marche/p/${p.id}'),
              ),
            ],
          ),
        ),
        if (p.images.length > 1)
          Positioned(
            bottom: 12,
            left: 0,
            right: 0,
            child: Semantics(
              label: 'Photo ${_photo + 1} sur ${p.images.length}',
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                spacing: 6,
                children: [
                  for (var i = 0; i < p.images.length; i++)
                    AnimatedContainer(
                      duration: VzMotion.of(context, VzMotion.fast),
                      width: i == _photo ? 18 : 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(
                          alpha: i == _photo ? 1 : 0.65,
                        ),
                        borderRadius: BorderRadius.circular(4),
                        boxShadow: const [
                          BoxShadow(color: Color(0x40000000), blurRadius: 3),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
      ],
    ),
  );

  Widget _about(BuildContext context, MarketProduct p) {
    final theme = ShadTheme.of(context);
    final left = p.stock;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(p.name, style: theme.textTheme.h3),
        const SizedBox(height: 4),
        Hint(
          [
            '${p.shop.name}${p.shop.verified ? ', boutique vérifiée' : ''}',
            ?p.shop.city,
          ].join(' · '),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (p.soldOut)
              const Pill('Épuisé', tone: PillTone.refused)
            else if (left != null && left <= 10)
              Pill('Plus que $left', tone: PillTone.pending)
            else
              const Pill('En stock', tone: PillTone.paid),
            if (conditionLabels[p.condition] case final c?)
              Pill(c, tone: PillTone.neutral),
          ],
        ),
        const SizedBox(height: 16),
        if (p.liveBadge case final badge?) LiveBand.badge(badge, p.shop.name),
        Column(
          key: _options,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final v in p.variants)
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 8,
                  children: [
                    Text(
                      v.name,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final value in v.values)
                          Choice(
                            value,
                            selected: _choice[v.name] == value,
                            onTap: () =>
                                setState(() => _choice[v.name] = value),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            if (_asked && _missing.isNotEmpty)
              ErrorNote(
                'Choisis d’abord : ${_missing.join(', ')}.',
                margin: const EdgeInsets.only(bottom: 16),
              ),
          ],
        ),
        if (!p.soldOut)
          Panel(
            padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
            children: [
              Row(
                children: [
                  const Expanded(
                    child: Text(
                      'Quantité',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                  IconButton(
                    tooltip: 'Moins',
                    onPressed: _quantity > 1
                        ? () => setState(() => _quantity--)
                        : null,
                    icon: const Icon(LucideIcons.minus, size: 18),
                  ),
                  Text(
                    '$_quantity',
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  IconButton(
                    tooltip: 'Plus',
                    onPressed: _quantity < (left ?? 99)
                        ? () => setState(() => _quantity++)
                        : null,
                    icon: const Icon(LucideIcons.plus, size: 18),
                  ),
                ],
              ),
            ],
          ),
        RowPanel(
          children: [
            if (p.zedeka && !p.soldOut)
              // The delivery asks for a place on a map: only the site has it.
              RowItem(
                icon: LucideIcons.truck,
                title: 'Livraison à Lomé',
                subtitle:
                    'Avec Zedeka, payée à la réception. À commander sur '
                    'viewzo.app',
                onTap: () => openSite('/marche/p/${p.id}'),
              ),
            if (p.deliveryInfo case final info?)
              RowItem(
                icon: LucideIcons.truck,
                title: 'Livraison',
                subtitle: info,
              ),
            if (p.deliveryDelay case final delay?)
              RowItem(icon: LucideIcons.clock, title: 'Délai', subtitle: delay),
            if (p.exchangePolicy case final policy?)
              RowItem(
                icon: LucideIcons.refreshCw,
                title: 'Échange',
                subtitle: policy,
              ),
            RowItem(
              leading: ShopThumb(p.shop.logoUrl, round: true),
              title: p.shop.name,
              subtitle: place(p.shop.city, p.shop.country),
              onTap: () => openMarketShop(context, widget.store, p.shop.slug),
            ),
          ],
        ),
        if (p.description case final d? when d.isNotEmpty)
          Panel(title: 'Description', children: [Text(d)]),
        if (p.more.isNotEmpty) ...[
          const SectionTitle('Du même vendeur'),
          ProductGrid(
            products: p.more,
            onOpen: (m) => openMarketProduct(context, widget.store, m.id),
          ),
          const SizedBox(height: 12),
        ],
        VzLink(
          'Signaler ce produit',
          center: true,
          onTap: () => openReport(context, widget.store, productId: p.id),
        ),
      ],
    );
  }

  Widget _bar(BuildContext context, MarketProduct p) {
    final colors = ShadTheme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.card,
        border: Border(top: BorderSide(color: colors.border)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
          child: Row(
            spacing: 14,
            children: [
              Flexible(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    formatFcfa(p.price * _quantity),
                    style: ShadTheme.of(context).textTheme.h3
                        .copyWith(fontSize: 20),
                  ),
                ),
              ),
              Expanded(
                flex: 2,
                child: VzButton(
                  p.soldOut ? 'Épuisé' : 'Commander',
                  kind: ButtonKind.green,
                  icon: p.soldOut ? null : LucideIcons.messageCircle,
                  busy: _busy,
                  onPressed: p.soldOut ? null : _order,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RoundButton extends StatelessWidget {
  const _RoundButton(this.icon, this.label, this.onTap);
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip: label,
    onPressed: onTap,
    style: IconButton.styleFrom(
      backgroundColor: Colors.white,
      foregroundColor: VzColors.ink,
      minimumSize: const Size.square(44),
      elevation: 2,
      shadowColor: const Color(0x55000000),
    ),
    icon: Icon(icon, size: 20),
  );
}

/// The order's code, and the button that sends it to the shop.
class _OrderDone extends StatelessWidget {
  const _OrderDone({required this.order, required this.shop});
  final MarketOrder order;
  final String shop;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 12,
    children: [
      CopyRow(text: order.code, hint: 'Total ${formatFcfa(order.total)}'),
      Text(
        'Envoie ce code à $shop. Vous vous mettez d’accord sur la livraison '
        'et le paiement.',
      ),
      VzButton(
        'Ouvrir WhatsApp',
        kind: ButtonKind.green,
        icon: LucideIcons.messageCircle,
        onPressed: () => openLink(order.whatsappUrl),
      ),
      const Hint('Ne paie jamais avant d’avoir parlé au vendeur.'),
    ],
  );
}

/// "Signaler": what is wrong with a product or a shop, for the team.
Future<void> openReport(
  BuildContext context,
  AppStore store, {
  String? productId,
}) async {
  final sent = await openSheet<bool>(
    context,
    title: 'Signaler',
    child: _ReportForm(store: store, productId: productId),
  );
  if (sent == true && context.mounted) {
    showVzToast(context, 'Merci, l’équipe va regarder.');
  }
}

class _ReportForm extends StatefulWidget {
  const _ReportForm({required this.store, required this.productId});
  final AppStore store;
  final String? productId;

  @override
  State<_ReportForm> createState() => _ReportFormState();
}

class _ReportFormState extends State<_ReportForm> {
  final _reason = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final reason = _reason.text.trim();
    if (reason.length < 5) {
      setState(() => _error = 'Dis en quelques mots ce qui ne va pas.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.store.api.marketReport(
        productId: widget.productId,
        reason: reason,
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = marketMessage(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      Field(
        'Ce qui ne va pas',
        hint: 'Arnaque, produit interdit, photos trompeuses…',
        child: ShadInput(controller: _reason, maxLines: 3),
      ),
      if (_error != null) ErrorNote(_error),
      VzButton('Envoyer', busy: _busy, onPressed: _send),
    ],
  );
}

/// A shop: its cover, its WhatsApp and every product it shows.
class MarketShopScreen extends StatefulWidget {
  const MarketShopScreen({super.key, required this.store, required this.slug});
  final AppStore store;
  final String slug;

  @override
  State<MarketShopScreen> createState() => _MarketShopScreenState();
}

class _MarketShopScreenState extends State<MarketShopScreen> {
  MarketShop? _shop;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_error != null) setState(() => _error = null);
    try {
      final s = await widget.store.api.marketShop(widget.slug);
      if (mounted) setState(() => _shop = s);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _shop;
    final theme = ShadTheme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(s?.name ?? 'Boutique'),
        actions: [
          if (s != null)
            IconButton(
              tooltip: 'Partager',
              icon: const Icon(LucideIcons.share2, size: 20),
              onPressed: () => shareText('${s.name} : $siteUrl/b/${s.slug}'),
            ),
        ],
      ),
      body: s == null
          ? Padding(
              padding: pagePadding,
              child: Waiting(error: _error, onRetry: _load),
            )
          : ListView(
              padding: pagePadding,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(18),
                  child: SizedBox(
                    height: 140,
                    child: s.coverUrl == null
                        ? const DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                colors: [VzColors.violet, VzColors.coral],
                              ),
                            ),
                          )
                        : MarketImage(s.coverUrl),
                  ),
                ),
                const SizedBox(height: 14),
                Row(
                  spacing: 12,
                  children: [
                    ShopThumb(s.logoUrl, size: 56, round: true),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            spacing: 6,
                            children: [
                              Flexible(
                                child: Text(s.name, style: theme.textTheme.h4),
                              ),
                              if (s.verified) const Verified(),
                            ],
                          ),
                          Hint(place(s.city, s.country)),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                if (s.liveBadge case final badge?)
                  LiveBand.badge(badge, s.name),
                for (final text in [s.tagline, s.description])
                  if (text != null && text.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(text),
                    ),
                if (s.whatsappUrl case final url?)
                  VzButton(
                    'Écrire sur WhatsApp',
                    kind: ButtonKind.green,
                    icon: LucideIcons.messageCircle,
                    onPressed: () => openLink(url),
                  ),
                SectionTitle(plural(s.products.length, 'produit')),
                ProductGrid(
                  products: s.products,
                  onOpen: (p) => openMarketProduct(context, widget.store, p.id),
                ),
              ],
            ),
    );
  }
}
