import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api_client.dart';

/// Opens an address outside the app: the browser, WhatsApp, TikTok.
Future<void> openLink(String url) async {
  final uri = Uri.tryParse(url);
  // Links also come from what other people typed: only what a browser opens.
  if (uri == null || !const {'http', 'https', 'tel'}.contains(uri.scheme)) {
    return;
  }
  try {
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  } catch (_) {
    // No app opens it.
  }
}

/// A page of the site: the terms, the help, the data export.
Future<void> openSite(String path) => openLink('$siteUrl$path');

/// A chat with a number, the message ready.
String whatsappLink(String? phone, String text) => Uri.https(
  'wa.me',
  phone == null ? '/' : '/${phone.replaceAll(RegExp(r'\D'), '')}',
  {'text': text},
).toString();

/// The phone's own sheet: WhatsApp, SMS, copy… Replaced in tests.
Future<void> Function(String text) shareText = (text) async {
  try {
    await SharePlus.instance.share(ShareParams(text: text));
  } catch (_) {
    // Closed, or no app to share with.
  }
};
