import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photoscout-loc-enrich-'));
process.env.EVENT_SCOUT_DATA = tmpDir;

const { createDb } = await import('../src/db.js');
const { scopeFor } = await import('../src/connect.js');
const { hasModel } = await import('../src/events/llm/services.js');
const { setProvidersForTest } = await import('../src/events/llm/router.js');
const { DEFAULT_SETTINGS } = await import('../src/events/sources/types.js');
const {
  candidatePromotionDefaults,
  enrichLocation,
  osmTagsToSpotTags,
  runCandidateEnrichment,
} = await import('../src/locationEnrich.js');
import type { Provider } from '../src/events/llm/types.js';

test('osmTagsToSpotTags extracts clean photography-relevant tags', () => {
  const tags = osmTagsToSpotTags({
    tourism: 'viewpoint',
    historic: 'ruins',
    man_made: 'water_tower',
    'abandoned:railway': 'station',
    heritage: '2',
  });
  assert.ok(tags.includes('viewpoint'));
  assert.ok(tags.includes('ruins'));
  assert.ok(tags.includes('water-tower'));
  assert.ok(tags.includes('abandoned'));
  assert.ok(tags.includes('heritage'));
});

test('enrichLocation runs hybrid decision + text and gates low-value OSM candidates', async (t) => {
  const textCalls: string[] = [];

  const mockDecision: Provider = {
    listModels: async () => [{ name: 'typesafe/jev-1.13', size: 0 }],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async (_s, req) => {
      const name = String((req.state as Record<string, unknown>).name ?? '');
      const good = name.includes('Lookout');
      return {
        model: 'typesafe/jev-1.13',
        answers: {
          worth_shooting: { type: 'noul', probability: good ? 0.94 : 0.08, value: good },
          subject: { type: 'choice', choice: good ? 'landscape' : 'industrial', probabilities: {} },
          photo_appeal: { type: 'score', score: good ? 3.5 : 0.4, normalized: good ? 0.88 : 0.1, probabilities: {} },
          best_light: { type: 'choice', choice: 'golden_hour', probabilities: {} },
        },
      };
    },
  };

  const mockText: Provider = {
    listModels: async () => [{ name: 'qwen3:8b', size: 0 }],
    chatJson: async (_s, req) => {
      textCalls.push(req.prompt);
      return {
        notes: 'Elevated valley lookout facing west; ideal for sunset layers.',
        tags: ['lookout', 'valley', 'sunset'],
        conditions: ['clear sky', 'low valley fog'],
        avoid: 'harsh midday haze',
      };
    },
    chatText: async () => '',
  };

  t.after(setProvidersForTest({ openrouter: mockDecision, ollama: mockText }));

  const settings = {
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmServices: [
      {
        id: 'dec-1',
        label: 'OpenRouter Jev',
        provider: 'openrouter' as const,
        baseUrl: '',
        apiKey: 'sk-test',
        model: 'typesafe/jev-1.13',
        roles: ['decision' as const],
        enabled: true,
        thinking: true,
      },
      {
        id: 'txt-1',
        label: 'Local Ollama',
        provider: 'ollama' as const,
        baseUrl: 'http://localhost:11434',
        apiKey: '',
        model: 'qwen3:8b',
        roles: ['text' as const],
        enabled: true,
        thinking: true,
      },
    ],
  };

  const goodRes = await enrichLocation(
    { kind: 'candidate', name: 'Evans Crown Lookout', lat: -33.49, lng: 149.84, tags: { tourism: 'viewpoint' } },
    settings,
  );
  assert.equal(goodRes.worthShooting, true);
  assert.equal(goodRes.photoScore, 88);
  assert.equal(goodRes.subject, 'landscape');
  assert.equal(goodRes.bestLight, 'golden_hour');
  assert.equal(goodRes.gated, undefined);
  assert.match(goodRes.notes ?? '', /sunset layers/);
  assert.ok(goodRes.tags.includes('viewpoint'));
  assert.ok(goodRes.tags.includes('landscape'));
  assert.deepEqual(goodRes.goodTimes?.phases, ['sunrise', 'golden_am', 'golden_pm', 'sunset']);
  assert.equal(textCalls.length, 1);

  const junkRes = await enrichLocation(
    { kind: 'candidate', name: 'Unnamed shed', lat: -33.5, lng: 149.8, tags: { 'abandoned:building': 'yes' } },
    settings,
  );
  assert.equal(junkRes.worthShooting, false);
  assert.equal(junkRes.gated, true);
  assert.equal(junkRes.notes, undefined);
  assert.equal(textCalls.length, 1, 'gated candidate must not invoke generative text model');
});

test('runCandidateEnrichment persists ai_enrichment and candidatePromotionDefaults carries it to promoted spots', async (t) => {
  const db = createDb(path.join(tmpDir, 'photoscout.db'));
  db.handle
    .prepare('INSERT INTO candidates (id, source, ref, name, lat, lng, tags, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('cand-1', 'osm', 'node/123', 'Old Brick Silos', -33.42, 149.58, JSON.stringify({ man_made: 'silo', historic: 'yes' }), new Date().toISOString());

  const mockDecision: Provider = {
    listModels: async () => [],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async () => ({
      model: 'nimble',
      answers: {
        worth_shooting: { type: 'noul', probability: 0.91, value: true },
        subject: { type: 'choice', choice: 'heritage', probabilities: {} },
        photo_appeal: { type: 'score', score: 3.1, normalized: 0.78, probabilities: {} },
        best_light: { type: 'choice', choice: 'blue_hour', probabilities: {} },
      },
    }),
  };

  t.after(setProvidersForTest({ systemone: mockDecision }));

  const settings = {
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmServices: [
      {
        id: 'sys-1',
        label: 'Local System One',
        provider: 'systemone' as const,
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'nimble',
        roles: ['decision' as const],
        enabled: true,
        thinking: true,
      },
    ],
  };

  const logs: string[] = [];
  const res = await runCandidateEnrichment(db, (m) => logs.push(m), 10, settings);
  assert.equal(res.ok, true);
  assert.match(res.message, /enriched 1/);

  const row = db.handle.prepare('SELECT name, tags, ai_enrichment FROM candidates WHERE id = ?').get('cand-1') as {
    name: string;
    tags: string;
    ai_enrichment: string | null;
  };
  assert.ok(row.ai_enrichment);

  const promoted = candidatePromotionDefaults(row);
  assert.equal(promoted.name, 'Old Brick Silos');
  assert.ok(promoted.tags.includes('silo'));
  assert.ok(promoted.tags.includes('heritage'));
  assert.deepEqual(promoted.goodTimes.phases, ['blue', 'sunset']);
});

test('hasModel matches Ollama bare names against :latest tags', () => {
  assert.equal(hasModel([{ name: 'nimble:latest' }, { name: 'qwen3:8b' }], 'nimble', 'ollama'), true);
  assert.equal(hasModel([{ name: 'qwen3:8b' }], 'qwen3:8b', 'ollama'), true);
  assert.equal(hasModel([{ name: 'nimble:latest' }], 'nimble', 'openrouter'), false);
});

test('export routes require spots:read and location enrich routes require spots:write', () => {
  assert.equal(scopeFor('GET', '/api/export.geojson'), 'spots:read');
  assert.equal(scopeFor('GET', '/api/export.gpx'), 'spots:read');
  assert.equal(scopeFor('POST', '/api/spots/abc/enrich'), 'spots:write');
  assert.equal(scopeFor('POST', '/api/places/abc/enrich'), 'spots:write');
  assert.equal(scopeFor('POST', '/api/candidates/abc/enrich'), 'spots:write');
});
