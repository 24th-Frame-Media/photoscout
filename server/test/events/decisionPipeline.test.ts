import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photoscout-decision-pipeline-'));
process.env.EVENT_SCOUT_DATA = tmpDir;

const { db, saveSettings } = await import('../../src/events/db.js');
const { backlogCount, clearEnrichment, runEnrichment } = await import('../../src/events/enrich/pipeline.js');
const { setProvidersForTest } = await import('../../src/events/llm/router.js');
const { DEFAULT_SETTINGS } = await import('../../src/events/sources/types.js');
import type { Provider } from '../../src/events/llm/types.js';

function insertEvent(sourceId: string, title: string, description: string): number {
  const res = db
    .prepare(
      `INSERT INTO events (source, source_id, title, description, start_time, venue_name, address, category, dedupe_group, first_seen_at)
       VALUES ('facebook', ?, ?, ?, '2026-10-18T07:30:00.000Z', 'Mount Panorama', 'Bathurst NSW', 'Event', ?, ?)`
    )
    .run(sourceId, title, description, `grp-${sourceId}`, new Date().toISOString());
  return Number(res.lastInsertRowid);
}

test('hybrid enrichment: decision model vets/classifies/scores and gates rejected listings before generative text', async (t) => {
  db.exec('DELETE FROM event_enrichment; DELETE FROM events;');
  const goodId = insertEvent('good-1', 'Bathurst Classic Cars & Coffee', 'Monthly classic car meet at Mount Panorama. Free entry.');
  const spamId = insertEvent('spam-1', 'Tickets on sale Friday!', 'Early bird tickets for next season go live at 9am.');

  const decisionCalls: string[] = [];
  const textCalls: { title: string; schemaKeys: string[] }[] = [];

  const mockDecision: Provider = {
    listModels: async () => [{ name: 'typesafe/jev-1.13', size: 0 }],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async (_s, req) => {
      const title = String((req.state as Record<string, unknown>).title ?? '');
      decisionCalls.push(title);
      const isGood = title.includes('Cars & Coffee');
      return {
        model: 'typesafe/jev-1.13',
        answers: {
          is_event: { type: 'noul', probability: isGood ? 0.97 : 0.06, value: isGood },
          not_event_reason: {
            type: 'choice',
            choice: isGood ? 'event' : 'tickets',
            probabilities: isGood ? { event: 0.96, tickets: 0.04 } : { event: 0.07, tickets: 0.93 },
          },
          category: {
            type: 'choice',
            choice: 'Cars & bikes',
            probabilities: { 'Cars & bikes': 0.92 },
          },
          photo_appeal: {
            type: 'score',
            score: 3.2,
            normalized: 0.8,
            probabilities: {},
          },
        },
      };
    },
  };

  const mockText: Provider = {
    listModels: async () => [{ name: 'qwen3:8b', size: 0 }],
    chatJson: async (_s, req) => {
      const schemaKeys = Object.keys((req.schema.properties as Record<string, unknown>) ?? {}).sort();
      const titleMatch = /title:\s*(.+)/.exec(req.prompt);
      textCalls.push({ title: titleMatch?.[1] ?? '', schemaKeys });
      return {
        summary: 'Monthly classic car meet at Mount Panorama with free spectator entry.',
        name: 'Bathurst Classic Cars & Coffee',
        priceText: 'Free',
      };
    },
    chatText: async () => '',
  };

  t.after(setProvidersForTest({ openrouter: mockDecision, ollama: mockText }));

  saveSettings({
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmJobs: ['vet', 'describe', 'rename', 'classify', 'extract', 'score'],
    llmServices: [
      {
        id: 'dec-1',
        label: 'OpenRouter Jev',
        provider: 'openrouter',
        baseUrl: '',
        apiKey: 'sk-or-test',
        model: 'typesafe/jev-1.13',
        roles: ['decision'],
        enabled: true,
        thinking: true,
      },
      {
        id: 'txt-1',
        label: 'Local Ollama',
        provider: 'ollama',
        baseUrl: 'http://localhost:11434',
        apiKey: '',
        model: 'qwen3:8b',
        roles: ['text'],
        enabled: true,
        thinking: true,
      },
    ],
  });

  const logs: string[] = [];
  const result = await runEnrichment((line) => logs.push(line));
  assert.equal(result.ok, true);
  assert.match(result.message, /read 2, 1 gated/);

  // Decision model saw both listings; generative text model ONLY saw the accepted listing,
  // and ONLY for the text-only fields (not isEvent/category/photoScore). The date check
  // (when) is a text job too and is switched on once by the jobs migration.
  assert.equal(decisionCalls.length, 2);
  assert.equal(textCalls.length, 1);
  assert.equal(textCalls[0].title, 'Bathurst Classic Cars & Coffee');
  assert.deepEqual(textCalls[0].schemaKeys, ['end', 'name', 'priceText', 'start', 'status', 'statusSource', 'summary', 'whenSource', 'whenVerdict']);

  const good = db.prepare('SELECT * FROM events WHERE id = ?').get(goodId) as Record<string, unknown>;
  assert.equal(good.llm_vet_note, '');
  assert.ok(String(good.llm_vetted_at).length > 0);
  assert.equal(good.llm_category, 'Cars & bikes');
  assert.equal(good.llm_photo_score, 80);
  assert.equal(good.llm_description, 'Monthly classic car meet at Mount Panorama with free spectator entry.');
  assert.equal(good.llm_price_text, 'Free');

  const spam = db.prepare('SELECT * FROM events WHERE id = ?').get(spamId) as Record<string, unknown>;
  assert.equal(spam.llm_vet_note, 'tickets or registrations opening');
  assert.ok(String(spam.llm_vetted_at).length > 0);
  assert.equal(spam.llm_description, '', 'rejected listing was never sent to generative text model');

  assert.equal(backlogCount(), 0);
});

test('decision-only enrichment works with no generative text service configured', async (t) => {
  clearEnrichment();
  db.exec('DELETE FROM event_enrichment; DELETE FROM events;');
  const id = insertEvent('local-1', 'Mount Panorama Drift Day', 'Full track drift practice and battle day.');

  const mockLocal: Provider = {
    listModels: async () => [],
    chatJson: async () => {
      throw new Error('chatJson must not be called in decision-only mode');
    },
    chatText: async () => '',
    decide: async () => ({
      model: 'nimble',
      answers: {
        is_event: { type: 'noul', probability: 0.99, value: true },
        not_event_reason: { type: 'choice', choice: 'event', probabilities: { event: 0.99 } },
        category: { type: 'choice', choice: 'Motorsport', probabilities: { Motorsport: 0.98 } },
        photo_appeal: { type: 'score', score: 3.8, normalized: 0.95, probabilities: {} },
      },
    }),
  };

  t.after(setProvidersForTest({ systemone: mockLocal }));

  saveSettings({
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmJobs: ['vet', 'describe', 'rename', 'classify', 'extract', 'score'],
    llmServices: [
      {
        id: 'local-dec',
        label: 'Local System One',
        provider: 'systemone',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'nimble',
        roles: ['decision'],
        enabled: true,
        thinking: true,
      },
    ],
  });

  const logs: string[] = [];
  const result = await runEnrichment((line) => logs.push(line));
  assert.equal(result.ok, true);
  assert.ok(logs.some((l) => /decision-only mode/i.test(l)));

  const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as Record<string, unknown>;
  assert.equal(row.llm_vet_note, '');
  assert.equal(row.llm_category, 'Motorsport');
  assert.equal(row.llm_photo_score, 95);
  assert.equal(backlogCount(), 0);
});

test('decision-only re-run preserves existing llm_description/title and missing is_event fails cleanly', async (t) => {
  db.exec('DELETE FROM event_enrichment; DELETE FROM events;');
  const keepId = insertEvent('keep-1', 'Bathurst Historic Hillclimb', 'Classic cars racing up Mount Panorama.');
  db.prepare('UPDATE events SET llm_description = ?, llm_title = ? WHERE id = ?').run(
    'Previously generated summary',
    'Previously generated title',
    keepId,
  );
  const badId = insertEvent('bad-1', 'Broken Decision Response Event', 'Some listing.');

  const mockLocal: Provider = {
    listModels: async () => [],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async (_s, req): Promise<import('../../src/events/llm/types.js').DecisionResponse> => {
      const title = String((req.state as Record<string, unknown>).title ?? '');
      if (title.includes('Broken')) {
        return {
          model: 'nimble',
          answers: {
            category: { type: 'choice', choice: 'Motorsport', probabilities: { Motorsport: 0.9 } },
          },
        };
      }
      return {
        model: 'nimble',
        answers: {
          is_event: { type: 'noul', probability: 0.96, value: true },
          not_event_reason: { type: 'choice', choice: 'event', probabilities: { event: 0.96 } },
          category: { type: 'choice', choice: 'Motorsport', probabilities: { Motorsport: 0.95 } },
          photo_appeal: { type: 'score', score: 3.6, normalized: 0.9, probabilities: {} },
        },
      };
    },
  };

  t.after(setProvidersForTest({ systemone: mockLocal }));

  saveSettings({
    ...DEFAULT_SETTINGS,
    llmEnabled: true,
    llmJobs: ['vet', 'describe', 'rename', 'classify', 'extract', 'score'],
    llmServices: [
      {
        id: 'local-dec',
        label: 'Local System One',
        provider: 'systemone',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'nimble',
        roles: ['decision'],
        enabled: true,
        thinking: true,
      },
    ],
  });

  const logs: string[] = [];
  const result = await runEnrichment((line) => logs.push(line));
  assert.equal(result.ok, true);
  assert.match(result.message, /read 1, 1 failed/);

  const kept = db.prepare('SELECT * FROM events WHERE id = ?').get(keepId) as Record<string, unknown>;
  assert.equal(kept.llm_description, 'Previously generated summary', 'decision-only pass must not wipe existing text summary');
  assert.equal(kept.llm_title, 'Previously generated title', 'decision-only pass must not wipe existing text title');
  assert.equal(kept.llm_photo_score, 90);

  const badEnrich = db.prepare('SELECT ok, note FROM event_enrichment WHERE event_id = ?').get(badId) as { ok: number; note: string };
  assert.equal(badEnrich.ok, 0);
  assert.match(badEnrich.note, /omitted is_event/i);
});

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
