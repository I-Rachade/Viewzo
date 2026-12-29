import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import 'theme.dart';
import 'widgets.dart';

// The pieces the screens are made of: white blocks, one wide button, rows,
// chips. Every tab and every screen uses these, so they all look the same.

const pagePadding = EdgeInsets.fromLTRB(16, 8, 16, 32);

/// What to say when a call failed.
String messageOf(Object e) => e is ApiException
    ? e.message
    : 'Serveur injoignable. Vérifie ta connexion.';

/// The green of money, readable on white and on the night.
Color moneyColor(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark
    ? const Color(0xFF7BE0B0)
    : VzColors.paidText;

/// The title of a tab, with what sits on its right.
class TabHead extends StatelessWidget {
  const TabHead(this.title, {super.key, this.actions = const []});
  final String title;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8, bottom: 16),
    child: ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 44),
      child: Row(
        spacing: 8,
        children: [
          Expanded(
            child: Semantics(
              header: true,
              child: Text(title, style: ShadTheme.of(context).textTheme.h3),
            ),
          ),
          ...actions,
        ],
      ),
    ),
  );
}

/// A block of a screen.
class Panel extends StatelessWidget {
  const Panel({
    super.key,
    this.title,
    this.trailing,
    this.children = const [],
    this.color,
    this.border,
    this.padding = const EdgeInsets.all(16),
    this.gap = 12,
    this.onTap,
  });
  final String? title;
  final Widget? trailing;
  final List<Widget> children;
  final Color? color;
  final Color? border;
  final EdgeInsets padding;
  final double gap;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final box = Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 12),
      padding: padding,
      decoration: BoxDecoration(
        color: color ?? theme.colorScheme.card,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: border ?? (color ?? theme.colorScheme.border),
          width: border == null ? 1 : 1.5,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: gap,
        children: [
          if (title != null || trailing != null)
            Row(
              // A link brings its own room to tap above and below.
              crossAxisAlignment: trailing is VzLink
                  ? CrossAxisAlignment.center
                  : CrossAxisAlignment.start,
              spacing: 10,
              children: [
                Expanded(child: Text(title ?? '', style: theme.textTheme.h4)),
                ?trailing,
              ],
            ),
          ...children,
        ],
      ),
    );
    if (onTap == null) return box;
    return Semantics(
      button: true,
      child: Pressable(
        scale: 0.98,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: onTap,
          child: box,
        ),
      ),
    );
  }
}

/// The dark block that holds one big figure.
class DarkPanel extends StatelessWidget {
  const DarkPanel({super.key, required this.children, this.color});
  final List<Widget> children;
  final Color? color;

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(18),
    decoration: BoxDecoration(
      color: color ?? VzColors.ink,
      borderRadius: BorderRadius.circular(20),
      border: Theme.of(context).brightness == Brightness.dark && color == null
          ? Border.all(color: VzColors.nightLine)
          : null,
    ),
    child: DefaultTextStyle.merge(
      style: const TextStyle(color: Color(0xFFD9D6E8), fontSize: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 6,
        children: children,
      ),
    ),
  );
}

/// The big figure of a [DarkPanel].
class BigAmount extends StatelessWidget {
  const BigAmount(this.text, {super.key, this.color = Colors.white, this.size});
  final String text;
  final Color? color;
  final double? size;

  @override
  Widget build(BuildContext context) => FittedBox(
    fit: BoxFit.scaleDown,
    alignment: Alignment.centerLeft,
    child: Text(
      text,
      maxLines: 1,
      style: TextStyle(
        fontFamily: 'Sora',
        fontWeight: FontWeight.w800,
        fontSize: size ?? 30,
        height: 1.2,
        letterSpacing: -0.5,
        color: color,
        fontFeatures: const [FontFeature.tabularFigures()],
      ),
    ),
  );
}

enum ButtonKind { primary, coral, outline, white, green, danger }

/// The one button of the app: as wide as its block, or as its words.
class VzButton extends StatelessWidget {
  const VzButton(
    this.label, {
    super.key,
    required this.onPressed,
    this.kind = ButtonKind.primary,
    this.icon,
    this.busy = false,
    this.wide = true,
    this.height = 48,
  });

  /// As wide as its words, for the end of a line.
  const VzButton.small(
    this.label, {
    super.key,
    required this.onPressed,
    this.kind = ButtonKind.outline,
    this.icon,
    this.busy = false,
  }) : wide = false,
       height = 44;

  final String label;

  /// Null turns the button off.
  final VoidCallback? onPressed;
  final ButtonKind kind;
  final IconData? icon;
  final bool busy;
  final bool wide;
  final double height;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final (background, pressed, foreground) = switch (kind) {
      ButtonKind.primary => (
        colors.primary,
        colors.primary.withValues(alpha: 0.85),
        colors.primaryForeground,
      ),
      ButtonKind.coral => (
        VzColors.coral,
        const Color(0xFFF25A5A),
        VzColors.ink,
      ),
      ButtonKind.green => (
        VzColors.paidText,
        const Color(0xFF0F7049),
        Colors.white,
      ),
      ButtonKind.white => (
        Colors.white,
        const Color(0xFFE9E4FF),
        VzColors.violet,
      ),
      ButtonKind.outline => (colors.card, colors.muted, colors.foreground),
      ButtonKind.danger => (colors.card, colors.muted, colors.destructive),
    };
    final bordered = kind == ButtonKind.outline || kind == ButtonKind.danger;
    final button = ShadButton(
      width: wide ? double.infinity : null,
      height: height,
      enabled: onPressed != null && !busy,
      onPressed: busy ? null : onPressed,
      padding: EdgeInsets.symmetric(horizontal: wide ? 16 : 14),
      backgroundColor: background,
      hoverBackgroundColor: pressed,
      pressedBackgroundColor: pressed,
      foregroundColor: foreground,
      hoverForegroundColor: foreground,
      pressedForegroundColor: foreground,
      decoration: ShadDecoration(
        border: ShadBorder.all(
          radius: BorderRadius.circular(14),
          color: bordered ? colors.border : background,
          width: 1,
        ),
      ),
      leading: busy
          ? SizedBox.square(
              dimension: 18,
              child: CircularProgressIndicator(
                strokeWidth: 2.2,
                color: foreground,
              ),
            )
          : icon == null
          ? null
          : Icon(icon, size: 18),
      child: Flexible(
        child: Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
        ),
      ),
    );
    return Pressable(scale: 0.98, child: button);
  }
}

/// A word one taps: "Changer le lien", "Voir les 6 autres réseaux".
class VzLink extends StatelessWidget {
  const VzLink(
    this.label, {
    super.key,
    required this.onTap,
    this.center = false,
  });
  final String label;
  final VoidCallback onTap;
  final bool center;

  @override
  Widget build(BuildContext context) => Align(
    alignment: center ? Alignment.center : Alignment.centerLeft,
    widthFactor: center ? null : 1,
    child: Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Text(
            label,
            textAlign: center ? TextAlign.center : null,
            style: TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 14,
              color: ShadTheme.of(context).colorScheme.primary,
            ),
          ),
        ),
      ),
    ),
  );
}

/// Chips on one line that scrolls sideways; the chosen one is dark.
class FilterBar<T> extends StatelessWidget {
  const FilterBar({
    super.key,
    required this.options,
    required this.value,
    required this.onChanged,
    this.padding = const EdgeInsets.only(bottom: 14),
  });

  /// Each choice, what it is called, and how many there are of it.
  final List<(T, String, int?)> options;
  final T value;
  final ValueChanged<T> onChanged;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) => Padding(
    padding: padding,
    child: SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      clipBehavior: Clip.none,
      child: Row(
        spacing: 8,
        children: [
          for (final (key, label, count) in options)
            Choice(
              count == null ? label : '$label $count',
              selected: key == value,
              onTap: () => onChanged(key),
            ),
        ],
      ),
    ),
  );
}

/// One chip: white, or dark once chosen.
class Choice extends StatelessWidget {
  const Choice(
    this.label, {
    super.key,
    required this.selected,
    required this.onTap,
  });
  final String label;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final on = dark ? Colors.white : VzColors.ink;
    return Semantics(
      button: true,
      selected: selected,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: AnimatedContainer(
          duration: VzMotion.of(context, VzMotion.fast),
          constraints: const BoxConstraints(minHeight: 40, minWidth: 44),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
          decoration: BoxDecoration(
            color: selected ? on : colors.card,
            borderRadius: BorderRadius.circular(99),
            border: Border.all(color: selected ? on : colors.border),
          ),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 14,
              height: 1.4,
              color: selected
                  ? (dark ? VzColors.ink : Colors.white)
                  : colors.foreground.withValues(
                      alpha: onTap == null ? 0.4 : 1,
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The square that carries the sign of a row.
class IconTile extends StatelessWidget {
  const IconTile(this.icon, {super.key, this.tone = PillTone.violet});
  final IconData icon;
  final PillTone tone;

  @override
  Widget build(BuildContext context) {
    final (background, foreground) = toneColors(context, tone);
    return Container(
      width: 40,
      height: 40,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Icon(icon, size: 19, color: foreground),
    );
  }
}

/// A row of a list: a sign, a title, a line under it, and what is on the
/// right; a chevron when it opens something.
class RowItem extends StatefulWidget {
  const RowItem({
    super.key,
    required this.title,
    this.icon,
    this.leading,
    this.tone = PillTone.violet,
    this.subtitle,
    this.trailing,
    this.onTap,
  });
  final IconData? icon;
  final Widget? leading;
  final PillTone tone;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  State<RowItem> createState() => _RowItemState();
}

class _RowItemState extends State<RowItem> {
  bool _down = false;

  void _set(bool down) {
    if (_down != down) setState(() => _down = down);
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final row = AnimatedOpacity(
      opacity: _down ? 0.55 : 1,
      duration: VzMotion.of(context, VzMotion.fast),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: LayoutBuilder(
          builder: (context, constraints) {
            // On a small phone, or with large letters, what is on the right
            // goes under the text instead of breaking its words.
            final room =
                constraints.maxWidth /
                MediaQuery.textScalerOf(context).scale(1);
            final under =
                room < 280 &&
                (widget.trailing is Pill ||
                    widget.trailing is Text ||
                    widget.trailing is Column);
            return Row(
              spacing: 12,
              children: [
                ?widget.leading ??
                    (widget.icon == null
                        ? null
                        : IconTile(widget.icon!, tone: widget.tone)),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 1,
                    children: [
                      Text(
                        widget.title,
                        style: theme.textTheme.p.copyWith(
                          fontWeight: FontWeight.w700,
                          fontSize: 15,
                          height: 1.3,
                        ),
                      ),
                      if (widget.subtitle case final subtitle?)
                        Text(
                          subtitle,
                          style: theme.textTheme.muted.copyWith(
                            fontSize: 13,
                            height: 1.35,
                          ),
                        ),
                      if (under)
                        Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: widget.trailing,
                        ),
                    ],
                  ),
                ),
                // What is on the right never takes more than half the row.
                if (widget.trailing case final trailing? when !under)
                  ConstrainedBox(
                    constraints: BoxConstraints(
                      maxWidth: constraints.maxWidth * 0.5,
                    ),
                    child: trailing,
                  ),
                if (widget.onTap != null) const Chevron(),
              ],
            );
          },
        ),
      ),
    );
    if (widget.onTap == null) return row;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) => _set(true),
        onTapUp: (_) => _set(false),
        onTapCancel: () => _set(false),
        onTap: widget.onTap,
        child: row,
      ),
    );
  }
}

class Chevron extends StatelessWidget {
  const Chevron({super.key});

  @override
  Widget build(BuildContext context) => Icon(
    LucideIcons.chevronRight,
    size: 18,
    color: ShadTheme.of(context).colorScheme.mutedForeground,
  );
}

/// Rows with a hairline between them.
class RowList extends StatelessWidget {
  const RowList({super.key, required this.children, this.indent});
  final List<Widget> children;

  /// Where the lines between the rows start; under the texts by default.
  final double? indent;

  static double _textOf(Widget row) => switch (row) {
    RowItem(:final icon, :final leading) when icon != null || leading != null =>
      52,
    _ => 0,
  };

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (i, child) in children.indexed) ...[
        if (i > 0)
          Divider(
            height: 1,
            thickness: 1,
            indent: indent ?? _textOf(child),
            color: ShadTheme.of(context).colorScheme.border,
          ),
        child,
      ],
    ],
  );
}

/// A block that is only rows.
class RowPanel extends StatelessWidget {
  const RowPanel({super.key, required this.children, this.title});
  final List<Widget> children;
  final String? title;

  @override
  Widget build(BuildContext context) => Panel(
    title: title,
    padding: EdgeInsets.fromLTRB(16, title == null ? 4 : 16, 16, 4),
    gap: 4,
    children: [RowList(children: children)],
  );
}

/// How far along: a bar from violet to coral.
class Meter extends StatelessWidget {
  const Meter(this.value, {super.key, this.label});

  /// From 0 to 1.
  final double value;
  final String? label;

  @override
  Widget build(BuildContext context) => Semantics(
    label: label,
    value: '${(value * 100).round()} %',
    child: ClipRRect(
      borderRadius: BorderRadius.circular(99),
      child: Container(
        height: 7,
        color: ShadTheme.of(context).colorScheme.muted,
        alignment: Alignment.centerLeft,
        child: FractionallySizedBox(
          widthFactor: value.clamp(0, 1),
          heightFactor: 1,
          child: const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [VzColors.lilac, VzColors.coral],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/// A coloured note inside a screen or a block.
class Note extends StatelessWidget {
  const Note(
    this.text, {
    super.key,
    this.tone = PillTone.violet,
    this.title,
    this.icon,
    this.margin = EdgeInsets.zero,
  });
  final String text;
  final String? title;
  final PillTone tone;
  final IconData? icon;
  final EdgeInsets margin;

  @override
  Widget build(BuildContext context) {
    final (background, foreground) = toneColors(context, tone);
    return Container(
      width: double.infinity,
      margin: margin,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        spacing: 12,
        children: [
          if (icon != null) Icon(icon, size: 20, color: foreground),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (title != null)
                  Text(
                    title!,
                    style: TextStyle(
                      color: foreground,
                      fontWeight: FontWeight.w700,
                      fontSize: 14,
                      height: 1.4,
                    ),
                  ),
                Text(
                  text,
                  style: TextStyle(
                    color: foreground,
                    fontSize: 14,
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Why something failed, where it failed.
class ErrorNote extends StatelessWidget {
  const ErrorNote(this.message, {super.key, this.margin = EdgeInsets.zero});
  final String? message;
  final EdgeInsets margin;

  @override
  Widget build(BuildContext context) => message == null
      ? const SizedBox.shrink()
      : Semantics(
          liveRegion: true,
          child: Note(
            message!,
            tone: PillTone.refused,
            icon: LucideIcons.circleAlert,
            margin: margin,
          ),
        );
}

/// Nothing here yet, and what to do about it.
class EmptyPanel extends StatelessWidget {
  const EmptyPanel({
    super.key,
    required this.icon,
    required this.title,
    required this.text,
    this.action,
  });
  final IconData icon;
  final String title;
  final String text;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Panel(
      padding: const EdgeInsets.fromLTRB(20, 28, 20, 20),
      children: [
        Center(
          child: Container(
            width: 60,
            height: 60,
            decoration: BoxDecoration(
              color: theme.colorScheme.secondary,
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 26, color: theme.colorScheme.primary),
          ),
        ),
        Text(title, textAlign: TextAlign.center, style: theme.textTheme.h4),
        Text(
          text,
          textAlign: TextAlign.center,
          style: theme.textTheme.muted.copyWith(height: 1.45),
        ),
        ?action,
      ],
    );
  }
}

/// The heading between two blocks.
class SectionTitle extends StatelessWidget {
  const SectionTitle(this.title, {super.key, this.trailing});
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8, bottom: 10),
    child: Row(
      children: [
        Expanded(
          child: Semantics(
            header: true,
            child: Text(title, style: ShadTheme.of(context).textTheme.h4),
          ),
        ),
        ?trailing,
      ],
    ),
  );
}

/// Text to paste somewhere else, with the button that copies it.
class CopyRow extends StatefulWidget {
  const CopyRow({super.key, required this.text, this.title, this.hint});

  /// What is copied.
  final String text;

  /// What is shown, when it is not the text itself.
  final String? title;
  final String? hint;

  @override
  State<CopyRow> createState() => _CopyRowState();
}

class _CopyRowState extends State<CopyRow> {
  bool _copied = false;

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.text));
    if (mounted) setState(() => _copied = true);
  }

  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    label: 'Copier',
    child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: _copy,
      child: RowItem(
        title: widget.title ?? widget.text,
        subtitle: _copied ? 'Copié' : widget.hint,
        trailing: Icon(
          _copied ? LucideIcons.check : LucideIcons.copy,
          size: 20,
          color: _copied
              ? moneyColor(context)
              : ShadTheme.of(context).colorScheme.primary,
        ),
      ),
    ),
  );
}

/// The numbered steps of a way to go: done, now, later.
class StepRow extends StatelessWidget {
  const StepRow({
    super.key,
    required this.number,
    required this.title,
    this.hint,
    this.done = false,
    this.now = false,
    this.onTap,
  });
  final int number;
  final String title;
  final String? hint;
  final bool done;
  final bool now;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final (green, onGreen) = toneColors(context, PillTone.paid);
    return RowItem(
      onTap: onTap,
      title: title,
      subtitle: hint,
      leading: Container(
        width: 36,
        height: 36,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: done
              ? green
              : now
              ? colors.primary
              : colors.muted,
        ),
        child: done
            ? Icon(
                LucideIcons.check,
                size: 18,
                color: onGreen,
                semanticLabel: 'Fait',
              )
            : Text(
                '$number',
                style: TextStyle(
                  fontFamily: 'Sora',
                  fontWeight: FontWeight.w700,
                  fontSize: 14,
                  color: now
                      ? colors.primaryForeground
                      : colors.mutedForeground,
                ),
              ),
      ),
    );
  }
}

/// A name and its value on one line: "Numéro … +228 90 00 00 01".
class ValueRow extends StatelessWidget {
  const ValueRow(this.name, this.value, {super.key, this.color});
  final String name;
  final String value;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 16,
      children: [
        Text(name, style: theme.textTheme.muted.copyWith(height: 1.4)),
        Expanded(
          child: Text(
            value,
            textAlign: TextAlign.end,
            style: theme.textTheme.p.copyWith(
              fontWeight: FontWeight.w700,
              fontSize: 14,
              height: 1.4,
              color: color,
            ),
          ),
        ),
      ],
    );
  }
}

/// A switch with its words; the whole line toggles it.
class SwitchRow extends StatelessWidget {
  const SwitchRow({
    super.key,
    required this.title,
    this.hint,
    required this.value,
    required this.onChanged,
  });
  final String title;
  final String? hint;
  final bool value;
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Semantics(
      toggled: value,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onChanged == null ? null : () => onChanged!(!value),
        child: RowItem(
          title: title,
          subtitle: hint,
          trailing: ExcludeSemantics(
            child: IgnorePointer(
              child: ShadSwitch(
                value: value,
                enabled: onChanged != null,
                onChanged: (_) {},
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/// A label over what one fills in.
class Field extends StatelessWidget {
  const Field(this.label, {super.key, required this.child, this.hint});
  final String label;
  final String? hint;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 6,
      children: [
        Text(
          label,
          style: theme.textTheme.small.copyWith(fontWeight: FontWeight.w700),
        ),
        child,
        if (hint != null)
          Text(
            hint!,
            style: theme.textTheme.muted.copyWith(fontSize: 13, height: 1.35),
          ),
      ],
    );
  }
}

/// The grey line under or beside something.
class Hint extends StatelessWidget {
  const Hint(this.text, {super.key, this.center = false});
  final String text;
  final bool center;

  @override
  Widget build(BuildContext context) => Text(
    text,
    textAlign: center ? TextAlign.center : null,
    style: ShadTheme.of(context).textTheme.muted
        .copyWith(fontSize: 13.5, height: 1.4),
  );
}

/// A tab: its title, then blocks, pulled down to load again.
class TabPage extends StatelessWidget {
  const TabPage({
    super.key,
    required this.head,
    required this.children,
    required this.onRefresh,
  });
  final Widget head;
  final List<Widget> children;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) => SafeArea(
    bottom: false,
    child: RefreshIndicator(
      onRefresh: onRefresh,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: pagePadding,
        children: [head, ...children],
      ),
    ),
  );
}

/// What a screen shows before its data: grey blocks, or why it failed.
class Waiting extends StatelessWidget {
  const Waiting({super.key, this.error, this.onRetry});
  final String? error;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) => error == null
      ? const Column(
          children: [
            Skeleton(height: 130, radius: 18),
            SizedBox(height: 12),
            Skeleton(height: 210, radius: 18),
            SizedBox(height: 12),
            Skeleton(height: 110, radius: 18),
          ],
        )
      : EmptyPanel(
          icon: LucideIcons.wifiOff,
          title: 'Ça n’a pas marché',
          text: error!,
          action: onRetry == null
              ? null
              : VzButton('Réessayer', onPressed: onRetry),
        );
}

/// Asks before something that cannot be taken back.
Future<bool> confirm(
  BuildContext context, {
  required String title,
  required String text,
  required String yes,
  String no = 'Annuler',
  bool danger = false,
}) async =>
    await showShadDialog<bool>(
      context: context,
      builder: (context) => ShadDialog.alert(
        title: Text(title),
        description: Text(text),
        actions: [
          ShadButton.outline(
            onPressed: () => Navigator.pop(context, false),
            child: Text(no),
          ),
          (danger ? ShadButton.destructive : ShadButton.new)(
            onPressed: () => Navigator.pop(context, true),
            child: Text(yes),
          ),
        ],
      ),
    ) ??
    false;

/// A form that rises from the bottom, above the keyboard.
Future<T?> openSheet<T>(
  BuildContext context, {
  required String title,
  required Widget child,
}) => showModalBottomSheet<T>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  builder: (context) => Padding(
    padding: EdgeInsets.fromLTRB(
      20,
      0,
      20,
      20 + MediaQuery.viewInsetsOf(context).bottom,
    ),
    child: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          Text(title, style: ShadTheme.of(context).textTheme.h4),
          child,
        ],
      ),
    ),
  ),
);

/// Something put away under its title, opened with a tap.
class Fold extends StatefulWidget {
  const Fold({
    super.key,
    required this.title,
    this.hint,
    required this.child,
    this.open = false,
  });
  final String title;
  final String? hint;
  final Widget child;
  final bool open;

  @override
  State<Fold> createState() => _FoldState();
}

class _FoldState extends State<Fold> {
  late bool _open = widget.open;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          button: true,
          expanded: _open,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _open = !_open),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Row(
                spacing: 8,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          widget.title,
                          style: theme.textTheme.p.copyWith(
                            fontWeight: FontWeight.w700,
                            fontSize: 14.5,
                            height: 1.35,
                          ),
                        ),
                        if (widget.hint != null && !_open) Hint(widget.hint!),
                      ],
                    ),
                  ),
                  AnimatedRotation(
                    turns: _open ? 0.5 : 0,
                    duration: VzMotion.of(context, VzMotion.fast),
                    child: Icon(
                      LucideIcons.chevronDown,
                      size: 18,
                      color: theme.colorScheme.mutedForeground,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        if (_open)
          Padding(
            padding: const EdgeInsets.only(top: 6, bottom: 6),
            child: widget.child,
          ),
      ],
    );
  }
}

/// Equal parts side by side, the chosen one raised: two to four choices that
/// always stand in the same place.
class Segments<T> extends StatelessWidget {
  const Segments({
    super.key,
    required this.options,
    required this.value,
    required this.onChanged,
  });

  /// Each choice, its name, and how many things wait in it.
  final List<(T, String, int)> options;
  final T value;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final scaler = MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.2);
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: colors.muted,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          for (final (key, label, count) in options)
            Expanded(
              child: Semantics(
                button: true,
                selected: key == value,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => onChanged(key),
                  child: AnimatedContainer(
                    duration: VzMotion.of(context, VzMotion.standard),
                    curve: VzMotion.easeOut,
                    height: 40,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: key == value ? colors.card : Colors.transparent,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text.rich(
                      TextSpan(
                        text: label,
                        children: [
                          if (count > 0)
                            TextSpan(
                              text: ' $count',
                              style: TextStyle(
                                color: toneColors(context, PillTone.refused).$2,
                              ),
                            ),
                        ],
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.fade,
                      softWrap: false,
                      textScaler: scaler,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: key == value
                            ? colors.foreground
                            : colors.mutedForeground,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
