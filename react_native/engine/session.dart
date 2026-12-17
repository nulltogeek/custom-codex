import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';
import 'dart:typed_data';

import 'package:codexremote_flutter/chat/controller.dart';
import 'package:codexremote_flutter/chat/models.dart';
import 'package:codexremote_flutter/device_store.dart';
import 'package:codexremote_flutter/file_actions_web.dart';
import 'package:codexremote_flutter/transport.dart';
import 'package:mime/mime.dart';
import 'package:uuid/uuid.dart';

@JS('supportsCodexDownload')
external JSBoolean get supportsCodexDownload;
@JS('customCodexDownload')
external JSPromise<JSAny?> downloadChatFile(JSString name, JSString mime, JSString url, JSNumber size);

@JS('workspaceVoiceClosed')
external void voiceClosed(JSString frame);
@JS('playWorkspaceSound')
external void playWorkspaceSound(JSString name);
@JS('notifyWorkspaceCompletion')
external void notifyWorkspaceCompletion(JSString json);
@JS('receiveWorkspaceState')
external void publish(JSString json);
@JS('workspaceCommand')
external set command(JSFunction function);
@JS('uploadWorkspaceStream')
external set uploadStream(JSFunction function);

final session = ChatController();
const soundChoices = ['chime', 'bell', 'ripple', 'marimba', 'spark'];
String responseSound = 'chime';
String preferredVoice = '';
String dictationLanguage = '';
List get liveVoices => session.capabilities['realtimeVoices'] as List? ?? const [];
String get callVoice => liveVoices.contains(preferredVoice) ? preferredVoice : '';
bool soundEnabled = true;
bool followLive = true;
int notificationOpenVersion = 0;
String theme = 'binance';
String motion = 'fast';
const sidebarSections = ['projects', 'recent'];
final sidebarExpanded = <String, bool>{};
const sidebarKeys = ['desktopWidth', 'drawerWidth', 'projects', 'recent'];
String sidebarOwner = '';
Json sidebarLayout = {};
void selectSidebarOwner(String owner) {
  if (owner == sidebarOwner) return;
  sidebarOwner = owner;
  final layout = sidebarLayout = {};
  if (owner.isEmpty) return;
  Future.wait(sidebarKeys.map((key) async {
    final raw = await DeviceStore.value(owner, 'sidebar:$key');
    if (raw != null && !layout.containsKey(key)) {
      final value = jsonDecode(raw);
      if (key.endsWith('Width') ? value is int : value is List && value.every((v) => v is String)) {
        layout[key] = value;
      }
    }
  })).then((_) { if (identical(layout, sidebarLayout)) emit(); }).catchError((Object _) {});
}
const streamIntervals = {
  'slow': 100,
  'normal': 50,
  'fast': 24,
  'very fast': 16,
};
void setMotion(String value) {
  motion = streamIntervals.containsKey(value) ? value : 'fast';
  session.streamInterval = Duration(milliseconds: streamIntervals[motion]!);
}

String displayedThread = '';
const historyBatch = 64;
String? firstDisplayedId;
int hiddenEntries = 0;
bool localDraftEdit = false;

Json summary(Json chat) => {
  'id': chat['id'],
  'title': threadTitle(chat),
  'archived': chat['archived'] == true,
  'pinned': session.isPinned(chat),
  'running': session.isChatRunning(chat),
  'unread': chat['isUnread'] == true ||
      session.inbox.any((item) => item['id'] == chat['id'] && item['unread'] == 1),
  'pending': session.hasPending(str(chat['id'])),
  'projectId': projectFor(chat, session.projects, session.assignments),
};

List<Json> projectsWithActivity(ChatController s) {
  if (s.projects.isEmpty) return s.projects;
  final chatsById = {
    for (final chat in s.recentChats) str(chat['id']): chat,
    for (final chat in s.chats) str(chat['id']): chat,
    if (s.selected != null) s.threadId: s.selected!,
  };
  String? projectForId(String id) {
    final chat = chatsById[id] ?? {'id': id};
    if (id.isEmpty || chat['archived'] == true) return null;
    return projectFor(chat, s.projects, s.assignments);
  }

  final runningProjects = s.runningChatIds.map(projectForId).nonNulls.toSet();
  final unreadProjects = {
    for (final entry in chatsById.entries)
      if (entry.value['isUnread'] == true) projectForId(entry.key),
    for (final item in s.inbox)
      if (item['unread'] == 1) projectForId(str(item['id'])),
  };
  return [
    for (final project in s.projects)
      {
        ...project,
        'running': runningProjects.contains(project['id']),
        'unread': unreadProjects.contains(project['id']),
      },
  ];
}

void emit() {
  if (localDraftEdit) return;
  final s = session;
  selectSidebarOwner(s.signedIn ? jsonEncode(['sidebar', s.bridge.origin, s.user?['id'] ?? s.username]) : '');
  final entries = s.timeline.entries.values
      .where((entry) => entry.visible)
      .toList();
  if (displayedThread != s.threadId || entries.isEmpty) {
    displayedThread = s.threadId;
    firstDisplayedId = null;
    hiddenEntries = 0;
  }
  if (entries.isNotEmpty) {
    // Limit only the initial history. Appending a live item must never evict a row being read.
    if (firstDisplayedId == null) {
      hiddenEntries = (entries.length - historyBatch).clamp(0, entries.length);
    } else if (hiddenEntries >= entries.length ||
        entries[hiddenEntries].id != firstDisplayedId) {
      final anchor = entries.indexWhere((e) => e.id == firstDisplayedId);
      hiddenEntries = anchor >= 0
          ? anchor
          : hiddenEntries.clamp(0, entries.length - 1);
    }
    firstDisplayedId = entries[hiddenEntries].id;
  }
  publish(
    jsonEncode({
      'starting': s.starting,
      'signedIn': s.signedIn,
      'signingIn': s.signingIn,
      'connected': s.connected,
      'username': s.username,
      'serverOrigin': s.signedIn ? s.bridge.origin : '',
      'accountId': s.user?['id'],
      'error': s.signInError,
      'notice': s.notice,
      'theme': theme,
      'motion': motion,
      'followLive': followLive,
      'soundChoices': soundChoices,
      'responseSound': responseSound,
      'callVoice': callVoice,
      'dictationLanguage': dictationLanguage,
      'soundEnabled': soundEnabled,
      'notificationOpenVersion': notificationOpenVersion,
      'sidebarExpanded': sidebarExpanded,
      'sidebarLayout': sidebarLayout,
      'projects': projectsWithActivity(s),
      'projectId': s.projectId,
      'chats': s.visibleChats.map(summary).toList(),
      'inbox': s.inbox,
      'inboxUnread': s.inboxUnread,
      'approvalAlerts': s.approvalAlerts,
      'inboxNext': s.inboxNext != null,
      'inboxLoading': s.inboxLoading,
      'inboxError': s.inboxError,
      'recent': s.recentChats.take(10).map(summary).toList(),
      'selected': s.selected == null ? null : summary(s.selected!),
      'next': s.nextPage != null,
      'older': hiddenEntries > 0 || s.timeline.older != null,
      'archived': s.archived,
      'pinnedOnly': s.pinnedOnly,
      'agentOnly': s.agentOnly,
      'listing': s.listing,
      'loadingProjects': s.loadingProjects,
      'catalogueError': s.catalogueError,
      'projectError': s.projectError,
      'reading': s.reading,
      'chatError': s.chatError,
      'sending': s.sending,
      'uploading': s.uploading,
      'active': s.active,
      'stopping': s.stopping,
      'uncertain': s.uncertain,
      'canSend': s.canSend,
      'canQueue': s.canQueue,
      'canSteer': s.canSteer,
      'canStop': s.canStop,
      'desktopDirectFollowups': s.desktopDirectFollowups,
      'canRevertMessage': s.canRevertMessage,
      'desktopApprovalPending': s.desktopApprovalPending,
      'activeTurn': s.timeline.active,
      'canModel': s.canChangeModelOptions,
      'canMode': s.canChangeModeOrAccess,
      'mode': s.mode,
      'access': s.effectiveAccess,
      'accessModes': s.accessModes,
      'chatDefaults': {'model':s.preferredModel, 'effort':s.preferredEffort, 'access':s.preferredAccess},
      'defaultEffortLevels': s.preferredLevels,
      'model': s.desktopDirectFollowups ? s.effectiveModel : s.model,
      'models': s.models,
      'effort': s.desktopDirectFollowups ? s.effectiveEffort : s.effort,
      'efforts': s.efforts,
      'defaultEffort': s.defaultEffort,
      'capabilities': s.capabilities,
      'draft': s.draft,
      'composerVersion': s.composerVersion,
      'composerGeneration': s.composerGeneration,
      'attachments': [
        for (final a in s.attachments)
          {'id': a['id'], 'name': a['name'], 'mime': a['mimeType'], if (a['thumbnail'] != null) 'thumbnail': a['thumbnail']},
      ],
      'entries': [
        for (final e in entries.skip(hiddenEntries))
          {
            'id': e.id,
            'type': e.type,
            'text': e.text,
            'turn': e.turn,
            'streaming':
                e.streaming &&
                s.active &&
                !s.timeline.finished.contains(e.turn) &&
                (s.timeline.active.isEmpty || s.timeline.active == e.turn),
            if (e.summaryDuration != null) 'summaryDurationMs': e.summaryDuration!.inMilliseconds,
            'command': e.raw['command'],
            if (e.type == 'commandExecution') ...{
              'exitCode': e.raw['exitCode'],
              'commandRunning': e.raw['status'] == 'inProgress' &&
                  s.active && !s.timeline.finished.contains(e.turn) &&
                  (s.timeline.active.isEmpty || s.timeline.active == e.turn),
            },
            if (e.type == 'userMessage')
              'editAttachments': [
                for (final (index, part) in rows(e.raw['content']).indexed)
                  if (part['type'] != 'text')
                    {'index': index, 'name': sentInputName(part)},
              ],
            'status': e.raw['deliveryStatus'] ?? e.raw['status'],
            'questions': e.raw['delivery'] == 'async'
                ? e.raw['questions']
                : null,
            'answered': s.hasAnsweredAsyncQuestion(e),
            'files': [
              for (final f in e.files) {'name': f.name, 'filename': f.filename, 'image': f.image,
                if (e.type != 'userMessage' && !f.source.startsWith('data:') && !f.source.startsWith('https:'))
                  'source': f.source},
            ],
          },
      ],
      'pending': s.pending,
      'queue': [
        for (final q in s.queuedMessages)
          {
            'id': q.id,
            'text': q.preview,
            'state': q.state,
            'detail': q.detail,
            'inFlight': q.inFlight,
          },
      ],
      'apkVersion': Bridge.webApkVersion,
    }).toJS,
  );
}

Future<Object?> execute(String operation, Json p) async {
  final s = session;
  if (p.containsKey('_account') &&
      p['_account'] != (s.user?['id'] ?? s.username)) {
    throw StateError('The signed-in account changed.');
  }
  if (p.containsKey('_thread') && p['_thread'] != s.threadId) {
    throw StateError('Select the conversation again.');
  }
  Json chat() => [
    if (s.selected != null) s.selected!,
    ...s.chats,
    ...s.recentChats,
    for (final item in s.inbox) {'id':item['id'], 'name':item['title']},
  ].firstWhere((c) => c['id'] == p['id']);
  Entry entry() =>
      s.timeline.entries[p['item']] ??
      (throw StateError('Open the message again.'));
  Json attachment() => s.attachments[p['index'] as int];
  switch (operation) {
    case 'snapshot':
      emit();
    case 'login':
      await s.signIn(
        s.endpoint,
        p['name'],
        p['password'],
        signup: p['signup'] == true,
      );
    case 'logout':
      await s.signOut();
    case 'password':
      await s.changePassword(p['old'], p['password']);
    case 'reconnect':
      s.reconnect();
    case 'theme':
      theme = p['value'];
      await DeviceStore.put('device', 'appearance', theme);
      emit();
    case 'dictationLanguage':
      final value = p['value'];
      if (!['', 'fa-IR', 'en-US'].contains(value)) throw ArgumentError('Unknown dictation language');
      dictationLanguage = value as String;
      emit();
      await DeviceStore.put('device', 'dictationLanguage', dictationLanguage);
    case 'callVoice':
      final value = p['value'];
      if (value != '' && !liveVoices.contains(value)) throw ArgumentError('Unknown live voice');
      preferredVoice = value as String;
      emit();
      await DeviceStore.put('device', 'callVoice', preferredVoice);
    case 'notificationSound':
      final value = p['value'];
      if (!soundChoices.contains(value)) throw ArgumentError('Unknown notification sound');
      responseSound = value as String;
      emit();
      await DeviceStore.put('device', 'responseSound', responseSound);
    case 'notificationEnabled':
      soundEnabled = p['value'] as bool;
      emit();
      await DeviceStore.put('device', 'soundEnabled', soundEnabled.toString());
    case 'followLive':
      followLive = p['value'] as bool;
      emit();
      await DeviceStore.put('device', 'followLive', followLive.toString());
    case 'previewSound':
      playWorkspaceSound(responseSound.toJS);
    case 'motion':
      setMotion(p['value']);
      await DeviceStore.put('device', 'motion', motion);
      emit();
    case 'sidebarLayout':
      final key = p['key'] as String;
      final value = p['value'];
      if (sidebarOwner.isEmpty || !sidebarSections.contains(key) ||
          value is! List || !value.every((id) => id is String)) {
        throw ArgumentError('Invalid sidebar preference');
      }
      final owner = sidebarOwner;
      sidebarLayout[key] = value;
      emit();
      await DeviceStore.put(owner, 'sidebar:$key', jsonEncode(value));
    case 'toggleSidebarSection':
      final section = p['section'] as String;
      if (!sidebarSections.contains(section))
        throw ArgumentError.value(section);
      final expanded = !(sidebarExpanded[section] ?? true);
      sidebarExpanded[section] = expanded;
      emit();
      await DeviceStore.put('device', 'sidebar:$section', expanded.toString());
    case 'dismiss':
      s.show(null);
    case 'refresh':
      await s.refreshSidebar();
      if (s.archived) await s.loadCatalogue(refreshProjects: false);
    case 'more':
      await s.loadCatalogue(more: true);
    case 'older':
      if (s.reading) return null;
      final thread = s.threadId;
      if (hiddenEntries == 0) await s.olderHistory();
      if (s.threadId != thread) return null;
      final visible = s.timeline.entries.values
          .where((e) => e.visible)
          .toList();
      if (visible.isNotEmpty) {
        hiddenEntries = (hiddenEntries - historyBatch).clamp(
          0,
          visible.length - 1,
        );
        firstDisplayedId = visible[hiddenEntries].id;
      }
      emit();
    case 'filter':
      s.filter(
        p['query'] ?? '',
        p['archived'] == true,
        pinned: p['pinned'] == true,
        agents: p['agents'] == true,
      );
    case 'project':
      s.chooseProject(p['id']);
    case 'projectKey':
      return const Uuid().v4();
    case 'saveProject':
      await s.saveProject(
        p['name'],
        project: p['id'],
        key: p['key'],
        folders: List<String>.from(p['folders']),
      );
    case 'file':
      return await s.bridge.json('POST', '/v1/files', body: object(p['body']));
    case 'new':
      s.newChat();
    case 'inbox':
      await s.loadInbox(more: p['more'] == true);
    case 'open':
      final id = p['id'];
      final serial = p['inboxSerial'] ?? s.inbox.where((row) => row['id'] == id && row['unread'] == 1).firstOrNull?['serial'];
      final api = s.bridge;
      await s.openChat(chat());
      if (serial != null && s.signedIn && identical(s.bridge, api) && s.threadId == id && s.chatError == null && !s.reading) {
        await s.call('bridge/readInbox', {'threadId':id, 'serial':serial});
      }
    case 'openApproval':
      final alert = s.approvalAlerts.where((alert) => alert['key'] == p['key']).firstOrNull;
      if (!s.connected || alert == null) throw StateError('This approval is no longer available.');
      await s.openChat({'id': alert['id'], 'name': alert['title']});
    case 'openNotification':
      final id = str(p['id']);
      if (!s.signedIn || !s.connected || p['origin'] != s.bridge.origin ||
          p['account'] != (s.user?['id'] ?? s.username) ||
          !RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$', caseSensitive: false).hasMatch(id)) {
        throw StateError('Reconnect to the matching account to open this notification.');
      }
      notificationOpenVersion++;
      emit();
      await s.openChat({'id': id});
    case 'pin':
      final c = chat();
      await s.setPinned(c, !s.isPinned(c));
    case 'rename':
      await s.updateChat(chat(), 'thread/name/set', {'name': p['name']});
    case 'move':
      await s.updateChat(chat(), 'thread/metadata/update', {
        'projectId': p['projectId'],
      });
    case 'archive':
      final c = chat();
      await s.updateChat(
        c,
        c['archived'] == true ? 'thread/unarchive' : 'thread/archive',
      );
    case 'delete':
      await s.updateChat(chat(), 'thread/delete');
    case 'draft':
      // The focused React input owns typing. Rebuilding the timeline on each keystroke
      // also sends all its Markdown over the Android message port unnecessarily.
      localDraftEdit = true;
      try {
        s.updateDraft(p['text']);
      } finally {
        localDraftEdit = false;
      }
    case 'appendDictation':
      final text = (p['text'] as String).trim();
      if (text.isEmpty || p['generation'] != s.composerGeneration || s.selected?['archived'] == true || s.sending) return null;
      final separator = s.draft.isEmpty || RegExp(r'\s$').hasMatch(s.draft) ? '' : ' ';
      s.composerVersion++;
      s.updateDraft('${s.draft}$separator$text');
    case 'editMessage':
      await s.editMessage(
        entry(),
        p['text'],
        (p['removed'] as List).cast<int>().toSet(),
      );
    case 'voicePlan':
      if (p['generation'] != s.composerGeneration) throw StateError('The open chat changed.');
      return s.planVoiceChat();
    case 'voicePrepare':
      return await s.prepareVoiceChat(object(p['plan']));
    case 'voiceOffer':
      return await s.call('bridge/voiceStart', {
        'threadId': p['threadId'], 'callId': p['callId'], 'sdp': p['sdp'],
        if (str(p['voice']).isNotEmpty) 'voice': p['voice'],
      });
    case 'voiceHangup':
      return await s.call('bridge/voiceStop', {'callId': p['callId']});
    case 'send':
      s.updateDraft(p['text']);
      if (s.canQueue && p['steer'] != true && (p['queue'] == true || !s.desktopDirectFollowups)) {
        await s.queueDraft();
      } else {
        await s.send(steer: p['steer'] == true);
      }
    case 'steerQueued':
      await s.steerQueuedMessage(p['id'], p['expectedTurn']);
    case 'queue':
      await s.updateQueuedMessage(p['id'], retry: p['retry'] == true);
    case 'stop':
      await s.stop();
    case 'ack':
      s.acknowledgeHistory();
    case 'mode':
      s.chooseMode(p['value']);
    case 'chatDefault':
      await s.setChatDefault(p['field'], p['value']);
    case 'refreshModels':
      await s.refreshModels();
    case 'model':
      s.chooseModel(p['value']);
    case 'effort':
      s.chooseEffort(p['value']);
    case 'access':
      s.chooseAccess(p['value']);
    case 'respond':
      final req = s.pending.firstWhere((r) => r['requestId'] == p['id']);
      if (!await s.respond(req, object(p['result'])))
        throw StateError('Response was not accepted.');
    case 'asyncAnswer':
      await s.answerAsyncQuestion(entry(), p['text']);
    case 'removeAttachment':
      s.removeAttachment(attachment());
    case 'preview':
    case 'download':
    case 'external':
      late String name;
      late Uint8List bytes;
      String? mime;
      if (p.containsKey('item')) {
        final e = entry();
        final Artifact file;
        if (p.containsKey('outputPath')) {
          final path = p['outputPath'] as String;
          if (e.type != 'agentMessage' || operation != 'download' ||
              path.isEmpty || path.length > 4096 ||
              RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*:').hasMatch(path)) {
            throw StateError('Invalid output file.');
          }
          file = Artifact(path.split('/').last, path, false);
        } else {
          file = e.files[p['index'] as int];
        }
        name = p.containsKey('outputPath') ? file.name : file.filename;
        if (e.type != 'userMessage' && !file.source.startsWith('data:') && !file.source.startsWith('https://')) {
          final info = await s.artifactDownload(e, file);
          if (info != null) {
            final size = info['size'] as int;
            final type = lookupMimeType(name) ?? 'application/octet-stream';
            if (operation == 'download' && supportsCodexDownload.toDart) {
              await downloadChatFile(name.toJS, type.toJS, (info['url'] as String).toJS, size.toJS).toDart;
              return null;
            }
            if (size > 100 * 1024 * 1024) {
              if (operation == 'download') throw StateError('Update the Android app to download files over 100 MB.');
              if (operation == 'external') throw StateError('Save this file to open it on your device.');
              return {'mime': type, 'downloadOnly': true};
            }
          }
        }
        bytes = await s.artifact(e, file);
      } else {
        final a = attachment();
        name = a['name'];
        mime = a['mimeType'];
        if (a['previewBytes'] != null) {
          bytes = a['previewBytes'];
        } else {
          final input = object(a['input']);
          final part = Entry({
            'type': 'userMessage',
            'content': [input],
          }, '');
          if (part.files.isNotEmpty) {
            bytes = await s.artifact(part, part.files.first);
          } else {
            bytes = Uint8List.fromList(utf8.encode(readable(input)));
            mime = 'text/plain';
          }
        }
      }
      mime ??=
          lookupMimeType(name, headerBytes: bytes) ??
          'application/octet-stream';
      if (operation == 'preview') {
        if (mime.startsWith('image/'))
          return {'image': 'data:$mime;base64,${base64Encode(bytes)}'};
        final sample = bytes.take(32768).toList();
        if (mime.startsWith('text/') ||
            (!sample.contains(0) &&
                utf8
                        .decode(sample, allowMalformed: true)
                        .split('\uFFFD')
                        .length <
                    4)) {
          return {
            'text': utf8.decode(sample, allowMalformed: true),
            'truncated': sample.length < bytes.length,
          };
        }
        return {'mime': mime};
      }
      await handleFile(name, mime, bytes, preview: operation == 'external');
    case 'updateInfo':
      return await s.bridge.json('GET', '/downloads/web.json');
    default:
      throw UnsupportedError(operation);
  }
  return null;
}

void main() {
  command = ((JSString op, JSString args) => (() async {
    try {
      return jsonEncode({
        'value': await execute(op.toDart, jsonDecode(args.toDart)),
      }).toJS;
    } catch (e) {
      return jsonEncode({'error': e.toString()}).toJS;
    }
  })().toJS).toJS;
  uploadStream = ((JSFunction transfer, JSString name, JSString mime, JSUint8Array? preview, JSString? thumbnail) => (() async {
    try {
      final bytes = preview?.toDart;
      final contentType = bytes == null
          ? mime.toDart
          : lookupMimeType(name.toDart, headerBytes: bytes) ?? mime.toDart;
      await session.attachUpload(() async {
        final raw = await (transfer.callAsFunction(null, contentType.toJS) as JSPromise<JSString>).toDart;
        final reply = object(jsonDecode(raw.toDart));
        final status = reply['status'] as int?;
        if (status == 401) throw const SessionExpired();
        Json body = {};
        try { body = object(jsonDecode(str(reply['body']))); } on FormatException { /* Proxy error page. */ }
        if (status != 201) {
          throw BridgeException(
            status == 413 ? 'The file exceeds the upload limit.' :
            str(body['error']).isNotEmpty ? str(body['error']) : 'Attachment upload failed.',
          );
        }
        if (str(body['id']).isEmpty || object(body['input']).isEmpty)
          throw const BridgeException('Unexpected attachment response.');
        return body;
      }, previewBytes: bytes, thumbnail: thumbnail?.toDart);
      return null;
    } catch (error) {
      return error.toString().toJS;
    }
  })().toJS).toJS;
  session.onVoiceClosed = (frame) => voiceClosed(jsonEncode(frame).toJS);
  session.addListener(emit);
  setMotion('fast');
  for (final section in sidebarSections) {
    DeviceStore.value('device', 'sidebar:$section')
        .then((stored) {
          if (!sidebarExpanded.containsKey(section) && stored == 'false') {
            sidebarExpanded[section] = false;
            emit();
          }
        })
        .catchError((Object _) {});
  }
  DeviceStore.value('device', 'motion')
      .then((v) {
        setMotion(v ?? 'fast');
        emit();
      })
      .catchError((Object _) {});
  DeviceStore.value('device', 'appearance')
      .then((v) {
        theme = v ?? 'binance';
        emit();
      })
      .catchError((Object _) {});
  emit();
  unawaited(startSession());
}

Future<void> startSession() async {
  try {
    final stored = await Future.wait([
      DeviceStore.value('device', 'responseSound'),
      DeviceStore.value('device', 'soundEnabled'),
      DeviceStore.value('device', 'followLive'),
      DeviceStore.value('device', 'callVoice'),
      DeviceStore.value('device', 'dictationLanguage'),
    ]);
    if (soundChoices.contains(stored.first)) responseSound = stored.first!;
    soundEnabled = stored[1] != 'false';
    followLive = stored[2] != 'false';
    preferredVoice = stored[3] ?? '';
    dictationLanguage = stored[4] ?? '';
  } catch (_) {
    // Use the defaults when device storage is unavailable.
  }

  session.onResponseReady = (completion) {
    notifyWorkspaceCompletion(jsonEncode({
      ...completion,
      'origin': session.bridge.origin,
      'account': session.user?['id'] ?? session.username,
      'sound': responseSound,
      'soundEnabled': soundEnabled,
      'nativeAndroid': Bridge.androidWebView,
    }).toJS);
  };
  await session.start();
}
