import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/accounts_screen.dart';
import 'package:viewzo/src/screens/campaign_form_screen.dart';
import 'package:viewzo/src/screens/campaigns_screen.dart';
import 'package:viewzo/src/screens/creator_lives_screen.dart';
import 'package:viewzo/src/screens/identity_screen.dart';
import 'package:viewzo/src/screens/live_booking_screens.dart';
import 'package:viewzo/src/screens/live_screen.dart';
import 'package:viewzo/src/screens/market_lives_screen.dart';
import 'package:viewzo/src/screens/market_screen.dart';
import 'package:viewzo/src/screens/my_shop_screen.dart';
import 'package:viewzo/src/screens/notifications_screen.dart';
import 'package:viewzo/src/screens/product_editor_screen.dart';
import 'package:viewzo/src/screens/skills_screen.dart';
import 'package:viewzo/src/store.dart';

import 'backend.dart';

/// Every screen on the smallest phones, with the letters made larger: a text
/// that does not fit fails the test.
void main() {
  setUpAll(loadFonts);

  final phones = {
    'a small phone': (const Size(320, 568), 1.0),
    'large letters': (const Size(360, 740), 1.6),
  };

  Map<String, Widget Function(AppStore)> creator() => {
    'accounts': (s) => AccountsScreen(store: s),
    'skills': (s) => SkillsScreen(store: s),
    'identity': (s) => IdentityScreen(store: s),
    'notifications': (s) => NotificationsScreen(store: s),
    'lives': (s) => CreatorLivesScreen(store: s),
    'agenda': (s) => LiveAgendaScreen(store: s),
    'market': (s) => MarketScreen(store: s),
    'programme': (s) => MarketLivesScreen(store: s),
  };
  Map<String, Widget Function(AppStore)> advertiser(Backend b) => {
    'campaign form': (s) => CampaignFormScreen(store: s),
    for (final path in b.gets.keys)
      if (path.endsWith('/report'))
        'report': (s) => CampaignReportScreen(store: s, id: path.split('/')[3]),
    'lives': (s) => LiveListScreen(store: s),
    for (final live in b.gets['/me/live/sales'] as List)
      'live ${live['title']} ${live['status']}': (s) =>
          LiveBoardScreen(store: s, liveId: live['id'] as String),
    'questions': (s) => ShopQuestionsScreen(store: s),
    'booking': (s) => BookCreatorScreen(store: s, products: const []),
    'product': (s) => ProductEditorScreen(store: s, categories: const []),
  };

  for (final MapEntry(key: name, value: (size, letters)) in phones.entries) {
    for (final person in ['creator', 'advertiser']) {
      testWidgets('$person tabs fit on $name', (tester) async {
        setPhone(tester, size: size, letters: letters);
        final backend = Backend(person);
        await openApp(tester, backend);
        for (final tab
            in person == 'creator'
                ? ['Tâches', 'Publications', 'Gains', 'Profil']
                : ['Campagnes', 'Boutique', 'Portefeuille', 'Profil']) {
          await openTab(tester, tab);
          await tester.drag(
            find.byType(Scrollable).hitTestable().first,
            const Offset(0, -400),
          );
          await settle(tester);
        }
        expect(tester.takeException(), isNull);
        await finish(tester);
      });

      final backend = Backend(person);
      final screens = person == 'creator' ? creator() : advertiser(backend);
      for (final MapEntry(:key, :value) in screens.entries) {
        testWidgets('$person $key fits on $name', (tester) async {
          setPhone(tester, size: size, letters: letters);
          final store = Backend(person).store();
          addTearDown(store.dispose);
          await openScreen(tester, value(store));
          expect(find.textContaining('Réessayer'), findsNothing);
          final page = find.byType(Scrollable).hitTestable();
          for (var i = 0; i < 4 && page.evaluate().isNotEmpty; i++) {
            await tester.drag(page.first, Offset(0, -size.height * 0.7));
            await tester.pump(const Duration(milliseconds: 300));
          }
          expect(tester.takeException(), isNull);
          await finish(tester);
        });
      }
    }
  }
}
