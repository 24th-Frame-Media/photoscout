import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../models/models.dart';

class PlanShootScreen extends StatefulWidget {
  final PhotoScoutApiClient api;

  const PlanShootScreen({super.key, required this.api});

  @override
  State<PlanShootScreen> createState() => _PlanShootScreenState();
}

class _PlanShootScreenState extends State<PlanShootScreen> {
  final _latController = TextEditingController(text: '-33.4488');
  final _lngController = TextEditingController(text: '149.5550');
  double _bearing = 90;
  String _phase = 'both';
  bool _loading = false;
  String? _error;

  LightSummary? _light;
  BearingPlanResponse? _bearingPlan;

  @override
  void dispose() {
    _latController.dispose();
    _lngController.dispose();
    super.dispose();
  }

  Future<void> _calculate() async {
    final lat = double.tryParse(_latController.text.trim());
    final lng = double.tryParse(_lngController.text.trim());
    if (lat == null || lng == null) {
      setState(() => _error = 'Enter valid decimal latitude and longitude');
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait([
        widget.api.lightSummary(lat, lng),
        widget.api.lightBearing(lat, lng, _bearing, phase: _phase),
      ]);
      if (!mounted) return;
      setState(() {
        _light = results[0] as LightSummary;
        _bearingPlan = results[1] as BearingPlanResponse;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text('Sun & Bearing Shoot Planner', style: theme.textTheme.titleLarge),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _latController,
                keyboardType: const TextInputType.numberWithOptions(
                    decimal: true, signed: true),
                decoration: const InputDecoration(
                  labelText: 'Latitude',
                  border: OutlineInputBorder(),
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: TextField(
                controller: _lngController,
                keyboardType: const TextInputType.numberWithOptions(
                    decimal: true, signed: true),
                decoration: const InputDecoration(
                  labelText: 'Longitude',
                  border: OutlineInputBorder(),
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 16),
        Text('Target Camera Bearing: ${_bearing.round()}°'),
        Slider(
          value: _bearing,
          min: 0,
          max: 359,
          divisions: 359,
          label: '${_bearing.round()}°',
          onChanged: (v) => setState(() => _bearing = v),
        ),
        SegmentedButton<String>(
          segments: const [
            ButtonSegment(value: 'both', label: Text('Both')),
            ButtonSegment(value: 'sunrise', label: Text('Sunrise')),
            ButtonSegment(value: 'sunset', label: Text('Sunset')),
          ],
          selected: {_phase},
          onSelectionChanged: (s) => setState(() => _phase = s.first),
        ),
        const SizedBox(height: 16),
        FilledButton.icon(
          onPressed: _loading ? null : _calculate,
          icon: const Icon(Icons.wb_sunny_outlined),
          label: Text(_loading ? 'Calculating…' : 'Calculate Light & Alignments'),
        ),
        if (_error != null) ...[
          const SizedBox(height: 12),
          Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
        ],
        if (_light != null) ...[
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Current Light (${_light!.date})',
                      style: theme.textTheme.titleMedium),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      Chip(label: Text(_light!.phaseLabel)),
                      Chip(
                        label: Text(
                          'Sun ${_light!.sun.azimuthDeg.round()}° / ${_light!.sun.altitudeDeg.toStringAsFixed(1)}°',
                        ),
                      ),
                      if (_light!.sunrise != null)
                        Chip(
                          label: Text(
                            'Sunrise ${_light!.sunrise!.time.substring(11, 16)} (${_light!.sunrise!.azimuthDeg.round()}°)',
                          ),
                        ),
                      if (_light!.sunset != null)
                        Chip(
                          label: Text(
                            'Sunset ${_light!.sunset!.time.substring(11, 16)} (${_light!.sunset!.azimuthDeg.round()}°)',
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ],
        if (_bearingPlan != null) ...[
          const SizedBox(height: 16),
          Text(
            'Best Dates for ${_bearingPlan!.bearingDeg.round()}° (${_bearingPlan!.phase})',
            style: theme.textTheme.titleMedium,
          ),
          const SizedBox(height: 8),
          if (_bearingPlan!.hits.isEmpty)
            const Text('No alignments within tolerance this year.')
          else
            ..._bearingPlan!.hits.map(
              (h) => Card(
                child: ListTile(
                  leading: CircleAvatar(
                    child: Text(h.phase == 'sunrise' ? '🌅' : '🌇'),
                  ),
                  title: Text('${h.date} · ${h.phase}'),
                  subtitle: Text(
                    'Azimuth ${h.azimuthDeg.toStringAsFixed(1)}° '
                    '(err ${h.absoluteErrorDeg.toStringAsFixed(1)}°) · '
                    'alt ${h.altitudeDeg.toStringAsFixed(1)}°',
                  ),
                ),
              ),
            ),
        ],
      ],
    );
  }
}
