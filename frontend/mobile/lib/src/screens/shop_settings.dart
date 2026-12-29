import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart' show siteUrl;
import '../market_models.dart';
import '../store.dart';
import '../ui/country_select.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';
import 'market_parts.dart';
import 'product_editor_screen.dart' show pickShopPhotos;

/// What this form changes; the rest goes back to the API as it came.
const _kept = [
  'slug',
  'coverId',
  'zedeka',
  'pickupAddress',
  'pickupLatitude',
  'pickupLongitude',
];

const _texts = [
  'name',
  'tagline',
  'description',
  'city',
  'address',
  'whatsapp',
  'tiktok',
  'hours',
  'deliveryInfo',
  'deliveryDelay',
  'exchangePolicy',
];

class _FoldPanel extends StatelessWidget {
  const _FoldPanel({
    required this.title,
    required this.hint,
    required this.child,
  });
  final String title;
  final String hint;
  final Widget child;

  @override
  Widget build(BuildContext context) => Panel(
    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
    children: [Fold(title: title, hint: hint, child: child)],
  );
}

/// The shop's page: who it is and what buyers need to know. Without a shop,
/// the way to open one.
class ShopSettings extends StatefulWidget {
  const ShopSettings({
    super.key,
    required this.store,
    required this.shop,
    required this.onSaved,
  });
  final AppStore store;
  final OwnShop? shop;
  final ValueChanged<OwnShop> onSaved;

  @override
  State<ShopSettings> createState() => _ShopSettingsState();
}

class _ShopSettingsState extends State<ShopSettings> {
  late final _fields = {
    for (final key in _texts)
      key: TextEditingController(
        text:
            widget.shop?.json[key] as String? ??
            // Their own number, most of the time.
            (key == 'whatsapp' ? widget.store.user.phone : null),
      ),
  };
  late String _country = widget.shop?.country ?? widget.store.user.country;
  late String? _logoId = widget.shop?.logoId;
  late String? _logoUrl = widget.shop?.logoUrl;
  bool _busy = false;
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    for (final c in _fields.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _logo() async {
    try {
      final file = (await pickShopPhotos(camera: false)).firstOrNull;
      if (file == null || !mounted) return;
      setState(() => _sending = true);
      final image = await widget.store.api.uploadShopImage(
        await file.readAsBytes(),
        file.name,
      );
      if (mounted) {
        setState(() {
          _logoId = image.id;
          _logoUrl = image.url;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _save() async {
    String? text(String key) {
      final value = _fields[key]!.text.trim();
      return value.isEmpty ? null : value;
    }

    if ((text('name') ?? '').length < 2 || text('whatsapp') == null) {
      setState(() => _error = 'Il faut au moins un nom et un numéro WhatsApp.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final was = widget.shop?.json;
    final canDeliver = was?['zedekaAvailable'] == true;
    try {
      final saved = await widget.store.api.saveShop({
        for (final key in _texts) key: text(key),
        'country': _country,
        'logoId': _logoId,
        if (was != null)
          for (final key in _kept)
            if (canDeliver || key == 'slug' || key == 'coverId') key: was[key],
      });
      if (!mounted) return;
      setState(() => _busy = false);
      showVzToast(
        context,
        was == null ? 'Ta boutique est ouverte' : 'Boutique enregistrée',
      );
      widget.onSaved(saved);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = marketMessage(e);
        });
      }
    }
  }

  Widget _input(
    String key,
    String label,
    String example, {
    int max = 160,
    int lines = 1,
    String? hint,
    TextInputType? keyboard,
  }) => Field(
    label,
    hint: hint,
    child: ShadInput(
      key: Key('shop-$key'),
      controller: _fields[key],
      maxLength: max,
      maxLines: lines,
      keyboardType: keyboard,
      placeholder: Text(example),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final shop = widget.shop;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Panel(
          title: 'Ta boutique',
          gap: 16,
          children: [
            Row(
              spacing: 14,
              children: [
                ShopThumb(_logoUrl, size: 60, round: true),
                VzButton.small(
                  _logoUrl == null ? 'Ajouter un logo' : 'Changer le logo',
                  busy: _sending,
                  onPressed: _logo,
                ),
              ],
            ),
            _input('name', 'Nom', 'Mode & Beauté Lomé', max: 60),
            _input(
              'tagline',
              'Ce que tu vends, en une ligne',
              'Robes, sacs et chaussures à Lomé',
              max: 80,
            ),
            _input(
              'whatsapp',
              'WhatsApp',
              '+228 90 00 00 00',
              max: 24,
              hint: 'Les acheteurs t’écrivent ici',
              keyboard: TextInputType.phone,
            ),
          ],
        ),
        _FoldPanel(
          title: 'Où te trouver',
          hint: 'Pays, ville, adresse, TikTok',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              CountrySelect(
                api: widget.store.api,
                named: true,
                value: _country,
                onChanged: (c) => setState(() => _country = c),
              ),
              _input('city', 'Ville', 'Lomé', max: 60),
              _input('address', 'Adresse', 'Marché d’Adawlato, boutique 12'),
              _input('tiktok', 'Compte TikTok', '@maboutique', max: 25),
            ],
          ),
        ),
        _FoldPanel(
          title: 'Ce que l’acheteur veut savoir',
          hint: 'Horaires, livraison, échange, présentation',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 14,
            children: [
              _input('hours', 'Horaires', 'Du lundi au samedi, 9 h à 18 h'),
              _input(
                'deliveryInfo',
                'Livraison',
                '1 000 FCFA à Lomé',
                max: 200,
              ),
              _input(
                'deliveryDelay',
                'Délai',
                'Le jour même avant midi',
                max: 80,
              ),
              _input(
                'exchangePolicy',
                'Échange',
                'Sous 3 jours, article non porté',
                max: 200,
              ),
              _input(
                'description',
                'Présentation',
                'Ton histoire, tes matières…',
                max: 1500,
                lines: 4,
              ),
            ],
          ),
        ),
        if (_error != null)
          ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
        VzButton(
          shop == null ? 'Ouvrir ma boutique' : 'Enregistrer',
          kind: shop == null ? ButtonKind.coral : ButtonKind.primary,
          busy: _busy,
          onPressed: _save,
        ),
        const SizedBox(height: 14),
        if (shop != null)
          RowPanel(
            children: [
              RowItem(
                icon: LucideIcons.truck,
                title: 'Livraison Zedeka',
                subtitle: shop.zedeka
                    ? 'Active. Se change sur viewzo.app'
                    : 'À activer sur viewzo.app, à Lomé',
                onTap: () => openSite('/boutique?tab=reglages'),
              ),
              RowItem(
                icon: LucideIcons.eye,
                title: 'Voir ma page',
                subtitle: '${Uri.parse(siteUrl).host}/b/${shop.slug}',
                onTap: () => openSite('/b/${shop.slug}'),
              ),
              RowItem(
                icon: LucideIcons.messageCircle,
                title: 'Questions de l’équipe',
                onTap: () => widget.store.go('/boutique/questions'),
              ),
            ],
          ),
      ],
    );
  }
}
