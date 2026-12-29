import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../country_names.dart';
import '../market_models.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

// Pieces shared by the Marché, the shop and the lives.

String marketMessage(Object e) => e is ApiException && e.code == 'MODULE_OFF'
    ? 'Le Marché n’est pas disponible pour le moment.'
    : messageOf(e);

String place(String? city, String country) =>
    [?city, countryNames[country] ?? country].join(', ');

/// A product or shop picture, with a quiet placeholder while it loads or
/// when there is none.
class MarketImage extends StatelessWidget {
  const MarketImage(this.url, {super.key, this.icon = LucideIcons.image});
  final String? url;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final placeholder = ColoredBox(
      color: colors.muted,
      child: Center(child: Icon(icon, size: 20, color: colors.mutedForeground)),
    );
    final url = this.url;
    if (url == null) return placeholder;
    return LayoutBuilder(
      builder: (context, box) => Image.network(
        url,
        fit: BoxFit.cover,
        // Decoded at the size it is shown: a grid of photos stays light.
        cacheWidth: box.maxWidth.isFinite && box.maxWidth > 0
            ? (box.maxWidth * MediaQuery.devicePixelRatioOf(context)).ceil()
            : null,
        errorBuilder: (_, _, _) => placeholder,
        loadingBuilder: (_, child, progress) =>
            progress == null ? child : placeholder,
      ),
    );
  }
}

/// The small picture at the left of a row.
class ShopThumb extends StatelessWidget {
  const ShopThumb(this.url, {super.key, this.size = 44, this.round = false});
  final String? url;
  final double size;
  final bool round;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: ClipRRect(
      borderRadius: BorderRadius.circular(round ? 99 : 12),
      child: SizedBox.square(
        dimension: size,
        child: MarketImage(url, icon: LucideIcons.shoppingBag),
      ),
    ),
  );
}

class Verified extends StatelessWidget {
  const Verified({super.key});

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
    final colors = ShadTheme.of(context).colorScheme;
    final p = product;
    return Semantics(
      button: true,
      child: Pressable(
        child: GestureDetector(
          onTap: onTap,
          child: Container(
            clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(
              color: colors.card,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: colors.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                AspectRatio(
                  aspectRatio: 1.1,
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
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 2,
                    children: [
                      Text(
                        p.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 14),
                      ),
                      Text(
                        formatFcfa(p.price),
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Two columns of products.
class ProductGrid extends StatelessWidget {
  const ProductGrid({super.key, required this.products, required this.onOpen});
  final List<MarketProduct> products;
  final ValueChanged<MarketProduct> onOpen;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final columns = box.maxWidth > 600 ? 3 : 2;
      final width = (box.maxWidth - 12 * (columns - 1)) / columns;
      return Wrap(
        spacing: 12,
        runSpacing: 12,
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

/// The next live on a dark band, with its reminder; in coral once it is on.
class LiveBand extends StatelessWidget {
  const LiveBand({
    super.key,
    required this.title,
    required this.detail,
    required this.action,
    required this.onAction,
    this.imageUrl,
    this.onTap,
  });

  /// The next live of a shop, on its page or on a product.
  factory LiveBand.badge(LiveBadge badge, String shop) => LiveBand(
    title: badge.live
        ? 'En direct maintenant'
        : 'Live ${nearDayTime(badge.at)}',
    detail: '$shop, sur TikTok',
    action: badge.live ? 'Regarder' : 'Voir',
    onAction: () => openLink(badge.tiktokUrl),
  );

  final String title;
  final String detail;
  final String action;
  final VoidCallback onAction;
  final String? imageUrl;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Material(
      color: VzColors.ink,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap ?? onAction,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
          child: Row(
            spacing: 12,
            children: [
              if (imageUrl != null)
                ShopThumb(imageUrl)
              else
                const Icon(LucideIcons.radio, color: VzColors.coral, size: 22),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: const TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      detail,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Color(0xFFB9B7C8),
                        fontSize: 13,
                      ),
                    ),
                  ],
                ),
              ),
              TextButton(
                onPressed: onAction,
                style: TextButton.styleFrom(
                  foregroundColor: VzColors.coral,
                  minimumSize: const Size(48, 48),
                ),
                child: Text(
                  action,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
