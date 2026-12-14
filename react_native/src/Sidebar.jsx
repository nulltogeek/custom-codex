import { composerIcon } from "./composerIcons";
import BrandMark from "./BrandMark";
import React, { useState } from "react";
import { orderedItems, SortableRows } from "./SidebarGestures";
import { Image, Pressable, ScrollView, View } from "react-native";
import { Button, Label, Row, useColors } from "./ui";

function Glyph({name, size = 20}) {
  const c = useColors();
  return <Image accessible={false} source={composerIcon(name)} style={{width:size,height:size,tintColor:c.ink}} />;
}

function IconButton({name, label, onPress, unread = false}) {
  const c = useColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({pressed}) => ({width:36,height:42,alignItems:"center",justifyContent:"center",borderRadius:18,
      backgroundColor:pressed ? c.surface : "transparent"})}>
    <Glyph name={name} size={18}/>
    {unread && <View style={{position:"absolute",top:7,right:4,width:7,height:7,borderRadius:4,backgroundColor:c.accent}}/>}
  </Pressable>;
}

function NavRow({ glyph, label, active, onPress, accessibilityLabel, disabled }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      accessibilityLabel={accessibilityLabel || label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 42,
        borderRadius: 10,
        paddingHorizontal: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        backgroundColor: active || pressed ? c.surface : "transparent",
      })}
    >
      {glyph && <Glyph name={glyph}/>}
      <Label
        numberOfLines={1}
        style={{ flex: 1, fontWeight: active ? "600" : "400" }}
      >
        {label}
      </Label>
    </Pressable>
  );
}

function SidebarSection({ title, accessibilityLabel = title, expanded, onToggle, children }) {
  const c = useColors();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        aria-expanded={expanded}
        onPress={onToggle}
        style={({ pressed, hovered }) => ({
          minHeight: 44,
          paddingHorizontal: 10,
          borderRadius: 10,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          backgroundColor: pressed || hovered ? c.surface : "transparent",
        })}
      >
        <Label variant="small" style={{ flex: 1, fontWeight:"600" }}>{title}</Label>
        <View
          style={{
            width: 8, height: 8, marginHorizontal: 4,
            borderRightWidth: 2, borderBottomWidth: 2, borderColor: c.muted,
            transform: [{ rotate: expanded ? "45deg" : "-45deg" }],
          }}
        />
      </Pressable>
      {expanded && <View style={{ paddingStart: 10 }}>{children}</View>}
    </View>
  );
}

export default function Sidebar({ width, s, page, nav, search, update, open, close, toggleSection, saveOrder, createProject }) {
  const c = useColors();
  const [dragging, lockScroll] = useState(false);
  return (
    <View style={{ flex: 1, paddingStart: 12, paddingEnd: 18, backgroundColor: c.panel }}>
      <Row
        style={{
          justifyContent: "space-between",
          paddingVertical: 10,
          paddingHorizontal: 8,
        }}
      >
        <Row style={{ flex: 1, flexWrap: "nowrap", gap: 8 }}>
          <BrandMark size={28} />
          <Label variant="heading" style={{ flexShrink: 1 }}>
            Codex
          </Label>
        </Row>
        <IconButton name="inbox" unread={s.inboxUnread > 0} label={s.inboxUnread ? `Inbox (${s.inboxUnread})` : "Inbox"} onPress={() => nav("Inbox")}/>
        <Button quiet label="Close navigation" onPress={close}>
          ×
        </Button>
      </Row>
      <ScrollView scrollEnabled={!dragging}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, marginTop: 6 }}
        contentContainerStyle={{ paddingVertical: 10 }}
      >
        <View style={{gap:3, paddingBottom:12, marginBottom:5, borderBottomWidth:1, borderColor:c.border}}>
          <NavRow glyph="chat" label="Chats" accessibilityLabel="All chats" active={page === "Chats" && !s.projectId} onPress={() => nav("Chats")} />
          <NavRow glyph="project" label="Projects" accessibilityLabel="All projects" active={page === "Projects"} onPress={() => nav("Projects")} />
          {!!s.capabilities.projectFiles && <NavRow glyph="code" label="Code" active={page === "Code"} onPress={() => nav("Code")} />}
          <NavRow glyph="artifacts" label="Artifacts" active={page === "Artifacts"} onPress={() => nav("Artifacts")} />
        </View>
        <SidebarSection
          title="Projects"
          expanded={s.sidebarExpanded?.projects !== false}
          onToggle={() => toggleSection("projects")}
        >
          <SortableRows leading={<Glyph name="project" size={14}/>} showActivity items={orderedItems(s.projects, s.sidebarLayout?.projects)}
            selected={page === "Chats" ? s.projectId : null} title={p => p.name}
            activate={p => nav("Chats", p.id)} save={ids => saveOrder("projects", ids)} lockScroll={lockScroll} />
        </SidebarSection>
        <View style={{ height: 10 }} />
        <SidebarSection
          title="Recents"
          accessibilityLabel="Recent chats"
          expanded={s.sidebarExpanded?.recent !== false}
          onToggle={() => toggleSection("recent")}
        >
          <SortableRows leading={<Glyph name="chat" size={14}/>} showActivity items={orderedItems(s.recent, s.sidebarLayout?.recent)}
            selected={page === "Conversation" ? s.selected?.id : null} title={chat => chat.title}
            activate={open} save={ids => saveOrder("recent", ids)} lockScroll={lockScroll} />
        </SidebarSection>
        <View style={{ height: 10 }} />
        {!s.desktopDirectFollowups && <NavRow label="New project" disabled={!s.connected} onPress={createProject} />}
        <NavRow
          label="Archived"
          active={page === "Archived"}
          onPress={() => nav("Archived")}
        />
      </ScrollView>
      <Row style={{paddingVertical:8, flexWrap:"nowrap", gap:2, borderTopWidth:1, borderColor:c.border}}>
        <Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={() => nav("Settings")}
          style={{width:38,height:38,borderRadius:19,alignItems:"center",justifyContent:"center",backgroundColor:c.accent}}>
          <Label style={{color:c.onAccent,fontWeight:"700"}}>{Array.from(s.username || "?")[0].toUpperCase()}</Label>
        </Pressable>
        <IconButton name="search" label="Search chats" onPress={search}/>
        <IconButton name="download" label="App updates" onPress={update}/>
        <View style={{flex:1}} />
        <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={() => nav("New chat")}
          style={({pressed}) => ({borderRadius:22, minHeight:38, paddingHorizontal:width < 245 ? 7 : 14,
            alignItems:"center",justifyContent:"center",backgroundColor:c.ink,opacity:pressed ? 0.8 : 1})}>
          <Label style={{color:c.bg,fontWeight:"600"}}>{width < 245 ? "＋" : "＋ New chat"}</Label>
        </Pressable>
      </Row>
    </View>
  );
}
