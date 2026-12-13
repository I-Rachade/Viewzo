import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../session.dart';
import '../ui/country_select.dart';
import '../ui/widgets.dart';
import 'auth_widgets.dart';
import 'forgot_password_screen.dart';
import 'login_screen.dart';
import 'welcome_widgets.dart';

enum _Step { phone, login, details, code, password, google }

const _titles = {
  _Step.phone: 'Bienvenue',
  _Step.login: 'Connexion',
  _Step.details: 'Créer ton compte',
  _Step.code: 'Vérification',
  _Step.password: 'Ton mot de passe',
  _Step.google: 'Créer ton compte',
};

/// The way in: the phone number first. A known number logs in with its
/// password; a new one gives its profile, first name and e-mail, proves the
/// number with an SMS code and sets a password. Google is the other way in.
class WelcomeScreen extends StatefulWidget {
  const WelcomeScreen({super.key, required this.session, this.google});
  final Session session;

  /// A Google sign-up started on the login screen continues here.
  final GoogleSignup? google;

  @override
  State<WelcomeScreen> createState() => _WelcomeScreenState();
}

class _WelcomeScreenState extends State<WelcomeScreen>
    with CodeFormState<WelcomeScreen> {
  final _number = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  final _firstName = TextEditingController();
  final _email = TextEditingController();
  final _code = TextEditingController();
  var _step = _Step.phone;
  var _country = 'TG';
  String _phone = '';
  ProfileType? _role;
  String? _ticket;
  GoogleSignup? _google;

  ApiClient get _api => widget.session.api;

  @override
  void initState() {
    super.initState();
    final google = widget.google;
    if (google != null) _startGoogle(google);
  }

  void _goTo(_Step step) => setState(() {
    _step = step;
    error = null;
    _password.clear();
    _confirm.clear();
  });

  void _back() {
    switch (_step) {
      case _Step.phone:
        Navigator.of(context).maybePop();
      case _Step.code:
        _goTo(_Step.details);
      case _Step.password:
        _goTo(_ticket == null ? _Step.code : _Step.details);
      default:
        _goTo(_Step.phone);
    }
  }

  void _startGoogle(GoogleSignup signup) {
    _google = signup;
    if (_firstName.text.isEmpty) _firstName.text = signup.firstName ?? '';
    _step = _Step.google;
    error = null;
  }

  Future<void> _checkPhone() => run(() async {
    final res = await _api.phoneCheck(fullNumber(_country, _number.text));
    _phone = res.phone;
    _ticket = null;
    if (!res.exists) {
      _goTo(_Step.details);
      return;
    }
    if (res.hasPassword) {
      _goTo(_Step.login);
      return;
    }
    // Accounts from the code-only login set their password first.
    if (!mounted) return;
    _open(
      ForgotPasswordScreen(
        session: widget.session,
        initialIdentifier: res.phone,
        title: 'Définis ton mot de passe',
      ),
    );
  });

  Future<void> _login() => run(() async {
    final user = await _api.login(_phone, _password.text);
    if (!mounted) return;
    await openHome(context, widget.session, user);
  });

  Future<void> _sendCode() => run(() async {
    final to = await _api.registerStart(_phone);
    codeSent(to, _phone);
    _code.clear();
    _goTo(_Step.code);
  });

  /// The number is already proven when coming back to change the e-mail.
  Future<void> _details() async {
    if (_ticket != null) {
      _goTo(_Step.password);
      return;
    }
    await _sendCode();
  }

  Future<void> _verify() => run(() async {
    _ticket = await _api.registerVerify(_phone, _code.text.trim());
    _goTo(_Step.password);
  });

  Future<void> _create() => run(() async {
    try {
      final user = await _api.registerComplete(
        ticket: _ticket!,
        password: _password.text,
        role: _role!,
        firstName: _firstName.text.trim(),
        email: _email.text.trim(),
      );
      if (!mounted) return;
      await openHome(context, widget.session, user);
    } on ApiException catch (e) {
      // The e-mail belongs to another account: change it, keep the code.
      if (e.statusCode == 409) setState(() => _step = _Step.details);
      rethrow;
    }
  });

  Future<void> _createWithGoogle() => run(() async {
    final user = await _api.registerComplete(
      ticket: _google!.ticket,
      role: _role!,
      firstName: _firstName.text.trim(),
      country: _country,
    );
    if (!mounted) return;
    await openHome(context, widget.session, user);
  });

  Future<void> _signedIn(UserView user) =>
      openHome(context, widget.session, user);

  void _open(Widget screen) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
  }

  @override
  void dispose() {
    for (final c in [_number, _password, _confirm, _firstName, _email, _code]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final canGoBack = _step != _Step.phone || Navigator.of(context).canPop();
    return PopScope(
      canPop: _step == _Step.phone,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(_titles[_step]!),
          leading: canGoBack
              ? Tooltip(
                  message: 'Retour',
                  child: ShadIconButton.ghost(
                    icon: const Icon(LucideIcons.arrowLeft, size: 22),
                    onPressed: _back,
                  ),
                )
              : null,
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(24, 16, 24, 32),
          children: [
            if (_step == _Step.phone) ...[
              FadeSlideIn(
                child: Center(
                  child: VzMark(size: 56, outline: VzMark.outlineFor(context)),
                ),
              ),
              const SizedBox(height: 28),
            ],
            // A new key per step replays the entrance on each step.
            KeyedSubtree(
              key: ValueKey(_step),
              child: FadeSlideIn(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: switch (_step) {
                    _Step.phone => _phoneStep(),
                    _Step.login => _loginStep(),
                    _Step.details => _detailsStep(),
                    _Step.code => _codeStep(),
                    _Step.password => _passwordStep(),
                    _Step.google => _googleStep(),
                  },
                ),
              ),
            ),
            errorText(),
          ],
        ),
      ),
    );
  }

  Widget _primary(String label, {required bool enabled, VoidCallback? onTap}) =>
      Pressable(
        child: ShadButton(
          size: ShadButtonSize.lg,
          width: double.infinity,
          enabled: enabled && !busy,
          onPressed: enabled && !busy ? onTap : null,
          child: Flexible(child: Text(label, overflow: TextOverflow.ellipsis)),
        ),
      );

  Widget _firstNameField() => ShadInputFormField(
    key: const Key('firstName'),
    controller: _firstName,
    label: const Text('Ton prénom'),
    autofillHints: const [AutofillHints.givenName],
    textCapitalization: TextCapitalization.words,
    maxLength: 40,
    onChanged: (_) => setState(() {}),
  );

  List<Widget> _phoneStep() => [
    PhoneInput(
      api: _api,
      country: _country,
      onCountry: (c) => setState(() => _country = c),
      controller: _number,
      onChanged: (_) => setState(() {}),
    ),
    const SizedBox(height: 24),
    _primary(
      'Continuer',
      enabled: _number.text.trim().isNotEmpty,
      onTap: _checkPhone,
    ),
    GoogleButton(
      api: _api,
      onSignedIn: _signedIn,
      onSignup: (signup) => setState(() => _startGoogle(signup)),
      onError: (message) => setState(() => error = message),
    ),
    const SizedBox(height: 12),
    ShadButton.outline(
      size: ShadButtonSize.lg,
      width: double.infinity,
      onPressed: () => _open(
        LoginScreen(session: widget.session, initialKind: IdentifierKind.email),
      ),
      child: const Flexible(
        child: Text(
          "Se connecter avec l'e-mail",
          overflow: TextOverflow.ellipsis,
        ),
      ),
    ),
  ];

  List<Widget> _loginStep() => [
    Recap(text: showNumber(_phone), onChange: () => _goTo(_Step.phone)),
    const SizedBox(height: 20),
    PasswordField(
      key: const Key('password'),
      controller: _password,
      label: 'Mot de passe',
      onChanged: (_) => setState(() {}),
    ),
    const SizedBox(height: 24),
    _primary('Se connecter', enabled: _password.text.isNotEmpty, onTap: _login),
    const SizedBox(height: 8),
    ShadButton.ghost(
      width: double.infinity,
      onPressed: () => _open(
        ForgotPasswordScreen(
          session: widget.session,
          initialIdentifier: _phone,
        ),
      ),
      child: const Flexible(
        child: Text('Mot de passe oublié ?', overflow: TextOverflow.ellipsis),
      ),
    ),
  ];

  List<Widget> _detailsStep() {
    final ready =
        _role != null &&
        _firstName.text.trim().isNotEmpty &&
        _email.text.trim().contains('@');
    return [
      Recap(text: showNumber(_phone), onChange: () => _goTo(_Step.phone)),
      const SizedBox(height: 20),
      RolePicker(value: _role, onChanged: (r) => setState(() => _role = r)),
      const SizedBox(height: 16),
      _firstNameField(),
      const SizedBox(height: 8),
      ShadInputFormField(
        key: const Key('email'),
        controller: _email,
        label: const Text('Ton adresse e-mail'),
        placeholder: const Text('toi@exemple.com'),
        keyboardType: TextInputType.emailAddress,
        autofillHints: const [AutofillHints.email],
        onChanged: (_) => setState(() {}),
      ),
      const SizedBox(height: 24),
      _primary(
        _ticket != null ? 'Continuer' : 'Recevoir le code par SMS',
        enabled: ready && !lockedFor(_phone),
        onTap: _details,
      ),
      if (_ticket == null && lockedFor(_phone)) ...[
        const SizedBox(height: 8),
        ShadButton.ghost(
          width: double.infinity,
          onPressed: () => _goTo(_Step.code),
          child: const Flexible(
            child: Text("J'ai déjà un code", overflow: TextOverflow.ellipsis),
          ),
        ),
      ],
    ];
  }

  List<Widget> _codeStep() {
    final theme = ShadTheme.of(context);
    return [
      Recap(text: showNumber(_phone), onChange: () => _goTo(_Step.details)),
      const SizedBox(height: 20),
      Text(
        'Code envoyé par SMS au ${sentTo ?? showNumber(_phone)}',
        style: theme.textTheme.p.copyWith(fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 6),
      Text(codeHint, style: theme.textTheme.muted.copyWith(fontSize: 13)),
      const SizedBox(height: 20),
      CodeField(controller: _code),
      const SizedBox(height: 24),
      _primary('Valider', enabled: true, onTap: _verify),
      const SizedBox(height: 8),
      resendButton(_sendCode),
    ];
  }

  List<Widget> _passwordStep() => [
    Recap(text: '${showNumber(_phone)} · numéro vérifié'),
    const SizedBox(height: 20),
    NewPasswordFields(
      password: _password,
      confirm: _confirm,
      onChanged: () => setState(() {}),
    ),
    const SizedBox(height: 28),
    _primary(
      'Créer mon compte',
      enabled: NewPasswordFields.valid(_password.text, _confirm.text),
      onTap: _create,
    ),
  ];

  List<Widget> _googleStep() {
    final theme = ShadTheme.of(context);
    return [
      Recap(text: _google!.email, onChange: () => _goTo(_Step.phone)),
      const SizedBox(height: 20),
      RolePicker(value: _role, onChanged: (r) => setState(() => _role = r)),
      const SizedBox(height: 16),
      _firstNameField(),
      const SizedBox(height: 8),
      Text('Pays', style: theme.textTheme.small),
      const SizedBox(height: 8),
      CountrySelect(
        api: _api,
        value: _country,
        onChanged: (c) => setState(() => _country = c),
      ),
      const SizedBox(height: 28),
      _primary(
        'Créer mon compte',
        enabled: _role != null && _firstName.text.trim().isNotEmpty,
        onTap: _createWithGoogle,
      ),
    ];
  }
}
