import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';
import { hashPassword, verifyPassword } from '../src/localAuth.js';

const app = await startApp({ ADMIN_IDS: 'local:boss@photoscout.test,email:magicadmin@photoscout.test' });
after(() => app.close());

test('password hashing uses salted scrypt and verifies accurately', () => {
  const h1 = hashPassword('correct-horse-battery');
  const h2 = hashPassword('correct-horse-battery');
  assert.ok(h1.startsWith('scrypt$'));
  assert.notEqual(h1, h2, 'each hash uses a fresh random salt');
  assert.equal(verifyPassword('correct-horse-battery', h1), true);
  assert.equal(verifyPassword('wrong-password', h1), false);
  assert.equal(verifyPassword('anything', null), false);
});

test('local auth: register, logout, login by username and email, change password, and promote ADMIN_IDS', async () => {
  const client = app.client();
  const status = await client('GET', '/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(status.json.localAuth, true);
  assert.equal(status.json.emailAuth, true);

  // Validation checks
  assert.equal((await client('POST', '/api/auth/register', { username: 'ab', password: 'password123' })).status, 400);
  assert.equal((await client('POST', '/api/auth/register', { username: 'alice_local', password: 'short' })).status, 400);
  assert.equal((await client('POST', '/api/auth/register', { username: 'alice_local', password: 'password123', email: 'not-an-email' })).status, 400);

  // Register as admin via ADMIN_IDS
  const reg = await client('POST', '/api/auth/register', {
    username: 'boss_local',
    email: 'Boss@PhotoScout.Test',
    password: 'super-secret-password',
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.user.username, 'boss_local');
  assert.equal(reg.json.user.role, 'admin');
  assert.equal(reg.json.account, 'local:boss@photoscout.test');

  // Duplicate handle or email rejected
  const other = app.client();
  assert.equal((await other('POST', '/api/auth/register', { username: 'boss_local', password: 'password123' })).status, 409);
  assert.equal((await other('POST', '/api/auth/register', { username: 'new_handle', email: 'boss@photoscout.test', password: 'password123' })).status, 409);

  // Session works and auth status reports email + hasPassword
  const me = await client('GET', '/api/auth/status');
  assert.equal(me.json.authed, true);
  assert.equal(me.json.email, 'boss@photoscout.test');
  assert.equal(me.json.hasPassword, true);

  // Logout then sign back in by email and by username
  await client('POST', '/api/auth/logout');
  assert.equal((await client('GET', '/api/auth/status')).json.authed, false);

  assert.equal((await client('POST', '/api/auth/login', { identifier: 'boss@photoscout.test', password: 'wrong-password' })).status, 401);
  const loginByEmail = await client('POST', '/api/auth/login', { identifier: 'boss@photoscout.test', password: 'super-secret-password' });
  assert.equal(loginByEmail.status, 200);
  assert.equal(loginByEmail.json.user.username, 'boss_local');

  // Change password
  assert.equal((await client('POST', '/api/auth/password', { currentPassword: 'wrong', newPassword: 'new-password-456' })).status, 403);
  assert.equal((await client('POST', '/api/auth/password', { currentPassword: 'super-secret-password', newPassword: 'new-password-456' })).status, 200);

  await client('POST', '/api/auth/logout');
  assert.equal((await client('POST', '/api/auth/login', { identifier: 'boss_local', password: 'super-secret-password' })).status, 401);
  const loginByUser = await client('POST', '/api/auth/login', { identifier: 'boss_local', password: 'new-password-456' });
  assert.equal(loginByUser.status, 200);
});

test('email auth: 6-digit OTP code and clickable magic link sign in, single-use enforced, and banned users blocked', async () => {
  const c1 = app.client();
  assert.equal((await c1('POST', '/api/auth/email/start', { email: 'bad' })).status, 400);

  const started = await c1('POST', '/api/auth/email/start', { email: 'MagicAdmin@PhotoScout.Test' });
  assert.equal(started.status, 200);
  assert.equal(started.json.delivery, 'console');
  assert.match(started.json.devCode, /^\d{6}$/);
  assert.ok(started.json.devLink.includes('/api/auth/email/verify?token='));

  // Wrong code rejected
  assert.equal((await c1('POST', '/api/auth/email/verify', { email: 'magicadmin@photoscout.test', code: '000000' })).status, 401);

  // Verify with 6-digit code signs in and promotes via ADMIN_IDS
  const verified = await c1('POST', '/api/auth/email/verify', {
    email: 'magicadmin@photoscout.test',
    code: started.json.devCode,
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.user.role, 'admin');
  assert.equal((await c1('GET', '/api/auth/status')).json.authed, true);

  // Replay of same code fails
  assert.equal(
    (await c1('POST', '/api/auth/email/verify', { email: 'magicadmin@photoscout.test', code: started.json.devCode })).status,
    401,
  );

  // Magic link GET endpoint sets cookie and redirects to /
  const c2 = app.client();
  const s2 = await c2('POST', '/api/auth/email/start', { email: 'photographer@photoscout.test' });
  assert.equal(s2.status, 200);
  const linkUrl = new URL(s2.json.devLink);
  const magicRes = await c2('GET', `${linkUrl.pathname}${linkUrl.search}`);
  assert.equal(magicRes.status, 302);
  assert.equal(magicRes.headers.get('location'), '/');
  const c2Status = await c2('GET', '/api/auth/status');
  assert.equal(c2Status.json.authed, true);
  assert.equal(c2Status.json.email, 'photographer@photoscout.test');

  // Replaying magic link redirects to /login?error=
  const replay = await c2('GET', `${linkUrl.pathname}${linkUrl.search}`);
  assert.equal(replay.status, 302);
  assert.match(replay.headers.get('location') ?? '', /^\/login\?error=/);

  // Banned user cannot sign in via email auth
  const c2Id = c2Status.json.user.id as string;
  assert.equal((await c1('PATCH', `/api/users/${c2Id}`, { banned: true })).status, 200);
  const s3 = await c2('POST', '/api/auth/email/start', { email: 'photographer@photoscout.test' });
  assert.equal(
    (await c2('POST', '/api/auth/email/verify', { email: 'photographer@photoscout.test', code: s3.json.devCode })).status,
    403,
  );
});
