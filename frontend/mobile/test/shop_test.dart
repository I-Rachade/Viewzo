import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';
import 'package:viewzo/src/market_models.dart';
import 'package:viewzo/src/screens/my_shop_screen.dart';
import 'package:viewzo/src/screens/product_editor_screen.dart';
import 'package:viewzo/src/ui/parts.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  Map<String, dynamic> order(Backend b, [int i = 0]) =>
      (b.gets['/me/market/orders'] as List)[i] as Map<String, dynamic>;

  testWidgets('the order that waits comes first and goes to the courier', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final id = order(backend)['id'];
    await openApp(tester, backend);
    await openTab(tester, 'Boutique');
    expect(find.text('Wax & Co'), findsOneWidget);
    expect(find.text('VZ4821K'), findsOneWidget);
    expect(find.text('Sac cabas wax est épuisé'), findsOneWidget);
    await tapOn(tester, 'Confirmer la livraison');
    expect(backend.sent.last.path, '/me/market/orders/$id/delivery');
    await finish(tester);
  });

  testWidgets('an order is cancelled only after a yes', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final id = order(backend)['id'];
    await openApp(tester, backend);
    await openTab(tester, 'Boutique');
    await tapOn(tester, 'VZ4821K');
    expect(find.text('Tokoin, près de la pharmacie'), findsOneWidget);
    await tapOn(tester, 'Annuler la commande');
    await tapOn(tester, 'Garder');
    expect(backend.sent, isEmpty);

    await tapOn(tester, 'VZ4821K');
    await tapOn(tester, 'Annuler la commande');
    await tapOn(tester, find.text('Annuler la commande').last);
    expect(backend.lastBody('PATCH /me/market/orders/$id'), {
      'state': 'CANCELLED',
    });
    await finish(tester);
  });

  testWidgets('a product needs a photo and a category to go online', (
    tester,
  ) async {
    setPhone(tester);
    final before = pickShopPhotos;
    addTearDown(() => pickShopPhotos = before);
    pickShopPhotos = ({required bool camera}) async {
      return [XFile.fromData(onePixel, path: 'robe.jpg')];
    };
    final backend = Backend('advertiser');
    backend.on['POST /me/market/images'] = (_) => {
      'id': 'img1',
      'url': 'http://test/img1',
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(
      tester,
      ProductEditorScreen(
        store: store,
        categories: [
          for (final c in backend.gets['/market/categories'] as List)
            MarketCategory.fromJson(c as Map<String, dynamic>),
        ],
      ),
    );
    await typeIn(tester, 'Nom', 'Robe en pagne');
    await typeIn(tester, 'Prix, en FCFA', '15000');
    await tapOn(tester, 'Mettre en ligne');
    expect(says('Ajoute au moins une photo'), findsOneWidget);
    await tester.runAsync(() async {
      await tester.tap(find.text('Photo'));
      await Future<void>.delayed(const Duration(milliseconds: 200));
    });
    await settle(tester);
    await tapOn(tester, 'Mettre en ligne');
    expect(says('Choisis une catégorie'), findsOneWidget);
    await tapOn(tester, 'Catégorie');
    await tapOn(tester, 'Mode');
    await tapOn(tester, 'Mettre en ligne');

    expect(backend.lastBody('POST /me/market/products'), {
      'name': 'Robe en pagne',
      'price': 15000,
      'stock': null,
      'description': null,
      'categoryId': 'mode',
      'condition': 'NEW',
      'images': ['img1'],
      'variants': <Object>[],
      'published': true,
    });
    await finish(tester);
  });

  testWidgets('saving the shop keeps what the form does not show', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final shop =
        (backend.gets['/me/market/shop'] as Map)['shop']
            as Map<String, dynamic>;
    backend.on['PUT /me/market/shop'] = (body) => {
      ...shop,
      ...body as Map<String, dynamic>,
    };
    await openApp(tester, backend);
    await openTab(tester, 'Boutique');
    await tapOn(tester, 'Réglages');
    await typeIn(tester, 'shop-tagline', 'Le wax de Lomé');
    await tapOn(tester, 'Enregistrer');
    final body = backend.lastBody('PUT /me/market/shop') as Map;
    expect(body['tagline'], 'Le wax de Lomé');
    expect(body['slug'], shop['slug']);
    expect(body['zedeka'], shop['zedeka']);
    expect(body['pickupLatitude'], shop['pickupLatitude']);
    // The API refuses keys it does not know.
    expect(body.keys, isNot(contains('zedekaAvailable')));
    await finish(tester);
  });

  testWidgets('without a shop, the tab opens one', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    (backend.gets['/me/market/shop'] as Map)['shop'] = null;
    await openApp(tester, backend);
    await openTab(tester, 'Boutique');
    expect(find.text('Ouvre ta boutique'), findsOneWidget);
    await typeIn(tester, 'shop-name', 'Chez Kossi');
    await tapOn(tester, 'Ouvrir ma boutique');
    final body = backend.lastBody('PUT /me/market/shop') as Map;
    expect(body['name'], 'Chez Kossi');
    expect(body['country'], 'TG');
    expect(body.keys, isNot(contains('zedeka')));
    await finish(tester);
  });

  testWidgets('announces a live with chosen products', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    await openApp(tester, backend);
    await openTab(tester, 'Boutique');
    await tapOn(tester, says('Lives'));
    await tapOn(tester, 'Annoncer mon live');
    await tester.enterText(find.byType(EditableText).first, 'Soldes wax');
    await tapOn(tester, 'Robe wax longue');
    await tapOn(tester, find.widgetWithText(VzButton, 'Annoncer mon live'));
    final body = backend.lastBody('POST /me/market/lives') as Map;
    expect(body['title'], 'Soldes wax');
    expect(body['productIds'], hasLength(1));
    expect(body['public'], isTrue);
    await finish(tester);
  });

  testWidgets('answers a question of the team', (tester) async {
    setPhone(tester);
    final backend = Backend('advertiser');
    final q =
        (backend.gets['/me/market/questions'] as List).first
            as Map<String, dynamic>;
    q['answer'] = null;
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, ShopQuestionsScreen(store: store));
    await tapOn(tester, 'Répondre');
    expect(backend.sent, isEmpty);
    await tester.enterText(find.byType(EditableText), 'Oui, hier soir.');
    await tapOn(tester, 'Répondre');
    expect(backend.sent.last.body, {'answer': 'Oui, hier soir.'});
    await finish(tester);
  });

  test('says what an order waits for', () {
    final json = order(Backend('advertiser'));
    ShopOrder from(Map<String, dynamic> more) =>
        ShopOrder.fromJson({...json, ...more});
    expect(from({}).state, OrderState.toConfirm);
    expect(from({}).closedHere, isFalse);
    expect(
      from({'cancelledAt': '2026-12-29T10:00:00.000Z'}).closedHere,
      isTrue,
    );
  });
}
