const assert = require("node:assert/strict");

async function answer(page, sdp) {
  return page.evaluate(async offer => {
    const peer = window.fixturePeer = new RTCPeerConnection();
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
  await page.evaluate(() => allowCapture());
  await page.getByText("Voice connected").waitFor();
  assert.equal(await page.evaluate(() => workspaceCall.stream.getAudioTracks()[0].enabled), false);
  await button("Unmute microphone").click();
  await page.waitForFunction(async () => {
    const stats = [...(await workspaceCall.peer.getStats()).values()];
    return ["inbound-rtp","outbound-rtp"].every(type => stats.some(s => s.type === type &&
      (s.packetsReceived || s.packetsSent) > 0));
  });
  assert.equal(await field.inputValue(), "Keep this typed draft");
  await page.evaluate(() => {
    window.voiceTrack = workspaceCall.peer.getSenders().find(sender => sender.track?.kind === "audio").track;
    window.originalPeer = workspaceCall.peer;
  });
  await button("Mute microphone").click();
  await page.waitForFunction(() => !voiceTrack.enabled && workspaceCall.muted);
  const received = () => page.evaluate(async () =>
    [...(await originalPeer.getStats()).values()].find(s => s.type === "inbound-rtp").packetsReceived);
  await page.waitForFunction(async previous => originalPeer.connectionState === "connected" &&
    [...(await originalPeer.getStats()).values()].some(s => s.type === "inbound-rtp" && s.packetsReceived > previous), await received());
  await page.evaluate(() => window.codexDispatch("voiceMute", {callId:"stale", muted:false}));
  assert.equal(await page.evaluate(() => voiceTrack.enabled), false);
  await button("Unmute microphone").click();
  await page.waitForFunction(() => voiceTrack.enabled && workspaceCall.peer === originalPeer);
  await button("End voice").click();
  await page.waitForFunction(() => !workspaceCall && voiceTrack.readyState === "ended");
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
