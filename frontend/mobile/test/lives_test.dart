import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/creator_lives_screen.dart';
import 'package:viewzo/src/screens/live_booking_screens.dart';
import 'package:viewzo/src/screens/live_screen.dart';
import 'package:viewzo/src/ui/parts.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  testWidgets('a creator accepts the booking of a shop', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    final session =
        ((backend.gets['/me/live-tasks'] as Map)['sessions'] as List).first
            as Map<String, dynamic>;
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, CreatorLivesScreen(store: store));
    expect(find.text('Wax & Co te réserve'), findsOneWidget);
    expect(says('9 900 FCFA'), findsWidgets);
    await tapOn(tester, 'Accepter');
    expect(
      backend.lastBody('POST /me/live-tasks/sessions/${session['id']}/respond'),
      {'accept': true},
    );
    await finish(tester);
  });

  testWidgets('a creator sets the price of an hour', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.on['PUT /me/live-tasks/availability'] = (body) => {
      ...backend.gets['/me/live-tasks/availability'] as Map<String, dynamic>,
      ...body as Map<String, dynamic>,
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, LiveAgendaScreen(store: store));
    await tapOn(tester, 'Enregistrer');
    expect(find.text('Écris ton prix pour une heure.'), findsOneWidget);
    await tester.enterText(find.byType(EditableText).first, '6000');
    await settle(tester);
    // 10 % go to Viewzo.
    expect(says('5 400 FCFA'), findsWidgets);
    await tapOn(tester, 'Enregistrer');
    expect(
      backend.lastBody('PUT /me/live-tasks/availability'),
      containsPair('hourlyRate', 6000),
    );
    await finish(tester);
  });

  testWidgets('a seller answers one buyer at a time while live', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final live = (backend.gets['/me/live/sales'] as List).firstWhere(
      (l) => l['title'] == 'Nouveautés du vendredi',
    );
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(
      tester,
      LiveBoardScreen(store: store, liveId: live['id'] as String),
    );
    expect(says('En direct ·'), findsOneWidget);
    expect(find.text('Copier la réponse'), findsOneWidget);
    await tapOn(tester, says('Acheteur suivant'));
    await tapOn(tester, 'Voir tous les acheteurs');
    await tapOn(tester, 'Afi');
    await tapOn(tester, find.widgetWithText(Choice, 'Payé'));
    expect(backend.sent.last.path, contains('/leads/'));
    expect(backend.sent.last.body, {'status': 'PAID'});

    await tapOn(tester, 'Terminer');
    await tapOn(tester, find.text('Continuer').last);
    expect(backend.sent.last.path, isNot(endsWith('/stop')));
    await finish(tester);
  });

  testWidgets('a seller pays for a live from the balance', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final live =
        (backend.gets['/me/live/sales'] as List).first as Map<String, dynamic>;
    final board =
        backend.gets['/me/live/sales/${live['id']}'] as Map<String, dynamic>;
    (board['live'] as Map? ?? board)['status'] = 'PENDING_PAYMENT';
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(
      tester,
      LiveBoardScreen(store: store, liveId: live['id'] as String),
    );
    await tapOn(tester, 'Payer avec mon solde');
    expect(backend.sent.last.path, '/me/live/sales/${live['id']}/pay');
    await finish(tester);
  });
}
