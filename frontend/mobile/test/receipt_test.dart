import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/status_receipt_screen.dart';
import 'package:viewzo/src/screens/wallet_screen.dart';
import 'package:viewzo/src/screens/welcome_widgets.dart';
import 'package:viewzo/src/ui/verified_seal.dart';
import 'package:viewzo/src/wallet_models.dart';

import 'backend.dart';

Payment paid({String? operator = 'WAVE'}) => Payment(
  reference: 'VZR0123456789ABCDEF',
  amount: 12500,
  status: 'SUCCEEDED',
  phone: '+22890123456',
  beneficiary: 'Afi Mensah',
  operator: operator,
  createdAt: DateTime(2026, 12, 28),
  completedAt: DateTime(2026, 12, 29),
);

void main() {
  setUpAll(loadFonts);

  test('the number is masked, enough to recognise it', () {
    expect(maskNumber('+22890123456'), '+228\u00a0••\u00a0••\u00a034\u00a056');
    expect(maskNumber('+221771234567'), contains('45\u00a067'));
    expect(maskNumber('+221771234567'), isNot(contains('77123')));
  });

  test('operators by the names people use', () {
    expect(operatorLabel('ORANGEMONEY'), 'Orange Money');
    expect(operatorLabel('MOOV'), 'Moov Money');
    expect(operatorLabel(null), 'Mobile Money');
    expect(operatorLabel('NEW'), 'NEW');
  });

  test('a receipt shared as text never carries the name or the number', () {
    final text = Receipt.ofPayment(paid()).asText();
    expect(text, contains('VZR0123456789ABCDEF'));
    expect(text, isNot(contains('Mensah')));
    expect(text, isNot(contains('••')));
    expect(text, isNot(contains('90123456')));
    expect(Receipt.ofPayment(paid()).paid, isNotNull);
  });

  testWidgets('the status image: first name, seal, amount that can be hidden', (
    tester,
  ) async {
    await openScreen(
      tester,
      StatusReceiptScreen(payment: paid(), firstName: 'Afi Mensah'),
    );
    expect(find.byType(VerifiedSeal), findsOneWidget);
    expect(find.text('Afi'), findsOneWidget);
    expect(find.textContaining('Mensah'), findsNothing);
    expect(find.textContaining('90123456'), findsNothing);
    expect(find.text('Wave'), findsOneWidget);
    expect(find.text('VZR0123456789ABCDEF'), findsOneWidget);
    expect(find.text('gagnés avec'), findsOneWidget);
    expect(find.textContaining('12'), findsWidgets);

    await tapOn(tester, find.text('Cacher le montant'));
    expect(find.text('Payé.'), findsOneWidget);
    // No receipt number either: the public check would give the amount away.
    expect(find.textContaining('VZR0123'), findsNothing);
    expect(find.text('gagnés avec'), findsNothing);
    expect(find.textContaining('12\u00a0500'), findsNothing);

    List<int>? shared;
    shareImage = (png, name) async => shared = png;
    await tapOn(tester, find.text('Partager l’image'));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 300)),
    );
    await tester.pump();
    expect(shared, isNotNull);
    // A PNG file.
    expect(shared!.take(4), [0x89, 0x50, 0x4E, 0x47]);
  });
}
