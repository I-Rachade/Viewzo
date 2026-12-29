import 'dart:math';
import 'dart:typed_data';

import 'package:image_picker/image_picker.dart';

import 'api_client.dart';
import 'campaign_models.dart';

// The same rules as the site (frontend/web/src/lib/campaign-upload.ts).

/// Files up to this size go in one request.
const _oneRequest = 5 * 1024 * 1024;

/// How long to keep trying without a single part getting through.
const _giveUp = Duration(minutes: 10);
const _pauses = [1, 3, 8, 15, 30];

class UploadCancelled implements Exception {}

// Worth another try: no answer, a busy server, or a part that arrived cut.
bool _isPassing(Object e) {
  if (e is! ApiException) return true;
  final status = e.statusCode ?? 0;
  return status == 0 ||
      status == 408 ||
      status == 429 ||
      status >= 500 ||
      e.message == 'Morceau incomplet';
}

/// Sends a campaign file. A big one goes in parts: after a cut only the part
/// under way is sent again. [onProgress] gets what is sent, from 0 to 1, and
/// whether the line is down.
Future<CampaignFile> sendCampaignFile(
  ApiClient api,
  XFile file, {
  required String purpose,
  required void Function(double done, bool waiting) onProgress,
  required bool Function() cancelled,
}) async {
  final size = await file.length();
  onProgress(0, false);
  if (size <= _oneRequest) {
    return api.uploadCampaignFile(
      await file.readAsBytes(),
      filename: file.name,
      purpose: purpose,
    );
  }

  var lastSuccess = DateTime.now();
  var failures = 0;
  var sent = 0;

  /// A call, repeated until the line lets it through.
  Future<T> through<T>(Future<T> Function() action) async {
    for (;;) {
      if (cancelled()) throw UploadCancelled();
      try {
        final result = await action();
        lastSuccess = DateTime.now();
        failures = 0;
        return result;
      } catch (e) {
        if (!_isPassing(e)) rethrow;
        if (DateTime.now().difference(lastSuccess) > _giveUp) {
          throw ApiException(
            'Connexion perdue. Choisis le fichier à nouveau quand elle '
            'revient.',
          );
        }
        onProgress(sent / size, true);
        final seconds = _pauses[min(failures++, _pauses.length - 1)];
        // In short steps, so that "Annuler" answers at once.
        for (var i = 0; i < seconds * 4 && !cancelled(); i++) {
          await Future<void>.delayed(const Duration(milliseconds: 250));
        }
      }
    }
  }

  final upload = await through(
    () => api.startCampaignUpload(
      filename: file.name,
      size: size,
      purpose: purpose,
    ),
  );
  try {
    for (var n = 1; n <= upload.parts; n++) {
      final start = (n - 1) * upload.partBytes;
      final end = min(start + upload.partBytes, size);
      // One part in memory at a time.
      final part = BytesBuilder(copy: false);
      await file.openRead(start, end).forEach(part.add);
      final bytes = part.takeBytes();
      await through(() => api.sendCampaignPart(upload.id, n, bytes));
      sent = end;
      onProgress(sent / size, false);
    }
    return await through(() => api.completeCampaignUpload(upload.id));
  } catch (_) {
    api.cancelCampaignUpload(upload.id).ignore();
    rethrow;
  }
}
