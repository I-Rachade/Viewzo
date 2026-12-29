import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../live_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';
import 'live_parts.dart';

/// Every live of the seller. New offers to creators are made on the site.
class LiveListScreen extends StatefulWidget {
  const LiveListScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<LiveListScreen> createState() => _LiveListScreenState();
}

class _LiveListScreenState extends State<LiveListScreen> {
  late final _lives = Loaded(widget.store.api.liveSales)..load();

  @override
  void dispose() {
    _lives.dispose();
    super.dispose();
  }

  Future<void> _open(LiveSale live) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => LiveBoardScreen(store: widget.store, liveId: live.id),
      ),
    );
    _lives.load();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Ventes en live')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: _lives,
        builder: (context, _) {
          final lives = _lives.value;
          return RefreshIndicator(
            onRefresh: _lives.load,
            child: ListView(
              padding: pagePadding,
              children: [
                if (lives == null)
                  Waiting(error: _lives.error, onRetry: _lives.load)
                else if (lives.isEmpty)
                  const EmptyPanel(
                    icon: LucideIcons.radio,
                    title: 'Aucun live pour l’instant',
                    text: 'Tes lives et leurs acheteurs s’affichent ici.',
                  )
                else
                  for (final l in lives) _row(l),
                VzLink(
                  'Proposer un live aux créateurs, sur viewzo.app',
                  center: true,
                  onTap: () => openSite('/live'),
                ),
              ],
            ),
          );
        },
      ),
    ),
  );

  Widget _row(LiveSale l) {
    final running = l.sessions.any((s) => s.status == 'RUNNING');
    return RowPanel(
      children: [
        RowItem(
          icon: LucideIcons.radio,
          tone: running ? PillTone.refused : PillTone.violet,
          title: l.title,
          subtitle: [
            l.self || l.booked
                ? capital(nearDayTime(l.startsAt))
                : 'du ${day(l.startsAt)} au '
                      '${l.endsAt == null ? '?' : day(l.endsAt!)}',
            if (l.leads > 0) plural(l.leads, 'acheteur'),
          ].join(' · '),
          trailing: running
              ? const Pill('En direct', tone: PillTone.refused)
              : Pill(
                  liveStatusLabels[l.status] ?? l.status,
                  tone: liveTone(l.status),
                ),
          onTap: () => _open(l),
        ),
      ],
    );
  }
}

/// One live of the seller: the direct mode while it runs, then its buyers.
class LiveBoardScreen extends StatefulWidget {
  const LiveBoardScreen({super.key, required this.store, required this.liveId});
  final AppStore store;
  final String liveId;

  @override
  State<LiveBoardScreen> createState() => _LiveBoardScreenState();
}

class _LiveBoardScreenState extends State<LiveBoardScreen> with LiveReader {
  LiveBoard? _board;
  // One buyer at a time, or the whole list.
  bool _direct = true;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    reload();
  }

  @override
  Future<Duration?> read() async {
    final board = await store.api.liveBoard(widget.liveId);
    _board = board;
    return board.sessions.any((s) => s.running) ? livePollEvery : null;
  }

  Future<void> _start() async {
    if (await act(() => store.api.startLive(widget.liveId)) && mounted) {
      setState(() => _direct = true);
    }
  }

  Future<void> _stop() async {
    if (await confirm(
      context,
      title: 'Terminer le live ?',
      text:
          'Viewzo arrête de lire les commentaires. Tes acheteurs restent ici.',
      yes: 'Terminer',
      no: 'Continuer',
    )) {
      await act(() => store.api.stopLive(widget.liveId));
      store.refreshTodo();
    }
  }

  @override
  Widget build(BuildContext context) {
    final board = _board;
    final running = board?.sessions.where((s) => s.running).firstOrNull;
    final own = board != null && board.live.self;
    return Scaffold(
      appBar: AppBar(
        title: running == null
            ? Text(board?.live.title ?? 'Live')
            : OnAir(since: running.startedAt),
        actions: [
          if (running != null && own)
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
                    ..._notes(board),
                    if (running != null && _direct) ...[
                      DirectMode(
                        leads: board.leads,
                        products: board.products,
                        stats: board.stats,
                      ),
                      VzLink(
                        'Voir tous les acheteurs',
                        center: true,
                        onTap: () => setState(() => _direct = false),
                      ),
                    ] else
                      ..._all(board, running),
                  ],
          ),
        ),
      ),
    );
  }

  /// What stops the live, or has to be known now.
  List<Widget> _notes(LiveBoard board) {
    final live = board.live;
    final own = live.self ? board.sessions.firstOrNull : null;
    const gap = EdgeInsets.only(bottom: 12);
    return [
      if (error != null) ErrorNote(error, margin: gap),
      if (live.statusReason case final reason?)
        Note(reason, tone: PillTone.refused, margin: gap),
      if (own?.sourceMessage case final said? when own!.status != 'ENDED')
        Note(
          said,
          tone: own.sourceState == 'error'
              ? PillTone.refused
              : PillTone.pending,
          margin: gap,
        ),
      // Running, but nothing reads it any more.
      if (own != null && own.running && own.reading != true)
        Padding(
          padding: gap,
          child: VzButton(
            'Reprendre la lecture',
            kind: ButtonKind.coral,
            busy: busy,
            onPressed: _start,
          ),
        ),
      if (own?.status == 'ACCEPTED')
        Panel(
          title: 'À l’heure dite',
          children: [
            Hint(capital(nearDayTime(live.startsAt))),
            const Text(
              'Lance ton live sur TikTok, puis appuie sur « Commencer ». '
              'Viewzo lit les commentaires et te dit quoi répondre.',
            ),
            if (live.serviceFee case final fee? when fee > 0)
              Hint(
                'La lecture coûte ${formatFcfa(fee)}, pris sur ton solde '
                'quand tu commences.',
              ),
            VzButton(
              'Commencer',
              kind: ButtonKind.coral,
              icon: LucideIcons.radio,
              busy: busy,
              onPressed: _start,
            ),
          ],
        ),
      if (live.status == 'PENDING_PAYMENT')
        Panel(
          title: 'Bloque ${formatFcfa(live.budget)} pour lancer ce live',
          children: [
            const Text(
              'L’équipe vérifie, puis les créateurs acceptent. Ce qui n’est '
              'pas dépensé revient sur ton solde.',
            ),
            VzButton(
              'Payer avec mon solde',
              busy: busy,
              onPressed: () async {
                if (await act(() => store.api.payLive(live.id))) {
                  store
                    ..money.load()
                    ..refreshTodo();
                }
              },
            ),
            VzButton(
              'Recharger',
              kind: ButtonKind.outline,
              onPressed: () => store.go('/portefeuille'),
            ),
          ],
        ),
      if (live.status == 'PENDING_REVIEW')
        const Note(
          'L’équipe vérifie ton live avant de l’ouvrir aux créateurs.',
          tone: PillTone.pending,
          margin: gap,
        ),
    ];
  }

  List<Widget> _all(LiveBoard board, LiveSession? running) {
    final live = board.live;
    final handles = {for (final s in board.sessions) s.id: s.tiktokUsername};
    return [
      if (running != null) ...[
        VzButton(
          'Passer en mode direct',
          onPressed: () => setState(() => _direct = true),
        ),
        const SizedBox(height: 14),
      ],
      LiveNumbers(stats: board.stats),
      if (!live.self)
        RowPanel(
          title: 'Créateurs',
          children: board.sessions.isEmpty
              ? const [
                  Padding(
                    padding: EdgeInsets.symmetric(vertical: 8),
                    child: Hint('Ceux qui acceptent s’affichent ici.'),
                  ),
                ]
              : [for (final s in board.sessions) _creator(s)],
        ),
      if (board.leads.isEmpty)
        const EmptyPanel(
          icon: LucideIcons.users,
          title: 'Aucun acheteur pour l’instant',
          text:
              'Pendant le live, chaque personne qui veut acheter arrive ici '
              'avec un code. Elle t’écrit sur WhatsApp, tu livres et tu '
              'encaisses.',
        )
      else
        RowPanel(
          title: 'Acheteurs',
          children: [
            for (final l in board.leads)
              RowItem(
                title: l.nickname,
                subtitle: [
                  l.basket,
                  [
                    l.code,
                    if (l.total != null) formatFcfa(l.total!),
                    if (!live.self && board.sessions.length > 1)
                      'live de @${handles[l.sessionId]}',
                  ].join(' · '),
                ].join('\n'),
                trailing: Pill(
                  leadStatusLabels[l.status] ?? l.status,
                  tone: switch (l.status) {
                    'PAID' || 'DELIVERED' => PillTone.paid,
                    'CANCELLED' => PillTone.refused,
                    'CONTACTED' => PillTone.violet,
                    _ => PillTone.pending,
                  },
                ),
                onTap: () => _lead(l),
              ),
          ],
        ),
      if (board.products.isNotEmpty) LiveStock(products: board.products),
    ];
  }

  Widget _creator(LiveSession s) => RowItem(
    icon: LucideIcons.userRound,
    title: [?s.creatorName, '@${s.tiktokUsername}'].join(' · '),
    subtitle: switch (s.status) {
      'ENDED' => '${plural(s.peakViewers, 'spectateur')} au plus fort',
      'RUNNING' => plural(s.viewers ?? 0, 'spectateur'),
      _ when s.scheduledAt != null => capital(nearDayTime(s.scheduledAt!)),
      _ => null,
    },
    trailing: s.status == 'ENDED' && s.cost > 0
        ? Text(
            formatFcfa(s.cost),
            style: const TextStyle(fontWeight: FontWeight.w700),
          )
        : Pill(
            s.status == 'ENDED'
                ? payoutLabels[s.payout] ?? s.payout
                : sessionStatusLabels[s.status] ?? s.status,
            tone: sessionTone(s.status),
          ),
  );

  /// A buyer: their cart, what to answer, and where the sale stands.
  Future<void> _lead(LiveLead l) => openSheet<void>(
    context,
    title: l.nickname,
    child: Builder(
      builder: (context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          CopyRow(text: l.code, hint: 'Son code, à chercher sur WhatsApp'),
          for (final i in l.items)
            ValueRow(
              '${i.quantity} × ${i.label}',
              i.unitPrice == null
                  ? 'prix à dire'
                  : formatFcfa(i.unitPrice! * i.quantity),
            ),
          if (l.reply case final reply?)
            VzButton(
              'Copier la réponse',
              kind: ButtonKind.coral,
              icon: LucideIcons.copy,
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: reply));
                if (context.mounted) showVzToast(context, 'Réponse copiée');
              },
            ),
          VzButton(
            'Voir son profil TikTok',
            kind: ButtonKind.outline,
            onPressed: () =>
                openLink('https://www.tiktok.com/@${l.tiktokUser}'),
          ),
          Field(
            'Où en est la vente ?',
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final MapEntry(:key, :value) in leadStatusLabels.entries)
                  Choice(
                    value,
                    selected: key == l.status,
                    onTap: () {
                      Navigator.pop(context);
                      if (key == l.status) return;
                      act(
                        () => store.api.setLeadStatus(widget.liveId, l.id, key),
                      );
                    },
                  ),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}
