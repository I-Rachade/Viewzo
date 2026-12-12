import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../live_models.dart';
import '../market_models.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'live_screen.dart';
import 'market_lives_screen.dart';
import 'market_screen.dart';

// Half hours of a day, "00:00" to "24:00", for the agenda's windows.
final _halfHours = [
  for (var m = 0; m <= 24 * 60; m += 30)
    '${(m ~/ 60).toString().padLeft(2, '0')}:${(m % 60).toString().padLeft(2, '0')}',
];

/// The creator's agenda: the price of the hour and when shops can book.
class LiveAgendaScreen extends StatefulWidget {
  const LiveAgendaScreen({super.key, required this.api});
  final ApiClient api;

  @override
  State<LiveAgendaScreen> createState() => _LiveAgendaScreenState();
}

class _LiveAgendaScreenState extends State<LiveAgendaScreen> {
  LiveAvailability? _data;
  final _rate = TextEditingController();
  List<BookingWindow> _windows = [];
  bool _active = true;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _rate.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final data = await widget.api.liveAvailability();
      if (!mounted) return;
      setState(() {
        _data = data;
        _rate.text = data.hourlyRate?.toString() ?? '';
        _windows = [...data.windows];
        _active = data.hourlyRate == null ? true : data.active;
      });
    } catch (e) {
      if (mounted) setState(() => _error = liveMessage(e));
    }
  }

  Future<void> _save() async {
    final rate = int.tryParse(_rate.text.replaceAll(RegExp(r'\D'), ''));
    if (rate == null) {
      setState(() => _error = 'Indique ton prix de l’heure');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.setLiveAvailability(
        hourlyRate: rate,
        windows: _windows,
        active: _active,
      );
      if (mounted) {
        showVzToast(context, 'Agenda enregistré');
        Navigator.of(context).pop(true);
      }
    } catch (e) {
      if (mounted) setState(() => _error = liveMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final data = _data;
    final muted = theme.textTheme.muted.copyWith(fontSize: 13);
    final rate = int.tryParse(_rate.text) ?? 0;
    return Scaffold(
      appBar: AppBar(title: const Text('Agenda de réservation')),
      body: data == null
          ? (_error == null ? const SkeletonList() : liveErrorBox(_error!))
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
              children: [
                Text(
                  'Les boutiques du Marché peuvent réserver ton live à '
                  'l’heure, au moins 24 heures à l’avance, pendant tes '
                  'créneaux. Tu acceptes ou refuses chaque réservation sous '
                  '12 heures. Les heures sont celles de ton pays.',
                  style: muted,
                ),
                const SizedBox(height: 16),
                Text('Prix de l’heure (FCFA)', style: theme.textTheme.small),
                const SizedBox(height: 6),
                ShadInput(
                  controller: _rate,
                  keyboardType: TextInputType.number,
                  placeholder: Text('Ex. ${data.minRate * 2}'),
                  onChanged: (_) => setState(() {}),
                ),
                const SizedBox(height: 4),
                Text(
                  'Entre ${formatFcfa(data.minRate)} et '
                  '${formatFcfa(data.maxRate)}.'
                  '${rate > 0 ? ' Tu reçois ${formatFcfa(rate - (rate * data.commission / 100).ceil())} par heure '
                            '(part Viewzo ${data.commission} %).' : ''}',
                  style: muted,
                ),
                const SizedBox(height: 16),
                Text('Mes créneaux', style: theme.textTheme.h4),
                if (_windows.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text('Aucun créneau pour l’instant.', style: muted),
                  ),
                for (final (i, w) in _windows.indexed)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Row(
                      spacing: 6,
                      children: [
                        Expanded(
                          flex: 3,
                          child: DropdownButton<int>(
                            isExpanded: true,
                            value: w.day,
                            items: [
                              for (final (n, d) in weekdayNames.indexed)
                                DropdownMenuItem(value: n, child: Text(d)),
                            ],
                            onChanged: (v) => setState(
                              () => _windows[i] = w.copyWith(day: v),
                            ),
                          ),
                        ),
                        Expanded(
                          flex: 2,
                          child: DropdownButton<String>(
                            isExpanded: true,
                            value: w.from,
                            items: [
                              for (final h in _halfHours.take(48))
                                DropdownMenuItem(value: h, child: Text(h)),
                            ],
                            onChanged: (v) => setState(
                              () => _windows[i] = w.copyWith(from: v),
                            ),
                          ),
                        ),
                        Expanded(
                          flex: 2,
                          child: DropdownButton<String>(
                            isExpanded: true,
                            value: w.to,
                            items: [
                              for (final h in _halfHours.skip(1))
                                DropdownMenuItem(value: h, child: Text(h)),
                            ],
                            onChanged: (v) =>
                                setState(() => _windows[i] = w.copyWith(to: v)),
                          ),
                        ),
                        IconButton(
                          tooltip: 'Retirer',
                          icon: const Icon(LucideIcons.x, size: 18),
                          onPressed: () => setState(() => _windows.removeAt(i)),
                        ),
                      ],
                    ),
                  ),
                if (_windows.length < 21)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: ShadButton.outline(
                      size: ShadButtonSize.sm,
                      leading: const Icon(LucideIcons.plus, size: 16),
                      onPressed: () => setState(
                        () => _windows.add(
                          const BookingWindow(
                            day: 5,
                            from: '18:00',
                            to: '22:00',
                          ),
                        ),
                      ),
                      child: const Text('Ajouter un créneau'),
                    ),
                  ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Les boutiques peuvent me réserver'),
                  value: _active,
                  onChanged: (v) => setState(() => _active = v),
                ),
                if (_error != null) liveErrorBox(_error!),
                ShadButton(
                  width: double.infinity,
                  enabled: !_busy,
                  onPressed: _save,
                  child: Text(_busy ? 'Enregistrement…' : 'Enregistrer'),
                ),
              ],
            ),
    );
  }
}

/// A shop's booking waiting for the creator: fixed hour and price.
class BookingRequestCard extends StatelessWidget {
  const BookingRequestCard({
    super.key,
    required this.session,
    required this.busy,
    required this.onAnswer,
  });
  final CreatorSession session;
  final bool busy;
  final void Function(bool accept) onAnswer;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final b = session.booking!;
    final muted = theme.textTheme.muted.copyWith(fontSize: 13);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: ShadCard(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 6,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    session.offer.title,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                ),
                const Pill('Réservation', tone: PillTone.pending),
              ],
            ),
            Text(
              '${session.offer.shop ?? 'Une boutique'} réserve ton live le '
              '${liveDate(b.startsAt)} pendant ${b.hours} h.',
            ),
            Text(
              '${formatFcfa(b.earning)} pour toi, versés après le live si au '
              'moins 80 % du temps est lu sur TikTok.'
              '${b.respondBy != null ? ' Réponds avant le ${liveDate(b.respondBy!)}.' : ''}',
              style: muted,
            ),
            Row(
              spacing: 8,
              children: [
                ShadButton(
                  enabled: !busy,
                  onPressed: () => onAnswer(true),
                  child: const Text('Accepter'),
                ),
                ShadButton.outline(
                  enabled: !busy,
                  onPressed: () => onAnswer(false),
                  child: const Text('Refuser'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// "Réserver un créateur": the creators who take bookings, then the form.
class BookCreatorScreen extends StatefulWidget {
  const BookCreatorScreen({
    super.key,
    required this.api,
    required this.products,
    this.pickDate,
    this.pickTime,
  });
  final ApiClient api;
  final List<SellerProduct> products;

  /// Replaced in tests.
  final Future<DateTime?> Function()? pickDate;
  final Future<TimeOfDay?> Function()? pickTime;

  @override
  State<BookCreatorScreen> createState() => _BookCreatorScreenState();
}

class _BookCreatorScreenState extends State<BookCreatorScreen> {
  List<BookableCreator>? _creators;
  BookableCreator? _picked;
  final _title = TextEditingController();
  DateTime? _day;
  TimeOfDay? _time;
  int _hours = 1;
  final Set<String> _chosen = {};
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.api.bookableCreators().then(
      (c) {
        if (mounted) setState(() => _creators = c);
      },
      onError: (Object e) {
        if (mounted) {
          setState(() {
            _creators = [];
            _error = marketMessage(e);
          });
        }
      },
    );
  }

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _pickDay() async {
    final now = DateTime.now();
    final day =
        await (widget.pickDate ??
            () => showDatePicker(
              context: context,
              firstDate: DateTime(now.year, now.month, now.day + 1),
              lastDate: now.add(const Duration(days: 60)),
              initialDate: _day ?? DateTime(now.year, now.month, now.day + 2),
            ))();
    if (day != null && mounted) setState(() => _day = day);
  }

  Future<void> _pickTime() async {
    final time =
        await (widget.pickTime ??
            () => showTimePicker(
              context: context,
              initialTime: _time ?? const TimeOfDay(hour: 18, minute: 0),
            ))();
    if (time != null && mounted) setState(() => _time = time);
  }

  Future<void> _book() async {
    final c = _picked!;
    final day = _day;
    final time = _time;
    if (_title.text.trim().length < 3) {
      setState(() => _error = 'Donne un titre au live');
      return;
    }
    if (day == null || time == null) {
      setState(() => _error = 'Choisis le jour et l’heure');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.bookLive(
        creatorId: c.id,
        startsAt: DateTime(
          day.year,
          day.month,
          day.day,
          time.hour,
          time.minute,
        ),
        hours: _hours,
        title: _title.text.trim(),
        productIds: _chosen.toList(),
      );
      if (mounted) {
        showVzToast(context, 'Réservation envoyée à ${c.name}');
        Navigator.of(context).pop(true);
      }
    } catch (e) {
      if (mounted) setState(() => _error = marketMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final muted = theme.textTheme.muted.copyWith(fontSize: 13);
    final picked = _picked;
    if (picked == null) {
      final creators = _creators;
      return Scaffold(
        appBar: AppBar(title: const Text('Réserver un créateur')),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            Text(
              'Un créateur vend tes produits dans son live TikTok. Tu paies '
              'l’heure depuis ton solde : l’argent reste bloqué jusqu’au live '
              'et le créateur n’est payé que s’il fait au moins 80 % du temps '
              'réservé. Annulation gratuite jusqu’à 24 heures avant.',
              style: muted,
            ),
            const SizedBox(height: 12),
            if (_error != null) liveErrorBox(_error!),
            if (creators == null) const SkeletonList(count: 2),
            if (creators != null && creators.isEmpty && _error == null)
              Text(
                'Aucun créateur ne prend de réservation dans ton pays pour '
                'l’instant.',
                style: muted,
              ),
            for (final c in creators ?? const <BookableCreator>[])
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: ShadCard(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 6,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${c.name} · @${c.tiktokUsername}',
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          Text(
                            '${formatFcfa(c.hourlyRate)} / h',
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ],
                      ),
                      Text(
                        '${c.followers} abonnés · ${c.livesDone} live'
                        '${c.livesDone > 1 ? 's' : ''} fait'
                        '${c.livesDone > 1 ? 's' : ''}',
                        style: muted,
                      ),
                      Text(
                        'Disponible : ${c.windows.take(4).join(' · ')}'
                        '${c.windows.length > 4 ? ' …' : ''}',
                        style: muted,
                      ),
                      ShadButton(
                        size: ShadButtonSize.sm,
                        onPressed: () => setState(() {
                          _picked = c;
                          _error = null;
                        }),
                        child: const Text('Réserver'),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      );
    }

    final day = _day;
    final time = _time;
    final price = picked.hourlyRate * _hours;
    return Scaffold(
      appBar: AppBar(title: Text('Réserver ${picked.name}')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 12,
            children: [
              Text(
                '@${picked.tiktokUsername} · ${formatFcfa(picked.hourlyRate)} '
                'de l’heure. Disponible : ${picked.windows.join(' · ')} '
                '(heure de son pays). Le créateur a 12 heures pour accepter, '
                'sinon tu es remboursé.',
                style: muted,
              ),
              ShadInput(
                controller: _title,
                maxLength: 80,
                placeholder: const Text('Titre, ex. Soldes de Noël'),
              ),
              ShadButton.outline(
                onPressed: _pickDay,
                leading: const Icon(LucideIcons.calendar, size: 16),
                child: Text(day == null ? 'Jour' : liveDay(day)),
              ),
              ShadButton.outline(
                onPressed: _pickTime,
                leading: const Icon(LucideIcons.clock, size: 16),
                child: Text(
                  time == null
                      ? 'Heure'
                      : '${time.hour.toString().padLeft(2, '0')}h'
                            '${time.minute.toString().padLeft(2, '0')}',
                ),
              ),
              Wrap(
                spacing: 8,
                children: [
                  for (final h in const [1, 2, 3])
                    ChoiceChip(
                      label: Text('$h h'),
                      selected: _hours == h,
                      onSelected: (_) => setState(() => _hours = h),
                    ),
                ],
              ),
              Text('Produits à vendre', style: theme.textTheme.small),
              Text(
                _chosen.isEmpty
                    ? 'Aucun choisi : tous tes produits en ligne sont montrés.'
                    : '${_chosen.length} choisi${_chosen.length > 1 ? 's' : ''}',
                style: muted.copyWith(fontSize: 12),
              ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final p in widget.products)
                    FilterChip(
                      label: Text(p.name),
                      selected: _chosen.contains(p.id),
                      onSelected: (on) => setState(
                        () => on ? _chosen.add(p.id) : _chosen.remove(p.id),
                      ),
                    ),
                ],
              ),
              Text(
                'Total : ${formatFcfa(price)}, bloqué sur ton solde jusqu’au '
                'live.',
              ),
              if (_error != null)
                ShadAlert.destructive(
                  icon: const Icon(LucideIcons.circleAlert),
                  title: Text(_error!),
                ),
              ShadButton(
                enabled: !_busy,
                onPressed: _book,
                child: Text(
                  _busy ? 'Réservation…' : 'Réserver · ${formatFcfa(price)}',
                ),
              ),
              ShadButton.ghost(
                onPressed: () => setState(() => _picked = null),
                child: const Text('Autre créateur'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
