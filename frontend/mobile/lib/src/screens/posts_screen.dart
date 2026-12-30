import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../creator_rules.dart';
import '../store.dart';
import '../task_models.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/verified_seal.dart';
import '../ui/widgets.dart';
import 'tasks_screen.dart';

/// Picks a screenshot from the phone; replaced in tests.
Future<XFile?> Function() pickScreenshot = () => ImagePicker().pickImage(
  source: ImageSource.gallery,
  maxWidth: 2000,
  imageQuality: 85,
);

const _tabs = [
  (PostGroup.todo, 'À faire'),
  (PostGroup.review, 'En cours'),
  (PostGroup.valid, 'Validées'),
  (PostGroup.done, 'Terminées'),
];

/// "Mes publications": what needs an action first, the rest put away.
class PostsTab extends StatefulWidget {
  const PostsTab({super.key, required this.store});
  final AppStore store;

  @override
  State<PostsTab> createState() => _PostsTabState();
}

class _PostsTabState extends State<PostsTab> {
  PostGroup? _chosen;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.work.ensure();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store.work,
    builder: (context, _) {
      final work = store.work.value;
      return TabPage(
        onRefresh: store.work.load,
        head: const TabHead('Mes publications'),
        children: work == null
            ? [Waiting(error: store.work.error, onRetry: store.work.load)]
            : _body(work.posts),
      );
    },
  );

  List<Widget> _body(List<Assignment> posts) {
    if (posts.isEmpty) {
      return [
        EmptyPanel(
          icon: LucideIcons.list,
          title: 'Aucune publication pour l’instant',
          text:
              'Choisis une tâche et accepte-la : elle arrive ici, avec ce '
              'qu’il faut publier.',
          action: VzButton(
            'Voir les tâches',
            onPressed: () => store.go('/taches'),
          ),
        ),
      ];
    }
    final groups = {for (final (key, _) in _tabs) key: <Assignment>[]};
    for (final p in posts) {
      groups[groupOf(p)]!.add(p);
    }
    // To correct, then screenshots to send, then posts to make.
    int rank(Assignment p) => p.reviewStatus == ReviewStatus.needsFix
        ? 0
        : p.submitted
        ? 1
        : 2;
    groups[PostGroup.todo]!.sort((a, b) => rank(a) - rank(b));
    final options = [
      for (final (key, label) in _tabs)
        if (key != PostGroup.done || groups[key]!.isNotEmpty)
          (key, label, groups[key]!.length),
    ];
    final tab =
        options.where((o) => o.$1 == _chosen).firstOrNull?.$1 ??
        options.where((o) => o.$3 > 0).firstOrNull?.$1 ??
        PostGroup.todo;
    final list = groups[tab]!;
    return [
      FilterBar(
        options: [for (final o in options) (o.$1, o.$2, o.$3)],
        value: tab,
        onChanged: (t) => setState(() => _chosen = t),
      ),
      if (list.isEmpty)
        EmptyPanel(
          icon: LucideIcons.check,
          title: tab == PostGroup.todo
              ? 'Tout est à jour'
              : 'Rien ici pour l’instant',
          text: 'Une autre tâche te tente ?',
          action: VzButton(
            'Voir les tâches',
            kind: ButtonKind.outline,
            onPressed: () => store.go('/taches'),
          ),
        ),
      if (tab == PostGroup.todo)
        for (final p in list)
          _TodoCard(key: ValueKey(p.id), store: store, post: p)
      else if (list.isNotEmpty)
        RowPanel(
          children: [
            for (final p in list)
              RowItem(
                icon: networkIcon(p.task.network),
                title: p.task.brief.title,
                subtitle: _line(p, tab),
                trailing: tab == PostGroup.review
                    ? const Pill('En vérification', tone: PillTone.pending)
                    : _Earned(p),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => PostScreen(store: store, id: p.id),
                  ),
                ),
              ),
          ],
        ),
    ];
  }

  static String _line(Assignment p, PostGroup tab) {
    if (tab == PostGroup.review) {
      final next = captureSteps(p)
          .where((s) => s.state == PostStep.next)
          .firstOrNull;
      return [
        p.task.network.label,
        if (p.declaredViews != null) '${count(p.declaredViews!)} vues envoyées',
        if (next != null) 'prochaine capture ${next.hint}',
      ].join(' · ');
    }
    return [
      p.task.network.label,
      if (p.validViews > 0) '${count(p.validViews)} vues',
      if (p.dispute?.open ?? false) 'litige en cours',
      if (p.reviewStatus == ReviewStatus.validated && p.onlineCheckPending)
        'contrôle à 30 jours',
    ].join(' · ');
  }
}

class _Earned extends StatelessWidget {
  const _Earned(this.post);
  final Assignment post;

  @override
  Widget build(BuildContext context) {
    if (!post.submitted) {
      return const Pill('Date dépassée', tone: PillTone.neutral);
    }
    if (post.reviewStatus == ReviewStatus.rejected) {
      return const Pill('Refusée', tone: PillTone.refused);
    }
    return Text(
      '+${formatFcfa(post.earned)}',
      textAlign: TextAlign.end,
      style: TextStyle(
        fontWeight: FontWeight.w700,
        fontSize: 14,
        color: moneyColor(context),
      ),
    );
  }
}

/// The dated screenshots, as a row of bars.
class CaptureBars extends StatelessWidget {
  const CaptureBars({super.key, required this.post});
  final Assignment post;

  @override
  Widget build(BuildContext context) {
    final steps = captureSteps(post);
    if (steps.isEmpty) return const SizedBox.shrink();
    final colors = ShadTheme.of(context).colorScheme;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        for (final s in steps)
          Expanded(
            child: MergeSemantics(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 4,
                children: [
                  Container(
                    height: 6,
                    decoration: BoxDecoration(
                      color: switch (s.state) {
                        PostStep.done => VzColors.paid,
                        PostStep.now => VzColors.amber,
                        PostStep.missed => VzColors.coral,
                        PostStep.next => colors.border,
                      },
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ),
                  Text(
                    s.name,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 13,
                      height: 1.2,
                    ),
                  ),
                  Text(
                    s.hint,
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.2,
                      color: colors.mutedForeground,
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

/// Picks a screenshot, asks the views it shows and sends it.
Future<void> sendCapture(
  BuildContext context,
  AppStore store,
  Assignment post,
) async {
  final file = await pickScreenshot();
  if (file == null || !context.mounted) return;
  final bytes = await file.readAsBytes();
  DateTime? capturedAt;
  try {
    capturedAt = await file.lastModified();
  } catch (_) {
    // Some pickers don't know it; the team then sees "date inconnue".
  }
  if (!context.mounted) return;
  final sent = await openSheet<bool>(
    context,
    title: 'Envoyer la capture',
    child: _CaptureForm(
      store: store,
      post: post,
      bytes: bytes,
      filename: file.name.isEmpty ? 'capture.jpg' : file.name,
      capturedAt: capturedAt,
    ),
  );
  if (sent != true) return;
  store.work.load();
  store.refreshTodo();
  if (context.mounted) {
    showVzToast(context, 'Capture envoyée, l’équipe la vérifie');
  }
}

/// "J'ai publié": asks the address of the post and sends it.
Future<void> sendLink(
  BuildContext context,
  AppStore store,
  Assignment post,
) async {
  final sent = await openSheet<bool>(
    context,
    title: 'Envoyer le lien',
    child: _LinkForm(store: store, post: post),
  );
  if (sent != true) return;
  store.work.load();
  store.refreshTodo();
  if (context.mounted) {
    showVzToast(context, 'Lien envoyé, l’équipe vérifie tes vues');
  }
}

/// A post that waits for its creator: the reason, where it stands, one action.
class _TodoCard extends StatelessWidget {
  const _TodoCard({super.key, required this.store, required this.post});
  final AppStore store;
  final Assignment post;

  @override
  Widget build(BuildContext context) {
    final task = post.task;
    final brief = task.brief;
    final statut = post.statut;
    final toPost = !post.submitted;
    final fix = post.reviewStatus == ReviewStatus.needsFix;
    final due = captureSteps(post)
        .where((s) => s.state == PostStep.now)
        .firstOrNull;
    return Panel(
      title: brief.title,
      border: fix ? VzColors.coral : null,
      trailing: Pill(
        fix
            ? 'À corriger'
            : toPost
            ? 'À publier'
            : 'Capture à envoyer',
        tone: fix
            ? PillTone.refused
            : toPost
            ? PillTone.violet
            : PillTone.pending,
      ),
      children: [
        Hint(
          [
            task.network.label,
            '${formatFcfa(task.ratePer1000)} pour 1 000 vues',
            if (toPost) 'jusqu’au ${day(brief.endsAt)}',
          ].join(' · '),
        ),
        if (fix && post.reviewReason != null)
          Note(post.reviewReason!, tone: PillTone.refused),
        if (toPost) ...[
          for (final f in filesOf(brief))
            VzButton(
              f.label,
              icon: f.icon,
              kind: ButtonKind.outline,
              onPressed: () => openLink(f.url),
            ),
          if (!statut)
            CopyRow(text: brief.hashtag, hint: 'Hashtag obligatoire'),
          _Brief(post: post),
          VzButton(
            statut ? 'J’ai publié mon statut' : 'J’ai publié',
            onPressed: () => statut
                ? sendCapture(context, store, post)
                : sendLink(context, store, post),
          ),
          if (statut)
            const Hint(
              'Tu envoies une capture de ton statut, avec le nombre de vues.',
              center: true,
            ),
        ] else ...[
          CaptureBars(post: post),
          VzButton(
            due != null
                ? 'Envoyer la capture « ${due.name} »'
                : fix
                ? 'Refaire la capture'
                : 'Envoyer une capture',
            icon: LucideIcons.upload,
            onPressed: () => sendCapture(context, store, post),
          ),
          if (fix && !statut)
            VzLink(
              'Changer le lien de la publication',
              onTap: () => sendLink(context, store, post),
            ),
          _Brief(post: post),
        ],
      ],
    );
  }
}

/// The brief, folded once the task is accepted.
class _Brief extends StatelessWidget {
  const _Brief({required this.post});
  final Assignment post;

  @override
  Widget build(BuildContext context) => Fold(
    title: 'Revoir ce que la marque attend',
    child: BriefLines(brief: post.task.brief, type: post.task.contentType),
  );
}

/// Everything about a post already sent.
class PostScreen extends StatelessWidget {
  const PostScreen({super.key, required this.store, required this.id});
  final AppStore store;
  final String id;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store.work,
    builder: (context, _) {
      final post = store.work.value?.posts.where((p) => p.id == id).firstOrNull;
      return Scaffold(
        appBar: AppBar(title: Text(post?.task.brief.title ?? 'Publication')),
        body: SafeArea(
          child: RefreshIndicator(
            onRefresh: store.work.load,
            child: ListView(
              padding: pagePadding,
              children: post == null
                  ? [Waiting(error: store.work.error)]
                  : _body(context, post),
            ),
          ),
        ),
      );
    },
  );

  List<Widget> _body(BuildContext context, Assignment post) {
    final refused = post.reviewStatus == ReviewStatus.rejected;
    final valid = post.reviewStatus == ReviewStatus.validated;
    final decided = refused || valid;
    // A screenshot can come while a step is still to come.
    final waiting = captureSteps(post)
        .any((s) => s.state == PostStep.next || s.state == PostStep.now);
    return [
      if (valid)
        DarkPanel(
          children: [
            const Row(
              children: [
                Expanded(child: Text('Gagné')),
                VerifiedSeal(size: 44),
              ],
            ),
            BigAmount(formatFcfa(post.earned)),
            Text(
              '${count(post.validViews)} vues validées',
              style: const TextStyle(fontSize: 13),
            ),
          ],
        ),
      Panel(
        title: post.task.network.label,
        trailing: Pill(
          !post.submitted
              ? 'Date dépassée'
              : valid && post.onlineCheckPending
              ? 'Validée'
              : valid
              ? 'Terminée'
              : post.reviewStatus.label,
          tone: refused
              ? PillTone.refused
              : valid
              ? PillTone.paid
              : PillTone.pending,
        ),
        children: [
          ValueRow(
            'Tarif',
            '${formatFcfa(post.task.ratePer1000)} pour 1 000 vues',
          ),
          if (post.declaredViews != null)
            ValueRow('Vues envoyées', count(post.declaredViews!)),
          if (post.submittedAt != null)
            ValueRow('Envoyée', day(post.submittedAt!)),
          if (post.reviewReason != null)
            Note(
              post.reviewReason!,
              tone: refused ? PillTone.refused : PillTone.violet,
            ),
          if (valid && post.validViews < post.minPaidViews)
            Note(
              'Le paiement commence à ${count(post.minPaidViews)} vues '
              'validées.',
              tone: PillTone.pending,
            ),
          CaptureBars(post: post),
          if (post.dated && !refused)
            const Hint(
              'Garde ta publication en ligne 30 jours. Si elle disparaît '
              'avant, les gains encore retenus sont perdus.',
            ),
          if (post.postUrl case final url?)
            VzButton(
              'Voir sur ${post.task.network.label}',
              kind: ButtonKind.outline,
              icon: LucideIcons.externalLink,
              onPressed: () => openLink(url),
            ),
          if (post.submitted && !refused && waiting)
            VzButton(
              'Envoyer une capture',
              icon: LucideIcons.upload,
              onPressed: () => sendCapture(context, store, post),
            ),
          if (post.submitted && !decided && !post.statut)
            VzLink(
              'Changer le lien de la publication',
              onTap: () => sendLink(context, store, post),
            ),
        ],
      ),
      if (post.dispute case final dispute?) DisputeNote(dispute: dispute),
      Panel(children: [_Brief(post: post)]),
      if (post.canDispute)
        VzLink(
          'Contester la décision',
          center: true,
          onTap: () async {
            final sent = await openDispute(
              context,
              store: store,
              postId: post.id,
              prompt: refused
                  ? 'Pourquoi le refus n’est-il pas juste ?'
                  : 'Combien de vues as-tu, et où le voit-on ?',
            );
            if (sent) store.work.load();
          },
        ),
    ];
  }
}

/// Where a dispute stands, for the creator and the advertiser.
class DisputeNote extends StatelessWidget {
  const DisputeNote({super.key, required this.dispute});
  final Dispute dispute;

  @override
  Widget build(BuildContext context) => Note(
    dispute.open
        ? 'Les gains de cette publication sont gelés jusqu’à la décision de '
              'l’équipe.'
        : [
            capital(stop(dispute.outcomeLabel ?? 'décision prise')),
            ?dispute.decisionReason,
          ].join(' '),
    title: dispute.open ? 'Litige en cours' : 'Litige tranché',
    icon: LucideIcons.scale,
    tone: dispute.open ? PillTone.pending : PillTone.violet,
    margin: const EdgeInsets.only(bottom: 12),
  );
}

/// Contests the team's decision; true once sent.
Future<bool> openDispute(
  BuildContext context, {
  required AppStore store,
  required String postId,
  required String prompt,
}) async {
  final sent = await openSheet<bool>(
    context,
    title: 'Contester',
    child: _DisputeForm(store: store, postId: postId, prompt: prompt),
  );
  if (sent == true && context.mounted) {
    showVzToast(context, 'Litige envoyé, l’équipe tranche');
  }
  return sent ?? false;
}

/// Sends a small form, with its error under the fields.
mixin SendState<T extends StatefulWidget> on State<T> {
  bool busy = false;
  String? error;

  /// Closes the form with true once [action] is through.
  Future<void> send(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = messageOf(e);
        });
      }
    }
  }
}

class _DisputeForm extends StatefulWidget {
  const _DisputeForm({
    required this.store,
    required this.postId,
    required this.prompt,
  });
  final AppStore store;
  final String postId;
  final String prompt;

  @override
  State<_DisputeForm> createState() => _DisputeFormState();
}

class _DisputeFormState extends State<_DisputeForm> with SendState {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      Field(
        widget.prompt,
        child: ShadTextarea(
          key: const Key('disputeReason'),
          controller: _reason,
          autofocus: true,
          maxLength: 500,
          minHeight: 100,
        ),
      ),
      const Hint(
        'Les gains de cette publication sont gelés jusqu’à la décision.',
      ),
      if (error != null) ErrorNote(error),
      VzButton(
        'Envoyer',
        busy: busy,
        onPressed: () {
          final reason = _reason.text.trim();
          if (reason.length < 5) {
            setState(() => error = 'Explique en quelques mots');
            return;
          }
          send(() => widget.store.api.openDispute(widget.postId, reason));
        },
      ),
    ],
  );
}

class _LinkForm extends StatefulWidget {
  const _LinkForm({required this.store, required this.post});
  final AppStore store;
  final Assignment post;

  @override
  State<_LinkForm> createState() => _LinkFormState();
}

class _LinkFormState extends State<_LinkForm> with SendState {
  late final _link = TextEditingController(text: widget.post.postUrl);

  @override
  void dispose() {
    _link.dispose();
    super.dispose();
  }

  void _send() {
    final url = _link.text.trim();
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.scheme.startsWith('http') || uri.host.isEmpty) {
      setState(() => error = 'Colle le lien complet, commençant par https://');
      return;
    }
    send(() => widget.store.api.submitPost(widget.post.id, url));
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      Field(
        'Lien de ta publication ${widget.post.task.network.label}',
        hint:
            'Dans l’application, ouvre ta publication, appuie sur '
            '« Partager », puis « Copier le lien ».',
        child: ShadInput(
          key: const Key('postLink'),
          controller: _link,
          autofocus: true,
          keyboardType: TextInputType.url,
          placeholder: const Text('https://…'),
          onSubmitted: (_) => _send(),
        ),
      ),
      if (error != null) ErrorNote(error),
      VzButton('Envoyer le lien', busy: busy, onPressed: _send),
    ],
  );
}

class _CaptureForm extends StatefulWidget {
  const _CaptureForm({
    required this.store,
    required this.post,
    required this.bytes,
    required this.filename,
    this.capturedAt,
  });
  final AppStore store;
  final Assignment post;
  final Uint8List bytes;
  final String filename;
  final DateTime? capturedAt;

  @override
  State<_CaptureForm> createState() => _CaptureFormState();
}

class _CaptureFormState extends State<_CaptureForm> with SendState {
  final _views = TextEditingController();

  int? get _typed => int.tryParse(_views.text.trim());

  @override
  void dispose() {
    _views.dispose();
    super.dispose();
  }

  void _send() {
    final views = _typed;
    if (views == null) {
      setState(() => error = 'Écris le nombre de vues visible sur la capture');
      return;
    }
    send(
      () => widget.store.api.addScreenshot(
        widget.post.id,
        bytes: widget.bytes,
        filename: widget.filename,
        declaredViews: views,
        capturedAt: widget.capturedAt,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final views = _typed ?? 0;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(14),
          child: Container(
            height: 200,
            color: ShadTheme.of(context).colorScheme.muted,
            child: Image.memory(
              widget.bytes,
              fit: BoxFit.contain,
              semanticLabel: 'Ta capture',
              errorBuilder: (_, _, _) =>
                  const Center(child: Icon(LucideIcons.image, size: 32)),
            ),
          ),
        ),
        Field(
          'Combien de vues lis-tu sur la capture ?',
          hint: views >= minPaidViews
              ? 'Si l’équipe confirme : '
                    '${formatFcfa(gain(views, widget.post.task.ratePer1000))}.'
              : 'Payé à partir de $minPaidViews vues validées.',
          child: ShadInput(
            key: const Key('views'),
            controller: _views,
            autofocus: true,
            keyboardType: TextInputType.number,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(9),
            ],
            placeholder: const Text('Ex. : 350'),
            trailing: const Text('vues'),
            onChanged: (_) => setState(() {}),
            onSubmitted: (_) => _send(),
          ),
        ),
        if (error != null) ErrorNote(error),
        VzButton('Envoyer la capture', busy: busy, onPressed: _send),
      ],
    );
  }
}
