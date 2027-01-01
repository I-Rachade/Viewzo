import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/offline_cache.dart';
import 'package:viewzo/src/ui/offline_banner.dart';

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

const wallet = {
  'available': 1200,
  'held': 0,
  'escrow': 0,
  'pendingWithdrawals': 0,
  'minWithdrawal': 1000,
  'withdrawalsOpen': true,
  'operators': <String>[],
};

/// A network that answers, fails or hangs as the test says.
class Network {
  String mode = 'up';
  int calls = 0;

  MockClient get client => MockClient((request) async {
    calls++;
    return switch (mode) {
      'down' => throw http.ClientException('no network', request.url),
      'busy' => json({'message': 'overloaded'}, 503),
      'hang' => Completer<http.Response>().future,
      'refused' => json({'message': 'Interdit'}, 403),
      _ => json({'unread': 3}),
    };
  });
}

ApiClient apiOver(Network net, OfflineCache cache) => ApiClient(
  client: net.client,
  baseUrl: 'http://test',
  cache: cache,
  readTimeout: const Duration(milliseconds: 50),
  retryDelay: Duration.zero,
)..token = 'token';

void main() {
  test('shows the last answer when the network fails, then fresh', () async {
    final net = Network();
    final cache = MemoryOfflineCache();
    final api = apiOver(net, cache);

    expect(await api.unreadNotifications(), 3);
    expect(api.offlineSince, isNull);

    net.mode = 'down';
    expect(await api.unreadNotifications(), 3);
    expect(api.offline.value.keys, ['/me/notifications/unread']);
    expect(api.offlineSince, isNotNull);

    net.mode = 'up';
    expect(await api.unreadNotifications(), 3);
    expect(api.offlineSince, isNull);
  });

  test('tries once more before falling back', () async {
    final net = Network()..mode = 'down';
    final api = apiOver(net, MemoryOfflineCache());
    await expectLater(api.unreadNotifications(), throwsA(anything));
    expect(net.calls, 2);
  });

  test('a read that hangs gives up and uses the copy', () async {
    final net = Network();
    final cache = MemoryOfflineCache();
    final api = apiOver(net, cache);
    await api.unreadNotifications();
    net.mode = 'hang';
    expect(await api.unreadNotifications(), 3);
    expect(api.offlineSince, isNotNull);
  });

  test('an overloaded API (503) also falls back on the copy', () async {
    final net = Network();
    final api = apiOver(net, MemoryOfflineCache());
    await api.unreadNotifications();
    net.mode = 'busy';
    expect(await api.unreadNotifications(), 3);
  });

  test('a refusal of the API is never hidden by the copy', () async {
    final net = Network();
    final api = apiOver(net, MemoryOfflineCache());
    await api.unreadNotifications();
    net.mode = 'refused';
    await expectLater(
      api.unreadNotifications(),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 403)),
    );
  });

  test('only the main lists are kept on the phone', () async {
    final cache = MemoryOfflineCache();
    final api = ApiClient(
      client: MockClient(
        (request) async =>
            request.url.path == '/me/wallet' ? json(wallet) : json([]),
      ),
      baseUrl: 'http://test',
      cache: cache,
    )..token = 'token';
    await api.wallet();
    await api.walletSources();
    expect(cache.kept.keys, ['/me/wallet']);
  });

  test('signing out forgets what was kept', () async {
    final net = Network();
    final cache = MemoryOfflineCache();
    final api = apiOver(net, cache)..refreshToken = 'refresh';
    await api.unreadNotifications();
    net.mode = 'down';
    await api.unreadNotifications();
    await api.logout();
    expect(cache.kept, isEmpty);
    expect(api.offlineSince, isNull);
  });

  test('says how old the copy is', () {
    final now = DateTime(2027, 1, 1, 12);
    expect(OfflineBanner.age(now, now), "à l'instant");
    expect(
      OfflineBanner.age(now.subtract(const Duration(minutes: 12)), now),
      'il y a 12 min',
    );
    expect(
      OfflineBanner.age(now.subtract(const Duration(hours: 3)), now),
      'il y a 3 h',
    );
    expect(OfflineBanner.age(DateTime(2026, 12, 28), now), 'le 28/12');
  });

  testWidgets('the banner shows while a list comes from the phone', (
    tester,
  ) async {
    final net = Network();
    final api = apiOver(net, MemoryOfflineCache());
    var retried = 0;
    await tester.runAsync(api.unreadNotifications);
    await tester.pumpWidget(
      MaterialApp(
        home: OfflineBanner(
          api: api,
          onRetry: () => retried++,
          child: const Text('Accueil'),
        ),
      ),
    );
    expect(find.textContaining('Hors ligne'), findsNothing);

    net.mode = 'down';
    await tester.runAsync(api.unreadNotifications);
    await tester.pump();
    expect(find.textContaining('Hors ligne'), findsOneWidget);
    expect(find.text('Accueil'), findsOneWidget);

    await tester.tap(find.text('Réessayer'));
    expect(retried, 1);
  });
}
