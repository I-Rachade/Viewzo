import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import 'theme.dart';
import 'widgets.dart';

typedef TabEntry = ({IconData icon, String label, int count});

/// The bottom bar in the iOS manner: a hairline on top, line icons, and the
/// brand colour on the chosen tab, over a soft highlight that slides.
class VzTabBar extends StatelessWidget {
  const VzTabBar({
    super.key,
    required this.tabs,
    required this.index,
    required this.onSelect,
  });
  final List<TabEntry> tabs;
  final int index;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    // Five names fit on one line up to this size; the icons say the rest.
    final scaler = MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.15);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.card,
        border: Border(top: BorderSide(color: colors.border, width: 0.5)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
          child: SizedBox(
            height: 54,
            child: Stack(
              children: [
                // The highlight slides under the chosen tab with a spring.
                AnimatedAlign(
                  alignment: Alignment(-1 + index * 2 / (tabs.length - 1), 0),
                  duration: VzMotion.of(context, VzMotion.wide),
                  curve: VzMotion.spring,
                  child: FractionallySizedBox(
                    widthFactor: 1 / tabs.length,
                    heightFactor: 1,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 3),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: colors.secondary,
                          borderRadius: BorderRadius.circular(16),
                        ),
                      ),
                    ),
                  ),
                ),
                Row(
                  children: [
                    for (final (i, tab) in tabs.indexed)
                      Expanded(
                        child: Semantics(
                          selected: i == index,
                          button: true,
                          child: GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: () => onSelect(i),
                            child: Pressable(
                              scale: 0.92,
                              child: _Tab(
                                tab: tab,
                                scaler: scaler,
                                color: i == index
                                    ? colors.primary
                                    : colors.mutedForeground,
                                bold: i == index,
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Tab extends StatelessWidget {
  const _Tab({
    required this.tab,
    required this.color,
    required this.bold,
    required this.scaler,
  });
  final TabEntry tab;
  final Color color;
  final bool bold;
  final TextScaler scaler;

  @override
  Widget build(BuildContext context) => Column(
    mainAxisAlignment: MainAxisAlignment.center,
    spacing: 3,
    children: [
      Stack(
        clipBehavior: Clip.none,
        children: [
          Icon(tab.icon, size: 22, color: color),
          if (tab.count > 0)
            Positioned(top: -4, left: 14, child: CountDot(tab.count)),
        ],
      ),
      Text(
        tab.label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        textScaler: scaler,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: bold ? FontWeight.w700 : FontWeight.w500,
          color: color,
        ),
      ),
    ],
  );
}

/// A number on a coral dot, over an icon.
class CountDot extends StatelessWidget {
  const CountDot(this.count, {super.key});
  final int count;

  @override
  Widget build(BuildContext context) => IgnorePointer(
    child: Container(
      constraints: const BoxConstraints(minWidth: 18),
      height: 18,
      padding: const EdgeInsets.symmetric(horizontal: 5),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: VzColors.coral,
        borderRadius: BorderRadius.circular(99),
        border: Border.all(
          color: ShadTheme.of(context).colorScheme.card,
          width: 2,
        ),
      ),
      child: Text(
        count > 99 ? '99+' : '$count',
        textScaler: TextScaler.noScaling,
        style: const TextStyle(
          color: VzColors.ink,
          fontSize: 10,
          fontWeight: FontWeight.w700,
          height: 1,
        ),
      ),
    ),
  );
}

/// The bell, with the number of unread notifications.
class Bell extends StatelessWidget {
  const Bell({super.key, required this.unread, required this.onPressed});
  final int unread;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    return Semantics(
      label: 'Notifications',
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          ShadIconButton.outline(
            onPressed: onPressed,
            width: 44,
            height: 44,
            decoration: ShadDecoration(
              border: ShadBorder.all(
                color: colors.border,
                radius: BorderRadius.circular(99),
              ),
            ),
            backgroundColor: colors.card,
            icon: const Icon(LucideIcons.bell, size: 20),
          ),
          if (unread > 0)
            Positioned(top: -3, right: -3, child: CountDot(unread)),
        ],
      ),
    );
  }
}
