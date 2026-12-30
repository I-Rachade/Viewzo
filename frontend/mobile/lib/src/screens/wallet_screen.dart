import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../brand_measure_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import '../wallet_models.dart';
import 'brand_earnings_screen.dart';
import 'posts_screen.dart' show SendState;
import 'status_receipt_screen.dart';
import 'welcome_widgets.dart' show maskNumber;

/// Below this, the payment provider takes no deposit.
const minDeposit = 500;
const _maxDeposit = 10000000;

/// The money of either side: "Mes gains" for creators, "Portefeuille" for
/// advertisers.
class WalletTab extends StatefulWidget {
  const WalletTab({super.key, required this.store, required this.mode});
  final AppStore store;
  final Mode mode;

  @override
  State<WalletTab> createState() => _WalletTabState();
}

class _WalletTabState extends State<WalletTab> with WidgetsBindingObserver {
  int _filter = 0;
  // Earnings by source, only while Comptes marque is open (null otherwise).
  List<EarningSource>? _sources;

  Future<void> _loadSources() async {
    if (!creator) return;
    try {
      final sources = await store.api.walletSources();
      if (mounted) setState(() => _sources = sources);
    } catch (_) {
      // The breakdown is a bonus: the wallet works without it.
    }
  }

  AppStore get store => widget.store;
  bool get creator => widget.mode == Mode.creator;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    store.money.ensure();
    _loadSources();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  // Back from the Mobile Money page: the deposit may be there.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) store.money.load();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: store.money,
    builder: (context, _) {
      final money = store.money.value;
      return TabPage(
        onRefresh: () async {
          await Future.wait([store.money.load(), _loadSources()]);
        },
        head: TabHead(creator ? 'Mes gains' : 'Portefeuille'),
        children: money == null
            ? [Waiting(error: store.money.error, onRetry: store.money.load)]
            : _body(money.wallet, money.lines),
      );
    },
  );

  List<Widget> _body(WalletSummary w, List<WalletTransaction> lines) {
    final filters = <(String, bool Function(WalletTransaction))>[
      ('Tout', (_) => true),
      if (creator) ...[
        ('Gains', (t) => t.amount > 0),
        ('Retraits', (t) => t.amount < 0),
      ] else ...[
        ('Recharges', (t) => t.type == 'DEPOSIT'),
        ('Campagnes', (t) => t.type == 'ESCROW' || t.type == 'REFUND'),
      ],
    ];
    final shown = lines.where(filters[_filter].$2).toList();
    final next = w.nextRelease;
    return [
      DarkPanel(
        children: [
          Text(creator ? 'Disponible maintenant' : 'Solde disponible'),
          AnimatedCount(
            value: w.available,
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
          if (creator) ...[
            VzButton(
              w.withdrawalsOpen ? 'Retirer' : 'Vérifier mon identité',
              kind: ButtonKind.coral,
              onPressed: !w.withdrawalsOpen
                  ? () => store.go('/identite')
                  : w.available >= w.minWithdrawal
                  ? () => openWithdraw(context, store)
                  : null,
            ),
            if (!w.withdrawalsOpen || w.available < w.minWithdrawal)
              Text(
                w.withdrawalsOpen
                    ? 'Retrait dès ${formatFcfa(w.minWithdrawal)}'
                    : 'Ta pièce et un selfie, en deux minutes : ton argent ne '
                          'peut aller qu’à toi.',
                style: const TextStyle(fontSize: 13),
              ),
          ] else
            Row(
              spacing: 10,
              children: [
                Expanded(
                  child: VzButton(
                    'Recharger',
                    kind: ButtonKind.coral,
                    onPressed: () => openDeposit(context, store),
                  ),
                ),
                Expanded(
                  child: VzButton(
                    'Retirer',
                    kind: ButtonKind.white,
                    onPressed: () => openWithdraw(context, store),
                  ),
                ),
              ],
            ),
        ],
      ),
      if (next != null)
        Panel(
          children: [
            Row(
              spacing: 12,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 2,
                    children: [
                      Text(
                        capital('le ${day(next.at)}'),
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      const Hint(
                        'Les gains d’un mois arrivent le 1er du mois suivant.',
                      ),
                    ],
                  ),
                ),
                Text(
                  '+${formatFcfa(next.amount)}',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: moneyColor(context),
                  ),
                ),
              ],
            ),
          ],
        ),
      if (w.frozen > 0)
        Note(
          '${formatFcfa(w.frozen)} bloqués : un litige est en cours. Tu '
          'reçois la décision de l’équipe ici.',
          tone: PillTone.pending,
          margin: const EdgeInsets.only(bottom: 12),
        ),
      if (w.pendingWithdrawals > 0)
        RowPanel(
          children: [
            RowItem(
              icon: LucideIcons.clock,
              tone: PillTone.pending,
              title: 'Retrait en cours',
              subtitle: '${formatFcfa(w.pendingWithdrawals)} · voir le suivi',
              onTap: () => _openRunning(context),
            ),
          ],
        ),
      if (!creator && w.escrow > 0)
        RowPanel(
          children: [
            RowItem(
              icon: LucideIcons.lock,
              tone: PillTone.paid,
              title: '${formatFcfa(w.escrow)} en séquestre',
              subtitle:
                  'Réservés à tes campagnes, pas encore dépensés. Le reste te '
                  'revient à la fin.',
            ),
          ],
        ),
      if (creator && _sources != null)
        RowPanel(
          title: 'Mes gains par source',
          children: [
            for (final s in _sources!)
              RowItem(
                icon: s.source == 'BRAND_ACCOUNT'
                    ? LucideIcons.play
                    : s.source == 'LIVE'
                    ? LucideIcons.radio
                    : LucideIcons.megaphone,
                tone: PillTone.paid,
                title: s.label,
                trailing: Text(
                  formatFcfa(s.amount),
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: moneyColor(context),
                  ),
                ),
                onTap: s.source == 'BRAND_ACCOUNT'
                    ? () => Navigator.of(context).push(
                        MaterialPageRoute<void>(
                          builder: (_) => BrandEarningsScreen(store: store),
                        ),
                      )
                    : null,
              ),
          ],
        ),
      const SectionTitle('Historique'),
      if (lines.isEmpty)
        EmptyPanel(
          icon: LucideIcons.wallet,
          title: 'Aucune opération pour l’instant',
          text: creator
              ? 'Tes gains arrivent ici dès que l’équipe valide une '
                    'publication.'
              : 'Tes recharges et le budget de tes campagnes s’affichent ici.',
        )
      else ...[
        FilterBar<int>(
          value: _filter,
          onChanged: (i) => setState(() => _filter = i),
          options: [for (final (i, f) in filters.indexed) (i, f.$1, null)],
        ),
        if (shown.isEmpty)
          const Hint('Rien ici pour l’instant.', center: true)
        else
          RowPanel(children: [for (final t in shown) _Line(store, t)]),
      ],
    ];
  }

  Future<void> _openRunning(BuildContext context) async {
    try {
      final running = [
        for (final p in await store.api.withdrawals())
          if (p.pending) p,
      ];
      if (!context.mounted) return;
      if (running.isEmpty) {
        store.money.load();
      } else {
        _openPayout(context, store, running.first);
      }
    } catch (e) {
      if (context.mounted) showVzToast(context, messageOf(e));
    }
  }
}

class _Line extends StatelessWidget {
  const _Line(this.store, this.line);
  final AppStore store;
  final WalletTransaction line;

  @override
  Widget build(BuildContext context) {
    final colors = ShadTheme.of(context).colorScheme;
    final gone = line.status == 'CANCELLED';
    final plus = line.amount > 0;
    return RowItem(
      icon: switch (line.type) {
        'WITHDRAWAL' || 'DEPOSIT' => LucideIcons.creditCard,
        _ when plus => LucideIcons.trendingUp,
        _ => LucideIcons.megaphone,
      },
      tone: plus && !gone ? PillTone.paid : PillTone.violet,
      title: line.title,
      subtitle: [line.detail, if (line.hasReceipt) 'voir le reçu'].join(' · '),
      trailing: Text(
        '${plus ? '+' : ''}${formatFcfa(line.amount)}',
        textAlign: TextAlign.end,
        style: TextStyle(
          fontWeight: FontWeight.w700,
          fontSize: 14,
          color: gone
              ? colors.mutedForeground
              : plus
              ? moneyColor(context)
              : null,
          decoration: gone ? TextDecoration.lineThrough : null,
        ),
      ),
      onTap: line.hasReceipt
          ? () => Navigator.of(context).push(
              MaterialPageRoute(
                builder: (_) => ReceiptScreen(
                  store: store,
                  read: () async => line.payment == null
                      ? Receipt.ofLine(line)
                      : Receipt.ofPayment(
                          await store.api.payment(line.payment!.reference),
                        ),
                ),
              ),
            )
          : null,
    );
  }
}

const _quickOut = [1000, 2000, 5000, 10000, 25000, 50000];
const _quickIn = [25000, 50000, 100000];

/// Asks how much to take out, then shows where the request stands.
Future<void> openWithdraw(BuildContext context, AppStore store) async {
  await store.money.ensure();
  final wallet = store.money.value?.wallet;
  if (!context.mounted) return;
  if (wallet == null) {
    showVzToast(context, store.money.error ?? 'Réessaie dans un instant');
    return;
  }
  if (!wallet.withdrawalsOpen || wallet.available < wallet.minWithdrawal) {
    await openSheet<void>(
      context,
      title: wallet.withdrawalsOpen
          ? 'Rien à retirer pour l’instant'
          : 'Vérifie ton identité pour retirer',
      child: Builder(
        builder: (context) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 14,
          children: [
            Text(
              wallet.withdrawalsOpen
                  ? 'Un retrait commence à '
                        '${formatFcfa(wallet.minWithdrawal)}.'
                  : 'Ta pièce et un selfie, en deux minutes. Ainsi, ton argent '
                        'ne peut aller qu’à toi.',
            ),
            if (!wallet.withdrawalsOpen)
              VzButton(
                'Vérifier mon identité',
                onPressed: () {
                  Navigator.pop(context);
                  store.go('/identite');
                },
              ),
          ],
        ),
      ),
    );
    return;
  }
  final payment = await openSheet<Payment>(
    context,
    title: 'Retirer',
    child: _WithdrawForm(store: store, wallet: wallet),
  );
  if (payment == null) return;
  store.money.load();
  store.refreshTodo();
  if (context.mounted) _openPayout(context, store, payment);
}

void _openPayout(BuildContext context, AppStore store, Payment payment) =>
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => PayoutScreen(store: store, payment: payment),
      ),
    );

class _WithdrawForm extends StatefulWidget {
  const _WithdrawForm({required this.store, required this.wallet});
  final AppStore store;
  final WalletSummary wallet;

  @override
  State<_WithdrawForm> createState() => _WithdrawFormState();
}

class _WithdrawFormState extends State<_WithdrawForm> with SendState {
  final _amount = TextEditingController();
  late final _name = TextEditingController(text: widget.wallet.verifiedName);
  String? _operator;

  WalletSummary get wallet => widget.wallet;
  int get _typed => int.tryParse(_amount.text) ?? 0;

  String? get _problem => _amount.text.isEmpty
      ? null
      : _typed < wallet.minWithdrawal
      ? 'Le minimum est ${formatFcfa(wallet.minWithdrawal)}.'
      : _typed > wallet.available
      ? 'Tu as ${formatFcfa(wallet.available)} disponibles.'
      : null;

  @override
  void dispose() {
    _amount.dispose();
    _name.dispose();
    super.dispose();
  }

  void _pick(int amount) => setState(() => _amount.text = '$amount');

  Future<void> _submit() async {
    final name = _name.text.trim();
    if (wallet.operators.isNotEmpty && _operator == null) {
      setState(() => error = 'Choisis ton opérateur');
      return;
    }
    if (name.length < 3) {
      setState(() => error = 'Écris le nom du compte Mobile Money');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final payment = await widget.store.api.withdraw(
        amount: _typed,
        beneficiaryName: name,
        operator: _operator,
      );
      if (mounted) Navigator.pop(context, payment);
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
  Widget build(BuildContext context) {
    final quick = _quickOut
        .where((q) => q >= wallet.minWithdrawal && q < wallet.available)
        .take(3);
    final fine = _typed > 0 && _problem == null;
    final phone = widget.store.user.phone;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        Field(
          'Montant',
          hint: _problem,
          child: AmountInput(
            key: const Key('amount'),
            controller: _amount,
            placeholder: count(wallet.minWithdrawal),
            onChanged: () => setState(() {}),
          ),
        ),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final q in quick)
              Choice(count(q), selected: _typed == q, onTap: () => _pick(q)),
            Choice(
              'Tout',
              selected: _typed == wallet.available,
              onTap: () => _pick(wallet.available),
            ),
          ],
        ),
        if (wallet.operators.isNotEmpty)
          Field(
            'Opérateur',
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final o in wallet.operators)
                  Choice(
                    operatorLabel(o),
                    selected: _operator == o,
                    onTap: () => setState(() => _operator = o),
                  ),
              ],
            ),
          ),
        if (wallet.verifiedName == null)
          Field(
            'Nom du compte Mobile Money',
            child: ShadInput(
              key: const Key('beneficiary'),
              controller: _name,
              maxLength: 100,
              placeholder: const Text('Comme sur ta pièce d’identité'),
            ),
          ),
        RowItem(
          icon: LucideIcons.creditCard,
          title: [
            operatorLabel(_operator),
            if (phone != null) maskNumber(phone),
          ].join(' · '),
          subtitle: wallet.verifiedName == null
              ? 'Le compte doit être à ton nom.'
              : 'Au nom de ${wallet.verifiedName}, comme ta pièce d’identité',
        ),
        if (fine) ...[
          ValueRow('Frais Viewzo', formatFcfa(0)),
          ValueRow('Il te restera', formatFcfa(wallet.available - _typed)),
        ],
        if (error != null) ErrorNote(error),
        VzButton(
          fine ? 'Retirer ${formatFcfa(_typed)}' : 'Retirer',
          kind: ButtonKind.coral,
          busy: busy,
          onPressed: fine ? _submit : null,
        ),
        const Hint(
          'L’équipe contrôle chaque retrait avant l’envoi.',
          center: true,
        ),
      ],
    );
  }
}

/// A sum in FCFA, digits only.
class AmountInput extends StatelessWidget {
  const AmountInput({
    super.key,
    required this.controller,
    required this.onChanged,
    this.placeholder,
  });
  final TextEditingController controller;
  final VoidCallback onChanged;
  final String? placeholder;

  @override
  Widget build(BuildContext context) => ShadInput(
    controller: controller,
    keyboardType: TextInputType.number,
    inputFormatters: [
      FilteringTextInputFormatter.digitsOnly,
      LengthLimitingTextInputFormatter(9),
    ],
    placeholder: placeholder == null ? null : Text(placeholder!),
    trailing: const Text('FCFA'),
    onChanged: (_) => onChanged(),
  );
}

/// Puts money in, by Mobile Money. [wanted] is what a payment still lacks.
Future<void> openDeposit(
  BuildContext context,
  AppStore store, {
  int wanted = 0,
}) async {
  final payment = await openSheet<Payment>(
    context,
    title: 'Recharger',
    child: _DepositForm(store: store, wanted: wanted),
  );
  if (payment?.checkoutUrl case final url?) await openLink(url);
}

class _DepositForm extends StatefulWidget {
  const _DepositForm({required this.store, required this.wanted});
  final AppStore store;
  final int wanted;

  @override
  State<_DepositForm> createState() => _DepositFormState();
}

class _DepositFormState extends State<_DepositForm> with SendState {
  late final _amount = TextEditingController(
    text: '${widget.wanted >= minDeposit ? widget.wanted : 50000}',
  );

  int get _typed => int.tryParse(_amount.text) ?? 0;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final payment = await widget.store.api.deposit(_typed);
      if (mounted) Navigator.pop(context, payment);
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
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final q in _quickIn)
            Choice(
              count(q),
              selected: _typed == q,
              onTap: () => setState(() => _amount.text = '$q'),
            ),
        ],
      ),
      Field(
        'Montant',
        hint: _typed < minDeposit
            ? 'Le minimum est ${formatFcfa(minDeposit)}.'
            : null,
        child: AmountInput(
          key: const Key('amount'),
          controller: _amount,
          onChanged: () => setState(() {}),
        ),
      ),
      if (error != null) ErrorNote(error),
      VzButton(
        'Payer par Mobile Money',
        kind: ButtonKind.coral,
        busy: busy,
        onPressed: _typed >= minDeposit && _typed <= _maxDeposit
            ? _submit
            : null,
      ),
      const Hint('Tu confirmes sur ton téléphone', center: true),
    ],
  );
}

/// Where a withdrawal stands: asked, checked, sent.
class PayoutScreen extends StatefulWidget {
  const PayoutScreen({super.key, required this.store, required this.payment});
  final AppStore store;
  final Payment payment;

  @override
  State<PayoutScreen> createState() => _PayoutScreenState();
}

class _PayoutScreenState extends State<PayoutScreen> {
  late Payment _payment = widget.payment;

  Future<void> _refresh() async {
    try {
      final payment = await widget.store.api.payment(_payment.reference);
      if (mounted) setState(() => _payment = payment);
      widget.store.money.load();
    } catch (e) {
      if (mounted) showVzToast(context, messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _payment;
    final failed = !p.pending && !p.succeeded;
    final (_, green) = toneColors(context, PillTone.paid);
    final at = p.status == 'REQUESTED'
        ? 1
        : p.status == 'PROCESSING'
        ? 2
        : 3;
    return Scaffold(
      appBar: AppBar(title: const Text('Retrait')),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: _refresh,
          child: ListView(
            padding: pagePadding,
            children: [
              if (!failed) ...[
                Meter(at / 3, label: 'Avancement du retrait'),
                const SizedBox(height: 26),
                Center(
                  child: Container(
                    width: 72,
                    height: 72,
                    decoration: const BoxDecoration(
                      color: VzColors.paid,
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      LucideIcons.check,
                      size: 36,
                      color: Colors.white,
                    ),
                  ),
                ),
                const SizedBox(height: 16),
              ],
              Semantics(
                header: true,
                child: Text(
                  failed
                      ? 'Le retrait n’est pas parti'
                      : p.succeeded
                      ? 'Argent envoyé'
                      : 'Demande envoyée',
                  textAlign: TextAlign.center,
                  style: ShadTheme.of(context).textTheme.h3,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                '${formatFcfa(p.amount)} vers ${operatorLabel(p.operator)}',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontWeight: FontWeight.w700,
                  color: failed ? null : green,
                ),
              ),
              const SizedBox(height: 20),
              if (failed)
                Note(
                  p.failureReason ?? 'L’argent est revenu sur ton solde.',
                  tone: PillTone.refused,
                  margin: const EdgeInsets.only(bottom: 12),
                )
              else
                Panel(
                  children: [
                    RowList(
                      children: [
                        StepRow(
                          number: 1,
                          title: 'Demande reçue',
                          hint: 'le ${dayTime(p.createdAt)}',
                          done: true,
                        ),
                        StepRow(
                          number: 2,
                          title: 'Contrôle par l’équipe',
                          hint: p.holdReason ?? 'tu reçois une notification',
                          done: at > 1,
                          now: at == 1,
                        ),
                        StepRow(
                          number: 3,
                          title: 'Argent sur ton Mobile Money',
                          hint: p.completedAt == null
                              ? 'avec un reçu à garder'
                              : 'le ${dayTime(p.completedAt!)}',
                          done: at > 2,
                          now: at == 2,
                        ),
                      ],
                    ),
                  ],
                ),
              Panel(
                gap: 8,
                children: [
                  if (p.phone != null) ValueRow('Numéro', maskNumber(p.phone!)),
                  if (p.beneficiary != null)
                    ValueRow('Au nom de', p.beneficiary!),
                  ValueRow('Référence', p.reference),
                ],
              ),
              if (p.succeeded)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: VzButton(
                    'Partager sur mon statut',
                    kind: ButtonKind.outline,
                    icon: LucideIcons.share2,
                    onPressed: () =>
                        _openStatus(context, p, widget.store.user.firstName),
                  ),
                ),
              VzButton(
                widget.store.mode == Mode.creator
                    ? 'Retour à mes gains'
                    : 'Retour au portefeuille',
                onPressed: () => widget.store.go('/wallet'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

void _openStatus(BuildContext context, Payment p, String? firstName) =>
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => StatusReceiptScreen(payment: p, firstName: firstName),
      ),
    );

/// The proof of a payment.
class Receipt {
  Receipt(this.title, this.what, this.amount, this.rows, {this.paid});

  factory Receipt.ofPayment(Payment p) => Receipt(
    p.payout ? 'Reçu de retrait' : 'Reçu de recharge',
    p.payout ? 'Retrait vers Mobile Money' : 'Recharge par Mobile Money',
    p.amount,
    [
      ('Référence', p.reference),
      ('Demandé le', dayTime(p.createdAt)),
      if (p.completedAt != null)
        (p.payout ? 'Envoyé le' : 'Reçu le', dayTime(p.completedAt!)),
      if (p.beneficiary != null) ('Au nom de', p.beneficiary!),
      if (p.phone != null) (operatorLabel(p.operator), maskNumber(p.phone!)),
      (
        'État',
        switch (p.status) {
          'REQUESTED' => 'En attente de validation',
          'PROCESSING' => 'En cours',
          'SUCCEEDED' => 'Réussi',
          'REJECTED' => 'Refusé',
          _ => 'Échoué',
        },
      ),
    ],
    paid: p.payout && p.succeeded ? p : null,
  );

  factory Receipt.ofLine(WalletTransaction t) => Receipt(
    'Reçu',
    t.type == 'REFUND'
        ? 'Budget rendu sur ton solde'
        : 'Budget mis en séquestre',
    t.amount.abs(),
    [
      (t.campaign == null ? 'Pour' : 'Campagne', t.title),
      if (t.campaignCode != null) ('Code', t.campaignCode!),
      ('Date', dayTime(t.createdAt)),
      if (t.type == 'ESCROW') ('Payé avec', 'Solde Viewzo'),
    ],
  );

  final String title;
  final String what;
  final int amount;
  final List<(String, String)> rows;

  /// A withdrawal that arrived: it can go on a status, as an image.
  final Payment? paid;

  /// Shared as text: never the name or the number, which stay on the phone.
  String asText() => [
    'Viewzo · $title',
    '$what : ${formatFcfa(amount)}',
    for (final (name, value) in rows)
      if (name != 'Au nom de' && !value.contains('••')) '$name : $value',
  ].join('\n');
}

class ReceiptScreen extends StatefulWidget {
  const ReceiptScreen({super.key, required this.store, required this.read});
  final AppStore store;
  final Future<Receipt> Function() read;

  @override
  State<ReceiptScreen> createState() => _ReceiptScreenState();
}

class _ReceiptScreenState extends State<ReceiptScreen> {
  late final _receipt = Loaded(widget.read)..load();

  @override
  void dispose() {
    _receipt.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _receipt,
    builder: (context, _) {
      final receipt = _receipt.value;
      return Scaffold(
        appBar: AppBar(title: Text(receipt?.title ?? 'Reçu')),
        body: SafeArea(
          child: ListView(
            padding: pagePadding,
            children: receipt == null
                ? [Waiting(error: _receipt.error, onRetry: _receipt.load)]
                : [
                    Panel(
                      gap: 10,
                      children: [
                        Row(
                          spacing: 10,
                          children: [
                            const VzMark(size: 30),
                            Text(
                              'Viewzo',
                              style: ShadTheme.of(context).textTheme.h4,
                            ),
                          ],
                        ),
                        Text(receipt.what),
                        BigAmount(
                          formatFcfa(receipt.amount),
                          color: ShadTheme.of(context).colorScheme.foreground,
                        ),
                        for (final (name, value) in receipt.rows)
                          ValueRow(name, value),
                      ],
                    ),
                    if (receipt.paid case final paid?)
                      VzButton(
                        'Partager sur mon statut',
                        icon: LucideIcons.share2,
                        onPressed: () => _openStatus(
                          context,
                          paid,
                          widget.store.user.firstName,
                        ),
                      )
                    else
                      VzButton(
                        'Partager le reçu',
                        icon: LucideIcons.share2,
                        onPressed: () => shareText(receipt.asText()),
                      ),
                  ],
          ),
        ),
      );
    },
  );
}
