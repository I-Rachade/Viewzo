import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import 'theme.dart';

/// "Hors ligne" over the screens while some lists come from the phone,
/// with how old they are and a way to read them again.
class OfflineBanner extends StatelessWidget {
  const OfflineBanner({
    super.key,
    required this.api,
    required this.onRetry,
    required this.child,
  });

  final ApiClient api;
  final VoidCallback onRetry;
  final Widget child;

  /// "il y a 12 min", "il y a 3 h", "le 28/12".
  static String age(DateTime at, [DateTime? now]) {
    final gone = (now ?? DateTime.now()).difference(at);
    if (gone.inMinutes < 1) return "à l'instant";
    if (gone.inMinutes < 60) return 'il y a ${gone.inMinutes} min';
    if (gone.inHours < 24) return 'il y a ${gone.inHours} h';
    final d = at.toLocal();
    return 'le ${d.day.toString().padLeft(2, '0')}/'
        '${d.month.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
    valueListenable: api.offline,
    builder: (context, _, child) {
      final since = api.offlineSince;
      // Always the same two children, so the screens keep their state.
      return Column(
        children: [
          if (since == null)
            const SizedBox.shrink()
          else
            Material(
              color: VzColors.amber.withValues(alpha: 0.16),
              child: SafeArea(
                bottom: false,
                child: InkWell(
                  onTap: onRetry,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 12, 8),
                    child: Row(
                      children: [
                        const Icon(LucideIcons.wifiOff, size: 16),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'Hors ligne · mis à jour ${age(since)}',
                            style: const TextStyle(
                              fontWeight: FontWeight.w500,
                              fontSize: 13,
                            ),
                          ),
                        ),
                        const Text(
                          'Réessayer',
                          style: TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 13,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          Expanded(
            child: MediaQuery.removePadding(
              context: context,
              removeTop: since != null,
              child: child!,
            ),
          ),
        ],
      );
    },
    child: child,
  );
}
