import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, StyleSheet, View } from "react-native";
import { Motion } from "./motion";
import { KeepHorizontalGesture, useColors } from "./ui";

const web = Platform.OS === "web";
const clamp = value => Math.max(0, Math.min(1, value));

// The chat and drawer share a single position, including while a gesture reverses an animation.
export default function WorkspaceDrawer({wide, enabled, open, desktopOpen, setOpen, width, panel, children}) {
  const c = useColors(), {reduced, duration} = useContext(Motion);
  const progress = useRef(new Animated.Value(0)).current;
  const position = useRef(0), drag = useRef(null), foreground = useRef(null), drawerNode = useRef(null);
  const previousFocus = useRef(null), capturedDx = useRef(0);
  const reservedGesture = useRef(false);
  const keepGesture = useCallback(() => { reservedGesture.current = true; }, []);
  const [present, setPresent] = useState(false);
  const mobileOpen = enabled && !wide && open;
  useEffect(() => {
    const id = progress.addListener(({value}) => {
      if (!drag.current) position.current = value;
    });
    return () => { progress.removeListener(id); progress.stopAnimation(); };
  }, [progress]);

  function settle(to) {
    progress.stopAnimation();
    if (to) setPresent(true);
    const remaining = Math.abs(to - position.current);
    if (reduced || !enabled || wide || remaining < 0.001) {
      position.current = to;
      progress.setValue(to);
      setPresent(!!to);
      return;
    }
    Animated.timing(progress, {
      toValue:to, duration:Math.max(90, (duration + 160) * Math.sqrt(remaining)),
      easing:Easing.out(Easing.quad), useNativeDriver:!web,
    }).start(({finished}) => {
      if (finished) {
        position.current = to;
        if (!to) setPresent(false);
      }
    });
  }
  useLayoutEffect(() => {
    drag.current = null;
    settle(mobileOpen ? 1 : 0);
  }, [mobileOpen, wide, enabled, reduced, duration]);
  useEffect(() => {
    if (!enabled || wide) setOpen(false);
  }, [enabled, wide, setOpen]);

  useLayoutEffect(() => {
    if (!web || !foreground.current) return;
    if (!mobileOpen) return;
    previousFocus.current = document.activeElement;
    foreground.current.inert = true;
    drawerNode.current?.querySelector('[aria-label="Close navigation"]')?.focus({preventScroll:true});
    const escape = e => { if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]')) setOpen(false); };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      if (foreground.current) foreground.current.inert = false;
      if (previousFocus.current?.isConnected) previousFocus.current.focus({preventScroll:true});
    };
  }, [mobileOpen, setOpen]);

  const handlers = useRef({});
  handlers.current = {
    capture(g) {
      if (wide || !enabled || reservedGesture.current || g.numberActiveTouches !== 1) return false;
      if (Math.abs(g.dy) >= 8 && Math.abs(g.dy) > Math.abs(g.dx)) reservedGesture.current = true;
      if (Math.abs(g.dx) < 8 || Math.abs(g.dx) <= Math.abs(g.dy) * 1.4) return false;
      capturedDx.current = g.dx;
      return mobileOpen ? g.dx < 0 : g.dx > 0;
    },
    grant() {
      progress.stopAnimation();
      // PanResponder resets dx on grant. Include the movement that triggered capture.
      const origin = position.current + capturedDx.current / width;
      drag.current = {origin, movedAt:Date.now()};
      position.current = clamp(origin);
      progress.setValue(position.current);
      setPresent(true);
    },
    move(g) {
      if (!drag.current) return;
      drag.current.movedAt = Date.now();
      position.current = clamp(drag.current.origin + g.dx / width);
      progress.setValue(position.current);
    },
    release(g, cancelled) {
      if (drag.current === null) return;
      // A pause before lifting cancels the momentum from the last move.
      const velocity = Date.now() - drag.current.movedAt < 100 && Number.isFinite(g.vx) ? g.vx : 0;
      const projection = Math.max(-0.35, Math.min(0.35, velocity * 120 / width));
      const next = cancelled ? mobileOpen : position.current + projection > 0.5;
      drag.current = null;
      if (next === mobileOpen) settle(next ? 1 : 0);
      else setOpen(next);
    },
  };
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture:(_,g) => handlers.current.capture(g),
    onPanResponderGrant:() => handlers.current.grant(),
    onPanResponderMove:(_,g) => handlers.current.move(g),
    onPanResponderRelease:(_,g) => handlers.current.release(g,false),
    onPanResponderTerminate:(_,g) => handlers.current.release(g,true),
  }), []);
  const moving = !wide && enabled && (present || mobileOpen);
  const {shift, slide, shade} = useMemo(() => ({
    shift:progress.interpolate({inputRange:[0,1], outputRange:[0,width]}),
    slide:progress.interpolate({inputRange:[0,1], outputRange:[-width,0]}),
    shade:progress.interpolate({inputRange:[0,1], outputRange:[0,0.18]}),
  }), [progress, width]);
  return <View {...pan.panHandlers}
    onTouchStartCapture={e => { reservedGesture.current = e.nativeEvent.touches.length !== 1; }}
    {...(web && {onMouseDownCapture:e => { reservedGesture.current = !mobileOpen && e.nativeEvent.pageX > 36; }})}
    style={{flex:1, flexDirection:"row", overflow:"hidden", backgroundColor:c.panel,
    ...(web && !wide && {touchAction:"pan-y"})}}>
    {wide && enabled && desktopOpen && <View style={{width}}>{panel}</View>}
    {moving && <Animated.View ref={drawerNode} accessibilityViewIsModal={mobileOpen}
      importantForAccessibility={mobileOpen ? "auto" : "no-hide-descendants"} aria-hidden={!mobileOpen}
      pointerEvents={mobileOpen ? "auto" : "none"} testID="mobile-sidebar"
      style={{position:"absolute", top:0, bottom:0, left:0, width, transform:[{translateX:slide}]}}>
      {panel}
    </Animated.View>}
    <Animated.View testID="workspace-pane" style={{flex:1, minWidth:0, backgroundColor:c.bg,
      ...(moving && {transform:[{translateX:shift}], borderRadius:18, overflow:"hidden"})}}>
      <View ref={foreground} style={{flex:1}} aria-hidden={mobileOpen}
        importantForAccessibility={mobileOpen ? "no-hide-descendants" : "auto"} pointerEvents={mobileOpen ? "none" : "auto"}>
        <KeepHorizontalGesture.Provider value={keepGesture}>{children}</KeepHorizontalGesture.Provider>
      </View>
      {moving && <Animated.View pointerEvents={mobileOpen ? "auto" : "none"} style={[StyleSheet.absoluteFill,
        {backgroundColor:"#000", opacity:shade}]}>
        <Pressable accessible={false} onPress={() => setOpen(false)} style={{flex:1}} />
      </Animated.View>}
    </Animated.View>
  </View>;
}
