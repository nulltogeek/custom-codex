import React, { useRef } from "react";
import { ScrollView, View } from "react-native";
import { Button, Label, Row } from "./ui";

function LiveCaptions({rows, error}) {
  const scroll = useRef(null), follow = useRef(true);
  return <View style={{paddingHorizontal:12, paddingBottom:5}}>
    {!!error && <Label variant="error">{error}</Label>}
    {!rows.length && !error && <Label variant="muted">Waiting for speech…</Label>}
    {!!rows.length && <ScrollView ref={scroll} nestedScrollEnabled style={{maxHeight:124}}
      onScroll={({nativeEvent:e}) => {
        follow.current = e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 32;
      }} scrollEventThrottle={100} onContentSizeChange={() => {
        if (follow.current) scroll.current?.scrollToEnd({animated:false});
      }}>
      {rows.map(row => <View key={row.id}>
        <Label variant="small">{row.speaker}</Label>
        <Label selectable>{row.text}</Label>
      </View>)}
    </ScrollView>}
  </View>;
}

export default function WorkspaceVoice({s, act}) {
  if (!s.voicePhase && !s.voiceNotice) return null;
  return <View>
    {!!s.voiceNotice && <Row style={{paddingHorizontal:12}}>
      <Label variant="error" style={{flex:1}}>{s.voiceNotice}</Label>
      <Button quiet onPress={() => act("dismissVoice")}>Dismiss</Button>
    </Row>}
    {!!s.voicePhase && <Row style={{ paddingHorizontal:12, flexWrap:"wrap" }}>
      <View style={{flexGrow:1, flexShrink:1}}>
        <Label accessibilityLiveRegion="polite">{s.voicePhase}</Label>
        <Label variant="small" numberOfLines={1}>{s.voiceChatTitle}</Label>
      </View>
      <Button quiet selected={s.voiceMuted} label={s.voiceMuted ? "Unmute microphone" : "Mute microphone"}
        onPress={() => act("voiceMute", {callId:s.voiceCallId, muted:!s.voiceMuted})}>
        {s.voiceMuted ? "Unmute" : "Mute"}
      </Button>
      <Button quiet selected={s.voiceTranscribing}
        onPress={() => act("voiceTranscribe", {callId:s.voiceCallId, enabled:!s.voiceTranscribing})}>
        {s.voiceTranscribing ? "Hide captions" : "Captions"}
      </Button>
      <Button quiet onPress={() => act("voiceStop", {callId:s.voiceCallId})}>End voice</Button>
    </Row>}
    {s.voiceTranscribing && <LiveCaptions rows={s.voiceCaptions} error={s.voiceCaptionError}/>}
  </View>;
}
