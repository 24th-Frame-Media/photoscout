import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/models.dart';

/// Build-time default URL baked via `--dart-define=PHOTOSCOUT_SERVER_URL=...`.
const String kDefaultServerUrl =
    String.fromEnvironment('PHOTOSCOUT_SERVER_URL', defaultValue: '');

abstract class KeyValueBackend {
  Future<String?> readPref(String key);
  Future<void> writePref(String key, String value);
  Future<void> deletePref(String key);

  Future<String?> readSecret(String key);
  Future<void> writeSecret(String key, String value);
  Future<void> deleteSecret(String key);
}

class PlatformKeyValueBackend implements KeyValueBackend {
  final FlutterSecureStorage _secure = const FlutterSecureStorage();

  @override
  Future<String?> readPref(String key) async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(key);
  }

  @override
  Future<void> writePref(String key, String value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(key, value);
  }

  @override
  Future<void> deletePref(String key) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(key);
  }

  @override
  Future<String?> readSecret(String key) => _secure.read(key: key);

  @override
  Future<void> writeSecret(String key, String value) =>
      _secure.write(key: key, value: value);

  @override
  Future<void> deleteSecret(String key) => _secure.delete(key: key);
}

class MemoryKeyValueBackend implements KeyValueBackend {
  final Map<String, String> _prefs = {};
  final Map<String, String> _secrets = {};

  @override
  Future<String?> readPref(String key) async => _prefs[key];

  @override
  Future<void> writePref(String key, String value) async =>
      _prefs[key] = value;

  @override
  Future<void> deletePref(String key) async => _prefs.remove(key);

  @override
  Future<String?> readSecret(String key) async => _secrets[key];

  @override
  Future<void> writeSecret(String key, String value) async =>
      _secrets[key] = value;

  @override
  Future<void> deleteSecret(String key) async => _secrets.remove(key);
}

class AuthStore extends ChangeNotifier {
  static const _kServerUrl = 'photoscout_server_url';
  static const _kUserJson = 'photoscout_user';
  static const _kAccount = 'photoscout_account';
  static const _kPublicBrowsing = 'photoscout_public_browsing';
  static const _kAccessToken = 'photoscout_access_token';
  static const _kRefreshToken = 'photoscout_refresh_token';
  static const _kApiKey = 'photoscout_api_key';

  final KeyValueBackend _backend;

  String? _serverUrl;
  String? _accessToken;
  String? _refreshToken;
  String? _apiKey;
  MobileUser? _user;
  String? _account;
  bool _publicBrowsing = false;
  bool _loaded = false;

  AuthStore({KeyValueBackend? backend})
      : _backend = backend ?? PlatformKeyValueBackend();

  String? get serverUrl => _serverUrl;
  String? get accessToken => _accessToken;
  String? get refreshToken => _refreshToken;
  String? get apiKey => _apiKey;
  MobileUser? get user => _user;
  String? get account => _account;
  bool get publicBrowsing => _publicBrowsing;
  bool get loaded => _loaded;
  bool get hasServer => _serverUrl != null && _serverUrl!.isNotEmpty;
  bool get hasCredentials =>
      (_accessToken != null && _accessToken!.isNotEmpty) ||
      (_apiKey != null && _apiKey!.isNotEmpty);
  bool get isReadyForApp => hasServer && (hasCredentials || _publicBrowsing);

  static String normalizeServerUrl(String raw) {
    var trimmed = raw.trim();
    if (trimmed.isEmpty) return '';
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      trimmed = 'https://$trimmed';
    }
    return trimmed.replaceAll(RegExp(r'/+$'), '');
  }

  Future<void> load() async {
    final storedUrl = await _backend.readPref(_kServerUrl);
    _serverUrl = storedUrl != null && storedUrl.isNotEmpty
        ? normalizeServerUrl(storedUrl)
        : (kDefaultServerUrl.isNotEmpty
            ? normalizeServerUrl(kDefaultServerUrl)
            : null);

    _accessToken = await _backend.readSecret(_kAccessToken);
    _refreshToken = await _backend.readSecret(_kRefreshToken);
    _apiKey = await _backend.readSecret(_kApiKey);
    _account = await _backend.readPref(_kAccount);
    _publicBrowsing = (await _backend.readPref(_kPublicBrowsing)) == '1';

    final rawUser = await _backend.readPref(_kUserJson);
    if (rawUser != null && rawUser.isNotEmpty) {
      try {
        _user = MobileUser.fromJson(
            jsonDecode(rawUser) as Map<String, dynamic>);
      } catch (_) {
        _user = null;
      }
    }
    _loaded = true;
    notifyListeners();
  }

  Future<void> setServerUrl(String url) async {
    final normalized = normalizeServerUrl(url);
    _serverUrl = normalized.isEmpty ? null : normalized;
    if (_serverUrl == null) {
      await _backend.deletePref(_kServerUrl);
    } else {
      await _backend.writePref(_kServerUrl, _serverUrl!);
    }
    notifyListeners();
  }

  Future<void> setTokens({
    required String accessToken,
    String? refreshToken,
    MobileUser? user,
    String? account,
  }) async {
    _accessToken = accessToken;
    _apiKey = null;
    _publicBrowsing = false;
    await _backend.writeSecret(_kAccessToken, accessToken);
    await _backend.deleteSecret(_kApiKey);
    await _backend.deletePref(_kPublicBrowsing);

    if (refreshToken != null) {
      _refreshToken = refreshToken;
      await _backend.writeSecret(_kRefreshToken, refreshToken);
    }
    if (user != null) {
      _user = user;
      await _backend.writePref(_kUserJson, jsonEncode(user.toJson()));
    }
    if (account != null) {
      _account = account;
      await _backend.writePref(_kAccount, account);
    }
    notifyListeners();
  }

  Future<void> setApiKey(String key, {MobileUser? user, String? account}) async {
    _apiKey = key.trim();
    _accessToken = null;
    _refreshToken = null;
    _publicBrowsing = false;
    await _backend.writeSecret(_kApiKey, _apiKey!);
    await _backend.deleteSecret(_kAccessToken);
    await _backend.deleteSecret(_kRefreshToken);
    await _backend.deletePref(_kPublicBrowsing);
    if (user != null) {
      _user = user;
      await _backend.writePref(_kUserJson, jsonEncode(user.toJson()));
    }
    if (account != null) {
      _account = account;
      await _backend.writePref(_kAccount, account);
    }
    notifyListeners();
  }

  Future<void> setPublicBrowsing(bool enabled) async {
    _publicBrowsing = enabled;
    if (enabled) {
      await _backend.writePref(_kPublicBrowsing, '1');
    } else {
      await _backend.deletePref(_kPublicBrowsing);
    }
    notifyListeners();
  }

  Future<void> clearAuth() async {
    _accessToken = null;
    _refreshToken = null;
    _apiKey = null;
    _user = null;
    _account = null;
    _publicBrowsing = false;
    await _backend.deleteSecret(_kAccessToken);
    await _backend.deleteSecret(_kRefreshToken);
    await _backend.deleteSecret(_kApiKey);
    await _backend.deletePref(_kUserJson);
    await _backend.deletePref(_kAccount);
    await _backend.deletePref(_kPublicBrowsing);
    notifyListeners();
  }

  Future<void> resetAll() async {
    await clearAuth();
    await setServerUrl('');
  }
}
