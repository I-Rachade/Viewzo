import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:share_plus/share_plus.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/verified_seal.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';

/// Hands the image to the phone's sheet: WhatsApp, TikTok… Replaced in tests.
Future<void> Function(List<int> png, String name) shareImage =
    (png, name) async {
      try {
        await SharePlus.instance.share(
          ShareParams(
            files: [
              XFile.fromData(
                Uint8List.fromList(png),
                mimeType: 'image/png',
                name: name,
              ),
            ],
          ),
        );
      } catch (_) {
        // Closed, or no app to share with.
      }
    };

/// "Partager sur mon statut": the pay receipt as a 1080 × 1920 image. Light
/// or dark, amount shown or hidden. Never the number or the family name.
class StatusReceiptScreen extends StatefulWidget {
  const StatusReceiptScreen({
    super.key,
    required this.payment,
    required this.firstName,
  });
  final Payment payment;
  final String? firstName;

  @override
  State<StatusReceiptScreen> createState() => _StatusReceiptScreenState();
}

class _StatusReceiptScreenState extends State<StatusReceiptScreen> {
  final _card = GlobalKey();
  bool _dark = false;
  bool _hideAmount = false;
  bool _busy = false;

  Future<void> _share() async {
    setState(() => _busy = true);
    try {
      final boundary =
          _card.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await boundary.toImage(
        pixelRatio: 1080 / boundary.size.width,
      );
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      await shareImage(
        data!.buffer.asUint8List(),
        'viewzo-recu-${widget.payment.reference}.png',
      );
    } catch (_) {
      if (mounted) showVzToast(context, 'L’image n’a pas pu être créée.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Partager sur mon statut')),
    body: SafeArea(
      child: ListView(
        padding: pagePadding,
        children: [
          Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 240),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(16),
                child: RepaintBoundary(
                  key: _card,
                  child: AspectRatio(
                    aspectRatio: 9 / 16,
                    child: FittedBox(
                      child: StatusReceiptCard(
                        payment: widget.payment,
                        firstName: widget.firstName,
                        dark: _dark,
                        hideAmount: _hideAmount,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 18),
          Wrap(
            spacing: 8,
            children: [
              Choice(
                'Clair',
                selected: !_dark,
                onTap: () => setState(() => _dark = false),
              ),
              Choice(
                'Sombre',
                selected: _dark,
                onTap: () => setState(() => _dark = true),
              ),
            ],
          ),
          const SizedBox(height: 8),
          SwitchRow(
            key: const Key('hide-amount'),
            title: 'Cacher le montant',
            value: _hideAmount,
            onChanged: (v) => setState(() => _hideAmount = v),
          ),
          const SizedBox(height: 14),
          const Hint(
            'Ni ton numéro ni ton nom de famille n’apparaissent. Avec le '
            'montant affiché, le numéro du reçu permet à chacun de vérifier '
            'qu’il est vrai.',
          ),
          const SizedBox(height: 14),
          VzButton(
            'Partager l’image',
            icon: LucideIcons.share2,
            busy: _busy,
            onPressed: _share,
          ),
        ],
      ),
    ),
  );
}

/// The image itself, drawn at 1080 × 1920 like the website's.
class StatusReceiptCard extends StatelessWidget {
  const StatusReceiptCard({
    super.key,
    required this.payment,
    required this.firstName,
    required this.dark,
    required this.hideAmount,
  });
  final Payment payment;
  final String? firstName;
  final bool dark;
  final bool hideAmount;

  @override
  Widget build(BuildContext context) {
    final bg = dark ? VzColors.ink : VzColors.mist;
    final text = dark ? Colors.white : VzColors.ink;
    final muted = dark ? VzColors.mutedDark : const Color(0xFF5C5A6B);
    final card = dark ? const Color(0xFF1F1E29) : Colors.white;
    final line = dark ? VzColors.nightLine : VzColors.line;
    // First name only, never the family name.
    final first = firstName?.trim().split(RegExp(r'\s+')).first;
    TextStyle sora(double size, {Color? color, FontWeight? weight}) =>
        TextStyle(
          fontFamily: 'Sora',
          fontWeight: weight ?? FontWeight.w800,
          fontSize: size,
          color: color ?? text,
          height: 1.1,
        );
    TextStyle dm(double size, Color color) => TextStyle(
      fontFamily: 'DMSans',
      fontWeight: FontWeight.w500,
      fontSize: size,
      color: color,
    );
    final rows = [
      ('Retiré sur', operatorLabel(payment.operator)),
      ('Le', day(payment.completedAt ?? payment.createdAt)),
      // With the amount hidden, no receipt number: the public check answers
      // yes or no on an amount, which would let anyone guess the hidden one.
      if (!hideAmount) ('Reçu n°', payment.reference),
    ];
    return MediaQuery(
      // Its own sizes, whatever the phone's text setting.
      data: MediaQuery.of(context).copyWith(textScaler: TextScaler.noScaling),
      child: Container(
        width: 1080,
        height: 1920,
        padding: const EdgeInsets.fromLTRB(90, 110, 90, 70),
        decoration: BoxDecoration(
          gradient: RadialGradient(
            center: const Alignment(0.7, -1),
            radius: 1.3,
            colors: [
              dark ? VzColors.violetTintDark : const Color(0xFFE6E0FF),
              bg,
            ],
            stops: const [0, 0.6],
          ),
        ),
        child: Stack(
          children: [
            Positioned(
              right: 0,
              top: 210,
              child: Transform.rotate(
                angle: -0.14,
                child: const VerifiedSeal(size: 210, label: ''),
              ),
            ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  spacing: 22,
                  children: [
                    VzMark(
                      size: 84,
                      outline: dark
                          ? Colors.white.withValues(alpha: 0.16)
                          : null,
                    ),
                    Text('Viewzo', style: sora(46)),
                  ],
                ),
                const SizedBox(height: 260),
                if (first != null && first.isNotEmpty)
                  Text(first, style: dm(44, muted)),
                const SizedBox(height: 20),
                if (hideAmount)
                  Text('Payé.', style: sora(120))
                else
                  Text.rich(
                    TextSpan(
                      children: [
                        TextSpan(text: count(payment.amount)),
                        WidgetSpan(
                          alignment: PlaceholderAlignment.top,
                          child: Padding(
                            padding: const EdgeInsets.only(left: 16),
                            child: Text(
                              'FCFA',
                              style: sora(64, color: VzColors.paid),
                            ),
                          ),
                        ),
                      ],
                    ),
                    style: sora(150),
                  ),
                const SizedBox(height: 16),
                Text(
                  hideAmount ? 'avec' : 'gagnés avec',
                  style: sora(58, weight: FontWeight.w700),
                ),
                Text(
                  'mes vues.',
                  style: sora(
                    58,
                    weight: FontWeight.w700,
                    color: VzColors.coral,
                  ),
                ),
                const SizedBox(height: 90),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 50,
                    vertical: 26,
                  ),
                  decoration: BoxDecoration(
                    color: card,
                    borderRadius: BorderRadius.circular(40),
                    border: Border.all(color: line, width: 2),
                  ),
                  child: Column(
                    children: [
                      for (final (i, (name, value)) in rows.indexed)
                        Container(
                          padding: const EdgeInsets.symmetric(vertical: 20),
                          decoration: BoxDecoration(
                            border: i < rows.length - 1
                                ? Border(
                                    bottom: BorderSide(color: line, width: 2),
                                  )
                                : null,
                          ),
                          child: Row(
                            children: [
                              Expanded(child: Text(name, style: dm(34, muted))),
                              Text(
                                value,
                                style: sora(34, weight: FontWeight.w700),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
                ),
                const Spacer(),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(50),
                  decoration: BoxDecoration(
                    color: VzColors.violet,
                    borderRadius: BorderRadius.circular(40),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Ton audience vaut de l’argent.\nTes vues, payées.',
                        style: sora(
                          46,
                          weight: FontWeight.w700,
                          color: Colors.white,
                        ),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        'viewzo.app',
                        style: dm(32, const Color(0xFFD9D2FF)),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 26),
                if (!hideAmount)
                  Center(
                    child: Text(
                      'Vérifier ce reçu : viewzo.app/verifier · ${payment.reference}',
                      style: dm(26, muted),
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
