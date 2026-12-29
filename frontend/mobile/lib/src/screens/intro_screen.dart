import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../ui/parts.dart';
import '../ui/theme.dart';

const _seenKey = 'viewzo.intro';

/// Whether this phone already showed the three welcome screens.
Future<bool> introSeen() async =>
    (await SharedPreferences.getInstance()).getBool(_seenKey) ?? false;

const _pages = [
  (
    icon: LucideIcons.megaphone,
    title: 'Une marque lance une campagne',
    text:
        'Tu vois le tarif avant d’accepter : par exemple 450 FCFA pour '
        '1 000 vues.',
  ),
  (
    icon: LucideIcons.shieldCheck,
    title: 'Tu publies, Viewzo vérifie',
    text:
        'Tu envoies une capture. Seules les vues vérifiées comptent, à '
        'partir de 500.',
  ),
  (
    icon: LucideIcons.wallet,
    title: 'Tu reçois ton argent',
    text:
        'Par Mobile Money. Les gains du mois sont disponibles le 1er du '
        'mois suivant.',
  ),
];

/// How Viewzo works in three screens, after the opening. Shown once, then
/// [next] takes its place.
class IntroScreen extends StatefulWidget {
  const IntroScreen({super.key, required this.next});
  final Widget next;

  @override
  State<IntroScreen> createState() => _IntroScreenState();
}

class _IntroScreenState extends State<IntroScreen> {
  final _controller = PageController();
  int _page = 0;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _leave() {
    // Nothing to wait for: at worst the screens show once more.
    SharedPreferences.getInstance()
        .then((prefs) => prefs.setBool(_seenKey, true))
        .ignore();
    Navigator.of(context).pushReplacement(
      PageRouteBuilder<void>(
        transitionDuration: VzMotion.of(context, VzMotion.wide),
        pageBuilder: (_, _, _) => widget.next,
        transitionsBuilder: (_, animation, _, child) =>
            FadeTransition(opacity: animation, child: child),
      ),
    );
  }

  void _continue() {
    if (_page == _pages.length - 1) return _leave();
    final speed = VzMotion.of(context, VzMotion.wide);
    speed == Duration.zero
        ? _controller.jumpToPage(_page + 1)
        : _controller.nextPage(duration: speed, curve: VzMotion.easeOut);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: VzColors.ink,
    body: SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(28, 12, 16, 0),
            child: Row(
              children: [
                const Expanded(
                  child: Text(
                    'Viewzo',
                    style: TextStyle(
                      fontFamily: 'Sora',
                      fontWeight: FontWeight.w800,
                      fontSize: 20,
                      color: Colors.white,
                    ),
                  ),
                ),
                TextButton(
                  onPressed: _leave,
                  style: TextButton.styleFrom(
                    foregroundColor: VzColors.mutedDark,
                    minimumSize: const Size(64, 48),
                  ),
                  child: const Text('Passer'),
                ),
              ],
            ),
          ),
          Expanded(
            child: PageView(
              controller: _controller,
              onPageChanged: (page) => setState(() => _page = page),
              children: [for (final page in _pages) _Page(page)],
            ),
          ),
          Semantics(
            label: 'Écran ${_page + 1} sur ${_pages.length}',
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (var i = 0; i < _pages.length; i++)
                  AnimatedContainer(
                    duration: VzMotion.of(context, VzMotion.standard),
                    margin: const EdgeInsets.symmetric(horizontal: 4),
                    width: i == _page ? 24 : 8,
                    height: 8,
                    decoration: BoxDecoration(
                      color: i == _page
                          ? VzColors.coral
                          : const Color(0xFF3A3848),
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(28, 28, 28, 24),
            child: VzButton(
              _page == _pages.length - 1 ? 'Créer mon compte' : 'Continuer',
              kind: ButtonKind.coral,
              height: 56,
              onPressed: _continue,
            ),
          ),
        ],
      ),
    ),
  );
}

class _Page extends StatelessWidget {
  const _Page(this.page);
  final ({IconData icon, String title, String text}) page;

  @override
  Widget build(BuildContext context) => Center(
    // Large letters on a small phone: it scrolls instead of overflowing.
    child: SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 16),
      child: Column(
        children: [
          Container(
            width: 132,
            height: 132,
            decoration: const BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [VzColors.violet, VzColors.coral],
              ),
            ),
            child: Icon(page.icon, size: 56, color: Colors.white),
          ),
          const SizedBox(height: 36),
          Text(
            page.title,
            textAlign: TextAlign.center,
            style: const TextStyle(
              fontFamily: 'Sora',
              fontWeight: FontWeight.w700,
              fontSize: 26,
              height: 1.2,
              letterSpacing: -0.5,
              color: Colors.white,
            ),
          ),
          const SizedBox(height: 14),
          Text(
            page.text,
            textAlign: TextAlign.center,
            style: const TextStyle(
              fontSize: 17,
              height: 1.45,
              color: VzColors.mutedDark,
            ),
          ),
        ],
      ),
    ),
  );
}
