import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../store.dart';
import '../task_models.dart';
import '../ui/format.dart';
import '../ui/parts.dart';
import '../ui/widgets.dart';

(IconData, PillTone) todoLook(String kind) => switch (kind) {
  'FIX_POST' => (LucideIcons.image, PillTone.refused),
  'CAPTURE' => (LucideIcons.upload, PillTone.pending),
  'SEND_POST' => (LucideIcons.link, PillTone.violet),
  'FIX_ACCOUNT' => (LucideIcons.atSign, PillTone.refused),
  'LIVE_INVITE' => (LucideIcons.radio, PillTone.pending),
  'IDENTITY' => (LucideIcons.shield, PillTone.violet),
  'PAY_CAMPAIGN' || 'PAY_LIVE' => (LucideIcons.creditCard, PillTone.pending),
  'FIX_CAMPAIGN' => (LucideIcons.megaphone, PillTone.refused),
  'FINISH_CAMPAIGN' => (LucideIcons.megaphone, PillTone.violet),
  'OUT_OF_STOCK' => (LucideIcons.store, PillTone.pending),
  _ => (LucideIcons.circleAlert, PillTone.violet),
};

String todoDetail(Todo t) =>
    t.dueAt == null ? t.detail : '${t.detail} · avant le ${dayTime(t.dueAt!)}';

/// "À faire maintenant" on the home of both sides.
class TodoPanel extends StatelessWidget {
  const TodoPanel({super.key, required this.store, this.empty});
  final AppStore store;

  /// What is offered when nothing waits.
  final Widget? empty;

  // Beyond these, the page of all actions.
  static const _shown = 4;

  @override
  Widget build(BuildContext context) {
    final items = store.todos;
    if (store.todo.value == null) return const SizedBox.shrink();
    if (items.isEmpty) return empty ?? const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionTitle(
          'À faire maintenant',
          trailing: items.length > _shown
              ? VzLink(
                  'Voir les ${items.length}',
                  onTap: () => store.go('/notifications'),
                )
              : null,
        ),
        RowPanel(
          children: [
            for (final t in items.take(_shown))
              RowItem(
                icon: todoLook(t.kind).$1,
                tone: todoLook(t.kind).$2,
                title: t.title,
                subtitle: todoDetail(t),
                onTap: () => store.go(t.link),
              ),
          ],
        ),
      ],
    );
  }
}

/// Asked once to people who signed up before the first name existed.
class FirstNamePanel extends StatefulWidget {
  const FirstNamePanel({super.key, required this.store});
  final AppStore store;

  @override
  State<FirstNamePanel> createState() => _FirstNamePanelState();
}

class _FirstNamePanelState extends State<FirstNamePanel> {
  final _name = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim();
    if (name.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      widget.store.setUser(await widget.store.api.setFirstName(name));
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
  Widget build(BuildContext context) {
    if (widget.store.user.firstName != null) return const SizedBox.shrink();
    return Panel(
      title: 'Comment t’appelles-tu ?',
      children: [
        ShadInput(
          key: const Key('firstName'),
          controller: _name,
          placeholder: const Text('Ton prénom'),
          maxLength: 40,
          onSubmitted: (_) => _save(),
        ),
        if (_error != null) ErrorNote(_error),
        VzButton('Enregistrer', onPressed: _save, busy: _busy),
      ],
    );
  }
}
