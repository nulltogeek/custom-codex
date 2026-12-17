// Shared by the browser and the origin-bound Android session document.
let workspaceCall = null;
let voiceNotice = "";
function voiceScopeMatches(call, state) {
  return state?.signedIn && state.connected && !state.selected?.archived &&
    state.composerGeneration === call.generation &&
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
    account:params._account, generation:params.generation, audio:new Audio(), phase:"Connecting voice…", muted:false};
  stopVoicePreview();
  workspaceCall = call;
  voiceNotice = "";
  voiceStateChanged();
  call.timeout = setTimeout(() => {
    if (workspaceCall === call) window.endWorkspaceVoice("Voice connection timed out. Check the network and try again.");
  }, 45000);
  try {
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
    peer.createDataChannel("oai-events"); // V3 negotiates audio and the realtime event channel together.
    await peer.setLocalDescription(await peer.createOffer());
    if (workspaceCall !== call) return;
    const threadId = await window.codexDispatch("voicePrepare", params);
    if (workspaceCall !== call) return;
    call.signaled = true;
    const {sdp} = await window.codexDispatch("voiceOffer", {
      _account:call.account, _thread:threadId, callId:call.id, sdp:peer.localDescription.sdp,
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
