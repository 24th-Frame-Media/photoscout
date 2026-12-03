import { FormEvent, useEffect, useState } from 'react';
import { api, Area, GeocodeResult, Role, Settings as SettingsType, TaskStatus, TrainsStatus, User } from '../api.js';

import EventsGeneral from '../settings/events/General.js';
import EventsReview from '../settings/events/EventReview.js';
import OpsMonitor from '../settings/events/OpsMonitor.js';
import EventsSources from '../settings/events/Sources.js';
import EventsCrawler from '../settings/events/Crawler.js';
import EventsDensity from '../settings/events/Density.js';
import EventsPlaces from '../settings/events/Places.js';
import EventsConditions from '../settings/events/Conditions.js';
import EventsBusyMap from '../settings/events/DensityView.js';
import EventsModel from '../settings/events/Model.js';
import EventsNotify from '../settings/events/Notify.js';
import EventTasks from '../settings/events/EventTasks.js';
import { groupsWith, isPluginTabHash, Tab, tabFromHash } from '../settings/tabs.js';
import { PluginView, usePluginRegistry } from '../plugins/react.js';
import SignInSetup from '../settings/SignInSetup.js';
import AccessSetting from '../settings/AccessSetting.js';
import Plugins from '../settings/Plugins.js';
import PluginSettingsForm from '../settings/PluginSettingsForm.js';
import { pluginsApi, type PluginStatus } from '../settings/pluginsApi.js';
import { TabGroup } from '../settings/tabs.js';
import ActivityLog from '../components/ActivityLog.js';
import {
  Activity,
  Armchair,
  BarChart3,
  Bell,
  Calendar,
  Check,
  ClipboardList,
  Clock,
  CloudSun,
  Compass,
  Cpu,
  Flame,
  Globe,
  Key,
  Link2,
  type LucideIcon,
  MapPin,
  Puzzle,
  Settings as SettingsIcon,
  TrainFront,
  UiIcon,
  User as UserIcon,
  Users as UsersIcon,
  X,
} from '../components/UiIcon.js';

const TAB_ICON: Record<string, LucideIcon> = {
  account: UserIcon,
  areas: MapPin,
  feeds: TrainFront,
  events: Calendar,
  sources: Globe,
  crawler: Compass,
  notify: Bell,
  model: Cpu,
  density: BarChart3,
  venues: Armchair,
  busy: Flame,
  conditions: CloudSun,
  review: ClipboardList,
  ops: Activity,
  tasks: Clock,
  instance: Link2,
  signin: Key,
  plugins: Puzzle,
  users: UsersIcon,
};

export default function Settings({ user, account, email = null, hasPassword = false, onChange }: { user: User | null; account: string | null; email?: string | null; hasPassword?: boolean; onChange: () => void }) {
  const isAdmin = user?.role === 'admin';
  const [draft, setDraft] = useState<SettingsType | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [geoQuery, setGeoQuery] = useState('');
  const [geoResults, setGeoResults] = useState<GeocodeResult[] | null>(null);
  const [geoBusy, setGeoBusy] = useState(false);
  const [trains, setTrains] = useState<TrainsStatus | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState('');
  // Plugin tabs arrive after the page does, so the hash is kept as asked and resolved against the tabs that exist now.
  const plugins = usePluginRegistry();
  const [wanted, setWanted] = useState(() => window.location.hash);
  const pluginTabs = plugins.settingsTabs;
  // Installed plugins that declare settings each get their own section in the menu (admin only), so
  // a plugin's options live under its own name, not nested inside the Manage-plugins page.
  const [installed, setInstalled] = useState<PluginStatus[]>([]);
  const [installedLoaded, setInstalledLoaded] = useState(false);
  useEffect(() => {
    if (!isAdmin) { setInstalled([]); setInstalledLoaded(true); return; }
    let live = true;
    pluginsApi.list()
      .then((r) => { if (live) setInstalled(r.plugins); })
      .catch(() => {})
      .finally(() => { if (live) setInstalledLoaded(true); });
    return () => { live = false; };
  }, [isAdmin]);
  const webTabPluginIds = new Set(pluginTabs.map((t) => t.pluginId));
  const enabledPluginIds = new Set(installed.filter((p) => p.enabled).map((p) => p.id));
  // A disabled plugin has no settings to change: its manifest may still be on
  // disk, but a menu entry would offer a form that cannot take effect. Keep
  // only enabled plugins' web tabs and manifest sections for admins.
  const livePluginTabs = isAdmin && installedLoaded
    ? pluginTabs.filter((t) => enabledPluginIds.has(t.pluginId))
    : pluginTabs;
  // A plugin that already contributes a web settings tab gets its manifest settings appended to that tab
  // (below); it does NOT also get a separate section. Wait until web plugin bundles finish loading so
  // a plugin with a web tab does not briefly appear as a manifest-only section first.
  const manifestOnlyPlugins = plugins.phase === 'ready'
    ? installed.filter((p) => p.enabled && p.settingsSchema.length > 0 && !webTabPluginIds.has(p.id))
    : [];
  const pluginSettingsIds = manifestOnlyPlugins.map((p) => `plugin:${p.id}`);
  const tab: Tab = tabFromHash(wanted, [...livePluginTabs.map((t) => t.id), ...pluginSettingsIds]);
  const pluginTab = livePluginTabs.find((t) => t.id === tab) ?? null;
  const settingsPlugin = manifestOnlyPlugins.find((p) => `plugin:${p.id}` === tab) ?? null;
  // When a web settings tab is shown, append that plugin's manifest settings form beneath it (admins only).
  const tabPluginSettings = pluginTab ? (installed.find((p) => p.id === pluginTab.pluginId && p.settingsSchema.length > 0) ?? null) : null;
  const isPluginSettingsHash = /^#?plugin:[a-z0-9]+(\.[a-z0-9-]+)+$/.test(wanted);
  const waitingForPlugins = isPluginTabHash(wanted) && !pluginTab && plugins.phase !== 'ready';
  const waitingForPluginSettings = isPluginSettingsHash && !settingsPlugin && isAdmin && (!installedLoaded || plugins.phase !== 'ready');
  const setTab = (t: Tab) => { setWanted(t); history.replaceState(null, '', `#${t}`); };
  // A link to another tab while already here changes only the hash.
  useEffect(() => {
    const follow = () => setWanted(window.location.hash);
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  useEffect(() => { api.settings().then(setDraft).catch((err) => setError((err as Error).message)); }, []);
  useEffect(() => { api.trainsStatus().then(setTrains).catch(() => {}); }, []);
  if (!draft) return <div className="page">{error ? <p className="status-line error">{error}</p> : <p className="hint">Loading</p>}</div>;

  const set = (patch: Partial<SettingsType>) => {
    setDraft({ ...draft, ...patch });
    setSaved(false);
    setDirty(true);
  };

  const searchCity = async () => {
    if (!geoQuery.trim()) return;
    setGeoBusy(true);
    try {
      setGeoResults(await api.geocode(geoQuery));
    } catch (err) {
      alert(`Geocoding failed: ${(err as Error).message}`);
    } finally {
      setGeoBusy(false);
    }
  };

  const save = async () => {
    setError('');
    try {
      setDraft(await api.saveSettings(draft));
      setSaved(true);
      setDirty(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // Saved on its own (not via the savebar) so the key is only ever sent when typed in.
  const saveKey = async (clear: boolean) => {
    setKeyBusy(true); setKeyMsg('');
    try {
      const next = await api.saveSettings(clear ? { clearTfnswApiKey: true } : { tfnswApiKey: keyInput.trim() });
      setDraft((d) => (d ? { ...d, tfnswApiKeySet: next.tfnswApiKeySet, tfnswApiKeyFromEnv: next.tfnswApiKeyFromEnv } : next));
      setKeyInput('');
      setKeyMsg(clear ? 'Key cleared.' : 'Key saved — importing timetables in the background.');
      api.trainsStatus().then(setTrains).catch(() => {});
    } catch (err) {
      setKeyMsg(`Couldn't save: ${(err as Error).message}`);
    } finally {
      setKeyBusy(false);
    }
  };

  const fromResult = (r: GeocodeResult, radiusKm: number): Area => ({ name: r.displayName.split(',')[0], lat: r.lat, lng: r.lng, radiusKm, events: true, busy: false });
  // Home is area 0 of one list; the rest are draft.areas.
  const all = [draft.home, ...draft.areas];
  const setAll = (list: Area[]) => set({ home: list[0], areas: list.slice(1) });
  const setArea = (i: number, patch: Partial<Area>) => setAll(all.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const makeHome = (i: number) => setAll([all[i], ...all.filter((_, j) => j !== i)]);
  // One entry per installed plugin that has settings, in a 'Plugins' group just above System (merged with
  // any web-registered 'Plugins' tabs). Selecting one shows that plugin's settings form in its own section.
  const pluginSettingsTabs = manifestOnlyPlugins.map((p) => ({ id: `plugin:${p.id}`, label: p.name, admin: true }));
  const withPluginSettings = (base: TabGroup[]): TabGroup[] => {
    if (pluginSettingsTabs.length === 0) return base;
    const i = base.findIndex((g) => g.label === 'Plugins');
    if (i >= 0) return base.map((g, j) => (j === i ? { ...g, tabs: [...g.tabs, ...pluginSettingsTabs] } : g));
    const at = base.findIndex((g) => g.label === 'System');
    const group: TabGroup = { label: 'Plugins', tabs: pluginSettingsTabs };
    return at < 0 ? [...base, group] : [...base.slice(0, at), group, ...base.slice(at)];
  };
  const groups = withPluginSettings(groupsWith(livePluginTabs)).map((g) => ({ ...g, tabs: g.tabs.filter((t) => isAdmin || !t.admin) })).filter((g) => g.tabs.length > 0);

  return (
    <div className={`page settings${tab === 'ops' ? ' settings--wide' : ''}`}>
      <ActivityLog admin={isAdmin} floating />
      <div className="settings__head">
        <h1>Settings</h1>
      </div>
      <div className="settings__layout">
      <nav className="settingsnav" aria-label="Settings">
        {groups.map((g) => (
          <div key={g.label} className="settingsnav__group">
            <h3>{g.label}</h3>
            {g.tabs.map((t) => (
              <button key={t.id} aria-current={tab === t.id ? 'page' : undefined} className={`settingsnav__item${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
                <UiIcon icon={TAB_ICON[t.id] ?? Puzzle} size={14} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      {/* On a phone the list above would fill the screen: one picker instead. */}
      <select className="settingspick" aria-label="Settings section" value={tab} onChange={(e) => setTab(e.target.value as Tab)}>
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.tabs.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </optgroup>
        ))}
      </select>
      <div className="settings__body">
      {/* Outside the fieldset below: your own account is yours to change, admin or not. */}
      {tab === 'account' && user && <><Account user={user} account={account} email={email} hasPassword={hasPassword} onChange={onChange} /><PersonalApiKeys /><CalendarLink /><ConnectedApps /></>}
      {!isAdmin && tab !== 'account' && !(pluginTab && !pluginTab.admin) && <div className="banner">Only an admin can change these.</div>}
      <fieldset disabled={!isAdmin} className="bare">
        {tab === 'areas' && <section>
          <h2><UiIcon icon={MapPin} size={18} /> Areas</h2>
          <p className="hint">Every place the app looks around. The first is home, where the map opens; feeds and Plan a shoot search around all of them. The switches say where events are scraped and where venues are watched for how busy they are.</p>
          <div className="formrow">
            <label>Find a place</label>
            <input value={geoQuery} placeholder="e.g. Bathurst NSW" onChange={(e) => setGeoQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void searchCity(); } }} />
            <button onClick={() => void searchCity()} disabled={geoBusy}>{geoBusy ? 'Searching' : 'Search'}</button>
          </div>
          {geoResults && (
            <div className="geocode-results">
              {geoResults.length === 0 && <span className="hint">No matches found.</span>}
              {geoResults.map((r) => (
                <div key={`${r.lat},${r.lng}`} className="feedrow">
                  <span className="grow"><UiIcon icon={MapPin} size={14} /> {r.displayName}</span>
                  <button className="linkbtn" onClick={() => { setAll([fromResult(r, draft.home.radiusKm), ...all]); setGeoResults(null); }}>Make home</button>
                  <button className="linkbtn" onClick={() => { setAll([...all, fromResult(r, 30)]); setGeoResults(null); }}>+ Area</button>
                </div>
              ))}
            </div>
          )}
          <ul className="arealist">
            {all.map((a, i) => (
              <li key={i} className="arealist__row">
                <div className="arealist__head">
                  <input aria-label="Area name" value={a.name} maxLength={100} onChange={(e) => setArea(i, { name: e.target.value })} />
                  {i === 0 ? <span className="arealist__home">Home</span> : <button className="linkbtn" onClick={() => makeHome(i)}>Make home</button>}
                  {i > 0 && <button className="iconbtn iconbtn--ghost" aria-label={`Remove ${a.name}`} onClick={() => setAll(all.filter((_, j) => j !== i))}><UiIcon icon={X} size={16} /></button>}
                </div>
                <div className="arealist__opts">
                  <label>Reach <input type="number" min={1} max={1000} value={a.radiusKm} onChange={(e) => setArea(i, { radiusKm: Number(e.target.value) })} /> km</label>
                  <label className="toggle"><input type="checkbox" checked={a.events} onChange={(e) => setArea(i, { events: e.target.checked })} /> Events</label>
                  <label className="toggle"><input type="checkbox" checked={a.busy} onChange={(e) => setArea(i, { busy: e.target.checked })} /> Busy places</label>
                </div>
                <p className="hint">{a.lat.toFixed(3)}, {a.lng.toFixed(3)} · {areaUses(a, i === 0)}</p>
              </li>
            ))}
          </ul>
        </section>}

        {tab === 'instance' && isAdmin && <section>
          <h2><UiIcon icon={Link2} size={18} /> Instance</h2>
          <AccessSetting />
          <div className="formrow"><label>Private remotes</label>
            <input type="checkbox" checked={draft.allowPrivateRemotes} onChange={(e) => set({ allowPrivateRemotes: e.target.checked })} />
            <span className="hint">Let remotes resolve to LAN addresses.</span></div>
        </section>}

        {tab === 'feeds' && <section>
          <h2><UiIcon icon={TrainFront} size={18} /> Trains</h2>
          <div className="formrow"><label>TfNSW trains</label>
            {trains ? (
              <span className={`status-line ${trains.configured ? 'ok' : ''}`}>
                <UiIcon icon={trains.configured ? Check : X} size={14} /> {trains.configured ? `configured · ${trains.tripCount} trips imported` : 'not configured'}
                {trains.lastImport ? ` · last import ${new Date(trains.lastImport).toLocaleString()}` : ''}
              </span>
            ) : <span className="hint">Loading</span>}
          </div>
          {draft.tfnswApiKeyFromEnv ? (
            <p className="hint">Set by the <code>TFNSW_API_KEY</code> environment variable — change it there.</p>
          ) : (
            <>
              <div className="formrow"><label>TfNSW API key</label>
                <input type="password" autoComplete="off" value={keyInput} placeholder={draft.tfnswApiKeySet ? '•••••••• (saved — enter a new one to replace)' : 'Paste your Open Data API key'}
                  onChange={(e) => { setKeyInput(e.target.value); setKeyMsg(''); }} />
                <button type="button" onClick={() => void saveKey(false)} disabled={!keyInput.trim() || keyBusy}>Save key</button>
                {draft.tfnswApiKeySet && <button type="button" onClick={() => void saveKey(true)} disabled={keyBusy}>Clear</button>}
              </div>
              <p className="hint">
                {draft.tfnswApiKeySet ? 'A key is saved' : 'No key saved'} — it's never shown or sent back here.
                Get one free from <a href="https://opendata.transport.nsw.gov.au/" target="_blank" rel="noreferrer">TfNSW Open Data</a>.
                {keyMsg && <> {keyMsg}</>}
              </p>
            </>
          )}
        </section>}
      </fieldset>

      {isAdmin && (tab === 'areas' || tab === 'instance') && (
        <div className="savebar">
          <button className="primary" onClick={() => void save()} disabled={!dirty}>Save</button>
          <span className="note">{error ? <span className="status-line error">{error}</span> : saved ? 'Saved.' : dirty ? 'Unsaved changes.' : ''}</span>
        </div>
      )}

      {isAdmin && (tab === 'review' || tab === 'events' || tab === 'sources' || tab === 'crawler' || tab === 'density' || tab === 'venues' || tab === 'busy' || tab === 'conditions' || tab === 'model' || tab === 'notify' || tab === 'ops') && (
        <div className="evs">
          {tab === 'review' && <EventsReview />}
          {tab === 'events' && <EventsGeneral />}
          {tab === 'sources' && <EventsSources />}
          {tab === 'crawler' && <EventsCrawler />}
          {tab === 'density' && <EventsDensity />}
          {tab === 'venues' && <EventsPlaces />}
          {tab === 'busy' && <EventsBusyMap />}
          {tab === 'conditions' && <EventsConditions />}
          {tab === 'model' && <EventsModel />}
          {tab === 'notify' && <EventsNotify />}
          {tab === 'ops' && <OpsMonitor />}
        </div>
      )}
      {isAdmin && tab === 'tasks' && <><Tasks /><div className="evs"><EventTasks /></div></>}
      {isAdmin && tab === 'signin' && <SignInSetup />}
      {isAdmin && tab === 'plugins' && <Plugins />}
      {isAdmin && tab === 'users' && <Users me={user!} />}
      {waitingForPlugins && <p className="hint">Loading plugins</p>}
      {pluginTab && (isAdmin || !pluginTab.admin) && (
        <section className="plugintab" aria-label={pluginTab.label}>
          <PluginView key={pluginTab.id} pluginId={pluginTab.pluginId} view={pluginTab.view} props={{ isAdmin }} />
          {tabPluginSettings && isAdmin && (
            <>
              <h2><UiIcon icon={SettingsIcon} size={18} /> Settings</h2>
              <PluginSettingsForm key={tabPluginSettings.id} plugin={tabPluginSettings} />
            </>
          )}
        </section>
      )}
      {waitingForPluginSettings && <p className="hint">Loading plugin</p>}
      {settingsPlugin && isAdmin && (
        <section className="plugintab" aria-label={`${settingsPlugin.name} settings`}>
          <h2><UiIcon icon={Puzzle} size={18} /> {settingsPlugin.name}</h2>
          {settingsPlugin.description && <p className="hint">{settingsPlugin.description}</p>}
          <PluginSettingsForm key={settingsPlugin.id} plugin={settingsPlugin} />
        </section>
      )}
      </div>
      </div>
    </div>
  );
}

/** What looks at an area, for the line under it. */
function areaUses(a: Area, home: boolean): string {
  const uses = ['the map', 'feeds'];
  if (a.events) uses.push('events');
  if (a.busy) uses.push('busy venues (within 10 km)');
  return `${home ? 'The map opens here. ' : ''}Used for ${uses.join(', ')}`;
}

function Tasks() {
  const [tasks, setTasks] = useState<TaskStatus[]>([]);
  const [error, setError] = useState('');
  const [running, setRunning] = useState<string | null>(null);

  const load = () => api.tasks().then((r) => setTasks(r.tasks)).catch((err) => setError((err as Error).message));
  useEffect(() => { void load(); }, []);

  const run = async (name: string) => {
    setRunning(name);
    try { await api.runTask(name); await load(); } catch (err) { setError((err as Error).message); } finally { setRunning(null); }
  };

  return (
    <section>
      <h2><UiIcon icon={SettingsIcon} size={18} /> Background tasks</h2>
      <table className="triptable">
        <thead><tr><th>Task</th><th>Status</th><th>Last run</th><th /></tr></thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.name}>
              <td>{t.label}<div className="hint">{t.description}</div></td>
              <td>{!t.enabled ? 'off' : t.running ? 'Running' : t.lastOk == null ? '—' : t.lastOk ? <UiIcon icon={Check} size={14} aria-label="Succeeded" /> : <><UiIcon icon={X} size={14} /> failed</>}</td>
              <td className="hint">{t.lastRun ? `${new Date(t.lastRun).toLocaleString()} — ${t.lastResult ?? ''}` : 'never'}</td>
              <td><button onClick={() => void run(t.name)} disabled={running === t.name || t.running}>{running === t.name ? 'Running' : 'Run now'}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}

function Account({ user, account, email, hasPassword, onChange }: { user: User; account: string | null; email: string | null; hasPassword: boolean; onChange: () => void }) {
  const [handle, setHandle] = useState(user.username);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');

  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      await api.setHandle(handle.trim());
      setMessage('Saved');
      onChange();
    } catch (err) { setError((err as Error).message); }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    setPwErr('');
    setPwMsg('');
    try {
      await api.changePassword({ ...(hasPassword ? { currentPassword } : {}), newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg(hasPassword ? 'Password updated.' : 'Local password set.');
      onChange();
    } catch (err) { setPwErr((err as Error).message); }
  }

  return (
    <section>
      <h2><UiIcon icon={UserIcon} size={18} /> Account</h2>
      <form className="formrow" onSubmit={save}>
        <label>Handle</label>
        <input value={handle} minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" onChange={(e) => setHandle(e.target.value)} required />
        <button type="submit" disabled={handle.trim() === user.username}>Save</button>
      </form>
      <p className="hint">3 to 24 letters, digits or underscores.</p>
      {message && <p className="status-line ok">{message}</p>}
      {error && <p className="status-line error">{error}</p>}
      {email && <p className="hint mt-12">Email: <code>{email}</code></p>}
      {account && <p className="hint mt-12">Account id: <code>{account}</code></p>}

      <h3 className="mt-12">{hasPassword ? 'Change password' : 'Set a local password'}</h3>
      <form className="formrow" onSubmit={(e) => void savePassword(e)}>
        {hasPassword && (
          <input type="password" autoComplete="current-password" placeholder="Current password" value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)} required />
        )}
        <input type="password" autoComplete="new-password" minLength={8} maxLength={128} placeholder="New password (min 8 chars)"
          value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
        <button type="submit">{hasPassword ? 'Update password' : 'Set password'}</button>
      </form>
      {pwMsg && <p className="status-line ok">{pwMsg}</p>}
      {pwErr && <p className="status-line error">{pwErr}</p>}
    </section>
  );
}

/**
 * The secret link a calendar app subscribes to: the public events plus your shortlist.
 * Only a hash is kept, so the link is shown once, when it is made; making another replaces the old one.
 */
function CalendarLink() {
  const [exists, setExists] = useState<boolean | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.calendarLink().then((r) => setExists(r.exists)).catch((err) => setError((err as Error).message)); }, []);

  const run = async (fn: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const make = () => run(async () => { setUrl((await api.makeCalendarLink()).url); setExists(true); });
  const revoke = () => run(async () => { await api.revokeCalendarLink(); setUrl(''); setExists(false); });

  return (
    <section className="calendarlink">
      <h2><UiIcon icon={Calendar} size={18} /> Calendar link</h2>
      <p className="hint">Subscribe from Google Calendar, Apple Calendar or Outlook to see the public events, minus any you have hidden. Add <code>?starred=1</code> to the end for your shortlist only. Anyone with the link can read the feed, so keep it to yourself.</p>
      {url && (
        <>
          <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Calendar link" />
          <p className="hint">Copy it now. It cannot be shown again; make a new one if you lose it.</p>
        </>
      )}
      <div className="eventcard__actions">
        <button className="primary" disabled={busy || exists === null} onClick={() => void make()}>{exists ? 'Make a new link' : 'Make a link'}</button>
        {exists && <button disabled={busy} onClick={() => void revoke()}>Turn it off</button>}
        {exists && !url && <span className="hint">You have a link. Making a new one stops the old one working.</span>}
      </div>
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}

/** Scoped personal API keys for native mobile apps, scripts, and direct API usage. */
function PersonalApiKeys() {
  const [keys, setKeys] = useState<Awaited<ReturnType<typeof api.apiKeys>>['keys']>([]);
  const [availableScopes, setAvailableScopes] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['spots:read', 'events:read', 'light:read']);
  const [expiresInDays, setExpiresInDays] = useState('90');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () =>
    api.apiKeys()
      .then((res) => {
        setKeys(res.keys);
        setAvailableScopes(res.availableScopes);
      })
      .catch((err) => setError((err as Error).message));

  useEffect(() => { void load(); }, []);

  const toggleScope = (scope: string) => {
    setSelectedScopes((cur) => (cur.includes(scope) ? cur.filter((s) => s !== scope) : [...cur, scope]));
  };

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !selectedScopes.length) return;
    setBusy(true);
    setError('');
    setCreatedKey(null);
    try {
      const days = expiresInDays.trim() ? Number(expiresInDays) : null;
      const res = await api.createApiKey({ name: name.trim(), scopes: selectedScopes, expiresInDays: days });
      setCreatedKey(res.key);
      setName('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError('');
    try {
      await api.revokeApiKey(id);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="calendarlink">
      <h2><UiIcon icon={Key} size={18} /> Personal API keys</h2>
      <p className="hint">
        Use scoped API keys with <code>Authorization: Bearer ps_live_…</code> or <code>X-API-Key</code> from scripts and native apps.{' '}
        <a href="/api/docs" target="_blank" rel="noopener noreferrer">Open interactive API docs</a> ·{' '}
        <a href="/api/openapi.json" target="_blank" rel="noopener noreferrer">openapi.json</a>
      </p>
      {createdKey && (
        <div className="signinsetup">
          <strong>Copy your new API key now — it will not be shown again:</strong>
          <input readOnly value={createdKey} onFocus={(e) => e.target.select()} aria-label="New API key" />
        </div>
      )}
      <form onSubmit={(e) => void create(e)} className="apikey-form">
        <div className="formrow">
          <label>Key name</label>
          <input value={name} maxLength={60} placeholder="e.g. iOS App or CLI" onChange={(e) => setName(e.target.value)} />
          <input type="number" min={1} max={365} value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)}
            className="input--narrow" title="Expiry in days (blank = never)" placeholder="Days" aria-label="Expiry in days" />
          <button type="submit" className="primary" disabled={busy || !name.trim() || !selectedScopes.length}>Create key</button>
        </div>
        <div className="chiprow mt-2">
          {Object.entries(availableScopes).map(([scope, desc]) => (
            <button key={scope} type="button" className={`chip${selectedScopes.includes(scope) ? ' active' : ''}`}
              title={desc} onClick={() => toggleScope(scope)}>
              {scope}
            </button>
          ))}
        </div>
      </form>
      {keys.length > 0 && (
        <div className="mt-3 stack-2">
          {keys.map((k) => (
            <div key={k.id} className="eventcard__actions">
              <span>
                <strong>{k.name}</strong> <code>{k.prefix}…</code>{' '}
                <span className="hint">
                  {k.scopes.join(', ')} · created {k.createdAt.slice(0, 10)}
                  {k.lastUsedAt ? ` · last used ${k.lastUsedAt.slice(0, 10)}` : ''}
                  {k.expiresAt ? ` · expires ${k.expiresAt.slice(0, 10)}` : ''}
                </span>
              </span>
              <button type="button" disabled={busy} onClick={() => void revoke(k.id)}>Revoke</button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}

/** Apps (like Convoyage) you have let act as you. Signing out does not disconnect them; this does. */
function ConnectedApps() {
  const [apps, setApps] = useState<Awaited<ReturnType<typeof api.connectedApps>> | null>(null);
  const [error, setError] = useState('');
  const load = () => api.connectedApps().then(setApps).catch((err) => setError((err as Error).message));
  useEffect(() => { void load(); }, []);
  const disconnect = (id: string) => api.disconnectApp(id).then(load).catch((err) => setError((err as Error).message));
  if (apps && !apps.length && !error) return null;
  return (
    <section className="calendarlink">
      <h2>Connected apps</h2>
      {apps?.map((a) => (
        <div key={a.id} className="eventcard__actions">
          <span><strong>{a.name}</strong> <span className="hint">{a.scopes.join(', ')} · connected {a.createdAt.slice(0, 10)} · {a.lastUsedAt ? `last used ${a.lastUsedAt.slice(0, 10)}` : 'never used'}</span></span>
          <button onClick={() => void disconnect(a.id)}>Disconnect</button>
        </div>
      ))}
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}

function Users({ me }: { me: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState('');

  const load = () => api.users().then(setUsers).catch((err) => setError((err as Error).message));
  useEffect(() => { void load(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); await load(); } catch (err) { setError((err as Error).message); }
  };

  return (
    <section>
      <h2><UiIcon icon={UsersIcon} size={18} /> Users</h2>
      <table className="triptable">
        <thead><tr><th>User</th><th>Role</th><th>Since</th><th /></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.username}{u.id === me.id && <span className="hint"> (you)</span>}{u.banned && <span className="hint"> · suspended</span>}</td>
              <td>
                <select value={u.role} disabled={u.id === me.id} className="w-auto" onChange={(e) => void run(() => api.updateUser(u.id, { role: e.target.value as Role }))}>
                  <option value="contributor">contributor</option>
                  <option value="moderator">moderator</option>
                  <option value="admin">admin</option>
                </select>
              </td>
              <td className="hint">{new Date(u.created_at).toLocaleDateString()}</td>
              <td className="nowrap">
                {u.id !== me.id && <button onClick={() => void run(() => api.updateUser(u.id, { banned: !u.banned }))}>{u.banned ? 'Reinstate' : 'Suspend'}</button>}{' '}
                {u.id !== me.id && <button className="danger" onClick={() => { if (confirm(`Delete ${u.username}?`)) void run(() => api.deleteUser(u.id)); }}>Delete</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}
