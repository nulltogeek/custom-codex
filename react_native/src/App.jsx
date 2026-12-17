import BrandMark, { LoadingMark } from "./BrandMark";
import React, { useEffect, useRef, useState } from "react";
import {
  BackHandler,
  Dimensions,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Switch,
  View,
  useColorScheme,
  useWindowDimensions,
} from "react-native";
import { dispatch, subscribe } from "./connection";
import {
  Button,
  Card,
  Colors,
  Field,
  Form,
  Label,
  Row,
  Sheet,
  palette,
  themes,
  useColors,
} from "./ui";
import { Motion, speeds, useReducedMotion } from "./motion";
import BrowserUpdate from "./BrowserUpdate";
import Sidebar from "./Sidebar";
import WorkspaceDrawer from "./WorkspaceDrawer";
import SidebarChatStatus, { chatStatusLabel } from "./SidebarChatStatus";
import Chat from "./Chat";
import { accessChoices, Choice, useModelRefresh } from "./ComposerPopover";
import Files from "./Files";
import ApkDownload from "./ApkDownload";
import ResponseNotificationSettings from "./ResponseNotificationSettings";
import previewVoices from "./previewVoices.json";

function ChatDefaults({ s, act }) {
  const [field, setField] = useState(null);
  useModelRefresh(field === "model", act);
  const defaults = s.chatDefaults || { model:"", effort:"", access:"host" };
  const titles = { model:"Model", effort:"Reasoning", access:"Access" };
  const options = {
    model:[["", "Server default"], ...s.models.map(m => [m.id || m.model, m.displayName || m.model || m.id])],
    effort:[["", "Model default"], ...(s.defaultEffortLevels || []).map(level => [level, level[0].toUpperCase() + level.slice(1)])],
    access:s.accessModes.map(id => [id, ...(accessChoices[id] || [id])]),
  };
  return <Card>
    <Label variant="heading">New chat defaults</Label>
    {Object.entries(titles).map(([key, title]) => {
      const value = options[key].find(([id]) => id === defaults[key])?.[1] || options[key][0]?.[1];
      return <Pressable key={key} accessibilityRole="button" accessibilityLabel={title + " default, " + value}
        onPress={() => setField(key)} style={{minHeight:44, flexDirection:"row", alignItems:"center", gap:12}}>
        <Label style={{flex:1}}>{title}</Label>
        <Label variant="muted" numberOfLines={1} style={{flexShrink:1}}>{value} ›</Label>
      </Pressable>;
    })}
    {field && <Sheet dock title={"Default " + titles[field].toLowerCase()} close={() => setField(null)}>
      {options[field].map(([id, label, detail]) => <Choice key={id} label={label} detail={detail}
        selected={defaults[field] === id} onPress={() => {
          act("chatDefault", {field, value:id});
          setField(null);
        }}/>)}
    </Sheet>}
  </Card>;
}

function LiveVoiceSettings({ s, act }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) return () => { dispatch("stopVoicePreview").catch(() => {}); };
  }, [open]);
  const label = id => id ? id[0].toUpperCase() + id.slice(1) : "Provider default";
  return <Card>
    <Label variant="heading">Live voice</Label>
    <Label variant="muted">Choose the voice you hear on your next call.</Label>
    <Button label={"Speaking voice, " + label(s.callVoice)} onPress={() => setOpen(true)}>
      {label(s.callVoice)} ›
    </Button>
    {open && <Sheet dock title="Speaking voice" close={() => setOpen(false)}>
      {!!s.voicePreviewError && <Label variant="error" accessibilityLiveRegion="polite">{s.voicePreviewError}</Label>}
      {["", ...s.capabilities.realtimeVoices].map(id => {
        const playing = s.voicePreview === (id || "default");
        return <Row key={id}>
          <View style={{flex:1}}>
            <Choice label={label(id)} selected={s.callVoice === id} onPress={() => {
              act("callVoice", {value:id});
              setOpen(false);
            }}/>
          </View>
          {previewVoices.includes(id || "default") ? <Button quiet label={(playing ? "Stop preview for " : "Preview ") + label(id)}
            onPress={() => playing ? act("stopVoicePreview") : act("previewVoice", {voice:id})}>
            {playing ? "Stop" : "Preview"}
          </Button> : <Label variant="muted">Preview unavailable</Label>}
        </Row>;
      })}
    </Sheet>}
  </Card>;
}

function Login({ s, act }) {
  const c = useColors(),
    [name, N] = useState(""),
    [password, P] = useState(""),
    [signup, S] = useState(false),
    [shown, H] = useState(false);
  const submit = () => {
    if (name.trim() && password && !s.signingIn)
      act("login", { name, password, signup });
  };
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        alignItems: "center",
        padding: 22,
      }}
    >
      <Card style={{ width: "100%", maxWidth: 420, padding: 26, gap: 16 }}>
        {s.signingIn
          ? <LoadingMark size={48} label="Connecting" style={{ alignSelf: "flex-start" }} />
          : <BrandMark size={48} />}
        <Label variant="title">Codex</Label>
        <Label variant="heading">
          {signup ? "Create an account" : "Sign in"}
        </Label>
        <Field
          label="Username"
          autoComplete="username"
          value={name}
          onChangeText={N}
        />
        <Field
          label="Password"
          autoComplete={signup ? "new-password" : "current-password"}
          secureTextEntry={!shown}
          value={password}
          onChangeText={P}
          onSubmitEditing={submit}
        />
        <Row>
          <Button quiet onPress={() => H(!shown)}>
            {shown ? "Hide password" : "Show password"}
          </Button>
        </Row>
        {!!s.error && <Label variant="error">{s.error}</Label>}
        <Button
          primary
          disabled={!name.trim() || !password || s.signingIn}
          onPress={submit}
        >
          {s.signingIn ? "Connecting…" : signup ? "Create account" : "Sign in"}
        </Button>
        <Button quiet onPress={() => S(!signup)}>
          {signup ? "Back to sign in" : "Create an account"}
        </Button>
      </Card>
    </ScrollView>
  );
}

function Workspace({ s, request, act, report }) {
  const c = useColors(),
    { width: windowWidth } = useWindowDimensions(),
    wide = Platform.OS === "web" && windowWidth >= 850 && !window.matchMedia("(pointer: coarse)").matches;
  // Use the same drawer width in either orientation, including on phones with a keyboard open.
  const screen = Dimensions.get("screen");
  const available = wide ? windowWidth : Math.min(windowWidth, screen.width, screen.height);
  const maxWidth = Math.max(100, Math.min(wide ? 560 : 520, available - (wide ? 400 : 32)));
  const savedWidth = s.sidebarLayout?.[wide ? "desktopWidth" : "drawerWidth"];
  const defaultWidth = wide ? 224 : Math.min(available * 0.86, 340);
  const sidebarWidth = Math.round(Math.min(maxWidth, Math.max(180, savedWidth ?? defaultWidth)));
  const [page, G] = useState(s.selected ? "Conversation" : "Chats"),
    [menu, M] = useState(null),
    [drawer, D] = useState(false);
  useEffect(() => {
    if (s.voicePhase && (page !== "Conversation" || drawer || menu)) act("voiceStop");
  }, [s.voicePhase, page, drawer, menu]);
  const [dismissedApprovals, setDismissedApprovals] = useState([]);
  const approvalAlert = s.connected && (s.approvalAlerts || []).find(alert =>
    !dismissedApprovals.includes(alert.key) &&
    (page !== "Conversation" || s.selected?.id !== alert.id));
  const approvalTitle = approvalAlert && (
    approvalAlert.title ||
    s.recent.find(chat => chat.id === approvalAlert.id)?.title ||
    s.chats.find(chat => chat.id === approvalAlert.id)?.title ||
    "Another chat"
  );
  const [projectQuery, searchProjects] = useState("");
  const [sidebar, side] = useState(true),
    [query, Q] = useState(""),
    [scope, filter] = useState("All"),
    [fileProject, fp] = useState(null);
  const timer = useRef(null),
    fileNavigation = useRef(null),
    fileOrigin = useRef("Projects"),
    restore = useRef(!s.selected),
    stamp = useRef(0);
  const project = s.projects.find(
    (p) => p.id === (s.selected?.projectId || s.projectId),
  );
  useEffect(() => {
    if (restore.current && s.selected) {
      restore.current = false;
      G("Conversation");
    }
  }, [s.selected?.id]);
  const openedNotification = useRef(s.notificationOpenVersion || 0);
  useEffect(() => {
    if ((s.notificationOpenVersion || 0) !== openedNotification.current) {
      openedNotification.current = s.notificationOpenVersion || 0;
      restore.current = false;
      M(null); D(false); G("Conversation");
    }
  }, [s.notificationOpenVersion]);
  useEffect(() => () => clearTimeout(timer.current), []);
  function cancelSearch() {
    clearTimeout(timer.current);
  }
  function leaveFiles(action) {
    D(false);
    if (page === "Files" && fileNavigation.current) fileNavigation.current.guard(action);
    else action();
  }
  function nav(to, id = null) {
    cancelSearch();
    restore.current = false;
    stamp.current++;
    M(null);
    D(false);
    Q("");
    searchProjects("");
    filter("All");
    if (to === "New chat") {
      act("new");
      G("Conversation");
      return;
    }
    if (to === "Chats" || to === "Search" || to === "Archived") {
      act("project", { id });
      if (to === "Archived") act("filter", { archived: true });
    }
    G(to);
  }
  function showConversation() {
    restore.current = false;
    cancelSearch();
    stamp.current++;
    D(false);
    M(null);
    G("Conversation");
  }
  function open(chat, inboxSerial) {
    showConversation();
    act("open", { id: chat.id, ...(inboxSerial && {inboxSerial}) });
  }
  function back() {
    if (menu) {
      M(null);
      return true;
    }
    if (drawer) {
      D(false);
      return true;
    }
    if (page === "Files" && fileNavigation.current) return fileNavigation.current.back();
    if (page !== "Chats") {
      nav("Chats", s.projectId);
      return true;
    }
    return false;
  }
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    if (Platform.OS === "web") {
      const pop = () => {
        if (backRef.current())
          window.history.pushState({ workspace: true }, "", "");
      };
      if (!window.history.state?.workspace)
        window.history.pushState({ workspace: true }, "", "");
      window.addEventListener("popstate", pop);
      return () => window.removeEventListener("popstate", pop);
    }
    const sub = BackHandler.addEventListener("hardwareBackPress", () =>
      backRef.current(),
    );
    return () => sub.remove();
  }, []);
  const close = () => M(null);
  async function editor(p = null) {
    try {
      const key = await request("projectKey");
      D(false);
      M({ type: "project", project: p, key });
    } catch (e) {
      report(e.message);
    }
  }
  async function preview(name, params) {
    const n = ++stamp.current,
      context = { ...params, _thread: s.selected?.id || "" };
    M({ type: "preview", name, params: context, loading: true });
    try {
      const value = await request("preview", context);
      if (n === stamp.current)
        M((m) =>
          m?.type === "preview" ? { ...m, ...value, loading: false } : m,
        );
    } catch (e) {
      if (n === stamp.current) {
        close();
        report(e.message);
      }
    }
  }
  function changeFilter(text = query, kind = scope) {
    Q(text);
    filter(kind);
    cancelSearch();
    timer.current = setTimeout(
      () =>
        act("filter", {
          query: text,
          archived: page === "Archived",
          pinned: kind === "Pinned",
          agents: kind === "Agents",
        }),
      190,
    );
  }
  function fileScreen(p) {
    fileOrigin.current = page;
    fp(p);
    G("Files");
    M(null);
    D(false);
  }
  async function update() {
    D(false);
    if (Platform.OS === "android" || s.apkVersion) {
      act("checkUpdate");
      return;
    }
    M({ type: "download" });
    try {
      const m = await request("updateInfo");
      if (
        !/^[a-f0-9]{64}$/.test(m.sha256) ||
        m.applicationId !== "dev.nulltogeek.codexremote.web" ||
        !Number.isSafeInteger(m.size) ||
        m.size <= 0 ||
        m.size > 128 * 1024 * 1024
      )
        throw Error("Invalid APK information.");
      M((current) =>
        current?.type === "download" ? { ...current, manifest: m } : current,
      );
    } catch (e) {
      M((current) =>
        current?.type === "download"
          ? { ...current, error: e.message }
          : current,
      );
    }
  }
  const navContent = (
    <Sidebar
      width={sidebarWidth}
      s={s}
      page={page}
      nav={(to, id) => leaveFiles(() => nav(to, id))}
      open={chat => leaveFiles(() => open(chat))}
      createProject={() => leaveFiles(() => editor())}
      update={update}
      saveOrder={(key, value) => act("sidebarLayout", {key, value})}
      toggleSection={(section) => act("toggleSidebarSection", { section })}
      search={() => leaveFiles(() => nav("Search"))}
      close={() => (wide ? side(false) : D(false))}
    />
  );
  const selectedProject = s.projects.find((p) => p.id === s.projectId);
  const title =
    page === "Conversation"
      ? s.selected?.title || "New chat"
      : page === "Chats"
        ? selectedProject?.name || "Chats"
        : page;
  const a = menu?.chat,
    p = menu?.project;
  function chatForm(type) {
    M({ type, chat: a });
  }
  const archiveBlocked =
    a &&
    (a.running ||
      a.pending ||
      s.sending ||
      (s.reading && s.selected?.id === a.id));
  const matches = s.projects.filter((p) =>
    [p.name, ...(p.rootPaths || [])].some((value) =>
      String(value).toLowerCase().includes(projectQuery.toLowerCase().trim()),
    ),
  );
  const content =
    page === "Conversation" ? (
      <Chat
        key={s.selected?.id || "new:" + s.projectId}
        s={s}
        act={act}
        request={request}
        report={report}
        showPreview={preview}
      />
    ) : page === "Files" && fileProject ? (
      <Files
        project={fileProject}
        request={request}
        navigationRef={fileNavigation}
        close={() => G(fileOrigin.current)}
      />
    ) : (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        refreshControl={
          page !== "Settings" ? (
            <RefreshControl
              refreshing={page === "Inbox" ? !!s.inboxLoading : page === "Projects" ? s.loadingProjects : s.listing}
              onRefresh={() => act(page === "Inbox" ? "inbox" : "refresh")}
            />
          ) : undefined
        }
        contentContainerStyle={{ padding: 18, gap: 12 }}
      >
        {page === "Inbox" ? (
          <>
            {!!s.inboxError && <Label variant="error">{s.inboxError}</Label>}
            {!!s.inboxError && <Button disabled={!s.connected} onPress={() => act("inbox")}>Retry</Button>}
            {(s.inbox || []).map(item => {
              const known = s.recent.find(chat => chat.id === item.id) || s.chats.find(chat => chat.id === item.id);
              const name = item.title || known?.title || "Chat " + item.id.slice(0, 8);
              const unread = !!item.unread;
              return <Pressable key={item.id} accessibilityRole="button"
                accessibilityLabel={name + (unread ? ", unread reply" : ", read reply")}
                onPress={() => open(item, item.serial)} disabled={!s.connected}
                style={({pressed}) => ({backgroundColor:pressed ? c.panel : c.surface, borderRadius:12,
                  padding:14, gap:3})}>
                <Label numberOfLines={2} style={{fontWeight:unread ? "700" : "400"}}>{name}</Label>
                <Label variant="muted">{unread ? "Unread" : "Read"} · {new Date(item.time).toLocaleString()}</Label>
              </Pressable>;
            })}
            {s.inboxLoading ? <LoadingMark label="Loading inbox" /> : s.inboxNext ?
              <Button disabled={!s.connected} onPress={() => act("inbox", {more:true})}>Load older replies</Button> :
              !s.inbox?.length && !s.inboxError && <Label variant="muted">{s.connected ?
                "Chats appear here when Codex finishes a response." : "Connect to load your inbox."}</Label>}
          </>
        ) : page === "Settings" ? (
          <>
            <Card>
              <Label variant="heading">Account</Label>
              <Label>{s.username}</Label>
              <Row>
                {s.capabilities.passwordChange && (
                  <Button onPress={() => M({ type: "password" })}>
                    Change password
                  </Button>
                )}
                <Button onPress={() => M({ type: "logout" })}>Sign out</Button>
              </Row>
            </Card>
            <ChatDefaults s={s} act={act} />
            <Card>
              <Label variant="heading">Dictation language</Label>
              <Row>{[["", "Device language"], ["fa-IR", "فارسی"], ["en-US", "English"]].map(([value,label]) =>
                <Button key={value} selected={(s.dictationLanguage || "") === value}
                  onPress={() => act("dictationLanguage", {value})}>{label}</Button>)}</Row>
            </Card>
            {!!s.capabilities.realtimeVoices?.length && <LiveVoiceSettings s={s} act={act} />}
            <Card>
              <Label variant="heading">Appearance</Label>
              <Row>
                {themes.map((t) => (
                  <Button
                    key={t}
                    selected={t === s.theme}
                    onPress={() => act("theme", { value: t })}
                  >
                    {t[0].toUpperCase() + t.slice(1)}
                  </Button>
                ))}
              </Row>
              <Row style={{ justifyContent:"space-between" }}>
                <Label>Auto-scroll live replies</Label>
                <Switch accessibilityLabel="Auto-scroll live replies" value={s.followLive !== false}
                  onValueChange={value => act("followLive", {value})} />
              </Row>
              <Label variant="small">Animation speed</Label>
              <Row>
                {Object.keys(speeds).map((value) => (
                  <Button
                    key={value}
                    selected={value === (s.motion || "fast")}
                    onPress={() => act("motion", { value })}
                  >
                    {value[0].toUpperCase() + value.slice(1)}
                  </Button>
                ))}
              </Row>
            </Card>
            <Card>
              <Label variant="heading">Notifications</Label>
              <ResponseNotificationSettings sound={s.responseSound} soundEnabled={s.soundEnabled} />
              <Row style={{ justifyContent:"space-between" }}>
                <Label>Sound when a response finishes</Label>
                <Switch accessibilityLabel="Sound when a response finishes" value={s.soundEnabled !== false}
                  onValueChange={value => act("notificationEnabled", {value})} />
              </Row>
              <Row>
                {(s.soundChoices || []).map(value => (
                  <Button key={value} selected={value === s.responseSound}
                    onPress={() => act("notificationSound", {value})}>
                    {value[0].toUpperCase() + value.slice(1)}
                  </Button>
                ))}
              </Row>
              <Button quiet onPress={() => act("previewSound")}>Preview sound</Button>
            </Card>
            <Card>
              <Label variant="heading">Android app</Label>
              {!!s.apkVersion && (
                <Label>Installed version {s.apkVersion}</Label>
              )}
              <Button onPress={update}>
                {s.apkVersion ? "Check for updates" : "Download APK"}
              </Button>
            </Card>
          </>
        ) : page === "Code" ? (
          <>
            <Label variant="heading">Project files</Label>
            {s.projects.filter(p => p.rootPaths?.length).map(p =>
              <Button key={p.id} onPress={() => fileScreen(p)}>{p.name}</Button>)}
            {!s.projects.some(p => p.rootPaths?.length) && <Label variant="muted">No project folders yet.</Label>}
          </>
        ) : page === "Artifacts" ? (
          <>
            <Label variant="heading">{s.selected?.title || "Chat artifacts"}</Label>
            {s.entries.filter(e => e.type !== "userMessage").flatMap(e => (e.files || []).map((f,i) =>
              <Button key={e.id + ":" + i} onPress={() => preview(f.name,{item:e.id,index:i})}>{f.name}</Button>))}
            {!s.entries.some(e => e.type !== "userMessage" && e.files?.length) &&
              <Label variant="muted">{s.selected ? "No files in the loaded replies." : "Open a chat to see files from its replies."}</Label>}
            {!!s.older && <Button onPress={() => act("older")}>Load earlier replies</Button>}
          </>
        ) : page === "Projects" ? (
          <>
            <Field
              label="Search projects"
              value={projectQuery}
              onChangeText={searchProjects}
            />
            <Row>
              <Button primary onPress={() => editor()} disabled={!s.connected || s.desktopDirectFollowups}>
                New project
              </Button>
              <Button onPress={() => act("refresh")}>Refresh</Button>
            </Row>
            {!!s.projectError && (
              <Label variant="error">{s.projectError}</Label>
            )}
            {s.loadingProjects && <LoadingMark label="Loading projects" />}
            {matches.map((p) => (
              <Card key={p.id}>
                <Label variant="heading">{p.name}</Label>
                <Label variant="muted">{p.rootPaths?.join("\n")}</Label>
                <Row>
                  <Button onPress={() => nav("Chats", p.id)}>Chats</Button>
                  <Button onPress={() => editor(p)}>Rename</Button>
                  {!!s.capabilities.projectFiles && !!p.rootPaths?.length && (
                    <Button onPress={() => fileScreen(p)}>Files</Button>
                  )}
                </Row>
              </Card>
            ))}
            {!s.loadingProjects && !matches.length && (
              <Label variant="muted">
                {projectQuery ? "No matching projects" : "No projects yet"}
              </Label>
            )}
          </>
        ) : (
          <>
            <Field
              key={page}
              label="Search chats or projects"
              value={query}
              onChangeText={(text) => changeFilter(text)}
            />
            <Row>
              {page !== "Archived" &&
                ["All", "Pinned", "Agents"].map((k) => (
                  <Button
                    key={k}
                    selected={k === scope}
                    onPress={() => changeFilter(query, k)}
                  >
                    {k}
                  </Button>
                ))}
              <Button quiet disabled={s.listing} onPress={() => act("refresh")}>
                Refresh
              </Button>
            </Row>
            {!!s.catalogueError && (
              <Label variant="error">{s.catalogueError}</Label>
            )}
            {s.listing && <LoadingMark label="Loading chats" />}
            {s.chats.map((chat) => {
              const status = chatStatusLabel(chat);
              return <Card
                key={chat.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 9,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={status ? `${chat.title}, ${status}` : chat.title}
                  accessibilityState={{ busy: !!chat.running }}
                  aria-busy={chat.running ? true : undefined}
                  onPress={() => open(chat)}
                  style={{ flex: 1, padding: 6, flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <View style={{ flex: 1 }}>
                    <Label numberOfLines={2}>{chat.title}</Label>
                    {(chat.running || chat.pinned || chat.pending) && (
                      <Label variant="small">
                        {[chat.running && "Working", chat.pinned && "Pinned", chat.pending && "Input requested"].filter(Boolean).join(" · ")}
                      </Label>
                    )}
                  </View>
                  <SidebarChatStatus chat={chat} />
                </Pressable>
                <Button
                  quiet
                  label={"Actions for " + chat.title}
                  onPress={() => M({ type: "actions", chat })}
                >
                  •••
                </Button>
              </Card>;
            })}
            {!s.listing && !s.chats.length && (
              <Label variant="muted">No matching chats</Label>
            )}
            {s.next && (
              <Button disabled={s.listing} onPress={() => act("more")}>
                Load more chats
              </Button>
            )}
          </>
        )}
      </ScrollView>
    );
  return (
    <View style={{flex:1}}>
      <WorkspaceDrawer wide={wide} enabled={!wide || page !== "Files"} open={drawer} desktopOpen={sidebar}
        setOpen={D} width={sidebarWidth} panel={navContent}>
        <Row
          style={{
            backgroundColor: c.bg,
            padding: 8,
            flexWrap: "nowrap",
          }}
        >
          {(!wide || page !== "Files") && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open navigation"
              hitSlop={4}
              onPress={() => (wide ? side(!sidebar) : D(true))}
              style={{
                width: 42,
                height: 42,
                alignItems: "flex-start",
                justifyContent: "center",
                paddingLeft: 10,
                gap: 5,
              }}
            >
              {[19, 13].map((width) => (
                <View
                  key={width}
                  style={{
                    width,
                    height: 2,
                    borderRadius: 2,
                    backgroundColor: c.ink,
                  }}
                />
              ))}
            </Pressable>
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label variant="heading" numberOfLines={1}>
              {title}
            </Label>
            {page === "Conversation" && project && (
              <Label variant="small">{project.name}</Label>
            )}
          </View>
          {page !== "Files" && (
            <Button quiet onPress={() => nav("New chat")}>
              New chat
            </Button>
          )}
          {page === "Conversation" && s.selected && (
            <Button
              quiet
              label="Chat actions"
              onPress={() => M({ type: "actions", chat: s.selected })}
            >
              •••
            </Button>
          )}
        </Row>
        {!s.connected && (
          <Row style={{ paddingHorizontal: 12 }}>
            <Label variant="muted">Disconnected</Label>
            <Button quiet onPress={() => act("reconnect")}>
              Reconnect
            </Button>
          </Row>
        )}
        {!!s.notice && (
          <Row style={{ padding: 8, backgroundColor: c.panel }}>
            <Label style={{ flex: 1 }}>{s.notice}</Label>
            <Button quiet onPress={() => act("dismiss")}>
              Dismiss
            </Button>
          </Row>
        )}
        <View style={{ flex: 1, minHeight: 0 }}>
          {content}
          {!!approvalAlert && (
            <View pointerEvents="box-none" style={{
              position: "absolute", top: 8, left: 12, right: 12, alignItems: "flex-end", zIndex: 2,
            }}>
              <Card style={{ width: "100%", maxWidth: 360, borderColor: c.sectionBorder, elevation: 4 }}>
                <Label variant="heading" accessibilityLiveRegion="polite">
                  {approvalAlert.desktop ? "Approval needed in Codex Desktop" : "Approval needed"}
                </Label>
                <Label numberOfLines={2}>{approvalTitle}</Label>
                <Row>
                  <Button primary onPress={() => {
                    showConversation();
                    act("openApproval", { key: approvalAlert.key });
                  }}>Open chat</Button>
                  <Button quiet onPress={() => setDismissedApprovals(current =>
                    [...current.slice(-127), approvalAlert.key]
                  )}>Dismiss</Button>
                </Row>
              </Card>
            </View>
          )}
        </View>
      </WorkspaceDrawer>
      {menu && (
        <Sheet
          title={
            {
              actions: a?.title,
              rename: "Rename chat",
              move: "Move to project",
              archive: a?.archived ? "Restore chat?" : "Archive chat?",
              delete: "Delete archived chat?",
              project: p ? "Rename project" : "New project",
              password: "Change password",
              logout: "Sign out?",
              preview: menu.name,
              download: "Android app",
            }[menu.type]
          }
          close={close}
        >
          {menu.type === "actions" && (
            <>
              <Button
                onPress={() => {
                  act("pin", { id: a.id });
                  close();
                }}
              >
                {a.pinned ? "Unpin" : "Pin"}
              </Button>
              <Button
                disabled={!s.connected}
                onPress={() => chatForm("rename")}
              >
                Rename
              </Button>
              <Button
                disabled={!s.connected || !s.projects.length}
                onPress={() => chatForm("move")}
              >
                Move to project
              </Button>
              <Button
                disabled={!s.connected || archiveBlocked}
                onPress={() => chatForm("archive")}
              >
                {a.archived ? "Restore" : "Archive"}
              </Button>
              {a.archived && (
                <Button
                  disabled={!s.connected || archiveBlocked}
                  onPress={() => chatForm("delete")}
                >
                  Delete
                </Button>
              )}
              {project &&
                s.capabilities.projectFiles &&
                a.projectId === project.id && (
                  <Button onPress={() => fileScreen(project)}>
                    Project files
                  </Button>
                )}
            </>
          )}
          {menu.type === "rename" && (
            <Form
              fields={[{ label: "Name", key: "name", value: a.title }]}
              submit={async (v) => {
                await request("rename", { id: a.id, ...v });
                close();
              }}
            />
          )}
          {menu.type === "move" &&
            s.projects.map((p) => (
              <Button
                key={p.id}
                onPress={() => {
                  act("move", { id: a.id, projectId: p.id });
                  close();
                }}
              >
                {p.name}
              </Button>
            ))}
          {["delete", "archive"].includes(menu.type) && (
            <Form
              description={
                menu.type === "delete"
                  ? "Permanently delete this conversation from the server?"
                  : a.title
              }
              button={
                menu.type === "delete"
                  ? "Delete chat"
                  : a.archived
                    ? "Restore"
                    : "Archive"
              }
              submit={async () => {
                await request(menu.type, { id: a.id });
                close();
              }}
            />
          )}
          {menu.type === "project" && (
            <Form
              button={p ? "Save" : "Create project"}
              fields={[
                { key: "name", label: "Project name", value: p?.name },
                ...(!p
                  ? [
                      {
                        key: "folders",
                        label: "Folder paths, one per line",
                        multiline: true,
                        optional: true,
                        value: s.capabilities.workspaceRoot,
                      },
                    ]
                  : []),
              ]}
              submit={async (v) => {
                const folders = [
                  ...new Set(
                    (v.folders || "")
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean),
                  ),
                ];
                if (
                  v.name.trim().length > 200 ||
                  folders.length > 8 ||
                  folders.some((x) => !x.startsWith("/"))
                )
                  throw Error(
                    "Use a name up to 200 characters and up to eight absolute folder paths.",
                  );
                await request("saveProject", {
                  id: p?.id,
                  key: menu.key,
                  name: v.name.trim(),
                  folders,
                });
                close();
                if (!p) G("Chats");
              }}
            />
          )}
          {menu.type === "password" && (
            <Form
              fields={[
                { key: "old", label: "Current password", secret: true },
                { key: "password", label: "New password", secret: true },
              ]}
              submit={(v) => request("password", v)}
            />
          )}
          {menu.type === "logout" && (
            <Form
              description={"Sign out of " + s.username + " on this device?"}
              button="Sign out"
              submit={() => request("logout")}
            />
          )}
          {menu.type === "download" &&
            (menu.error ? (
              <Label variant="error">{menu.error}</Label>
            ) : menu.manifest ? (
              <ApkDownload manifest={menu.manifest} serverOrigin={s.serverOrigin} />
            ) : (
              <LoadingMark label="Checking for updates" />
            ))}
          {menu.type === "preview" &&
            (menu.loading ? (
              <LoadingMark label="Loading preview" />
            ) : (
              <>
                {menu.image && (
                  <Image
                    source={{ uri: menu.image }}
                    resizeMode="contain"
                    style={{ height: 320, width: "100%" }}
                  />
                )}
                {menu.text != null && (
                  <Label selectable variant="mono">
                    {menu.text}
                  </Label>
                )}
                {menu.truncated && (
                  <Label variant="small">Showing the first 32 KB</Label>
                )}
                {!!menu.mime && <Label>{menu.mime}</Label>}
                <Row>
                  <Button onPress={() => act("download", menu.params)}>
                    Save file
                  </Button>
                  {!menu.downloadOnly && <Button onPress={() => act("external", menu.params)}>
                    Open in viewer
                  </Button>}
                </Row>
              </>
            ))}
        </Sheet>
      )}
    </View>
  );
}

export default function App() {
  const [s, set] = useState(null),
    [error, E] = useState(""),
    reduced = useReducedMotion(),
    scheme = useColorScheme(),
    c = React.useMemo(() => palette(s?.theme || "binance", scheme), [s?.theme, scheme]);
  useEffect(() => {
    let live = true,
      seen = false;
    const unsub = subscribe((value) => {
      seen = true;
      set(value);
    });
    dispatch("snapshot")
      .then((value) => {
        if (live && !seen && value) set(value);
      })
      .catch((e) => {
        if (live) E(e.message);
      });
    return () => {
      live = false;
      unsub();
    };
  }, []);
  function request(op, params = {}) {
    return dispatch(
      op,
      s?.signedIn ? { ...params, _account: s.accountId ?? s.username } : params,
    );
  }
  async function act(op, params) {
    try {
      return await request(op, params);
    } catch (e) {
      E(e.message);
    }
  }
  return (
    <Motion.Provider
      value={{ duration: speeds[s?.motion] || speeds.fast, reduced }}
    >
      <Colors.Provider value={c}>
        <KeyboardAvoidingView
          style={{ flex: 1, backgroundColor: c.bg }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <StatusBar
            barStyle={c.dark ? "light-content" : "dark-content"}
            backgroundColor={c.bg}
          />
          {!!error && (
            <Card>
              <Label variant="error">{error}</Label>
              <Button onPress={() => E("")}>Dismiss</Button>
            </Card>
          )}
          {!s || s.starting ? (
            <View
              style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <LoadingMark size={56} label="Loading Codex" />
            </View>
          ) : s.signedIn ? (
            <Workspace
              key={s.accountId || s.username}
              s={s}
              request={request}
              act={act}
              report={E}
            />
          ) : (
            <Login s={s} act={act} />
          )}
          <BrowserUpdate />
        </KeyboardAvoidingView>
      </Colors.Provider>
    </Motion.Provider>
  );
}
