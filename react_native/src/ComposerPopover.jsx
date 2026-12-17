import React, { useCallback, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { Label, useColors } from "./ui";

export const accessChoices = {
  host: ["Host policy", "Use the permissions configured on the server."],
  ask: ["Ask for approval", "Ask you before actions that need permission outside the workspace."],
  "auto-review": ["Approve for me", "Codex reviews approval requests while workspace restrictions stay in effect."],
  "read-only": ["Read only", "Inspect files with a read-only workspace."],
  full: ["Full access", "Allow unrestricted filesystem and network access without approval prompts."],
};

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const displayEffort = value => value ? value[0].toUpperCase() + value.slice(1) : "Default";
const inkBlue = dark => dark ? "#57adff" : "#1266b0";

function EffortSlider({ levels, value, fallback, disabled, apply }) {
  const c = useColors();
  const [width, setWidth] = useState(0), [drag, setDrag] = useState(null);
  const origin = useRef(null);
  const last = levels.length - 1;
  const selected = levels.indexOf(value || fallback);
  const index = drag ?? selected;
  const inset = 14, span = Math.max(1, width - inset * 2);
  const x = i => last > 0 ? inset + span * i / last : width / 2;
  const step = pageX => last <= 0 ? 0 : clamp(Math.round((pageX - origin.current - inset) / span * last), 0, last);
  function choose(i) {
    if (!disabled && levels[i]) apply(levels[i]);
  }
  const caption = displayEffort(levels[index]);
  if (!levels.length) return <Label variant="muted" style={{textAlign:"center", padding:8}}>No effort levels available</Label>;
  return <View accessible accessibilityRole="adjustable" accessibilityLabel="Reasoning effort"
    accessibilityState={{disabled}} accessibilityValue={{min:0, max:last, now:Math.max(0,index), text:caption}}
    accessibilityActions={[{name:"increment"}, {name:"decrement"}]}
    onAccessibilityAction={e => choose(clamp(index + (e.nativeEvent.actionName === "increment" ? 1 : -1), 0, last))}
    {...(Platform.OS === "web" && {role:"slider", tabIndex:disabled ? -1 : 0, "aria-valuemin":0,
      "aria-valuemax":last, "aria-valuenow":Math.max(0,index), "aria-valuetext":caption,
      onKeyDown:e => {
        const next = {ArrowRight:index+1, ArrowUp:index+1, ArrowLeft:index-1, ArrowDown:index-1, Home:0, End:last}[e.key];
        if (next !== undefined) { e.preventDefault(); choose(clamp(next, 0, last)); }
      }})}
    onLayout={e => setWidth(e.nativeEvent.layout.width)}
    onStartShouldSetResponder={() => !disabled && width > 0}
    onResponderGrant={e => { origin.current = e.nativeEvent.pageX - e.nativeEvent.locationX; setDrag(step(e.nativeEvent.pageX)); }}
    onResponderMove={e => { if (origin.current != null) setDrag(step(e.nativeEvent.pageX)); }}
    onResponderRelease={e => { if (origin.current != null) choose(step(e.nativeEvent.pageX)); origin.current=null; setDrag(null); }}
    onResponderTerminate={() => { origin.current=null; setDrag(null); }}
    onResponderTerminationRequest={() => false}
    style={{height:42, justifyContent:"center", opacity:disabled ? 0.5 : 1, ...(Platform.OS === "web" && {touchAction:"none",cursor:"pointer"})}}>
    <View pointerEvents="none" style={{height:24, borderRadius:12, backgroundColor:c.dark ? "#454545" : c.border, justifyContent:"center"}}>
      {index >= 0 && width > 0 && <View style={{position:"absolute", left:0, width:x(index), height:24, borderRadius:12, backgroundColor:"#308ff2"}}/>}
      {width > 0 && levels.map((level,i) => <View key={level} style={{position:"absolute",left:x(i)-2,height:4,width:4,borderRadius:2,backgroundColor:c.muted}}/>)}
      {width > 0 && index >= 0 && <View style={{position:"absolute",left:x(index)-13,width:26,height:26,borderRadius:13,backgroundColor:"white",borderWidth:1,borderColor:"#b4bdc8"}}/>}
    </View>
    {drag !== null && <View pointerEvents="none" style={{position:"absolute",alignSelf:"center",bottom:40,backgroundColor:c.surface,paddingHorizontal:8,borderRadius:5}}>
      <Label style={{fontSize:12,color:inkBlue(c.dark)}}>{caption}</Label>
    </View>}
  </View>;
}

export function Choice({ label, detail, selected, disabled, onPress, color }) {
  const c = useColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected,disabled}} disabled={disabled} onPress={onPress}
    style={({hovered,pressed}) => ({minHeight:36,paddingVertical:6,paddingHorizontal:9,borderRadius:8,
      flexDirection:"row",alignItems:"center",gap:8,opacity:disabled ? 0.55 : 1,backgroundColor:hovered || pressed ? c.border : "transparent"})}>
    <View style={{flex:1}}>
      <Label style={{fontSize:14,lineHeight:19,color:color || c.ink}}>{label}</Label>
      {!!detail && <Label variant="muted" style={{fontSize:12,lineHeight:17}}>{detail}</Label>}
    </View>
    {selected && <Label style={{color:color || c.accent}}>✓</Label>}
  </Pressable>;
}

export function useModelRefresh(visible, act) {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (!visible) return;
    const refresh = () => latest.current("refreshModels");
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => clearInterval(timer);
  }, [visible]);
}

export function ComposerPopover({ initial, anchor, s, models, modelDisplay, apply, close }) {
  const c = useColors(), screen = useWindowDimensions();
  const [section, show] = useState(initial), [help, setHelp] = useState(false);
  const [point, setPoint] = useState(null), [viewport, setViewport] = useState(screen);
  useModelRefresh(section === "model", apply);
  const measure = useCallback(() => anchor.current?.measureInWindow((x,y,width,height) => {
    if (width > 0) setPoint({x,y,width,height});
  }), [anchor]);
  useEffect(() => { measure(); }, [measure, screen.width, screen.height, viewport.width, viewport.height]);
  const access = initial === "access";
  const width = Math.min(access ? 390 : 258, viewport.width - 16);
  const left = point ? clamp(access ? point.x : point.x + point.width-width, 8, viewport.width-width-8) : 8;
  const above = point ? point.y-12 : 0;
  const below = point ? viewport.height-point.y-point.height-12 : 0;
  const flip = above < (section === "effort" ? 104 : 270) && below > above;
  const position = flip ? {top:point.y+point.height+4} : {bottom:viewport.height-(point?.y || 0)+4};
  const dismiss = () => section === "model" ? show("effort") : close();
  const fallback = s.defaultEffort;
  function applyChoice(key, value) {
    apply(key, {value});
    if (key === "model") show("effort");
    else close();
  }
  return <Modal transparent visible animationType="none" onShow={measure} onRequestClose={dismiss}>
    <View style={{flex:1}} onLayout={e => setViewport(e.nativeEvent.layout)}>
      <Pressable accessible={false} importantForAccessibility="no" onPress={close} style={{position:"absolute",inset:0,top:0,bottom:0,left:0,right:0}}/>
      {point && <View accessibilityViewIsModal style={{position:"absolute",left,...position,width,
        maxHeight:Math.max(60,Math.min(360,flip ? below : above)), borderRadius:15,padding:7,
        borderWidth:1,borderColor:c.dark ? "#464646" : c.border,backgroundColor:c.dark ? "#2b2b2b" : c.surface,
        ...(Platform.OS === "web" ? {boxShadow:"0 5px 20px rgba(0,0,0,0.16)"} : {elevation:5})}}>
        <View style={{flexDirection:"row",alignItems:"center",gap:4}}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} style={{width:30,minHeight:34,alignItems:"center",justifyContent:"center"}}><Label variant="muted">×</Label></Pressable>
          {section === "effort" ? <>
            <Pressable accessibilityLabel={"Model, " + modelDisplay} accessibilityRole="button" onPress={() => show("model")}
              style={{flex:1,alignItems:"center",paddingVertical:4}}>
              <Label style={{fontSize:14,color:inkBlue(c.dark)}}>{displayEffort(s.effort || fallback)}</Label>
              <Label numberOfLines={1} variant="muted">{modelDisplay} ›</Label>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Reset reasoning effort" disabled={!s.canModel} onPress={() => apply("effort",{value:""})}
              style={{width:32,minHeight:36,alignItems:"center",justifyContent:"center"}}><Label variant="muted">↺</Label></Pressable>
          </> : <>
            <Label variant="muted" style={{flex:1}}>{access ? "How should actions be approved?" : "Select model"}</Label>
            {access && <Pressable accessibilityRole="button" onPress={() => setHelp(!help)} style={{padding:4}}><Label variant="small">{help ? "Hide help" : "Learn more"}</Label></Pressable>}
          </>}
        </View>
        {section === "effort" ? <EffortSlider levels={s.efforts} value={s.effort} fallback={fallback} disabled={!s.canModel}
          apply={value => apply("effort",{value})}/> :
          <ScrollView keyboardShouldPersistTaps="always" style={{flexShrink:1}}>
            {access ? <>
              {help && <Label variant="muted" style={{padding:8}}>Access applies to actions in this workspace. Chat mode uses read-only access.</Label>}
              {s.accessModes.map(id => <Choice key={id} label={accessChoices[id]?.[0] || id} detail={accessChoices[id]?.[1]}
                selected={s.access === id} disabled={!s.canMode || s.mode === "chat"} color={id === "full" ? (c.dark ? "#ff974e" : "#944006") : undefined}
                onPress={() => applyChoice("access",id)}/>)}
              <Choice label={s.mode === "chat" ? "Switch to Codex mode" : "Switch to Chat mode"} disabled={!s.canMode}
                onPress={() => applyChoice("mode",s.mode === "chat" ? "codex" : "chat")}/>
            </> : <>
              <Choice label="Default" detail="Use the configured model" selected={!s.model} disabled={!s.canModel} onPress={() => applyChoice("model","")}/>
              {models.map(([id,name]) => <Choice key={id} label={name.replace(/^GPT-(?=\d)/i,"")} selected={s.model === id}
                disabled={!s.canModel} onPress={() => applyChoice("model",id)}/>)}
            </>}
          </ScrollView>}
      </View>}
    </View>
  </Modal>;
}
