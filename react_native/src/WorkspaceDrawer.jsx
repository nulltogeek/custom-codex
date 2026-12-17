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
  const previousFocus = useRef(null), touchX = useRef(null);
  const settling = useRef(false), paused = useRef(false);
  const reservedGesture = useRef(false);
  const keepGesture = useCallback(() => { reservedGesture.current = true; }, []);
  const [present, setPresent] = useState(false);
  const mobileOpen = enabled && !wide && open;
  useEffect(() => {
    const id = progress.addListener(({value}) => { position.current = value; });
    return () => { progress.removeListener(id); progress.stopAnimation(); };
  }, [progress]);

  function settle(to) {
    paused.current = false;
    settling.current = false;
    progress.stopAnimation();
    if (to) setPresent(true);
    const remaining = Math.abs(to - position.current);
    if (reduced || !enabled || wide || remaining < 0.001) {
      position.current = to;
      progress.setValue(to);
      setPresent(!!to);
      return;
    }
    settling.current = true;
    Animated.timing(progress, {
      toValue:to, duration:Math.max(90, (duration + 160) * Math.sqrt(remaining)),
      easing:Easing.out(Easing.quad), useNativeDriver:false,
    }).start(({finished}) => {
      if (finished) {
        settling.current = false;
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

  function touchDown(x, reserved) {
    reservedGesture.current = reserved;
    touchX.current = x;
    if (settling.current && !reserved) {
      progress.stopAnimation();
      settling.current = false;
      paused.current = true;
    }
  }
  function resumeIfPaused() {
    if (paused.current && !drag.current) settle(mobileOpen ? 1 : 0);
  }
  function track(x) {
    const active = drag.current;
    if (!active || !Number.isFinite(x)) return;
    const delta = x - active.lastX;
    if (delta === 0) return;
    active.lastX = x;
    active.movedAt = Date.now();
    // Clamp each move so reversing at either end responds to the very next pixel.
    progress.setValue(clamp(position.current + delta / width));
  }

  const handlers = useRef({});
  handlers.current = {
    track,
    capture(g) {
      if (wide || !enabled || reservedGesture.current || g.numberActiveTouches !== 1) return false;
      if (Math.abs(g.dy) >= 8 && Math.abs(g.dy) > Math.abs(g.dx)) reservedGesture.current = true;
      if (Math.abs(g.dx) < 8 || Math.abs(g.dx) <= Math.abs(g.dy) * 1.4) return false;
      if (!paused.current && (mobileOpen ? g.dx >= 0 : g.dx <= 0)) return false;
      if (touchX.current == null) touchX.current = g.moveX - g.dx;
      return true;
    },
    grant(x) {
      progress.stopAnimation();
      paused.current = false;
      settling.current = false;
      drag.current = {lastX:touchX.current ?? x, movedAt:Date.now()};
      setPresent(true);
      track(x);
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
    onPanResponderGrant:(_,g) => handlers.current.grant(g.moveX),
    onPanResponderMove:(_,g) => handlers.current.track(g.moveX),
    onPanResponderReject:(_,g) => handlers.current.release(g,true),
    onPanResponderTerminationRequest:() => false,
    onPanResponderRelease:(_,g) => handlers.current.release(g,false),
    onPanResponderTerminate:(_,g) => handlers.current.release(g,true),
  }), []);
  const moving = !wide && enabled && (present || mobileOpen);
  const {shift, shade} = useMemo(() => ({
    shift:progress.interpolate({inputRange:[0,1], outputRange:[0,width]}),
    shade:progress.interpolate({inputRange:[0,1], outputRange:[0,0.18]}),
  }), [progress, width]);
  return <View {...pan.panHandlers} nativeID={Platform.OS === "android" && enabled ? "workspace-drawer" : undefined}
    onTouchStartCapture={e => {
      const touches = e.nativeEvent.touches;
      touchDown(touches[0]?.pageX, touches.length !== 1);
    }}
    onTouchEndCapture={resumeIfPaused} onTouchCancelCapture={resumeIfPaused}
    {...(web && {
      onMouseDown:e => touchDown(e.nativeEvent.pageX, !mobileOpen && e.nativeEvent.pageX > 36),
      onMouseUp:resumeIfPaused,
    })}
    style={{flex:1, overflow:"hidden", backgroundColor:c.panel, ...(web && !wide && {touchAction:"pan-y"})}}>
    <Animated.View style={[StyleSheet.absoluteFill, {flexDirection:"row"},
      !wide && enabled && {left:-width, transform:[{translateX:shift}]}]}>
      {wide && enabled && desktopOpen && <View style={{width}}>{panel}</View>}
      {!wide && enabled && <View style={{width}}
        ref={drawerNode} accessibilityViewIsModal={mobileOpen}
        importantForAccessibility={mobileOpen ? "auto" : "no-hide-descendants"} aria-hidden={!mobileOpen}
        pointerEvents={mobileOpen ? "auto" : "none"} testID={moving ? "mobile-sidebar" : undefined}>
        {moving && panel}
      </View>}
      <View testID="workspace-pane" style={{flex:1, minWidth:0, backgroundColor:c.bg,
        ...(moving && {borderRadius:18, overflow:"hidden"})}}>
        <View ref={foreground} style={{flex:1}} aria-hidden={mobileOpen}
          importantForAccessibility={mobileOpen ? "no-hide-descendants" : "auto"} pointerEvents={mobileOpen ? "none" : "auto"}>
          <KeepHorizontalGesture.Provider value={keepGesture}>{children}</KeepHorizontalGesture.Provider>
        </View>
        {moving && <Animated.View pointerEvents={mobileOpen ? "auto" : "none"} style={[StyleSheet.absoluteFill,
          {backgroundColor:"#000", opacity:shade}]}>
          <Pressable accessible={false} onPress={() => setOpen(false)} style={{flex:1}} />
        </Animated.View>}
      </View>
    </Animated.View>
  </View>;
}
