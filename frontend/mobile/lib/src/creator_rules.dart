import 'creator_models.dart';
import 'task_models.dart';
import 'ui/format.dart';

// What a creator can expect and why something is closed: the same rules as
// the site (frontend/web/src/lib/creator.ts).

/// Views below this pay nothing.
const minPaidViews = 500;

/// "TikTok", but "WhatsApp" for an account: "ton compte WhatsApp".
String accountName(SocialNetwork n) =>
    n == SocialNetwork.whatsappStatus ? 'WhatsApp' : n.label;

int gain(int views, int ratePer1000) => views * ratePer1000 ~/ 1000;

typedef Usual = ({int views, String from});

/// How many views this person can expect on a network: those of their last
/// validated post there, else the average they have on their statuts. Null
/// when nothing is known: no promise is made then.
Usual? usualViews(
  SocialNetwork network,
  List<Assignment> posts,
  List<SocialAccount> accounts,
) {
  final done = [
    for (final p in posts)
      if (p.task.network == network &&
          p.reviewStatus == ReviewStatus.validated &&
          p.validViews > 0)
        p,
  ]..sort((a, b) => _when(b).compareTo(_when(a)));
  final statut = network == SocialNetwork.whatsappStatus;
  if (done.firstOrNull case final last?) {
    return (
      views: last.validViews,
      from: statut
          ? 'comme ton dernier statut'
          : 'comme ta dernière publication ${network.label}',
    );
  }
  final average = accounts
      .where((a) => a.network == network)
      .firstOrNull
      ?.avgStatusViews;
  return statut && average != null && average > 0
      ? (views: average, from: 'ta moyenne par statut')
      : null;
}

DateTime _when(Assignment p) => p.submittedAt ?? DateTime(0);

enum LockAction { addAccount, seeAccount, skills, identity }

/// Why a task is closed, and what opens it.
typedef Lock = ({String reason, String action, LockAction go});

Lock accountLock(SocialNetwork network, List<SocialAccount> accounts) {
  final account = accounts.where((a) => a.network == network).firstOrNull;
  final why = switch (account?.status) {
    AccountStatus.pending => 'est en vérification',
    AccountStatus.needsFix => 'est à corriger',
    AccountStatus.notEligible => 'n’est pas encore éligible',
    AccountStatus.suspended => 'est suspendu',
    _ => null,
  };
  return why == null
      ? (
          reason: 'Ajoute ton compte ${accountName(network)}',
          action: 'Ajouter mon compte',
          go: LockAction.addAccount,
        )
      : (
          reason: 'Ton compte ${accountName(network)} $why',
          action: 'Voir mon compte',
          go: LockAction.seeAccount,
        );
}

/// The first thing to do about a closed task.
Lock needLock(ClosedTask task, List<SocialAccount> accounts) {
  final needs = task.needs;
  final skills = needs.intersection({
    'ORIGINAL',
    'SPECIALTY',
    'FACE',
    'PROVIDED',
  });
  if (skills.isNotEmpty) {
    return (
      reason: needs.contains('PROVIDED')
          ? 'Coche « Je publie les visuels fournis »'
          : needs.contains('ORIGINAL') || needs.contains('SPECIALTY')
          ? 'Dis d’abord ce que tu sais faire'
          : 'Il faut montrer son visage',
      action: 'Mes compétences',
      go: LockAction.skills,
    );
  }
  if (!task.hasAccount) return accountLock(task.network, accounts);
  return (
    reason: 'Vérifie d’abord ton identité',
    action: 'Vérifier mon identité',
    go: LockAction.identity,
  );
}

/// Best paid first with the person's own views, else by rate.
int Function(CampaignTask, CampaignTask) byGain(
  List<Assignment> posts,
  List<SocialAccount> accounts,
) {
  int worth(CampaignTask t) => gain(
    usualViews(t.network, posts, accounts)?.views ?? 1000,
    t.ratePer1000,
  );
  return (a, b) {
    final d = worth(b) - worth(a);
    return d != 0 ? d : a.brief.endsAt.compareTo(b.brief.endsAt);
  };
}

/// The specialties a kind of post asks for: one is enough, [] for any, null
/// for posting what is provided (cloudflare/api/src/pricing.ts).
const _specialtiesFor = <ContentType, List<CreatorSpecialty>?>{
  ContentType.providedAssets: null,
  ContentType.videoWithPosters: [],
  ContentType.facecam: [CreatorSpecialty.facecam],
  ContentType.vlogDemoUnboxing: [
    CreatorSpecialty.vlog,
    CreatorSpecialty.productDemo,
    CreatorSpecialty.unboxing,
  ],
  ContentType.fullEditing: [CreatorSpecialty.fullEditing],
  ContentType.motionDesign: [CreatorSpecialty.motionDesign],
  ContentType.freeBrief: [],
};

/// How many tasks these choices open, among those that only wait for the
/// skills: the rule of the API's needs().
int openWith({
  required List<CampaignTask> tasks,
  required List<ClosedTask> closed,
  required bool provided,
  required bool face,
  required Set<CreatorSpecialty> specialties,
}) {
  bool fits(ContentType type, bool wantsFace) {
    if (wantsFace && !face) return false;
    final wanted = _specialtiesFor[type];
    if (wanted == null) return provided;
    if (specialties.isEmpty) return false;
    return wanted.isEmpty || wanted.any(specialties.contains);
  }

  return [
    for (final t in tasks)
      if (!t.locked)
        fits(
          t.contentType,
          t.brief.faceRequired || t.contentType == ContentType.facecam,
        ),
    for (final t in closed)
      if (t.hasAccount && !t.needs.contains('IDENTITY'))
        fits(t.contentType, t.faceRequired),
  ].where((open) => open).length;
}

const _stepNames = {'H+1': '1 h', 'J+1': '1 j', 'J+7': '7 j', 'J+30': '30 j'};

// When each step's window closes, in hours (captures.ts, proof-views.ts).
const _postCloses = [12, 4 * 24, 18 * 24, 32 * 24];
const _statutCloses = [11, 20, 25];

enum PostStep { done, now, missed, next }

/// The dated screenshots of a post: 1 h, 1 j, 7 j, 30 j.
List<({String name, String hint, PostStep state})> captureSteps(
  Assignment post, {
  DateTime? now,
}) {
  final at = now ?? DateTime.now();
  final steps = post.proofSteps;
  final first = steps.firstOrNull?.dueAt;
  final start = post.statut ? first : first?.subtract(const Duration(hours: 1));
  final closes = post.statut ? _statutCloses : _postCloses;
  return [
    for (final (i, s) in steps.indexed)
      switch (s) {
        ProofStep(:final doneAt?) => (
          name: _stepNames[s.label] ?? s.label,
          hint: day(doneAt, now: at),
          state: PostStep.done,
        ),
        ProofStep(:final dueAt?) when start != null =>
          i < closes.length &&
                  !at.isBefore(start.add(Duration(hours: closes[i])))
              ? (
                  name: _stepNames[s.label] ?? s.label,
                  hint: 'manquée',
                  state: PostStep.missed,
                )
              : dueAt.isAfter(at)
              ? (
                  name: _stepNames[s.label] ?? s.label,
                  hint: day(dueAt, now: at),
                  state: PostStep.next,
                )
              : (
                  name: _stepNames[s.label] ?? s.label,
                  hint: 'à envoyer',
                  state: PostStep.now,
                ),
        _ => (
          name: _stepNames[s.label] ?? s.label,
          hint: 'à venir',
          state: i == 0 ? PostStep.now : PostStep.next,
        ),
      },
  ];
}

enum PostGroup { todo, review, valid, done }

/// Under which chip of "Mes publications" a post goes.
PostGroup groupOf(Assignment post, {DateTime? now}) {
  final at = now ?? DateTime.now();
  if (!post.submitted) {
    return post.task.brief.endsAt.isAfter(at) ? PostGroup.todo : PostGroup.done;
  }
  if (post.reviewStatus == ReviewStatus.rejected) return PostGroup.done;
  if (post.reviewStatus == ReviewStatus.needsFix) return PostGroup.todo;
  if (captureSteps(post, now: at).any((s) => s.state == PostStep.now)) {
    return PostGroup.todo;
  }
  if (post.reviewStatus == ReviewStatus.toReview) return PostGroup.review;
  return post.onlineCheckPending ? PostGroup.valid : PostGroup.done;
}
