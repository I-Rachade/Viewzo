import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/screens/market_screen.dart';
import 'package:viewzo/src/screens/my_shop_screen.dart';

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

const shopRef = {
  'slug': 'akossiwa-couture',
  'name': 'Akossiwa Couture',
  'country': 'TG',
  'city': 'Lomé',
  'logoUrl': null,
  'verified': true,
};

Map<String, dynamic> product({
  String id = 'p1',
  String name = 'Robe en pagne',
  int price = 15000,
  int? stock = 4,
  List<Map<String, dynamic>> variants = const [],
}) => {
  'id': id,
  'name': name,
  'price': price,
  'stock': stock,
  'condition': 'NEW',
  'categoryId': 'mode',
  'images': <String>[],
  'variants': variants,
  'createdAt': '2026-12-01T10:00:00.000Z',
  'shop': shopRef,
};

void main() {
  void phone(WidgetTester tester) {
    tester.view.physicalSize = const Size(1170, 3600);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  testWidgets('browses the Marché and orders on WhatsApp with a code', (
    tester,
  ) async {
    phone(tester);
    Object? ordered;
    Uri? opened;
    final client = MockClient((request) async {
      switch (request.url.path) {
        case '/market/categories':
          return json([
            {'id': 'mode', 'name': 'Mode', 'emoji': '👗', 'count': 1},
            {'id': 'maison', 'name': 'Maison', 'emoji': null, 'count': 0},
          ]);
        case '/market/products':
          return json({
            'total': 1,
            'page': 1,
            'pages': 1,
            'items': [
              product(
                variants: [
                  {
                    'name': 'Taille',
                    'values': ['M', 'L'],
                  },
                ],
              ),
            ],
          });
        case '/market/products/p1':
          return json({
            ...product(
              variants: [
                {
                  'name': 'Taille',
                  'values': ['M', 'L'],
                },
              ],
            ),
            'description': 'Coupe droite, wax 100 % coton.',
            'category': {'id': 'mode', 'name': 'Mode', 'emoji': '👗'},
            'more': [product(id: 'p2', name: 'Chemise wax', price: 9000)],
          });
        case '/market/products/p1/order':
          ordered = jsonDecode(request.body);
          return json({
            'code': 'VZ7K2QA',
            'message': 'Bonjour, je commande Robe en pagne. Code VZ7K2QA',
            'total': 30000,
            'whatsappUrl': 'https://wa.me/22890111003?text=VZ7K2QA',
          }, 201);
      }
      return http.Response('', 404);
    });
    final api = ApiClient(client: client);

    await tester.pumpWidget(VzApp(home: MarketScreen(api: api)));
    await tester.pumpAndSettle();

    expect(find.text('1 produit'), findsOneWidget);
    expect(find.text('👗 Mode'), findsOneWidget);
    // Empty categories stay out of the way.
    expect(find.text('Maison'), findsNothing);
    expect(find.text('15 000 FCFA'), findsOneWidget);

    await tester.tap(find.text('Robe en pagne'));
    await tester.pumpAndSettle();
    expect(find.text('Coupe droite, wax 100 % coton.'), findsOneWidget);
    expect(find.text('Chemise wax'), findsOneWidget);
    expect(find.text('Plus que 4'), findsOneWidget);

    // Now the product page alone, to catch the WhatsApp link it opens.
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(
      VzApp(
        home: MarketProductScreen(
          api: api,
          productId: 'p1',
          launch: (uri) async {
            opened = uri;
            return true;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    // The size must be chosen first.
    await tester.tap(find.textContaining('Commander ·'));
    await tester.pumpAndSettle();
    expect(find.text('Choisis : taille'), findsOneWidget);
    expect(ordered, isNull);

    await tester.tap(find.text('L'));
    await tester.tap(find.byTooltip('Plus'));
    await tester.pumpAndSettle();
    expect(find.text('Commander · 30 000 FCFA'), findsOneWidget);
    await tester.tap(find.textContaining('Commander ·'));
    await tester.pumpAndSettle();

    expect(ordered, {'quantity': 2, 'variant': 'Taille : L'});
    expect(find.text('VZ7K2QA'), findsOneWidget);
    expect(find.textContaining('Total 30 000 FCFA'), findsOneWidget);

    await tester.tap(find.text('Ouvrir WhatsApp'));
    await tester.pumpAndSettle();
    expect(opened.toString(), 'https://wa.me/22890111003?text=VZ7K2QA');
  });

  testWidgets('a seller adds a product with a photo', (tester) async {
    phone(tester);
    Map<String, dynamic>? created;
    var uploads = 0;
    final products = <Map<String, dynamic>>[];
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/me/market/shop') {
        return json({
          'shop': {
            'id': 's1',
            'slug': 'akossiwa-couture',
            'name': 'Akossiwa Couture',
            'country': 'TG',
            'whatsapp': '+22890111003',
            'suspendedAt': null,
          },
          'stats': {
            'products': products.length,
            'published': products.length,
            'orders30d': 1,
            'views': 12,
          },
        });
      }
      if (path == '/me/market/products' && request.method == 'GET') {
        return json(products);
      }
      if (path == '/me/market/orders') {
        return json([
          {
            'id': 'o1',
            'code': 'VZ7K2QA',
            'productId': 'p0',
            'name': 'Sac en raphia',
            'variant': null,
            'quantity': 1,
            'unitPrice': 8000,
            'createdAt': '2026-12-10T09:00:00.000Z',
          },
        ]);
      }
      if (path == '/market/categories') {
        return json([
          {'id': 'mode', 'name': 'Mode', 'emoji': null, 'count': 3},
        ]);
      }
      if (path == '/me/market/images') {
        uploads++;
        return json({'id': 'img1', 'url': 'http://localhost/img1'}, 201);
      }
      if (path == '/me/market/products' && request.method == 'POST') {
        created = jsonDecode(request.body) as Map<String, dynamic>;
        final row = {
          'id': 'p1',
          ...created!,
          'images': [
            {'id': 'img1', 'url': 'http://localhost/img1'},
          ],
          'variants': <Object>[],
          'hiddenAt': null,
          'views': 0,
          'orders': 0,
        };
        products.add(row);
        return json(row, 201);
      }
      return http.Response('', 404);
    });
    final api = ApiClient(client: client);

    await tester.pumpWidget(
      VzApp(
        home: MyShopScreen(
          api: api,
          country: 'TG',
          pickPhoto: () async => XFile.fromData(
            Uint8List.fromList([255, 216, 255, 224]),
            path: 'robe.jpg',
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Produits (0)'), findsOneWidget);
    expect(find.text('12'), findsOneWidget);

    await tester.tap(find.text('Produit'));
    await tester.pumpAndSettle();
    expect(find.text('Nouveau produit'), findsOneWidget);

    await tester.tap(find.byIcon(LucideIcons.imagePlus));
    await tester.pumpAndSettle();
    expect(uploads, 1);

    final inputs = find.byType(EditableText);
    await tester.enterText(inputs.at(0), 'Robe en pagne');
    await tester.enterText(inputs.at(1), '15 000');
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Mode').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Neuf'));
    await tester.tap(find.text('Enregistrer'));
    await tester.pumpAndSettle();

    expect(created, {
      'name': 'Robe en pagne',
      'price': 15000,
      'stock': null,
      'description': null,
      'categoryId': 'mode',
      'condition': 'NEW',
      'images': ['img1'],
      'published': true,
      'active': true,
    });
    expect(find.text('Produits (1)'), findsOneWidget);
    expect(find.text('En ligne'), findsOneWidget);

    await tester.tap(find.text('Commandes (1)'));
    await tester.pumpAndSettle();
    expect(find.text('VZ7K2QA'), findsOneWidget);
    expect(find.text('1 × Sac en raphia'), findsOneWidget);
  });
}
