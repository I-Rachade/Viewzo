import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../calling_codes.dart';
import '../session.dart';
import '../ui/country_select.dart';
import '../ui/widgets.dart';
import 'auth_widgets.dart';
import 'forgot_password_screen.dart';
import 'login_screen.dart';
import 'terms_screen.dart';
import 'welcome_widgets.dart';

enum _Step { phone, login, details, code, password }

const _titles = {
  _Step.phone: 'Bienvenue',
  _Step.login: 'Connexion',
  _Step.details: 'Créer ton compte',
  _Step.code: 'Vérification',
  _Step.password: 'Ton mot de passe',
};

/// The way in: the phone number first. A known number logs in with its
/// password; a new one gives its profile, first name and e-mail, proves the
/// number with an SMS code and sets a password.
class WelcomeScreen extends StatefulWidget {
  const WelcomeScreen({super.key, required this.session});
  final Session session;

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
  bool _terms = false;

  /// The number's country is not open yet ([_closed]), then on its waiting list.
  String? _closed;
  bool _waiting = false;

  ApiClient get _api => widget.session.api;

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

  Future<void> _checkPhone() => run(() async {
    final PhoneCheck res;
    try {
      res = await _api.phoneCheck(fullNumber(_country, _number.text));
    } on ApiException catch (e) {
      if (e.code != 'COUNTRY_NOT_ALLOWED') rethrow;
      setState(() => _closed = _numberCountry());
      return;
    }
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

  /// The country the number belongs to: the chosen one, or the one whose
  /// code starts a number typed with +.
  String _numberCountry() {
    final typed = _number.text.replaceAll(RegExp(r'[\s.-]'), '');
    if (!typed.startsWith('+') && !typed.startsWith('00')) return _country;
    final digits = typed.replaceFirst(RegExp(r'^(\+|00)'), '');
    var best = _country;
    var longest = 0;
    for (final MapEntry(key: code, value: prefix) in callingCodes.entries) {
      if (digits.startsWith(prefix) && prefix.length > longest) {
        best = code;
        longest = prefix.length;
      }
    }
    return best;
  }

  Future<void> _joinWaitlist() => run(() async {
    await _api.joinWaitlist(fullNumber(_country, _number.text));
    setState(() => _waiting = true);
  });

  void _numberChanged() => setState(() {
    _closed = null;
    _waiting = false;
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
          titleSpacing: canGoBack ? null : 24,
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
      onCountry: (c) {
        _country = c;
        _numberChanged();
      },
      controller: _number,
      onChanged: (_) => _numberChanged(),
    ),
    const SizedBox(height: 24),
    if (_closed case final closed?) ...[
      ShadAlert(
        key: const Key('countryClosed'),
        icon: Icon(_waiting ? LucideIcons.circleCheck : LucideIcons.clock),
        description: Text(
          _waiting
              ? 'C’est noté. On te prévient dès que Viewzo ouvre '
                    '${inCountry(closed)}.'
              : 'Viewzo arrive bientôt ${inCountry(closed)}. Nous ouvrons '
                    'pays par pays, en commençant par le Togo. Laisse ton '
                    'numéro : tu seras parmi les premiers prévenus.',
          style: const TextStyle(height: 1.4),
        ),
      ),
      const SizedBox(height: 16),
      if (!_waiting)
        _primary(
          'Me prévenir à l’ouverture',
          enabled: true,
          onTap: _joinWaitlist,
        ),
    ] else
      _primary(
        'Continuer',
        enabled: _number.text.trim().isNotEmpty,
        onTap: _checkPhone,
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
        _email.text.trim().contains('@') &&
        _terms;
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
      const SizedBox(height: 20),
      TermsCheck(value: _terms, onChanged: (v) => setState(() => _terms = v)),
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
}
