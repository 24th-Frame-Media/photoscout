import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/event_format.dart';
import '../models/models.dart';
import 'event_detail_screen.dart';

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

  Future<void> _openEvent(EventItem ev) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => EventDetailScreen(api: widget.api, event: ev),
      ),
    );
    if (changed == true && mounted) await _load();
  }

  Future<void> _toggleStar(EventItem ev) async {
    if (!widget.api.auth.hasCredentials) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Sign in to star events')));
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
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Sign in to hide events')));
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
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('Sign in to RSVP')));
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
    final theme = Theme.of(context);
    final chips = <String>[
      if (ev.category.isNotEmpty) ev.category,
      ...ev.disciplines.take(1),
      ...ev.vehicles.take(1),
      if (ev.photoScore >= 40) '📷 ${ev.photoScore.round()}',
    ];
    final place = eventPlaceLine(ev);

    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _openEvent(ev),
        child: Padding(
          padding: const EdgeInsets.all(10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _lead(ev),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Text(
                            ev.title,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.titleMedium,
                          ),
                        ),
                        _compactAction(
                          icon: ev.starred ? Icons.star : Icons.star_border,
                          color: ev.starred ? Colors.amber : null,
                          tooltip: ev.starred ? 'Unstar' : 'Star',
                          onPressed: () => _toggleStar(ev),
                        ),
                        _compactAction(
                          icon: Icons.visibility_off_outlined,
                          tooltip: 'Hide',
                          onPressed: () => _hideEvent(ev),
                        ),
                      ],
                    ),
                    if (place.isNotEmpty)
                      Text(
                        place,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall,
                      ),
                    Text(
                      eventDateShort(ev),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    if (chips.isNotEmpty) ...[
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 4,
                        runSpacing: 4,
                        children: [for (final c in chips) _smallTag(c)],
                      ),
                    ],
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        _rsvpChip(
                          label: 'Going (${ev.rsvp.going})',
                          selected: ev.rsvp.mine == 'going',
                          onSelected: (on) => _setRsvp(ev, on ? 'going' : null),
                        ),
                        _rsvpChip(
                          label: 'Interested (${ev.rsvp.interested})',
                          selected: ev.rsvp.mine == 'interested',
                          onSelected: (on) =>
                              _setRsvp(ev, on ? 'interested' : null),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _lead(EventItem ev) {
    final cover = ev.imageUrl.trim();
    return SizedBox(
      width: 84,
      height: 84,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: cover.isEmpty
            ? _dateBlock(ev)
            : Image.network(
                widget.api.resolveMediaUrl(cover),
                key: const Key('event-card-thumb'),
                width: 84,
                height: 84,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => _dateBlock(ev),
              ),
      ),
    );
  }

  Widget _dateBlock(EventItem ev) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      key: const Key('event-card-date'),
      color: scheme.primaryContainer,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            eventMonth(ev).toUpperCase(),
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: scheme.onPrimaryContainer,
              letterSpacing: 1.5,
              fontWeight: FontWeight.w600,
            ),
          ),
          Text(
            eventDayNumber(ev),
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: scheme.onPrimaryContainer,
              fontWeight: FontWeight.w700,
              height: 1.1,
            ),
          ),
          Text(
            eventWeekday(ev),
            style: Theme.of(context).textTheme.labelSmall
                ?.copyWith(color: scheme.onPrimaryContainer),
          ),
        ],
      ),
    );
  }

  Widget _smallTag(String label) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(label, style: Theme.of(context).textTheme.labelSmall),
    );
  }

  Widget _rsvpChip({
    required String label,
    required bool selected,
    required ValueChanged<bool> onSelected,
  }) {
    return ChoiceChip(
      label: Text(label),
      selected: selected,
      visualDensity: VisualDensity.compact,
      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
      onSelected: onSelected,
    );
  }

  Widget _compactAction({
    required IconData icon,
    required String tooltip,
    required VoidCallback onPressed,
    Color? color,
  }) {
    return IconButton(
      icon: Icon(icon, size: 20),
      color: color,
      tooltip: tooltip,
      visualDensity: VisualDensity.compact,
      padding: EdgeInsets.zero,
      constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
      onPressed: onPressed,
    );
  }
}
