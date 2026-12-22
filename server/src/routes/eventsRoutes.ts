import crypto from 'node:crypto';
import express from 'express';
import type { Db } from '../db.js';
import { canEdit, requireAdmin, requireUser } from '../auth.js';
import { parseCommunityEvent } from '../bodyLimits.js';
import { publicUrl } from '../oauth.js';
import { readCruise, resolveCruise } from '../cruise.js';
import { eventsApi } from '../events/index.js';
import { eventList, flyerIsShown, forgetEventList, MAX_GROUP_LENGTH, setUserEventState, userEventStates, withState } from '../events.js';
import { clearEventRsvp, communityRsvpSummary, eventRsvpSummary, eventRsvpTotals, isRsvpStatus, setEventRsvp, withRsvps } from '../eventRsvps.js';
import { flyerRelative, isSafeFlyerPath } from '../events/flyers.js';
import { store as flyerStore } from '../events/flyerStore.js';
import { buildIcs } from '../events/ics.js';
import { calendarTokenInfo, issueCalendarToken, revokeCalendarToken, userForCalendarToken } from '../calendarToken.js';
import {
  COMMUNITY_SELECT, STILL_ON, communityEvent, communityJson, communityReadable, type CommunityRow,
} from './shared.js';

const FLYER_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif' };
const MAX_UPCOMING_EVENTS = 20;

const eventIsOver = (r: CommunityRow) =>
  (r.end_time ? Date.parse(r.end_time) : Date.parse(r.start_time) + 12 * 3_600_000) <= Date.now();

export function eventsAndCalendarRouter(db: Db): express.Router {
  const router = express.Router();

  // --- scraped events ---------------------------------------------------------

  async function eventsFor(req: express.Request) {
    const events = eventList();
    const marked = withState(events, req.user ? userEventStates(db, req.user.id) : null);
    return withRsvps(marked, eventRsvpTotals(db, req.user?.id ?? null));
  }

  router.get('/api/events', async (req, res, next) => {
    try {
      res.json(await eventsFor(req));
    } catch (err) { next(err); }
  });

  router.get('/api/events/:group', async (req, res, next) => {
    try {
      const event = (await eventsFor(req)).find((ev) => ev.group === req.params.group);
      if (!event) return res.status(404).json({ error: 'No such event' });
      res.json(event);
    } catch (err) { next(err); }
  });

  router.put('/api/events/:group/state', async (req, res, next) => {
    try {
      const group = req.params.group;
      const { starred, hidden } = (req.body ?? {}) as { starred?: unknown; hidden?: unknown };
      if (group.length > MAX_GROUP_LENGTH) return res.status(400).json({ error: 'Not an event' });
      if (starred === undefined && hidden === undefined) return res.status(400).json({ error: 'Send starred or hidden' });
      if ((starred !== undefined && typeof starred !== 'boolean') || (hidden !== undefined && typeof hidden !== 'boolean')) {
        return res.status(400).json({ error: 'starred and hidden must be true or false' });
      }
      if (!eventList().some((ev) => ev.group === group)) {
        return res.status(404).json({ error: 'No such event' });
      }
      res.json({ group, ...setUserEventState(db, req.user!.id, group, { starred, hidden }) });
    } catch (err) { next(err); }
  });

  router.get('/api/events/:group/rsvp', async (req, res, next) => {
    try {
      const group = req.params.group;
      if (!eventList().some((ev) => ev.group === group)) return res.status(404).json({ error: 'No such event' });
      res.json({ rsvp: eventRsvpSummary(db, group, req.user?.id ?? null) });
    } catch (err) { next(err); }
  });

  router.put('/api/events/:group/rsvp', async (req, res, next) => {
    try {
      if (!requireUser(req, res)) return;
      const status = ((req.body ?? {}) as { status?: unknown }).status;
      if (!isRsvpStatus(status)) return res.status(400).json({ error: 'status must be going or interested' });
      const group = req.params.group;
      if (!eventList().some((ev) => ev.group === group)) return res.status(404).json({ error: 'No such event' });
      setEventRsvp(db, req.user!.id, group, status);
      res.json({ rsvp: eventRsvpSummary(db, group, req.user!.id) });
    } catch (err) { next(err); }
  });

  router.delete('/api/events/:group/rsvp', (req, res) => {
    if (!requireUser(req, res)) return;
    clearEventRsvp(db, req.user!.id, req.params.group);
    res.json({ rsvp: eventRsvpSummary(db, req.params.group, req.user!.id) });
  });

  router.get('/api/flyer/:day/:name', (req, res) => {
    const { day, name } = req.params;
    const type = FLYER_TYPES[name.split('.').pop() ?? ''];
    if (!isSafeFlyerPath(day, name) || !type || !flyerIsShown(day, name)) return res.status(404).json({ error: 'No such flyer' });
    const relative = flyerRelative(day, name);
    if (!flyerStore.has(relative)) return res.status(404).json({ error: 'No such flyer' });
    res.set({
      'Content-Type': type,
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    res.sendFile(flyerStore.absolute(relative), { dotfiles: 'deny' });
  });

  router.use('/api/events-admin', (req, res, next) => {
    if (!requireAdmin(req, res)) return;
    req.url = `/api${req.url}`;
    if (req.method !== 'GET') res.on('finish', forgetEventList);
    eventsApi(req, res, next);
  });

  // --- community events -------------------------------------------------------

  function communityGoing(row: CommunityRow, userId: string): void {
    db.handle.prepare('INSERT OR IGNORE INTO community_rsvps (event_id, user_id, created_at) VALUES (?, ?, ?)')
      .run(row.id, userId, new Date().toISOString());
  }

  router.get('/api/community-events', (req, res) => {
    const me = req.user?.id ?? '';
    const rows = db.handle
      .prepare(`${COMMUNITY_SELECT} WHERE u.banned = 0 AND e.hidden = 0 AND ${STILL_ON} AND (e.visibility = 'public' OR e.owner_id = ?) ORDER BY e.start_time, e.id LIMIT 500`)
      .all(me, new Date().toISOString(), me) as unknown as CommunityRow[];
    res.json(rows.map((r) => communityJson(r)));
  });

  router.post('/api/community-events', (req, res) => {
    const input = parseCommunityEvent(req.body, Date.now());
    if (!input.ok) return res.status(400).json({ error: input.error });
    const upcoming = db.handle.prepare(`SELECT COUNT(*) AS n FROM community_events e WHERE e.owner_id = ? AND ${STILL_ON}`)
      .get(req.user!.id, new Date().toISOString()) as { n: number };
    if (upcoming.n >= MAX_UPCOMING_EVENTS) return res.status(409).json({ error: `You can have ${MAX_UPCOMING_EVENTS} upcoming events` });
    const v = input.value;
    const cruise = req.body?.cruise == null ? null : resolveCruise(db, req.body.cruise, { ownerId: req.user!.id, start: v.startTime, end: v.endTime, current: null });
    if (cruise && !cruise.ok) return res.status(400).json({ error: cruise.error });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.handle
      .prepare('INSERT INTO community_events (id, owner_id, title, description, start_time, end_time, venue_name, address, lat, lng, price_text, visibility, cruise, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.user!.id, v.title, v.description, v.startTime, v.endTime, v.venueName, v.address, v.lat, v.lng, v.priceText, v.visibility, cruise?.ok ? JSON.stringify(cruise.value) : null, now, now);
    res.status(201).json(communityJson(communityEvent(db, id, req.user!.id)!, true));
  });

  router.get('/api/community-events/:id', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user?.id);
    if (!row || !communityReadable(row, req.user)) return res.status(404).json({ error: 'No such event' });
    res.json(communityJson(row, true));
  });

  router.patch('/api/community-events/:id', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user!.id);
    if (!row) return res.status(404).json({ error: 'No such event' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const input = parseCommunityEvent(req.body, Date.now(), {
      title: row.title, description: row.description, startTime: row.start_time, endTime: row.end_time, venueName: row.venue_name,
      address: row.address, lat: row.lat, lng: row.lng, priceText: row.price_text, visibility: row.visibility,
    });
    if (!input.ok) return res.status(400).json({ error: input.error });
    const v = input.value;
    const body = (req.body ?? {}) as { cruise?: unknown };
    let cruise = row.cruise ?? null;
    if (body.cruise === null) cruise = null;
    else if (body.cruise !== undefined && row.owner_id !== req.user!.id) return res.status(403).json({ error: 'Only the organiser can change the cruise' });
    else if (body.cruise !== undefined || (cruise && (v.startTime !== row.start_time || v.endTime !== row.end_time))) {
      const made = resolveCruise(db, body.cruise ?? {}, { ownerId: row.owner_id, start: v.startTime, end: v.endTime, current: readCruise(cruise) });
      if (!made.ok) return res.status(400).json({ error: made.error });
      cruise = JSON.stringify(made.value);
    }
    db.handle
      .prepare('UPDATE community_events SET title=?, description=?, start_time=?, end_time=?, venue_name=?, address=?, lat=?, lng=?, price_text=?, visibility=?, cruise=?, updated_at=? WHERE id=?')
      .run(v.title, v.description, v.startTime, v.endTime, v.venueName, v.address, v.lat, v.lng, v.priceText, v.visibility, cruise, new Date().toISOString(), row.id);
    res.json(communityJson(communityEvent(db, row.id, req.user!.id)!, true));
  });

  router.delete('/api/community-events/:id', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user!.id);
    if (!row) return res.status(404).json({ error: 'No such event' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    db.handle.prepare('DELETE FROM community_rsvps WHERE event_id = ?').run(row.id);
    db.handle.prepare('DELETE FROM community_events WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  router.get('/api/community-events/:id/rsvp', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user?.id);
    if (!row || !communityReadable(row, req.user)) return res.status(404).json({ error: 'No such event' });
    res.json({ rsvp: communityRsvpSummary(db, row.id, req.user?.id ?? null) });
  });

  router.put('/api/community-events/:id/rsvp', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user!.id);
    if (!row || !communityReadable(row, req.user)) return res.status(404).json({ error: 'No such event' });
    if (eventIsOver(row)) return res.status(409).json({ error: 'That event is over' });
    communityGoing(row, req.user!.id);
    res.json({ rsvp: communityRsvpSummary(db, row.id, req.user!.id) });
  });

  router.delete('/api/community-events/:id/rsvp', (req, res) => {
    const row = communityEvent(db, req.params.id, req.user!.id);
    if (!row || !communityReadable(row, req.user)) return res.status(404).json({ error: 'No such event' });
    db.handle.prepare('DELETE FROM community_rsvps WHERE event_id = ? AND user_id = ?').run(row.id, req.user!.id);
    res.json({ rsvp: communityRsvpSummary(db, row.id, req.user!.id) });
  });

  // --- calendar subscription --------------------------------------------------

  router.get('/api/calendar-link', (req, res) => {
    const info = calendarTokenInfo(db, req.user!.id);
    res.json({ exists: info !== null, createdAt: info?.createdAt ?? null });
  });

  router.post('/api/calendar-link', (req, res) => {
    const token = issueCalendarToken(db, req.user!.id);
    res.status(201).json({ token, url: `${publicUrl()}/api/calendar/${token}.ics` });
  });

  router.delete('/api/calendar-link', (req, res) => {
    revokeCalendarToken(db, req.user!.id);
    res.json({ ok: true });
  });

  router.get('/api/calendar/:file', (req, res) => {
    const token = /^([0-9a-f]{64})\.ics$/.exec(req.params.file)?.[1];
    const userId = token ? userForCalendarToken(db, token) : null;
    if (!userId) return res.status(404).json({ error: 'No such calendar' });
    const starredOnly = req.query.starred === '1';
    const states = userEventStates(db, userId);
    const rsvpGroups = new Set(
      (db.handle.prepare("SELECT event_group FROM event_rsvps WHERE user_id = ? AND status IN ('going', 'interested')").all(userId) as { event_group: string }[])
        .map((r) => r.event_group)
    );
    const listed = eventList()
      .filter((ev) => {
        const state = states.get(ev.group);
        if (state?.hidden) return false;
        if (starredOnly) return state?.starred === true;
        return state?.starred === true || rsvpGroups.has(ev.group);
      })
      .map((ev) => ({ ...ev, uid: ev.group }));
    const community = starredOnly ? [] : (db.handle
      .prepare(`${COMMUNITY_SELECT} WHERE u.banned = 0 AND e.hidden = 0 AND ${STILL_ON} AND (e.visibility = 'public' OR e.owner_id = ?) AND EXISTS (SELECT 1 FROM community_rsvps mr WHERE mr.event_id = e.id AND mr.user_id = ?) ORDER BY e.start_time, e.id LIMIT 500`)
      .all(userId, new Date().toISOString(), userId, userId) as unknown as CommunityRow[])
      .map((r) => ({ uid: `community:${r.id}`, title: r.title, description: r.description, startTime: r.start_time, endTime: r.end_time, venueName: r.venue_name, address: r.address, url: '', lat: r.lat, lng: r.lng }));
    // The token's owner always sees their own shoots, in the full feed and the
    // shortlist: a shoot is private to them and never appears on anyone else's.
    const shoots = db.handle
      .prepare('SELECT id, title, notes, start_time, end_time, spot_name, lat, lng FROM shoots WHERE owner_id = ? ORDER BY start_time, id LIMIT 500')
      .all(userId) as unknown as { id: string; title: string; notes: string; start_time: string; end_time: string | null; spot_name: string; lat: number | null; lng: number | null }[];
    const planned = shoots.map((r) => ({
      uid: `shoot:${r.id}`, title: r.title, description: r.notes, startTime: r.start_time, endTime: r.end_time,
      venueName: r.spot_name, address: '', url: '', lat: r.lat, lng: r.lng,
    }));
    const all = [...listed, ...community, ...planned];
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Cache-Control', 'private, max-age=300');
    res.send(buildIcs(all, {
      name: starredOnly ? 'PhotoScout - shortlist' : 'PhotoScout - your selections',
      description: starredOnly
        ? `${all.length} shortlisted events and shoots from PhotoScout`
        : `${all.length} of your selected events and shoots from PhotoScout`,
    }));
  });

  return router;
}
