import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../calling_codes.dart';
import '../ui/country_select.dart';
import '../ui/widgets.dart';

/// The number as the API reads it: typed with +/00 as is, else with the
/// country's calling code in front.
String fullNumber(String country, String typed) {
  final value = typed.trim();
  if (value.startsWith('+') || value.startsWith('00')) return value;
  final code = callingCodes[country];
  return code == null ? value : '+$code $value';
}

/// '+22890123456' → '+228 90123456': the country code apart, easier to read.
String showNumber(String e164) {
  for (var n = 3; n >= 1; n--) {
    if (e164.length <= n + 1) continue;
    final code = e164.substring(1, n + 1);
    if (callingCodes.containsValue(code)) {
      return '+$code ${e164.substring(n + 1)}';
    }
  }
  return e164;
}

/// "+228 •• •• 45 67": enough to recognise one's own number, not to copy it.
String maskNumber(String e164) {
  final shown = showNumber(e164);
  final space = shown.indexOf(' ');
  final code = space > 0 ? shown.substring(0, space) : null;
  final digits = (space > 0 ? shown.substring(space + 1) : e164).replaceAll(
    RegExp(r'\D'),
    '',
  );
  final end = digits.length > 4 ? digits.substring(digits.length - 4) : digits;
  final hidden = digits.length - end.length;
  return [
    ?code,
    for (var i = 0; i < (hidden + 1) ~/ 2; i++) '••',
    if (end.length > 2) ...[end.substring(0, 2), end.substring(2)] else end,
  ].join('\u00a0');
}

/// Country (flag) and number, the country's code shown in front of it.
class PhoneInput extends StatelessWidget {
  const PhoneInput({
    super.key,
    required this.api,
    required this.country,
    required this.onCountry,
    required this.controller,
    this.onChanged,
  });
  final ApiClient api;
  final String country;
  final ValueChanged<String> onCountry;
  final TextEditingController controller;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final code = callingCodes[country];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        Text('Ton numéro de téléphone', style: theme.textTheme.small),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 8,
          children: [
            SizedBox(
              width: 92,
              child: CountrySelect(
                key: const Key('country'),
                api: api,
                value: country,
                onChanged: onCountry,
                withComing: true,
              ),
            ),
            Expanded(
              child: ShadInputFormField(
                key: const Key('phone'),
                controller: controller,
                keyboardType: TextInputType.phone,
                autofillHints: const [AutofillHints.telephoneNumberNational],
                placeholder: Text(
                  country == 'TG' ? '90 12 34 56' : 'Ton numéro',
                ),
                leading: code == null
                    ? null
                    : Text(
                        '+$code',
                        style: theme.textTheme.p.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                onChanged: onChanged,
              ),
            ),
          ],
        ),
      ],
    );
  }
}

/// What the person already gave (number, e-mail), with a way back to change
/// it.
class Recap extends StatelessWidget {
  const Recap({super.key, required this.text, this.onChange});
  final String text;
  final VoidCallback? onChange;

  @override
  Widget build(BuildContext context) {
    final theme = ShadTheme.of(context);
    final colors = theme.colorScheme;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 6, 6, 6),
      constraints: const BoxConstraints(minHeight: 48),
      decoration: BoxDecoration(
        color: colors.secondary,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        spacing: 10,
        children: [
          Icon(LucideIcons.check, size: 18, color: colors.primary),
          Expanded(
            child: Text(
              text,
              style: theme.textTheme.small.copyWith(
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          if (onChange != null)
            ShadButton.link(onPressed: onChange, child: const Text('Modifier')),
        ],
      ),
    );
  }
}

/// Starting profile, side by side; the other one can be added later.
class RolePicker extends StatelessWidget {
  const RolePicker({super.key, required this.value, required this.onChanged});
  final ProfileType? value;
  final ValueChanged<ProfileType> onChanged;

  @override
  Widget build(BuildContext context) {
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          Expanded(
            child: _card(
              context,
              ProfileType.creator,
              LucideIcons.trendingUp,
              'Gagner avec mes vues',
            ),
          ),
          Expanded(
            child: _card(
              context,
              ProfileType.advertiser,
              LucideIcons.megaphone,
              'Faire connaître ma marque',
            ),
          ),
        ],
      ),
    );
  }

  Widget _card(
    BuildContext context,
    ProfileType type,
    IconData icon,
    String hint,
  ) {
    final theme = ShadTheme.of(context);
    final colors = theme.colorScheme;
    final selected = value == type;
    return Pressable(
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => onChanged(type),
        child: Semantics(
          button: true,
          selected: selected,
          child: ShadCard(
            padding: const EdgeInsets.all(14),
            radius: BorderRadius.circular(16),
            backgroundColor: selected ? colors.secondary : null,
            border: ShadBorder.all(
              color: selected ? colors.primary : colors.border,
              width: selected ? 2 : 1,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 10,
              children: [
                Container(
                  width: 40,
                  height: 40,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: selected ? colors.card : colors.secondary,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Icon(icon, size: 20, color: colors.primary),
                ),
                Text(
                  type.label,
                  style: theme.textTheme.p.copyWith(
                    fontFamily: 'Sora',
                    fontWeight: FontWeight.w600,
                  ),
                ),
                Text(hint, style: theme.textTheme.muted.copyWith(fontSize: 13)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
