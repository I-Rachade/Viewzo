import 'ui/format.dart';

export 'ui/format.dart' show formatFcfa;

class WalletSummary {
  WalletSummary({
    required this.available,
    required this.held,
    this.frozen = 0,
    required this.escrow,
    required this.pendingWithdrawals,
    required this.minWithdrawal,
    required this.withdrawalsOpen,
    required this.operators,
    this.nextRelease,
    this.verifiedName,
  });

  factory WalletSummary.fromJson(Map<String, dynamic> json) => WalletSummary(
    available: json['available'] as int,
    held: json['held'] as int,
    frozen: json['frozen'] as int? ?? 0,
    escrow: json['escrow'] as int,
    pendingWithdrawals: json['pendingWithdrawals'] as int,
    minWithdrawal: json['minWithdrawal'] as int,
    withdrawalsOpen: json['withdrawalsOpen'] as bool,
    operators: [for (final o in json['operators'] as List) o as String],
    nextRelease: switch (json['nextRelease']) {
      {'at': final String at, 'amount': final int amount} => (
        at: DateTime.parse(at).toLocal(),
        amount: amount,
      ),
      _ => null,
    },
    verifiedName: json['verifiedName'] as String?,
  );

  final int available;
  // Earnings in their security hold.
  final int held;
  // Earnings of posts under dispute.
  final int frozen;
  final int escrow;
  final int pendingWithdrawals;
  final int minWithdrawal;
  final bool withdrawalsOpen;
  // Operator choice, only where the provider needs it.
  final List<String> operators;
  // The next date money opens, and how much.
  final ({DateTime at, int amount})? nextRelease;
  // The name on the checked ID.
  final String? verifiedName;
}

const _titles = {
  'DEPOSIT': 'Recharge Mobile Money',
  'ESCROW': 'Budget mis de côté',
  'EARNING': 'Gain',
  'COMMISSION': 'Commission',
  'WITHDRAWAL': 'Retrait vers ton Mobile Money',
  'REFUND': 'Remboursement',
};

class WalletTransaction {
  WalletTransaction({
    this.id = '',
    required this.type,
    required this.amount,
    required this.status,
    required this.availableAt,
    required this.createdAt,
    this.frozen = false,
    this.note,
    this.campaign,
    this.campaignCode,
    this.views,
    this.payment,
  });

  factory WalletTransaction.fromJson(Map<String, dynamic> json) {
    final campaign = json['campaign'] as Map<String, dynamic>?;
    final payment = json['payment'] as Map<String, dynamic>?;
    return WalletTransaction(
      id: json['id'] as String? ?? '',
      type: json['type'] as String,
      amount: json['amount'] as int,
      status: json['status'] as String,
      availableAt: DateTime.parse(json['availableAt'] as String).toLocal(),
      createdAt: DateTime.parse(json['createdAt'] as String).toLocal(),
      frozen: json['frozen'] as bool? ?? false,
      note: json['note'] as String?,
      campaign: campaign?['title'] as String?,
      campaignCode: campaign?['code'] as String?,
      views: json['views'] as int?,
      payment: payment == null
          ? null
          : (
              reference: payment['reference'] as String,
              status: payment['status'] as String,
            ),
    );
  }

  final String id;
  final String type;
  final int amount;
  final String status;
  final DateTime availableAt;
  final DateTime createdAt;
  final bool frozen;
  final String? note;

  /// The campaign the line was for, and the views it paid.
  final String? campaign;
  final String? campaignCode;
  final int? views;
  final ({String reference, String status})? payment;

  /// « Soldes de janvier » out of the note of a live's escrow.
  String? get _live => RegExp('« (.+) »').firstMatch(note ?? '')?.group(1);

  /// What the line is about: the campaign's name when there is one.
  String get title => switch (type) {
    'EARNING' => campaign ?? note ?? 'Gain',
    'REFUND' when campaign != null => 'Remboursement · $campaign',
    'ESCROW' => campaign ?? _live ?? _titles['ESCROW']!,
    _ => _titles[type] ?? type,
  };

  /// "21 déc. · 14 200 vues · disponible le 1er janv."
  String get detail => [
    if (type == 'ESCROW')
      note?.startsWith('Budget ajouté') ?? false
          ? 'Budget ajouté'
          : campaign != null
          ? 'Campagne'
          : 'Live',
    if (type == 'DEPOSIT' && campaign != null) 'pour $campaign',
    day(createdAt),
    if (type == 'EARNING' && (views ?? 0) > 0) '${count(views!)} vues',
    if (type == 'EARNING' && amount < 0) 'gain repris',
    if (frozen) 'bloqué, litige en cours',
    if (type == 'WITHDRAWAL' && status == 'PENDING') 'en cours',
    if (status == 'CANCELLED') 'annulé, l’argent est revenu',
    if (type == 'EARNING' && !frozen && availableAt.isAfter(DateTime.now()))
      'disponible le ${day(availableAt)}',
  ].join(' · ');

  /// Money that moved for good, with something to show for it.
  bool get hasReceipt =>
      status == 'COMPLETED' &&
      (payment != null
          ? payment!.status == 'SUCCEEDED'
          : type == 'ESCROW' || type == 'REFUND');
}

/// A deposit or a withdrawal with the payment provider.
class Payment {
  Payment({
    required this.reference,
    required this.amount,
    required this.status,
    this.payout = true,
    this.checkoutUrl,
    this.failureReason,
    this.phone,
    this.beneficiary,
    this.operator,
    this.holdReason,
    DateTime? createdAt,
    this.completedAt,
  }) : createdAt = createdAt ?? DateTime.now();

  factory Payment.fromJson(Map<String, dynamic> json) => Payment(
    reference: json['reference'] as String,
    amount: json['amount'] as int,
    status: json['status'] as String,
    payout: json['kind'] != 'PAYIN',
    checkoutUrl: json['checkoutUrl'] as String?,
    failureReason: json['failureReason'] as String?,
    phone: json['phone'] as String?,
    beneficiary: json['beneficiaryName'] as String?,
    operator: json['operator'] as String?,
    holdReason: json['holdReason'] as String?,
    createdAt: _date(json['createdAt']),
    completedAt: _date(json['completedAt']),
  );

  final String reference;
  final int amount;
  final String status;

  /// Money out; false for a deposit.
  final bool payout;
  final String? checkoutUrl;
  final String? failureReason;

  /// Withdrawals only: where the money goes.
  final String? phone;
  final String? beneficiary;
  final String? operator;

  /// The team waits before sending it, and says why.
  final String? holdReason;
  final DateTime createdAt;
  final DateTime? completedAt;

  bool get pending => status == 'REQUESTED' || status == 'PROCESSING';
  bool get succeeded => status == 'SUCCEEDED';
}

DateTime? _date(Object? value) =>
    value == null ? null : DateTime.parse(value as String).toLocal();

// Operator codes of the payment provider, as people call them.
const _operatorLabels = {
  'MTN': 'MTN MoMo',
  'ORANGE': 'Orange Money',
  'ORANGEMONEY': 'Orange Money',
  'MOOV': 'Moov Money',
  'WAVE': 'Wave',
  'AIRTEL': 'Airtel Money',
  'AIRTELTIGO': 'AirtelTigo Money',
  'VODAFONE': 'Telecel Cash',
  'MPS': 'M-Pesa',
};

/// "ORANGEMONEY" → "Orange Money"; unknown codes as they are.
String operatorLabel(String? code) =>
    code == null ? 'Mobile Money' : _operatorLabels[code] ?? code;
