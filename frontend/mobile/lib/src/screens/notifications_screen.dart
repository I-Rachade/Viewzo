import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../store.dart';
import '../task_models.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'todo_rows.dart';

(IconData, PillTone) _look(String type) => switch (type) {
  'NEW_TASK' => (LucideIcons.megaphone, PillTone.violet),
  'PROOF_REMINDER' => (LucideIcons.image, PillTone.pending),
  'POST_VALIDATED' => (LucideIcons.check, PillTone.paid),
  'POST_NEEDS_FIX' => (LucideIcons.image, PillTone.refused),
  'POST_REJECTED' || 'OPS_ALERT' => (LucideIcons.circleAlert, PillTone.refused),
  'WITHDRAWAL_UPDATED' => (LucideIcons.creditCard, PillTone.paid),
  'ACCOUNT_REVIEWED' => (LucideIcons.atSign, PillTone.violet),
  'IDENTITY_REVIEWED' => (LucideIcons.shield, PillTone.violet),
  'CAMPAIGN_COMPLETED' => (LucideIcons.chartNoAxesColumn, PillTone.paid),
  'LIVE_UPDATED' => (LucideIcons.radio, PillTone.violet),
  'LIVE_REMINDER' => (LucideIcons.radio, PillTone.pending),
  'MARKET_DELIVERY' => (LucideIcons.truck, PillTone.violet),
  'BRAND_UPDATE' => (LucideIcons.users, PillTone.violet),
  'TEAM_MESSAGE' => (LucideIcons.messageCircle, PillTone.violet),
  'SHOP_QUESTION' => (LucideIcons.store, PillTone.pending),
  _ => (LucideIcons.bell, PillTone.violet),
};

/// What waits for the person first, with a button; the news after it.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  late final _news = Loaded(() async => (await store.api.notifications()).$2)
    ..load();

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.refreshTodo();
  }

  @override
  void dispose() {
    _news.dispose();
    super.dispose();
  }

  Future<void> _read([String? id]) async {
    try {
      await store.api.readNotifications(id == null ? null : [id]);
      await Future.wait([_news.load(), store.unread.load()]);
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    }
  }

  static String _groupOf(AppNotification n) {
    final ago = -daysFromToday(n.createdAt);
    return ago <= 0
        ? 'Aujourd’hui'
        : ago < 7
        ? 'Cette semaine'
        : 'Plus ancien';
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([_news, store.todo]),
    builder: (context, _) {
      final news = _news.value;
      return Scaffold(
        appBar: AppBar(
          title: const Text('Notifications'),
          actions: [
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: ShadIconButton.ghost(
                width: 44,
                height: 44,
                icon: const Icon(
                  LucideIcons.settings2,
                  size: 20,
                  semanticLabel: 'Ce que je reçois',
                ),
                onPressed: () => openSheet<void>(
                  context,
                  title: 'Ce que je reçois',
                  child: _Settings(store: store),
                ),
              ),
            ),
          ],
        ),
        body: SafeArea(
          child: RefreshIndicator(
            onRefresh: () async {
              store.refreshTodo();
              await _news.load();
            },
            child: ListView(
              padding: pagePadding,
              children: [
                ..._todos(),
                if (news == null)
                  Waiting(error: _news.error, onRetry: _news.load)
                else
                  ..._list(news),
              ],
            ),
          ),
        ),
      );
    },
  );

  List<Widget> _todos() {
    // Their side of Viewzo first, the other one after it.
    final creator = store.mode == Mode.creator;
    final all = store.todo.value ?? const <Todo>[];
    final waiting = [
      for (final t in all)
        if (t.creator == creator) t,
      for (final t in all)
        if (t.creator != creator) t,
    ];
    return [
      if (waiting.isNotEmpty) const SectionTitle('À faire'),
      for (final t in waiting)
        Panel(
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                IconTile(todoLook(t.kind).$1, tone: todoLook(t.kind).$2),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 2,
                    children: [
                      Text(
                        t.title,
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      Hint(todoDetail(t)),
                    ],
                  ),
                ),
              ],
            ),
            VzButton(t.action, height: 44, onPressed: () => store.go(t.link)),
          ],
        ),
    ];
  }

  List<Widget> _list(List<AppNotification> news) {
    final groups = <String, List<AppNotification>>{};
    for (final n in news) {
      groups.putIfAbsent(_groupOf(n), () => []).add(n);
    }
    return [
      SectionTitle(
        'Pour info',
        trailing: news.any((n) => !n.read)
            ? VzLink('Tout marquer comme lu', onTap: _read)
            : null,
      ),
      if (news.isEmpty)
        const EmptyPanel(
          icon: LucideIcons.bell,
          title: 'Rien de nouveau',
          text:
              'Les nouvelles tâches, les validations et tes retraits '
              's’affichent ici.',
        ),
      for (final MapEntry(key: name, value: list) in groups.entries) ...[
        Padding(padding: const EdgeInsets.only(bottom: 8), child: Hint(name)),
        RowPanel(
          children: [
            for (final n in list)
              RowItem(
                leading: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    IconTile(_look(n.type).$1, tone: _look(n.type).$2),
                    if (!n.read)
                      Positioned(
                        top: -3,
                        right: -3,
                        child: Semantics(
                          label: 'Non lue',
                          child: Container(
                            width: 11,
                            height: 11,
                            decoration: BoxDecoration(
                              color: VzColors.coral,
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: ShadTheme.of(context).colorScheme.card,
                                width: 2,
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                title: n.title,
                subtitle:
                    '${n.body} · '
                    '${daysFromToday(n.createdAt) == 0 ? hour(n.createdAt) : nearDay(n.createdAt)}',
                onTap: n.link == null
                    ? null
                    : () {
                        if (!n.read) _read(n.id);
                        store.go(n.link!);
                      },
              ),
          ],
        ),
      ],
    ];
  }
}

const _groups = [
  ('ACTIONS', 'Actions à faire'),
  ('MONEY', 'Argent'),
  ('TASKS', 'Nouvelles tâches'),
  ('LIVES', 'Lives'),
];

/// Which news arrive in Viewzo and which ones by e-mail too.
class _Settings extends StatefulWidget {
  const _Settings({required this.store});
  final AppStore store;

  @override
  State<_Settings> createState() => _SettingsState();
}

class _SettingsState extends State<_Settings> {
  NotificationSettings? _saved;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final saved = await widget.store.api.notificationSettings();
      if (mounted) setState(() => _saved = saved);
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  Future<void> _set(String group, {bool? app, bool? email}) async {
    final before = _saved!;
    final now = before.groups[group]!;
    final next = (app: app ?? now.app, email: email ?? now.email);
    // At once on the screen, back if it could not be saved.
    setState(() {
      _error = null;
      _saved = NotificationSettings(
        groups: {...before.groups, group: next},
        emailReady: before.emailReady,
      );
    });
    try {
      final saved = await widget.store.api.setNotification(
        group,
        app: next.app,
        email: next.email,
      );
      if (mounted) setState(() => _saved = saved);
    } catch (e) {
      if (mounted) {
        setState(() {
          _saved = before;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final saved = _saved;
    if (saved == null) return Waiting(error: _error, onRetry: _load);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        for (final (key, name) in _groups)
          if (saved.groups[key] case final group?)
            Row(
              spacing: 8,
              children: [
                Expanded(
                  child: Text(
                    name,
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
                Choice(
                  'App',
                  selected: group.app,
                  onTap: () => _set(key, app: !group.app),
                ),
                Choice(
                  'E-mail',
                  selected: saved.emailReady && group.email,
                  onTap: saved.emailReady
                      ? () => _set(key, email: !group.email)
                      : null,
                ),
              ],
            ),
        if (!saved.emailReady)
          const Hint(
            'Pour recevoir des e-mails, confirme ton adresse dans ton profil.',
          ),
        if (_error != null) ErrorNote(_error),
        const Hint('Tes choix sont enregistrés tout de suite.'),
      ],
    );
  }
}
