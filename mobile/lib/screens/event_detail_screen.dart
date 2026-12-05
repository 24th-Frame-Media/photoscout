import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../core/event_format.dart';
import '../models/models.dart';

class EventDetailScreen extends StatefulWidget {
  final PhotoScoutApiClient api;
  final EventItem event;

  const EventDetailScreen({super.key, required this.api, required this.event});

  @override
  State<EventDetailScreen> createState() => _EventDetailScreenState();
}

class _EventDetailScreenState extends State<EventDetailScreen> {
  late EventItem _event;
  bool _changed = false;

  @override
  void initState() {
    super.initState();
    _event = widget.event;
  }

  bool get _hasCredentials => widget.api.auth.hasCredentials;

  void _notice(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _toggleStar() async {
    if (!_hasCredentials) {
      _notice('Sign in to star events');
      return;
    }
    final next = !_event.starred;
    final previous = _event;
    setState(() {
      _event = _event.copyWith(starred: next);
      _changed = true;
    });
    try {
      await widget.api.setEventState(_event.group, starred: next);
    } catch (e) {
      if (!mounted) return;
      setState(() => _event = previous);
      _notice('Star failed: $e');
    }
  }

  Future<void> _hideEvent() async {
    if (!_hasCredentials) {
      _notice('Sign in to hide events');
      return;
    }
    final previous = _event;
    setState(() => _event = _event.copyWith(hidden: true));
    try {
      await widget.api.setEventState(_event.group, hidden: true);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _event = previous);
      _notice('Hide failed: $e');
    }
  }

  Future<void> _setRsvp(String? status) async {
    if (!_hasCredentials) {
      _notice('Sign in to RSVP');
      return;
    }
    try {
      final rsvp = status == null
          ? await widget.api.clearEventRsvp(_event.group)
          : await widget.api.setEventRsvp(_event.group, status);
      if (!mounted) return;
      setState(() {
        _event = _event.copyWith(rsvp: rsvp);
        _changed = true;
      });
    } catch (e) {
      _notice('RSVP failed: $e');
    }
  }

  Future<void> _copyLink() async {
    final url = _event.url.trim();
    if (url.isEmpty) return;
    await Clipboard.setData(ClipboardData(text: url));
    _notice('Link copied');
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final place = eventPlaceLine(_event);
    final address = _event.address.trim();
    final description = _event.description.trim();
    final sourceUrl = _event.url.trim();

    return PopScope<bool>(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        Navigator.of(context).pop(_changed);
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Event'),
          leading: IconButton(
            icon: const Icon(Icons.arrow_back),
            tooltip: 'Back',
            onPressed: () => Navigator.of(context).pop(_changed),
          ),
          actions: [
            IconButton(
              icon: Icon(
                _event.starred ? Icons.star : Icons.star_border,
                color: _event.starred ? Colors.amber : null,
              ),
              tooltip: _event.starred ? 'Unstar' : 'Star',
              onPressed: _toggleStar,
            ),
            IconButton(
              icon: const Icon(Icons.visibility_off_outlined),
              tooltip: 'Hide event',
              onPressed: _hideEvent,
            ),
          ],
        ),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
            children: [
              _hero(context),
              const SizedBox(height: 16),
              Text(
                _event.title,
                style: theme.textTheme.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 10),
              _iconLine(
                Icons.schedule,
                eventDateLong(_event),
                scheme.onSurfaceVariant,
              ),
              if (place.isNotEmpty) ...[
                const SizedBox(height: 6),
                _iconLine(Icons.place_outlined, place, scheme.onSurfaceVariant),
              ],
              if (address.isNotEmpty) ...[
                const SizedBox(height: 6),
                _iconLine(Icons.map_outlined, address, scheme.onSurfaceVariant),
              ],
              const SizedBox(height: 14),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (_event.category.isNotEmpty) _tag(_event.category),
                  ..._event.disciplines.map(_tag),
                  ..._event.vehicles.map(_tag),
                  if (_event.priceText.isNotEmpty) _tag(_event.priceText),
                  if (_event.photoScore >= 40)
                    _tag('📷 ${_event.photoScore.round()}'),
                  if (_event.isOnline) _tag('Online'),
                ],
              ),
              const SizedBox(height: 18),
              Text(
                'Your RSVP',
                style: theme.textTheme.labelLarge?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  ChoiceChip(
                    label: Text('Going (${_event.rsvp.going})'),
                    selected: _event.rsvp.mine == 'going',
                    visualDensity: VisualDensity.compact,
                    onSelected: (on) => _setRsvp(on ? 'going' : null),
                  ),
                  ChoiceChip(
                    label: Text('Interested (${_event.rsvp.interested})'),
                    selected: _event.rsvp.mine == 'interested',
                    visualDensity: VisualDensity.compact,
                    onSelected: (on) => _setRsvp(on ? 'interested' : null),
                  ),
                  if (_event.rsvp.mine != null)
                    TextButton(
                      onPressed: () => _setRsvp(null),
                      child: const Text('Clear'),
                    ),
                ],
              ),
              if (description.isNotEmpty) ...[
                const SizedBox(height: 20),
                Text(
                  'About',
                  style: theme.textTheme.labelLarge?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 6),
                _ExpandableText(description),
              ],
              if (sourceUrl.isNotEmpty) ...[
                const SizedBox(height: 20),
                Text(
                  'Source',
                  style: theme.textTheme.labelLarge?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 6),
                Container(
                  padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                  decoration: BoxDecoration(
                    color: scheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Row(
                    children: [
                      Icon(
                        Icons.link,
                        size: 18,
                        color: scheme.onSurfaceVariant,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          sourceUrl,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                      const SizedBox(width: 8),
                      TextButton.icon(
                        onPressed: _copyLink,
                        icon: const Icon(Icons.copy, size: 16),
                        label: const Text('Copy link'),
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _iconLine(IconData icon, String text, Color color) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 18, color: color),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: Theme.of(context).textTheme.bodyMedium
                ?.copyWith(color: color),
          ),
        ),
      ],
    );
  }

  Widget _tag(String label) {
    return Chip(
      label: Text(label),
      visualDensity: VisualDensity.compact,
      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
    );
  }

  Widget _hero(BuildContext context) {
    final url = _event.imageUrl.trim();
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: url.isEmpty
            ? _dateHero(context)
            : Image.network(
                widget.api.resolveMediaUrl(url),
                width: double.infinity,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => _dateHero(context),
              ),
      ),
    );
  }

  Widget _dateHero(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final date = parseEventDate(_event.startTime);
    return DecoratedBox(
      key: const Key('event-hero-date'),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [scheme.primaryContainer, scheme.tertiaryContainer],
        ),
      ),
      child: Stack(
        children: [
          Positioned(
            right: -14,
            bottom: -14,
            child: Icon(
              Icons.photo_camera,
              size: 130,
              color: scheme.onPrimaryContainer.withValues(alpha: 0.12),
            ),
          ),
          Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (date == null)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 24),
                    child: Text(
                      _event.startTime,
                      style: theme.textTheme.titleMedium,
                      textAlign: TextAlign.center,
                    ),
                  )
                else ...[
                  Text(
                    eventWeekday(_event).toUpperCase(),
                    style: theme.textTheme.labelMedium?.copyWith(
                      letterSpacing: 3,
                      color: scheme.onPrimaryContainer,
                    ),
                  ),
                  Text(
                    eventDayNumber(_event),
                    style: theme.textTheme.displayLarge?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: scheme.onPrimaryContainer,
                      height: 1.05,
                    ),
                  ),
                  Text(
                    '${eventMonth(_event)} ${date.year}'
                    '${_event.dateOnly ? ' · All day' : ''}',
                    style: theme.textTheme.titleSmall?.copyWith(
                      color: scheme.onPrimaryContainer,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ExpandableText extends StatefulWidget {
  final String text;

  const _ExpandableText(this.text);

  @override
  State<_ExpandableText> createState() => _ExpandableTextState();
}

class _ExpandableTextState extends State<_ExpandableText> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          widget.text,
          maxLines: _expanded ? null : 6,
          overflow: _expanded ? null : TextOverflow.ellipsis,
        ),
        if (widget.text.length > 240)
          TextButton(
            onPressed: () => setState(() => _expanded = !_expanded),
            style: TextButton.styleFrom(
              padding: EdgeInsets.zero,
              minimumSize: const Size(0, 32),
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            child: Text(_expanded ? 'Show less' : 'Show more'),
          ),
      ],
    );
  }
}
