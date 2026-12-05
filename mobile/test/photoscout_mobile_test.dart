import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:photoscout_mobile/core/api_client.dart';
import 'package:photoscout_mobile/core/auth_store.dart';
import 'package:photoscout_mobile/models/models.dart';
import 'package:photoscout_mobile/screens/auth_screen.dart';
import 'package:photoscout_mobile/screens/event_detail_screen.dart';
import 'package:photoscout_mobile/screens/events_screen.dart';
import 'package:photoscout_mobile/screens/server_setup_screen.dart';

void main() {
  group('PhotoScoutApiClient', () {
    test(
      'probes version, logs in with password, and persists tokens',
      () async {
        final store = AuthStore(backend: MemoryKeyValueBackend());
        await store.load();

        final mock = MockClient((req) async {
          if (req.url.path == '/api/version') {
            return http.Response(jsonEncode({'version': '0.10.1'}), 200);
          }
          if (req.url.path == '/api/auth/mobile/login') {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            expect(body['identifier'], 'driver');
            return http.Response(
              jsonEncode({
                'access_token': 'acc-1',
                'refresh_token': 'ref-1',
                'account': 'local:driver',
                'user': {
                  'id': 'u-1',
                  'username': 'driver',
                  'role': 'contributor',
                  'avatar': '',
                },
              }),
              200,
            );
          }
          return http.Response('not found', 404);
        });

        final api = PhotoScoutApiClient(auth: store, httpClient: mock);
        final ver = await api.probeVersion('https://scout.example.com/');
        expect(ver.version, '0.10.1');

        await store.setServerUrl('https://scout.example.com/');
        expect(store.serverUrl, 'https://scout.example.com');

        await api.loginWithPassword('driver', 'supersecret');
        expect(store.accessToken, 'acc-1');
        expect(store.refreshToken, 'ref-1');
        expect(store.user?.username, 'driver');
      },
    );

    test(
      'coalesces concurrent 401 refresh calls and retries original request',
      () async {
        final store = AuthStore(backend: MemoryKeyValueBackend());
        await store.load();
        await store.setServerUrl('https://scout.example.com');
        await store.setTokens(accessToken: 'expired', refreshToken: 'rt-1');

        var refreshCount = 0;
        final mock = MockClient((req) async {
          if (req.url.path == '/api/auth/mobile/refresh') {
            refreshCount++;
            return http.Response(
              jsonEncode({'access_token': 'fresh-2', 'refresh_token': 'rt-2'}),
              200,
            );
          }
          if (req.url.path == '/api/spots') {
            if (req.headers['Authorization'] == 'Bearer fresh-2') {
              return http.Response(jsonEncode([]), 200);
            }
            return http.Response(jsonEncode({'error': 'expired'}), 401);
          }
          return http.Response('not found', 404);
        });

        final api = PhotoScoutApiClient(auth: store, httpClient: mock);
        final results = await Future.wait([api.spots(), api.spots()]);
        expect(results.length, 2);
        expect(refreshCount, 1);
        expect(store.accessToken, 'fresh-2');
        expect(store.refreshToken, 'rt-2');
      },
    );

    test(
      'parses a remote spot cover and fetches Commons reference images',
      () async {
        final store = AuthStore(backend: MemoryKeyValueBackend());
        await store.load();
        await store.setServerUrl('https://scout.example.com');

        final mock = MockClient((req) async {
          if (req.url.path == '/api/spots') {
            return http.Response(
              jsonEncode([
                {
                  'id': 's1',
                  'ownerId': 'u-1',
                  'name': 'Wentworth Falls',
                  'notes': '',
                  'lat': -33.7,
                  'lng': 150.3,
                  'tags': <String>[],
                  'visibility': 'public',
                  'coverThumbUrl': null,
                  'coverImageUrl': 'https://upload.wikimedia.org/wikipedia/commons/thumb/x/Falls.jpg',
                },
              ]),
              200,
            );
          }
          if (req.url.path == '/api/spots/s1/commons') {
            return http.Response(
              jsonEncode({
                'images': [
                  {
                    'title': 'File:Falls.jpg',
                    'pageUrl':
                        'https://commons.wikimedia.org/wiki/File:Falls.jpg',
                    'thumbUrl': 'https://upload.wikimedia.org/wikipedia/commons/thumb/x/Falls.jpg',
                    'lat': -33.7,
                    'lng': 150.3,
                  },
                ],
                'stats': null,
              }),
              200,
            );
          }
          return http.Response('not found', 404);
        });

        final api = PhotoScoutApiClient(auth: store, httpClient: mock);
        final spots = await api.spots();
        expect(spots.single.coverImageUrl, isNotNull);
        expect(spots.single.coverThumbUrl, isNull);

        final commons = await api.spotCommons('s1');
        expect(commons, hasLength(1));
        expect(commons.single.thumbUrl, isNotNull);
      },
    );

    test('verifies OTP, enriches locations, and updates event RSVPs', () async {
      final store = AuthStore(backend: MemoryKeyValueBackend());
      await store.load();
      await store.setServerUrl('https://scout.example.com');

      final mock = MockClient((req) async {
        if (req.url.path == '/api/auth/mobile/email/verify') {
          return http.Response(
            jsonEncode({
              'access_token': 'otp-acc',
              'refresh_token': 'otp-rt',
              'user': {
                'id': 'u-2',
                'username': 'rally',
                'role': 'contributor',
                'avatar': '',
              },
            }),
            200,
          );
        }
        if (req.url.path == '/api/spots/s1/enrich') {
          return http.Response(
            jsonEncode({
              'applied': true,
              'enrichment': {
                'worthShooting': true,
                'photoScore': 86,
                'subject': 'motorsport',
                'bestLight': 'golden_hour',
                'tags': ['rally', 'hairpin'],
              },
            }),
            200,
          );
        }
        if (req.url.path == '/api/events/ev-1/rsvp') {
          return http.Response(
            jsonEncode({
              'rsvp': {'going': 4, 'interested': 2, 'mine': 'going'},
            }),
            200,
          );
        }
        return http.Response('not found', 404);
      });

      final api = PhotoScoutApiClient(auth: store, httpClient: mock);
      await api.verifyEmailCode('rally@test.local', '123456');
      expect(store.accessToken, 'otp-acc');

      final ai = await api.enrichLocation('spot', 's1', apply: true);
      expect(ai.photoScore, 86);
      expect(ai.subject, 'motorsport');

      final rsvp = await api.setEventRsvp('ev-1', 'going');
      expect(rsvp.going, 4);
      expect(rsvp.mine, 'going');
    });
  });

  group('Widget screens', () {
    testWidgets('ServerSetupScreen verifies version and invokes callback', (
      tester,
    ) async {
      final store = AuthStore(backend: MemoryKeyValueBackend());
      await store.load();
      var connected = false;

      final mock = MockClient((req) async {
        if (req.url.path == '/api/version') {
          return http.Response(jsonEncode({'version': '0.10.1'}), 200);
        }
        return http.Response('bad', 404);
      });
      final api = PhotoScoutApiClient(auth: store, httpClient: mock);

      await tester.pumpWidget(
        MaterialApp(
          home: ServerSetupScreen(
            api: api,
            onConnected: () => connected = true,
          ),
        ),
      );

      await tester.enterText(
        find.byType(TextField),
        'https://my.photoscout.test',
      );
      await tester.tap(find.text('Verify & Continue'));
      await tester.pumpAndSettle();

      expect(connected, isTrue);
      expect(store.serverUrl, 'https://my.photoscout.test');
    });

    testWidgets(
      'AuthScreen shows OTP/API key options and public browse button',
      (tester) async {
        final store = AuthStore(backend: MemoryKeyValueBackend());
        await store.load();
        await store.setServerUrl('https://my.photoscout.test');

        final mock = MockClient((req) async {
          if (req.url.path == '/api/auth/status') {
            return http.Response(
              jsonEncode({
                'authed': false,
                'localAuth': true,
                'emailAuth': true,
                'publicReads': true,
              }),
              200,
            );
          }
          return http.Response('[]', 200);
        });
        final api = PhotoScoutApiClient(auth: store, httpClient: mock);

        await tester.pumpWidget(
          MaterialApp(
            home: AuthScreen(
              api: api,
              onChangeServer: () {},
              onSignedIn: () {},
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Email OTP'), findsOneWidget);
        expect(find.text('API Key'), findsOneWidget);
        expect(
          find.text('Browse public spots & events without signing in'),
          findsOneWidget,
        );
      },
    );

    testWidgets('EventsScreen renders motorsport discipline & vehicle badges', (
      tester,
    ) async {
      final store = AuthStore(backend: MemoryKeyValueBackend());
      await store.load();
      await store.setServerUrl('https://my.photoscout.test');

      final mock = MockClient((req) async {
        if (req.url.path == '/api/events') {
          return http.Response(
            jsonEncode([
              {
                'group': 'rally-1',
                'title': 'Bathurst Gravel Rallysprint',
                'description': 'Classic tarmac and gravel stages',
                'startTime': '2030-05-10T08:00:00Z',
                'venueName': 'Mount Panorama',
                'address': '',
                'locality': 'Bathurst',
                'imageUrl': '',
                'category': 'Motorsport',
                'vehicles': ['JDM & Imports'],
                'disciplines': ['Rally'],
                'priceText': 'Free',
                'isOnline': false,
                'dateOnly': false,
                'photoScore': 88,
                'url': 'https://example.test/rally',
                'starred': false,
                'hidden': false,
                'rsvp': {'going': 3, 'interested': 5, 'mine': null},
              },
            ]),
            200,
          );
        }
        return http.Response('[]', 200);
      });
      final api = PhotoScoutApiClient(auth: store, httpClient: mock);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: EventsScreen(api: api)),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Bathurst Gravel Rallysprint'), findsOneWidget);
      expect(find.text('Rally'), findsOneWidget);
      expect(find.text('JDM & Imports'), findsOneWidget);
      expect(find.text('Going (3)'), findsOneWidget);
    });

    testWidgets('EventsScreen fits a 360px phone and shows a date block', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final api = await eventsApi([eventJson()]);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: EventsScreen(api: api)),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('event-card-date')), findsOneWidget);
      expect(find.text('10'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('Tapping an event card opens the detail screen', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final api = await eventsApi([eventJson()]);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: EventsScreen(api: api)),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Bathurst Gravel Rallysprint'));
      await tester.pumpAndSettle();

      expect(find.byType(EventDetailScreen), findsOneWidget);
      expect(find.text('Bathurst Gravel Rallysprint'), findsOneWidget);
      expect(find.textContaining('Mount Panorama'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('EventDetailScreen handles a long title without overflow', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      const longTitle =
          'Bathurst Gravel Rallysprint and Historic Demonstration Paddock '
          'Weekend at Mount Panorama';
      final api = await eventsApi([]);
      final event = EventItem.fromJson(
        eventJson(title: longTitle, dateOnly: true),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: EventDetailScreen(api: api, event: event),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text(longTitle), findsOneWidget);
      expect(find.textContaining('All day'), findsWidgets);
      expect(find.text('Mount Panorama · Bathurst'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}

Future<PhotoScoutApiClient> eventsApi(List<Map<String, dynamic>> events) async {
  final store = AuthStore(backend: MemoryKeyValueBackend());
  await store.load();
  await store.setServerUrl('https://my.photoscout.test');
  final mock = MockClient((req) async {
    if (req.url.path == '/api/events') {
      return http.Response(jsonEncode(events), 200);
    }
    return http.Response('[]', 200);
  });
  return PhotoScoutApiClient(auth: store, httpClient: mock);
}

Map<String, dynamic> eventJson({
  String title = 'Bathurst Gravel Rallysprint',
  bool dateOnly = false,
}) => {
  'group': 'rally-1',
  'title': title,
  'description': 'Classic tarmac and gravel stages',
  'startTime': '2030-05-10T08:00:00Z',
  'venueName': 'Mount Panorama',
  'address': 'Mountain Straight',
  'locality': 'Bathurst',
  'imageUrl': '',
  'category': 'Motorsport',
  'vehicles': ['JDM & Imports'],
  'disciplines': ['Rally'],
  'priceText': 'Free',
  'isOnline': false,
  'dateOnly': dateOnly,
  'photoScore': 88,
  'url': 'https://example.test/rally',
  'starred': false,
  'hidden': false,
  'rsvp': {'going': 3, 'interested': 5, 'mine': null},
};
