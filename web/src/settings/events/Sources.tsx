import { Armchair, Bug, Calendar, Car, Globe, Link2, List, Search, Ticket, UiIcon, X } from '../../components/UiIcon.js';
import { SaveBar, SecretField, SetUpNotice, StatusLine, useEventSettings } from './shared.js';

/** The states the car-meet feed covers, in the order its own sitemap lists them. */
const MIDNIGHTSPEC_STATES = ['nsw', 'vic', 'qld', 'wa', 'sa', 'nt'];

/** Where events come from: keys, switches and lists for each source. */
export default function Sources() {
  const s = useEventSettings();
  const { draft, set, statusFor } = s;
  if (s.notSetUp) return <SetUpNotice />;
  if (!draft) return s.error ? <p className="status-line error">{s.error}</p> : <p className="hint">Loading</p>;

  const listEditor = (label: string, values: string[], onChange: (next: string[]) => void, placeholder: string) => (
    <>
      {values.map((v, i) => (
        <div className="feedrow" key={i}>
          <input value={v} placeholder={placeholder} onChange={(e) => onChange(values.map((x, j) => (j === i ? e.target.value : x)))} />
          <button type="button" aria-label="Remove" onClick={() => onChange(values.filter((_, j) => j !== i))}><UiIcon icon={X} size={16} /></button>
        </div>
      ))}
      <button onClick={() => onChange([...values, ''])}>+ Add {label}</button>
    </>
  );

  return (
    <>
      <section>
        <h2>
          <UiIcon icon={Ticket} size={18} /> Ticketmaster
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.ticketmaster !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, ticketmaster: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Concerts, sports, theater. Free key (5,000 calls/day) from{' '}
          <a href="https://developer.ticketmaster.com/" target="_blank" rel="noreferrer">
            developer.ticketmaster.com
          </a>
          .
        </p>
        <SecretField
          label="API key"
          value={draft.ticketmasterKey}
          isSet={Boolean(draft.secretsSet?.ticketmasterKey)}
          onChange={(v) => set({ ticketmasterKey: v })}
        />
        <StatusLine status={statusFor('ticketmaster')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Armchair} size={18} /> SeatGeek
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.seatgeek !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, seatgeek: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Concerts and sports, often complements Ticketmaster. Free client ID from{' '}
          <a href="https://seatgeek.com/account/develop" target="_blank" rel="noreferrer">
            seatgeek.com/account/develop
          </a>
          .
        </p>
        <SecretField
          label="Client ID"
          value={draft.seatgeekClientId}
          isSet={Boolean(draft.secretsSet?.seatgeekClientId)}
          onChange={(v) => set({ seatgeekClientId: v })}
        />
        <StatusLine status={statusFor('seatgeek')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Ticket} size={18} /> Eventbrite
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.eventbrite !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, eventbrite: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Eventbrite removed public search, so this follows specific organizers. Get a private token at{' '}
          <a href="https://www.eventbrite.com/platform/api-keys" target="_blank" rel="noreferrer">
            eventbrite.com/platform/api-keys
          </a>
          . Organizer IDs are the number in an organizer page URL (eventbrite.com/o/name-<strong>1234567890</strong>).
        </p>
        <SecretField
          label="Private token"
          value={draft.eventbriteToken}
          isSet={Boolean(draft.secretsSet?.eventbriteToken)}
          onChange={(v) => set({ eventbriteToken: v })}
        />
        <label className="hint">Organizer IDs</label>
        {listEditor('organizer', draft.eventbriteOrganizerIds, (v) => set({ eventbriteOrganizerIds: v }), '1234567890')}
        <StatusLine status={statusFor('eventbrite')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Globe} size={18} /> Facebook <span className="badge unofficial">unofficial</span>
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.facebook !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, facebook: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Reads Facebook through a real signed-in Chromium, because the feed renders client-side and a plain request
          is answered with a login wall. This violates Meta's terms of service and can break at any time. Open
          facebook.com → DevTools (F12) → Application → Cookies and copy <code>c_user</code> and{' '}
          <code>xs</code> as <code>c_user=…; xs=…</code>. Consider a throwaway account.
        </p>
        <SecretField
          label="Cookie"
          value={draft.fbCookie}
          isSet={Boolean(draft.secretsSet?.fbCookie)}
          placeholder="c_user=100000000000000; xs=abc123…"
          onChange={(v) => set({ fbCookie: v })}
        />
        <label className="toggle" style={{ marginTop: 6 }}>
          <input
            type="checkbox"
            checked={draft.fbUseStealth !== false}
            onChange={(e) => set({ fbUseStealth: e.target.checked })}
          />
          Read through the stealth Chromium browser
        </label>
        <p className="hint">
          The browser does the reading now: Facebook renders its feed client-side, and a plain request is answered
          with a login wall. Turn this off only to fall back to the old HTML reader.
        </p>
        <label className="hint" style={{ display: 'block', marginTop: 10 }}>Chromium DevTools endpoint</label>
        <input
          value={draft.fbBrowserUrl}
          placeholder="http://127.0.0.1:9222"
          onChange={(e) => set({ fbBrowserUrl: e.target.value })}
        />
        <div className="feedrow" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            Feed
            <select
              value={draft.fbSection}
              onChange={(e) => set({ fbSection: e.target.value as 'events' | 'explore' | 'search' })}
            >
              <option value="events">/events</option>
              <option value="explore">/events/explore</option>
              <option value="search">Area search</option>
            </select>
          </label>
          <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            Scroll depth
            <input
              type="number"
              min={1}
              max={20}
              value={draft.fbScrollSteps}
              onChange={(e) => set({ fbScrollSteps: Number(e.target.value) })}
              style={{ width: 80 }}
            />
          </label>
        </div>
        <label className="hint">Search terms (used by Area search; defaults to your city if empty)</label>
        {listEditor('search term', draft.fbSearchTerms, (v) => set({ fbSearchTerms: v }), 'e.g. Portland events')}
        <label className="hint" style={{ display: 'block', marginTop: 10 }}>
          Pages / venues to follow (fallback HTML reader only; the stealth feed follows the section above)
        </label>
        {listEditor('page', draft.fbPages, (v) => set({ fbPages: v }), 'e.g. crystalballroompdx')}
        <StatusLine status={statusFor('facebook')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Search} size={18} /> Web search <span className="badge unofficial">unofficial</span>
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.websearch !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, websearch: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Searches DuckDuckGo, Bing and Mojeek, follows the top results, and reads
          structured <code>schema.org/Event</code> data out of the pages it lands on.
          No key needed. This is the source that finds the things nobody lists on a
          ticketing site — car club runs, council calendars, showground programmes,
          pub gig listings.
        </p>
        <p className="hint">
          Queries come from the <b>topics</b> you picked under Location, run against
          every area. Search engines quietly return empty pages rather than errors when
          pushed too hard, so a refresh spends a fixed budget spread across areas and
          rotates through the rest next time. Large aggregators that block scraping are
          skipped automatically.
        </p>
        <label className="hint">Extra search terms — added to whatever the topics produce</label>
        {listEditor(
          'search term',
          draft.webSearchTerms,
          (v) => set({ webSearchTerms: v }),
          'e.g. Bathurst 1000 support events'
        )}
        <label className="hint">Search engines to use, tried in this order</label>
        <div className="formrow">
          {['duckduckgo', 'mojeek', 'bing'].map((name) => {
            const off = draft.webSearchDisabledEngines ?? [];
            return (
              <label key={name} style={{ marginRight: 12 }}>
                <input
                  type="checkbox"
                  checked={!off.includes(name)}
                  onChange={(e) =>
                    set({
                      webSearchDisabledEngines: e.target.checked ? off.filter((n) => n !== name) : [...off, name],
                    })
                  }
                />{' '}
                {name}
              </label>
            );
          })}
        </div>
        <StatusLine status={statusFor('websearch')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Calendar} size={18} /> Calendar feeds (iCal)
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.ical !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, ical: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Many city tourism sites, parks departments, and venues publish .ics calendar feeds — great for festivals and
          free public events. Paste feed URLs here.
        </p>
        {draft.icalFeeds.map((f, i) => (
          <div className="feedrow" key={i}>
            <input
              style={{ maxWidth: 200 }}
              value={f.name}
              placeholder="Name"
              onChange={(e) =>
                set({ icalFeeds: draft.icalFeeds.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })
              }
            />
            <input
              value={f.url}
              placeholder="https://…/events.ics"
              onChange={(e) =>
                set({ icalFeeds: draft.icalFeeds.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })
              }
            />
            <button type="button" aria-label="Remove" onClick={() => set({ icalFeeds: draft.icalFeeds.filter((_, j) => j !== i) })}><UiIcon icon={X} size={16} /></button>
          </div>
        ))}
        <button onClick={() => set({ icalFeeds: [...draft.icalFeeds, { name: '', url: '' }] })}>+ Add feed</button>
        <StatusLine status={statusFor('ical')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Bug} size={18} /> Web crawler
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.crawler !== false}
              onChange={(e) => set({ enabledSources: { ...draft.enabledSources, crawler: e.target.checked } })}
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          A separate program that runs beside this one, following venue and council
          sites outwards from a search and reading the <code>schema.org</code> data
          most of them publish. It keeps its own database and is <em>asked</em> for
          what it has found — it never writes here, so switching it off above stops
          this app looking and changes nothing else. It obeys <code>robots.txt</code>
          and waits between requests to the same site.
        </p>
        <div className="formrow">
          <label>Crawler URL</label>
          <input
            value={draft.crawlerUrl}
            placeholder="http://crawler:3002"
            onChange={(e) => set({ crawlerUrl: e.target.value })}
          />
        </div>
        <p className="hint">
          Blank uses <code>CRAWLER_URL</code>, which docker-compose sets for you.
          It searches for your topics and extra search terms in each of your
          areas, and is told about any change the moment you save.
        </p>
        <label className="hint">
          Sites to crawl — read every six hours, along with the pages they link to
        </label>
        {listEditor(
          'address',
          draft.crawlerUrls ?? [],
          (v) => set({ crawlerUrls: v }),
          'e.g. https://www.bathurst.nsw.gov.au/whats-on'
        )}
        <StatusLine status={statusFor('crawler')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={Car} size={18} /> MIDNIGHT_SPEC car meets
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.midnightspec !== false}
              onChange={(e) =>
                set({ enabledSources: { ...draft.enabledSources, midnightspec: e.target.checked } })
              }
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Australian car meets, track days, drift nights and Cars &amp; Coffee, from{' '}
          <a href="https://meets.midnightspec.com" target="_blank" rel="noreferrer">
            meets.midnightspec.com
          </a>
          . Needs no key. It is a national feed, so listings are kept only where the
          town matches one of your areas — leave the states below unticked unless
          you want to skip fetching some of them.
        </p>
        <div className="formrow">
          <label>States</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            {MIDNIGHTSPEC_STATES.map((state) => (
              <label className="toggle" key={state} style={{ fontWeight: 400 }}>
                <input
                  type="checkbox"
                  checked={draft.midnightspecStates.includes(state)}
                  onChange={(e) =>
                    set({
                      midnightspecStates: e.target.checked
                        ? [...draft.midnightspecStates, state]
                        : draft.midnightspecStates.filter((s) => s !== state),
                    })
                  }
                />{' '}
                {state.toUpperCase()}
              </label>
            ))}
          </div>
        </div>
        <p className="hint" style={{ marginTop: 0 }}>
          {draft.midnightspecStates.length === 0
            ? 'None ticked — all six states are read.'
            : `Reading ${draft.midnightspecStates.length} of 6 states.`}
        </p>
        <StatusLine status={statusFor('midnightspec')} />
      </section>

      <section>
        <h2>
          <UiIcon icon={List} size={18} /> AllEvents.in <span className="badge unofficial">unofficial</span>
          <label className="toggle toggle--end">
            <input
              type="checkbox"
              checked={draft.enabledSources.allevents !== false}
              onChange={(e) =>
                set({ enabledSources: { ...draft.enabledSources, allevents: e.target.checked } })
              }
            />{' '}
            enabled
          </label>
        </h2>
        <p className="hint">
          Upcoming public events from{' '}
          <a href="https://allevents.in" target="_blank" rel="noreferrer">
            allevents.in
          </a>{' '}
          city pages, read from the structured data each page publishes. Needs no key. The page follows
          the area's name — a Bathurst area reads allevents.in/bathurst — and a town the site does not
          cover simply brings in nothing.
        </p>
        <StatusLine status={statusFor('allevents')} />
      </section>

      {s.sources
        .filter((src) => Boolean(src.pluginId))
        .map((src) => (
          <section key={src.name}>
            <h2>
              <UiIcon icon={Link2} size={18} /> {src.label}{' '}
              {src.unofficial && <span className="badge unofficial">unofficial</span>}{' '}
              <span className="badge" title={`Plugin: ${src.pluginId}`}>
                plugin: {src.pluginName ?? src.pluginId}
              </span>
              <label className="toggle toggle--end">
                <input
                  type="checkbox"
                  checked={draft.enabledSources[src.name] !== false}
                  onChange={(e) =>
                    set({ enabledSources: { ...draft.enabledSources, [src.name]: e.target.checked } })
                  }
                />{' '}
                enabled
              </label>
            </h2>
            <p className="hint">
              {src.description || `Custom event provider registered by the ${src.pluginName ?? src.pluginId} plugin.`} Configure its credentials or options under{' '}
              <b>System → Plugins</b>.
            </p>
            <StatusLine status={src} />
          </section>
        ))}

      <SaveBar save={s.save} dirty={s.dirty} saved={s.saved} busy={s.busy} error={s.error} canRefresh={draft.lat != null} />
    </>
  );
}
