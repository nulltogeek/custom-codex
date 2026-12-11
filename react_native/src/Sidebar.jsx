import BrandMark from "./BrandMark";
import React, { useState } from "react";
import { orderedItems, SortableRows } from "./SidebarGestures";
import { Pressable, ScrollView, View } from "react-native";
import { Button, Label, Row, useColors } from "./ui";

function NavRow({ icon, label, active, onPress, accessibilityLabel, disabled }) {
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
      {!!icon && (
        <Label
          style={{
            width: 21,
            fontSize: 20,
            textAlign: "center",
            color: c.muted,
          }}
        >
          {icon}
        </Label>
      )}
      <Label
        numberOfLines={1}
        style={{ flex: 1, fontWeight: active ? "600" : "400" }}
      >
        {label}
      </Label>
    </Pressable>
  );
}

function SidebarSection({ title, expanded, onToggle, children }) {
  const c = useColors();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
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
        <Label style={{ flex: 1, fontWeight: "600" }}>{title}</Label>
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

export default function Sidebar({ s, page, nav, search, update, open, close, toggleSection, saveOrder, createProject }) {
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
        <Button quiet label="Close navigation" onPress={close}>
          ×
        </Button>
      </Row>
      <NavRow icon="⌕" label="Search chats" onPress={search} />
      <NavRow icon="＋" label="New chat" onPress={() => nav("New chat")} />
      {!s.desktopDirectFollowups && (
        <NavRow icon="＋" label="New project" disabled={!s.connected} onPress={createProject} />
      )}
      <NavRow
        icon="⚙"
        label="Settings"
        active={page === "Settings"}
        onPress={() => nav("Settings")}
      />
      <NavRow icon="✉" label={s.inboxUnread ? `Inbox (${s.inboxUnread})` : "Inbox"}
        active={page === "Inbox"} onPress={() => nav("Inbox")} />
      <ScrollView scrollEnabled={!dragging}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, marginTop: 6 }}
        contentContainerStyle={{ paddingVertical: 10 }}
      >
        <SidebarSection
          title="Projects"
          expanded={s.sidebarExpanded?.projects !== false}
          onToggle={() => toggleSection("projects")}
        >
          <SortableRows showActivity items={orderedItems(s.projects, s.sidebarLayout?.projects)}
            selected={page === "Chats" ? s.projectId : null} title={p => p.name}
            activate={p => nav("Chats", p.id)} save={ids => saveOrder("projects", ids)} lockScroll={lockScroll} />
          <NavRow
            label="All projects"
            active={page === "Projects"}
            onPress={() => nav("Projects")}
          />
        </SidebarSection>
        <View style={{ height: 10 }} />
        <SidebarSection
          title="Recent chats"
          expanded={s.sidebarExpanded?.recent !== false}
          onToggle={() => toggleSection("recent")}
        >
          <SortableRows showActivity items={orderedItems(s.recent, s.sidebarLayout?.recent)}
            selected={page === "Conversation" ? s.selected?.id : null} title={chat => chat.title}
            activate={open} save={ids => saveOrder("recent", ids)} lockScroll={lockScroll} />
        </SidebarSection>
        <View style={{ height: 10 }} />
        <NavRow
          label="All chats"
          active={page === "Chats" && !s.projectId}
          onPress={() => nav("Chats")}
        />
        <NavRow
          label="Archived"
          active={page === "Archived"}
          onPress={() => nav("Archived")}
        />
      </ScrollView>
      <View
        style={{ paddingVertical: 7 }}
      >
        <NavRow icon="↓" label="App updates" onPress={update} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Account settings for " + s.username}
          onPress={() => nav("Settings")}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            padding: 8,
          }}
        >
          <View
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c.accent,
            }}
          >
            <Label style={{ color: c.onAccent, fontWeight: "700" }}>
              {Array.from(s.username || "?")[0].toUpperCase()}
            </Label>
          </View>
          <View style={{ flex: 1 }}>
            <Label numberOfLines={1}>{s.username}</Label>
          </View>
          <Label variant="muted">›</Label>
        </Pressable>
      </View>
    </View>
  );
}
