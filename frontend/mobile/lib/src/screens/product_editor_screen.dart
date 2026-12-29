import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../market_models.dart';
import '../store.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import 'market_parts.dart';

/// The camera, or the photos already taken; replaced in tests. Made small
/// enough to go through on a mobile connection.
Future<List<XFile>> Function({required bool camera}) pickShopPhotos =
    ({required camera}) async {
      final picker = ImagePicker();
      if (camera) {
        final photo = await picker.pickImage(
          source: ImageSource.camera,
          maxWidth: 1600,
          maxHeight: 1600,
          imageQuality: 82,
        );
        return [?photo];
      }
      return picker.pickMultiImage(
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 82,
      );
    };

const _maxPhotos = 8;

typedef _Option = ({TextEditingController name, TextEditingController values});

/// The photos first, then a name, a price and a stock: enough to sell. The
/// rest waits, folded. Closes with true once saved.
class ProductEditorScreen extends StatefulWidget {
  const ProductEditorScreen({
    super.key,
    required this.store,
    required this.categories,
    this.product,
    this.open = true,
  });
  final AppStore store;
  final List<MarketCategory> categories;
  final SellerProduct? product;

  /// The seller has a shop: without one, products only serve in lives.
  final bool open;

  @override
  State<ProductEditorScreen> createState() => _ProductEditorScreenState();
}

class _ProductEditorScreenState extends State<ProductEditorScreen> {
  late final _was = widget.product;
  late final _name = TextEditingController(text: _was?.name);
  late final _price = TextEditingController(text: _was?.price.toString());
  late final _stock = TextEditingController(text: _was?.stock?.toString());
  late final _description = TextEditingController(text: _was?.description);
  late final _images = [...?_was?.images];
  late String? _category = _was?.categoryId;
  late String? _condition = _was == null ? 'NEW' : _was.condition;
  late final List<_Option> _options = [
    for (final v in _was?.variants ?? const <ProductVariant>[])
      _option(v.name, v.values.join(', ')),
  ];
  int _sending = 0;
  // What is being saved: online, or as a draft.
  bool? _saving;
  String? _error;

  bool get _hidden => _was?.hidden ?? false;
  bool get _canPublish => widget.open && !_hidden;

  static _Option _option(String name, String values) => (
    name: TextEditingController(text: name),
    values: TextEditingController(text: values),
  );

  @override
  void dispose() {
    for (final c in [
      _name,
      _price,
      _stock,
      _description,
      for (final o in _options) ...[o.name, o.values],
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _photos({required bool camera}) async {
    final List<XFile> picked;
    try {
      picked = await pickShopPhotos(camera: camera);
    } on PlatformException {
      setState(
        () => _error =
            'L’appareil photo ne s’ouvre pas. Autorise-le dans les réglages, '
            'ou choisis dans tes photos.',
      );
      return;
    }
    if (!mounted || picked.isEmpty) return;
    final files = picked.take(_maxPhotos - _images.length).toList();
    setState(() {
      _sending += files.length;
      _error = null;
    });
    for (final file in files) {
      try {
        final image = await widget.store.api.uploadShopImage(
          await file.readAsBytes(),
          file.name,
        );
        if (mounted) setState(() => _images.add(image));
      } catch (e) {
        if (mounted) setState(() => _error = marketMessage(e));
      } finally {
        if (mounted) setState(() => _sending--);
      }
    }
  }

  Future<void> _save({required bool publish}) async {
    final price = int.tryParse(_price.text);
    final problem = _name.text.trim().length < 2
        ? 'Donne un nom au produit.'
        : price == null
        ? 'Écris le prix.'
        : publish && _images.isEmpty
        ? 'Ajoute au moins une photo pour mettre en ligne.'
        : publish && _category == null
        ? 'Choisis une catégorie : c’est là que les acheteurs cherchent.'
        : null;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    setState(() {
      _saving = publish;
      _error = null;
    });
    final body = <String, dynamic>{
      'name': _name.text.trim(),
      'price': price,
      'stock': int.tryParse(_stock.text),
      'description': _description.text.trim().isEmpty
          ? null
          : _description.text.trim(),
      'categoryId': _category,
      'condition': _condition,
      'images': [for (final i in _images) i.id],
      'variants': [
        for (final o in _options)
          if (o.name.text.trim().isNotEmpty && o.values.text.trim().isNotEmpty)
            {
              'name': o.name.text.trim(),
              'values': [
                for (final v in o.values.text.split(','))
                  if (v.trim().isNotEmpty) v.trim(),
              ],
            },
      ],
      'published': publish,
    };
    try {
      final was = _was;
      was == null
          ? await widget.store.api.createMarketProduct(body)
          : await widget.store.api.updateMarketProduct(was.id, body);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _saving = null;
          _error = marketMessage(e);
        });
      }
    }
  }

  Future<void> _pickCategory() async {
    final picked = await openSheet<String>(
      context,
      title: 'Catégorie',
      child: Builder(
        builder: (context) => RowList(
          indent: 0,
          children: [
            for (final c in widget.categories)
              RowItem(
                title: c.name,
                trailing: c.id == _category
                    ? const Icon(LucideIcons.check, size: 18)
                    : const SizedBox.shrink(),
                onTap: () => Navigator.pop(context, c.id),
              ),
          ],
        ),
      ),
    );
    if (picked != null) setState(() => _category = picked);
  }

  @override
  Widget build(BuildContext context) {
    final online = _was?.published ?? false;
    final busy = _saving != null || _sending > 0;
    final category = widget.categories
        .where((c) => c.id == _category)
        .firstOrNull;
    Widget number(String label, TextEditingController c, String empty) =>
        Expanded(
          child: Field(
            label,
            child: ShadInput(
              key: Key(label),
              controller: c,
              keyboardType: TextInputType.number,
              placeholder: Text(empty),
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(9),
              ],
            ),
          ),
        );
    return Scaffold(
      appBar: AppBar(
        title: Text(_was == null ? 'Nouveau produit' : 'Modifier le produit'),
      ),
      body: SafeArea(
        child: ListView(
          padding: pagePadding,
          children: [
            _gallery(),
            const SizedBox(height: 10),
            const Hint('Les photos sont allégées avant l’envoi.'),
            if (_images.length + _sending < _maxPhotos)
              VzLink(
                'Choisir dans mes photos',
                onTap: () => _photos(camera: false),
              ),
            const SizedBox(height: 14),
            Field(
              'Nom',
              child: ShadInput(
                key: const Key('Nom'),
                controller: _name,
                maxLength: 120,
                placeholder: const Text('Pagne wax 6 yards'),
              ),
            ),
            const SizedBox(height: 14),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                number('Prix, en FCFA', _price, '12 000'),
                number('Stock', _stock, 'Sans limite'),
              ],
            ),
            const SizedBox(height: 14),
            RowPanel(
              children: [
                RowItem(
                  title: 'Catégorie',
                  subtitle: category?.name ?? 'À choisir',
                  onTap: _pickCategory,
                ),
              ],
            ),
            Panel(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              children: [
                Fold(
                  title: 'Plus de détails',
                  hint: 'Tailles, état, description',
                  open: _was != null,
                  child: _details(),
                ),
              ],
            ),
            if (_error != null)
              ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
            VzButton(
              _canPublish && !online ? 'Mettre en ligne' : 'Enregistrer',
              kind: ButtonKind.coral,
              busy: _saving != null && (_saving! || !_canPublish || online),
              onPressed: busy ? null : () => _save(publish: _canPublish),
            ),
            if (_canPublish && !online) ...[
              const SizedBox(height: 10),
              VzButton(
                'Garder en brouillon',
                kind: ButtonKind.outline,
                busy: _saving == false,
                onPressed: busy ? null : () => _save(publish: false),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _gallery() => LayoutBuilder(
    builder: (context, box) {
      final colors = ShadTheme.of(context).colorScheme;
      final side = (box.maxWidth - 20) / 3;
      Widget tile(Widget child) => SizedBox.square(
        dimension: side,
        child: ClipRRect(borderRadius: BorderRadius.circular(14), child: child),
      );
      return Wrap(
        spacing: 10,
        runSpacing: 10,
        children: [
          for (final image in _images)
            tile(
              Stack(
                fit: StackFit.expand,
                children: [
                  MarketImage(image.url),
                  Positioned(
                    top: 0,
                    right: 0,
                    child: IconButton(
                      tooltip: 'Retirer la photo',
                      onPressed: () => setState(() => _images.remove(image)),
                      icon: const DecoratedBox(
                        decoration: BoxDecoration(
                          color: VzColors.ink,
                          shape: BoxShape.circle,
                        ),
                        child: Padding(
                          padding: EdgeInsets.all(5),
                          child: Icon(
                            LucideIcons.x,
                            size: 14,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          for (var i = 0; i < _sending; i++)
            tile(
              ColoredBox(
                color: colors.muted,
                child: const Center(
                  child: SizedBox.square(
                    dimension: 22,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ),
              ),
            ),
          if (_images.length + _sending < _maxPhotos)
            tile(
              Material(
                color: colors.card,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                  side: BorderSide(color: colors.border, width: 1.5),
                ),
                child: InkWell(
                  borderRadius: BorderRadius.circular(14),
                  onTap: () => _photos(camera: true),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    spacing: 6,
                    children: [
                      Icon(LucideIcons.camera, color: colors.primary),
                      const Text(
                        'Photo',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      );
    },
  );

  Widget _details() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      for (final o in _options)
        Row(
          spacing: 8,
          children: [
            Expanded(
              flex: 2,
              child: ShadInput(
                controller: o.name,
                maxLength: 30,
                placeholder: const Text('Taille'),
              ),
            ),
            Expanded(
              flex: 3,
              child: ShadInput(
                controller: o.values,
                placeholder: const Text('S, M, L'),
              ),
            ),
            IconButton(
              tooltip: 'Retirer',
              icon: const Icon(LucideIcons.x, size: 18),
              onPressed: () => setState(() => _options.remove(o)),
            ),
          ],
        ),
      if (_options.length < 3)
        VzButton(
          'Une taille, une couleur…',
          icon: LucideIcons.plus,
          kind: ButtonKind.outline,
          height: 44,
          onPressed: () => setState(
            () => _options.add(
              _option(_options.isEmpty ? 'Taille' : 'Couleur', ''),
            ),
          ),
        ),
      Field(
        'État',
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final MapEntry(:key, :value) in conditionLabels.entries)
              Choice(
                value,
                selected: _condition == key,
                onTap: () =>
                    setState(() => _condition = _condition == key ? null : key),
              ),
          ],
        ),
      ),
      Field(
        'Description',
        child: ShadInput(
          controller: _description,
          maxLines: 4,
          maxLength: 2000,
          placeholder: const Text('Matière, mesures, entretien…'),
        ),
      ),
    ],
  );
}
