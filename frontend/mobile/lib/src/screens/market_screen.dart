import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api_client.dart';
import '../country_names.dart';
import '../market_models.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'market_lives_screen.dart';

String marketMessage(Object e) => switch (e) {
  ApiException(code: 'MODULE_OFF') =>
    'Le Marché n’est pas disponible pour le moment.',
  ApiException(:final message) => message,
  _ => 'Serveur injoignable',
};

Widget _errorBox(String message) => Padding(
  padding: const EdgeInsets.all(16),
  child: ShadAlert.destructive(
    icon: const Icon(LucideIcons.circleAlert),
    title: Text(message),
  ),
);

String _place(String? city, String country) =>
    [?city, countryNames[country] ?? country].join(', ');

/// A product or shop picture, with a quiet placeholder while it loads or
/// when there is none.
class MarketImage extends StatelessWidget {
  const MarketImage(this.url, {super.key, this.fit = BoxFit.cover});
  final String? url;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final placeholder = ColoredBox(
      color: dark ? VzColors.nightLine : VzColors.mist,
      child: Center(
        child: Icon(
          LucideIcons.image,
          color: dark ? VzColors.mutedDark : VzColors.muted,
        ),
      ),
    );
    final url = this.url;
    if (url == null) return placeholder;
    return Image.network(
      url,
      fit: fit,
      errorBuilder: (_, _, _) => placeholder,
      loadingBuilder: (_, child, progress) =>
          progress == null ? child : placeholder,
    );
  }
}

class _Verified extends StatelessWidget {
  const _Verified();

  @override
  Widget build(BuildContext context) => const Tooltip(
    message: 'Vendeur à l’identité vérifiée',
    child: Icon(Icons.verified_rounded, size: 16, color: VzColors.violet),
  );
}

class _ProductTile extends StatelessWidget {
  const _ProductTile({required this.product, required this.onTap});
  final MarketProduct product;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final p = product;
    return Pressable(
      child: GestureDetector(
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AspectRatio(
              aspectRatio: 1,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(14),
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    MarketImage(p.images.firstOrNull),
                    if (p.soldOut)
                      const Positioned(
                        left: 8,
                        top: 8,
                        child: Pill('Épuisé', tone: PillTone.refused),
                      ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 8),
            Text(
              p.name,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.small,
            ),
            const SizedBox(height: 2),
            Text(
              formatFcfa(p.price),
              style: theme.textTheme.p.copyWith(fontWeight: FontWeight.w700),
            ),
            Row(
              spacing: 4,
              children: [
                Flexible(
                  child: Text(
                    p.shop.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.muted.copyWith(fontSize: 12),
                  ),
                ),
                if (p.shop.verified) const _Verified(),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Two columns of products.
class _ProductGrid extends StatelessWidget {
  const _ProductGrid({required this.products, required this.onOpen});
  final List<MarketProduct> products;
  final ValueChanged<MarketProduct> onOpen;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final columns = box.maxWidth > 600 ? 3 : 2;
      final width = (box.maxWidth - 12 * (columns - 1)) / columns;
      return Wrap(
        spacing: 12,
        runSpacing: 20,
        children: [
          for (final p in products)
            SizedBox(
              width: width,
              child: _ProductTile(product: p, onTap: () => onOpen(p)),
            ),
        ],
      );
    },
  );
}

void openMarketProduct(BuildContext context, ApiClient api, String id) {
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => MarketProductScreen(api: api, productId: id),
    ),
  );
}

void openMarketShop(BuildContext context, ApiClient api, String slug) {
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => MarketShopScreen(api: api, slug: slug),
    ),
  );
}

/// Viewzo Marché: every published product, by category or search.
class MarketScreen extends StatefulWidget {
  const MarketScreen({super.key, required this.api});
  final ApiClient api;

  @override
  State<MarketScreen> createState() => _MarketScreenState();
}

class _MarketScreenState extends State<MarketScreen> {
  final _search = TextEditingController();
  List<MarketCategory> _categories = const [];
  String? _category;
  String _sort = 'recent';
  List<MarketProduct>? _products;
  int _page = 1;
  int _pages = 1;
  int _total = 0;
  bool _loadingMore = false;
  String? _error;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    widget.api.marketCategories().then((c) {
      if (mounted) setState(() => _categories = c);
    }, onError: (_) {});
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final page = await widget.api.marketProducts(
        category: _category,
        q: _search.text,
        sort: _sort,
      );
      if (!mounted) return;
      setState(() {
        _products = page.items;
        _page = 1;
        _pages = page.pages;
        _total = page.total;
      });
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _more() async {
    setState(() => _loadingMore = true);
    try {
      final page = await widget.api.marketProducts(
        category: _category,
        q: _search.text,
        sort: _sort,
        page: _page + 1,
      );
      if (!mounted) return;
      setState(() {
        _products = [...?_products, ...page.items];
        _page += 1;
        _pages = page.pages;
      });
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  void _onSearch(String _) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _load);
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final products = _products;
    const sorts = {
      'recent': 'Nouveautés',
      'popular': 'Populaires',
      'price_asc': 'Prix croissant',
      'price_desc': 'Prix décroissant',
    };
    return Scaffold(
      appBar: AppBar(
        title: const Text('Le Marché'),
        actions: [
          TextButton.icon(
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(
                builder: (_) => MarketLivesScreen(api: widget.api),
              ),
            ),
            icon: const Icon(LucideIcons.radio, size: 18),
            label: const Text('Lives'),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            Text(
              'Les boutiques des vendeurs Viewzo. Tu commandes en un clic '
              'sur WhatsApp, avec un code de commande.',
              style: theme.textTheme.muted,
            ),
            const SizedBox(height: 12),
            ShadInput(
              controller: _search,
              placeholder: const Text('Rechercher un produit'),
              leading: const Icon(LucideIcons.search, size: 16),
              onChanged: _onSearch,
            ),
            const SizedBox(height: 12),
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: const Text('Tout'),
                      selected: _category == null,
                      onSelected: (_) {
                        setState(() => _category = null);
                        _load();
                      },
                    ),
                  ),
                  for (final c in _categories)
                    if (c.count > 0 || c.id == _category)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: ChoiceChip(
                          label: Text(c.label),
                          selected: c.id == _category,
                          onSelected: (_) {
                            setState(() => _category = c.id);
                            _load();
                          },
                        ),
                      ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: Text(
                    products == null
                        ? ''
                        : '$_total produit${_total > 1 ? 's' : ''}',
                    style: theme.textTheme.muted,
                  ),
                ),
                DropdownButton<String>(
                  value: _sort,
                  underline: const SizedBox.shrink(),
                  items: [
                    for (final s in sorts.entries)
                      DropdownMenuItem(value: s.key, child: Text(s.value)),
                  ],
                  onChanged: (v) {
                    if (v == null) return;
                    setState(() => _sort = v);
                    _load();
                  },
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (_error != null) _errorBox(_error!),
            if (products == null && _error == null)
              const SkeletonList(count: 2)
            else if (products != null && products.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 48),
                child: Text(
                  'Aucun produit pour cette recherche.',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.muted,
                ),
              )
            else if (products != null) ...[
              _ProductGrid(
                products: products,
                onOpen: (p) => openMarketProduct(context, widget.api, p.id),
              ),
              if (_page < _pages) ...[
                const SizedBox(height: 20),
                ShadButton.outline(
                  enabled: !_loadingMore,
                  onPressed: _more,
                  child: Text(_loadingMore ? 'Chargement…' : 'Voir plus'),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

/// One product: photos, price, options and "Commander sur WhatsApp".
class MarketProductScreen extends StatefulWidget {
  const MarketProductScreen({
    super.key,
    required this.api,
    required this.productId,
    this.sessionId,
    this.launch,
  });
  final ApiClient api;
  final String productId;

  /// The live the buyer came from ("Acheter" on a live's card).
  final String? sessionId;

  /// Opens WhatsApp; replaced in tests.
  final Future<bool> Function(Uri)? launch;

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
  String? _orderError;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final p = await widget.api.marketProduct(widget.productId);
      if (mounted) setState(() => _product = p);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _order() async {
    final p = _product!;
    final missing = p.variants.where((v) => !_choice.containsKey(v.name));
    if (missing.isNotEmpty) {
      setState(
        () => _orderError =
            'Choisis : ${missing.map((v) => v.name.toLowerCase()).join(', ')}',
      );
      return;
    }
    setState(() {
      _busy = true;
      _orderError = null;
    });
    try {
      final variant = p.variants
          .map((v) => '${v.name} : ${_choice[v.name]}')
          .join(', ');
      final order = await widget.api.marketOrder(
        p.id,
        quantity: _quantity,
        variant: variant.isEmpty ? null : variant,
        sessionId:
            widget.sessionId ??
            (p.liveBadge?.live == true ? p.liveBadge!.sessionId : null),
      );
      if (!mounted) return;
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (_) => _OrderSheet(
          order: order,
          launch:
              widget.launch ??
              (uri) => launchUrl(uri, mode: LaunchMode.externalApplication),
        ),
      );
    } catch (e) {
      if (mounted) setState(() => _orderError = marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _report() async {
    final reason = await showShadDialog<String>(
      context: context,
      builder: (_) => const _ReportDialog(),
    );
    if (reason == null || !mounted) return;
    try {
      await widget.api.marketReport(
        productId: widget.productId,
        reason: reason,
      );
      if (mounted) showVzToast(context, 'Merci, l’équipe va regarder.');
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(marketMessage(e))));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final p = _product;
    return Scaffold(
      appBar: AppBar(
        title: Text(p?.name ?? 'Produit'),
        actions: [
          if (p != null)
            IconButton(
              tooltip: 'Signaler',
              icon: const Icon(LucideIcons.flag, size: 18),
              onPressed: _report,
            ),
        ],
      ),
      body: p == null
          ? (_error == null ? const SkeletonList() : _errorBox(_error!))
          : ListView(
              padding: const EdgeInsets.only(bottom: 32),
              children: [
                AspectRatio(
                  aspectRatio: 1,
                  child: p.images.isEmpty
                      ? const MarketImage(null)
                      : Stack(
                          children: [
                            PageView(
                              onPageChanged: (i) => setState(() => _photo = i),
                              children: [
                                for (final url in p.images) MarketImage(url),
                              ],
                            ),
                            if (p.images.length > 1)
                              Positioned(
                                bottom: 12,
                                left: 0,
                                right: 0,
                                child: Row(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  spacing: 6,
                                  children: [
                                    for (var i = 0; i < p.images.length; i++)
                                      Container(
                                        width: i == _photo ? 18 : 6,
                                        height: 6,
                                        decoration: BoxDecoration(
                                          color: Colors.white.withValues(
                                            alpha: i == _photo ? 1 : 0.6,
                                          ),
                                          borderRadius: BorderRadius.circular(
                                            3,
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                          ],
                        ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 12,
                    children: [
                      if (p.liveBadge case final badge?)
                        LiveBannerTile(
                          badge: badge,
                          shopName: p.shop.name,
                          launch: widget.launch,
                        ),
                      Text(p.name, style: theme.textTheme.h3),
                      Text(
                        formatFcfa(p.price),
                        style: theme.textTheme.h4.copyWith(
                          color: VzColors.violet,
                        ),
                      ),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          if (p.category != null)
                            Pill(p.category!.label, tone: PillTone.neutral),
                          if (conditionLabels[p.condition] case final c?)
                            Pill(c, tone: PillTone.neutral),
                          if (p.soldOut)
                            const Pill('Épuisé', tone: PillTone.refused)
                          else if (p.stock != null && p.stock! <= 5)
                            Pill('Plus que ${p.stock}', tone: PillTone.pending),
                        ],
                      ),
                      for (final v in p.variants)
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          spacing: 6,
                          children: [
                            Text(v.name, style: theme.textTheme.small),
                            Wrap(
                              spacing: 8,
                              runSpacing: 8,
                              children: [
                                for (final value in v.values)
                                  ChoiceChip(
                                    label: Text(value),
                                    selected: _choice[v.name] == value,
                                    onSelected: (_) =>
                                        setState(() => _choice[v.name] = value),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      Row(
                        children: [
                          Text('Quantité', style: theme.textTheme.small),
                          const Spacer(),
                          IconButton(
                            tooltip: 'Moins',
                            onPressed: _quantity > 1
                                ? () => setState(() => _quantity--)
                                : null,
                            icon: const Icon(LucideIcons.minus, size: 18),
                          ),
                          Text('$_quantity', style: theme.textTheme.large),
                          IconButton(
                            tooltip: 'Plus',
                            onPressed:
                                _quantity < 99 &&
                                    (p.stock == null || _quantity < p.stock!)
                                ? () => setState(() => _quantity++)
                                : null,
                            icon: const Icon(LucideIcons.plus, size: 18),
                          ),
                        ],
                      ),
                      if (_orderError != null)
                        ShadAlert.destructive(
                          icon: const Icon(LucideIcons.circleAlert),
                          title: Text(_orderError!),
                        ),
                      ShadButton(
                        width: double.infinity,
                        enabled: !_busy && !p.soldOut,
                        onPressed: _order,
                        leading: const Icon(LucideIcons.messageCircle),
                        child: Flexible(
                          child: Text(
                            p.soldOut
                                ? 'Épuisé'
                                : 'Commander · '
                                      '${formatFcfa(p.price * _quantity)}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                      Text(
                        'Tu reçois un code de commande. Le vendeur confirme '
                        'le prix, la livraison et le paiement avec toi.',
                        style: theme.textTheme.muted.copyWith(fontSize: 12),
                      ),
                      if (p.zedeka && !p.soldOut)
                        ShadButton.outline(
                          width: double.infinity,
                          onPressed: () => launchUrl(
                            Uri.parse('https://viewzo.app/marche/p/${p.id}'),
                            mode: LaunchMode.externalApplication,
                          ),
                          leading: const Icon(LucideIcons.bike),
                          child: const Flexible(
                            child: Text(
                              'Livraison Zedeka à Lomé',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ),
                      if (p.zedeka && !p.soldOut)
                        Text(
                          'Sur le site, tu donnes ta position : un livreur '
                          'Zedeka t’apporte le produit, payé en espèces.',
                          style: theme.textTheme.muted.copyWith(fontSize: 12),
                        ),
                      if (p.description case final d? when d.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text('Description', style: theme.textTheme.large),
                        Text(d, style: theme.textTheme.p),
                      ],
                      const SizedBox(height: 4),
                      _ShopRow(
                        shop: p.shop,
                        onTap: () =>
                            openMarketShop(context, widget.api, p.shop.slug),
                      ),
                      if (p.more.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text('Du même vendeur', style: theme.textTheme.large),
                        _ProductGrid(
                          products: p.more,
                          onOpen: (m) =>
                              openMarketProduct(context, widget.api, m.id),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
    );
  }
}

class _ShopRow extends StatelessWidget {
  const _ShopRow({required this.shop, required this.onTap});
  final ShopRef shop;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return GestureDetector(
      onTap: onTap,
      child: ShadCard(
        padding: const EdgeInsets.all(12),
        child: Row(
          spacing: 12,
          children: [
            ClipOval(
              child: SizedBox(
                width: 44,
                height: 44,
                child: MarketImage(shop.logoUrl),
              ),
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    spacing: 4,
                    children: [
                      Flexible(
                        child: Text(
                          shop.name,
                          overflow: TextOverflow.ellipsis,
                          style: theme.textTheme.p.copyWith(
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                      if (shop.verified) const _Verified(),
                    ],
                  ),
                  Text(
                    _place(shop.city, shop.country),
                    style: theme.textTheme.muted.copyWith(fontSize: 12),
                  ),
                ],
              ),
            ),
            const Icon(LucideIcons.chevronRight, size: 18),
          ],
        ),
      ),
    );
  }
}

/// The order code, the message and the button that opens WhatsApp.
class _OrderSheet extends StatelessWidget {
  const _OrderSheet({required this.order, required this.launch});
  final MarketOrder order;
  final Future<bool> Function(Uri) launch;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 12,
          children: [
            Text('Ta commande', style: theme.textTheme.h4),
            Text('Code de commande', style: theme.textTheme.muted),
            SelectableText(
              order.code,
              style: theme.textTheme.h2.copyWith(
                letterSpacing: 2,
                color: VzColors.violet,
              ),
            ),
            Text(
              'Total ${formatFcfa(order.total)}. Envoie ce message au '
              'vendeur : il confirme la livraison et le paiement avec toi.',
              style: theme.textTheme.p,
            ),
            ShadButton(
              leading: const Icon(LucideIcons.messageCircle),
              onPressed: () => launch(Uri.parse(order.whatsappUrl)),
              child: const Text('Ouvrir WhatsApp'),
            ),
            ShadButton.outline(
              leading: const Icon(LucideIcons.copy),
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: order.message));
                if (context.mounted) showVzToast(context, 'Message copié');
              },
              child: const Text('Copier le message'),
            ),
            Text(
              'Ne paie jamais avant d’avoir parlé au vendeur. En cas de '
              'souci, signale le produit.',
              style: theme.textTheme.muted.copyWith(fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}

class _ReportDialog extends StatefulWidget {
  const _ReportDialog();

  @override
  State<_ReportDialog> createState() => _ReportDialogState();
}

class _ReportDialogState extends State<_ReportDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ShadDialog(
    title: const Text('Signaler'),
    description: const Text(
      'Arnaque, produit interdit, photos trompeuses… Dis-nous ce qui ne va '
      'pas.',
    ),
    actions: [
      ShadButton.outline(
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('Annuler'),
      ),
      ShadButton(
        onPressed: () {
          final reason = _reason.text.trim();
          if (reason.length >= 5) Navigator.of(context).pop(reason);
        },
        child: const Text('Envoyer'),
      ),
    ],
    child: ShadInput(
      controller: _reason,
      maxLines: 3,
      placeholder: const Text('Ce qui ne va pas'),
    ),
  );
}

/// A shop: its cover, its WhatsApp and every product it shows.
class MarketShopScreen extends StatefulWidget {
  const MarketShopScreen({super.key, required this.api, required this.slug});
  final ApiClient api;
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
    try {
      final s = await widget.api.marketShop(widget.slug);
      if (mounted) setState(() => _shop = s);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final s = _shop;
    return Scaffold(
      appBar: AppBar(title: Text(s?.name ?? 'Boutique')),
      body: s == null
          ? (_error == null ? const SkeletonList() : _errorBox(_error!))
          : ListView(
              padding: const EdgeInsets.only(bottom: 32),
              children: [
                SizedBox(
                  height: 150,
                  child: s.coverUrl == null
                      ? const DecoratedBox(
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              colors: [VzColors.violet, VzColors.lilac],
                            ),
                          ),
                        )
                      : MarketImage(s.coverUrl),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 12,
                    children: [
                      Row(
                        spacing: 12,
                        children: [
                          ClipOval(
                            child: SizedBox(
                              width: 56,
                              height: 56,
                              child: MarketImage(s.logoUrl),
                            ),
                          ),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  spacing: 4,
                                  children: [
                                    Flexible(
                                      child: Text(
                                        s.name,
                                        style: theme.textTheme.h4,
                                      ),
                                    ),
                                    if (s.verified) const _Verified(),
                                  ],
                                ),
                                Text(
                                  _place(s.city, s.country),
                                  style: theme.textTheme.muted,
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      if (s.liveBadge case final badge?)
                        LiveBannerTile(badge: badge, shopName: s.name),
                      if (s.tagline case final t? when t.isNotEmpty)
                        Text(t, style: theme.textTheme.p),
                      if (s.description case final d? when d.isNotEmpty)
                        Text(d, style: theme.textTheme.muted),
                      if (s.whatsappUrl case final url?)
                        ShadButton(
                          width: double.infinity,
                          leading: const Icon(LucideIcons.messageCircle),
                          onPressed: () => launchUrl(
                            Uri.parse(url),
                            mode: LaunchMode.externalApplication,
                          ),
                          child: const Text('Écrire sur WhatsApp'),
                        ),
                      Text(
                        '${s.products.length} produit'
                        '${s.products.length > 1 ? 's' : ''}',
                        style: theme.textTheme.large,
                      ),
                      _ProductGrid(
                        products: s.products,
                        onOpen: (p) =>
                            openMarketProduct(context, widget.api, p.id),
                      ),
                    ],
                  ),
                ),
              ],
            ),
    );
  }
}
