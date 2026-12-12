import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../market_models.dart';
import '../ui/country_select.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'live_booking_screens.dart';
import 'market_lives_screen.dart';
import 'market_screen.dart';

/// Picks one photo; replaced in tests.
typedef PickPhoto = Future<XFile?> Function();

Future<XFile?> _pickPhoto() => ImagePicker().pickImage(
  source: ImageSource.gallery,
  maxWidth: 1600,
  maxHeight: 1600,
  imageQuality: 85,
);

/// The seller's shop on Viewzo Marché: the shop card, the products with
/// their photos, and the order codes buyers sent.
class MyShopScreen extends StatefulWidget {
  const MyShopScreen({
    super.key,
    required this.api,
    required this.country,
    this.pickPhoto,
  });
  final ApiClient api;

  /// The user's country, the default for a new shop.
  final String country;
  final PickPhoto? pickPhoto;

  @override
  State<MyShopScreen> createState() => _MyShopScreenState();
}

class _MyShopScreenState extends State<MyShopScreen> {
  bool _loaded = false;
  OwnShop? _shop;
  ShopStats? _stats;
  List<SellerProduct> _products = const [];
  List<ShopOrder> _orders = const [];
  List<MarketCategory> _categories = const [];
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final (shop, stats) = await widget.api.myShop();
      final results = await Future.wait([
        widget.api.myMarketProducts(),
        widget.api.myShopOrders(),
        widget.api.marketCategories(),
      ]);
      if (!mounted) return;
      setState(() {
        _shop = shop;
        _stats = stats;
        _products = results[0] as List<SellerProduct>;
        _orders = results[1] as List<ShopOrder>;
        _categories = results[2] as List<MarketCategory>;
        _loaded = true;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _editShop() async {
    final saved = await Navigator.of(context).push<OwnShop>(
      MaterialPageRoute(
        builder: (_) => _ShopFormScreen(
          api: widget.api,
          shop: _shop,
          country: widget.country,
          pickPhoto: widget.pickPhoto ?? _pickPhoto,
        ),
      ),
    );
    if (saved != null) _load();
  }

  Future<void> _editProduct([SellerProduct? product]) async {
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ProductEditorScreen(
          api: widget.api,
          product: product,
          categories: _categories,
          pickPhoto: widget.pickPhoto ?? _pickPhoto,
        ),
      ),
    );
    if (saved == true) _load();
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    if (!_loaded) {
      return Scaffold(
        appBar: AppBar(title: const Text('Ma boutique')),
        body: _error == null
            ? const SkeletonList()
            : Padding(
                padding: const EdgeInsets.all(16),
                child: ShadAlert.destructive(
                  icon: const Icon(LucideIcons.circleAlert),
                  title: Text(_error!),
                ),
              ),
      );
    }
    final shop = _shop;
    if (shop == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Ma boutique')),
        body: ListView(
          padding: const EdgeInsets.all(24),
          children: [
            const Icon(LucideIcons.store, size: 48, color: VzColors.violet),
            const SizedBox(height: 16),
            Text(
              'Ouvre ta boutique sur le Marché',
              textAlign: TextAlign.center,
              style: theme.textTheme.h4,
            ),
            const SizedBox(height: 8),
            Text(
              'Ajoute tes produits avec leurs photos. Les acheteurs '
              'commandent sur ton WhatsApp avec un code de commande.',
              textAlign: TextAlign.center,
              style: theme.textTheme.muted,
            ),
            const SizedBox(height: 24),
            ShadButton(
              onPressed: _editShop,
              child: const Text('Créer ma boutique'),
            ),
          ],
        ),
      );
    }
    final stats = _stats;
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Ma boutique'),
          actions: [
            IconButton(
              tooltip: 'Voir ma boutique',
              icon: const Icon(LucideIcons.eye, size: 20),
              onPressed: () => openMarketShop(context, widget.api, shop.slug),
            ),
            IconButton(
              tooltip: 'Modifier la boutique',
              icon: const Icon(LucideIcons.pencil, size: 20),
              onPressed: _editShop,
            ),
          ],
          bottom: TabBar(
            tabs: [
              Tab(text: 'Produits (${_products.length})'),
              const Tab(text: 'Lives'),
              Tab(text: 'Commandes (${_orders.length})'),
            ],
          ),
        ),
        floatingActionButton: FloatingActionButton.extended(
          onPressed: () => _editProduct(),
          icon: const Icon(LucideIcons.plus),
          label: const Text('Produit'),
        ),
        body: TabBarView(
          children: [
            RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                children: [
                  if (shop.suspended)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: ShadAlert.destructive(
                        icon: const Icon(LucideIcons.circleAlert),
                        title: const Text('Boutique suspendue'),
                        description: Text(
                          shop.suspendReason ??
                              'Tes produits ne sont plus visibles.',
                        ),
                      ),
                    ),
                  if (stats != null)
                    Row(
                      spacing: 8,
                      children: [
                        _Stat('Publiés', '${stats.published}'),
                        _Stat('Vues', '${stats.views}'),
                        _Stat('Commandes 30 j', '${stats.orders30d}'),
                      ],
                    ),
                  const SizedBox(height: 16),
                  if (_products.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Text(
                        'Aucun produit. Ajoute le premier avec ses photos.',
                        textAlign: TextAlign.center,
                        style: theme.textTheme.muted,
                      ),
                    ),
                  for (final (i, p) in _products.indexed)
                    FadeSlideIn(
                      index: i,
                      child: _SellerProductTile(
                        product: p,
                        onTap: () => _editProduct(p),
                      ),
                    ),
                ],
              ),
            ),
            _LivesTab(
              api: widget.api,
              tiktok: shop.tiktok,
              products: [
                for (final p in _products)
                  if (p.published && p.active && !p.hidden) p,
              ],
            ),
            RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                children: [
                  Text(
                    'Chaque commande a un code. Le client te l’envoie sur '
                    'WhatsApp : retrouve-la ici. Livraison Zedeka demandée : '
                    'vérifie ton stock puis confirme.',
                    style: theme.textTheme.muted,
                  ),
                  const SizedBox(height: 12),
                  if (_orders.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Text(
                        'Pas encore de commande.',
                        textAlign: TextAlign.center,
                        style: theme.textTheme.muted,
                      ),
                    ),
                  for (final o in _orders)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: ShopOrderCard(
                        order: o,
                        api: widget.api,
                        onChanged: _load,
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One order; with a Zedeka delivery, the buyer and the send/cancel buttons.
class ShopOrderCard extends StatefulWidget {
  const ShopOrderCard({
    super.key,
    required this.order,
    required this.api,
    required this.onChanged,
  });

  final ShopOrder order;
  final ApiClient api;
  final Future<void> Function() onChanged;

  @override
  State<ShopOrderCard> createState() => _ShopOrderCardState();
}

class _ShopOrderCardState extends State<ShopOrderCard> {
  bool _busy = false;
  String? _error;

  Future<void> _act(bool cancel) async {
    final o = widget.order;
    if (cancel) {
      final ok = await showShadDialog<bool>(
        context: context,
        builder: (context) => ShadDialog.alert(
          title: const Text('Annuler la livraison ?'),
          description: Text('Commande ${o.code}'),
          actions: [
            ShadButton.outline(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Non'),
            ),
            ShadButton.destructive(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Annuler'),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (cancel) {
        await widget.api.cancelShopDelivery(o.id);
      } else {
        await widget.api.sendShopDelivery(o.id);
      }
      await widget.onChanged();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final o = widget.order;
    final d = o.delivery;
    final muted = theme.textTheme.muted.copyWith(fontSize: 12);
    return ShadCard(
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 6,
        children: [
          Row(
            spacing: 12,
            children: [
              Text(
                o.code,
                style: theme.textTheme.p.copyWith(
                  fontWeight: FontWeight.w700,
                  color: VzColors.violet,
                ),
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '${o.quantity} × ${o.name}',
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (o.variant != null) Text(o.variant!, style: muted),
                  ],
                ),
              ),
              Text(formatFcfa(o.unitPrice * o.quantity)),
            ],
          ),
          if (o.wantsDelivery) ...[
            Text(
              'Livraison Zedeka : ${o.buyerName ?? ''} · ${o.buyerPhone ?? ''}',
              style: theme.textTheme.small,
            ),
            Text(o.deliveryAddress!, style: muted),
            if (d != null)
              Text(
                d.status == 'CANCELLED' || d.status == 'RELEASED'
                    ? d.label
                    : '${d.label}${d.courier != null && d.status != 'DELIVERED' ? ' · ${d.courier}' : ''}'
                          ' · livraison ${formatFcfa(d.fee)}',
                style: theme.textTheme.small.copyWith(
                  color: d.status == 'DELIVERED'
                      ? VzColors.paidText
                      : d.status == 'CANCELLED' || d.status == 'RELEASED'
                      ? theme.colorScheme.destructive
                      : null,
                ),
              ),
            if (_error != null)
              Text(
                _error!,
                style: muted.copyWith(color: theme.colorScheme.destructive),
              ),
            if (o.canSend)
              ShadButton(
                size: ShadButtonSize.sm,
                enabled: !_busy,
                onPressed: () => _act(false),
                child: Text(
                  _busy
                      ? 'Envoi…'
                      : d == null
                      ? 'Confirmer et envoyer à Zedeka'
                      : 'Renvoyer à Zedeka',
                ),
              ),
            if (o.canCancel)
              ShadButton.outline(
                size: ShadButtonSize.sm,
                enabled: !_busy,
                onPressed: () => _act(true),
                child: const Text('Annuler la livraison'),
              ),
          ],
        ],
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Expanded(
      child: ShadCard(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(value, style: theme.textTheme.h4),
            Text(label, style: theme.textTheme.muted.copyWith(fontSize: 12)),
          ],
        ),
      ),
    );
  }
}

class _SellerProductTile extends StatelessWidget {
  const _SellerProductTile({required this.product, required this.onTap});
  final SellerProduct product;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final p = product;
    final (label, tone) = p.hidden
        ? ('Masqué par l’équipe', PillTone.refused)
        : !p.published
        ? ('Brouillon', PillTone.neutral)
        : !p.active
        ? ('En pause', PillTone.pending)
        : ('En ligne', PillTone.paid);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: GestureDetector(
        onTap: onTap,
        child: ShadCard(
          padding: const EdgeInsets.all(10),
          child: Row(
            spacing: 12,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(10),
                child: SizedBox(
                  width: 64,
                  height: 64,
                  child: MarketImage(p.images.firstOrNull?.url),
                ),
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 4,
                  children: [
                    Text(
                      p.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.p.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Text(
                      '${formatFcfa(p.price)} · ${p.views} vues · '
                      '${p.orders} commandes',
                      style: theme.textTheme.muted.copyWith(fontSize: 12),
                    ),
                    Pill(label, tone: tone),
                  ],
                ),
              ),
              const Icon(LucideIcons.chevronRight, size: 18),
            ],
          ),
        ),
      ),
    );
  }
}

/// Uploads a picked photo and returns it, or shows why it failed.
Future<ShopImage?> _sendPhoto(
  BuildContext context,
  ApiClient api,
  PickPhoto pick,
) async {
  final file = await pick();
  if (file == null) return null;
  try {
    final bytes = await file.readAsBytes();
    return await api.uploadShopImage(bytes, file.name);
  } catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(marketMessage(e))));
    }
    return null;
  }
}

class _ShopFormScreen extends StatefulWidget {
  const _ShopFormScreen({
    required this.api,
    required this.shop,
    required this.country,
    required this.pickPhoto,
  });
  final ApiClient api;
  final OwnShop? shop;
  final String country;
  final PickPhoto pickPhoto;

  @override
  State<_ShopFormScreen> createState() => _ShopFormScreenState();
}

class _ShopFormScreenState extends State<_ShopFormScreen> {
  late final _name = TextEditingController(text: widget.shop?.name);
  late final _tagline = TextEditingController(text: widget.shop?.tagline);
  late final _whatsapp = TextEditingController(text: widget.shop?.whatsapp);
  late final _city = TextEditingController(text: widget.shop?.city);
  late final _tiktok = TextEditingController(text: widget.shop?.tiktok);
  late final _description = TextEditingController(
    text: widget.shop?.description,
  );
  late String _country = widget.shop?.country ?? widget.country;
  late String? _logoId = widget.shop?.logoId;
  late String? _logoUrl = widget.shop?.logoUrl;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [
      _name,
      _tagline,
      _whatsapp,
      _city,
      _tiktok,
      _description,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  String? _text(TextEditingController c) =>
      c.text.trim().isEmpty ? null : c.text.trim();

  Future<void> _logo() async {
    final image = await _sendPhoto(context, widget.api, widget.pickPhoto);
    if (image != null && mounted) {
      setState(() {
        _logoId = image.id;
        _logoUrl = image.url;
      });
    }
  }

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final shop = await widget.api.saveShop({
        'name': _name.text.trim(),
        'tagline': _text(_tagline),
        'description': _text(_description),
        'country': _country,
        'city': _text(_city),
        'whatsapp': _whatsapp.text.trim(),
        'tiktok': _text(_tiktok),
        'logoId': _logoId,
        'slug': ?widget.shop?.slug,
      });
      if (mounted) Navigator.of(context).pop(shop);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    Widget field(String label, Widget input) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        Text(label, style: theme.textTheme.small),
        input,
      ],
    );
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.shop == null ? 'Créer ma boutique' : 'Ma boutique'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              Row(
                spacing: 12,
                children: [
                  ClipOval(
                    child: SizedBox(
                      width: 64,
                      height: 64,
                      child: MarketImage(_logoUrl),
                    ),
                  ),
                  ShadButton.outline(
                    onPressed: _logo,
                    child: Text(
                      _logoUrl == null ? 'Ajouter un logo' : 'Changer',
                    ),
                  ),
                ],
              ),
              field(
                'Nom de la boutique',
                ShadInput(controller: _name, maxLength: 60),
              ),
              field(
                'Phrase d’accroche',
                ShadInput(
                  controller: _tagline,
                  maxLength: 80,
                  placeholder: const Text('Ex. Pagnes et tenues sur mesure'),
                ),
              ),
              field(
                'Numéro WhatsApp des commandes',
                ShadInput(
                  controller: _whatsapp,
                  keyboardType: TextInputType.phone,
                ),
              ),
              field(
                'Pays',
                CountrySelect(
                  api: widget.api,
                  value: _country,
                  onChanged: (c) => setState(() => _country = c),
                ),
              ),
              field('Ville', ShadInput(controller: _city)),
              field(
                'Compte TikTok (facultatif)',
                ShadInput(
                  controller: _tiktok,
                  placeholder: const Text('@maboutique'),
                ),
              ),
              field(
                'Présentation',
                ShadInput(controller: _description, maxLines: 4),
              ),
              if (_error != null)
                ShadAlert.destructive(
                  icon: const Icon(LucideIcons.circleAlert),
                  title: Text(_error!),
                ),
              ShadButton(
                enabled: !_busy,
                onPressed: _save,
                child: Text(_busy ? 'Enregistrement…' : 'Enregistrer'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Adds or edits a product: photos, price, stock, category and state.
/// Options (sizes, colours) set on the web are kept as they are.
class ProductEditorScreen extends StatefulWidget {
  const ProductEditorScreen({
    super.key,
    required this.api,
    required this.categories,
    required this.pickPhoto,
    this.product,
  });
  final ApiClient api;
  final SellerProduct? product;
  final List<MarketCategory> categories;
  final PickPhoto pickPhoto;

  @override
  State<ProductEditorScreen> createState() => _ProductEditorScreenState();
}

class _ProductEditorScreenState extends State<ProductEditorScreen> {
  late final _name = TextEditingController(text: widget.product?.name);
  late final _price = TextEditingController(
    text: widget.product == null ? '' : '${widget.product!.price}',
  );
  late final _stock = TextEditingController(
    text: widget.product?.stock?.toString() ?? '',
  );
  late final _description = TextEditingController(
    text: widget.product?.description,
  );
  late final List<ShopImage> _images = [...?widget.product?.images];
  late String? _category = widget.product?.categoryId;
  late String? _condition = widget.product?.condition;
  late bool _published = widget.product?.published ?? true;
  late bool _active = widget.product?.active ?? true;
  bool _busy = false;
  bool _uploading = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_name, _price, _stock, _description]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _addPhoto() async {
    setState(() => _uploading = true);
    final image = await _sendPhoto(context, widget.api, widget.pickPhoto);
    if (!mounted) return;
    setState(() {
      _uploading = false;
      if (image != null) _images.add(image);
    });
  }

  Future<void> _save() async {
    final price = int.tryParse(_price.text.replaceAll(RegExp(r'\s'), ''));
    final stockText = _stock.text.trim();
    final stock = stockText.isEmpty ? null : int.tryParse(stockText);
    if (_name.text.trim().length < 2) {
      setState(() => _error = 'Donne un nom au produit');
      return;
    }
    if (price == null || price < 0) {
      setState(() => _error = 'Indique le prix en FCFA');
      return;
    }
    if (stockText.isNotEmpty && stock == null) {
      setState(() => _error = 'Le stock doit être un nombre');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final data = {
      'name': _name.text.trim(),
      'price': price,
      'stock': stock,
      'description': _description.text.trim().isEmpty
          ? null
          : _description.text.trim(),
      'categoryId': _category,
      'condition': _condition,
      'images': [for (final i in _images) i.id],
      'published': _published,
      'active': _active,
    };
    try {
      final id = widget.product?.id;
      if (id == null) {
        await widget.api.createMarketProduct(data);
      } else {
        await widget.api.updateMarketProduct(id, data);
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final ok = await showShadDialog<bool>(
      context: context,
      builder: (context) => ShadDialog(
        title: const Text('Supprimer ce produit ?'),
        description: const Text('Il disparaît du Marché et de ta boutique.'),
        actions: [
          ShadButton.outline(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Annuler'),
          ),
          ShadButton.destructive(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Supprimer'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await widget.api.deleteMarketProduct(widget.product!.id);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final product = widget.product;
    Widget field(String label, Widget input) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        Text(label, style: theme.textTheme.small),
        input,
      ],
    );
    return Scaffold(
      appBar: AppBar(
        title: Text(product == null ? 'Nouveau produit' : 'Modifier'),
        actions: [
          if (product != null)
            IconButton(
              tooltip: 'Supprimer',
              icon: const Icon(LucideIcons.trash2, size: 20),
              onPressed: _delete,
            ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              if (product?.hidden ?? false)
                ShadAlert.destructive(
                  icon: const Icon(LucideIcons.eyeOff),
                  title: const Text('Masqué par l’équipe Viewzo'),
                  description: Text(product?.hiddenReason ?? ''),
                ),
              Text('Photos', style: theme.textTheme.small),
              SizedBox(
                height: 96,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    for (final (i, image) in _images.indexed)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Stack(
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(10),
                              child: SizedBox(
                                width: 96,
                                height: 96,
                                child: MarketImage(image.url),
                              ),
                            ),
                            Positioned(
                              right: 2,
                              top: 2,
                              child: IconButton.filledTonal(
                                tooltip: 'Retirer la photo',
                                visualDensity: VisualDensity.compact,
                                iconSize: 14,
                                onPressed: () =>
                                    setState(() => _images.removeAt(i)),
                                icon: const Icon(LucideIcons.x),
                              ),
                            ),
                            if (i == 0)
                              const Positioned(
                                left: 4,
                                bottom: 4,
                                child: Pill('Principale'),
                              ),
                          ],
                        ),
                      ),
                    if (_images.length < 8)
                      SizedBox(
                        width: 96,
                        child: ShadButton.outline(
                          enabled: !_uploading,
                          onPressed: _addPhoto,
                          child: _uploading
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Icon(LucideIcons.imagePlus),
                        ),
                      ),
                  ],
                ),
              ),
              field('Nom', ShadInput(controller: _name, maxLength: 120)),
              Row(
                spacing: 12,
                children: [
                  Expanded(
                    child: field(
                      'Prix (FCFA)',
                      ShadInput(
                        controller: _price,
                        keyboardType: TextInputType.number,
                      ),
                    ),
                  ),
                  Expanded(
                    child: field(
                      'Stock (vide = illimité)',
                      ShadInput(
                        controller: _stock,
                        keyboardType: TextInputType.number,
                      ),
                    ),
                  ),
                ],
              ),
              field(
                'Catégorie',
                DropdownButtonFormField<String>(
                  initialValue: _category,
                  hint: const Text('Choisir'),
                  items: [
                    for (final c in widget.categories)
                      DropdownMenuItem(value: c.id, child: Text(c.label)),
                  ],
                  onChanged: (v) => setState(() => _category = v),
                ),
              ),
              field(
                'État',
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final c in conditionLabels.entries)
                      ChoiceChip(
                        label: Text(c.value),
                        selected: _condition == c.key,
                        onSelected: (on) =>
                            setState(() => _condition = on ? c.key : null),
                      ),
                  ],
                ),
              ),
              field(
                'Description',
                ShadInput(controller: _description, maxLines: 5),
              ),
              if (product?.variants.isNotEmpty ?? false)
                Text(
                  'Options : ${product!.variants.map((v) => '${v.name} '
                      '(${v.values.join(', ')})').join(' · ')}. '
                  'Modifie-les sur viewzo.app.',
                  style: theme.textTheme.muted.copyWith(fontSize: 12),
                ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Publier sur le Marché'),
                subtitle: const Text(
                  'Il faut au moins une photo et une catégorie.',
                ),
                value: _published,
                onChanged: (v) => setState(() => _published = v),
              ),
              if (product != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Disponible'),
                  subtitle: const Text('Coupe pour mettre en pause'),
                  value: _active,
                  onChanged: (v) => setState(() => _active = v),
                ),
              if (_error != null)
                ShadAlert.destructive(
                  icon: const Icon(LucideIcons.circleAlert),
                  title: Text(_error!),
                ),
              ShadButton(
                enabled: !_busy && !_uploading,
                onPressed: _save,
                child: Text(_busy ? 'Enregistrement…' : 'Enregistrer'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

const _sessionLabels = {
  'ACCEPTED': ('Prévu', PillTone.pending),
  'INVITED': ('Invitation envoyée', PillTone.pending),
  'RUNNING': ('En direct', PillTone.paid),
  'ENDED': ('Terminé', PillTone.neutral),
  'MISSED': ('Non fait', PillTone.refused),
  'WITHDRAWN': ('Retiré', PillTone.refused),
  'DECLINED': ('Refusé', PillTone.refused),
  'CANCELLED': ('Annulé', PillTone.refused),
};

/// The shop's lives: "Programmer mon live" and what each live brought in.
class _LivesTab extends StatefulWidget {
  const _LivesTab({
    required this.api,
    required this.tiktok,
    required this.products,
  });
  final ApiClient api;
  final String? tiktok;
  final List<SellerProduct> products;

  @override
  State<_LivesTab> createState() => _LivesTabState();
}

class _LivesTabState extends State<_LivesTab> {
  List<SellerLive>? _lives;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final lives = await widget.api.myMarketLives();
      if (mounted) {
        setState(() {
          _lives = lives;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _plan() async {
    final done = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ScheduleLiveScreen(
          api: widget.api,
          tiktok: widget.tiktok,
          products: widget.products,
        ),
      ),
    );
    if (done == true) _load();
  }

  Future<void> _bookCreator() async {
    final done = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) =>
            BookCreatorScreen(api: widget.api, products: widget.products),
      ),
    );
    if (done == true) _load();
  }

  Future<void> _cancelBooking(SellerLive live) async {
    final late =
        live.sessions.firstOrNull?.status == 'ACCEPTED' &&
        live.startsAt != null &&
        live.startsAt!.difference(DateTime.now()) < const Duration(hours: 24);
    final ok = await showShadDialog<bool>(
      context: context,
      builder: (context) => ShadDialog.alert(
        title: const Text('Annuler la réservation ?'),
        description: Text(
          late
              ? 'Le live est dans moins de 24 heures : la moitié du prix '
                    'revient au créateur.'
              : 'Tu es remboursé en entier.',
        ),
        actions: [
          ShadButton.outline(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Garder'),
          ),
          ShadButton.destructive(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Annuler la réservation'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await widget.api.cancelBooking(live.id);
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  Future<void> _setPublic(SellerLive live, bool value) async {
    try {
      await widget.api.setLivePublic(live.id, value);
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final lives = _lives;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
        children: [
          Text(
            'Programme ton live TikTok : il apparaît dans les lives du '
            'Marché avec tes produits, et chaque « Acheter » pendant le live '
            'compte pour lui.',
            style: theme.textTheme.muted,
          ),
          const SizedBox(height: 12),
          ShadButton(
            width: double.infinity,
            leading: const Icon(LucideIcons.radio),
            onPressed: _plan,
            child: const Text('Programmer mon live'),
          ),
          const SizedBox(height: 8),
          ShadButton.outline(
            width: double.infinity,
            leading: const Icon(LucideIcons.userPlus),
            onPressed: _bookCreator,
            child: const Text('Réserver un créateur'),
          ),
          const SizedBox(height: 16),
          if (_error != null)
            ShadAlert.destructive(
              icon: const Icon(LucideIcons.circleAlert),
              title: Text(_error!),
            ),
          if (lives == null && _error == null) const SkeletonList(count: 1),
          if (lives != null && lives.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Text(
                'Aucun live pour l’instant.',
                textAlign: TextAlign.center,
                style: theme.textTheme.muted,
              ),
            ),
          for (final l in lives ?? const <SellerLive>[])
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: ShadCard(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 8,
                  children: [
                    Text(
                      l.title,
                      style: theme.textTheme.p.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (l.booking case final b?)
                      Text(
                        [
                          'Réservé${b.creator != null ? ' · ${b.creator}' : ''}',
                          '${formatFcfa(b.price)} en séquestre',
                          if (l.sessions.firstOrNull?.status == 'INVITED' &&
                              b.respondBy != null)
                            'réponse avant le ${liveDay(b.respondBy!).toLowerCase()} '
                                'à ${liveHour(b.respondBy!)}',
                          if (b.cost > 0)
                            '${formatFcfa(b.cost)} payés au créateur',
                          ?b.payoutReason,
                          ?l.statusReason,
                        ].join(' · '),
                        style: theme.textTheme.muted.copyWith(fontSize: 12),
                      ),
                    if (l.hiddenReason != null)
                      Text(
                        'Retiré du programme par l’équipe : ${l.hiddenReason}',
                        style: theme.textTheme.small.copyWith(
                          color: VzColors.red,
                        ),
                      ),
                    for (final s in l.sessions) ...[
                      Row(
                        spacing: 8,
                        children: [
                          Pill(
                            _sessionLabels[s.status]?.$1 ?? s.status,
                            tone:
                                _sessionLabels[s.status]?.$2 ??
                                PillTone.neutral,
                          ),
                          Expanded(
                            child: Text(
                              s.at == null
                                  ? '@${s.tiktokUsername}'
                                  : '${liveDay(s.at!)} à ${liveHour(s.at!)}',
                              style: theme.textTheme.small,
                            ),
                          ),
                        ],
                      ),
                      Text(
                        '${s.orders} commande${s.orders > 1 ? 's' : ''} · '
                        '${formatFcfa(s.ordersTotal)} · '
                        '${s.reminders} rappel${s.reminders > 1 ? 's' : ''}',
                        style: theme.textTheme.muted.copyWith(fontSize: 12),
                      ),
                    ],
                    SwitchListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: const Text('Afficher dans les lives du Marché'),
                      value: l.public,
                      onChanged: (v) => _setPublic(l, v),
                    ),
                    if (l.cancellable)
                      ShadButton.outline(
                        size: ShadButtonSize.sm,
                        onPressed: () => _cancelBooking(l),
                        child: const Text('Annuler la réservation'),
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// "Programmer mon live": title, day and hour, TikTok account, products.
class ScheduleLiveScreen extends StatefulWidget {
  const ScheduleLiveScreen({
    super.key,
    required this.api,
    required this.products,
    this.tiktok,
    this.pickDate,
    this.pickTime,
  });
  final ApiClient api;
  final List<SellerProduct> products;
  final String? tiktok;

  /// Replaced in tests.
  final Future<DateTime?> Function()? pickDate;
  final Future<TimeOfDay?> Function()? pickTime;

  @override
  State<ScheduleLiveScreen> createState() => _ScheduleLiveScreenState();
}

class _ScheduleLiveScreenState extends State<ScheduleLiveScreen> {
  final _title = TextEditingController();
  late final _tiktok = TextEditingController(text: widget.tiktok);
  DateTime? _day;
  TimeOfDay? _time;
  final Set<String> _chosen = {};
  bool _public = true;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    _tiktok.dispose();
    super.dispose();
  }

  Future<void> _pickDay() async {
    final now = DateTime.now();
    final day =
        await (widget.pickDate ??
            () => showDatePicker(
              context: context,
              firstDate: DateTime(now.year, now.month, now.day),
              lastDate: now.add(const Duration(days: 60)),
              initialDate: _day ?? now,
            ))();
    if (day != null && mounted) setState(() => _day = day);
  }

  Future<void> _pickTime() async {
    final time =
        await (widget.pickTime ??
            () => showTimePicker(
              context: context,
              initialTime: _time ?? const TimeOfDay(hour: 19, minute: 0),
            ))();
    if (time != null && mounted) setState(() => _time = time);
  }

  Future<void> _save() async {
    final day = _day;
    final time = _time;
    if (_title.text.trim().length < 3) {
      setState(() => _error = 'Donne un titre à ton live');
      return;
    }
    if (day == null || time == null) {
      setState(() => _error = 'Choisis le jour et l’heure');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final tiktok = _tiktok.text.trim();
      await widget.api.scheduleLive(
        title: _title.text.trim(),
        startsAt: DateTime(
          day.year,
          day.month,
          day.day,
          time.hour,
          time.minute,
        ),
        tiktokUsername: tiktok.isEmpty ? null : tiktok,
        productIds: _chosen.toList(),
        public: _public,
      );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final day = _day;
    final time = _time;
    return Scaffold(
      appBar: AppBar(title: const Text('Programmer mon live')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              Text(
                'Sur ton propre compte TikTok. Le jour J, ouvre le live depuis '
                'viewzo.app : Viewzo lit les commentaires et t’envoie les '
                'acheteurs sur WhatsApp.',
                style: theme.textTheme.muted,
              ),
              ShadInput(
                controller: _title,
                maxLength: 80,
                placeholder: const Text('Titre, ex. Nouvelle collection wax'),
              ),
              ShadButton.outline(
                onPressed: _pickDay,
                leading: const Icon(LucideIcons.calendar, size: 16),
                child: Text(day == null ? 'Jour' : liveDay(day)),
              ),
              ShadButton.outline(
                onPressed: _pickTime,
                leading: const Icon(LucideIcons.clock, size: 16),
                child: Text(
                  time == null
                      ? 'Heure'
                      : '${time.hour.toString().padLeft(2, '0')}h'
                            '${time.minute.toString().padLeft(2, '0')}',
                ),
              ),
              ShadInput(
                controller: _tiktok,
                placeholder: const Text('Compte TikTok, ex. @maboutique'),
              ),
              Text('Produits mis en avant', style: theme.textTheme.small),
              Text(
                _chosen.isEmpty
                    ? 'Aucun choisi : tous tes produits en ligne sont montrés.'
                    : '${_chosen.length} choisi${_chosen.length > 1 ? 's' : ''}',
                style: theme.textTheme.muted.copyWith(fontSize: 12),
              ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final p in widget.products)
                    FilterChip(
                      label: Text(p.name),
                      selected: _chosen.contains(p.id),
                      onSelected: (on) => setState(
                        () => on ? _chosen.add(p.id) : _chosen.remove(p.id),
                      ),
                    ),
                ],
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Afficher dans les lives du Marché'),
                value: _public,
                onChanged: (v) => setState(() => _public = v),
              ),
              if (_error != null)
                ShadAlert.destructive(
                  icon: const Icon(LucideIcons.circleAlert),
                  title: Text(_error!),
                ),
              ShadButton(
                enabled: !_busy,
                onPressed: _save,
                child: Text(_busy ? 'Enregistrement…' : 'Programmer'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
