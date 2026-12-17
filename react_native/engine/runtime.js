// Runs at the production origin in a browser or the APK's bundled session document.
let workspaceSnapshot = null;
let nativePort = null;
let voicePreview = null;
let voicePreviewError = "";
function stopVoicePreview(error = "") {
  const preview = voicePreview;
  if (!preview && error === voicePreviewError) return;
  voicePreview = null;
  voicePreviewError = error;
  if (preview) {
    preview.abort.abort();
    if (preview.source) {
      preview.source.onended = null;
      preview.source.stop();
      preview.source.disconnect();
    }
    preview.context.close().catch(() => {});
  }
  voiceStateChanged();
}
async function playVoicePreview(params) {
  const state = workspaceSnapshot;
  if (!state?.signedIn || params._account !== (state.accountId ?? state.username) || workspaceCall) return;
  const id = params.voice || "default";
  if (!/^[a-z0-9-]+$/.test(id) || (params.voice && !state.capabilities.realtimeVoices?.includes(id))) return;
  stopVoicePreview();
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return stopVoicePreview("This device does not support audio previews.");
  const preview = voicePreview = {id, context:new Audio(), abort:new AbortController(), account:params._account};
  voiceStateChanged();
  try {
    // Resume during the tap, before the asynchronous sample load.
    const [, response] = await Promise.all([preview.context.resume(),
      fetch("voice-previews/" + id + ".mp3", {signal:preview.abort.signal})]);
    if (!response.ok) throw Error("Sample unavailable");
    const buffer = await preview.context.decodeAudioData(await response.arrayBuffer());
    if (voicePreview !== preview) return;
    const source = preview.source = preview.context.createBufferSource();
    source.buffer = buffer;
    source.connect(preview.context.destination);
    source.onended = () => { if (voicePreview === preview) stopVoicePreview(); };
    source.start();
  } catch {
    if (voicePreview === preview) stopVoicePreview("Couldn’t play this voice preview. Try again.");
  }
}
const nativeUploads = new Map();
let nativeUploadId = 0;
const previewLimit = 8 * 1024 * 1024;
let pendingCompletions = [];
let uploadProgress = null;
const completionBelongsToSession = item => workspaceSnapshot?.signedIn &&
  item.origin === workspaceSnapshot.serverOrigin &&
  item.account === (workspaceSnapshot.accountId ?? workspaceSnapshot.username);
function publishWorkspaceState() {
  workspaceSnapshot = {...workspaceSnapshot};
  const call = typeof workspaceCall !== "undefined" ? workspaceCall : null;
  workspaceSnapshot.dictationPhase = typeof activeDictation !== "undefined" ? activeDictation?.phase || "" : "";
  workspaceSnapshot.voicePhase = call?.phase || "";
  workspaceSnapshot.voiceChatTitle = call?.title || "";
  workspaceSnapshot.voiceCallId = call?.id || "";
  workspaceSnapshot.voiceMuted = call?.muted === true;
  workspaceSnapshot.voiceTranscribing = call?.transcribing === true;
  workspaceSnapshot.voiceCaptions = call?.transcribing ? call.captions : [];
  workspaceSnapshot.voiceCaptionError = call?.captionError || "";
  workspaceSnapshot.voiceNotice = typeof voiceNotice !== "undefined" ? voiceNotice : "";
  workspaceSnapshot.voicePreview = voicePreview?.id ?? null;
  workspaceSnapshot.voicePreviewError = voicePreviewError;
  workspaceSnapshot.uploadProgress =
    uploadProgress && selectionMatches(uploadProgress.scope) ? uploadProgress.value : null;
  if (nativePort) nativePort.postMessage(JSON.stringify({ state: JSON.stringify(workspaceSnapshot) }));
  window.dispatchEvent(
    new CustomEvent("workspace-state", { detail: workspaceSnapshot }),
  );
}
window.receiveWorkspaceState = (raw) => {
  workspaceSnapshot = JSON.parse(raw);
  if (typeof activeDictation !== "undefined" && activeDictation &&
      (!selectionMatches(activeDictation.scope) || activeDictation.generation !== workspaceSnapshot.composerGeneration)) {
    stopDictation(activeDictation.id, true);
  }
  if (typeof workspaceCall !== "undefined" && workspaceCall && !voiceScopeMatches(workspaceCall, workspaceSnapshot)) {
    window.endWorkspaceVoice();
  }
  if (voicePreview && (!workspaceSnapshot.signedIn || voicePreview.account !== (workspaceSnapshot.accountId ?? workspaceSnapshot.username))) stopVoicePreview();
  pendingCompletions = pendingCompletions.filter(completionBelongsToSession);
  publishWorkspaceState();
};

window.playWorkspaceSound = (name) => {
  if (nativePort) nativePort.postMessage(JSON.stringify({ sound: name }));
  else window.dispatchEvent(new CustomEvent("workspace-sound", {detail: name}));
};

// Native owns both the visible alert and its audio. Browser completion sounds
// retain the existing behavior; Android never receives a second sound command.
window.notifyWorkspaceCompletion = (raw) => {
  let completion;
  try { completion = JSON.parse(raw); } catch { return; }
  if (!completionBelongsToSession(completion)) return;
  if (nativePort) nativePort.postMessage(JSON.stringify({ completion }));
  else if (completion.nativeAndroid) {
    pendingCompletions.push(completion);
    if (pendingCompletions.length > 8) pendingCompletions.shift();
  } else if (completion.soundEnabled) window.playWorkspaceSound(completion.sound);
};

function selectionMatches(params) {
  const state = workspaceSnapshot;
  return state?.signedIn &&
    (state.accountId ?? state.username) === params._account &&
    (state.selected?.id ?? "") === params._thread &&
    state.projectId === params.projectId;
}
function checkSelection(params) {
  if (!selectionMatches(params)) {
    throw Error("The conversation changed. Choose the file again.");
  }
}
let attaching = false;
async function uploadFiles(files, params) {
  checkSelection(params);
  if (attaching || workspaceSnapshot.sending || workspaceSnapshot.uploading)
    throw Error("Wait for the current attachment or message to finish.");
  if (workspaceSnapshot.selected?.archived)
    throw Error("Restore this chat before attaching a file.");
  attaching = true;
  try {
    await readAndUploadFiles(files, params);
  } finally {
    attaching = false;
    uploadProgress = null;
    publishWorkspaceState();
  }
}
async function attachmentThumbnail(buffer, mime) {
  if (!/^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(mime)) return null;
  const url = URL.createObjectURL(new Blob([buffer], {type:mime}));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 192 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", 0.75);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function uploadBody(name, mime, body, progress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/v1/attachments");
    request.timeout = 60 * 60 * 1000;
    request.setRequestHeader("Content-Type", mime);
    request.setRequestHeader("X-File-Name", encodeURIComponent(name));
    request.upload.onprogress = event => progress(event.loaded, event.lengthComputable ? event.total : 0);
    request.upload.onload = event => progress(event.loaded, event.total, true);
    request.onload = () => resolve(JSON.stringify({ status: request.status, body: request.responseText }));
    request.onerror = request.onabort = () => reject(Error("Could not upload the file."));
    request.ontimeout = () => reject(Error("The upload timed out."));
    request.send(body);
  });
}

function uploadNativeFile(file, mime, limit, progress) {
  if (!nativePort) throw Error("Reconnect to the workspace.");
  const id = ++nativeUploadId;
  return new Promise((resolve, reject) => {
    nativeUploads.set(id, { resolve, reject, progress });
    nativePort.postMessage(JSON.stringify({ uploadFile: { id, path: file.url, name: file.name, size: file.size, mime, limit } }));
  });
}

async function readAndUploadFiles(files, params) {
  const limit =
    workspaceSnapshot.capabilities.maxStreamingUploadBytes ??
    workspaceSnapshot.capabilities.maxUploadBytes ?? 100 * 1024 * 1024;
  for (const [index, file] of files.entries()) {
    checkSelection(params);
    if (file.size === 0 || file.size > limit)
      throw Error("Choose a non-empty file within the upload limit.");
    const current = {
      scope: params,
      value: { name: file.name, index: index + 1, count: files.length, percent: file.size > 0 ? 0 : null, saving: false },
    };
    uploadProgress = current;
    publishWorkspaceState();
    const progress = (sent, total, saving = false) => {
      if (uploadProgress !== current || !selectionMatches(params)) return;
      const percent = saving ? 100 : total > 0 ? Math.min(99, Math.floor(100 * sent / total)) : null;
      if (current.value.percent === percent && current.value.saving === saving) return;
      current.value = { ...current.value, percent, saving };
      publishWorkspaceState();
    };
    const mime = file.type || file.mime || "application/octet-stream";
    if (file.size < 0 || file.size > previewLimit) {
      const error = await window.uploadWorkspaceStream(
        type => file.url ? uploadNativeFile(file, type, limit, progress) : uploadBody(file.name, type, file, progress),
        file.name, mime, null, null,
      );
      if (typeof error === "string") throw Error(error);
      continue;
    }
    let buffer;
    if (file.url) {
      const response = await fetch(file.url);
      if (!response.ok || !response.body)
        throw Error("Couldn’t read the selected image or file.");
      const reader = response.body.getReader(),
        chunks = [];
      let size = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.length;
          if (size > previewLimit) throw Error("Couldn’t determine the selected file’s size. Choose it again.");
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel();
      }
      buffer = await new Blob(chunks).arrayBuffer();
    } else buffer = await file.arrayBuffer();
    checkSelection(params);
    if (!buffer.byteLength || buffer.byteLength > limit)
      throw Error("Invalid attachment size.");
    const thumbnail = await attachmentThumbnail(buffer, mime);
    checkSelection(params);
    const bytes = new Uint8Array(buffer);
    const error = await window.uploadWorkspaceStream(
      type => uploadBody(file.name, type, bytes, progress),
      file.name, mime, bytes, thumbnail,
    );
    if (typeof error === "string") throw Error(error);
  }
}
let pickerOpen = false;
function selectFiles(params) {
  if (pickerOpen) return;
  pickerOpen = true;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = params.source !== "camera";
  if (params.source !== "files") input.accept = "image/*";
  if (params.source === "camera") input.setAttribute("capture", "environment");
  input.style.display = "none";
  document.body.appendChild(input);
  let timer;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("focus", focus);
      input.remove();
      pickerOpen = false;
    };
    const cancel = () => {
      cleanup();
      resolve();
    };
    const focus = () => {
      timer = setTimeout(cancel, 1200);
    };
    input.oncancel = cancel;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      cleanup();
      uploadFiles(files, params).then(resolve, reject);
    };
    window.addEventListener("focus", focus);
    input.click();
  });
}

window.codexDispatch = async (op, params = {}) => {
  if (op === "dictate") return recordDictation(params);
  if (op === "finishDictation" || op === "cancelDictation") return stopDictation(params.id, op === "cancelDictation");
  if (op === "previewVoice") return playVoicePreview(params);
  if (op === "stopVoicePreview") return stopVoicePreview();
  if (op === "voiceStart") return window.startWorkspaceVoice(params);
  if (op === "voiceStop") {
    if (!params.callId || workspaceCall?.id === params.callId) window.endWorkspaceVoice();
    return;
  }
  if (op === "voiceMute") return setWorkspaceVoiceMuted(params);
  if (op === "voiceTranscribe") return setWorkspaceTranscribing(params);
  if (op === "voiceMicrophoneReady") {
    if (workspaceCall?.id === params.callId) workspaceCall.microphoneReady?.(params.error);
    return;
  }
  if (op === "dismissVoice") { voiceNotice = ""; voiceStateChanged(); return; }
  if (op === "snapshot") return workspaceSnapshot;
  if (op === "send" && attaching)
    throw Error("Wait for the attachment to finish before sending.");
  if (op === "pick" && params.source === "clipboard") {
    if (!navigator.clipboard?.read)
      throw Error("Use the Paste command in the message box.");
    const items = await navigator.clipboard.read();
    const files = [];
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) files.push(await item.getType(type));
    }
    if (!files.length)
      throw Error("Copy an image, then paste it into the message box.");
    return uploadFiles(
      files.map(
        (blob) =>
          new File([blob], "Pasted image." + blob.type.split("/")[1], {
            type: blob.type,
          }),
      ),
      params,
    );
  }
  if (op === "pick") return selectFiles(params);
  if (op === "pickedFiles") return uploadFiles(params.files, params);
  if (op === "checkUpdate") {
    location.assign("/mobile/check-update");
    return;
  }
  const reply = JSON.parse(
    await window.workspaceCommand(op, JSON.stringify(params)),
  );
  if (reply.error) throw Error(reply.error);
  return reply.value;
};
window.addEventListener("message", (event) => {
  if (
    location.pathname !== "/mobile/session.html" ||
    event.data !== window.workspaceHandshake ||
    !window.workspaceHandshake ||
    event.ports.length !== 1 ||
    nativePort
  )
    return;
  delete window.workspaceHandshake;
  nativePort = event.ports[0];
  window.codexNativeFileAction = id => nativePort.postMessage(JSON.stringify({ fileAction: id }));
  nativePort.onmessage = async ({ data }) => {
    const { id, op, params, uploadResult, uploadBytes } = JSON.parse(data);
    if (uploadBytes) {
      nativeUploads.get(uploadBytes.id)?.progress(uploadBytes.sent, uploadBytes.total, uploadBytes.saving === true);
      return;
    }
    if (uploadResult) {
      const wait = nativeUploads.get(uploadResult.id);
      nativeUploads.delete(uploadResult.id);
      if (uploadResult.error) wait?.reject(Error(uploadResult.error));
      else wait?.resolve(JSON.stringify(uploadResult));
      return;
    }
    try {
      const value = await window.codexDispatch(op, params);
      nativePort.postMessage(
        JSON.stringify({ id, result: JSON.stringify(value ?? null) }),
      );
    } catch (e) {
      nativePort.postMessage(JSON.stringify({ id, error: e.message }));
    }
  };
  if (workspaceSnapshot)
    nativePort.postMessage(
      JSON.stringify({ state: JSON.stringify(workspaceSnapshot) }),
    );
  for (const completion of pendingCompletions.filter(completionBelongsToSession))
    nativePort.postMessage(JSON.stringify({ completion }));
  pendingCompletions = [];
});

// A suspended mobile tab may miss the retry timer. Re-open only the connection;
// delivery receipts stay with the controller and no messages are sent again.
let lastResumeAttempt = -Infinity;
window.resumeWorkspace = async () => {
  const state = workspaceSnapshot;
  if (!state?.signedIn || state.connected || state.signingIn ||
      typeof window.workspaceCommand !== "function" ||
      document.visibilityState === "hidden" || Date.now() - lastResumeAttempt < 1000) return;
  lastResumeAttempt = Date.now();
  try { await window.codexDispatch("reconnect"); }
  catch { /* The controller retains its retry/backoff and visible connection state. */ }
};
window.addEventListener("online", window.resumeWorkspace);
window.addEventListener("pageshow", window.resumeWorkspace);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") window.resumeWorkspace();
});
