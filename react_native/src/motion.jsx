import React, { createContext, useContext, useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Platform } from "react-native";

export const speeds = {
  slow: 320,
  normal: 210,
  fast: 125,
  "very fast": 65,
};
export const Motion = createContext({ duration: speeds.fast, reduced: false });

export function useReducedMotion() {
  const [reduced, set] = React.useState(true);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => live && set(v));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    return () => {
      live = false;
      sub?.remove();
    };
  }, []);
  return reduced;
}

export function Entrance({ children, style, ...props }) {
  const { duration, reduced } = useContext(Motion);
  const position = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      position.setValue(1);
      return;
    }
    const transition = Animated.timing(position, {
      toValue: 1,
      duration,
      useNativeDriver: Platform.OS !== "web",
    });
    transition.start();
    return () => transition.stop();
  }, [position, duration, reduced]);
  return (
    <Animated.View
      {...props}
      style={[
        style,
        { opacity: position },
      ]}
    >
      {children}
    </Animated.View>
  );
}

// A text child keeps the caret at the insertion point, including inside code.
export function LiveCursor({ color, paused = false }) {
  const { reduced, duration } = useContext(Motion);
  const [lit, set] = React.useState(true);
  useEffect(() => {
    if (reduced || paused) return;
    const id = setInterval(() => set((v) => !v), 420 + duration);
    return () => clearInterval(id);
  }, [reduced, duration, paused]);
  return (
    <Animated.Text
      accessible={false}
      testID="live-cursor"
      style={{ color: reduced || lit ? color : "transparent" }}
    >
      ▍
    </Animated.Text>
  );
}
