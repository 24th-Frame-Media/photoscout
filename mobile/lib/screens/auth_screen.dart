import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../models/models.dart';

enum _AuthMode { password, register, emailOtp, apiKey }

class AuthScreen extends StatefulWidget {
  final PhotoScoutApiClient api;
  final VoidCallback onChangeServer;
  final VoidCallback onSignedIn;

  const AuthScreen({
    super.key,
    required this.api,
    required this.onChangeServer,
    required this.onSignedIn,
  });

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  _AuthMode _mode = _AuthMode.password;
  final _identifier = TextEditingController();
  final _password = TextEditingController();
  final _email = TextEditingController();
  final _otpCode = TextEditingController();
  final _apiKey = TextEditingController();

  AuthStatus? _status;
  bool _loading = false;
  bool _codeSent = false;
  String? _error;
  String? _info;

  @override
  void initState() {
    super.initState();
    _loadStatus();
  }

  @override
  void dispose() {
    _identifier.dispose();
    _password.dispose();
    _email.dispose();
    _otpCode.dispose();
    _apiKey.dispose();
    super.dispose();
  }

  Future<void> _loadStatus() async {
    try {
      final s = await widget.api.authStatus();
      if (mounted) setState(() => _status = s);
    } catch (_) {}
  }

  Future<void> _submitPassword() async {
    setState(() {
      _loading = true;
      _error = null;
      _info = null;
    });
    try {
      if (_mode == _AuthMode.register) {
        await widget.api.registerAccount(
          _identifier.text,
          _password.text,
          email: _email.text,
        );
      } else {
        await widget.api.loginWithPassword(_identifier.text, _password.text);
      }
      if (mounted) widget.onSignedIn();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _sendOtp() async {
    setState(() {
      _loading = true;
      _error = null;
      _info = null;
    });
    try {
      await widget.api.requestEmailCode(_email.text);
      if (mounted) {
        setState(() {
          _codeSent = true;
          _info = 'Check your email (or server console in dev) for the 6-digit code.';
        });
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _verifyOtp() async {
    setState(() {
      _loading = true;
      _error = null;
      _info = null;
    });
    try {
      await widget.api.verifyEmailCode(_email.text, _otpCode.text);
      if (mounted) widget.onSignedIn();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _submitApiKey() async {
    setState(() {
      _loading = true;
      _error = null;
      _info = null;
    });
    try {
      await widget.api.signInWithApiKey(_apiKey.text);
      if (mounted) widget.onSignedIn();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Sign In'),
        actions: [
          TextButton.icon(
            onPressed: widget.onChangeServer,
            icon: const Icon(Icons.dns_outlined, size: 18),
            label: const Text('Server'),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    widget.api.auth.serverUrl ?? '',
                    style: theme.textTheme.labelMedium?.copyWith(
                        color: theme.colorScheme.primary),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 16),
                  SegmentedButton<_AuthMode>(
                    segments: const [
                      ButtonSegment(
                          value: _AuthMode.password, label: Text('Login')),
                      ButtonSegment(
                          value: _AuthMode.register, label: Text('Join')),
                      ButtonSegment(
                          value: _AuthMode.emailOtp, label: Text('Email OTP')),
                      ButtonSegment(
                          value: _AuthMode.apiKey, label: Text('API Key')),
                    ],
                    selected: {_mode},
                    onSelectionChanged: (s) => setState(() {
                      _mode = s.first;
                      _error = null;
                      _info = null;
                    }),
                  ),
                  const SizedBox(height: 20),
                  if (_mode == _AuthMode.password ||
                      _mode == _AuthMode.register) ...[
                    TextField(
                      controller: _identifier,
                      autocorrect: false,
                      decoration: InputDecoration(
                        labelText: _mode == _AuthMode.register
                            ? 'Handle'
                            : 'Username or email',
                        border: const OutlineInputBorder(),
                      ),
                    ),
                    if (_mode == _AuthMode.register) ...[
                      const SizedBox(height: 12),
                      TextField(
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        autocorrect: false,
                        decoration: const InputDecoration(
                          labelText: 'Email (optional)',
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    TextField(
                      controller: _password,
                      obscureText: true,
                      decoration: const InputDecoration(
                        labelText: 'Password',
                        border: OutlineInputBorder(),
                      ),
                      onSubmitted: (_) => _loading ? null : _submitPassword(),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: _loading ? null : _submitPassword,
                      child: Text(_mode == _AuthMode.register
                          ? 'Create Account & Sign In'
                          : 'Sign In'),
                    ),
                  ],
                  if (_mode == _AuthMode.emailOtp) ...[
                    TextField(
                      controller: _email,
                      keyboardType: TextInputType.emailAddress,
                      autocorrect: false,
                      decoration: const InputDecoration(
                        labelText: 'Email address',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    if (_codeSent) ...[
                      const SizedBox(height: 12),
                      TextField(
                        controller: _otpCode,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: '6-digit verification code',
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ],
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton(
                            onPressed: _loading ? null : _sendOtp,
                            child: Text(_codeSent ? 'Resend Code' : 'Send Code'),
                          ),
                        ),
                        if (_codeSent) ...[
                          const SizedBox(width: 12),
                          Expanded(
                            child: FilledButton(
                              onPressed: _loading ? null : _verifyOtp,
                              child: const Text('Verify'),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ],
                  if (_mode == _AuthMode.apiKey) ...[
                    TextField(
                      controller: _apiKey,
                      autocorrect: false,
                      decoration: const InputDecoration(
                        labelText: 'PhotoScout API Key (ps_live_...)',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: _loading ? null : _submitApiKey,
                      child: const Text('Connect with API Key'),
                    ),
                  ],
                  if (_info != null) ...[
                    const SizedBox(height: 12),
                    Text(_info!,
                        style: TextStyle(color: theme.colorScheme.primary)),
                  ],
                  if (_error != null) ...[
                    const SizedBox(height: 12),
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
                  if (_status?.publicReads == true) ...[
                    const SizedBox(height: 24),
                    const Divider(),
                    const SizedBox(height: 12),
                    TextButton(
                      onPressed: () async {
                        await widget.api.auth.setPublicBrowsing(true);
                        if (mounted) widget.onSignedIn();
                      },
                      child: const Text('Browse public spots & events without signing in'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
