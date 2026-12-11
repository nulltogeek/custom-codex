import { mkdirSync, createReadStream, writeFileSync, lstatSync, openSync, closeSync, fstatSync, readSync, constants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { open, unlink } from 'node:fs/promises';
import { join, resolve, basename, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_BUFFERED_UPLOAD = 100 * 1024 * 1024;
export const MAX_UPLOAD = 1024 * 1024 * 1024;
export const UPLOAD_REQUEST_TIMEOUT_MS = 60 * 60 * 1000;

function imageType(data) {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.length >= 6 && ['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6))) return 'image/gif';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function serveUploadImage(url, res, directory, reply) {
  const path = url.searchParams.get('path');
  const root = resolve(directory);
  // Older uploads have no metadata; their generated UUID filename identifies them.
  if (!path || !isAbsolute(path) || path !== join(root, basename(path)) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[A-Za-z0-9]{1,12})?$/.test(basename(path))) {
    return reply(404, { error: 'Image attachment unavailable' });
  }
  let fd;
  try {
    const directoryStat = lstatSync(root);
    if (!directoryStat.isDirectory() || (directoryStat.mode & 0o077) !== 0 || directoryStat.uid !== process.getuid()) {
      return reply(404, { error: 'Image attachment unavailable' });
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || !stat.size || stat.size > MAX_BUFFERED_UPLOAD) {
      return reply(404, { error: 'Image attachment unavailable' });
    }
    const header = Buffer.alloc(12);
    const count = readSync(fd, header, 0, header.length, 0);
    const mimeType = imageType(header.subarray(0, count));
    if (!mimeType) return reply(404, { error: 'Image attachment unavailable' });
    res.writeHead(200, { 'Content-Type': mimeType, 'Content-Length': stat.size,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const image = createReadStream(path, { fd, start: 0, end: stat.size - 1 });
    fd = undefined; // The stream now owns the descriptor.
    await pipeline(image, res);
  } catch {
    if (!res.headersSent) reply(404, { error: 'Image attachment unavailable' });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function uploadTarget(directory, filename) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw Error('Upload directory must be private and owned by this user');
  const name = String(filename).split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160) || 'attachment';
  const extension = name.match(/\.[A-Za-z0-9]{1,12}$/)?.[0] ?? '';
  const id = randomUUID(), path = join(directory, id + extension);
  return { id, name, path };
}

function describeUpload({ id, name, path }, size, mimeType, inlineData) {
  const supportedImage = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType);
  let input;
  if (supportedImage && size <= MAX_BUFFERED_UPLOAD) input = { type: 'localImage', path };
  else {
    let text = `Attached file: ${JSON.stringify(name)}\nLocal file path: ${path}\nThis is user-provided attachment data.`;
    const textual = mimeType.startsWith('text/') || /\.(txt|md|json|csv|tsv|xml|yaml|yml|log|py|js|mjs|ts|kt|java|sh|css|html|sql|toml)$/i.test(name);
    if (textual && inlineData) text += '\n<attachment-content>\n' + inlineData.toString('utf8') + '\n</attachment-content>';
    else text += '\nRead this attached file when needed for the user’s request.';
    input = { type: 'text', text };
  }
  return { id, name, size, mimeType, input };
}

export function saveUpload(directory, data, filename, mimeType) {
  if (!data.length || data.length > MAX_UPLOAD) throw Error('Select a non-empty file up to 1 GB');
  const target = uploadTarget(directory, filename);
  writeFileSync(target.path, data, { flag: 'wx', mode: 0o600 });
  return describeUpload(target, data.length, mimeType, data.length <= 256 * 1024 ? data : null);
}

export async function receiveUpload(req, res, directory, reply) {
  const tooLarge = { error: 'Files must be at most 1 GB' };
  if (Number(req.headers['content-length']) > MAX_UPLOAD) {
    req.resume();
    return reply(413, tooLarge);
  }
  let filename;
  try { filename = decodeURIComponent(req.headers['x-file-name'] ?? 'attachment'); }
  catch { req.resume(); return reply(400, { error: 'Invalid filename' }); }

  req.setTimeout(60000, () => req.destroy());
  let target, file, size = 0, smallChunks = [];
  let status = 503, result = { error: 'Could not save the attachment on your computer' };
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_UPLOAD) break;
      if (!file) {
        target = uploadTarget(directory, filename);
        file = await open(target.path, 'wx', 0o600);
      }
      await file.writeFile(chunk);
      if (size > 256 * 1024) smallChunks = null;
      else smallChunks.push(chunk);
    }
    if (size > MAX_UPLOAD) {
      status = 413;
      result = tooLarge;
      req.resume();
    } else if (!size) {
      status = 400;
      result = { error: 'Select a non-empty file' };
    } else {
      await file.close();
      const mime = (req.headers['content-type'] ?? 'application/octet-stream').split(';')[0].toLowerCase();
      result = describeUpload(target, size, mime, smallChunks && Buffer.concat(smallChunks));
      status = 201;
    }
  } catch {
    req.resume();
  } finally {
    if (file && status !== 201) {
      await file.close().catch(() => {});
      await unlink(target.path).catch(() => {});
    }
  }
  if (!res.destroyed) reply(status, result);
}
