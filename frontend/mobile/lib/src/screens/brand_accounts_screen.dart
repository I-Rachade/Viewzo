import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:share_plus/share_plus.dart';

import '../brand_account_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

/// Hands the brand's photo to the phone (save to gallery); replaced in tests.
Future<void> Function(Uint8List bytes, String name) sharePhoto =
    (bytes, name) => SharePlus.instance.share(
      ShareParams(
        files: [XFile.fromData(bytes, mimeType: 'image/jpeg', name: name)],
      ),
    );

/// Picks the "Pour toi" screenshot; replaced in tests.
Future<XFile?> Function() pickFeedScreenshot = () => ImagePicker().pickImage(
  source: ImageSource.gallery,
  maxWidth: 2000,
  imageQuality: 85,
);

/// Picks the short screen recording; replaced in tests.
Future<XFile?> Function(int maxSeconds) pickScreenVideo = (maxSeconds) =>
    ImagePicker().pickVideo(
      source: ImageSource.gallery,
      maxDuration: Duration(seconds: maxSeconds),
    );

String _network(String n) => brandNetworkLabels[n] ?? n;

String _where(String network, String? city) =>
    city == null ? _network(network) : '${_network(network)} · $city';

PillTone _tone(String status) => switch (status) {
  'ACTIVE' => PillTone.paid,
  'FRAGILE' || 'PAUSED' => PillTone.pending,
  'REPLACED' || 'CLOSED' => PillTone.refused,
  'RETURNED' => PillTone.neutral,
  _ => PillTone.violet,
};

/// "Comptes marque": the accounts the creator holds, then the missions open
/// near them with the pay shown before accepting.
class BrandAccountsScreen extends StatefulWidget {
  const BrandAccountsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<BrandAccountsScreen> createState() => _BrandAccountsScreenState();
}

class _BrandAccountsScreenState extends State<BrandAccountsScreen> {
  BrandMissionsHome? _home;
  String? _error;
  String? _accepting;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final home = await store.api.brandMissions();
      if (mounted) {
        setState(() {
          _home = home;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  Future<void> _open(BrandAccount account) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BrandAccountScreen(store: store, accountId: account.id),
      ),
    );
    if (mounted) _load();
  }

  Future<void> _accept(BrandMission m) async {
    if (!await confirm(
      context,
      title: 'Accepter cette mission ?',
      text:
          'Tu gagnes ${formatFcfa(m.pay.creation)} quand le compte est '
          'validé, puis ${formatFcfa(m.pay.warmupDay)} par jour '
          'd’échauffement, soit ${formatFcfa(m.pay.total)}. '
          'Ce montant est garanti dès maintenant.',
      yes: 'Accepter',
    )) {
      return;
    }
    setState(() => _accepting = m.id);
    try {
      final account = await store.api.acceptBrandMission(m.id);
      if (!mounted) return;
      showVzToast(context, 'Mission acceptée : ${formatFcfa(m.pay.total)}');
      await _open(account);
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e), icon: Icons.error);
      _load();
    } finally {
      if (mounted) setState(() => _accepting = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final home = _home;
    return Scaffold(
      appBar: AppBar(title: const Text('Comptes marque')),
      body: home == null
          ? Padding(
              padding: pagePadding,
              child: Waiting(error: _error, onRetry: _load),
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: pagePadding,
                children: [
                  if (_error != null) ErrorNote(_error!),
                  if (home.mine.isNotEmpty) ...[
                    const SectionTitle('Mes comptes marque'),
                    RowPanel(
                      children: [
                        for (final a in home.mine)
                          RowItem(
                            key: Key('account-${a.id}'),
                            icon: LucideIcons.badgeCheck,
                            title: a.brandName,
                            subtitle: _accountLine(a),
                            trailing: Pill(
                              a.statusLabel,
                              tone: _tone(a.status),
                            ),
                            onTap: () => _open(a),
                          ),
                      ],
                    ),
                    const SizedBox(height: 16),
                  ],
                  const SectionTitle('Missions ouvertes'),
                  if (home.missions.isEmpty)
                    const EmptyPanel(
                      icon: LucideIcons.store,
                      title: 'Aucune mission pour l’instant',
                      text:
                          'On te prévient dès qu’une marque cherche quelqu’un '
                          'pour tenir un compte près de chez toi.',
                    ),
                  for (final m in home.missions) ...[
                    _MissionCard(
                      mission: m,
                      busy: _accepting == m.id,
                      onAccept: _accepting == null ? () => _accept(m) : null,
                    ),
                    const SizedBox(height: 12),
                  ],
                ],
              ),
            ),
    );
  }

  String _accountLine(BrandAccount a) {
    final w = a.warmup;
    if (a.status == 'WARMUP' && w != null) {
      return '${_where(a.network, a.city)} · jour '
          '${w.currentDay ?? w.totalDays} sur ${w.totalDays}';
    }
    return _where(a.network, a.city);
  }
}

class _MissionCard extends StatelessWidget {
  const _MissionCard({
    required this.mission,
    required this.busy,
    required this.onAccept,
  });
  final BrandMission mission;
  final bool busy;
  final VoidCallback? onAccept;

  @override
  Widget build(BuildContext context) {
    final m = mission;
    final theme = ShadTheme.of(context);
    return Panel(
      key: Key('mission-${m.id}'),
      title: m.brandName,
      trailing: Text(
        formatFcfa(m.pay.total),
        style: theme.textTheme.large.copyWith(color: moneyColor(context)),
      ),
      children: [
        Text(_where(m.network, m.city), style: theme.textTheme.muted),
        ValueRow(
          m.invite ? 'Accès au compte' : 'Création du compte',
          formatFcfa(m.pay.creation),
        ),
        ValueRow(
          'Échauffement',
          '${formatFcfa(m.pay.warmupDay)} × ${m.pay.warmupDays} jours',
        ),
        ValueRow('Durée', '${m.durationDays} jours'),
        ValueRow(
          'Places',
          m.placesLeft > 0
              ? plural(m.placesLeft, 'place restante', 'places restantes')
              : 'Complet',
        ),
        if (m.invite)
          const Note(
            'La marque possède déjà le compte : tu reçois une invitation au '
            'lieu de le créer.',
            icon: LucideIcons.mailOpen,
          ),
        if (!m.eligible)
          Note(
            m.reasons.join('\n'),
            tone: PillTone.pending,
            title: 'Pas encore pour toi',
          )
        else
          VzButton(
            'Accepter',
            key: Key('accept-${m.id}'),
            kind: ButtonKind.coral,
            busy: busy,
            onPressed: m.placesLeft > 0 ? onAccept : null,
          ),
      ],
    );
  }
}

/// One brand account: the guided creation, then the warm-up with its timer
/// and its proofs, then what it earned.
class BrandAccountScreen extends StatefulWidget {
  const BrandAccountScreen({
    super.key,
    required this.store,
    required this.accountId,
  });
  final AppStore store;
  final String accountId;

  @override
  State<BrandAccountScreen> createState() => _BrandAccountScreenState();
}

class _BrandAccountScreenState extends State<BrandAccountScreen> {
  BrandAccount? _account;
  String? _error;
  bool _busy = false;
  final _link = TextEditingController();
  Timer? _tick;

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _tick?.cancel();
    _link.dispose();
    super.dispose();
  }

  void _show(BrandAccount a) {
    _account = a;
    _error = null;
    _tick?.cancel();
    // The timer on screen moves every second while a session runs.
    if (a.warmup?.runningSince != null) {
      _tick = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    }
  }

  Future<void> _load() async {
    try {
      final a = await store.api.brandAccount(widget.accountId);
      if (mounted) setState(() => _show(a));
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  Future<void> _do(Future<BrandAccount> Function() action, String done) async {
    setState(() => _busy = true);
    try {
      final a = await action();
      if (!mounted) return;
      setState(() => _show(a));
      showVzToast(context, done);
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e), icon: Icons.error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendLink() async {
    final url = _link.text.trim();
    if (url.isEmpty) return;
    await _do(
      () => store.api.sendBrandProfile(widget.accountId, url),
      'Lien envoyé : l’équipe vérifie le profil',
    );
  }

  Future<void> _savePhoto(BrandAccount a) async {
    try {
      final bytes = await store.api.brandPhoto(a.id);
      await sharePhoto(Uint8List.fromList(bytes), 'photo-${a.brandName}.jpg');
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e), icon: Icons.error);
    }
  }

  Future<void> _proof({required bool video}) async {
    final w = _account!.warmup!;
    final file = video
        ? await pickScreenVideo(w.videoMaxSeconds)
        : await pickFeedScreenshot();
    if (file == null) return;
    final bytes = await file.readAsBytes();
    await _do(
      () => store.api.sendWarmupProof(
        widget.accountId,
        video: video,
        bytes: bytes,
        filename: file.name,
      ),
      video ? 'Vidéo envoyée' : 'Capture envoyée',
    );
  }

  @override
  Widget build(BuildContext context) {
    final a = _account;
    return Scaffold(
      appBar: AppBar(title: Text(a?.brandName ?? 'Compte marque')),
      body: a == null
          ? Padding(
              padding: pagePadding,
              child: Waiting(error: _error, onRetry: _load),
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: pagePadding,
                children: [
                  _head(a),
                  const SizedBox(height: 12),
                  if (a.statusReason != null &&
                      (a.needsFix ||
                          a.status == 'FRAGILE' ||
                          a.status == 'PAUSED'))
                    Note(
                      a.statusReason!,
                      tone: PillTone.pending,
                      title: a.needsFix ? 'À corriger' : a.statusLabel,
                      margin: const EdgeInsets.only(bottom: 12),
                    ),
                  if (a.toCreate) a.inviteUrl != null ? _invite(a) : _guide(a),
                  if (a.status == 'PROFILE_REVIEW')
                    const Note(
                      'L’équipe vérifie le nom, la bio et ton code VZ, '
                      'en général sous 48 heures. L’échauffement commence '
                      'ensuite.',
                      icon: LucideIcons.hourglass,
                    ),
                  if (a.warmup != null) _warmup(a, a.warmup!),
                ],
              ),
            ),
    );
  }

  Widget _head(BrandAccount a) => Panel(
    title: _where(a.network, a.city),
    trailing: Pill(a.statusLabel, tone: _tone(a.status)),
    children: [
      ValueRow(
        'Création et échauffement',
        '${formatFcfa(a.earned)} sur ${formatFcfa(a.pay.total)}',
        color: moneyColor(context),
      ),
      Meter(
        a.pay.total == 0 ? 0 : (a.earned / a.pay.total).clamp(0, 1).toDouble(),
        label: 'Paie de la mission',
      ),
      if (a.earnedTotal > a.earned) ...[
        ValueRow(
          'Publications et bonus',
          formatFcfa(a.earnedTotal - a.earned),
          color: moneyColor(context),
        ),
        ValueRow(
          'Total gagné',
          formatFcfa(a.earnedTotal),
          color: moneyColor(context),
        ),
      ],
      if (a.profileUrl != null)
        VzLink('Ouvrir le compte', onTap: () => openLink(a.profileUrl!)),
    ],
  );

  Widget _guide(BrandAccount a) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const SectionTitle('Créer le compte'),
      RowPanel(
        children: [
          for (final (i, s) in a.steps.indexed) ...[
            StepRow(number: i + 1, title: s.title, hint: s.body),
            if (s.copy != null)
              CopyRow(text: s.copy!, hint: 'Touche pour copier'),
            if (s.key == 'PHOTO' && a.photoUrl != null)
              VzLink('Enregistrer la photo', onTap: () => _savePhoto(a)),
          ],
        ],
      ),
      const SizedBox(height: 12),
      Panel(
        children: [
          Field(
            'Lien du compte créé',
            hint: 'Par exemple https://www.tiktok.com/@kiosque.lome',
            child: ShadInput(
              key: const Key('profile-link'),
              controller: _link,
              keyboardType: TextInputType.url,
              placeholder: const Text('https://'),
            ),
          ),
          VzButton(
            'Envoyer pour vérification',
            key: const Key('send-profile'),
            busy: _busy,
            onPressed: _busy ? null : _sendLink,
          ),
        ],
      ),
    ],
  );

  Widget _invite(BrandAccount a) => Panel(
    title: 'Accepter l’invitation',
    children: [
      Text(
        '${a.brandName} possède déjà ce compte. Accepte l’invitation, puis '
        'colle ici le lien du compte.',
      ),
      VzButton(
        'Ouvrir l’invitation',
        kind: ButtonKind.outline,
        onPressed: () => openLink(a.inviteUrl!),
      ),
      ShadInput(
        key: const Key('profile-link'),
        controller: _link,
        keyboardType: TextInputType.url,
        placeholder: const Text('https://'),
      ),
      VzButton(
        'Envoyer pour vérification',
        key: const Key('send-profile'),
        busy: _busy,
        onPressed: _busy ? null : _sendLink,
      ),
    ],
  );

  Widget _warmup(BrandAccount a, Warmup w) {
    final since = w.runningSince;
    final elapsed = since == null ? null : DateTime.now().difference(since);
    final minutes = elapsed?.inMinutes ?? 0;
    final theme = ShadTheme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionTitle(
          'Échauffement',
          trailing: Text(
            w.finished ? 'Terminé' : 'jour ${w.currentDay} sur ${w.totalDays}',
            style: theme.textTheme.muted,
          ),
        ),
        Panel(
          children: [
            _Days(days: w.days, total: w.totalDays),
            if (w.lastRefusal != null)
              Note(w.lastRefusal!, tone: PillTone.pending, title: 'À refaire'),
            if (!w.finished) ...[
              Text(
                '${w.sessionsPerDay} sessions de ${w.sessionMinutes} minutes '
                'par jour : fais défiler, regarde et suis des comptes de la '
                'niche, à la main. Une session de moins de '
                '${w.sessionMinutes} minutes ne compte pas.',
                style: theme.textTheme.muted,
              ),
              ValueRow(
                'Aujourd’hui',
                '${w.sessionsToday} sur ${w.sessionsPerDay} sessions',
              ),
              if (elapsed != null) ...[
                Center(
                  child: Text(
                    _clock(elapsed),
                    key: const Key('session-clock'),
                    style: theme.textTheme.h1,
                  ),
                ),
                if (minutes < w.sessionMinutes)
                  Text(
                    'Encore ${w.sessionMinutes - minutes} min pour que la '
                    'session compte.',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.muted,
                  ),
                VzButton(
                  'Terminer la session',
                  key: const Key('stop-session'),
                  busy: _busy,
                  onPressed: _busy
                      ? null
                      : () => _do(
                          () => store.api.stopWarmupSession(a.id, w.runningId!),
                          minutes >= w.sessionMinutes
                              ? 'Session comptée'
                              : 'Session trop courte : elle ne compte pas',
                        ),
                ),
              ] else if (w.sessionsToday < w.sessionsPerDay)
                VzButton(
                  'Commencer une session',
                  key: const Key('start-session'),
                  kind: ButtonKind.coral,
                  busy: _busy,
                  onPressed: _busy
                      ? null
                      : () => _do(
                          () => store.api.startWarmupSession(a.id),
                          'Session commencée',
                        ),
                ),
            ],
          ],
        ),
        if (w.proofNeededToday) ...[
          const SizedBox(height: 12),
          Panel(
            title: 'Preuves du jour ${w.currentDay}',
            children: [
              Text(
                'Envoie une capture de ton fil « Pour toi » et une vidéo '
                'd’écran de ${w.videoMaxSeconds} secondes au plus. Seule '
                'l’équipe les voit ; la vidéo est effacée après 90 jours.',
                style: theme.textTheme.muted,
              ),
              VzButton(
                w.screenshotSent ? 'Capture envoyée' : 'Envoyer la capture',
                key: const Key('send-screenshot'),
                kind: w.screenshotSent ? ButtonKind.green : ButtonKind.outline,
                icon: LucideIcons.image,
                onPressed: _busy || w.screenshotSent
                    ? null
                    : () => _proof(video: false),
              ),
              VzButton(
                w.videoSent ? 'Vidéo envoyée' : 'Envoyer la vidéo d’écran',
                key: const Key('send-video'),
                kind: w.videoSent ? ButtonKind.green : ButtonKind.outline,
                icon: LucideIcons.video,
                onPressed: _busy || w.videoSent
                    ? null
                    : () => _proof(video: true),
              ),
            ],
          ),
        ],
        if (w.finished)
          const Note(
            'Échauffement terminé. L’équipe le valide, puis les premières '
            'publications arrivent.',
            tone: PillTone.paid,
            icon: LucideIcons.partyPopper,
            margin: EdgeInsets.only(top: 12),
          ),
      ],
    );
  }
}

String _clock(Duration d) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.inMinutes)}:${two(d.inSeconds % 60)}';
}

/// Seven dots: done, missed, today, still to come.
class _Days extends StatelessWidget {
  const _Days({required this.days, required this.total});
  final List<WarmupDay> days;
  final int total;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final done = days.where((d) => d.status == 'DONE').length;
    final missed = days.where((d) => d.status == 'MISSED').length;
    final (green, onGreen) = toneColors(context, PillTone.paid);
    final (orange, _) = toneColors(context, PillTone.pending);
    return Semantics(
      label:
          '$done jours faits sur $total'
          '${missed > 0 ? ', ${plural(missed, 'jour manqué', 'jours manqués')}' : ''}',
      child: ExcludeSemantics(
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final d in days.where((d) => d.status != 'IN_PROGRESS'))
              _dot(
                d.status == 'DONE' ? green : orange,
                d.status == 'DONE' ? onGreen : colors.foreground,
                d.status == 'DONE' ? '${d.warmupDay}' : '–',
              ),
            for (var i = done + 1; i <= total; i++)
              _dot(
                i == done + 1 ? colors.primary : colors.muted,
                i == done + 1
                    ? colors.primaryForeground
                    : colors.mutedForeground,
                '$i',
              ),
          ],
        ),
      ),
    );
  }

  Widget _dot(Color bg, Color fg, String text) => Container(
    width: 34,
    height: 34,
    alignment: Alignment.center,
    decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
    child: Text(
      text,
      style: TextStyle(color: fg, fontWeight: FontWeight.w700, fontSize: 13),
    ),
  );
}
