import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:viewzo/main.dart';
import 'package:viewzo/src/api_client.dart';
import 'package:viewzo/src/market_models.dart';
import 'package:viewzo/src/screens/my_shop_screen.dart';

http.Response json(Object body, [int status = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status);

Map<String, dynamic> order(Map<String, dynamic>? delivery) => {
  'id': 'o1',
  'code': 'VZAB12C',
  'productId': null,
  'name': 'Sac en cuir',
  'variant': null,
  'quantity': 2,
  'unitPrice': 12000,
  'createdAt': DateTime.now().toUtc().toIso8601String(),
  'buyerName': 'Kofi',
  'buyerPhone': '+22890112233',
  'deliveryAddress': 'Bè Kpota, près de la pharmacie',
  'deliveryLatitude': 6.13,
  'deliveryLongitude': 1.22,
  'delivery': delivery,
};

void main() {
  testWidgets('a shop confirms an order and sends it to Zedeka', (
    tester,
  ) async {
    // The test font draws every letter as a wide square: a wide screen.
    tester.view.physicalSize = const Size(1500, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    var current = ShopOrder.fromJson(order(null));
    var sent = 0;
    final client = MockClient((request) async {
      if (request.url.path == '/me/market/orders/o1/delivery') {
        sent++;
        return json({'status': 'PENDING'}, 201);
      }
      return http.Response('', 404);
    });
    final api = ApiClient(client: client);
    late StateSetter rebuild;
    await tester.pumpWidget(
      VzApp(
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, setState) {
              rebuild = setState;
              return ShopOrderCard(
                order: current,
                api: api,
                onChanged: () async => rebuild(
                  () => current = ShopOrder.fromJson(
                    order({
                      'status': 'ACCEPTED',
                      'fee': 700,
                      'cashToCollect': 24700,
                      'courier': 'Komi',
                    }),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('Kofi'), findsOneWidget);
    await tester.tap(find.text('Confirmer et envoyer à Zedeka'));
    await tester.pumpAndSettle();

    expect(sent, 1);
    expect(find.textContaining('Livreur en route vers toi · Komi'), findsOne);
    expect(find.text('Annuler la livraison'), findsOneWidget);
    expect(find.text('Confirmer et envoyer à Zedeka'), findsNothing);
  });

  test('an order sent on WhatsApp has no delivery buttons', () {
    final o = ShopOrder.fromJson({
      ...order(null),
      'buyerName': null,
      'buyerPhone': null,
      'deliveryAddress': null,
    });
    expect(o.wantsDelivery, isFalse);
    expect(o.canSend, isFalse);
    final released = ShopOrder.fromJson(
      order({'status': 'RELEASED', 'fee': 0, 'cashToCollect': 0}),
    );
    expect(released.canSend, isTrue);
    expect(released.canCancel, isFalse);
  });
}
