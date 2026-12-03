import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../models/models.dart';

class EventsScreen extends StatefulWidget {
  final PhotoScoutApiClient api;

  const EventsScreen({super.key, required this.api});

  @override
  State<EventsScreen> createState() => _EventsScreenState();
}

class _EventsScreenState extends State<EventsScreen> {
  List<EventItem> _events = const [];
  String _search = '';
  String _category = 'All';
  bool _starredOnly = false;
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
      final list = await widget.api.events();
      if (!mounted) return;
      setState(() => _events = list);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _toggleStar(EventItem ev) async {
    if (!widget.api.auth.hasCredentials) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Sign in to star events')),
      );
      return;
    }
    final next = !ev.starred;
    setState(() {
      _events = _events
          .map((e) => e.group == ev.group ? e.copyWith(starred: next) : e)
          .toList();
    });
    try {
      await widget.api.setEventState(ev.group, starred: next);
    } catch (e) {
      await _load();
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('Star failed: $e')));
      }
    }
  }

  Future<void> _hideEvent(EventItem ev) async {
    if (!widget.api.auth.hasCredentials) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Sign in to hide events')),
      );
      return;
    }
    setState(() {
      _events = _events
          .map((e) => e.group == ev.group ? e.copyWith(hidden: true) : e)
          .toList();
    });
    try {
      await widget.api.setEventState(ev.group, hidden: true);
    } catch (_) {
      await _load();
    }
  }

  Future<void> _setRsvp(EventItem ev, String? nextStatus) async {
    if (!widget.api.auth.hasCredentials) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Sign in to RSVP')),
      );
      return;
    }
    try {
      final rsvp = nextStatus == null
          ? await widget.api.clearEventRsvp(ev.group)
          : await widget.api.setEventRsvp(ev.group, nextStatus);
      if (!mounted) return;
      setState(() {
        _events = _events
            .map((e) => e.group == ev.group ? e.copyWith(rsvp: rsvp) : e)
            .toList();
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('RSVP failed: $e')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final categories = <String>{
      'All',
      ..._events.map((e) => e.category).where((c) => c.isNotEmpty),
    }.toList();

    final q = _search.trim().toLowerCase();
    final visible = _events.where((e) {
      if (e.hidden) return false;
      if (_starredOnly && !e.starred) return false;
      if (_category != 'All' && e.category != _category) return false;
      if (q.isEmpty) return true;
      return e.title.toLowerCase().contains(q) ||
          e.venueName.toLowerCase().contains(q) ||
          e.locality.toLowerCase().contains(q) ||
          e.vehicles.any((v) => v.toLowerCase().contains(q)) ||
          e.disciplines.any((d) => d.toLowerCase().contains(q));
    }).toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
          child: TextField(
            decoration: const InputDecoration(
              hintText: 'Search events, rally, track day, venue…',
              prefixIcon: Icon(Icons.search),
              border: OutlineInputBorder(),
              isDense: true,
            ),
            onChanged: (v) => setState(() => _search = v),
          ),
        ),
        SizedBox(
          height: 44,
          child: ListView(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            scrollDirection: Axis.horizontal,
            children: [
              FilterChip(
                label: const Text('Starred'),
                selected: _starredOnly,
                onSelected: (v) => setState(() => _starredOnly = v),
              ),
              const SizedBox(width: 6),
              ...categories.map(
                (c) => Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    label: Text(c),
                    selected: _category == c,
                    onSelected: (_) => setState(() => _category = c),
                  ),
                ),
              ),
            ],
          ),
        ),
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
                    : visible.isEmpty
                        ? const Center(child: Text('No events match.'))
                        : ListView.builder(
                            itemCount: visible.length,
                            itemBuilder: (_, i) => _buildCard(visible[i]),
                          ),
          ),
        ),
      ],
    );
  }

  Widget _buildCard(EventItem ev) {
    final dateText = ev.startTime.length >= 16
        ? ev.startTime.substring(0, 16).replaceFirst('T', ' ')
        : ev.startTime;
    final place = [ev.venueName, ev.locality]
        .where((s) => s.isNotEmpty)
        .join(' · ');

    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Text(
                    ev.title,
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                ),
                IconButton(
                  icon: Icon(
                    ev.starred ? Icons.star : Icons.star_border,
                    color: ev.starred ? Colors.amber : null,
                  ),
                  tooltip: 'Star',
                  onPressed: () => _toggleStar(ev),
                ),
                IconButton(
                  icon: const Icon(Icons.visibility_off_outlined),
                  tooltip: 'Hide',
                  onPressed: () => _hideEvent(ev),
                ),
              ],
            ),
            Text(
              '$dateText${place.isNotEmpty ? ' · $place' : ''}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (ev.category.isNotEmpty) Chip(label: Text(ev.category)),
                ...ev.disciplines.map((d) => Chip(label: Text(d))),
                ...ev.vehicles.map((v) => Chip(label: Text(v))),
                if (ev.photoScore >= 40)
                  Chip(label: Text('📷 ${ev.photoScore.round()}')),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                ChoiceChip(
                  label: Text('Going (${ev.rsvp.going})'),
                  selected: ev.rsvp.mine == 'going',
                  onSelected: (on) => _setRsvp(ev, on ? 'going' : null),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  label: Text('Interested (${ev.rsvp.interested})'),
                  selected: ev.rsvp.mine == 'interested',
                  onSelected: (on) => _setRsvp(ev, on ? 'interested' : null),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
