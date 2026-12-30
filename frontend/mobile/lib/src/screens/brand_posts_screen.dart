import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../brand_post_models.dart';
import '../creator_models.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/links.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

/// Picks the screenshot of the published post; replaced in tests.
Future<XFile?> Function() pickBrandProof = () => ImagePicker().pickImage(
  source: ImageSource.gallery,
  maxWidth: 2000,
  imageQuality: 85,
);

String _network(String code) {
  for (final n in SocialNetwork.values) {
    if (n.code == code) return n.label;
  }
  return code;
}

PillTone _tone(String status) => switch (status) {
  'RELEASED' => PillTone.violet,
  'LATE' => PillTone.pending,
  'PUBLISHED' || 'VERIFIED' => PillTone.paid,
  _ => PillTone.neutral,
};

/// "Publications du jour" of the brand accounts (step 68): late ones first,
/// then those to publish now, the next ones, and those open for replies.
class BrandPostsScreen extends StatefulWidget {
  const BrandPostsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<BrandPostsScreen> createState() => _BrandPostsScreenState();
}

class _BrandPostsScreenState extends State<BrandPostsScreen> {
  List<BrandPost>? _posts;
  String? _error;

  ApiClient get api => widget.store.api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final posts = await api.brandPosts();
      if (mounted) {
        setState(() {
          _posts = posts;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  Future<void> _open(BrandPost post) async {
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => BrandPublishScreen(api: api, post: post),
      ),
    );
    await _load();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Publications du jour')),
    body: SafeArea(
      child: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: pagePadding,
          children: _posts == null
              ? [Waiting(error: _error, onRetry: _load)]
              : _body(_posts!),
        ),
      ),
    ),
  );

  List<Widget> _body(List<BrandPost> posts) {
    if (posts.isEmpty) {
      return [
        const EmptyPanel(
          icon: LucideIcons.calendarClock,
          title: 'Aucune publication prévue',
          text:
              'Quand une marque planifie une vidéo sur un de tes comptes '
              'marque, elle arrive ici au début de sa fenêtre.',
        ),
      ];
    }
    List<BrandPost> of(bool Function(BrandPost) test) =>
        posts.where(test).toList();
    final groups = [
      ('En retard', of((p) => p.status == 'LATE')),
      ('À publier maintenant', of((p) => p.status == 'RELEASED')),
      ('Bientôt', of((p) => p.status == 'QUEUED')),
      ('Répondre aux commentaires', of((p) => p.openForReplies)),
    ];
    return [
      for (final (title, list) in groups)
        if (list.isNotEmpty)
          RowPanel(title: title, children: [for (final p in list) _row(p)]),
    ];
  }

  Widget _row(BrandPost p) {
    final when = switch (p.status) {
      'QUEUED' => p.windowStart == null ? '' : nearDayTime(p.windowStart!),
      'RELEASED' ||
      'LATE' => 'fenêtre ${windowText(p.windowStart, p.windowEnd)}',
      _ => p.repliesUntil == null ? '' : 'jusqu’à ${dayTime(p.repliesUntil!)}',
    };
    return RowItem(
      icon: LucideIcons.clapperboard,
      tone: _tone(p.status),
      title: '${p.at} · ${_network(p.network)}',
      subtitle: '${p.brand} · ${p.title}${when.isEmpty ? '' : ' · $when'}',
      trailing: Pill(
        brandPostLabels[p.status] ?? p.status,
        tone: _tone(p.status),
      ),
      onTap: p.status == 'QUEUED' ? null : () => _open(p),
    );
  }
}

/// Publishing in four steps (download, copy the caption, switch on the
/// network's boxes, send link and screenshot), then replies for 48 h.
class BrandPublishScreen extends StatefulWidget {
  const BrandPublishScreen({super.key, required this.api, required this.post});
  final ApiClient api;
  final BrandPost post;

  @override
  State<BrandPublishScreen> createState() => _BrandPublishScreenState();
}

class _BrandPublishScreenState extends State<BrandPublishScreen> {
  final _url = TextEditingController();
  final _comment = TextEditingController();
  bool _downloaded = false;
  bool _copied = false;
  bool _branded = false;
  bool _aiLabel = false;
  XFile? _shot;
  bool _busy = false;
  String? _error;
  late bool _published = !widget.post.toPublish;
  ReplySuggestions? _suggestions;
  int _replies = 0;

  BrandPost get post => widget.post;

  @override
  void initState() {
    super.initState();
    _replies = post.replies;
  }

  @override
  void dispose() {
    _url.dispose();
    _comment.dispose();
    super.dispose();
  }

  bool get _boxes => _branded && (!post.aiGenerated || _aiLabel);

  Future<void> _send() async {
    final shot = _shot;
    if (shot == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.publishBrandPost(
        post.id,
        url: _url.text.trim(),
        brandedContent: _branded,
        aiLabel: _aiLabel,
        bytes: await shot.readAsBytes(),
        filename: shot.name,
        capturedAt: await shot.lastModified(),
      );
      if (mounted) {
        setState(() {
          _published = true;
          _busy = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  Future<void> _suggest() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final s = await widget.api.suggestBrandReplies(
        post.id,
        _comment.text.trim(),
      );
      if (mounted) {
        setState(() {
          _suggestions = s;
          _busy = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  Future<void> _replied() async {
    try {
      final n = await widget.api.brandRepliesDone(post.id);
      if (mounted) {
        setState(() {
          _replies = n;
          _suggestions = null;
          _comment.clear();
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('Publier · ${post.at}')),
    body: SafeArea(
      child: ListView(
        padding: pagePadding,
        children: [
          Hint(
            '${_network(post.network)} · Partenaire de ${post.brand} · '
            'fenêtre ${windowText(post.windowStart, post.windowEnd)}',
          ),
          const SizedBox(height: 12),
          if (post.status == 'LATE' && !_published)
            Note(
              'La fenêtre est passée. Publie dès que possible, elle sera '
              'payée à moitié prix.'
              '${post.reassignAt == null ? '' : ' Après le ${dayTime(post.reassignAt!)}, le compte sera confié à un autre créateur.'}',
              tone: PillTone.pending,
              title: 'En retard',
              margin: const EdgeInsets.only(bottom: 12),
            ),
          ...(_published ? _repliesPart() : _guide()),
          ErrorNote(_error, margin: const EdgeInsets.only(top: 12)),
        ],
      ),
    ),
  );

  List<Widget> _guide() {
    if (!post.canPublish) {
      return [
        const Note(
          'Cette publication n’est plus ouverte.',
          tone: PillTone.refused,
        ),
      ];
    }
    final caption = post.fullCaption;
    return [
      Panel(
        title: '1. Télécharger',
        trailing: _downloaded ? const Pill('Fait', tone: PillTone.paid) : null,
        children: [
          for (final f in post.files)
            VzButton(
              '${f.name} · ${(f.sizeBytes / 1048576).ceil()} Mo',
              kind: ButtonKind.outline,
              icon: LucideIcons.download,
              onPressed: () {
                setState(() => _downloaded = true);
                openLink(f.url);
              },
            ),
          if (post.sound != null) Hint('Son à utiliser : ${post.sound}'),
        ],
      ),
      const SizedBox(height: 12),
      Panel(
        title: '2. Copier la légende',
        trailing: _copied ? const Pill('Fait', tone: PillTone.paid) : null,
        children: [
          Text(
            caption.isEmpty
                ? 'Pas de légende : publie la vidéo seule.'
                : caption,
          ),
          if (caption.isNotEmpty)
            VzButton(
              'Copier la légende',
              kind: ButtonKind.outline,
              icon: LucideIcons.copy,
              onPressed: () {
                Clipboard.setData(ClipboardData(text: caption));
                setState(() => _copied = true);
              },
            ),
        ],
      ),
      const SizedBox(height: 12),
      Panel(
        title: '3. Activer sur ${_network(post.network)}',
        trailing: _boxes ? const Pill('Fait', tone: PillTone.paid) : null,
        children: [
          SwitchRow(
            title: 'Contenu de marque activé',
            hint: 'Partenariat rémunéré, visible sur la capture',
            value: _branded,
            onChanged: (v) => setState(() => _branded = v),
          ),
          if (post.aiGenerated)
            SwitchRow(
              title: 'Étiquette IA activée',
              hint: 'La marque a indiqué une vidéo générée par IA',
              value: _aiLabel,
              onChanged: (v) => setState(() => _aiLabel = v),
            ),
        ],
      ),
      const SizedBox(height: 12),
      Panel(
        title: '4. Envoyer la preuve',
        children: [
          Field(
            'Lien de la publication',
            child: ShadInput(
              key: const Key('brand-url'),
              controller: _url,
              keyboardType: TextInputType.url,
              placeholder: Text(
                post.network == 'TIKTOK'
                    ? 'https://www.tiktok.com/${post.at}/video/…'
                    : 'https://…',
              ),
              onChanged: (_) => setState(() {}),
            ),
          ),
          VzButton(
            _shot == null ? 'Choisir la capture' : 'Capture : ${_shot!.name}',
            kind: ButtonKind.outline,
            icon: LucideIcons.image,
            onPressed: () async {
              final shot = await pickBrandProof();
              if (shot != null && mounted) setState(() => _shot = shot);
            },
          ),
          VzButton(
            'Envoyer',
            kind: ButtonKind.coral,
            busy: _busy,
            onPressed: _boxes && _url.text.trim().isNotEmpty && _shot != null
                ? _send
                : null,
          ),
        ],
      ),
    ];
  }

  List<Widget> _repliesPart() => [
    Note(
      'Réponds aux vrais commentaires dans la voix de ${post.brand}'
      '${post.repliesUntil == null ? '' : ' jusqu’au ${dayTime(post.repliesUntil!)}'}.'
      '${_replies > 0 ? ' ${plural(_replies, 'réponse comptée', 'réponses comptées')}.' : ''}',
      tone: PillTone.paid,
      title: 'Publication envoyée',
      margin: const EdgeInsets.only(bottom: 12),
    ),
    Panel(
      title: 'Répondre aux commentaires',
      children: [
        Field(
          'Commentaire reçu',
          child: ShadInput(
            key: const Key('brand-comment'),
            controller: _comment,
            maxLines: 3,
            placeholder: const Text('Colle ici le commentaire'),
            onChanged: (_) => setState(() {}),
          ),
        ),
        VzButton(
          'Proposer des réponses',
          busy: _busy,
          onPressed: _comment.text.trim().isEmpty ? null : _suggest,
        ),
        if (_suggestions != null) ...[
          Hint(
            '${_suggestions!.byAi ? 'Proposées par l’IA : relis avant de copier.' : 'Réponses types de la marque.'} '
            'Tu réponds toi-même sur le réseau.',
          ),
          for (final r in _suggestions!.replies) CopyRow(text: r),
          VzButton(
            'J’ai répondu',
            kind: ButtonKind.outline,
            onPressed: _replied,
          ),
        ],
      ],
    ),
  ];
}
