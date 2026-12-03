import 'package:flutter/material.dart';
import 'core/api_client.dart';
import 'core/auth_store.dart';
import 'screens/auth_screen.dart';
import 'screens/events_screen.dart';
import 'screens/map_screen.dart';
import 'screens/plan_shoot_screen.dart';
import 'screens/server_setup_screen.dart';
import 'screens/spots_screen.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final auth = AuthStore();
  await auth.load();
  runApp(PhotoScoutApp(authStore: auth));
}

class PhotoScoutApp extends StatefulWidget {
  final AuthStore authStore;
  final PhotoScoutApiClient? apiClient;

  const PhotoScoutApp({
    super.key,
    required this.authStore,
    this.apiClient,
  });

  @override
  State<PhotoScoutApp> createState() => _PhotoScoutAppState();
}

class _PhotoScoutAppState extends State<PhotoScoutApp> {
  late final PhotoScoutApiClient _api;

  @override
  void initState() {
    super.initState();
    _api = widget.apiClient ?? PhotoScoutApiClient(auth: widget.authStore);
    widget.authStore.addListener(_onAuthChanged);
  }

  @override
  void dispose() {
    widget.authStore.removeListener(_onAuthChanged);
    super.dispose();
  }

  void _onAuthChanged() => setState(() {});

  @override
  Widget build(BuildContext context) {
    final theme = ThemeData(
      useMaterial3: true,
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xFFD97706),
        brightness: Brightness.dark,
      ),
    );

    return MaterialApp(
      title: 'PhotoScout',
      theme: theme,
      home: _buildHome(),
    );
  }

  Widget _buildHome() {
    if (!widget.authStore.loaded) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (!widget.authStore.hasServer) {
      return ServerSetupScreen(
        api: _api,
        onConnected: () => setState(() {}),
      );
    }
    if (!widget.authStore.isReadyForApp) {
      return AuthScreen(
        api: _api,
        onChangeServer: () => widget.authStore.resetAll(),
        onSignedIn: () => setState(() {}),
      );
    }
    return _HomeShell(api: _api);
  }
}

class _HomeShell extends StatefulWidget {
  final PhotoScoutApiClient api;

  const _HomeShell({required this.api});

  @override
  State<_HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<_HomeShell> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final user = widget.api.auth.user;
    final pages = [
      MapScreen(api: widget.api),
      SpotsScreen(api: widget.api),
      EventsScreen(api: widget.api),
      PlanShootScreen(api: widget.api),
    ];

    return Scaffold(
      appBar: AppBar(
        title: const Text('PhotoScout'),
        actions: [
          PopupMenuButton<String>(
            icon: const Icon(Icons.account_circle_outlined),
            onSelected: (value) async {
              if (value == 'logout') {
                await widget.api.logout();
              } else if (value == 'server') {
                await widget.api.auth.resetAll();
              }
            },
            itemBuilder: (_) => [
              PopupMenuItem<String>(
                enabled: false,
                child: Text(
                  user != null
                      ? 'Signed in as ${user.username}'
                      : 'Public browsing mode',
                ),
              ),
              const PopupMenuDivider(),
              const PopupMenuItem<String>(
                value: 'logout',
                child: Text('Sign out'),
              ),
              const PopupMenuItem<String>(
                value: 'server',
                child: Text('Switch Server'),
              ),
            ],
          ),
        ],
      ),
      body: IndexedStack(index: _tab, children: pages),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.map_outlined),
            label: 'Map',
          ),
          NavigationDestination(
            icon: Icon(Icons.photo_camera_outlined),
            label: 'Spots',
          ),
          NavigationDestination(
            icon: Icon(Icons.event_outlined),
            label: 'Events',
          ),
          NavigationDestination(
            icon: Icon(Icons.wb_sunny_outlined),
            label: 'Plan Shoot',
          ),
        ],
      ),
    );
  }
}
