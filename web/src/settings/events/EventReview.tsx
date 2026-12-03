import { useCallback, useEffect, useMemo, useState } from 'react';
import { decodeEntities } from '../../events.js';
import Modal from '../../components/Modal.js';
import { api, type AdminEvent, type EventEdit, type ReviewDecision } from './api.js';

type StatusTab = 'all' | 'rejected' | 'pending' | 'accepted' | 'manual' | 'edited';

type EditKey = 'title' | 'startTime' | 'venueName' | 'address' | 'category' | 'priceText' | 'photoScore' | 'imageUrl' | 'description';
const EDIT_FIELDS: { key: EditKey; label: string; type?: 'textarea' | 'datetime-local' | 'number' }[] = [
  { key: 'title', label: 'Title' },
  { key: 'startTime', label: 'Starts', type: 'datetime-local' },
  { key: 'venueName', label: 'Venue' },
  { key: 'address', label: 'Address' },
  { key: 'category', label: 'Category' },
  { key: 'priceText', label: 'Price' },
  { key: 'photoScore', label: 'Photo score (0 to 100)', type: 'number' },
  { key: 'imageUrl', label: 'Image address' },
  { key: 'description', label: 'Description', type: 'textarea' },
];

const REJECT_PRESETS = [
  'Not a photography event',
  'Outside configured area',
  'Duplicate listing',
  'Expired or cancelled',
  'Spam / promotional page',
];

function toLocalInput(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function initialFor(ev: AdminEvent, key: EditKey): string {
  if (key === 'startTime') return toLocalInput(ev.startTime);
  if (key === 'photoScore') return String(Math.round(ev.photoScore));
  return String(ev[key] ?? '');
}

type VerdictKind = 'manual-approved' | 'manual-rejected' | 'ai-rejected' | 'culled' | 'pending' | 'hidden' | 'accepted';

interface VerdictInfo {
  kind: VerdictKind;
  label: string;
  reason: string;
  tone: 'ok' | 'danger' | 'warn';
}

function classifyVerdict(ev: AdminEvent): VerdictInfo {
  if (ev.manualVet === 'rejected') {
    return {
      kind: 'manual-rejected',
      label: 'Manually rejected',
      reason: ev.manualVetReason || 'Rejected by admin',
      tone: 'danger',
    };
  }
  if (ev.manualVet === 'approved') {
    return {
      kind: 'manual-approved',
      label: 'Manually approved',
      reason: ev.manualVetReason
        ? ev.manualVetReason
        : ev.notEvent
          ? `Overrode AI rejection ("${ev.notEvent}")`
          : 'Published by admin override',
      tone: 'ok',
    };
  }
  if (ev.hidden) {
    return {
      kind: 'hidden',
      label: 'Hidden for all',
      reason: ev.culled || 'Hidden manually from public listings',
      tone: 'danger',
    };
  }
  if (ev.notEvent) {
    return {
      kind: 'ai-rejected',
      label: 'AI rejected',
      reason: ev.notEvent,
      tone: 'danger',
    };
  }
  if (ev.culled) {
    return {
      kind: 'culled',
      label: ev.pending ? 'Pending / Culled' : 'Rule rejected',
      reason: ev.culled,
      tone: ev.pending ? 'warn' : 'danger',
    };
  }
  if (ev.pending) {
    return {
      kind: 'pending',
      label: 'Pending AI check',
      reason: 'Held temporarily while AI model evaluates listing',
      tone: 'warn',
    };
  }
  const bits = [
    ev.place || ev.area ? `Area: ${ev.place || ev.area}` : '',
    ev.category ? `Category: ${ev.category}` : '',
    `Photo score ${Math.round(ev.photoScore)}/100`,
  ].filter(Boolean);
  return {
    kind: 'accepted',
    label: 'Accepted',
    reason: bits.join(' · '),
    tone: 'ok',
  };
}

/**
 * Full Admin Event Review & Curation area: browse every scraped/merged event
 * (including rejected, culled, pending, and hidden), inspect AI/rule reasons,
 * manually approve/reject with reasons, edit fields, inspect raw listings,
 * and open the live Ops Monitor window.
 */
export default function EventReview() {
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [archived, setArchived] = useState(false);
  const [tab, setTab] = useState<StatusTab>('all');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [rejectTarget, setRejectTarget] = useState<AdminEvent | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [editTarget, setEditTarget] = useState<AdminEvent | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await api.reviewEvents(archived, 1000);
      setEvents(list);
      setSelected(new Set());
      setEditTarget((cur) => (cur ? list.find((e) => e.group === cur.group) ?? null : null));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    let accepted = 0;
    let rejected = 0;
    let pending = 0;
    let manual = 0;
    let edited = 0;
    for (const ev of events) {
      const v = classifyVerdict(ev);
      if (v.kind === 'accepted' || v.kind === 'manual-approved') accepted++;
      if (v.kind === 'ai-rejected' || v.kind === 'culled' || v.kind === 'manual-rejected' || v.kind === 'hidden') rejected++;
      if (v.kind === 'pending') pending++;
      if (ev.manualVet) manual++;
      if (ev.edited.length > 0) edited++;
    }
    return { all: events.length, accepted, rejected, pending, manual, edited };
  }, [events]);

  const sources = useMemo(() => {
    const s = new Set<string>();
    for (const ev of events) {
      for (const m of ev.members) s.add(m.source);
    }
    return [...s].sort();
  }, [events]);

  const categories = useMemo(() => {
    const c = new Set<string>();
    for (const ev of events) if (ev.category) c.add(ev.category);
    return [...c].sort();
  }, [events]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((ev) => {
      const v = classifyVerdict(ev);
      if (tab === 'accepted' && v.kind !== 'accepted' && v.kind !== 'manual-approved') return false;
      if (tab === 'rejected' && v.kind !== 'ai-rejected' && v.kind !== 'culled' && v.kind !== 'manual-rejected' && v.kind !== 'hidden') return false;
      if (tab === 'pending' && v.kind !== 'pending') return false;
      if (tab === 'manual' && !ev.manualVet) return false;
      if (tab === 'edited' && ev.edited.length === 0) return false;

      if (sourceFilter && !ev.members.some((m) => m.source === sourceFilter)) return false;
      if (categoryFilter && ev.category !== categoryFilter) return false;

      if (!q) return true;
      const hay = [
        ev.title, ev.rawTitle, ev.venueName, ev.address, ev.locality, ev.place,
        ev.category, ev.notEvent, ev.culled, ev.manualVetReason,
        ...(ev.vehicles ?? []), ...(ev.disciplines ?? []),
        ...ev.members.map((m) => `${m.source} ${m.title}`),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [events, tab, search, sourceFilter, categoryFilter]);

  const doReview = async (group: string, decision: ReviewDecision, reason = '') => {
    setBusyGroup(group);
    setError('');
    setStatusMsg('');
    try {
      await api.reviewEvent(group, decision, reason);
      setStatusMsg(
        decision === 'approved'
          ? 'Event manually approved and published.'
          : decision === 'rejected'
            ? 'Event rejected and hidden from public listings.'
            : 'Manual review override cleared.'
      );
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyGroup(null);
    }
  };

  const doRevet = async (group: string) => {
    setBusyGroup(group);
    setError('');
    setStatusMsg('');
    try {
      await api.revetEvent(group);
      setStatusMsg('AI cache cleared — event queued for fresh AI vetting.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyGroup(null);
    }
  };

  const bulkReview = async (decision: ReviewDecision, reason = '') => {
    const groups = [...selected];
    if (groups.length === 0) return;
    setBusyGroup('__bulk__');
    setError('');
    try {
      for (const g of groups) {
        await api.reviewEvent(g, decision, reason);
      }
      setStatusMsg(`Updated ${groups.length} event${groups.length === 1 ? '' : 's'}.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyGroup(null);
    }
  };

  const openEditor = (ev: AdminEvent) => {
    setEditTarget(ev);
    setDraft(Object.fromEntries(EDIT_FIELDS.map((f) => [f.key, initialFor(ev, f.key)])));
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    const patch: EventEdit = {};
    for (const f of EDIT_FIELDS) {
      const now = draft[f.key];
      if (now === initialFor(editTarget, f.key)) continue;
      if (f.key === 'photoScore') patch.photoScore = now === '' ? null : Number(now);
      else patch[f.key] = now === '' ? null : now;
    }
    if (Object.keys(patch).length === 0) {
      setEditTarget(null);
      return;
    }
    setBusyGroup(editTarget.group);
    setError('');
    try {
      await api.editEvent(editTarget.group, patch);
      setStatusMsg('Saved event edits.');
      setEditTarget(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyGroup(null);
    }
  };

  const revertField = async (key: EditKey) => {
    if (!editTarget) return;
    setBusyGroup(editTarget.group);
    try {
      await api.editEvent(editTarget.group, { [key]: null });
      setStatusMsg(`Reverted ${key} to scraped/AI value.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyGroup(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * pageSize;
  const paged = useMemo(
    () => filtered.slice(pageStart, pageStart + pageSize),
    [filtered, pageStart, pageSize],
  );

  useEffect(() => {
    setPage(0);
  }, [tab, search, sourceFilter, categoryFilter, archived, pageSize]);

  const allPageSelected = paged.length > 0 && paged.every((e) => selected.has(e.group));

  const toggleAllVisible = (on: boolean) => {
    const next = new Set(selected);
    for (const e of paged) {
      if (on) next.add(e.group);
      else next.delete(e.group);
    }
    setSelected(next);
  };

  return (
    <section className="evreview">
      <div className="opsmon__bar">
        <div>
          <h2 className="m-0">Event Review & Curation</h2>
          <p className="hint m-0">
            Inspect every scraped event, view AI/rule acceptance or rejection reasons, approve, reject, or edit fields.
          </p>
        </div>
        <div className="opsmon__controls">
          <button type="button" onClick={() => void api.refresh().then(load)} disabled={busyGroup !== null}>
            Refresh Scrapers
          </button>
          <button type="button" onClick={() => void api.runTask('llm').then(() => setStatusMsg('AI vetting task triggered.')).catch((e) => setError((e as Error).message))}>
            Run AI Vet
          </button>
        </div>
      </div>

      {statusMsg && <p className="status-line ok">{statusMsg}</p>}
      {error && <p className="status-line error">{error}</p>}

      <div className="chiprow" style={{ marginBottom: 10 }}>
        {(
          [
            ['all', `All (${counts.all})`],
            ['rejected', `Rejected (${counts.rejected})`],
            ['pending', `Pending AI (${counts.pending})`],
            ['accepted', `Accepted (${counts.accepted})`],
            ['manual', `Manual overrides (${counts.manual})`],
            ['edited', `Edited (${counts.edited})`],
          ] as [StatusTab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`chip${tab === k ? ' active' : ''}`}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
        <label className="chip" style={{ cursor: 'pointer' }}>
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Include past/archived
        </label>
      </div>

      <div className="evreview__filters">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search title, venue, vehicle, reject/accept reason…"
          aria-label="Search scraped events"
        />
        <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="Filter by source">
          <option value="">All sources</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button type="button" onClick={() => void load()} disabled={loading}>Reload</button>
      </div>

      {selected.size > 0 && (
        <div className="evreview__bulk">
          <strong>{selected.size} selected</strong>
          <button type="button" className="primary" onClick={() => void bulkReview('approved', 'Batch approved by admin')} disabled={busyGroup !== null}>
            Approve selected
          </button>
          <button type="button" className="danger" onClick={() => void bulkReview('rejected', 'Batch rejected by admin')} disabled={busyGroup !== null}>
            Reject selected
          </button>
          <button type="button" onClick={() => void bulkReview('clear')} disabled={busyGroup !== null}>
            Reset to auto
          </button>
          <button type="button" className="linkbtn" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      )}

      {loading ? (
        <p className="hint">Loading scraped events</p>
      ) : filtered.length === 0 ? (
        <p className="hint">No events match this filter.</p>
      ) : (
        <div className="evreview__list">
          <div className="evreview__selectall" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <label>
              <input
                type="checkbox"
                checked={allPageSelected}
                onChange={(e) => toggleAllVisible(e.target.checked)}
              /> Select {paged.length} on page
            </label>
            <div className="opsmon__controls" style={{ alignItems: 'center' }}>
              <span className="hint m-0" style={{ fontVariantNumeric: 'tabular-nums' }}>
                Showing {pageStart + 1}–{Math.min(pageStart + pageSize, filtered.length)} of {filtered.length}
              </span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                aria-label="Events per page"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
              </select>
              <button type="button" disabled={safePage === 0} onClick={() => setPage(Math.max(0, safePage - 1))}>
                Prev
              </button>
              <span className="hint m-0" style={{ fontVariantNumeric: 'tabular-nums' }}>
                Page {safePage + 1} / {totalPages}
              </span>
              <button type="button" disabled={safePage >= totalPages - 1} onClick={() => setPage(Math.min(totalPages - 1, safePage + 1))}>
                Next
              </button>
            </div>
          </div>
          {paged.map((ev) => {
            const verdict = classifyVerdict(ev);
            const busy = busyGroup === ev.group || busyGroup === '__bulk__';
            return (
              <article key={ev.group} className={`evreview__item evreview__item--${verdict.tone}`}>
                <div className="evreview__head">
                  <input
                    type="checkbox"
                    checked={selected.has(ev.group)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(ev.group);
                      else next.delete(ev.group);
                      setSelected(next);
                    }}
                    aria-label={`Select ${ev.title}`}
                  />
                  <div className="grow">
                    <div className="evreview__title">
                      <strong>{decodeEntities(ev.title)}</strong>
                      <span className={`evbadge evbadge--${verdict.tone}`}>{verdict.label}</span>
                      {ev.edited.length > 0 && <span className="evbadge">Edited ({ev.edited.length})</span>}
                      {ev.category && <span className="evbadge evbadge--cat">{ev.category}</span>}
                      {(ev.disciplines ?? []).map((d) => <span key={d} className="evbadge evbadge--cat">{d}</span>)}
                      {(ev.vehicles ?? []).map((v) => <span key={v} className="evbadge">{v}</span>)}
                    </div>
                    <div className="hint">
                      {new Date(ev.startTime).toLocaleString()}
                      {ev.venueName ? ` · ${decodeEntities(ev.venueName)}` : ''}
                      {ev.locality ? ` (${ev.locality})` : ''}
                      {` · Sources: ${ev.members.map((m) => m.source).join(', ')}`}
                    </div>
                    <div className={`evreview__reason evreview__reason--${verdict.tone}`}>
                      <strong>{verdict.tone === 'ok' ? 'Acceptance / Status:' : 'Reason:'}</strong> {verdict.reason}
                      {ev.manualVet === 'approved' && ev.culled && (
                        <span> (rule note: {ev.culled})</span>
                      )}
                    </div>
                  </div>
                  <div className="evreview__actions">
                    {verdict.kind !== 'manual-approved' && (
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => void doReview(ev.group, 'approved', ev.notEvent ? `Manual override of AI reject: ${ev.notEvent}` : 'Approved by admin')}
                      >
                        Approve
                      </button>
                    )}
                    {verdict.kind !== 'manual-rejected' && (
                      <button
                        type="button"
                        className="danger"
                        disabled={busy}
                        onClick={() => {
                          setRejectTarget(ev);
                          setRejectReason(ev.manualVetReason || ev.notEvent || ev.culled || '');
                        }}
                      >
                        Reject
                      </button>
                    )}
                    {ev.manualVet && (
                      <button type="button" disabled={busy} onClick={() => void doReview(ev.group, 'clear')}>
                        Reset auto
                      </button>
                    )}
                    <button type="button" disabled={busy} onClick={() => openEditor(ev)}>
                      Edit / Inspect
                    </button>
                    <button type="button" disabled={busy} onClick={() => void doRevet(ev.group)}>
                      Re-vet AI
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
          {totalPages > 1 && (
            <div className="evreview__selectall" style={{ justifyContent: 'space-between', marginTop: 8 }}>
              <span className="hint m-0" style={{ fontVariantNumeric: 'tabular-nums' }}>
                Showing {pageStart + 1}–{Math.min(pageStart + pageSize, filtered.length)} of {filtered.length}
              </span>
              <div className="opsmon__controls" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => {
                    setPage(Math.max(0, safePage - 1));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Prev
                </button>
                <span className="hint m-0" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  Page {safePage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => {
                    setPage(Math.min(totalPages - 1, safePage + 1));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {rejectTarget && (
        <Modal label={`Reject: ${decodeEntities(rejectTarget.title)}`} onClose={() => setRejectTarget(null)}>
          <div className="evreview__modal">
            <p className="hint m-0">Pick or type why this scraped event should stay hidden from users.</p>
            <div className="chiprow">
              {REJECT_PRESETS.map((preset) => (
                <button key={preset} type="button" className="chip" onClick={() => setRejectReason(preset)}>
                  {preset}
                </button>
              ))}
            </div>
            <label className="m-0">Rejection reason</label>
            <input
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Not a shootable event / duplicate"
            />
            <div className="spotmodal__actions">
              <button
                type="button"
                className="danger"
                onClick={async () => {
                  const target = rejectTarget;
                  setRejectTarget(null);
                  await doReview(target.group, 'rejected', rejectReason || 'Rejected by admin');
                }}
              >
                Confirm reject
              </button>
              <button type="button" onClick={() => setRejectTarget(null)}>Cancel</button>
            </div>
          </div>
        </Modal>
      )}

      {editTarget && (
        <Modal label={`Inspect & Edit: ${decodeEntities(editTarget.title)}`} onClose={() => setEditTarget(null)} size="large" className="evreview__modalbox">
          <div className="evreview__modal">
            <div className="evreview__compare">
              <div>
                <strong>Shown vs Raw Scraped</strong>
                {editTarget.rawTitle && (
                  <p className="hint">Raw title: <code>{editTarget.rawTitle}</code></p>
                )}
                {editTarget.rawDescription && (
                  <details>
                    <summary>Raw scraped description</summary>
                    <p className="hint">{editTarget.rawDescription}</p>
                  </details>
                )}
                {editTarget.enriched && Object.keys(editTarget.enriched).length > 0 && (
                  <p className="hint">
                    AI/Flyer fields: {Object.entries(editTarget.enriched).map(([k, by]) => `${k} (${by})`).join(', ')}
                  </p>
                )}
              </div>
              <div className="spotmodal__actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => void doReview(editTarget.group, 'approved', 'Approved from editor').then(() => setEditTarget(null))}
                >
                  Approve & Publish
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    const target = editTarget;
                    setEditTarget(null);
                    setRejectTarget(target);
                    setRejectReason(target.manualVetReason || target.notEvent || target.culled || '');
                  }}
                >
                  Reject…
                </button>
              </div>
            </div>

            <div className="eventadmin__fields">
              {EDIT_FIELDS.map((f) => {
                const isEdited = editTarget.edited.includes(f.key);
                return (
                  <label key={f.key} className="eventadmin__field">
                    <span>
                      {f.label}
                      {isEdited && <span className="eventadmin__tag">edited</span>}
                      {isEdited && (
                        <button type="button" className="linkbtn" onClick={() => void revertField(f.key)}>
                          Revert
                        </button>
                      )}
                    </span>
                    {f.type === 'textarea' ? (
                      <textarea rows={4} value={draft[f.key] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))} />
                    ) : (
                      <input
                        type={f.type ?? 'text'}
                        min={f.type === 'number' ? 0 : undefined}
                        max={f.type === 'number' ? 100 : undefined}
                        value={draft[f.key] ?? ''}
                        onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                      />
                    )}
                  </label>
                );
              })}
            </div>

            <div className="spotmodal__actions">
              <button type="button" className="primary" onClick={() => void saveEdit()} disabled={busyGroup !== null}>
                Save edits
              </button>
              <button type="button" onClick={() => setEditTarget(null)}>Close</button>
            </div>

            <div>
              <strong>Scraped source listings ({editTarget.members.length})</strong>
              <ul className="eventadmin__members">
                {editTarget.members.map((m) => (
                  <li key={m.id}>
                    <span className="badge">{m.source}</span>
                    <span className="grow">
                      {decodeEntities(m.title)}{' '}
                      {m.url && <a href={m.url} target="_blank" rel="noreferrer">source ↗</a>}
                    </span>
                    {m.parent ? (
                      <span className="eventadmin__tag">primary</span>
                    ) : editTarget.members.length > 1 ? (
                      <button
                        type="button"
                        className="linkbtn"
                        onClick={() => void api.setEventParent(editTarget.group, m.id).then(load)}
                      >
                        Make primary
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {editTarget.manual && (
                <button
                  type="button"
                  onClick={() => void api.unmergeEvent(editTarget.group).then(load)}
                >
                  Split merged listings
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
