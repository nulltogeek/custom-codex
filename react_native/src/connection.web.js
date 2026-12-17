export const dispatch = (op, params) => window.codexDispatch(op, params);
export function subscribe(callback) {
  const listener = (e) => callback(e.detail);
  window.addEventListener("workspace-state", listener);
  return () => window.removeEventListener("workspace-state", listener);
}
export const copy = (text) => navigator.clipboard.writeText(text);

export function beginDictation(language) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) throw Error("This browser has no speech recognition. Use a browser with voice typing or the Android app.");
  const recognition = new Recognition();
  recognition.lang = language || navigator.language;
  recognition.continuous = false;
  recognition.interimResults = false;
  let text = "", cancelled = false;
  const result = new Promise((resolve, reject) => {
    recognition.onresult = event => {
      text = Array.from(event.results).filter(r => r.isFinal).map(r => r[0].transcript.trim()).join(" ");
    };
    recognition.onerror = event => {
      if (cancelled || event.error === "aborted") resolve("");
      else reject(Error(({
        "not-allowed":"Allow microphone access to dictate a message.",
        "audio-capture":"No microphone is available.",
        "no-speech":"No speech was detected. Tap the microphone to try again.",
        "language-not-supported":"Choose a supported dictation language in Settings.",
      })[event.error] || "Speech recognition is unavailable. Check your connection and try again."));
    };
    recognition.onend = () => resolve(cancelled ? "" : text);
    recognition.start();
  });
  return {result, stop:() => recognition.stop(), cancel:() => { cancelled = true; recognition.abort(); }};
}

export function listenForImagePaste(input, onImages) {
  if (!input) return;
  function onPaste(event) {
    const data = event.clipboardData;
    if (!data) return;
    let files = Array.from(data.files || []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length)
      files = Array.from(data.items || [])
        .filter(
          (item) => item.kind === "file" && item.type.startsWith("image/"),
        )
        .map((item) => item.getAsFile())
        .filter(Boolean);
    if (files.length) {
      event.preventDefault();
      onImages(files);
    }
  }
  input.addEventListener("paste", onPaste);
  return () => input.removeEventListener("paste", onPaste);
}
