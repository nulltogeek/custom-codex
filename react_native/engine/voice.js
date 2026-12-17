// Shared by the browser and the origin-bound Android session document.
let workspaceCall = null;
let voiceNotice = "";
function voiceScopeMatches(call, state) {
  return state?.signedIn && state.connected && state.serverOrigin === call.origin &&
    (state.accountId ?? state.username) === call.account;
}
function voiceStateChanged() {
  if (!workspaceSnapshot) return;
  workspaceSnapshot = {...workspaceSnapshot};
  publishWorkspaceState();
}
window.endWorkspaceVoice = function endWorkspaceVoice(reason = "") {
  const call = workspaceCall;
  if (!call) return;
  workspaceCall = null;
  call.microphoneReady?.();
  clearTimeout(call.timeout);
  clearTimeout(call.disconnect);
  clearTimeout(call.captionTimer);
  call.stream?.getTracks().forEach(track => track.stop());
  call.peer?.close();
  call.audio.pause();
  call.audio.srcObject = null;
  if (call.signaled) window.codexDispatch("voiceHangup", {
    _account:call.account, callId:call.id,
  }).catch(() => {}); // Socket teardown also releases the server-side session.
  voiceNotice = reason;
  voiceStateChanged();
};
function setWorkspaceVoiceMuted({callId, muted}) {
  const call = workspaceCall;
  if (!call || call.id !== callId || typeof muted !== "boolean") return;
  call.muted = muted;
  call.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
  voiceStateChanged();
}
function setWorkspaceTranscribing({callId, enabled}) {
  const call = workspaceCall;
  if (!call || call.id !== callId || typeof enabled !== "boolean" || call.transcribing === enabled) return;
  call.transcribing = enabled;
  call.newCaption = true;
  voiceStateChanged();
}
function listenForVoiceCaptions(call, channel) {
  channel.onclose = channel.onerror = () => {
    if (workspaceCall !== call) return;
    call.captionError = "Live transcription is unavailable for this call.";
    voiceStateChanged();
  };
  channel.onmessage = ({data}) => {
    if (workspaceCall !== call || !call.transcribing || typeof data !== "string") return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event?.type === "turn.done") { call.newCaption = true; return; }
    const speaker = event?.type === "input_transcript.added" ? "You" :
      event?.type === "output_transcript.added" ? "Codex" : null;
    const text = event?.item?.text;
    if (!speaker || typeof text !== "string" || !text) return;
    // V3 emits word fragments, including their spaces. Keep a bounded live view on the phone.
    const rows = call.captions.slice();
    const last = rows[rows.length - 1];
    if (!call.newCaption && last?.speaker === speaker && last.text.length + text.length <= 2048) {
      rows[rows.length - 1] = {...last, text:last.text + text};
    } else {
      rows.push({id:++call.captionId, speaker, text:text.slice(-2048)});
    }
    call.newCaption = false;
    call.captions = rows.slice(-24);
    if (!call.captionTimer) call.captionTimer = setTimeout(() => {
      call.captionTimer = null;
      if (workspaceCall === call) voiceStateChanged();
    }, 120);
  };
}
window.workspaceVoiceClosed = raw => {
  const frame = JSON.parse(raw);
  if (workspaceCall?.id === frame.callId) window.endWorkspaceVoice(frame.error);
};
window.startWorkspaceVoice = async params => {
  const state = workspaceSnapshot;
  if (workspaceCall) return;
  if (!state?.capabilities?.realtimeVoice || !state.canSend || state.active ||
      state.selected?.archived || state.queue?.length || state.composerGeneration !== params.generation ||
      (state.accountId ?? state.username) !== params._account || (state.selected?.id ?? "") !== params._thread) {
    throw Error("Open an idle chat in a realtime voice-enabled workspace.");
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw Error("Use a browser or Android WebView with microphone and WebRTC support.");
  }
  const call = {id:Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join(""),
    account:params._account, origin:state.serverOrigin, audio:new Audio(), phase:"Connecting voice…", muted:false,
    title:state.selected?.title || state.selected?.name || "Voice chat", transcribing:false, captions:[], captionId:0};
  stopVoicePreview();
  workspaceCall = call;
  voiceNotice = "";
  voiceStateChanged();
  call.timeout = setTimeout(() => {
    if (workspaceCall === call) window.endWorkspaceVoice("Voice connection timed out. Check the network and try again.");
  }, 45000);
  try {
    const plan = await window.codexDispatch("voicePlan", params);
    if (workspaceCall !== call) return;
    if (nativePort) {
      // Android must promote the call to a microphone foreground service while the app is visible.
      await new Promise((resolve, reject) => {
        call.microphoneReady = error => error ? reject(Error(error)) : resolve();
        nativePort.postMessage(JSON.stringify({voiceMicrophone:call.id}));
      });
      delete call.microphoneReady;
      if (workspaceCall !== call) return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}});
    if (workspaceCall !== call) { stream.getTracks().forEach(track => track.stop()); return; }
    call.stream = stream;
    const peer = call.peer = new RTCPeerConnection();
    stream.getAudioTracks().forEach(track => {
      track.enabled = !call.muted;
      track.onended = () => { if (workspaceCall === call) window.endWorkspaceVoice("Microphone disconnected."); };
      peer.addTrack(track, stream);
    });
    peer.ontrack = event => {
      call.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      call.audio.play().catch(() => {
        if (workspaceCall === call) window.endWorkspaceVoice("Audio playback was blocked. Start the call again.");
      });
    };
    peer.onconnectionstatechange = () => {
      if (workspaceCall !== call) return;
      clearTimeout(call.disconnect);
      if (peer.connectionState === "connected") {
        clearTimeout(call.timeout);
        call.phase = "Voice connected";
        voiceStateChanged();
      } else if (peer.connectionState === "disconnected") {
        call.disconnect = setTimeout(() => {
          if (workspaceCall === call) window.endWorkspaceVoice("Voice connection lost.");
        }, 5000);
      } else if (peer.connectionState === "failed" || peer.connectionState === "closed") {
        window.endWorkspaceVoice("Voice connection lost.");
      }
    };
    listenForVoiceCaptions(call, peer.createDataChannel("oai-events"));
    await peer.setLocalDescription(await peer.createOffer());
    if (workspaceCall !== call) return;
    const threadId = await window.codexDispatch("voicePrepare", {_account:call.account, plan});
    if (workspaceCall !== call) return;
    call.signaled = true;
    const {sdp} = await window.codexDispatch("voiceOffer", {
      _account:call.account, threadId, voice:state.callVoice, callId:call.id, sdp:peer.localDescription.sdp,
    });
    if (workspaceCall === call) await peer.setRemoteDescription({type:"answer", sdp});
  } catch (error) {
    if (workspaceCall === call) window.endWorkspaceVoice(error.name === "NotAllowedError"
      ? "Allow microphone access to start a voice call." : error.message || "Voice call failed.");
  }
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopVoicePreview();
});
window.addEventListener("pagehide", () => { stopVoicePreview(); window.endWorkspaceVoice(); });
