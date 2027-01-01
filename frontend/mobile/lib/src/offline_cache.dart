import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// An answer of the API kept on the phone, to show when the network fails.
typedef Kept = ({String body, DateTime at});

/// Where the last answers to the main lists are kept. Emptied when the
/// person signs out, so the next person never sees them.
abstract class OfflineCache {
  Future<Kept?> read(String path);
  Future<void> write(String path, String body);
  Future<void> clear();
}

/// Kept in the app's own storage, which other apps can't read.
class PrefsOfflineCache implements OfflineCache {
  static const _prefix = 'viewzo.offline.';

  /// A longer answer isn't kept: the storage is read whole at start.
  static const maxLength = 256 * 1024;

  @override
  Future<Kept?> read(String path) async {
    try {
      final raw = (await SharedPreferences.getInstance()).getString(
        '$_prefix$path',
      );
      if (raw == null) return null;
      final kept = jsonDecode(raw) as Map<String, dynamic>;
      return (
        body: kept['body'] as String,
        at: DateTime.parse(kept['at'] as String),
      );
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(String path, String body) async {
    if (body.length > maxLength) return;
    try {
      await (await SharedPreferences.getInstance()).setString(
        '$_prefix$path',
        jsonEncode({'body': body, 'at': DateTime.now().toIso8601String()}),
      );
    } catch (_) {
      // Not kept: the list only won't show offline.
    }
  }

  @override
  Future<void> clear() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      for (final key in prefs.getKeys().toList()) {
        if (key.startsWith(_prefix)) await prefs.remove(key);
      }
    } catch (_) {
      // Nothing to clear.
    }
  }
}

/// Kept in memory only, for tests.
class MemoryOfflineCache implements OfflineCache {
  final kept = <String, Kept>{};

  @override
  Future<Kept?> read(String path) async => kept[path];

  @override
  Future<void> write(String path, String body) async =>
      kept[path] = (body: body, at: DateTime.now());

  @override
  Future<void> clear() async => kept.clear();
}
