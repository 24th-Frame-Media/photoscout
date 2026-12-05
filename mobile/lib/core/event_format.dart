import '../models/models.dart';

const _weekdaysShort = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _monthsShort = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

DateTime? parseEventDate(String raw) {
  if (raw.isEmpty) return null;
  return DateTime.tryParse(raw)?.toLocal();
}

String eventWeekday(EventItem ev) {
  final dt = parseEventDate(ev.startTime);
  if (dt == null) return '';
  return _weekdaysShort[dt.weekday - 1];
}

String eventMonth(EventItem ev) {
  final dt = parseEventDate(ev.startTime);
  if (dt == null) return '';
  return _monthsShort[dt.month - 1];
}

String eventDayNumber(EventItem ev) {
  final dt = parseEventDate(ev.startTime);
  if (dt == null) return '—';
  return dt.day.toString();
}

String _clock(DateTime dt) {
  final hour = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
  final minute = dt.minute.toString().padLeft(2, '0');
  final suffix = dt.hour < 12 ? 'AM' : 'PM';
  return '$hour:$minute $suffix';
}

String eventDateShort(EventItem ev) {
  final dt = parseEventDate(ev.startTime);
  if (dt == null) return ev.startTime;
  final day =
      '${_weekdaysShort[dt.weekday - 1]} ${dt.day} '
      '${_monthsShort[dt.month - 1]}';
  return ev.dateOnly ? '$day · All day' : '$day · ${_clock(dt)}';
}

String eventDateLong(EventItem ev) {
  final dt = parseEventDate(ev.startTime);
  if (dt == null) return ev.startTime;
  final base =
      '${_weekdaysShort[dt.weekday - 1]} ${dt.day} '
      '${_monthsShort[dt.month - 1]} ${dt.year}';
  if (ev.dateOnly) return '$base · All day';

  final start = _clock(dt);
  final endRaw = ev.endTime;
  final end = endRaw == null || endRaw.isEmpty ? null : parseEventDate(endRaw);
  if (end == null) return '$base · $start';
  final sameDay =
      end.year == dt.year && end.month == dt.month && end.day == dt.day;
  return sameDay
      ? '$base · $start – ${_clock(end)}'
      : '$base · $start – ${_weekdaysShort[end.weekday - 1]} ${end.day} '
            '${_monthsShort[end.month - 1]} ${_clock(end)}';
}

String eventPlaceLine(EventItem ev) =>
    [ev.venueName, ev.locality].where((s) => s.isNotEmpty).join(' · ');
