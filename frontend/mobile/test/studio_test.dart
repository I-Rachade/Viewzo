import 'package:flutter_test/flutter_test.dart';
import 'package:viewzo/src/screens/video_studio_screen.dart';

import 'backend.dart';

void main() {
  setUpAll(loadFonts);

  testWidgets('the studio stays closed while the module is off', (
    tester,
  ) async {
    setPhone(tester);
    final backend = Backend('creator');
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, VideoStudioScreen(store: store));
    expect(
      find.text('Le Studio vidéo n’est pas ouvert pour le moment'),
      findsOneWidget,
    );
    expect(find.text('Choisir une vidéo'), findsNothing);
    await finish(tester);
  });

  testWidgets('once switched on, it offers to pick a video', (tester) async {
    setPhone(tester);
    final backend = Backend('creator');
    backend.gets['/modules'] = ['MARKETPLACE', 'VIDEO_STUDIO'];
    var asked = 0;
    pickStudioVideo = () async {
      asked++;
      return null;
    };
    final store = backend.store();
    addTearDown(store.dispose);
    await openScreen(tester, VideoStudioScreen(store: store));
    expect(store.studioOn, isTrue);
    await tapOn(tester, 'Choisir une vidéo');
    expect(asked, 1);
    await finish(tester);
  });
}
