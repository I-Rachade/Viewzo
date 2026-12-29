import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../creator_models.dart';
import '../creator_rules.dart';
import '../store.dart';
import '../task_models.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

IconData networkIcon(SocialNetwork network) => switch (network) {
  SocialNetwork.tiktok || SocialNetwork.youtube => LucideIcons.play,
  SocialNetwork.instagram || SocialNetwork.snapchat => LucideIcons.camera,
  SocialNetwork.whatsappStatus ||
  SocialNetwork.telegram => LucideIcons.messageCircle,
  _ => LucideIcons.atSign,
};

void openTask(BuildContext context, AppStore store, CampaignTask task) =>
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => TaskScreen(store: store, task: task),
      ),
    );

/// A task on the list: open, or closed with what opens it.
typedef _Line = ({
  SocialNetwork network,
  String title,
  ContentType type,
  int rate,
  DateTime endsAt,
  CampaignTask? open,
  Lock? lock,
});

/// The tasks a creator can take, the best paid first, then the closed ones.
class TasksTab extends StatefulWidget {
  const TasksTab({super.key, required this.store});
  final AppStore store;

  @override
  State<TasksTab> createState() => _TasksTabState();
}

class _TasksTabState extends State<TasksTab> {
  SocialNetwork? _network;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    if (store.has(ProfileType.creator)) store.work.ensure();
  }

  static List<_Line> _lines(Work work) {
    _Line of(CampaignTask t, Lock? lock) => (
      network: t.network,
      title: t.brief.title,
      type: t.contentType,
      rate: t.ratePer1000,
      endsAt: t.brief.endsAt,
      open: lock == null ? t : null,
      lock: lock,
    );
    final open = [
      for (final t in work.tasks)
        if (!t.locked) t,
    ]..sort(byGain(work.posts, work.accounts));
    return [
      for (final t in open) of(t, null),
      for (final t in work.tasks)
        if (t.locked) of(t, accountLock(t.network, work.accounts)),
      for (final t in work.closed)
        (
          network: t.network,
          title: t.title,
          type: t.contentType,
          rate: t.ratePer1000,
          endsAt: t.endsAt,
          open: null,
          lock: needLock(t, work.accounts),
        ),
    ];
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([store, store.work]),
    builder: (context, _) {
      if (!store.has(ProfileType.creator)) return BecomeCreator(store: store);
      final work = store.work.value;
      return TabPage(
        onRefresh: store.work.load,
        head: const TabHead('Tâches'),
        children: work == null
            ? [Waiting(error: store.work.error, onRetry: store.work.load)]
            : _body(work),
      );
    },
  );

  List<Widget> _body(Work work) {
    final lines = _lines(work);
    final networks = {for (final l in lines) l.network}.toList();
    final network = networks.contains(_network) ? _network : null;
    final shown = [
      for (final l in lines)
        if (network == null || l.network == network) l,
    ];
    final open = [
      for (final l in shown)
        if (l.open != null) l,
    ];
    final closed = [
      for (final l in shown)
        if (l.open == null) l,
    ];
    final noAccount = work.accounts.isEmpty;
    return [
      if (noAccount)
        EmptyPanel(
          icon: LucideIcons.atSign,
          title: 'Ajoute d’abord un compte',
          text:
              'Les marques choisissent des créateurs par réseau. Un seul '
              'compte suffit pour commencer.',
          action: VzButton(
            'Ajouter mon compte',
            onPressed: () => store.go('/comptes?ajouter=1'),
          ),
        )
      else if (lines.isEmpty)
        const EmptyPanel(
          icon: LucideIcons.megaphone,
          title: 'Aucune tâche aujourd’hui',
          text:
              'Tu reçois une notification dès qu’une marque cherche des '
              'créateurs comme toi.',
        ),
      if (networks.length > 1 && !noAccount)
        FilterBar<SocialNetwork?>(
          value: network,
          onChanged: (n) => setState(() => _network = n),
          options: [
            (null, 'Toutes', lines.length),
            for (final n in networks)
              (n, n.label, lines.where((l) => l.network == n).length),
          ],
        ),
      if (open.isNotEmpty)
        RowPanel(children: [for (final l in open) _row(l, work)]),
      if (closed.isNotEmpty) ...[
        SectionTitle(noAccount ? 'Déjà ouvertes aux créateurs' : 'À débloquer'),
        RowPanel(children: [for (final l in closed) _row(l, work)]),
      ],
      if (!noAccount)
        VzLink(
          'Changer mes compétences',
          center: true,
          onTap: () => store.go('/competences'),
        ),
    ];
  }

  Widget _row(_Line l, Work work) {
    final usual = usualViews(l.network, work.posts, work.accounts);
    final lock = l.lock;
    return RowItem(
      icon: networkIcon(l.network),
      tone: lock == null ? PillTone.violet : PillTone.neutral,
      title: l.title,
      subtitle: lock == null
          ? '${l.network.label} · ${l.type.label}'
          : '${l.network.label} · ${_lower(lock.reason)}',
      trailing: _Worth(
        amount: lock == null && usual != null
            ? '≈ ${formatFcfa(gain(usual.views, l.rate))}'
            : formatFcfa(l.rate),
        hint: lock == null && usual != null
            ? 'jusqu’au ${day(l.endsAt)}'
            : 'pour 1 000 vues',
        muted: lock != null,
      ),
      onTap: () => switch ((l.open, lock)) {
        (final task?, _) => openTask(context, store, task),
        (_, final lock?) => _unlock(l, lock),
        _ => null,
      },
    );
  }

  /// What opens a closed task, and the way there.
  Future<void> _unlock(_Line l, Lock lock) => openSheet<void>(
    context,
    title: l.title,
    child: Builder(
      builder: (context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          Hint(
            '${l.network.label} · ${l.type.label} · '
            '${formatFcfa(l.rate)} pour 1 000 vues · '
            'jusqu’au ${day(l.endsAt)}',
          ),
          Note(
            stop(lock.reason),
            title: 'Pour ouvrir cette tâche',
            icon: LucideIcons.lock,
          ),
          VzButton(
            lock.action,
            onPressed: () {
              Navigator.pop(context);
              store.go(switch (lock.go) {
                LockAction.addAccount => '/comptes?ajouter=${l.network.code}',
                LockAction.seeAccount => '/comptes',
                LockAction.skills => '/competences',
                LockAction.identity => '/identite',
              });
            },
          ),
        ],
      ),
    ),
  );
}

String _lower(String s) => '${s[0].toLowerCase()}${s.substring(1)}';

/// An amount, and what it is for, at the end of a row.
class _Worth extends StatelessWidget {
  const _Worth({required this.amount, required this.hint, this.muted = false});
  final String amount;
  final String hint;
  final bool muted;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Text(
          amount,
          textAlign: TextAlign.end,
          style: TextStyle(
            fontWeight: FontWeight.w700,
            fontSize: 14,
            color: muted ? colors.mutedForeground : moneyColor(context),
          ),
        ),
        Text(
          hint,
          textAlign: TextAlign.end,
          style: TextStyle(fontSize: 12, color: colors.mutedForeground),
        ),
      ],
    );
  }
}

/// One task: what it brings, what the brand expects, and "Accepter".
class TaskScreen extends StatefulWidget {
  const TaskScreen({super.key, required this.store, required this.task});
  final AppStore store;
  final CampaignTask task;

  @override
  State<TaskScreen> createState() => _TaskScreenState();
}

class _TaskScreenState extends State<TaskScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _accept() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final store = widget.store;
    try {
      await store.api.acceptTask(widget.task.id);
      store.work.load();
      store.refreshTodo();
      if (!mounted) return;
      showVzToast(context, 'Tâche acceptée. Elle est ici, à publier.');
      store.go('/publications');
    } catch (e) {
      store.work.load();
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final task = widget.task;
    final brief = task.brief;
    final work = widget.store.work.value;
    final usual = work == null
        ? null
        : usualViews(task.network, work.posts, work.accounts);
    final views = usual?.views ?? 10000;
    final statut = task.network == SocialNetwork.whatsappStatus;
    return Scaffold(
      appBar: AppBar(title: Text(brief.title)),
      body: SafeArea(
        child: ListView(
          padding: pagePadding,
          children: [
            DarkPanel(
              children: [
                Row(
                  spacing: 8,
                  children: [
                    Expanded(child: Text('Si tu fais ${count(views)} vues')),
                    Pill(task.network.label),
                  ],
                ),
                BigAmount(formatFcfa(gain(views, task.ratePer1000))),
                Text(
                  '${formatFcfa(task.ratePer1000)} pour 1 000 vues, dès '
                  '$minPaidViews vues',
                  style: const TextStyle(fontSize: 13),
                ),
              ],
            ),
            BriefPanel(brief: brief, statut: statut, type: task.contentType),
            CopyPanel(brief: brief, statut: statut),
            DownloadPanel(brief: brief),
            if (_error != null)
              ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Hint(
                statut
                    ? 'Publie avant le ${day(brief.endsAt)} et garde ton '
                          'statut 24 heures.'
                    : 'Publie avant le ${day(brief.endsAt)} et garde la '
                          'publication 30 jours.',
                center: true,
              ),
            ),
            VzButton(
              'Accepter la tâche',
              kind: ButtonKind.coral,
              busy: _busy,
              onPressed: _accept,
            ),
          ],
        ),
      ),
    );
  }
}

/// What the brand expects, in the order one needs it.
class BriefPanel extends StatelessWidget {
  const BriefPanel({
    super.key,
    required this.brief,
    required this.statut,
    required this.type,
  });
  final TaskBrief brief;
  final bool statut;
  final ContentType type;

  @override
  Widget build(BuildContext context) => Panel(
    title: statut
        ? 'Ton statut'
        : type == ContentType.providedAssets
        ? 'Ta publication'
        : 'Ta vidéo',
    children: [BriefLines(brief: brief, type: type)],
  );
}

class BriefLines extends StatelessWidget {
  const BriefLines({super.key, required this.brief, required this.type});
  final TaskBrief brief;
  final ContentType type;

  @override
  Widget build(BuildContext context) {
    final length = switch ((brief.minDurationSec, brief.maxDurationSec)) {
      (final min?, final max?) => '$min à $max secondes',
      (null, final max?) => '$max secondes au plus',
      (final min?, null) => '$min secondes au moins',
      _ => null,
    };
    final (_, green) = toneColors(context, PillTone.paid);
    final (_, red) = toneColors(context, PillTone.refused);
    Widget line(String name, Widget child, {Color? color}) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 5,
      children: [
        Text(
          name,
          style: TextStyle(
            fontWeight: FontWeight.w700,
            fontSize: 14,
            color: color,
          ),
        ),
        child,
      ],
    );
    Widget pills(List<String> words, PillTone tone) => Wrap(
      spacing: 6,
      runSpacing: 6,
      children: [for (final w in words) Pill(w, tone: tone)],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 12,
      children: [
        line('À faire', Text(type.label)),
        for (final (name, text) in [
          ('Le message', brief.keyMessage),
          ('Le produit', brief.productDetails),
          ('À la fin, dis', brief.callToAction),
        ])
          if (text != null) line(name, Text(text)),
        if (brief.mandatoryElements.isNotEmpty)
          line(
            'À montrer',
            pills(brief.mandatoryElements, PillTone.paid),
            color: green,
          ),
        if (brief.forbiddenElements.isNotEmpty)
          line(
            'À éviter',
            pills(brief.forbiddenElements, PillTone.refused),
            color: red,
          ),
        for (final (name, text) in [
          ('Ton visage', brief.faceRequired ? 'On doit te voir' : null),
          ('Durée', length),
          ('Ton', brief.tone),
          ('Son', brief.sound),
          ('Langue', brief.language),
        ])
          if (text != null) line(name, Text(text)),
        if (brief.examples.isNotEmpty)
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final (i, url) in brief.examples.indexed)
                VzButton.small(
                  'Exemple ${i + 1}',
                  icon: LucideIcons.externalLink,
                  onPressed: () => openLink(url),
                ),
            ],
          ),
      ],
    );
  }
}

/// The hashtag and the caption, each copied with one tap.
class CopyPanel extends StatelessWidget {
  const CopyPanel({super.key, required this.brief, required this.statut});
  final TaskBrief brief;
  final bool statut;

  @override
  Widget build(BuildContext context) {
    final rows = [
      if (!statut) CopyRow(text: brief.hashtag, hint: 'Hashtag obligatoire'),
      if (brief.caption case final caption?)
        CopyRow(
          text: caption,
          title: 'Légende prête',
          hint: statut ? 'À écrire sur ton statut' : 'À coller sous la vidéo',
        ),
    ];
    return rows.isEmpty
        ? const SizedBox.shrink()
        : Panel(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            children: [RowList(indent: 0, children: rows)],
          );
  }
}

/// What the brand gave to post: files, then links to a shared folder.
class DownloadPanel extends StatelessWidget {
  const DownloadPanel({super.key, required this.brief});
  final TaskBrief brief;

  @override
  Widget build(BuildContext context) {
    final files = filesOf(brief);
    if (files.isEmpty) return const SizedBox.shrink();
    return RowPanel(
      children: [
        for (final f in files)
          RowItem(
            icon: f.icon,
            title: f.label,
            subtitle: f.name,
            onTap: () => openLink(f.url),
          ),
      ],
    );
  }
}

/// The files of a brief as people call them.
List<({String label, String name, String url, IconData icon})> filesOf(
  TaskBrief brief,
) {
  const names = {
    'IMAGE': 'Le visuel',
    'VIDEO': 'La vidéo',
    'AUDIO': 'Le son',
    'PDF': 'Le document',
  };
  return [
    for (final f in brief.files)
      (
        label: f.purpose == 'BRIEF'
            ? f.kind == 'AUDIO'
                  ? 'Consignes à écouter'
                  : 'Consignes en vidéo'
            : 'Télécharger ${_lower(names[f.kind] ?? 'Le fichier')}',
        name: f.name,
        url: f.url,
        icon: f.purpose == 'BRIEF' ? LucideIcons.mic : LucideIcons.download,
      ),
    for (final (i, url) in brief.assetUrls.indexed)
      (
        label: brief.assetUrls.length > 1
            ? 'Dossier de la marque ${i + 1}'
            : 'Dossier de la marque',
        name: Uri.tryParse(url)?.host ?? url,
        url: url,
        icon: LucideIcons.folderOpen,
      ),
  ];
}

class BecomeCreator extends StatefulWidget {
  const BecomeCreator({super.key, required this.store});
  final AppStore store;

  @override
  State<BecomeCreator> createState() => _BecomeCreatorState();
}

class _BecomeCreatorState extends State<BecomeCreator> {
  bool _busy = false;
  String? _error;

  Future<void> _activate() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final store = widget.store;
      store.setUser(await store.api.activateProfile(ProfileType.creator));
      store.openHome();
      store.refreshTodo();
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          spacing: 18,
          children: [
            VzMark(size: 72, outline: VzMark.outlineFor(context)),
            Text(
              'Active ton profil créateur pour recevoir des campagnes payées '
              'à la vue.',
              textAlign: TextAlign.center,
              style: ShadTheme.of(context).textTheme.p,
            ),
            if (_error != null) ErrorNote(_error),
            VzButton('Devenir créateur', onPressed: _activate, busy: _busy),
          ],
        ),
      ),
    ),
  );
}
