import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, View, useWindowDimensions } from "react-native";
import SidebarChatStatus, { chatStatusLabel } from "./SidebarChatStatus";
import { Button, Label, Sheet, useColors } from "./ui";

const web = Platform.OS === "web";
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

export function SidebarSizer({ width, min, max, preview, save }) {
  const c = useColors(), start = useRef(null);
  function value(x) {
    return clamp(Math.round(start.current.width + x - start.current.x), min, max);
  }
  function step(delta) { save(clamp(width + delta, min, max)); }
  return (
    <View accessible accessibilityRole="adjustable" accessibilityLabel="Resize sidebar"
      accessibilityValue={{ min, max, now: width }}
      accessibilityActions={[{name:"increment"}, {name:"decrement"}]}
      onAccessibilityAction={e => step(e.nativeEvent.actionName === "increment" ? 16 : -16)}
      {...(web && { role:"slider", tabIndex:0, "aria-orientation":"horizontal",
        "aria-valuemin":min, "aria-valuemax":max, "aria-valuenow":width,
        onKeyDown:e => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault(); step(e.key === "ArrowRight" ? 16 : -16);
          }
        } })}
      onStartShouldSetResponder={() => true}
      onResponderGrant={e => { start.current = { x:e.nativeEvent.pageX, width }; }}
      onResponderMove={e => { if (start.current) preview(value(e.nativeEvent.pageX)); }}
      onResponderRelease={e => {
        if (start.current) save(value(e.nativeEvent.pageX));
        start.current = null;
      }}
      onResponderTerminationRequest={() => false}
      onResponderTerminate={() => { start.current = null; preview(null); }}
      style={{ position:"absolute", right:0, top:0, bottom:0, width:18, alignItems:"center",
        justifyContent:"center", ...(web && {cursor:"col-resize", touchAction:"none", userSelect:"none"}) }}>
      <View pointerEvents="none" style={{ width:3, height:34, borderRadius:2, backgroundColor:c.muted, opacity:0.55 }} />
    </View>
  );
}

export function orderedItems(items, order) {
  if (!order?.length) return items;
  const byId = new Map(items.map(item => [item.id, item]));
  const result = [];
  for (const id of order) {
    if (byId.has(id)) { result.push(byId.get(id)); byId.delete(id); }
  }
  return result.concat([...byId.values()]);
}

function pageY(event) {
  const touch = event.nativeEvent;
  return (touch.changedTouches?.[0] ?? touch).pageY;
}

export function SortableRows({ items, selected, title, activate, save, lockScroll, leading, showActivity = false }) {
  const c = useColors(), {fontScale} = useWindowDimensions();
  const height = Math.max(44, Math.ceil(22 * fontScale) + 16);
  const gesture = useRef(null), [drag, paint] = useState(null);
  const [menuId, setMenuId] = useState(null);
  const ids = items.map(item => item.id);
  const menuIndex = ids.indexOf(menuId);
  const from = drag ? ids.indexOf(drag.id) : -1;
  const to = from < 0 ? -1 : clamp(from + Math.round(drag.dy / height), 0, ids.length - 1);

  function clear() {
    if (!gesture.current) return;
    gesture.current = null;
    lockScroll(false);
    paint(null);
  }
  useEffect(() => () => { if (gesture.current) lockScroll(false); }, [lockScroll]);
  useEffect(() => { if (drag && from < 0) clear(); }, [drag, from]);

  function reorder(index, dest) {
    if (index < 0 || index === dest || dest < 0 || dest >= ids.length) return;
    const next = [...ids];
    next.splice(dest, 0, next.splice(index, 1)[0]);
    save(next);
  }
  function begin(id, event) {
    const y = pageY(event);
    if (gesture.current || !Number.isFinite(y)) return;
    gesture.current = {id, y};
    lockScroll(true);
    paint({id, dy:0});
  }
  function move(event) {
    const g = gesture.current;
    if (g) paint({id:g.id, dy:pageY(event) - g.y});
  }
  function finish(event) {
    const g = gesture.current;
    if (!g) return;
    const dy = pageY(event) - g.y;
    const index = ids.indexOf(g.id);
    clear();
    if (index < 0 || !Number.isFinite(dy)) return;
    if (Math.abs(dy) < 8) setMenuId(g.id);
    else reorder(index, clamp(index + Math.round(dy / height), 0, ids.length - 1));
  }
  function choose(dest) {
    reorder(menuIndex, dest);
    setMenuId(null);
  }
  return <>{items.map((item, i) => {
    const held = from === i;
    let offset = 0;
    if (held) offset = clamp(drag.dy, -i * height, (ids.length - 1 - i) * height);
    else if (i > from && i <= to) offset = -height;
    else if (i < from && i >= to) offset = height;
    const label = title(item);
    const status = showActivity ? chatStatusLabel(item) : "";
    return <View key={item.id}
      style={{height, flexDirection:"row", alignItems:"stretch", borderRadius:10,
        zIndex:held ? 2 : 0, transform:[{translateY:offset}],
        backgroundColor:held || selected === item.id ? c.surface : "transparent"}}>
      <Pressable accessibilityRole="button" accessibilityLabel={status ? `${label}, ${status}` : label}
        accessibilityState={{selected:item.id === selected, busy:showActivity && !!item.running}}
        aria-busy={showActivity && item.running ? true : undefined}
        accessibilityHint="Open, or hold and drag to reorder"
        onPress={() => activate(item)} onLongPress={e => begin(item.id, e)} delayLongPress={400}
        onTouchMove={move} onTouchEnd={finish} onTouchCancel={clear}
        {...(web && {
          onPointerDown:e => { if (e.pointerType === "mouse") e.currentTarget.setPointerCapture(e.pointerId); },
          onPointerMove:e => { if (e.pointerType === "mouse") move(e); },
          onPointerUp:e => { if (e.pointerType === "mouse") finish(e); },
          onLostPointerCapture:e => { if (e.pointerType === "mouse") clear(); },
          onKeyDown:e => {
            if (e.altKey && ["ArrowUp","ArrowDown"].includes(e.key)) {
              e.preventDefault(); reorder(i, i + (e.key === "ArrowDown" ? 1 : -1));
            }
          },
        })}
        style={{flex:1, paddingStart:10, flexDirection:"row", alignItems:"center", gap:7, ...(web && {userSelect:"none"})}}>
        {leading}
        <Label numberOfLines={1} style={{flex:1, fontWeight:selected === item.id ? "600" : "400"}}>{label}</Label>
        {showActivity && <SidebarChatStatus chat={item} />}
      </Pressable>
      <View accessible accessibilityRole="button" accessibilityLabel={'Reorder ' + label}
        accessibilityHint="Drag to reorder or tap for move options"
        accessibilityActions={[{name:"activate"}]}
        onAccessibilityAction={() => setMenuId(item.id)}
        onStartShouldSetResponder={() => true}
        onResponderGrant={e => begin(item.id, e)} onResponderMove={move}
        onResponderRelease={finish} onResponderTerminate={clear} onResponderTerminationRequest={() => false}
        {...(web && {tabIndex:0, onClick:e => { if (e.detail === 0) setMenuId(item.id); },
          onKeyDown:e => {
            if (["Enter"," "].includes(e.key)) { e.preventDefault(); setMenuId(item.id); }
          }})}
        style={{width:44, alignItems:"center", justifyContent:"center",
          ...(web && {touchAction:"none", userSelect:"none", cursor:held ? "grabbing" : "grab"})}}>
        <Label style={{color:c.muted}}>{leading ? "···" : "⠿"}</Label>
      </View>
    </View>;
  })}
  {menuIndex >= 0 && <Sheet dock title={title(items[menuIndex])} close={() => setMenuId(null)}>
    <Button disabled={menuIndex === 0} onPress={() => choose(menuIndex - 1)}>Move up</Button>
    <Button disabled={menuIndex === ids.length - 1} onPress={() => choose(menuIndex + 1)}>Move down</Button>
  </Sheet>}
  </>;
}
