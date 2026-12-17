import React from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native";
import { LoadingMark } from "./BrandMark";
import { accessChoices } from "./ComposerPopover";
import { composerIcon } from "./composerIcons";
import { Button, Label, Sheet, KeepHorizontalGesture, useColors } from "./ui";

function Icon({ name, color, size = 20 }) {
  return <Image accessible={false} source={composerIcon(name)} style={{ width: size, height: size, tintColor: color }} />;
}



export function ComposerToolbar({ dictate, dictating, openVoice, voiceActive, accessAnchor, modelAnchor, s, model, effort, attach, picking, options, access, submit, stop, sendEnabled }) {
  const c = useColors();
  const policy = accessChoices[s.access]?.[0] || s.access || accessChoices.host[0];
  const policyColor = s.access === "full" ? (c.dark ? "#ff954f" : "#9e4109") : c.muted;
  const canStop = s.active && s.canStop !== false;
  const action = canStop ? "Stop" : "Send";
  const busy = canStop ? s.stopping : s.sending;
  const disabled = canStop ? s.stopping || !s.connected : !sendEnabled;
  const voiceDisabled = dictating || !s.canSend || s.active || !!s.queue.length;
  const hit = { minHeight:44, alignItems:"center", justifyContent:"center", borderRadius:14 };
  const highlight = ({ pressed, hovered }) => pressed || hovered ? c.border : "transparent";
  return <View style={{flexDirection:"row", alignItems:"center"}}>
    <Pressable accessibilityRole="button" accessibilityLabel="Attach a file"
      disabled={picking || s.uploading || s.sending} onPress={attach}
      style={state => [hit,{width:44, backgroundColor:highlight(state)}]}>
      {picking || s.uploading ? <LoadingMark label="Attaching file" size={18}/> : <Icon name="plus" color={c.ink} size={18}/>}
    </Pressable>
    <Pressable ref={accessAnchor} accessibilityRole="button" accessibilityLabel={"Access, " + policy}
      onPress={access}
      style={state => [hit,{flexDirection:"row", maxWidth:"36%", flexShrink:1, gap:4, paddingHorizontal:4, backgroundColor:highlight(state)}]}>
      <Icon name="shield" color={policyColor} size={14}/>
      <Label numberOfLines={1} style={{color:policyColor, fontSize:12, flexShrink:1}}>{policy}</Label>
    </Pressable>
    <View style={{flex:1, minWidth:0, alignItems:"flex-end"}}>
      <Pressable ref={modelAnchor} accessibilityRole="button" accessibilityLabel="Options" accessibilityHint={[model, effort].filter(Boolean).join(" ")}
        onPress={options} style={state => [hit,{flexDirection:"row", maxWidth:"100%", gap:5, paddingHorizontal:6, backgroundColor:highlight(state)}]}>
        <Label numberOfLines={1} style={{fontSize:13, flexShrink:1}}>{model}</Label>
        {!!effort && <Label numberOfLines={1} style={{fontSize:13, color:c.muted, flexShrink:1}}>{effort}</Label>}
        <View style={{width:5,height:5,marginHorizontal:3,marginTop:-2,borderRightWidth:1,borderBottomWidth:1,borderColor:c.muted,transform:[{rotate:"45deg"}]}}/>
      </Pressable>
    </View>
    {!voiceActive && <Pressable accessibilityRole="button" accessibilityLabel={s.dictationPhase === "transcribing" ? "Transcribing" : dictating ? "Finish dictation" : "Dictate message"}
      accessibilityState={{disabled:s.sending || s.dictationPhase === "transcribing", selected:dictating}} disabled={s.sending || s.dictationPhase === "transcribing"} onPress={dictate}
      style={state => [hit,{width:44,backgroundColor:highlight(state)}]}>
      {s.dictationPhase === "transcribing" ? <ActivityIndicator size="small" color={c.accent}/> : dictating ? <View style={{width:13,height:13,borderRadius:3,backgroundColor:c.accent}}/> :
        <Icon name="mic" size={22} color={c.ink}/>}
    </Pressable>}
    {s.capabilities?.realtimeVoice && !voiceActive && <Pressable accessibilityRole="button" accessibilityLabel="Live voice"
      disabled={voiceDisabled} accessibilityState={{disabled:!!voiceDisabled}} onPress={openVoice}
      style={({pressed}) => [hit,{width:44,opacity:voiceDisabled ? 0.45 : pressed ? 0.7 : 1}]}>
      <View style={{width:30,height:30,borderRadius:15,alignItems:"center",justifyContent:"center",backgroundColor:c.accent}}>
        <Icon name="wave" size={19} color={c.onAccent}/>
      </View>
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel={action} accessibilityState={{disabled:!!disabled,busy:!!busy}}
      disabled={disabled} onPress={canStop ? stop : submit} style={({pressed}) => [hit,{width:44,opacity:disabled && !busy ? 0.45 : pressed ? 0.7 : 1}]}>
      <View style={{width:28,height:28,borderRadius:14,alignItems:"center",justifyContent:"center",backgroundColor:c.dark ? "#dedede" : "#303030"}}>
        {busy ? <LoadingMark label={action} size={18}/> : canStop ?
          <View style={{width:9,height:9,borderRadius:1.5,backgroundColor:c.dark ? "#333333" : "#ffffff"}}/> :
          <Icon name="up" size={17} color={c.dark ? "#333333" : "#ffffff"}/>}
      </View>
    </Pressable>
  </View>;
}

export function AttachmentStrip({ files, preview, remove }) {
  const keepGesture = React.useContext(KeepHorizontalGesture);
  const c = useColors();
  return (
    <ScrollView horizontal onTouchStart={keepGesture} keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 7 }}>
      {files.map((file, i) => (
        file.thumbnail ? <View key={file.id || i} style={{width:112,height:112,borderRadius:9,overflow:"hidden",backgroundColor:c.panel}}>
          <Pressable accessibilityRole="button" accessibilityLabel={file.name} onPress={() => preview(file.name,{index:i})}>
            <Image testID="attachment-thumbnail" source={{uri:file.thumbnail}} resizeMode="cover" style={{width:112,height:112}}/>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={"Remove " + file.name} onPress={() => remove(i)}
            style={{position:"absolute",top:0,right:0,padding:5}}>
            <Label style={{width:24,height:24,textAlign:"center",borderRadius:12,overflow:"hidden",backgroundColor:"#202020dd",color:"white"}}>×</Label>
          </Pressable>
        </View> :
        <View key={file.id || i} style={{ flexDirection: "row", alignItems: "center", borderRadius: 12, backgroundColor: c.panel }}>
          <Pressable accessibilityRole="button" accessibilityLabel={file.name} onPress={() => preview(file.name, { index: i })}
            style={{ flexDirection: "row", minHeight: 44, gap: 7, alignItems: "center", paddingLeft: 12, maxWidth: 200 }}>
            <Icon name={file.mime?.startsWith("image/") ? "gallery" : "files"} color={c.accent} size={18} />
            <Label numberOfLines={1} style={{ fontSize: 13, flexShrink: 1 }}>{file.name}</Label>
          </Pressable>
          <Button quiet style={{ minWidth: 44, minHeight: 44 }} label={"Remove " + file.name} onPress={() => remove(i)}>×</Button>
        </View>
      ))}
    </ScrollView>
  );
}

const ringSize = 30;
const halfRing = ringSize / 2;

export function AttachmentProgress({ upload }) {
  const c = useColors();
  const { name, index, count, percent, saving } = upload;
  const stroke = { width: ringSize, height: ringSize, borderRadius: halfRing, borderWidth: 3 };
  // Clip the rotating semicircle to each side of the track.
  const arc = (offset, angle) => (
    <View style={{ position: "absolute", top: 0, left: offset, width: halfRing, height: ringSize, overflow: "hidden" }}>
      <View style={{ position: "absolute", top: 0, left: -offset, width: ringSize, height: ringSize,
        transform: [{ rotate: angle + "deg" }] }}>
        <View style={{ width: halfRing, height: ringSize, overflow: "hidden" }}>
          <View style={{ ...stroke, borderColor: c.accent }} />
        </View>
      </View>
    </View>
  );
  const detail = saving ? "Saving on server…" : percent === null ? "Uploading…" : `${percent}%`;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Uploading attachment"
      accessibilityValue={percent === null ? { text: detail } : {
        min: 0, max: 100, now: percent, ...(saving && { text: detail }),
      }}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingTop: 8 }}>
      {percent === null ? <ActivityIndicator accessible={false} color={c.accent} style={{ width: ringSize, height: ringSize }} />
        : <View style={{ width: ringSize, height: ringSize }}>
          <View style={{ ...stroke, borderColor: c.sectionBorder }} />
          {percent > 0 && arc(halfRing, Math.min(180, percent * 3.6))}
          {percent > 50 && arc(0, percent * 3.6)}
        </View>}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Label numberOfLines={1}>{name}</Label>
        <Label variant="small">{count > 1 ? `File ${index} of ${count} · ` : ""}{detail}</Label>
      </View>
    </View>
  );
}

const sources = [["files", "Files"], ["gallery", "Gallery"], ["camera", "Camera"], ["clipboard", "Paste image"]];
export function AttachmentPicker({ close, choose, maxBytes }) {
  const c = useColors();
  return (
    <Sheet title="Add an attachment" close={close} dock>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {sources.map(([id, title]) => (
          <Pressable key={id} accessibilityRole="button" accessibilityLabel={title} onPress={() => choose(id)}
            style={({ pressed, hovered }) => ({
              minWidth: 110, flexBasis: "45%", flexGrow: 1, gap: 10, padding: 14, minHeight: 84,
              alignItems: "flex-start", justifyContent: "space-between", borderRadius: 14,
              backgroundColor: pressed || hovered ? c.border : c.panel,
            })}>
            <Icon name={id} color={c.accent} size={23} />
            <Label style={{ fontWeight: "600" }}>{title}</Label>
          </Pressable>
        ))}
      </View>
      <Label variant="muted">Up to {maxBytes === 1024 ** 3 ? "1 GB" : Math.round(maxBytes / (1024 * 1024)) + " MB"} per file</Label>
    </Sheet>
  );
}
