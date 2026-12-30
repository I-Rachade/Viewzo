import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'theme.dart';

/// The "Vues vérifiées" seal: a violet disc, the segmented status ring of the
/// logo and the V, with the words around it. Violet on every background; the
/// paid green stays for money. Same drawing as the website's.
class VerifiedSeal extends StatelessWidget {
  const VerifiedSeal({
    super.key,
    this.size = 56,
    this.label = 'Vues vérifiées par Viewzo',
  });
  final double size;

  /// Read by screen readers; empty when the words beside it already say it.
  final String label;

  @override
  Widget build(BuildContext context) {
    final seal = CustomPaint(
      size: Size.square(size),
      painter: SealPainter(words: size >= 40),
    );
    return label.isEmpty
        ? ExcludeSemantics(child: seal)
        : Semantics(label: label, image: true, child: seal);
  }
}

/// Paints the seal on a 120-unit grid, like the SVG.
class SealPainter extends CustomPainter {
  const SealPainter({this.words = true});

  /// Too small to read under 40: the ring and the V say it alone.
  final bool words;

  static const _text = 'VUES VÉRIFIÉES · VIEWZO · CODE VZ · ';

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 120);
    const c = Offset(60, 60);
    canvas.drawCircle(c, 58, Paint()..color = VzColors.violet);

    // The ring: 6 dashes as in the logo, from -80°.
    const r = 34.0;
    const gap = 3.6;
    const segments = 6;
    const dash = 2 * math.pi * r / segments - gap;
    final ring = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3.5
      ..strokeCap = StrokeCap.round;
    for (var i = 0; i < segments; i++) {
      canvas.drawArc(
        Rect.fromCircle(center: c, radius: r),
        -80 * math.pi / 180 + i * (dash + gap) / r,
        dash / r,
        false,
        ring,
      );
    }
    canvas.drawPath(
      Path()
        ..moveTo(47, 53)
        ..lineTo(60, 73)
        ..lineTo(73, 53),
      Paint()
        ..color = Colors.white
        ..style = PaintingStyle.stroke
        ..strokeWidth = 8
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round,
    );

    if (words) {
      // Letter by letter along a circle of radius 44, from the left.
      final step = 2 * math.pi / _text.length;
      for (var i = 0; i < _text.length; i++) {
        final a = math.pi + i * step + step / 2;
        final letter = TextPainter(
          text: TextSpan(
            text: _text[i],
            style: const TextStyle(
              fontFamily: 'Sora',
              fontWeight: FontWeight.w700,
              fontSize: 10.4,
              color: Colors.white,
              height: 1,
            ),
          ),
          textDirection: TextDirection.ltr,
        )..layout();
        canvas.save();
        canvas.translate(60 + 44 * math.cos(a), 60 + 44 * math.sin(a));
        canvas.rotate(a + math.pi / 2);
        letter.paint(canvas, Offset(-letter.width / 2, -letter.height * 0.8));
        canvas.restore();
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(SealPainter old) => old.words != words;
}

/// The small tag beside a number of views: seal and words.
class VerifiedTag extends StatelessWidget {
  const VerifiedTag(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 6,
      children: [
        const VerifiedSeal(size: 18, label: ''),
        Flexible(
          child: Text(
            text,
            style: TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 13,
              color: dark ? const Color(0xFFC9BEFF) : VzColors.violet,
            ),
          ),
        ),
      ],
    );
  }
}
