import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/market_models.dart';
import 'package:viewzo/src/screens/market_lives_screen.dart';
import 'package:viewzo/src/screens/market_screen.dart';
import 'package:viewzo/src/screens/my_shop_screen.dart';

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

const shopRef = {
  'slug': 'akossiwa-couture',
  'name': 'Akossiwa Couture',
  'country': 'TG',
  'city': 'Lomé',
  'logoUrl': null,
  'verified': true,
};

Map<String, dynamic> product({
  String id = 'p1',
  String name = 'Robe en pagne',
}) => {
  'id': id,
  'name': name,
  'price': 15000,
  'stock': 4,
  'condition': 'NEW',
  'categoryId': 'mode',
  'images': <String>[],
  'variants': <Object>[],
  'createdAt': '2026-12-01T10:00:00.000Z',
  'shop': shopRef,
};

Map<String, dynamic> live({
  required String id,
  required String status,
  required DateTime at,
  String title = 'Nouvelle collection wax',
}) => {
  'id': id,
  'title': title,
  'status': status,
  'at': at.toUtc().toIso8601String(),
  'viewers': status == 'LIVE' ? 128 : null,
  'host': {
    'kind': 'SHOP',
    'name': 'Akossiwa Couture',
    'tiktokUsername': 'akossiwa',
    'tiktokUrl': 'https://www.tiktok.com/@akossiwa/live',
  },
  'shop': shopRef,
  'productCount': 1,
  'products': [product()],
};

void main() {
  void phone(WidgetTester tester) {
    tester.view.physicalSize = const Size(1170, 3600);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  test('liveDay says today, tomorrow, then the weekday', () {
    final now = DateTime(2026, 12, 12, 9);
    expect(liveDay(DateTime(2026, 12, 12, 20), now), 'Aujourd’hui');
    expect(liveDay(DateTime(2026, 12, 13, 8), now), 'Demain');
    expect(liveDay(DateTime(2026, 12, 19, 19), now), 'Samedi 19 décembre');
    expect(liveHour(DateTime(2026, 12, 19, 9, 5)), '09h05');
  });

  testWidgets('shows the programme, sets a reminder, buys during a live', (
    tester,
  ) async {
    phone(tester);
    final soon = DateTime.now().add(const Duration(days: 1));
    final reminders = <String>[];
    Object? ordered;
    Uri? opened;
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/market/lives') {
        return json({
          'live': [live(id: 's-live', status: 'LIVE', at: DateTime.now())],
          'upcoming': [
            live(
              id: 's-next',
              status: 'SCHEDULED',
              at: soon,
              title: 'Soldes de Noël',
            ),
          ],
        });
      }
      if (path == '/me/market/reminders') return json(reminders);
      if (path == '/me/market/reminders/s-next' && request.method == 'POST') {
        reminders.add('s-next');
        return json({'ok': true}, 200);
      }
      if (path == '/market/products/p1') {
        return json({
          ...product(),
          'description': 'Wax 100 % coton.',
          'category': {'id': 'mode', 'name': 'Mode', 'emoji': null},
          'more': <Object>[],
          'live': {
            'sessionId': 's-live',
            'status': 'LIVE',
            'at': DateTime.now().toUtc().toIso8601String(),
            'tiktokUrl': 'https://www.tiktok.com/@akossiwa/live',
          },
        });
      }
      if (path == '/market/products/p1/order') {
        ordered = jsonDecode(request.body);
        return json({
          'code': 'VZ7K2QA',
          'message': 'Bonjour, je commande Robe en pagne. Code VZ7K2QA',
          'total': 15000,
          'whatsappUrl': 'https://wa.me/22890111003?text=VZ7K2QA',
        }, 201);
      }
      return http.Response('', 404);
    });
    final api = ApiClient(client: client);

    await tester.pumpWidget(
      VzApp(
        home: MarketLivesScreen(
          api: api,
          launch: (uri) async {
            opened = uri;
            return true;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('En direct maintenant'), findsOneWidget);
    expect(find.text('● En direct · 128'), findsOneWidget);
    expect(find.text('Soldes de Noël'), findsOneWidget);
    expect(find.text(liveDay(soon)), findsOneWidget);

    await tester.tap(find.text('Regarder sur TikTok'));
    await tester.pumpAndSettle();
    expect(opened.toString(), 'https://www.tiktok.com/@akossiwa/live');

    await tester.tap(find.text('Me rappeler'));
    await tester.pumpAndSettle();
    expect(reminders, ['s-next']);
    expect(find.text('Rappel activé ✓'), findsOneWidget);

    // "Acheter" on the running live opens the product tied to that live.
    await tester.tap(find.text('Acheter').first);
    await tester.pumpAndSettle();
    expect(
      find.text('Akossiwa Couture est en live sur TikTok'),
      findsOneWidget,
    );
    await tester.tap(find.textContaining('Commander ·'));
    await tester.pumpAndSettle();
    expect(ordered, {'quantity': 1, 'sessionId': 's-live'});
  });

  testWidgets('a product page shows the next live of its shop', (tester) async {
    phone(tester);
    final at = DateTime.now().add(const Duration(days: 1));
    final client = MockClient((request) async {
      if (request.url.path == '/market/products/p1') {
        return json({
          ...product(),
          'description': null,
          'category': {'id': 'mode', 'name': 'Mode', 'emoji': null},
          'more': <Object>[],
          'live': {
            'sessionId': 's-next',
            'status': 'SCHEDULED',
            'at': at.toUtc().toIso8601String(),
            'tiktokUrl': 'https://www.tiktok.com/@akossiwa/live',
          },
        });
      }
      return http.Response('', 404);
    });
    await tester.pumpWidget(
      VzApp(
        home: MarketProductScreen(
          api: ApiClient(client: client),
          productId: 'p1',
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Prochain live : ${liveDay(at).toLowerCase()} à ${liveHour(at)}',
      ),
      findsOneWidget,
    );
  });

  testWidgets('a seller schedules a live with chosen products', (tester) async {
    phone(tester);
    Map<String, dynamic>? sent;
    final client = MockClient((request) async {
      if (request.url.path == '/me/market/lives' && request.method == 'POST') {
        sent = jsonDecode(request.body) as Map<String, dynamic>;
        return json({'id': 'l1', 'serviceFee': 500}, 201);
      }
      return http.Response('', 404);
    });
    final day = DateTime.now().add(const Duration(days: 2));
    SellerProduct sp(String id, String name) => SellerProduct.fromJson({
      ...product(id: id, name: name),
      'images': <Object>[],
      'hiddenAt': null,
      'published': true,
      'active': true,
      'views': 0,
      'orders': 0,
    });

    await tester.pumpWidget(
      VzApp(
        home: ScheduleLiveScreen(
          api: ApiClient(client: client),
          products: [sp('p1', 'Robe en pagne'), sp('p2', 'Chemise wax')],
          tiktok: 'akossiwa',
          pickDate: () async => DateTime(day.year, day.month, day.day),
          pickTime: () async => const TimeOfDay(hour: 19, minute: 30),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // The title and the time are required.
    await tester.tap(find.text('Programmer'));
    await tester.pumpAndSettle();
    expect(find.text('Donne un titre à ton live'), findsOneWidget);

    await tester.enterText(find.byType(EditableText).first, 'Soldes de Noël');
    await tester.tap(find.text('Programmer'));
    await tester.pumpAndSettle();
    expect(find.text('Choisis le jour et l’heure'), findsOneWidget);

    await tester.tap(find.text('Jour'));
    await tester.tap(find.text('Heure'));
    await tester.pumpAndSettle();
    expect(find.text('19h30'), findsOneWidget);

    await tester.tap(find.text('Chemise wax'));
    await tester.pumpAndSettle();
    expect(find.text('1 choisi'), findsOneWidget);
    await tester.tap(find.text('Programmer'));
    await tester.pumpAndSettle();

    expect(sent!['title'], 'Soldes de Noël');
    expect(sent!['tiktokUsername'], 'akossiwa');
    expect(sent!['productIds'], ['p2']);
    expect(sent!['public'], true);
    expect(
      DateTime.parse(sent!['startsAt'] as String).toLocal(),
      DateTime(day.year, day.month, day.day, 19, 30),
    );
  });
}
