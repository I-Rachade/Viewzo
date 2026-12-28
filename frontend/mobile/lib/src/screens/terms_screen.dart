import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api_client.dart';
import '../ui/widgets.dart';
import 'auth_widgets.dart';

/// Opens a page of the site, e.g. `/conditions`, in the browser.
Future<void> openSite(String path) =>
    launchUrl(Uri.parse('$siteUrl$path'), mode: LaunchMode.externalApplication);

/// "J'ai 18 ans ou plus et j'accepte les conditions", at sign-up and once for
/// older accounts.
class TermsCheck extends StatefulWidget {
  const TermsCheck({super.key, required this.value, required this.onChanged});
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  State<TermsCheck> createState() => _TermsCheckState();
}

class _TermsCheckState extends State<TermsCheck> {
  final _terms = TapGestureRecognizer()..onTap = () => openSite('/conditions');
  final _privacy = TapGestureRecognizer()
    ..onTap = () => openSite('/confidentialite');

  @override
  void dispose() {
    _terms.dispose();
    _privacy.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final link = TextStyle(
      color: theme.colorScheme.primary,
      fontWeight: FontWeight.w700,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 10,
      children: [
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => widget.onChanged(!widget.value),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 10,
            children: [
              ShadCheckbox(
                key: const Key('terms'),
                value: widget.value,
                size: 20,
                onChanged: widget.onChanged,
              ),
              Expanded(
                child: Text.rich(
                  TextSpan(
                    text: 'J’ai 18 ans ou plus et j’accepte les ',
                    children: [
                      TextSpan(
                        text: 'conditions',
                        style: link,
                        recognizer: _terms,
                      ),
                    ],
                  ),
                  style: theme.textTheme.small.copyWith(height: 1.4),
                ),
              ),
            ],
          ),
        ),
        Text.rich(
          TextSpan(
            text: 'Ce que Viewzo garde sur toi est écrit dans la page ',
            children: [
              TextSpan(
                text: 'Confidentialité',
                style: link,
                recognizer: _privacy,
              ),
              const TextSpan(text: '.'),
            ],
          ),
          style: theme.textTheme.muted.copyWith(fontSize: 13),
        ),
      ],
    );
  }
}

/// Shown once instead of the app: accounts from before the terms, or after a
/// new version of them.
class TermsScreen extends StatefulWidget {
  const TermsScreen({
    super.key,
    required this.api,
    required this.onAccepted,
    required this.onDelete,
    required this.onLogout,
  });
  final ApiClient api;
  final ValueChanged<UserView> onAccepted;
  final VoidCallback onDelete;
  final VoidCallback onLogout;

  @override
  State<TermsScreen> createState() => _TermsScreenState();
}

class _TermsScreenState extends State<TermsScreen>
    with CodeFormState<TermsScreen> {
  bool _checked = false;

  Future<void> _accept() =>
      run(() async => widget.onAccepted(await widget.api.acceptTerms()));

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Avant de continuer')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(24, 16, 24, 32),
        children: [
          Text(
            'Viewzo a des conditions d’utilisation. Lis-les et donne ton '
            'accord pour continuer.',
            style: theme.textTheme.p,
          ),
          const SizedBox(height: 24),
          TermsCheck(
            value: _checked,
            onChanged: (v) => setState(() => _checked = v),
          ),
          const SizedBox(height: 24),
          Pressable(
            child: ShadButton(
              size: ShadButtonSize.lg,
              width: double.infinity,
              enabled: _checked && !busy,
              onPressed: _checked && !busy ? _accept : null,
              child: const Text('Continuer'),
            ),
          ),
          errorText(),
          const SizedBox(height: 12),
          ShadButton.ghost(
            width: double.infinity,
            onPressed: widget.onLogout,
            child: const Text('Se déconnecter'),
          ),
          ShadButton.ghost(
            width: double.infinity,
            foregroundColor: theme.colorScheme.destructive,
            onPressed: widget.onDelete,
            child: const Text('Supprimer mon compte'),
          ),
        ],
      ),
    );
  }
}
