import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../session.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'auth_widgets.dart';
import 'forgot_password_screen.dart';
import 'terms_screen.dart';
import 'welcome_screen.dart';

/// "Supprimer mon compte": what to finish first, or what is erased and the
/// password to confirm.
class DeleteAccountScreen extends StatefulWidget {
  const DeleteAccountScreen({
    super.key,
    required this.session,
    required this.user,
  });
  final Session session;
  final UserView user;

  @override
  State<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends State<DeleteAccountScreen>
    with CodeFormState<DeleteAccountScreen> {
  final _password = TextEditingController();
  AccountDeletion? _state;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() => run(() async {
    final state = await widget.session.api.accountDeletion();
    if (mounted) setState(() => _state = state);
  });

  Future<void> _delete() => run(() async {
    await widget.session.api.deleteAccount(_password.text);
    await widget.session.clear();
    if (!mounted) return;
    showVzToast(context, 'Ton compte est supprimé');
    Navigator.of(context).pushAndRemoveUntil(
      MaterialPageRoute(builder: (_) => WelcomeScreen(session: widget.session)),
      (_) => false,
    );
  });

  void _setPassword() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => ForgotPasswordScreen(
          session: widget.session,
          initialIdentifier: widget.user.phone ?? widget.user.email,
          title: 'Définis ton mot de passe',
        ),
      ),
    );
  }

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final state = _state;
    return Scaffold(
      appBar: AppBar(title: const Text('Supprimer mon compte')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(24, 16, 24, 32),
        children: [
          if (state == null) ...[
            if (busy) const Center(child: CircularProgressIndicator()),
            if (!busy)
              ShadButton.outline(
                onPressed: _load,
                child: const Text('Réessayer'),
              ),
          ] else if (state.blockers.isNotEmpty)
            ..._blocked(state)
          else
            ..._confirm(state),
          errorText(),
        ],
      ),
    );
  }

  List<Widget> _blocked(AccountDeletion state) {
    final theme = ShadTheme.of(context);
    return [
      Text(
        'Avant de supprimer ton compte',
        style: theme.textTheme.h4.copyWith(fontWeight: FontWeight.w700),
      ),
      const SizedBox(height: 16),
      for (final message in state.blockers)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 10,
            children: [
              Icon(
                LucideIcons.circleAlert,
                size: 20,
                color: theme.colorScheme.mutedForeground,
              ),
              Expanded(child: Text(message, style: theme.textTheme.p)),
            ],
          ),
        ),
      const SizedBox(height: 12),
      ShadButton.outline(
        width: double.infinity,
        enabled: !busy,
        onPressed: busy ? null : _load,
        child: const Text('Vérifier à nouveau'),
      ),
    ];
  }

  List<Widget> _confirm(AccountDeletion state) {
    final theme = ShadTheme.of(context);
    final ready = _password.text.isNotEmpty && !busy;
    return [
      Text(
        'Supprimer ton compte pour toujours ?',
        style: theme.textTheme.h4.copyWith(fontWeight: FontWeight.w700),
      ),
      const SizedBox(height: 12),
      Text(
        'Ton nom, ton numéro, ton e-mail, tes réseaux, tes captures, tes '
        'fichiers et ta boutique sont effacés tout de suite. Personne ne '
        'pourra les remettre. Tes paiements restent pour la comptabilité.',
        style: theme.textTheme.p,
      ),
      if (state.forfeited > 0) ...[
        const SizedBox(height: 12),
        Text(
          'Il te reste ${formatFcfa(state.forfeited)}, moins que le retrait '
          'minimum : cette somme est perdue avec le compte.',
          style: theme.textTheme.p.copyWith(fontWeight: FontWeight.w600),
        ),
      ],
      const SizedBox(height: 8),
      Align(
        alignment: Alignment.centerLeft,
        child: ShadButton.link(
          padding: EdgeInsets.zero,
          onPressed: () => openSite('/confidentialite'),
          child: const Text('Ce que Viewzo garde'),
        ),
      ),
      const SizedBox(height: 16),
      if (widget.user.hasPassword) ...[
        PasswordField(
          key: const Key('password'),
          controller: _password,
          label: 'Ton mot de passe, pour confirmer',
          onChanged: (_) => setState(() {}),
        ),
        const SizedBox(height: 24),
        Pressable(
          child: ShadButton.destructive(
            key: const Key('delete'),
            size: ShadButtonSize.lg,
            width: double.infinity,
            enabled: ready,
            onPressed: ready ? _delete : null,
            child: const Text('Supprimer mon compte'),
          ),
        ),
      ] else ...[
        Text(
          'Pour confirmer que c’est toi, définis d’abord un mot de passe.',
          style: theme.textTheme.p,
        ),
        const SizedBox(height: 16),
        ShadButton(
          size: ShadButtonSize.lg,
          width: double.infinity,
          onPressed: _setPassword,
          child: const Text('Définir mon mot de passe'),
        ),
      ],
      const SizedBox(height: 8),
      ShadButton.ghost(
        width: double.infinity,
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('Garder mon compte'),
      ),
    ];
  }
}
