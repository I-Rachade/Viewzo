import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../country_names.dart';

/// 'TG' → 🇹🇬 (two regional indicator letters).
String flagOf(String code) => String.fromCharCodes([
  for (final c in code.toUpperCase().codeUnits) 0x1F1A5 + c,
]);

String countryName(String code) => countryNames[code] ?? code;

/// "au Togo", "en Côte d’Ivoire", "aux Comores".
String inCountry(String code) {
  final name = countryName(code);
  if (const {'AE', 'KM', 'MV', 'NL', 'PH', 'SC', 'US'}.contains(code)) {
    return 'aux $name';
  }
  if (const {
    'BH',
    'CU',
    'CY',
    'DJ',
    'HT',
    'MC',
    'MG',
    'MT',
    'MU',
    'OM',
    'SG',
  }.contains(code)) {
    return 'à $name';
  }
  final feminine =
      name.startsWith('Côte') ||
      (RegExp(r'(e|ée|ie)$').hasMatch(name) &&
          !const {'KH', 'MX', 'MZ', 'ZW'}.contains(code));
  return feminine || RegExp('^[AEIOUÉÎ]').hasMatch(name)
      ? 'en $name'
      : 'au $name';
}

/// Countries enabled in the back-office, asked once per [ApiClient].
final _allowed = Expando<Future<List<String>>>();

Future<List<String>> allowedCountries(ApiClient api) {
  return _allowed[api] ??= api.allowedCountries().catchError((Object e) {
    _allowed[api] = null;
    throw e;
  });
}

/// Countries listed in the back-office but not open yet, asked once per
/// [ApiClient]. Empty when they cannot be read: sign-up still works.
final _coming = Expando<Future<List<String>>>();

Future<List<String>> comingCountries(ApiClient api) {
  return _coming[api] ??= api.comingCountries().catchError((Object e) {
    _coming[api] = null;
    return <String>[];
  });
}

/// The countries [api] offers, plus [chosen] ones switched off since, so
/// they can still be removed. Empty while loading or offline.
mixin _AllowedCountries<T extends StatefulWidget> on State<T> {
  List<String> _codes = const [];

  /// With [coming], countries not open yet follow the open ones: phone
  /// fields offer them, for the waiting list and for people already there.
  void loadCountries(ApiClient api, {bool coming = false}) {
    allowedCountries(api).then((codes) async {
      final later = coming ? await comingCountries(api) : const <String>[];
      if (!mounted) return;
      setState(
        () => _codes = [...codes, ...later.where((c) => !codes.contains(c))],
      );
    }, onError: (Object _) {});
  }

  List<String> codesWith(Iterable<String> chosen) => [
    ..._codes,
    ...chosen.where((c) => !_codes.contains(c)),
  ];
}

Widget _option(String code) => ShadOption(value: code, child: _named(code));

Widget _named(String code) => Builder(
  builder: (context) => Row(
    mainAxisSize: MainAxisSize.min,
    spacing: 10,
    children: [
      ExcludeSemantics(
        child: Text(flagOf(code), style: const TextStyle(fontSize: 20)),
      ),
      Flexible(
        child: Text(
          countryName(code),
          style: TextStyle(
            color: ShadTheme.of(context).colorScheme.foreground,
            fontSize: 16,
          ),
        ),
      ),
    ],
  ),
);

Widget _flags(Iterable<String> codes) => Text(
  codes.map(flagOf).join(' '),
  style: const TextStyle(fontSize: 20, height: 1.1),
);

/// One country: closed it shows only the flag, or its name too when [named],
/// open the flag and the name.
class CountrySelect extends StatefulWidget {
  const CountrySelect({
    super.key,
    required this.api,
    required this.value,
    required this.onChanged,
    this.named = false,
    this.withComing = false,
  });
  final ApiClient api;
  final String value;
  final ValueChanged<String> onChanged;
  final bool named;

  /// Also lists the countries not open yet (phone fields).
  final bool withComing;

  @override
  State<CountrySelect> createState() => _CountrySelectState();
}

class _CountrySelectState extends State<CountrySelect>
    with _AllowedCountries<CountrySelect> {
  @override
  void initState() {
    super.initState();
    loadCountries(widget.api, coming: widget.withComing);
  }

  @override
  Widget build(BuildContext context) {
    return ShadSelect<String>(
      initialValue: widget.value,
      maxHeight: 320,
      options: [
        for (final c in codesWith([widget.value])) _option(c),
      ],
      selectedOptionBuilder: (context, v) => widget.named
          ? _named(v)
          : Semantics(label: countryName(v), child: _flags([v])),
      onChanged: (v) => v == null ? null : widget.onChanged(v),
    );
  }
}

/// Several countries: closed it shows the chosen flags side by side, with the
/// name when there is only one.
class CountryMultiSelect extends StatefulWidget {
  const CountryMultiSelect({
    super.key,
    required this.api,
    required this.value,
    required this.onChanged,
    this.placeholder = 'Choisir',
  });
  final ApiClient api;
  final List<String> value;
  final ValueChanged<List<String>> onChanged;
  final String placeholder;

  @override
  State<CountryMultiSelect> createState() => _CountryMultiSelectState();
}

class _CountryMultiSelectState extends State<CountryMultiSelect>
    with _AllowedCountries<CountryMultiSelect> {
  @override
  void initState() {
    super.initState();
    loadCountries(widget.api);
  }

  @override
  Widget build(BuildContext context) {
    return ShadSelect<String>.multiple(
      initialValues: widget.value.toSet(),
      maxHeight: 320,
      allowDeselection: true,
      closeOnSelect: false,
      placeholder: Text(widget.placeholder),
      options: [for (final c in codesWith(widget.value)) _option(c)],
      selectedOptionsBuilder: (context, values) => values.length == 1
          ? _named(values.first)
          : Semantics(
              label: values.map(countryName).join(', '),
              child: _flags(values),
            ),
      onChanged: (values) => widget.onChanged(values.toList()),
    );
  }
}
