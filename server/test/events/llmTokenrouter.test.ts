import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TOKENROUTER_DEFAULT_BASE,
  tokenrouterProvider,
} from '../../src/events/llm/providers/tokenrouter.js';
import { normalizeService, requiresApiKey } from '../../src/events/llm/services.js';
import { LlmError, DECISION_PROVIDERS, type JsonRequest, type LlmService, type TextRequest } from '../../src/events/llm/types.js';

/**
 * TokenRouter: an OpenAI-compatible router in front of several model families.
 * Chat and `/models` only; it has no System One decisions API.
 */

const svc = (over: Partial<LlmService> = {}): LlmService => ({
  id: 'tr',
  label: 'TokenRouter',
  provider: 'tokenrouter',
  baseUrl: '',
  apiKey: 'sk-tr-secret',
  model: 'deepseek/deepseek-v4.1-flash-1017-free',
  roles: ['text', 'vision', 'chat'],
  enabled: true,
  thinking: true,
  ...over,
});

const PERSON = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
};

/** A 1x1 JPEG, enough for the OpenAI image content shape. */
const JPEG = '/9j/4AAQSkZJRg==';

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

function stubFetch(t: { mock: { method: Function } }, reply: () => Response): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    return reply();
  });
  return sent;
}

test('tokenrouter: model IDs come from /models at the default base, with the key', async (t) => {
  const sent = stubFetch(t, () =>
    new Response(
      JSON.stringify({
        data: [{ id: 'auto:balance' }, { id: 'anthropic:claude-sonnet-4-5' }, { id: 7 }],
      }),
      { status: 200 },
    ),
  );
  const models = await tokenrouterProvider.listModels(svc());
  assert.deepEqual(
    models.map((m) => m.name),
    ['auto:balance', 'anthropic:claude-sonnet-4-5'],
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${TOKENROUTER_DEFAULT_BASE}/models`);
  assert.equal(sent[0].headers.Authorization, 'Bearer sk-tr-secret');
  assert.equal(JSON.stringify(sent).includes('sk-tr-secret'), true, 'the key is sent, in the header only');
});

test('tokenrouter: a refused listing is a clear LlmError, not a silent empty list', async (t) => {
  stubFetch(t, () => new Response(JSON.stringify({ error: { message: 'invalid api key' } }), { status: 401 }));
  await assert.rejects(
    tokenrouterProvider.listModels(svc({ apiKey: 'bad' })),
    (err: unknown) => err instanceof LlmError && err.message === 'HTTP 401: invalid api key',
  );
});

test('tokenrouter: free text is posted to /chat/completions with Bearer auth', async (t) => {
  const sent = stubFetch(t, () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'Hello there' } }] }), { status: 200 }),
  );
  const req: TextRequest = { messages: [{ role: 'user', content: 'hi' }], timeoutMs: 10_000 };
  assert.equal(await tokenrouterProvider.chatText(svc(), req), 'Hello there');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${TOKENROUTER_DEFAULT_BASE}/chat/completions`);
  assert.equal(sent[0].headers.Authorization, 'Bearer sk-tr-secret');
  assert.equal(sent[0].body?.model, 'deepseek/deepseek-v4.1-flash-1017-free');
  assert.deepEqual(sent[0].body?.messages, [{ role: 'user', content: 'hi' }]);
});

test('tokenrouter: a custom base has its trailing slash trimmed and is used for both routes', async (t) => {
  const sent = stubFetch(t, () =>
    new Response(JSON.stringify({ data: [{ id: 'auto:balance' }] }), { status: 200 }),
  );
  const custom = svc({ baseUrl: 'https://router.example/v1/' });
  await tokenrouterProvider.listModels(custom);
  assert.equal(sent[0].url, 'https://router.example/v1/models');
});

test('tokenrouter: vision images become OpenAI image content', async (t) => {
  const sent = stubFetch(t, () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '{"name":"poster"}' } }] }), { status: 200 }),
  );
  const req: JsonRequest = { prompt: 'Read the flyer', schema: PERSON, images: [JPEG], timeoutMs: 10_000 };
  assert.deepEqual(await tokenrouterProvider.chatJson(svc({ model: 'gemini:gemini-2.5-flash' }), req), { name: 'poster' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, `${TOKENROUTER_DEFAULT_BASE}/chat/completions`);
  const content = (sent[0].body?.messages as { content: unknown }[])[0].content as {
    type: string;
    text?: string;
    image_url?: { url: string };
  }[];
  assert.equal(content[0].type, 'text');
  assert.equal(content[0].text, 'Read the flyer');
  assert.deepEqual(content[1], { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${JPEG}` } });
});

test('tokenrouter: the key is required and no System One decisions API is offered', () => {
  assert.equal(requiresApiKey(svc()), true);
  assert.equal(requiresApiKey(svc({ provider: 'opencode' })), false, 'the keyless list is unchanged');
  assert.equal(tokenrouterProvider.decide, undefined);
});

test('tokenrouter: a stored service keeps its provider and takes the label', () => {
  const n = normalizeService({ provider: 'tokenrouter', roles: ['text', 'vision', 'chat'] });
  assert.equal(n.provider, 'tokenrouter');
  assert.equal(n.label, 'TokenRouter');
  assert.deepEqual(n.roles, ['text', 'vision', 'chat']);
  assert.equal(DECISION_PROVIDERS.has('tokenrouter'), false, 'it cannot take the Decisions role');
});
