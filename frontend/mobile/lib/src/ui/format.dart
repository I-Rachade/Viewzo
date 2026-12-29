// Amounts, counts and dates, written the same way on every screen (the same
// rules as the site's lib/format.ts).

const _nbsp = '\u00A0';

/// 14200 → "14 200", never cut across two lines.
String count(int n) {
  final digits = n.abs().toString().replaceAllMapped(
    RegExp(r'\B(?=(\d{3})+(?!\d))'),
    (_) => _nbsp,
  );
  return '${n < 0 ? '-' : ''}$digits';
}

/// 4500 → "4 500 FCFA".
String formatFcfa(int amount) => '${count(amount)}${_nbsp}FCFA';

/// "1 tâche", "3 tâches"; [many] for irregular plurals.
String plural(int n, String one, [String? many]) =>
    '${count(n)}$_nbsp${n >= 2 ? many ?? '${one}s' : one}';

const _months = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
];

/// Whole days from today: -1 is yesterday.
int daysFromToday(DateTime d, {DateTime? now}) {
  final n = now ?? DateTime.now();
  // In UTC, so that a clock change never shortens a day.
  return DateTime.utc(
    d.year,
    d.month,
    d.day,
  ).difference(DateTime.utc(n.year, n.month, n.day)).inDays;
}

/// "23 déc.", with the year when it is another one and not close by.
String day(DateTime d, {DateTime? now}) {
  final n = now ?? DateTime.now();
  final near = d.year == n.year || daysFromToday(d, now: n).abs() < 90;
  return [
    d.day == 1 ? '1er' : '${d.day}',
    _months[d.month - 1],
    if (!near) '${d.year}',
  ].join(_nbsp);
}

/// "8 h 45", "14 h".
String hour(DateTime d) =>
    '${d.hour}${_nbsp}h'
    '${d.minute == 0 ? '' : '$_nbsp${d.minute.toString().padLeft(2, '0')}'}';

/// "aujourd’hui", "hier", "demain", else "23 déc.".
String nearDay(DateTime d, {DateTime? now}) =>
    switch (daysFromToday(d, now: now)) {
      -1 => 'hier',
      0 => 'aujourd’hui',
      1 => 'demain',
      _ => day(d, now: now),
    };

/// "23 déc., 8 h 45".
String dayTime(DateTime d, {DateTime? now}) =>
    '${day(d, now: now)}, ${hour(d)}';

/// "aujourd’hui, 14 h 05": alone, never after "le".
String nearDayTime(DateTime d, {DateTime? now}) =>
    '${nearDay(d, now: now)}, ${hour(d)}';

/// Ends a sentence, unless it ends with "déc." already.
String stop(String s) => s.endsWith('.') ? s : '$s.';

String capital(String s) =>
    s.isEmpty ? s : '${s[0].toUpperCase()}${s.substring(1)}';
