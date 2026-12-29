import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/screens/home_screen.dart';
import 'package:viewzo/src/session.dart';
import 'package:viewzo/src/store.dart';

import 'memory_store.dart';

typedef Sent = ({String method, String path, dynamic body});

/// What the API answered to a made-up person (test/fixtures), read again as
/// if it had answered just now: every date moves by the time gone since.
class Backend {
  Backend(String person) {
    final file = jsonDecode(
      File('test/fixtures/$person.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final gone = DateTime.now().difference(
      DateTime.parse(file['at'] as String),
    );
    gets = _moved(file['gets'], gone) as Map<String, dynamic>;
  }

  /// The answer to each GET, by path. Tests change what they are about.
  late final Map<String, dynamic> gets;

  /// The answer to a write ("POST /path"); an empty object without one.
  final on = <String, Object? Function(dynamic body)>{};

  /// The writes received, in order.
  final sent = <Sent>[];

  static dynamic _moved(dynamic value, Duration by) => switch (value) {
    final Map<String, dynamic> m => {
      for (final MapEntry(:key, :value) in m.entries) key: _moved(value, by),
    },
    final List<dynamic> l => [for (final v in l) _moved(v, by)],
    final String s when RegExp(r'^\d{4}-\d\d-\d\dT').hasMatch(s) =>
      DateTime.parse(s).add(by).toIso8601String(),
    _ => value,
  };

  Future<http.Response> _answer(http.Request request) async {
    final path = request.url.path;
    if (request.method == 'GET') {
      final body = gets[path];
      return _json(body ?? {}, body == null ? 404 : 200);
    }
    final json = request.headers['content-type']?.contains('json') ?? false;
    // A file goes as a form: its raw text is enough to look into.
    final body = json && request.body.isNotEmpty
        ? jsonDecode(request.body)
        : latin1.decode(request.bodyBytes);
    sent.add((method: request.method, path: path, body: body));
    try {
      return _json(on['${request.method} $path']?.call(body) ?? {});
    } on ApiException catch (e) {
      return _json({"message": e.message}, e.statusCode ?? 400);
    }
  }

  static http.Response _json(Object body, [int status = 200]) =>
      http.Response.bytes(utf8.encode(jsonEncode(body)), status);

  late final session = Session(
    ApiClient(client: MockClient(_answer), baseUrl: 'http://test')
      ..token = 'token'
      ..refreshToken = 'refresh',
    store: MemoryStore(),
  );

  UserView get user => UserView.fromJson(gets['/me'] as Map<String, dynamic>);

  /// The store the shell gives to its screens.
  AppStore store() => AppStore(session.api, user);

  dynamic lastBody(String call) =>
      sent.lastWhere((s) => '${s.method} ${s.path}' == call).body;
}

/// The app's own letters, so that texts take the room they really take.
Future<void> loadFonts() async {
  for (final MapEntry(key: family, value: weights) in const {
    'Sora': [600, 700, 800],
    'DMSans': [400, 500, 700],
  }.entries) {
    final loader = FontLoader(family);
    for (final w in weights) {
      loader.addFont(rootBundle.load('assets/fonts/$family-$w.ttf'));
    }
    await loader.load();
  }
}

/// A phone of [size], without the moving parts nobody waits for.
void setPhone(
  WidgetTester tester, {
  Size size = const Size(390, 844),
  double letters = 1,
}) {
  SharedPreferences.setMockInitialValues({});
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  tester.platformDispatcher
    ..accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(
      disableAnimations: true,
    )
    ..textScaleFactorTestValue = letters;
  addTearDown(() {
    tester.view.reset();
    tester.platformDispatcher
      ..clearAccessibilityFeaturesTestValue()
      ..clearTextScaleFactorTestValue();
  });
}

/// The whole app, signed in.
Future<void> openApp(WidgetTester tester, Backend backend) async {
  await tester.pumpWidget(
    VzApp(
      home: HomeScreen(session: backend.session, initialUser: backend.user),
    ),
  );
  await settle(tester);
}

/// One screen alone, over a page to come back to.
Future<void> openScreen(WidgetTester tester, Widget screen) async {
  await tester.pumpWidget(
    VzApp(
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () => Navigator.push(
            context,
            MaterialPageRoute<void>(builder: (_) => screen),
          ),
          child: const Text('ouvrir'),
        ),
      ),
    ),
  );
  await settle(tester);
  await tester.tap(find.text('ouvrir'));
  await settle(tester);
}

/// Lets answers and page changes finish. Not `pumpAndSettle`: a page that
/// loads or a live that runs keeps moving.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

/// Scrolls to [target] when needed, then taps it.
Future<void> tapOn(WidgetTester tester, Object target) async {
  final all = switch (target) {
    final Finder f => f,
    _ => find.text(target as String),
  };
  // A long page only builds what is near the screen.
  for (var i = 0; i < 10 && all.evaluate().isEmpty; i++) {
    final page = find
        .byWidgetPredicate(
          (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
        )
        .hitTestable();
    if (page.evaluate().isEmpty) break;
    await tester.drag(page.first, const Offset(0, -300));
    await tester.pump();
  }
  if (all.evaluate().isEmpty) {
    final seen = [
      for (final t in tester.widgetList<Text>(find.byType(Text))) t.data,
    ];
    fail('"$target" is not there, but: $seen');
  }
  final finder = all.first;
  await tester.ensureVisible(finder);
  // A field that just took the focus also scrolls the page, and a
  // page that moves takes no tap.
  await settle(tester);
  await tester.tap(finder, warnIfMissed: false);
  await settle(tester);
}

/// A tab of the bar at the bottom.
Future<void> openTab(WidgetTester tester, String name) =>
    tapOn(tester, find.text(name).last);

/// Lets the messages at the bottom go away before the test ends.
Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 6));
}

/// Texts that contain [words], whatever spaces keep an amount together.
Finder says(String words) => find.byWidgetPredicate((w) {
  final text = switch (w) {
    Text(:final data?) => data,
    Text(:final textSpan?) => textSpan.toPlainText(),
    _ => '',
  };
  return text.replaceAll(RegExp('[\u00a0\u202f]'), ' ').contains(words);
}, description: 'text with "$words"');

/// Types into the field that carries [key].
Future<void> typeIn(WidgetTester tester, String key, String text) async {
  final field = find.descendant(
    of: find.byKey(ValueKey(key)),
    matching: find.byType(EditableText),
  );
  await tester.ensureVisible(field);
  await tester.enterText(field, text);
  await settle(tester);
}

/// A 1×1 picture, standing for a photo.
final onePixel = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGA'
  'hKmMIQAAAABJRU5ErkJggg==',
);
