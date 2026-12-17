import { build } from "esbuild";
import { mkdir, writeFile, copyFile, readFile, cp } from "node:fs/promises";
const out = process.env.CODEX_WEB_BUILD_DIRECTORY || "build/web";
await mkdir(out, { recursive: true });
const result = await build({
  entryPoints: ["index.web.jsx"],
  outdir: out,
  entryNames: "workspace-[hash]",
  metafile: true,
  bundle: true,
  plugins: [{
    name: "modal-focus-without-scrolling",
    setup(builder) {
      // RN Web 0.21 restores focus to the opener even if it is now outside the viewport.
      builder.onLoad({ filter: /react-native-web\/dist\/exports\/Modal\/ModalFocusTrap\.js$/ }, async ({ path }) => {
        const source = await readFile(path, "utf8");
        const restore = "UIManager.focus(lastFocusedElementOutsideTrap)";
        if (!source.includes(restore)) throw new Error("Review focus restoration after the React Native Web upgrade");
        return { contents: source.replace(restore, "lastFocusedElementOutsideTrap.focus({preventScroll:true})") };
      });
    },
  }],
  loader: { ".png": "dataurl", ".wav": "binary" },
  minify: true,
  alias: { "react-native": "react-native-web" },
  resolveExtensions: [".web.jsx", ".web.js", ".jsx", ".js", ".json"],
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"' },
});
const main = Object.keys(result.metafile.outputs)
  .find((name) => name.endsWith(".js"))
  .split("/")
  .pop();
for (const file of ["file_actions.js", "voice.js", "dictation.js", "runtime.js", "session.js"])
  await copyFile("build/android/" + file, out + "/" + file);
await cp("media/voice-previews", out + "/voice-previews", {recursive:true});
await copyFile("../flutter_client/android_web/src/main/res/drawable-nodpi/codex_mark.png", out + "/codex-mark.png");
await copyFile("web/favicon.ico", out + "/favicon.ico");
await writeFile(
  out + "/index.html",
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><title>Codex</title>
<link rel="icon" type="image/x-icon" href="/favicon.ico"><link rel="apple-touch-icon" href="/codex-mark.png">
<style>html,body,#root{height:100%;margin:0}html,body{overflow:clip;overscroll-behavior:none}#root{display:flex;flex-direction:column}*{box-sizing:border-box;overflow-anchor:none}
#boot{margin:auto;width:56px;height:56px}
@media(prefers-reduced-motion:no-preference){#boot{animation:boot-pulse 1.1s ease-in-out infinite}}
@keyframes boot-pulse{50%{transform:scale(.88)}}
</style></head>
<body><div id="root"><img id="boot" src="/codex-mark.png" alt="Loading Codex"></div><script src="/file_actions.js"></script><script src="/dictation.js"></script><script src="/voice.js"></script><script src="/runtime.js"></script><script src="/session.js"></script><script src="/${main}"></script></body></html>`,
);
