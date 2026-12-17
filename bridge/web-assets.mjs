import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

export async function serveWebAsset(req, res, directory) {
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  const raw = req.url.split('?')[0];
  if (!raw.startsWith('/') || raw.startsWith('/v1/') || raw === '/v1' || raw === '/healthz') return false;
  let path;
  try { path = decodeURIComponent(raw); } catch { return false; }
  if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part.startsWith('.'))) return false;
  try {
    const root = await realpath(directory);
    const file = await realpath(resolve(root, '.' + (path === '/' ? '/index.html' : path)));
    if (!file.startsWith(root + sep)) return false;
    const info = await stat(file);
    if (!info.isFile()) return false;
    const apk = /^\/downloads\/([0-9a-f]{64})\.apk$/.exec(path);
    const etag = apk ? '"' + apk[1] + '"' : `W/"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
    const headers = {
      'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY'
    };
    if (apk) {
      headers['Accept-Ranges'] = 'bytes';
      const match = req.headers['if-match'];
      if (match && match !== '*' && !match.split(',').some(tag => tag.trim() === etag)) {
        res.writeHead(412, headers); res.end(); return true;
      }
    }
    const previous = req.headers['if-none-match']?.split(',').map(tag => tag.trim()) ?? [];
    if (previous.includes(etag) || previous.includes(etag.startsWith('W/') ? etag.slice(2) : 'W/' + etag) || previous.includes('*')) {
      res.writeHead(304, headers); res.end(); return true;
    }
    let range;
    const requested = req.headers.range;
    if (apk && req.method === 'GET' && requested && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
      const bytes = /^bytes=(\d*)-(\d*)$/.exec(requested);
      if (bytes && (bytes[1] || bytes[2])) {
        const start = bytes[1] ? Number(bytes[1]) : Math.max(0, info.size - Number(bytes[2]));
        const end = bytes[1] && bytes[2] ? Math.min(Number(bytes[2]), info.size - 1) : info.size - 1;
        if (start > end || start >= info.size) {
          res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + info.size }); res.end(); return true;
        }
        range = { start, end };
        headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      }
    }
    res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': range ? range.end - range.start + 1 : info.size });
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(file, range), res).catch(() => res.destroy());
    return true;
  } catch { return false; }
}
