import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/market_lives_screen.dart';
import 'package:viewzo/src/screens/market_screen.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  testWidgets('finds a product and orders it with a code', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    final item =
        ((backend.gets['/market/products'] as Map)['items'] as List).first
            as Map<String, dynamic>;
    final path = '/market/products/${item['id']}';
    backend.gets[path] = {
      ...item,
      'description': 'Karité brut de Kara.',
      'others': <Object>[],
    };
    backend.on['POST $path/order'] = (_) => {
      'code': 'VZAB12C',
      'total': 7000,
      'message': 'Bonjour, je veux 2 × Beurre de karité.',
      'whatsappUrl': 'https://wa.me/22890000000',
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, MarketScreen(store: store));
    expect(find.text('En direct maintenant'), findsOneWidget);
    await tapOn(tester, item['name'] as String);
    expect(find.text('Karité brut de Kara.'), findsOneWidget);
    await tapOn(tester, find.byTooltip('Plus'));
    await tapOn(tester, 'Commander');
    expect(backend.lastBody('POST $path/order'), containsPair('quantity', 2));
    expect(find.text('VZAB12C'), findsOneWidget);
    expect(says('Total 7 000 FCFA'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('sets a reminder for a live to come, then takes it back', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, MarketLivesScreen(store: store));
    await tapOn(tester, 'Me rappeler');
    expect(backend.sent.last.method, 'POST');
    expect(backend.sent.last.path, startsWith('/me/market/reminders/'));
    expect(find.text('Rappel prêt'), findsOneWidget);
    // The message at the bottom goes first.
    await tester.pump(const Duration(seconds: 6));
    await settle(tester);
    await tapOn(tester, 'Rappel prêt');
    expect(backend.sent.last.method, 'DELETE');
    await finish(tester);
  });
}
