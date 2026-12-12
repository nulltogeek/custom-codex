import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('foreground recovery reconnects only a visible signed-in disconnected session, never resends', async () => {
  const events = {}, visibilityEvents = {}, calls = [];
  let now = 0;
  const document = { visibilityState: 'visible', addEventListener: (name, fn) => { visibilityEvents[name] = fn; } };
  const window = {
    addEventListener: (name, fn) => { events[name] = fn; },
    dispatchEvent() {},
    workspaceCommand: async (op, params) => { calls.push([op, JSON.parse(params)]); return '{"value":null}'; },
  };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document, Date: { now: () => now }, CustomEvent: class {},
  });
  const state = value => window.receiveWorkspaceState(JSON.stringify(value));
  state({ signedIn: false, connected: false });
  await events.online();
  state({ signedIn: true, connected: true });
  await events.pageshow();
  state({ signedIn: true, connected: false });
  document.visibilityState = 'hidden';
  await events.online();
  assert.deepEqual(calls, []);
  document.visibilityState = 'visible';
  await visibilityEvents.visibilitychange();
  await events.pageshow();
  await events.online();
  assert.deepEqual(calls, [['reconnect', {}]]);
  now += 1001;
  await window.resumeWorkspace();
  assert.deepEqual(calls, [['reconnect', {}], ['reconnect', {}]]);
  now += 1001;
  state({ signedIn: false, connected: false });
  await window.resumeWorkspace();
  assert.equal(calls.length, 2);
});

test('Android completion is queued for native handshake once, without a duplicate sound command', () => {
  const events = {}, sent = [], sounds = [];
  const window = { addEventListener(name, fn) { events[name] = fn; },
    dispatchEvent(event) { if (event.type === 'workspace-sound') sounds.push(event.detail); } };
  const document = { addEventListener() {} };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document, location: { pathname: '/mobile/session.html' },
    CustomEvent: class { constructor(type, data) { this.type = type; this.detail = data.detail; } },
  });
  const scope = { signedIn: true, serverOrigin: 'https://work.example', accountId: 'owner' };
  window.receiveWorkspaceState(JSON.stringify(scope));
  const completion = { origin: scope.serverOrigin, account: 'owner', threadId: 'thread', turnId: 'turn', sound: 'spark', soundEnabled: true, nativeAndroid: true };
  window.notifyWorkspaceCompletion(JSON.stringify(completion));
  assert.deepEqual(sounds, []);
  window.workspaceHandshake = 'one-time';
  events.message({ data: 'one-time', ports: [{ postMessage: value => sent.push(JSON.parse(value)) }] });
  assert.equal(sent.filter(item => item.completion).length, 1);
  assert.equal(sent.filter(item => item.sound).length, 0);
  assert.equal(sent[0].state != null, true);
  assert.deepEqual(sent[1].completion, completion);
  assert.deepEqual(sounds, []);
});

test('browser retains selected completion sound while stale-account or signed-out notifications are dropped', () => {
  const events = {}, sounds = [];
  const window = { addEventListener(name, fn) { events[name] = fn; },
    dispatchEvent(event) { if (event.type === 'workspace-sound') sounds.push(event.detail); } };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document: { addEventListener() {} }, CustomEvent: class { constructor(type, data) { this.type = type; this.detail = data.detail; } },
  });
  window.receiveWorkspaceState(JSON.stringify({ signedIn: true, serverOrigin: 'https://work.example', accountId: 'owner' }));
  const complete = changes => window.notifyWorkspaceCompletion(JSON.stringify({origin:'https://work.example',account:'owner',sound:'bell',soundEnabled:true,...changes}));
  complete({ account: 'other' }); complete({ origin: 'https://other.example' }); complete({ soundEnabled: false });
  assert.deepEqual(sounds, []);
  complete({}); assert.deepEqual(sounds, ['bell']);
  window.receiveWorkspaceState(JSON.stringify({ signedIn: false }));
  complete({}); assert.deepEqual(sounds, ['bell']);
});

test('a pending native completion cannot cross a logout or account switch', () => {
  const events = {}, sent = [];
  const window = { addEventListener(name, fn) { events[name] = fn; }, dispatchEvent() {} };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document: { addEventListener() {} }, location: { pathname: '/mobile/session.html' }, CustomEvent: class {},
  });
  window.receiveWorkspaceState(JSON.stringify({signedIn:true,serverOrigin:'https://work.example',accountId:'first'}));
  window.notifyWorkspaceCompletion(JSON.stringify({nativeAndroid:true,origin:'https://work.example',account:'first',sound:'bell',soundEnabled:true}));
  window.receiveWorkspaceState(JSON.stringify({signedIn:true,serverOrigin:'https://work.example',accountId:'second'}));
  window.workspaceHandshake = 'fresh';
  events.message({data:'fresh',ports:[{postMessage:value=>sent.push(JSON.parse(value))}]});
  assert.equal(sent.filter(item=>item.completion).length,0);
});

test('Android saves files through the origin-bound port and resolves or rejects the transfer', async () => {
  const events = {}, sent = [], navigations = [];
  const window = { addEventListener(name, fn) { events[name] = fn; }, dispatchEvent() {} };
  const location = { pathname: '/mobile/session.html', assign: url => navigations.push(url) };
  const context = vm.createContext({
    window, location, document: { addEventListener() {} },
    navigator: { userAgent: 'CustomCodexWeb/0.13.40 CustomCodexFiles/1' },
    crypto: globalThis.crypto, btoa,
  });
  for (const file of ['../engine/runtime.js', '../../flutter_client/web/file_actions.js']) {
    vm.runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), context);
  }
  const port = { postMessage: value => sent.push(JSON.parse(value)) };
  events.message({ data: 'untrusted', ports: [port] });
  assert.equal(window.codexNativeFileAction, undefined);
  window.workspaceHandshake = 'one-time';
  events.message({ data: 'one-time', ports: [port] });

  const filename = 'گزارش.pdf';
  const bytes = Uint8Array.from({ length: 49155 }, (_, i) => i % 256);
  const saving = window.customCodexFile(filename, 'application/pdf', bytes, false);
  const id = sent.pop().fileAction;
  assert.match(id, /^[0-9a-f]{36}$/);
  assert.deepEqual(navigations, []);
  const metadata = window.codexFileTransfer.metadata(id);
  assert.equal(metadata.name, filename);
  assert.equal(metadata.mime, 'application/pdf');
  assert.equal(metadata.size, bytes.length);
  assert.equal(metadata.preview, false);
  assert.equal(window.codexFileTransfer.metadata('wrong-id'), null);
  const chunks = [0, 49152].map(offset => Buffer.from(window.codexFileTransfer.chunk(id, offset), 'base64'));
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes));
  await assert.rejects(window.customCodexFile(filename, 'application/pdf', bytes, false), /Finish the current file action/);
  window.codexFileTransfer.finish(id, null);
  await saving;
  assert.equal(window.codexFileTransfer.metadata(id), null);

  const failed = window.customCodexFile(filename, 'application/pdf', bytes, false);
  window.codexFileTransfer.finish(sent.pop().fileAction, 'Could not save this file.');
  await assert.rejects(failed, /Could not save this file/);
});

test('Android streams a large selected file through the native port without reading it in JavaScript', async () => {
  const events = {}, sent = [];
  const window = {
    addEventListener(name, fn) { events[name] = fn; },
    dispatchEvent() {},
    async uploadWorkspaceStream(transfer, name, mime, preview, thumbnail) {
      assert.equal(preview, null);
      assert.equal(thumbnail, null);
      assert.equal(JSON.parse(await transfer(mime)).status, 201);
    },
  };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document: { addEventListener() {} }, location: { pathname: '/mobile/session.html' }, CustomEvent: class {},
  });
  const limit = 1024 ** 3;
  window.receiveWorkspaceState(JSON.stringify({
    signedIn:true, accountId:"owner", projectId:null, selected:{id:"chat"},
    capabilities:{maxStreamingUploadBytes:limit},
  }));
  window.workspaceHandshake = 'fresh';
  const port = {postMessage:value => sent.push(JSON.parse(value))};
  events.message({data:'fresh',ports:[port]});
  const params = {_account:"owner", _thread:"chat", projectId:null, files:[
    {url:"/mobile/picked/document",name:"archive.zip",size:limit,mime:"application/zip"},
  ]};
  const picking = window.codexDispatch('pickedFiles', params);
  const upload = sent.at(-1).uploadFile;
  assert.deepEqual(upload,{id:1,path:"/mobile/picked/document",name:"archive.zip",size:limit,mime:"application/zip",limit});
  const progress = () => JSON.parse(sent.at(-1).state).uploadProgress;
  await port.onmessage({data:JSON.stringify({uploadBytes:{id:1,sent:limit/4,total:limit}})});
  assert.equal(progress().percent,25);
  await port.onmessage({data:JSON.stringify({uploadBytes:{id:1,sent:limit,total:limit,saving:true}})});
  assert.equal(progress().percent,100);
  assert.equal(progress().saving,true);
  await port.onmessage({data:JSON.stringify({uploadResult:{id:1,status:201,body:"{}"}})});
  await picking;
  assert.equal(progress(),null);
  await assert.rejects(window.codexDispatch('pickedFiles', {
    ...params, files:[{...params.files[0],size:limit+1}],
  }), /upload limit/);
});

test('browser progress uses the bytes sent and disappears if the upload fails', async () => {
  let request, snapshot;
  class UploadRequest {
    upload = {};
    open(method, path) { assert.deepEqual([method, path], ['POST', '/v1/attachments']); }
    setRequestHeader() {}
    send(body) { this.body = body; request = this; }
  }
  const window = {
    addEventListener() {},
    dispatchEvent(event) { if (event.detail) snapshot = event.detail; },
    async uploadWorkspaceStream(transfer, name, mime) { await transfer(mime); },
  };
  vm.runInNewContext(readFileSync(new URL('../engine/runtime.js', import.meta.url), 'utf8'), {
    window, document: { addEventListener() {} }, XMLHttpRequest: UploadRequest,
    CustomEvent: class { constructor(type, data) { this.detail = data.detail; } },
  });
  const size = 10 * 1024 ** 2;
  window.receiveWorkspaceState(JSON.stringify({
    signedIn:true, accountId:"owner", projectId:null, selected:{id:"chat"},
    capabilities:{maxStreamingUploadBytes:1024 ** 3},
  }));
  const file = {name:"archive.zip",type:"application/zip",size};
  const picking = window.codexDispatch('pickedFiles',
    {_account:"owner",_thread:"chat",projectId:null,files:[file]});
  assert.equal(request.body,file);
  request.upload.onprogress({loaded:size/2,total:size,lengthComputable:true});
  assert.equal(snapshot.uploadProgress.percent,50);
  request.onerror();
  await assert.rejects(picking,/Could not upload/);
  assert.equal(snapshot.uploadProgress,null);
});
