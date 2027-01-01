import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import 'src/api_client.dart';
import 'src/offline_cache.dart';
import 'src/screens/home_screen.dart';
import 'src/screens/intro_screen.dart';
import 'src/screens/welcome_screen.dart';
import 'src/screens/splash_screen.dart';
import 'src/session.dart';
import 'src/ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final session = Session(ApiClient(cache: PrefsOfflineCache()));
  final loggedIn = await session.restore();
  runApp(
    ViewzoApp(
      session: session,
      loggedIn: loggedIn,
      showIntro: !loggedIn && !await introSeen(),
    ),
  );
}

class ViewzoApp extends StatelessWidget {
  const ViewzoApp({
    super.key,
    required this.session,
    required this.loggedIn,
    this.showSplash = true,
    this.showIntro = false,
  });
  final Session session;
  final bool loggedIn;
  final bool showSplash;

  /// The three welcome screens, between the opening and the sign-in.
  final bool showIntro;

  @override
  Widget build(BuildContext context) {
    final start = loggedIn
        ? HomeScreen(session: session)
        : showIntro
        ? IntroScreen(next: WelcomeScreen(session: session))
        : WelcomeScreen(session: session);
    return VzApp(
      home: showSplash
          ? SplashScreen(next: start, waitForStart: !loggedIn)
          : start,
    );
  }
}

/// The shadcn_ui theme around the Material app, both in Viewzo colours.
class VzApp extends StatelessWidget {
  const VzApp({super.key, required this.home});
  final Widget home;

  @override
  Widget build(BuildContext context) => ShadApp.custom(
    theme: buildShadTheme(Brightness.light),
    darkTheme: buildShadTheme(Brightness.dark),
    appBuilder: (context) => MaterialApp(
      title: 'Viewzo',
      debugShowCheckedModeBanner: false,
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      // French all over: calendars, menus over a text, what is read aloud.
      locale: const Locale('fr'),
      supportedLocales: const [Locale('fr')],
      localizationsDelegates: const [
        GlobalShadLocalizations.delegate,
        ...GlobalMaterialLocalizations.delegates,
      ],
      builder: (context, child) => ShadAppBuilder(child: child),
      home: home,
    ),
  );
}
