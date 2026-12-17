import React, { createContext, useContext, useState } from "react";
import {
  View,
  Text,
  Pressable,
  TextInput,
  ScrollView,
  Modal,
  Platform,
  useWindowDimensions,
} from "react-native";

import { LoadingMark } from "./BrandMark";
import { Entrance } from "./motion";
import { plainText, textDirection } from "./textDirection";

export const KeepHorizontalGesture = createContext(undefined);
export const Colors = createContext({});
export const useColors = () => useContext(Colors);
export const themes = [
  "system",
  "light",
  "dark",
  "ocean",
  "forest",
  "midnight",
  "binance",
];
export function palette(choice, scheme) {
  if (choice === "binance")
    return {
      dark: true,
      bg: "#191b1f",
      surface: "#292d32",
      panel: "#141619",
      border: "#373e47",
      sectionBorder: "#697685",
      ink: "#eaecef",
      muted: "#a9b0bc",
      accent: "#f0be55",
      onAccent: "#181a20",
      error: "#ff8995",
      userBubble: "#383124",
      userInk: "#f6ddaa",
    };
  const dark =
    ["dark", "midnight"].includes(choice) ||
    (choice !== "light" && scheme === "dark");
  const accent = {
    ocean: dark ? "#83c8ff" : "#145d8f",
    forest: dark ? "#87d9a8" : "#286542",
    midnight: "#aaaaf7",
  }[choice];
  return {
    dark,
    userBubble: dark ? "#263e59" : "#dfebfc",
    userInk: dark ? "#e5f1ff" : "#173959",
    bg: dark ? "#161c20" : "#f8f9f7",
    surface: dark ? "#20272a" : "#ffffff",
    panel: dark ? "#192223" : "#eff3ee",
    border: dark ? "#384444" : "#d9e2d9",
    sectionBorder: dark ? "#687b7b" : "#7b8e82",
    ink: dark ? "#eff4ee" : "#182920",
    muted: dark ? "#adbbb2" : "#52665b",
    accent: accent || (dark ? "#a7d6b3" : "#265a3b"),
    onAccent: dark ? "#15231b" : "white",
    error: dark ? "#ffb4a8" : "#943827",
  };
}
export function Label({ children, variant, style, ...rest }) {
  const c = useColors();
  const direction = textDirection(plainText(children), variant === "mono");
  const variants = {
    title: { fontSize: 26, fontWeight: "700" },
    heading: { fontSize: 18, fontWeight: "600" },
    muted: { fontSize: 13, color: c.muted },
    error: { color: c.error },
    small: { fontSize: 12, fontWeight: "600", color: c.muted },
    mono: {
      fontFamily: Platform.OS === "web" ? "monospace" : "monospace",
      fontSize: 13,
    },
  };
  return (
    <Text
      accessible={rest.selectable ? true : undefined}
      {...rest}
      style={[
        { color: c.ink, fontSize: 15, lineHeight: 22 },
        direction,
        ...(Platform.OS === "web" ? [{ direction: direction.writingDirection, unicodeBidi: "isolate" }] : []),
        variants[variant],
        style,
      ]}
    >
      {children}
    </Text>
  );
}
export function Button({
  children,
  onPress,
  primary,
  quiet,
  loading,
  disabled,
  selected,
  style,
  label,
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!selected, busy: !!loading }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minHeight: 39,
          ...(loading && { flexDirection: "row", gap: 7 }),
          paddingHorizontal: 13,
          paddingVertical: 8,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 10,
          backgroundColor: primary
            ? c.accent
            : selected
              ? c.panel
              : quiet
                ? "transparent"
                : c.surface,
          opacity: disabled && !loading ? 0.45 : pressed ? 0.72 : 1,
        },
        style,
      ]}
    >
      {loading && <LoadingMark size={20} />}
      <Text
        style={{
          fontWeight: "600",
          fontSize: 14,
          color: primary ? c.onAccent : c.ink,
          ...textDirection(plainText(children)),
        }}
      >
        {children}
      </Text>
    </Pressable>
  );
}
export function Field({ label, multiline, style, ...rest }) {
  const c = useColors();
  const keepGesture = useContext(KeepHorizontalGesture);
  return (
    <TextInput
      onTouchStart={keepGesture}
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={c.muted}
      multiline={multiline}
      autoCapitalize="none"
      underlineColorAndroid="transparent"
      {...rest}
      style={[
        {
          fontSize: 16,
          color: c.ink,
          backgroundColor: c.surface,
          borderWidth: 1,
          borderRadius: 10,
          borderColor: c.border,
          minHeight: 44,
          paddingHorizontal: 13,
          paddingVertical: 10,
          textAlignVertical: multiline ? "top" : "center",
          ...textDirection(rest.value || rest.placeholder || label),
          ...(Platform.OS === "web" && { direction: textDirection(rest.value || rest.placeholder || label).writingDirection }),
        },
        style,
      ]}
    />
  );
}
export const Row = ({ children, style }) => (
  <View
    style={[
      { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
      style,
    ]}
  >
    {children}
  </View>
);
export function Card({ children, style }) {
  const c = useColors();
  return (
    <View
      style={[
        {
          backgroundColor: c.surface,
          borderRadius: 14,
          padding: 15,
          gap: 9,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
export function Sheet({ title, close, children, dock = false, back }) {
  const c = useColors();
  const {width} = useWindowDimensions();
  const bottom = dock && width < 600;
  return (
    <Modal transparent animationType="none" visible onRequestClose={back || close}>
      <View
        style={{
          flex: 1,
          justifyContent: bottom ? "flex-end" : "center",
          alignItems: "center",
          backgroundColor: "#101d19aa",
          padding: bottom ? 0 : 18,
        }}
      >
        <Entrance
          accessibilityViewIsModal
          style={{
            width: "100%",
            maxWidth: dock ? 440 : 550,
            maxHeight: "92%",
            borderRadius: dock ? 22 : 18,
            ...(bottom && { borderBottomLeftRadius: 0, borderBottomRightRadius: 0, paddingBottom: 24 }),
            backgroundColor: c.surface,
            padding: 20,
            gap: 14,
          }}
        >
          <Row style={{ justifyContent: "space-between" }}>
            {back && <Button quiet label="Back to options" onPress={back}>‹</Button>}
            <Label variant="heading" style={{ flex: 1 }}>
              {title}
            </Label>
            <Button quiet onPress={close}>
              Close
            </Button>
          </Row>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 12 }}
          >
            {children}
          </ScrollView>
        </Entrance>
      </View>
    </Modal>
  );
}
export function Form({ fields = [], submit, button = "Save", description }) {
  const [values, set] = useState(() =>
    Object.fromEntries(fields.map((f) => [f.key, f.value || ""])),
  );
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  async function save() {
    working(true);
    fail("");
    try {
      await submit(values);
    } catch (e) {
      fail(e.message);
    } finally {
      working(false);
    }
  }
  return (
    <View style={{ gap: 12 }}>
      {description && <Label>{description}</Label>}
      {fields.map((f) => (
        <View key={f.key} style={{ gap: 4 }}>
          <Label variant="small">{f.label}</Label>
          <Field
            label={f.label}
            secureTextEntry={f.secret}
            multiline={f.multiline}
            value={values[f.key]}
            editable={!busy}
            onChangeText={(v) => set((old) => ({ ...old, [f.key]: v }))}
          />
        </View>
      ))}
      {error && <Label variant="error">{error}</Label>}
      <Button
        primary
        loading={busy}
        onPress={save}
        disabled={
          busy || fields.some((f) => !f.optional && !values[f.key].trim())
        }
      >
        {busy ? "Working…" : button}
      </Button>
    </View>
  );
}
