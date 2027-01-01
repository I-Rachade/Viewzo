import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/screens/home_screen.dart';
import 'package:viewzo/src/session.dart';

import 'backend.dart' show says;
import 'memory_store.dart';

Map<String, dynamic> userJson({
  String? email = 'ama@exemple.com',
  String? phone,
  bool phoneRequired = false,
  bool? termsAccepted,
}) => {
  'phone': phone,
  'email': email,
  'hasPassword': true,
  'phoneRequired': phoneRequired,
  'termsAccepted': ?termsAccepted,
  'country': 'TG',
  'priorityRank': 237,
  'isFounder': true,
  'profiles': [],
};

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

Session sessionWith(MockClientHandler handler) => Session(
  ApiClient(client: MockClient(handler), baseUrl: 'http://test'),
  store: MemoryStore(),
);

/// The Material or shadcn button that holds [text].
Finder buttonOf(String text) => find
    .ancestor(
      of: find.text(text),
      matching: find.byWidgetPredicate(
        (w) => w is ButtonStyleButton || w is ShadButton,
      ),
    )
    .first;

bool enabled(WidgetTester tester, String text) =>
    switch (tester.widget(buttonOf(text))) {
      final ShadButton b => b.enabled && b.onPressed != null,
      final ButtonStyleButton b => b.onPressed != null,
      _ => throw StateError('No button for $text'),
    };

Future<void> enter(WidgetTester tester, String key, String text) async {
  await tester.enterText(
    find.descendant(
      of: find.byKey(Key(key)),
      matching: find.byType(EditableText),
    ),
    text,
  );
  await tester.pump();
}

/// The phone-first backend: [known] numbers have an account.
MockClientHandler welcomeBackend({
  Set<String> known = const {},
  bool hasPassword = true,
  void Function(Map<String, dynamic> body)? onComplete,
  void Function()? onStart,
  void Function(Map<String, dynamic> body)? onLogin,
}) => (request) async {
  switch (request.url.path) {
    case '/countries':
      return json(['TG', 'BJ']);
    case '/countries/coming':
      return json(['GH']);
  }
  final body = jsonDecode(request.body) as Map<String, dynamic>;
  switch (request.url.path) {
    case '/auth/phone/check':
      expect(body['identifier'], '+228 90 12 34 56');
      final phone = '+22890123456';
      final exists = known.contains(phone);
      return json({
        'phone': phone,
        'exists': exists,
        'hasPassword': exists && hasPassword,
      });
    case '/auth/login':
      onLogin?.call(body);
      return json({
        'accessToken': 'token',
        'refreshToken': 'refresh',
        'user': userJson(),
      });
    case '/auth/register/start':
      onStart?.call();
      expect(body['identifier'], '+22890123456');
      return json({'sentTo': '+22890123456'});
    case '/auth/register/verify':
      expect(body, {'identifier': '+22890123456', 'code': '123456'});
      return json({'ticket': 'ticket-1'});
    case '/auth/register/complete':
      onComplete?.call(body);
      return json({
        'accessToken': 'token',
        'refreshToken': 'refresh',
        'isNew': true,
        'user': userJson(email: null, phone: '+22890123456'),
      }, 201);
  }
  return json({}, 404);
};

Future<void> startWith(WidgetTester tester, Session session) async {
  await tester.pumpWidget(
    ViewzoApp(session: session, loggedIn: false, showSplash: false),
  );
  await tester.pumpAndSettle();
}

Future<void> typeNumber(WidgetTester tester) async {
  expect(find.text('Bienvenue'), findsOneWidget);
  expect(find.text('+228'), findsOneWidget);
  await enter(tester, 'phone', '90 12 34 56');
  await tester.tap(find.text('Continuer'));
  await tester.pumpAndSettle();
}

/// From the first screen to the code step of a new number.
Future<void> reachCodeStep(WidgetTester tester) async {
  await typeNumber(tester);
  expect(find.text('Créer ton compte'), findsOneWidget);
  expect(find.text('+228 90123456'), findsOneWidget);
  expect(enabled(tester, 'Recevoir le code par SMS'), isFalse);
  await tester.tap(find.text('Annonceur'));
  await enter(tester, 'firstName', ' Kofi ');
  await enter(tester, 'email', 'kofi@exemple.com');
  // Not without the terms and the age.
  expect(enabled(tester, 'Recevoir le code par SMS'), isFalse);
  await tester.tap(find.byKey(const Key('terms')));
  await tester.pumpAndSettle();
  expect(enabled(tester, 'Recevoir le code par SMS'), isTrue);
  await tester.ensureVisible(find.text('Recevoir le code par SMS'));
  await tester.tap(find.text('Recevoir le code par SMS'));
  await tester.pumpAndSettle();
  expect(find.text('Vérification'), findsOneWidget);
}

Future<void> reachPasswordStep(WidgetTester tester) async {
  await reachCodeStep(tester);
  await tester.enterText(find.byKey(const Key('code')), '123456');
  await tester.tap(find.text('Valider'));
  await tester.pumpAndSettle();
  expect(find.text('Ton mot de passe'), findsOneWidget);
}

/// From the profile to "Mes informations".
Future<void> openDetails(WidgetTester tester) async {
  await tester.ensureVisible(find.text('Mes informations'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('Mes informations'));
  await tester.pumpAndSettle();
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets('a number from a closed country joins the waiting list', (
    tester,
  ) async {
    Map<String, dynamic>? joined;
    final session = sessionWith((request) async {
      switch (request.url.path) {
        case '/countries':
          return json(['TG']);
        case '/countries/coming':
          return json(['GH']);
        case '/auth/phone/check':
          return json({
            'statusCode': 400,
            'message': 'Viewzo n’est pas encore ouvert dans ce pays : GH',
            'code': 'COUNTRY_NOT_ALLOWED',
            'countries': ['GH'],
          }, 400);
        case '/countries/waitlist':
          joined = jsonDecode(request.body) as Map<String, dynamic>;
          return json({'country': 'GH'}, 201);
      }
      return json({}, 404);
    });
    await startWith(tester, session);
    await enter(tester, 'phone', '+233 24 123 4567');
    await tester.tap(find.text('Continuer'));
    await tester.pumpAndSettle();

    expect(
      find.textContaining('Viewzo arrive bientôt au Ghana'),
      findsOneWidget,
    );
    expect(find.text('Continuer'), findsNothing);
    await tester.tap(find.text('Me prévenir à l’ouverture'));
    await tester.pumpAndSettle();

    expect(joined, {'identifier': '+233 24 123 4567'});
    expect(find.textContaining('C’est noté'), findsOneWidget);
    // Another number starts over.
    await enter(tester, 'phone', '90 12 34 56');
    expect(find.text('Continuer'), findsOneWidget);
  });

  testWidgets('a known number logs in with its password', (tester) async {
    Map<String, dynamic>? login;
    final session = sessionWith(
      welcomeBackend(known: {'+22890123456'}, onLogin: (b) => login = b),
    );
    await startWith(tester, session);
    await typeNumber(tester);

    expect(find.text('Connexion'), findsOneWidget);
    expect(find.text('+228 90123456'), findsOneWidget);
    await enter(tester, 'password', 'secret123');
    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    expect(login, {'identifier': '+22890123456', 'password': 'secret123'});
    expect(find.text('Profil'), findsOneWidget);
    expect(session.api.token, 'token');
  });

  testWidgets(
    'a new number signs up: profile, first name, e-mail, SMS code, password',
    (tester) async {
      Map<String, dynamic>? completed;
      final session = sessionWith(
        welcomeBackend(onComplete: (body) => completed = body),
      );
      await startWith(tester, session);
      await reachPasswordStep(tester);

      expect(enabled(tester, 'Créer mon compte'), isFalse);
      await enter(tester, 'password', 'secret123');
      await enter(tester, 'confirm', 'secret123');
      expect(enabled(tester, 'Créer mon compte'), isTrue);
      await tester.tap(find.text('Créer mon compte'));
      await tester.pumpAndSettle();

      expect(completed, {
        'ticket': 'ticket-1',
        'password': 'secret123',
        'role': 'ADVERTISER',
        'firstName': 'Kofi',
        'email': 'kofi@exemple.com',
        'acceptTerms': true,
      });
      expect(find.text('Profil'), findsOneWidget);
      expect(session.api.token, 'token');
    },
  );

  testWidgets('tells when the two passwords differ', (tester) async {
    await startWith(tester, sessionWith(welcomeBackend()));
    await reachPasswordStep(tester);
    await enter(tester, 'password', 'secret123');
    await enter(tester, 'confirm', 'secret124');

    expect(find.text('Les mots de passe ne correspondent pas'), findsOneWidget);
    expect(enabled(tester, 'Créer mon compte'), isFalse);
  });

  testWidgets('locks "Renvoyer le code" for 2 minutes', (tester) async {
    var starts = 0;
    await startWith(
      tester,
      sessionWith(welcomeBackend(onStart: () => starts++)),
    );
    await reachCodeStep(tester);

    final resend = find.textContaining('Renvoyer le code dans');
    expect(resend, findsOneWidget);
    expect(
      tester.widget<Text>(resend).data,
      matches(RegExp(r'^Renvoyer le code dans (2:00|1:5\d)$')),
    );
    expect(enabled(tester, tester.widget<Text>(resend).data!), isFalse);
    await tester.tap(resend);
    await tester.pump();
    expect(starts, 1);

    // Back on the details, the same number stays locked.
    await tester.tap(find.text('Modifier'));
    await tester.pumpAndSettle();
    expect(enabled(tester, 'Recevoir le code par SMS'), isFalse);
    expect(find.text("J'ai déjà un code"), findsOneWidget);
  });

  testWidgets('opens the define-password screen for a number without one', (
    tester,
  ) async {
    final session = sessionWith(
      welcomeBackend(known: {'+22890123456'}, hasPassword: false),
    );
    await startWith(tester, session);
    await typeNumber(tester);

    expect(find.text('Définis ton mot de passe'), findsOneWidget);
    expect(find.text('+22890123456'), findsOneWidget);
  });

  testWidgets('logs in with an e-mail and a password', (tester) async {
    Map<String, dynamic>? login;
    final session = sessionWith(welcomeBackend(onLogin: (b) => login = b));
    await startWith(tester, session);
    await tester.tap(find.text("Se connecter avec l'e-mail"));
    await tester.pumpAndSettle();

    expect(find.text('E-mail'), findsOneWidget);
    expect(find.text('Téléphone'), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('identifier')),
      'ama@exemple.com',
    );
    await enter(tester, 'password', 'secret123');
    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    expect(login, {'identifier': 'ama@exemple.com', 'password': 'secret123'});
    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();
    expect(find.textContaining('n° 237'), findsOneWidget);
    expect(find.text('Fondateur'), findsOneWidget);
    await openDetails(tester);
    expect(find.text('ama@exemple.com'), findsOneWidget);
    expect(find.text('Non renseigné'), findsWidgets);
    final store = session.store as MemoryStore;
    expect(store.values['viewzo.access'], 'token');
    expect(store.values['viewzo.refresh'], 'refresh');
  });

  testWidgets('shows the login error from the server', (tester) async {
    final session = sessionWith((request) async {
      if (request.url.path == '/countries') return json(['TG']);
      return json({
        'message': ['Identifiant ou mot de passe incorrect'],
      }, 401);
    });
    await startWith(tester, session);
    await tester.tap(find.text("Se connecter avec l'e-mail"));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('identifier')),
      'ama@exemple.com',
    );
    await tester.tap(find.text('Se connecter'));
    await tester.pumpAndSettle();

    expect(find.text('Identifiant ou mot de passe incorrect'), findsOneWidget);
  });

  testWidgets('offers to confirm the e-mail typed at sign-up', (tester) async {
    final session = sessionWith((request) async {
      switch (request.url.path) {
        case '/auth/contact/request':
          expect(jsonDecode(request.body)['identifier'], 'kofi@exemple.com');
          return json({'sentTo': 'kofi@exemple.com'});
      }
      return json({}, 404);
    });
    session.api.token = 'token';
    await tester.pumpWidget(
      VzApp(
        home: HomeScreen(
          session: session,
          initialUser: UserView.fromJson({
            ...userJson(email: null, phone: '+22890123456'),
            'pendingEmail': 'kofi@exemple.com',
          }),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Profil'));
    await tester.pumpAndSettle();
    await openDetails(tester);
    expect(find.text('kofi@exemple.com (à confirmer)'), findsOneWidget);
    await tester.tap(find.text('Confirmer'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Recevoir un code'));
    await tester.pumpAndSettle();
    expect(find.text('Code envoyé à kofi@exemple.com'), findsOneWidget);
  });

  testWidgets('adds a phone number from the home screen', (tester) async {
    final session = sessionWith((request) async {
      final body = jsonDecode(request.body);
      switch (request.url.path) {
        case '/auth/contact/request':
          expect(body['identifier'], '+22890123456');
          return json({'sentTo': '+228****3456'});
        case '/auth/contact/verify':
          expect(body['code'], '654321');
          return json(userJson(phone: '+22890123456'));
      }
      return json({}, 404);
    });
    session.api.token = 'token';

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
    await openDetails(tester);
    await tester.tap(find.text('Numéro'));
    await tester.pumpAndSettle();
    expect(find.text('Ajouter un numéro'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('contact')), '+22890123456');
    await tester.tap(find.text('Recevoir un code'));
    await tester.pumpAndSettle();
    expect(find.text('Code envoyé à +228****3456'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('code')), '654321');
    await tester.tap(find.text('Valider'));
    await tester.pumpAndSettle();

    expect(says('+228 90'), findsOneWidget);
  });

  testWidgets('asks a creator signed up by e-mail for a phone first', (
    tester,
  ) async {
    final session = sessionWith((request) async {
      switch (request.url.path) {
        case '/auth/contact/request':
          return json({'sentTo': '+228****3456'});
        case '/auth/contact/verify':
          final body = jsonDecode(request.body);
          expect(body, {'identifier': '90123456', 'code': '654321'});
          return json(userJson(phone: '+22890123456'));
        case '/me/notifications/unread':
          return json({'unread': 0});
      }
      return json({}, 404);
    });
    session.api.token = 'token';

    await tester.pumpWidget(
      VzApp(
        home: HomeScreen(
          session: session,
          initialUser: UserView.fromJson(userJson(phoneRequired: true)),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Ajoute ton numéro'), findsOneWidget);
    expect(find.text('Profil'), findsNothing);
    expect(find.text('Voir les tâches ouvertes'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('phone')), '90123456');
    await tester.tap(find.text('Recevoir un code'));
    await tester.pumpAndSettle();
    expect(find.text('Code envoyé à +228****3456'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('code')), '654321');
    await tester.tap(find.text('Valider'));
    await tester.pumpAndSettle();

    expect(find.text('Ajoute ton numéro'), findsNothing);
    expect(find.text('Profil'), findsOneWidget);
  });
}
