import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';

import '../core/api_client.dart';
import '../core/event_format.dart';
import '../models/models.dart';
import 'event_detail_screen.dart';
import 'spot_detail_screen.dart';

class MapScreen extends StatefulWidget {
  final PhotoScoutApiClient api;
  final Widget Function()? tileLayerOverride;

  const MapScreen({super.key, required this.api, this.tileLayerOverride});

  @override
  State<MapScreen> createState() => _MapScreenState();
}

class _MapScreenState extends State<MapScreen> {
  final _mapController = MapController();

  List<Spot> _spots = const [];
  List<Place> _places = const [];
  List<Candidate> _candidates = const [];
  List<EventItem> _events = const [];
  List<FireAlert> _fires = const [];

  bool _showSpots = true;
  bool _showPlaces = true;
  bool _showCandidates = true;
  bool _showEvents = true;
  bool _showFires = false;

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
      final events = await widget.api.events();
      final candidates = widget.api.auth.hasCredentials
          ? await widget.api.candidates().catchError((_) => <Candidate>[])
          : <Candidate>[];
      final fires = await widget.api.fires();
      if (!mounted) return;
      setState(() {
        _spots = spots;
        _places = places;
        _events = events;
        _candidates = candidates;
        _fires = fires;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  LatLng _initialCenter() {
    if (_spots.isNotEmpty) return LatLng(_spots.first.lat, _spots.first.lng);
    if (_places.isNotEmpty) return LatLng(_places.first.lat, _places.first.lng);
    return const LatLng(
      -33.417,
      149.581,
    ); // Bathurst / Central Tablelands default
  }

  void _showSpotSheet(Spot spot) {
    showModalBottomSheet(
      context: context,
      builder: (_) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(spot.name, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 4),
            Text(
              '${spot.lat.toStringAsFixed(5)}, ${spot.lng.toStringAsFixed(5)}',
            ),
            if (spot.notes.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(spot.notes, maxLines: 3, overflow: TextOverflow.ellipsis),
            ],
            if (spot.aiEnrichment != null) ...[
              const SizedBox(height: 8),
              Text(
                'AI Score: ${spot.aiEnrichment!.photoScore ?? "-"}/100 · '
                '${spot.aiEnrichment!.subject ?? "scenic"}',
                style: TextStyle(color: Theme.of(context).colorScheme.primary),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                FilledButton(
                  onPressed: () {
                    Navigator.pop(context);
                    Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) =>
                            SpotDetailScreen(api: widget.api, spot: spot),
                      ),
                    );
                  },
                  child: const Text('Light, Windows & Photos'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  void _showCandidateSheet(Candidate candidate) {
    showModalBottomSheet(
      context: context,
      builder: (_) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(candidate.name, style: Theme.of(context).textTheme.titleLarge),
            Text(
              'OSM Candidate · ${candidate.lat.toStringAsFixed(5)}, ${candidate.lng.toStringAsFixed(5)}',
            ),
            if (candidate.aiEnrichment != null) ...[
              const SizedBox(height: 8),
              Text(
                'AI Appeal: ${candidate.aiEnrichment!.photoScore ?? "-"}/100 · '
                '${candidate.aiEnrichment!.bestLight ?? ""}',
              ),
            ],
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              children: [
                OutlinedButton.icon(
                  onPressed: () async {
                    Navigator.pop(context);
                    try {
                      final ai = await widget.api.enrichLocation(
                        'candidate',
                        candidate.id,
                      );
                      if (!mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            'AI Score: ${ai.photoScore ?? "-"}/100 (${ai.subject ?? "location"})',
                          ),
                        ),
                      );
                      await _load();
                    } catch (e) {
                      if (!mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text('AI enrich failed: $e')),
                      );
                    }
                  },
                  icon: const Icon(Icons.auto_awesome),
                  label: const Text('Enrich with AI'),
                ),
                FilledButton(
                  onPressed: () async {
                    Navigator.pop(context);
                    try {
                      final created = await widget.api.promoteCandidate(
                        candidate.id,
                      );
                      if (!mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text('Promoted "${created.name}"')),
                      );
                      await _load();
                    } catch (e) {
                      if (!mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text('Promote failed: $e')),
                      );
                    }
                  },
                  child: const Text('Promote to Spot'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  void _showEventSheet(EventItem event) {
    final place = eventPlaceLine(event);
    showModalBottomSheet(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) {
        final theme = Theme.of(sheetContext);
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(event.title, style: theme.textTheme.titleLarge),
              const SizedBox(height: 6),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.schedule,
                    size: 18,
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      eventDateLong(event),
                      style: theme.textTheme.bodyMedium,
                    ),
                  ),
                ],
              ),
              if (place.isNotEmpty) ...[
                const SizedBox(height: 4),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.place_outlined,
                      size: 18,
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(place, style: theme.textTheme.bodyMedium),
                    ),
                  ],
                ),
              ],
              if (event.category.isNotEmpty) ...[
                const SizedBox(height: 10),
                Chip(
                  label: Text(event.category),
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
              ],
              const SizedBox(height: 14),
              Align(
                alignment: Alignment.centerRight,
                child: FilledButton.icon(
                  onPressed: () async {
                    Navigator.of(sheetContext).pop();
                    final changed = await Navigator.of(context).push<bool>(
                      MaterialPageRoute(
                        builder: (_) =>
                            EventDetailScreen(api: widget.api, event: event),
                      ),
                    );
                    if (changed == true && mounted) await _load();
                  },
                  icon: const Icon(Icons.open_in_new),
                  label: const Text('Full details'),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  List<Marker> _markers() {
    final out = <Marker>[];
    if (_showSpots) {
      for (final s in _spots) {
        out.add(
          Marker(
            point: LatLng(s.lat, s.lng),
            width: 34,
            height: 34,
            child: GestureDetector(
              onTap: () => _showSpotSheet(s),
              child: const CircleAvatar(
                backgroundColor: Colors.amber,
                child: Icon(Icons.camera_alt, size: 18, color: Colors.black),
              ),
            ),
          ),
        );
      }
    }
    if (_showPlaces) {
      for (final p in _places) {
        out.add(
          Marker(
            point: LatLng(p.lat, p.lng),
            width: 30,
            height: 30,
            child: Tooltip(
              message: p.name,
              child: const CircleAvatar(
                backgroundColor: Colors.teal,
                child: Icon(Icons.place, size: 16, color: Colors.white),
              ),
            ),
          ),
        );
      }
    }
    if (_showCandidates) {
      for (final c in _candidates) {
        out.add(
          Marker(
            point: LatLng(c.lat, c.lng),
            width: 28,
            height: 28,
            child: GestureDetector(
              onTap: () => _showCandidateSheet(c),
              child: const CircleAvatar(
                backgroundColor: Colors.indigo,
                child: Icon(Icons.explore, size: 15, color: Colors.white),
              ),
            ),
          ),
        );
      }
    }
    if (_showEvents) {
      for (final e in _events) {
        if (e.hidden || e.lat == null || e.lng == null) continue;
        out.add(
          Marker(
            point: LatLng(e.lat!, e.lng!),
            width: 30,
            height: 30,
            child: GestureDetector(
              onTap: () => _showEventSheet(e),
              child: Tooltip(
                message: e.title,
                child: CircleAvatar(
                  backgroundColor: e.category.toLowerCase().contains('motor')
                      ? Colors.deepOrange
                      : Colors.purple,
                  child: const Icon(Icons.event, size: 16, color: Colors.white),
                ),
              ),
            ),
          ),
        );
      }
    }
    if (_showFires) {
      for (final f in _fires) {
        out.add(
          Marker(
            point: LatLng(f.lat, f.lng),
            width: 28,
            height: 28,
            child: Tooltip(
              message: '${f.title} (${f.status})',
              child: const CircleAvatar(
                backgroundColor: Colors.red,
                child: Icon(
                  Icons.local_fire_department,
                  size: 15,
                  color: Colors.white,
                ),
              ),
            ),
          ),
        );
      }
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        FlutterMap(
          mapController: _mapController,
          options: MapOptions(initialCenter: _initialCenter(), initialZoom: 9),
          children: [
            widget.tileLayerOverride?.call() ??
                TileLayer(
                  // The app runs dark, so the basemap does too; a white map
                  // under a dark UI is the one thing that never looked right.
                  urlTemplate:
                      'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
                  subdomains: const ['a', 'b', 'c', 'd'],
                  maxZoom: 20,
                  userAgentPackageName: 'com.photoscout.app',
                ),
            MarkerLayer(markers: _markers()),
          ],
        ),
        Positioned(
          top: 10,
          left: 10,
          right: 10,
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                FilterChip(
                  label: Text('Spots (${_spots.length})'),
                  selected: _showSpots,
                  onSelected: (v) => setState(() => _showSpots = v),
                ),
                const SizedBox(width: 6),
                FilterChip(
                  label: Text('Places (${_places.length})'),
                  selected: _showPlaces,
                  onSelected: (v) => setState(() => _showPlaces = v),
                ),
                const SizedBox(width: 6),
                FilterChip(
                  label: Text('OSM (${_candidates.length})'),
                  selected: _showCandidates,
                  onSelected: (v) => setState(() => _showCandidates = v),
                ),
                const SizedBox(width: 6),
                FilterChip(
                  label: const Text('Events'),
                  selected: _showEvents,
                  onSelected: (v) => setState(() => _showEvents = v),
                ),
                const SizedBox(width: 6),
                FilterChip(
                  label: Text('Fires (${_fires.length})'),
                  selected: _showFires,
                  onSelected: (v) => setState(() => _showFires = v),
                ),
                const SizedBox(width: 6),
                ActionChip(
                  avatar: const Icon(Icons.refresh, size: 16),
                  label: const Text('Reload'),
                  onPressed: _load,
                ),
              ],
            ),
          ),
        ),
        if (_loading)
          const Positioned(
            bottom: 16,
            left: 16,
            child: Card(
              child: Padding(
                padding: EdgeInsets.all(8),
                child: CircularProgressIndicator(),
              ),
            ),
          ),
        Positioned(
          right: 8,
          bottom: 6,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.black54,
              borderRadius: BorderRadius.circular(4),
            ),
            child: const Padding(
              padding: EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              child: Text(
                '© OpenStreetMap · © CARTO',
                style: TextStyle(fontSize: 10, color: Colors.white70),
              ),
            ),
          ),
        ),
        if (_error != null)
          Positioned(
            bottom: 16,
            left: 16,
            right: 16,
            child: Card(
              color: Theme.of(context).colorScheme.errorContainer,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!),
              ),
            ),
          ),
      ],
    );
  }
}
