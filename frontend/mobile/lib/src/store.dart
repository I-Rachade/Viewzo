import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api_client.dart';
import 'campaign_models.dart';
import 'creator_models.dart';
import 'market_models.dart';
import 'task_models.dart';
import 'ui/parts.dart';
import 'wallet_models.dart';

/// Something the API gives, shared by the screens that show it. What was
/// read stays on screen while it is read again, and when that fails.
class Loaded<T> extends ChangeNotifier {
  Loaded(this._read);
  final Future<T> Function() _read;

  T? value;
  String? error;
  Future<void>? _running;
  bool _again = false;
  bool _closed = false;

  /// Reads once; the next calls find the value.
  Future<void> ensure() =>
      value == null && _running == null ? load() : Future.value();

  /// Reads again. Asked while reading, it reads once more afterwards: what
  /// just changed may have been missed.
  Future<void> load() {
    if (_running case final running?) {
      _again = true;
      return running;
    }
    return _running = _load().whenComplete(() => _running = null);
  }

  Future<void> _load() async {
    do {
      _again = false;
      try {
        final read = await _read();
        value = read;
        error = null;
      } catch (e) {
        error = messageOf(e);
      }
      if (_closed) return;
      notifyListeners();
    } while (_again);
  }

  @override
  void dispose() {
    _closed = true;
    super.dispose();
  }
}

/// What a creator's tabs share.
typedef Work = ({
  List<CampaignTask> tasks,
  List<ClosedTask> closed,
  List<Assignment> posts,
  List<SocialAccount> accounts,
});

typedef Money = ({WalletSummary wallet, List<WalletTransaction> lines});

typedef Shop = ({
  OwnShop? shop,
  List<ShopOrder> orders,
  List<SellerProduct> products,
  // Null while the team keeps the lives switched off.
  List<SellerLive>? lives,
  List<MarketCategory> categories,
  List<ShopQuestion> questions,
});

/// Which side of Viewzo is open, for people who have both profiles.
enum Mode { creator, advertiser }

const _modeKey = 'viewzo.mode';

/// The signed-in person and what their tabs show.
class AppStore extends ChangeNotifier {
  AppStore(this.api, this.user) : mode = _first(user) {
    todo = Loaded(api.todo);
    unread = Loaded(api.unreadNotifications);
    work = Loaded(() async {
      final (tasks, closed, posts, accounts) = await (
        api.availableTasks(),
        api.closedTasks(),
        api.assignments(),
        api.accounts(),
      ).wait.unwrap();
      return (tasks: tasks, closed: closed, posts: posts, accounts: accounts);
    });
    money = Loaded(() async {
      final (wallet, lines) = await (
        api.wallet(),
        api.walletTransactions(),
      ).wait.unwrap();
      return (wallet: wallet, lines: lines);
    });
    campaigns = Loaded(api.campaigns);
    shop = Loaded(() async {
      final ((own, _), orders, products, lives, categories, questions) = await (
        api.myShop(),
        api.myShopOrders(),
        api.myMarketProducts(),
        _lives(),
        api.marketCategories(),
        api.shopQuestions(),
      ).wait.unwrap();
      return (
        shop: own,
        orders: orders,
        products: products,
        lives: lives,
        categories: categories,
        questions: questions,
      );
    });
    _restore();
  }

  final ApiClient api;
  UserView user;
  Mode mode;

  /// Modules the team switched on; the screens of the others stay hidden.
  /// Null until known.
  Set<String>? modules;

  late final Loaded<List<Todo>> todo;
  late final Loaded<int> unread;
  late final Loaded<Work> work;
  late final Loaded<Money> money;
  late final Loaded<List<Campaign>> campaigns;
  late final Loaded<Shop> shop;

  /// Opens what a link of the API is about: `/wallet`, `/campaigns/<id>`.
  /// Set by the shell, which owns the tabs.
  void Function(String link) go = (_) {};

  bool _closed = false;

  bool has(ProfileType type) => user.profiles.any((p) => p.type == type);

  int levelOf(ProfileType type) =>
      user.profiles.where((p) => p.type == type).firstOrNull?.level ?? 1;

  bool get verified => user.profiles.any((p) => p.level >= 2);

  bool get livesOn => modules?.contains('LIVE_SALES') ?? false;
  bool get marketOn => modules?.contains('MARKETPLACE') ?? false;
  bool get studioOn => modules?.contains('VIDEO_STUDIO') ?? false;
  bool get brandAccountsOn => modules?.contains('COMPTES_MARQUE') ?? false;

  static Mode _first(UserView user) =>
      user.profiles.any((p) => p.type == ProfileType.creator) ||
          !user.profiles.any((p) => p.type == ProfileType.advertiser)
      ? Mode.creator
      : Mode.advertiser;

  Future<List<SellerLive>?> _lives() async {
    try {
      return await api.myMarketLives();
    } on ApiException catch (e) {
      if (e.statusCode == 403 || e.statusCode == 404) return null;
      rethrow;
    }
  }

  Future<void> _restore() async {
    try {
      final modules = await api.enabledModules();
      if (_closed) return;
      this.modules = modules.toSet();
      notifyListeners();
      // The home of a shop also counts its orders.
      if (marketOn && mode == Mode.advertiser) shop.ensure();
    } catch (_) {
      // They stay hidden until the next start.
    }
    try {
      final prefs = await SharedPreferences.getInstance();
      final kept = prefs.getString(_modeKey);
      if (!_closed && kept == Mode.advertiser.name) setMode(Mode.advertiser);
    } catch (_) {
      // The usual side opens.
    }
  }

  void setUser(UserView next) {
    user = next;
    if (!_allowed(mode)) mode = _first(next);
    notifyListeners();
  }

  bool _allowed(Mode m) => switch (m) {
    Mode.creator => has(ProfileType.creator) || !has(ProfileType.advertiser),
    Mode.advertiser => has(ProfileType.advertiser),
  };

  void setMode(Mode next) {
    if (next == mode || !_allowed(next)) return;
    mode = next;
    notifyListeners();
    SharedPreferences.getInstance().then(
      (prefs) => prefs.setString(_modeKey, next.name),
      onError: (_) => false,
    );
  }

  /// What waits for the person on the side that is open.
  List<Todo> get todos => [
    for (final t in todo.value ?? const <Todo>[])
      if (t.creator == (mode == Mode.creator)) t,
  ];

  /// Reads what the home of the open side shows.
  void openHome() {
    if (user.profiles.isEmpty) return;
    money.ensure();
    if (mode == Mode.creator) {
      work.ensure();
    } else {
      campaigns.ensure();
      if (marketOn) shop.ensure();
    }
  }

  /// After something was done: what waits for the person, and the bell.
  void refreshTodo() {
    todo.load();
    unread.load();
  }

  /// Reads again all that was read, e.g. once the network is back.
  void refreshAll() {
    refreshTodo();
    for (final part in <Loaded<Object?>>[work, money, campaigns, shop]) {
      if (part.value != null || part.error != null) part.load();
    }
  }

  @override
  void dispose() {
    _closed = true;
    for (final part in [todo, unread, work, money, campaigns, shop]) {
      part.dispose();
    }
    super.dispose();
  }
}

/// The error of the API itself, not the wrapper that several calls at once
/// put around it.
extension<T> on Future<T> {
  Future<T> unwrap() async {
    try {
      return await this;
    } on ParallelWaitError catch (e) {
      final errors = e.errors;
      final first = switch (errors) {
        (final AsyncError? a, final AsyncError? b) => a ?? b,
        (
          final AsyncError? a,
          final AsyncError? b,
          final AsyncError? c,
          final AsyncError? d,
        ) =>
          a ?? b ?? c ?? d,
        (
          final AsyncError? a,
          final AsyncError? b,
          final AsyncError? c,
          final AsyncError? d,
          final AsyncError? f,
          final AsyncError? g,
        ) =>
          a ?? b ?? c ?? d ?? f ?? g,
        _ => null,
      };
      if (first == null) rethrow;
      Error.throwWithStackTrace(first.error, first.stackTrace);
    }
  }
}
