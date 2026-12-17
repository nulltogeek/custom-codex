import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Broker } from '../broker.mjs';
import { configuredBrowserOrigin } from '../browser-session.mjs';
import { createHost } from '../host.mjs';
import { createUserAuthentication } from '../users.mjs';

const origin = 'https://bridge.example.test:8443';
const otherOrigin = 'https://other.example.test:8443';
const sameOrigin = { Origin: origin, 'X-Codex-Account-Identity': '2' };

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'codex-browser-'));
  const initialLoginFile = join(root, 'initial.json');
  const authentication = createUserAuthentication({ accountFile: join(root, 'account.json'),
    usersFile: join(root, 'users.json'), initialLoginFile, username: 'admin', browserOrigin: origin, ...options });
  const broker = new Broker({ upstream() {}, desktop() {} });
  broker.ready = true;
  const host = createHost({ authentication, port: 0, resolveRuntime: async session => ({
    broker, codexHome: join(root, session.userId),
    readProjects: async () => ({ projects: [{ id: session.userId }], assignments: {} }),
  }) });
  const port = await host.listen();
  t.after(() => { host.close(); rmSync(root, { force: true, recursive: true }); });
  const request = (path, method, headers = {}, body) => fetch('http://127.0.0.1:' + port + path, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const socket = headers => new WebSocket('ws://127.0.0.1:' + port + '/v1/rpc', { headers });
  return { request, socket, broker, admin: JSON.parse(readFileSync(initialLoginFile)) };
}

async function browserSession(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const session = await response.json();
  assert.deepEqual(Object.keys(session).sort(), ['expiresAt', 'user', 'username']);
  assert.ok(Number.isFinite(session.expiresAt));
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^__Host-codex-session=[A-Za-z0-9_-]{43}; /);
  for (const attr of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.split('; ').includes(attr));
  assert.doesNotMatch(cookie, /Domain=/i);
  assert.match(cookie, /Expires=/);
  return { session, Cookie: cookie.split(';')[0] };
}

test('browser session configuration accepts one canonical HTTPS origin', () => {
  assert.equal(configuredBrowserOrigin(undefined), null);
  assert.equal(configuredBrowserOrigin(origin), origin);
  for (const value of ['*', 'http://example.test', origin + '/', origin + '/web', origin + '?a=1']) {
    assert.throws(() => configuredBrowserOrigin(value), /HTTPS origin/);
  }
});

test('browser routes enforce origin, carry private sessions through HTTP and WS and revoke them on logout', async t => {
  const { request, socket, admin } = await fixture(t);
  for (const Origin of [undefined, 'null', otherOrigin, origin + '.other.test']) {
    const response = await request('/v1/browser/login', 'POST', Origin ? { Origin } : {}, admin);
    assert.equal(response.status, 403);
    assert.equal(response.headers.has('set-cookie'), false);
  }
  assert.equal((await request('/v1/login', 'POST', sameOrigin, admin)).status, 401);
  const credentials = { username: 'reader', password: 'a-browser-test-password' };
  const { Cookie, session } = await browserSession(await request('/v1/browser/signup', 'POST', sameOrigin, credentials));
  assert.equal(session.username, 'reader');
  for (const extra of [{}, sameOrigin, { 'Sec-Fetch-Site': 'same-origin' }]) {
    const result = await request('/v1/projects', 'GET', { Cookie, ...extra });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal((await result.json()).projects[0].id, session.user.id);
  }
  for (const headers of [{ Cookie, Origin: otherOrigin }, { Cookie, 'Sec-Fetch-Site': 'same-site' }, { Cookie: Cookie + '; ' + Cookie }]) {
    assert.equal((await request('/v1/host', 'GET', headers)).status, 401);
  }
  for (const headers of [{ Cookie }, { Cookie, Origin: otherOrigin }]) {
    assert.equal((await request('/v1/password', 'POST', headers, {})).status, 401);
    assert.equal((await request('/v1/browser/logout', 'POST', headers)).status, 403);
    assert.match((await once(socket(headers), 'error'))[0].message, /401/);
  }
  assert.equal((await request('/v1/admin/users', 'GET', { Cookie })).status, 403);
  const browser = socket({ Cookie, ...sameOrigin });
  assert.equal(JSON.parse((await once(browser, 'message'))[0]).type, 'hello');

  const nativeLogin = await request('/v1/login', 'POST', {}, admin);
  assert.equal(nativeLogin.headers.has('set-cookie'), false);
  const native = await nativeLogin.json();
  const nativeHeaders = { Authorization: 'Bearer ' + native.token };
  const nativeSocket = socket(nativeHeaders);
  assert.equal(JSON.parse((await once(nativeSocket, 'message'))[0]).type, 'hello');

  const closed = once(browser, 'close');
  const logout = await request('/v1/browser/logout', 'POST', { Cookie, ...sameOrigin });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /^__Host-codex-session=; .*Max-Age=0/);
  assert.equal((await closed)[0], 1008);
  assert.equal((await request('/v1/host', 'GET', { Cookie })).status, 401);
  assert.equal((await request('/v1/host', 'GET', nativeHeaders)).status, 200);
  const done = once(nativeSocket, 'close');
  nativeSocket.close(); await done;
});

test('browser and native login share rate limits', async t => {
  const { request, admin } = await fixture(t, { maxFailures: 1 });
  const rejected = await request('/v1/browser/login', 'POST', sameOrigin, { ...admin, password: 'wrong-password' });
  assert.equal(rejected.status, 401);
  const limited = await request('/v1/login', 'POST', {}, admin);
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.has('retry-after'));
});

test('account replacement and expiry close live browser sockets', async t => {
  let now = Date.now();
  const { request, socket, admin, broker } = await fixture(t, { now: () => now, sessionLifetimeMs: 10000 });
  const first = await browserSession(await request('/v1/browser/login', 'POST', sameOrigin, admin));
  const socketA = socket({ Cookie: first.Cookie, ...sameOrigin });
  await once(socketA, 'open');
  const closedA = once(socketA, 'close');
  const second = await browserSession(await request('/v1/browser/signup', 'POST', { Cookie: first.Cookie, ...sameOrigin },
    { username: 'another', password: 'different-test-password' }));
  assert.notEqual(first.session.user.id, second.session.user.id);
  assert.equal((await closedA)[0], 1008);
  assert.equal((await request('/v1/host', 'GET', { Cookie: first.Cookie })).status, 401);
  const socketB = socket({ Cookie: second.Cookie, ...sameOrigin });
  await once(socketB, 'message');
  const subscribed = once(socketB, 'message');
  socketB.send(JSON.stringify({ id: 1, method: 'bridge/subscribe', params: {} }));
  assert.equal(JSON.parse((await subscribed)[0]).id, 1);
  const closedB = once(socketB, 'close');
  now = second.session.expiresAt;
  broker.receive({ method: 'thread/started', params: { thread: { id: 'expired', status: { type: 'idle' } } } });
  assert.equal((await closedB)[0], 1008);
  assert.equal((await request('/v1/host', 'GET', { Cookie: second.Cookie })).status, 401);
});


test('Flutter assets support revalidation and stay separate from the authenticated API', async t => {
  const root = mkdtempSync(join(tmpdir(), 'codex-assets-'));
  const directory = join(root, 'web');
  mkdirSync(directory);
  writeFileSync(join(directory, 'index.html'), '<title>Custom Codex</title>');
  writeFileSync(join(directory, 'main.dart.js'), 'void 0;');
  writeFileSync(join(root, 'private.txt'), 'private');
  symlinkSync(join(root, 'private.txt'), join(directory, 'escape.txt'));
  const authentication = createUserAuthentication({
    accountFile: join(root, 'account.json'), usersFile: join(root, 'users.json'),
    initialLoginFile: join(root, 'initial.json'), username: 'admin', browserOrigin: origin,
  });
  const host = createHost({ authentication, broker: new Broker({ upstream() {}, desktop() {} }),
    webDirectory: directory, port: 0 });
  const base = 'http://127.0.0.1:' + await host.listen();
  t.after(() => { host.close(); rmSync(root, { force: true, recursive: true }); });
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(await page.text(), '<title>Custom Codex</title>');
  const assets = await fetch(base + '/main.dart.js', { method: 'HEAD' });
  assert.equal(assets.status, 200);
  assert.equal(assets.headers.get('cache-control'), 'no-cache');
  assert.match(assets.headers.get('content-type'), /application\/javascript/);
  const cached = await fetch(base + '/main.dart.js', {
    headers: { 'If-None-Match': assets.headers.get('etag') },
  });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
  const digest = 'a'.repeat(64), apk = '/downloads/' + digest + '.apk';
  mkdirSync(join(directory, 'downloads'));
  writeFileSync(join(directory, apk), '0123456789');
  const resume = await fetch(base + apk, {headers:{Range:'bytes=4-', 'If-Match':'"' + digest + '"'}});
  assert.equal(resume.status, 206);
  assert.equal(resume.headers.get('content-range'), 'bytes 4-9/10');
  assert.equal(await resume.text(), '456789');
  assert.equal((await fetch(base + apk, {headers:{Range:'bytes=10-'}})).status, 416);
  assert.equal((await fetch(base + apk, {headers:{'If-Match':'"another-version"'}})).status, 412);
  assert.equal((await fetch(base + '/escape.txt')).status, 401);
  assert.equal((await fetch(base + '/v1/host')).status, 401);
  assert.equal((await fetch(base + '/healthz')).status, 200);
});
