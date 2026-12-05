import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../models/models.dart';

class SpotDetailScreen extends StatefulWidget {
  final PhotoScoutApiClient api;
  final Spot spot;

  const SpotDetailScreen({
    super.key,
    required this.api,
    required this.spot,
  });

  @override
  State<SpotDetailScreen> createState() => _SpotDetailScreenState();
}

class _SpotDetailScreenState extends State<SpotDetailScreen> {
  late Spot _spot;
  List<SpotPhoto> _photos = const [];
  List<CommonsImage> _commons = const [];
  SpotLightSummary? _light;
  SpotShootPlan? _plan;
  LocationEnrichment? _preview;
  bool _loading = true;
  bool _enriching = false;
  String? _error;

  bool get _canApply {
    final u = widget.api.auth.user;
    if (u == null) return false;
    return u.id == _spot.ownerId || u.role == 'admin';
  }

  @override
  void initState() {
    super.initState();
    _spot = widget.spot;
    _preview = _spot.aiEnrichment;
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait([
        widget.api.spotPhotos(_spot.id),
        widget.api.spotLight(_spot.id),
        widget.api.spotShootPlan(_spot.id),
        // Commons references are optional: never fail the detail load for them.
        widget.api.spotCommons(_spot.id).catchError((_) => <CommonsImage>[]),
      ]);
      if (!mounted) return;
      setState(() {
        _photos = results[0] as List<SpotPhoto>;
        _light = results[1] as SpotLightSummary;
        _plan = results[2] as SpotShootPlan;
        _commons = results[3] as List<CommonsImage>;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _runEnrich({required bool apply}) async {
    setState(() {
      _enriching = true;
      _error = null;
    });
    try {
      final res =
          await widget.api.enrichLocation('spot', _spot.id, apply: apply);
      final refreshed = apply ? await widget.api.spot(_spot.id) : _spot;
      if (!mounted) return;
      setState(() {
        _spot = refreshed;
        _preview = res;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _enriching = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final remoteCover = _spot.coverThumbUrl ?? _spot.coverImageUrl;
    final commonsWithThumbs =
        _commons.where((c) => c.thumbUrl != null).toList();
    return Scaffold(
      appBar: AppBar(title: Text(_spot.name)),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (remoteCover != null && remoteCover.isNotEmpty) ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: Image.network(
                  widget.api.resolveMediaUrl(remoteCover),
                  height: 180,
                  width: double.infinity,
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => const SizedBox.shrink(),
                ),
              ),
              const SizedBox(height: 12),
            ],
            Text(
              '${_spot.lat.toStringAsFixed(5)}, ${_spot.lng.toStringAsFixed(5)}'
              '${_spot.facingDeg != null ? ' · Facing ${_spot.facingDeg!.round()}°' : ''}',
              style: theme.textTheme.bodySmall,
            ),
            if (_spot.notes.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(_spot.notes),
            ],
            if (_spot.tags.isNotEmpty || _spot.goodPhases.isNotEmpty) ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  ..._spot.goodPhases.map((p) => Chip(label: Text(p))),
                  ..._spot.tags.map((t) => Chip(label: Text('#$t'))),
                ],
              ),
            ],
            const SizedBox(height: 16),
            _buildAiSection(theme),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
            ],
            if (_loading)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: CircularProgressIndicator()),
              ),
            if (_photos.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text('Photos (${_photos.length})',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 8),
              SizedBox(
                height: 120,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: _photos.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) {
                    final p = _photos[i];
                    return ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.network(
                        widget.api.resolveMediaUrl(p.thumbUrl),
                        width: 160,
                        height: 120,
                        fit: BoxFit.cover,
                        errorBuilder: (_, _, _) => Container(
                          width: 160,
                          color: theme.colorScheme.surfaceContainerHighest,
                          child: const Icon(Icons.broken_image_outlined),
                        ),
                      ),
                    );
                  },
                ),
              ),
            ],
            if (commonsWithThumbs.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text('Reference photos from Commons',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 8),
              SizedBox(
                height: 120,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: commonsWithThumbs.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) {
                    final c = commonsWithThumbs[i];
                    return ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.network(
                        widget.api.resolveMediaUrl(c.thumbUrl!),
                        width: 160,
                        height: 120,
                        fit: BoxFit.cover,
                        semanticLabel: c.title,
                        errorBuilder: (_, _, _) => Container(
                          width: 160,
                          color: theme.colorScheme.surfaceContainerHighest,
                          child: const Icon(Icons.broken_image_outlined),
                        ),
                      ),
                    );
                  },
                ),
              ),
            ],
            if (_light != null) ...[
              const SizedBox(height: 16),
              Text('Live Lighting (${_light!.summary.date})',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 8),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          Chip(
                            label: Text(_light!.goodNow
                                ? '✓ Good light right now'
                                : _light!.summary.phaseLabel),
                          ),
                          Chip(
                            label: Text(
                              'Sun ${_light!.summary.sun.azimuthDeg.round()}° / ${_light!.summary.sun.altitudeDeg.toStringAsFixed(1)}°',
                            ),
                          ),
                          if (_light!.summary.moonPhaseName.isNotEmpty)
                            Chip(label: Text(_light!.summary.moonPhaseName)),
                        ],
                      ),
                      if (_light!.alignments.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        Text('Upcoming Alignments',
                            style: theme.textTheme.labelLarge),
                        ..._light!.alignments.map(
                          (a) => Text(
                            '• ${a.body.toUpperCase()} ${a.start.substring(0, 16)} (${a.azimuthDeg.round()}°)',
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ],
            if (_plan != null) ...[
              const SizedBox(height: 16),
              Text('Ranked Shoot Windows (${_plan!.days} days)',
                  style: theme.textTheme.titleMedium),
              const SizedBox(height: 8),
              if (_plan!.windows.isEmpty)
                const Text('No matching shoot windows found.')
              else
                ..._plan!.windows.map(
                  (w) => Card(
                    child: ListTile(
                      leading: CircleAvatar(
                        child: Text('${w.score}'),
                      ),
                      title: Text('${w.phaseLabel} · ${w.start.substring(0, 16)}'),
                      subtitle: Text(w.reasons.join(' · ')),
                    ),
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildAiSection(ThemeData theme) {
    final ai = _preview;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.auto_awesome, size: 18),
                const SizedBox(width: 6),
                Text('AI Scouting Verdict', style: theme.textTheme.titleSmall),
                const Spacer(),
                TextButton(
                  onPressed:
                      _enriching ? null : () => _runEnrich(apply: false),
                  child: Text(_enriching
                      ? 'Enriching…'
                      : ai == null
                          ? 'Enrich with AI'
                          : 'Re-score'),
                ),
              ],
            ),
            if (ai != null) ...[
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (ai.photoScore != null)
                    Chip(label: Text('Appeal ${ai.photoScore}/100')),
                  if (ai.subject != null) Chip(label: Text(ai.subject!)),
                  if (ai.bestLight != null) Chip(label: Text(ai.bestLight!)),
                ],
              ),
              if (ai.notes != null && ai.notes!.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(ai.notes!),
              ],
              if (_canApply) ...[
                const SizedBox(height: 8),
                FilledButton.tonal(
                  onPressed:
                      _enriching ? null : () => _runEnrich(apply: true),
                  child: const Text('Apply AI Notes, Tags & Good Times'),
                ),
              ],
            ] else
              Text(
                'Run decision scoring + generative notes for this spot.',
                style: theme.textTheme.bodySmall,
              ),
          ],
        ),
      ),
    );
  }
}
