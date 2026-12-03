import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/auth_store.dart';
import '../models/models.dart';

class ServerSetupScreen extends StatefulWidget {
  final PhotoScoutApiClient api;
  final VoidCallback onConnected;

  const ServerSetupScreen({
    super.key,
    required this.api,
    required this.onConnected,
  });

  @override
  State<ServerSetupScreen> createState() => _ServerSetupScreenState();
}

class _ServerSetupScreenState extends State<ServerSetupScreen> {
  late final TextEditingController _urlController;
  bool _checking = false;
  String? _error;
  ServerVersion? _probed;

  @override
  void initState() {
    super.initState();
    _urlController = TextEditingController(
      text: widget.api.auth.serverUrl ??
          (kDefaultServerUrl.isNotEmpty
              ? kDefaultServerUrl
              : 'http://10.0.2.2:3003'),
    );
  }

  @override
  void dispose() {
    _urlController.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    setState(() {
      _checking = true;
      _error = null;
      _probed = null;
    });
    try {
      final version = await widget.api.probeVersion(_urlController.text);
      await widget.api.auth.setServerUrl(_urlController.text);
      if (!mounted) return;
      setState(() => _probed = version);
      widget.onConnected();
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.message);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Could not reach server: $e');
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(
                    Icons.camera_alt_outlined,
                    size: 56,
                    color: theme.colorScheme.primary,
                  ),
                  const SizedBox(height: 16),
                  Text(
                    'Connect to PhotoScout',
                    style: theme.textTheme.headlineSmall
                        ?.copyWith(fontWeight: FontWeight.w700),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Enter the URL of your self-hosted PhotoScout server. '
                    'The app validates /api/version before saving.',
                    style: theme.textTheme.bodyMedium?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 24),
                  TextField(
                    controller: _urlController,
                    keyboardType: TextInputType.url,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'Server URL',
                      hintText: 'https://photoscout.example.com',
                      border: OutlineInputBorder(),
                      prefixIcon: Icon(Icons.dns_outlined),
                    ),
                    onSubmitted: (_) => _checking ? null : _connect(),
                  ),
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ActionChip(
                        label: const Text('Android Emulator :3003'),
                        onPressed: () =>
                            _urlController.text = 'http://10.0.2.2:3003',
                      ),
                      ActionChip(
                        label: const Text('Localhost :3003'),
                        onPressed: () =>
                            _urlController.text = 'http://localhost:3003',
                      ),
                    ],
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 16),
                    Card(
                      color: theme.colorScheme.errorContainer,
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text(
                          _error!,
                          style: TextStyle(
                              color: theme.colorScheme.onErrorContainer),
                        ),
                      ),
                    ),
                  ],
                  if (_probed != null) ...[
                    const SizedBox(height: 16),
                    Text(
                      'Connected to PhotoScout v${_probed!.version}',
                      style: TextStyle(color: theme.colorScheme.primary),
                      textAlign: TextAlign.center,
                    ),
                  ],
                  const SizedBox(height: 20),
                  FilledButton.icon(
                    onPressed: _checking ? null : _connect,
                    icon: _checking
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.check_circle_outline),
                    label: Text(_checking ? 'Checking…' : 'Verify & Continue'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
