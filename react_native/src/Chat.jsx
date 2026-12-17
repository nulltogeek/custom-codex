import { LoadingMark } from "./BrandMark";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Platform, ScrollView, useWindowDimensions, View } from "react-native";
import { Button, Field, Label, Row, Sheet, useColors } from "./ui";
import { beginDictation, listenForImagePaste } from "./connection";
import useChatScroll from "./useChatScroll";
import QueueTray from "./QueueTray";
import NewChat from "./NewChat";
import { AttachmentPicker, AttachmentProgress, AttachmentStrip, ComposerToolbar } from "./ComposerTools";
import { ComposerPopover } from "./ComposerPopover";
import { ExecutionGroup, Message, Request } from "./messages";
import { WaitingDots, ThinkingSummary } from "./ResponseActivity";
import { isThinkingSummary, transcriptRows } from "./transcript";

function MessageSeparator() {
  return <View style={{ height: 10 }} />;
}

function LiveCaptions({rows, error}) {
  const scroll = useRef(null), follow = useRef(true);
  return <View style={{paddingHorizontal:12, paddingBottom:5}}>
    {!!error && <Label variant="error">{error}</Label>}
    {!rows.length && !error && <Label variant="muted">Waiting for speech…</Label>}
    {!!rows.length && <ScrollView ref={scroll} nestedScrollEnabled style={{maxHeight:124}}
      onScroll={({nativeEvent:e}) => {
        follow.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 32;
      }} scrollEventThrottle={100} onContentSizeChange={() => {
        if (follow.current) scroll.current?.scrollToEnd({animated:false});
      }}>
      {rows.map(row => <View key={row.id}>
        <Label variant="small">{row.speaker}</Label>
        <Label selectable>{row.text}</Label>
      </View>)}
    </ScrollView>}
  </View>;
}

export default function Chat({ s, act, showPreview, request, report }) {
  const c = useColors(),
    [draft, D] = useState(s.draft),
    [menu, M] = useState(""),
    [picking, P] = useState(false);
  const input = useRef(null), accessAnchor = useRef(null), modelAnchor = useRef(null);
  const [edit, setEdit] = useState(null);
  const editBusy = useRef(false);
  async function resend() {
    if (editBusy.current || !s.canSend) return;
    editBusy.current = true;
    setEdit({ ...edit, busy: true, error: "" });
    try {
      await request("editMessage", scoped({ item: edit.id, text: edit.text, removed: edit.removed }));
      setEdit(null);
    } catch (error) {
      setEdit({ ...edit, busy: false, error: error.message });
    } finally {
      editBusy.current = false;
    }
  }
  const lastVersion = useRef(s.composerVersion);
  const rows = useMemo(() => transcriptRows(s.entries), [s.entries]);
  const working = s.connected && s.active && !s.stopping && !s.uncertain && !s.reading;
  const responding = working && !s.desktopApprovalPending && !s.pending.length;
  const latestActivity = useMemo(() => {
    for (let i = s.entries.length - 1; i >= 0; i--) {
      const entry = s.entries[i];
      if (entry.type === "userMessage") continue;
      const current = s.activeTurn ? entry.turn === s.activeTurn : entry.streaming || entry.commandRunning;
      if (current) return entry;
    }
  }, [s.entries, s.activeTurn]);
  const waiting = responding && !latestActivity;
  const [openGroups, setOpenGroups] = useState({});
  const { displayedEntries, scrollProps, showLatest, jumpToLatest } = useChatScroll(rows, s.active && !s.reading, s.followLive !== false);
  useEffect(() => {
    if (lastVersion.current !== s.composerVersion) {
      lastVersion.current = s.composerVersion;
      D(s.draft);
    }
  }, [s.composerVersion, s.draft]);
  function write(text) {
    D(text);
    act("draft", { text });
  }
  const scoped = (params) => ({ _thread: s.selected?.id || "", ...params });
  const chatAct = (op, p = {}) => act(op, scoped(p));
  const dictation = useRef(null);
  const [dictating, setDictating] = useState(false);
  useEffect(() => {
    setDictating(false);
    return () => {
      const previous = dictation.current;
      dictation.current = null;
      previous?.cancel();
    };
  }, [s.composerGeneration, s.voiceCallId, s.selected?.archived]);
  async function dictate() {
    if (dictation.current) { dictation.current.stop(); return; }
    if (s.voicePhase || s.sending || s.selected?.archived) return;
    let session;
    try {
      session = beginDictation(s.dictationLanguage || "");
      dictation.current = session;
      setDictating(true);
      const text = await session.result;
      if (dictation.current === session && text) {
        await request("appendDictation", scoped({text, generation:s.composerGeneration}));
      }
    } catch (e) {
      if (!session || dictation.current === session) report(e.message);
    } finally {
      if (dictation.current === session) {
        dictation.current = null;
        setDictating(false);
      }
    }
  }
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 600 || fontScale > 1.4;
  const modelOptions = s.models.map(m => [m.id || m.model, m.displayName || m.model || m.id]);
  const modelLabel = s.model && (modelOptions.find(([id]) => id === s.model)?.[1] || s.model);
  const effortLabel = s.effort && s.effort[0].toUpperCase() + s.effort.slice(1);
  const modelDisplay = modelLabel ? modelLabel.replace(/^GPT-(?=\d)/i, "") : "Default model";
  const newChat =
    !s.selected &&
    !s.entries.length &&
    !s.reading &&
    !s.sending &&
    !s.active &&
    !s.older &&
    !s.pending.length &&
    !s.queue.length &&
    !s.uncertain &&
    !s.chatError;
  const attaching = useRef(false);
  async function attach(source, files) {
    M("");
    if (attaching.current || s.uploading || s.sending) {
      report("Wait for the current attachment or message to finish.");
      return;
    }
    attaching.current = true;
    P(true);
    try {
      const params = scoped({ projectId: s.projectId });
      if (files) await request("pickedFiles", { ...params, files });
      else await request("pick", { ...params, source });
    } catch (e) {
      report(e.message);
    } finally {
      attaching.current = false;
      P(false);
    }
  }
  const onPaste = useRef(null);
  onPaste.current = (files) => attach("clipboard", files);
  useEffect(
    () => listenForImagePaste(input.current, (files) => onPaste.current(files)),
    [newChat, s.selected?.archived],
  );
  const submitting = useRef(false);
  const canSubmit = (text) =>
    !dictation.current && !attaching.current && !picking && !s.uploading && !s.sending &&
    (s.canSend || s.canQueue) && (!!text.trim() || s.attachments.length > 0);

  async function submit(text, queue = false) {
    if (submitting.current || !canSubmit(text)) return;
    submitting.current = true;
    try {
      await chatAct("send", { text, queue });
    } finally {
      submitting.current = false;
    }
  }

  function webKeyPress(event) {
    const key = event.nativeEvent;
    if (key.key !== "Enter" || key.isComposing || key.keyCode === 229 ||
        key.altKey || key.metaKey || key.shiftKey) return;
    event.preventDefault();
    if (key.repeat) return;
    const field = event.target;
    if (key.ctrlKey) {
      field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
      write(field.value);
    } else {
      submit(field.value);
    }
  }

  const [composerHeight, setComposerHeight] = useState(0);
  const hasDock = !s.selected?.archived || s.queue.length > 0;
  const inset = hasDock ? composerHeight : 0;
  const composer = (
    <View testID="composer-card" style={{
      alignSelf:"center", width:"100%", maxWidth:760, borderRadius:21,
      backgroundColor:c.dark ? "#333333" : c.surface, paddingTop:4, paddingBottom:1,
      ...(!c.dark && (Platform.OS === "web" ? {boxShadow:"0 1px 8px rgba(0,0,0,0.10)"} : {elevation:2})),
    }}>
      {s.attachments.length > 0 && <View style={{paddingHorizontal:10, paddingTop:6}}>
        <AttachmentStrip files={s.attachments} preview={showPreview}
          remove={index => chatAct("removeAttachment", { index })}/>
      </View>}
      {!!s.voiceNotice && <Row style={{paddingHorizontal:12}}>
        <Label variant="error" style={{flex:1}}>{s.voiceNotice}</Label>
        <Button quiet onPress={() => act("dismissVoice")}>Dismiss</Button>
      </Row>}
      {!!s.voicePhase && <Row style={{ paddingHorizontal:12, flexWrap:"wrap" }}>
        <Label style={{flexGrow:1}} accessibilityLiveRegion="polite">{s.voicePhase}</Label>
        <Button quiet selected={s.voiceMuted} label={s.voiceMuted ? "Unmute microphone" : "Mute microphone"}
          onPress={() => act("voiceMute", {callId:s.voiceCallId, muted:!s.voiceMuted})}>
          {s.voiceMuted ? "Unmute" : "Mute"}
        </Button>
        <Button quiet selected={s.voiceTranscribing}
          onPress={() => act("voiceTranscribe", {callId:s.voiceCallId, enabled:!s.voiceTranscribing})}>
          {s.voiceTranscribing ? "Hide captions" : "Captions"}
        </Button>
        <Button quiet onPress={() => act("voiceStop", {callId:s.voiceCallId})}>End voice</Button>
      </Row>}
      {s.voiceTranscribing && <LiveCaptions rows={s.voiceCaptions} error={s.voiceCaptionError}/>}
      {s.uploadProgress && <AttachmentProgress upload={s.uploadProgress} />}
      {dictating && <Label variant="muted" accessibilityLiveRegion="polite" style={{paddingHorizontal:12}}>Listening…</Label>}
      <Field multiline ref={input} nativeID="chat-composer" enterKeyHint="send"
        {...(Platform.OS === "web" ? {onKeyPress:webKeyPress, rows:1} : {
          cursorColor:c.accent, selectionHandleColor:c.accent, caretHidden:false,
          submitBehavior:"submit", onSubmitEditing:event => submit(event.nativeEvent.text),
        })}
        label="Message Codex" placeholder="Work with Codex" placeholderTextColor={c.dark ? "#a5a5a5" : c.muted}
        value={draft} editable={!s.sending} onChangeText={write}
        style={{minHeight:49, maxHeight:125, paddingHorizontal:12, paddingVertical:10,
          fontSize:15, lineHeight:21, backgroundColor:"transparent", borderWidth:0,
          ...(Platform.OS === "web" && {outlineStyle:"none", fieldSizing:"content", caretColor:c.accent, cursor:"text"})}}/>
      {s.active && (draft.trim().length > 0 || s.attachments.length > 0) &&
        <Row style={{justifyContent:"flex-end", paddingHorizontal:8, gap:2}}>
          {s.canSteer && <Button quiet disabled={!canSubmit(draft)} onPress={() => chatAct("send", {text:draft, steer:true})}>Steer</Button>}
          {s.canQueue && <Button quiet disabled={!canSubmit(draft)} onPress={() => submit(draft, true)}>Queue</Button>}
        </Row>}
      <ComposerToolbar dictate={dictate} dictating={dictating} openVoice={() => M("voice")} voiceActive={!!s.voicePhase} accessAnchor={accessAnchor} modelAnchor={modelAnchor} s={s} model={modelDisplay} effort={effortLabel} picking={picking}
        attach={() => M("attach")} options={() => M("options")} access={() => M("access")}
        submit={() => submit(draft)} sendEnabled={canSubmit(draft) && (!s.desktopDirectFollowups || s.canSend)} stop={() => chatAct("stop")}/>
    </View>
  );
  return (
    <View style={{ flex: 1 }}>
      {newChat ? (
        <NewChat
          mode={s.mode}
          hasAttachments={s.attachments.length > 0}
          onChoose={(prompt) => {
            write(prompt);
            if (Platform.OS === "web") input.current?.focus({ preventScroll: true });
            else input.current?.focus();
          }}
        >
          {composer}
        </NewChat>
      ) : (
          <View style={{ flex: 1 }}>
            <FlatList
              {...scrollProps}
              // History is paged by the session. Keep its loaded rows measured:
              // a tall reply is a poor height estimate for adjacent command rows.
              initialNumToRender={Math.max(1, displayedEntries.length)}
              data={displayedEntries}
              keyExtractor={(e) => e.id}
              removeClippedSubviews={false}
              keyboardShouldPersistTaps="always"
              ItemSeparatorComponent={MessageSeparator}
              contentContainerStyle={{ width: "100%", maxWidth: 800, alignSelf: "center",
                paddingHorizontal: compact ? 18 : 30, paddingTop: 18, paddingBottom: 14 + inset, flexGrow: 1 }}
              ListHeaderComponent={
                <>
                  {s.older && (
                    <Button
                      disabled={s.reading}
                      onPress={() => chatAct("older")}
                    >
                      Load earlier messages
                    </Button>
                  )}
                  {s.reading && !s.entries.length && (
                    <LoadingMark label="Loading conversation" />
                  )}
                </>
              }
              renderItem={({ item }) => isThinkingSummary(item) ? (
                <ThinkingSummary entry={item} live={responding && item.streaming && latestActivity?.id === item.id} />
              ) : item.type === "executionGroup" ? (
                <ExecutionGroup entry={item} threadId={s.selected?.id} act={chatAct} preview={showPreview}
                  expanded={!!openGroups[(s.selected?.id || "") + ":" + item.id]}
                  toggle={() => { const key = (s.selected?.id || "") + ":" + item.id;
                    setOpenGroups(current => ({ ...current, [key]: !current[key] })); }} />
              ) : (
                <Message
                  entry={item}
                  threadId={s.selected?.id}
                  act={chatAct}
                  preview={showPreview}
                  edit={s.selected && !s.selected.archived && !s.desktopDirectFollowups ? e => setEdit({
                    id: e.id, text: e.text, files: e.editAttachments || [], removed: [],
                  }) : null}
                  canAnswer={
                    s.connected &&
                    !s.uncertain &&
                    !s.sending &&
                    !s.reading &&
                    !s.pending.length &&
                    !s.selected?.archived
                  }
                />
              )}
              ListFooterComponent={
                <View style={{ gap: 7 }}>
                  {waiting && <WaitingDots />}
                  {s.pending.map((r) => (
                    <Request
                      key={r.requestId}
                      request={r}
                      act={chatAct}
                      connected={s.connected}
                    />
                  ))}
                  {!!s.chatError && <Label variant="error">{s.chatError}</Label>}
                  {s.uncertain && (
                    <Button onPress={() => chatAct("ack")}>
                      I checked the chat history
                    </Button>
                  )}
                </View>
              }
            />
            <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
              {showLatest && (inset > 0 || s.selected?.archived) && (
                <Button onPress={jumpToLatest} style={{ alignSelf: "flex-end", marginEnd: 12, marginBottom: 8 }}>
                  Latest message ↓
                </Button>
              )}
              {hasDock && (
                <View pointerEvents="box-none" onLayout={e => setComposerHeight(e.nativeEvent.layout.height)}
                  style={{ paddingHorizontal: compact ? 8 : 20, paddingBottom: compact ? 8 : 12 }}>
                  {s.queue.length > 0 && <QueueTray messages={s.queue} canSteer={s.canSteer}
                    steer={id => chatAct("steerQueued", {id, expectedTurn:s.activeTurn})}
                    update={(id, retry = false) => chatAct("queue", {id, retry})} />}
                  {working && s.desktopApprovalPending && (
                    <Label variant="small" style={{ paddingHorizontal: 12, paddingVertical: 5 }}>
                      Waiting for approval in Codex Desktop
                    </Label>
                  )}
                  {!s.selected?.archived && composer}
                </View>
              )}
            </View>
          </View>
      )}
      {edit && (
        <Sheet title="Edit message" close={() => { if (!editBusy.current) setEdit(null); }}>
          <Label variant="muted">
            {s.canRevertMessage
              ? "Resending replaces this exchange and removes later messages from this chat. Changes to files stay on disk."
              : "Resending keeps the earlier history and archives the previous version of this chat."}
          </Label>
          <Field label="Edited message" multiline value={edit.text} editable={!edit.busy}
            onChangeText={text => setEdit({ ...edit, text })}
            style={{ minHeight: 88, maxHeight: 220 }} />
          {edit.files.filter(f => !edit.removed.includes(f.index)).map(f => (
            <Row key={f.index}>
              <Label>{f.name}</Label>
              <Button quiet disabled={edit.busy} label={"Remove " + f.name}
                onPress={() => setEdit({ ...edit, removed: [...edit.removed, f.index] })}>Remove</Button>
            </Row>
          ))}
          {!!edit.error && <Label variant="error">{edit.error}</Label>}
          {s.active && <Button disabled={s.stopping || !s.connected} onPress={() => chatAct("stop")}>Stop work</Button>}
          <Row>
            <Button disabled={edit.busy} onPress={() => setEdit(null)}>Cancel</Button>
            <Button primary loading={edit.busy} disabled={edit.busy || !s.canSend ||
              (!edit.text.trim() && edit.removed.length === edit.files.length)} onPress={resend}>
              Save &amp; resend
            </Button>
          </Row>
        </Sheet>
      )}
      {(menu === "options" || menu === "access") && <ComposerPopover initial={menu === "access" ? "access" : "effort"} anchor={menu === "access" ? accessAnchor : modelAnchor} modelDisplay={modelDisplay} s={s} models={modelOptions} apply={chatAct} close={() => M("")} />}
      {menu === "voice" && <Sheet title="Live voice" close={() => M("")} dock>
        <Label>Talk with Codex in real time. Speak over a reply to interrupt it.</Label>
        <Button primary onPress={() => {
          M(""); chatAct("voiceStart", {generation:s.composerGeneration});
        }}>Start voice call</Button>
      </Sheet>}
      {menu === "attach" && <AttachmentPicker close={() => M("")} choose={attach}
        maxBytes={s.capabilities.maxStreamingUploadBytes ?? s.capabilities.maxUploadBytes ?? 100 * 1024 * 1024} />}
    </View>
  );
}
