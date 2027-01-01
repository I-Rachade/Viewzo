import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'brand_post_models.dart';
import 'brand_account_models.dart';
import 'brand_measure_models.dart';
import 'brand_order_models.dart';
import 'campaign_models.dart';
import 'creator_models.dart';
import 'identity_models.dart';
import 'live_models.dart';
import 'market_models.dart';
import 'offline_cache.dart';
import 'task_models.dart';
import 'wallet_models.dart';

const apiUrl = String.fromEnvironment(
  'API_URL',
  defaultValue: 'http://localhost:3001',
);

/// The site, for the legal pages and the data export.
const siteUrl = String.fromEnvironment(
  'SITE_URL',
  defaultValue: 'https://viewzo.app',
);

enum ProfileType {
  creator('CREATOR', 'Créateur'),
  advertiser('ADVERTISER', 'Annonceur'),
  provider('PROVIDER', 'Prestataire créatif');

  const ProfileType(this.code, this.label);
  final String code;
  final String label;

  static ProfileType fromCode(String code) =>
      values.firstWhere((t) => t.code == code);
}

class UserProfile {
  UserProfile(this.type, this.level);
  final ProfileType type;
  final int level;
}

class UserView {
  UserView({
    required this.phone,
    required this.email,
    this.pendingEmail,
    this.firstName,
    required this.hasPassword,
    this.phoneRequired = false,
    this.termsAccepted = true,
    required this.country,
    required this.priorityRank,
    required this.isFounder,
    required this.profiles,
  });

  factory UserView.fromJson(Map<String, dynamic> json) => UserView(
    phone: json['phone'] as String?,
    email: json['email'] as String?,
    pendingEmail: json['pendingEmail'] as String?,
    firstName: json['firstName'] as String?,
    hasPassword: json['hasPassword'] as bool? ?? false,
    phoneRequired: json['phoneRequired'] as bool? ?? false,
    termsAccepted: json['termsAccepted'] as bool? ?? true,
    country: json['country'] as String,
    priorityRank: json['priorityRank'] as int,
    isFounder: json['isFounder'] as bool,
    profiles: [
      for (final p in json['profiles'] as List)
        UserProfile(
          ProfileType.fromCode(p['type'] as String),
          p['level'] as int,
        ),
    ],
  );

  final String? phone;
  final String? email;

  /// Typed at a phone sign-up, not confirmed yet.
  final String? pendingEmail;

  /// Null until given at sign-up, on the web or by the verified ID.
  final String? firstName;
  final bool hasPassword;

  /// A creator without a verified phone: only the phone screen is open.
  final bool phoneRequired;

  /// False until the current terms are accepted: asked once at the start.
  final bool termsAccepted;
  final String country;
  final int priorityRank;
  final bool isFounder;
  final List<UserProfile> profiles;
}

/// What stands between an account and its deletion.
class AccountDeletion {
  AccountDeletion({required this.blockers, required this.forfeited});

  factory AccountDeletion.fromJson(Map<String, dynamic> json) =>
      AccountDeletion(
        blockers: [
          for (final b in json['blockers'] as List) b['message'] as String,
        ],
        forfeited: json['forfeited'] as int,
      );

  /// What to finish first, in the person's words.
  final List<String> blockers;

  /// FCFA below the minimum withdrawal, given up with the account.
  final int forfeited;
}

/// What the first screen learns about a phone number.
class PhoneCheck {
  PhoneCheck(this.phone, {required this.exists, required this.hasPassword});
  final String phone;
  final bool exists;
  final bool hasPassword;
}

class ApiException implements Exception {
  ApiException(this.message, {this.code, this.statusCode});
  final String message;

  /// Machine-readable reason sent by some endpoints, e.g. PASSWORD_NOT_SET.
  final String? code;
  final int? statusCode;

  @override
  String toString() => message;
}

class ApiClient {
  ApiClient({
    http.Client? client,
    this.baseUrl = apiUrl,
    this.cache,
    this.readTimeout = const Duration(seconds: 20),
    this.retryDelay = const Duration(seconds: 2),
  }) : _raw = client ?? http.Client() {
    _client = _RenewingClient(_raw, this);
  }

  final http.Client _raw;
  late final http.Client _client;
  final String baseUrl;

  /// Keeps the last answer to the main lists, shown when the network fails.
  final OfflineCache? cache;

  /// How long a read may wait on a weak network before it is tried again.
  final Duration readTimeout;
  final Duration retryDelay;

  /// Lists shown from the phone because the network failed, with the time
  /// each was read. Empty when everything on screen is fresh.
  final offline = ValueNotifier<Map<String, DateTime>>(const {});

  /// When the oldest list on screen was read; null when all are fresh.
  DateTime? get offlineSince => offline.value.values.fold<DateTime?>(
    null,
    (oldest, at) => oldest == null || at.isBefore(oldest) ? at : oldest,
  );

  /// The lists the app opens on: kept on the phone to show without network.
  static const keptPaths = {
    '/me',
    '/modules',
    '/me/accounts',
    '/me/tasks',
    '/me/tasks/closed',
    '/me/assignments',
    '/me/notifications',
    '/me/notifications/unread',
    '/me/notifications/todo',
    '/me/wallet',
    '/me/wallet/transactions',
    '/me/campaigns',
  };

  /// Short-lived; renewed with [refreshToken] when the API refuses it.
  String? token;
  String? refreshToken;

  /// Called after a renewal or when the session ended, to save the tokens.
  Future<void> Function()? onTokensChanged;

  Future<bool>? _refreshing;

  /// Swaps the refresh token for new tokens; false when the session is over.
  Future<bool> renew() {
    return _refreshing ??= _renew().whenComplete(() => _refreshing = null);
  }

  Future<bool> _renew() async {
    final current = refreshToken;
    if (current == null) return false;
    final res = await _raw.post(
      Uri.parse('$baseUrl/auth/refresh'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'refreshToken': current}),
    );
    if (res.statusCode == 401) {
      token = null;
      refreshToken = null;
      await _forgetKept();
      await onTokensChanged?.call();
      return false;
    }
    if (res.statusCode >= 400) return false;
    _keepTokens(_decode(res));
    await onTokensChanged?.call();
    return true;
  }

  /// Ends the session on the server; the tokens are forgotten either way.
  Future<void> logout() async {
    final current = refreshToken;
    token = null;
    refreshToken = null;
    await _forgetKept();
    if (current == null) return;
    try {
      await _raw.post(
        Uri.parse('$baseUrl/auth/logout'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'refreshToken': current}),
      );
    } catch (_) {
      // Offline: the server session expires on its own.
    }
  }

  void _keepTokens(Map<String, dynamic> body) {
    token = body['accessToken'] as String;
    refreshToken = body['refreshToken'] as String?;
  }

  /// Random id kept on this phone; the team sees when accounts share one.
  String? deviceId;

  /// Point in the database this phone has already seen (D1 read replicas,
  /// cloudflare/api/src/replicas.ts). Sent back with every request, so a
  /// read never shows the data older than this phone's own last write.
  String? d1Bookmark;

  /// Whether [identifier] (a phone number) already has an account.
  Future<PhoneCheck> phoneCheck(String identifier) async {
    final body = await _post('/auth/phone/check', {'identifier': identifier});
    return PhoneCheck(
      body['phone'] as String,
      exists: body['exists'] as bool,
      hasPassword: body['hasPassword'] as bool,
    );
  }

  /// [identifier] is an e-mail address or a phone number.
  Future<String> registerStart(String identifier) async {
    final body = await _post('/auth/register/start', {
      'identifier': identifier,
    });
    return body['sentTo'] as String;
  }

  /// Returns the ticket that lets [registerComplete] create the account.
  Future<String> registerVerify(String identifier, String code) async {
    final body = await _post('/auth/register/verify', {
      'identifier': identifier,
      'code': code,
    });
    return body['ticket'] as String;
  }

  /// [country] (ISO2) is only needed for e-mail sign-ups, [email] is the one
  /// typed at a phone sign-up (confirmed later). The screens before it ask for
  /// the terms and the age.
  Future<UserView> registerComplete({
    required String ticket,
    required String password,
    required ProfileType role,
    String? country,
    String? firstName,
    String? email,
  }) async {
    return _signIn(
      await _post('/auth/register/complete', {
        'ticket': ticket,
        'password': password,
        'role': role.code,
        'firstName': ?firstName,
        'country': ?country,
        'email': ?email,
        'acceptTerms': true,
      }),
    );
  }

  /// ISO2 codes of the countries Viewzo works in, set in the back-office.
  Future<List<String>> allowedCountries() async {
    final res = await _client.get(Uri.parse('$baseUrl/countries'));
    return [for (final c in _decodeList(res)) c as String];
  }

  /// Countries the team listed but has not opened yet: people there can join
  /// the waiting list.
  Future<List<String>> comingCountries() async {
    final res = await _client.get(Uri.parse('$baseUrl/countries/coming'));
    return [for (final c in _decodeList(res)) c as String];
  }

  /// Puts [identifier] (a phone number) on the waiting list of its country.
  Future<void> joinWaitlist(String identifier) async {
    await _post('/countries/waitlist', {'identifier': identifier});
  }

  Future<UserView> login(String identifier, String password) async {
    return _signIn(
      await _post('/auth/login', {
        'identifier': identifier,
        'password': password,
      }),
    );
  }

  Future<String> forgotPassword(String identifier) async {
    final body = await _post('/auth/password/forgot', {
      'identifier': identifier,
    });
    return body['sentTo'] as String;
  }

  Future<UserView> resetPassword(
    String identifier,
    String code,
    String password,
  ) async {
    return _signIn(
      await _post('/auth/password/reset', {
        'identifier': identifier,
        'code': code,
        'password': password,
      }),
    );
  }

  /// Sends a code to an e-mail or number to add to the logged-in account.
  Future<String> contactRequest(String identifier) async {
    final body = await _post('/auth/contact/request', {
      'identifier': identifier,
    });
    return body['sentTo'] as String;
  }

  Future<UserView> contactVerify(String identifier, String code) async {
    return UserView.fromJson(
      await _post('/auth/contact/verify', {
        'identifier': identifier,
        'code': code,
      }),
    );
  }

  UserView _signIn(Map<String, dynamic> body) {
    _keepTokens(body);
    return UserView.fromJson(body['user'] as Map<String, dynamic>);
  }

  Future<UserView> me() async => UserView.fromJson(await _get('/me'));

  /// "J'ai 18 ans ou plus et j'accepte les conditions", for older accounts.
  Future<UserView> acceptTerms() async =>
      UserView.fromJson(await _post('/me/terms', {}));

  Future<UserView> setFirstName(String firstName) async =>
      UserView.fromJson(await _patch('/me', {'firstName': firstName}));

  /// The other devices are signed out; this one goes on with new tokens.
  Future<void> changePassword(String current, String password) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/auth/password/change'),
      headers: _headers,
      body: jsonEncode({'current': current, 'password': password}),
    );
    _keepTokens(_decode(res));
    await onTokensChanged?.call();
  }

  Future<AccountDeletion> accountDeletion() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/deletion'),
      headers: _headers,
    );
    return AccountDeletion.fromJson(_decode(res));
  }

  /// For good: nothing of the account can be brought back.
  Future<void> deleteAccount(String password) =>
      _post('/me/deletion', {'password': password});

  Future<UserView> activateProfile(ProfileType type) async {
    return UserView.fromJson(await _post('/me/profiles', {'type': type.code}));
  }

  Future<List<SocialAccount>> accounts() async {
    return [
      for (final a in await _getList('/me/accounts'))
        SocialAccount.fromJson(a as Map<String, dynamic>),
    ];
  }

  /// The creator confirms the account is theirs and not anonymous; the
  /// follower count is optional, the team checks it.
  Future<SocialAccount> addAccount(
    SocialNetwork network,
    String handle, {
    int? followers,
  }) async {
    return SocialAccount.fromJson(
      await _post('/me/accounts', {
        'network': network.code,
        'handle': handle,
        'followers': ?followers,
        'notAnonymous': true,
      }),
    );
  }

  Future<SocialAccount> resubmitAccount(String id) async {
    return SocialAccount.fromJson(await _post('/me/accounts/$id/resubmit', {}));
  }

  Future<void> removeAccount(String id) async {
    final res = await _client.delete(
      Uri.parse('$baseUrl/me/accounts/$id'),
      headers: _headers,
    );
    _decode(res);
  }

  /// Null until the creator has filled in the skills form once.
  Future<CreatorSkills?> skills() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/skills'),
      headers: _headers,
    );
    final body = _decode(res);
    return body.isEmpty ? null : CreatorSkills.fromJson(body);
  }

  Future<CreatorSkills> saveSkills(CreatorSkills skills) async {
    final res = await _client.put(
      Uri.parse('$baseUrl/me/skills'),
      headers: _headers,
      body: jsonEncode(skills.toJson()),
    );
    return CreatorSkills.fromJson(_decode(res));
  }

  Future<List<CampaignTask>> availableTasks() async {
    return [
      for (final t in await _getList('/me/tasks'))
        CampaignTask.fromJson(t as Map<String, dynamic>),
    ];
  }

  /// Tasks that open with an account, a skill or a checked ID.
  Future<List<ClosedTask>> closedTasks() async => [
    for (final t in await _getList('/me/tasks/closed'))
      ClosedTask.fromJson(t as Map<String, dynamic>),
  ];

  Future<Assignment> acceptTask(String taskId) async {
    return Assignment.fromJson(await _post('/tasks/$taskId/accept', {}));
  }

  Future<List<Assignment>> assignments() async {
    return [
      for (final a in await _getList('/me/assignments'))
        Assignment.fromJson(a as Map<String, dynamic>),
    ];
  }

  Future<Assignment> submitPost(String assignmentId, String postUrl) async {
    return Assignment.fromJson(
      await _post('/me/assignments/$assignmentId/submit', {'postUrl': postUrl}),
    );
  }

  /// Contests the team's decision on a post: its earnings are frozen until
  /// the team decides.
  Future<void> openDispute(String assignmentId, String reason) async {
    await _post('/me/posts/$assignmentId/disputes', {'reason': reason});
  }

  Future<CreatorResults> results() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/results'),
      headers: _headers,
    );
    return CreatorResults.fromJson(_decode(res));
  }

  /// Sends a screenshot showing [declaredViews] as proof for a post.
  Future<void> addScreenshot(
    String assignmentId, {
    required List<int> bytes,
    required String filename,
    required int declaredViews,
    DateTime? capturedAt,
  }) async {
    final request =
        http.MultipartRequest(
            'POST',
            Uri.parse('$baseUrl/me/assignments/$assignmentId/proofs'),
          )
          ..headers.addAll({
            if (token != null) 'Authorization': 'Bearer $token',
            'X-Device-Id': ?deviceId,
          })
          ..fields['declaredViews'] = '$declaredViews'
          ..files.add(
            http.MultipartFile.fromBytes('file', bytes, filename: filename),
          );
    if (capturedAt != null) {
      request.fields['capturedAt'] = capturedAt.toUtc().toIso8601String();
    }
    _decode(await http.Response.fromStream(await _client.send(request)));
  }

  Future<(int, List<AppNotification>)> notifications() async {
    final body = await _get('/me/notifications');
    return (
      body['unread'] as int,
      [
        for (final n in body['items'] as List)
          AppNotification.fromJson(n as Map<String, dynamic>),
      ],
    );
  }

  Future<int> unreadNotifications() async {
    return (await _get('/me/notifications/unread'))['unread'] as int;
  }

  /// This phone's Firebase token, or null to stop its pushes.
  Future<void> setPushToken(String? token) async {
    try {
      await _put('/me/notifications/push-token', {'token': token});
    } catch (_) {
      // Sent again at the next start.
    }
  }

  /// Marks all notifications read.
  Future<void> readNotifications([List<String>? ids]) =>
      _post('/me/notifications/read', {'ids': ?ids});

  /// What waits for this person, the most pressing first.
  Future<List<Todo>> todo() async => [
    for (final t in await _getList('/me/notifications/todo'))
      Todo.fromJson(t as Map<String, dynamic>),
  ];

  Future<NotificationSettings> notificationSettings() async =>
      NotificationSettings.fromJson(await _get('/me/notifications/settings'));

  Future<NotificationSettings> setNotification(
    String group, {
    required bool app,
    required bool email,
  }) async => NotificationSettings.fromJson(
    await _patch('/me/notifications/settings', {
      'group': group,
      'app': app,
      'email': email,
    }),
  );

  Future<List<Connection>> connections() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/connections'),
      headers: _headers,
    );
    return [
      for (final c in _decodeList(res))
        Connection.fromJson(c as Map<String, dynamic>),
    ];
  }

  /// The platform page where the creator logs in to connect the account.
  Future<String> connectionStartUrl(SocialNetwork network) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/connections/${network.code}/start'),
      headers: _headers,
    );
    return _decode(res)['url'] as String;
  }

  Future<void> disconnect(SocialNetwork network) async {
    final res = await _client.delete(
      Uri.parse('$baseUrl/me/connections/${network.code}'),
      headers: _headers,
    );
    _decode(res);
  }

  Future<IdentityStatus> identity() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/identity'),
      headers: _headers,
    );
    return IdentityStatus.fromJson(_decode(res));
  }

  /// Sends the ID photos and a selfie; the answer comes back at once.
  Future<IdentityCheck> submitIdentity({
    required List<int> front,
    List<int>? back,
    required List<int> selfie,
  }) async {
    final request =
        http.MultipartRequest('POST', Uri.parse('$baseUrl/me/identity'))
          ..headers.addAll({
            if (token != null) 'Authorization': 'Bearer $token',
            'X-Device-Id': ?deviceId,
          })
          ..files.add(
            http.MultipartFile.fromBytes('front', front, filename: 'front.jpg'),
          )
          ..files.add(
            http.MultipartFile.fromBytes(
              'selfie',
              selfie,
              filename: 'selfie.jpg',
            ),
          );
    if (back != null) {
      request.files.add(
        http.MultipartFile.fromBytes('back', back, filename: 'back.jpg'),
      );
    }
    return IdentityCheck.fromJson(
      _decode(await http.Response.fromStream(await _client.send(request))),
    );
  }

  Future<WalletSummary> wallet() async {
    return WalletSummary.fromJson(await _get('/me/wallet'));
  }

  Future<List<WalletTransaction>> walletTransactions() async {
    return [
      for (final t in await _getList('/me/wallet/transactions'))
        WalletTransaction.fromJson(t as Map<String, dynamic>),
    ];
  }

  Future<Payment> deposit(int amount) async {
    return Payment.fromJson(
      await _post('/me/wallet/deposits', {'amount': amount}),
    );
  }

  Future<Payment> withdraw({
    required int amount,
    required String beneficiaryName,
    String? operator,
  }) async {
    return Payment.fromJson(
      await _post('/me/wallet/withdrawals', {
        'amount': amount,
        'beneficiaryName': beneficiaryName,
        'operator': ?operator,
      }),
    );
  }

  Future<List<Payment>> withdrawals() async => [
    for (final p in await _getList('/me/wallet/withdrawals'))
      Payment.fromJson(p as Map<String, dynamic>),
  ];

  Future<Payment> payment(String reference) async =>
      Payment.fromJson(await _get('/payments/$reference'));

  // --- Campaigns -----------------------------------------------------------

  Future<List<Campaign>> campaigns() async => [
    for (final c in await _getList('/me/campaigns'))
      Campaign.fromJson(c as Map<String, dynamic>),
  ];

  Future<Campaign> campaign(String id) async =>
      Campaign.fromJson(await _get('/me/campaigns/$id'));

  Future<CampaignReport> campaignReport(String id) async =>
      CampaignReport.fromJson(await _get('/me/campaigns/$id/report'));

  /// The address of a report anyone with it can read, and until when.
  Future<({String url, DateTime until})> shareReport(
    String id, {
    required bool amounts,
  }) async {
    final body = await _post('/me/campaigns/$id/report/share', {
      'amounts': amounts,
    });
    return (
      url: '$siteUrl/rapport?lien=${body['token']}',
      until: DateTime.parse(body['expiresAt'] as String).toLocal(),
    );
  }

  Future<Quote> quote({
    required String package,
    required int budget,
    required List<({SocialNetwork network, ContentType contentType})> platforms,
  }) async {
    final query = Uri(
      queryParameters: {
        'package': package,
        'budget': '$budget',
        'platforms': platforms.map((p) => p.network.code).join(','),
        'contentTypes': platforms.map((p) => p.contentType.code).join(','),
      },
    ).query;
    return Quote.fromJson(await _get('/campaigns/quote?$query'));
  }

  /// Keeps a draft: a new one, or the one with this [id].
  Future<Campaign> saveCampaign(
    Map<String, Object?> draft, {
    String? id,
  }) async => Campaign.fromJson(
    id == null
        ? await _post('/campaigns', draft)
        : await _put('/campaigns/$id', draft),
  );

  Future<void> deleteCampaign(String id) => _delete('/campaigns/$id');

  /// Ready to be paid.
  Future<Campaign> sendCampaign(String id) async =>
      Campaign.fromJson(await _post('/campaigns/$id/send', {}));

  Future<void> pauseCampaign(String id) => _post('/campaigns/$id/pause', {});

  Future<void> resumeCampaign(String id) => _post('/campaigns/$id/resume', {});

  /// A refused or finished campaign again, as a draft.
  Future<Campaign> copyCampaign(String id) async =>
      Campaign.fromJson(await _post('/campaigns/$id/copy', {}));

  Future<void> addCampaignBudget(String id, int amount) =>
      _post('/campaigns/$id/budget', {'amount': amount});

  /// From the wallet it is paid at once: null. With Mobile Money, the page
  /// where the payment is confirmed.
  Future<String?> payCampaign(String id, {required bool fromWallet}) async {
    final body = await _post('/campaigns/$id/pay', {
      'method': fromWallet ? 'WALLET' : 'MOBILE_MONEY',
    });
    return body['checkoutUrl'] as String?;
  }

  /// A file in one request, up to 5 MB.
  Future<CampaignFile> uploadCampaignFile(
    List<int> bytes, {
    required String filename,
    required String purpose,
  }) async => CampaignFile.fromJson(
    await _upload('/me/campaign-files', bytes, filename, {'purpose': purpose}),
  );

  /// Begins a bigger file, sent in parts: a cut only costs one of them.
  Future<({String id, int partBytes, int parts})> startCampaignUpload({
    required String filename,
    required int size,
    required String purpose,
  }) async {
    final body = await _post('/me/campaign-uploads', {
      'name': filename,
      'sizeBytes': size,
      'purpose': purpose,
    });
    return (
      id: body['id'] as String,
      partBytes: body['partBytes'] as int,
      parts: body['parts'] as int,
    );
  }

  Future<void> sendCampaignPart(
    String uploadId,
    int part,
    List<int> bytes,
  ) async {
    final res = await _client.put(
      Uri.parse('$baseUrl/me/campaign-uploads/$uploadId/parts/$part'),
      headers: {..._headers, 'Content-Type': 'application/octet-stream'},
      body: bytes,
    );
    _decode(res);
  }

  Future<CampaignFile> completeCampaignUpload(String uploadId) async =>
      CampaignFile.fromJson(
        await _post('/me/campaign-uploads/$uploadId/complete', {}),
      );

  Future<void> cancelCampaignUpload(String uploadId) =>
      _delete('/me/campaign-uploads/$uploadId');

  // --- Comptes Marque -------------------------------------------------------

  Future<List<BrandOrder>> brandOrders() async => [
    for (final o in await _getList('/me/brand-orders'))
      BrandOrder.fromJson(o as Map<String, dynamic>),
  ];

  Future<BrandOrder> brandOrder(String id) async =>
      BrandOrder.fromJson(await _get('/me/brand-orders/$id'));

  /// Modules the team switched on; screens of the others stay hidden.
  Future<List<String>> enabledModules() async {
    return [
      for (final m in await _getList('/modules', signedIn: false)) m as String,
    ];
  }

  Future<List<LiveSale>> liveSales() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/live/sales'),
      headers: _headers,
    );
    return [
      for (final l in _decodeList(res))
        LiveSale.fromJson(l as Map<String, dynamic>),
    ];
  }

  Future<LiveBoard> liveBoard(String id) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/live/sales/$id'),
      headers: _headers,
    );
    return LiveBoard.fromJson(_decode(res));
  }

  /// Puts an offer's budget in escrow from the wallet.
  Future<void> payLive(String id) => _post('/me/live/sales/$id/pay', {});

  /// The advertiser's own live only.
  Future<void> startLive(String id) => _post('/me/live/sales/$id/start', {});

  Future<void> stopLive(String id) => _post('/me/live/sales/$id/stop', {});

  // --- Comptes Marque (module COMPTES_MARQUE) ---

  Future<BrandMissionsHome> brandMissions() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/brand-missions'),
      headers: _headers,
    );
    return BrandMissionsHome.fromJson(_decode(res));
  }

  Future<BrandAccount> brandAccount(String id) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/brand-accounts/$id'),
      headers: _headers,
    );
    return BrandAccount.fromJson(_decode(res));
  }

  /// The profile photo the brand gave, as bytes.
  Future<List<int>> brandPhoto(String id) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/brand-accounts/$id/photo'),
      headers: _headers,
    );
    if (res.statusCode >= 400) _decode(res);
    return res.bodyBytes;
  }

  /// Takes the mission in one tap; the pay shown is fixed from now on.
  Future<BrandAccount> acceptBrandMission(String missionId) async =>
      BrandAccount.fromJson(
        await _post('/me/brand-missions/$missionId/accept', {}),
      );

  /// The link of the created profile, sent to the team for checking.
  Future<BrandAccount> sendBrandProfile(String id, String url) async =>
      BrandAccount.fromJson(
        await _post('/me/brand-accounts/$id/profile', {'url': url}),
      );

  Future<BrandAccount> startWarmupSession(String id) async =>
      BrandAccount.fromJson(await _post('/me/brand-accounts/$id/sessions', {}));

  Future<BrandAccount> stopWarmupSession(String id, String sessionId) async =>
      BrandAccount.fromJson(
        await _post('/me/brand-accounts/$id/sessions/$sessionId/stop', {}),
      );

  /// A screenshot of the "Pour toi" feed or a short screen video.
  Future<BrandAccount> sendWarmupProof(
    String id, {
    required bool video,
    required List<int> bytes,
    required String filename,
  }) async => BrandAccount.fromJson(
    await _upload('/me/brand-accounts/$id/warmup-proofs', bytes, filename, {
      'kind': video ? 'VIDEO' : 'SCREENSHOT',
    }),
  );

  Future<CreatorLiveHome> creatorLives() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/live-tasks'),
      headers: _headers,
    );
    return CreatorLiveHome.fromJson(_decode(res));
  }

  Future<CreatorLiveBoard> creatorLiveBoard(String sessionId) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/live-tasks/sessions/$sessionId'),
      headers: _headers,
    );
    return CreatorLiveBoard.fromJson(_decode(res));
  }

  Future<void> acceptLive(String offerId, DateTime at) => _post(
    '/me/live-tasks/offers/$offerId/accept',
    {'scheduledAt': at.toUtc().toIso8601String()},
  );

  Future<void> answerLiveInvite(String sessionId, DateTime? at) => _post(
    '/me/live-tasks/sessions/$sessionId/respond',
    {'accept': at != null, 'scheduledAt': ?at?.toUtc().toIso8601String()},
  );

  Future<void> rescheduleLive(String sessionId, DateTime at) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/me/live-tasks/sessions/$sessionId'),
      headers: _headers,
      body: jsonEncode({'scheduledAt': at.toUtc().toIso8601String()}),
    );
    _decode(res);
  }

  /// A shop's booking: accept or refuse, the hour is already set.
  Future<void> answerBooking(String sessionId, bool accept) =>
      _post('/me/live-tasks/sessions/$sessionId/respond', {'accept': accept});

  Future<LiveAvailability> liveAvailability() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/live-tasks/availability'),
      headers: _headers,
    );
    return LiveAvailability.fromJson(_decode(res));
  }

  Future<LiveAvailability> setLiveAvailability({
    required int hourlyRate,
    required List<BookingWindow> windows,
    required bool active,
  }) async {
    final res = await _client.put(
      Uri.parse('$baseUrl/me/live-tasks/availability'),
      headers: _headers,
      body: jsonEncode({
        'hourlyRate': hourlyRate,
        'windows': [for (final w in windows) w.toJson()],
        'active': active,
      }),
    );
    return LiveAvailability.fromJson(_decode(res));
  }

  Future<List<BookableCreator>> bookableCreators() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/creators'),
      headers: _headers,
    );
    return [
      for (final c in _decodeList(res))
        BookableCreator.fromJson(c as Map<String, dynamic>),
    ];
  }

  /// Books a creator's live; the price goes in escrow.
  Future<void> bookLive({
    required String creatorId,
    required DateTime startsAt,
    required int hours,
    required String title,
    List<String> productIds = const [],
  }) => _post('/me/market/bookings', {
    'creatorId': creatorId,
    'startsAt': startsAt.toUtc().toIso8601String(),
    'hours': hours,
    'title': title,
    'productIds': productIds,
  });

  Future<void> cancelBooking(String liveId) =>
      _post('/me/market/bookings/$liveId/cancel', {});

  Future<void> withdrawLive(String sessionId) =>
      _post('/me/live-tasks/sessions/$sessionId/withdraw', {});

  Future<void> startCreatorLive(String sessionId) =>
      _post('/me/live-tasks/sessions/$sessionId/start', {});

  Future<void> stopCreatorLive(String sessionId) =>
      _post('/me/live-tasks/sessions/$sessionId/stop', {});

  Future<void> setLeadStatus(
    String liveId,
    String leadId,
    String status,
  ) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/me/live/sales/$liveId/leads/$leadId'),
      headers: _headers,
      body: jsonEncode({'status': status}),
    );
    _decode(res);
  }

  // --- Viewzo Marché -------------------------------------------------------

  Future<List<MarketCategory>> marketCategories() async {
    final res = await _client.get(Uri.parse('$baseUrl/market/categories'));
    return [
      for (final c in _decodeList(res))
        MarketCategory.fromJson(c as Map<String, dynamic>),
    ];
  }

  /// Cities that have an open shop.
  Future<List<String>> marketCities() async => [
    for (final c in (await _get('/market/stats'))['cities'] as List)
      c as String,
  ];

  Future<MarketPage> marketProducts({
    String? category,
    String? city,
    String? q,
    String? sort,
    int page = 1,
  }) async {
    final uri = Uri.parse('$baseUrl/market/products').replace(
      queryParameters: {
        'category': ?category,
        'city': ?city,
        if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
        'sort': ?sort,
        if (page > 1) 'page': '$page',
      },
    );
    return MarketPage.fromJson(_decode(await _client.get(uri)));
  }

  Future<MarketProduct> marketProduct(String id) async {
    final res = await _client.get(Uri.parse('$baseUrl/market/products/$id'));
    return MarketProduct.fromJson(_decode(res));
  }

  Future<MarketShop> marketShop(String slug) async {
    final res = await _client.get(Uri.parse('$baseUrl/market/shops/$slug'));
    return MarketShop.fromJson(_decode(res));
  }

  Future<MarketOrder> marketOrder(
    String productId, {
    int quantity = 1,
    String? variant,
    String? sessionId,
  }) async => MarketOrder.fromJson(
    await _post('/market/products/$productId/order', {
      'quantity': quantity,
      'variant': ?variant,
      'sessionId': ?sessionId,
    }),
  );

  Future<LiveProgramme> marketLives() async {
    final res = await _client.get(Uri.parse('$baseUrl/market/lives'));
    return LiveProgramme.fromJson(_decode(res));
  }

  Future<List<String>> liveReminders() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/reminders'),
      headers: _headers,
    );
    return [for (final id in _decodeList(res)) id as String];
  }

  Future<void> remindLive(String sessionId) =>
      _post('/me/market/reminders/$sessionId', {});

  Future<void> forgetLive(String sessionId) async {
    final res = await _client.delete(
      Uri.parse('$baseUrl/me/market/reminders/$sessionId'),
      headers: _headers,
    );
    _decode(res);
  }

  Future<List<SellerLive>> myMarketLives() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/lives'),
      headers: _headers,
    );
    return [
      for (final l in _decodeList(res))
        SellerLive.fromJson(l as Map<String, dynamic>),
    ];
  }

  /// "Programmer mon live" on the shop's own TikTok account.
  Future<void> scheduleLive({
    required String title,
    required DateTime startsAt,
    String? tiktokUsername,
    List<String> productIds = const [],
    bool public = true,
  }) => _post('/me/market/lives', {
    'title': title,
    'startsAt': startsAt.toUtc().toIso8601String(),
    'tiktokUsername': ?tiktokUsername,
    'productIds': productIds,
    'public': public,
  });

  Future<void> setLivePublic(String liveId, bool value) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/me/market/lives/$liveId'),
      headers: _headers,
      body: jsonEncode({'public': value}),
    );
    _decode(res);
  }

  Future<void> marketReport({
    String? productId,
    String? shopId,
    required String reason,
  }) => _post('/market/reports', {
    'productId': ?productId,
    'shopId': ?shopId,
    'reason': reason,
  });

  /// The seller's shop, or (null, null) before they open one.
  Future<(OwnShop?, ShopStats?)> myShop() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/shop'),
      headers: _headers,
    );
    final body = _decode(res);
    final shop = body['shop'] as Map<String, dynamic>?;
    final stats = body['stats'] as Map<String, dynamic>?;
    return (
      shop == null ? null : OwnShop.fromJson(shop),
      stats == null ? null : ShopStats.fromJson(stats),
    );
  }

  Future<OwnShop> saveShop(Map<String, dynamic> shop) async {
    final res = await _client.put(
      Uri.parse('$baseUrl/me/market/shop'),
      headers: _headers,
      body: jsonEncode(shop),
    );
    return OwnShop.fromJson(_decode(res));
  }

  /// Sends a photo for a product or the shop; returns its id and address.
  Future<ShopImage> uploadShopImage(List<int> bytes, String filename) async {
    final request =
        http.MultipartRequest('POST', Uri.parse('$baseUrl/me/market/images'))
          ..headers.addAll({
            if (token != null) 'Authorization': 'Bearer $token',
            'X-Device-Id': ?deviceId,
          })
          ..files.add(
            http.MultipartFile.fromBytes('file', bytes, filename: filename),
          );
    return ShopImage.fromJson(
      _decode(await http.Response.fromStream(await _client.send(request))),
    );
  }

  Future<List<SellerProduct>> myMarketProducts() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/products'),
      headers: _headers,
    );
    return [
      for (final p in _decodeList(res))
        SellerProduct.fromJson(p as Map<String, dynamic>),
    ];
  }

  Future<SellerProduct> createMarketProduct(
    Map<String, dynamic> product,
  ) async =>
      SellerProduct.fromJson(await _post('/me/market/products', product));

  Future<SellerProduct> updateMarketProduct(
    String id,
    Map<String, dynamic> changes,
  ) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/me/market/products/$id'),
      headers: _headers,
      body: jsonEncode(changes),
    );
    return SellerProduct.fromJson(_decode(res));
  }

  Future<void> deleteMarketProduct(String id) async {
    final res = await _client.delete(
      Uri.parse('$baseUrl/me/market/products/$id'),
      headers: _headers,
    );
    _decode(res);
  }

  /// "Confirmer et envoyer à Zedeka" (again after a cancellation).
  Future<void> sendShopDelivery(String orderId) async {
    await _post('/me/market/orders/$orderId/delivery', {});
  }

  Future<void> cancelShopDelivery(String orderId) async {
    await _post('/me/market/orders/$orderId/delivery/cancel', {});
  }

  /// DELIVERED, CANCELLED, or OPEN to take it up again.
  Future<void> setShopOrder(String orderId, String state) =>
      _patch('/me/market/orders/$orderId', {'state': state});

  /// What the team asked the shop about a report.
  Future<List<ShopQuestion>> shopQuestions() async => [
    for (final q in await _getList('/me/market/questions'))
      ShopQuestion.fromJson(q as Map<String, dynamic>),
  ];

  Future<void> answerShopQuestion(String id, String answer) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/me/market/questions/$id/answer'),
      headers: _headers,
      body: jsonEncode({'answer': answer}),
    );
    _decodeList(res);
  }

  Future<List<ShopOrder>> myShopOrders() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/market/orders'),
      headers: _headers,
    );
    return [
      for (final o in _decodeList(res))
        ShopOrder.fromJson(o as Map<String, dynamic>),
    ];
  }

  Map<String, String> get _headers => {
    'Content-Type': 'application/json',
    if (token != null) 'Authorization': 'Bearer $token',
    'X-Device-Id': ?deviceId,
  };

  // ---- Comptes marque, phase 8 ----

  /// The creator's brand posts with their hourly estimates.
  Future<BrandEarnings> brandEarnings() async =>
      BrandEarnings.fromJson(await _get('/me/brand-earnings'));

  /// Earnings by source; null while the Comptes marque module is off.
  Future<List<EarningSource>?> walletSources() async {
    try {
      return [
        for (final s in await _getList('/me/wallet/sources'))
          EarningSource.fromJson(s as Map<String, dynamic>),
      ];
    } on ApiException catch (e) {
      if (e.statusCode == 404) return null;
      rethrow;
    }
  }

  Future<Map<String, dynamic>> _get(String path) async =>
      _decode(await _read(path));

  Future<List<dynamic>> _getList(String path, {bool signedIn = true}) async =>
      _decodeList(await _read(path, signedIn: signedIn));

  /// A read that holds up on a weak network: it gives up after
  /// [readTimeout], is tried once more, and for the main lists falls back
  /// on the last answer kept on the phone.
  Future<http.Response> _read(String path, {bool signedIn = true}) async {
    final query = path.indexOf('?');
    final kept =
        cache != null &&
        keptPaths.contains(query < 0 ? path : path.substring(0, query));
    Future<http.Response> once() => _client
        .get(
          Uri.parse('$baseUrl$path'),
          headers: signedIn ? _headers : const {},
        )
        .timeout(readTimeout);
    Object failure;
    try {
      var res = await _tryRead(once);
      if (res != null && _unreachable(res.statusCode)) {
        await Future<void>.delayed(retryDelay);
        res = await _tryRead(once) ?? res;
      }
      if (res == null) {
        await Future<void>.delayed(retryDelay);
        res = await once();
      }
      if (!_unreachable(res.statusCode) || !kept) {
        if (kept) {
          if (res.statusCode == 200) await cache!.write(path, res.body);
          _fresh(path);
        }
        return res;
      }
      failure = ApiException(
        'Viewzo est indisponible pour le moment',
        statusCode: res.statusCode,
      );
    } catch (e) {
      if (!kept) rethrow;
      failure = e;
    }
    final saved = await cache!.read(path);
    if (saved == null) throw failure;
    offline.value = {...offline.value, path: saved.at};
    return http.Response.bytes(utf8.encode(saved.body), 200);
  }

  /// Null when the network failed; the caller tries once more.
  static Future<http.Response?> _tryRead(
    Future<http.Response> Function() once,
  ) async {
    try {
      return await once();
    } on TimeoutException {
      return null;
    } on http.ClientException {
      return null;
    } on Exception catch (e) {
      // SocketException and HandshakeException, without dart:io (web).
      final name = e.runtimeType.toString();
      if (name.contains('Socket') || name.contains('Handshake')) return null;
      rethrow;
    }
  }

  /// The API or its host didn't answer: worth another try, or the copy.
  static bool _unreachable(int status) =>
      status == 502 || status == 503 || status == 504;

  void _fresh(String path) {
    if (!offline.value.containsKey(path)) return;
    offline.value = {...offline.value}..remove(path);
  }

  Future<void> _forgetKept() async {
    offline.value = const {};
    await cache?.clear();
  }

  Future<Map<String, dynamic>> _patch(String path, Object body) async =>
      _decode(
        await _client.patch(
          Uri.parse('$baseUrl$path'),
          headers: _headers,
          body: jsonEncode(body),
        ),
      );

  Future<Map<String, dynamic>> _put(String path, Object body) async => _decode(
    await _client.put(
      Uri.parse('$baseUrl$path'),
      headers: _headers,
      body: jsonEncode(body),
    ),
  );

  Future<void> _delete(String path) async => _decode(
    await _client.delete(Uri.parse('$baseUrl$path'), headers: _headers),
  );

  Future<Map<String, dynamic>> _upload(
    String path,
    List<int> bytes,
    String filename,
    Map<String, String> fields,
  ) async {
    final request = http.MultipartRequest('POST', Uri.parse('$baseUrl$path'))
      ..headers.addAll({
        if (token != null) 'Authorization': 'Bearer $token',
        'X-Device-Id': ?deviceId,
      })
      ..fields.addAll(fields)
      ..files.add(
        http.MultipartFile.fromBytes('file', bytes, filename: filename),
      );
    return _decode(await http.Response.fromStream(await _client.send(request)));
  }

  // --- Comptes Marque, publishing (phase 7): lib/src/brand_post_models.dart ---

  /// The brand posts of the day: to publish, late, next, open for replies.
  Future<List<BrandPost>> brandPosts() async {
    final res = await _client.get(
      Uri.parse('$baseUrl/me/brand-posts'),
      headers: _headers,
    );
    return [
      for (final p in _decodeList(res))
        BrandPost.fromJson(p as Map<String, dynamic>),
    ];
  }

  /// End of the guided publishing: link, screenshot and the network's boxes.
  Future<void> publishBrandPost(
    String id, {
    required String url,
    required bool brandedContent,
    required bool aiLabel,
    required List<int> bytes,
    required String filename,
    DateTime? capturedAt,
  }) async {
    final request =
        http.MultipartRequest(
            'POST',
            Uri.parse('$baseUrl/me/brand-posts/$id/publish'),
          )
          ..headers.addAll({
            if (token != null) 'Authorization': 'Bearer $token',
            'X-Device-Id': ?deviceId,
          })
          ..fields['url'] = url
          ..fields['brandedContent'] = '$brandedContent'
          ..fields['aiLabel'] = '$aiLabel'
          ..files.add(
            http.MultipartFile.fromBytes('file', bytes, filename: filename),
          );
    if (capturedAt != null) {
      request.fields['capturedAt'] = capturedAt.toUtc().toIso8601String();
    }
    _decode(await http.Response.fromStream(await _client.send(request)));
  }

  /// Three replies in the brand's voice, to copy; Viewzo never answers itself.
  Future<ReplySuggestions> suggestBrandReplies(
    String id,
    String comment,
  ) async => ReplySuggestions.fromJson(
    await _post('/me/brand-posts/$id/replies/suggest', {'comment': comment}),
  );

  Future<int> brandRepliesDone(String id) async =>
      (await _post('/me/brand-posts/$id/replies/done', {'count': 1}))['replies']
          as int;

  Future<Map<String, dynamic>> _post(String path, Object body) async {
    final res = await _client.post(
      Uri.parse('$baseUrl$path'),
      headers: _headers,
      body: jsonEncode(body),
    );
    return _decode(res);
  }

  List<dynamic> _decodeList(http.Response res) {
    if (res.statusCode >= 400) _decode(res);
    return jsonDecode(utf8.decode(res.bodyBytes)) as List<dynamic>;
  }

  Map<String, dynamic> _decode(http.Response res) {
    final body = res.body.isEmpty
        ? <String, dynamic>{}
        : jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      final message = body['message'];
      throw ApiException(
        message is List
            ? message.first.toString()
            : (message?.toString() ?? 'Une erreur est survenue'),
        code: body['code'] as String?,
        statusCode: res.statusCode,
      );
    }
    return body;
  }
}

/// Adds the access token to every request and, when the API says it
/// expired, renews it once and sends the request again.
class _RenewingClient extends http.BaseClient {
  _RenewingClient(this._inner, this._api);
  final http.Client _inner;
  final ApiClient _api;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final res = await _send(request);
    final bookmark = res.headers['x-d1-bookmark'];
    if (bookmark != null && bookmark.isNotEmpty) _api.d1Bookmark = bookmark;
    return res;
  }

  /// Sends the bookmark with [request] (see [ApiClient.d1Bookmark]).
  http.BaseRequest _withBookmark(http.BaseRequest request) {
    final bookmark = _api.d1Bookmark;
    if (bookmark != null) request.headers['X-D1-Bookmark'] = bookmark;
    return request;
  }

  Future<http.StreamedResponse> _send(http.BaseRequest request) async {
    _withBookmark(request);
    if (request.url.path.startsWith('/auth/') || _api.token == null) {
      return _inner.send(request);
    }
    // Renew ahead of time: an upload can't be sent twice.
    if (_expiresSoon(_api.token!)) await _api.renew();
    // A plain request can be sent twice; keep its body for the retry.
    final retry = request is http.Request ? _copy(request) : null;
    _authorize(request);
    final res = await _inner.send(request);
    if (res.statusCode != 401 || _api.refreshToken == null) return res;
    if (!await _api.renew()) return res;
    if (retry == null) return res;
    await res.stream.drain<void>();
    _authorize(retry);
    return _inner.send(_withBookmark(retry));
  }

  /// Whether the access token expires within the next 30 seconds.
  static bool _expiresSoon(String token) {
    try {
      final payload = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(token.split('.')[1]))),
      );
      final exp = (payload as Map<String, dynamic>)['exp'] as int;
      final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      return exp - now < 30;
    } catch (_) {
      // Not a token we can read: let the API decide.
      return false;
    }
  }

  void _authorize(http.BaseRequest request) {
    final token = _api.token;
    if (token != null) request.headers['Authorization'] = 'Bearer $token';
  }

  http.Request _copy(http.Request r) => http.Request(r.method, r.url)
    ..headers.addAll(r.headers)
    ..bodyBytes = r.bodyBytes
    ..followRedirects = r.followRedirects
    ..maxRedirects = r.maxRedirects;
}
