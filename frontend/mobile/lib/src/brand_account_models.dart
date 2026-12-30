// Comptes Marque (module COMPTES_MARQUE, switched on in the back-office):
// creators take a mission, open an account that belongs to the brand from
// the start, warm it up for 7 days with proofs, then run it.

const brandAccountStatusLabels = {
  'ASSIGNED': 'À créer',
  'CREATING': 'En création',
  'PROFILE_REVIEW': 'Profil en vérification',
  'WARMUP': 'Échauffement',
  'ACTIVE': 'Actif',
  'PAUSED': 'En pause',
  'FRAGILE': 'Fragile',
  'REPLACED': 'Remplacé',
  'CLOSED': 'Clôturé',
  'RETURNED': 'Rendu à la marque',
};

const brandNetworkLabels = {
  'TIKTOK': 'TikTok',
  'INSTAGRAM': 'Instagram',
  'FACEBOOK': 'Facebook',
  'WHATSAPP_STATUS': 'WhatsApp Statut',
};

class MissionPay {
  const MissionPay({
    required this.creation,
    required this.warmupDay,
    required this.warmupDays,
    required this.total,
  });
  final int creation;
  final int warmupDay;
  final int warmupDays;
  final int total;

  factory MissionPay.fromJson(Map<String, dynamic> j) => MissionPay(
    creation: j['creation'] as int,
    warmupDay: j['warmupDay'] as int,
    warmupDays: j['warmupDays'] as int,
    total: j['total'] as int,
  );
}

/// A place to fill: one account for one brand, on one network, in one city.
class BrandMission {
  const BrandMission({
    required this.id,
    required this.brandName,
    required this.network,
    required this.city,
    required this.pay,
    required this.durationDays,
    required this.placesLeft,
    required this.invite,
    required this.reasons,
  });
  final String id;
  final String brandName;
  final String network;
  final String? city;
  final MissionPay pay;
  final int durationDays;
  final int placesLeft;

  /// The brand owns the account already: the creator accepts an invitation.
  final bool invite;

  /// Why the creator cannot take it; empty means they can.
  final List<String> reasons;
  bool get eligible => reasons.isEmpty;

  factory BrandMission.fromJson(Map<String, dynamic> j) => BrandMission(
    id: j['id'] as String,
    brandName: j['brandName'] as String,
    network: j['network'] as String,
    city: j['city'] as String?,
    pay: MissionPay.fromJson(j['pay'] as Map<String, dynamic>),
    durationDays: j['durationDays'] as int,
    placesLeft: j['placesLeft'] as int,
    invite: j['mode'] == 'INVITE',
    reasons: [for (final r in j['reasons'] as List? ?? []) r as String],
  );
}

class GuidedStep {
  const GuidedStep({
    required this.key,
    required this.title,
    required this.body,
    this.copy,
  });
  final String key;
  final String title;
  final String body;
  final String? copy;

  factory GuidedStep.fromJson(Map<String, dynamic> j) => GuidedStep(
    key: j['key'] as String,
    title: j['title'] as String,
    body: j['body'] as String,
    copy: j['copy'] as String?,
  );
}

class WarmupDay {
  const WarmupDay({required this.date, required this.status, this.warmupDay});
  final String date;

  /// DONE, MISSED or IN_PROGRESS.
  final String status;
  final int? warmupDay;

  factory WarmupDay.fromJson(Map<String, dynamic> j) => WarmupDay(
    date: j['date'] as String,
    status: j['status'] as String,
    warmupDay: j['warmupDay'] as int?,
  );
}

class Warmup {
  const Warmup({
    required this.days,
    required this.completedDays,
    required this.totalDays,
    required this.currentDay,
    required this.sessionsToday,
    required this.sessionsPerDay,
    required this.sessionMinutes,
    required this.proofNeededToday,
    required this.screenshotSent,
    required this.videoSent,
    required this.videoMaxSeconds,
    required this.finished,
    this.lastRefusal,
    this.runningSince,
    this.runningId,
  });
  final List<WarmupDay> days;
  final int completedDays;
  final int totalDays;
  final int? currentDay;
  final int sessionsToday;
  final int sessionsPerDay;
  final int sessionMinutes;
  final bool proofNeededToday;

  /// Proofs already sent for the current day.
  final bool screenshotSent;
  final bool videoSent;
  final int videoMaxSeconds;
  final bool finished;

  /// Why the team refused a recent session, to redo it.
  final String? lastRefusal;

  /// The session under way, if the timer is running.
  final DateTime? runningSince;
  final String? runningId;

  factory Warmup.fromJson(Map<String, dynamic> j) {
    final running = j['running'] as Map<String, dynamic>?;
    return Warmup(
      days: [
        for (final d in j['days'] as List? ?? [])
          WarmupDay.fromJson(d as Map<String, dynamic>),
      ],
      completedDays: j['completedDays'] as int,
      totalDays: j['totalDays'] as int,
      currentDay: j['currentDay'] as int?,
      sessionsToday: j['sessionsToday'] as int,
      sessionsPerDay: j['sessionsPerDay'] as int,
      sessionMinutes: j['sessionMinutes'] as int,
      proofNeededToday: j['proofNeededToday'] as bool? ?? false,
      screenshotSent: j['screenshotSent'] as bool? ?? false,
      videoSent: j['videoSent'] as bool? ?? false,
      videoMaxSeconds: j['videoMaxSeconds'] as int? ?? 30,
      finished: j['finished'] as bool? ?? false,
      lastRefusal: j['lastRefusal'] as String?,
      runningId: running?['id'] as String?,
      runningSince: running == null
          ? null
          : DateTime.parse(running['startedAt'] as String).toLocal(),
    );
  }
}

/// An account the creator holds or is opening for a brand.
class BrandAccount {
  const BrandAccount({
    required this.id,
    required this.brandName,
    required this.network,
    required this.status,
    required this.steps,
    required this.pay,
    required this.earned,
    this.earnedTotal = 0,
    this.city,
    this.statusReason,
    this.profileUrl,
    this.photoUrl,
    this.inviteUrl,
    this.warmup,
  });
  final String id;
  final String brandName;
  final String network;
  final String? city;
  final String status;
  final String? statusReason;
  final String? profileUrl;

  /// Path of the profile photo given by the brand, read with the token.
  final String? photoUrl;

  /// Invitation link when the brand owns the account (Business Center, Meta).
  final String? inviteUrl;
  final List<GuidedStep> steps;
  final MissionPay pay;

  /// Creation and warm-up pay, out of pay.total.
  final int earned;

  /// Everything the account paid, posts and bonuses included.
  final int earnedTotal;
  final Warmup? warmup;

  String get statusLabel => brandAccountStatusLabels[status] ?? status;
  bool get toCreate => status == 'ASSIGNED' || status == 'CREATING';

  /// Sent back by the team with what to fix.
  bool get needsFix => status == 'CREATING' && statusReason != null;

  factory BrandAccount.fromJson(Map<String, dynamic> j) => BrandAccount(
    id: j['id'] as String,
    brandName: j['brandName'] as String,
    network: j['network'] as String,
    city: j['city'] as String?,
    status: j['status'] as String,
    statusReason: j['statusReason'] as String?,
    profileUrl: j['profileUrl'] as String?,
    photoUrl: j['photoUrl'] as String?,
    inviteUrl: j['inviteUrl'] as String?,
    steps: [
      for (final s in j['steps'] as List? ?? [])
        GuidedStep.fromJson(s as Map<String, dynamic>),
    ],
    pay: MissionPay.fromJson(j['pay'] as Map<String, dynamic>),
    earned: j['earned'] as int? ?? 0,
    earnedTotal: j['earnedTotal'] as int? ?? (j['earned'] as int? ?? 0),
    warmup: j['warmup'] == null
        ? null
        : Warmup.fromJson(j['warmup'] as Map<String, dynamic>),
  );
}

class BrandMissionsHome {
  const BrandMissionsHome({required this.missions, required this.mine});
  final List<BrandMission> missions;
  final List<BrandAccount> mine;

  factory BrandMissionsHome.fromJson(Map<String, dynamic> j) =>
      BrandMissionsHome(
        missions: [
          for (final m in j['missions'] as List? ?? [])
            BrandMission.fromJson(m as Map<String, dynamic>),
        ],
        mine: [
          for (final a in j['mine'] as List? ?? [])
            BrandAccount.fromJson(a as Map<String, dynamic>),
        ],
      );
}
