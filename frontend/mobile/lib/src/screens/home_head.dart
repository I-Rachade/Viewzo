import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../store.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';

/// The mark, the greeting and the bell, on top of both homes.
class HomeHead extends StatelessWidget {
  const HomeHead({super.key, required this.store, required this.title});
  final AppStore store;
  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8, bottom: 16),
    child: Row(
      spacing: 12,
      children: [
        VzMark(size: 40, outline: VzMark.outlineFor(context)),
        Expanded(
          child: Semantics(
            header: true,
            child: Text(
              title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: ShadTheme.of(context).textTheme.h3,
            ),
          ),
        ),
        Bell(
          unread: store.unread.value ?? 0,
          onPressed: () => store.go('/notifications'),
        ),
      ],
    ),
  );
}
