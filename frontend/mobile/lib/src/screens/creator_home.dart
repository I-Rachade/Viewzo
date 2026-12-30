import 'home_head.dart';

import 'package:flutter/material.dart';

import '../api_client.dart';
import '../creator_models.dart';
import '../creator_rules.dart';
import '../store.dart';
import '../task_models.dart';
import '../ui/country_select.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

import 'package:shadcn_ui/shadcn_ui.dart';

import 'tasks_screen.dart';
import 'todo_rows.dart';
import 'brand_accounts_screen.dart';
import 'brand_posts_screen.dart';
import 'video_studio_screen.dart';
import 'wallet_screen.dart';

/// The creator's home: the money, what to do now, the best task. Until the
/// first task is accepted, the way to the first pay instead.
class CreatorHome extends StatefulWidget {
  const CreatorHome({super.key, required this.store});
  final AppStore store;

  @override
  State<CreatorHome> createState() => _CreatorHomeState();
}

class _CreatorHomeState extends State<CreatorHome> {
  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.openHome();
  }

  Future<void> _refresh() async {
    store.refreshTodo();
    await Future.wait([store.work.load(), store.money.load()]);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      store,
      store.work,
      store.money,
      store.todo,
      store.unread,
    ]),
    builder: (context, _) {
      // Neither profile yet: nothing to read before choosing one.
      if (!store.has(ProfileType.creator)) return BecomeCreator(store: store);
      final work = store.work.value;
      final starting = work != null && work.posts.isEmpty;
      final name = store.user.firstName;
      return TabPage(
        onRefresh: _refresh,
        head: HomeHead(
          store: store,
          title: [starting ? 'Bienvenue' : 'Bonjour', ?name].join(' '),
        ),
        children: [
          FirstNamePanel(store: store),
          if (work == null)
            Waiting(error: store.work.error, onRetry: _refresh)
          else if (starting)
            ..._steps(context, work)
          else
            ..._home(context, work),
        ],
      );
    },
  );

  List<Widget> _home(BuildContext context, Work work) {
    final best = [
      for (final t in work.tasks)
        if (!t.locked) t,
    ]..sort(byGain(work.posts, work.accounts));
    return [
      if (store.money.value case final money?) MoneyCard(store, money),
      TodoPanel(store: store),
      if (best.firstOrNull case final task?)
        _TaskForYou(store: store, task: task, work: work)
      else
        Panel(
          title: 'Aucune tâche ouverte',
          children: [
            Hint(
              work.closed.isNotEmpty || work.tasks.isNotEmpty
                  ? 'Il y en a à débloquer : ajoute un compte ou une '
                        'compétence.'
                  : 'Tu reçois une notification dès qu’il y en a une.',
            ),
            VzButton(
              'Voir les tâches',
              kind: ButtonKind.outline,
              onPressed: () => store.go('/taches'),
            ),
          ],
        ),
      MorePanel(store: store),
    ];
  }

  List<Widget> _steps(BuildContext context, Work work) {
    final user = store.user;
    final ready = work.accounts.any((a) => a.status == AccountStatus.eligible);
    final toFix = work.accounts.any((a) => a.status == AccountStatus.needsFix);
    final checked = work.accounts
        .where((a) => a.status == AccountStatus.pending)
        .firstOrNull;
    final open = work.tasks.where((t) => !t.locked).length;
    final steps = <_Step>[
      (
        title: 'Créer ton compte',
        hint: 'n° ${count(user.priorityRank)} ${inCountry(user.country)}',
        done: true,
        action: null,
      ),
      (
        title: 'Ajouter ton compte TikTok',
        hint: ready
            ? 'il est vérifié'
            : toFix
            ? 'il y a une chose à corriger'
            : checked != null
            ? checked.reviewDueAt == null
                  ? 'l’équipe le vérifie'
                  : 'réponse au plus tard le ${day(checked.reviewDueAt!)}'
            : '2 minutes, vérifié sous 48 h',
        done: ready,
        action: (
          label: toFix
              ? 'Corriger mon compte'
              : work.accounts.isEmpty
              ? 'Ajouter mon compte'
              : 'Voir mon compte',
          link: work.accounts.isEmpty ? '/comptes?ajouter=1' : '/comptes',
        ),
      ),
      (
        title: 'Accepter une tâche',
        hint: open > 0
            ? '${plural(open, 'tâche ouverte', 'tâches ouvertes')} pour toi'
            : 'payée dès $minPaidViews vues',
        done: false,
        action: (label: 'Choisir une tâche', link: '/taches'),
      ),
      (
        title: 'Vérifier ton identité',
        hint: store.verified ? 'c’est fait' : 'pour retirer ton argent',
        done: store.verified,
        action: (label: 'Vérifier mon identité', link: '/identite'),
      ),
    ];
    final done = steps.where((s) => s.done).length;
    final current = steps.indexWhere((s) => !s.done);
    final action = steps[current].action!;
    return [
      Panel(
        title: 'Ta première paie',
        trailing: Padding(
          padding: const EdgeInsets.only(top: 3),
          child: Hint('$done sur ${steps.length}'),
        ),
        children: [
          Meter(done / steps.length, label: 'Étapes faites'),
          RowList(
            children: [
              for (final (i, s) in steps.indexed)
                StepRow(
                  number: i + 1,
                  title: s.title,
                  hint: s.hint,
                  done: s.done,
                  now: i == current,
                ),
            ],
          ),
          VzButton(action.label, onPressed: () => store.go(action.link)),
        ],
      ),
      Panel(
        title: 'Exemple de tâche',
        gap: 8,
        children: [
          const Hint('Tu publies une vidéo, la marque paie à la vue.'),
          Row(
            children: [
              Expanded(child: Text('${count(10000)} vues')),
              Text(
                // The lowest rate of the API (pricing.ts).
                formatFcfa(gain(10000, 450)),
                style: TextStyle(
                  fontFamily: 'Sora',
                  fontWeight: FontWeight.w700,
                  fontSize: 16,
                  color: moneyColor(context),
                ),
              ),
            ],
          ),
        ],
      ),
      Panel(
        color: ShadTheme.of(context).colorScheme.secondary,
        gap: 2,
        onTap: () => store.go('/aide'),
        children: [
          Text(
            'Comment ça marche ?',
            style: ShadTheme.of(context).textTheme.h4,
          ),
          const Hint('Les réponses aux questions de tous'),
        ],
      ),
      TodoPanel(store: store),
      MorePanel(store: store),
    ];
  }
}

typedef _Step = ({
  String title,
  String hint,
  bool done,
  ({String label, String link})? action,
});

/// The violet card: what can be taken out, and what comes next.
class MoneyCard extends StatelessWidget {
  const MoneyCard(this.store, this.money, {super.key});
  final AppStore store;
  final Money money;

  @override
  Widget build(BuildContext context) {
    final wallet = money.wallet;
    final next = wallet.nextRelease;
    final ready =
        wallet.withdrawalsOpen && wallet.available >= wallet.minWithdrawal;
    return DarkPanel(
      color: VzColors.violet,
      children: [
        Row(
          spacing: 8,
          children: [
            const Expanded(
              child: Text(
                'Disponible',
                style: TextStyle(color: Color(0xFFE4DEFF), fontSize: 14),
              ),
            ),
            if (next != null)
              Flexible(
                flex: 2,
                child: Text(
                  '+${count(next.amount)} F le ${day(next.at)}',
                  textAlign: TextAlign.end,
                  style: const TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.w700,
                    fontSize: 13,
                  ),
                ),
              ),
          ],
        ),
        AnimatedCount(
          value: wallet.available,
          format: formatFcfa,
          style: const TextStyle(
            fontFamily: 'Sora',
            fontWeight: FontWeight.w800,
            fontSize: 30,
            height: 1.25,
            letterSpacing: -0.5,
            color: Colors.white,
          ),
        ),
        if (!ready)
          Text(
            wallet.withdrawalsOpen
                ? 'Retrait dès ${formatFcfa(wallet.minWithdrawal)}'
                : 'Vérifie ton identité pour retirer',
            style: const TextStyle(color: Color(0xFFE4DEFF), fontSize: 13),
          ),
        const SizedBox(height: 2),
        VzButton(
          ready ? 'Retirer' : 'Voir mes gains',
          kind: ButtonKind.white,
          onPressed: ready
              ? () => openWithdraw(context, store)
              : () => store.go('/wallet'),
        ),
      ],
    );
  }
}

class _TaskForYou extends StatelessWidget {
  const _TaskForYou({
    required this.store,
    required this.task,
    required this.work,
  });
  final AppStore store;
  final CampaignTask task;
  final Work work;

  @override
  Widget build(BuildContext context) {
    final usual = usualViews(task.network, work.posts, work.accounts);
    return Panel(
      title: 'Tâche pour toi',
      trailing: Pill(task.network.label, tone: PillTone.paid),
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 3,
          children: [
            Text(
              task.brief.title,
              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
            ),
            Text(
              usual == null
                  ? '${formatFcfa(task.ratePer1000)} pour 1 000 vues'
                  : '≈ ${formatFcfa(gain(usual.views, task.ratePer1000))} '
                        'pour ${count(usual.views)} vues',
              style: TextStyle(
                color: moneyColor(context),
                fontWeight: FontWeight.w700,
                fontSize: 14,
              ),
            ),
          ],
        ),
        VzButton(
          'Voir la tâche',
          kind: ButtonKind.coral,
          onPressed: () => openTask(context, store, task),
        ),
      ],
    );
  }
}

/// The ways to the Marché, the selling lives and the video studio, once
/// switched on.
class MorePanel extends StatelessWidget {
  const MorePanel({super.key, required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final rows = [
      if (store.livesOn && store.has(ProfileType.creator))
        RowItem(
          icon: LucideIcons.radio,
          title: 'Lives de vente',
          subtitle: 'Vends en live TikTok, payé à l’audience',
          onTap: () => store.go('/lives'),
        ),
      if (store.brandAccountsOn && store.has(ProfileType.creator))
        RowItem(
          icon: LucideIcons.badgeCheck,
          title: 'Comptes marque',
          subtitle: 'Tiens le compte d’une marque, payé dès la création',
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) => BrandAccountsScreen(store: store),
            ),
          ),
        ),
      // Comptes Marque: the posts to publish today for the brands.
      if (store.brandAccountsOn && store.has(ProfileType.creator))
        RowItem(
          icon: LucideIcons.clapperboard,
          title: 'Publications du jour',
          subtitle: 'Les vidéos à publier sur tes comptes marque',
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => BrandPostsScreen(store: store)),
          ),
        ),
      if (store.marketOn)
        RowItem(
          icon: LucideIcons.shoppingBag,
          title: 'Le Marché',
          subtitle: 'Boutiques et lives',
          onTap: () => store.go('/marche'),
        ),
      if (store.studioOn)
        RowItem(
          icon: LucideIcons.film,
          title: 'Studio vidéo',
          subtitle: 'Coupe, titre et exporte tes vidéos',
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => VideoStudioScreen(store: store)),
          ),
        ),
    ];
    return rows.isEmpty ? const SizedBox.shrink() : RowPanel(children: rows);
  }
}
