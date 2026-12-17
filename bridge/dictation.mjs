const model = 'gpt-4o-transcribe';
const limit = 24 * 1024 * 1024;
const extensions = new Map([['audio/webm', 'webm'], ['audio/mp4', 'mp4'], ['audio/wav', 'wav']]);
const failure = (status, message) => Object.assign(Error(message), {status});

export function transcriptionProvider(settings, request = fetch) {
  const base = new URL(settings.baseUrl);
  // Subscription gateways expose the OpenAI audio API alongside their Codex API.
  if (base.pathname.replace(/\/$/, '') === '/backend-api/codex') base.pathname = '/v1';
  const url = base.href.replace(/\/$/, '') + '/audio/transcriptions';
  return async (blob, language, signal) => {
    const form = new FormData();
    form.set('model', model);
    form.set('file', blob, 'dictation.' + extensions.get(blob.type));
    if (language) form.set('language', language);
    const response = await request(url, {method:'POST', body:form, signal, redirect:'error',
      headers:{Authorization:'Bearer ' + settings.apiKey}});
    if (!response.ok) {
      await response.body?.cancel();
      if ([401,403].includes(response.status)) throw failure(503, 'Ask the server administrator to enable gpt-4o-transcribe for the configured provider key.');
      if (response.status === 429) throw failure(429, 'Transcription is busy or its quota is exhausted. Try again later.');
      throw failure(502, 'The transcription provider could not process the recording.');
    }
    const {text} = await response.json();
    if (typeof text !== 'string' || !text.trim()) throw failure(422, 'No speech was detected. Try recording again.');
    return text.trim();
  };
}

export function dictationHandler() {
  const active = new Set();
  return async (req, res, reply, transcribe, account, authorized) => {
    const refuse = (status, message) => { req.resume(); return reply(status, {error:message}); };
    if (!transcribe) return refuse(503, 'OpenAI transcription is not configured on this server.');
    if (active.has(account) || active.size >= 4) return refuse(429, 'Wait for the current transcription to finish.');
    const type = req.headers['content-type']?.split(';')[0];
    const language = req.headers['x-dictation-language'] ?? '';
    if (!extensions.has(type) || !/^(?:[a-z]{2})?$/.test(language)) return refuse(400, 'Unsupported audio format or language.');
    if (Number(req.headers['content-length']) > limit) return refuse(413, 'Recording is too large.');
    active.add(account);
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        size += chunk.length;
        if (size > limit) return refuse(413, 'Recording is too large.');
        chunks.push(chunk);
      }
      if (!size) return reply(400, {error:'Recording is empty.'});
      if (!authorized()) return reply(401, {error:'Please sign in again.'});
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(90000)]);
      const text = await transcribe(new Blob(chunks, {type}), language, signal);
      if (!authorized()) return reply(401, {error:'Please sign in again.'});
      if (!res.destroyed) reply(200, {text});
    } catch (error) {
      if (!res.destroyed) reply(error.status ?? 502, {error:error.status ? error.message : 'Could not reach the transcription provider. Try again.'});
    } finally { active.delete(account); }
  };
}
