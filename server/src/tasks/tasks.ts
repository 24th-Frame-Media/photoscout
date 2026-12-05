import { createRegistry } from './registry.js';
import { db } from '../db.js';
import { getSettings, Settings, tfnswKey } from '../settings.js';
import { syncRemote } from '../share.js';
import { deleteExpiredSessions } from '../authStore.js';
import { runRailTask } from '../sources/rail.js';
import { runCandidatesTask } from '../sources/osm.js';
import { importStaticGtfs, TrainFeedName } from '../feeds/trains.js';
import { locationAiAvailable, runCandidateEnrichment } from '../locationEnrich.js';

interface RemoteRow { id: string; owner_id: string; url: string }

const store = { get: db.getKv, set: db.setKv };
export const tasks = createRegistry(store);

/** Home plus every extra area: every ingestion source filters to these. */
function areasOf(settings: Settings) {
  return [settings.home, ...settings.areas];
}

tasks.register({
  name: 'sync-remotes',
  label: 'Sync remotes',
  description: 'Pull every configured remote instance\'s share link and upsert its spots and places.',
  schedule: '0 6 * * *', // daily at 6am
  intervalMinutes: () => 24 * 60,
  enabled: () => true,
  run: async (log) => {
    const remotes = db.handle.prepare('SELECT id, owner_id, url FROM remotes').all() as unknown as RemoteRow[];
    const allowPrivate = getSettings(db).allowPrivateRemotes;
    let ok = 0;
    let failed = 0;
    for (const remote of remotes) {
      try {
        const result = await syncRemote(db, remote, allowPrivate);
        db.handle.prepare('UPDATE remotes SET last_sync = ?, last_error = NULL WHERE id = ?').run(new Date().toISOString(), remote.id);
        log(`${remote.url}: ${result.places} places, ${result.spots} spots`);
        ok++;
      } catch (err) {
        const message = (err as Error).message;
        db.handle.prepare('UPDATE remotes SET last_error = ? WHERE id = ?').run(message, remote.id);
        log(`${remote.url}: failed — ${message}`);
        failed++;
      }
    }
    return { ok: failed === 0, message: `${ok} synced, ${failed} failed` };
  },
});

tasks.register({
  name: 'housekeeping',
  label: 'Housekeeping',
  description: 'Drop expired sessions, auth tokens, and cached answers that have passed their date.',
  schedule: '30 3 * * *',
  intervalMinutes: () => 24 * 60,
  enabled: () => true,
  run: async () => {
    const now = new Date().toISOString();
    deleteExpiredSessions(db);
    const { changes } = db.handle.prepare('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at < ?').run(now);
    const emailDropped = db.handle.prepare('DELETE FROM email_auth_tokens WHERE expires_at < ?').run(now).changes;
    const codesDropped = db.handle.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(now).changes;
    const tokensDropped = db.handle
      .prepare('DELETE FROM oauth_tokens WHERE expires_at < ?')
      .run(now).changes;
    const authDropped = Number(emailDropped) + Number(codesDropped) + Number(tokensDropped);
    return {
      ok: true,
      message: `${changes} expired cache rows${authDropped ? `, ${authDropped} expired auth rows` : ''} dropped`,
    };
  },
});

tasks.register({
  name: 'rail-network',
  label: 'Rail network',
  description: 'Pull the rail lines and nearby industrial/mine sites from OpenStreetMap Overpass for the configured areas.',
  schedule: '0 4 * * 1', // Monday 4am
  intervalMinutes: () => 7 * 24 * 60,
  enabled: () => true,
  run: (log) => runRailTask(db, areasOf(getSettings(db)), log),
});

tasks.register({
  name: 'candidates',
  label: 'Candidate spots',
  description: 'Pull photogenic OpenStreetMap features and clusters of geotagged Wikimedia Commons photos for the configured areas.',
  schedule: '0 4 * * 2', // Tuesday 4am, off rail-network's hour
  intervalMinutes: () => 7 * 24 * 60,
  enabled: () => true,
  run: (log) => runCandidatesTask(db, areasOf(getSettings(db)), log),
});

tasks.register({
  name: 'candidates-enrich',
  label: 'Enrich candidate spots (AI)',
  description: 'Score, vet, and tag OpenStreetMap candidate spots with configured System One decision and/or text models.',
  schedule: '30 4 * * 2', // Tuesday 4:30am, after candidates refresh
  intervalMinutes: () => 7 * 24 * 60,
  enabled: () => locationAiAvailable(),
  run: (log) => runCandidateEnrichment(db, log),
});

function trainsStaticTask(feed: TrainFeedName, cron: string) {
  tasks.register({
    name: `trains-static-${feed}`,
    label: `Trains timetable: ${feed}`,
    description: `Pull the ${feed} GTFS static timetable and keep only trips touching the configured areas.`,
    schedule: cron,
    intervalMinutes: () => 7 * 24 * 60,
    lockGroup: 'trains-static',
    enabled: () => Boolean(tfnswKey(db)),
    run: (log) => {
      const key = tfnswKey(db);
      if (!key) return Promise.resolve({ ok: true, message: 'Not configured (no TfNSW API key)' });
      return importStaticGtfs(db, feed, key, areasOf(getSettings(db)), log);
    },
  });
}
trainsStaticTask('nswtrains', '0 5 * * 1');
trainsStaticTask('sydneytrains', '0 5 * * 2');
