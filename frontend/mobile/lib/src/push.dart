import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import 'api_client.dart';

// Step 6 of the audit, lot C: notifications pushed by Firebase. The keys
// come from the build (--dart-define, GitHub variables FIREBASE_*); they are
// not secret, every APK carries them. Without them, nothing changes: the
// bell reads the notifications as before.
const _apiKey = String.fromEnvironment('FIREBASE_API_KEY');
const _appId = String.fromEnvironment('FIREBASE_APP_ID');
const _senderId = String.fromEnvironment('FIREBASE_SENDER_ID');
const _projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');

/// Android only for now: iOS needs a key of Apple's developer account.
bool get pushConfigured =>
    !kIsWeb &&
    defaultTargetPlatform == TargetPlatform.android &&
    _apiKey.isNotEmpty &&
    _appId.isNotEmpty &&
    _senderId.isNotEmpty &&
    _projectId.isNotEmpty;

/// Links the phone to the signed-in person's pushes while the shell is open.
class PushLink {
  PushLink._();

  final _subscriptions = <StreamSubscription<Object?>>[];

  /// Asks to show notifications, gives the API this phone's token, and opens
  /// the page of a tapped push with [open]. [onMessage]: a push came while
  /// the app was open, the bell is read again.
  static PushLink start(
    ApiClient api, {
    required void Function(String link) open,
    required void Function() onMessage,
  }) {
    final link = PushLink._();
    if (pushConfigured) unawaited(link._start(api, open, onMessage));
    return link;
  }

  Future<void> _start(
    ApiClient api,
    void Function(String link) open,
    void Function() onMessage,
  ) async {
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(
          options: const FirebaseOptions(
            apiKey: _apiKey,
            appId: _appId,
            messagingSenderId: _senderId,
            projectId: _projectId,
          ),
        );
      }
      final messaging = FirebaseMessaging.instance;
      final allowed = await messaging.requestPermission();
      if (allowed.authorizationStatus == AuthorizationStatus.denied) return;
      // The token API stays: sending to an installation id (register())
      // is still opt-in and needs another message format on the API side.
      // ignore: deprecated_member_use
      final token = await messaging.getToken();
      if (token != null) await api.setPushToken(token);
      void openOf(RemoteMessage m) {
        final to = m.data['link'];
        if (to is String && to.startsWith('/')) open(to);
      }

      _subscriptions
        // ignore: deprecated_member_use
        ..add(messaging.onTokenRefresh.listen(api.setPushToken))
        ..add(FirebaseMessaging.onMessage.listen((_) => onMessage()))
        ..add(FirebaseMessaging.onMessageOpenedApp.listen(openOf));
      final first = await messaging.getInitialMessage();
      if (first != null) openOf(first);
    } catch (e) {
      // No Google Play services, no network: the bell still works.
      debugPrint('push: $e');
    }
  }

  void stop() {
    for (final s in _subscriptions) {
      s.cancel();
    }
    _subscriptions.clear();
  }
}
