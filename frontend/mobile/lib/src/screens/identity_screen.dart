import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../identity_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

/// The three photos of a verification, one per screen.
enum IdentityPhoto {
  front(
    'Le recto de ta pièce',
    'en entier, à plat, sans reflet',
    'Place ta pièce dans le cadre',
  ),
  back(
    'Le verso de ta pièce',
    'retourne-la, un passeport n’en a pas besoin',
    'Place ta pièce dans le cadre',
  ),
  selfie(
    'Ton selfie',
    'de face, bien éclairé, sans lunettes',
    'Place ton visage dans le cadre',
  );

  const IdentityPhoto(this.title, this.hint, this.frame);
  final String title;
  final String hint;
  final String frame;
}

/// Takes a photo, or picks one already taken; replaced in tests.
Future<XFile?> Function(IdentityPhoto photo, {required bool camera})
pickIdentityPhoto = (photo, {required camera}) => ImagePicker().pickImage(
  source: camera ? ImageSource.camera : ImageSource.gallery,
  preferredCameraDevice: photo == IdentityPhoto.selfie
      ? CameraDevice.front
      : CameraDevice.rear,
  // Small enough to go through on a mobile connection.
  maxWidth: 1600,
  maxHeight: 1600,
  imageQuality: 85,
);

/// Level 2: the ID and a selfie, checked at once, then by the team when the
/// check can't decide alone.
class IdentityScreen extends StatefulWidget {
  const IdentityScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<IdentityScreen> createState() => _IdentityScreenState();
}

class _IdentityScreenState extends State<IdentityScreen> {
  late final _status = Loaded(store.api.identity)..load();
  final _photos = <IdentityPhoto, Uint8List>{};
  IdentityPhoto _step = IdentityPhoto.front;
  bool _busy = false;
  String? _error;

  AppStore get store => widget.store;

  @override
  void dispose() {
    _status.dispose();
    super.dispose();
  }

  Future<void> _take({required bool camera}) async {
    final step = _step;
    try {
      final file = await pickIdentityPhoto(step, camera: camera);
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (mounted) {
        setState(() {
          _photos[step] = bytes;
          _error = null;
        });
      }
    } on PlatformException {
      if (mounted) {
        setState(
          () => _error =
              'L’appareil photo ne s’ouvre pas. Autorise-le dans les '
              'réglages, ou choisis une photo.',
        );
      }
    }
  }

  void _show(IdentityPhoto step) => setState(() {
    _step = step;
    _error = null;
  });

  Future<void> _submit() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await store.api.submitIdentity(
        front: _photos[IdentityPhoto.front]!,
        back: _photos[IdentityPhoto.back],
        selfie: _photos[IdentityPhoto.selfie]!,
      );
      await _status.load();
      _photos.clear();
      _step = IdentityPhoto.front;
      store.setUser(await store.api.me());
      store.refreshTodo();
      if (store.money.value != null) store.money.load();
    } catch (e) {
      _error = messageOf(e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _status,
    builder: (context, _) {
      final status = _status.value;
      return PopScope(
        canPop: _step == IdentityPhoto.front || _busy,
        onPopInvokedWithResult: (popped, _) {
          if (!popped) _show(IdentityPhoto.values[_step.index - 1]);
        },
        child: Scaffold(
          appBar: AppBar(title: const Text('Identité')),
          body: SafeArea(
            child: ListView(
              padding: pagePadding,
              children: status == null
                  ? [Waiting(error: _status.error, onRetry: _status.load)]
                  : [_state(status) ?? _capture(status)],
            ),
          ),
        ),
      );
    },
  );

  /// Nothing to photograph now: verified, being looked at, or closed.
  Widget? _state(IdentityStatus status) {
    final check = status.check;
    if (status.verified) {
      return EmptyPanel(
        icon: LucideIcons.shieldCheck,
        title: 'Ton identité est vérifiée',
        text: [
          if (check?.fullName != null) 'Au nom de ${check!.fullName}.',
          'Les retraits et toutes les tâches sont ouverts.',
        ].join(' '),
        action: VzButton(
          store.mode == Mode.creator ? 'Voir mes gains' : 'Mon portefeuille',
          onPressed: () => store.go('/wallet'),
        ),
      );
    }
    if (!status.available) {
      return const EmptyPanel(
        icon: LucideIcons.shield,
        title: 'La vérification ouvre bientôt',
        text: 'Tu recevras une notification.',
      );
    }
    if (status.needsProfile) {
      return EmptyPanel(
        icon: LucideIcons.userRound,
        title: 'Active d’abord un profil',
        text: 'Créateur ou annonceur, selon ce que tu veux faire.',
        action: VzButton('Mon profil', onPressed: () => store.go('/profil')),
      );
    }
    if (check?.status == 'IN_REVIEW') {
      return const EmptyPanel(
        icon: LucideIcons.clock,
        title: 'L’équipe regarde ton dossier',
        text: 'Réponse en général sous 48 heures, avec une notification.',
      );
    }
    if (status.retryAfter case final after?) {
      return EmptyPanel(
        icon: LucideIcons.clock,
        title: 'Réessaie à partir du ${day(after)}',
        text: ['Trop d’essais refusés.', ?check?.reason].join(' '),
      );
    }
    return null;
  }

  Widget _capture(IdentityStatus status) {
    final check = status.check;
    final photo = _photos[_step];
    final selfie = _step == IdentityPhoto.selfie;
    final asked = check?.status == 'ABANDONED' && check?.reason != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (check?.status == 'DECLINED' || asked)
          Note(
            [?check?.reason, 'Reprends les photos ci-dessous.'].join(' '),
            title: asked
                ? 'L’équipe a besoin de nouvelles photos'
                : 'Ta dernière demande a été refusée',
            tone: PillTone.refused,
            margin: const EdgeInsets.only(bottom: 14),
          ),
        Semantics(
          label: 'Étape ${_step.index + 1} sur 3',
          child: Row(
            spacing: 6,
            children: [
              for (final p in IdentityPhoto.values)
                Expanded(
                  child: Container(
                    height: 6,
                    decoration: BoxDecoration(
                      color: p.index <= _step.index
                          ? VzColors.violet
                          : ShadTheme.of(context).colorScheme.border,
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Semantics(
          header: true,
          child: Text(_step.title, style: ShadTheme.of(context).textTheme.h3),
        ),
        const SizedBox(height: 2),
        Hint('Étape ${_step.index + 1} sur 3 · ${_step.hint}'),
        const SizedBox(height: 14),
        _Frame(step: _step, photo: photo),
        const SizedBox(height: 14),
        if (_error != null)
          ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
        if (photo == null) ...[
          VzButton(
            'Prendre la photo',
            icon: LucideIcons.camera,
            onPressed: () => _take(camera: true),
          ),
          const SizedBox(height: 4),
          VzLink(
            'Choisir une photo déjà prise',
            center: true,
            onTap: () => _take(camera: false),
          ),
          if (_step == IdentityPhoto.back)
            VzLink(
              'J’ai un passeport, passer',
              center: true,
              onTap: () => _show(IdentityPhoto.selfie),
            ),
        ] else ...[
          VzButton(
            selfie ? 'Envoyer pour vérification' : 'Elle est nette, continuer',
            kind: selfie ? ButtonKind.coral : ButtonKind.primary,
            busy: _busy,
            onPressed: selfie
                ? _submit
                : () => _show(IdentityPhoto.values[_step.index + 1]),
          ),
          const SizedBox(height: 10),
          VzButton(
            'Reprendre la photo',
            kind: ButtonKind.outline,
            onPressed: _busy ? null : () => _take(camera: true),
          ),
        ],
        const SizedBox(height: 14),
        const Note(
          'Tes photos vont chez Didit, notre prestataire. Viewzo garde '
          'seulement le résultat.',
          icon: LucideIcons.lock,
        ),
      ],
    );
  }
}

/// The dark frame: where to put the ID or the face, then the photo taken.
class _Frame extends StatelessWidget {
  const _Frame({required this.step, required this.photo});
  final IdentityPhoto step;
  final Uint8List? photo;

  @override
  Widget build(BuildContext context) {
    final selfie = step == IdentityPhoto.selfie;
    final bytes = photo;
    return AspectRatio(
      aspectRatio: 1.15,
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: VzColors.ink,
          borderRadius: BorderRadius.circular(20),
          border: bytes == null
              ? null
              : Border.all(color: VzColors.paid, width: 3),
        ),
        child: bytes != null
            ? Image.memory(
                bytes,
                fit: BoxFit.contain,
                semanticLabel: 'Ta photo',
                errorBuilder: (_, _, _) => const Icon(
                  LucideIcons.image,
                  size: 36,
                  color: Colors.white,
                ),
              )
            : Center(
                child: FractionallySizedBox(
                  widthFactor: selfie ? 0.5 : 0.82,
                  heightFactor: selfie ? 0.82 : 0.62,
                  child: Container(
                    alignment: Alignment.center,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      border: Border.all(color: VzColors.lilac, width: 2),
                      borderRadius: BorderRadius.circular(selfie ? 999 : 14),
                    ),
                    child: Text(
                      step.frame,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: Color(0xFFD9D6E8),
                        fontSize: 14,
                      ),
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}
