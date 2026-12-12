import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/market_models.dart';
import 'package:viewzo/src/screens/creator_lives_screen.dart';
import 'package:viewzo/src/screens/live_booking_screens.dart';

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

void main() {
  void phone(WidgetTester tester) {
    tester.view.physicalSize = const Size(1170, 3600);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  final startsAt = DateTime.now().add(const Duration(days: 2));

  Map<String, dynamic> home(String status) => {
    'eligibility': {
      'eligible': true,
      'reason': null,
      'country': 'TG',
      'tiktok': {'username': 'kossi', 'followers': 8000},
    },
    'rules': {
      'minFollowers': 1000,
      'minMinutes': 15,
      'blockDays': 10,
      'banAfter': 3,
    },
    'offers': <Object>[],
    'sessions': [
      {
        'id': 's1',
        'status': status,
        'scheduledAt': startsAt.toUtc().toIso8601String(),
        'startedAt': null,
        'endedAt': null,
        'peakViewers': 0,
        'payout': 'NONE',
        'earned': 0,
        'payoutReason': null,
        'offer': {
          'id': 'l1',
          'title': 'Soldes de Noël',
          'shop': 'Akossiwa Couture',
          'startsAt': startsAt.toUtc().toIso8601String(),
          'endsAt': startsAt
              .add(const Duration(hours: 2))
              .toUtc()
              .toIso8601String(),
          'slots': 1,
          'demo': false,
          'ratePer100': 0,
          'maxEarning': 0,
          'products': <Object>[],
        },
        'booking': {
          'hourlyRate': 10000,
          'startsAt': startsAt.toUtc().toIso8601String(),
          'endsAt': startsAt
              .add(const Duration(hours: 2))
              .toUtc()
              .toIso8601String(),
          'respondBy': DateTime.now()
              .add(const Duration(hours: 12))
              .toUtc()
              .toIso8601String(),
          'earning': 18000,
          'status': 'ACTIVE',
        },
      },
    ],
  };

  testWidgets('a creator accepts a shop’s booking without picking an hour', (
    tester,
  ) async {
    // The test font draws each letter as a full square, about twice as wide
    // as on a phone: the existing "Ouvrir pour commencer" button needs a
    // wider screen here.
    tester.view.physicalSize = const Size(1500, 3600);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    var status = 'INVITED';
    Object? answer;
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/me/live-tasks') return json(home(status));
      if (path == '/me/live-tasks/sessions/s1/respond') {
        answer = jsonDecode(request.body);
        status = 'ACCEPTED';
        return json({'id': 's1'});
      }
      return http.Response('', 404);
    });
    await tester.pumpWidget(
      VzApp(
        home: CreatorLivesScreen(api: ApiClient(client: client)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Réservation'), findsOneWidget);
    expect(
      find.textContaining('Akossiwa Couture réserve ton live'),
      findsOneWidget,
    );
    expect(find.textContaining('18 000 FCFA pour toi'), findsOneWidget);

    await tester.tap(find.text('Accepter'));
    await tester.pumpAndSettle();
    expect(answer, {'accept': true});
    expect(find.text('Mes lives prévus'), findsOneWidget);
    // A booked live keeps the hour agreed with the shop.
    expect(find.text('Changer l’heure'), findsNothing);
    expect(
      find.textContaining('Réservé par Akossiwa Couture · 2 h'),
      findsOneWidget,
    );
  });

  testWidgets('a creator sets their price of the hour and their evenings', (
    tester,
  ) async {
    phone(tester);
    Map<String, dynamic>? saved;
    final client = MockClient((request) async {
      if (request.url.path != '/me/live-tasks/availability') {
        return http.Response('', 404);
      }
      if (request.method == 'PUT') {
        saved = jsonDecode(request.body) as Map<String, dynamic>;
      }
      return json({
        'hourlyRate': saved?['hourlyRate'],
        'windows': saved?['windows'] ?? <Object>[],
        'active': saved?['active'] ?? false,
        'zone': 'Africa/Lome',
        'limits': {'min': 2000, 'max': 100000, 'commission': 10},
      });
    });
    await tester.pumpWidget(
      VzApp(
        home: LiveAgendaScreen(api: ApiClient(client: client)),
      ),
    );
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Entre 2 000 FCFA et 100 000 FCFA'),
      findsOneWidget,
    );

    await tester.enterText(find.byType(EditableText).first, '10000');
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Tu reçois 9 000 FCFA par heure'),
      findsOneWidget,
    );
    await tester.tap(find.text('Ajouter un créneau'));
    await tester.pumpAndSettle();
    expect(find.text('Samedi'), findsOneWidget);
    await tester.tap(find.text('Enregistrer'));
    await tester.pumpAndSettle();

    expect(saved, {
      'hourlyRate': 10000,
      'windows': [
        {'day': 5, 'from': '18:00', 'to': '22:00'},
      ],
      'active': true,
    });
  });

  testWidgets('a shop books a creator for two hours', (tester) async {
    phone(tester);
    Map<String, dynamic>? sent;
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/me/market/creators') {
        return json([
          {
            'id': 'c1',
            'firstName': 'Kossi',
            'country': 'TG',
            'zone': 'Africa/Lome',
            'tiktokUsername': 'kossi',
            'followers': 8000,
            'specialties': <String>[],
            'livesDone': 3,
            'hourlyRate': 10000,
            'windows': [
              {'day': 5, 'from': '18:00', 'to': '22:00'},
            ],
          },
        ]);
      }
      if (path == '/me/market/bookings') {
        sent = jsonDecode(request.body) as Map<String, dynamic>;
        return json({'id': 'l1', 'price': 20000}, 201);
      }
      return http.Response('', 404);
    });
    final day = DateTime.now().add(const Duration(days: 3));
    await tester.pumpWidget(
      VzApp(
        home: BookCreatorScreen(
          api: ApiClient(client: client),
          products: [
            SellerProduct.fromJson({
              'id': 'p1',
              'name': 'Pagne wax',
              'price': 9000,
              'stock': null,
              'images': <Object>[],
              'variants': <Object>[],
              'hiddenAt': null,
              'published': true,
              'active': true,
              'views': 0,
              'orders': 0,
            }),
          ],
          pickDate: () async => DateTime(day.year, day.month, day.day),
          pickTime: () async => const TimeOfDay(hour: 19, minute: 0),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Kossi · @kossi'), findsOneWidget);
    expect(find.text('10 000 FCFA / h'), findsOneWidget);
    expect(find.text('Disponible : Samedi 18:00–22:00'), findsOneWidget);

    await tester.tap(find.text('Réserver'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(EditableText).first, 'Soldes de Noël');
    await tester.tap(find.text('Jour'));
    await tester.tap(find.text('Heure'));
    await tester.tap(find.text('2 h'));
    await tester.tap(find.text('Pagne wax'));
    await tester.pumpAndSettle();
    expect(find.text('Réserver · 20 000 FCFA'), findsOneWidget);
    await tester.tap(find.text('Réserver · 20 000 FCFA'));
    await tester.pumpAndSettle();

    expect(sent!['creatorId'], 'c1');
    expect(sent!['hours'], 2);
    expect(sent!['title'], 'Soldes de Noël');
    expect(sent!['productIds'], ['p1']);
    expect(
      DateTime.parse(sent!['startsAt'] as String).toLocal(),
      DateTime(day.year, day.month, day.day, 19),
    );
  });
}
