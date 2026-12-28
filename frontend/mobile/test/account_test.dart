import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/screens/delete_account_screen.dart';
import 'package:viewzo/src/screens/home_screen.dart';

import 'widget_test.dart' show enabled, enter, json, sessionWith, userJson;

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('asks an older account for the terms once', (tester) async {
    var accepted = false;
    final session = sessionWith((request) async {
      if (request.url.path == '/me/terms') {
        accepted = true;
        return json(userJson(termsAccepted: true));
      }
      return json({}, 404);
    });
    await tester.pumpWidget(
      VzApp(
        home: HomeScreen(
          session: session,
          initialUser: UserView.fromJson(userJson(termsAccepted: false)),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Avant de continuer'), findsOneWidget);
    expect(find.text('Supprimer mon compte'), findsOneWidget);
    expect(enabled(tester, 'Continuer'), isFalse);

    await tester.tap(find.byKey(const Key('terms')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continuer'));
    await tester.pumpAndSettle();

    expect(accepted, isTrue);
    expect(find.text('Profil'), findsOneWidget);
  });

  testWidgets('says what to finish before deleting the account', (
    tester,
  ) async {
    final session = sessionWith(
      (_) async => json({
        'blockers': [
          {'message': 'Retire d’abord ton argent', 'link': '/wallet'},
        ],
        'forfeited': 0,
      }),
    );
    await tester.pumpWidget(
      VzApp(
        home: DeleteAccountScreen(
          session: session,
          user: UserView.fromJson(userJson()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Retire d’abord ton argent'), findsOneWidget);
    expect(find.byKey(const Key('password')), findsNothing);
    expect(find.byKey(const Key('delete')), findsNothing);
  });

  testWidgets('deletes the account with the password, from the profile', (
    tester,
  ) async {
    final sent = <String>[];
    final session = sessionWith((request) async {
      if (request.url.path != '/me/deletion') return json({}, 404);
      if (request.method == 'GET') {
        return json({'blockers': [], 'forfeited': 400});
      }
      final password = jsonDecode(request.body)['password'] as String;
      sent.add(password);
      return password == 'secret123'
          ? json({})
          : json({'message': 'Mot de passe incorrect'}, 403);
    });
    session.api
      ..token = 'token'
      ..refreshToken = 'refresh';
    await tester.pumpWidget(
      VzApp(
        home: HomeScreen(
          session: session,
          initialUser: UserView.fromJson(userJson()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Supprimer mon compte'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.ensureVisible(find.text('Supprimer mon compte'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Supprimer mon compte'));
    await tester.pumpAndSettle();

    expect(find.textContaining('cette somme est perdue'), findsOneWidget);
    final button = find.byKey(const Key('delete'));
    await enter(tester, 'password', 'autre456');
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();
    expect(find.text('Mot de passe incorrect'), findsOneWidget);
    expect(session.api.token, 'token');

    await enter(tester, 'password', 'secret123');
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pump();
    await tester.pumpAndSettle(const Duration(milliseconds: 100));

    expect(sent, ['autre456', 'secret123']);
    expect(find.text('Bienvenue'), findsOneWidget);
    expect(session.api.token, isNull);
    await tester.pump(const Duration(seconds: 5));
  });
}
