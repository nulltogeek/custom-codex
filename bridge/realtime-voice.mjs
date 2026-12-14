// Signaling stays on the initiating authenticated socket. Audio travels over WebRTC.
export class RealtimeVoice {
  constructor(call, send) {
    this.call = call;
    this.send = send;
    this.sessions = new Map();
    this.availableVoices = [];
  }

  listVoices() {
    // The available voices depend on the runtime and realtime protocol version.
    this.voiceList ??= this.call('thread/realtime/listVoices', {}).then(({voices}) => {
      this.availableVoices = Array.isArray(voices?.v3) ? voices.v3.filter(id => typeof id === 'string' && id.length > 0) : [];
      return this.availableVoices;
    }).catch(() => {
      this.voiceList = null;
      return [];
    });
    return this.voiceList;
  }

  async start(client, { threadId, callId, sdp, voice }) {
    if (typeof threadId !== 'string' || !threadId || threadId.length > 256 ||
        typeof callId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(callId) ||
        typeof sdp !== 'string' || sdp.length > 64 * 1024 || !sdp.startsWith('v=0') ||
        !/^m=audio /m.test(sdp) || /^m=video /m.test(sdp)) throw Error('Invalid audio call offer.');
    if (voice != null && !this.availableVoices.includes(voice)) throw Error('Choose an available live voice in Settings.');
    if (this.sessions.size >= 4 || this.sessions.has(threadId) ||
        [...this.sessions.values()].some(s => s.client === client)) throw Error('End the current voice call first.');
    const session = {client, callId, threadId};
    this.sessions.set(threadId, session);
    const answer = new Promise((resolve, reject) => Object.assign(session, {resolve, reject}));
    const timer = setTimeout(() => session.reject(Error('The voice provider did not answer in time.')), 24000);
    try {
      const [, remote] = await Promise.all([
        this.call('thread/realtime/start', {threadId, version:'v3', outputModality:'audio', ...(voice != null && {voice}),
          transport:{type:'webrtc', sdp}}), answer,
      ]);
      if (this.sessions.get(threadId) !== session || session.stopping) throw Error('Voice call ended.');
      return {sdp:remote};
    } catch (error) {
      void this.stopSession(session);
      throw error;
    } finally { clearTimeout(timer); }
  }

  async stopSession(session) {
    if (this.sessions.get(session.threadId) !== session) return;
    if (!session.stopping) {
      session.reject(Error('Voice call ended.'));
      session.stopping = this.call('thread/realtime/stop', {threadId:session.threadId})
        .catch(() => {}).finally(() => {
          if (this.sessions.get(session.threadId) === session) this.sessions.delete(session.threadId);
        });
    }
    await session.stopping;
  }

  stop(client, callId) {
    const session = [...this.sessions.values()].find(s => s.client === client && (!callId || s.callId === callId));
    if (session) return this.stopSession(session);
  }

  notification(method, params) {
    const session = this.sessions.get(params?.threadId);
    if (!session) return;
    if (method === 'thread/realtime/sdp' && typeof params.sdp === 'string') session.resolve(params.sdp);
    if (method === 'thread/realtime/error' || method === 'thread/realtime/closed') {
      const error = method.endsWith('/error') ? 'The Codex voice provider could not complete this call.' : '';
      this.send(session.client, {type:'voiceClosed', callId:session.callId, error});
      session.reject(Error(error || 'Voice call ended.'));
      if (method.endsWith('/closed')) this.sessions.delete(session.threadId);
      else void this.stopSession(session);
    }
  }
}
