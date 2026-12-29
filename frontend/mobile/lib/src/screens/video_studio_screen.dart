import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pro_image_editor/pro_image_editor.dart';
import 'package:pro_video_editor/pro_video_editor.dart';
import 'package:shadcn_ui/shadcn_ui.dart';
import 'package:share_plus/share_plus.dart';
import 'package:video_player/video_player.dart';

import '../store.dart';
import '../ui/parts.dart';

/// Picks the video to edit from the phone; replaced in tests.
Future<XFile?> Function() pickStudioVideo = () =>
    ImagePicker().pickVideo(source: ImageSource.gallery);

/// Module VIDEO_STUDIO: pick a video, cut, crop, add text, filters and
/// drawings, then export an MP4 on the phone. Everything runs on the
/// device with its own encoders (pro_video_editor, BSD-3), nothing goes
/// through Viewzo's servers.
class VideoStudioScreen extends StatefulWidget {
  const VideoStudioScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<VideoStudioScreen> createState() => _VideoStudioScreenState();
}

class _VideoStudioScreenState extends State<VideoStudioScreen> {
  String? _error;

  Future<void> _pick() async {
    setState(() => _error = null);
    final XFile? file;
    try {
      file = await pickStudioVideo();
    } catch (_) {
      setState(() => _error = 'Impossible d’ouvrir tes vidéos.');
      return;
    }
    if (file == null || !mounted) return;
    final done = await Navigator.of(context).push<String>(
      MaterialPageRoute(builder: (_) => StudioEditorPage(path: file!.path)),
    );
    if (done == null || !mounted) return;
    await Navigator.of(context)
        .push(MaterialPageRoute(builder: (_) => StudioResultPage(path: done)));
  }

  @override
  Widget build(BuildContext context) {
    final on = widget.store.modules?.contains('VIDEO_STUDIO') ?? false;
    return Scaffold(
      appBar: AppBar(title: const Text('Studio vidéo')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
        children: on
            ? [
                const Hint(
                  'Coupe, recadre, ajoute du texte, des filtres ou des '
                  'dessins, puis exporte ta vidéo en MP4 sur ton téléphone. '
                  'Le montage se fait sur ton appareil.',
                ),
                const SizedBox(height: 16),
                const RowPanel(
                  children: [
                    RowItem(
                      icon: LucideIcons.scissors,
                      title: 'Couper et recadrer',
                      subtitle: 'Garde le meilleur passage, au bon format',
                    ),
                    RowItem(
                      icon: LucideIcons.type,
                      title: 'Textes, emojis et dessins',
                      subtitle: 'Posés sur toute la vidéo',
                    ),
                    RowItem(
                      icon: LucideIcons.sunMedium,
                      title: 'Filtres et réglages',
                      subtitle: 'Lumière, contraste, couleurs, flou',
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                VzButton(
                  'Choisir une vidéo',
                  icon: LucideIcons.film,
                  onPressed: _pick,
                ),
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  ErrorNote(_error!),
                ],
                const SizedBox(height: 16),
                const Hint(
                  'Basé sur pro_video_editor et pro_image_editor '
                  '(licence BSD-3).',
                  center: true,
                ),
              ]
            : const [
                EmptyPanel(
                  icon: LucideIcons.film,
                  title: 'Le Studio vidéo n’est pas ouvert pour le moment',
                  text: 'Reviens bientôt : l’équipe Viewzo l’ouvrira ici.',
                ),
              ],
      ),
    );
  }
}

/// The editor itself, over one video. Pops with the exported file's path.
class StudioEditorPage extends StatefulWidget {
  const StudioEditorPage({super.key, required this.path});
  final String path;

  @override
  State<StudioEditorPage> createState() => _StudioEditorPageState();
}

class _StudioEditorPageState extends State<StudioEditorPage> {
  final _taskId = DateTime.now().microsecondsSinceEpoch.toString();
  final _editor = ProVideoEditor.instance;
  late final EditorVideo _video = EditorVideo.file(widget.path);
  late final VideoPlayerController _player = VideoPlayerController.file(
    File(widget.path),
  );

  ProVideoController? _controller;
  VideoMetadata? _meta;
  TrimDurationSpan? _span;
  String? _output;
  String? _error;

  late final _configs = ProImageEditorConfigs(
    i18n: _french,
    mainEditor: const MainEditorConfigs(
      tools: [
        SubEditorMode.cropRotate,
        SubEditorMode.text,
        SubEditorMode.emoji,
        SubEditorMode.paint,
        SubEditorMode.filter,
        SubEditorMode.tune,
        SubEditorMode.blur,
      ],
    ),
    paintEditor: const PaintEditorConfigs(
      tools: [
        PaintMode.freeStyle,
        PaintMode.arrow,
        PaintMode.line,
        PaintMode.rect,
        PaintMode.circle,
        PaintMode.eraser,
      ],
    ),
    videoEditor: const VideoEditorConfigs(
      initialMuted: false,
      initialPlay: false,
      isAudioSupported: true,
      minTrimDuration: Duration(seconds: 1),
    ),
  );

  @override
  void initState() {
    super.initState();
    _open();
  }

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    try {
      final meta = await _editor.getMetadata(_video);
      await _player.initialize();
      if (!mounted) return;
      _player.addListener(_onTick);
      final thumbnails = await _thumbnails(meta);
      if (!mounted) return;
      setState(() {
        _meta = meta;
        _controller = ProVideoController(
          videoPlayer: Center(
            child: AspectRatio(
              aspectRatio: _player.value.aspectRatio,
              child: VideoPlayer(_player),
            ),
          ),
          initialResolution: meta.resolution,
          videoDuration: meta.duration,
          fileSize: meta.fileSize,
          thumbnails: thumbnails,
        );
      });
    } catch (_) {
      if (mounted) setState(() => _error = 'Cette vidéo ne s’ouvre pas.');
    }
  }

  Future<List<ImageProvider>> _thumbnails(VideoMetadata meta) async {
    const count = 7;
    final step = meta.duration.inMilliseconds / count;
    final frames = await _editor.getThumbnails(
      ThumbnailConfigs(
        video: _video,
        outputSize: const Size.square(160),
        boxFit: ThumbnailBoxFit.cover,
        timestamps: [
          for (var i = 0; i < count; i++)
            Duration(milliseconds: ((i + 0.5) * step).round()),
        ],
        outputFormat: ThumbnailFormat.jpeg,
      ),
    );
    return frames.map(MemoryImage.new).toList();
  }

  void _onTick() {
    final controller = _controller;
    final meta = _meta;
    if (controller == null || meta == null) return;
    final at = _player.value.position;
    controller.setPlayTime(at);
    final end = _span?.end ?? meta.duration;
    if (at >= end) _seek(_span?.start ?? Duration.zero);
  }

  Future<void> _seek(Duration to) async {
    _controller?.pause();
    _controller?.setPlayTime(to);
    await _player.pause();
    await _player.seekTo(to);
  }

  Future<void> _export(CompleteParameters p) async {
    unawaited(_player.pause());
    final dir = await getTemporaryDirectory();
    final data = VideoRenderData(
      id: _taskId,
      videoSegments: [VideoSegment(video: _video)],
      outputFormat: VideoOutputFormat.mp4,
      enableAudio: _controller?.isAudioEnabled ?? true,
      imageLayers: p.layers.isNotEmpty
          ? [ImageLayer(image: EditorLayerImage.memory(p.image))]
          : null,
      blur: p.blur,
      colorFilters: p.colorFilters.map((m) => ColorFilter(matrix: m)).toList(),
      startTime: p.startTime,
      endTime: p.endTime,
      transform: p.isTransformed
          ? ExportTransform(
              width: p.cropWidth,
              height: p.cropHeight,
              rotateTurns: p.rotateTurns,
              x: p.cropX,
              y: p.cropY,
              flipX: p.flipX,
              flipY: p.flipY,
            )
          : null,
    );
    final stamp = DateTime.now().millisecondsSinceEpoch;
    try {
      _output = await _editor.renderVideoToFile(
        '${dir.path}/viewzo_$stamp.mp4',
        data,
      );
    } on RenderCanceledException {
      _output = null;
    }
  }

  void _close(EditorMode mode) {
    if (mode != EditorMode.main) {
      Navigator.of(context).pop();
      return;
    }
    Navigator.of(context).pop(_output);
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (controller == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Studio vidéo')),
        body: Center(
          child: _error != null
              ? Padding(
                  padding: const EdgeInsets.all(24),
                  child: ErrorNote(_error!),
                )
              : const CircularProgressIndicator(),
        ),
      );
    }
    return ProImageEditor.video(
      controller,
      configs: _configs,
      callbacks: ProImageEditorCallbacks(
        onCompleteWithParameters: _export,
        onCloseEditor: _close,
        videoEditorCallbacks: VideoEditorCallbacks(
          onPause: _player.pause,
          onPlay: _player.play,
          onMuteToggle: (muted) => _player.setVolume(muted ? 0 : 1),
          onTrimSpanUpdate: (_) {
            if (_player.value.isPlaying) controller.pause();
          },
          onTrimSpanEnd: (span) {
            _span = span;
            _seek(span.start);
          },
        ),
      ),
    );
  }
}

/// The exported video: watch it, then share it or save it.
class StudioResultPage extends StatefulWidget {
  const StudioResultPage({super.key, required this.path});
  final String path;

  @override
  State<StudioResultPage> createState() => _StudioResultPageState();
}

class _StudioResultPageState extends State<StudioResultPage> {
  late final VideoPlayerController _player = VideoPlayerController.file(
    File(widget.path),
  );

  @override
  void initState() {
    super.initState();
    _player.initialize().then((_) {
      if (!mounted) return;
      _player.setLooping(true);
      _player.play();
      setState(() {});
    });
  }

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Ta vidéo est prête')),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(16),
          child: _player.value.isInitialized
              ? AspectRatio(
                  aspectRatio: _player.value.aspectRatio,
                  child: VideoPlayer(_player),
                )
              : const SizedBox(
                  height: 240,
                  child: Center(child: CircularProgressIndicator()),
                ),
        ),
        const SizedBox(height: 16),
        VzButton(
          'Partager ou enregistrer',
          icon: LucideIcons.share2,
          onPressed: () => SharePlus.instance.share(
            ShareParams(files: [XFile(widget.path, mimeType: 'video/mp4')]),
          ),
        ),
        const SizedBox(height: 12),
        const Hint(
          'Enregistre-la dans ta galerie ou publie-la directement, puis envoie '
          'ta preuve dans la tâche comme d’habitude.',
          center: true,
        ),
      ],
    ),
  );
}

// The editor's words in French. Untranslated ones stay in English.
const _french = I18n(
  done: 'Terminer',
  cancel: 'Annuler',
  undo: 'Annuler',
  redo: 'Rétablir',
  remove: 'Supprimer',
  doneLoadingMsg: 'Export de la vidéo…',
  paintEditor: I18nPaintEditor(
    bottomNavigationBarText: 'Dessin',
    freestyle: 'Main levée',
    arrow: 'Flèche',
    line: 'Ligne',
    rectangle: 'Rectangle',
    circle: 'Cercle',
    eraser: 'Gomme',
    back: 'Retour',
    done: 'Terminer',
    undo: 'Annuler',
    redo: 'Rétablir',
  ),
  textEditor: I18nTextEditor(
    bottomNavigationBarText: 'Texte',
    inputHintText: 'Écris ton texte',
    back: 'Retour',
    done: 'Terminer',
  ),
  cropRotateEditor: I18nCropRotateEditor(
    bottomNavigationBarText: 'Recadrer',
    rotate: 'Pivoter',
    flip: 'Retourner',
    ratio: 'Format',
    reset: 'Réinitialiser',
    back: 'Retour',
    done: 'Terminer',
  ),
  filterEditor: I18nFilterEditor(
    bottomNavigationBarText: 'Filtres',
    back: 'Retour',
    done: 'Terminer',
  ),
  tuneEditor: I18nTuneEditor(
    bottomNavigationBarText: 'Réglages',
    back: 'Retour',
    done: 'Terminer',
    brightness: 'Luminosité',
    contrast: 'Contraste',
    saturation: 'Saturation',
    exposure: 'Exposition',
    hue: 'Teinte',
    temperature: 'Température',
    fade: 'Fondu',
  ),
  blurEditor: I18nBlurEditor(
    bottomNavigationBarText: 'Flou',
    back: 'Retour',
    done: 'Terminer',
  ),
  emojiEditor: I18nEmojiEditor(bottomNavigationBarText: 'Emoji'),
);
