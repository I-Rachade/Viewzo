import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';
import 'package:viewzo/src/screens/brand_accounts_screen.dart';

import 'backend.dart';

const _pay = {
  'creation': 1500,
  'warmupDay': 300,
  'warmupDays': 7,
  'total': 3600,
};

Map<String, dynamic> _mission({List<String> reasons = const []}) => {
  'id': 'm1',
  'brandName': 'Kiosque',
  'network': 'TIKTOK',
  'city': 'Lomé',
  'mode': 'CREATE',
  'pay': _pay,
  'durationDays': 7,
  'placesLeft': 2,
  'reasons': reasons,
};

Map<String, dynamic> _account(
  String status, {
  Map<String, dynamic>? warmup,
  String? reason,
}) => {
  'id': 'm1',
  'brandName': 'Kiosque',
  'network': 'TIKTOK',
  'city': 'Lomé',
  'mode': 'CREATE',
  'status': status,
  'statusReason': reason,
  'profileUrl': null,
  'photoUrl': null,
  'inviteUrl': null,
  'steps': status == 'ASSIGNED' || status == 'CREATING'
      ? [
          {
            'key': 'EMAIL',
            'title': 'Utilise l’adresse Viewzo',
            'body': 'Le compte est celui de Kiosque dès sa création.',
            'copy': 'kiosque.lome.k3x9t@comptes.viewzo.app',
          },
          {
            'key': 'CREATE',
            'title': 'Crée le compte',
            'body': 'Nom choisi par Kiosque.',
            'copy': 'kiosque.lome',
          },
          {
            'key': 'BIO',
            'title': 'Colle la bio',
            'body': 'Mention et code.',
            'copy': 'Partenaire de Kiosque · VZ-123456',
          },
          {
            'key': 'PHOTO',
            'title': 'Mets la photo de profil',
            'body': 'Photo fournie.',
          },
          {
            'key': 'LINK',
            'title': 'Envoie le lien du compte',
            'body': 'L’équipe vérifie.',
          },
        ]
      : [],
  'pay': _pay,
  'earned': warmup == null ? 0 : 1800,
  'warmup': warmup,
};

Map<String, dynamic> _warmup({bool proof = false, String? running}) => {
  'days': [
    {'date': '2027-01-04', 'status': 'DONE', 'warmupDay': 1},
    {'date': '2027-01-05', 'status': 'DONE', 'warmupDay': 2},
    {'date': '2027-01-06', 'status': 'IN_PROGRESS'},
  ],
  'completedDays': 2,
  'totalDays': 7,
  'currentDay': 3,
  'sessionsToday': 1,
  'sessionsPerDay': 2,
  'sessionMinutes': 15,
  'proofNeededToday': proof,
  'screenshotSent': false,
  'videoSent': false,
  'videoMaxSeconds': 30,
  'finished': false,
  'lastRefusal': null,
  'running': running == null ? null : {'id': 's1', 'startedAt': running},
};

void main() {
  setUpAll(loadFonts);

  testWidgets('shows the pay before accepting, and why a mission is closed', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.gets['/me/brand-missions'] = {
      'missions': [
        _mission(),
        {
          ..._mission(
            reasons: ['Il te faut le niveau 2 : vérifie ton identité.'],
          ),
          'id': 'm2',
          'brandName': 'Agro Plus',
        },
      ],
      'mine': [],
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, BrandAccountsScreen(store: store));
    expect(says('3 600 FCFA'), findsWidgets);
    expect(says('300 FCFA × 7 jours'), findsWidgets);
    expect(find.byKey(const Key('accept-m1')), findsOneWidget);
    expect(find.byKey(const Key('accept-m2')), findsNothing);
    expect(says('Il te faut le niveau 2'), findsOneWidget);
    await finish(tester);
  });

  testWidgets(
    'accepts in one tap, then guides the creation and sends the link',
    (tester) async {
      setPhone(tester);
      final backend = Backend('creator');
      backend.gets['/me/brand-missions'] = {
        'missions': [_mission()],
        'mine': [],
      };
      backend.gets['/me/brand-accounts/m1'] = _account('ASSIGNED');
      backend.on['POST /me/brand-missions/m1/accept'] = (_) =>
          _account('ASSIGNED');
      backend.on['POST /me/brand-accounts/m1/profile'] = (_) =>
          _account('PROFILE_REVIEW');
      final store = backend.store();
      addTearDown(store.dispose);
      await openScreen(tester, BrandAccountsScreen(store: store));
      await tapOn(tester, find.byKey(const Key('accept-m1')));
      expect(says('garanti dès maintenant'), findsOneWidget);
      await tapOn(tester, find.text('Accepter').last);
      expect(
        backend.sent.any((s) => s.path == '/me/brand-missions/m1/accept'),
        isTrue,
      );
      expect(find.text('Créer le compte'), findsOneWidget);
      expect(
        find.text('kiosque.lome.k3x9t@comptes.viewzo.app'),
        findsOneWidget,
      );
      expect(says('celui de Kiosque dès sa création'), findsOneWidget);
      await typeIn(
        tester,
        'profile-link',
        'https://www.tiktok.com/@kiosque.lome',
      );
      await tapOn(tester, find.byKey(const Key('send-profile')));
      expect(backend.lastBody('POST /me/brand-accounts/m1/profile'), {
        'url': 'https://www.tiktok.com/@kiosque.lome',
      });
      expect(says('L’équipe vérifie le nom'), findsOneWidget);
      await finish(tester);
    },
  );

  testWidgets('shows what the team asked to fix', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.gets['/me/brand-accounts/m1'] = _account(
      'CREATING',
      reason: 'Le code VZ manque dans la bio',
    );
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, BrandAccountScreen(store: store, accountId: 'm1'));
    expect(find.text('À corriger'), findsWidgets);
    expect(find.text('Le code VZ manque dans la bio'), findsOneWidget);
    await finish(tester);
  });

  testWidgets(
    'runs a warm-up session with its timer and sends the day 3 proofs',
    (tester) async {
      setPhone(tester);
      final backend = Backend('creator');
      backend.gets['/me/brand-accounts/m1'] = _account(
        'WARMUP',
        warmup: _warmup(proof: true),
      );
      final started = DateTime.now()
          .subtract(const Duration(minutes: 3))
          .toUtc()
          .toIso8601String();
      backend.on['POST /me/brand-accounts/m1/sessions'] = (_) =>
          _account('WARMUP', warmup: _warmup(proof: true, running: started));
      backend.on['POST /me/brand-accounts/m1/warmup-proofs'] = (_) =>
          _account('WARMUP', warmup: _warmup(proof: true));
      var pickedVideoMax = 0;
      pickFeedScreenshot = () async =>
          XFile.fromData(Uint8List.fromList([1, 2, 3]), name: 'fil.png');
      pickScreenVideo = (max) async {
        pickedVideoMax = max;
        return XFile.fromData(Uint8List.fromList([4, 5, 6]), name: 'ecran.mp4');
      };
      final store = backend.store();
      addTearDown(store.dispose);
      await openScreen(
        tester,
        BrandAccountScreen(store: store, accountId: 'm1'),
      );
      expect(says('jour 3 sur 7'), findsWidgets);
      expect(says('1 sur 2 sessions'), findsOneWidget);
      await tapOn(tester, find.byKey(const Key('start-session')));
      expect(find.byKey(const Key('session-clock')), findsOneWidget);
      expect(says('Encore 12 min'), findsOneWidget);
      await tapOn(tester, find.byKey(const Key('send-screenshot')));
      await tapOn(tester, find.byKey(const Key('send-video')));
      expect(pickedVideoMax, 30);
      final proofs = backend.sent
          .where((s) => s.path == '/me/brand-accounts/m1/warmup-proofs')
          .toList();
      expect(proofs, hasLength(2));
      expect(proofs.first.body, contains('SCREENSHOT'));
      expect(proofs.last.body, contains('VIDEO'));
      await finish(tester);
    },
  );
}
