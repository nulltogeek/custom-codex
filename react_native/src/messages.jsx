import BrandMark, { LiveDot, LoadingMark } from "./BrandMark";
import React, { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { Animated, View, Text, Image, Pressable, ScrollView, Alert, Linking, Platform, useWindowDimensions } from "react-native";
import { outputCitations } from "../../bridge/output-citations";
import MarkdownIt from "markdown-it";
import { common, createLowlight } from "lowlight";
import { Label, Button, Card, Field, Row, Sheet, KeepHorizontalGesture, useColors } from "./ui";
import { plainText, textDirection } from "./textDirection";
import dart from "highlight.js/lib/languages/dart";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import { LiveCursor, Motion } from "./motion";
import { copy } from "./connection";
import { composerIcon } from "./composerIcons";

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
const isWebLink = href => /^https?:\/\//i.test(href ?? "");
const web = Platform.OS === "web";

function inlineLink(href, fileLinks) {
  if (isWebLink(href)) return web
    ? { href, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } }
    : { onPress: () => Linking.openURL(href).catch(() =>
        Alert.alert("Could not open this link", href)) };
  const download = fileLinks?.get(href);
  return download ? { onPress: download } : null;
}

function canSelectInline(tokens, fileLinks) {
  // Selectable Android Text handles touches itself, including taps on link spans.
  return web || !tokens?.some(token => token.type === "link_open" &&
    (isWebLink(token.attrGet("href")) || fileLinks?.has(token.attrGet("href"))));
}
const highlight = createLowlight({ ...common, dart, dockerfile });
const syntaxColors = {
  keyword: "#d9a9fc",
  string: "#a7dbad",
  number: "#ffbd93",
  literal: "#ffbd93",
  comment: "#a0aea7",
  title: "#8ecdf8",
  attr: "#ffe39b",
  attribute: "#ffe39b",
  property: "#abd9fa",
  tag: "#84c0ff",
  name: "#87c9ff",
  type: "#8fdad3",
  built_in: "#8fdad3",
  symbol: "#ffbe99",
  variable: "#f0c1a6",
  meta: "#b1adff",
  regexp: "#bada9a",
  selector: "#aed58f",
  "selector-class": "#aed58f",
  "selector-tag": "#84c0ff",
  deletion: "#ffaaa5",
  addition: "#a7dbad",
  bullet: "#ffbd93",
};
function colored(node, i) {
  if (node.type === "text") return node.value;
  const cls = (node.properties?.className || [])
    .map((x) => x.replace("hljs-", ""))
    .find((x) => syntaxColors[x]);
  return (
    <Text key={i} style={cls ? { color: syntaxColors[cls] } : undefined}>
      {node.children.map(colored)}
    </Text>
  );
}
const autoLanguages = [
  "javascript",
  "python",
  "json",
  "bash",
  "sql",
  "xml",
  "css",
  "cpp",
  "java",
  "yaml",
];
const aliases = {
  jsx: "javascript",
  tsx: "typescript",
  py: "python",
  kt: "kotlin",
  yml: "yaml",
  sh: "bash",
  html: "xml",
};

function CopyButton({ label, text, onDark = false, iconOnly = false }) {
  const c = useColors();
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copyText() {
    try {
      await copy(text);
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed · Retry");
    }
  }
  if (iconOnly) {
    return <Pressable accessibilityRole="button" accessibilityLabel={feedback || label} onPress={copyText}
      style={({pressed, hovered}) => ({alignSelf:"flex-start", width:44, height:44, borderRadius:10,
        alignItems:"center", justifyContent:"center", backgroundColor:pressed || hovered ? c.panel : "transparent"})}>
      {feedback ? <Label style={{color:feedback === "Copied" ? c.accent : c.error, fontSize:18}}>
        {feedback === "Copied" ? "✓" : "!"}
      </Label> : <Image accessible={false} source={composerIcon("copy")}
        style={{width:18, height:18, tintColor:c.muted}} />}
    </Pressable>;
  }
  return (
    <Button label={label} quiet style={{ alignSelf: "flex-start", ...(onDark && { backgroundColor: "#e1e6eb" }) }}
      onPress={copyText}>
      {onDark ? <Text style={{ color: "#28313c" }}>{feedback || label}</Text> : feedback || label}
    </Button>
  );
}

function Code({ token, cursor }) {
  const keepGesture = React.useContext(KeepHorizontalGesture);
  const hint = token.info?.trim().toLowerCase().split(/\s/)[0] || "";
  const requested = aliases[hint] || hint;
  const text = token.content.replace(/\n$/, "");
  const lang = useMemo(() => {
    if (highlight.registered(requested)) return requested;
    const sample = text.slice(0, 1200);
    if (!sample.trim() || /^.{1025}/m.test(sample)) return "";
    try {
      return (
        highlight.highlightAuto(sample, { subset: autoLanguages }).data
          ?.language || ""
      );
    } catch {
      return "";
    }
  }, [requested, text.slice(0, 1200)]);
  const body = useMemo(() => {
    if (lang && text.length <= 65536 && !/^.{4097}/m.test(text)) {
      try {
        return highlight.highlight(lang, text).children.map(colored);
      } catch {}
    }
    return text;
  }, [lang, text]);
  return (
    <View
      style={{
        backgroundColor: "#1c212a",
        padding: 12,
        borderRadius: 9,
        gap: 5,
      }}
    >
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={{ fontSize: 12, color: "#bac7d6" }}>
          {hint || lang || "code"}
        </Text>
        <CopyButton label="Copy code" text={text} onDark />
      </Row>
      <ScrollView horizontal onTouchStart={keepGesture}>
        <Text
          accessible
          selectable
          style={{
            fontFamily: "monospace",
            fontSize: 13,
            lineHeight: 19,
            color: "#ebf5ea",
            writingDirection: "ltr", textAlign: "left",
            ...(Platform.OS === "web" && { direction: "ltr", unicodeBidi: "isolate" }),
          }}
        >
          {body}
          {cursor}
        </Text>
      </ScrollView>
    </View>
  );
}
// Keep the committed prefix fully legible while the latest delta fades in.
function IncomingText({ text, style, ink, muted, duration }) {
  const previous = useRef("");
  const prefix = useMemo(() => text.startsWith(previous.current) ? previous.current : "", [text]);
  const fade = useRef(new Animated.Value(0)).current;
  useLayoutEffect(() => {
    previous.current = text;
    fade.setValue(0);
    const animation = Animated.timing(fade, {
      toValue: 1, duration, isInteraction: false, useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [text, duration, fade]);
  return <Text style={style}>{prefix}<Animated.Text testID="incoming-text" style={{
    color: fade.interpolate({ inputRange: [0, 1], outputRange: [muted, ink] }),
  }}>{text.slice(prefix.length)}</Animated.Text></Text>;
}

function inline(tokens, c, fileLinks, fadeDuration) {
  let bold = 0, em = 0, strike = 0, link;
  const rendered = [];
  for (const [i, t] of tokens.entries()) {
    switch (t.type) {
      case "strong_open": bold++; continue;
      case "strong_close": bold--; continue;
      case "em_open": em++; continue;
      case "em_close": em--; continue;
      case "s_open": strike++; continue;
      case "s_close": strike--; continue;
      case "link_open": {
        const href = t.attrGet("href");
        const action = inlineLink(href, fileLinks);
        if (action) link = { action, role: isWebLink(href) ? "link" : "button", children: [] };
        continue;
      }
      case "link_close":
        if (link) {
          rendered.push(
            <Text key={i} accessibilityRole={link.role}
              accessibilityLabel={link.role === "button" ? "Download " + plainText(link.children) : undefined}
              {...link.action}
              style={{ color: c.accent, textDecorationLine: "underline" }}>
              {link.children}
            </Text>
          );
          link = undefined;
        }
        continue;
    }
    const parts = link?.children ?? rendered;
    if (t.type === "softbreak" || t.type === "hardbreak") {
      parts.push("\n");
    } else if (link && t.type === "text" && !bold && !em && !strike) {
      parts.push(t.content);
    } else {
      const code = t.type === "code_inline";
      const style = {
        fontWeight: bold ? "bold" : undefined,
        fontStyle: em ? "italic" : undefined,
        fontFamily: code ? "monospace" : undefined,
        ...(code && { writingDirection: "ltr", ...(web && { direction: "ltr", unicodeBidi: "isolate" }) }),
        backgroundColor: code ? c.panel : undefined,
        textDecorationLine: strike ? "line-through" : undefined,
      };
      parts.push(fadeDuration && i === tokens.length - 1 && t.type === "text" && !link
        ? <IncomingText key={i} text={t.content} style={style} duration={fadeDuration} ink={c.ink} muted={c.muted} />
        : <Text key={i} style={style}>{t.content}</Text>);
    }
  }
  return rendered;
}
function MarkdownTable({ rows, alignments, cursor, fileLinks }) {
  const keepGesture = React.useContext(KeepHorizontalGesture);
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const [availableWidth, setWidth] = useState(0);
  const columns = rows[0].length;
  const minWidth = Math.ceil(108 * fontScale);
  const width = Math.max(availableWidth, columns * minWidth + 2);
  // Use the same widths for every row and give prose more room than short labels.
  const weights = Array(columns).fill(12);
  for (const row of rows) {
    row.forEach((cell, index) => {
      weights[index] = Math.max(weights[index], Math.min(cell.content.length, 48));
    });
  }
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const extra = width - 2 - columns * minWidth;
  const web = Platform.OS === "web";
  return (
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ alignSelf: "stretch", minWidth: 0 }}>
      <ScrollView horizontal onTouchStart={keepGesture} nestedScrollEnabled>
        <View role={web ? "table" : undefined}
          style={{ width, borderWidth: 1, borderColor: c.sectionBorder, borderRadius: 8, overflow: "hidden" }}>
          {rows.map((row, r) => (
            <View key={r} role={web ? "row" : undefined} style={{
              flexDirection: "row", borderTopWidth: r > 0 ? 1 : 0, borderColor: c.border,
              backgroundColor: r === 0 ? c.panel : c.surface,
            }}>
              {row.map((cell, col) => (
                <View key={col} role={web ? (r === 0 ? "columnheader" : "cell") : undefined}
                  style={{ width: minWidth + extra * weights[col] / totalWeight, paddingHorizontal: 10,
                    paddingVertical: 8, borderStartWidth: col > 0 ? 1 : 0, borderColor: c.border }}>
                  <Label selectable={canSelectInline(cell.children, fileLinks)} style={{ fontWeight: r === 0 ? "700" : undefined,
                    ...(alignments[col] && { textAlign: alignments[col] }) }}>
                    {inline(cell.children || [], c, fileLinks)}
                    {r === rows.length - 1 && col === row.length - 1 && cursor}
                  </Label>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

export const Markdown = React.memo(function Markdown({ text, live = false, paused = false, fileLinks, color }) {
  const motion = useContext(Motion);
  const tokens = useMemo(() => md.parse(text || "", {}), [text]),
    c = useColors();
  const list = [],
    result = [];
  let prefix = "",
    heading = false,
    quote = 0,
    tableStart = 0,
    tableRows = null,
    alignments = [];
  const last = live
    ? tokens.reduce(
        (index, t, i) =>
          ["inline", "code_block", "fence", "table_close", "hr"].includes(t.type)
            ? i
            : index,
        -1,
      )
    : -1;
  const caret = live ? <LiveCursor color={c.accent} paused={paused} /> : null;
  tokens.forEach((t, i) => {
    switch (t.type) {
      case "heading_open":
        heading = true;
        break;
      case "heading_close":
        heading = false;
        break;
      case "blockquote_open":
        quote++;
        break;
      case "blockquote_close":
        quote--;
        break;
      case "bullet_list_open":
        list.push(null);
        break;
      case "ordered_list_open":
        list.push(Number(t.attrGet("start") || 1));
        break;
      case "ordered_list_close":
      case "bullet_list_close":
        list.pop();
        break;
      case "list_item_open":
        prefix =
          list[list.length - 1] == null
            ? "• "
            : String(list[list.length - 1]++) + ". ";
        break;
      case "fence":
      case "code_block":
        result.push(
          <Code key={i} token={t} cursor={i === last ? caret : null} />,
        );
        break;
      case "table_open":
        tableStart = i;
        tableRows = [];
        alignments = [];
        break;
      case "tr_open":
        tableRows.push([]);
        break;
      case "th_open":
        alignments.push(t.attrGet("style")?.match(/^text-align:(left|center|right)$/)?.[1]);
        break;
      case "table_close":
        result.push(<MarkdownTable key={tableStart} rows={tableRows}
          alignments={alignments} cursor={i === last ? caret : null} fileLinks={fileLinks} />);
        tableRows = null;
        break;
      case "hr":
        result.push(
          <View key={i} style={{ borderTopWidth: 1, borderColor: c.border }} />,
        );
        break;
      case "inline":
        if (tableRows) {
          tableRows[tableRows.length - 1].push(t);
          break;
        }
        result.push(
          <Label
            key={i}
            selectable={canSelectInline(t.children, fileLinks)}
            variant={heading ? "heading" : undefined}
            style={{ color: color ?? c.ink, ...textDirection(t.content),
              paddingRight: textDirection(t.content).writingDirection === "rtl" ? (list.length + quote) * 10 : 0,
              paddingLeft: textDirection(t.content).writingDirection === "ltr" ? (list.length + quote) * 10 : 0 }}
          >
            {prefix}
            {inline(t.children || [], c, fileLinks, i === last && !paused && !motion.reduced ? motion.duration : 0)}
            {i === last && caret}
          </Label>,
        );
        prefix = "";
        break;
    }
  });
  if (live && (last < 0 || tokens[last].type === "hr"))
    result.push(<Label key="cursor">{caret}</Label>);
  return <View style={{ gap: 7 }}>{result}</View>;
});

function DownloadFile({ filename, download, threadId, entry, source }) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false), c = useColors();
  const [link, setLink] = useState(null);
  useEffect(() => {
    if (Platform.OS !== "web" || !source || !threadId || !globalThis.crypto?.subtle) return;
    let current = true;
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)).then(bytes => {
      if (!current) return;
      const file = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,"0")).join("");
      const query = new URLSearchParams({threadId, turnId:entry.turn || "", itemId:entry.id, file});
      setLink({source, threadId, itemId:entry.id, turn:entry.turn, href:"/v1/chat-file?" + query});
    }).catch(() => {});
    return () => { current = false; };
  }, [source, threadId, entry.id, entry.turn]);
  const href = link && link.source === source && link.threadId === threadId &&
    link.itemId === entry.id && link.turn === entry.turn ? link.href : undefined;
  async function save() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await download(); }
    finally { pending.current = false; setBusy(false); }
  }
  if (href) return <Text accessibilityRole="link" href={href} hrefAttrs={{download:filename}}
    onPress={event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); save();
    }} style={{alignSelf:"flex-start", paddingVertical:8, fontWeight:"600", color:c.accent, textDecorationLine:"underline"}}>
    {busy ? "Downloading " : "Download "}{filename}
  </Text>;
  return <Button loading={busy} disabled={busy} label={"Download " + filename}
    style={{alignSelf:"flex-start", maxWidth:"100%"}} onPress={save}>Download {filename}</Button>;
}

// Keep the native text spans stable under the selection handles while new deltas arrive.
function ReplyText({ entry, act, threadId }) {
  const [held, setHeld] = useState(null);
  const [showResume, setShowResume] = useState(false);
  const started = useRef(null);
  const text = held ?? entry.text;
  const output = useMemo(() => {
    const refs = outputCitations(text || "");
    if (!refs.length) return {text, paths:[]};
    let body = "", offset = 0;
    for (const ref of refs) {
      body += text.slice(offset, ref.start);
      offset = ref.end;
    }
    return {text:(body + text.slice(offset)).trim(), paths:[...new Set(refs.map(ref => ref.path))]};
  }, [text]);
  const fileLinks = useMemo(() => new Map((entry.files ?? []).flatMap((file, index) => {
    if (!file.source) return [];
    return [[md.normalizeLink(file.source), () => act("download", {item:entry.id, index})]];
  })), [act, entry.files, entry.id]);
  function start() {
    if (!entry.streaming || held !== null || started.current !== null) return;
    started.current = Date.now();
    setHeld(entry.text);
  }
  function finish() {
    if (started.current === null) return;
    if (Date.now() - started.current < 400) setHeld(null);
    else setShowResume(true);
    started.current = null;
  }
  return (
    <View>
      <View onTouchStart={start} onTouchEnd={finish} onTouchCancel={finish}>
        <Markdown text={output.text} live={entry.streaming || held !== null} paused={held !== null} fileLinks={fileLinks} />
      </View>
      {output.paths.map(path => <DownloadFile key={path} filename={path.split("/").pop()} source={path} entry={entry} threadId={threadId}
        download={() => act("download", {item:entry.id, outputPath:path})} />)}
      {showResume && (
        <Button quiet style={{ alignSelf: "flex-start" }} onPress={() => {
          setHeld(null);
          setShowResume(false);
        }}>
          {entry.streaming ? "Resume live answer" : "Show latest answer"}
        </Button>
      )}
    </View>
  );
}

export function Questions({ questions, submit, disabled }) {
  const [answers, set] = useState({}),
    [index, at] = useState(0),
    [busy, working] = useState(false);
  const q = questions[index];
  if (!q) return null;
  const key = q.id || String(index),
    value = answers[key] || "";
  const all = questions.map((v, i) => answers[v.id || String(i)]?.trim());
  const choose = (v) => set((a) => ({ ...a, [key]: v }));
  return (
    <View style={{ gap: 8 }}>
      <Label variant="small">
        {q.header || "Question"} · {index + 1} / {questions.length}
      </Label>
      <Label>{q.question || q.title}</Label>
      {(q.options || []).map((o, i) => {
        const label = typeof o === "string" ? o : o.label;
        return (
          <Button
            key={i}
            selected={value === label}
            onPress={() => choose(label)}
          >
            {label}
            {o.description ? " · " + o.description : ""}
          </Button>
        );
      })}
      <Field
        label="Your answer"
        value={value}
        onChangeText={choose}
        secureTextEntry={q.isSecret}
      />
      <Row>
        {index > 0 && <Button onPress={() => at(index - 1)}>Previous</Button>}
        {index + 1 < questions.length ? (
          <Button disabled={!value.trim()} onPress={() => at(index + 1)}>
            Next
          </Button>
        ) : (
          <Button
            primary
            loading={busy}
            disabled={disabled || busy || all.some((a) => !a)}
            onPress={async () => {
              working(true);
              try {
                await submit(all);
              } finally {
                working(false);
              }
            }}
          >
            Send answers
          </Button>
        )}
      </Row>
    </View>
  );
}
export function Request({ request, act, connected }) {
  const [content, set] = useState(""),
    [error, fail] = useState(""),
    [busy, working] = useState(false);
  const { params: p = {}, method, requestId: id } = request;
  async function respond(result) {
    if (busy) return;
    working(true);
    try {
      await act("respond", { id, result });
    } finally {
      working(false);
    }
  }
  const choices = (pairs) =>
    pairs.map(([label, result]) => (
      <Button
        key={label}
        disabled={!connected || busy}
        onPress={() => respond(result)}
      >
        {label}
      </Button>
    ));
  let controls;
  if (method === "item/tool/requestUserInput")
    controls = (
      <Questions
        questions={p.questions || []}
        disabled={!connected || busy}
        submit={(answers) =>
          respond({
            answers: Object.fromEntries(
              p.questions.map((q, i) => [q.id, { answers: [answers[i]] }]),
            ),
          })
        }
      />
    );
  else if (method === "item/permissions/requestApproval")
    controls = choices([
      ["Allow this turn", { permissions: p.permissions, scope: "turn" }],
      ["Allow for session", { permissions: p.permissions, scope: "session" }],
      ["Deny", { permissions: {}, scope: "turn" }],
    ]);
  else if (method === "mcpServer/elicitation/request")
    controls = (
      <>
        <Label>{p.message}</Label>
        <Label variant="mono">
          {JSON.stringify(p.requestedSchema, null, 2)}
        </Label>
        <Field
          label="Response as JSON"
          value={content}
          multiline
          onChangeText={set}
        />
        {error && <Label variant="error">{error}</Label>}
        <Button
          disabled={!connected || busy}
          onPress={() => {
            try {
              respond({
                action: "accept",
                content: JSON.parse(content || "{}"),
              });
            } catch {
              fail("Enter valid JSON.");
            }
          }}
        >
          Send response
        </Button>
        {choices([["Decline", { action: "decline" }]])}
      </>
    );
  else {
    const legacy = ["applyPatchApproval", "execCommandApproval"].includes(
      method,
    );
    const values = legacy
      ? ["approved", "approved_for_session", "denied", "abort"]
      : ["accept", "acceptForSession", "decline", "cancel"];
    controls = choices(
      values.flatMap((decision, i) =>
        p.availableDecisions?.length && !p.availableDecisions.includes(decision)
          ? []
          : [
              [
                ["Allow once", "Allow for session", "Deny", "Cancel"][i],
                { decision },
              ],
            ],
      ),
    );
  }
  return (
    <Card>
      <Label variant="heading">
        {method === "item/tool/requestUserInput"
          ? "Input requested"
          : "Approval required"}
      </Label>
      {[p.reason, p.command, p.cwd, p.permissions]
        .filter(Boolean)
        .map((v, i) => (
          <Label key={i} selectable>
            {typeof v === "string" ? v : JSON.stringify(v, null, 2)}
          </Label>
        ))}
      {busy && method !== "item/tool/requestUserInput" && <LoadingMark label="Sending response" />}
      {controls}
    </Card>
  );
}

function CommandActivity({ entry, command }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const failed = entry.status === "failed" || (entry.exitCode != null && entry.exitCode !== 0);
  const status = failed ? "Failed" : entry.commandRunning ? "Running" : ({
    completed: "Completed", declined: "Declined", interrupted: "Interrupted", inProgress: "Ended",
  }[entry.status] || "Command");
  const title = command?.trim().split(/\r?\n/, 1)[0] || "Shell command";
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={status + " · " + title}
        onPress={() => setOpen(true)} style={({ pressed, hovered }) => ({
          flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44,
          paddingHorizontal: 9, borderRadius: 10,
          backgroundColor: pressed || hovered ? c.surface : "transparent",
        })}>
        {entry.commandRunning ? <LiveDot label="Running command" /> :
          <Label variant="mono" style={{ color: c.muted }}>›_</Label>}
        <Label variant="mono" numberOfLines={1} style={{ flex: 1, color: c.ink }}>{title}</Label>
        <Label variant="small" style={{ color: failed ? c.error : c.muted }}>{status}</Label>
        <Label variant="muted">›</Label>
      </Pressable>
      {open && <Sheet title="Command details" close={() => setOpen(false)} dock>
        <Label variant="small">{entry.exitCode != null ? status + " · Exit " + entry.exitCode : status}</Label>
        {!!command && <View style={{ padding: 12, borderRadius: 12, gap: 4, backgroundColor: c.panel }}>
          <Label selectable variant="mono">{command}</Label>
          <CopyButton label="Copy command" text={command} />
        </View>}
        {!!entry.text && <Label variant="small">Output</Label>}
        {entry.text ? <Label selectable variant="mono">{entry.text}</Label>
          : <Label variant="muted">{entry.commandRunning ? "Waiting for output…" : "No output recorded."}</Label>}
      </Sheet>}
    </>
  );
}

export function ExecutionGroup({ entry, expanded, toggle, ...messageProps }) {
  const c = useColors();
  const running = entry.entries.some(item => item.commandRunning || item.streaming);
  return <View testID="execution-group" style={{ gap: 7 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Execution details"
      accessibilityState={{ expanded }} {...(Platform.OS === "web" && { "aria-expanded": expanded })} onPress={toggle}
      style={({ pressed, hovered }) => ({ flexDirection: "row", alignItems: "center", gap: 8,
        minHeight: 42, paddingHorizontal: 10, borderRadius: 10,
        backgroundColor: pressed || hovered ? c.surface : c.panel })}>
      <Label variant="muted">{expanded ? "⌄" : "›"}</Label>
      <Label variant="small" style={{ flex: 1 }}>Execution details · {entry.entries.length}</Label>
      {running && <LiveDot label="Execution in progress" />}
    </Pressable>
    {expanded && <View style={{ gap: 7, paddingStart: 10, borderStartWidth: 1, borderColor: c.border }}>
      {entry.entries.map(item => <Message key={item.id} entry={item} {...messageProps} />)}
    </View>}
  </View>;
}

export function Message({ entry: e, threadId, preview, act, canAnswer, edit }) {
  const [expanded, expand] = useState(false),
    c = useColors();
  const user = e.type === "userMessage";
  const reply = e.type === "agentMessage";
  const tool = !user && !reply;
  const isCommand = e.type === "commandExecution";
  const isError = e.type === "error" || ["failed", "error"].includes(e.status);
  const command = Array.isArray(e.command) ? e.command.join(" ") : e.command;
  return (
    <View
      style={{
        gap: 7,
        paddingVertical: isCommand ? 0 : user ? 13 : 7,
        paddingHorizontal: user ? 16 : 0,
        borderRadius: user ? 21 : 0,
        ...(user && { borderBottomEndRadius: 6 }),
        alignSelf: user ? "flex-end" : "stretch",
        backgroundColor: user ? c.userBubble : "transparent",
        maxWidth: user ? "90%" : "100%",
      }}
    >
      {isCommand ? <CommandActivity entry={e} command={command} /> :
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        {reply && (e.streaming ? <LiveDot label="Live response" style={{marginHorizontal:6}} /> : <BrandMark size={21} />)}
        <Label variant="small" style={{ color: user ? c.userInk : c.ink, ...(user && {marginEnd:"auto"}) }}>
        {{
          userMessage: "You",
          agentMessage: "Codex",
          commandExecution: "Command",
          reasoning: "Reasoning",
          fileChange: "Changed files",
          turnDiff: "Final changes",
        }[e.type] || e.type}
        </Label>
        {user && !!e.text && <CopyButton iconOnly label="Copy message" text={e.text} />}
        {user && !!e.turn && edit && (
          <Pressable accessibilityRole="button" accessibilityLabel="Edit message"
            onPress={() => edit(e)} style={{ minWidth:44, minHeight:44, alignItems:"center", justifyContent:"center" }}>
            <Label style={{ color: c.userInk, fontSize: 17 }}>✎</Label>
          </Pressable>
        )}
      </View>}
      {isCommand ? null : isError ? (
        <Label selectable variant="error">{e.text || e.status}</Label>
      ) : tool ? (
        <>
          {!!command && (
            <>
              <Label selectable variant="mono">{command}</Label>
              <CopyButton label="Copy command" text={command} />
            </>
          )}
          <Button
            quiet
            style={{ alignItems: "flex-start", paddingHorizontal: 0 }}
            onPress={() => expand(!expanded)}
          >
            {expanded ? "Hide details" : "Show details"}
          </Button>
          {expanded && (
            <Label selectable variant="mono">
              {e.text || e.status}
            </Label>
          )}
        </>
      ) : e.type === "userMessage" ? (
        /https?:\/\//i.test(e.text) || /(^|\n) {0,3}(`{3,}|~{3,})/.test(e.text) ? (
          <Markdown text={e.text} color={c.userInk} />
        ) : (
          <Label selectable style={{ color: c.userInk }}>
            {e.text}
          </Label>
        )
      ) : (
        <ReplyText entry={e} act={act} threadId={threadId} />
      )}
      {!isCommand && e.status && <Label variant="muted">{e.status}</Label>}
      {e.files?.map((f, i) => (
        <View key={i} style={{gap:4}}>
          <Button onPress={() => preview(f.name, { item:e.id, index:i })}>{f.name}</Button>
          {(reply || e.type === "imageGeneration") &&
            <DownloadFile entry={e} threadId={threadId} source={f.source} filename={f.filename || f.name} download={() => act("download", { item:e.id, index:i })} />}
        </View>
      ))}
      {e.questions?.length > 0 &&
        (e.answered ? (
          <Label variant="muted">Answer sent</Label>
        ) : (
          <Questions
            questions={e.questions}
            disabled={!canAnswer}
            submit={(answers) =>
              act("asyncAnswer", {
                item: e.id,
                text: e.questions
                  .map((q, i) => q.title + "\n" + answers[i])
                  .join("\n\n"),
              })
            }
          />
        ))}
      {reply && !!e.text && <CopyButton iconOnly label="Copy answer" text={e.text} />}
    </View>
  );
}
