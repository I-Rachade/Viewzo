import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../creator_models.dart';
import '../creator_rules.dart';
import '../store.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

const _provided = {CreatorTaskType.postVisual, CreatorTaskType.postVideo};
const _minLinks = 3;
const _maxLinks = 5;

/// "Mes compétences": what decides which tasks a creator gets, and how many
/// these choices open.
class SkillsScreen extends StatefulWidget {
  const SkillsScreen({super.key, required this.store});
  final AppStore store;

  @override
  State<SkillsScreen> createState() => _SkillsScreenState();
}

class _SkillsScreenState extends State<SkillsScreen> {
  late final _saved = Loaded(widget.store.api.skills);
  bool _ready = false;
  bool _busy = false;
  String? _error;

  bool _provides = true;
  bool _live = false;
  bool _brand = false;
  bool _face = false;
  Set<CreatorSpecialty> _specialties = {};
  final _links = <TextEditingController>[];
  final _languages = TextEditingController(text: 'Français');
  final _perWeek = TextEditingController(text: '3');

  AppStore get store => widget.store;

  @override
  void initState() {
    super.initState();
    store.work.ensure();
    _load();
  }

  @override
  void dispose() {
    _saved.dispose();
    for (final field in [..._links, _languages, _perWeek]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    await _saved.load();
    if (!mounted) return;
    if (_saved.error != null) {
      setState(() => _error = _saved.error);
      return;
    }
    final s = _saved.value;
    setState(() {
      _error = null;
      _ready = true;
      if (s != null) {
        _provides = s.taskTypes.any(_provided.contains);
        _live = s.taskTypes.contains(CreatorTaskType.liveSelling);
        _brand = s.taskTypes.contains(CreatorTaskType.brandAccount);
        _face = s.showsFace;
        _specialties = {...s.specialties};
        _languages.text = s.languages.join(', ');
        _perWeek.text = '${s.tasksPerWeek}';
      }
      for (final link in [
        ...?s?.exampleLinks,
        if (s?.exampleLinks.isEmpty ?? true) '',
      ]) {
        _links.add(TextEditingController(text: link));
      }
    });
  }

  List<String> get _typedLinks => [
    for (final l in _links)
      if (l.text.trim().isNotEmpty) l.text.trim(),
  ];

  int _open(Set<CreatorSpecialty> specialties) {
    final work = store.work.value!;
    return openWith(
      tasks: work.tasks,
      closed: work.closed,
      provided: _provides,
      face: _face,
      specialties: specialties,
    );
  }

  Future<void> _save() async {
    final links = _typedLinks;
    final types = {
      if (_provides) ..._provided,
      if (_specialties.isNotEmpty) CreatorTaskType.createVideo,
      if (_live) CreatorTaskType.liveSelling,
      if (_brand) CreatorTaskType.brandAccount,
    };
    final problem = types.isEmpty
        ? 'Choisis au moins une chose que tu veux faire.'
        : _specialties.isNotEmpty && links.length < _minLinks
        ? 'Pour créer des vidéos, il faut $_minLinks liens : encore '
              '${_minLinks - links.length}.'
        : null;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final kept = _saved.value;
    try {
      await store.api.saveSkills(
        CreatorSkills(
          taskTypes: types,
          specialties: _specialties,
          showsFace: _face,
          exampleLinks: links,
          languages: [
            for (final l in _languages.text.split(','))
              if (l.trim().isNotEmpty) l.trim(),
          ],
          tasksPerWeek: int.tryParse(_perWeek.text) ?? 0,
          // Filled in on earlier versions: kept as they are.
          phoneModel: kept?.phoneModel,
          microphone: kept?.microphone,
          lighting: kept?.lighting,
          editingSoftware: kept?.editingSoftware,
          countries: kept == null || kept.countries.isEmpty
              ? [store.user.country]
              : kept.countries,
          cities: kept?.cities ?? const [],
          themes: kept?.themes ?? const [],
        ),
      );
      store.work.load();
      if (!mounted) return;
      showVzToast(context, 'Compétences enregistrées');
      Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Mes compétences')),
    body: SafeArea(
      child: ListenableBuilder(
        listenable: Listenable.merge([store, store.work]),
        builder: (context, _) => ListView(
          padding: pagePadding,
          children: _ready ? _body() : [Waiting(error: _error, onRetry: _load)],
        ),
      ),
    ),
  );

  List<Widget> _body() => [
    if (store.work.value != null) _effect(),
    const SectionTitle('Ce que je sais faire'),
    Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final s in CreatorSpecialty.values)
          Choice(
            s.label,
            selected: _specialties.contains(s),
            onTap: () => setState(
              () => _specialties = _specialties.contains(s)
                  ? _specialties.difference({s})
                  : {..._specialties, s},
            ),
          ),
      ],
    ),
    const SizedBox(height: 16),
    RowPanel(
      children: [
        SwitchRow(
          title: 'Je publie les visuels fournis',
          hint: 'La marque donne l’image ou la vidéo, tu la publies',
          value: _provides,
          onChanged: (on) => setState(() => _provides = on),
        ),
        SwitchRow(
          title: 'Je montre mon visage',
          hint: 'Ouvre les tâches face caméra',
          value: _face,
          onChanged: (on) => setState(() => _face = on),
        ),
        if (store.livesOn || _live)
          SwitchRow(
            title: 'Je fais des lives',
            hint: 'Sur TikTok, dès 1 000 abonnés',
            value: _live,
            onChanged: (on) => setState(() => _live = on),
          ),
        if (store.brandAccountsOn || _brand)
          SwitchRow(
            title: 'Je tiens un compte de marque',
            hint: 'Tu publies pour une marque sur un compte à son nom, dès le niveau 2',
            value: _brand,
            onChanged: (on) => setState(() => _brand = on),
          ),
      ],
    ),
    Panel(
      title: 'Mes meilleures vidéos',
      trailing: _links.length < _maxLinks
          ? VzLink(
              'Ajouter',
              onTap: () => setState(() => _links.add(TextEditingController())),
            )
          : null,
      children: [
        const Hint('Colle le lien de tes publications préférées, de 3 à 5.'),
        for (final (i, link) in _links.indexed)
          ShadInput(
            key: ValueKey('link$i'),
            controller: link,
            keyboardType: TextInputType.url,
            placeholder: const Text('https://…'),
            onChanged: (_) => setState(() {}),
          ),
      ],
    ),
    Panel(
      children: [
        Field(
          'Langues',
          child: ShadInput(
            controller: _languages,
            placeholder: const Text('Français, éwé'),
          ),
        ),
        Field(
          'Tâches par semaine',
          child: ShadInput(
            controller: _perWeek,
            keyboardType: TextInputType.number,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(3),
            ],
          ),
        ),
      ],
    ),
    if (_error != null)
      ErrorNote(_error, margin: const EdgeInsets.only(bottom: 12)),
    VzButton('Enregistrer', busy: _busy, onPressed: _save),
  ];

  /// The tasks these choices open, and the specialty that would add most.
  Widget _effect() {
    final open = _open(_specialties);
    final best = [
      for (final s in CreatorSpecialty.values)
        if (!_specialties.contains(s))
          (name: s.label, more: _open({..._specialties, s}) - open),
    ]..sort((a, b) => b.more - a.more);
    final top = best.firstOrNull;
    return Note(
      top != null && top.more > 0
          ? 'Ajoute « ${top.name} » pour en voir ${top.more} de plus.'
          : 'Change tes choix pour voir combien de tâches s’ouvrent.',
      title:
          '${plural(open, 'tâche ouverte', 'tâches ouvertes')} avec ces choix',
      margin: const EdgeInsets.only(bottom: 4),
    );
  }
}
