import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import '../models/models.dart';
import 'auth_store.dart';

class ApiException implements Exception {
  final int statusCode;
  final String message;

  const ApiException(this.statusCode, this.message);

  @override
  String toString() => 'ApiException($statusCode): $message';
}

class PhotoScoutApiClient {
  final AuthStore auth;
  final http.Client _http;
  Future<bool>? _refreshInFlight;

  PhotoScoutApiClient({required this.auth, http.Client? httpClient})
      : _http = httpClient ?? http.Client();

  String get _baseUrl {
    final u = auth.serverUrl;
    if (u == null || u.isEmpty) {
      throw const ApiException(0, 'Server URL is not configured');
    }
    return u;
  }

  Map<String, String> _headers({bool jsonBody = false}) {
    final headers = <String, String>{'Accept': 'application/json'};
    if (jsonBody) headers['Content-Type'] = 'application/json';
    if (auth.accessToken != null && auth.accessToken!.isNotEmpty) {
      headers['Authorization'] = 'Bearer ${auth.accessToken}';
    } else if (auth.apiKey != null && auth.apiKey!.isNotEmpty) {
      headers['X-API-Key'] = auth.apiKey!;
    }
    return headers;
  }

  static dynamic _decodeBody(http.Response res) {
    if (res.body.isEmpty) return null;
    try {
      return jsonDecode(res.body);
    } catch (_) {
      return null;
    }
  }

  static String _errorMessage(http.Response res, dynamic decoded) {
    if (decoded is Map<String, dynamic> && decoded['error'] != null) {
      return decoded['error'].toString();
    }
    return 'Request failed with HTTP ${res.statusCode}';
  }

  Future<bool> _refreshTokens() async {
    final existing = _refreshInFlight;
    if (existing != null) return existing;

    final rt = auth.refreshToken;
    if (rt == null || rt.isEmpty) return false;

    final future = () async {
      try {
        final uri = Uri.parse('$_baseUrl/api/auth/mobile/refresh');
        final res = await _http
            .post(
              uri,
              headers: const {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
              },
              body: jsonEncode({'refresh_token': rt}),
            )
            .timeout(const Duration(seconds: 15));
        if (res.statusCode != 200) return false;
        final data = _decodeBody(res);
        if (data is! Map<String, dynamic>) return false;
        final access = data['access_token']?.toString();
        final nextRt = data['refresh_token']?.toString();
        if (access == null || access.isEmpty) return false;
        await auth.setTokens(accessToken: access, refreshToken: nextRt);
        return true;
      } catch (_) {
        return false;
      } finally {
        _refreshInFlight = null;
      }
    }();

    _refreshInFlight = future;
    return future;
  }

  Future<dynamic> _request(
    String method,
    String path, {
    Object? body,
    bool retryOn401 = true,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    Future<http.Response> send() {
      final uri = Uri.parse('$_baseUrl$path');
      final encoded = body == null ? null : jsonEncode(body);
      final headers = _headers(jsonBody: body != null);
      switch (method) {
        case 'GET':
          return _http.get(uri, headers: headers).timeout(timeout);
        case 'POST':
          return _http
              .post(uri, headers: headers, body: encoded)
              .timeout(timeout);
        case 'PUT':
          return _http
              .put(uri, headers: headers, body: encoded)
              .timeout(timeout);
        case 'PATCH':
          return _http
              .patch(uri, headers: headers, body: encoded)
              .timeout(timeout);
        case 'DELETE':
          return _http
              .delete(uri, headers: headers, body: encoded)
              .timeout(timeout);
        default:
          throw ArgumentError('Unsupported HTTP method: $method');
      }
    }

    var res = await send();
    if (res.statusCode == 401 &&
        retryOn401 &&
        auth.refreshToken != null &&
        auth.refreshToken!.isNotEmpty) {
      final refreshed = await _refreshTokens();
      if (refreshed) {
        res = await send();
      }
    }

    final decoded = _decodeBody(res);
    if (res.statusCode >= 400) {
      throw ApiException(res.statusCode, _errorMessage(res, decoded));
    }
    return decoded;
  }

  String resolveMediaUrl(String relativeOrAbs) {
    if (relativeOrAbs.startsWith('http://') ||
        relativeOrAbs.startsWith('https://')) {
      return relativeOrAbs;
    }
    final clean =
        relativeOrAbs.startsWith('/') ? relativeOrAbs : '/$relativeOrAbs';
    return '$_baseUrl$clean';
  }

  /// Validates an arbitrary self-hosted URL against `/api/version` before saving it.
  Future<ServerVersion> probeVersion(String rawUrl) async {
    final normalized = AuthStore.normalizeServerUrl(rawUrl);
    if (normalized.isEmpty) {
      throw const ApiException(400, 'Please enter a valid server URL');
    }
    final res = await _http
        .get(
          Uri.parse('$normalized/api/version'),
          headers: const {'Accept': 'application/json'},
        )
        .timeout(const Duration(seconds: 12));
    final decoded = _decodeBody(res);
    if (res.statusCode >= 400 || decoded is! Map<String, dynamic>) {
      throw ApiException(res.statusCode, _errorMessage(res, decoded));
    }
    return ServerVersion.fromJson(decoded);
  }

  Future<AuthStatus> authStatus() async {
    final json =
        await _request('GET', '/api/auth/status') as Map<String, dynamic>;
    return AuthStatus.fromJson(json);
  }

  Future<void> loginWithPassword(String identifier, String password) async {
    final json = await _request(
      'POST',
      '/api/auth/mobile/login',
      body: {'identifier': identifier.trim(), 'password': password},
      retryOn401: false,
    ) as Map<String, dynamic>;
    await _saveMobileTokenResponse(json);
  }

  Future<void> registerAccount(
    String username,
    String password, {
    String? email,
  }) async {
    final json = await _request(
      'POST',
      '/api/auth/mobile/register',
      body: {
        'username': username.trim(),
        'password': password,
        if (email != null && email.trim().isNotEmpty) 'email': email.trim(),
      },
      retryOn401: false,
    ) as Map<String, dynamic>;
    await _saveMobileTokenResponse(json);
  }

  Future<void> requestEmailCode(String email) async {
    await _request(
      'POST',
      '/api/auth/email/start',
      body: {'email': email.trim()},
      retryOn401: false,
    );
  }

  Future<void> verifyEmailCode(String email, String code) async {
    final json = await _request(
      'POST',
      '/api/auth/mobile/email/verify',
      body: {'email': email.trim(), 'code': code.trim()},
      retryOn401: false,
    ) as Map<String, dynamic>;
    await _saveMobileTokenResponse(json);
  }

  Future<AuthStatus> signInWithApiKey(String apiKey) async {
    await auth.setApiKey(apiKey);
    try {
      final status = await authStatus();
      if (!status.authed || status.user == null) {
        await auth.clearAuth();
        throw const ApiException(401, 'API key was rejected by server');
      }
      await auth.setApiKey(
        apiKey,
        user: status.user,
        account: status.account,
      );
      return status;
    } catch (e) {
      await auth.clearAuth();
      rethrow;
    }
  }

  Future<void> _saveMobileTokenResponse(Map<String, dynamic> json) async {
    final access = json['access_token']?.toString() ?? '';
    final refresh = json['refresh_token']?.toString();
    final user = json['user'] is Map<String, dynamic>
        ? MobileUser.fromJson(json['user'] as Map<String, dynamic>)
        : null;
    final account = json['account']?.toString();
    if (access.isEmpty) {
      throw const ApiException(500, 'Server did not return an access token');
    }
    await auth.setTokens(
      accessToken: access,
      refreshToken: refresh,
      user: user,
      account: account,
    );
  }

  Future<void> logout() async {
    final rt = auth.refreshToken;
    final at = auth.accessToken;
    if ((rt != null && rt.isNotEmpty) || (at != null && at.isNotEmpty)) {
      try {
        await _request(
          'POST',
          '/api/auth/mobile/logout',
          body: {
            if (rt != null && rt.isNotEmpty) 'refresh_token': rt
            else 'token': at,
          },
          retryOn401: false,
        );
      } catch (_) {}
    }
    await auth.clearAuth();
  }

  Future<List<Spot>> spots({String? placeId}) async {
    final q = placeId != null ? '?placeId=${Uri.encodeQueryComponent(placeId)}' : '';
    final list = await _request('GET', '/api/spots$q') as List;
    return list
        .whereType<Map<String, dynamic>>()
        .map(Spot.fromJson)
        .toList();
  }

  Future<Spot> spot(String id) async {
    final json =
        await _request('GET', '/api/spots/${Uri.encodeComponent(id)}')
            as Map<String, dynamic>;
    return Spot.fromJson(json);
  }

  Future<List<Place>> places() async {
    final list = await _request('GET', '/api/places') as List;
    return list
        .whereType<Map<String, dynamic>>()
        .map(Place.fromJson)
        .toList();
  }

  Future<List<Candidate>> candidates() async {
    final list = await _request('GET', '/api/candidates') as List;
    return list
        .whereType<Map<String, dynamic>>()
        .map(Candidate.fromJson)
        .toList();
  }

  Future<Spot> promoteCandidate(String candidateId) async {
    final json = await _request(
      'POST',
      '/api/candidates/${Uri.encodeComponent(candidateId)}/promote',
    ) as Map<String, dynamic>;
    return Spot.fromJson(json);
  }

  Future<LocationEnrichment> enrichLocation(
    String kind,
    String id, {
    bool apply = false,
  }) async {
    final segment = kind == 'place'
        ? 'places'
        : kind == 'candidate'
            ? 'candidates'
            : 'spots';
    final json = await _request(
      'POST',
      '/api/$segment/${Uri.encodeComponent(id)}/enrich',
      body: {'apply': apply},
      timeout: const Duration(seconds: 60),
    ) as Map<String, dynamic>;
    return LocationEnrichment.fromJson(
        json['enrichment'] as Map<String, dynamic>);
  }

  Future<List<SpotPhoto>> spotPhotos(String id) async {
    final list = await _request(
      'GET',
      '/api/spots/${Uri.encodeComponent(id)}/photos',
    ) as List;
    return list
        .whereType<Map<String, dynamic>>()
        .map(SpotPhoto.fromJson)
        .toList();
  }

  /// Reference photos near a spot from Wikimedia Commons (read-only).
  Future<List<CommonsImage>> spotCommons(String id) async {
    final json = await _request(
      'GET',
      '/api/spots/${Uri.encodeComponent(id)}/commons',
    ) as Map<String, dynamic>;
    final list = json['images'];
    if (list is! List) return const [];
    return list
        .whereType<Map<String, dynamic>>()
        .map(CommonsImage.fromJson)
        .toList();
  }

  Future<SpotLightSummary> spotLight(String id, {int days = 7}) async {
    final json = await _request(
      'GET',
      '/api/spots/${Uri.encodeComponent(id)}/light?days=$days&alignments=5',
    ) as Map<String, dynamic>;
    return SpotLightSummary.fromJson(json);
  }

  Future<SpotShootPlan> spotShootPlan(String id, {int days = 7}) async {
    final weather = auth.hasCredentials ? 'true' : 'false';
    final json = await _request(
      'GET',
      '/api/spots/${Uri.encodeComponent(id)}/shoot-plan?days=$days&limit=8&weather=$weather',
    ) as Map<String, dynamic>;
    return SpotShootPlan.fromJson(json);
  }

  Future<List<EventItem>> events() async {
    final list = await _request('GET', '/api/events') as List;
    return list
        .whereType<Map<String, dynamic>>()
        .map(EventItem.fromJson)
        .toList();
  }

  Future<void> setEventState(
    String group, {
    bool? starred,
    bool? hidden,
  }) async {
    await _request(
      'PUT',
      '/api/events/${Uri.encodeComponent(group)}/state',
      body: {
        'starred': ?starred,
        'hidden': ?hidden,
      },
    );
  }

  Future<EventRsvpSummary> setEventRsvp(String group, String status) async {
    final json = await _request(
      'PUT',
      '/api/events/${Uri.encodeComponent(group)}/rsvp',
      body: {'status': status},
    ) as Map<String, dynamic>;
    return EventRsvpSummary.fromJson(json['rsvp'] as Map<String, dynamic>?);
  }

  Future<EventRsvpSummary> clearEventRsvp(String group) async {
    final json = await _request(
      'DELETE',
      '/api/events/${Uri.encodeComponent(group)}/rsvp',
    ) as Map<String, dynamic>;
    return EventRsvpSummary.fromJson(json['rsvp'] as Map<String, dynamic>?);
  }

  Future<LightSummary> lightSummary(double lat, double lng) async {
    final json = await _request(
      'GET',
      '/api/light?lat=$lat&lng=$lng',
    ) as Map<String, dynamic>;
    return LightSummary.fromJson(json);
  }

  Future<BearingPlanResponse> lightBearing(
    double lat,
    double lng,
    double bearingDeg, {
    String phase = 'both',
    int days = 365,
    int limit = 8,
  }) async {
    final json = await _request(
      'GET',
      '/api/light/bearing?lat=$lat&lng=$lng&bearing=$bearingDeg&phase=$phase&days=$days&limit=$limit',
    ) as Map<String, dynamic>;
    return BearingPlanResponse.fromJson(json);
  }

  Future<List<FireAlert>> fires() async {
    try {
      final raw = await _request('GET', '/api/fires');
      final List items;
      if (raw is Map<String, dynamic> && raw['features'] is List) {
        items = raw['features'] as List;
      } else if (raw is List) {
        items = raw;
      } else {
        return const [];
      }
      final out = <FireAlert>[];
      for (final item in items) {
        if (item is! Map<String, dynamic>) continue;
        if (item['geometry'] is Map<String, dynamic>) {
          final g = item['geometry'] as Map<String, dynamic>;
          final p = item['properties'] as Map<String, dynamic>? ?? const {};
          final coords = g['coordinates'];
          if (coords is List && coords.length >= 2) {
            final lng = (coords[0] as num?)?.toDouble();
            final lat = (coords[1] as num?)?.toDouble();
            if (lat != null && lng != null) {
              out.add(FireAlert(
                id: (p['id'] ?? p['guid'] ?? '$lat,$lng').toString(),
                title: (p['title'] ?? p['category'] ?? 'Incident').toString(),
                status: (p['status'] ?? p['alertLevel'] ?? '').toString(),
                lat: lat,
                lng: lng,
              ));
            }
          }
        } else if (item['lat'] != null && item['lng'] != null) {
          out.add(FireAlert(
            id: (item['id'] ?? '').toString(),
            title: (item['title'] ?? 'Incident').toString(),
            status: (item['status'] ?? '').toString(),
            lat: (item['lat'] as num).toDouble(),
            lng: (item['lng'] as num).toDouble(),
          ));
        }
      }
      return out;
    } catch (_) {
      return const [];
    }
  }
}
