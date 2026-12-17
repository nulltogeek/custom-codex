const assert = require("node:assert/strict");

async function answer(page, sdp) {
  return page.evaluate(async offer => {
    const peer = window.fixturePeer = new RTCPeerConnection();
    peer.ondatachannel = ({channel}) => { window.captionChannel = channel; };
    // Two full ICE agents on loopback exchange local candidates. The production
    // provider supplies reachable media candidates in its SDP answer.
    await peer.setRemoteDescription({type:"offer", sdp:offer});
    workspaceCall.peer.onicecandidate = ({candidate}) => { if (candidate) peer.addIceCandidate(candidate); };
    const candidates = workspaceCall.peer.localDescription.sdp.split(/\r?\n/)
      .filter(line => line.startsWith("a=candidate:"));
    for (const line of candidates) await peer.addIceCandidate({candidate:line.slice(2), sdpMLineIndex:0});
    const audio = new AudioContext();
    const dest = audio.createMediaStreamDestination(), oscillator = audio.createOscillator();
    oscillator.connect(dest); oscillator.start();
    peer.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
    await peer.setLocalDescription(await peer.createAnswer());
    if (peer.iceGatheringState !== "complete") await new Promise(resolve => {
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === "complete") resolve(); };
    });
    return {sdp:peer.localDescription.sdp};
  }, sdp);
}

async function run(page, button) {
  await button("Settings").click();
  await button("فارسی").click();
  await button("Speaking voice, Provider default").click();
  await button("Preview Maple").click();
  await page.waitForFunction(() => voicePreview?.source?.buffer.duration > 0);
  await page.evaluate(() => { window.previousSample = voicePreview.context; });
  await button("Preview Cove").click();
  await page.waitForFunction(() => voicePreview?.id === "cove" && voicePreview.source?.buffer.duration > 0);
  assert(await page.evaluate(() => previousSample.state === "closed" && !workspaceCall && workspaceSnapshot.callVoice === ""));
  await button("Stop preview for Cove").click();
  await page.waitForFunction(() => !voicePreview);
  await button("Preview Provider default").click();
  await page.waitForFunction(() => voicePreview?.source?.buffer.duration > 0);
  await page.waitForFunction(() => !voicePreview && !voicePreviewError);
  await button("Preview Maple").click();
  await button("Maple").click();
  await page.waitForFunction(() => !voicePreview);
  await page.context().grantPermissions(["microphone"], {origin:new URL(page.url()).origin});
  await button("Speaking voice, Maple").waitFor();
  await page.reload();
  await page.waitForFunction(() => workspaceSnapshot?.connected && workspaceSnapshot.callVoice === "maple");
  await button("New chat").click();
  const field = page.getByLabel("Message Codex");
  await field.fill("Keep this typed draft");
  // A rejected or cancelled permission prompt must keep the typed draft and release late tracks.
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const capture = media.getUserMedia.bind(media);
    media.getUserMedia = () => {
      media.getUserMedia = capture;
      return Promise.reject(new DOMException("test", "NotAllowedError"));
    };
  });
  await button("Dictate message").click();
  await page.getByText("Allow microphone access to dictate a message.").waitFor();
  await button("Dismiss").click();
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const capture = media.getUserMedia.bind(media);
    media.getUserMedia = () => new Promise(resolve => {
      media.getUserMedia = capture;
      window.finishPermission = async () => {
        const stream = await capture({audio:true});
        window.lateTrack = stream.getAudioTracks()[0];
        resolve(stream);
      };
    });
  });
  await button("Dictate message").click();
  await page.waitForFunction(() => Boolean(window.finishPermission));
  await button("Finish dictation").click();
  await button("Dictate message").waitFor();
  await page.evaluate(() => finishPermission());
  await page.waitForFunction(() => lateTrack.readyState === "ended");
  assert.equal(await field.inputValue(), "Keep this typed draft");
  let uploaded, finishTranscription;
  const provider = new Promise(resolve => { finishTranscription = resolve; });
  await page.route("**/v1/dictation", async route => {
    uploaded = route.request();
    await provider;
    await route.fulfill({json:{text:"سلام دنیا"}});
  });
  await button("Dictate message").click();
  await page.getByText("Listening…").waitFor();
  assert.equal(await button("Live voice").isDisabled(), true);
  await page.evaluate(() => new Promise(resolve => activeDictation.recorder.addEventListener("dataavailable", resolve, {once:true})));
  await button("Finish dictation").click();
  await page.getByText("Transcribing…").waitFor();
  await page.waitForFunction(() => activeDictation.recorder.stream.getTracks().every(track => track.readyState === "ended"));
  finishTranscription();
  await page.waitForFunction(() => workspaceSnapshot.draft === "Keep this typed draft سلام دنیا");
  await page.waitForFunction(() => document.querySelector('[aria-label="Message Codex"]')?.value === "Keep this typed draft سلام دنیا");
  assert.equal(uploaded.headers()["x-dictation-language"], "fa");
  assert.match(uploaded.headers()["content-type"], /^audio\//);
  assert(uploaded.postDataBuffer().length > 0);
  assert.equal(await page.evaluate(() => workspaceCall), null);
  await field.fill("Keep this typed draft");
  await page.evaluate(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => new Promise(resolve => {
      window.allowCapture = () => resolve(capture(constraints));
      navigator.mediaDevices.getUserMedia = capture;
    });
  });
  await button("Live voice").click();
  await button("Start voice call").click();
  await button("Mute microphone").click();
  // Change the selected thread while the microphone prompt is still pending.
  assert.equal(await field.inputValue(), "Keep this typed draft");
  await button("Open navigation").click();
  await button("Search chats").click();
  await button("Another conversation").click();
  await page.waitForFunction(() => workspaceSnapshot.selected?.id === "b" && !workspaceSnapshot.reading);
  await field.fill("Draft in the other chat");
  await page.evaluate(() => allowCapture());
  await page.getByText("Voice connected").waitFor();
  assert.equal(await page.evaluate(() => workspaceCall.stream.getAudioTracks()[0].enabled), false);
  await button("Unmute microphone").click();
  await page.waitForFunction(async () => {
    const stats = [...(await workspaceCall.peer.getStats()).values()];
    return ["inbound-rtp","outbound-rtp"].every(type => stats.some(s => s.type === type &&
      (s.packetsReceived || s.packetsSent) > 0));
  });
  assert.equal(await page.evaluate(() => workspaceSnapshot.selected?.id), "b");
  assert.equal(await field.inputValue(), "Draft in the other chat");
  await page.evaluate(() => {
    window.voiceTrack = workspaceCall.peer.getSenders().find(sender => sender.track?.kind === "audio").track;
    window.originalPeer = workspaceCall.peer;
  });
  await button("Mute microphone").click();
  await page.waitForFunction(() => !voiceTrack.enabled && workspaceCall.muted);
  await page.waitForFunction(() => window.captionChannel?.readyState === "open");
  async function fragment(type, text) {
    await page.evaluate(({type,text}) => captionChannel.send(JSON.stringify({type, item:{text}})), {type,text});
  }
  await button("Captions").click();
  await page.getByText("Waiting for speech…").waitFor();
  await fragment("output_transcript.added", "سلام");
  await fragment("output_transcript.added", "، بفرمایید");
  await page.getByText("سلام، بفرمایید", {exact:true}).waitFor();
  assert.equal(await page.evaluate(() => voiceTrack.enabled), false);
  const received = () => page.evaluate(async () =>
    [...(await originalPeer.getStats()).values()].find(s => s.type === "inbound-rtp").packetsReceived);
  await page.waitForFunction(async previous => originalPeer.connectionState === "connected" &&
    [...(await originalPeer.getStats()).values()].some(s => s.type === "inbound-rtp" && s.packetsReceived > previous), await received());
  await page.evaluate(() => window.codexDispatch("voiceMute", {callId:"stale", muted:false}));
  assert.equal(await page.evaluate(() => voiceTrack.enabled), false);
  await button("Open navigation").click();
  await button("Sample project").click();
  await page.waitForFunction(() => workspaceSnapshot.projectId === "p" && !workspaceSnapshot.selected);
  await button("Open navigation").click();
  await button("Settings").click();
  await button("Speaking voice, Maple").click();
  await button("Close").click();
  const packets = () => page.evaluate(async () => {
    const stats = [...(await workspaceCall.peer.getStats()).values()];
    return [stats.find(s => s.type === "inbound-rtp").packetsReceived,
      stats.find(s => s.type === "outbound-rtp").packetsSent];
  });
  await page.waitForFunction(async ([received, sent]) => {
    const stats = [...(await originalPeer.getStats()).values()];
    return originalPeer === workspaceCall.peer && stats.some(s => s.packetsReceived > received && s.type === "inbound-rtp")
      && stats.some(s => s.packetsSent > sent && s.type === "outbound-rtp");
  }, await packets());
  await button("Unmute microphone").click();
  await page.waitForFunction(() => voiceTrack.enabled && workspaceCall.peer === originalPeer);
  await fragment("input_transcript.added", "صدای من");
  await page.getByText("صدای من", {exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => workspaceSnapshot.voiceCaptions.map(({speaker}) => speaker)), ["Codex", "You"]);
  await button("Hide captions").click();
  await fragment("input_transcript.added", "hidden fragment");
  await page.waitForFunction(async () => [...(await originalPeer.getStats()).values()]
    .some(s => s.type === "data-channel" && s.label === "oai-events" && s.messagesReceived >= 4));
  await button("Captions").click();
  assert.equal(await page.getByText(/hidden fragment/).count(), 0);
  await button("End voice").click();
  await page.waitForFunction(() => !workspaceCall && voiceTrack.readyState === "ended");
  assert.equal(await page.evaluate(() => workspaceSnapshot.voiceCaptions.length), 0);
  await button("New chat").click();
  // Hanging up while the browser is still prompting must release a late grant.
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => new Promise(resolve => {
      window.grantLate = async () => {
        const stream = await original(constraints);
        window.lateTrack = stream.getAudioTracks()[0];
        resolve(stream);
      };
    });
  });
  await button("Live voice").click();
  await button("Start voice call").click();
  await page.waitForFunction(() => window.grantLate);
  await button("End voice").click();
  await page.evaluate(() => window.grantLate());
  await page.waitForFunction(() => lateTrack.readyState === "ended" && !workspaceCall);
}
module.exports = {answer, run};
