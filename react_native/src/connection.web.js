export const dispatch = (op, params) => window.codexDispatch(op, params);
export function subscribe(callback) {
  const listener = (e) => callback(e.detail);
  window.addEventListener("workspace-state", listener);
  return () => window.removeEventListener("workspace-state", listener);
}
export const copy = (text) => navigator.clipboard.writeText(text);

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
