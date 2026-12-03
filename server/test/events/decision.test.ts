import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDecisionQuestions,
  buildDecisionState,
  readDecisionVerdict,
  sampleDecisionProbe,
  splitEnrichJobs,
} from '../../src/events/enrich/decision.js';
import { effectiveEnrichJobs, enrichmentModelKey } from '../../src/events/enrich/pipeline.js';
import type { EnrichInput } from '../../src/events/enrich/schema.js';
import { ollamaProvider } from '../../src/events/llm/providers/ollama.js';
import { openaiProvider } from '../../src/events/llm/providers/openai.js';
import { opencodeProvider } from '../../src/events/llm/providers/opencode.js';
import { openrouterProvider } from '../../src/events/llm/providers/openrouter.js';
import { systemoneProvider } from '../../src/events/llm/providers/systemone.js';
import { checkRole, decide, decideOnService, poolKey, setProvidersForTest } from '../../src/events/llm/router.js';
import { normalizeService } from '../../src/events/llm/services.js';
import {
  parseSystemOneResponse,
  resolveModelsUrl,
  resolveSystemOneUrl,
} from '../../src/events/llm/systemone.js';
import {
  LlmError,
  type DecisionRequest,
  type DecisionResponse,
  type LlmService,
  type Provider,
} from '../../src/events/llm/types.js';
import { ALL_CATEGORIES } from '../../src/events/sources/topics.js';
import { DEFAULT_SETTINGS, type Settings } from '../../src/events/sources/types.js';

const svc = (id: string, over: Partial<LlmService> = {}): LlmService => ({
  id,
  label: id.toUpperCase(),
  provider: 'openrouter',
  baseUrl: '',
  apiKey: 'sk-or-test',
  model: 'typesafe/jev-1.13',
  roles: ['decision'],
  enabled: true,
  thinking: true,
  ...over,
});

const settingsWith = (services: LlmService[], extra: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  llmServices: services,
  ...extra,
});

const SAMPLE_REQ: DecisionRequest = {
  state: 'Bathurst Classic Cars & Coffee at Mount Panorama, Sunday 7:30am.',
  questions: {
    is_event: {
      type: 'noul',
      instructions: 'Is this a real event?',
      criteria: { true: 'Yes', false: 'No' },
    },
    category: {
      type: 'choice',
      instructions: 'Which category?',
      criteria: { 'Cars & bikes': 'Car shows', Motorsport: 'Racing' },
    },
    photo_appeal: {
      type: 'score',
      instructions: 'How photogenic?',
      criteria: ['Low', 'Medium', 'High', 'Very high', 'Top'],
    },
  },
  timeoutMs: 5000,
};

const CANONICAL_JSON = JSON.stringify({
  model: 'typesafe/jev-1.13',
  answers: {
    is_event: { type: 'noul', noul: 0.96, confidence: 0.94 },
    category: {
      type: 'choice',
      choice: 'Cars & bikes',
      probabilities: { 'Cars & bikes': 0.91, Motorsport: 0.09 },
      confidence: 0.89,
    },
    photo_appeal: {
      type: 'score',
      score: 3.2,
      probabilities: { '0': 0.0, '1': 0.05, '2': 0.15, '3': 0.55, '4': 0.25 },
      confidence: 0.82,
    },
  },
  usage: { input_tokens: 120, output_tokens: 0, cost: 0.00001 },
});

// --- URL resolution & response parsing ------------------------------------

test('System One URL resolution handles bare hosts, versioned roots, and full endpoints', () => {
  assert.equal(resolveSystemOneUrl('', 'https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1/systemone');
  assert.equal(resolveSystemOneUrl('https://openrouter.ai/api/alpha/decisions', 'https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/alpha/decisions');
  assert.equal(resolveSystemOneUrl('https://opencode.ai/zen/v1/', 'https://opencode.ai/zen/v1'), 'https://opencode.ai/zen/v1/systemone');
  assert.equal(resolveSystemOneUrl('http://localhost:11434', 'http://localhost:11434'), 'http://localhost:11434/v1/systemone');
  assert.equal(resolveSystemOneUrl('http://localhost:8080/v1/systemone/', 'http://localhost:11434/v1'), 'http://localhost:8080/v1/systemone');

  assert.equal(resolveModelsUrl('https://opencode.ai/zen/v1', 'https://opencode.ai/zen/v1'), 'https://opencode.ai/zen/v1/models');
  assert.equal(resolveModelsUrl('https://openrouter.ai/api/v1/systemone', 'https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1/models');
  assert.equal(resolveModelsUrl('http://localhost:11434', 'http://localhost:11434'), 'http://localhost:11434/v1/models');
});

test('parseSystemOneResponse normalizes noul, choice, score, and usage', () => {
  const res = parseSystemOneResponse(CANONICAL_JSON, 'fallback', SAMPLE_REQ.questions);
  assert.equal(res.model, 'typesafe/jev-1.13');
  assert.equal(res.answers.is_event.type, 'noul');
  if (res.answers.is_event.type === 'noul') {
    assert.equal(res.answers.is_event.probability, 0.96);
    assert.equal(res.answers.is_event.value, true);
  }
  assert.equal(res.answers.category.type, 'choice');
  if (res.answers.category.type === 'choice') {
    assert.equal(res.answers.category.choice, 'Cars & bikes');
    assert.equal(res.answers.category.probabilities['Cars & bikes'], 0.91);
  }
  assert.equal(res.answers.photo_appeal.type, 'score');
  if (res.answers.photo_appeal.type === 'score') {
    // Expected normalized from {0:0, 1:0.05, 2:0.15, 3:0.55, 4:0.25} over 4 intervals:
    // (0.05*0.25 + 0.15*0.5 + 0.55*0.75 + 0.25*1.0) = 0.75
    assert.ok(Math.abs(res.answers.photo_appeal.normalized - 0.75) < 1e-6);
  }
  assert.equal(res.usage?.inputTokens, 120);
  assert.equal(res.usage?.outputTokens, 0);
});

test('parseSystemOneResponse handles named score levels, array answers, and choice argmax fallback', () => {
  const alt = JSON.stringify({
    decisions: [
      { id: 'is_event', type: 'noul', probability: 0.12 },
      { id: 'category', type: 'choice', probabilities: { Motorsport: 0.85, 'Cars & bikes': 0.15 } },
      { id: 'photo_appeal', type: 'score', probabilities: { Low: 0, Medium: 0, High: 0.5, 'Very high': 0.5, Top: 0 } },
    ],
  });
  const res = parseSystemOneResponse(alt, 'nimble', SAMPLE_REQ.questions);
  assert.equal(res.model, 'nimble');
  assert.equal(res.answers.is_event.type === 'noul' && res.answers.is_event.value, false);
  assert.equal(res.answers.category.type === 'choice' && res.answers.category.choice, 'Motorsport');
  assert.ok(res.answers.photo_appeal.type === 'score' && Math.abs(res.answers.photo_appeal.normalized - 0.625) < 1e-6);
});

// --- providers with fetch stubbed -----------------------------------------

test('openrouterProvider hits /api/v1/systemone and falls back to /api/alpha/decisions on 404', async (t) => {
  const urls: string[] = [];
  const authHeaders: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    const hdrs = init?.headers as Record<string, string>;
    authHeaders.push(hdrs?.Authorization ?? null);
    if (urls.length === 1) return new Response('not found', { status: 404 });
    return new Response(CANONICAL_JSON, { status: 200 });
  });
  const res = await openrouterProvider.decide!(svc('or'), SAMPLE_REQ);
  assert.deepEqual(urls, [
    'https://openrouter.ai/api/v1/systemone',
    'https://openrouter.ai/api/alpha/decisions',
  ]);
  assert.equal(authHeaders[0], 'Bearer sk-or-test');
  assert.equal(res.answers.category.type === 'choice' && res.answers.category.choice, 'Cars & bikes');
});

test('opencodeProvider targets /zen/v1/systemone and tolerates missing /models', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/models')) return new Response('not found', { status: 404 });
    return new Response(CANONICAL_JSON, { status: 200 });
  });
  const oc = svc('oc', { provider: 'opencode', apiKey: '', model: 'jev-1.13-free' });
  assert.deepEqual(await opencodeProvider.listModels(oc), []);
  const res = await opencodeProvider.decide!(oc, SAMPLE_REQ);
  assert.equal(urls[1], 'https://opencode.ai/zen/v1/systemone');
  assert.equal(res.answers.is_event.type === 'noul' && res.answers.is_event.value, true);
});

test('ollamaProvider sends keep_alive to local /v1/systemone', async (t) => {
  let sentUrl = '';
  let sentBody: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sentUrl = String(input);
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(CANONICAL_JSON, { status: 200 });
  });
  const local = svc('ol', { provider: 'ollama', baseUrl: 'http://localhost:11434', apiKey: '', model: 'nimble' });
  await ollamaProvider.decide!(local, { ...SAMPLE_REQ, keepAliveMinutes: 15 });
  assert.equal(sentUrl, 'http://localhost:11434/v1/systemone');
  assert.equal(sentBody.model, 'nimble');
  assert.equal(sentBody.keep_alive, '15m');
});

test('systemoneProvider supports local/custom endpoints and refuses free-text generation', async (t) => {
  let sentUrl = '';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    sentUrl = String(input);
    return new Response(CANONICAL_JSON, { status: 200 });
  });
  const local = svc('s1', { provider: 'systemone', baseUrl: 'http://127.0.0.1:9000', apiKey: '', model: 'tev1' });
  const res = await systemoneProvider.decide!(local, SAMPLE_REQ);
  assert.equal(sentUrl, 'http://127.0.0.1:9000/v1/systemone');
  assert.equal(res.answers.is_event.type === 'noul' && res.answers.is_event.value, true);
  await assert.rejects(
    systemoneProvider.chatText(local, { messages: [{ role: 'user', content: 'hi' }], timeoutMs: 1000 }),
    (err: unknown) => err instanceof LlmError && /does not generate text/i.test(err.message),
  );
});

test('openaiProvider can also speak /systemone for compatible gateways', async (t) => {
  let sentUrl = '';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    sentUrl = String(input);
    return new Response(CANONICAL_JSON, { status: 200 });
  });
  const gw = svc('gw', { provider: 'openai', baseUrl: 'http://gateway.local:4000/v1', apiKey: '', model: 'jev-1.13' });
  await openaiProvider.decide!(gw, SAMPLE_REQ);
  assert.equal(sentUrl, 'http://gateway.local:4000/v1/systemone');
});

// --- router & service normalization ---------------------------------------

test('router fails over across multiple decision services and reports pool keys cleanly', async (t) => {
  t.mock.method(Math, 'random', () => 0);
  const tried: string[] = [];
  const fakeOk: DecisionResponse = {
    model: 'nimble',
    answers: { is_event: { type: 'noul', probability: 0.9, value: true } },
  };
  const quiet: Provider = { listModels: async () => [], chatJson: async () => ({}), chatText: async () => '' };
  t.after(setProvidersForTest({
    openrouter: {
      ...quiet,
      decide: async (s) => {
        tried.push(s.id);
        throw new LlmError('rate limited');
      },
    },
    ollama: {
      ...quiet,
      decide: async (s) => {
        tried.push(s.id);
        return fakeOk;
      },
    },
  }));

  const s1 = svc('cloud', { provider: 'openrouter', model: 'typesafe/jev-1.13', roles: ['decision'] });
  const s2 = svc('local', { provider: 'ollama', baseUrl: 'http://localhost:11434', apiKey: '', model: 'nimble', roles: ['decision'] });
  const settings = settingsWith([s1, s2], { llmStrategy: 'least_busy' });

  const out = await decide(SAMPLE_REQ, {}, settings);
  assert.equal(out.model, 'nimble');
  assert.deepEqual(tried, ['cloud', 'local']);
  assert.equal(poolKey('decision', settings), 'nimble+openrouter:typesafe/jev-1.13');

  const direct = await decideOnService(s2, SAMPLE_REQ);
  assert.equal(direct.model, 'nimble');
});

test('checkRole enforces API key on openrouter but allows keyless opencode and local systemone', async (t) => {
  const okProvider: Provider = {
    listModels: async () => [{ name: 'm', size: 0 }],
    chatJson: async () => ({}),
    chatText: async () => '',
    decide: async () => ({ model: 'm', answers: {} }),
  };
  t.after(setProvidersForTest({
    openrouter: okProvider,
    opencode: okProvider,
    systemone: okProvider,
  }));

  assert.deepEqual(
    await checkRole('decision', settingsWith([svc('or', { provider: 'openrouter', apiKey: '' })])),
    { ok: false, message: 'No API key set' },
  );
  assert.deepEqual(
    await checkRole('decision', settingsWith([svc('oc', { provider: 'opencode', apiKey: '', model: 'jev-1.13-free' })])),
    { ok: true, message: '' },
  );
  assert.deepEqual(
    await checkRole('decision', settingsWith([svc('s1', { provider: 'systemone', apiKey: '', baseUrl: 'http://localhost:8080', model: 'nimble' })])),
    { ok: true, message: '' },
  );
  assert.deepEqual(
    await checkRole('decision', settingsWith([svc('cl', { provider: 'anthropic', apiKey: 'sk-ant', model: 'claude' })])),
    { ok: false, message: 'anthropic does not support decision models' },
  );
});

test('normalizeService preserves new providers and the decision role', () => {
  for (const p of ['openrouter', 'opencode', 'systemone'] as const) {
    const s = normalizeService({ provider: p, roles: ['decision', 'text'], model: 'jev-1.13' });
    assert.equal(s.provider, p);
    assert.deepEqual(s.roles, ['text', 'decision']);
  }
});

// --- events enrichment decision mapping -----------------------------------

const LISTING: EnrichInput = {
  title: 'Bathurst Classic Cars & Coffee',
  description: 'Monthly car show at Mount Panorama.',
  venueName: 'Mount Panorama',
  address: 'Bathurst NSW',
  category: 'Event',
  startTime: '2026-10-18T07:30:00+11:00',
  source: 'facebook',
};

test('splitEnrichJobs separates decision-capable jobs from generative text jobs', () => {
  const split = splitEnrichJobs(['vet', 'describe', 'rename', 'classify', 'extract', 'score']);
  assert.deepEqual(split.decisionJobs, ['vet', 'classify', 'score']);
  assert.deepEqual(split.textJobs, ['describe', 'rename', 'extract']);
});

test('buildDecisionQuestions pins categories to ALL_CATEGORIES and builds structured state', () => {
  const state = buildDecisionState(LISTING, 'Australia/Sydney');
  assert.equal(state.title, 'Bathurst Classic Cars & Coffee');
  assert.match(state.starts, /18 October 2026/);

  const qs = buildDecisionQuestions(['vet', 'classify', 'score']);
  assert.equal(qs.is_event.type, 'noul');
  assert.equal(qs.not_event_reason.type, 'choice');
  assert.equal(qs.category.type, 'choice');
  assert.deepEqual(Object.keys(qs.category.criteria as Record<string, string>), ALL_CATEGORIES);
  assert.equal(qs.photo_appeal.type, 'score');
  assert.equal((qs.photo_appeal.criteria as string[]).length, 5);

  const probe = sampleDecisionProbe();
  assert.deepEqual(Object.keys(probe.questions).sort(), ['category', 'is_event', 'not_event_reason', 'photo_appeal']);
});

test('readDecisionVerdict maps accepted and rejected events, categories, and 0-100 photo scores', () => {
  const accepted = readDecisionVerdict(
    {
      model: 'typesafe/jev-1.13',
      answers: {
        is_event: { type: 'noul', probability: 0.94, value: true },
        not_event_reason: { type: 'choice', choice: 'event', probabilities: { event: 0.95 } },
        category: { type: 'choice', choice: 'cars & bikes', probabilities: { 'Cars & bikes': 0.9 } },
        photo_appeal: { type: 'score', score: 3.1, normalized: 0.78, probabilities: {} },
      },
    },
    ['vet', 'classify', 'score'],
  );
  assert.deepEqual(accepted, { notEvent: '', category: 'Cars & bikes', photoScore: 78 });

  const rejected = readDecisionVerdict(
    {
      model: 'typesafe/jev-1.13',
      answers: {
        is_event: { type: 'noul', probability: 0.08, value: false },
        not_event_reason: { type: 'choice', choice: 'tickets', probabilities: { tickets: 0.91 } },
      },
    },
    ['vet'],
  );
  assert.deepEqual(rejected, { notEvent: 'tickets or registrations opening' });
});

test('enrichmentModelKey stays backwards-compatible without decision services and tracks decision+hybrid modes', () => {
  const textOnly = settingsWith([svc('t', { provider: 'ollama', model: 'qwen3:8b', roles: ['text'], apiKey: '' })]);
  assert.equal(enrichmentModelKey(textOnly, ['vet', 'describe', 'classify', 'score']), 'qwen3:8b');
  assert.deepEqual(effectiveEnrichJobs(textOnly, ['vet', 'describe']), ['vet', 'describe']);

  const decisionOnly = settingsWith([svc('d', { provider: 'openrouter', model: 'typesafe/jev-1.13', roles: ['decision'] })]);
  assert.equal(
    enrichmentModelKey(decisionOnly, ['vet', 'describe', 'classify', 'score']),
    'decision:openrouter:typesafe/jev-1.13',
  );
  assert.deepEqual(
    effectiveEnrichJobs(decisionOnly, ['vet', 'describe', 'classify', 'score']),
    ['vet', 'classify', 'score'],
  );

  const hybrid = settingsWith([
    svc('d', { provider: 'openrouter', model: 'typesafe/jev-1.13', roles: ['decision'] }),
    svc('t', { provider: 'ollama', model: 'qwen3:8b', roles: ['text'], apiKey: '' }),
  ]);
  assert.equal(
    enrichmentModelKey(hybrid, ['vet', 'describe', 'classify', 'score']),
    'decision:openrouter:typesafe/jev-1.13|text:qwen3:8b',
  );
  assert.deepEqual(
    effectiveEnrichJobs(hybrid, ['vet', 'describe', 'classify', 'score']),
    ['vet', 'describe', 'classify', 'score'],
  );
});
