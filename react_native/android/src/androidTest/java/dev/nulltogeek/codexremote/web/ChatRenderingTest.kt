package dev.nulltogeek.codexremote.web

import android.content.ClipData
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.content.ClipboardManager
import android.graphics.Color
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.core.content.FileProvider
import java.io.File
import android.os.SystemClock
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.assertion.ViewAssertions.doesNotExist
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.*
import androidx.test.core.app.ActivityScenario
import android.view.View
import android.view.ViewGroup
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class ChatRenderingTest {
    private fun collectText(view: View, result: MutableList<CharSequence>) {
        if (view is TextView) result.add(view.text)
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) collectText(view.getChildAt(i), result)
        }
    }

    @Test fun liveVoiceRetainsMicrophoneAndPlaybackInBackground() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val ctx = instrumentation.targetContext
        instrumentation.uiAutomation.grantRuntimePermission(ctx.packageName, android.Manifest.permission.RECORD_AUDIO)
        if (android.os.Build.VERSION.SDK_INT >= 33)
            instrumentation.uiAutomation.grantRuntimePermission(ctx.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            lateinit var activity: ReactWorkspaceActivity
            scenario.onActivity { activity = it }
            fun evaluate(script: String): String {
                val latch = CountDownLatch(1)
                var result = ""
                instrumentation.runOnMainSync {
                    activity.web.evaluateJavascript(script) { value -> result = value; latch.countDown() }
                }
                assertTrue(latch.await(4, TimeUnit.SECONDS))
                return result
            }
            fun awaitCondition(script: String) {
                val deadline = SystemClock.elapsedRealtime() + 20000
                while (evaluate(script) != "true") {
                    if (SystemClock.elapsedRealtime() >= deadline) fail("Timed out waiting for $script. " +
                        evaluate("window.workspaceCommand && [workspaceSnapshot.voicePhase, workspaceSnapshot.voiceNotice, workspaceSnapshot.dictationPhase, window.testRecordingError]"))
                    SystemClock.sleep(100)
                }
            }
            awaitCondition("Boolean(window.workspaceCommand && workspaceSnapshot && !workspaceSnapshot.starting && nativePort)")
            evaluate("""(() => {
                receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, signedIn:true, connected:true,
                    accountId:"fixture", username:"Fixture", selected:{id:"voice",title:"Voice chat"}, capabilities:{realtimeVoice:true}, canSend:true}));
                const dispatch = window.codexDispatch;
                const createChannel = RTCPeerConnection.prototype.createDataChannel;
                RTCPeerConnection.prototype.createDataChannel = function(...args) {
                    return window.testCaptionChannel = createChannel.apply(this, args);
                };
                window.codexDispatch = async (op, p) => {
                    if (op === "dictate") return dispatch(op, p).catch(e => { window.testRecordingError = e.message; throw e; });
                    if (op === "appendDictation") {
                        receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, draft:p.text,
                            composerVersion:workspaceSnapshot.composerVersion + 1}));
                        return;
                    }
                    if (op === "voicePlan") return {threadId:"voice"};
                    if (op === "voicePrepare") return "voice";
                    if (op === "voiceHangup") return;
                    if (op !== "voiceOffer") return dispatch(op, p);
                    // Supply the incoming media locally. The browser integration test exercises remote SDP and RTP.
                    const audio = new AudioContext(), tone = audio.createOscillator(), dest = audio.createMediaStreamDestination();
                    tone.connect(dest); tone.start();
                    workspaceCall.peer.ontrack({streams:[dest.stream]});
                    return new Promise(() => {});
                };
            })()""")
            fun clickWhenVisible(text: String, icon: Boolean = false) {
                val matcher = if (icon) withContentDescription(text) else withText(text)
                val view = onView(org.hamcrest.Matchers.allOf(matcher, isDisplayingAtLeast(95)))
                val until = SystemClock.elapsedRealtime() + 5000
                while (true) {
                    try { view.check(matches(isDisplayed())); break }
                    catch (e: androidx.test.espresso.NoMatchingViewException) {
                        if (SystemClock.elapsedRealtime() >= until) throw e
                        SystemClock.sleep(80)
                    }
                }
                view.perform(click())
            }
            evaluate("""(() => {
                const original = window.fetch;
                window.fetch = (url, options) => {
                    if (url !== "/v1/dictation") return original(url, options);
                    if (!options.body.size || !options.body.type.startsWith("audio/")) throw Error("Missing recording");
                    return Promise.resolve(new Response(JSON.stringify({text:"پیام آزمایشی"})));
                };
            })()""")
            clickWhenVisible("Dictate message", icon = true)
            awaitCondition("workspaceSnapshot.dictationPhase === 'recording'")
            evaluate("activeDictation.recorder.addEventListener('dataavailable', event => { if (event.data.size) window.testHasAudio = true; })")
            awaitCondition("window.testHasAudio === true")
            clickWhenVisible("Finish dictation", icon = true)
            awaitCondition("workspaceSnapshot.draft === 'پیام آزمایشی' && !workspaceCall")
            clickWhenVisible("Live voice", icon = true)
            clickWhenVisible("Start voice call")
            awaitCondition("Boolean(workspaceCall?.audio.srcObject && !workspaceCall.audio.paused)")
            clickWhenVisible("Open navigation", icon = true)
            onView(withContentDescription("Close navigation")).check(matches(isDisplayed()))
            androidx.test.espresso.Espresso.pressBack()
            val closeDeadline = SystemClock.elapsedRealtime() + 5000
            while (true) {
                try { onView(withContentDescription("Close navigation")).check(doesNotExist()); break }
                catch (e: AssertionError) {
                    if (SystemClock.elapsedRealtime() >= closeDeadline) throw e
                    SystemClock.sleep(60)
                }
            }
            clickWhenVisible("Open navigation", icon = true)
            clickWhenVisible("Settings", icon = true)
            clickWhenVisible("Mute")
            awaitCondition("workspaceCall.stream.getAudioTracks()[0].enabled === false")
            clickWhenVisible("Captions")
            awaitCondition("workspaceSnapshot.voiceTranscribing === true")
            evaluate("""testCaptionChannel.dispatchEvent(new MessageEvent("message", {data:JSON.stringify({
                type:"output_transcript.added", item:{text:"پاسخ زنده"}
            })}))""")
            awaitCondition("workspaceSnapshot.voiceCaptions[0]?.text === 'پاسخ زنده'")
            onView(withText("پاسخ زنده")).check(matches(isDisplayed()))
            clickWhenVisible("Unmute")
            awaitCondition("workspaceCall.stream.getAudioTracks()[0].enabled === true")

            instrumentation.runOnMainSync { assertTrue(activity.moveTaskToBack(true)) }
            awaitCondition("document.hidden")
            val time = evaluate("workspaceCall.audio.currentTime").toDouble()
            SystemClock.sleep(2000)
            awaitCondition("workspaceCall.audio.currentTime > $time && !workspaceCall.audio.paused")
            val audio = ctx.getSystemService(android.media.AudioManager::class.java)
            assertTrue("Android must allow microphone input while the app is in the background",
                audio.activeRecordingConfigurations.any { !it.isClientSilenced })
            val notifications = ctx.getSystemService(android.app.NotificationManager::class.java)
            fun callNotification() = notifications.activeNotifications.first { it.notification.channelId == "live_voice" }.notification
            fun notificationAction(name: String) {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (true) {
                    val action = callNotification().actions.firstOrNull { it.title == name }
                    if (action != null) { action.actionIntent.send(); return }
                    assertTrue("Missing notification action $name", SystemClock.elapsedRealtime() < deadline)
                    SystemClock.sleep(60)
                }
            }
            notificationAction("Mute")
            awaitCondition("workspaceCall.stream.getAudioTracks()[0].enabled === false")
            notificationAction("Unmute")
            awaitCondition("workspaceCall.stream.getAudioTracks()[0].enabled === true")
            callNotification().contentIntent.send()
            awaitCondition("!document.hidden && workspaceCall?.stream?.active")
            instrumentation.runOnMainSync { assertTrue(activity.moveTaskToBack(true)) }
            awaitCondition("document.hidden")
            notificationAction("End voice")
            awaitCondition("workspaceCall === null")
            val until = SystemClock.elapsedRealtime() + 5000
            while (notifications.activeNotifications.any { it.notification.channelId == "live_voice" }) {
                assertTrue("Call notification should close", SystemClock.elapsedRealtime() < until)
                SystemClock.sleep(80)
            }
        }
    }

    @Test fun bundledVoicePreviewPlaysWithoutACall() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            fun evaluate(script: String): String {
                val latch = CountDownLatch(1)
                var result = ""
                scenario.onActivity { it.web.evaluateJavascript(script) { value -> result = value; latch.countDown() } }
                assertTrue(latch.await(3, TimeUnit.SECONDS))
                return result
            }
            val deadline = SystemClock.elapsedRealtime() + 20000
            while (evaluate("Boolean(window.codexDispatch && window.workspaceCommand && workspaceSnapshot && !workspaceSnapshot.starting && nativePort)") != "true") {
                assertTrue("Session should initialize", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(80)
            }
            evaluate("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, signedIn:true, accountId:"fixture",
                capabilities:{realtimeVoices:["maple"]}}));
                window.codexDispatch("previewVoice", {_account:"fixture",voice:"maple"}).then(() => {
                    window.samplePlayed = voicePreview?.source?.buffer.duration > 1 &&
                        voicePreview.context.state === "running" && !workspaceCall;
                });""")
            while (evaluate("Boolean(window.samplePlayed)") != "true") {
                assertEquals("\"\"", evaluate("voicePreviewError"))
                assertTrue("Bundled Maple audio should play", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(60)
            }
        }
    }

    @Test fun opensMarkdownLinkInAndroid() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val ctx = instrumentation.targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            val fixture = """(() => {
                if (typeof workspaceSnapshot === "undefined" || !workspaceSnapshot ||
                    workspaceSnapshot.starting || !nativePort) return false;
                receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,signedIn:true,accountId:"fixture",
                    username:"Fixture",selected:{id:"fixture",title:"Link fixture"},entries:[
                    {id:"reply",type:"agentMessage",text:"[مشاهدهٔ درخواست مقیسه](https://github.com/nulltogeek/custom-codex/pull/2)"}
                ]}));
                return true;
            })()"""
            val deadline = SystemClock.elapsedRealtime() + 20000
            while (true) {
                val evaluated = CountDownLatch(1)
                var ready = false
                scenario.onActivity { it.web.evaluateJavascript(fixture) { result ->
                    ready = result == "true"
                    evaluated.countDown()
                } }
                assertTrue(evaluated.await(3, TimeUnit.SECONDS))
                if (ready) break
                assertTrue("The chat fixture should initialize", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(80)
            }
            val filter = android.content.IntentFilter(android.content.Intent.ACTION_VIEW).apply {
                addDataScheme("https")
                addDataAuthority("github.com", null)
                addDataPath("/nulltogeek/custom-codex/pull/2", android.os.PatternMatcher.PATTERN_LITERAL)
            }
            val monitor = instrumentation.addMonitor(filter, null, true)
            try {
                val link = onView(withText("مشاهدهٔ درخواست مقیسه"))
                val point = FloatArray(2)
                val renderDeadline = SystemClock.elapsedRealtime() + 5000
                while (true) {
                    try {
                        link.check { view, error ->
                            if (error != null) throw error
                            val text = view as TextView
                            assertFalse(text.isTextSelectable)
                            val position = IntArray(2).also(text::getLocationOnScreen)
                            val layout = text.layout
                            point[0] = position[0] + text.totalPaddingLeft +
                                (layout.getPrimaryHorizontal(2) + layout.getPrimaryHorizontal(3)) / 2
                            point[1] = position[1] + text.totalPaddingTop +
                                (layout.getLineTop(0) + layout.getLineBottom(0)) / 2f
                        }
                        break
                    } catch (e: androidx.test.espresso.NoMatchingViewException) {
                        if (SystemClock.elapsedRealtime() >= renderDeadline) throw e
                        SystemClock.sleep(60)
                    }
                }
                val time = SystemClock.uptimeMillis()
                for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                    val touch = android.view.MotionEvent.obtain(time, SystemClock.uptimeMillis(), action, point[0], point[1], 0)
                    touch.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                    try { instrumentation.sendPointerSync(touch) } finally { touch.recycle() }
                }
                val openDeadline = SystemClock.elapsedRealtime() + 3000
                while (monitor.hits == 0 && SystemClock.elapsedRealtime() < openDeadline) {
                    SystemClock.sleep(30)
                }
                assertTrue("The link should launch its exact HTTPS URL", instrumentation.checkMonitorHit(monitor, 1))
            } finally {
                instrumentation.removeMonitor(monitor)
            }
        }
    }

    @Test fun savesCitedPdfAndBinaryFromAssistantReply() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val ctx = instrumentation.targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            val deadline = SystemClock.elapsedRealtime() + 20000
            fun evaluate(js: String): String {
                val latch = CountDownLatch(1)
                var result = ""
                scenario.onActivity { it.web.evaluateJavascript(js) { value -> result = value; latch.countDown() } }
                assertTrue(latch.await(3, TimeUnit.SECONDS))
                return result
            }
            val fixture = """(() => {
                if (typeof workspaceSnapshot === "undefined" || !workspaceSnapshot || workspaceSnapshot.starting || !nativePort) return false;
                const original = window.codexDispatch;
                window.codexDispatch = async (op, args) => {
                    if (op !== "download") return original(op, args);
                    if (args.item !== "reply" || args._thread !== "fixture") throw Error("Wrong chat file");
                    if (args.outputPath === "/tmp/large.bin") {
                      await window.customCodexDownload("large.bin", "application/octet-stream",
                        "/v1/chat-file?threadId=fixture&turnId=t&itemId=reply&file=" + "0".repeat(64), 10 * 1024 ** 3);
                      window.largeSaveClosed = true;
                      return;
                    }
                    const pdf = args.outputPath === "/tmp/report.pdf";
                    if (!pdf && args.outputPath !== "/tmp/backup.custom") throw Error("Wrong output path");
                    const bytes = pdf ? Uint8Array.from([37,80,68,70,45]) : new Uint8Array(100 * 1024 * 1024);
                    if (!pdf) bytes[bytes.length - 1] = 17;
                    return window.customCodexFile(pdf ? "report.pdf" : "backup.custom",
                        pdf ? "application/pdf" : "application/octet-stream",
                        bytes, false);
                };
                receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,signedIn:true,accountId:"test",username:"Test",
                    selected:{id:"fixture",title:"Download fixture"},entries:[{id:"reply",type:"agentMessage",
                    text:':codex-file-citation{path="/tmp/report.pdf" purpose="output"}\n\n:codex-file-citation{path="/tmp/backup.custom" purpose="output"}\n\n:codex-file-citation{path="/tmp/large.bin" purpose="output"}'}]}));
                return true;
            })()"""
            while (evaluate(fixture) != "true") {
                assertTrue("Session should initialize", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(80)
            }
            val dir = File(ctx.cacheDir, "captured-photos").apply { mkdirs() }
            for ((name, size) in listOf("report.pdf" to 5L, "backup.custom" to 100L * 1024 * 1024)) {
                val destination = File.createTempFile("output-", ".test", dir)
                val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".apkprovider", destination)
                val filter = android.content.IntentFilter(android.content.Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(android.content.Intent.CATEGORY_OPENABLE)
                    addDataType("*/*")
                }
                val monitor = instrumentation.addMonitor(filter, android.app.Instrumentation.ActivityResult(
                    android.app.Activity.RESULT_OK, android.content.Intent().setData(uri)), true)
                try {
                    val label = "Download " + name
                    val until = SystemClock.elapsedRealtime() + 5000
                    while (true) {
                        try { onView(withContentDescription(label)).perform(click()); break }
                        catch (e: androidx.test.espresso.NoMatchingViewException) {
                            if (SystemClock.elapsedRealtime() >= until) throw e
                            SystemClock.sleep(60)
                        }
                    }
                    val saveDeadline = SystemClock.elapsedRealtime() + 180000
                    while (destination.length() != size) {
                        assertTrue("Document picker should save " + name, SystemClock.elapsedRealtime() < saveDeadline)
                        SystemClock.sleep(50)
                    }
                    if (name == "report.pdf") assertArrayEquals("%PDF-".toByteArray(), destination.readBytes())
                    else java.io.RandomAccessFile(destination, "r").use { file ->
                        assertEquals(0, file.read())
                        file.seek(size - 1)
                        assertEquals(17, file.read())
                    }
                } finally {
                    instrumentation.removeMonitor(monitor)
                    destination.delete()
                }
            }
            // Show the real destination picker for a 10 GiB URL without fetching production data.
            val largePicker = android.content.IntentFilter(android.content.Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(android.content.Intent.CATEGORY_OPENABLE)
                addDataType("*/*")
            }
            val cancelled = instrumentation.addMonitor(largePicker,
                android.app.Instrumentation.ActivityResult(android.app.Activity.RESULT_CANCELED, null), true)
            try {
                onView(withContentDescription("Download large.bin")).perform(click())
                val until = SystemClock.elapsedRealtime() + 10000
                while (evaluate("window.largeSaveClosed === true") != "true") {
                    assertTrue("Cancel should finish the URL save", SystemClock.elapsedRealtime() < until)
                    SystemClock.sleep(50)
                }
                assertEquals(1, cancelled.hits)
            } finally { instrumentation.removeMonitor(cancelled) }
        }
    }

    @Test fun sidebarOpensAndReordersProjectsAndChats() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val ctx = instrumentation.targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            fun evaluate(js: String): String {
                val latch = CountDownLatch(1)
                var value = ""
                scenario.onActivity { it.web.evaluateJavascript(js) { result -> value = result; latch.countDown() } }
                assertTrue(latch.await(3, TimeUnit.SECONDS))
                return value
            }
            val fixture = """(() => {
                if (typeof workspaceSnapshot === "undefined" || !workspaceSnapshot || workspaceSnapshot.starting || !nativePort) return false;
                const original = window.codexDispatch;
                window.codexDispatch = async (op, params) => {
                    if (op === "project" || op === "open") {
                        window.lastSidebarAction = op + "/" + params.id;
                        return;
                    }
                    if (op !== "sidebarLayout") return original(op, params);
                    receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,sidebarLayout:{
                        ...workspaceSnapshot.sidebarLayout,[params.key]:params.value}}));
                };
                receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,signedIn:true,accountId:"fixture",
                    username:"Fixture",selected:null,connected:true,inboxUnread:1,
                    inbox:[{id:"inbox-only",title:"Completed report",time:1700000000000,serial:3,unread:1}],recent:[{id:"a",title:"First chat",running:true},{id:"b",title:"Second chat"}],
                    projects:[{id:"first",name:"First project"},{id:"second",name:"Second project"}]}));
                return true;
            })()"""
            val deadline = SystemClock.elapsedRealtime() + 20000
            while (evaluate(fixture) != "true") {
                assertTrue("The fixture should load", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(80)
            }
            fun awaitDescription(label: String) {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (true) {
                    try { onView(withContentDescription(label)).check(matches(isDisplayed())); return }
                    catch (e: androidx.test.espresso.NoMatchingViewException) {
                        if (SystemClock.elapsedRealtime() >= deadline) throw e
                        SystemClock.sleep(60)
                    }
                }
            }
            awaitDescription("Open navigation")
            onView(withContentDescription("Open navigation")).perform(click())
            awaitDescription("Second project")
            SystemClock.sleep(300)  // Allow the drawer entrance to finish before sampling its edge.
            fun center(label: String): IntArray {
                val point = IntArray(2)
                onView(withContentDescription(label)).check { view, _ ->
                    view.getLocationOnScreen(point)
                    point[0] += view.width / 2
                    point[1] += view.height / 2
                }
                return point
            }
            fun drag(start: IntArray, dx: Int, dy: Int, hold: Long, reverseBy: Int = 0, beforeRelease: (() -> Unit)? = null) {
                val down = SystemClock.uptimeMillis()
                fun touch(action: Int, fraction: Float) {
                    val motion = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                        start[0] + dx*fraction, start[1] + dy*fraction, 0)
                    motion.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                    try { instrumentation.sendPointerSync(motion) } finally { motion.recycle() }
                }
                touch(android.view.MotionEvent.ACTION_DOWN, 0f)
                SystemClock.sleep(hold)
                for (i in 1..6) { touch(android.view.MotionEvent.ACTION_MOVE, i/6f); SystemClock.sleep(24) }
                val end = if (reverseBy == 0) 1f else 1f + reverseBy.toFloat() / dx
                if (reverseBy != 0) touch(android.view.MotionEvent.ACTION_MOVE, end)
                beforeRelease?.invoke()
                touch(android.view.MotionEvent.ACTION_UP, end)
                instrumentation.waitForIdleSync()
            }
            fun awaitValue(expression: String, expected: String) {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (evaluate(expression) != "\"$expected\"") {
                    assertTrue("Expected $expression to become $expected", SystemClock.elapsedRealtime() < deadline)
                    SystemClock.sleep(50)
                }
            }
            val drawer = onView(withTagValue(org.hamcrest.Matchers.equalTo<Any>("mobile-sidebar")))
            val edge = IntArray(2)
            var drawerWidth = 0
            drawer.check { view, _ ->
                drawerWidth = view.width
                view.getLocationOnScreen(edge)
                edge[0] += view.width - 4
                edge[1] += view.height / 2
            }
            onView(withContentDescription("Resize sidebar")).check(doesNotExist())
            fun screenX(view: View): Int = IntArray(2).also { view.getLocationOnScreen(it) }[0]
            val chatRow = center("First chat, Working, busy")
            val shortDrag = drawerWidth / 6
            drag(chatRow, -shortDrag, 0, 45) {
                SystemClock.sleep(200)
                drawer.check { view, _ ->
                    assertEquals("The drawer should stay under the finger", -shortDrag.toDouble(), screenX(view).toDouble(), 8.0)
                }
            }
            SystemClock.sleep(400)
            drawer.check { view, _ -> assertEquals("A short, paused drag should reopen", 0f, screenX(view).toFloat(), 2f) }
            assertEquals("null", evaluate("window.lastSidebarAction ?? null"))
            drag(center("Reorder First chat"), -shortDrag, 0, 45) {
                SystemClock.sleep(160)
                drawer.check { view, _ -> assertEquals("A horizontal drag on a grip moves the drawer",
                    -shortDrag.toDouble(), screenX(view).toDouble(), 4.0) }
            }
            SystemClock.sleep(320)
            onView(withText("Move up")).check(doesNotExist())
            val closingFrames = mutableSetOf<Int>()
            drag(edge, -(edge[0]*0.7).toInt(), 0, 45) {
                drawer.check { view, _ ->
                    val atRelease = screenX(view)
                    view.postOnAnimation(object : Runnable {
                        override fun run() {
                            if (!view.isAttachedToWindow) return
                            val x = screenX(view)
                            if (x <= -drawerWidth + 2) return
                            if (x < atRelease - 2 && x > -drawerWidth + 2) closingFrames.add(x)
                            view.postOnAnimation(this)
                        }
                    })
                }
            }
            SystemClock.sleep(350)
            instrumentation.runOnMainSync {
                assertTrue("Expected intermediate positions while closing: $closingFrames", closingFrames.size >= 3)
            }
            awaitDescription("Open navigation")
            val middle = intArrayOf(edge[0] / 2, edge[1])
            drag(middle, 0, -100, 45)
            drawer.check(doesNotExist())
            val fullTravel = drawerWidth + 24
            val reversal = drawerWidth / 10
            fun checkReverse(startX: Int, dx: Int, reverseBy: Int, expected: Int) {
                drag(intArrayOf(startX, middle[1]), dx, 0, 45, reverseBy) {
                    SystemClock.sleep(160)
                    drawer.check { view, _ ->
                        assertEquals("Drawer should follow the reversal at either edge", expected.toDouble(), screenX(view).toDouble(), 4.0)
                    }
                }
                SystemClock.sleep(320)
            }
            checkReverse(16, fullTravel, -reversal, -reversal)
            checkReverse(16 + fullTravel, -fullTravel, reversal, -drawerWidth + reversal)
            drag(middle, (edge[0]*0.6).toInt(), 0, 45)
            awaitDescription("Second project")
            SystemClock.sleep(300)
            drawer.check { view, _ -> assertEquals(drawerWidth, view.width) }
            onView(withText("＋ New chat")).perform(click())
            awaitDescription("Message Codex")
            SystemClock.sleep(300)
            drag(intArrayOf(middle[0], edge[1] / 2), (edge[0]*0.6).toInt(), 0, 45)
            awaitDescription("Second project")
            SystemClock.sleep(300)
            val first = center("First project")
            val second = center("Second project")
            drag(first, 0, second[1]-first[1], 600)
            val until = SystemClock.elapsedRealtime() + 3000
            while (evaluate("workspaceSnapshot.sidebarLayout?.projects?.[0]") != "\"second\"") {
                assertTrue("Dropping should save the project order", SystemClock.elapsedRealtime() < until)
                SystemClock.sleep(50)
            }
            while (center("First project")[1] <= center("Second project")[1]) {
                assertTrue("The saved project order should be rendered", SystemClock.elapsedRealtime() < until)
                SystemClock.sleep(40)
            }
            val chatGrip = center("Reorder First chat")
            drag(chatGrip, 0, center("Reorder Second chat")[1] - chatGrip[1], 20)
            awaitValue("workspaceSnapshot.sidebarLayout?.recent?.[0]", "b")
            onView(withContentDescription("Reorder First chat")).perform(click())
            onView(withText("Move up")).perform(click())
            awaitValue("workspaceSnapshot.sidebarLayout?.recent?.[0]", "a")
            onView(withContentDescription("Second project")).perform(click())
            awaitValue("window.lastSidebarAction", "project/second")
            onView(withContentDescription("Open navigation")).perform(click())
            awaitDescription("First chat, Working, busy")
            onView(withContentDescription("First chat, Working, busy")).perform(click())
            awaitValue("window.lastSidebarAction", "open/a")
            onView(withContentDescription("Open navigation")).perform(click())
            onView(withContentDescription("Inbox (1)")).perform(click())
            waitForDrawerToClose()
            awaitDescription("Completed report, unread reply")
            onView(withContentDescription("Completed report, unread reply")).perform(click())
            awaitValue("window.lastSidebarAction", "open/inbox-only")
            evaluate("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,selected:{id:"long",title:"Long transcript"},
                entries:Array.from({length:80}, (_,n) => ({id:"reply-"+n,type:"agentMessage",text:"Transcript reply "+n}))}))""")
            waitForView(withText("Transcript reply 2"))
            lateinit var transcript: ScrollView
            val inside = IntArray(2)
            var offset = 0
            onView(withText("Transcript reply 2")).check { view, _ ->
                transcript = generateSequence(view) { it.parent as? View }.filterIsInstance<ScrollView>().first()
                transcript.scrollTo(0, 140)
                offset = transcript.scrollY
                transcript.getLocationOnScreen(inside)
                inside[0] += drawerWidth / 6
                inside[1] += transcript.height / 2
            }
            drag(inside, drawerWidth * 2 / 3, drawerWidth / 5, 20) {
                SystemClock.sleep(80)
                assertEquals("A mostly horizontal swipe must preserve the transcript offset", offset, transcript.scrollY)
                drawer.check { view, _ -> assertEquals("The sidebar should follow the diagonal swipe",
                    -drawerWidth / 3.0, screenX(view).toDouble(), 5.0) }
            }
            awaitDescription("Second project")
            SystemClock.sleep(320)
            onView(withContentDescription("Close navigation")).perform(click())
            waitForDrawerToClose()
            drag(inside, 8, -100, 20)
            assertTrue("A vertical swipe must still scroll the chat", transcript.scrollY > offset)
            scenario.onActivity { transcript.fling(2000) }
            drag(inside, drawerWidth * 2 / 3, drawerWidth / 5, 20)
            awaitDescription("Second project")
        }
    }

    @Test fun sidebarKeepsItsLayoutAcrossRotation() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            val fixture = """(() => {
                if (typeof workspaceSnapshot === "undefined" || !workspaceSnapshot || workspaceSnapshot.starting || !nativePort) return false;
                receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, signedIn:true, connected:true,
                    accountId:"fixture", username:"Fixture", selected:null}));
                return true;
            })()"""
            val deadline = SystemClock.elapsedRealtime() + 20000
            while (true) {
                val latch = CountDownLatch(1)
                var ready = false
                scenario.onActivity { it.web.evaluateJavascript(fixture) { result ->
                    ready = result == "true"
                    latch.countDown()
                } }
                assertTrue(latch.await(3, TimeUnit.SECONDS))
                if (ready) break
                assertTrue("The workspace should initialize", SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(60)
            }
            fun rotate(requested: Int, expected: Int) {
                scenario.onActivity { it.requestedOrientation = requested }
                val deadline = SystemClock.elapsedRealtime() + 5000
                var rotated = false
                while (!rotated && SystemClock.elapsedRealtime() < deadline) {
                    scenario.onActivity { rotated = it.resources.configuration.orientation == expected }
                    if (!rotated) SystemClock.sleep(50)
                }
                assertTrue("The workspace should rotate", rotated)
                // The configuration changes before the emulator finishes rotating its input surface.
                InstrumentationRegistry.getInstrumentation().uiAutomation.waitForIdle(400, 5000)
            }
            var originalOrientation = 0
            scenario.onActivity { originalOrientation = it.requestedOrientation }
            try {
                waitForView(withContentDescription("Open navigation"))
                onView(withContentDescription("Open navigation")).perform(click())
                waitForView(withContentDescription("Artifacts"))
                val drawer = onView(withTagValue(org.hamcrest.Matchers.equalTo<Any>("mobile-sidebar")))
                var portraitWidth = 0
                drawer.check { view, _ -> portraitWidth = view.width }
                rotate(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE, Configuration.ORIENTATION_LANDSCAPE)
                waitForView(withContentDescription("Artifacts"))
                drawer.check { view, _ -> assertEquals("Rotation changed the sidebar width", portraitWidth, view.width) }
                onView(withContentDescription("Close navigation")).perform(click())
                waitForView(withContentDescription("Open navigation"))
                rotate(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, Configuration.ORIENTATION_PORTRAIT)
                waitForDrawerToClose()
                onView(withContentDescription("Artifacts")).check(doesNotExist())
                onView(withContentDescription("Open navigation")).perform(click())
                waitForView(withContentDescription("Artifacts"))
            } finally {
                scenario.onActivity { it.requestedOrientation = originalOrientation }
            }
        }
    }

    private fun waitForDrawerToClose() {
        val drawer = onView(withTagValue(org.hamcrest.Matchers.equalTo<Any>("mobile-sidebar")))
        val deadline = SystemClock.elapsedRealtime() + 3000
        while (true) {
            var closed = false
            drawer.check { _, missing -> closed = missing != null }
            if (closed) return
            assertTrue("The closing transition should finish", SystemClock.elapsedRealtime() < deadline)
            SystemClock.sleep(20)
        }
    }

    fun waitForView(matcher: org.hamcrest.Matcher<View>) {
        val deadline = SystemClock.elapsedRealtime() + 6000
        while (true) {
            try { onView(matcher).check(matches(isDisplayed())); return }
            catch (e: androidx.test.espresso.NoMatchingViewException) {
                if (SystemClock.elapsedRealtime() >= deadline) throw e
                SystemClock.sleep(60)
            }
        }
    }

    @Test fun responseActivityFollowsTheLiveTurn() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            fun evaluate(script: String): String {
                val latch = CountDownLatch(1)
                var result = ""
                scenario.onActivity { it.web.evaluateJavascript(script) { value -> result = value; latch.countDown() } }
                assertTrue(latch.await(3, TimeUnit.SECONDS))
                return result
            }
            val until = SystemClock.elapsedRealtime() + 20000
            while (evaluate("Boolean(typeof workspaceSnapshot !== 'undefined' && workspaceSnapshot && !workspaceSnapshot.starting && nativePort)") != "true") {
                assertTrue("The session should initialize", SystemClock.elapsedRealtime() < until)
                SystemClock.sleep(60)
            }
            evaluate("""window.showResponse = entries => receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                signedIn:true, connected:true, accountId:"fixture", reading:false, active:true, activeTurn:"turn",
                selected:{id:"fixture-chat",title:"Response test"},entries}));
                window.summary = {id:"summary",turn:"turn",type:"reasoning",text:"Checking the results.",streaming:true};
                window.showResponse([])""")
            waitForView(withContentDescription("Codex is working"))
            evaluate("showResponse([summary])")
            waitForView(withText("Thinking"))
            waitForView(withText("Checking the results."))
            evaluate("""showResponse([{...summary,streaming:false,summaryDurationMs:2030},
                {type:"agentMessage",turn:"turn",id:"answer",streaming:true,text:"Here are the results."}])""")
            val disclosure = withContentDescription("Thought for 2 seconds")
            waitForView(disclosure)
            waitForView(withText(org.hamcrest.Matchers.containsString("Here are the results.")))
            onView(disclosure).perform(click())
            waitForView(withText("Checking the results."))
        }
    }

    @Test fun hermesRendersHighlightedStreamingCode() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
        ActivityScenario.launch<ReactWorkspaceActivity>(launch).use { scenario ->
            // Use the packaged session document's snapshot shape and its usual port to RN.
            val fixture = """
                (function() {
                  if (typeof workspaceSnapshot === "undefined" || !workspaceSnapshot || workspaceSnapshot.starting || !nativePort) return false;
                  const reply = {id:"test-reply", type:"agentMessage", streaming:true,
                    text:["\u0060\u0060\u0060js","const greeting = 'hello';","\u0060\u0060\u0060"].join("\n")};
                  receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                    signedIn:true, accountId:"test", username:"Test", theme:"binance",
                    selected:{id:"test-chat",title:"Test chat"},entries:[reply],active:true}));
                  return true;
                })()
            """.trimIndent()
            val until = SystemClock.elapsedRealtime() + 20000
            var ready = false
            while (!ready && SystemClock.elapsedRealtime() < until) {
                val result = CountDownLatch(1)
                scenario.onActivity { activity ->
                    activity.web.evaluateJavascript(fixture) { ready = it == "true"; result.countDown() }
                }
                result.await(1, TimeUnit.SECONDS)
                if (!ready) SystemClock.sleep(100)
            }
            assertTrue("The local session document should be ready", ready)
            var verified = false
            var visible = ""
            while (!verified && SystemClock.elapsedRealtime() < until) {
                scenario.onActivity { activity ->
                    val texts = mutableListOf<CharSequence>()
                    collectText(activity.window.decorView, texts)
                    visible = texts.joinToString(" | ")
                    val code = texts.firstOrNull { it.contains("const greeting") } as? Spanned ?: return@onActivity
                    assertTrue("Live caret should follow the code", code.endsWith("▍"))
                    val keyword = code.getSpans(0, 5, ForegroundColorSpan::class.java)
                    assertTrue("Hermes must color the keyword", keyword.any { it.foregroundColor == Color.parseColor("#d9a9fc") })
                    verified = true
                }
                if (!verified) SystemClock.sleep(80)
            }
            assertTrue("Expected a code block, found $visible", verified)
            onView(withContentDescription("Live response")).check(matches(isDisplayed()))
            // Extend a visible reply through the real RN bridge and sample the native viewport.
            lateinit var timeline: ScrollView
            onView(withText(org.hamcrest.Matchers.containsString("const greeting"))).check { codeView, _ ->
                timeline = generateSequence(codeView as View) { it.parent as? View }
                    .filterIsInstance<ScrollView>().first()
            }
            onView(withContentDescription("Message Codex")).check { field, _ ->
                val listLocation = IntArray(2)
                val fieldLocation = IntArray(2)
                timeline.getLocationOnScreen(listLocation)
                field.getLocationOnScreen(fieldLocation)
                assertTrue("Messages should extend behind the floating composer",
                    listLocation[1] + timeline.height >= fieldLocation[1] + field.height)
            }
            val selectable = onView(withText(org.hamcrest.Matchers.containsString("const greeting")))
            selectable.perform(androidx.test.espresso.action.ViewActions.longClick())
            val selectionDeadline = SystemClock.elapsedRealtime() + 2000
            var hasSelection = false
            while (!hasSelection && SystemClock.elapsedRealtime() < selectionDeadline) {
                selectable.check { view, _ ->
                    val field = view as TextView
                    hasSelection = field.selectionStart >= 0 && field.selectionEnd > field.selectionStart
                }
                if (!hasSelection) SystemClock.sleep(30)
            }
            onView(withText("Resume live answer")).check(matches(isDisplayed()))
            assertTrue("Long press should select words in a live code block", hasSelection)
            androidx.test.espresso.Espresso.pressBack()
            onView(withText("Resume live answer")).perform(click())
            onView(withContentDescription("Copy code")).perform(click())
            scenario.onActivity { activity ->
                val clip = activity.getSystemService(ClipboardManager::class.java).primaryClip
                assertEquals("const greeting = 'hello';", clip?.getItemAt(0)?.text?.toString())
            }
            fun growLiveReply(lines: Int) {
                scenario.onActivity { activity ->
                    activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                        motion:"slow", active:true, entries:[{...workspaceSnapshot.entries[0], streaming:true,
                        text:"Streaming a long reply.\n\n".repeat($lines)}]}))""", null)
                }
            }
            fun waitForLiveEnd() {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (SystemClock.elapsedRealtime() < deadline) {
                    var reached = false
                    scenario.onActivity {
                        val end = timeline.getChildAt(0).height - timeline.height
                        reached = end > 100 && end - timeline.scrollY <= 2
                    }
                    if (reached) return
                    SystemClock.sleep(40)
                }
                fail("Live reply should reach the bottom")
            }
            growLiveReply(50)
            waitForLiveEnd()
            // Drag on the transcript, including the native gesture that interrupts following.
            val location = IntArray(2)
            scenario.onActivity { timeline.getLocationOnScreen(location) }
            val x = location[0] + timeline.width / 2
            val from = location[1] + timeline.height / 4
            val to = location[1] + timeline.height / 2
            val shell = InstrumentationRegistry.getInstrumentation().uiAutomation
            android.os.ParcelFileDescriptor.AutoCloseInputStream(
                shell.executeShellCommand("input swipe $x $from $x $to 650")
            ).use { it.readBytes() }
            val pauseDeadline = SystemClock.elapsedRealtime() + 5000
            var paused = false
            while (!paused && SystemClock.elapsedRealtime() < pauseDeadline) {
                scenario.onActivity { activity ->
                    val labels = mutableListOf<CharSequence>()
                    collectText(activity.window.decorView, labels)
                    paused = labels.any { it.toString() == "Latest message ↓" }
                }
                if (!paused) SystemClock.sleep(40)
            }
            assertTrue("Dragging up the history should pause following", paused)
            var readingOffset = 0
            var oldHeight = 0
            scenario.onActivity {
                readingOffset = timeline.scrollY
                oldHeight = timeline.getChildAt(0).height
            }
            growLiveReply(70)
            val deadline = SystemClock.elapsedRealtime() + 5000
            var grown = false
            while (!grown && SystemClock.elapsedRealtime() < deadline) {
                scenario.onActivity { grown = timeline.getChildAt(0).height > oldHeight + 50 }
                if (!grown) SystemClock.sleep(40)
            }
            assertTrue("The live reply should continue while reading", grown)
            scenario.onActivity { assertEquals("Streaming moved the reading position", readingOffset, timeline.scrollY) }
            onView(withText("Latest message ↓")).perform(click())
            waitForLiveEnd()
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, active:false,
                    entries:[{id:"user",turn:"t",type:"userMessage",text:"Select a word here"},
                    {id:"cmd",turn:"t",type:"commandExecution",command:"git status",text:"File listing"},
                    {id:"answer",turn:"t",type:"agentMessage",text:"Here is **your answer**."}]}))""", null)
            }
            val actionsDeadline = SystemClock.elapsedRealtime() + 5000
            var actionsReady = false
            while (!actionsReady && SystemClock.elapsedRealtime() < actionsDeadline) {
                scenario.onActivity { activity ->
                    val texts = mutableListOf<CharSequence>()
                    collectText(activity.window.decorView, texts)
                    actionsReady = texts.any { it.toString() == "Select a word here" }
                }
                if (!actionsReady) SystemClock.sleep(50)
            }
            onView(withText("Select a word here")).perform(androidx.test.espresso.action.ViewActions.longClick())
                .check { view, _ ->
                    val field = view as TextView
                    assertTrue("Long press should select user text", field.selectionEnd > field.selectionStart)
                }
            androidx.test.espresso.Espresso.pressBack()
            onView(withContentDescription("Edit message")).perform(click())
            waitForView(withContentDescription("Edited message"))
            onView(withContentDescription("Edited message")).check(matches(withText("Select a word here")))
            onView(withText("Cancel")).perform(click())
            for ((button, expected) in listOf("Copy message" to "Select a word here", "Copy command" to "git status", "Copy answer" to "Here is **your answer**.")) {
                if (button == "Copy command") {
                    onView(withContentDescription("Execution details")).perform(click())
                    onView(withContentDescription("Command · git status")).perform(click())
                }
                onView(withContentDescription(button)).perform(click())
                scenario.onActivity { activity ->
                    val clip = activity.getSystemService(ClipboardManager::class.java).primaryClip
                    assertEquals(expected, clip?.getItemAt(0)?.text?.toString())
                }
                if (button == "Copy command") onView(withText("Close")).perform(click())
            }
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, active:true,
                    entries:[{id:"table",type:"agentMessage",streaming:true,
                    text:"| Expression | Example |\n| --- | --- |\n| **self-reliance** | Cooking meals |"}]}))""", null)
            }
            val tableDeadline = SystemClock.elapsedRealtime() + 5000
            var tableVisible = false
            while (!tableVisible && SystemClock.elapsedRealtime() < tableDeadline) {
                scenario.onActivity { activity ->
                    val labels = mutableListOf<CharSequence>()
                    collectText(activity.window.decorView, labels)
                    tableVisible = labels.any { it.toString() == "Cooking meals▍" }
                }
                if (!tableVisible) SystemClock.sleep(40)
            }
            assertTrue("Live caret should be in the last table cell", tableVisible)
            fun location(text: String): IntArray {
                val point = IntArray(2)
                onView(withText(text)).check { view, _ -> view.getLocationOnScreen(point) }
                return point
            }
            val firstHeader = location("Expression")
            val secondHeader = location("Example")
            val term = location("self-reliance")
            val example = location("Cooking meals▍")
            assertEquals(firstHeader[0], term[0])
            assertEquals(secondHeader[0], example[0])
            assertTrue(example[0] > term[0] && term[1] > firstHeader[1])
            // Keep an actual older row at the same screen coordinate while the native list grows.
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot, active:false,
                    entries:Array.from({length:80}, (_, n) => ({
                      id:"old-"+n, type:"agentMessage", text:"Older reply "+n
                    }))}))""", null)
            }
            fun waitForLabel(value: String) {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (SystemClock.elapsedRealtime() < deadline) {
                    var found = false
                    scenario.onActivity { activity ->
                        val labels = mutableListOf<CharSequence>()
                        collectText(activity.window.decorView, labels)
                        found = labels.any { it.toString() == value }
                    }
                    if (found) return
                    SystemClock.sleep(40)
                }
                fail("Missing label: "+value)
            }
            waitForLabel("Older reply 4")
            val y = location("Older reply 4")[1]
            scenario.onActivity {
                val origin = IntArray(2)
                timeline.getLocationOnScreen(origin)
                timeline.scrollBy(0, y - origin[1] - timeline.height / 3)
            }
            onView(withText("Older reply 4")).check(matches(isDisplayed()))
            val readingAt = location("Older reply 4")[1]
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                    selected:{...workspaceSnapshot.selected,title:"Additional messages received"},
                    entries:[...workspaceSnapshot.entries,...Array.from({length:16}, (_, n) => ({
                      id:"more-"+n, type:"agentMessage", text:"Additional reply "+n
                    }))]}))""", null)
            }
            waitForLabel("Additional messages received")
            onView(withText("Older reply 4")).check(matches(isDisplayed()))
            assertEquals("Appending replies moved an older message", readingAt, location("Older reply 4")[1])
            // A touch-focus reveal from offscreen selectable text must not drag its parent.
            val oldOffset = timeline.scrollY
            assertTrue(oldOffset > 0)
            onView(withText("Older reply 0")).check { view, _ ->
                view.requestRectangleOnScreen(android.graphics.Rect(0, 0, view.width, view.height), true)
                assertEquals("A touch focus reveal scrolled the conversation", oldOffset, timeline.scrollY)
            }
            // Jump across tall replies interleaved with single-line commands in one tap.
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                    selected:{id:"mixed",title:"Long active conversation"}, active:true,
                    entries:Array.from({length:64}, (_, n) => n === 63
                      ? {id:"tail",type:"agentMessage",text:"Last reply before the next command"}
                      : n % 8 === 0 ? {id:"answer-"+n,type:"agentMessage",text:("Long paragraph. ".repeat(24)+"\n\n").repeat(12)}
                      : {id:"cmd-"+n,type:"commandExecution",command:"Inspect file "+n,status:"completed",text:"output"})}))""", null)
            }
            waitForLabel("Long active conversation")
            waitForLabel("Last reply before the next command")
            waitForLabel("Latest message ↓")
            val jumpTop = location("Latest message ↓")[1]
            val composerTop = IntArray(2)
            onView(withContentDescription("Message Codex")).check { view, _ -> view.getLocationOnScreen(composerTop) }
            assertTrue("The jump control must be above the composer: button="+jumpTop+" composer="+composerTop[1],
                jumpTop < composerTop[1])
            onView(withText("Latest message ↓")).perform(click())
            val endDeadline = SystemClock.elapsedRealtime() + 4000
            var endVisible = false
            var endMetrics = ""
            while (!endVisible && SystemClock.elapsedRealtime() < endDeadline) {
                onView(withText("Last reply before the next command")).check { view, _ ->
                    val scroll = generateSequence(view as View) { it.parent as? View }.filterIsInstance<ScrollView>().first()
                    val at = IntArray(2)
                    view.getLocationOnScreen(at)
                    endVisible = view.getGlobalVisibleRect(android.graphics.Rect()) && at[1]+view.height <= composerTop[1]
                    endMetrics = "offset="+scroll.scrollY+" viewport="+scroll.height+" content="+scroll.getChildAt(0).height+" rowY="+at[1]
                }
                if (!endVisible) SystemClock.sleep(40)
            }
            assertTrue("The final row should be visible after one manual jump: "+endMetrics, endVisible)
            onView(withText("Last reply before the next command")).check { view, _ ->
                val scroll = generateSequence(view as View) { it.parent as? View }.filterIsInstance<ScrollView>().first()
                fun hasVisibleText(v: View): Boolean {
                    if (v is TextView && v.text.isNotBlank()) {
                        val rect = android.graphics.Rect()
                        return v.getGlobalVisibleRect(rect) && rect.top < composerTop[1]
                    }
                    return v is ViewGroup && (0 until v.childCount).any { hasVisibleText(v.getChildAt(it)) }
                }
                for (fraction in listOf(0.2, 0.93, 0.47)) {
                    scroll.scrollTo(0, ((scroll.getChildAt(0).height-scroll.height)*fraction).toInt())
                    assertTrue("The transcript should contain visible text at "+fraction, hasVisibleText(scroll))
                }
            }
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                  canSteer:true,activeTurn:"t",queue:[{id:"q",text:"Queued follow-up",state:"waiting"}]}))""", null)
            }
            waitForLabel("Queued follow-up")
            assertTrue("Queue row must be above the composer", location("Queued follow-up")[1] < composerTop[1])
            onView(withContentDescription("Steer queued message")).check(matches(isEnabled()))
            onView(withContentDescription("Queued message options")).perform(click())
            waitForView(withText("Queued message"))
            onView(withText("Close")).perform(click())
            // Switch this synthetic conversation to an empty new-chat snapshot.
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,
                  selected:null,entries:[],queue:[],active:false,sending:false,reading:false,older:false,
                  connected:false,canSend:true,chatError:null,uncertain:false,mode:"codex",
                  models:[{id:"sample",displayName:"Sample model"}],model:"sample",effort:"high",efforts:["low","medium","high"],canModel:true}))""", null)
            }
            val newChatDeadline = SystemClock.elapsedRealtime() + 10000
            var newChatVisible = false
            while (!newChatVisible && SystemClock.elapsedRealtime() < newChatDeadline) {
                scenario.onActivity { activity ->
                    val labels = mutableListOf<CharSequence>()
                    collectText(activity.window.decorView, labels)
                    visible = labels.joinToString(" | ")
                    newChatVisible = labels.any { it.toString() == "What would you like to build?" }
                }
                if (!newChatVisible) SystemClock.sleep(80)
            }
            assertTrue("Expected new chat, found $visible", newChatVisible)
            onView(withContentDescription("Attach a file")).check(matches(isEnabled()))
            onView(withText("Sample model")).check(matches(isDisplayed()))
            onView(withText("High")).check(matches(isDisplayed()))
            onView(withContentDescription("Message Codex")).check(matches(withHint("Work with Codex")))
            onView(withContentDescription("Attach a file")).perform(click())
            onView(withContentDescription("Files")).check(matches(isDisplayed()))
            onView(withContentDescription("Paste image")).check(matches(isDisplayed()))
            onView(withText("Close")).perform(click())
            onView(withContentDescription("Options")).perform(click())
            onView(withContentDescription("Model, Sample model")).check(matches(isDisplayed()))
            onView(withContentDescription("Reasoning effort, High")).check(matches(isDisplayed()))
            onView(withContentDescription("Model, Sample model")).perform(click())
            onView(withText("Select model")).check(matches(isDisplayed()))
            onView(withContentDescription("Close")).perform(click())
            onView(withContentDescription("Fix a problem")).perform(click())
            onView(withText("Help me investigate and fix ")).check(matches(isDisplayed()))
            val dir = File(ctx.cacheDir, "captured-photos").apply { mkdirs() }
            val image = File.createTempFile("clipboard-test-", ".png", dir)
            val png = android.util.Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGPUCO1hYGBgYGBgYoABABJ6AQ2KRyevAAAAAElFTkSuQmCC", 0)
            image.writeBytes(png)
            try {
                val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".apkprovider", image)
                val installed = CountDownLatch(1)
                scenario.onActivity { activity ->
                    activity.web.evaluateJavascript("""window.uploadWorkspaceStream = async (transfer, name, mime, bytes, thumbnail) => {
                      window.pastedImageOk = mime === "image/png" && bytes.length === ${png.size} && bytes[0] === 137
                        && typeof thumbnail === "string" && thumbnail.startsWith("data:image/");
                      receiveWorkspaceState(JSON.stringify({...workspaceSnapshot,attachments:[
                        {id:"pasted",name:"Screenshot.png",mime,thumbnail}
                      ]}));
                    }""") { installed.countDown() }
                }
                assertTrue(installed.await(5, TimeUnit.SECONDS))
                scenario.onActivity { activity ->
                    activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(
                        ClipData.newUri(activity.contentResolver, "Screenshot", uri))
                    val input = activity.currentFocus as EditText
                    assertTrue(input.onTextContextMenuItem(android.R.id.paste))
                }
                val deadline = SystemClock.elapsedRealtime() + 8000
                var uploaded = false
                while (!uploaded && SystemClock.elapsedRealtime() < deadline) {
                    val read = CountDownLatch(1)
                    scenario.onActivity { it.web.evaluateJavascript("window.pastedImageOk === true") { v ->
                        uploaded = v == "true"; read.countDown()
                    } }
                    read.await(1, TimeUnit.SECONDS)
                    if (!uploaded) SystemClock.sleep(50)
                }
                assertTrue("System Paste should deliver the original image and a thumbnail", uploaded)
                var thumbnailVisible = false
                val renderDeadline = SystemClock.elapsedRealtime() + 5000
                while (!thumbnailVisible && SystemClock.elapsedRealtime() < renderDeadline) {
                    scenario.onActivity { activity ->
                        val preview = activity.window.decorView.findViewWithTag<View>("attachment-thumbnail")
                        thumbnailVisible = preview?.getGlobalVisibleRect(android.graphics.Rect()) == true
                    }
                    if (!thumbnailVisible) SystemClock.sleep(50)
                }
                assertTrue("The pasted image should appear in the composer", thumbnailVisible)
                onView(withContentDescription("Remove Screenshot.png")).check(matches(isDisplayed()))
                onView(withText("Help me investigate and fix ")).check(matches(isDisplayed()))
            } finally {
                scenario.onActivity { it.getSystemService(ClipboardManager::class.java).clearPrimaryClip() }
                image.delete()
            }
            val captured = CountDownLatch(1)
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""(() => {
                  const previous = window.codexDispatch;
                  window.testSubmits = [];
                  window.codexDispatch = (op, params) => op === "send"
                    ? window.testSubmits.push(params.text) : previous(op, params);
                })()""") { captured.countDown() }
            }
            assertTrue(captured.await(5, TimeUnit.SECONDS))
            fun waitForSends(count: Int) {
                val deadline = SystemClock.elapsedRealtime() + 5000
                while (SystemClock.elapsedRealtime() < deadline) {
                    val checked = CountDownLatch(1)
                    var matches = false
                    scenario.onActivity { it.web.evaluateJavascript(
                        """testSubmits.length === $count && testSubmits.every(v => v === "Help\nme investigate and fix ")"""
                    ) { value -> matches = value == "true"; checked.countDown() } }
                    checked.await(1, TimeUnit.SECONDS)
                    if (matches) return
                    SystemClock.sleep(50)
                }
                fail("Expected $count submissions with the edited multiline text")
            }
            scenario.onActivity { activity ->
                val field = activity.currentFocus as EditText
                assertTrue("The insertion caret should be visible", field.isCursorVisible)
                val tint = field.textCursorDrawable?.colorFilter as? android.graphics.BlendModeColorFilter
                assertEquals("The caret should contrast with the dark composer", Color.parseColor("#f0be55"), tint?.color)
                field.setSelection(4, 5)
                fun enter(modifiers: Int) {
                    val now = SystemClock.uptimeMillis()
                    for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
                        field.dispatchKeyEvent(KeyEvent(now, now, action, KeyEvent.KEYCODE_ENTER, 0, modifiers))
                    }
                }
                enter(KeyEvent.META_CTRL_ON)
                assertEquals("Help\nme investigate and fix ", field.text.toString())
                assertEquals(5, field.selectionStart)
                enter(0)
            }
            waitForSends(1)
            scenario.onActivity { (it.currentFocus as EditText).onEditorAction(EditorInfo.IME_ACTION_SEND) }
            waitForSends(2)
            // Keep the synthetic account while passing the real section preference through Dart.
            val sidebarReady = CountDownLatch(1)
            scenario.onActivity { activity ->
                activity.web.evaluateJavascript("""(() => {
                  const fixture = {...workspaceSnapshot,
                    projects:[{id:"p",name:"Drawer project"}], recent:[{id:"r",title:"Drawer chat"}]};
                  const publish = window.receiveWorkspaceState;
                  window.receiveWorkspaceState = raw => publish(JSON.stringify({
                    ...fixture, sidebarExpanded: JSON.parse(raw).sidebarExpanded,
                  }));
                  const dispatch = window.codexDispatch;
                  window.codexDispatch = (op, params) => op === "toggleSidebarSection"
                    ? dispatch(op, {section: params.section}) : dispatch(op, params);
                  publish(JSON.stringify(fixture));
                })()""") { sidebarReady.countDown() }
            }
            assertTrue(sidebarReady.await(5, TimeUnit.SECONDS))
            androidx.test.espresso.Espresso.closeSoftKeyboard()
            onView(withContentDescription("Open navigation")).perform(click())
            val settings = onView(withContentDescription("Settings"))
            val drawerDeadline = SystemClock.elapsedRealtime() + 3000
            var drawerOpen = false
            while (!drawerOpen && SystemClock.elapsedRealtime() < drawerDeadline) {
                settings.check { view, _ -> drawerOpen = view != null && isCompletelyDisplayed().matches(view) }
                if (!drawerOpen) SystemClock.sleep(16)
            }
            val project = onView(withContentDescription("Drawer project"))
            val recentChat = onView(withContentDescription("Drawer chat"))
            onView(withContentDescription("Projects")).perform(click())
            project.check(androidx.test.espresso.assertion.ViewAssertions.doesNotExist())
            recentChat.check(matches(isDisplayed()))
            onView(withContentDescription("Recent chats")).perform(click())
            recentChat.check(androidx.test.espresso.assertion.ViewAssertions.doesNotExist())
            onView(withContentDescription("Projects")).perform(click())
            project.check(matches(isDisplayed()))
            onView(withContentDescription("Recent chats")).perform(click())
            recentChat.check(matches(isDisplayed()))
            settings.check(matches(isCompletelyDisplayed())).perform(click())
            waitForDrawerToClose()
            onView(withText("New chat defaults")).check(matches(isDisplayed()))
            onView(withContentDescription("Model default, Server default")).perform(click())
            onView(withText("Default model")).check(matches(isDisplayed()))
            onView(withText("Close")).perform(click())
            onView(withContentDescription("Reasoning default, Model default")).check(matches(isDisplayed()))
            onView(withContentDescription("Access default, Host policy")).check(matches(isDisplayed()))
        }
    }
}
