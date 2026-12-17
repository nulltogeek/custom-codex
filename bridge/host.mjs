import { dictationHandler } from './dictation.mjs';
import { pipeline } from 'node:stream/promises';
import { createServer } from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir, hostname } from 'node:os';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { serveWebAsset } from './web-assets.mjs';
import { sameBrowserOrigin, sessionCookie } from './browser-session.mjs';
import { MAX_BUFFERED_UPLOAD, MAX_UPLOAD, UPLOAD_REQUEST_TIMEOUT_MS, receiveUpload, serveUploadImage } from './uploads.mjs';
import { serveAppUpdate, defaultUpdateDirectory } from './app-updates.mjs';
import { chatFile } from './chat-files.mjs';
import { workspaceFiles, receiveFileRequest } from './workspace-files.mjs';
const require = createRequire(import.meta.url);
const gzipCatalogue = promisify(gzip);
const MIN_COMPRESSED_BYTES = 1024;

function acceptsGzip(header) {
  let wildcard = false;
  for (const entry of (header ?? '').toLowerCase().split(',')) {
    const [name, ...parameters] = entry.trim().split(';');
    const quality = parameters.map(value => value.trim()).find(value => value.startsWith('q='));
    const weight = quality === undefined ? 1 : Number(quality.slice(2));
    const accepted = weight > 0 && weight <= 1;
    if (name.trim() === 'gzip') return accepted;
    if (name.trim() === '*') wildcard = accepted;
  }
  return wildcard;
}

export function pairingToken(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try { writeFileSync(path, `${randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = statSync(path);
  if ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw Error('Pairing token must be owned by this user and have mode 0600');
  const token = readFileSync(path, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw Error('Pairing token must contain 32–256 base64url characters');
  return token;
}

export function readProjects(codexHome, liveProjects = []) {
  let state = {};
  try { state = JSON.parse(readFileSync(join(codexHome, '.codex-global-state.json'), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') return { projects: [], assignments: {}, error: 'Desktop project metadata is temporarily unavailable' }; }
  const registry = state['local-projects'] ?? {};
  const projects = new Map(); const assignments = {};
  const migrations = Object.values(state['app-server-project-id-by-legacy-project-id-by-host'] ?? {})
    .reduce((all, map) => ({ ...all, ...map }), {});
  const canonical = id => migrations[id] ?? id;
  for (const p of Array.isArray(registry) ? registry : Object.values(registry)) {
    if (!p?.id || !Array.isArray(p.rootPaths)) continue;
    projects.set(canonical(p.id), { id: canonical(p.id), name: p.name || p.rootPaths[0] || 'Project',
      rootPaths: p.rootPaths, legacyId: p.id });
  }
  // SQLite is read-only; query only project structure and thread membership, never credentials.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'), { readOnly: true });
    try {
      for (const p of db.prepare('SELECT id,name,position FROM projects ORDER BY position').all()) {
        const roots = db.prepare('SELECT path FROM project_roots WHERE project_id=? ORDER BY position').all(p.id).map(r => r.path);
        const previous = projects.get(p.id);
        projects.set(p.id, { ...previous, id: p.id, name: p.name, rootPaths: roots, position: p.position });
      }
      for (const t of db.prepare('SELECT id,project_id FROM threads WHERE project_id IS NOT NULL').all()) assignments[t.id] = t.project_id;
    } finally { db.close(); }
  } catch { /* Version-specific optional fallback; legacy project registry remains usable. */ }
  for (const [threadId, value] of Object.entries(state['thread-project-assignments'] ?? {})) {
    const id = typeof value === 'string' ? value : value?.projectId;
    if (id && !assignments[threadId]) assignments[threadId] = canonical(id);
  }
  for (const p of liveProjects) {
    if (!p?.id) continue;
    const roots = p.rootPaths ?? p.roots?.map(r => typeof r === 'string' ? r : r.path) ?? projects.get(p.id)?.rootPaths ?? [];
    projects.set(p.id, { ...projects.get(p.id), id: p.id, name: p.name || 'Project', rootPaths: roots });
  }
  const order = (state['project-order'] ?? []).map(canonical);
  const sorted = [...projects.values()].sort((a, b) => {
    const ai = order.indexOf(a.id), bi = order.indexOf(b.id);
    return (ai < 0 ? 10000 + (a.position ?? 0) : ai) - (bi < 0 ? 10000 + (b.position ?? 0) : bi);
  });
  return { projects: sorted, assignments };
}

export function readHistory(codexHome, archived = false, cursor = null, searchTerm = '') {
  let offset = 0;
  if (cursor) {
    try { offset = Number(Buffer.from(cursor, 'base64url').toString()); } catch { throw Error('Invalid history cursor'); }
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid history cursor');
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'), { readOnly: true });
  try {
    // This intentionally includes persisted child-agent records hidden from root thread/list.
    const search = `%${searchTerm.slice(0, 300).replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const rows = db.prepare(`SELECT id,name,title,preview,cwd,source,updated_at,archived,is_pinned,project_id
      FROM threads WHERE archived=? AND (coalesce(name,'') LIKE ? ESCAPE '\\' OR coalesce(title,'') LIKE ? ESCAPE '\\' OR coalesce(preview,'') LIKE ? ESCAPE '\\')
      ORDER BY updated_at DESC,id LIMIT 51 OFFSET ?`).all(archived ? 1 : 0, search, search, search, offset);
    const data = rows.slice(0, 50).map(r => {
      let source = r.source; try { source = JSON.parse(r.source); } catch { /* Interactive source string. */ }
      return { id: r.id, name: r.name || r.title || '', preview: r.preview || '', cwd: r.cwd,
        source, updatedAt: r.updated_at, archived: Boolean(r.archived), isPinned: Boolean(r.is_pinned),
        projectId: r.project_id, status: { type: 'notLoaded' } };
    });
    return { data, nextCursor: rows.length > 50 ? Buffer.from(String(offset + 50)).toString('base64url') : null };
  } finally { db.close(); }
}

export function createHost({ broker, token, authentication, port = 8787, bindAddress = '127.0.0.1', codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex'),
  webDirectory = process.env.CODEX_WEB_DIRECTORY, backendPid, backendVersion = '0.159.2', runtimeMode = 'desktop', liveProjects = () => [],
  uploadDirectory = process.env.CODEX_UPLOAD_DIRECTORY ?? join(homedir(), '.local/share/custom-codex/uploads'),
  updateDirectory = process.env.CODEX_APP_UPDATE_DIRECTORY ?? defaultUpdateDirectory, resolveRuntime }) {
  if (!authentication && !token) throw Error('Host authentication is required');
  const digest = v => createHash('sha256').update(v).digest(); const expected = digest(`Bearer ${token}`);
  const authorized = req => authentication ? Boolean(authentication.authenticate(req)) :
    !req.headers.origin && timingSafeEqual(expected, digest(req.headers.authorization ?? ''));
  const defaults = { broker, codexHome, backendPid, backendVersion, runtimeMode, liveProjects, uploadDirectory };
  const uploadsInFlight = new Map(); let totalUploads = 0;
  const dictate = dictationHandler();
  const filesInFlight = new Map(); let totalFiles = 0;
  const server = createServer({ requestTimeout: UPLOAD_REQUEST_TIMEOUT_MS }, async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/attachments') {
      const deadline = setTimeout(() => req.destroy(), 300000);
      req.once('close', () => clearTimeout(deadline));
    }
    if (webDirectory && authentication?.browserOrigin && !/^\/(?:v1|healthz)(?:[/?]|$)/.test(req.url)) {
      try { if (await serveWebAsset(req, res, webDirectory)) return; }
      catch { res.writeHead(503, { 'Cache-Control': 'no-store' }); res.end(); return; }
    }
    res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const reply = (status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); };
    async function replyCatalogue(body) {
      if (runtimeMode !== 'desktop-companion') return reply(200, body);
      const json = JSON.stringify(body);
      res.setHeader('Vary', 'Accept-Encoding');
      if (!acceptsGzip(req.headers['accept-encoding']) || Buffer.byteLength(json) < MIN_COMPRESSED_BYTES) {
        res.writeHead(200);
        return res.end(json);
      }
      const compressed = await gzipCatalogue(json, { level: 3 });
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': compressed.length });
        res.end(compressed);
      }
    }
    if (req.url === '/healthz' && req.method === 'GET' && !req.headers.origin) return reply(200, { ok: true });
    const passwordChange = req.url === '/v1/password';
    const browserLogin = req.url === '/v1/browser/login' || req.url === '/v1/browser/signup';
    const browserLogout = req.url === '/v1/browser/logout';
    if (browserLogin || browserLogout) {
      if (!authentication?.browserOrigin) return reply(404, { error: 'Browser sign-in is unavailable on this host' });
      if (!sameBrowserOrigin(req, authentication.browserOrigin) || req.headers.authorization !== undefined) {
        return reply(403, { error: 'Use the configured browser origin' });
      }
      if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' });
    }
    if (browserLogout) {
      authentication.logout(req);
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return reply(200, { ok: true });
    }
    const signup = req.url === '/v1/signup' || req.url === '/v1/browser/signup';
    const adminRoute = req.url?.startsWith('/v1/admin/');
    if ((req.url === '/v1/login' || browserLogin || passwordChange || signup || adminRoute) && authentication) {
      if (!browserLogin && !passwordChange && !adminRoute && req.headers.origin !== undefined) {
        return reply(401, { error: 'Authentication required' });
      }
      if ((passwordChange || adminRoute) && !authorized(req)) return reply(401, { error: 'Authentication required' });
      if (adminRoute && req.method === 'GET' && req.url === '/v1/admin/users') {
        try { return reply(200, authentication.listUsers?.(req) ?? { users: [], signupEnabled: false }); }
        catch (error) { return reply(error.status ?? 503, { error: error.status ? error.message : 'Account service temporarily unavailable' }); }
      }
      if (!(req.method === 'POST' || (adminRoute && ['PATCH', 'DELETE'].includes(req.method)))) return reply(405, { error: 'Method not allowed' });
      if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/json') return reply(415, { error: 'Use application/json' });
      let size = 0, chunks = [];
      req.setTimeout(15000, () => req.destroy());
      req.on('data', chunk => {
        size += chunk.length;
        if (size > (passwordChange ? 16384 : 4096)) { if (!res.writableEnded) reply(413, { error: 'Account request too large' }); chunks = []; }
        else if (!res.writableEnded) chunks.push(chunk);
      });
      req.on('end', async () => {
        if (res.writableEnded) return;
        try {
          let input;
          try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return reply(400, { error: 'Invalid account request' }); }
          let result;
          if (passwordChange) result = await authentication.changePassword(req, input, req.socket.remoteAddress);
          else if (signup) {
            if (!authentication.signup) return reply(404, { error: 'Signup is unavailable on this host' });
            result = await authentication.signup(input, req.socket.remoteAddress, req.headers['x-codex-account-identity']);
          } else if (adminRoute) {
            if (!authentication.listUsers) return reply(404, { error: 'User management is unavailable on this host' });
            const match = /^\/v1\/admin\/users\/([A-Za-z0-9-]+)(\/revoke)?$/.exec(req.url);
            if (req.url === '/v1/admin/users' && req.method === 'POST') result = await authentication.createUser(req, input, req.socket.remoteAddress);
            else if (req.url === '/v1/admin/settings' && req.method === 'PATCH') result = authentication.updateSettings(req, input);
            else if (match?.[2] && req.method === 'POST') result = authentication.revokeSessions(req, match[1]);
            else if (match && !match[2] && req.method === 'PATCH') result = await authentication.updateUser(req, match[1], input);
            else if (match && !match[2] && req.method === 'DELETE') result = await authentication.deleteUser(req, match[1]);
            else return reply(404, { error: 'Not found' });
          } else result = await authentication.login(input, req.socket.remoteAddress, req.headers['x-codex-account-identity']);
          if (browserLogin) {
            // Switching accounts in one browser also disconnects its old live sockets.
            authentication.logout(req);
            res.setHeader('Set-Cookie', sessionCookie(result.token, result.expiresAt));
            return reply(200, { username: result.username, user: result.user, expiresAt: result.expiresAt });
          }
          reply(200, result);
        } catch (error) {
          const status = error.status ?? 503;
          if (status === 429) res.setHeader('Retry-After', '600');
          reply(status, { error: error.status ? error.message : 'Account service temporarily unavailable' });
        }
      });
      req.on('error', () => {});
      return;
    }
    if (!authorized(req)) return reply(401, { error: 'Authentication required' });
    if (req.url === '/v1/logout' && authentication && req.method === 'POST') {
      authentication.logout(req);
      if (!req.headers.authorization) res.setHeader('Set-Cookie', sessionCookie('', 0));
      return reply(200, { ok: true });
    }
    let context;
    const session = authentication?.authenticate(req);
    try { context = resolveRuntime ? await resolveRuntime(session) : defaults; }
    catch (error) { return reply(error.status ?? 503, { error: error.status ? error.message : 'Your private workspace is unavailable. Contact the administrator.' }); }
    if (!authorized(req)) return reply(401, { error: 'Authentication required' });
    const { broker, codexHome, backendPid, backendVersion, runtimeMode, liveProjects = () => [], uploadDirectory } = context;
    if (req.url === '/v1/dictation' && req.method === 'POST') {
      return dictate(req, res, reply, context.transcribe, session?.user?.id ?? 'owner', () => authorized(req));
    }
    const downloadLink = req.method === 'GET' && req.url.startsWith('/v1/chat-file?');
    if (downloadLink || (['/v1/files', '/v1/chat-file', '/v1/chat-file-info'].includes(req.url) && req.method === 'POST')) {
      if (!['standalone','desktop-companion'].includes(runtimeMode)) { req.resume(); return reply(404, { error: 'Project files require the standalone server.' }); }
      const key = session?.userId ?? 'owner', count = filesInFlight.get(key) ?? 0;
      if (count >= 2 || totalFiles >= 8) { req.resume(); return reply(429, { error: 'Wait for current file operations to finish.' }); }
      filesInFlight.set(key, count + 1); totalFiles++;
      try {
        const input = downloadLink ? Object.fromEntries(new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1))) : await receiveFileRequest(req);
        if (!authorized(req)) return reply(401, { error: 'Authentication required' });
        const info = req.url === '/v1/chat-file-info';
        if (info || downloadLink || req.url === '/v1/chat-file') {
          const file = await chatFile(context, input, downloadLink, info);
          if (!authorized(req)) return reply(401, { error: 'Authentication required' });
          if (info) return reply(200, file);
          // Older clients and inline previews buffer POST responses in memory.
          if (!downloadLink && file.size > 100 * 1024 * 1024)
            return reply(413, {error:'Use the updated app to download this large file.'});
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.size,
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name), 'X-Content-Type-Options': 'nosniff' });
          await pipeline(file.chunks, res); return;
        }
        const catalogue = context.readProjects ? await context.readProjects() : readProjects(codexHome, liveProjects());
        if (!authorized(req)) return reply(401, { error: 'Authentication required' });
        return reply(200, await workspaceFiles(context, catalogue, input));
      } catch (error) { if (!res.destroyed) return reply(error.status ?? 503, { error: error.status ? error.message : 'Your project files are temporarily unavailable.' }); }
      finally { totalFiles--; const remaining = filesInFlight.get(key) - 1; if (remaining) filesInFlight.set(key, remaining); else filesInFlight.delete(key); }
      return;
    }
    if (req.url === '/v1/attachments' && req.method === 'POST') {
      const key = session?.userId ?? 'owner', own = uploadsInFlight.get(key) ?? 0;
      if (own >= 2 || totalUploads >= 8) { req.resume(); return reply(429, { error: 'Too many uploads. Wait for current uploads to finish.' }); }
      totalUploads++; uploadsInFlight.set(key, own + 1);
      let released = false;
      const release = () => { if (released) return; released = true; totalUploads--; const count = uploadsInFlight.get(key) - 1; if (count) uploadsInFlight.set(key, count); else uploadsInFlight.delete(key); };
      res.once('finish', release); res.once('close', release); req.once('error', release);
      return receiveUpload(req, res, uploadDirectory, reply);
    }
    if (req.method !== 'GET') return reply(405, { error: 'Method not allowed' });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/v1/attachments/image') return serveUploadImage(url, res, uploadDirectory, reply);
    if (url.pathname === '/v1/app-update' || url.pathname.startsWith('/v1/app-update/')) return serveAppUpdate(url, res, updateDirectory, reply);
    if (url.pathname === '/v1/provider-models' && context.readProviderModels) {
      const data = await context.readProviderModels();
      if (!authorized(req)) return reply(401, { error: 'Authentication required' });
      return reply(200, {data});
    }
    if (url.pathname === '/v1/response-completions') {
      if (!broker.inbox) return reply(404, { error: 'Response monitoring is unavailable' });
      const cursor = url.searchParams.get('after');
      if (cursor !== null && !/^\d{1,16}$/.test(cursor)) return reply(400, { error: 'Invalid completion cursor' });
      try { return reply(200, { ...broker.inbox.completions(cursor === null ? null : Number(cursor)), accountId: session?.user?.id ?? null }); }
      catch { return reply(503, { error: 'Response monitoring is temporarily unavailable' }); }
    }
    if (url.pathname === '/v1/history') {
      const archived = url.searchParams.get('archived') === 'true';
      const cursor = url.searchParams.get('cursor');
      const query = url.searchParams.get('searchTerm') ?? '';
      try {
        const history = context.readHistory
          ? await context.readHistory(archived, cursor, query)
          : readHistory(codexHome, archived, cursor, query);
        return await replyCatalogue(history);
      }
      catch { return reply(503, { error: 'Local history catalogue unavailable for this backend version' }); }
    }
    if (req.url === '/v1/host') {
      const realtimeVoices = broker.ready && broker.voice ? await broker.voice.listVoices() : [];
      if (!authorized(req)) return reply(401, { error: 'Authentication required' });
      return reply(200, { name: hostname(), backendPid, backendVersion,
        user: session?.user, bridgeVersion: '2', runtimeMode, codexHome, configFile: join(codexHome, 'config.toml'), ready: broker.ready, epoch: broker.epoch,
        capabilities: { ...context.capabilities, providerModels: Boolean(context.readProviderModels), realtimeVoice: Boolean(broker.voice), realtimeVoices, clientMessageReceipts: runtimeMode === 'desktop-companion', inPlaceMessageEdits: runtimeMode === 'standalone', chatFiles: ['standalone','desktop-companion'].includes(runtimeMode), projectFiles: ['standalone','desktop-companion'].includes(runtimeMode), userManagement: runtimeMode !== 'desktop-companion' && session?.user?.role === 'admin', userDeletion: runtimeMode !== 'desktop-companion' && session?.user?.role === 'admin' && typeof authentication?.deleteUser === 'function', registration: Boolean(authentication?.signupEnabled), workspaceRoot: context.workspaceRoot ?? null, passwordChange: Boolean(authentication?.canChangePassword), attachments: true, appUpdates: true, maxUploadBytes: MAX_BUFFERED_UPLOAD, maxStreamingUploadBytes: MAX_UPLOAD, mobileModes: runtimeMode === 'desktop-companion' ? ['codex'] : ['codex', 'chat'], accessModes: runtimeMode === 'desktop-companion' ? ['host'] : context.workspaceRoot ? ['host', 'ask', 'auto-review', 'read-only'] : ['host', 'ask', 'auto-review', 'read-only', 'full'] },
        initialization: { resultReceived: Boolean(broker.initResult), notificationReceived: broker.desktopNotificationSeen, errorCode: broker.initializationError } });
    }
    if (req.url === '/v1/projects') {
      try { return await replyCatalogue(context.readProjects ? await context.readProjects() : readProjects(codexHome, liveProjects())); }
      catch { return reply(503, { error: 'Your project catalogue is temporarily unavailable' }); }
    }
    if (req.url === '/v1/snapshot') return reply(200, broker.snapshot());
    reply(404, { error: 'Not found' });
  });
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024 * 1024,
    perMessageDeflate: runtimeMode === 'desktop-companion' ? {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      threshold: MIN_COMPRESSED_BYTES,
      concurrencyLimit: 4,
      zlibDeflateOptions: { level: 3 },
    } : false,
  });
  let serial = 0;
  server.on('upgrade', async (req, socket, head) => {
    if (req.url !== '/v1/rpc' || !authorized(req)) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
    try {
      const context = resolveRuntime ? await resolveRuntime(authentication.authenticate(req)) : defaults;
      if (!authorized(req)) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
      ws.handleUpgrade(req, socket, head, peer => ws.emit('connection', peer, req, context));
    } catch { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); }
  });
  ws.on('connection', (peer, req, context) => {
    const broker = context.broker;
    const id = `phone:${++serial}`;
    const send = message => {
      if (!authorized(req)) { peer.close(1008, 'Please sign in again'); return; }
      if (peer.bufferedAmount > 4 * 1024 * 1024) { peer.close(1013, 'Slow client: reconnect and refresh'); return; }
      if (context.runtimeMode === 'desktop-companion' && message?.error?.code === -32098) { peer.close(1011, 'Delivery uncertain: refresh before retrying'); return; }
      if (peer.readyState === peer.OPEN) peer.send(JSON.stringify(message));
    };
    broker.addClient(id, send); send({ type: 'hello', ...broker.snapshot() });
    const untrack = authentication?.track(req, () => peer.close(1008, 'Please sign in again'));
    peer.on('message', data => {
      if (!authorized(req)) { peer.close(1008, 'Please sign in again'); return; }
      try { broker.accept(id, JSON.parse(data.toString())); }
      catch { send({ error: { code: -32700, message: 'Invalid message' } }); }
    });
    peer.on('close', () => { untrack?.(); broker.removeClient(id); }); peer.on('error', () => {});
  });
  const heartbeat = setInterval(() => { authentication?.expire(); for (const p of ws.clients) p.ping(); }, 25000); heartbeat.unref();
  server.on('close', () => clearInterval(heartbeat));
  return { server, ws, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject); server.listen(port, bindAddress, () => { server.removeListener('error', reject); resolve(server.address().port); });
  }), close: () => { for (const p of ws.clients) p.close(1012, 'Backend stopped'); authentication?.close(); ws.close(); server.close(); } };
}
