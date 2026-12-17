import { DeviceEventEmitter, NativeModules, Clipboard } from "react-native";
const module = NativeModules.CodexWorkspace;
export async function dispatch(op, params = {}) {
  const result = await module.dispatch(op, JSON.stringify(params));
  return result ? JSON.parse(result) : null;
}
export function subscribe(callback) {
  const sub = DeviceEventEmitter.addListener("workspaceState", (value) =>
    callback(JSON.parse(value)),
  );
  return () => sub.remove();
}
export function copy(text) {
  Clipboard.setString(text);
}

// The Android composer receives clipboard and keyboard images through ViewCompat.
export function listenForImagePaste() {}

export function beginDictation(language) {
  const result = dispatch("dictate", {language});
  const cancel = () => { dispatch("cancelDictation").catch(() => {}); };
  return {result, stop:cancel, cancel};
}
