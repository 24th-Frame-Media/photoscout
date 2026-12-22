import { useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import type { Shoot, ShootInput, ShootStatus, User } from '../api.js';
import {
  calendarColour, groupCalendarByDay, matchesFilter, mergeCalendar, monthSort, sortCalendar, startsTodayOrLater, statusLabel, type CalendarItem,
} from '../calendar.js';
import { categoriesOf, dayKey, decodeEntities, isOver } from '../events.js';
import { useEvents } from '../useEvents.js';
import { useShoots } from '../useShoots.js';
import CalendarLink from '../components/CalendarLink.js';
import EventDetail from '../components/EventDetail.js';
import ShootDialog from '../components/ShootDialog.js';
import { Camera, Check, LayoutGrid, Link2, List, MapPin, Plus, Star, UiIcon, Users } from '../components/UiIcon.js';
import '../calendar.css';

/**
 * The diary view: an agenda of what is coming up, and a month grid for "is this weekend busy".
 * Ported from event-scout's calendar without its week view or past months.
 * Events and the signed-in user's shoots share the same rows, colours and filters.
 */

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const VIEWS = [{ key: 'agenda', label: 'Agenda', icon: List }, { key: 'month', label: 'Month', icon: LayoutGrid }] as const;
type View = (typeof VIEWS)[number]['key'];

const FILTERS = [
  { key: 'going', label: 'Going' },
  { key: 'shortlisted', label: 'Shortlisted' },
  { key: 'interested', label: 'Interested' },
  { key: 'shoots', label: 'Shoots' },
] as const;
type FilterKey = (typeof FILTERS)[number]['key'];

const SHOOT_LABELS: Record<ShootStatus, string> = {
  planned: 'Planned', booked: 'Booked', done: 'Done', cancelled: 'Cancelled',
};

const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** The time on a row's left, or "All day" for an event with no clock time. */
const timeOf = (item: CalendarItem): string =>
  item.allDay ? 'All day' : new Date(item.startTime).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

const isPast = (item: CalendarItem, now = Date.now()): boolean =>
  isOver({ startTime: item.startTime, endTime: item.endTime }, now);

/** The word in a month chip's tooltip: how the row is coloured, or a shoot's own status. */
const chipLabel = (item: CalendarItem): string => {
  if (item.kind === 'shoot') return SHOOT_LABELS[item.shoot?.status ?? 'planned'];
  return statusLabel(item.status);
};

const titleOf = (item: CalendarItem): string =>
  item.kind === 'event' ? decodeEntities(item.title) : item.title;

/** Where a row happens: the venue of an event, the spot of a shoot. */
const placeOf = (item: CalendarItem): string => {
  if (item.kind === 'shoot') return item.shoot?.spotName || 'No spot';
  const ev = item.event;
  return decodeEntities(ev?.venueName || ev?.address || '') || 'Location unknown';
};

/** The icon that says why a row is coloured the way it is. */
function StatusIcon({ item }: { item: CalendarItem }) {
  if (item.kind === 'shoot') return <UiIcon icon={Camera} size={14} />;
  if (item.status === 'going') return <UiIcon icon={Check} size={14} />;
  if (item.status === 'shortlisted') return <UiIcon icon={Star} size={14} />;
  return null;
}

function StatusBadge({ item }: { item: CalendarItem }) {
  if (item.kind === 'shoot') {
    const status = item.shoot?.status ?? 'planned';
    return <span className={`calbadge calbadge--shoot calbadge--${status}`}><UiIcon icon={Camera} size={12} /> {SHOOT_LABELS[status]}</span>;
  }
  const label = statusLabel(item.status);
  if (!label) return null;
  return <span className={`calbadge calbadge--${item.status}`}>{label}</span>;
}

function ItemRow({ item, onOpen }: { item: CalendarItem; onOpen: (item: CalendarItem) => void }) {
  return (
    <button
      type="button"
      className={`calrow${isPast(item) ? ' is-past' : ''}${item.kind === 'shoot' ? ' calrow--shoot' : ''}`}
      onClick={() => onOpen(item)}
    >
      <span className="calrow__time">{timeOf(item)}</span>
      <span className="calrow__bar" style={{ background: calendarColour(item) }} />
      <span className="calrow__body">
        <span className="calrow__title">
          <StatusIcon item={item} /> {titleOf(item)}
          {item.kind === 'event' && item.event?.community && <span className="eventbadge eventbadge--community">Community</span>}
          <StatusBadge item={item} />
        </span>
        <span className="hint"><UiIcon icon={MapPin} size={14} /> {placeOf(item)}</span>
      </span>
    </button>
  );
}

export default function Calendar({ user }: { user: User | null }) {
  const { events, error, mark, rsvp } = useEvents();
  const [view, setView] = useState<View>('agenda');
  const [cursor, setCursor] = useState(() => new Date());
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [category, setCategory] = useState('');
  // All four statuses are ticked by default: the calendar is the user's own selections.
  const [filters, setFilters] = useState<Set<FilterKey>>(() => new Set(FILTERS.map((f) => f.key)));
  const allFilters = FILTERS.every((f) => filters.has(f.key));
  const [subscribeOpen, setSubscribeOpen] = useState(false);
  const [shootDialog, setShootDialog] = useState<{
    initial: Partial<Shoot>;
    shoot?: Shoot;
  } | null>(null);
  const onMark = user ? mark : undefined;

  // Plan Shoot links here as /calendar?date=YYYY-MM-DD: show that month with the day picked,
  // then drop the parameter so moving to another month does not snap back.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const raw = searchParams.get('date');
    const match = raw ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
    if (!match) return;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(year, month - 1, day);
    const valid = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    if (!valid) return;
    setView('month');
    setCursor(new Date(year, month - 1, 1));
    setSelected(dayKey(date));
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('date');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  const monthCells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);

  // Agenda looks 90 days ahead; the month view loads the days its grid shows, overflow included.
  const range = useMemo(() => {
    if (view === 'month') {
      return { from: monthCells[0].toISOString(), to: addDays(monthCells[41], 1).toISOString() };
    }
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return { from: start.toISOString(), to: addDays(start, 90).toISOString() };
  }, [view, monthCells]);

  const { shoots, error: shootsError, create, update, remove } = useShoots(user, range);

  const all = events ?? [];
  const todayKey = dayKey(new Date());
  const allItems = useMemo(() => {
    const merged = mergeCalendar(all.filter((ev) => !ev.hidden), shoots);
    return merged.filter((item) => item.kind !== 'event' || startsTodayOrLater(item, todayKey));
  }, [events, shoots, todayKey]);
  const categories = useMemo(() => {
    const selected = allItems.filter((item) => matchesFilter(item, filters));
    return categoriesOf(selected.flatMap((item) => (item.event ? [item.event] : [])));
  }, [allItems, filters]);

  const shown = useMemo(() => {
    const list = allItems.filter((item) => {
      if (category) {
        if (item.kind !== 'event' || item.event?.category !== category) return false;
      }
      return matchesFilter(item, filters);
    });
    return sortCalendar(list);
  }, [allItems, category, filters]);

  const toggleFilter = (key: FilterKey) => {
    setFilters((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const byDay = useMemo(() => groupCalendarByDay(shown), [shown]);

  // What is not over yet, which keeps today's all-day events on the list for the whole of today rather than dropping them at 1am.
  const agendaDays = useMemo(() => {
    const now = Date.now();
    return [...byDay.keys()].sort()
      .filter((key) => key >= todayKey)
      .map((key) => ({ key, date: new Date(`${key}T12:00:00`), items: byDay.get(key)!.filter((item) => !isPast(item, now)) }))
      .filter((d) => d.items.length > 0);
  }, [byDay, todayKey]);

  const selectedItems = selected ? byDay.get(selected) ?? [] : [];
  const openEvent = open ? all.find((e) => e.group === open) : undefined;

  /** A saved row is opened for editing; a picked row shows its event instead. */
  const openItem = (item: CalendarItem) => {
    if (item.kind === 'shoot' && item.shoot) setShootDialog({ initial: { ...item.shoot }, shoot: item.shoot });
    else if (item.kind === 'event') setOpen(item.id);
  };

  /** A new shoot on the chosen day (today in the agenda), 09:00–11:00. */
  const addShoot = () => {
    const key = view === 'month' && selected ? selected : todayKey;
    setShootDialog({
      initial: {
        startTime: new Date(`${key}T09:00:00`).toISOString(),
        endTime: new Date(`${key}T11:00:00`).toISOString(),
      },
    });
  };

  const saveShoot = async (input: ShootInput) => {
    if (shootDialog?.shoot) await update(shootDialog.shoot.id, input);
    else {
      const created = await create(input);
      // Keep the day the shoot landed on selected, so the month list shows it after saving.
      setSelected(dayKey(new Date(created.startTime)));
    }
  };

  return (
    <div className="page">
      <div className="filterbar">
        <div className="chiprow">
          {VIEWS.map((v) => (
            <button key={v.key} className={`chip ${view === v.key ? 'active' : ''}`} onClick={() => setView(v.key)} aria-pressed={view === v.key}>
              <UiIcon icon={v.icon} size={14} /> {v.label}
            </button>
          ))}
        </div>
        {view === 'month' && (
          <>
            <button onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} aria-label="Previous month">←</button>
            <button onClick={() => setCursor(new Date())}>Today</button>
            <button onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} aria-label="Next month">→</button>
            <strong>{cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
          </>
        )}
        {user && (
          <button className="chip caladd" onClick={addShoot}>
            <UiIcon icon={Plus} size={14} /> Add shoot
          </button>
        )}
        {user && (
          <button
            className={`chip${subscribeOpen ? ' active' : ''}`}
            aria-expanded={subscribeOpen}
            onClick={() => setSubscribeOpen(!subscribeOpen)}
          >
            <UiIcon icon={Link2} size={14} /> Subscribe
          </button>
        )}
      </div>

      <div className="calcontrols">
        <div className="calchecks" role="group" aria-label="Filter the calendar">
          <label className="calcheck calcheck--all">
            <input
              type="checkbox"
              checked={allFilters}
              onChange={() => setFilters(new Set(FILTERS.map((f) => f.key)))}
            />
            <span>All</span>
          </label>
          {FILTERS.map((f) => (
            <label key={f.key} className={`calcheck calcheck--${f.key}`}>
              <input type="checkbox" checked={filters.has(f.key)} onChange={() => toggleFilter(f.key)} />
              <span>{f.label}</span>
            </label>
          ))}
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {user && subscribeOpen && <CalendarLink compact />}

      {error && <p className="status-line error">{error}</p>}
      {shootsError && <p className="status-line error">{shootsError}</p>}
      {!events && !error && <p className="hint">Loading</p>}

      {events && view === 'agenda' && (
        <div className="agenda">
          {agendaDays.length === 0 && <div className="empty"><p>Nothing coming up with these filters.</p></div>}
          {agendaDays.map(({ key, date, items }) => (
            <section key={key} className="agenda__day">
              <h3>
                {date.toLocaleDateString(undefined, {
                  weekday: 'long', day: 'numeric', month: 'long',
                  ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
                })}
                {key === todayKey && <span className="eventbadge">Today</span>}
              </h3>
              {items.map((item) => <ItemRow key={`${item.kind}:${item.id}`} item={item} onOpen={openItem} />)}
            </section>
          ))}
        </div>
      )}

      {events && view === 'month' && (
        <>
          <div className="calgrid">
            {DOW.map((d) => <div key={d} className="calgrid__dow">{d}</div>)}
            {monthCells.map((d) => {
              const key = dayKey(d);
              const dayItems = byDay.get(key) ?? [];
              // A cramped cell shows what the user acted on first, not the first three by clock.
              const monthItems = monthSort(dayItems);
              const classes = ['calcell', d.getMonth() !== cursor.getMonth() ? 'is-outside' : '', key === todayKey ? 'is-today' : '', key === selected ? 'is-selected' : ''].filter(Boolean).join(' ');
              return (
                <div key={key} className={classes} onClick={() => setSelected(key === selected ? null : key)}>
                  <div className="calcell__num">{d.getDate()}</div>
                  {/* Each chip opens its row; the rest of the cell picks the day, which lists all of them below the grid. */}
                  {monthItems.slice(0, 3).map((item) => (
                    <button
                      key={`${item.kind}:${item.id}`}
                      type="button"
                      className={`calcell__ev${item.kind === 'shoot' ? ' calcell__ev--shoot' : ''}`}
                      title={`${chipLabel(item)}${item.kind === 'event' && item.event?.community ? ' · Community' : ''} · ${timeOf(item)} · ${titleOf(item)}`}
                      onClick={(e) => { e.stopPropagation(); openItem(item); }}
                    >
                      <span className="calcell__bar" style={{ background: calendarColour(item) }} />
                      <span className="calcell__time">{timeOf(item)}</span>
                      {item.kind === 'event' && item.event?.community && <UiIcon icon={Users} size={12} />}
                      <span className="calcell__evtitle">{titleOf(item)}</span>
                    </button>
                  ))}
                  {monthItems.length > 3 && <div className="hint">+{monthItems.length - 3} more</div>}
                </div>
              );
            })}
          </div>
          {selected && (
            <div className="agenda__day">
              <h3>
                {new Date(`${selected}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
                {' — '}{selectedItems.length} item{selectedItems.length === 1 ? '' : 's'}
              </h3>
              {selectedItems.length === 0 && <p className="hint">Nothing on this day with these filters.</p>}
              {selectedItems.map((item) => <ItemRow key={`${item.kind}:${item.id}`} item={item} onOpen={openItem} />)}
            </div>
          )}
        </>
      )}

      {openEvent && <EventDetail ev={openEvent} user={user} onClose={() => setOpen(null)} onMark={onMark} onRsvp={user ? rsvp : undefined} />}

      {shootDialog && (
        <ShootDialog
          open
          initial={shootDialog.initial}
          onSave={saveShoot}
          onDelete={shootDialog.shoot ? () => remove(shootDialog.shoot!.id) : undefined}
          onClose={() => setShootDialog(null)}
        />
      )}
    </div>
  );
}
