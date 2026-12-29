import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/screens/accounts_screen.dart';
import 'package:viewzo/src/screens/identity_screen.dart';
import 'package:viewzo/src/screens/notifications_screen.dart';
import 'package:viewzo/src/screens/posts_screen.dart';
import 'package:viewzo/src/screens/skills_screen.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  testWidgets('the home says what is there to withdraw and to do', (
    tester,
  ) async {
    setPhone(tester);
    await openApp(tester, Backend('creator'));
    expect(find.text('Bonjour Ama'), findsOneWidget);
    expect(says('10 840 FCFA'), findsOneWidget);
    expect(find.text('Corriger ta publication'), findsOneWidget);

    await tapOn(tester, 'Corriger ta publication');
    expect(find.text('Mes publications'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('someone new sees the way to the first pay', (tester) async {
    setPhone(tester);
    final backend = Backend('creator')
      ..gets['/me/assignments'] = <Object>[]
      ..gets['/me/accounts'] = <Object>[];
    await openApp(tester, backend);
    expect(find.text('Bienvenue Ama'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('says why a task is closed and leads to what opens it', (
    tester,
  ) async {
    setPhone(tester);
    await openApp(tester, Backend('creator'));
    await openTab(tester, 'Tâches');
    expect(find.text('À débloquer'), findsOneWidget);
    await tapOn(tester, 'Application de transport');
    expect(find.text('Dis d’abord ce que tu sais faire.'), findsOneWidget);
    await tapOn(tester, 'Mes compétences');
    expect(find.text('Ce que je sais faire'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('accepts a task, then finds it in the publications', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    final posts = backend.gets['/me/assignments'] as List;
    final taken = posts.removeAt(1) as Map<String, dynamic>;
    final task = taken['task'] as Map<String, dynamic>;
    backend.gets['/me/tasks'] = [task];
    backend.on['POST /tasks/${task['id']}/accept'] = (_) {
      backend.gets['/me/tasks'] = <Object>[];
      posts.add({
        ...taken,
        'status': 'ACCEPTED',
        'postUrl': null,
        'proofs': <Object>[],
        'capturePlan': null,
      });
      return posts.last;
    };
    await openApp(tester, backend);
    await openTab(tester, 'Tâches');
    await tapOn(tester, 'Lancement boutique Lomé');
    expect(says('450 FCFA'), findsWidgets);
    await tapOn(tester, 'Accepter la tâche');

    expect(backend.sent.last.path, '/tasks/${task['id']}/accept');
    expect(find.text('Mes publications'), findsOneWidget);
    await tapOn(tester, 'J’ai publié');
    await typeIn(tester, 'postLink', 'pas un lien');
    await tapOn(tester, find.text('Envoyer le lien').last);
    expect(says('commençant par https://'), findsOneWidget);
    await typeIn(tester, 'postLink', 'https://www.tiktok.com/@ama/video/1');
    await tapOn(tester, find.text('Envoyer le lien').last);
    expect(backend.lastBody('POST /me/assignments/${taken['id']}/submit'), {
      'postUrl': 'https://www.tiktok.com/@ama/video/1',
    });
    await finish(tester);
  });

  testWidgets('sends a capture with the views read on it', (tester) async {
    setPhone(tester);
    final before = pickScreenshot;
    addTearDown(() => pickScreenshot = before);
    pickScreenshot = () async =>
        XFile.fromData(onePixel, path: 'capture.png', mimeType: 'image/png');
    final backend = Backend('creator');
    await openApp(tester, backend);
    await openTab(tester, 'Publications');
    await tester.runAsync(() async {
      await tester.tap(says('Envoyer la capture «').first);
      await Future<void>.delayed(const Duration(milliseconds: 200));
    });
    await settle(tester);
    expect(says('Payé à partir de 500 vues'), findsOneWidget);
    await typeIn(tester, 'views', '2000');
    expect(says('Si l’équipe confirme : 900 FCFA'), findsOneWidget);
    await tapOn(tester, find.text('Envoyer la capture').last);
    final sent = backend.sent.last;
    expect(sent.path, contains('/me/assignments/'));
    expect(sent.body, contains('name="declaredViews"'));
    expect(sent.body, contains('2000'));
    await finish(tester);
  });

  testWidgets('contests a refusal in a few words', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    final post =
        (backend.gets['/me/assignments'] as List).last as Map<String, dynamic>;
    post['dispute'] = null;
    await openApp(tester, backend);
    await openTab(tester, 'Publications');
    await tapOn(tester, says('Validées'));
    await tapOn(tester, 'Promo rentrée');
    await tapOn(tester, 'Contester la décision');
    await tapOn(tester, find.text('Envoyer').last);
    expect(find.text('Explique en quelques mots'), findsOneWidget);
    await tester.enterText(
      find.byType(EditableText).last,
      'J’ai 20 000 vues, regarde la capture.',
    );
    await tapOn(tester, find.text('Envoyer').last);
    expect(backend.lastBody('POST /me/posts/${post['id']}/disputes'), {
      'reason': 'J’ai 20 000 vues, regarde la capture.',
    });
    await finish(tester);
  });

  testWidgets('withdraws no more than there is', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.on['POST /me/wallet/withdrawals'] = (_) =>
        throw ApiException('Un retrait est déjà en cours', statusCode: 409);
    await openApp(tester, backend);
    await openTab(tester, 'Gains');
    await tapOn(tester, 'Retirer');
    await typeIn(tester, 'amount', '20000');
    expect(says('Retirer 20 000'), findsNothing);
    await typeIn(tester, 'amount', '10000');
    expect(says('840 FCFA'), findsWidgets);
    await tapOn(tester, says('Retirer 10 000 FCFA'));
    expect(
      backend.lastBody('POST /me/wallet/withdrawals'),
      containsPair('amount', 10000),
    );
    // What the API answers stays on the sheet.
    expect(find.text('Un retrait est déjà en cours'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('asks for the identity before the first withdrawal', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    (backend.gets['/me/wallet'] as Map)['withdrawalsOpen'] = false;
    await openApp(tester, backend);
    await openTab(tester, 'Gains');
    expect(find.text('Retirer'), findsNothing);
    expect(find.text('Vérifier mon identité'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('adds an account only once it is said to be theirs', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, AccountsScreen(store: store));
    expect(find.text('Le code n’est pas dans ta bio.'), findsOneWidget);
    await tapOn(tester, 'Ajouter un compte');
    await tapOn(tester, 'YouTube');
    await typeIn(tester, 'handle', '@ama.videos');
    await typeIn(tester, 'followers', '3200');
    await tapOn(tester, 'Enregistrer');
    expect(backend.sent, isEmpty);
    await tapOn(tester, find.byKey(const Key('mine')));
    await tapOn(tester, 'Enregistrer');
    final body = backend.lastBody('POST /me/accounts') as Map;
    expect(body['network'], 'YOUTUBE');
    expect(body['handle'], contains('ama.videos'));
    await finish(tester);
  });

  testWidgets('saves what the creator can do', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.on['PUT /me/skills'] = (body) => {
      ...backend.gets['/me/skills'] as Map<String, dynamic>,
      ...body as Map<String, dynamic>,
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, SkillsScreen(store: store));
    await tapOn(tester, 'Vlog');
    await tapOn(tester, 'Je publie les visuels fournis');
    await tapOn(tester, 'Enregistrer');
    // Making videos asks for three links; there are two.
    expect(says('encore 1'), findsOneWidget);
    await tester.drag(find.byType(ListView).first, const Offset(0, 300));
    await tester.pump();
    await tapOn(tester, 'Ajouter');
    await typeIn(tester, 'link2', 'https://www.tiktok.com/@ama/video/3');
    await tapOn(tester, 'Enregistrer');
    final body = backend.lastBody('PUT /me/skills') as Map;
    expect(body['specialties'], contains('VLOG'));
    expect(
      body['taskTypes'],
      containsAll(['LIVE_SELLING', 'POST_PROVIDED_VIDEO']),
    );
    await finish(tester);
  });

  testWidgets('takes the ID photos one at a time', (tester) async {
    setPhone(tester);
    final before = pickIdentityPhoto;
    addTearDown(() => pickIdentityPhoto = before);
    final taken = <IdentityPhoto>[];
    pickIdentityPhoto = (photo, {required bool camera}) async {
      taken.add(photo);
      return XFile.fromData(onePixel, path: '${photo.name}.jpg');
    };
    final backend = Backend('creator');
    backend.gets['/me/identity'] = {
      'available': true,
      'verified': false,
      'needsProfile': false,
      'check': null,
      'retryAfter': null,
    };
    backend.on['POST /me/identity'] = (_) => {
      'id': 'c1',
      'status': 'IN_REVIEW',
      'fullName': null,
      'reason': null,
      'createdAt': DateTime.now().toIso8601String(),
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, IdentityScreen(store: store));
    for (var i = 0; i < 12 && backend.sent.isEmpty; i++) {
      final next = [
        'Prendre la photo',
        'Elle est nette, continuer',
        'Envoyer pour vérification',
      ].map(find.text).firstWhere((f) => f.evaluate().isNotEmpty);
      await tester.ensureVisible(next.first);
      await tester.runAsync(() async {
        await tester.tap(next.first);
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await settle(tester);
    }
    expect(taken.first, IdentityPhoto.front);
    expect(taken.last, IdentityPhoto.selfie);
    expect(backend.sent.single.path, '/me/identity');
    expect(backend.sent.single.body, contains('name="selfie"'));
    await finish(tester);
  });

  testWidgets('marks the notifications as read and changes a choice', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    final store = backend.store();
    addTearDown(store.dispose);
    String? opened;
    store.go = (link) => opened = link;
    await openScreen(tester, NotificationsScreen(store: store));
    expect(find.text('À faire'), findsOneWidget);
    await tapOn(tester, 'Tout marquer comme lu');
    expect(backend.sent.last.path, '/me/notifications/read');
    await tapOn(tester, 'Nouvelle tâche TikTok');
    expect(opened, '/taches');
    await finish(tester);
  });
}
