import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS, sanitizeOnnxSettings, Settings } from './sources/types.js';

/** Where everything this app keeps on disk lives, database and flyers alike. */
// Its own folder inside the app's data, with its own database: the events engine
// was a separate service and its tables stay apart from the map's.
// EVENT_SCOUT_DATA points a test or an audit at a copy.
export const dataDir = process.env.EVENT_SCOUT_DATA
  ? path.resolve(process.env.EVENT_SCOUT_DATA)
  : path.join(
      process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR)
        // Under the test runner with nowhere named, a scratch folder: never the real data.
        : process.env.NODE_TEST_CONTEXT ? path.join(os.tmpdir(), 'photoscout-events-test')
        : path.resolve(import.meta.dirname, '../../../data'),
      'events');
fs.mkdirSync(dataDir, { recursive: true });

/**
 * Wait for a busy database rather than failing at once.
 *
 * SQLite's default is to give up immediately, which is wrong everywhere this
 * runs: the test files open the same database in parallel processes and raced
 * each other's migrations on a fresh one, and in production the nightly
 * VACUUM INTO backup reads while the app is writing.
 */
export const db = new DatabaseSync(path.join(dataDir, 'event-scout.db'), { timeout: 5000 });
// Set as it opens: switching to WAL below takes a lock too, and the parallel
// test processes failed on it with "database is locked" before this waited.
db.exec('PRAGMA journal_mode = WAL');
// WAL with NORMAL skips the per-commit fsync; a crash can drop the last
// transaction but never corrupt the database, and a full fsync per row stalls
// the event loop on slow disks.
db.exec('PRAGMA synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  start_time TEXT NOT NULL,
  end_time TEXT,
  venue_name TEXT DEFAULT '',
  address TEXT DEFAULT '',
  lat REAL,
  lng REAL,
  url TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  category TEXT DEFAULT '',
  price_text TEXT DEFAULT '',
  is_online INTEGER DEFAULT 0,
  photo_score REAL DEFAULT 0,
  starred INTEGER DEFAULT 0,
  hidden INTEGER DEFAULT 0,
  dedupe_group TEXT DEFAULT '',
  last_seen_at TEXT,
  UNIQUE(source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_time);
CREATE INDEX IF NOT EXISTS idx_events_group ON events(dedupe_group);

CREATE TABLE IF NOT EXISTS source_status (
  name TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  message TEXT DEFAULT '',
  last_fetch TEXT,
  count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

/**
 * Add a column unless it is already there.
 *
 * The snapshot of column names is read once and then acted on, which is a race
 * whenever two processes open the same file at once: both read a table without
 * `llm_category`, both try to add it, and the loser dies on "duplicate column
 * name". It showed up in CI, where the test runner gives each file its own
 * process and the database starts empty, and it never showed up locally, where
 * the database is already migrated and no ALTER runs at all.
 *
 * Treating a duplicate as success is the whole fix: the column exists, which is
 * all the caller wanted. Two containers sharing a volume would race the same
 * way, so this is worth more than getting the tests green.
 */
function addColumn(cols: string[], name: string, declaration: string): void {
  if (cols.includes(name)) return;
  try {
    db.exec(`ALTER TABLE events ADD COLUMN ${name} ${declaration}`);
  } catch (err) {
    if (!/duplicate column name/i.test((err as Error).message)) throw err;
  }
}

const TEXT_COLUMN = "TEXT NOT NULL DEFAULT ''";

/**
 * Past events are archived rather than deleted: a year of history is what makes
 * "where was busy last Bathurst 1000" answerable, and it pairs with the
 * density time-series. Added here so existing databases pick it up.
 */
function migrate(): void {
  const cols = (db.prepare('PRAGMA table_info(events)').all() as { name: string }[]).map((c) => c.name);
  addColumn(cols, 'archived', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(cols, 'archived_at', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_archived ON events(archived)');
  // Manual merges, kept apart from dedupe_group so a refresh cannot undo them:
  // recomputing dedupe groups rewrites that column on every pass.
  addColumn(cols, 'manual_group', TEXT_COLUMN);
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_manual ON events(manual_group)');
  // Which listing of a merge speaks for it. See orderMembers in merge.ts.
  addColumn(cols, 'manual_parent', 'INTEGER NOT NULL DEFAULT 0');
  // Remembers that we already tried to place an event. Without it the geocode
  // pass reworks the same earliest rows every refresh and never reaches the rest.
  addColumn(cols, 'geocode_tried', 'INTEGER NOT NULL DEFAULT 0');

  /**
   * What a local model made of a listing, kept beside the scraped values
   * rather than on top of them.
   *
   * This is the whole safety of the enrichment pass. `reclassifyAll` and
   * `repairAddresses` rewrite category, address and description on every
   * refresh, so anything written in place would be overwritten within the hour
   * and the two would fight. Apart, the model only ever offers an alternative:
   * turning the task off restores exactly the previous behaviour, and a bad run
   * cannot damage anything that was scraped.
   */
  for (const col of ['llm_description', 'llm_title', 'llm_category', 'llm_venue_name', 'llm_address', 'llm_price_text']) {
    addColumn(cols, col, TEXT_COLUMN);
  }
  // '' until the vet job has answered; the note is '' for an event and the
  // model's reason for anything else. See enrich/schema.ts.
  addColumn(cols, 'llm_vet_note', "TEXT NOT NULL DEFAULT ''");
  addColumn(cols, 'llm_vetted_at', "TEXT NOT NULL DEFAULT ''");
  addColumn(cols, 'llm_photo_score', 'REAL');
  addColumn(cols, 'manual_vet', TEXT_COLUMN);
  addColumn(cols, 'manual_vet_reason', TEXT_COLUMN);
  // The date check. A start the listing's own words were found to support, held
  // beside the scraped one like everything else here: ISO UTC, '' for none,
  // with the end, whether it is a day alone, and the words quoted. Status is
  // '' for a listing that is on, else cancelled, postponed or sold_out, with
  // the quotation that says so. See enrich/when.ts.
  addColumn(cols, 'llm_start_time', TEXT_COLUMN);
  addColumn(cols, 'llm_end_time', TEXT_COLUMN);
  addColumn(cols, 'llm_date_only', 'INTEGER');
  addColumn(cols, 'llm_when_note', TEXT_COLUMN);
  addColumn(cols, 'llm_status', TEXT_COLUMN);
  addColumn(cols, 'llm_status_note', TEXT_COLUMN);

  /**
   * One row per event already looked at, keyed by a hash of the text that was
   * looked at plus the model and prompt version.
   *
   * Without this every run would re-process the whole database; with it an
   * event costs one inference ever, and is reconsidered only when its own text
   * changes or the model does. Kept in its own table so clearing it — the way
   * to force a re-run — cannot touch the events.
   */
  /**
   * What a person changed by hand, from edit mode on the Events page.
   *
   * The fourth opinion about a listing, and the only one that is always right:
   * these beat the scraped value, the flyer and the model alike. Their own
   * columns for the same reason as the other two — the refresh rewrites the
   * scraped columns on every pass, so anything written over the top would last
   * until the next refresh and no longer. Empty means "not edited", which is
   * what makes clearing a field the way to go back to what was scraped.
   */
  for (const col of [
    'edit_title', 'edit_description', 'edit_start_time', 'edit_end_time', 'edit_venue_name',
    'edit_address', 'edit_category', 'edit_price_text', 'edit_image_url',
  ]) {
    addColumn(cols, col, TEXT_COLUMN);
  }
  // Nullable rather than '' because 0 is a meaningful score, so "unset" needs
  // to be a different value from "set to nothing".
  addColumn(cols, 'edit_photo_score', 'REAL');

  /**
   * What a vision model read off the event's flyer. Its own columns, kept apart
   * from both the scraped values and the text model's, so the three can be
   * chosen between rather than overwriting one another.
   */
  for (const col of ['vision_venue_name', 'vision_address', 'vision_price_text', 'vision_note']) {
    addColumn(cols, col, TEXT_COLUMN);
  }

  // The source gave a day and no clock time. Kept so the page can say
  // "Thursday" instead of printing the midnight the day is stored as.
  addColumn(cols, 'date_only', 'INTEGER NOT NULL DEFAULT 0');

  // When this app first saw the listing, for "Recently found". Written on
  // insert and never again, so a refresh that sees it a second time does not
  // make it new. Rows from before the column stay NULL: when they were found is
  // not known, and calling it "now" would put every one of them in the filter.
  addColumn(cols, 'first_seen_at', 'TEXT');

  db.exec(`
    CREATE TABLE IF NOT EXISTS event_enrichment (
      event_id INTEGER PRIMARY KEY,
      content_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      ok INTEGER NOT NULL DEFAULT 1,
      note TEXT DEFAULT '',
      enriched_at TEXT NOT NULL
    )
  `);

  /**
   * The model's answer to "are these two listings one event", one row per pair.
   *
   * Keyed on source and source id rather than the row id, which is the
   * identity a listing keeps when it is purged and found again. The hash is
   * over what the model was shown, so a changed listing is asked about again;
   * 'person' stands for an answer a person gave by splitting a group, which
   * nothing the listing says can overturn. See enrich/dupes.ts.
   */
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_pair_verdict (
      a_key TEXT NOT NULL,
      b_key TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      same INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      PRIMARY KEY (a_key, b_key)
    )
  `);

  /** The same bookkeeping for the flyer pass, keyed on the image it read. */
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_vision (
      event_id INTEGER PRIMARY KEY,
      content_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      ok INTEGER NOT NULL DEFAULT 1,
      note TEXT DEFAULT '',
      read_at TEXT NOT NULL
    )
  `);

  /** Always-on local CPU ONNX front-door scoring cache. */
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_onnx (
      event_id TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      is_event_prob REAL NOT NULL,
      not_event_reason TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      category_conf REAL NOT NULL DEFAULT 0,
      photo_score INTEGER NOT NULL DEFAULT 0,
      uncertain INTEGER NOT NULL DEFAULT 0,
      latency_ms REAL NOT NULL DEFAULT 0,
      ran_at INTEGER NOT NULL
    )
  `);
}
migrate();

export function getKv(key: string): string | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setKv(key: string, value: string): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getSettings(): Settings {
  const raw = getKv('settings');
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    const merged = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      enabledSources: { ...DEFAULT_SETTINGS.enabledSources, ...(parsed.enabledSources ?? {}) },
    };
    return {
      ...merged,
      ...sanitizeOnnxSettings(merged),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  setKv('settings', JSON.stringify(settings));
}
