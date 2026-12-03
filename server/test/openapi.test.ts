import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';

const app = await startApp({ PUBLIC_READS: '' }); // private mode: docs & openapi.json remain discoverable
after(() => app.close());

test('GET /api/openapi.json serves a valid OpenAPI 3.1.0 spec with core API-first paths and security schemes', async () => {
  const anon = app.client();
  const res = await anon('GET', '/api/openapi.json');
  assert.equal(res.status, 200);
  assert.equal(res.json.openapi, '3.1.0');
  assert.equal(res.json.info.title, 'PhotoScout API');
  assert.ok(res.json.components.securitySchemes.cookieAuth);
  assert.ok(res.json.components.securitySchemes.bearerAuth);
  assert.ok(res.json.components.securitySchemes.apiKeyAuth);

  const requiredPaths = [
    '/api/spots',
    '/api/spots/{id}',
    '/api/places',
    '/api/light',
    '/api/light/bearing',
    '/api/spots/{id}/light',
    '/api/spots/{id}/shoot-plan',
    '/api/events',
    '/api/community-events',
    '/api/routes',
    '/api/route',
    '/api/api-keys',
  ];
  for (const p of requiredPaths) {
    assert.ok(res.json.paths[p], `expected OpenAPI spec to document ${p}`);
  }
});

test('GET /api/docs and /api/docs/app.js serve the self-hosted interactive API explorer', async () => {
  const anon = app.client();
  const html = await anon('GET', '/api/docs');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type') ?? '', /text\/html/);
  assert.match(html.text, /PhotoScout API Explorer/);
  assert.match(html.text, /\/api\/docs\/app\.js/);

  const js = await anon('GET', '/api/docs/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  assert.match(js.text, /\/api\/openapi\.json/);
});
