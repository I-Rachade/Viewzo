import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../api_client.dart';
import '../push.dart';
import '../session.dart';
import '../store.dart';
import '../ui/links.dart';
import '../ui/offline_banner.dart';
import '../ui/parts.dart';
import '../ui/tab_bar.dart';
import '../ui/theme.dart';
import 'accounts_screen.dart';
import 'advertiser_home.dart';
import 'campaign_form_screen.dart';
import 'brand_orders_screen.dart';
import 'campaigns_screen.dart';
import 'connections_screen.dart';
import 'creator_home.dart';
import 'creator_lives_screen.dart';
import 'delete_account_screen.dart';
import 'identity_screen.dart';
import 'live_screen.dart';
import 'market_lives_screen.dart';
import 'market_screen.dart';
import 'my_shop_screen.dart';
import 'notifications_screen.dart';
import 'phone_required_screen.dart';
import 'posts_screen.dart';
import 'profile_screen.dart';
import 'skills_screen.dart';
import 'tasks_screen.dart';
import 'terms_screen.dart';
import 'wallet_screen.dart';
import 'welcome_screen.dart';

enum _Tab {
  home(LucideIcons.house, 'Accueil'),
  tasks(LucideIcons.megaphone, 'Tâches'),
  posts(LucideIcons.list, 'Publications'),
  gains(LucideIcons.wallet, 'Gains'),
  campaigns(LucideIcons.megaphone, 'Campagnes'),
  shop(LucideIcons.store, 'Boutique'),
  wallet(LucideIcons.wallet, 'Portefeuille'),
  profile(LucideIcons.userRound, 'Profil');

  const _Tab(this.icon, this.label);
  final IconData icon;
  final String label;
}

/// The signed-in app: five tabs, the creator's or the advertiser's, and the
/// way to every other screen.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.session, this.initialUser});
  final Session session;
  final UserView? initialUser;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen>
    with SingleTickerProviderStateMixin {
  UserView? _user;
  // Made once the person may use the app: terms accepted, number confirmed.
  AppStore? _store;
  PushLink? _pushLink;
  bool _offline = false;
  _Tab _tab = _Tab.home;
  // Tabs are built the first time they are opened, then kept.
  final _opened = {_Tab.home};
  late final _fade = AnimationController(
    vsync: this,
    duration: VzMotion.wide,
    value: 1,
  );
  // What waits may have changed while the phone was put away.
  late final _lifecycle = AppLifecycleListener(
    onResume: () => _api.offline.value.isEmpty
        ? _store?.refreshTodo()
        : _store?.refreshAll(),
  );

  ApiClient get _api => widget.session.api;

  @override
  void initState() {
    super.initState();
    _lifecycle;
    final user = widget.initialUser;
    if (user == null) {
      _load();
    } else {
      _take(user);
    }
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _pushLink?.stop();
    _fade.dispose();
    _store?.dispose();
    super.dispose();
  }

  void _take(UserView user) {
    _user = user;
    if (_store != null || !user.termsAccepted || user.phoneRequired) return;
    _store = AppStore(_api, user)
      ..go = _go
      ..addListener(_changed)
      ..refreshTodo();
    _pushLink = PushLink.start(
      _api,
      open: _go,
      onMessage: () => _store?.refreshTodo(),
    );
  }

  void _changed() {
    final store = _store!;
    _user = store.user;
    if (!_tabs(store).contains(_tab)) {
      _tab = _tab == _Tab.gains
          ? _Tab.wallet
          : _tab == _Tab.wallet
          ? _Tab.gains
          : _Tab.home;
      _opened.add(_tab);
    }
    setState(() {});
  }

  static List<_Tab> _tabs(AppStore store) => store.mode == Mode.creator
      ? const [_Tab.home, _Tab.tasks, _Tab.posts, _Tab.gains, _Tab.profile]
      : [
          _Tab.home,
          _Tab.campaigns,
          // Shown until the team is known to keep the Marché switched off.
          if (store.modules == null || store.marketOn) _Tab.shop,
          _Tab.wallet,
          _Tab.profile,
        ];

  Future<void> _load() async {
    if (_offline) setState(() => _offline = false);
    try {
      final user = await _api.me();
      if (mounted) setState(() => _take(user));
    } on ApiException catch (e) {
      // Only an ended session leads back to the login screen.
      if (e.statusCode == 401) return _logout();
      if (mounted) setState(() => _offline = true);
    } catch (_) {
      // No network: keep the session and offer to try again.
      if (mounted) setState(() => _offline = true);
    }
  }

  Future<void> _logout() async {
    await widget.session.clear();
    if (!mounted) return;
    Navigator.of(context).pushAndRemoveUntil(
      MaterialPageRoute<void>(
        builder: (_) => WelcomeScreen(session: widget.session),
      ),
      (_) => false,
    );
  }

  void _select(_Tab tab) {
    if (tab == _tab) return;
    setState(() {
      _tab = tab;
      _opened.add(tab);
    });
    if (VzMotion.of(context, VzMotion.wide) == Duration.zero) return;
    _fade.forward(from: 0);
  }

  /// Opens a tab from anywhere, on the side of Viewzo it belongs to.
  void _openTab(_Tab tab, [Mode? mode]) {
    final store = _store!;
    Navigator.of(context).popUntil((route) => route.isFirst);
    if (mode != null) store.setMode(mode);
    if (_tabs(store).contains(tab)) _select(tab);
  }

  void _push(Widget Function(AppStore store) screen) {
    Navigator.of(context)
      // A sheet that led here is done.
      ..popUntil((route) => route is! PopupRoute)
      ..push(MaterialPageRoute<void>(builder: (_) => screen(_store!)));
  }

  /// The links of the API and of the screens, the same as on the site.
  void _go(String link) {
    final uri = Uri.parse(link);
    final query = uri.queryParameters;
    final money = _store!.mode == Mode.creator ? _Tab.gains : _Tab.wallet;
    switch (uri.pathSegments) {
      case ['dashboard']:
        _openTab(_Tab.home);
      case ['taches']:
        _openTab(_Tab.tasks, Mode.creator);
      case ['publications' || 'resultats']:
        _openTab(_Tab.posts, Mode.creator);
      case ['wallet' || 'portefeuille']:
        _openTab(money);
      case ['profil']:
        _openTab(_Tab.profile);
      case ['comptes']:
        _push((store) => AccountsScreen(store: store, add: query['ajouter']));
      case ['competences']:
        _push((store) => SkillsScreen(store: store));
      case ['connexions']:
        _push((store) => ConnectionsScreen(api: store.api));
      case ['identite']:
        _push((store) => IdentityScreen(store: store));
      case ['notifications']:
        _push((store) => NotificationsScreen(store: store));
      case ['campaigns']:
        _openTab(_Tab.campaigns, Mode.advertiser);
      case ['campaigns', 'new']:
        _push(
          (store) => CampaignFormScreen(
            store: store,
            id: query['id'],
            copyOf: query['corriger'],
            step: int.tryParse(query['etape'] ?? ''),
          ),
        );
      case ['campaigns', final id]:
        _push((store) => CampaignReportScreen(store: store, id: id));
      case ['boutique']:
        _openTab(_Tab.shop, Mode.advertiser);
      case ['boutique', 'questions']:
        _push((store) => ShopQuestionsScreen(store: store));
      case ['live']:
        _push((store) => LiveListScreen(store: store));
      case ['live', final id]:
        _push((store) => LiveBoardScreen(store: store, liveId: id));
      case ['lives']:
        _push((store) => CreatorLivesScreen(store: store));
      case ['lives', final id]:
        _push((store) => CreatorLiveScreen(store: store, sessionId: id));
      // The brand's orders; the creators' side of /comptes-marque stays below.
      case ['comptes-marque', 'commandes'] when _store!.brandAccountsOn:
        _push((store) => BrandOrdersScreen(store: store));
      case ['comptes-marque', 'commandes', final id]
          when _store!.brandAccountsOn:
        _push((store) => BrandOrderScreen(store: store, id: id));
      case ['marche']:
        _push((store) => MarketScreen(store: store));
      case ['marche', 'lives']:
        _push((store) => MarketLivesScreen(store: store));
      case ['marche', 'lives', final id]:
        _push((store) => MarketLivesScreen(store: store, live: id));
      case ['marche', 'p', final id]:
        _push((store) => MarketProductScreen(store: store, productId: id));
      default:
        // What only the site has: the help, the team's pages.
        openSite(link);
    }
  }

  /// What waits, counted on the tab it leads to.
  int _count(AppStore store, _Tab tab) => store.todos.where((t) {
    final link = t.link;
    return switch (tab) {
      _Tab.posts =>
        link.startsWith('/publications') || link.startsWith('/resultats'),
      _Tab.campaigns => link.startsWith('/campaigns'),
      _Tab.shop => link.startsWith('/boutique'),
      _ => false,
    };
  }).length;

  Widget _build(AppStore store, _Tab tab) => switch (tab) {
    _Tab.home =>
      store.mode == Mode.creator
          ? CreatorHome(store: store)
          : AdvertiserHome(store: store),
    _Tab.tasks => TasksTab(store: store),
    _Tab.posts => PostsTab(store: store),
    _Tab.gains => WalletTab(store: store, mode: Mode.creator),
    _Tab.wallet => WalletTab(store: store, mode: Mode.advertiser),
    _Tab.campaigns => CampaignsTab(store: store),
    _Tab.shop => MyShopTab(store: store),
    _Tab.profile => ProfileTab(
      store: store,
      onDelete: _delete,
      onLogout: _logout,
    ),
  };

  void _delete() => Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) =>
          DeleteAccountScreen(session: widget.session, user: _user!),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final user = _user;
    if (user == null) return _offline ? _retry() : const _Opening();
    if (!user.termsAccepted) {
      return TermsScreen(
        api: _api,
        onAccepted: (user) => setState(() => _take(user)),
        onDelete: _delete,
        onLogout: _logout,
      );
    }
    if (user.phoneRequired) {
      return PhoneRequiredScreen(
        api: _api,
        user: user,
        onVerified: (user) => setState(() => _take(user)),
        onDelete: _delete,
        onLogout: _logout,
      );
    }
    final store = _store!;
    final tabs = _tabs(store);
    return Scaffold(
      body: OfflineBanner(
        api: _api,
        onRetry: store.refreshAll,
        child: FadeTransition(
          opacity: CurvedAnimation(parent: _fade, curve: VzMotion.easeOut),
          child: IndexedStack(
            index: tabs.indexOf(_tab),
            children: [
              for (final tab in tabs)
                KeyedSubtree(
                  key: ValueKey('${store.mode.name} ${tab.name}'),
                  child: _opened.contains(tab)
                      ? _build(store, tab)
                      : const SizedBox.shrink(),
                ),
            ],
          ),
        ),
      ),
      bottomNavigationBar: ListenableBuilder(
        listenable: store.todo,
        builder: (context, _) => VzTabBar(
          tabs: [
            for (final tab in tabs)
              (icon: tab.icon, label: tab.label, count: _count(store, tab)),
          ],
          index: tabs.indexOf(_tab),
          onSelect: (i) => _select(tabs[i]),
        ),
      ),
    );
  }

  Widget _retry() => Scaffold(
    body: SafeArea(
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: EmptyPanel(
            icon: LucideIcons.wifiOff,
            title: 'Impossible de joindre Viewzo',
            text: 'Vérifie ta connexion, puis réessaie.',
            action: VzButton('Réessayer', onPressed: _load),
          ),
        ),
      ),
    ),
  );
}

class _Opening extends StatelessWidget {
  const _Opening();

  @override
  Widget build(BuildContext context) =>
      const Scaffold(body: Center(child: CircularProgressIndicator()));
}
