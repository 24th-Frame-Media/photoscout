import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';

const app = await startApp({ LOCAL_AUTH: '1', EMAIL_AUTH: '1', PUBLIC_READS: '0' });
const { db } = await import('../src/db.js');
const { issueEmailAuthToken } = await import('../src/localAuth.js');
after(() => app.close());

const client = app.client();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

test('native mobile register, login, export scope, and refresh rotation', async () => {
  const reg = await client('POST', '/api/auth/mobile/register', {
    username: 'rally_shooter',
    email: 'rally@photoscout.test',
    password: 'longenoughpassword',
  });
  assert.equal(reg.status, 201, reg.text);
  assert.ok(reg.json.access_token);
  assert.ok(reg.json.refresh_token);
  assert.equal(reg.json.user.username, 'rally_shooter');

  // Bearer token can read & write spots AND export with spots:read.
  const spotsRes = await client('GET', '/api/spots', undefined, bearer(reg.json.access_token));
  assert.equal(spotsRes.status, 200);

  const exportRes = await client('GET', '/api/export.geojson', undefined, bearer(reg.json.access_token));
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.json.type, 'FeatureCollection');

  // Bad password returns 401.
  const badLogin = await client('POST', '/api/auth/mobile/login', {
    identifier: 'rally@photoscout.test',
    password: 'wrongpassword',
  });
  assert.equal(badLogin.status, 401);

  // Valid login via email issues fresh tokens and records PhotoScout Mobile grant.
  const login = await client('POST', '/api/auth/mobile/login', {
    identifier: 'rally@photoscout.test',
    password: 'longenoughpassword',
  });
  assert.equal(login.status, 200, login.text);
  assert.ok(login.json.access_token);
  assert.ok(login.json.refresh_token);

  // Refresh rotation issues a new pair and rejects replay of the old refresh token.
  const rotated = await client('POST', '/api/auth/mobile/refresh', {
    refresh_token: login.json.refresh_token,
  });
  assert.equal(rotated.status, 200, rotated.text);
  assert.notEqual(rotated.json.access_token, login.json.access_token);
  assert.notEqual(rotated.json.refresh_token, login.json.refresh_token);

  const replay = await client('POST', '/api/auth/mobile/refresh', {
    refresh_token: login.json.refresh_token,
  });
  assert.equal(replay.status, 401);

  // Replay invalidates the entire grant so even the rotated token stops working.
  const afterReplay = await client('GET', '/api/spots', undefined, bearer(rotated.json.access_token));
  assert.equal(afterReplay.status, 401);
});

test('native mobile passwordless email OTP verify and logout revocation', async () => {
  const { code } = issueEmailAuthToken(db, 'trackday@photoscout.test');

  const verify = await client('POST', '/api/auth/mobile/email/verify', {
    email: 'trackday@photoscout.test',
    code,
  });
  assert.equal(verify.status, 200, verify.text);
  assert.ok(verify.json.access_token);
  assert.ok(verify.json.refresh_token);
  assert.equal(verify.json.account, 'email:trackday@photoscout.test');
  assert.equal(verify.json.user.username, 'trackday');

  // Same OTP cannot be reused.
  const reuse = await client('POST', '/api/auth/mobile/email/verify', {
    email: 'trackday@photoscout.test',
    code,
  });
  assert.equal(reuse.status, 401);

  // Access works before logout, and fails after mobile logout.
  const okRead = await client('GET', '/api/spots', undefined, bearer(verify.json.access_token));
  assert.equal(okRead.status, 200);

  const out = await client('POST', '/api/auth/mobile/logout', {
    refresh_token: verify.json.refresh_token,
  });
  assert.equal(out.status, 200);

  const revokedRead = await client('GET', '/api/spots', undefined, bearer(verify.json.access_token));
  assert.equal(revokedRead.status, 401);
});
