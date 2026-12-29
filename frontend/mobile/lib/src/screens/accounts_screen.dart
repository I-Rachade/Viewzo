import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../creator_models.dart';
import '../creator_rules.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'posts_screen.dart' show SendState;
import 'tasks_screen.dart' show networkIcon;
import 'welcome_widgets.dart' show showNumber;

String _handle(SocialAccount a) => a.network == SocialNetwork.whatsappStatus
    ? showNumber(a.handle)
    : '@${a.handle.replaceFirst('@', '')}';

/// "Mes comptes": the one to correct first, with how to do it; the others on
/// one line each.
class AccountsScreen extends StatefulWidget {
  const AccountsScreen({super.key, required this.store, this.add});
  final AppStore store;

  /// Opens the form at once: a network, or '1' for any.
  final String? add;

  @override
  State<AccountsScreen> createState() => _AccountsScreenState();
}

class _AccountsScreenState extends State<AccountsScreen> {
  // The account whose code stands open: just added, or asked for.
  String? _shown;
  bool _busy = false;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.work.ensure();
    if (widget.add != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _openForm());
    }
  }

  Future<void> _openForm() async {
    await store.work.ensure();
    if (mounted) await _add(widget.add);
  }

  List<SocialNetwork> get _free {
    final taken = {for (final a in store.work.value!.accounts) a.network};
    return [
      for (final n in SocialNetwork.values)
        if (!taken.contains(n)) n,
    ];
  }

  Future<void> _add([String? wanted]) async {
    if (store.work.value == null) return;
    final free = _free;
    if (free.isEmpty) return;
    final added = await openSheet<SocialAccount>(
      context,
      title: 'Ajouter un compte',
      child: _AddForm(
        store: store,
        networks: free,
        first: free.where((n) => n.code == wanted).firstOrNull ?? free.first,
      ),
    );
    if (added == null || !mounted) return;
    // The proof to give stands open right away.
    setState(() => _shown = added.id);
    _reload();
    showVzToast(context, 'Compte ajouté. Il reste à prouver qu’il est à toi.');
  }

  void _reload() {
    store.work.load();
    store.refreshTodo();
  }

  Future<void> _run(Future<void> Function() action, String done) async {
    setState(() => _busy = true);
    try {
      await action();
      _reload();
      if (mounted) showVzToast(context, done);
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resubmit(SocialAccount a) => _run(
    () => store.api.resubmitAccount(a.id),
    'C’est noté, l’équipe vérifie.',
  );

  Future<void> _remove(SocialAccount a) async {
    if (!await confirm(
      context,
      title: 'Retirer ${accountName(a.network)} ?',
      text:
          'Tu ne recevras plus de tâches pour ${_handle(a)}. Tes gains '
          'restent à toi.',
      yes: 'Retirer',
      no: 'Garder',
      danger: true,
    )) {
      return;
    }
    await _run(() => store.api.removeAccount(a.id), 'Compte retiré.');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Mes comptes')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: store.work,
        builder: (context, _) {
          final work = store.work.value;
          return RefreshIndicator(
            onRefresh: store.work.load,
            child: ListView(
              padding: pagePadding,
              children: work == null
                  ? [Waiting(error: store.work.error, onRetry: store.work.load)]
                  : _body(work),
            ),
          );
        },
      ),
    ),
  );

  List<Widget> _body(Work work) {
    final accounts = work.accounts;
    if (accounts.isEmpty) {
      return [
        EmptyPanel(
          icon: LucideIcons.atSign,
          title: 'Ajoute ton premier compte',
          text:
              'TikTok, Instagram, WhatsApp… Un seul suffit pour commencer. '
              'L’équipe le vérifie sous 48 heures.',
          action: VzButton('Ajouter un compte', onPressed: _add),
        ),
      ];
    }
    bool steps(SocialAccount a) =>
        a.verification != null &&
        (a.status == AccountStatus.needsFix || a.id == _shown);
    final others = [
      for (final a in accounts)
        if (!steps(a)) a,
    ];
    return [
      for (final a in accounts)
        if (steps(a)) _proof(a),
      for (final a in others)
        RowPanel(
          children: [
            RowItem(
              icon: networkIcon(a.network),
              tone: switch (a.status) {
                AccountStatus.eligible => PillTone.paid,
                AccountStatus.needsFix ||
                AccountStatus.suspended => PillTone.refused,
                _ => PillTone.violet,
              },
              title: accountName(a.network),
              subtitle: [_handle(a), _detail(a, work)].join('\n'),
              trailing: _pill(a),
              onTap: () => _open(a, work),
            ),
          ],
        ),
      if (_free.isNotEmpty)
        VzButton(
          'Ajouter un compte',
          icon: LucideIcons.plus,
          kind: ButtonKind.outline,
          onPressed: _add,
        ),
    ];
  }

  static Widget _pill(SocialAccount a) => Pill(
    a.status == AccountStatus.eligible ? 'Prêt' : a.status.label,
    tone: switch (a.status) {
      AccountStatus.eligible => PillTone.paid,
      AccountStatus.pending => PillTone.violet,
      AccountStatus.notEligible => PillTone.neutral,
      _ => PillTone.refused,
    },
  );

  static String _detail(SocialAccount a, Work work) {
    final statut = a.network == SocialNetwork.whatsappStatus;
    final size = a.audience ?? a.declaredFollowers;
    switch (a.status) {
      case AccountStatus.eligible:
        final open = work.tasks
            .where((t) => !t.locked && t.network == a.network)
            .length;
        return [
          if (size != null)
            '${count(size)} ${statut ? 'vues par statut' : 'abonnés'}',
          if (open > 0) plural(open, 'tâche ouverte', 'tâches ouvertes'),
        ].join(' · ');
      case AccountStatus.pending:
        final due = a.reviewDueAt;
        return due != null && due.isAfter(DateTime.now())
            ? 'Réponse au plus tard le ${day(due)}'
            : 'L’équipe le regarde';
      default:
        return [
          ?a.statusReason,
          if (!a.canResubmit && a.retryAfter != null)
            'Nouvel essai le ${stop(day(a.retryAfter!))}',
        ].join(' ');
    }
  }

  /// What can be done with an account that is not to correct.
  Future<void> _open(SocialAccount a, Work work) => openSheet<void>(
    context,
    title: '${accountName(a.network)} · ${_handle(a)}',
    child: Builder(
      builder: (context) {
        void then(VoidCallback action) {
          Navigator.pop(context);
          action();
        }

        final detail = _detail(a, work);
        final open =
            a.status == AccountStatus.eligible &&
            work.tasks.any((t) => !t.locked && t.network == a.network);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 12,
          children: [
            Align(alignment: Alignment.centerLeft, child: _pill(a)),
            if (detail.isNotEmpty) Text(detail),
            if (open)
              VzButton(
                'Voir les tâches',
                onPressed: () => then(() => store.go('/taches')),
              ),
            if (a.status == AccountStatus.pending && a.verification != null)
              VzButton(
                'Voir le code',
                onPressed: () => then(() => setState(() => _shown = a.id)),
              ),
            if (a.canResubmit)
              VzButton('Revérifier', onPressed: () => then(() => _resubmit(a))),
            if (a.canRemove)
              VzButton(
                'Retirer ce compte',
                kind: ButtonKind.danger,
                onPressed: () => then(() => _remove(a)),
              ),
          ],
        );
      },
    ),
  );

  /// Three steps to prove that the account is the person's own.
  Widget _proof(SocialAccount a) {
    final v = a.verification!;
    final fix = a.status == AccountStatus.needsFix;
    Widget step(int n, String text) => Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 10,
      children: [
        Text('$n.', style: const TextStyle(fontWeight: FontWeight.w700)),
        Expanded(child: Text(text)),
      ],
    );
    return Panel(
      title: '${accountName(a.network)} · ${_handle(a)}',
      trailing: _pill(a),
      border: fix ? VzColors.coral : null,
      children: [
        if (a.statusReason != null)
          Note(a.statusReason!, tone: PillTone.refused)
        else if (a.reviewDueAt != null)
          Hint('Réponse au plus tard le ${day(a.reviewDueAt!)}'),
        if (v.isWhatsapp) ...[
          step(
            1,
            'Enregistre notre numéro dans tes contacts, sous « Viewzo ».',
          ),
          if (v.contactNumber case final number?) CopyRow(text: number),
          step(2, 'Envoie ton code. Le message est déjà écrit : ${v.code}.'),
          if (v.whatsappLink case final link?)
            VzButton(
              'Ouvrir WhatsApp',
              kind: ButtonKind.outline,
              icon: LucideIcons.messageCircle,
              onPressed: () => openLink(link),
            ),
          step(
            3,
            'L’équipe t’enregistre pour voir tes statuts, sous 48 heures.',
          ),
        ] else ...[
          CopyRow(text: v.code, hint: 'Ton code'),
          step(1, 'Copie le code'),
          step(2, '${accountName(a.network)} › Profil › Modifier › Bio'),
          step(3, 'Colle, enregistre, et garde-le jusqu’à la réponse'),
        ],
        if (fix)
          VzButton(
            'C’est fait, vérifiez',
            busy: _busy,
            onPressed: () => _resubmit(a),
          )
        else
          VzButton(
            'C’est fait',
            kind: ButtonKind.outline,
            onPressed: () => setState(() => _shown = null),
          ),
        if (a.canRemove)
          VzLink('Retirer ce compte', center: true, onTap: () => _remove(a)),
      ],
    );
  }
}

/// The network, the name on it, and the promise that it is theirs.
class _AddForm extends StatefulWidget {
  const _AddForm({
    required this.store,
    required this.networks,
    required this.first,
  });
  final AppStore store;
  final List<SocialNetwork> networks;
  final SocialNetwork first;

  @override
  State<_AddForm> createState() => _AddFormState();
}

class _AddFormState extends State<_AddForm> with SendState {
  late SocialNetwork _network = widget.first;
  late final _handle = TextEditingController(text: _usual);
  final _followers = TextEditingController();
  // Anonymous accounts are not allowed: the creator confirms before saving.
  bool _mine = false;

  bool get _statut => _network == SocialNetwork.whatsappStatus;
  String get _usual => _statut ? widget.store.user.phone ?? '' : '';

  @override
  void dispose() {
    _handle.dispose();
    _followers.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final handle = _handle.text.trim();
    if (handle.length < 2) {
      setState(
        () => error = _statut
            ? 'Écris ton numéro WhatsApp'
            : 'Écris le nom du compte, ou colle le lien du profil',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final account = await widget.store.api.addAccount(
        _network,
        handle,
        followers: int.tryParse(_followers.text),
      );
      if (mounted) Navigator.pop(context, account);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = messageOf(e);
        });
      }
    }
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
          for (final n in widget.networks)
            Choice(
              n.label,
              selected: n == _network,
              onTap: () => setState(() {
                _network = n;
                _handle.text = _usual;
              }),
            ),
        ],
      ),
      Field(
        _statut ? 'Numéro WhatsApp' : 'Nom du compte ou lien du profil',
        child: ShadInput(
          key: const Key('handle'),
          controller: _handle,
          keyboardType: _statut ? TextInputType.phone : TextInputType.url,
          placeholder: Text(_statut ? '+228 90 00 00 00' : '@moncompte'),
        ),
      ),
      Field(
        _statut
            ? 'Vues moyennes par statut, facultatif'
            : 'Nombre d’abonnés, facultatif',
        child: ShadInput(
          key: const Key('followers'),
          controller: _followers,
          keyboardType: TextInputType.number,
          inputFormatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(9),
          ],
          placeholder: const Text('L’équipe le vérifie'),
        ),
      ),
      SwitchRow(
        key: const Key('mine'),
        title: 'Ce compte est à moi',
        hint: 'Mon nom ou ma photo y sont visibles. Un compte anonyme est refusé.',
        value: _mine,
        onChanged: (on) => setState(() => _mine = on),
      ),
      if (error != null) ErrorNote(error),
      VzButton('Enregistrer', busy: busy, onPressed: _mine ? _submit : null),
    ],
  );
}
