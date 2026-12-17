import test from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '../host.mjs';
import { transcriptionProvider } from '../dictation.mjs';

test('dictation forwards authenticated audio to the selected provider and returns only text', async t => {
  let count = 0, deny = false;
  const transcribe = transcriptionProvider({baseUrl:'https://gateway.test/backend-api/codex', apiKey:'server-key'}, async (url, options) => {
    count++;
    assert.equal(url, 'https://gateway.test/v1/audio/transcriptions');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer server-key');
    assert.equal(options.body.get('model'), 'gpt-4o-transcribe');
    assert.equal(options.body.get('language'), 'fa');
    assert.equal(options.body.get('file').name, 'dictation.webm');
    assert.equal(await options.body.get('file').text(), 'fixture');
    return deny ? new Response('upstream details', {status:403}) : Response.json({text:' سلام ', private:'provider detail'});
  });
  const host = createHost({token:'test', port:0, resolveRuntime:async () => ({transcribe})});
  const origin = 'http://127.0.0.1:' + await host.listen();
  t.after(() => host.close());
  const send = (headers, body) => fetch(origin+'/v1/dictation', {method:'POST', headers, body});
  const headers = {Authorization:'Bearer test', 'Content-Type':'audio/webm', 'X-Dictation-Language':'fa'};
  assert.equal((await send({}, 'fixture')).status, 401);
  assert.equal((await send({...headers, Origin:'https://other.test'}, 'fixture')).status, 401);
  assert.equal((await send({...headers,'Content-Type':'text/plain'}, 'fixture')).status, 400);
  assert.equal((await send(headers, '')).status, 400);
  assert.deepEqual(await (await send(headers, 'fixture')).json(), {text:'سلام'});
  deny = true;
  const denied = await send(headers, 'fixture');
  assert.equal(denied.status, 503);
  assert.match((await denied.json()).error, /enable gpt-4o-transcribe/);
  assert.equal(count, 2);
});
