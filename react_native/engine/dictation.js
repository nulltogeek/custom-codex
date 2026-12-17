// Shared by the browser and Android's origin-bound session document.
let activeDictation = null;

function stopDictation(id, cancel = false) {
  const session = activeDictation;
  if (!session || session.id !== id) return;
  if (cancel || !session.recorder) session.abort.abort();
  if (session.recorder?.state === "recording") session.recorder.stop();
}

async function recordDictation(scope) {
  const {id, language, generation} = scope;
  if (!selectionMatches(scope) || generation !== workspaceSnapshot.composerGeneration ||
      workspaceCall || activeDictation) throw Error("Open the chat and finish the current recording first.");
  const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"]
    .find(type => window.MediaRecorder?.isTypeSupported(type));
  if (!mime || !navigator.mediaDevices?.getUserMedia) throw Error("Microphone recording is unavailable on this device.");
  const session = {id, generation, scope, phase:"starting", abort:new AbortController(), recorder:null};
  activeDictation = session;
  publishWorkspaceState();
  const signal = session.abort.signal;
  const cancelled = new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("Cancelled")), {once:true}));
  let stream, timer;
  const release = () => stream?.getTracks().forEach(track => track.stop());
  try {
    const capture = navigator.mediaDevices.getUserMedia({audio:true}).then(value => {
      if (signal.aborted) value.getTracks().forEach(track => track.stop());
      return value;
    });
    stream = await Promise.race([capture, cancelled]);
    const recorder = session.recorder = new MediaRecorder(stream, {mimeType:mime, audioBitsPerSecond:64000});
    const chunks = [];
    const recorded = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => reject(Error("Could not record from the microphone."));
      recorder.onstop = resolve;
    });
    recorder.start(250);
    session.phase = "recording";
    publishWorkspaceState();
    timer = setTimeout(() => stopDictation(id), 5 * 60 * 1000);
    await Promise.race([recorded, cancelled]);
    release();
    if (signal.aborted) return "";
    const audio = new Blob(chunks, {type:mime.split(";")[0]});
    if (!audio.size) throw Error("Recording is empty. Speak and try again.");
    session.phase = "transcribing";
    publishWorkspaceState();
    const headers = {"Content-Type":audio.type};
    const code = (language || navigator.language || "").split("-")[0].toLowerCase();
    if (/^[a-z]{2}$/.test(code)) headers["X-Dictation-Language"] = code;
    const response = await fetch("/v1/dictation", {method:"POST", credentials:"same-origin", redirect:"error",
      headers, body:audio, signal});
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.text !== "string") throw Error(data.error || "Transcription failed. Try again.");
    return data.text;
  } catch (error) {
    if (signal.aborted) return "";
    if (error.name === "NotAllowedError") throw Error("Allow microphone access to dictate a message.");
    throw error;
  } finally {
    clearTimeout(timer);
    release();
    if (activeDictation === session) activeDictation = null;
    publishWorkspaceState();
  }
}
