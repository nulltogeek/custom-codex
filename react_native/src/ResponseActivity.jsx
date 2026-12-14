import React, { useContext, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, ScrollView, View } from "react-native";
import { Entrance, Motion } from "./motion";
import { Label, useColors } from "./ui";

export function WaitingDots() {
  const c = useColors();
  const { reduced, duration } = useContext(Motion);
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    phase.setValue(0);
    const motion = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration: 900 + duration, easing: Easing.linear,
      isInteraction: false, useNativeDriver: Platform.OS !== "web",
    }));
    motion.start();
    return () => motion.stop();
  }, [phase, reduced, duration]);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Codex is working"
    style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 4, height: 28 }}>
    {[0.22, 0.44, 0.66].map(peak => <Animated.View key={peak} testID="waiting-dot" style={{
      width: 5, height: 5, borderRadius: 3, backgroundColor: c.muted,
      opacity: reduced ? 0.7 : phase.interpolate({
        inputRange: [0, peak - 0.2, peak, peak + 0.2, 1], outputRange: [0.35, 0.35, 1, 0.35, 0.35],
      }),
    }} />)}
  </View>;
}

export function ThinkingSummary({ entry, live }) {
  const c = useColors();
  const { reduced } = useContext(Motion);
  const scroll = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const rule = { borderStartWidth: 1, borderColor: c.border, marginStart: 5, paddingStart: 12 };
  if (live) return <Entrance testID="live-summary" style={{ gap: 3 }}>
    <Label variant="small">Thinking</Label>
    <View style={rule}>
      <ScrollView ref={scroll} scrollEnabled={false} showsVerticalScrollIndicator={false}
        style={{ maxHeight: 96, flexGrow: 0 }}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: !reduced })}>
        <Label variant="muted" style={{ lineHeight: 19 }}>{entry.text}</Label>
      </ScrollView>
    </View>
  </Entrance>;
  const seconds = Math.round(entry.summaryDurationMs / 1000);
  const label = Number.isFinite(seconds)
    ? seconds === 0 ? "Thought for less than a second" : `Thought for ${seconds} second${seconds === 1 ? "" : "s"}`
    : "Thinking summary";
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }}
      {...(Platform.OS === "web" && { "aria-expanded": expanded })}
      onPress={() => setExpanded(value => !value)}
      style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 44, gap: 6 }}>
      <Label variant="small">{label}</Label><Label variant="muted">{expanded ? "⌄" : "›"}</Label>
    </Pressable>
    {expanded && <View style={rule}><Label selectable variant="muted">{entry.text}</Label></View>}
  </View>;
}
