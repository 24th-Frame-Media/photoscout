import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, MarineData, Plane, Route, Settings, Shoot, ShootInput, Spot, TrainPass, User } from '../api.js';
import { destination, haversineKm } from '../map/geo.js';
import { Alignment, alignments, moonPhase, nextGoodWindow, PHASE_LABEL, Phase, phaseAt, sunriseSunset } from '../map/sun.js';
import { hhmm, hhmm24, ymd } from '../time.js';
import DayStrip from '../components/DayStrip.js';
import ViewPreview from '../components/ViewPreview.js';
import { bestWindows, buildingShadeAt, lightTimeline, sunLeavesAt, WINDOW_LABEL, type ShadeTest, type Step, type WindowKind } from '../map/shootPlan.js';
import { terrainShadeForPoint } from '../map/demPoint.js';
import type { Footprint } from '../map/shadows.js';
import { CRITERIA, DEFAULT_CRITERIA, parseCriteria, railDistanceKm, recommend, weatherAt, type Criterion, type Recommendation, type WeatherHour, type WeatherResponse } from '../map/recommend.js';
import { fetchWeather, fetchMarine, formatMarineDay, type PlanWeatherResponse } from './planWeather.js';
import { burnScore, hourAt } from '../map/weather.js';
import { milkyWayWindows } from '../map/galaxy.js';
import { MAP_CENTRE_KEY } from './MapPage.js';
import SunBearingPlanner from '../components/SunBearingPlanner.js';
import { routePlanAnchor } from '../map/routeGeometry.js';
import { Moon, Plane as PlaneIcon, Sun, UiIcon } from '../components/UiIcon.js';
import { useShoots } from '../useShoots.js';
import ShootDialog from '../components/ShootDialog.js';
import '../plan.css';

const ALIGN_BONUS_H = 12;
const CROWD_LOOKUP_CAP = 50; // ponytail: one Event Scout lookup per spot; fine at personal-app scale, cap avoids hammering it on a big radius
const CRITERIA_KEY = 'plan:criteria';
const RAIL_NEAR_KM = 1;
const OVERHEAD_KM = 5;
const TRAIN_WINDOW_MIN = 10;
const LIGHT_COLOR = { sun: '#f5c542', shade: '#4a5068', night: '#05070f' } as const;
const WINDOW_COLOR: Record<WindowKind, string> = { 'golden-sun': '#f5a623', 'even-shade': '#8fa3c8' };
type Tab = 'rec' | 'day' | 'trains';
const TABS: { key: Tab; label: string }[] = [
  { key: 'rec', label: 'Best times' }, { key: 'day', label: 'The day' }, { key: 'trains', label: 'Trains & planes' },
];

const horizonCache = new Map<string, Promise<PlanWeatherResponse | null>>();
function getHorizonWeather(lat: number, lng: number): Promise<PlanWeatherResponse | null> {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  let p = horizonCache.get(key);
  if (!p) {
    p = fetchWeather(lat, lng, 16).catch(() => null);
    horizonCache.set(key, p);
  }
  return p;
}

interface Row { spot: Spot; km: number; good: { start: Date; end: Date; phase: Phase } | null; align: Alignment | null; score: number }

/** A busier-than-typical venue near the spot pushes it later in the ranking (score is "hours until", lower is better). */
function crowdPenaltyHours(crowdScore: number | undefined): number {
  return crowdScore == null ? 0 : crowdScore * 12;
}
function readCentre(): { lat: number; lng: number } | null {
  try { return JSON.parse(localStorage.getItem(MAP_CENTRE_KEY) ?? 'null'); } catch { return null; }
}
function storedCriteria(): Criterion[] | null {
  try { return parseCriteria(localStorage.getItem(CRITERIA_KEY)); } catch { return null; }
}
const dayLabel = (d: Date) => d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const when = (d: Date) => `${dayLabel(d)} ${hhmm(d)}`;
const parseYmd = (s: string | null) => { const [y, m, d] = (s ?? '').split('-').map(Number); return y && m && d ? new Date(y, m - 1, d) : null; };
const localIso = (d: Date) => `${ymd(d)}T${hhmm24(d)}`;
const parseLocal = (s: string | null) => { if (!s) return null; const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; };
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const trainLabel = (p: TrainPass) => p.route || p.headsign || 'Train';
/** OSM tile containing the point at zoom z, for the print thumbnail. */
function tileUrl(lat: number, lng: number, z = 15) {
  const n = 2 ** z, x = Math.floor(((lng + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180, y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}
const CONF_COLOR = { high: 'var(--green)', medium: 'var(--accent)', low: 'var(--red)' } as const;

/** What a shoot inherits from a target and one recommendation window. A route has no spot id. */
function shootSeed(plan: Spot, start: Date, end: Date, spotId: string | null): Partial<Shoot> {
  return {
    title: `Shoot: ${plan.name}`,
    spotId,
    spotName: plan.name,
    lat: plan.lat,
    lng: plan.lng,
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    status: 'planned',
  };
}

/** Per-hour cloud / rain / wind strip across one local day. */
function WeatherStrip({ hourly, day }: { hourly: WeatherHour[]; day: Date }) {
  const hours = Array.from({ length: 24 }, (_, h) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h));
  const ws = hours.map((t) => weatherAt(hourly, t));
  if (!ws.some(Boolean)) return <p className="hint">No forecast for this day.</p>;
  return (
    <div className="wxstrip" aria-label="Hourly cloud, rain and wind">
      {ws.map((w, h) => (
        <div key={h} className="wxstrip__cell" title={w ? `${h % 12 || 12}${h < 12 ? 'am' : 'pm'} · ${Math.round(w.cloudPct)}% cloud · ${Math.round(w.precipProbPct)}% rain · ${Math.round(w.windKmh)} km/h` : 'no data'}>
          <div className="wxstrip__cloud" style={{ opacity: w ? 0.1 + (w.cloudPct / 100) * 0.9 : 0 }} />
          <div className="wxstrip__rain"><div style={{ height: `${w ? w.precipProbPct : 0}%` }} /></div>
          <div className="wxstrip__wind">{w ? Math.round(w.windKmh) : ''}</div>
          {h % 3 === 0 && <div className="wxstrip__h">{h}</div>}
        </div>
      ))}
    </div>
  );
}

function LightStrip({ steps, day }: { steps: Step[]; day: Date }) {
  const windows = bestWindows(steps);
  const dayStart = startOfDay(day).getTime();
  const pct = (t: number) => `${((t - dayStart) / 86_400_000) * 100}%`;
  return (
    <>
      <div className="daystrip__row" aria-label="Sun and shade at the spot">
        {steps.map((s) => (
          <div key={s.t.getTime()} className="daystrip__band" style={{ left: pct(s.t.getTime()), width: pct(dayStart + 10 * 60_000), background: LIGHT_COLOR[s.light] }}
            title={`${hhmm(s.t)} ${s.light}${s.terrain ? ' (terrain)' : s.buildings ? ' (buildings)' : ''}`} />
        ))}
      </div>
      <div className="daystrip__row daystrip__row--moon" aria-label="Best windows">
        {windows.map((w) => (
          <div key={w.start.getTime()} className="daystrip__band" style={{ left: pct(w.start.getTime()), width: pct(dayStart + w.end.getTime() - w.start.getTime()), background: WINDOW_COLOR[w.kind] }} />
        ))}
      </div>
      {windows.length ? (
        <ul className="plainlist shootday__windows">
          {windows.map((w) => <li key={w.start.getTime()}><strong>{WINDOW_LABEL[w.kind]}</strong> · {hhmm(w.start)}–{hhmm(w.end)}</li>)}
        </ul>
      ) : <p className="hint">No golden-hour sun or daytime shade at the spot on this day.</p>}
    </>
  );
}

function dayWeatherSummary(hourly: WeatherHour[] | null, day: Date): string | null {
  if (!hourly) return null;
  const hours = Array.from({ length: 24 }, (_, h) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h));
  const ws = hours.map((t) => weatherAt(hourly, t)).filter(Boolean) as WeatherHour[];
  if (!ws.length) return null;
  const avgCloud = Math.round(ws.reduce((acc, w) => acc + w.cloudPct, 0) / ws.length);
  const maxRain = Math.round(Math.max(...ws.map((w) => w.precipProbPct)));
  const temps = ws.map((w) => w.tempC);
  const minTemp = Math.round(Math.min(...temps));
  const maxTemp = Math.round(Math.max(...temps));
  const tempStr = minTemp === maxTemp ? `${maxTemp}°C` : `${minTemp}–${maxTemp}°C`;
  return `${avgCloud}% cloud · ${maxRain}% rain · ${tempStr}`;
}

export default function PlanShoot({ user }: { user: User | null }) {
  const [params, setParams] = useSearchParams();
  const set = (patch: Record<string, string | null>) => setParams((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) if (v == null) n.delete(k); else n.set(k, v);
    return n;
  }, { replace: true });

  const today = startOfDay(new Date());
  const fromDay = parseYmd(params.get('from')) ?? today;
  const days = Math.min(14, Math.max(1, Number(params.get('days')) || 7));
  const rangeEnd = addDays(fromDay, days);
  const rawTab = params.get('tab');
  const tab: Tab = rawTab === 'weather' ? 'day' : rawTab === 'spots' ? 'rec' : (TABS.find((t) => t.key === rawTab)?.key ?? 'rec');
  const criteria = parseCriteria(params.get('crit')) ?? storedCriteria() ?? DEFAULT_CRITERIA;
  const selected = parseLocal(params.get('at'));

  const [settings, setSettings] = useState<Settings | null>(null);
  const [from, setFrom] = useState<'home' | 'map'>('home');
  const [radiusKm, setRadiusKm] = useState(50);
  const [spots, setSpots] = useState<Spot[] | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [crowdScores, setCrowdScores] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const [spotQuery, setSpotQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(() => params.get('tab') === 'spots');

  // --- scheduling ----------------------------------------------------------------------
  const shootRange = useMemo(() => ({ from: fromDay.toISOString(), to: rangeEnd.toISOString() }), [fromDay.getTime(), rangeEnd.getTime()]);
  const { shoots, create, update, remove, reload, error: shootsError } = useShoots(user, shootRange);
  const [shootDialog, setShootDialog] = useState<{ initial: Partial<Shoot>; shoot?: Shoot } | null>(null);
  const [added, setAdded] = useState<{ date: string } | null>(null);
  const handledShootParam = useRef<string | null>(null);

  useEffect(() => {
    if (params.get('tab') === 'spots') {
      setBrowseOpen(true);
    }
  }, [params.get('tab')]);

  const toggleBrowse = () => {
    setBrowseOpen((o) => {
      const next = !o;
      if (!next && params.get('tab') === 'spots') {
        set({ tab: 'rec' });
      }
      return next;
    });
  };

  useEffect(() => { api.settings().then(setSettings).catch((err) => setError((err as Error).message)); }, []);
  useEffect(() => { api.routes().then(setRoutes).catch(() => {}); }, []);
  const origin = from === 'map' ? readCentre() ?? settings?.home : settings?.home;

  // Every readable spot, once. The "Within N km" slider only narrows the browse table below;
  // fetching with `near`/`radiusKm` used to hide distant spots from Target entirely.
  useEffect(() => {
    api.spots().then(setSpots).catch((err) => setError((err as Error).message));
  }, []);

  useEffect(() => {
    if (!spots) return;
    for (const spot of spots.slice(0, CROWD_LOOKUP_CAP)) {
      api.spotNearby(spot.id).then((r) => {
        if (r.crowd?.score != null) setCrowdScores((prev) => ({ ...prev, [spot.id]: r.crowd!.score! }));
      }).catch(() => {});
    }
  }, [spots]);

  const rows = useMemo(() => {
    if (!spots) return [];
    const now = new Date();
    return spots.map((spot): Row => {
      const good = nextGoodWindow(spot, now, days);
      const align = alignments(spot, now, days, 1)[0] ?? null;
      const first = [good?.start, align?.start].filter(Boolean).sort((a, b) => a!.getTime() - b!.getTime())[0];
      const hours = first ? (first.getTime() - now.getTime()) / 3_600_000 : 1e6;
      return { spot, km: origin ? haversineKm(origin.lat, origin.lng, spot.lat, spot.lng) : Number.NaN, good, align, score: hours - (align ? ALIGN_BONUS_H : 0) + crowdPenaltyHours(crowdScores[spot.id]) };
    }).sort((a, b) => a.score - b.score);
  }, [spots, origin?.lat, origin?.lng, crowdScores, days]);

  /** Default target: closest readable spot, so a lone far-away spot still gets picked. */
  const nearest = useMemo(() => rows.reduce<Row | null>((best, r) => (!best || r.km < best.km ? r : best), null), [rows]);

  const [linkedSpot, setLinkedSpot] = useState<Spot | null>(null);
  const spotId = params.get('spot');
  const routeId = params.get('route');
  useEffect(() => {
    if (spotId && spots && !spots.some((s) => s.id === spotId)) api.spot(spotId).then(setLinkedSpot).catch(() => {});
  }, [spotId, spots]);
  const planRoute = routeId ? routes.find((r) => r.id === routeId) ?? null : null;
  const routeAnchor = planRoute ? routePlanAnchor(planRoute.vertices, planRoute.staging) : null;
  const routePlan = planRoute && routeAnchor ? { id: planRoute.id, name: planRoute.name, lat: routeAnchor.lat, lng: routeAnchor.lng, facingDeg: null, notes: planRoute.notes } as Spot : null;
  const plan = routePlan ?? (routeId ? null : spots?.find((s) => s.id === spotId) ?? (linkedSpot?.id === spotId ? linkedSpot : null) ?? nearest?.spot ?? null);

  /** This target's shoots in the visible range, for the compact schedule list. */
  const planShoots = useMemo(() => {
    if (!plan) return [];
    return shoots
      .filter((s) => (s.spotId ? s.spotId === plan.id : s.spotName === plan.name))
      .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  }, [shoots, plan?.id, plan?.name]);

  // --- per-spot data -------------------------------------------------------------------
  const [terrain, setTerrain] = useState<ShadeTest | null | 'loading'>('loading');
  const [buildings, setBuildings] = useState<ShadeTest | null | 'loading'>('loading');
  const [buildingsErr, setBuildingsErr] = useState('');
  const [weather, setWeather] = useState<PlanWeatherResponse | null | 'loading'>('loading');
  const [weatherErr, setWeatherErr] = useState('');
  const [marine, setMarine] = useState<MarineData | null | 'loading'>('loading');
  const [passes, setPasses] = useState<{ configured: boolean; passes: TrainPass[] } | null>(null);
  const [rail, setRail] = useState<GeoJSON.FeatureCollection | null>(null);
  const [planes, setPlanes] = useState<{ p: Plane; km: number }[] | null | 'error'>(null);

  useEffect(() => { api.rail().then(setRail).catch(() => setRail(null)); }, []);
  useEffect(() => {
    if (!plan) return;
    let live = true;
    setTerrain('loading'); setBuildings('loading'); setBuildingsErr('');
    terrainShadeForPoint(plan.lat, plan.lng).then((t) => live && setTerrain(() => t)).catch(() => live && setTerrain(null));
    api.buildings(plan.lat, plan.lng).then((fc) => live && setBuildings(() => buildingShadeAt(fc.features as Footprint[], plan.lng, plan.lat)))
      .catch((err) => { if (live) { setBuildings(null); setBuildingsErr((err as Error).message); } });
    return () => { live = false; };
  }, [plan?.id]);
  useEffect(() => {
    if (!plan) return;
    let live = true;
    setWeather('loading'); setWeatherErr('');
    fetchWeather(plan.lat, plan.lng, 16).then((w) => live && setWeather(w)).catch((err) => { if (live) { setWeather(null); setWeatherErr((err as Error).message); } });
    return () => { live = false; };
  }, [plan?.id]);
  useEffect(() => {
    if (!plan) return;
    let live = true;
    setMarine('loading');
    fetchMarine(plan.lat, plan.lng).then((m) => live && setMarine(m)).catch(() => live && setMarine(null));
    return () => { live = false; };
  }, [plan?.id]);
  const trainHours = Math.min(14 * 24, Math.max(1, Math.ceil((rangeEnd.getTime() - Date.now()) / 3_600_000)));
  useEffect(() => {
    if (!plan) return;
    setPasses(null);
    if (routeId) { setPasses({ configured: false, passes: [] }); return; }
    api.spotTrains(plan.id, trainHours).then(setPasses).catch(() => setPasses({ configured: false, passes: [] }));
  }, [plan?.id, trainHours]);
  const loadPlanes = () => {
    if (!plan) return;
    setPlanes(null);
    api.planes(plan.lat, plan.lng, 5).then((ps) => setPlanes(ps.map((p) => ({ p, km: haversineKm(plan.lat, plan.lng, p.lat, p.lon) }))
      .filter((x) => x.km <= OVERHEAD_KM).sort((a, b) => a.km - b.km))).catch(() => setPlanes('error'));
  };
  useEffect(loadPlanes, [plan?.id]);

  const shadeReady = terrain !== 'loading' && buildings !== 'loading';
  const steps = useMemo(() => {
    if (!plan || !shadeReady) return [] as Step[];
    const shade = { terrain: terrain as ShadeTest | null, buildings: buildings as ShadeTest | null };
    return Array.from({ length: days }, (_, i) => lightTimeline(addDays(fromDay, i), plan.lat, plan.lng, shade)).flat();
  }, [plan?.id, shadeReady, terrain, buildings, fromDay.getTime(), days]);

  const trainPasses = useMemo(() => (passes?.passes ?? []).map((p) => ({ at: new Date(p.at), label: trainLabel(p), raw: p }))
    .filter((p) => p.at >= fromDay && p.at < rangeEnd), [passes, fromDay.getTime(), rangeEnd.getTime()]);
  const railKm = plan ? railDistanceKm(rail, plan.lat, plan.lng) : Infinity;
  const trainAvailable = (passes?.configured ?? false) && (railKm <= RAIL_NEAR_KM || trainPasses.length > 0);
  const aligns = useMemo(() => plan ? alignments(plan, fromDay, days, 60).map((a) => ({ start: a.start, end: a.end, label: `${a.body === 'sun' ? 'Sun' : 'Moon'} lines up (${Math.round(a.azimuth)}°)` })) : [],
    [plan?.id, fromDay.getTime(), days]);
  const hourly = weather && weather !== 'loading' ? weather.hourly : null;
  const planeCount = Array.isArray(planes) ? planes.length : null;

  const mwWindows = useMemo(() => {
    if (!plan) return [];
    return Array.from({ length: days }, (_, i) => milkyWayWindows(addDays(fromDay, i), plan.lat, plan.lng)).flat();
  }, [plan?.id, plan?.lat, plan?.lng, fromDay.getTime(), days]);

  const effective = criteria.filter((c) => (c !== 'train' || trainAvailable) && (c !== 'align' || plan?.facingDeg != null));
  const recs: Recommendation[] = useMemo(() => shadeReady && steps.length
    ? recommend({ slots: steps, criteria: effective, weather: hourly, passes: trainPasses, alignments: aligns, milkyWay: mwWindows, livePlanes: planeCount, trainWindowMin: TRAIN_WINDOW_MIN, fmt: hhmm, n: 5 })
    : [], [steps, effective.join(), hourly, trainPasses, aligns, mwWindows, planeCount]);

  const focus = selected ?? recs[0]?.t ?? new Date(Math.max(fromDay.getTime(), Date.now()));
  const focusDay = startOfDay(focus);
  const daySteps = steps.filter((s) => startOfDay(s.t).getTime() === focusDay.getTime());
  const focusRec = recs.find((r) => focus >= r.t && focus < r.end) ?? (selected ? null : recs[0]) ?? null;
  const focusWx = hourly ? weatherAt(hourly, focus) : null;

  // --- schedule actions ----------------------------------------------------------------
  const openShootFor = (start: Date, end: Date) => {
    if (!plan) return;
    setShootDialog({ initial: shootSeed(plan, start, end, routeId ? null : plan.id) });
  };
  const openFocusShoot = () => {
    if (focusRec) openShootFor(focusRec.t, focusRec.end);
    else openShootFor(focus, new Date(focus.getTime() + 3_600_000));
  };
  const openShootEdit = (shoot: Shoot) => setShootDialog({ initial: { ...shoot }, shoot });
  const closeDialog = () => {
    setShootDialog(null);
    if (params.get('shoot')) set({ shoot: null });
  };
  const saveShoot = async (input: ShootInput) => {
    if (shootDialog?.shoot) {
      await update(shootDialog.shoot.id, input);
    } else {
      const created = await create(input);
      setAdded({ date: ymd(new Date(created.startTime)) });
    }
    reload();
  };
  const deleteShoot = async () => {
    if (!shootDialog?.shoot) return;
    await remove(shootDialog.shoot.id);
    reload();
  };

  // `?shoot=<id>` opens the editor once, from this range's list or from the whole diary.
  const shootParam = params.get('shoot');
  useEffect(() => { if (!shootParam) handledShootParam.current = null; }, [shootParam]);
  useEffect(() => {
    if (!shootParam || !user || handledShootParam.current === shootParam) return;
    const local = shoots.find((s) => s.id === shootParam);
    if (local) {
      handledShootParam.current = shootParam;
      setShootDialog({ initial: { ...local }, shoot: local });
      return;
    }
    let live = true;
    api.shoots().then((list) => {
      if (!live) return;
      handledShootParam.current = shootParam;
      const found = list.find((s) => s.id === shootParam);
      if (found) setShootDialog({ initial: { ...found }, shoot: found });
    }).catch(() => { /* leave the page as it was */ });
    return () => { live = false; };
  }, [shootParam, user, shoots]);

  const toggleCrit = (c: Criterion) => {
    const next = criteria.includes(c) ? criteria.filter((x) => x !== c) : [...criteria, c];
    try { localStorage.setItem(CRITERIA_KEY, next.join(',')); } catch { /* private mode */ }
    set({ crit: next.join(',') });
  };
  const shareUrl = () => {
    const p = new URLSearchParams(params);
    if (routeId) { p.set('route', routeId); p.delete('spot'); } else if (plan) p.set('spot', plan.id);
    p.set('from', ymd(fromDay)); p.set('days', String(days)); p.set('crit', criteria.join(','));
    p.set('at', localIso(focus));
    p.delete('shoot');
    return `${location.origin}${location.pathname}?${p}`;
  };
  const copyLink = async () => {
    const url = shareUrl();
    history.replaceState(null, '', url);
    try { await navigator.clipboard.writeText(url); } catch { window.prompt('Copy this link', url); }
    setCopied(true); setTimeout(() => setCopied(false), 1800);
  };
  const pick = (d: Date) => set({ at: localIso(d), tab: 'day' });

  const query = spotQuery.trim().toLowerCase();
  // An unknown distance (settings still loading) stays visible instead of pretending nothing is near.
  const withinRadius = rows.filter((r) => !(r.km > radiusKm));
  const filteredRows = withinRadius.filter((r) => r.spot.name.toLowerCase().includes(query));
  const farthestKm = rows.reduce((max, r) => (Number.isFinite(r.km) ? Math.max(max, r.km) : max), 0);
  const widenTo = Math.min(300, Math.max(radiusKm + 5, Math.ceil((farthestKm + 0.001) / 5) * 5));
  const nearestKm = nearest && Number.isFinite(nearest.km) ? nearest.km : null;
  const rs = plan ? sunriseSunset(focus, plan.lat, plan.lng) : null;
  const mp = moonPhase(focus);
  const dayList = useMemo(() => Array.from({ length: days }, (_, i) => addDays(fromDay, i)), [fromDay.getTime(), days]);
  const dayPasses = trainPasses.filter((p) => startOfDay(p.at).getTime() === focusDay.getTime());
  const dayWxSummaries = useMemo(() => {
    if (!hourly) return new Map<number, string>();
    const map = new Map<number, string>();
    for (const d of dayList) {
      const summary = dayWeatherSummary(hourly, d);
      if (summary) map.set(d.getTime(), summary);
    }
    return map;
  }, [hourly, dayList]);

  const marineLine = useMemo(() => {
    if (!marine || marine === 'loading') return null;
    return formatMarineDay(marine, focusDay, focus);
  }, [marine, focusDay, focus]);

  const [sunriseBurn, setSunriseBurn] = useState<{ score: number; label: string } | null>(null);
  const [sunsetBurn, setSunsetBurn] = useState<{ score: number; label: string } | null>(null);

  useEffect(() => {
    if (!plan || !weather || weather === 'loading') {
      setSunriseBurn(null);
      setSunsetBurn(null);
      return;
    }
    let live = true;
    const computeBurn = async () => {
      let sBurn: { score: number; label: string } | null = null;
      let setBurnRes: { score: number; label: string } | null = null;

      if (rs?.sunrise) {
        const riseTime = rs.sunrise.time;
        const spotHour = hourAt(weather, riseTime.getTime());
        if (spotHour) {
          const [riseLng, riseLat] = destination(plan.lat, plan.lng, rs.sunrise.azimuth, 75);
          const hWeather = await getHorizonWeather(riseLat, riseLng);
          const hHour = hourAt(hWeather, riseTime.getTime());
          const horizonLow = hHour?.cloudLowPct ?? null;
          if (live) sBurn = burnScore(spotHour, horizonLow);
        }
      }

      if (rs?.sunset) {
        const setTime = rs.sunset.time;
        const spotHour = hourAt(weather, setTime.getTime());
        if (spotHour) {
          const [setLng, setLat] = destination(plan.lat, plan.lng, rs.sunset.azimuth, 75);
          const hWeather = await getHorizonWeather(setLat, setLng);
          const hHour = hourAt(hWeather, setTime.getTime());
          const horizonLow = hHour?.cloudLowPct ?? null;
          if (live) setBurnRes = burnScore(spotHour, horizonLow);
        }
      }

      if (live) {
        setSunriseBurn(sBurn);
        setSunsetBurn(setBurnRes);
      }
    };

    computeBurn();
    return () => { live = false; };
  }, [plan?.id, plan?.lat, plan?.lng, rs?.sunrise?.time.getTime(), rs?.sunset?.time.getTime(), weather]);

  const sunriseBadge = sunriseBurn ? `Sunrise: ${sunriseBurn.label} ${sunriseBurn.score}` : null;
  const sunsetBadge = sunsetBurn ? `Sunset: ${sunsetBurn.label} ${sunsetBurn.score}` : null;

  const sunLeavesLine = useMemo(() => {
    if (!daySteps.length || !rs) return null;
    const info = sunLeavesAt(daySteps);
    const parts: string[] = [];
    if (info.returns && rs.sunrise) {
      const diffMin = Math.round((info.returns.getTime() - rs.sunrise.time.getTime()) / 60_000);
      if (diffMin > 5) {
        const obs = info.returnsObstacle === 'buildings' ? 'buildings' : 'ridge';
        parts.push(`Sun clears the ${obs} at ${hhmm24(info.returns)}`);
      }
    }
    if (info.leaves && rs.sunset) {
      const diffMin = Math.round((rs.sunset.time.getTime() - info.leaves.getTime()) / 60_000);
      if (diffMin > 5) {
        const obs = info.obstacle === 'buildings' ? 'buildings' : 'terrain';
        const altStr = info.horizonAlt != null ? ` (ridge ${info.horizonAlt >= 0 ? '+' : ''}${info.horizonAlt.toFixed(1)}°)` : '';
        parts.push(`Sun behind ${obs} from ${hhmm24(info.leaves)}${altStr}, ${diffMin} min before sunset`);
      }
    }
    return parts.length ? parts.join(' · ') : null;
  }, [daySteps, rs]);

  const heroStart = focusRec?.t ?? focus;
  const heroEnd = focusRec?.end ?? new Date(focus.getTime() + 3_600_000);
  const heroPhase = plan ? phaseAt(heroStart, plan.lat, plan.lng) : null;
  const heroWx = focusWx
    ? `${Math.round(focusWx.tempC)}°C · ${Math.round(focusWx.cloudPct)}% cloud · ${Math.round(focusWx.precipProbPct)}% rain`
    : weather === 'loading' ? 'Loading weather' : 'Weather unavailable';
  const rangeLabel = `${dayLabel(fromDay)} – ${dayLabel(addDays(fromDay, days - 1))}`;

  return (
    <div className="page plan planshoot">
      <header className="ps-head no-print">
        <div className="ps-head__titles">
          <h1>Plan shoot</h1>
          <p className="ps-target">
            {plan ? <>{plan.name} <span className="ps-target__loc">· {plan.lat.toFixed(4)}, {plan.lng.toFixed(4)}</span></> : 'No target selected'}
          </p>
          <p className="ps-range">{rangeLabel} · {days} day{days === 1 ? '' : 's'}</p>
        </div>
        <div className="ps-actions">
          <button onClick={copyLink} disabled={!plan}>{copied ? 'Link copied' : 'Copy link'}</button>
          <button onClick={() => window.print()} disabled={!plan}>Print</button>
          {user
            ? <button className="primary" onClick={openFocusShoot} disabled={!plan}>Schedule shoot</button>
            : <Link className="button primary ps-signin" to="/login">Sign in to schedule</Link>}
        </div>
      </header>

      {added && (
        <p className="ps-notice no-print" role="status">
          Added to calendar. <Link to={`/calendar?date=${added.date}`}>Open calendar</Link>
          <button type="button" className="ps-notice__close" onClick={() => setAdded(null)} aria-label="Dismiss">×</button>
        </p>
      )}

      {plan && user && planShoots.length > 0 && (
        <section className="ps-scheduled no-print" aria-label="Scheduled shoots">
          <h2>Scheduled</h2>
          <ul>
            {planShoots.map((s) => (
              <li key={s.id} className="ps-shootrow">
                <span className="ps-shootrow__when">{when(new Date(s.startTime))}{s.endTime ? `–${hhmm(new Date(s.endTime))}` : ''}</span>
                <span className="ps-shootrow__title">{s.title}</span>
                <span className={`ps-status ps-status--${s.status}`}>{s.status}</span>
                <button type="button" className="ps-mini" onClick={() => openShootEdit(s)}>Edit</button>
                <button type="button" className="ps-mini ps-mini--danger" onClick={() => { if (window.confirm('Delete this shoot?')) { remove(s.id).then(reload).catch((err) => setError((err as Error).message)); } }}>Delete</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {plan && (
        <section className="ps-hero no-print" aria-label="Best window">
          <div className="ps-hero__body">
            <p className="ps-kicker">{focusRec ? 'Best window' : 'Selected time'}</p>
            <p className="ps-hero__when"><strong>{dayLabel(heroStart)}</strong> <span>{hhmm(heroStart)}–{hhmm(heroEnd)}</span></p>
            <p className="ps-hero__why">{focusRec?.reasons.join(' · ') || 'Pick a time from Best times or The day.'}</p>
            <ul className="ps-facts">
              {heroPhase && <li>{PHASE_LABEL[heroPhase]}</li>}
              <li>{heroWx}</li>
              {focusRec && <li><strong>{Math.round(focusRec.score * 100)}%</strong> match</li>}
              {focusRec && (
                <li className="ps-fact--conf">
                  <span className="ps-conf__dot" style={{ background: CONF_COLOR[focusRec.confidence] }} />
                  {focusRec.confidence} confidence
                </li>
              )}
            </ul>
          </div>
          <div className="ps-hero__cta">
            {user
              ? <button className="primary" onClick={openFocusShoot}>Schedule this window</button>
              : <Link className="button primary" to="/login">Sign in to schedule</Link>}
            {focusRec && <button type="button" className="ps-ghost" onClick={() => pick(focusRec.t)}>Open in the day</button>}
          </div>
        </section>
      )}

      <div className="ps-controls no-print">
        <div className="ps-field ps-field--target">
          <label htmlFor="plan-spot-select">Target</label>
          <div className="ps-targetrow">
            <select id="plan-spot-select" value={routeId ? `route:${routeId}` : plan ? `spot:${plan.id}` : ''} onChange={(e) => { const [kind, id] = e.target.value.split(':'); set(kind === 'route' ? { route: id, spot: null, at: null } : { spot: id, route: null, at: null }); }} aria-label="Target">
              {!plan && <option value="">{!spots ? 'Loading' : rows.length ? 'Select a spot' : 'No spots'}</option>}
              {plan && !routeId && !rows.some((r) => r.spot.id === plan.id) && <option value={`spot:${plan.id}`}>{plan.name}</option>}
              {rows.map((r) => <option key={r.spot.id} value={`spot:${r.spot.id}`}>{r.spot.name}{Number.isFinite(r.km) ? ` · ${r.km.toFixed(0)} km` : ''}</option>)}
              {routes.map((r) => <option key={r.id} value={`route:${r.id}`}>{r.name} · route</option>)}
            </select>
            <button
              type="button"
              className={browseOpen ? 'active' : ''}
              aria-expanded={browseOpen}
              onClick={toggleBrowse}
            >
              Browse nearby
            </button>
          </div>
        </div>
        <label className="ps-field">From
          <input type="date" value={ymd(fromDay)} onChange={(e) => set({ from: e.target.value || null, at: null })} />
        </label>
        <label className="ps-field">Days
          <select value={days} onChange={(e) => set({ days: e.target.value, at: null })}>
            {[1, 2, 3, 5, 7, 10, 14].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>

      {browseOpen && (
        <section className="ps-browse no-print">
          <div className="filterbar">
            <div className="seg">
              <button type="button" className={from === 'home' ? 'active' : ''} onClick={() => setFrom('home')}>From home{settings ? ` (${settings.home.name})` : ''}</button>
              <button type="button" className={from === 'map' ? 'active' : ''} onClick={() => setFrom('map')}>From map centre</button>
            </div>
            <label className="toggle toggle--inline">Within {radiusKm} km
              <input type="range" min={5} max={300} step={5} value={radiusKm} onChange={(e) => setRadiusKm(Number(e.target.value))} />
            </label>
            <input type="search" placeholder="Filter spots" value={spotQuery} onChange={(e) => setSpotQuery(e.target.value)} aria-label="Filter spots" />
          </div>
          <p className="hint">Ranked by the next good light or sun/moon alignment over the next {days} days; alignments rank higher, crowded venues lower.</p>
          {!spots ? <div className="empty">Loading spots…</div>
            : rows.length === 0 ? <div className="empty">No spots yet. Add one on the map to plan a shoot.</div>
            : filteredRows.length === 0 ? (
              <div className="empty ps-empty">
                {withinRadius.length === 0 ? (
                  <>
                    <span>
                      No spots within {radiusKm} km.
                      {nearestKm != null ? ` Nearest is ${nearestKm.toFixed(1)} km away.` : ''}
                    </span>
                    {widenTo > radiusKm
                      ? <button type="button" className="ps-mini" onClick={() => setRadiusKm(widenTo)}>Widen to {widenTo} km</button>
                      : <span>The slider stops at 300 km; the farthest spot is {Math.round(farthestKm)} km away.</span>}
                  </>
                ) : (
                  <>
                    <span>No spots match “{spotQuery.trim()}”.</span>
                    <button type="button" className="ps-mini" onClick={() => setSpotQuery('')}>Clear filter</button>
                  </>
                )}
              </div>
            ) : (
            <div className="ps-tablewrap">
              <table className="triptable">
                <thead><tr><th></th><th>Spot</th><th>Distance</th><th>Next good light</th><th>Alignment</th></tr></thead>
                <tbody>
                  {filteredRows.map((r) => (
                    <tr key={r.spot.id} className={plan?.id === r.spot.id ? 'active' : ''}>
                      <td>
                        <button type="button" onClick={() => {
                          set({ spot: r.spot.id, at: null, tab: 'rec' });
                          setBrowseOpen(false);
                        }}>Plan</button>
                      </td>
                      <td><Link to={`/?spot=${r.spot.id}`}>{r.spot.name}</Link></td>
                      <td>{Number.isFinite(r.km) ? `${r.km.toFixed(1)} km` : '—'}</td>
                      <td>{r.good ? `${PHASE_LABEL[r.good.phase]} · ${when(r.good.start)}–${hhmm(r.good.end)}` : '—'}</td>
                      <td>{r.align ? <><UiIcon icon={r.align.body === 'sun' ? Sun : Moon} size={14} /> {when(r.align.start)} · {Math.round(r.align.azimuth)}°</> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <details className="ps-criteria no-print">
        <summary>
          <span>What are you after?</span>
          <span className="ps-criteria__count">{criteria.length} selected</span>
        </summary>
        <div className="ps-criteria__body">
          <div className="chiprow">
            {CRITERIA.map((c) => {
              const disabled = (c.key === 'train' && !trainAvailable) || (c.key === 'align' && plan?.facingDeg == null);
              const why = c.key === 'train' && disabled ? (passes && !passes.configured ? 'Train timetables not configured (Settings)' : `No rail line within ${RAIL_NEAR_KM} km`)
                : c.key === 'align' && disabled ? 'Set a facing on this spot to use alignments' : c.hint;
              return (
                <label key={c.key} className={`chip chip--check${criteria.includes(c.key) && !disabled ? ' active' : ''}${disabled ? ' is-disabled' : ''}`} title={why}>
                  <input type="checkbox" checked={criteria.includes(c.key)} disabled={disabled} onChange={() => toggleCrit(c.key)} />
                  {c.label}
                </label>
              );
            })}
          </div>
        </div>
      </details>

      {error && <p className="status-line error no-print">{error}</p>}
      {shootsError && <p className="status-line error no-print">{shootsError}</p>}
      {!spots && !error && <p className="hint no-print">Loading</p>}

      <nav className="ps-tabs no-print" role="tablist" aria-label="Plan views">
        {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} className={`ps-tab${tab === t.key ? ' active' : ''}`} onClick={() => set({ tab: t.key })}>{t.label}</button>)}
      </nav>

      <div className="no-print">
        {!plan && spots && <div className="empty">{rows.length ? 'No target selected. Pick a spot or route from Target.' : 'No spots yet. Add one on the map to plan a shoot.'}</div>}

        {plan && tab === 'rec' && (
          <section>
            {!shadeReady ? <p className="hint">Calculating sun and shade</p> : recs.length === 0
              ? <div className="empty">Nothing in these {days} days matches enough of what you picked. Try fewer criteria or more days.</div>
              : (
                <ol className="ps-recs">
                  {recs.map((r, i) => (
                    <li key={r.t.getTime()} className={`ps-rec${focusRec === r ? ' is-active' : ''}`}>
                      <div className="ps-rec__head">
                        <button type="button" className="ps-rec__pick" onClick={() => pick(r.t)}>
                          <span className="ps-rec__rank">{i + 1}</span>
                          <span className="ps-rec__time">{hhmm(r.t)}–{hhmm(r.end)}</span>
                          <span className="ps-rec__day">{dayLabel(r.t)}</span>
                        </button>
                        <span className="ps-rec__score" title="Share of criteria met">{Math.round(r.score * 100)}%</span>
                      </div>
                      <p className="ps-rec__why">{r.reasons.join(' · ') || 'Partial match'}</p>
                      {r.misses.length > 0 && <p className="hint ps-rec__miss">Missing: {r.misses.join(', ')}</p>}
                      <div className="ps-rec__foot">
                        <span className="ps-conf">
                          <span className="ps-conf__dot" style={{ background: CONF_COLOR[r.confidence] }} />
                          {r.confidence} confidence · {r.confidenceNote}
                        </span>
                        {user
                          ? <button type="button" className="ps-mini ps-mini--accent" onClick={() => openShootFor(r.t, r.end)}>Schedule</button>
                          : <Link className="ps-mini ps-mini--accent" to="/login">Sign in</Link>}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            {weather === null && <p className="hint">Weather unavailable{weatherErr ? ` (${weatherErr})` : ''}: weather criteria score neutral or zero.</p>}
            {criteria.includes('planes') && <p className="hint">Planes overhead only counts for right now: there's no forecast of future air traffic.</p>}
            <details className="ps-bearing">
              <summary>Match an exact bearing</summary>
              <SunBearingPlanner
                lat={plan.lat}
                lng={plan.lng}
                defaultBearingDeg={plan.facingDeg}
                label="Exact bearing planner"
                onApplyTime={pick}
                showMap
              />
            </details>
          </section>
        )}

        {plan && tab === 'day' && (
          <section className="ps-day">
            <div className="ps-dayhead">
              <div className="chiprow ps-daychips">
                {dayList.map((d) => {
                  const wx = dayWxSummaries.get(d.getTime());
                  return (
                    <button key={d.getTime()} type="button" className={`chip ps-daychip${d.getTime() === focusDay.getTime() ? ' active' : ''}`}
                      onClick={() => pick(new Date(d.getFullYear(), d.getMonth(), d.getDate(), focus.getHours(), focus.getMinutes()))}>
                      <span>{dayLabel(d)}</span>
                      {wx && <span className="ps-daychip__wx">{wx}</span>}
                    </button>
                  );
                })}
              </div>
              <label className="ps-field ps-field--time">Time <input type="time" value={hhmm24(focus)} onChange={(e) => { const [h, mi] = e.target.value.split(':').map(Number); if (!Number.isNaN(h)) pick(new Date(focus.getFullYear(), focus.getMonth(), focus.getDate(), h, mi)); }} /></label>
            </div>

            <div className="ps-daygrid">
              <section className="ps-card">
                <h3>Preview</h3>
                <ViewPreview lat={plan.lat} lng={plan.lng} facingDeg={plan.facingDeg} fovDeg={plan.fovDeg} time={focus} />
              </section>

              <section className="ps-card">
                <h3>Light</h3>
                <DayStrip lat={plan.lat} lng={plan.lng} time={focus} sunriseBadge={sunriseBadge} sunsetBadge={sunsetBadge} />
                {!shadeReady ? <p className="hint">Calculating sun and shade</p> : <LightStrip steps={daySteps} day={focusDay} />}
                {sunLeavesLine && <p className="hint">{sunLeavesLine}</p>}
                <p className="ps-legend">
                  <span><i className="ps-swatch" style={{ background: LIGHT_COLOR.sun }} /> Sun</span>
                  <span><i className="ps-swatch" style={{ background: LIGHT_COLOR.shade }} /> Shade (terrain{terrain ? '' : ' unavailable'}, buildings{buildings === 'loading' ? ' loading' : buildings ? '' : ' unavailable'})</span>
                  <span><i className="ps-swatch" style={{ background: WINDOW_COLOR['golden-sun'] }} /> Golden on spot</span>
                  <span><i className="ps-swatch" style={{ background: WINDOW_COLOR['even-shade'] }} /> Open shade</span>
                </p>
                {buildings === null && <p className="hint">Building footprints couldn't be loaded{buildingsErr ? `: ${buildingsErr}` : ''}. Shade is from terrain only.</p>}
              </section>

              <section className="ps-card ps-card--wide">
                <h3>Weather</h3>
                {hourly ? <><WeatherStrip hourly={hourly} day={focusDay} /><p className="hint">Shading = cloud cover · blue bar = rain chance · number = wind km/h</p></>
                  : <p className="hint">{weather === 'loading' ? 'Loading forecast' : 'Weather unavailable.'}</p>}
                {marineLine && <p className="hint ps-marine">{marineLine}</p>}
              </section>

              {dayPasses.length > 0 && (
                <section className="ps-card ps-card--wide">
                  <h3>Trains that day</h3>
                  <div className="ps-tablewrap">
                    <table className="triptable">
                      <thead><tr><th>When</th><th>Route</th><th>To</th></tr></thead>
                      <tbody>{dayPasses.map((p, i) => (
                        <tr key={`${p.raw.tripId}-${p.raw.at}-${i}`}>
                          <td><button type="button" className="linklike" onClick={() => pick(p.at)}>{hhmm(p.at)}</button></td>
                          <td>{p.raw.route}</td>
                          <td>{p.raw.headsign}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          </section>
        )}

        {plan && tab === 'trains' && (
          <section className="ps-daygrid">
            <div className="ps-card ps-card--wide">
              <h3>Trains</h3>
              {!passes ? <p className="hint">Loading timetable</p> : !passes.configured ? <p className="hint">Train timetables aren't configured (Settings → TfNSW key).</p>
                : trainPasses.length === 0 ? <p className="hint">No timetabled trains pass within 2 km in this range{Number.isFinite(railKm) ? ` (nearest rail ${railKm.toFixed(1)} km)` : ''}.</p>
                : (
                  <div className="ps-tablewrap">
                    <table className="triptable">
                      <thead><tr><th>When</th><th>Route</th><th>To</th></tr></thead>
                      <tbody>{trainPasses.slice(0, 80).map((p) => (
                        <tr key={`${p.raw.tripId}-${p.raw.at}`}><td><button type="button" className="linklike" onClick={() => pick(p.at)}>{when(p.at)}</button></td><td>{p.raw.route}</td><td>{p.raw.headsign}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
            </div>

            <div className="ps-card ps-card--wide">
              <h3>Planes overhead now</h3>
              <p className="hint">Live traffic only: there's no data source for future or typical overhead traffic.</p>
              {planes === null ? <p className="hint">Loading</p> : planes === 'error' ? <p className="hint">Plane feed unavailable.</p> : planes.length === 0
                ? <p className="hint">No planes within {OVERHEAD_KM} km right now.</p>
                : <ul className="plainlist">{planes.map(({ p, km }) => <li key={p.hex}><UiIcon icon={PlaneIcon} size={14} /> {p.flight?.trim() || p.hex} · {km.toFixed(1)} km · {p.alt_baro != null ? `${p.alt_baro} ft` : 'alt ?'}</li>)}</ul>}
              <button type="button" onClick={loadPlanes}>Refresh planes</button>
            </div>
          </section>
        )}
      </div>

      {plan && (
        <div className="ps-mobilebar no-print">
          <div className="ps-mobilebar__when">
            <span>{dayLabel(heroStart)}</span>
            <strong>{hhmm(heroStart)}–{hhmm(heroEnd)}</strong>
          </div>
          {user
            ? <button className="primary" onClick={openFocusShoot}>Schedule</button>
            : <Link className="button primary" to="/login">Sign in</Link>}
        </div>
      )}

      {shootDialog && (
        <ShootDialog
          open
          initial={shootDialog.initial}
          onSave={saveShoot}
          onDelete={shootDialog.shoot ? deleteShoot : undefined}
          onClose={closeDialog}
        />
      )}

      {plan && (
        <article className="plan__print print-only" aria-hidden>
          <h1>{plan.name}</h1>
          <div className="plan__printhead">
            <img src={tileUrl(plan.lat, plan.lng)} alt="" width={128} height={128} />
            <div>
              <p><strong>{plan.lat.toFixed(5)}, {plan.lng.toFixed(5)}</strong>{plan.facingDeg != null ? ` · facing ${Math.round(plan.facingDeg)}°` : ''}</p>
              <p><strong>Shoot:</strong> {when(focus)}{focusRec ? `–${hhmm(focusRec.end)}` : ''}</p>
              {focusRec && <p>{focusRec.reasons.join(' · ')} ({focusRec.confidence} confidence)</p>}
              <p>Looking for: {criteria.map((c) => CRITERIA.find((x) => x.key === c)?.label).join(', ')}</p>
            </div>
          </div>
          <h2>Sun &amp; moon · {dayLabel(focusDay)}</h2>
          <p>Sunrise {rs?.sunrise ? `${hhmm(rs.sunrise.time)} (${Math.round(rs.sunrise.azimuth)}°)` : '—'}{sunriseBadge ? ` · ${sunriseBadge}` : ''} · Sunset {rs?.sunset ? `${hhmm(rs.sunset.time)} (${Math.round(rs.sunset.azimuth)}°)` : '—'}{sunsetBadge ? ` · ${sunsetBadge}` : ''} · {mp.name}, {Math.round(mp.fraction * 100)}% lit</p>
          {sunLeavesLine && <p>{sunLeavesLine}</p>}
          {daySteps.length > 0 && <ul>{bestWindows(daySteps).map((w) => <li key={w.start.getTime()}>{WINDOW_LABEL[w.kind]} {hhmm(w.start)}–{hhmm(w.end)}</li>)}</ul>}
          <h2>Weather at {hhmm(focus)}</h2>
          <p>{focusWx ? `${Math.round(focusWx.tempC)}°C · cloud ${Math.round(focusWx.cloudPct)}% (low ${Math.round(focusWx.cloudLowPct)} / mid ${Math.round(focusWx.cloudMidPct)} / high ${Math.round(focusWx.cloudHighPct)}) · rain ${Math.round(focusWx.precipProbPct)}% · wind ${Math.round(focusWx.windKmh)} km/h, gusts ${Math.round(focusWx.gustKmh)}${focusWx.fogLikely ? ' · fog likely' : ''}` : 'No forecast.'}</p>
          <h2>Other good times</h2>
          <ul>{recs.map((r) => <li key={r.t.getTime()}>{when(r.t)}–{hhmm(r.end)}: {r.reasons.join(' · ')}</li>)}</ul>
          {dayPasses.length > 0 && (<><h2>Trains that day</h2><p>{dayPasses.slice(0, 30).map((p) => `${hhmm(p.at)} ${p.label}`).join(' · ')}</p></>)}
          {plan.notes && (<><h2>Notes</h2><p>{plan.notes}</p></>)}
          <p className="hint">{shareUrl()}</p>
        </article>
      )}
    </div>
  );
}
