import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../live_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/moment.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'live_booking_screens.dart';
import 'live_parts.dart';

String _pay(LiveOffer o) => o.demo
    ? 'Pour essayer : rien n’est payé.'
    : '${formatFcfa(o.ratePer100)} par 100 spectateurs, '
          'jusqu’à ${formatFcfa(o.maxEarning)}';

/// A creator's lives: what to answer, what to prepare, what is on offer.
class CreatorLivesScreen extends StatefulWidget {
  const CreatorLivesScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<CreatorLivesScreen> createState() => _CreatorLivesScreenState();
}

class _CreatorLivesScreenState extends State<CreatorLivesScreen>
    with LiveReader {
  CreatorLiveHome? _home;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    reload();
  }

  @override
  Future<Duration?> read() async {
    _home = await store.api.creatorLives();
    return null;
  }

  Future<bool> _do(Future<void> Function() action, String done) async {
    final ok = await act(action);
    if (!mounted) return ok;
    if (ok) {
      store.refreshTodo();
      showVzToast(context, done);
    } else if (error != null) {
      showVzToast(context, error!);
    }
    return ok;
  }

  Future<void> _open(String id) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => CreatorLiveScreen(store: store, sessionId: id),
      ),
    );
    if (mounted) reload();
  }

  Future<void> _refuse(CreatorSession s) async {
    if (!await confirm(
      context,
      title: s.booking == null
          ? 'Refuser cette invitation ?'
          : 'Refuser cette réservation ?',
      text:
          '${s.booking == null ? '' : 'La boutique est remboursée. '}'
          'Cela ne compte pas comme un retrait.',
      yes: 'Refuser',
      danger: true,
    )) {
      return;
    }
    await _do(
      () => s.booking == null
          ? store.api.answerLiveInvite(s.id, null)
          : store.api.answerBooking(s.id, false),
      'Refusé',
    );
  }

  /// The creator chooses the hour of their live inside the offer's period.
  Future<DateTime?> _when(LiveOffer offer, {DateTime? now}) =>
      openSheet<DateTime>(
        context,
        title: 'L’heure de ton live',
        child: _HourForm(offer: offer, now: now),
      );

  Future<void> _accept(LiveOffer offer, {String? invitation}) async {
    final at = await _when(offer);
    if (at == null) return;
    await _do(
      () => invitation == null
          ? store.api.acceptLive(offer.id, at)
          : store.api.answerLiveInvite(invitation, at),
      'Live prévu ${nearDayTime(at)}',
    );
  }

  Future<void> _more(CreatorSession s, CreatorLiveHome home) => openSheet<void>(
    context,
    title: s.offer.title,
    child: Builder(
      builder: (context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          if (s.booking == null)
            VzButton(
              'Changer l’heure',
              kind: ButtonKind.outline,
              onPressed: () async {
                Navigator.pop(context);
                final at = await _when(s.offer, now: s.scheduledAt);
                if (at != null) {
                  await _do(
                    () => store.api.rescheduleLive(s.id, at),
                    'Heure changée',
                  );
                }
              },
            ),
          VzButton(
            'Me retirer de ce live',
            kind: ButtonKind.danger,
            onPressed: () {
              Navigator.pop(context);
              _withdraw(s, home);
            },
          ),
        ],
      ),
    ),
  );

  Future<void> _withdraw(CreatorSession s, CreatorLiveHome home) async {
    if (!await confirm(
      context,
      title: 'Te retirer de ce live ?',
      text:
          '${s.booking == null ? '' : 'La boutique est remboursée. '}'
          'Tu ne pourras plus accepter de live pendant '
          '${home.blockDays} jours.',
      yes: 'Me retirer',
      danger: true,
    )) {
      return;
    }
    await _do(() => store.api.withdrawLive(s.id), 'Tu es retiré de ce live.');
  }

  void _rules(CreatorLiveHome home) => openSheet<void>(
    context,
    title: 'Règles et retraits',
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        const Text(
          'Tu montres les produits d’une boutique pendant ton live TikTok. '
          'Viewzo lit les commentaires et te dit quoi répondre. Les acheteurs '
          'écrivent à la boutique : tu n’as rien à livrer.',
        ),
        const ValueRow(
          'Live réservé',
          'Prix fixe, payé si tu es en direct au moins 80 % du temps',
        ),
        ValueRow(
          'Offre ouverte',
          'Payée selon tes spectateurs au plus fort, à partir de '
              '${home.minMinutes} minutes',
        ),
        Note(
          'Plus de nouveau live pendant ${home.blockDays} jours. Après '
          '${home.banAfter} retraits de suite, plus de lives du tout. Un live '
          'accepté et pas fait compte comme un retrait.',
          title: 'Si tu te retires',
          tone: PillTone.pending,
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final home = _home;
    return Scaffold(
      appBar: AppBar(title: const Text('Lives de vente')),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: reload,
          child: ListView(
            padding: pagePadding,
            children: home == null
                ? [Waiting(error: error, onRetry: reload)]
                : _body(home),
          ),
        ),
      ),
    );
  }

  List<Widget> _body(CreatorLiveHome home) {
    final asked = home.sessions.where((s) => s.status == 'INVITED');
    final planned = [
      for (final s in home.sessions)
        if (s.status == 'ACCEPTED' || s.status == 'RUNNING') s,
    ]..sort((a, b) => a.startsAt.compareTo(b.startsAt));
    final past = [
      for (final s in home.sessions)
        if (!{'INVITED', 'ACCEPTED', 'RUNNING'}.contains(s.status)) s,
    ];
    return [
      if (!home.eligible && home.reason != null)
        Panel(
          color: toneColors(context, PillTone.pending).$1,
          children: [
            Text(home.reason!),
            VzButton(
              'Mes comptes',
              kind: ButtonKind.outline,
              onPressed: () => store.go('/comptes'),
            ),
          ],
        ),
      for (final s in asked)
        s.booking == null ? _invitation(s, home) : _booking(s),
      for (final s in planned) _planned(s, home),
      if (home.offers.isNotEmpty) const SectionTitle('Offres ouvertes'),
      for (final o in home.offers) _offer(o, home),
      if (asked.isEmpty && planned.isEmpty && home.offers.isEmpty)
        EmptyPanel(
          icon: LucideIcons.radio,
          title: 'Aucun live pour l’instant',
          text: home.eligible
              ? 'Tu reçois une notification dès qu’une boutique te cherche.'
              : 'Les offres s’affichent ici dès que ton compte est prêt.',
        ),
      if (home.eligible)
        RowPanel(
          children: [
            RowItem(
              title: 'Mon agenda et mon tarif',
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => LiveAgendaScreen(store: store),
                ),
              ),
            ),
          ],
        ),
      if (past.isNotEmpty)
        RowPanel(
          title: 'Déjà faits',
          children: [
            for (final s in past)
              RowItem(
                icon: LucideIcons.radio,
                tone: PillTone.neutral,
                title: s.offer.title,
                subtitle: [
                  if (s.startedAt case final at?) dayTime(at),
                  if (s.status != 'ENDED')
                    sessionStatusLabels[s.status] ?? s.status
                  else ...[
                    '${plural(s.peakViewers, 'spectateur')} au plus fort',
                    if (s.earned == 0) payoutLabels[s.payout] ?? s.payout,
                  ],
                  ?s.payoutReason,
                ].join(' · '),
                trailing: s.earned > 0
                    ? Text(
                        '+${formatFcfa(s.earned)}',
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          color: moneyColor(context),
                        ),
                      )
                    : null,
                onTap: s.startedAt == null ? null : () => _open(s.id),
              ),
          ],
        ),
      VzLink(
        'Règles et retraits : en savoir plus',
        center: true,
        onTap: () => _rules(home),
      ),
    ];
  }

  Widget _answers({required VoidCallback yes, required VoidCallback no}) => Row(
    spacing: 10,
    children: [
      Expanded(
        child: VzButton('Accepter', busy: busy, onPressed: yes),
      ),
      Expanded(
        child: VzButton(
          'Refuser',
          kind: ButtonKind.outline,
          onPressed: busy ? null : no,
        ),
      ),
    ],
  );

  /// A shop booked the live by the hour: a fixed hour and price.
  Widget _booking(CreatorSession s) {
    final b = s.booking!;
    return Panel(
      border: VzColors.amber,
      title: '${s.offer.shop ?? 'Une boutique'} te réserve',
      trailing: b.respondBy == null
          ? null
          : Pill('Avant ${_until(b.respondBy!)}', tone: PillTone.pending),
      children: [
        Hint(
          [
            capital(nearDayTime(b.startsAt)),
            plural(b.hours, 'heure'),
            if (s.offer.products.isNotEmpty)
              plural(s.offer.products.length, 'produit'),
          ].join(' · '),
        ),
        BigAmount(formatFcfa(b.earning), color: moneyColor(context)),
        const Hint('Payé si tu es en direct au moins 80 % du temps.'),
        _answers(
          yes: () => _do(
            () => store.api.answerBooking(s.id, true),
            'Live prévu ${nearDayTime(b.startsAt)}',
          ),
          no: () => _refuse(s),
        ),
      ],
    );
  }

  /// "4 h 45" today, else the day.
  static String _until(DateTime d) =>
      daysFromToday(d) == 0 ? hour(d) : nearDayTime(d);

  Widget _invitation(CreatorSession s, CreatorLiveHome home) => Panel(
    border: VzColors.amber,
    title: '${s.offer.shop ?? 'Une boutique'} t’invite',
    children: [
      Hint('${s.offer.title} · ${_period(s.offer)}'),
      if (s.offer.demo)
        Text(_pay(s.offer))
      else ...[
        BigAmount(
          'Jusqu’à ${formatFcfa(s.offer.maxEarning)}',
          color: moneyColor(context),
          size: 22,
        ),
        Hint('${formatFcfa(s.offer.ratePer100)} par 100 spectateurs'),
      ],
      _answers(
        yes: () => _accept(s.offer, invitation: s.id),
        no: () => _refuse(s),
      ),
    ],
  );

  static String _period(LiveOffer o) => o.endsAt == null
      ? 'à partir du ${day(o.startsAt)}'
      : 'du ${day(o.startsAt)} au ${day(o.endsAt!)}';

  Widget _planned(CreatorSession s, CreatorLiveHome home) {
    final running = s.status == 'RUNNING';
    return Panel(
      border: running ? VzColors.coral : null,
      title: s.offer.title,
      trailing: Pill(
        running ? 'En direct' : capital(nearDayTime(s.startsAt)),
        tone: running ? PillTone.refused : PillTone.violet,
      ),
      children: [
        if (s.offer.shop case final shop?)
          Hint(
            [
              'Pour $shop',
              if (s.booking case final b?) '${formatFcfa(b.earning)} pour toi',
            ].join(' · '),
          ),
        if (!running)
          PrepareLive(session: s.id, products: s.offer.products.length),
        VzButton(
          running ? 'Suivre mon live' : 'Préparer mon live',
          kind: running ? ButtonKind.coral : ButtonKind.outline,
          onPressed: () => _open(s.id),
        ),
        if (!running)
          VzLink(
            s.booking == null ? 'Changer l’heure ou me retirer' : 'Me retirer',
            center: true,
            onTap: () =>
                s.booking == null ? _more(s, home) : _withdraw(s, home),
          ),
      ],
    );
  }

  Widget _offer(LiveOffer o, CreatorLiveHome home) => Panel(
    title: o.title,
    trailing: o.placesLeft == null
        ? null
        : Hint(plural(o.placesLeft!, 'place')),
    children: [
      Hint([?o.shop, _period(o)].join(' · ')),
      Text(_pay(o)),
      if (home.eligible)
        VzButton(
          'Choisir mon heure',
          kind: ButtonKind.outline,
          busy: busy,
          onPressed: () => _accept(o),
        ),
    ],
  );
}

class _HourForm extends StatefulWidget {
  const _HourForm({required this.offer, this.now});
  final LiveOffer offer;
  final DateTime? now;

  @override
  State<_HourForm> createState() => _HourFormState();
}

class _HourFormState extends State<_HourForm> {
  late DateTime _at = widget.now ?? firstHour(widget.offer.startsAt);

  @override
  Widget build(BuildContext context) {
    final offer = widget.offer;
    final now = DateTime.now();
    final last = offer.endsAt ?? now.add(const Duration(days: 60));
    final problem = _at.isBefore(now)
        ? 'Choisis une heure à venir.'
        : _at.isBefore(offer.startsAt) || _at.isAfter(last)
        ? 'Choisis entre ${dayTime(offer.startsAt)} et ${dayTime(last)}.'
        : null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        MomentField(
          value: _at,
          first: offer.startsAt.isAfter(now) ? offer.startsAt : now,
          last: last,
          onChanged: (at) => setState(() => _at = at),
        ),
        if (offer.endsAt != null) Hint('Au plus tard : ${dayTime(last)}'),
        if (problem != null) ErrorNote(problem),
        VzButton(
          'Valider',
          onPressed: problem == null ? () => Navigator.pop(context, _at) : null,
        ),
      ],
    );
  }
}

const _readyKey = 'viewzo.live-ready.';

/// What to have done before going live; kept on this phone only.
class PrepareLive extends StatefulWidget {
  const PrepareLive({super.key, required this.session, required this.products});
  final String session;
  final int products;

  @override
  State<PrepareLive> createState() => _PrepareLiveState();
}

class _PrepareLiveState extends State<PrepareLive> {
  Set<String> _done = {};

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      final saved = prefs.getStringList('$_readyKey${widget.session}');
      if (saved != null && mounted) setState(() => _done = saved.toSet());
    }, onError: (_) {});
  }

  void _toggle(String key) {
    setState(
      () => _done = _done.contains(key)
          ? _done.difference({key})
          : {..._done, key},
    );
    SharedPreferences.getInstance().then(
      (prefs) =>
          prefs.setStringList('$_readyKey${widget.session}', _done.toList()),
      onError: (_) => false,
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      for (final (key, label) in [
        (
          'received',
          widget.products > 1
              ? 'J’ai reçu les ${widget.products} produits'
              : 'J’ai reçu les produits',
        ),
        ('prices', 'Je connais les prix et le stock'),
        ('told', 'J’ai annoncé le live sur mon compte'),
      ])
        Material(
          type: MaterialType.transparency,
          child: CheckboxListTile(
            value: _done.contains(key),
            onChanged: (_) => _toggle(key),
            title: Text(label, style: const TextStyle(fontSize: 15)),
            controlAffinity: ListTileControlAffinity.leading,
            contentPadding: EdgeInsets.zero,
            visualDensity: VisualDensity.compact,
            activeColor: VzColors.violet,
          ),
        ),
    ],
  );
}

/// A creator's own live: get ready, answer one buyer at a time, then the
/// result.
class CreatorLiveScreen extends StatefulWidget {
  const CreatorLiveScreen({
    super.key,
    required this.store,
    required this.sessionId,
  });
  final AppStore store;
  final String sessionId;

  @override
  State<CreatorLiveScreen> createState() => _CreatorLiveScreenState();
}

class _CreatorLiveScreenState extends State<CreatorLiveScreen> with LiveReader {
  CreatorLiveBoard? _board;

  @override
  void initState() {
    super.initState();
    reload();
  }

  @override
  Future<Duration?> read() async {
    final board = await widget.store.api.creatorLiveBoard(widget.sessionId);
    _board = board;
    return switch (board.session.status) {
      'RUNNING' => livePollEvery,
      // Only to open the button when the hour comes.
      'ACCEPTED' => const Duration(minutes: 1),
      _ => null,
    };
  }

  Future<void> _start() =>
      act(() => widget.store.api.startCreatorLive(widget.sessionId));

  Future<void> _stop() async {
    if (await confirm(
      context,
      title: 'Terminer ton live ?',
      text: 'Ton gain est calculé maintenant.',
      yes: 'Terminer',
      no: 'Continuer',
    )) {
      await act(() => widget.store.api.stopCreatorLive(widget.sessionId));
      widget.store.refreshTodo();
    }
  }

  @override
  Widget build(BuildContext context) {
    final board = _board;
    final running = board?.session.running ?? false;
    return Scaffold(
      appBar: AppBar(
        title: running
            ? OnAir(since: board!.session.startedAt)
            : Text(board?.title ?? 'Mon live'),
        actions: [
          if (running)
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: VzButton.small('Terminer', busy: busy, onPressed: _stop),
            ),
        ],
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: reload,
          child: ListView(
            padding: pagePadding,
            children: board == null
                ? [Waiting(error: error, onRetry: reload)]
                : [
                    if (error != null)
                      ErrorNote(
                        error,
                        margin: const EdgeInsets.only(bottom: 12),
                      ),
                    if (board.session.sourceMessage case final said?
                        when board.session.status != 'ENDED')
                      Note(
                        said,
                        tone: board.session.sourceState == 'error'
                            ? PillTone.refused
                            : PillTone.pending,
                        margin: const EdgeInsets.only(bottom: 12),
                      ),
                    if (running)
                      ..._direct(board)
                    else if (board.session.status == 'ACCEPTED')
                      ..._prepare(board)
                    else
                      ..._result(board),
                  ],
          ),
        ),
      ),
    );
  }

  List<Widget> _direct(CreatorLiveBoard board) => [
    if (!board.reading) ...[
      VzButton(
        'Reprendre la lecture',
        kind: ButtonKind.coral,
        busy: busy,
        onPressed: _start,
      ),
      const SizedBox(height: 12),
    ],
    DirectMode(
      leads: board.leads,
      products: board.products,
      stats: board.stats,
    ),
  ];

  List<Widget> _prepare(CreatorLiveBoard board) {
    final opens = board.startsAt.subtract(const Duration(minutes: 30));
    final early = DateTime.now().isBefore(opens);
    return [
      Hint(
        [
          if (board.shop != null) 'Pour ${board.shop}',
          capital(nearDayTime(board.session.scheduledAt ?? board.startsAt)),
        ].join(' · '),
      ),
      const SizedBox(height: 12),
      Panel(
        title: 'Avant le live',
        children: [
          PrepareLive(
            session: widget.sessionId,
            products: board.products.length,
          ),
        ],
      ),
      Panel(
        title: 'À l’heure dite',
        children: [
          const Text(
            '1. Lance ton live sur TikTok.\n'
            '2. Reviens ici et appuie sur « Commencer ».\n'
            '3. Viewzo lit les commentaires et te dit quoi répondre.',
          ),
          VzButton(
            'Commencer',
            kind: ButtonKind.coral,
            icon: LucideIcons.radio,
            busy: busy,
            onPressed: early ? null : _start,
          ),
          if (early)
            Hint('Le bouton s’ouvre ${nearDayTime(opens)}, 30 minutes avant.'),
        ],
      ),
      if (board.products.isNotEmpty) LiveStock(products: board.products),
    ];
  }

  List<Widget> _result(CreatorLiveBoard board) {
    final s = board.session;
    return [
      if (s.startedAt == null)
        EmptyPanel(
          icon: LucideIcons.radio,
          title: sessionStatusLabels[s.status] ?? s.status,
          text: 'Ce live n’a pas eu lieu.',
        )
      else ...[
        DarkPanel(
          children: [
            const Text(
              'Tu as gagné',
              style: TextStyle(color: Color(0xFFB9B7C8)),
            ),
            BigAmount(formatFcfa(s.earned), color: Colors.white),
            Text(
              s.payoutReason ?? payoutLabels[s.payout] ?? s.payout,
              style: const TextStyle(color: Color(0xFFB9B7C8), fontSize: 13),
            ),
          ],
        ),
        LiveNumbers(stats: board.stats),
        Panel(
          children: [
            ValueRow('Spectateurs au plus fort', count(s.peakViewers)),
            ValueRow('Commentaires', count(board.stats.comments)),
          ],
        ),
        if (board.leads.isNotEmpty)
          RowPanel(
            title: 'Acheteurs',
            children: [
              for (final l in board.leads)
                RowItem(
                  title: l.nickname,
                  subtitle: l.basket,
                  trailing: l.total == null
                      ? null
                      : Text(
                          formatFcfa(l.total!),
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                ),
            ],
          ),
      ],
    ];
  }
}
