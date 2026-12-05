import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photoscout-onnx-test-'));
process.env.EVENT_SCOUT_DATA = tmpDir;
const onnxRoot = path.join(tmpDir, 'custom-onnx');
const datasetsRoot = path.join(tmpDir, 'custom-datasets');
process.env.PHOTOSCOUT_ONNX_DIR = onnxRoot;
process.env.PHOTOSCOUT_DATASETS_DIR = datasetsRoot;

const { db, getSettings, saveSettings } = await import('../../src/events/db.js');
const { DEFAULT_SETTINGS } = await import('../../src/events/sources/types.js');
const { ALL_CATEGORIES } = await import('../../src/events/sources/topics.js');
const {
  clearOnnxCache,
  formatEventText,
  listOnnxModels,
  runOnnxPass,
  scoreEventWithOnnx,
  setOnnxRuntimeForTest,
} = await import('../../src/events/onnx/runner.js');
const { exportOnnxDataset, getOnnxDatasetStats } = await import('../../src/events/onnx/dataset.js');
const { chooseFields } = await import('../../src/events/merge.js');
const { vetting } = await import('../../src/events/cull.js');
const { bumpEventsVersion, getMergedEvents } = await import('../../src/events/events.js');
const { clearEnrichment, runEnrichment } = await import('../../src/events/enrich/pipeline.js');
const { setProvidersForTest } = await import('../../src/events/llm/router.js');
const { eventsApi } = await import('../../src/events/index.js');
import type { Provider } from '../../src/events/llm/types.js';
import type { EventRow } from '../../src/events/merge.js';

const FUTURE_ISO = new Date(Date.now() + 7 * 86_400_000).toISOString();

function writeMockBundle(
  id: string,
  opts: {
    createdAt?: string;
    int8?: boolean;
    omitTokenizer?: boolean;
    maxLength?: number;
    inputNames?: string[];
  } = {},
): string {
  const dir = path.join(onnxRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      id,
      name: `PhotoScout ${id}`,
      version: '1.0.0',
      baseModel: 'sentence-transformers/all-MiniLM-L6-v2',
      createdAt: opts.createdAt ?? '2026-12-01T00:00:00.000Z',
      maxLength: opts.maxLength ?? 256,
      inputNames: opts.inputNames ?? ['input_ids', 'attention_mask', 'token_type_ids'],
      labels: {
        notEventReason: ['event', 'tickets', 'recap', 'news', 'promo', 'season', 'other'],
        category: ALL_CATEGORIES,
      },
    }),
    'utf8',
  );
  if (!opts.omitTokenizer) {
    fs.writeFileSync(path.join(dir, 'tokenizer.json'), JSON.stringify({ version: '1.0' }), 'utf8');
  }
  fs.writeFileSync(path.join(dir, opts.int8 === false ? 'model.onnx' : 'model.int8.onnx'), 'fake-onnx', 'utf8');
  return dir;
}

function resetDb(): void {
  db.exec('DELETE FROM event_onnx; DELETE FROM event_enrichment; DELETE FROM events;');
  saveSettings({ ...DEFAULT_SETTINGS });
  bumpEventsVersion();
}

function insertEvent(
  sourceId: string,
  title: string,
  over: Partial<{
    description: string;
    venue_name: string;
    address: string;
    category: string;
    photo_score: number;
    starred: number;
    archived: number;
    llm_vet_note: string;
    llm_vetted_at: string;
    llm_category: string;
    llm_photo_score: number | null;
    edit_category: string;
    edit_photo_score: number | null;
    manual_vet: string;
    manual_vet_reason: string;
  }> = {},
): number {
  const res = db
    .prepare(
      `INSERT INTO events (
        source, source_id, title, description, start_time, venue_name, address,
        category, photo_score, starred, archived, dedupe_group, first_seen_at,
        llm_vet_note, llm_vetted_at, llm_category, llm_photo_score,
        edit_category, edit_photo_score, manual_vet, manual_vet_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'crawler',
      sourceId,
      title,
      over.description ?? 'Monthly local event.',
      FUTURE_ISO,
      over.venue_name ?? 'Mount Panorama',
      over.address ?? 'Bathurst NSW',
      over.category ?? 'Event',
      over.photo_score ?? 25,
      over.starred ?? 0,
      over.archived ?? 0,
      `grp-${sourceId}`,
      new Date().toISOString(),
      over.llm_vet_note ?? '',
      over.llm_vetted_at ?? '',
      over.llm_category ?? '',
      over.llm_photo_score ?? null,
      over.edit_category ?? '',
      over.edit_photo_score ?? null,
      over.manual_vet ?? '',
      over.manual_vet_reason ?? '',
    );
  return Number(res.lastInsertRowid);
}

function baseEventRow(over: Partial<EventRow> = {}): EventRow {
  return {
    id: 1,
    source: 'crawler',
    source_id: 's1',
    title: 'Bathurst Drift Day',
    description: 'Open drift practice',
    start_time: FUTURE_ISO,
    end_time: null,
    venue_name: 'Mount Panorama',
    address: 'Bathurst NSW',
    lat: null,
    lng: null,
    url: 'https://example.test/e/1',
    image_url: '',
    category: 'Event',
    price_text: '',
    is_online: 0,
    date_only: 0,
    photo_score: 20,
    archived: 0,
    archived_at: null,
    starred: 0,
    hidden: 0,
    dedupe_group: 'g1',
    manual_group: '',
    manual_parent: 0,
    first_seen_at: '2026-12-01T00:00:00.000Z',
    llm_description: '',
    llm_title: '',
    llm_vet_note: '',
    llm_vetted_at: '',
    llm_category: '',
    llm_venue_name: '',
    llm_address: '',
    llm_price_text: '',
    llm_photo_score: null,
    llm_start_time: '',
    llm_end_time: '',
    llm_date_only: null,
    llm_when_note: '',
    llm_status: '',
    llm_status_note: '',
    vision_venue_name: '',
    vision_address: '',
    vision_price_text: '',
    vision_note: '',
    edit_title: '',
    edit_description: '',
    edit_start_time: '',
    edit_end_time: '',
    edit_venue_name: '',
    edit_address: '',
    edit_category: '',
    edit_price_text: '',
    edit_image_url: '',
    edit_photo_score: null,
    ...over,
  };
}

function makeMockRuntime(
  scoreLogic: (text: string) => {
    isEventLogit: number;
    reasonIdx?: number;
    catIdx: number;
    catPeakLogit?: number;
    scoreLogits?: number[];
  },
  counters?: { sessionsCreated: number; sessionsReleased: number; runs: number; seenTokenTypeIds: boolean[] },
) {
  let capturedText = '';
  return {
    loadTokenizer: async () => (text: string) => {
      capturedText = text;
      return {
        input_ids: [101, 2000, 102],
        attention_mask: [1, 1, 1],
        token_type_ids: [0, 0, 0],
      };
    },
    createSession: async () => {
      if (counters) counters.sessionsCreated++;
      return {
        inputNames: ['input_ids', 'attention_mask', 'token_type_ids'],
        run: async (feeds: Record<string, unknown>) => {
          if (counters) {
            counters.runs++;
            counters.seenTokenTypeIds.push('token_type_ids' in feeds);
          }
          const spec = scoreLogic(capturedText);
          const reasonLogits = new Array<number>(7).fill(-5);
          reasonLogits[spec.reasonIdx ?? 0] = 5;
          const catLogits = new Array<number>(ALL_CATEGORIES.length).fill(0);
          catLogits[spec.catIdx] = spec.catPeakLogit ?? 5;
          const scoreLogits = spec.scoreLogits ?? [-4, -4, -4, -4, 4];
          return {
            is_event_logits: { data: Float32Array.from([spec.isEventLogit]) },
            not_event_reason_logits: { data: Float32Array.from(reasonLogits) },
            category_logits: { data: Float32Array.from(catLogits) },
            photo_appeal_logits: { data: Float32Array.from(scoreLogits) },
          };
        },
        release: async () => {
          if (counters) counters.sessionsReleased++;
        },
      };
    },
    createTensor: (type: 'int64', data: BigInt64Array, dims: readonly number[]) => ({ type, data, dims }),
  };
}

test('formatEventText formats canonical lines, vehicles/disciplines, empty (none), and slices description to 1500 chars', () => {
  const autoText = formatEventText({
    title: 'Bathurst Drift Day',
    venueName: 'Mount Panorama',
    address: 'Bathurst NSW',
    source: 'crawler',
    description: 'Full day tandem drift sessions.',
  });
  assert.equal(
    autoText,
    [
      'Title: Bathurst Drift Day',
      'Venue: Mount Panorama',
      'Address: Bathurst NSW',
      'Source: crawler',
      'Vehicles: Cars',
      'Disciplines: Drift',
      'Description: Full day tandem drift sessions.',
    ].join('\n'),
  );

  const longDesc = 'x'.repeat(2000);
  const plain = formatEventText({
    title: 'Community Bake Sale',
    venue: '',
    address: '',
    source: 'ical',
    description: longDesc,
  });
  assert.equal(
    plain,
    [
      'Title: Community Bake Sale',
      'Venue: (none)',
      'Address: (none)',
      'Source: ical',
      `Description: ${'x'.repeat(1500)}`,
    ].join('\n'),
  );

  const emptyDesc = formatEventText({ title: 'Quiet Meet', source: 'web' });
  assert.match(emptyDesc, /\nDescription: \(none\)$/);
});

test('listOnnxModels handles missing/empty dir, ignores incomplete bundles, and sorts newest first', () => {
  fs.rmSync(onnxRoot, { recursive: true, force: true });
  const empty = listOnnxModels();
  assert.equal(empty.dir, onnxRoot);
  assert.equal(empty.activeModel, null);
  assert.deepEqual(empty.models, []);

  writeMockBundle('v1-old', { createdAt: '2026-11-01T00:00:00.000Z', int8: false });
  writeMockBundle('v2-new', { createdAt: '2026-12-01T00:00:00.000Z', int8: true });
  writeMockBundle('broken-no-tok', { omitTokenizer: true });

  const inv = listOnnxModels();
  assert.equal(inv.models.length, 2);
  assert.equal(inv.activeModel, 'v2-new');
  assert.equal(inv.models[0].id, 'v2-new');
  assert.equal(inv.models[0].quantized, true);
  assert.equal(inv.models[1].id, 'v1-old');
  assert.equal(inv.models[1].quantized, false);

  const explicit = listOnnxModels('v1-old');
  assert.equal(explicit.activeModel, 'v1-old');
});

test('scoreEventWithOnnx, clearOnnxCache, and runOnnxPass compute calibrated heads and upsert event_onnx', async (t) => {
  resetDb();
  fs.rmSync(onnxRoot, { recursive: true, force: true });

  // No bundles -> graceful no-op
  const noop = await runOnnxPass(db, DEFAULT_SETTINGS);
  assert.deepEqual(noop, { model: null, scored: 0, uncertain: 0, skipped: 0, avgLatencyMs: 0 });

  writeMockBundle('bundle-a', { createdAt: '2026-12-02T00:00:00.000Z' });
  const counters = { sessionsCreated: 0, sessionsReleased: 0, runs: 0, seenTokenTypeIds: [] as boolean[] };
  const motorsportIdx = ALL_CATEGORIES.indexOf('Motorsport');
  const musicIdx = ALL_CATEGORIES.indexOf('Live music');

  const restore = setOnnxRuntimeForTest(
    makeMockRuntime((text) => {
      if (text.includes('Tickets On Sale')) {
        // Confident non-event (low prob < 0.30, low category conf doesn't mark non-event uncertain)
        return { isEventLogit: -4, reasonIdx: 1, catIdx: motorsportIdx, catPeakLogit: 0.1, scoreLogits: [5, -4, -4, -4, -4] };
      }
      if (text.includes('Uncertain Fair')) {
        // Near 0.5 boundary -> uncertain
        return { isEventLogit: 0.1, reasonIdx: 0, catIdx: musicIdx, catPeakLogit: 4, scoreLogits: [-4, -4, 4, -4, -4] };
      }
      if (text.includes('Low Cat Conf')) {
        // High isEvent prob, low category confidence -> uncertain
        return { isEventLogit: 4, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 0.1, scoreLogits: [-4, -4, -4, 4, -4] };
      }
      // Confident event
      return { isEventLogit: 4, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 6, scoreLogits: [-5, -5, -5, -5, 5] };
    }, counters),
  );
  t.after(restore);

  const scoredOne = await scoreEventWithOnnx(
    { title: 'Bathurst Track Day', venueName: 'Mount Panorama', address: 'Bathurst NSW', source: 'crawler', description: 'Track sprints' },
    DEFAULT_SETTINGS,
  );
  assert.equal(scoredOne.model, 'bundle-a');
  assert.ok(scoredOne.isEventProb > 0.95);
  assert.equal(scoredOne.category, 'Motorsport');
  assert.ok(scoredOne.categoryConf > 0.9);
  assert.equal(scoredOne.photoScore, 100);
  assert.equal(scoredOne.uncertain, false);
  assert.equal(scoredOne.answers.is_event.type, 'noul');
  assert.equal(scoredOne.verdict.notEvent, '');
  assert.equal(counters.seenTokenTypeIds[0], true);

  const spamScored = await scoreEventWithOnnx({ title: 'Tickets On Sale', source: 'crawler' }, DEFAULT_SETTINGS);
  assert.ok(spamScored.isEventProb < 0.05);
  assert.equal(spamScored.uncertain, false);
  assert.equal(spamScored.verdict.notEvent, 'tickets or registrations opening');

  const lowCatScored = await scoreEventWithOnnx({ title: 'Low Cat Conf', source: 'crawler' }, DEFAULT_SETTINGS);
  assert.ok(lowCatScored.isEventProb > 0.95);
  assert.equal(lowCatScored.uncertain, true);

  insertEvent('e1', 'Bathurst Track Day');
  insertEvent('e2', 'Tickets On Sale');
  insertEvent('e3', 'Uncertain Fair');

  const pass1 = await runOnnxPass(db, DEFAULT_SETTINGS);
  assert.equal(pass1.model, 'bundle-a');
  assert.equal(pass1.scored, 3);
  assert.equal(pass1.uncertain, 1);
  assert.equal(pass1.skipped, 0);

  const pass2 = await runOnnxPass(db, DEFAULT_SETTINGS);
  assert.equal(pass2.scored, 0);
  assert.equal(pass2.skipped, 3);

  const passForce = await runOnnxPass(db, DEFAULT_SETTINGS, { force: true, limit: 2 });
  assert.equal(passForce.scored, 2);

  const cleared = clearOnnxCache();
  assert.equal(cleared, 1);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(counters.sessionsReleased, 1);
});

test('getOnnxDatasetStats and exportOnnxDataset enforce gold > teacher precedence, disagreement 2.0 weight, and bootstrap negatives', () => {
  resetDb();
  // 1: Gold approval overrides LLM rejection + ONNX rejection -> disagreement, weight 2.0
  const id1 = insertEvent('d1', 'Charity Track Show', {
    manual_vet: 'approved',
    llm_vetted_at: '2026-12-01T00:00:00Z',
    llm_vet_note: 'promo',
    llm_category: 'Community',
    edit_category: 'Cars & bikes',
    edit_photo_score: 88,
  });
  db.prepare(
    `INSERT INTO event_onnx (event_id, content_hash, model, is_event_prob, not_event_reason, category, category_conf, photo_score, uncertain, latency_ms, ran_at)
     VALUES (?, 'h1', 'm1', 0.1, 'merchandise, travel package or advert', 'Community', 0.8, 30, 0, 2.0, 1000)`,
  ).run(String(id1));

  // 2: Gold rejection overrides LLM approval -> disagreement, weight 2.0
  insertEvent('d2', 'Tickets Launch', {
    manual_vet: 'rejected',
    manual_vet_reason: 'tickets opening',
    llm_vetted_at: '2026-12-01T00:00:00Z',
    llm_vet_note: '',
    llm_category: 'Event',
  });

  // 3: Teacher positive agreed with ONNX -> weight 1.0
  const id3 = insertEvent('d3', 'Bathurst 1000', {
    llm_vetted_at: '2026-12-01T00:00:00Z',
    llm_vet_note: '',
    llm_category: 'Motorsport',
    llm_photo_score: 95,
  });
  db.prepare(
    `INSERT INTO event_onnx (event_id, content_hash, model, is_event_prob, not_event_reason, category, category_conf, photo_score, uncertain, latency_ms, ran_at)
     VALUES (?, 'h3', 'm1', 0.98, '', 'Motorsport', 0.94, 92, 0, 1.5, 1000)`,
  ).run(String(id3));

  // 4: Unlabeled event -> excluded from export, counted in stats.total
  const id4 = insertEvent('d4', 'Unvetted Listing', { category: 'Markets' });
  db.prepare(
    `INSERT INTO event_onnx (event_id, content_hash, model, is_event_prob, not_event_reason, category, category_conf, photo_score, uncertain, latency_ms, ran_at)
     VALUES (?, 'h4', 'm1', 0.52, '', 'Markets', 0.50, 50, 1, 1.5, 1000)`,
  ).run(String(id4));

  const stats = getOnnxDatasetStats(db);
  assert.equal(stats.total, 4);
  assert.equal(stats.onnxScored, 3);
  assert.equal(stats.onnxUncertain, 1);
  assert.equal(stats.llmVetted, 3);
  assert.equal(stats.llmRejected, 1);
  assert.equal(stats.manualApproved, 1);
  assert.equal(stats.manualRejected, 1);
  assert.equal(stats.disagreements, 2);
  assert.ok(stats.warnings.length > 0);

  // Without bootstrap negatives
  const rawExp = exportOnnxDataset(db, { bootstrapNegatives: false });
  assert.equal(rawExp.ok, true);
  assert.equal(rawExp.positives, 2);
  assert.equal(rawExp.negatives, 1);
  assert.equal(rawExp.disagreements, 2);
  assert.equal(rawExp.trainCount + rawExp.valCount, 3);

  const lines = [
    ...fs.readFileSync(rawExp.trainPath, 'utf8').trim().split('\n').filter(Boolean),
    ...fs.readFileSync(rawExp.valPath, 'utf8').trim().split('\n').filter(Boolean),
  ].map((l) => JSON.parse(l) as Record<string, unknown>);

  const rec1 = lines.find((r) => r.id === String(id1))!;
  assert.equal(rec1.is_event, true);
  assert.equal(rec1.category, 'Cars & bikes');
  assert.equal(rec1.photo_score, 88);
  assert.equal(rec1.weight, 2.0);
  assert.equal(rec1.label_source, 'gold');
  assert.match(String(rec1.text), /^Title: Charity Track Show\n/);

  const rec3 = lines.find((r) => r.id === String(id3))!;
  assert.equal(rec3.weight, 1.0);
  assert.equal(rec3.label_source, 'teacher');

  // With bootstrap negatives -> pads negatives from 1 up to 15
  const bootExp = exportOnnxDataset(db, { bootstrapNegatives: true });
  assert.equal(bootExp.positives, 2);
  assert.equal(bootExp.negatives, 15);
  assert.equal(bootExp.trainCount + bootExp.valCount, 17);
  assert.ok(fs.existsSync(path.join(bootExp.dir, 'summary.json')));
});

test('merge.ts, cull.ts, and events.ts honor manual/edit > llm > event_onnx > heuristic precedence', () => {
  // chooseFields precedence
  const fromOnnx = chooseFields([
    baseEventRow({
      category: 'Event',
      photo_score: 20,
      onnx_category: 'Motorsport',
      onnx_category_conf: 0.9,
      onnx_uncertain: 0,
      onnx_photo_score: 80,
    }),
  ]);
  assert.equal(fromOnnx.category, 'Motorsport');
  assert.equal(fromOnnx.photoScore, 50); // blendPhotoScore(20, 80)
  assert.deepEqual(fromOnnx.enriched, { category: 'model', photoScore: 'model' });

  const llmOverOnnx = chooseFields([
    baseEventRow({
      llm_category: 'Cars & bikes',
      llm_photo_score: 40,
      onnx_category: 'Motorsport',
      onnx_photo_score: 90,
    }),
  ]);
  assert.equal(llmOverOnnx.category, 'Cars & bikes');
  assert.equal(llmOverOnnx.photoScore, 30); // blendPhotoScore(20, 40)

  const editOverAll = chooseFields([
    baseEventRow({
      edit_category: 'Festivals',
      edit_photo_score: 99,
      llm_category: 'Cars & bikes',
      llm_photo_score: 40,
      onnx_category: 'Motorsport',
      onnx_photo_score: 90,
    }),
  ]);
  assert.equal(editOverAll.category, 'Festivals');
  assert.equal(editOverAll.photoScore, 99);

  // vetting() ONNX fallback even when llmEnabled is off
  const vOnnxReject = vetting(
    [{ llm_vet_note: '', llm_vetted_at: '', onnx_is_event_prob: 0.12, onnx_not_event_reason: 'tickets or registrations opening' }],
    '2026-12-01T00:00:00.000Z',
    false,
  );
  assert.equal(vOnnxReject.notEvent, 'tickets or registrations opening');

  const vLlmOverridesOnnx = vetting(
    [{ llm_vet_note: '', llm_vetted_at: '2026-12-02T00:00:00.000Z', onnx_is_event_prob: 0.12, onnx_not_event_reason: 'promo' }],
    '2026-12-01T00:00:00.000Z',
    false,
  );
  assert.equal(vLlmOverridesOnnx.notEvent, '');

  // DB join in getMergedEvents()
  resetDb();
  const eid = insertEvent('join-1', 'Mount Panorama Rally', { category: 'Event', photo_score: 20 });
  db.prepare(
    `INSERT INTO event_onnx (event_id, content_hash, model, is_event_prob, not_event_reason, category, category_conf, photo_score, uncertain, latency_ms, ran_at)
     VALUES (?, 'h', 'm', 0.15, 'a recap or thank-you for a past event', 'Motorsport', 0.9, 80, 0, 1.0, 1000)`,
  ).run(String(eid));
  bumpEventsVersion();
  const [merged] = getMergedEvents();
  assert.equal(merged.category, 'Motorsport');
  assert.equal(merged.photoScore, 50);
  assert.equal(merged.notEvent, 'a recap or thank-you for a past event');
  assert.match(merged.culled ?? '', /Not an event: a recap/);
});

test('runEnrichment decisionMode escalation, override, shadow, off, and Stage 3 gating', async (t) => {
  fs.rmSync(onnxRoot, { recursive: true, force: true });
  writeMockBundle('esc-model');
  const motorsportIdx = ALL_CATEGORIES.indexOf('Motorsport');

  const restoreOnnx = setOnnxRuntimeForTest(
    makeMockRuntime((text) => {
      if (text.includes('Confident Spam')) {
        return { isEventLogit: -4, reasonIdx: 1, catIdx: motorsportIdx, catPeakLogit: 5, scoreLogits: [5, -4, -4, -4, -4] };
      }
      if (text.includes('Uncertain Listing')) {
        return { isEventLogit: 0.1, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 4, scoreLogits: [-4, -4, 4, -4, -4] };
      }
      return { isEventLogit: 4, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 5, scoreLogits: [-4, -4, -4, -4, 4] };
    }),
  );
  t.after(restoreOnnx);

  const decideCalls: string[] = [];
  const textCalls: string[] = [];
  const mockDecision: Provider = {
    listModels: async () => [{ name: 'jev', size: 0 }],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async (_s, req) => {
      const title = String((req.state as Record<string, unknown>).title ?? '');
      decideCalls.push(title);
      const isGood = !title.includes('Spam');
      return {
        model: 'jev',
        answers: {
          is_event: { type: 'noul', probability: isGood ? 0.95 : 0.05, value: isGood },
          not_event_reason: { type: 'choice', choice: isGood ? 'event' : 'promo', probabilities: { event: 0.95 } },
          category: { type: 'choice', choice: 'Cars & bikes', probabilities: { 'Cars & bikes': 0.91 } },
          photo_appeal: { type: 'score', score: 3.0, normalized: 0.75, probabilities: {} },
        },
      };
    },
  };
  const mockText: Provider = {
    listModels: async () => [{ name: 'qwen3:8b', size: 0 }],
    chatJson: async (_s, req) => {
      const m = /title:\s*(.+)/.exec(req.prompt);
      textCalls.push(m?.[1] ?? '');
      return { summary: 'Tidy summary.', name: m?.[1] ?? 'Event', priceText: 'Free' };
    },
    chatText: async () => '',
  };
  t.after(setProvidersForTest({ openrouter: mockDecision, ollama: mockText }));

  const baseSettings = {
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmJobs: ['vet', 'describe', 'rename', 'classify', 'extract', 'score'],
    llmServices: [
      { id: 'dec', label: 'Jev', provider: 'openrouter' as const, baseUrl: '', apiKey: 'k', model: 'jev', roles: ['decision' as const], enabled: true, thinking: true },
      { id: 'txt', label: 'Ollama', provider: 'ollama' as const, baseUrl: 'http://localhost:11434', apiKey: '', model: 'qwen3:8b', roles: ['text' as const], enabled: true, thinking: true },
    ],
  };

  // 1) escalate (default): decides ONLY on Uncertain Listing, gates Confident Spam before Stage 3
  resetDb();
  const idGood = insertEvent('g1', 'Confident Event');
  const idSpam = insertEvent('s1', 'Confident Spam');
  const idUnc = insertEvent('u1', 'Uncertain Listing');
  saveSettings({ ...baseSettings, decisionMode: 'escalate' });

  decideCalls.length = 0;
  textCalls.length = 0;
  const escRes = await runEnrichment(() => {});
  assert.equal(escRes.ok, true);
  assert.deepEqual(decideCalls, ['Uncertain Listing']);
  assert.deepEqual(textCalls.sort(), ['Confident Event', 'Uncertain Listing']);

  const rowGood = db.prepare('SELECT llm_vetted_at, llm_category, llm_description FROM events WHERE id = ?').get(idGood) as Record<string, unknown>;
  assert.equal(rowGood.llm_vetted_at, '', 'confident ONNX row keeps llm_vetted_at empty');
  assert.equal(rowGood.llm_category, '', 'confident ONNX row keeps llm_category empty');
  assert.equal(rowGood.llm_description, 'Tidy summary.');

  const rowUnc = db.prepare('SELECT llm_vetted_at, llm_category FROM events WHERE id = ?').get(idUnc) as Record<string, unknown>;
  assert.ok(String(rowUnc.llm_vetted_at).length > 0, 'escalated uncertain row writes llm_vetted_at');
  assert.equal(rowUnc.llm_category, 'Cars & bikes');

  const rowSpam = db.prepare('SELECT llm_description FROM events WHERE id = ?').get(idSpam) as Record<string, unknown>;
  assert.equal(rowSpam.llm_description, '', 'ONNX rejection gates Stage 3');

  // 2) override: always calls external decide()
  clearEnrichment();
  decideCalls.length = 0;
  textCalls.length = 0;
  saveSettings({ ...baseSettings, decisionMode: 'override' });
  await runEnrichment(() => {});
  assert.equal(decideCalls.length, 3);

  // 3) shadow: logs agree/disagree, does NOT overwrite ONNX verdict in llm_*
  clearEnrichment();
  decideCalls.length = 0;
  textCalls.length = 0;
  const shadowLogs: string[] = [];
  saveSettings({ ...baseSettings, decisionMode: 'shadow' });
  await runEnrichment((line) => shadowLogs.push(line));
  assert.ok(decideCalls.length >= 1);
  assert.ok(shadowLogs.some((l) => /shadow (agree|disagree):/i.test(l)));
  const shadowGood = db.prepare('SELECT llm_vetted_at, llm_category FROM events WHERE id = ?').get(idGood) as Record<string, unknown>;
  assert.equal(shadowGood.llm_vetted_at, '');
  assert.equal(shadowGood.llm_category, '');

  // 4) off: never calls external decide(), still gates Stage 3 on ONNX + llmEnabled
  clearEnrichment();
  decideCalls.length = 0;
  textCalls.length = 0;
  saveSettings({ ...baseSettings, decisionMode: 'off' });
  await runEnrichment(() => {});
  assert.equal(decideCalls.length, 0);
  assert.deepEqual(textCalls.sort(), ['Confident Event', 'Uncertain Listing']);
});

test('/api/events-admin/onnx/*, /api/events-admin/llm/decide, and /api/events-admin/llm/queue routes', async (t) => {
  resetDb();
  fs.rmSync(onnxRoot, { recursive: true, force: true });
  writeMockBundle('api-model');
  const motorsportIdx = ALL_CATEGORIES.indexOf('Motorsport');

  const restoreOnnx = setOnnxRuntimeForTest(
    makeMockRuntime((text) => {
      if (text.includes('Uncertain Meet')) {
        return { isEventLogit: 0.05, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 4, scoreLogits: [-4, -4, 4, -4, -4] };
      }
      return { isEventLogit: 4, reasonIdx: 0, catIdx: motorsportIdx, catPeakLogit: 5, scoreLogits: [-4, -4, -4, -4, 4] };
    }),
  );
  t.after(restoreOnnx);

  const mockDecision: Provider = {
    listModels: async () => [{ name: 'jev', size: 0 }],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async () => ({
      model: 'jev',
      answers: {
        is_event: { type: 'noul', probability: 0.92, value: true },
        not_event_reason: { type: 'choice', choice: 'event', probabilities: { event: 0.92 } },
        category: { type: 'choice', choice: 'Motorsport', probabilities: { Motorsport: 0.92 } },
        photo_appeal: { type: 'score', score: 3.6, normalized: 0.9, probabilities: {} },
      },
    }),
  };
  t.after(setProvidersForTest({ openrouter: mockDecision }));

  const id1 = insertEvent('api-1', 'Bathurst Track Day', {
    manual_vet: 'approved',
    llm_vetted_at: '2026-12-01T00:00:00Z',
    llm_vet_note: 'promo',
    llm_category: 'Community',
  });
  const id2 = insertEvent('api-2', 'Uncertain Meet');

  const wrapper = express();
  wrapper.use('/api/events-admin', (req, _res, next) => {
    req.url = `/api${req.url}`;
    next();
  }, eventsApi);
  const server = wrapper.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Settings validation
  const putSet = await fetch(`${base}/api/events-admin/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      onnxModel: '../evil',
      onnxUncertainLow: 0.9,
      onnxUncertainHigh: 0.2,
      onnxCategoryMinConf: 2,
      decisionMode: 'invalid-mode',
      llmServices: [
        { id: 'dec', label: 'Jev', provider: 'openrouter', baseUrl: '', apiKey: 'k', model: 'jev', roles: ['decision'], enabled: true, thinking: true },
      ],
    }),
  });
  assert.equal(putSet.status, 200);
  const savedSet = (await putSet.json()) as Record<string, unknown>;
  assert.equal(savedSet.onnxModel, '');
  assert.equal(savedSet.onnxUncertainLow, 0.5);
  assert.equal(savedSet.onnxUncertainHigh, 0.5);
  assert.equal(savedSet.onnxCategoryMinConf, 1);
  assert.equal(savedSet.decisionMode, 'escalate');
  assert.equal(getSettings().decisionMode, 'escalate');

  // Restore standard thresholds before running ONNX pass
  await fetch(`${base}/api/events-admin/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ onnxUncertainLow: 0.3, onnxUncertainHigh: 0.7, onnxCategoryMinConf: 0.65 }),
  });

  // GET /onnx/models
  const modelsRes = await fetch(`${base}/api/events-admin/onnx/models`);
  assert.equal(modelsRes.status, 200);
  const modelsBody = (await modelsRes.json()) as { activeModel: string; models: { id: string }[] };
  assert.equal(modelsBody.activeModel, 'api-model');
  assert.equal(modelsBody.models.length, 1);

  // POST /onnx/run
  const runRes = await fetch(`${base}/api/events-admin/onnx/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force: true }),
  });
  assert.equal(runRes.status, 200);
  const runBody = (await runRes.json()) as { ok: boolean; model: string; scored: number; uncertain: number };
  assert.equal(runBody.ok, true);
  assert.equal(runBody.model, 'api-model');
  assert.equal(runBody.scored, 2);
  assert.equal(runBody.uncertain, 1);

  // POST /onnx/reload
  const reloadRes = await fetch(`${base}/api/events-admin/onnx/reload`, { method: 'POST' });
  assert.equal(reloadRes.status, 200);
  const reloadBody = (await reloadRes.json()) as { ok: boolean; cleared: number; activeModel: string };
  assert.equal(reloadBody.ok, true);
  assert.equal(reloadBody.cleared, 1);
  assert.equal(reloadBody.activeModel, 'api-model');

  // GET /onnx/dataset
  const dsRes = await fetch(`${base}/api/events-admin/onnx/dataset`);
  assert.equal(dsRes.status, 200);
  const dsBody = (await dsRes.json()) as { total: number; onnxScored: number; onnxUncertain: number; disagreements: number };
  assert.equal(dsBody.total, 2);
  assert.equal(dsBody.onnxScored, 2);
  assert.equal(dsBody.onnxUncertain, 1);
  assert.equal(dsBody.disagreements, 1);

  // POST /onnx/export
  const expRes = await fetch(`${base}/api/events-admin/onnx/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapNegatives: true }),
  });
  assert.equal(expRes.status, 200);
  const expBody = (await expRes.json()) as { ok: boolean; positives: number; negatives: number };
  assert.equal(expBody.ok, true);
  assert.equal(expBody.positives, 1);
  assert.equal(expBody.negatives, 15);

  // POST /llm/decide with serviceId: 'onnx' and state
  const onnxDecide = await fetch(`${base}/api/events-admin/llm/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      serviceId: 'onnx',
      state: {
        title: 'Bathurst Track Day',
        venue: 'Mount Panorama',
        address: 'Bathurst NSW',
        source: 'crawler',
        description: 'Open pit lane sprints',
      },
    }),
  });
  assert.equal(onnxDecide.status, 200);
  const onnxDecideBody = (await onnxDecide.json()) as { ok: boolean; model: string; onnx: { category: string } };
  assert.equal(onnxDecideBody.ok, true);
  assert.equal(onnxDecideBody.model, 'api-model');
  assert.equal(onnxDecideBody.onnx.category, 'Motorsport');

  // POST /llm/decide with includeOnnx: true alongside external decision service
  const bothDecide = await fetch(`${base}/api/events-admin/llm/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      includeOnnx: true,
      state: {
        title: 'Bathurst Track Day',
        venue: 'Mount Panorama',
        address: 'Bathurst NSW',
        source: 'crawler',
        description: 'Open pit lane sprints',
      },
    }),
  });
  assert.equal(bothDecide.status, 200);
  const bothBody = (await bothDecide.json()) as { ok: boolean; model: string; onnx: { model: string; category: string } };
  assert.equal(bothBody.ok, true);
  assert.equal(bothBody.model, 'jev');
  assert.equal(bothBody.onnx.model, 'api-model');

  // GET /llm/queue?status=uncertain and status=disagreed
  const qUncRes = await fetch(`${base}/api/events-admin/llm/queue?status=uncertain`);
  assert.equal(qUncRes.status, 200);
  const qUnc = (await qUncRes.json()) as { queue: { id: number; onnx: { uncertain: boolean } }[] };
  assert.equal(qUnc.queue.length, 1);
  assert.equal(qUnc.queue[0].id, id2);
  assert.equal(qUnc.queue[0].onnx.uncertain, true);

  const qDisRes = await fetch(`${base}/api/events-admin/llm/queue?status=disagreed`);
  assert.equal(qDisRes.status, 200);
  const qDis = (await qDisRes.json()) as { queue: { id: number; disagreed: boolean }[] };
  assert.equal(qDis.queue.length, 1);
  assert.equal(qDis.queue[0].id, id1);
  assert.equal(qDis.queue[0].disagreed, true);
});

test.after(() => {
  clearOnnxCache();
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
