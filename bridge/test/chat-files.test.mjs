import { createHash } from 'node:crypto';
import { outputCitations } from '../output-citations.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, truncateSync, createReadStream, appendFileSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { createHost } from '../host.mjs';
import { Broker } from '../broker.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeFileOperation } from '../workspace-files.mjs';
import { chatFile, chatFileReferences, localChatPath } from '../chat-files.mjs';

test('chat file links support images, spaces, balanced parentheses, sandbox URLs and line suffixes', () => {
  assert.deepEqual(chatFileReferences('![Image]( sandbox:/tmp/a.png ) [PDF]( </tmp/My report.pdf>) [Code](src/a(b).kt:12)'),
    ['sandbox:/tmp/a.png', '/tmp/My report.pdf', 'src/a(b).kt:12']);
  assert.equal(localChatPath('sandbox:/tmp/My%20image.png', '/workspace'), '/tmp/My image.png');
  assert.equal(localChatPath('/workspace/main.py:12', '/workspace'), '/workspace/main.py');
  assert.equal(localChatPath('main.kt:12', '/workspace'), '/workspace/main.kt');
  assert.equal(localChatPath('output/report.pdf', '/workspace'), '/workspace/output/report.pdf');
  assert.throws(() => localChatPath('https://example.com/a', '/workspace'));
});
test('only files referenced by the requested assistant reply can be downloaded', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chat-artifact-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from([137,80,78,71,0,1,2,3]); writeFileSync(join(root, 'image.png'), bytes);
  writeFileSync(join(root, 'report.pdf'), '%PDF-fixture'); symlinkSync('/etc/passwd', join(root, 'link'));
  const thread = { cwd: root, turns: [{ id: 'turn', items: [{ id: 'reply', type: 'agentMessage', text: '![Generated](image.png) [Report](report.pdf) [Link](link)' }] }] };
  const context = { call: async (_method, params) => { if (params.threadId !== 'mine') throw Error('Unknown thread'); return { thread }; } };
  const input = { threadId: 'mine', turnId: 'turn', itemId: 'reply', source: 'image.png' };
  assert.deepEqual(await buffer((await chatFile(context, input)).chunks), bytes);
  assert.equal((await buffer((await chatFile(context, { ...input, source: 'report.pdf' })).chunks)).toString(), '%PDF-fixture');
  await assert.rejects(chatFile(context, { ...input, source: '/etc/passwd' }), { status: 403 });
  await assert.rejects(chatFile(context, { ...input, threadId: 'other-user' }), { status: 404 });
  await assert.rejects(chatFile(context, { ...input, itemId: 'other' }), { status: 403 });
  await assert.rejects(chatFile(context, { ...input, source: 'link' }), { status: 403 });
});
test('native generated images and paginated replies are supported; oversized outputs are rejected', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chat-image-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'generated.png'); writeFileSync(path, ''); truncateSync(path, 10 * 1024 ** 3 + 1);
  const context = { call: async method => method === 'thread/read' ? { thread: { cwd: root, historyMode: 'paginated' } } :
    { data: [{ turnId: 'turn', item: { id: 'image', type: 'imageGeneration', savedPath: path } }] } };
  const input = { threadId: 'thread', turnId: 'turn', itemId: 'image', source: path };
  await assert.rejects(chatFile(context, input), { status: 413 });
  writeFileSync(path, 'image bytes'); assert.equal((await chatFile(context, input)).name, 'generated.png');
});

test('output citations download literal filenames in the original assistant item', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chat-cited-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const name = 'گزارش #1 100%.custom', data = Buffer.from([0, 10, 255]);
  writeFileSync(join(root, name), data);
  const cite = ':codex-file-citation{purpose="output" path="' + name + '"}';
  const example = ':codex-file-citation{path="example.pdf" purpose="output"}';
  const text = ['Report: ' + cite, '`' + example + '`', '~~~', example, '~~~',
    ':codex-file-citation{path="source.pdf" purpose="source"}'].join('\n');
  assert.deepEqual(outputCitations(text).map(ref => ref.path), [name]);
  const item = {id:'item', type:'agentMessage', text};
  const context = {call:async () => ({thread:{cwd:root, turns:[{id:'turn',items:[item]}]}})};
  const ids = {threadId:'thread', turnId:'turn', itemId:'item'};
  const file = createHash('sha256').update(name).digest('hex');
  for (const result of [await chatFile(context, {...ids, source:name}), await chatFile(context, {...ids, file}, true)]) {
    assert.equal(result.name, name);
    assert.deepEqual(await buffer(result.chunks), data);
  }
  await assert.rejects(chatFile(context, {...ids, source:'example.pdf'}), {status:403});
  await assert.rejects(chatFile(context, {...ids, file:'0'.repeat(64)}, true), {status:403});
  item.type = 'userMessage';
  await assert.rejects(chatFile(context, {...ids, file}, true), {status:403});
});

test('private downloads stream beyond 100 MiB and accept offsets through 10 GiB', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chat-large-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const path = join(root, 'large.bin'), size = 101 * 1024 * 1024;
  writeFileSync(path, 'start');
  truncateSync(path, size - 3);
  appendFileSync(path, 'end');
  async function digest(stream) {
    const hash = createHash('sha256');
    for await (const part of stream) hash.update(part);
    return hash.digest('hex');
  }
  const broker = new Broker({upstream:() => {}, desktop:() => {}});
  const thread = {cwd:root, turns:[{id:'turn', items:[{id:'item', type:'agentMessage', text:'[File](large.bin)'}]}]};
  const run = promisify(execFile);
  const context = {broker, runtimeMode:'standalone', workspaceRoot:root, call:async (method, args) => {
    if (method === 'thread/read') return {thread};
    assert.equal(method, 'command/exec');
    assert.equal(args.cwd, root);
    const {stdout} = await run(args.command[0], args.command.slice(1), {cwd:root, maxBuffer:args.outputBytesCap});
    assert.ok(stdout.length < 4 * 1024 * 1024);
    return {exitCode:0, stdout};
  }};
  const host = createHost({broker, token:'fixture', port:0, resolveRuntime:async () => context});
  await host.listen(); t.after(() => host.close());
  const file = createHash('sha256').update('large.bin').digest('hex');
  const url = 'http://127.0.0.1:' + host.server.address().port + '/v1/chat-file?threadId=t&turnId=turn&itemId=item&file=' + file;
  const headers = {Authorization:'Bearer fixture'};
  const response = await fetch(url, {headers});
  assert.equal(response.status, 200);
  assert.equal(Number(response.headers.get('content-length')), size);
  assert.equal(await digest(response.body), await digest(createReadStream(path)));
  const limit = 10 * 1024 ** 3;
  truncateSync(path, limit - 3);
  appendFileSync(path, 'end');
  const infoUrl = url.split('?')[0] + '-info';
  const info = await fetch(infoUrl, {method:'POST', headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({threadId:'t',turnId:'turn',itemId:'item',source:'large.bin'})});
  assert.deepEqual(await info.json(), {size:limit, url:new URL(url).pathname + new URL(url).search});
  const head = await fetch(url, {headers});
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('content-length')), limit);
  await head.body.cancel();
  const last = await executeFileOperation(context, {action:'download', root, path:'large.bin', offset:limit-3});
  assert.equal(Buffer.from(last.data, 'base64').toString(), 'end');
  appendFileSync(path, '!');
  const tooLarge = await fetch(url, {headers});
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json()).error, /10 GB/);
});
