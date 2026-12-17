const { chromium } = require("playwright-core");
const fs = require("node:fs/promises"),
  path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const voiceTest = process.env.WORKSPACE_TEST_VOICE === "1";
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", ...(voiceTest ? ["--use-fake-device-for-media-stream"] : [])],
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 880 }, hasTouch: !!process.env.WORKSPACE_TEST_DRAWER }),
    errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack || e.message);
  });
  const dir = path.resolve(process.env.WORKSPACE_TEST_WEB_DIR || path.join(__dirname, "../build/web"));
  const apk = Buffer.from("signed package fixture");
  const apkHash = require("node:crypto").createHash("sha256").update(apk).digest("hex");
  await page.addInitScript(() => {
    const fetchResource = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetchResource(...args);
      if (!response.url.endsWith(".apk")) return response;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const middle = Math.floor(bytes.length / 2);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, middle));
          window.finishUpdateDownload = () => {
            controller.enqueue(bytes.slice(middle));
            controller.close();
          };
        }
      }));
    };
  });
  const clipboardPng = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGPUCO1hYGBgYGBgYoABABJ6AQ2KRyevAAAAAElFTkSuQmCC";
  let signed = false;
  let releaseLogin, releaseRead;
  const loginGate = new Promise(resolve => { releaseLogin = resolve; });
  const readGate = new Promise(resolve => { releaseRead = resolve; });
  let providerModels = [];
  let advertised = require("../package.json").version;
  const historyCode = "Hi from **Codex**\n\n```jsx\nconst greeting = 'hello';\n```\n\n```\ndef greet(name):\n    return name\n```" +
    "\n\n| Expression | How to use it |\n| :--- | :---: |\n| **self-reliance** · vocabulary | Preparing their own meals can help teenagers develop self-reliance. |\n| **manage a budget** | A `budget` example with an escaped \\| pipe. |";
  const externalUrl = "https://github.com/nulltogeek/custom-codex/pull/2";
  const plainUrl = "https://workspace-links.test/open";
  await page.context().route(url => [externalUrl, plainUrl].includes(url.href),
    route => route.fulfill({ contentType: "text/plain", body: "External link opened" }));
  const reportName = "گزارش #1 100%.pdf", reportPath = "/tmp/" + reportName;
  const reportBytes = Buffer.from("%PDF-1.7\nfixture");
  const binaryBytes = Buffer.from([0, 255, 17, 42]);
  const thread = {
    id: "a",
    name: "Sample conversation",
    status: { type: "idle" },
    projectId: "p",
    cwd: "/tmp/p",
  };
  const initialInput = { type: "text", text: "Initial request\n" + plainUrl };
  const earlier = { id: "earlier", status: "completed", items: [] };
  const attached = { type: "localImage", path: "/uploads/گزارش 100%.png" };
  const command = "git status --short";
  const history = [earlier, { id: "t", status: "completed", items: [
    { id: "first-input", type: "userMessage", content: [initialInput] },
    { id: "edit-input", type: "userMessage", content: [{ type: "text", text: "Original follow-up" }, attached] },
    { id: "cmd", type: "commandExecution", command, aggregatedOutput: "Sample output" },
    { id: "reply", type: "agentMessage", text: historyCode + "\n\nلینک [**مشاهدهٔ درخواست** مقیسه](" + externalUrl + ")" + '\n\n:codex-file-citation{path="' + reportPath + '" purpose="output"}\n\n[Archive](archive.custom)' },
  ] }];
  let staleEdit = true, reverted = false, editedTurns = 0, queuedSteers = 0;
  let createdProject;
  let activeDesktopQuestion = false, desktopApprovalWaiting = false, verifiedDesktopAnswer = false;
  const otherApprovalChat = "approval-outside-project";
  const questionThread = "11111111-1111-4111-8111-111111111111";
  const calls = [];
  const inboxItem = {id:"outside-recent", title:"Completed report", time:1700000000000, serial:12, unread:1};
  let peer, sequence = 0, reconnectGate, uploadGate, replayCompletion = false;
  const event = (method,params) => peer.send(JSON.stringify({type:'event',epoch:'test',sequence:++sequence,message:{method,params}}));
  // Chromium's download manager can issue requests outside page interception.
  const fileServer = require("node:http").createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const sources = [[reportPath, reportName, reportBytes], ["archive.custom", "archive.custom", binaryBytes]];
    const file = sources.find(([source]) => require("node:crypto").createHash("sha256").update(source).digest("hex") === url.searchParams.get("file"));
    if (!signed || req.method !== "GET" || url.pathname !== "/v1/chat-file" || !file ||
        url.searchParams.get("threadId") !== "a" || url.searchParams.get("turnId") !== "t" || url.searchParams.get("itemId") !== "reply") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {"Content-Type":"application/octet-stream", "Content-Length":file[2].length,
      "Content-Disposition":"attachment; filename*=UTF-8''" + encodeURIComponent(file[1])}).end(file[2]);
  });
  await new Promise(resolve => fileServer.listen(0, "127.0.0.1", resolve));
  fileServer.unref();
  const fixtureOrigin = "http://127.0.0.1:" + fileServer.address().port;
  await page.route(fixtureOrigin + "/**", async (route) => {
    const u = new URL(route.request().url()),
      p = u.pathname;
    if (p === "/downloads/web.json") return route.fulfill({ json: {
      applicationId: "dev.nulltogeek.codexremote.web", versionName: advertised, sha256: apkHash, size: apk.length,
    }});
    if (p === "/downloads/" + apkHash + ".apk") return route.fulfill({body: apk});
    if (p.startsWith("/v1/")) {
      const response = (data, status = 200) =>
        route.fulfill({ status, json: data });
      if (p === "/v1/browser/login") {
        await loginGate;
        signed = true;
        return response({ user: { id: "1", username: "reader" } });
      }
      if (p === "/v1/browser/logout") {
        signed = false;
        return response({});
      }
      if (!signed) return response({ error: "Sign in" }, 401);
      if (p === "/v1/host")
        return response({
          user: { id: "1", username: "reader" },
          capabilities: {
            providerModels: true, projectFiles: true, realtimeVoice: voiceTest, realtimeVoices: voiceTest ? ["cove", "maple"] : [],
            inPlaceMessageEdits: true,
            ...(activeDesktopQuestion && {desktopDirectFollowups:true, clientMessageReceipts:true}),
            accessModes: ["host", "ask", "auto-review", "read-only"],
          },
        });
      if (p === "/v1/provider-models") return response({data:providerModels});
      if (p === "/v1/projects")
        return response({
          projects: [
            { id: "p", name: "Sample project", rootPaths: ["/tmp/p"] },
            { id: "another", name: "Another project", rootPaths: [] },
            ...(createdProject ? [createdProject] : []),
          ],
          assignments: { a: "p", "off-catalogue": "another" },
        });
      if (p === "/v1/history") return response({ data: [
        thread, {...thread, id:"b", name:"Another conversation"},
        ...Array.from({length:8}, (_, i) => ({...thread, id:"older-" + i, name:"Older chat " + i})),
      ] });
      if (p === "/v1/chat-file-info") {
        const args = route.request().postDataJSON();
        assert.equal(args.threadId, "a");
        assert.equal(args.itemId, "reply");
        assert.equal(args.turnId, "t");
        assert([reportPath, "archive.custom"].includes(args.source));
        const file = require("node:crypto").createHash("sha256").update(args.source).digest("hex");
        const query = new URLSearchParams({threadId:"a",turnId:"t",itemId:"reply",file});
        return response({size:args.source === reportPath ? reportBytes.length : binaryBytes.length, url:"/v1/chat-file?" + query});
      }
      if (p === "/v1/chat-file") {
        assert.equal(route.request().method(), "GET");
        return route.continue();
      }
      if (p === "/v1/attachments") {
        if (uploadGate) await uploadGate;
        if (route.request().headers()["x-file-name"] === "large.bin") {
          const bytes = route.request().postDataBuffer();
          assert.equal(bytes.length, 9 * 1024 * 1024);
          assert.equal(bytes[bytes.length - 1], 0x61);
          return response({id:"large",name:"large.bin",mimeType:"application/octet-stream",
            input:{type:"text",text:"Attached file: large.bin"}},201);
        }
        if (route.request().headers()["content-type"] === "image/png") {
          assert.equal(route.request().postDataBuffer().subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
          return response({id:"pasted",name:"clipboard.png",mimeType:"image/png",input:{type:"localImage",path:"/uploads/clipboard.png"}},201);
        }
        assert.equal(route.request().postDataBuffer().toString(), "Attachment content");
        return response({id:"file",name:"sample.txt",mimeType:"text/plain",input:{type:"text",text:"Attachment content"}},201);
      }
      if (p === "/v1/files") {
        const b = route.request().postDataJSON();
        calls.push(b.action);
        if (b.action === "list")
          return response({
            entries: [{ name: "readme.txt", path: "readme.txt", kind: "file" }],
          });
        if (b.action === "read") {
          await readGate;
          return response({
            content: "Sample file",
            writable: true,
            revision: "r1",
          });
        }
        if (b.action === "write") {
          assert.equal(b.revision, "r1");
          return response({ revision: "r2" });
        }
      }
      return response({});
    }
    const f = p === "/" ? "index.html" : p.slice(1);
    try {
      return await route.fulfill({
        body: await fs.readFile(path.join(dir, f)),
        contentType: {
          ".html": "text/html",
          ".png": "image/png",
          ".ico": "image/x-icon",
          ".mp3": "audio/mpeg",
          ".js": "application/javascript",
        }[path.extname(f)],
      });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.routeWebSocket("**/v1/rpc", (ws) =>
    ws.onMessage(async (raw) => {
      peer=ws;
      const { id, method, params } = JSON.parse(raw);
      if (!id) return;
      calls.push(method);
      if (method === "initialize" && reconnectGate) await reconnectGate;
      let result =
        {
          "bridge/subscribe": {
            epoch: "test",
            sequence: replayCompletion ? sequence + 1 : sequence,
            replayGap: !replayCompletion,
            inbox:{items:[inboxItem], unread:inboxItem.unread, next:null},
            pendingRequests: [],
          },
          "model/list": { data: [
            { id: "test", displayName: "Test model", defaultReasoningEffort:"medium", supportedReasoningEfforts: ["low","medium","high"].map(reasoningEffort => ({reasoningEffort})) },
            { id: "other", displayName: "Other model" },
          ] },
          "thread/loaded/list": { data: [] },
          "thread/read": {
            thread: { ...thread, id: params?.threadId, turns: history,
              ...(params?.threadId === "a" && {historyMode:"paginated"}),
              ...(activeDesktopQuestion && params?.threadId === questionThread && {
                status:{type:"active", activeFlags:desktopApprovalWaiting ? ["waitingOnApproval"] : []},
              }),
            },
          },
          "thread/turns/list": {
            data: (params?.threadId === "a" && reverted) || params?.threadId === "edited" ? [earlier] : history.slice().reverse(),
          },
          "thread/fork": { thread: { ...thread, id: "edited" } },
          "thread/start": {
            thread: { ...thread, id: "new", status: { type: "idle" } },
          },
          "turn/start": { turn: { id: "turn1" } },
        }[method] || {};
      if (method === "project/create") {
        assert.match(params.idempotencyKey, /^[0-9a-f-]{36}$/);
        assert.equal(params.name, "Project from sidebar");
        assert.deepEqual(params.roots, []);
        createdProject = {id:"new-project",name:params.name,rootPaths:[],roots:[]};
        result = {project:createdProject};
      }
      if (method === "thread/revert") {
        assert.deepEqual(params, {threadId:"a",beforeTurnId:"t",expectedLastTurnId:"t"});
        if (staleEdit) {
          ws.send(JSON.stringify({id,error:{code:-32602,message:"The chat changed. Refresh it before editing."}}));
          return;
        }
        reverted = true;
        result = {thread:{...thread,historyMode:"paginated"}};
        event("thread/reverted",{threadId:"a"});
      }
      if (voiceTest && method === "bridge/voiceStart") {
        assert.equal(params.threadId, "new");
        assert.equal(params.voice, "maple");
        result = await require("./liveVoice.cjs").answer(page, params.sdp);
      }
      if (method === "turn/start" && params.threadId === "a" && reverted) {
        editedTurns++;
        assert.equal(params.model, "other");
        assert.deepEqual(params.input, [
          initialInput, { type: "text", text: "Revised follow-up" }, attached,
        ]);
      } else if (method === "turn/start" && params.threadId === "edited") {
        assert.deepEqual(params.input, [initialInput, {type:"text",text:"Revise older chat"}, attached]);
      } else if (method === "turn/start" && params.threadId === questionThread) {
        assert.equal(activeDesktopQuestion, true);
        assert.equal(verifiedDesktopAnswer, false);
        assert.deepEqual(params.input, [{type:"text", text:"Which format?\nPDF"}]);
        assert.match(params.clientUserMessageId, /^[0-9a-f-]{36}$/);
        verifiedDesktopAnswer = true;
      } else if (method === "turn/start") {
        assert.equal(params.model, "test");
        assert.equal(params.effort, "high");
        assert.equal(params.accessMode, "host");
        assert.equal(params.input[0].text, "Test\nmessage");
        assert.deepEqual(params.input[1], {type:"localImage",path:"/uploads/clipboard.png"});
      }
      if (method === "thread/archive") assert.equal(params.threadId, "b");
      if (method === "turn/steer") {
        assert.equal(params.threadId, "new");
        assert.equal(params.expectedTurnId, "turn1");
        assert.equal(params.input[0].text, "Second queued prompt");
        if (++queuedSteers === 1) {
          ws.send(JSON.stringify({id, error:{code:-32602, message:"Steer rejected in fixture"}}));
          return;
        }
      }
      ws.send(JSON.stringify({ id, result }));
      if (method === "bridge/subscribe" && replayCompletion) {
        replayCompletion = false;
        event("turn/completed", {threadId:"background-chat",turn:{id:"missed",status:"completed"}});
      }
      if (method === "bridge/readInbox") {
        assert.equal(params.threadId, inboxItem.id);
        assert.equal(params.serial, inboxItem.serial);
        inboxItem.unread = 0;
        event("bridge/inboxChanged", {item:inboxItem, unread:0});
      }
      if (method === 'turn/interrupt') {
        assert.deepEqual(params, {threadId:'new', turnId:'turn1'});
        event('turn/completed',{threadId:'new',turn:{id:'turn1',status:'interrupted'}});
      }
      if(method==='bridge/respond'){
        assert.deepEqual(params.result, {answers:{choice:{answers:['One']}}});
        event('bridge/requestResolved',{requestId:params.requestId});
      }
    }),
  );
  try {
    await page.goto(fixtureOrigin);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const checkBrandMark = () => page.waitForFunction(() =>
      Array.from(document.images).some(img =>
        img.src.endsWith("/codex-mark.png") && img.complete && img.naturalWidth > 0
      )
    );
    await checkBrandMark();
    assert.equal(await page.title(), "Codex");
    const icon = await page.locator('link[rel="icon"]').getAttribute("href");
    assert.equal(icon, "/favicon.ico");
    const iconBytes = await fs.readFile(path.join(dir, icon));
    assert.equal(iconBytes.readUInt16LE(2), 1);
    await page.getByLabel("Username", { exact: true }).fill("reader");
    await page.getByLabel("Password", { exact: true }).fill("demo");
    await button("Sign in").click();
    const connecting = page.getByRole("progressbar", {name: "Connecting"});
    await connecting.waitFor();
    releaseLogin();
    await connecting.waitFor({state: "detached"});
    await button("Open navigation").click();
    await checkBrandMark();
    if (process.env.WORKSPACE_TEST_DRAWER) {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type,x,y) => cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x == null ? [] : [{x,y}]});
      // Cross the desktop width breakpoint with the touch drawer already open.
      const drawer = page.getByTestId("mobile-sidebar");
      await page.setViewportSize({width:360, height:900});
      await page.waitForFunction(() => document.querySelector('[data-testid="mobile-sidebar"]').offsetWidth === 310);
      await page.setViewportSize({width:900, height:360});
      await drawer.getByRole("button", {name:"Artifacts", exact:true}).waitFor();
      await drawer.getByRole("button", {name:"New chat", exact:true}).waitFor();
      assert.equal(await drawer.evaluate(el => el.offsetWidth), 310);
      await button("Close navigation").click();
      await drawer.waitFor({state:"detached"});
      await page.setViewportSize({width:420, height:1000});
      await page.setViewportSize({width:1000, height:420});
      assert.equal(await drawer.count(), 0);
      await button("Open navigation").click();
      await page.setViewportSize({width:420, height:880});
      await button("Artifacts").click();
      await button("Open navigation").click();
      await button("Code").click();
      await page.getByText("Project files",{exact:true}).waitFor();
      await button("Open navigation").click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left > 339);
      // A left drag on a recent chat should only move the drawer, even after a pause.
      const recentChat = drawer.getByRole("button", {name:"Sample conversation", exact:true});
      const row = await recentChat.boundingBox();
      const x = Math.round(row.x + row.width / 2), y = Math.round(row.y + row.height / 2);
      const pane = page.getByTestId("workspace-pane");
      const left = () => pane.evaluate(el => el.getBoundingClientRect().left);
      const width = await left();
      await touch("touchStart",x,y);
      await touch("touchMove",x-15,y);await touch("touchMove",x-48,y);
      await page.waitForTimeout(180);
      assert(Math.abs(await left() - (width - 48)) < 4);
      await touch("touchEnd");
      await page.waitForFunction(w => Math.abs(document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left - w) < 1,width);
      await touch("touchStart",220,420);
      await touch("touchMove",195,420);await touch("touchMove",100,420);
      await page.waitForFunction(() => {
        const x = document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left;
        return x > 135 && x < 335;
      },null,{timeout:3000});
      await touch("touchMove",15,420);
      // Sample the release from a partially closed position, as it appears on screen.
      await pane.evaluate(el => {
        window.drawerRelease = new Promise(resolve => {
          window.addEventListener("touchend", () => {
            const start = performance.now();
            const frames = [];
            function sample() {
              const x = el.getBoundingClientRect().left;
              frames.push(x);
              if (x > 2 && performance.now() - start < 1000) requestAnimationFrame(sample);
              else resolve({duration:performance.now()-start, frames});
            }
            requestAnimationFrame(sample);
          }, {once:true, capture:true});
        });
      });
      await touch("touchEnd");
      const release = await page.evaluate(() => window.drawerRelease);
      assert(release.duration >= 100 && release.frames.filter(x => x > 2).length >= 3,
        "The remaining drawer should slide away visibly after release: " + JSON.stringify(release));
      await page.waitForFunction(()=>document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left===0);
      // Follow a single finger back immediately after it traverses the full drawer.
      async function checkReversal(start, pastEnd, back, expected) {
        await touch("touchStart",start,680);
        await touch("touchMove",(start+pastEnd)/2,680);
        await touch("touchMove",pastEnd,680);
        const at = x => page.waitForFunction(target => Math.abs(
          document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left - target) <= 2, x, {timeout:3000});
        await at(pastEnd > start ? width : 0);
        await touch("touchMove",back,680);
        await at(expected);
        await page.evaluate(() => receiveWorkspaceState(JSON.stringify({...workspaceSnapshot})));
        await pane.evaluate(async (el, expected) => {
          for (let i = 0; i < 5; i++) {
            await new Promise(requestAnimationFrame);
            const paneX = el.getBoundingClientRect().left;
            const drawerRight = document.querySelector('[data-testid="mobile-sidebar"]').getBoundingClientRect().right;
            if (Math.abs(paneX - expected) > 3 || Math.abs(drawerRight - paneX) > 1)
              throw Error("Drawer lost the finger on reversal: " + JSON.stringify({expected,paneX,drawerRight}));
          }
        }, expected);
        await touch("touchEnd");
      }
      await checkReversal(12,405,375,width-30);
      await page.waitForFunction(w => document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left >= w-1,width);
      await checkReversal(405,12,42,30);
      await drawer.waitFor({state:"detached"});
      // Catch the closing drawer, hold it, then pull it back open.
      await button("Open navigation").click();
      await page.waitForFunction(w => document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left >= w-1,width);
      const grip = await drawer.getByRole("button", {name:"Reorder Sample conversation", exact:true}).boundingBox();
      const gripX = grip.x + grip.width / 2, gripY = grip.y + grip.height / 2;
      await touch("touchStart",gripX,gripY);
      await touch("touchMove",gripX-70,gripY);await touch("touchMove",gripX-180,gripY);await touch("touchEnd");
      await touch("touchStart",125,680);
      const caught = await left();
      await page.waitForTimeout(250);
      const held = await left();
      assert(caught > 2 && caught < width-2 && Math.abs(held-caught) <= 2, "Touching the moving drawer should hold it in place: " + JSON.stringify({caught,held}));
      await touch("touchMove",150,680);await touch("touchMove",350,680);await touch("touchEnd");
      await button("Close navigation").click();
      await drawer.waitFor({state:"detached"});
      await touch("touchStart",190,420);
      await touch("touchMove",220,420);await touch("touchMove",325,420);
      await page.waitForFunction(() => {
        const x = document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left;
        return x > 50 && x < 225;
      },null,{timeout:3000});
      await touch("touchMove",404,420);await touch("touchEnd");
      await button("Close navigation").waitFor();
      await page.keyboard.press("Escape");
      await button("Open navigation").waitFor();
      async function swipeOpen() {
        await drawer.waitFor({state:"detached"});
        await touch("touchStart",200,700);
        for (const x of [230,280,340,410]) await touch("touchMove",x,700);
        await touch("touchEnd");
        await button("Close navigation").waitFor();
      }
      await swipeOpen();
      await button("New chat").click();
      await page.getByRole("heading", {name:"What would you like to build?"}).waitFor();
      await swipeOpen();
      await button("Settings").click();
      await drawer.waitFor({state:"detached"});
      await touch("touchStart",200,700);
      await touch("touchMove",205,620);await touch("touchMove",210,490);await touch("touchEnd");
      assert.equal(await drawer.count(), 0);
      await swipeOpen();
      await button("Code").click();
      await button("Sample project").click();
      releaseRead();
      await button("readme.txt").click();
      const contents = page.getByLabel("File contents");
      await contents.fill("Keep this draft");
      const field = await contents.boundingBox(), fieldY = field.y + field.height / 2;
      await touch("touchStart",130,fieldY);
      await touch("touchMove",210,fieldY);await touch("touchMove",345,fieldY);await touch("touchEnd");
      assert.equal(await drawer.count(), 0);
      await swipeOpen();
      await button("Artifacts").click();
      await button("Close").click();
      assert.equal(await contents.inputValue(), "Keep this draft");
      await swipeOpen();
      await button("Artifacts").click();
      await button("Discard edits").click();
      await page.getByText("Chat artifacts", {exact:true}).waitFor();
      assert.deepEqual(errors, []);
      await cdp.detach();
      console.log("PASS mobile drawer gestures and destinations");
      return;
    }
    if (voiceTest) {
      await require("./liveVoice.cjs").run(page, button);
      await page.waitForFunction(() => !workspaceSnapshot.voicePhase);
      assert.deepEqual(errors, []);
      assert.equal(calls.filter(method => method === "turn/start").length, 0);
      assert.equal(calls.filter(method => method === "bridge/voiceStart").length, 1);
      console.log("PASS full-duplex WebRTC audio, draft preservation and microphone release");
      return;
    }
    const updateButton = button("App updates");
    await page.waitForTimeout(170);
    const settingsBounds = await button("Settings").boundingBox();
    assert(settingsBounds && settingsBounds.y > 700 && settingsBounds.y + settingsBounds.height <= 880);
    const bounds = await updateButton.boundingBox();
    assert(bounds && bounds.x > settingsBounds.x && bounds.x + bounds.width < 340);
    const projects = button("Projects");
    const recent = button("Recent chats");
    const projectRow = button("Sample project");
    const recentRow = recent.locator("..").getByRole("button", {name: "Sample conversation", exact: true});
    const runningProject = button("Sample project, Working");
    const unreadProject = button("Sample project, New response");
    const otherProject = button("Another project");
    await projectRow.waitFor();
    await recentRow.waitFor();
    assert.equal(await projectRow.getByTestId("chat-working-indicator").count(), 0);
    assert.equal(await recentRow.getByTestId("chat-working-indicator").count(), 0);
    event("turn/started", {threadId:"off-catalogue", turn:{id:"off-catalogue-turn", status:"inProgress"}});
    await button("Another project, Working").getByTestId("chat-working-indicator").waitFor();
    await projectRow.waitFor();
    event("turn/completed", {threadId:"off-catalogue", turn:{id:"off-catalogue-turn", status:"completed"}});
    await otherProject.waitFor();
    event("turn/started", {threadId:"a", turn:{id:"sidebar-turn", status:"inProgress"}});
    const liveRow = recent.locator("..").getByRole("button", {name: "Sample conversation, Working", exact: true});
    await liveRow.getByTestId("chat-working-indicator").waitFor();
    assert.equal(await liveRow.getAttribute("aria-busy"), "true");
    await runningProject.getByTestId("chat-working-indicator").waitFor();
    assert.equal(await runningProject.getAttribute("aria-busy"), "true");
    const unreadEntry = {...inboxItem, id:"a", serial:inboxItem.serial + 1};
    event("bridge/inboxChanged", {item:unreadEntry, unread:inboxItem.unread + 1});
    await page.waitForFunction(() => workspaceSnapshot.recent.find(chat => chat.id === "a")?.unread);
    assert.equal(await liveRow.getByTestId("chat-unread-indicator").count(), 0);
    assert.equal(await runningProject.getByTestId("chat-unread-indicator").count(), 0);
    await runningProject.click();
    const activeProjectChat = button("Sample conversation, Working");
    await activeProjectChat.getByTestId("chat-working-indicator").waitFor();
    await activeProjectChat.getByText("Working", {exact: true}).waitFor();
    assert.equal(await activeProjectChat.getByTestId("chat-unread-indicator").count(), 0);
    event("turn/completed", {threadId:"a", turn:{id:"sidebar-turn", status:"completed"}});
    const unreadProjectChat = button("Sample conversation, New response");
    await unreadProjectChat.getByTestId("chat-unread-indicator").waitFor();
    assert.equal(await unreadProjectChat.getByTestId("chat-working-indicator").count(), 0);
    await button("Open navigation").click();
    await unreadProject.getByTestId("chat-unread-indicator").waitFor();
    assert.equal(await unreadProject.getByTestId("chat-working-indicator").count(), 0);
    await recent.locator("..").getByRole("button", {name: "Sample conversation, New response", exact: true})
      .getByTestId("chat-unread-indicator").waitFor();
    event("bridge/inboxChanged", {removed:"a", unread:inboxItem.unread});
    await projectRow.waitFor();
    await recentRow.waitFor();
    assert.equal(await recentRow.getByTestId("chat-unread-indicator").count(), 0);
    assert.equal(await projects.getAttribute("aria-expanded"), "true");
    await projects.click();
    await projectRow.waitFor({state: "detached"});
    await recentRow.waitFor();
    await recent.click();
    await recentRow.waitFor({state: "detached"});
    assert.equal(await projects.getAttribute("aria-expanded"), "false");
    assert.equal(await recent.getAttribute("aria-expanded"), "false");
    await button("All chats").waitFor();
    await button("Archived").waitFor();
    await button("Close navigation").click();
    await button("Open navigation").click();
    assert.equal(await recent.getAttribute("aria-expanded"), "false");
    await projects.focus();
    await projects.press("Enter");
    await projectRow.waitFor();
    await updateButton.click();
    await button("Download " + advertised).click();
    const progress = page.getByRole("progressbar", { name: "APK download" });
    await page.getByText("50% downloaded").waitFor();
    assert.equal(await progress.getAttribute("aria-valuenow"), "50");
    assert.equal(await progress.locator('..').locator('img[src$="/codex-mark.png"]').count(), 1);
    const downloaded = page.waitForEvent("download");
    await page.evaluate(() => window.finishUpdateDownload());
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), "Custom-Codex-" + advertised + ".apk");
    assert.deepEqual(await fs.readFile(await file.path()), apk);
    await button("Close").click();
    await page.setViewportSize({width: 1200, height: 880});
    assert.equal(await recent.getAttribute("aria-expanded"), "false");
    await projectRow.waitFor();
    await button("Artifacts").waitFor();
    await button("Code").waitFor();
    const resizeHandle = page.getByLabel("Resize sidebar", {exact:true});
    assert.equal(await resizeHandle.count(), 0);
    const pane = page.getByTestId("workspace-pane");
    const desktopWidth = (await pane.boundingBox()).x;
    assert.equal(desktopWidth, 224);
    const secondProject = button("Another project");
    const firstBox = await projectRow.boundingBox(), secondBox = await secondProject.boundingBox();
    await page.mouse.move(firstBox.x + 45, firstBox.y + firstBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(500);
    await page.mouse.move(firstBox.x + 45, secondBox.y + secondBox.height / 2, {steps:5});
    await page.mouse.up();
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.projects?.[0] === "another");
    assert((await projectRow.boundingBox()).y > (await secondProject.boundingBox()).y);
    await page.mouse.move(desktopWidth - 3, 250);
    await page.mouse.down();
    await page.mouse.move(desktopWidth + 98, 250, {steps:7});
    await page.mouse.up();
    assert.equal((await pane.boundingBox()).x, desktopWidth);
    await recent.press("Space");
    await recentRow.waitFor();
    await recentRow.focus();
    await recentRow.press("Alt+ArrowDown");
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.recent?.[0] === "b");
    // The section renders optimistically, before its IndexedDB write completes.
    await page.evaluate(() => {
      const dispatch = window.codexDispatch;
      window.codexDispatch = (op, params) => {
        const result = dispatch(op, params);
        if (op === "toggleSidebarSection") window.sectionSaved = result;
        return result;
      };
    });
    await projects.click();
    await projectRow.waitFor({state: "detached"});
    await page.evaluate(() => window.sectionSaved);
    await page.reload();
    await page.getByRole("button", {name: "Projects", exact: true, expanded: false}).waitFor();
    await recentRow.waitFor();
    await projects.click();
    await projectRow.waitFor();
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.recent?.[0] === "b");
    assert.equal((await pane.boundingBox()).x, desktopWidth);
    assert((await projectRow.boundingBox()).y > (await secondProject.boundingBox()).y);
    await projectRow.focus();
    await projectRow.press("Alt+ArrowUp");
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.projects?.[0] === "p");
    await button("Settings").click();
    await page.getByText("Appearance", {exact: true}).waitFor();
    async function setDefault(title, before, after) {
      await button(title + " default, " + before).click();
      await button(after).click();
      await button(title + " default, " + after).waitFor();
    }
    providerModels = [{id:"new-astra", displayName:"New Astra", supportedReasoningEfforts:[{reasoningEffort:"high"}]}];
    await setDefault("Model", "Server default", "New Astra");
    await setDefault("Model", "New Astra", "Test model");
    await setDefault("Reasoning", "Model default", "High");
    await setDefault("Model", "Test model", "Other model");
    await button("Reasoning default, Model default").waitFor();
    await setDefault("Model", "Other model", "Test model");
    await setDefault("Reasoning", "Model default", "High");
    await button("Access default, Host policy").click();
    assert.equal(await button("Full access").count(), 0);
    await button("Read only").click();
    await button("Access default, Read only").waitFor();
    await updateButton.click();
    await button("Download " + advertised).waitFor();
    await button("Close").click();
    await page.setViewportSize({width: 420, height: 880});
    await button("Open navigation").click();
    const cdp = await page.context().newCDPSession(page);
    async function touchDrag(locator, dx, dy, hold) {
      const box = await locator.boundingBox(), x = box.x+box.width/2, y = box.y+box.height/2;
      const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", {type,touchPoints:points});
      await touch("touchStart", [{x,y}]);
      await page.waitForTimeout(hold);
      for (let i=1; i<=5; i++) await touch("touchMove", [{x:x+dx*i/5, y:y+dy*i/5}]);
      await touch("touchEnd", []);
    }
    await page.waitForFunction(() => document.querySelector('[data-testid="workspace-pane"]').getBoundingClientRect().left === 340);
    assert.equal(await resizeHandle.count(), 0);
    await touchDrag(projectRow, 0, 44, 500);
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.projects?.[0] === "another");
    // The dotted grip must work immediately, including when the list overflows.
    await page.setViewportSize({width:420, height:510});
    const chatGrip = button("Reorder Sample conversation");
    await recentRow.scrollIntoViewIfNeeded();
    const scrollOffset = row => {
      let node = row.parentElement;
      while (node && getComputedStyle(node).overflowY !== "auto" && getComputedStyle(node).overflowY !== "scroll")
        node = node.parentElement;
      return node?.scrollTop;
    };
    const startScroll = await recentRow.evaluate(scrollOffset);
    await touchDrag(recentRow, 0, -65, 15);
    assert(await recentRow.evaluate(scrollOffset) > startScroll, "Swiping a name scrolls the sidebar");
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.recent?.[0] === "b");
    await chatGrip.scrollIntoViewIfNeeded();
    await touchDrag(chatGrip, 0, -44, 20);
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.recent?.[0] === "a", null, {timeout:4000});
    await page.setViewportSize({width:420, height:880});
    await chatGrip.click();
    await button("Move down").click();
    await page.waitForFunction(() => workspaceSnapshot.sidebarLayout.recent?.[0] === "b");
    await secondProject.click();
    await page.waitForFunction(() => workspaceSnapshot.projectId === "another");
    await button("Open navigation").click();
    await recentRow.click();
    await page.waitForFunction(() => workspaceSnapshot.selected?.id === "a");
    await button("Open navigation").click();
    await cdp.detach();
    await button("Search chats").click();
    await page.getByLabel("Search chats or projects").fill("Sample");
    await button("Sample conversation").click();
    await page.getByText("Hi from", { exact: false }).first().waitFor();
    await page.waitForFunction(() => workspaceSnapshot.canModel && workspaceSnapshot.selected?.id === "a");
    assert.deepEqual(await page.evaluate(() => [workspaceSnapshot.model, workspaceSnapshot.effort, workspaceSnapshot.access]), ["", "", "host"]);
    for (const [label, url] of [["مشاهدهٔ درخواست مقیسه", externalUrl], [plainUrl, plainUrl]]) {
      const link = page.getByRole("link", { name: label, exact: true });
      assert.equal(await link.getAttribute("href"), url);
      assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
      const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      await popup.waitForURL(url);
      assert.equal(await popup.evaluate(() => window.opener), null);
      await popup.close();
    }
    const [inlineFile] = await Promise.all([page.waitForEvent("download"), button("Download Archive").click()]);
    assert.equal(inlineFile.suggestedFilename(), "archive.custom");
    assert.deepEqual(await fs.readFile(await inlineFile.path()), binaryBytes);
    for (const [filename, source, expected] of [[reportName, reportPath, reportBytes], ["archive.custom", "archive.custom", binaryBytes]]) {
      const link = page.getByRole("link", {name:"Download " + filename, exact:true});
      await link.waitFor();
      const url = new URL(await link.getAttribute("href"), page.url());
      assert.equal(url.searchParams.get("file"), require("node:crypto").createHash("sha256").update(source).digest("hex"));
      assert.equal(url.searchParams.get("itemId"), "reply");
      const [saved] = await Promise.all([page.waitForEvent("download"), link.click()]);
      assert.equal(saved.suggestedFilename(), filename);
      assert.deepEqual(await fs.readFile(await saved.path()), expected);
    }
    assert.equal(await page.getByText(/:codex-file-citation/).count(), 0);
    // Return from the picker after the socket closes and finish HTTP after history reloads.
    let reconnect, finishUpload;
    reconnectGate = new Promise(resolve => { reconnect = resolve; });
    uploadGate = new Promise(resolve => { finishUpload = resolve; });
    await button("Attach a file").click();
    const pendingFilePicker = page.waitForEvent("filechooser");
    await button("Files").last().click();
    const filePicker = await pendingFilePicker;
    peer.close({code: 1001, reason: "Reconnecting"});
    await page.waitForFunction(() => !workspaceSnapshot.connected);
    await filePicker.setFiles({name:"sample.txt", mimeType:"text/plain", buffer:Buffer.from("Attachment content")});
    await page.waitForFunction(() => workspaceSnapshot.uploading);
    const uploadProgress = page.getByRole("progressbar", { name:"Uploading attachment" });
    await uploadProgress.waitFor();
    await uploadProgress.getByText("sample.txt").waitFor();
    reconnect();
    await page.waitForFunction(() => workspaceSnapshot.connected && !workspaceSnapshot.reading);
    finishUpload();
    await uploadProgress.waitFor({state:"hidden"});
    await button("Remove sample.txt").click();
    assert.equal(await page.getByText("Open a connected chat to attach an image.", {exact:true}).count(), 0);
    const table = page.getByRole("table");
    for (const width of [1100, 360]) {
      await page.setViewportSize({width, height:880});
      const header = table.getByRole("columnheader", {name:"How to use it"});
      const example = table.getByRole("cell", {name:/Preparing their own meals/});
      const term = table.getByText("self-reliance", {exact:true});
      // Measure all three cells in one layout frame during responsive resizing.
      const cells = await Promise.all([header.elementHandle(), example.elementHandle(), term.elementHandle()]);
      const [h, e, t] = await page.evaluate(nodes => nodes.map(node => {
        const {x, y, height} = node.getBoundingClientRect();
        return {x, y, height};
      }), cells);
      assert(Math.abs(h.x - e.x) < 2 && t.x < e.x && e.y > h.y);
      assert.equal(await term.evaluate(el => getComputedStyle(el).fontWeight), "700");
      assert(await example.getByText(/Preparing their own meals/).evaluate(el => getComputedStyle(el.parentElement).textAlign === "center"));
      assert(!(await table.innerText()).includes("**"));
      assert((await table.innerText()).includes("pipe."));
      if (width === 360) assert(e.height > h.height);
    }
    await page.setViewportSize({width:420, height:880});
    for (const token of ["const", "def"]) {
      const color = await page.getByText(token, {exact:true}).evaluate(el => getComputedStyle(el).color);
      assert.equal(color, "rgb(217, 169, 252)");
    }
    await button("Options").click();
    const slider = page.getByRole("slider", {name:"Reasoning effort",exact:true});
    const selectedOptions = button("Options").filter({hasText:"Test model"}).filter({hasText:"High"});
    await page.getByRole("button", {name: /^Model, /}).click();
    await button("New Astra").waitFor();
    await button("Test model").click();
    await button("Reset reasoning effort").click();
    await page.waitForFunction(() => workspaceSnapshot.effort === "");
    const boundsSlider = await slider.boundingBox();
    await page.mouse.move(boundsSlider.x + 14, boundsSlider.y + boundsSlider.height / 2);
    await page.mouse.down();
    await page.mouse.move(boundsSlider.x + boundsSlider.width - 14, boundsSlider.y + boundsSlider.height / 2, {steps:6});
    await page.mouse.up();
    await page.waitForFunction(() => workspaceSnapshot.effort === "high");
    await slider.focus();
    await slider.press("End");
    await page.waitForFunction(() => workspaceSnapshot.effort === "high");
    await button("Close").click();
    await selectedOptions.waitFor();
    await button("Options").click();
    await page.getByRole("button", {name: /^Model, /}).click();
    await button("Other model").click();
    await button("Close").click();
    await page.getByText("Other model", {exact:true}).waitFor();
    await selectedOptions.waitFor({state:"detached"});
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {origin:fixtureOrigin});
    const userText = page.getByText("Original follow-up", {exact: true});
    await userText.dblclick({position:{x:10,y:10}});
    assert.equal(await page.evaluate(() => getSelection().toString()), "Original");
    const copyOwn = button("Copy message").last();
    assert.equal(await copyOwn.innerText(), "");
    await copyOwn.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Original follow-up");
    assert.equal(await button("Copy answer").first().innerText(), "");
    for (const [label, expected] of [["Copy code", "const greeting = 'hello';"], ["Copy answer", history[1].items.find(item => item.id === "reply").text]]) {
      await button(label).first().click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
    }
    assert.equal(await page.getByText("Sample output", {exact:true}).count(), 0);
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "false");
    assert.equal(await button("Command · " + command).count(), 0);
    await button("Execution details").click();
    await button("Command · " + command).click();
    await button("Copy command").click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command);
    await page.getByText("Sample output", {exact:true}).waitFor();
    await button("Close").click();
    await page.getByLabel("Message Codex").fill("Unsent original draft");
    const editFollowUp = () => button("Edit message").last().click();
    await editFollowUp();
    const editor = page.getByLabel("Edited message");
    assert.equal(await editor.inputValue(), "Original follow-up");
    await editor.fill("Discard this change");
    await button("Remove گزارش 100%.png").click();
    await button("Cancel").click();
    assert(!calls.includes("thread/revert"));
    await editFollowUp();
    assert.equal(await editor.inputValue(), "Original follow-up");
    await button("Remove گزارش 100%.png").waitFor();
    await editor.fill("Revised follow-up");
    await button("Save & resend").click();
    await page.getByText(/The chat changed/).waitFor();
    assert.equal(editedTurns, 0);
    staleEdit = false;
    await button("Save & resend").click();
    await page.waitForFunction(() => workspaceSnapshot.selected?.id === "a" && !workspaceSnapshot.sending);
    assert.equal(editedTurns, 1);
    assert(!calls.includes("thread/fork"));
    await page.getByText("Revised follow-up", {exact:true}).waitFor();
    await page.waitForFunction(() => workspaceSnapshot.draft === "Unsent original draft");
    await button("Open navigation").click();
    await button("Search chats").click();
    await button("Another conversation").click();
    await editFollowUp();
    await editor.fill("Revise older chat");
    await button("Save & resend").click();
    await page.waitForFunction(() => workspaceSnapshot.selected?.id === "edited" && !workspaceSnapshot.sending);
    for (let attempt = 0; attempt < 100 && !calls.includes("thread/archive"); attempt++)
      await new Promise(resolve => setTimeout(resolve, 25));
    assert(calls.includes("thread/archive"));
    await button("Open navigation").click();
    await button("New project").click();
    await page.getByLabel("Project name", {exact:true}).fill("Project from sidebar");
    await button("Create project").click();
    await page.waitForFunction(() => workspaceSnapshot.projectId === "new-project");
    await button("Open navigation").click();
    await button("All projects").click();
    await button("Files").click();
    await button("readme.txt").click();
    const loadingFile = page.getByRole("progressbar", {name: "Working with project files"});
    await loadingFile.waitFor();
    releaseRead();
    await loadingFile.waitFor({state: "detached"});
    await page.getByLabel("File contents").fill("Edited");
    await button("Save file").click();
    await page.getByText("Saved", { exact: true }).waitFor();
    await button("Back").click();
    await button("Back").click();
    await button("New chat").first().click();
    const prompt = page.getByLabel("Message Codex");
    await page.getByRole("heading", {name: "What would you like to build?"}).waitFor();
    await checkBrandMark();
    assert.equal(await prompt.getAttribute("placeholder"), "Work with Codex");
    await selectedOptions.waitFor();
    await button("Access, Read only").click();
    await button("Learn more").click();
    await button("Approve for me").click();
    await button("Access, Approve for me").click();
    await button("Read only").click();
    await button("Access, Read only").click();
    await button("Host policy").click();
    await selectedOptions.waitFor();
    for (const width of [1600, 960, 360]) {
      await page.setViewportSize({width, height: 780});
      await page.waitForFunction(w => {
        const rect = document.getElementById("chat-composer").getBoundingClientRect();
        return rect.width <= 700 && rect.x > 0 && rect.right < w && rect.y > 90 && rect.y < 540;
      }, width);

      await prompt.focus();
      const borderless = await prompt.evaluate(input => ({
        input: getComputedStyle(input).borderTopWidth,
        outline: getComputedStyle(input).outlineStyle,
        box: getComputedStyle(input.parentElement).borderTopWidth,
      }));
      assert.deepEqual(borderless, {input:"0px", outline:"none", box:"0px"});
      const summary = await selectedOptions.boundingBox();
      const send = await button("Send").boundingBox();
      assert(summary.width > 0 && summary.x >= 0 && summary.x + summary.width <= width);
      const attach = await button("Attach a file").boundingBox();
      const box = await prompt.boundingBox();
      const access = await button("Access, Host policy").boundingBox();
      assert(box.y + box.height <= attach.y + 1, "Writing area sits above the toolbar");
      assert(attach.x + attach.width <= access.x + 1 && access.x + access.width <= summary.x + 1);
      assert(summary.x + summary.width <= send.x + 1 && Math.abs(send.y - attach.y) < 2);
    }
    await button("Fix a problem").click();
    assert.equal(await prompt.inputValue(), "Help me investigate and fix ");
    assert(await prompt.evaluate(input => document.activeElement === input));
    await button("Access, Host policy").click();
    await button("Switch to Chat mode").click();
    await button("Make a plan").click();
    assert.equal(await prompt.inputValue(), "Help me make a plan for ");
    await button("Access, Read only").click();
    await button("Switch to Codex mode").click();
    await page.context().grantPermissions(["clipboard-read","clipboard-write"], {origin:fixtureOrigin});
    await page.evaluate(async (png) => {
      const bytes = Uint8Array.from(atob(png), ch => ch.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({"image/png":new Blob([bytes],{type:"image/png"})})]);
    }, clipboardPng);
    await prompt.click();
    assert.equal(await prompt.evaluate(el => getComputedStyle(el).caretColor), "rgb(240, 190, 85)");
    await prompt.fill("Tst message");
    await prompt.press("Home");
    await prompt.press("ArrowRight");
    await prompt.press("e");
    assert.equal(await prompt.inputValue(), "Test message");
    assert.equal(await prompt.evaluate(el => el.selectionStart), 2);
    await prompt.press("Control+v");
    await page.getByTestId("attachment-thumbnail").waitFor();
    await button("clipboard.png").click();
    await page.getByRole('dialog').locator('img[src^="data:image/png;base64,"]').waitFor({state:'attached'});
    await button("Close").click();
    await button("Remove clipboard.png").click();
    assert.equal(await prompt.inputValue(),"Test message");
    await button("Attach a file").click();
    await button("Paste image").click();
    await button("clipboard.png").waitFor();
    await prompt.focus();
    await prompt.evaluate(node => node.setSelectionRange(4, 5));
    await prompt.press("Control+Enter");
    assert.equal(await prompt.inputValue(), "Test\nmessage");
    assert.equal(await prompt.evaluate(node => node.selectionStart), 5);
    await prompt.dispatchEvent("keydown", {key:"Enter", isComposing:true});
    assert.equal(calls.filter(method => method === "turn/start").length, 2);
    await prompt.press("Enter");
    await page.waitForFunction(() =>
      workspaceSnapshot?.selected?.id === "new",
    );
    event('turn/started',{threadId:'new',turn:{id:'turn1',status:'inProgress'}});
    const waiting = page.getByRole("progressbar", { name: "Codex is working" });
    await waiting.waitFor();
    assert.equal(await waiting.getByTestId("waiting-dot").count(), 3);
    await page.waitForFunction(() => {
      const dots = document.querySelectorAll('[data-testid="waiting-dot"]');
      return dots.length === 3 && getComputedStyle(dots[0]).opacity !== getComputedStyle(dots[1]).opacity;
    });
    await page.emulateMedia({reducedMotion: "reduce"});
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="waiting-dot"]')]
      .every(dot => getComputedStyle(dot).opacity === "0.7"));
    const shellEvent = (method, item) => event(method, {threadId:"new", turnId:"turn1", item});
    const summary = "Checking the available results.\n".repeat(12) + "Last summary line.";
    shellEvent("item/started", {id:"thought", type:"reasoning", summary:[]});
    event("item/reasoning/summaryTextDelta", {threadId:"new", turnId:"turn1", itemId:"thought", delta:summary});
    const thinking = page.getByTestId("live-summary");
    await thinking.waitFor();
    await waiting.waitFor({state:"detached"});
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="live-summary"] div')]
      .some(el => el.scrollHeight > el.clientHeight && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2));
    shellEvent("item/completed", {id:"thought", type:"reasoning", summary:[]});
    await thinking.waitFor({state:"detached"});
    const folded = page.getByRole("button", {name:/^Thought for/});
    await folded.waitFor();
    assert.equal(await folded.getAttribute("aria-expanded"), "false");
    await folded.click();
    await page.getByText(summary.trim(), {exact:true}).waitFor();
    await folded.click();
    const firstCommand = {id:"one", type:"commandExecution", command:"npm test"};
    const secondCommand = {id:"two", type:"commandExecution", command:"git diff"};
    shellEvent("item/started", {...firstCommand, status:"inProgress"});
    shellEvent("item/started", {...secondCommand, status:"inProgress"});
    await button("Execution details").waitFor();
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "false");
    assert.equal(await button("Running · npm test").count(), 0);
    await button("Execution details").click();
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "true");
    await page.getByText("Execution details · 2", {exact:true}).waitFor();
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "true");
    await button("Running · npm test").click();
    event("item/commandExecution/outputDelta", {threadId:"new", turnId:"turn1", itemId:"one", delta:"Test output"});
    event("item/commandExecution/outputDelta", {threadId:"new", turnId:"turn1", itemId:"two", delta:"Diff output"});
    await page.getByRole("dialog").getByText("Test output", {exact:true}).waitFor();
    assert.equal(await page.getByText("Diff output", {exact:true}).count(), 0);
    await button("Close").click();
    shellEvent("item/completed", {...firstCommand, status:"failed", exitCode:1, aggregatedOutput:"Test output"});
    // Failures stay visible even when the remaining execution group is closed.
    await button("Failed · npm test").click();
    await page.getByText("Failed · Exit 1", {exact:true}).waitFor();
    await button("Close").click();
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "true");
    shellEvent("item/completed", {...secondCommand, status:"completed", exitCode:0, aggregatedOutput:"Diff output"});
    await button("Completed · git diff").click();
    await page.getByRole("dialog").getByText("Diff output", {exact:true}).waitFor();
    assert.equal(await page.getByText("Test output", {exact:true}).count(), 0);
    await button("Close").click();
    await button("Execution details").click();
    assert.equal(await button("Completed · git diff").count(), 0);
    assert.equal(await button("Failed · npm test").count(), 1);
    event('item/agentMessage/delta',{threadId:'new',turnId:'turn1',itemId:'live',delta:'Streaming reply'});
    await page.getByText('Streaming reply',{exact:true}).first().waitFor();
    await page.getByTestId('live-cursor').waitFor();
    assert.equal(await waiting.count(), 0);
    assert.equal(await page.getByTestId("incoming-text").count(), 0);
    await page.getByLabel("Live response", {exact:true}).waitFor();
    await page.emulateMedia({reducedMotion: 'no-preference'});
    await page.getByTestId("incoming-text").waitFor();
    event("item/agentMessage/delta", {threadId:"new", turnId:"turn1", itemId:"live", delta:" arrives softly."});
    await page.getByTestId("incoming-text").filter({hasText:"arrives softly."}).waitFor();
    assert.equal(await page.getByTestId("incoming-text").textContent(), " arrives softly.");
    const timeline = await page.getByTestId('live-cursor').evaluateHandle(cursor => {
      let node = cursor.parentElement;
      while (node && !["auto", "scroll"].includes(getComputedStyle(node).overflowY))
        node = node.parentElement;
      return node;
    });
    const delta = text => event('item/agentMessage/delta', {
      threadId: 'new', turnId: 'turn1', itemId: 'live', delta: text,
    });
    const atBottom = el => el.scrollHeight - el.clientHeight - el.scrollTop < 2;
    const latest = button('Latest message ↓');
    const position = () => timeline.evaluate(el => el.scrollTop);
    async function growReply(text, following = true) {
      const previous = await timeline.evaluate(el => ({offset: el.scrollTop, height: el.scrollHeight}));
      delta(text);
      await page.waitForFunction(({el, height}) => el.scrollHeight > height + 20, {el: timeline, height: previous.height});
      if (following) {
        await page.waitForFunction(atBottom, timeline);
      } else {
        await latest.waitFor();
        await page.waitForTimeout(380);
        assert(Math.abs(await position() - previous.offset) < 2, "Streaming moved the reading position");
      }
    }
    const card = page.getByTestId("composer-card");
    for (const width of [1600, 360]) {
      await page.setViewportSize({width, height: 780});
      await page.waitForFunction(({el, width}) => {
        const bar = document.querySelector('[data-testid="composer-card"]').getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 3, bar.top + bar.height / 2);
        return rect.bottom >= bar.bottom && el.contains(hit) && bar.height >= 88 && bar.height <= 115;
      }, {el: timeline, width});
      for (const control of [prompt, button("Attach a file"), button("Options"), button("Stop"), button("Access, Host policy")]) {
        const bounds = await control.boundingBox();
        assert(bounds && bounds.width >= 40 && bounds.x >= 0 && bounds.x + bounds.width <= width);
      }
    }
    await growReply("\n\n" + "A line of the live reply.\n\n".repeat(32));
    const lastAction = await button("Copy answer").last().boundingBox();
    assert(lastAction.y + lastAction.height <= (await card.boundingBox()).y,
      "The final message action must scroll clear of the floating composer");
    await growReply("More lines after the manual jump.\n\n".repeat(8));
    const chatBounds = await timeline.boundingBox();
    await page.mouse.move(chatBounds.x + chatBounds.width / 2, chatBounds.y + chatBounds.height / 2);
    const beforeWheel = await position();
    await page.mouse.wheel(0, -320);
    await page.waitForFunction(({el, before}) => el.scrollTop < before - 100, {el: timeline, before: beforeWheel});
    await page.emulateMedia({reducedMotion: 'reduce'});
    await growReply("Another line while reading.\n\n".repeat(8), false);
    await latest.click();
    await page.waitForFunction(atBottom, timeline);
    await growReply("Following the live reply again.\n\n".repeat(8));
    await page.evaluate(() => codexDispatch("followLive", {value:false}));
    await growReply("Manual scrolling only.\n\n".repeat(8), false);
    await page.evaluate(() => codexDispatch("followLive", {value:true}));
    await page.getByLabel('Message Codex').fill('Next prompt');
    await button('Queue').waitFor();
    await button('Steer').waitFor();
    await prompt.press('Enter');
    const tray = page.getByTestId("queue-tray");
    await tray.getByText("Next prompt", {exact:true}).waitFor();
    await prompt.fill("Second queued prompt");
    await prompt.press("Enter");
    await tray.getByText("Second queued prompt", {exact:true}).waitFor();
    const [trayBox, composerBox] = await Promise.all([tray.boundingBox(), card.boundingBox()]);
    assert(trayBox.y + trayBox.height <= composerBox.y + 1, "Queue belongs above the composer");
    assert.equal(await timeline.evaluate((el) => el.contains(document.querySelector('[data-testid="queue-tray"]'))), false);
    const secondRow = tray.getByRole("button", {name:"View queued message: Second queued prompt", exact:true}).locator("..");
    await prompt.fill("Keep my new draft");
    await secondRow.getByRole("button",{name:"Steer queued message"}).click();
    await tray.getByText("Paused", {exact:true}).waitFor();
    await secondRow.getByRole("button",{name:"Queued message options"}).click();
    await page.getByText(/Steer rejected in fixture/).waitFor();
    await button("Retry").click();
    await secondRow.getByRole("button",{name:"Steer queued message"}).click();
    await page.waitForFunction(() => workspaceSnapshot.queue.length === 1 && workspaceSnapshot.queue[0].text === "Next prompt");
    assert.equal(queuedSteers, 2);
    assert.equal(await prompt.inputValue(), "Keep my new draft");
    await button("Remove queued message").click();
    await tray.waitFor({state:"detached"});
    await prompt.fill("");
    event('bridge/requestPending',{requestId:'q1',method:'item/tool/requestUserInput',params:{threadId:'new',questions:[{id:'choice',question:'Pick one',options:[{label:'One'}]}]}});
    await button('One').click();
    await button('Send answers').click();
    await page.getByText('Input requested',{exact:true}).waitFor({state:'hidden'});
    const approvalPopup = page.getByText("Approval needed", {exact:true});
    event("bridge/requestPending", {requestId:"standalone-approval",
      method:"item/commandExecution/requestApproval",params:{threadId:otherApprovalChat}});
    await approvalPopup.waitFor();
    event("bridge/requestResolved", {requestId:"standalone-approval"});
    await approvalPopup.waitFor({state:"hidden"});
    await button('Stop').click();
    await button('Send').waitFor();
    assert(calls.includes('turn/interrupt'));
    await page.getByTestId('live-cursor').waitFor({state:'detached'});
    await page.getByLabel('Live response', {exact:true}).waitFor({state:'detached'});
    await button('Attach a file').click();
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('Files').click()]);
    await chooser.setFiles({name:'sample.txt',mimeType:'text/plain',buffer:Buffer.from('Attachment content')});
    await button('sample.txt').click();
    await page.getByText('Attachment content',{exact:true}).waitFor();
    await button('Close').click();
    await button('Remove sample.txt').click();
    await page.evaluate(() => {
      const original = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        if (this.name === "large.bin") throw new Error("Large uploads must use the File as the request body");
        return original.call(this);
      };
    });
    await button('Attach a file').click();
    const [largeChooser] = await Promise.all([page.waitForEvent('filechooser'),button('Files').click()]);
    await largeChooser.setFiles({name:'large.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(9 * 1024 * 1024, 0x61)});
    await button('Remove large.bin').click();
    await page.evaluate(() => navigator.clipboard.writeText("Ordinary pasted text"));
    await prompt.fill("");
    await prompt.press("Control+v");
    assert.equal(await prompt.inputValue(), "Ordinary pasted text");
    const beforeRtl = await page.evaluate(() => workspaceSnapshot);
    await page.evaluate(() => receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
      entries:[
        {id:"rtl-user",type:"userMessage",text:"پیام فارسی با Codex",turn:"rtl"},
        {id:"rtl-command",type:"commandExecution",command:"npm test",turn:"rtl",status:"completed"},
        {id:"rtl-thought",type:"reasoning",text:"بررسی نتیجه",turn:"rtl"},
        {id:"rtl-reply",type:"agentMessage",text:"English ابتدای متن\n\n- مورد فارسی با `npm test`\n\n```sh\nprintf 'سلام'\n```",turn:"rtl"},
      ],active:true,draft:"Codex شروع متن",composerVersion:workspaceSnapshot.composerVersion+1,
    })));
    await page.getByText("پیام فارسی با Codex",{exact:true}).waitFor();
    assert.equal(await page.getByText("پیام فارسی با Codex",{exact:true}).evaluate(el => getComputedStyle(el).direction), "rtl");
    assert.equal(await page.getByText("English ابتدای متن",{exact:true}).evaluate(el => getComputedStyle(el).direction), "rtl");
    assert.equal(await page.getByText("npm test",{exact:true}).evaluate(el => getComputedStyle(el).direction), "ltr");
    assert.equal(await page.getByText("printf 'سلام'",{exact:true}).evaluate(el => getComputedStyle(el).direction), "ltr");
    assert.equal(await prompt.evaluate(el => getComputedStyle(el).direction), "rtl");
    assert.equal(await button("Execution details").getAttribute("aria-expanded"), "false");
    if (process.env.WORKSPACE_TEST_SCREENSHOT) await page.screenshot({path:process.env.WORKSPACE_TEST_SCREENSHOT});
    await page.evaluate(s => receiveWorkspaceState(JSON.stringify(s)), beforeRtl);
    // One tap on Latest must reach the real last row, including when an active,
    // already-loaded page mixes tall replies with many short command rows.
    const beforeBusyHistory = await page.evaluate(() => workspaceSnapshot);
    await page.evaluate(() => {
      const entries = Array.from({length:64}, (_, i) =>
        i === 63 ? {id:"tail", type:"agentMessage", text:"Last reply before the next command"} :
        i % 8 === 0 ? {id:"reply-"+i, type:"agentMessage", text:("A paragraph in the investigation. ".repeat(20)+"\n\n").repeat(16)} :
        {id:"cmd-"+i, type:"commandExecution", command:"Inspect file "+i, status:"completed", text:"Output "+i});
      receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, selected:{id:"busy-history",title:"Long active conversation"},
        entries, active:true, canQueue:true, canSend:false, reading:false}));
    });
    await page.getByText("Long active conversation", {exact:true}).waitFor();
    await latest.click();
    const lastReply = page.getByText("Last reply before the next command", {exact:true});
    await lastReply.waitFor({state:"attached", timeout:4000});
    await page.waitForFunction(end => {
      const rect = end.getBoundingClientRect();
      return rect.top > 0 && rect.bottom <= document.querySelector('[data-testid="composer-card"]').getBoundingClientRect().top;
    }, await lastReply.elementHandle(), {timeout:4000});
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:820});
      await lastReply.evaluate(async end => {
        let list = end.parentElement;
        while (list && !["auto","scroll"].includes(getComputedStyle(list).overflowY)) list = list.parentElement;
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        for (const fraction of [0.2,0.93,0.47,1]) {
          list.scrollTop = fraction * (list.scrollHeight-list.clientHeight);
          await frame();
          const top = list.getBoundingClientRect().top;
          const bottom = document.querySelector('[data-testid="composer-card"]').getBoundingClientRect().top;
          const walker = document.createTreeWalker(list,NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          let found = false;
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent.trim()) continue;
            range.selectNodeContents(walker.currentNode);
            if ([...range.getClientRects()].some(r => r.height && r.bottom > top && r.top < bottom)) {
              found = true; break;
            }
          }
          if (!found) throw Error("Blank transcript at scroll fraction "+fraction);
        }
      });
    }
    await page.setViewportSize({width:360,height:780});
    await page.evaluate(s => receiveWorkspaceState(JSON.stringify(s)), beforeBusyHistory);
    // Open a history larger than the first page, then read an older row while updates arrive.
    history[0].items = Array.from({length: 90}, (_, n) => ({
      id: "history-" + n, type: "agentMessage", text: "Earlier reply " + n,
    }));
    await button("Open navigation").click();
    await button("Search chats").click();
    await page.getByLabel("Search chats or projects").fill("Sample");
    await button("Sample conversation").click();
    // Scroll into the older replies to establish the reading position.
    const firstPassage = page.getByText("Earlier reply 31", {exact:true});
    await firstPassage.waitFor();
    await firstPassage.hover();
    await firstPassage.evaluate(el => {
      let list = el.parentElement;
      while (list && !["auto","scroll"].includes(getComputedStyle(list).overflowY)) list = list.parentElement;
      window.historyWheelFinished = new Promise(resolve => list.addEventListener("scrollend", resolve, {once:true}));
    });
    await page.mouse.wheel(0, 900);
    await page.evaluate(() => window.historyWheelFinished.then(() => true));
    const passage = page.getByText("Earlier reply 43", {exact:true});
    await passage.waitFor();
    await passage.evaluate(el => el.scrollIntoView({block:"center"}));
    const top = () => passage.evaluate(el => el.getBoundingClientRect().top);
    const originalTop = await top();
    const firstShown = await page.evaluate(() => workspaceSnapshot.entries[0].id);
    for (let n = 0; n < 16; n++) {
      event("item/completed", {threadId:"a", turnId:"t", item:{
        id:"arrival-" + n, type:"agentMessage", text:"Additional reply " + n,
      }});
    }
    await page.waitForFunction(() => workspaceSnapshot.entries.at(-1)?.id === "arrival-15");
    assert.equal(await page.evaluate(() => workspaceSnapshot.entries[0].id), firstShown,
      "Incoming messages evicted the history being read");
    assert(Math.abs(await top() - originalTop) < 2, "The older message moved on screen");
    const historyList = await passage.evaluateHandle(el => {
      while (el && !["auto", "scroll"].includes(getComputedStyle(el).overflowY)) el = el.parentElement;
      return el;
    });
    const readingOffset = await historyList.evaluate(el => el.scrollTop);
    assert(readingOffset > 0);
    const previousFocus = button("Copy answer").first();
    await previousFocus.evaluate(el => el.focus({preventScroll:true}));
    assert((await previousFocus.boundingBox()).y < 0, "Fixture needs an offscreen focus target");
    // A sheet can appear without pointer focus transferring first, e.g. an update prompt.
    await button("Options").evaluate(el => el.click());
    await page.getByRole("dialog").waitFor();
    await button("Close").click();
    await page.waitForFunction(el => document.activeElement === el, await previousFocus.elementHandle());
    assert.equal(await historyList.evaluate(el => el.scrollTop), readingOffset, "Closing a sheet scrolled to an old focus target");
    await prompt.fill("Draft while reading");
    assert.equal(await historyList.evaluate(el => el.scrollTop), readingOffset, "Typing moved the chat history");
    event("item/completed", {threadId:"a", turnId:"t", item:{
      id: firstShown, type:"agentMessage", text:"Earlier tool result expanded. ".repeat(160)
    }});
    await page.waitForFunction(() => workspaceSnapshot.entries[0].text.startsWith("Earlier tool result expanded."));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await historyList.evaluate(el => el.scrollTop), readingOffset, "A layout change scrolled the conversation");
    assert(Math.abs(await top() - originalTop) < 2, "Revising an offscreen row displaced the reading passage");
    await historyList.evaluate(el => { el.scrollTop = 0; });
    await page.getByText(/^Earlier tool result expanded/).first().waitFor();
    await button("Load earlier messages").click();
    const olderPassage = page.getByText("Earlier reply 4", {exact:true});
    await olderPassage.evaluate(el => el.scrollIntoView({block:"center"}));
    const earlierTop = await olderPassage.evaluate(el => el.getBoundingClientRect().top);
    event("item/completed", {threadId:"a", turnId:"t", item:{
      id:"arrival-after-paging", type:"agentMessage", text:"Another reply after paging",
    }});
    await page.waitForFunction(() => workspaceSnapshot.entries.at(-1)?.id === "arrival-after-paging");
    assert.equal(await page.evaluate(() => workspaceSnapshot.entries[0].id), "history-0");
    assert(Math.abs(await olderPassage.evaluate(el => el.getBoundingClientRect().top) - earlierTop) < 2);
    await button("Open navigation").click();
    await button("Settings").click();
    await page.evaluate(() => {
      window.playedTones = [];
      window.completedResponses = [];
      const notify = window.notifyWorkspaceCompletion;
      window.notifyWorkspaceCompletion = raw => {
        window.completedResponses.push(JSON.parse(raw));
        return notify(raw);
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(...args) {
        window.playedTones.push(this.buffer.duration);
        return start.apply(this, args);
      };
    });
    let count = 0;
    const heard = async () => {
      await page.waitForFunction(n => window.playedTones.length >= n, ++count);
      assert.equal(await page.evaluate(() => window.playedTones.length), count);
    };
    for (const name of ["Chime","Bell","Ripple","Marimba","Spark"]) {
      await button(name).click();
      await button("Preview sound").click();
      await heard();
    }
    const previews = await page.evaluate(() => window.playedTones.slice());
    assert.equal(new Set(previews).size, 5);
    const complete = (id, status) => event("turn/completed", {threadId:"background-chat", turn:{id,status}});
    complete("done", "completed");
    await heard();
    complete("done", "completed");
    complete("stopped", "interrupted");
    complete("error", "failed");
    complete("another", "completed");
    await heard();
    assert.equal((await page.evaluate(() => window.playedTones.at(-1))), previews.at(-1));
    replayCompletion = true;
    peer.close({code:1001, reason:"Reconnect and replay"});
    await page.waitForFunction(() => !workspaceSnapshot.connected);
    await page.waitForFunction(() => workspaceSnapshot.connected);
    complete("after-replay", "completed");
    await heard();
    const responses = await page.evaluate(() => window.completedResponses);
    assert.deepEqual(responses.map(item => item.turnId), ["done", "another", "after-replay"]);
    assert(responses.every(item => item.threadId === "background-chat" && item.sound === "spark" && item.soundEnabled === true));
    assert.equal(responses[0].origin, new URL(page.url()).origin);
    assert.equal(responses[0].account, await page.evaluate(() => workspaceSnapshot.accountId ?? workspaceSnapshot.username));
    await page.getByRole("switch", {name:"Auto-scroll live replies"}).click();
    await page.waitForFunction(() => workspaceSnapshot.followLive === false);
    const soundSwitch = page.getByRole("switch", {name:"Sound when a response finishes"});
    await soundSwitch.click();
    await page.waitForFunction(() => workspaceSnapshot.soundEnabled === false);
    complete("muted", "completed");
    await page.waitForFunction(() => window.completedResponses.at(-1)?.turnId === "muted");
    await button("Preview sound").click();
    await heard();
    assert.equal(await page.evaluate(() => window.completedResponses.at(-1).soundEnabled), false);
    await button("Binance").click();
    await page.waitForFunction(() => workspaceSnapshot.theme === "binance");
    for (const speed of ["Slow","Normal","Fast","Very fast"]) {
      await button(speed).click();
      await page.waitForFunction(value => workspaceSnapshot.motion === value, speed.toLowerCase());
    }
    await page.reload();
    await button("Open navigation").click();
    await button("Settings").click();
    await button("Model default, Test model").waitFor();
    await button("Reasoning default, High").waitFor();
    await button("Access default, Read only").waitFor();
    await page.waitForFunction(() => workspaceSnapshot.theme === 'binance' && workspaceSnapshot.motion === 'very fast' && workspaceSnapshot.followLive === false && workspaceSnapshot.responseSound === 'spark' && workspaceSnapshot.soundEnabled === false);
    await button("Open navigation").click();
    await button("Inbox (1)").click();
    await button("Completed report, unread reply").click();
    await page.waitForFunction(() => workspaceSnapshot.selected?.id === "outside-recent" && workspaceSnapshot.inboxUnread === 0);
    await button("Open navigation").click();
    await button("Inbox").click();
    await button("Completed report, read reply").waitFor();
    advertised = "99.0.0";
    await page.reload();
    await page.getByText("Update available", {exact: true}).waitFor();
    await button("Later").click();
    await button("Open navigation").click();
    await button("Settings").click();
    const target = {id:questionThread, origin:new URL(page.url()).origin,
      account:await page.evaluate(() => workspaceSnapshot.accountId ?? workspaceSnapshot.username)};
    const previousSelection = await page.evaluate(() => workspaceSnapshot.selected?.id);
    for (const changed of [{account:"different"}, {origin:"https://other.example"}, {id:"../../wrong"}]) {
      const rejected = await page.evaluate(async params => {
        try { await window.codexDispatch("openNotification", params); return false; } catch { return true; }
      }, {...target,...changed});
      assert.equal(rejected,true);
      assert.equal(await page.evaluate(() => workspaceSnapshot.selected?.id),previousSelection);
    }
    await page.evaluate(params => window.codexDispatch("openNotification", params), target);
    await page.waitForFunction(id => workspaceSnapshot.selected?.id === id && !workspaceSnapshot.reading, target.id);
    await page.getByLabel("Message Codex", {exact:true}).waitFor();
    activeDesktopQuestion = true;
    desktopApprovalWaiting = true;
    advertised = require("../package.json").version;
    await page.reload();
    await page.waitForFunction(() => workspaceSnapshot?.connected && workspaceSnapshot.desktopDirectFollowups);
    await page.evaluate(params => window.codexDispatch("openNotification", params), target);
    await page.waitForFunction(id => workspaceSnapshot.selected?.id === id && !workspaceSnapshot.reading && workspaceSnapshot.active, target.id);
    assert.equal(await page.evaluate(() => workspaceSnapshot.activeTurn), "");
    const desktopApproval = page.getByText("Waiting for approval in Codex Desktop", {exact:true});
    await desktopApproval.waitFor();
    assert.equal(await page.getByRole("progressbar", {name:"Codex is working"}).count(), 0);
    desktopApprovalWaiting = false;
    event("thread/status/changed", {threadId:target.id, status:{type:"active",activeFlags:[]}});
    await desktopApproval.waitFor({state:"hidden"});
    await waiting.waitFor();
    const composer = page.getByLabel("Message Codex", {exact:true});
    await composer.fill("Keep this draft");
    event("item/completed", {threadId:target.id, turnId:"t", item:{
      id:"older-async-question", type:"agentMessage", delivery:"async",
      questions:[{title:"Which format?", options:["PDF","PNG"]}],
    }});
    await button("PDF").click();
    await button("Send answers").click();
    await page.getByText("Answer sent", {exact:true}).waitFor({timeout:5000});
    assert.equal(verifiedDesktopAnswer, true);
    assert.equal(await composer.inputValue(), "Keep this draft");
    const popup = page.getByText("Approval needed in Codex Desktop", {exact:true});
    event("thread/status/changed", {threadId:otherApprovalChat, title:"Other project chat",
      status:{type:"active",activeFlags:["waitingOnApproval"]}});
    await popup.waitFor();
    await page.getByText("Other project chat", {exact:true}).waitFor();
    await button("Dismiss").click();
    await popup.waitFor({state:"hidden"});
    event("thread/status/changed", {threadId:otherApprovalChat, status:{type:"active",activeFlags:[]}});
    await page.waitForFunction(() => workspaceSnapshot.approvalAlerts.length === 0);
    await button("Open navigation").click();
    await button("Another project").click();
    await page.waitForFunction(() => workspaceSnapshot.projectId === "another");
    event("thread/status/changed", {threadId:otherApprovalChat, title:"Other project chat",
      status:{type:"active",activeFlags:["waitingOnApproval"]}});
    await popup.waitFor();
    await button("Open chat").click();
    await page.waitForFunction(id => workspaceSnapshot.selected?.id === id && !workspaceSnapshot.reading, otherApprovalChat);
    await popup.waitFor({state:"hidden"});
    await button("Open navigation").click();
    await button("Settings").click();
    await button("Sign out").click();
    await button("Sign out").last().click();
    await button("Sign in").waitFor();
    assert.deepEqual(errors, []);
    assert.equal(calls.filter(method => method === "turn/start").length, 4);
    assert(calls.includes("write"));
    console.log(
      "PASS login, history, Markdown, model picker, project file edit, send, streaming, queue, blocking questions, attachments, five notification sounds, appearance and logout",
    );
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(0, 2000));
    throw e;
  } finally {
    fileServer.close();
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
