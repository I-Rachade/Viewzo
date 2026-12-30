import 'auth_widgets.dart';

import 'package:flutter/material.dart';

import '../api_client.dart';
import '../features.dart';
import '../store.dart';
import '../ui/country_select.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

import 'package:shadcn_ui/shadcn_ui.dart';

import 'posts_screen.dart' show SendState;
import 'video_studio_screen.dart';
import 'welcome_widgets.dart' show showNumber;

/// Who the person is, and every setting that is not a daily task.
class ProfileTab extends StatefulWidget {
  const ProfileTab({
    super.key,
    required this.store,
    required this.onDelete,
    required this.onLogout,
  });
  final AppStore store;
  final VoidCallback onDelete;
  final VoidCallback onLogout;

  @override
  State<ProfileTab> createState() => _ProfileTabState();
}

class _ProfileTabState extends State<ProfileTab> {
  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.money.ensure();
  }

  Future<void> _refresh() async {
    try {
      store.setUser(await store.api.me());
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    }
  }

  Future<void> _activate(ProfileType type) async {
    final advertiser = type == ProfileType.advertiser;
    if (!await confirm(
      context,
      title: advertiser
          ? 'Ajouter un profil annonceur ?'
          : 'Ajouter un profil créateur ?',
      text: advertiser
          ? 'Tu pourras lancer des campagnes et ouvrir ta boutique. Ton '
                'profil actuel reste le même.'
          : 'Tu pourras publier pour des marques et être payé à la vue. Ton '
                'profil actuel reste le même.',
      yes: 'Ajouter',
    )) {
      return;
    }
    try {
      store.setUser(await store.api.activateProfile(type));
      store.refreshTodo();
      store.setMode(advertiser ? Mode.advertiser : Mode.creator);
      store.go('/dashboard');
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([store, store.money]),
    builder: (context, _) {
      final user = store.user;
      final creator = store.has(ProfileType.creator);
      final advertiser = store.has(ProfileType.advertiser);
      final asCreator = store.mode == Mode.creator;
      return TabPage(
        onRefresh: _refresh,
        head: const TabHead('Profil'),
        children: [
          _Head(store: store),
          if (creator && advertiser)
            Padding(
              padding: const EdgeInsets.only(bottom: 14),
              child: ModeSwitch(
                mode: store.mode,
                onChanged: (mode) {
                  store.setMode(mode);
                  store.go('/dashboard');
                },
              ),
            ),
          if (creator || advertiser)
            RowPanel(
              children: [
                if (asCreator && creator) ...[
                  RowItem(
                    icon: LucideIcons.atSign,
                    title: 'Mes comptes',
                    onTap: () => store.go('/comptes'),
                  ),
                  RowItem(
                    icon: LucideIcons.video,
                    title: 'Mes compétences',
                    onTap: () => store.go('/competences'),
                  ),
                  // Hidden while creators add their accounts by hand.
                  if (oauthConnections)
                    RowItem(
                      icon: LucideIcons.link,
                      title: 'Comptes connectés',
                      onTap: () => store.go('/connexions'),
                    ),
                ],
                RowItem(
                  icon: LucideIcons.shieldCheck,
                  tone: store.verified ? PillTone.paid : PillTone.violet,
                  title: 'Identité',
                  subtitle: store.verified
                      ? null
                      : 'Pièce et selfie, pour retirer ton argent',
                  trailing: store.verified
                      ? const Pill('Niveau 2', tone: PillTone.paid)
                      : null,
                  onTap: () => store.go('/identite'),
                ),
              ],
            ),
          if (store.marketOn ||
              store.studioOn ||
              (advertiser && store.brandAccountsOn) ||
              !creator ||
              !advertiser)
            RowPanel(
              children: [
                if (advertiser && store.brandAccountsOn)
                  RowItem(
                    icon: LucideIcons.users,
                    title: 'Comptes marque',
                    subtitle: 'Suivi des commandes et factures',
                    onTap: () => store.go('/comptes-marque/commandes'),
                  ),
                if (store.marketOn)
                  RowItem(
                    icon: LucideIcons.shoppingBag,
                    title: 'Le Marché',
                    onTap: () => store.go('/marche'),
                  ),
                if (store.studioOn)
                  RowItem(
                    icon: LucideIcons.film,
                    title: 'Studio vidéo',
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => VideoStudioScreen(store: store),
                      ),
                    ),
                  ),
                if (!creator)
                  RowItem(
                    icon: LucideIcons.sparkles,
                    title: 'Ajouter un profil créateur',
                    onTap: () => _activate(ProfileType.creator),
                  ),
                if (!advertiser)
                  RowItem(
                    icon: LucideIcons.megaphone,
                    title: 'Ajouter un profil annonceur',
                    onTap: () => _activate(ProfileType.advertiser),
                  ),
              ],
            ),
          RowPanel(
            children: [
              RowItem(
                icon: LucideIcons.userRound,
                title: 'Mes informations',
                subtitle: user.pendingEmail != null && user.email == null
                    ? 'E-mail à confirmer'
                    : null,
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => InfoScreen(store: store)),
                ),
              ),
              RowItem(
                icon: LucideIcons.bell,
                title: 'Notifications',
                onTap: () => store.go('/notifications'),
              ),
              const RowItem(
                icon: LucideIcons.globe,
                title: 'Langue',
                trailing: Hint('Français'),
              ),
              RowItem(
                icon: LucideIcons.circleQuestionMark,
                title: 'Aide',
                onTap: () => store.go('/aide'),
              ),
              RowItem(
                icon: LucideIcons.fileText,
                title: 'Conditions',
                onTap: () => openSite('/conditions'),
              ),
              RowItem(
                icon: LucideIcons.lock,
                title: 'Confidentialité',
                onTap: () => openSite('/confidentialite'),
              ),
            ],
          ),
          RowPanel(
            children: [
              RowItem(
                icon: LucideIcons.download,
                title: 'Télécharger mes données',
                subtitle: 'Depuis ton profil sur viewzo.app',
                onTap: () => openSite('/profil'),
              ),
              RowItem(
                icon: LucideIcons.logOut,
                tone: PillTone.neutral,
                title: 'Se déconnecter',
                onTap: widget.onLogout,
              ),
              RowItem(
                icon: LucideIcons.trash2,
                tone: PillTone.refused,
                title: 'Supprimer mon compte',
                onTap: widget.onDelete,
              ),
            ],
          ),
        ],
      );
    },
  );
}

class _Head extends StatelessWidget {
  const _Head({required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final user = store.user;
    // The name on the checked ID, else what they gave.
    final name =
        store.money.value?.wallet.verifiedName ??
        user.firstName ??
        'Ton compte';
    final letters = name
        .split(RegExp(r'\s+'))
        .where((w) => w.isNotEmpty)
        .take(2)
        .map((w) => w[0].toUpperCase())
        .join();
    final role = store.mode == Mode.advertiser
        ? 'Annonceur'
        : store.has(ProfileType.creator)
        ? 'Créateur'
        : 'Inscrit';
    return Padding(
      padding: const EdgeInsets.only(bottom: 18),
      child: Row(
        spacing: 14,
        children: [
          ExcludeSemantics(
            child: Container(
              width: 56,
              height: 56,
              alignment: Alignment.center,
              decoration: const BoxDecoration(
                shape: BoxShape.circle,
                gradient: LinearGradient(
                  colors: [VzColors.violet, VzColors.coral],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
              ),
              child: Text(
                letters,
                textScaler: TextScaler.noScaling,
                style: const TextStyle(
                  fontFamily: 'Sora',
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                  fontSize: 19,
                ),
              ),
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 2,
              children: [
                Text(name, style: ShadTheme.of(context).textTheme.h4),
                Hint(
                  '$role · n° ${count(user.priorityRank)} '
                  '${inCountry(user.country)}',
                ),
              ],
            ),
          ),
          if (user.isFounder) const Pill('Fondateur'),
        ],
      ),
    );
  }
}

/// "Créateur | Annonceur", for people who have both profiles.
class ModeSwitch extends StatelessWidget {
  const ModeSwitch({super.key, required this.mode, required this.onChanged});
  final Mode mode;
  final ValueChanged<Mode> onChanged;

  @override
  Widget build(BuildContext context) => Segments<Mode>(
    options: const [
      (Mode.creator, 'Créateur', 0),
      (Mode.advertiser, 'Annonceur', 0),
    ],
    value: mode,
    onChanged: onChanged,
  );
}

/// The name, the ways to sign in and the password.
class InfoScreen extends StatelessWidget {
  const InfoScreen({super.key, required this.store});
  final AppStore store;

  Future<void> _edit(BuildContext context, String title, Widget form) async {
    final done = await openSheet<String>(context, title: title, child: form);
    if (done != null && context.mounted) showVzToast(context, done);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Mes informations')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final user = store.user;
          Widget action(String label) => Text(
            label,
            style: TextStyle(
              color: ShadTheme.of(context).colorScheme.primary,
              fontWeight: FontWeight.w700,
              fontSize: 14,
            ),
          );
          return ListView(
            padding: pagePadding,
            children: [
              RowPanel(
                children: [
                  RowItem(
                    icon: LucideIcons.userRound,
                    title: 'Prénom',
                    subtitle: user.firstName ?? 'Non renseigné',
                    trailing: action(
                      user.firstName == null ? 'Ajouter' : 'Changer',
                    ),
                    onTap: () => _edit(
                      context,
                      'Ton prénom',
                      _FirstNameForm(store: store),
                    ),
                  ),
                  RowItem(
                    icon: LucideIcons.phone,
                    title: 'Numéro',
                    subtitle: user.phone == null
                        ? 'Non renseigné'
                        : showNumber(user.phone!),
                    trailing: action(
                      user.phone == null ? 'Ajouter' : 'Changer',
                    ),
                    onTap: () => _edit(
                      context,
                      user.phone == null
                          ? 'Ajouter un numéro'
                          : 'Nouveau numéro',
                      _ContactForm(store: store, kind: IdentifierKind.phone),
                    ),
                  ),
                  RowItem(
                    icon: LucideIcons.mail,
                    title: 'E-mail',
                    subtitle:
                        user.email ??
                        (user.pendingEmail == null
                            ? 'Non renseigné'
                            : '${user.pendingEmail} (à confirmer)'),
                    trailing: action(
                      user.email != null
                          ? 'Changer'
                          : user.pendingEmail != null
                          ? 'Confirmer'
                          : 'Ajouter',
                    ),
                    onTap: () => _edit(
                      context,
                      user.email == null
                          ? 'Ajouter un e-mail'
                          : 'Nouvel e-mail',
                      _ContactForm(store: store, kind: IdentifierKind.email),
                    ),
                  ),
                  if (user.hasPassword)
                    RowItem(
                      icon: LucideIcons.lock,
                      title: 'Mot de passe',
                      subtitle: '••••••••',
                      trailing: action('Changer'),
                      onTap: () => _edit(
                        context,
                        'Changer le mot de passe',
                        _PasswordForm(store: store),
                      ),
                    ),
                ],
              ),
              const Hint(
                'Ton numéro et ton e-mail servent aussi à te connecter.',
                center: true,
              ),
            ],
          );
        },
      ),
    ),
  );
}

class _FirstNameForm extends StatefulWidget {
  const _FirstNameForm({required this.store});
  final AppStore store;

  @override
  State<_FirstNameForm> createState() => _FirstNameFormState();
}

class _FirstNameFormState extends State<_FirstNameForm>
    with CodeFormState<_FirstNameForm> {
  late final _name = TextEditingController(text: widget.store.user.firstName);

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  void _save() {
    final name = _name.text.trim();
    if (name.isEmpty) return;
    run(() async {
      widget.store.setUser(await widget.store.api.setFirstName(name));
      if (mounted) Navigator.pop(context, 'Prénom enregistré');
    });
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      ShadInput(
        key: const Key('firstName'),
        controller: _name,
        autofocus: true,
        maxLength: 40,
        onSubmitted: (_) => _save(),
      ),
      if (error != null) ErrorNote(error),
      VzButton('Enregistrer', busy: busy, onPressed: _save),
    ],
  );
}

/// Sends a code to the new number or e-mail, which counts once it is typed.
class _ContactForm extends StatefulWidget {
  const _ContactForm({required this.store, required this.kind});
  final AppStore store;
  final IdentifierKind kind;

  @override
  State<_ContactForm> createState() => _ContactFormState();
}

class _ContactFormState extends State<_ContactForm>
    with CodeFormState<_ContactForm> {
  // The e-mail typed at sign-up only needs its code.
  late final _identifier = TextEditingController(
    text: _email ? widget.store.user.pendingEmail : null,
  );
  final _code = TextEditingController();

  bool get _email => widget.kind == IdentifierKind.email;
  AppStore get _store => widget.store;

  @override
  void dispose() {
    _identifier.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _request() => run(() async {
    final identifier = _identifier.text.trim();
    final to = await _store.api.contactRequest(identifier);
    codeSent(to, identifier);
  });

  Future<void> _verify() => run(() async {
    _store.setUser(
      await _store.api.contactVerify(sentInput!, _code.text.trim()),
    );
    if (mounted) {
      Navigator.pop(context, _email ? 'E-mail confirmé' : 'Numéro confirmé');
    }
  });

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 14,
    children: [
      if (sentTo == null) ...[
        Field(
          _email ? 'Adresse e-mail' : 'Numéro de téléphone',
          hint: _email
              ? null
              : 'Un numéro du même pays que ton compte. Il servira aussi à '
                    'te connecter.',
          child: ShadInput(
            key: const Key('contact'),
            controller: _identifier,
            autofocus: true,
            keyboardType: _email
                ? TextInputType.emailAddress
                : TextInputType.phone,
            placeholder: Text(_email ? 'nom@exemple.com' : '+228 90 12 34 56'),
          ),
        ),
        if (error != null) ErrorNote(error),
        VzButton('Recevoir un code', busy: busy, onPressed: _request),
      ] else ...[
        Text('Code envoyé à $sentTo'),
        const Hint(codeHint),
        CodeField(controller: _code),
        if (error != null) ErrorNote(error),
        VzButton('Valider', busy: busy, onPressed: _verify),
        resendButton(_request),
      ],
    ],
  );
}

class _PasswordForm extends StatefulWidget {
  const _PasswordForm({required this.store});
  final AppStore store;

  @override
  State<_PasswordForm> createState() => _PasswordFormState();
}

class _PasswordFormState extends State<_PasswordForm> with SendState {
  final _current = TextEditingController();
  final _next = TextEditingController();

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!isValidPassword(_next.text)) {
      setState(() => error = passwordRule);
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.store.api.changePassword(_current.text, _next.text);
      if (mounted) {
        Navigator.pop(
          context,
          'Mot de passe changé. Tes autres appareils sont déconnectés.',
        );
      }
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
      Field(
        'Mot de passe actuel',
        child: ShadInput(
          key: const Key('currentPassword'),
          controller: _current,
          obscureText: true,
          autofillHints: const [AutofillHints.password],
        ),
      ),
      Field(
        'Nouveau mot de passe',
        hint: passwordRule,
        child: ShadInput(
          key: const Key('newPassword'),
          controller: _next,
          obscureText: true,
          autofillHints: const [AutofillHints.newPassword],
        ),
      ),
      if (error != null) ErrorNote(error),
      VzButton('Changer le mot de passe', busy: busy, onPressed: _save),
    ],
  );
}
