import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import 'format.dart';
import 'parts.dart';

/// The phone's own calendar and clock; replaced in tests.
Future<DateTime?> Function(
  BuildContext context, {
  required DateTime first,
  required DateTime last,
  required DateTime initial,
})
pickDay = (context, {required first, required last, required initial}) =>
    showDatePicker(
      context: context,
      firstDate: first,
      lastDate: last,
      initialDate: initial.isBefore(first)
          ? first
          : initial.isAfter(last)
          ? last
          : initial,
    );

Future<TimeOfDay?> Function(BuildContext context, TimeOfDay initial) pickHour =
    (context, initial) =>
        showTimePicker(context: context, initialTime: initial);

/// A day and an hour, on two buttons side by side.
class MomentField extends StatelessWidget {
  const MomentField({
    super.key,
    required this.value,
    required this.onChanged,
    required this.first,
    required this.last,
  });
  final DateTime value;
  final ValueChanged<DateTime> onChanged;
  final DateTime first;
  final DateTime last;

  @override
  Widget build(BuildContext context) => Row(
    spacing: 10,
    children: [
      Expanded(
        child: VzButton(
          capital(nearDay(value)),
          kind: ButtonKind.outline,
          icon: LucideIcons.calendar,
          onPressed: () async {
            final d = await pickDay(
              context,
              first: DateUtils.dateOnly(first),
              last: last,
              initial: value,
            );
            if (d != null) {
              onChanged(
                DateTime(d.year, d.month, d.day, value.hour, value.minute),
              );
            }
          },
        ),
      ),
      Expanded(
        child: VzButton(
          hour(value),
          kind: ButtonKind.outline,
          icon: LucideIcons.clock,
          onPressed: () async {
            final t = await pickHour(context, TimeOfDay.fromDateTime(value));
            if (t != null) {
              onChanged(
                DateTime(value.year, value.month, value.day, t.hour, t.minute),
              );
            }
          },
        ),
      ),
    ],
  );
}

/// The first full hour that is in the period and still to come.
DateTime firstHour(DateTime from) {
  final now = DateTime.now();
  final at = from.isAfter(now) ? from : now;
  return DateTime(at.year, at.month, at.day, at.hour + 1);
}
