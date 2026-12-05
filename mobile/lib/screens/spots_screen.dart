import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../models/models.dart';
import 'spot_detail_screen.dart';

enum _BrowseKind { spots, places, candidates }

class SpotsScreen extends StatefulWidget {
  final PhotoScoutApiClient api;

  const SpotsScreen({super.key, required this.api});

  @override
  State<SpotsScreen> createState() => _SpotsScreenState();
}

class _SpotsScreenState extends State<SpotsScreen> {
  _BrowseKind _kind = _BrowseKind.spots;
  List<Spot> _spots = const [];
  List<Place> _places = const [];
  List<Candidate> _candidates = const [];
  String _search = '';
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final spots = await widget.api.spots();
      final places = await widget.api.places();
      List<Candidate> candidates = const [];
      if (widget.api.auth.hasCredentials) {
        candidates = await widget.api.candidates().catchError((_) => <Candidate>[]);
      }
      if (!mounted) return;
      setState(() {
        _spots = spots;
        _places = places;
        _candidates = candidates;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _promoteCandidate(Candidate c) async {
    try {
      final created = await widget.api.promoteCandidate(c.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Promoted "${created.name}" to a private Spot')),
      );
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not promote candidate: $e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final q = _search.trim().toLowerCase();
    final filteredSpots = _spots
        .where((s) =>
            q.isEmpty ||
            s.name.toLowerCase().contains(q) ||
            s.tags.any((t) => t.toLowerCase().contains(q)))
        .toList();
    final filteredPlaces = _places
        .where((p) => q.isEmpty || p.name.toLowerCase().contains(q))
        .toList();
    final filteredCandidates = _candidates
        .where((c) => q.isEmpty || c.name.toLowerCase().contains(q))
        .toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
          child: TextField(
            decoration: const InputDecoration(
              hintText: 'Filter spots, places, tags…',
              prefixIcon: Icon(Icons.search),
              border: OutlineInputBorder(),
              isDense: true,
            ),
            onChanged: (v) => setState(() => _search = v),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: SegmentedButton<_BrowseKind>(
            segments: [
              ButtonSegment(
                value: _BrowseKind.spots,
                label: Text('Spots (${filteredSpots.length})'),
              ),
              ButtonSegment(
                value: _BrowseKind.places,
                label: Text('Places (${filteredPlaces.length})'),
              ),
              ButtonSegment(
                value: _BrowseKind.candidates,
                label: Text('OSM (${filteredCandidates.length})'),
              ),
            ],
            selected: {_kind},
            onSelectionChanged: (s) => setState(() => _kind = s.first),
          ),
        ),
        const SizedBox(height: 6),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _load,
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? ListView(
                        padding: const EdgeInsets.all(24),
                        children: [Text(_error!)],
                      )
                    : _buildList(
                        filteredSpots, filteredPlaces, filteredCandidates),
          ),
        ),
      ],
    );
  }

  Widget _buildList(
    List<Spot> spots,
    List<Place> places,
    List<Candidate> candidates,
  ) {
    if (_kind == _BrowseKind.spots) {
      if (spots.isEmpty) {
        return const Center(child: Text('No matching spots.'));
      }
      return ListView.builder(
        itemCount: spots.length,
        itemBuilder: (_, i) {
          final s = spots[i];
          final ai = s.aiEnrichment;
          final cover = s.coverThumbUrl ?? s.coverImageUrl;
          return Card(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
            child: ListTile(
              leading: ClipRRect(
                borderRadius: BorderRadius.circular(8),
                child: cover != null && cover.isNotEmpty
                    ? Image.network(
                        widget.api.resolveMediaUrl(cover),
                        width: 76,
                        height: 76,
                        fit: BoxFit.cover,
                        errorBuilder: (_, _, _) => const _SpotThumbPlaceholder(),
                      )
                    : const _SpotThumbPlaceholder(),
              ),
              title: Text(s.name),
              subtitle: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (s.notes.isNotEmpty)
                    Text(s.notes, maxLines: 2, overflow: TextOverflow.ellipsis),
                  if (ai != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        [
                          if (ai.photoScore != null) '📷 ${ai.photoScore}/100',
                          if (ai.subject != null) ai.subject!,
                          if (ai.bestLight != null) ai.bestLight!,
                        ].join(' · '),
                        style: Theme.of(context).textTheme.labelMedium,
                      ),
                    ),
                ],
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => SpotDetailScreen(api: widget.api, spot: s),
                ),
              ),
            ),
          );
        },
      );
    }

    if (_kind == _BrowseKind.places) {
      if (places.isEmpty) {
        return const Center(child: Text('No matching places.'));
      }
      return ListView.builder(
        itemCount: places.length,
        itemBuilder: (_, i) {
          final p = places[i];
          return Card(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
            child: ListTile(
              title: Text(p.name),
              subtitle: Text(
                p.access.isNotEmpty ? p.access : p.notes,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              trailing: TextButton(
                onPressed: () async {
                  try {
                    final ai = await widget.api.enrichLocation('place', p.id);
                    if (!mounted) return;
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          'AI Verdict: ${ai.photoScore ?? "-"}/100 · ${ai.subject ?? "scenic"}',
                        ),
                      ),
                    );
                  } catch (e) {
                    if (!mounted) return;
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('AI enrich failed: $e')),
                    );
                  }
                },
                child: const Text('AI Enrich'),
              ),
            ),
          );
        },
      );
    }

    if (candidates.isEmpty) {
      return Center(
        child: Text(widget.api.auth.hasCredentials
            ? 'No OSM candidates found.'
            : 'Sign in to view and promote OSM candidates.'),
      );
    }
    return ListView.builder(
      itemCount: candidates.length,
      itemBuilder: (_, i) {
        final c = candidates[i];
        return Card(
          margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
          child: ListTile(
            title: Text(c.name),
            subtitle: Text(
              c.aiEnrichment != null
                  ? '📷 ${c.aiEnrichment!.photoScore ?? "-"}/100 · ${c.aiEnrichment!.subject ?? c.source}'
                  : '${c.lat.toStringAsFixed(4)}, ${c.lng.toStringAsFixed(4)}',
            ),
            trailing: FilledButton.tonal(
              onPressed: () => _promoteCandidate(c),
              child: const Text('Promote'),
            ),
          ),
        );
      },
    );
  }
}

class _SpotThumbPlaceholder extends StatelessWidget {
  const _SpotThumbPlaceholder();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 76,
      height: 76,
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: const Icon(Icons.photo_camera_outlined, size: 28),
    );
  }
}
