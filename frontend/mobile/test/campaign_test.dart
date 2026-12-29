import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/campaign_form_screen.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  Map<String, dynamic> campaign(Backend b, String status) =>
      (b.gets['/me/campaigns'] as List).firstWhere((c) => c['status'] == status)
          as Map<String, dynamic>;

  testWidgets('the home shows the campaign that runs and what to do', (
    tester,
  ) async {
    setPhone(tester);
    await openApp(tester, Backend('advertiser'));
    expect(find.text('Lancement boutique Lomé'), findsOneWidget);
    expect(says('54 400 vues'), findsOneWidget);
    expect(find.text('Payer ta campagne'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('a new campaign needs a name, then saves itself as a draft', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final draft = campaign(backend, 'DRAFT');
    backend.on['POST /campaigns'] = (body) => {
      ...draft,
      'title': (body as Map)['title'],
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, CampaignFormScreen(store: store));
    await tapOn(tester, 'Continuer');
    expect(find.text('Donne un nom à ta campagne'), findsOneWidget);
    await typeIn(tester, 'title', 'Pagnes de fête');
    await tapOn(tester, 'Continuer');
    expect(
      backend.lastBody('POST /campaigns'),
      containsPair('title', 'Pagnes de fête'),
    );
    expect(find.text('Qu’as-tu déjà ?'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('a draft opens where it was left', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    await openApp(tester, backend);
    await openTab(tester, 'Campagnes');
    await tapOn(tester, says('Reprendre à l’étape'));
    expect(says('Étape 2 sur 5'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('a running campaign is paused from its report', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final id = campaign(backend, 'ACTIVE')['id'];
    await openApp(tester, backend);
    await tapOn(tester, 'Lancement boutique Lomé');
    expect(find.text('Vues vérifiées'), findsOneWidget);
    await tapOn(tester, 'Mettre en pause');
    if (backend.sent.isEmpty) {
      await tapOn(tester, find.text('Mettre en pause').last);
    }
    expect(backend.sent.last.path, '/campaigns/$id/pause');
    await finish(tester);
  });
}
