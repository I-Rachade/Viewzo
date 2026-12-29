import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../live_models.dart';
import '../market_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/moment.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';
import 'live_parts.dart';
import 'market_parts.dart';
import 'posts_screen.dart' show SendState;

TimeOfDay _clock(String hhmm) {
  final parts = hhmm.split(':');
  return TimeOfDay(hour: int.parse(parts[0]) % 24, minute: int.parse(parts[1]));
}

String _hhmm(TimeOfDay t) =>
    '${t.hour.toString().padLeft(2, '0')}:'
    '${t.minute.toString().padLeft(2, '0')}';

/// "18 h", "18 h 30".
String _spoken(String hhmm) {
  if (hhmm == '24:00') return 'minuit';
  final t = _clock(hhmm);
  return hour(DateTime(2000, 1, 1, t.hour, t.minute));
}

/// The creator's agenda: when shops can book, and the price of the hour.
class LiveAgendaScreen extends StatefulWidget {
  const LiveAgendaScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<LiveAgendaScreen> createState() => _LiveAgendaScreenState();
}

class _LiveAgendaScreenState extends State<LiveAgendaScreen> with SendState {
  LiveAvailability? _data;
  final _rate = TextEditingController();
  List<BookingWindow> _windows = [];
  bool _active = true;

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
      final data = await widget.store.api.liveAvailability();
      if (!mounted) return;
      setState(() {
        error = null;
        _data = data;
        _rate.text = data.hourlyRate?.toString() ?? '';
        _windows = [...data.windows];
        _active = data.hourlyRate == null ? true : data.active;
      });
    } catch (e) {
      if (mounted) setState(() => error = liveMessage(e));
    }
  }

  Future<void> _save() async {
    final rate = int.tryParse(_rate.text);
    if (rate == null) {
      setState(() => error = 'Écris ton prix pour une heure.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.store.api.setLiveAvailability(
        hourlyRate: rate,
        windows: _windows,
        active: _active,
      );
      if (!mounted) return;
      showVzToast(context, 'Agenda enregistré');
      Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = liveMessage(e);
        });
      }
    }
  }

  Future<void> _edit([int? index]) async {
    final window = await openSheet<BookingWindow>(
      context,
      title: index == null ? 'Ajouter un créneau' : 'Changer le créneau',
      child: _WindowForm(
        window: index == null
            ? const BookingWindow(day: 5, from: '18:00', to: '22:00')
            : _windows[index],
      ),
    );
    if (window == null || !mounted) return;
    setState(() {
      index == null ? _windows.add(window) : _windows[index] = window;
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Mon agenda et mon tarif')),
    body: SafeArea(
      child: ListView(
        padding: pagePadding,
        children: switch (_data) {
          null => [Waiting(error: error, onRetry: _load)],
          final data => _form(data),
        },
      ),
    ),
  );

  List<Widget> _form(LiveAvailability data) {
    final rate = int.tryParse(_rate.text) ?? 0;
    final mine = rate - (rate * data.commission / 100).ceil();
    return [
      Panel(
        title: 'Mon tarif',
        children: [
          Field(
            'Prix d’une heure, en FCFA',
            hint:
                'Entre ${formatFcfa(data.minRate)} et '
                '${formatFcfa(data.maxRate)}',
            child: ShadInput(
              controller: _rate,
              keyboardType: TextInputType.number,
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(7),
              ],
              onChanged: (_) => setState(() {}),
            ),
          ),
          if (rate > 0) ValueRow('Tu reçois, par heure', formatFcfa(mine)),
        ],
      ),
      Panel(
        title: 'Mes créneaux',
        children: [
          const Hint(
            'Les boutiques te réservent dans ces heures, au moins 24 heures '
            'à l’avance. Ce sont les heures de ton pays.',
          ),
          if (_windows.isEmpty)
            const Note(
              'Sans créneau, aucune boutique ne peut te réserver.',
              tone: PillTone.pending,
            ),
          for (final (i, w) in _windows.indexed)
            Row(
              children: [
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => _edit(i),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          weekdayNames[w.day],
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        Hint('De ${_spoken(w.from)} à ${_spoken(w.to)}'),
                      ],
                    ),
                  ),
                ),
                IconButton(
                  tooltip:
                      'Retirer le créneau du '
                      '${weekdayNames[w.day].toLowerCase()}',
                  icon: const Icon(LucideIcons.x, size: 18),
                  onPressed: () => setState(() => _windows.removeAt(i)),
                ),
              ],
            ),
          if (_windows.length < 21)
            VzButton(
              'Ajouter un créneau',
              icon: LucideIcons.plus,
              kind: ButtonKind.outline,
              onPressed: _edit,
            ),
        ],
      ),
      RowPanel(
        children: [
          SwitchRow(
            title: 'Ouvert aux réservations',
            hint: 'Tu réponds à chaque demande sous 12 heures',
            value: _active,
            onChanged: (on) => setState(() => _active = on),
          ),
        ],
      ),
      if (error != null)
        ErrorNote(error, margin: const EdgeInsets.only(bottom: 12)),
      VzButton('Enregistrer', busy: busy, onPressed: _save),
    ];
  }
}

class _WindowForm extends StatefulWidget {
  const _WindowForm({required this.window});
  final BookingWindow window;

  @override
  State<_WindowForm> createState() => _WindowFormState();
}

class _WindowFormState extends State<_WindowForm> {
  late BookingWindow _window = widget.window;

  Future<void> _time({required bool from}) async {
    final t = await pickHour(context, _clock(from ? _window.from : _window.to));
    if (t == null || !mounted) return;
    setState(
      () => _window = from
          ? _window.copyWith(from: _hhmm(t))
          // Midnight closes the day.
          : _window.copyWith(to: _hhmm(t) == '00:00' ? '24:00' : _hhmm(t)),
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final (i, day) in weekdayNames.indexed)
            Choice(
              day,
              selected: i == _window.day,
              onTap: () => setState(() => _window = _window.copyWith(day: i)),
            ),
        ],
      ),
      Row(
        spacing: 10,
        children: [
          Expanded(
            child: Field(
              'De',
              child: VzButton(
                _spoken(_window.from),
                kind: ButtonKind.outline,
                onPressed: () => _time(from: true),
              ),
            ),
          ),
          Expanded(
            child: Field(
              'À',
              child: VzButton(
                _spoken(_window.to),
                kind: ButtonKind.outline,
                onPressed: () => _time(from: false),
              ),
            ),
          ),
        ],
      ),
      if (_window.from.compareTo(_window.to) >= 0)
        const ErrorNote('La fin doit être après le début.')
      else
        VzButton('Valider', onPressed: () => Navigator.pop(context, _window)),
    ],
  );
}

/// "Réserver un créateur": who takes bookings, then the hour and the goods.
class BookCreatorScreen extends StatefulWidget {
  const BookCreatorScreen({
    super.key,
    required this.store,
    required this.products,
  });
  final AppStore store;
  final List<SellerProduct> products;

  @override
  State<BookCreatorScreen> createState() => _BookCreatorScreenState();
}

class _BookCreatorScreenState extends State<BookCreatorScreen> {
  late final _creators = Loaded(widget.store.api.bookableCreators)..load();

  @override
  void dispose() {
    _creators.dispose();
    super.dispose();
  }

  Future<void> _book(BookableCreator creator) async {
    final booked = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => _BookingForm(
          store: widget.store,
          creator: creator,
          products: widget.products,
        ),
      ),
    );
    if (booked == true && mounted) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Réserver un créateur')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: _creators,
        builder: (context, _) {
          final creators = _creators.value;
          return ListView(
            padding: pagePadding,
            children: [
              const Note(
                'Tu paies l’heure avec ton solde. Le créateur n’est payé que '
                's’il est en direct au moins 80 % du temps.',
                margin: EdgeInsets.only(bottom: 14),
              ),
              if (creators == null)
                Waiting(error: _creators.error, onRetry: _creators.load)
              else if (creators.isEmpty)
                const EmptyPanel(
                  icon: LucideIcons.userRound,
                  title: 'Personne n’est libre pour l’instant',
                  text:
                      'Aucun créateur de ton pays ne prend de réservation en '
                      'ce moment.',
                )
              else
                for (final c in creators) _card(c),
            ],
          );
        },
      ),
    ),
  );

  Widget _card(BookableCreator c) => Panel(
    title: c.name,
    trailing: Text(
      '${formatFcfa(c.hourlyRate)} / h',
      style: const TextStyle(fontWeight: FontWeight.w700),
    ),
    children: [
      Hint(
        '@${c.tiktokUsername} · ${count(c.followers)} abonnés · '
        '${c.livesDone == 0 ? 'premier live' : plural(c.livesDone, 'live fait', 'lives faits')}',
      ),
      if (c.windows.isNotEmpty)
        Text(
          [
            for (final w in c.windows.take(3))
              '${weekdayNames[w.day]}, ${_spoken(w.from)} à ${_spoken(w.to)}',
            if (c.windows.length > 3) '…',
          ].join('\n'),
          style: const TextStyle(fontSize: 14),
        ),
      Row(
        spacing: 10,
        children: [
          Expanded(
            child: VzButton(
              'Voir son TikTok',
              kind: ButtonKind.outline,
              onPressed: () =>
                  openLink('https://www.tiktok.com/@${c.tiktokUsername}'),
            ),
          ),
          Expanded(child: VzButton('Réserver', onPressed: () => _book(c))),
        ],
      ),
    ],
  );
}

class _BookingForm extends StatefulWidget {
  const _BookingForm({
    required this.store,
    required this.creator,
    required this.products,
  });
  final AppStore store;
  final BookableCreator creator;
  final List<SellerProduct> products;

  @override
  State<_BookingForm> createState() => _BookingFormState();
}

class _BookingFormState extends State<_BookingForm> with SendState {
  final _title = TextEditingController();
  late DateTime _at = _start();
  int _hours = 1;
  Set<String> _chosen = {};

  /// The start of their next free time that is far enough.
  DateTime _start() {
    final soonest = DateTime.now().add(const Duration(hours: 25));
    for (var i = 0; i < 8; i++) {
      final day = DateTime(soonest.year, soonest.month, soonest.day + i);
      for (final w in widget.creator.windows) {
        final from = _clock(w.from);
        final at = DateTime(
          day.year,
          day.month,
          day.day,
          from.hour,
          from.minute,
        );
        if (w.day == day.weekday - 1 && at.isAfter(soonest)) return at;
      }
    }
    return firstHour(soonest);
  }

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _book() async {
    if (_title.text.trim().length < 3) {
      setState(() => error = 'Donne un titre au live.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.store.api.bookLive(
        creatorId: widget.creator.id,
        startsAt: _at,
        hours: _hours,
        title: _title.text.trim(),
        productIds: _chosen.toList(),
      );
      if (!mounted) return;
      showVzToast(context, 'Demande envoyée à ${widget.creator.name}');
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = marketMessage(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.creator;
    final price = c.hourlyRate * _hours;
    return Scaffold(
      appBar: AppBar(title: Text('Réserver ${c.name}')),
      body: SafeArea(
        child: ListView(
          padding: pagePadding,
          children: [
            Panel(
              gap: 16,
              children: [
                Field(
                  'Titre du live',
                  child: ShadInput(
                    controller: _title,
                    maxLength: 80,
                    placeholder: const Text('Vente wax de fin d’année'),
                  ),
                ),
                Field(
                  'Quand',
                  hint: c.windows.isEmpty
                      ? null
                      : 'Libre : ${[for (final w in c.windows.take(4)) '${weekdayNames[w.day].toLowerCase()} de ${_spoken(w.from)} à ${_spoken(w.to)}'].join(', ')}',
                  child: MomentField(
                    value: _at,
                    first: DateTime.now().add(const Duration(days: 1)),
                    last: DateTime.now().add(const Duration(days: 60)),
                    onChanged: (at) => setState(() => _at = at),
                  ),
                ),
                Field(
                  'Durée',
                  child: Wrap(
                    spacing: 8,
                    children: [
                      for (final h in const [1, 2, 3])
                        Choice(
                          plural(h, 'heure'),
                          selected: _hours == h,
                          onTap: () => setState(() => _hours = h),
                        ),
                    ],
                  ),
                ),
              ],
            ),
            PickProducts(
              products: widget.products,
              chosen: _chosen,
              onChanged: (ids) => setState(() => _chosen = ids),
            ),
            Panel(
              children: [
                ValueRow('À payer', formatFcfa(price)),
                const Hint(
                  'L’argent reste bloqué jusqu’au live. Le créateur a '
                  '12 heures pour accepter, sinon tu es remboursé. Annulation '
                  'gratuite jusqu’à 24 heures avant.',
                ),
              ],
            ),
            if (error != null)
              ErrorNote(error, margin: const EdgeInsets.only(bottom: 12)),
            VzButton(
              'Réserver pour ${formatFcfa(price)}',
              busy: busy,
              onPressed: _book,
            ),
          ],
        ),
      ),
    );
  }
}

/// Which products the live sells; none ticked means all of them.
class PickProducts extends StatelessWidget {
  const PickProducts({
    super.key,
    required this.products,
    required this.chosen,
    required this.onChanged,
  });
  final List<SellerProduct> products;
  final Set<String> chosen;
  final ValueChanged<Set<String>> onChanged;

  @override
  Widget build(BuildContext context) => Panel(
    title: 'Produits en vente',
    children: products.isEmpty
        ? const [
            Note(
              'Mets d’abord des produits en ligne : le live les montre aux '
              'acheteurs.',
              tone: PillTone.pending,
            ),
          ]
        : [
            Hint(
              chosen.isEmpty
                  ? 'Aucun choisi : tous tes produits en ligne.'
                  : plural(chosen.length, 'choisi'),
            ),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final p in products)
                  Choice(
                    p.name,
                    selected: chosen.contains(p.id),
                    onTap: () => onChanged(
                      chosen.contains(p.id)
                          ? chosen.difference({p.id})
                          : {...chosen, p.id},
                    ),
                  ),
              ],
            ),
          ],
  );
}
