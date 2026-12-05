import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CommonsResponse, type LightSummary, type Place, type Spot, type SpotLightSummary, type SpotShootPlan, type User } from '../api.js';
import { alignments, goodNow, nextGoodWindow, PHASE_COLOR, PHASE_LABEL, phaseAt } from '../map/sun.js';
import { hhmm, useMapTime, ymd } from '../time.js';
import DayStrip from '../components/DayStrip.js';
import { GoodTimesChips } from '../components/GoodTimesEditor.js';
import LocationAiCard, { LocationAiBadges } from '../components/LocationAiCard.js';
import Modal from '../components/Modal.js';
import { formatAlignment } from '../components/SpotPanel.js';
import { Activity, MapPin, Moon, Sun, Sunrise, Sunset, UiIcon } from '../components/UiIcon.js';

type SortMode = 'good' | 'name' | 'updated';

function fmtIsoTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : hhmm(d);
}

function fmtIsoDayTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${hhmm(d)}`;
}

/**
 * First-class Spots browser built directly over PhotoScout's REST & Lighting APIs.
 * Surfaces live time-of-day light status, sunrise/sunset timing, good-now filtering,
 * and per-spot API-backed lighting & ranked shoot windows.
 */
export default function Spots({ user }: { user: User | null }) {
  const { time, live, setTime, goLive } = useMapTime();
  const [spots, setSpots] = useState<Spot[] | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [home, setHome] = useState<{ lat: number; lng: number; name: string } | null>(null);
  const [homeLight, setHomeLight] = useState<LightSummary | null>(null);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [placeId, setPlaceId] = useState('');
  const [tag, setTag] = useState('');
  const [goodOnly, setGoodOnly] = useState(false);
  const [sort, setSort] = useState<SortMode>('good');

  // Detail modal powered directly by GET /api/spots/:id/light & /api/spots/:id/shoot-plan
  const [openSpot, setOpenSpot] = useState<Spot | null>(null);
  const [spotLight, setSpotLight] = useState<SpotLightSummary | null>(null);
  const [spotPlan, setSpotPlan] = useState<SpotShootPlan | null>(null);
  const [spotCommons, setSpotCommons] = useState<CommonsResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const reloadSpots = async () => {
    const s = await api.spots();
    setSpots(s);
    setOpenSpot((cur) => (cur ? s.find((item) => item.id === cur.id) ?? cur : null));
  };

  const canEditOpenSpot = Boolean(
    user && openSpot && (user.role === 'admin' || user.id === openSpot.ownerId),
  );

  /** Make a Commons reference photo the spot's card cover. */
  const useCommonsCover = async (url: string) => {
    if (!openSpot) return;
    try {
      const updated = await api.updateSpot(openSpot.id, { coverImageUrl: url });
      setSpots((cur) => (cur ?? []).map((s) => (s.id === updated.id ? updated : s)));
      setOpenSpot(updated);
    } catch (err) {
      setDetailError((err as Error).message);
    }
  };

  useEffect(() => {
    let alive = true;
    Promise.all([api.spots(), api.places(), api.settings().catch(() => null)])
      .then(([s, p, cfg]) => {
        if (!alive) return;
        setSpots(s);
        setPlaces(p);
        if (cfg?.home) setHome({ lat: cfg.home.lat, lng: cfg.home.lng, name: cfg.home.name });
        else if (s[0]) setHome({ lat: s[0].lat, lng: s[0].lng, name: s[0].name });
      })
      .catch((err) => {
        if (alive) setError((err as Error).message);
      });
    return () => { alive = false; };
  }, []);

  const dayStr = ymd(time);
  const minuteBucket = Math.floor(time.getTime() / 60_000);
  useEffect(() => {
    if (!home) return;
    let alive = true;
    api.light(home.lat, home.lng, { at: new Date(minuteBucket * 60_000).toISOString(), date: dayStr })
      .then((res) => { if (alive) setHomeLight(res); })
      .catch(() => {});
    return () => { alive = false; };
  }, [home?.lat, home?.lng, dayStr, minuteBucket]);

  useEffect(() => {
    if (!openSpot) {
      setSpotLight(null);
      setSpotPlan(null);
      setSpotCommons(null);
      setDetailError('');
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError('');
    Promise.all([
      api.spotLight(openSpot.id, { at: time.toISOString(), date: dayStr, days: 7, alignments: 5 }),
      api.spotShootPlan(openSpot.id, { from: time.toISOString(), days: 7, limit: 8, weather: !!user }),
      // Reference photos are decorative: a failure must not fail the whole modal.
      api.spotCommons(openSpot.id).catch(() => null),
    ])
      .then(([light, plan, commons]) => {
        if (!alive) return;
        setSpotLight(light);
        setSpotPlan(plan);
        setSpotCommons(commons);
      })
      .catch((err) => {
        if (alive) setDetailError((err as Error).message);
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => { alive = false; };
  }, [openSpot?.id, dayStr, user]);

  const placeById = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of spots ?? []) {
      for (const t of s.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [spots]);

  const filtered = useMemo(() => {
    const list = spots ?? [];
    const q = search.trim().toLowerCase();
    const out = list.filter((s) => {
      if (placeId && s.placeId !== placeId) return false;
      if (tag && !s.tags.includes(tag)) return false;
      if (goodOnly && !goodNow(s, time)) return false;
      if (q) {
        const placeName = s.placeId ? (placeById.get(s.placeId)?.name ?? '') : '';
        const hay = `${s.name} ${s.notes} ${placeName} ${s.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...out].sort((a, b) => {
      if (sort === 'good') {
        const ga = goodNow(a, time) ? 1 : 0;
        const gb = goodNow(b, time) ? 1 : 0;
        if (ga !== gb) return gb - ga;
        return a.name.localeCompare(b.name);
      }
      if (sort === 'updated') return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      return a.name.localeCompare(b.name);
    });
  }, [spots, placeId, tag, goodOnly, search, sort, time, placeById]);

  const goodCount = useMemo(() => (spots ?? []).filter((s) => goodNow(s, time)).length, [spots, time]);

  return (
    <div className="page spots-page">
      <div className="spots-head">
        <div>
          <h1 className="m-0">Spots</h1>
          <p className="hint m-0">
            {spots ? `${spots.length} spot${spots.length === 1 ? '' : 's'}` : 'Loading spots'}
            {places.length > 0 ? ` across ${places.length} place${places.length === 1 ? '' : 's'}` : ''}
            {goodCount > 0 ? ` · ${goodCount} good right now` : ''}
          </p>
        </div>
        <div className="spots-head__actions">
          <Link className="button" to="/">Open Map</Link>
          <Link className="button primary" to="/plan">Plan a shoot</Link>
        </div>
      </div>

      {/* Live time-of-day light strip backed by GET /api/light */}
      <section className="light-banner" aria-label="Time of day lighting">
        <div className="light-banner__time">
          <input
            type="date"
            value={dayStr}
            aria-label="Lighting date"
            onChange={(e) => {
              if (!e.target.value) return;
              const [y, m, d] = e.target.value.split('-').map(Number);
              setTime(new Date(y, m - 1, d, time.getHours(), time.getMinutes()));
            }}
          />
          <button type="button" className={live ? 'primary' : ''} onClick={goLive}>
            {live ? <><UiIcon icon={Activity} size={14} /> Live</> : 'Now'}
          </button>
          <strong>{hhmm(time)}</strong>
        </div>
        {homeLight && (
          <div className="light-banner__info">
            <span className="timebar__phase" style={{ borderColor: PHASE_COLOR[homeLight.phase as keyof typeof PHASE_COLOR] ?? 'var(--accent)' }}>
              {homeLight.phaseLabel}
            </span>
            <span>
              <UiIcon icon={Sun} size={14} /> {Math.round(homeLight.sun.azimuthDeg)}° / {homeLight.sun.altitudeDeg.toFixed(1)}°
            </span>
            {homeLight.sunriseSunset.sunrise && (
              <span><UiIcon icon={Sunrise} size={14} /> Sunrise {fmtIsoTime(homeLight.sunriseSunset.sunrise.time)}</span>
            )}
            {homeLight.sunriseSunset.sunset && (
              <span><UiIcon icon={Sunset} size={14} /> Sunset {fmtIsoTime(homeLight.sunriseSunset.sunset.time)}</span>
            )}
            <span><UiIcon icon={Moon} size={14} /> {homeLight.moonPhase.name} ({Math.round(homeLight.moonPhase.fraction * 100)}%)</span>
          </div>
        )}
      </section>

      {/* Filters */}
      <div className="spots-filters">
        <input
          type="search"
          value={search}
          placeholder="Search spots, places, tags…"
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search spots"
        />
        <select value={placeId} onChange={(e) => setPlaceId(e.target.value)} aria-label="Filter by place">
          <option value="">All places</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        {allTags.length > 0 && (
          <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Filter by tag">
            <option value="">All tags</option>
            {allTags.map(([t, n]) => (
              <option key={t} value={t}>#{t} ({n})</option>
            ))}
          </select>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)} aria-label="Sort spots">
          <option value="good">Good now first</option>
          <option value="name">Name (A–Z)</option>
          <option value="updated">Recently updated</option>
        </select>
        <button type="button" className={`chip${goodOnly ? ' active' : ''}`} onClick={() => setGoodOnly(!goodOnly)}>
          Good now ({goodCount})
        </button>
      </div>

      {error && <p className="status-line error">{error}</p>}
      {spots && filtered.length === 0 && (
        <div className="empty">
          {spots.length === 0
            ? 'No spots saved. Add one from the map.'
            : 'No spots match those filters.'}
        </div>
      )}

      <div className="spots-grid">
        {filtered.map((s) => {
          const good = goodNow(s, time);
          const phase = phaseAt(time, s.lat, s.lng);
          const place = s.placeId ? placeById.get(s.placeId) : undefined;
          const nextWin = !good ? nextGoodWindow(s, time, 7) : null;
          const nextAlign = s.facingDeg != null ? alignments(s, time, 180, 1)[0] : undefined;
          const cover = s.coverThumbUrl || s.coverImageUrl;
          return (
            <article key={s.id} className="spotcard spots-card">
              <div className="spots-card__thumb" onClick={() => setOpenSpot(s)}>
                {cover
                  ? <img src={cover} alt={s.name} loading="lazy" referrerPolicy="no-referrer" />
                  : <span className="spots-card__noimg" aria-hidden="true"><UiIcon icon={MapPin} size={20} /></span>}
                <span className="spots-card__phase" style={{ borderColor: PHASE_COLOR[phase] }}>
                  {PHASE_LABEL[phase]}
                </span>
                {good && <span className="badge-good spots-card__good">Good now</span>}
              </div>
              <div className="spots-card__body">
                <div className="spots-card__title-row">
                  <h3 className="m-0">
                    <button type="button" className="linklike" onClick={() => setOpenSpot(s)}>{s.name}</button>
                  </h3>
                  <span className="hint">{s.visibility}</span>
                </div>
                <p className="hint m-0">
                  {place ? <><Link to={`/places/${place.id}`}>{place.name}</Link> · </> : ''}
                  {s.facingDeg != null ? `Facing ${Math.round(s.facingDeg)}°` : 'No facing set'}
                </p>
                {s.notes && <p className="spots-card__notes">{s.notes}</p>}
                <DayStrip lat={s.lat} lng={s.lng} time={time} />
                {nextWin && (
                  <p className="hint m-0">
                    Next good: <strong>{PHASE_LABEL[nextWin.phase]}</strong> {nextWin.start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} {hhmm(nextWin.start)}–{hhmm(nextWin.end)}
                  </p>
                )}
                {nextAlign && (
                  <p className="hint m-0">Next alignment: {formatAlignment(nextAlign)}</p>
                )}
                {s.tags.length > 0 && (
                  <div className="chiprow">
                    {s.tags.slice(0, 5).map((t) => (
                      <button key={t} type="button" className="chip" onClick={() => setTag(tag === t ? '' : t)}>#{t}</button>
                    ))}
                  </div>
                )}
                <GoodTimesChips value={s.goodTimes} />
                {s.aiEnrichment && <LocationAiBadges ai={s.aiEnrichment} />}
                <div className="spots-card__actions">
                  <button type="button" className="primary" onClick={() => setOpenSpot(s)}>Light & windows</button>
                  <Link className="button" to={`/?spot=${encodeURIComponent(s.id)}`}>Map</Link>
                  <Link className="button" to={`/plan?spot=${encodeURIComponent(s.id)}`}>Plan shoot</Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {openSpot && (
        <Modal label={openSpot.name} onClose={() => setOpenSpot(null)}>
          <div className="spotmodal">
            <div className="spotmodal__head">
              <div>
                <h2 className="m-0">{openSpot.name}</h2>
                <p className="hint m-0">
                  {openSpot.lat.toFixed(5)}, {openSpot.lng.toFixed(5)}
                  {openSpot.facingDeg != null ? ` · Facing ${Math.round(openSpot.facingDeg)}°` : ''}
                </p>
              </div>
              <div className="spots-card__actions">
                <Link className="button" to={`/?spot=${encodeURIComponent(openSpot.id)}`}>Show on map</Link>
                <Link className="button primary" to={`/plan?spot=${encodeURIComponent(openSpot.id)}`}>Plan shoot</Link>
              </div>
            </div>
            {openSpot.notes && <p>{openSpot.notes}</p>}
            <LocationAiCard
              kind="spot"
              id={openSpot.id}
              initial={openSpot.aiEnrichment}
              canApply={Boolean(user && (user.id === openSpot.ownerId || user.role === 'admin'))}
              onApplied={reloadSpots}
              onEnriched={() => { void reloadSpots(); }}
            />
            {spotCommons && spotCommons.images.some((c) => c.thumbUrl) && (
              <div className="spotmodal__section">
                <h4>Reference photos from Commons</h4>
                {spotCommons.stats?.summary && <p className="hint">{spotCommons.stats.summary}</p>}
                <div className="photos__grid">
                  {spotCommons.images.filter((c) => c.thumbUrl).map((c) => (
                    <div className="commons-photo" key={c.pageUrl}>
                      <a href={c.pageUrl} target="_blank" rel="noreferrer" title={c.title}>
                        <img src={c.thumbUrl!} alt={c.title} loading="lazy" referrerPolicy="no-referrer" />
                      </a>
                      {canEditOpenSpot && (
                        c.thumbUrl === openSpot.coverImageUrl ? (
                          <span className="commons-photo__cover is-cover">Cover</span>
                        ) : (
                          <button
                            type="button"
                            className="commons-photo__cover"
                            onClick={() => void useCommonsCover(c.thumbUrl!)}
                          >
                            Use as cover
                          </button>
                        )
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <DayStrip lat={openSpot.lat} lng={openSpot.lng} time={time} />
            {detailLoading && <p className="hint">Loading lighting & shoot windows</p>}
            {detailError && <p className="status-line error">{detailError}</p>}
            {spotLight && (
              <div className="spotmodal__section">
                <h4>Time of day ({spotLight.date})</h4>
                <div className="chiprow">
                  <span className="chip">Phase: {spotLight.phaseLabel}</span>
                  <span className="chip">Sun: {Math.round(spotLight.sun.azimuthDeg)}° / {spotLight.sun.altitudeDeg.toFixed(1)}°</span>
                  {spotLight.sunriseSunset.sunrise && <span className="chip"><UiIcon icon={Sunrise} size={14} /> {fmtIsoTime(spotLight.sunriseSunset.sunrise.time)} ({Math.round(spotLight.sunriseSunset.sunrise.azimuthDeg)}°)</span>}
                  {spotLight.sunriseSunset.sunset && <span className="chip"><UiIcon icon={Sunset} size={14} /> {fmtIsoTime(spotLight.sunriseSunset.sunset.time)} ({Math.round(spotLight.sunriseSunset.sunset.azimuthDeg)}°)</span>}
                  <span className="chip"><UiIcon icon={Moon} size={14} /> {spotLight.moonPhase.name}</span>
                </div>
                {spotLight.alignments.length > 0 && (
                  <>
                    <h4>Upcoming alignments</h4>
                    <ul className="plainlist">
                      {spotLight.alignments.map((a) => (
                        <li key={`${a.body}-${a.start}`}>
                          <UiIcon icon={a.body === 'sun' ? Sun : Moon} size={14} /> {a.body === 'sun' ? 'Sun' : 'Moon'} {fmtIsoDayTime(a.start)}–{fmtIsoTime(a.end)} · {Math.round(a.azimuthDeg)}° (alt {a.altitudeDeg.toFixed(1)}°)
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            {spotPlan && (
              <div className="spotmodal__section">
                <h4>Top shoot windows (next {spotPlan.days} days)</h4>
                {spotPlan.windows.length === 0 ? (
                  <p className="hint">No matching shoot windows found in the next {spotPlan.days} days.</p>
                ) : (
                  <ul className="plainlist">
                    {spotPlan.windows.map((w) => (
                      <li key={`${w.phase}-${w.start}`} className="spotmodal__win">
                        <strong>{w.score}/100</strong> · {w.phaseLabel} · {fmtIsoDayTime(w.start)}–{fmtIsoTime(w.end)}
                        <div className="hint">{w.reasons.join(' · ')}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
