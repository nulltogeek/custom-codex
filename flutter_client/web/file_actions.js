// The APK reads one bounded chunk at a time from the originating document.
(() => {
  let pending;
  window.codexFileTransfer = {
    metadata(id) {
      if (pending?.id !== id) return null;
      const {name, mime, size, preview, url} = pending;
      return {name, mime, size, preview, url};
    },
    chunk(id, offset) {
      if (pending?.id !== id) return null;
      const part = pending.bytes.subarray(offset, offset + 49152);
      return btoa(String.fromCharCode(...part));
    },
    finish(id, error) {
      if (pending?.id !== id) return;
      const {resolve, reject} = pending;
      pending = null;
      if (error) reject(new Error(error));
      else resolve();
    }
  };
  function sendToAndroid(file) {
    if (!navigator.userAgent.includes("CustomCodexFiles/1")) {
      throw new Error("Update the Android app to save this file.");
    }
    if (pending) throw new Error("Finish the current file action first.");
    const id = Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, "0")).join("");
    return new Promise((resolve, reject) => {
      pending = {...file, id, resolve, reject};
      try {
        if (window.codexNativeFileAction) window.codexNativeFileAction(id);
        else location.assign("/mobile/file-action?id=" + id);
      } catch (error) {
        pending = null;
        reject(error);
      }
    });
  }
  window.supportsCodexDownload = !navigator.userAgent.includes("CustomCodexWeb/") || navigator.userAgent.includes("CustomCodexDownload/1");
  window.customCodexDownload = async (name, mime, path, size) => {
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || url.pathname !== "/v1/chat-file" || !url.search ||
        !Number.isSafeInteger(size) || size < 0 || size > 10 * 1024 ** 3) throw new Error("Invalid chat download.");
    if (navigator.userAgent.includes("CustomCodexWeb/"))
      return sendToAndroid({name, mime, url:url.href, size, preview:false});
    const link = document.createElement("a");
    link.href = url.href;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };
  window.customCodexFile = async (name, mime, bytes, preview) => {
    if (navigator.userAgent.includes("CustomCodexWeb/"))
      return sendToAndroid({name, mime, bytes, size:bytes.length, preview});
    const canDisplay = preview && /^(application\/pdf|(?:video|audio)\/[a-z0-9.+-]+)$/i.test(mime);
    const url = URL.createObjectURL(new Blob([bytes], {type: canDisplay ? mime : "application/octet-stream"}));
    const link = document.createElement("a");
    link.href = url;
    if (canDisplay) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link.download = name;
    }
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
})();
