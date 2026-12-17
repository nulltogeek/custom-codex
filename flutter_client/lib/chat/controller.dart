import 'dart:async';
import 'dart:convert';

import 'dart:typed_data';

import 'controller_listeners.dart'
    if (dart.library.ui) 'package:flutter/foundation.dart'
    show ChangeNotifier;
import 'package:uuid/uuid.dart';

import '../device_store.dart';
import '../transport.dart';
import 'models.dart';
import 'outbox.dart';

class ChatController extends ChangeNotifier {
  Bridge? _bridge;
  RpcConnection? _rpc;
  int _session = 0, _connection = 0, _selection = 0, _catalogue = 0;
  // History can reload on reconnect while the same composer still owns an HTTP upload.
  int _composerGeneration = 0;
  int _retry = 0, _sequence = 0, _inventory = 0;
  int _replayThrough = 0;
  final _notifiedTurns = <(String, String)>{};
  void Function()? onResponseCompleted;
  void Function(Json completion)? onResponseReady;
  List<Json> inbox = [];
  int inboxUnread = 0;
  int? inboxNext;
  String? inboxError;
  bool inboxLoading = false;
  int _inboxRequest = 0;
  String _epoch = '';
  String _scope = '';
  Json? _restoreThread;
  Json _pinOverrides = {};
  int? _restoreSelection;
  bool _connecting = false, _signingOut = false, _catalogueReady = false;
  Timer? _retryTimer, _streamUpdate;
  Duration streamInterval = const Duration(milliseconds: 32);
  static const _streamDeltas = {
    'item/agentMessage/delta',
    'item/reasoning/summaryTextDelta',
    'item/commandExecution/outputDelta',
  };
  static const _historyUpdates = {
    'thread/closed',
    ..._streamDeltas,
    'thread/status/changed',
    'turn/started',
    'turn/completed',
    'turn/diff/updated',
    'item/started',
    'item/completed',
  };
  final _pending = <String, Json>{};
  final _answeredQuestions = <String>{};
  final _unconfirmedThreads = <String>{};
  List<QueuedMessage> _queue = [];
  bool _drainingQueue = false, _queueRequested = false;
  final _pausedQueueThreads = <String>{};
  List<Json>? _historyEvents;
  bool _disposed = false;
  bool _loadingOptions = false;

  bool starting = true, signingIn = false, connected = false;
  bool reading = false, listing = false, sending = false, stopping = false;
  bool uploading = false, archived = false, uncertain = false;
  String? notice, signInError, chatError, catalogueError, projectError;
  bool loadingProjects = false, pinnedOnly = false, agentOnly = false;
  Json? user, selected;
  Json capabilities = {}, assignments = {};
  List<Json> projects = [], chats = [], models = [], attachments = [];
  List<String> get accessModes =>
      (capabilities['accessModes'] as List?)
          ?.whereType<String>()
          .where(
            (mode) => const ['host', 'ask', 'auto-review', 'read-only', 'full'].contains(mode),
          )
          .toList() ??
      ['host'];
  String get effectiveAccess => mode == 'chat'
      ? 'read-only'
      : accessModes.contains(access)
      ? access
      : 'host';
  Timeline timeline = Timeline();
  String mode = 'codex';
  Json _chatDefaults = {}, _draftOverrides = {};
  String search = '', model = '', effort = '', access = 'host';
  String? projectId, nextPage;
  String draft = '';
  int composerVersion = 0;
  int sendVersion = 0;
  String endpoint = 'https://codex.geeksun.ir';

  int get composerGeneration => _composerGeneration;
  void Function(Json frame)? onVoiceClosed;
  String get threadId => str(selected?['id']);
  String get title => selected == null ? 'New chat' : threadTitle(selected!);
  String get username => str(user?['username']);
  bool get signedIn => user != null;
  bool get active =>
      timeline.active.isNotEmpty ||
      object(selected?['status'])['type'] == 'active';
  bool get _canSubmit =>
      connected &&
      !sending &&
      !_loadingOptions &&
      !reading &&
      !stopping &&
      !uploading &&
      selected?['archived'] != true &&
      !uncertain;
  // An empty turn ID means metadata confirmed activity before we saw a start.
  final _runningTurns = <String, String>{};
  final _desktopApprovals = <String, Json>{};
  int _desktopApprovalVersion = 0;
  Set<String>? _activityEventsDuringSync;

  Iterable<String> get runningChatIds sync* {
    if (!connected) return;
    yield* _runningTurns.keys;
    if (threadId.isNotEmpty && active && !_runningTurns.containsKey(threadId)) {
      yield threadId;
    }
  }

  bool isChatRunning(Json chat) {
    final id = str(chat['id']);
    return connected &&
        id.isNotEmpty &&
        (_runningTurns.containsKey(id) || (id == threadId && active));
  }

  bool get desktopDirectFollowups => capabilities['desktopDirectFollowups'] == true;
  static bool _waitingOnApproval(Json status) {
    final flags = status['activeFlags'];
    return status['type'] == 'active' &&
        flags is List &&
        flags.contains('waitingOnApproval');
  }

  bool get desktopApprovalPending {
    return desktopDirectFollowups && _waitingOnApproval(object(selected?['status']));
  }

  List<Json> get approvalAlerts => [
    ..._desktopApprovals.values,
    for (final request in _pending.values)
      if (const {
        'item/commandExecution/requestApproval',
        'item/fileChange/requestApproval',
        'item/permissions/requestApproval',
        'applyPatchApproval',
        'execCommandApproval',
      }.contains(request['method']) && str(object(request['params'])['threadId']).isNotEmpty)
        {
          'key': 'request:${request['requestId']}',
          'id': object(request['params'])['threadId'],
        },
  ];

  bool _trackDesktopApproval(String id, Json status, String title) {
    if (!desktopDirectFollowups || id.isEmpty) return false;
    final previous = _desktopApprovals[id];
    if (_waitingOnApproval(status)) {
      if (previous != null && (title.isEmpty || previous['title'] == title)) return false;
      _desktopApprovals[id] = {
        'key': previous?['key'] ?? 'desktop:${++_desktopApprovalVersion}',
        'id': id,
        'title': title,
        'desktop': true,
      };
      return true;
    }
    // Older catalogue entries report "active" without any approval flags.
    if (status['type'] == 'active' && status['activeFlags'] is! List) return false;
    return _desktopApprovals.remove(id) != null;
  }
  bool get canSend => _canSubmit && (!active || desktopDirectFollowups) && pending.isEmpty;
  bool get canStop => !desktopDirectFollowups;
  bool get canRevertMessage =>
      capabilities['inPlaceMessageEdits'] == true &&
      selected?['historyMode'] == 'paginated';
  String get effectiveModel => model.isNotEmpty
      ? model
      : str(selected?['model'] ?? capabilities['desktopDefaultModel']);
  String get effectiveEffort {
    if (effort.isNotEmpty) return effort;
    if (model.isNotEmpty && model != selected?['model']) return defaultEffort;
    final inherited = str(selected?['reasoningEffort']);
    if (inherited.isNotEmpty) return inherited;
    if (effectiveModel == capabilities['desktopDefaultModel'] &&
        str(selected?['model']).isEmpty) {
      final fallback = str(capabilities['desktopDefaultEffort']);
      if (fallback.isNotEmpty) return fallback;
    }
    return defaultEffort;
  }
  bool get canQueue => _canSubmit && active && threadId.isNotEmpty;
  bool get canSteer =>
      !desktopDirectFollowups && canQueue && timeline.active.isNotEmpty && pending.isEmpty;
  List<QueuedMessage> get queuedMessages =>
      _queue.where((message) => message.thread == threadId).toList();
  bool hasAnsweredAsyncQuestion(Entry item) =>
      _answeredQuestions.contains('$threadId:${item.id}');
  bool get canChangeModelOptions => !sending && !_loadingOptions;
  bool get canChangeModeOrAccess => !active && canChangeModelOptions;
  List<Json> get pending => _pending.values.where((request) {
    final owner = str(object(request['params'])['threadId']);
    return owner.isEmpty || owner == threadId;
  }).toList();
  bool hasPending(String id) => _pending.values.any(
    (request) => object(request['params'])['threadId'] == id,
  );
  bool isPinned(Json chat) =>
      (_pinOverrides[chat['id']] ?? chat['isPinned']) == true;

  Future<void> setPinned(Json chat, bool pinned) async {
    final scope = _scope, session = _session;
    try {
      while (_session == session) {
        final previous = await DeviceStore.value(scope, 'pins');
        final updated = {
          ...object(previous == null ? null : jsonDecode(previous)),
          str(chat['id']): pinned,
        };
        if (await DeviceStore.compare(
          scope,
          'pins',
          previous,
          jsonEncode(updated),
        )) {
          if (_session == session) {
            _pinOverrides = updated;
            _change();
          }
          break;
        }
      }
    } catch (_) {
      if (_session == session) show('Could not save this pin on this device.');
    }
  }

  void _rememberChat(Json chat) {
    final selection = {
      'id': chat['id'],
      'archived': chat['archived'] == true,
      'isPinned': chat['isPinned'] == true,
      if (chat['ephemeral'] == true) 'ephemeral': true,
    };
    unawaited(
      DeviceStore.put(
        _scope,
        'selected',
        jsonEncode(selection),
      ).catchError((Object _) {}),
    );
  }

  List<Json> recentChats = [];
  String? recentChatsError;
  int _recentRequest = 0;
  List<Json> get visibleChats => chats.where((chat) {
    if (pinnedOnly && !isPinned(chat)) return false;
    if (!archived && !pinnedOnly && isAgentChat(chat) != agentOnly)
      return false;
    if (projectId == null) return true;
    return (projectFor(chat, projects, assignments) ?? '') == projectId;
  }).toList();
  Json? _findModel(String id) => models.where((entry) => id.isEmpty
      ? entry['isDefault'] == true
      : entry['id'] == id || entry['model'] == id).firstOrNull;

  Json? get _effortModel {
    final id = effectiveModel;
    return selected != null && id.isEmpty ? null : _findModel(id);
  }

  List<String> _levels(Json? entry) => [
    for (final item in rows(entry?['supportedReasoningEfforts']))
      if (str(item['reasoningEffort'] ?? item['effort']).isNotEmpty)
        str(item['reasoningEffort'] ?? item['effort']),
  ];
  String get defaultEffort => str(_effortModel?['defaultReasoningEffort']);
  List<String> get efforts => _levels(_effortModel);
  String get preferredModel {
    final id = str(_chatDefaults['model']);
    return _findModel(id) == null ? '' : id;
  }
  List<String> get preferredLevels => _levels(_findModel(preferredModel));
  String get preferredEffort => preferredModel == str(_chatDefaults['model']) &&
      preferredLevels.contains(_chatDefaults['effort']) ? str(_chatDefaults['effort']) : '';
  String get preferredAccess => accessModes.contains(_chatDefaults['access'])
      ? str(_chatDefaults['access']) : 'host';

  static Json _decodeOptions(String? raw) {
    try {
      return raw == null ? {} : object(jsonDecode(raw));
    } on FormatException {
      return {};
    }
  }

  Future<void> setChatDefault(String field, String value) async {
    final scope = _scope, session = _session;
    if (scope.isEmpty || !signedIn) throw const SessionExpired();
    while (true) {
      final raw = await DeviceStore.value(scope, 'chatDefaults');
      if (_session != session) throw const SessionExpired();
      final options = _decodeOptions(raw);
      switch (field) {
        case 'model':
          if (value.isNotEmpty && _findModel(value) == null) throw const BridgeException('Choose an available model.');
          if (!_levels(_findModel(value)).contains(options['effort'])) options.remove('effort');
        case 'effort':
          if (value.isNotEmpty && !_levels(_findModel(str(options['model']))).contains(value)) {
            throw const BridgeException('Choose a reasoning level supported by the default model.');
          }
        case 'access':
          if (!accessModes.contains(value)) throw const BridgeException('Choose an available access policy.');
        default:
          throw const BridgeException('Unknown chat default.');
      }
      options[field] = value;
      if (!await DeviceStore.compare(scope, 'chatDefaults', raw, jsonEncode(options))) continue;
      if (_session == session) {
        _chatDefaults = options;
        if (selected == null) _applyDraftOptions();
        _change();
      }
      return;
    }
  }

  String get _draftId =>
      threadId.isNotEmpty ? threadId : 'new:${projectId ?? ''}';
  Bridge get bridge => _bridge!;

  Future<void> start() async {
    try {
      final stored = Bridge.browser
          ? null
          : await DeviceStore.session().catchError((Object _) => null);
      if (_disposed) return;
      if (!Bridge.browser && stored == null) return;
      endpoint = str(stored?['endpoint']).isEmpty
          ? endpoint
          : str(stored?['endpoint']);
      final api = Bridge(endpoint)..token = stored?['token'] as String?;
      _bridge = api;
      await _establish(api);
    } on SessionExpired {
      // Opening the login screen is the normal anonymous browser experience.
    } catch (error) {
      signInError = _describe(error);
    } finally {
      starting = false;
      _change();
    }
  }

  Future<void> signIn(
    String host,
    String name,
    String password, {
    bool signup = false,
  }) async {
    if (signingIn) return;
    signingIn = true;
    signInError = null;
    _change();
    try {
      final api = Bridge(host);
      _bridge?.close();
      _bridge = api;
      endpoint = api.origin;
      final login = await api.login(name.trim(), password, signup: signup);
      await _establish(api, expiry: login['expiresAt'] as int?);
    } catch (error) {
      signInError = _describe(error);
    } finally {
      signingIn = false;
      _change();
    }
  }

  Future<void> _establish(Bridge api, {int? expiry}) async {
    final host = await api.json('GET', '/v1/host');
    if (_disposed || _bridge != api) return;
    final identity = object(host['user']);
    if (str(identity['id']).isEmpty)
      throw const BridgeException('The server did not return an account.');
    final scope = '${api.origin}:${identity['id']}';
    final defaults = await DeviceStore.value(scope, 'chatDefaults').catchError((Object _) => null);
    if (_disposed || _bridge != api) return;
    _chatDefaults = _decodeOptions(defaults);
    _scope = scope;
    user = identity;
    capabilities = object(host['capabilities']);
    final session = ++_session, selection = _selection;
    final saveSession = DeviceStore.saveSession(
      api.origin,
      str(identity['username']),
      api.token,
      expiry,
      str(identity['id']),
    ).catchError((Object _) {});
    final profile = Future.wait([
      DeviceStore.value(scope, 'selected').catchError((Object _) => null),
      DeviceStore.value(scope, 'pins').catchError((Object _) => null),
    ]);
    starting = false;
    unawaited(_restoreQueue(scope));
    unawaited(_loadDraft(selection));
    unawaited(_connect());
    unawaited(loadCatalogue());
    final [stored, pins] = await profile;
    if (_session != session || _disposed) return;
    try {
      _pinOverrides = pins == null ? {} : object(jsonDecode(pins));
      if (_selection == selection && stored != null && stored.isNotEmpty) {
        final chat = stored.startsWith('{')
            ? object(jsonDecode(stored))
            : {'id': stored};
        if (str(chat['id']).isNotEmpty) {
          if (connected) {
            unawaited(openChat(chat));
          } else {
            _restoreThread = chat;
            _restoreSelection = selection;
          }
        }
      }
    } on FormatException {
      // Keep the live connection if a local preference cannot be decoded.
    }
    _change();
    await saveSession;
  }

  Future<void> signOut([String? signedOutMessage]) async {
    final api = _bridge;
    if (api == null || _signingOut) return;
    _signingOut = true;
    try {
      await api.logout();
      if (_bridge == api) await _clear(signedOutMessage);
    } on SessionExpired {
      if (_bridge == api) await _clear(signedOutMessage);
    } catch (error) {
      if (_bridge == api) {
        show(
          signedOutMessage == null
              ? _describe(error)
              : 'Password updated. Sign out again to end this browser session.',
        );
        if (!connected) unawaited(_connect());
      }
    } finally {
      _signingOut = false;
    }
  }

  Future<void> _clear([String? reason]) async {
    _session++;
    _connection++;
    _selection++;
    _catalogue++;
    _retryTimer?.cancel();
    _rpc?.close();
    _rpc = null;
    _bridge?.close();
    _bridge = null;
    user = selected = null;
    connected = reading = listing = sending = stopping = uploading = archived =
        uncertain = false;
    projects = chats = models = attachments = recentChats = [];
    assignments = capabilities = {};
    _pinOverrides = {};
    _chatDefaults = {};
    _runningTurns.clear();
    _desktopApprovals.clear();
    _activityEventsDuringSync = null;
    _resetChatOptions();
    _pending.clear();
    _queue = [];
    _pausedQueueThreads.clear();
    _answeredQuestions.clear();
    _unconfirmedThreads.clear();
    _historyEvents = null;
    timeline = Timeline();
    _notifiedTurns.clear();
    _setInbox({});
    _scope = _epoch = search = draft = '';
    _restoreThread = null;
    _restoreSelection = null;
    _connecting = false;
    _catalogueReady = false;
    _retry = _sequence = 0;
    _loadingOptions = false;
    projectId = nextPage = null;
    notice = chatError = catalogueError = projectError = recentChatsError =
        null;
    loadingProjects = pinnedOnly = agentOnly = false;
    signInError = reason;
    composerVersion++;
    _change();
    await DeviceStore.clearSession().catchError((Object _) {});
  }

  Future<void> _connect() async {
    if (_disposed || !signedIn || connected || _connecting) return;
    _connecting = true;
    final api = bridge, connection = ++_connection;
    _retryTimer?.cancel();
    try {
      final rpc = await api.connect(
        (frame) {
          if (_connection != connection) return;
          if (frame['type'] == 'voiceClosed') {
            onVoiceClosed?.call(frame);
          } else {
            _event(frame);
          }
        },
        (code) {
          if (_connection == connection) _disconnected(code);
        },
      );
      if (_connection != connection || _disposed) {
        rpc.close();
        return;
      }
      _rpc = rpc;
      await rpc.call('initialize');
      rpc.notify('initialized');
      final subscribed = await rpc.call('bridge/subscribe', {
        'epoch': _epoch,
        'sequence': _sequence,
        'loadCommandOutput': true,
      });
      if (_connection != connection || _disposed) return;
      _setInbox(object(subscribed['inbox']));
      _replayThrough = (subscribed['sequence'] as int?) ?? 0;
      if (subscribed['replayGap'] == true) {
        _epoch = str(subscribed['epoch']);
        _sequence = (subscribed['sequence'] as int?) ?? 0;
      }
      _replacePending(rows(subscribed['pendingRequests']));
      final needsDefaults = str(_chatDefaults['model']).isNotEmpty || str(_chatDefaults['effort']).isNotEmpty;
      if (needsDefaults) {
        await _loadModels(rpc, connection);
        if (_connection != connection || _disposed) return;
      }
      connected = true;
      _connecting = false;
      _retry = 0;
      _change();
      unawaited(_syncRunningChats(rpc, connection));
      if (!needsDefaults) unawaited(_loadModels(rpc, connection));
      if (threadId.isNotEmpty) {
        unawaited(openChat(selected!, preserveComposer: true));
      } else if (_restoreSelection == _selection && _restoreThread != null) {
        unawaited(openChat(_restoreThread!));
      }
      _restoreThread = null;
      _restoreSelection = null;
      unawaited(_restoreQueue(_scope));
    } catch (error) {
      if (_connection != connection || _disposed) return;
      if (error is SessionExpired) {
        await _clear(error.message);
      } else {
        _disconnected(null);
      }
    }
  }

  void _disconnected(int? code) {
    _connection++;
    _connecting = false;
    connected = false;
    final rpc = _rpc;
    _rpc = null;
    rpc?.close();
    if (_disposed || !signedIn) return;
    if (code == 1008) {
      if (!_signingOut) unawaited(_clear(const SessionExpired().message));
      return;
    }
    _retryTimer?.cancel();
    const delays = [1, 2, 4, 8, 16, 30];
    final wait = delays[_retry < delays.length ? _retry++ : delays.length - 1];
    final session = _session;
    _retryTimer = Timer(Duration(seconds: wait), () async {
      if (_session != session || _disposed) return;
      try {
        await bridge.json('GET', '/v1/host');
      } on SessionExpired catch (error) {
        if (_session == session) await _clear(error.message);
        return;
      } catch (_) {
        /* Retry the socket after a transient network failure. */
      }
      if (_session == session) await _connect();
    });
    _change();
  }

  void reconnect() => unawaited(_connect());

  Future<void>? _modelRequest;
  int _modelConnection = -1;

  Future<void> refreshModels() async {
    final rpc = _rpc;
    if (rpc != null && connected) await _loadModels(rpc, _connection);
  }

  Future<void> _loadModels(RpcConnection rpc, int connection) {
    if (_modelConnection == connection && _modelRequest != null) return _modelRequest!;
    _modelConnection = connection;
    return _modelRequest = _readModels(rpc, connection).whenComplete(() {
      if (_modelConnection == connection) _modelRequest = null;
    });
  }

  Future<void> _readModels(RpcConnection rpc, int connection) async {
    try {
      var found = <String, Json>{};
      final seen = <String>{};
      String cursor = '';
      do {
        final response = await rpc.call('model/list', {'limit': 100, if (cursor.isNotEmpty) 'cursor': cursor});
        if (_connection != connection) return;
        for (final model in rows(response['data'])) {
          final id = str(model['id'] ?? model['model']);
          if (id.isNotEmpty && model['hidden'] != true) found[id] = model;
        }
        cursor = str(response['nextCursor']);
      } while (cursor.isNotEmpty && seen.add(cursor));
      if (capabilities['providerModels'] == true) {
        try {
          final response = await bridge.json('GET', '/v1/provider-models');
          final advertised = <String, Json>{};
          for (final model in rows(response['data'])) {
            final id = str(model['id']);
            if (id.isNotEmpty) advertised[id] = {...?found.remove(id), ...model};
          }
          found = {...advertised, ...found};
        } catch (_) {
          if (models.isNotEmpty) return; // Keep the last complete catalogue.
        }
        if (_connection != connection) return;
      }
      models = found.values.toList();
      if (selected == null) _applyDraftOptions();
      _change();
    } catch (_) {
      /* The host default remains available. */
    }
  }

  Future<void> _syncRunningChats(RpcConnection rpc, int connection) async {
    // Saved history marks even running chats as notLoaded. Read only the
    // metadata of threads already loaded in this account's runtime.
    final touched = _activityEventsDuringSync = <String>{};
    _runningTurns.clear();
    try {
      final result = await rpc.call('thread/loaded/list');
      if (_connection != connection) return;
      final loaded = result['data'];
      if (loaded is! List) return;
      final ids = loaded.whereType<String>().toSet();
      final approvalCount = _desktopApprovals.length;
      _desktopApprovals.removeWhere((id, _) => !ids.contains(id) && !touched.contains(id));
      if (_desktopApprovals.length != approvalCount) _change();
      for (final id in ids) {
        if (_connection != connection) return;
        if (touched.contains(id)) continue;
        try {
          final result = await rpc.call('thread/read', {
            'threadId': id,
            'includeTurns': false,
          });
          if (_connection != connection) return;
          if (touched.contains(id)) continue;
          final chat = object(result['thread']);
          final status = object(chat['status']);
          final approvalChanged = _trackDesktopApproval(id, status, str(chat['name']));
          if (status['type'] == 'active') _runningTurns[id] = '';
          if (status['type'] == 'active' || approvalChanged) _change();
        } on BridgeRpcException {
          // A loaded chat can close before its metadata is read.
        }
      }
    } catch (_) {
      // Live turn notifications continue to update the indicator.
    } finally {
      if (identical(_activityEventsDuringSync, touched))
        _activityEventsDuringSync = null;
    }
  }

  bool _updateRunningChat(String id, String method, Json params) {
    final wasRunning = _runningTurns.containsKey(id);
    switch (method) {
      case 'turn/started':
        _runningTurns[id] = str(object(params['turn'])['id']);
      case 'turn/completed':
        final current = _runningTurns[id] ?? '';
        if (current.isNotEmpty && current != str(object(params['turn'])['id']))
          return false;
        _runningTurns.remove(id);
      case 'thread/status/changed':
        if (object(params['status'])['type'] == 'active') {
          _runningTurns.putIfAbsent(id, () => '');
        } else {
          _runningTurns.remove(id);
        }
      case 'thread/closed':
        _runningTurns.remove(id);
      default:
        return false;
    }
    _activityEventsDuringSync?.add(id);
    return wasRunning != _runningTurns.containsKey(id);
  }

  void _setInbox(Json page) {
    _inboxRequest++;
    inbox = rows(page['items']);
    inboxNext = page['next'] as int?;
    inboxUnread = page['unread'] as int? ?? 0;
    inboxError = page['error'] as String?;
    inboxLoading = false;
  }

  Future<void> loadInbox({bool more = false}) async {
    if (!connected || inboxLoading || (more && inboxNext == null)) return;
    final request = ++_inboxRequest, connection = _connection;
    inboxLoading = true;
    inboxError = null;
    _change();
    try {
      final page = await call('bridge/inbox', {if (more) 'before': inboxNext});
      if (request != _inboxRequest || connection != _connection) return;
      if (more) {
        final known = inbox.map((row) => row['id']).toSet();
        inbox = [...inbox, ...rows(page['items']).where((row) => known.add(row['id']))];
        inboxNext = page['next'] as int?;
      } else {
        _setInbox(page);
      }
    } catch (error) {
      if (request == _inboxRequest) inboxError = _describe(error);
    } finally {
      if (request == _inboxRequest) inboxLoading = false;
      _change();
    }
  }

  void _replacePending(List<Json> requests) {
    _pending.clear();
    for (final request in requests) {
      final id = str(request['requestId']);
      if (id.isNotEmpty) _pending[id] = request;
    }
  }

  void _event(Json frame) {
    final epoch = str(frame['epoch']);
    final sequence = (frame['sequence'] as int?) ?? 0;
    if (epoch != _epoch || sequence <= _sequence) return;
    _sequence = sequence;
    final message = object(frame['message']);
    final method = str(message['method']), params = object(message['params']);
    if (method == 'bridge/inboxChanged') {
      // The subscription page already includes mutations replayed after reconnecting.
      if (connected && sequence > _replayThrough) {
        final item = object(params['item']);
        final id = params['removed'] ?? item['id'];
        inbox = [if (item.isNotEmpty) item, ...inbox.where((row) => row['id'] != id)]
          ..sort((a,b) => (b['serial'] as int).compareTo(a['serial'] as int));
        inboxUnread = params['unread'] as int;
        _change();
      }
      return;
    }
    if (method == 'bridge/desktopReadState') {
      final id = str(params['threadId']), unread = params['isUnread'];
      if (id.isEmpty || unread is! bool) return;
      Json update(Json row) => row['id'] == id ? {...row, 'isUnread': unread} : row;
      chats = chats.map(update).toList();
      recentChats = recentChats.map(update).toList();
      final current = selected;
      if (current != null) selected = update(current);
      _change();
      return;
    }
    if (method == 'thread/reverted') {
      if (str(params['threadId']) == threadId && selected != null && !sending) {
        unawaited(openChat(selected!, preserveComposer: true));
      }
      return;
    }
    if (method == 'bridge/requestPending') {
      final requestId = str(params['requestId']);
      if (requestId.isNotEmpty) {
        _pending[requestId] = params;
        _change();
      }
      return;
    }
    if (method == 'bridge/requestResolved') {
      if (_pending.remove(str(params['requestId'])) != null) _change();
      _scheduleQueue();
      return;
    }
    final id = str(params['threadId']);
    if (method == 'turn/completed' && connected && sequence > _replayThrough &&
        id.isNotEmpty && (onResponseCompleted != null || onResponseReady != null)) {
      final turn = object(params['turn']);
      final turnId = str(turn['id']);
      if (turn['status'] == 'completed' && turnId.isNotEmpty && _notifiedTurns.add((id, turnId))) {
        if (_notifiedTurns.length > 256) _notifiedTurns.remove(_notifiedTurns.first);
        final chat = [if (selected != null) selected!, ...chats, ...recentChats]
            .where((row) => row['id'] == id).firstOrNull;
        // A notification surface must never prevent history/queue updates.
        try { onResponseReady?.call({
          'threadId': id, 'turnId': turnId,
          'title': chat == null ? 'Codex response' : threadTitle(chat),
        }); } catch (_) {}
        try { onResponseCompleted?.call(); } catch (_) {}
      }
    }
    final activityChanged =
        id.isNotEmpty && _updateRunningChat(id, method, params);
    final approvalChanged = switch (method) {
      'thread/status/changed' => _trackDesktopApproval(id, object(params['status']), str(params['title'])),
      'thread/closed' => _desktopApprovals.remove(id) != null,
      _ => false,
    };
    if (method == 'turn/completed' && _queue.any((m) => m.thread == id)) {
      final status = object(params['turn'])['status'];
      if (status == 'failed' || status == 'interrupted') {
        unawaited(_pauseQueueAfterTurn(id));
      }
    }
    if (id.isNotEmpty &&
        id != threadId &&
        (method == 'turn/completed' || method == 'thread/status/changed')) {
      _scheduleQueue();
    }
    if (id.isEmpty || id != threadId || !_historyUpdates.contains(method)) {
      if (activityChanged || approvalChanged) _change();
      return;
    }
    _historyEvents?.add(frame);
    _applyThreadStatus(method, params);
    final firstReplyDelta =
        method == 'item/agentMessage/delta' &&
        timeline.entries[str(params['itemId'])]?.streaming != true;
    timeline.apply(method, params, live: connected && sequence > _replayThrough && !reading);
    if (_streamDeltas.contains(method) && !firstReplyDelta) {
      _streamUpdate ??= Timer(streamInterval, _change);
    } else {
      _change();
    }
    if (method == 'turn/completed' || method == 'thread/status/changed')
      _scheduleQueue();
  }

  void _applyThreadStatus(String method, Json params) {
    if (method == 'thread/closed') {
      timeline.active = '';
      selected = {
        ...?selected,
        'status': {'type': 'notLoaded'},
      };
    }
    if (method == 'thread/status/changed')
      selected = {...?selected, 'status': params['status']};
    if (method == 'turn/started' || method == 'turn/completed') {
      if (method == 'turn/completed' &&
          timeline.active.isNotEmpty &&
          timeline.active != object(params['turn'])['id'])
        return;
      selected = {
        ...?selected,
        'status': {'type': method == 'turn/started' ? 'active' : 'idle'},
      };
    }
  }

  Future<void> loadProjects() async {
    if (!signedIn) return;
    final load = ++_inventory, session = _session;
    loadingProjects = true;
    projectError = null;
    _change();
    try {
      final inventory = await bridge.json('GET', '/v1/projects');
      if (load != _inventory || session != _session) return;
      if (inventory['error'] is String)
        throw BridgeException(inventory['error']);
      projects = rows(inventory['projects']);
      assignments = object(inventory['assignments']);
    } on SessionExpired catch (error) {
      if (session == _session) await _clear(error.message);
    } catch (error) {
      if (load == _inventory && session == _session)
        projectError = _describe(error);
    } finally {
      if (load == _inventory && session == _session) {
        loadingProjects = false;
        _change();
      }
    }
  }

  Future<void> refreshSidebar() async {
    if (!signedIn) return;
    final catalogue = _catalogue;
    final projectsReady = loadProjects();
    if (archived) {
      // The drawer still displays active chats when the main view is archived.
      await Future.wait([projectsReady, _refreshRecentChats()]);
    } else if (search.isNotEmpty) {
      // A project rename can change which chats match the current search.
      await projectsReady;
      if (catalogue == _catalogue) await loadCatalogue(refreshProjects: false);
    } else {
      await Future.wait([projectsReady, loadCatalogue(refreshProjects: false)]);
    }
  }

  Future<void> _refreshRecentChats() async {
    final session = _session, request = ++_recentRequest;
    recentChatsError = null;
    try {
      final result = await bridge.json(
        'GET',
        '/v1/history',
        query: {'archived': 'false'},
      );
      if (session == _session && request == _recentRequest && archived) {
        recentChats = rows(result['data']);
        _change();
      }
    } on SessionExpired catch (error) {
      if (session == _session) await _clear(error.message);
    } catch (error) {
      if (session == _session && request == _recentRequest && archived) {
        recentChatsError = _describe(error);
        _change();
      }
    }
  }

  Future<void> loadCatalogue({
    bool more = false,
    bool refreshProjects = true,
  }) async {
    if (!signedIn || (more && (listing || nextPage == null))) return;
    final load = ++_catalogue, session = _session;
    final api = bridge;
    var cursor = more ? nextPage : null;
    final seen = <String?>{};
    final query = search.toLowerCase();
    final matchingProjects = {
      if (query.isNotEmpty)
        for (final project in projects)
          if (str(project['name']).toLowerCase().contains(query)) project['id'],
    };
    listing = true;
    catalogueError = null;
    _change();
    if (!more && refreshProjects) unawaited(loadProjects());
    try {
      do {
        seen.add(cursor);
        final page = await api.json(
          'GET',
          '/v1/history',
          query: {
            'archived': '$archived',
            if (search.isNotEmpty && matchingProjects.isEmpty)
              'searchTerm': search,
            if (cursor != null) 'cursor': cursor,
          },
        );
        if (_catalogue != load || _session != session) return;
        chats = {
          if (cursor != null)
            for (final chat in chats) str(chat['id']): chat,
          for (final chat in rows(page['data']))
            if (matchingProjects.isEmpty ||
                matchingProjects.contains(
                  projectFor(chat, projects, assignments),
                ) ||
                threadTitle(chat).toLowerCase().contains(query) ||
                str(chat['preview']).toLowerCase().contains(query))
              str(chat['id']): {...chat, 'archived': archived},
        }.values.toList();
        if (!archived && query.isEmpty) {
          _recentRequest++;
          recentChatsError = null;
          recentChats = chats;
        }
        final next = str(page['nextCursor']);
        nextPage = next.isEmpty || seen.contains(next) ? null : next;
        cursor = nextPage;
      } while (cursor != null && visibleChats.isEmpty);
      _catalogueReady = true;
    } catch (error) {
      if (_catalogue == load && _session == session) {
        if (error is SessionExpired) {
          await _clear(error.message);
          return;
        }
        catalogueError = _describe(error);
      }
    } finally {
      if (_catalogue == load && _session == session) {
        listing = false;
        _change();
      }
    }
  }

  void filter(String query, bool showArchived, {bool? pinned, bool? agents}) {
    search = query.trim();
    archived = showArchived;
    pinnedOnly = !archived && (pinned ?? pinnedOnly);
    agentOnly = !archived && !pinnedOnly && (agents ?? agentOnly);
    chats = [];
    nextPage = null;
    _catalogueReady = false;
    unawaited(loadCatalogue(refreshProjects: false));
  }

  void chooseProject(String? project, {bool archivedView = false}) {
    final reuse =
        project == projectId &&
        archivedView == archived &&
        search.isEmpty &&
        !pinnedOnly &&
        !agentOnly &&
        (listing || (_catalogueReady && catalogueError == null));
    projectId = project;
    newChat();
    if (!reuse) filter('', archivedView, pinned: false, agents: false);
  }

  Future<void> saveProject(
    String name, {
    String? project,
    required String key,
    required List<String> folders,
  }) async {
    final session = _session;
    final result = project == null
        ? await call('project/create', {
            'idempotencyKey': key,
            'name': name,
            'roots': [
              for (final path in folders) {'path': path},
            ],
          })
        : await call('project/update', {'projectId': project, 'name': name});
    if (session != _session) throw const SessionExpired();
    final saved = object(result['project']);
    final id = str(saved['id']);
    if (id.isEmpty ||
        (project != null && id != project) ||
        str(saved['name']).isEmpty) {
      throw const BridgeException(
        'The server did not confirm the project. Retry to check it.',
      );
    }
    final index = projects.indexWhere((entry) => entry['id'] == id);
    final updated = {
      if (index >= 0) ...projects[index],
      ...saved,
      if (saved['roots'] is List)
        'rootPaths': [
          for (final root in rows(saved['roots'])) str(root['path']),
        ],
    };
    if (index < 0) {
      projects = [...projects, updated];
    } else {
      projects = [...projects]..[index] = updated;
    }
    if (project == null) chooseProject(id);
    unawaited(loadProjects());
  }

  void newChat() {
    _selection++;
    _composerGeneration++;
    selected = null;
    _historyEvents = null;
    timeline = Timeline();
    _resetChatOptions();
    reading = false;
    uncertain = false;
    chatError = null;
    attachments = [];
    draft = '';
    composerVersion++;
    unawaited(_loadDraft(_selection));
    _change();
    unawaited(
      DeviceStore.put(_scope, 'selected', null).catchError((Object _) {}),
    );
  }

  Future<void> _loadDraft(int selection) async {
    final id = _draftId, scope = _scope;
    _loadingOptions = scope.isNotEmpty;
    if (scope.isEmpty) return;
    final [savedOptions, savedMode, saved] = await Future.wait([
      DeviceStore.value(scope, 'options:$id').catchError((Object _) => null),
      DeviceStore.value(scope, 'mode:$id').catchError((Object _) => null),
      DeviceStore.draft(scope, id).catchError((Object _) => ''),
    ]);
    if (_disposed ||
        selection != _selection ||
        scope != _scope ||
        id != _draftId)
      return;
    _loadingOptions = false;
    final options = _decodeOptions(savedOptions);
    mode = (options['mode'] ?? savedMode) == 'chat' ? 'chat' : 'codex';
    if (selected == null) {
      _draftOverrides = options;
      _applyDraftOptions();
    } else {
      model = str(options['model']);
      effort = str(options['effort']);
      access = accessModes.contains(options['access']) ? str(options['access']) : 'host';
    }
    if (draft.isEmpty) draft = saved ?? '';
    composerVersion++;
    _change();
  }

  void _applyDraftOptions() {
    model = str(_draftOverrides['model'] ?? preferredModel);
    final level = str(_draftOverrides['effort'] ?? preferredEffort);
    effort = models.isEmpty || efforts.contains(level) ? level : '';
    final policy = _draftOverrides['access'] ?? preferredAccess;
    access = accessModes.contains(policy) ? str(policy) : 'host';
  }

  void _resetChatOptions() {
    _draftOverrides = {};
    mode = 'codex';
    model = effort = '';
    access = 'host';
    if (selected == null) _applyDraftOptions();
  }

  void _saveChatOptions(String id) {
    if (_scope.isEmpty) return;
    unawaited(
      DeviceStore.put(
        _scope,
        'options:$id',
        jsonEncode(selected == null ? {..._draftOverrides, 'mode':mode} : {
          'mode': mode,
          'model': model,
          'effort': effort,
          'access': access,
        }),
      ).catchError((Object _) {}),
    );
  }

  void updateDraft(String text) {
    draft = text;
    if (_scope.isNotEmpty)
      unawaited(
        DeviceStore.saveDraft(_scope, _draftId, text).catchError((Object _) {}),
      );
    _change();
  }

  Future<Json> call(String method, [Json parameters = const {}]) {
    final rpc = _rpc;
    if (!connected || rpc == null)
      throw const BridgeException('Reconnect before trying again.');
    return rpc.call(method, parameters);
  }

  Future<void> openChat(Json chat, {bool preserveComposer = false}) async {
    final selection = ++_selection;
    final id = str(chat['id']);
    if (id.isEmpty) return;
    final session = _session;
    selected = chat;
    reading = true;
    chatError = null;
    final received = <Json>[];
    _historyEvents = received;
    if (!preserveComposer) {
      _composerGeneration++;
      _resetChatOptions();
      timeline = Timeline();
      uncertain = _unconfirmedThreads.contains(id);
      attachments = [];
      draft = '';
      composerVersion++;
      _rememberChat(chat);
    }
    if (!preserveComposer || _loadingOptions) unawaited(_loadDraft(selection));
    _change();
    try {
      final [details, page] = await Future.wait<Json?>([
        call('thread/read', {'threadId': id, 'includeTurns': false}),
        if (chat['ephemeral'] != true) _firstTurnPage(id) else Future.value(),
      ], eagerError: true);
      if (_selection != selection || _session != session) return;
      var metadata = details!;
      Json? history;
      List<Json>? turns;
      var older = '';
      var thread = object(metadata['thread']);
      if (thread['ephemeral'] != true) {
        if (page != null) {
          history = page;
          turns = rows(page['data']).reversed.toList();
          older = str(page['nextCursor']);
        } else {
          try {
            final full = await call('thread/read', {
              'threadId': id,
              'includeTurns': true,
            });
            final historicalThread = object(full['thread']);
            turns = rows(historicalThread['turns']);
            thread = {...thread, ...historicalThread};
            history = metadata = full;
          } on BridgeRpcException catch (error) {
            if (!_historyUnavailable(error)) rethrow;
          }
        }
      }
      if (_selection != selection || _session != session) return;
      selected = {...chat, ...thread};
      if (capabilities['desktopReadState'] == true && !preserveComposer &&
          (selected?['isUnread'] == true || inbox.any((row) => row['id'] == id && row['unread'] == 1))) {
        unawaited(call('thread/readState', {'threadId': id}).catchError((Object _) => <String, dynamic>{}));
      }
      if (turns != null) {
        final next = Timeline()
          ..older = older.isEmpty ? null : older
          ..addTurns(turns);
        final first = next.entries.keys.firstOrNull;
        if (preserveComposer &&
            page != null &&
            first != null &&
            timeline.entries.containsKey(first) &&
            timeline.entries.keys.first != first) {
          final prefix = timeline.entries.entries.takeWhile(
            (entry) => entry.key != first,
          );
          final merged = {...Map.fromEntries(prefix), ...next.entries};
          next.entries
            ..clear()
            ..addAll(merged);
          next.older = timeline.older;
        }
        next.keepLocalMessages(timeline);
        timeline = next;
      }
      final metadataSequence = metadata['_bridgeSequence'] as int? ?? 0;
      final historySequence = history?['_bridgeSequence'] as int? ?? 0;
      for (final frame in received) {
        final sequence = frame['sequence'] as int? ?? 0;
        final message = object(frame['message']);
        final method = str(message['method']);
        final params = object(message['params']);
        if (sequence > metadataSequence) _applyThreadStatus(method, params);
        if (history != null && sequence > historySequence)
          timeline.apply(method, params);
      }
      _trackDesktopApproval(id, object(selected?['status']), str(selected?['name']));
    } catch (error) {
      if (_selection == selection && _session == session) {
        if (error is SessionExpired) {
          await _clear(error.message);
          return;
        }
        chatError = _describe(error);
      }
    } finally {
      if (_selection == selection && _session == session) {
        _historyEvents = null;
        reading = false;
        _change();
        _scheduleQueue();
      }
    }
  }

  Future<Json?> _firstTurnPage(String id) async {
    try {
      return await call('thread/turns/list', {
        'threadId': id,
        'limit': 20,
        'itemsView': 'full',
        'sortDirection': 'desc',
      });
    } on BridgeRpcException catch (error) {
      if (_historyUnavailable(error)) return null;
      rethrow;
    }
  }

  bool _historyUnavailable(BridgeRpcException error) =>
      error.code == -32601 ||
      [
        'unsupported',
        'not supported',
        'not materialized',
        'ephemeral',
        'no rollout',
        'requires paginated history',
      ].any(error.message.toLowerCase().contains);

  Future<void> olderHistory() async {
    final id = threadId, cursor = timeline.older, selection = _selection;
    if (id.isEmpty || cursor == null || reading) return;
    reading = true;
    _change();
    try {
      final result = await call('thread/turns/list', {
        'threadId': id,
        'cursor': cursor,
        'limit': 20,
        'itemsView': 'full',
        'sortDirection': 'desc',
      });
      if (_selection != selection) return;
      final older = Timeline()
        ..addTurns(rows(result['data']).reversed.toList());
      final current = Map<String, Entry>.of(timeline.entries);
      timeline.entries
        ..clear()
        ..addAll(older.entries)
        ..addAll(current);
      timeline.older = str(result['nextCursor']).isEmpty
          ? null
          : str(result['nextCursor']);
    } catch (error) {
      if (_selection == selection) show(_describe(error));
    } finally {
      if (_selection == selection) {
        reading = false;
        _change();
      }
    }
  }

  List<Json> _draftInput() => [
    ...attachments
        .where((a) => a['beforeText'] == true)
        .map((a) => object(a['input'])),
    if (draft.trim().isNotEmpty) {'type': 'text', 'text': draft.trim()},
    ...attachments
        .where((a) => a['beforeText'] != true)
        .map((a) => object(a['input'])),
  ];

  Json _turnOptions() => {'mobileMode': mode, 'accessMode': effectiveAccess};

  Future<Json?> _readyThread(
    String id,
    Json options,
    bool Function() current, {
    bool allowBusy = false,
  }) async {
    var result = await call('thread/read', {
      'threadId': id,
      'includeTurns': false,
    });
    if (!current()) return null;
    final thread = object(result['thread']);
    if (thread['archived'] == true)
      throw const BridgeException('Restore this chat before sending.');
    final status = str(object(thread['status'])['type']);
    if (status == 'active') return allowBusy ? result : null;
    if (status != 'idle') {
      result = await call('thread/resume', {
        'threadId': id,
        'excludeTurns': true,
        'deferGoalContinuation': true,
        ...options,
      });
    }
    return current() &&
            object(object(result['thread'])['status'])['type'] != 'active'
        ? result
        : null;
  }

  Future<Json> _startTurn(
    String id,
    List<Json> input,
    Json options,
    String model,
    String effort,
    String local,
  ) => call('turn/start', {
    'threadId': id,
    'input': input,
    if (capabilities['clientMessageReceipts'] == true)
      'clientUserMessageId': local.split(':').last,
    ...options,
    if (model.isNotEmpty) 'model': model,
    if (effort.isNotEmpty) 'effort': effort,
  });

  String _resolvedModel(String chosen, Json result, [Json? chat]) =>
      chosen.isNotEmpty
      ? chosen
      : str(
          result['model'] ??
              object(result['thread'])['model'] ??
              chat?['model'],
        );

  void _clearComposer() {
    draft = '';
    attachments = [];
    composerVersion++;
  }

  void _saveDraft(String scope, String id, String text) {
    if (scope.isNotEmpty)
      unawaited(
        DeviceStore.saveDraft(scope, id, text).catchError((Object _) {}),
      );
  }

  Future<void> send({bool steer = false}) async {
    final input = _draftInput();
    if ((steer ? !canSteer : !canSend) || input.isEmpty) return;
    try {
      await _sendInput(
        input,
        expectedTurn: steer ? timeline.active : '',
        consumeDraft: true,
      );
    } catch (error) {
      if (!_disposed && connected && !uncertain) show(_describe(error));
    }
  }

  Future<List<Json>> _editableHistory(String id, void Function() check) async {
    final details = await call('thread/read', {
      'threadId': id,
      'includeTurns': false,
    });
    check();
    final thread = object(details['thread']);
    if (thread['id'] != id ||
        thread['archived'] == true ||
        object(thread['status'])['type'] == 'active') {
      throw const BridgeException(
        'Open an idle, unarchived chat to edit a message.',
      );
    }
    final turns = <Json>[];
    var page = await _firstTurnPage(id);
    check();
    if (page == null) {
      final full = await call('thread/read', {
        'threadId': id,
        'includeTurns': true,
      });
      check();
      final history = object(full['thread']);
      if (history['id'] != id || history['turns'] is! List) {
        throw const BridgeException('Chat history is unavailable.');
      }
      turns.addAll(rows(history['turns']));
    } else {
      final cursors = <String>{};
      while (page != null) {
        if (page['data'] is! List)
          throw const BridgeException('Chat history is unavailable.');
        turns.addAll(rows(page['data']));
        final cursor = str(page['nextCursor']);
        if (cursor.isEmpty) break;
        if (!cursors.add(cursor))
          throw const BridgeException('Chat history could not be loaded.');
        page = await call('thread/turns/list', {
          'threadId': id,
          'limit': 20,
          'itemsView': 'full',
          'sortDirection': 'desc',
          'cursor': cursor,
        });
        check();
      }
    }
    final ids = <String>{};
    for (final t in turns) {
      final tid = str(t['id']);
      if (tid.isEmpty || !ids.add(tid) || t['status'] == 'inProgress') {
        throw const BridgeException(
          'Wait for a complete chat history before editing.',
        );
      }
    }
    return page == null ? turns : turns.reversed.toList();
  }

  Future<void> editMessage(
    Entry entry,
    String revision,
    Set<int> removed,
  ) async {
    final source = threadId,
        session = _session,
        selection = _selection,
        connection = _connection;
    if (!canSend ||
        source.isEmpty ||
        entry.type != 'userMessage' ||
        entry.turn.isEmpty) {
      throw const BridgeException(
        'Wait for the current turn to finish before resending.',
      );
    }
    void check() {
      if (_disposed ||
          _session != session ||
          _selection != selection ||
          _connection != connection ||
          !connected ||
          active ||
          pending.isNotEmpty) {
        throw const BridgeException(
          'The chat changed. Reopen the message to edit it.',
        );
      }
    }

    if (desktopDirectFollowups) {
      throw const BridgeException('Edit this message in Codex Desktop.');
    }
    final inPlace = canRevertMessage;
    final project = projectFor(selected!, projects, assignments);
    final name = title.replaceFirst(RegExp(r'(?: \(edited\))+$'), '');
    sending = true;
    _change();
    try {
      final history = await _editableHistory(source, check);
      final boundary = history.indexWhere((t) => t['id'] == entry.turn);
      if (boundary < 0)
        throw const BridgeException('Refresh the chat to edit this message.');
      final items = rows(
        history[boundary]['items'],
      ).where((i) => i['type'] == 'userMessage').toList();
      var at = items.indexWhere((i) => i['id'] == entry.id);
      if (at < 0) {
        final matches = items.where(
          (i) => Entry(i, entry.turn).inputSignature == entry.inputSignature,
        );
        if (matches.length == 1) at = items.indexOf(matches.single);
      }
      if (at < 0 ||
          Entry(items[at], entry.turn).inputSignature != entry.inputSignature) {
        throw const BridgeException(
          'The saved message changed. Refresh the chat and try again.',
        );
      }
      final original = rows(items[at]['content']);
      final kept = [
        for (final (index, part) in original.indexed)
          if (part['type'] != 'text' && !removed.contains(index)) part,
      ];
      if (kept.isEmpty && revision.trim().isEmpty) {
        throw const BridgeException('Write a message or keep an attachment.');
      }
      final prefix = [
        for (final item in items.take(at)) ...rows(item['content']),
      ];
      check();
      final revisedAttachments = [
        for (final part in prefix)
          {'input': part, 'name': 'Earlier input', 'beforeText': true},
        for (final part in kept) {'input': part, 'name': sentInputName(part)},
      ];
      final revisedInput = [
        ...prefix,
        if (revision.trim().isNotEmpty) {'type': 'text', 'text': revision.trim()},
        ...kept,
      ];

      if (inPlace) {
        final ready = await _readyThread(
          source, _turnOptions(), () => _session == session && _selection == selection,
        );
        check();
        if (ready == null) {
          throw const BridgeException('Wait for the current turn to finish before editing.');
        }
        Json reverted;
        try {
          reverted = await call('thread/revert', {
            'threadId': source,
            'beforeTurnId': entry.turn,
            'expectedLastTurnId': history.last['id'],
          });
        } on BridgeRpcException {
          rethrow;
        } catch (_) {
          if (_session == session && _selection == selection && selected != null && connected) {
            unawaited(openChat(selected!, preserveComposer: true));
          }
          throw const BridgeException('The edit could not be confirmed. Reopen the chat before retrying.');
        }
        check();
        final updated = object(reverted['thread']);
        if (updated['id'] != source) {
          throw const BridgeException('The server did not confirm the edited chat. Refresh it.');
        }
        selected = {...selected!, ...updated};
        timeline = Timeline()..addTurns(history.take(boundary).toList());
        chatError = null;
        try {
          await _sendInput(revisedInput, expectedTurn: '');
        } catch (error) {
          if (!_disposed && session == _session && threadId == source) {
            if (draft.trim().isEmpty && attachments.isEmpty) {
              draft = revision;
              attachments = revisedAttachments;
              composerVersion++;
              _saveDraft(_scope, source, revision);
            } else {
              // Keep both the original composer draft and the unsent revision in the editor.
              rethrow;
            }
            show(_describe(error));
          }
        }
        return;
      }

      final fork = await call('thread/fork', {
        'threadId': source,
        'beforeTurnId': entry.turn,
        'excludeTurns': true,
        ..._turnOptions(),
        if (model.isNotEmpty) 'model': model,
      });
      final branch = object(fork['thread']), id = str(branch['id']);
      if (id.isEmpty || id == source)
        throw const BridgeException('The server did not prepare the edited chat.');
      try {
        check();
        final earlier = await _editableHistory(id, check);
        if (earlier.length != boundary ||
            earlier.indexed.any(
              (pair) => pair.$2['id'] != history[pair.$1]['id'],
            )) {
          throw const BridgeException(
            'The server could not copy the history up to this message. Nothing was resent.',
          );
        }
        await call('thread/name/set', {'threadId': id, 'name': name});
        check();
        if (project != null) {
          await call('thread/metadata/update', {'threadId': id, 'projectId': project});
          check();
          assignments = {...assignments, id: project};
        }
        _selection++;
        selected = {...branch, 'name': name};
        timeline = Timeline()..addTurns(earlier);
        chatError = null;
        chats = [selected!, ...chats.where((chat) => chat['id'] != id)];
        _rememberChat(selected!);
        _saveChatOptions(id);
      } catch (_) {
        if (!_disposed && session == _session && connected) {
          try { await call('thread/archive', {'threadId': id}); } catch (_) {}
        }
        rethrow;
      }
      draft = revision;
      attachments = revisedAttachments;
      _saveDraft(_scope, id, revision);
      try {
        final accepted = await _sendInput(revisedInput, expectedTurn: '', consumeDraft: true);
        if (!accepted || _disposed || session != _session) return;
        final currentHistory = await _editableHistory(source, () {
          if (_disposed || session != _session) throw const SessionExpired();
        });
        if (currentHistory.lastOrNull?['id'] == history.last['id']) {
          await call('thread/archive', {'threadId': source});
          if (!_disposed && session == _session) {
            chats = chats.where((chat) => chat['id'] != source).toList();
            recentChats = recentChats.where((chat) => chat['id'] != source).toList();
          }
        }
      } catch (error) {
        if (!_disposed && session == _session && threadId == id)
          show(_describe(error));
      }
    } finally {
      if (!_disposed && _session == session) {
        sending = false;
        _change();
      }
    }
  }

  Future<void> answerAsyncQuestion(Entry item, String reply) async {
    final id = threadId;
    final key = '$id:${item.id}';
    final live = timeline.entries[item.id];
    if (!_canSubmit ||
        id.isEmpty ||
        pending.isNotEmpty ||
        _answeredQuestions.contains(key) ||
        live?.raw['delivery'] != 'async' ||
        live?.turn != item.turn ||
        jsonEncode(live?.raw['questions']) !=
            jsonEncode(item.raw['questions']) ||
        reply.trim().isEmpty) {
      throw const BridgeException(
        'This question is no longer available to answer.',
      );
    }
    final steerActiveTurn = active && !desktopDirectFollowups;
    if (steerActiveTurn &&
        (timeline.active.isEmpty || timeline.active != item.turn)) {
      throw const BridgeException(
        'Wait for the current turn to finish before answering.',
      );
    }
    await _sendInput([
      {'type': 'text', 'text': reply},
    ], expectedTurn: steerActiveTurn ? item.turn : '');
    if (threadId == id && !_disposed) {
      _answeredQuestions.add(key);
      _change();
    }
  }

  Json _startChatParams(Json options, String chosenModel) {
    final project = projects
        .where((p) => p['id'] == projectId)
        .firstOrNull;
    final roots = (project?['rootPaths'] as List?)?.whereType<String>();
    final directory =
        roots?.firstOrNull ?? str(capabilities['workspaceRoot']);
    return {
      'historyMode': capabilities['inPlaceMessageEdits'] == true ? 'paginated' : 'legacy',
      ...options,
      if (project != null) 'projectId': project['id'],
      if (directory.isNotEmpty) 'cwd': directory,
      if (chosenModel.isNotEmpty) 'model': chosenModel,
    };
  }

  Json planVoiceChat() {
    if (!canSend || active || capabilities['realtimeVoice'] != true) {
      throw const BridgeException('Realtime voice is unavailable in this chat.');
    }
    final options = _turnOptions();
    return {
      'threadId': threadId,
      'generation': _composerGeneration,
      'connection': _connection,
      if (threadId.isEmpty) 'start': _startChatParams(options, model) else 'resume': options,
    };
  }

  Future<String> prepareVoiceChat(Json plan) async {
    final id = str(plan['threadId']), session = _session;
    bool connectedToCall() => !_disposed && connected && _connection == plan['connection'];
    bool sameComposer() => _composerGeneration == plan['generation'] && threadId == id;
    if (!connectedToCall()) throw const BridgeException('Voice connection lost.');
    final lockComposer = sameComposer();
    if (lockComposer) {
      if (!canSend || active) throw const BridgeException('Open an idle chat to start voice.');
      sending = true;
      _change();
    }
    try {
      if (id.isNotEmpty) {
        final ready = await _readyThread(id, object(plan['resume']), connectedToCall);
        if (ready == null) throw const BridgeException('Open an idle chat to start voice.');
        return id;
      }
      final result = await call('thread/start', object(plan['start']));
      if (!connectedToCall()) throw const BridgeException('Voice connection lost.');
      final chat = object(result['thread']);
      final createdId = str(chat['id']);
      if (createdId.isEmpty) throw const BridgeException('Could not create a voice chat.');
      // Only move the draft into the new thread if this composer is still on screen.
      if (sameComposer()) {
        final draftKey = _draftId;
        selected = {...chat, 'name': 'Voice chat'};
        chats = [selected!, ...chats.where((c) => c['id'] != createdId)];
        _rememberChat(selected!);
        _saveChatOptions(createdId);
        _saveDraft(_scope, createdId, draft);
        _saveDraft(_scope, draftKey, '');
      }
      return createdId;
    } finally {
      if (lockComposer && !_disposed && _session == session) {
        sending = false;
        _change();
      }
    }
  }

  Future<bool> _sendInput(
    List<Json> input, {
    required String expectedTurn,
    bool consumeDraft = false,
  }) async {
    final session = _session, selection = _selection, scope = _scope;
    final savedDraftKey = _draftId,
        previousDraft = draft,
        previousAttachments = attachments;
    final local = 'local:${const Uuid().v4()}';
    var id = threadId;
    final chosenModel = model, chosenEffort = effort, options = _turnOptions();
    var effectiveModel = chosenModel;
    bool current() =>
        !_disposed && _session == session && _selection == selection;
    sending = true;
    notice = null;
    if (consumeDraft) _clearComposer();
    timeline.showMessage(local, input);
    sendVersion++;
    _change();
    var attempted = false;
    try {
      Json result;
      if (expectedTurn.isNotEmpty) {
        attempted = true;
        result = await call('turn/steer', {
          'threadId': id,
          'expectedTurnId': expectedTurn,
          'input': input,
        });
      } else {
        if (id.isEmpty) {
          final started = await call('thread/start', _startChatParams(options, chosenModel));
          final thread = object(started['thread']);
          id = str(thread['id']);
          if (id.isEmpty)
            throw const BridgeException('The server did not create a chat.');
          if (!current()) return false;
          effectiveModel = _resolvedModel(chosenModel, started);
          final text = previousDraft.trim();
          selected = {
            ...thread,
            if (effectiveModel.isNotEmpty) 'model': effectiveModel,
            'name': text.isEmpty ? 'New chat' : text.split('\n').first,
          };
          chats = [selected!, ...chats.where((chat) => chat['id'] != id)];
          _rememberChat(selected!);
          _saveChatOptions(id);
          if (scope.isNotEmpty) {
            unawaited(
              DeviceStore.put(
                scope,
                'options:$savedDraftKey',
                null,
              ).catchError((Object _) {}),
            );
            unawaited(
              DeviceStore.put(
                scope,
                'mode:$savedDraftKey',
                null,
              ).catchError((Object _) {}),
            );
          }
          if (consumeDraft) {
            _saveDraft(scope, id, previousDraft);
            _saveDraft(scope, savedDraftKey, '');
          }
        } else {
          final ready = await _readyThread(id, options, current, allowBusy: desktopDirectFollowups);
          if (!current()) return false;
          if (ready == null || (active && !desktopDirectFollowups) || pending.isNotEmpty) {
            throw const BridgeException(
              'Codex is busy in this chat. Queue the message or steer the active turn.',
            );
          }
          effectiveModel = _resolvedModel(chosenModel, ready, selected);
        }
        if (!current()) return false;
        attempted = true;
        result = await _startTurn(
          id,
          input,
          options,
          desktopDirectFollowups ? chosenModel : effectiveModel,
          chosenEffort,
          local,
        );
      }
      if (consumeDraft) _saveDraft(scope, id, '');
      if (!current()) return true;
      _acceptMessage(local, result, expectedTurn);
      if (effectiveModel.isNotEmpty && selected != null && expectedTurn.isEmpty)
        selected = {...selected!, 'model': effectiveModel};
      if (!listing && expectedTurn.isEmpty)
        unawaited(loadCatalogue(refreshProjects: false));
      return true;
    } catch (error) {
      if (_session == session && error is SessionExpired) {
        await _clear(error.message);
        rethrow;
      }
      final unknown = attempted && error is! BridgeRpcException;
      if (_session == session && id.isNotEmpty && unknown)
        _unconfirmedThreads.add(id);
      if (current()) {
        if (consumeDraft) {
          draft = previousDraft;
          attachments = previousAttachments;
          composerVersion++;
        }
        if (unknown) {
          uncertain = true;
          timeline.markUnconfirmed(local);
          show(const AmbiguousDelivery().message);
          throw const AmbiguousDelivery();
        }
        timeline.discardMessage(local);
      }
      rethrow;
    } finally {
      if (!_disposed && _session == session) {
        sending = false;
        _change();
        _scheduleQueue();
      }
    }
  }

  void _acceptMessage(String local, Json result, String expectedTurn) {
    final turn = object(result['turn']);
    final turnId = str(turn['id'] ?? result['turnId'] ?? expectedTurn);
    if (turn.isNotEmpty &&
        timeline.active.isEmpty &&
        !timeline.finished.contains(turnId))
      timeline.addTurns([turn]);
    timeline.acceptMessage(local, turnId);
  }

  void acknowledgeHistory() {
    uncertain = false;
    _unconfirmedThreads.remove(threadId);
    timeline.removeUnconfirmed();
    show(null);
    _scheduleQueue();
  }

  List<QueuedMessage> _decodeQueue(String? raw) => raw == null
      ? []
      : rows(jsonDecode(raw)).map(QueuedMessage.fromJson).toList();

  Future<bool> _updateQueue(
    String scope,
    bool Function(List<QueuedMessage>) update,
  ) async {
    // Atomic across browser tabs, including claiming a waiting message before send.
    while (true) {
      final raw = scope.isEmpty
          ? null
          : await DeviceStore.value(scope, 'queue');
      final next = scope.isEmpty ? [..._queue] : _decodeQueue(raw);
      final changed = update(next);
      if (changed &&
          scope.isNotEmpty &&
          !await DeviceStore.compare(
            scope,
            'queue',
            raw,
            jsonEncode(next.map((m) => m.toJson()).toList()),
          )) {
        continue;
      }
      if (!_disposed && _scope == scope) {
        _queue = next;
        _change();
      }
      return changed;
    }
  }

  Future<void> _restoreQueue(String scope) async {
    try {
      await _updateQueue(scope, (_) => false);
      _scheduleQueue();
    } catch (_) {
      if (_scope == scope) show('Could not load queued messages.');
    }
  }

  Future<void> queueDraft() async {
    final input = _draftInput();
    if (!canQueue || input.isEmpty) return;
    final scope = _scope, selection = _selection, session = _session;
    final message = QueuedMessage(
      id: const Uuid().v4(),
      thread: threadId,
      input: input,
      options: _turnOptions(),
      model: model,
      effort: effort,
    );
    sending = true;
    _change();
    try {
      await _updateQueue(scope, (messages) {
        messages.add(message);
        return true;
      });
      _saveDraft(scope, message.thread, '');
      if (_session == session && _selection == selection) {
        _clearComposer();
        notice = null;
      }
    } catch (_) {
      if (_session == session) show('Could not save the queued message.');
    } finally {
      if (_session == session) {
        sending = false;
        _change();
        _scheduleQueue();
      }
    }
  }

  Future<QueuedMessage?> _claimQueued(String scope, String thread, String id, {bool firstOnly = false}) async {
    QueuedMessage? claim;
    final changed = await _updateQueue(scope, (messages) {
      final index = messages.indexWhere((m) => m.thread == thread && (firstOnly || m.id == id));
      if (index < 0 || messages[index].id != id || messages[index].state != 'waiting') return false;
      final sending = messages[index].withState('sending');
      messages[index] = sending;
      claim = sending;
      return true;
    });
    return changed ? claim : null;
  }

  Future<void> steerQueuedMessage(String id, String expectedTurn) async {
    final scope = _scope, session = _session, thread = threadId;
    bool available() => _session == session && threadId == thread && canSteer && timeline.active == expectedTurn;
    if (!available()) throw const BridgeException('This turn is no longer available to steer.');
    final claim = await _claimQueued(scope, thread, id);
    if (claim == null) return;
    if (!available()) {
      await _finishQueued(scope, claim, claim.withState('waiting'));
      _scheduleQueue();
      return;
    }
    try {
      await _sendInput(claim.input, expectedTurn: expectedTurn);
    } catch (error) {
      final rejected = error is BridgeRpcException;
      await _finishQueued(scope, claim, claim.withState(rejected ? 'paused' : 'uncertain',
          rejected ? _describe(error) : const AmbiguousDelivery().message));
      return;
    }
    await _finishQueued(scope, claim, null);
    _scheduleQueue();
  }

  Future<void> updateQueuedMessage(String id, {required bool retry}) async {
    try {
      final session = _session, thread = threadId;
      final updated = await _updateQueue(_scope, (messages) {
        final index = messages.indexWhere((message) => message.id == id && message.thread == thread);
        if (index < 0 || messages[index].inFlight) return false;
        if (retry) {
          messages[index] = messages[index].withState('waiting');
        } else {
          messages.removeAt(index);
        }
        return true;
      });
      if (updated && _session == session) {
        timeline.discardMessage('queue:$id');
        _change();
      }
      _scheduleQueue();
    } catch (_) {
      show('Could not update the queue.');
    }
  }

  void _scheduleQueue() {
    if (_disposed || !connected || _queue.isEmpty) return;
    if (_drainingQueue) {
      _queueRequested = true;
      return;
    }
    if (sending || stopping) return;
    unawaited(_drainQueue());
  }

  Future<void> _drainQueue() async {
    _drainingQueue = true;
    final scope = _scope, session = _session;
    bool current() => !_disposed && _session == session && connected;
    try {
      final seen = <String>{};
      for (final candidate in List<QueuedMessage>.of(_queue)) {
        if (!current() || sending || stopping) break;
        final id = candidate.thread;
        if (!seen.add(id) ||
            candidate.state != 'waiting' ||
            hasPending(id) ||
            _pausedQueueThreads.contains(id) ||
            (threadId == id && (active || reading || uncertain)))
          continue;
        final local = 'queue:${candidate.id}';
        var attempted = false;
        QueuedMessage? claim;
        var acknowledged = false;
        try {
          final ready = await _readyThread(id, candidate.options, current);
          if (ready == null ||
              !current() ||
              sending ||
              stopping ||
              hasPending(id) ||
              _pausedQueueThreads.contains(id) ||
              (threadId == id && active))
            continue;
          claim = await _claimQueued(scope, id, candidate.id, firstOnly: true);
          if (claim == null) continue;
          if (!current() ||
              sending ||
              stopping ||
              hasPending(id) ||
              _pausedQueueThreads.contains(id) ||
              (threadId == id && active)) {
            await _finishQueued(
              scope,
              claim,
              claim.withState('waiting'),
            );
            continue;
          }
          sending = true;
          if (threadId == id) timeline.showMessage(local, candidate.input);
          _change();
          attempted = true;
          final result = await _startTurn(
            id,
            candidate.input,
            candidate.options,
            desktopDirectFollowups ? candidate.model : _resolvedModel(candidate.model, ready),
            candidate.effort,
            local,
          );
          acknowledged = true;
          if (_session == session && threadId == id)
            _acceptMessage(local, result, '');
          await _finishQueued(scope, claim, null);
        } catch (error) {
          if (acknowledged) {
            if (_session == session)
              show('Message accepted. Could not update the queue.');
            continue;
          }
          final unknown = attempted && error is! BridgeRpcException;
          if (_session == session && threadId == id) {
            if (unknown) {
              timeline.markUnconfirmed(local);
            } else {
              timeline.discardMessage(local);
            }
          }
          if (claim != null || current()) {
            try {
              await _finishQueued(
                scope,
                claim ?? candidate,
                candidate.withState(
                  unknown ? 'uncertain' : 'paused',
                  unknown
                      ? const AmbiguousDelivery().message
                      : _describe(error),
                ),
                wasClaimed: claim != null,
              );
            } catch (_) {
              if (_session == session)
                show('Could not update queued message delivery.');
            }
          }
        } finally {
          if (attempted && _session == session) {
            sending = false;
            _change();
          }
        }
      }
    } finally {
      _drainingQueue = false;
      if (_queueRequested) {
        _queueRequested = false;
        _scheduleQueue();
      }
    }
  }

  Future<void> _finishQueued(
    String scope,
    QueuedMessage candidate,
    QueuedMessage? replacement, {
    bool wasClaimed = true,
  }) async {
    await _updateQueue(scope, (messages) {
      final index = messages.indexWhere(
        (message) => message.id == candidate.id,
      );
      if (index < 0 ||
          messages[index].state != (wasClaimed ? 'sending' : 'waiting') ||
          (wasClaimed && messages[index].started != candidate.started))
        return false;
      if (replacement == null) {
        messages.removeAt(index);
      } else {
        messages[index] = replacement;
      }
      return true;
    });
  }

  Future<void> _pauseQueueAfterTurn(String id) async {
    final scope = _scope;
    _pausedQueueThreads.add(id);
    try {
      await _updateQueue(scope, (messages) {
        final index = messages.indexWhere((message) => message.thread == id);
        if (index < 0 || messages[index].state != 'waiting') return false;
        messages[index] = messages[index].withState(
          'paused',
          'The previous turn ended early.',
        );
        return true;
      });
    } catch (_) {
      if (_scope == scope) show('Could not pause the queue.');
    } finally {
      _pausedQueueThreads.remove(id);
      _scheduleQueue();
    }
  }

  Future<void> stop() async {
    if (!connected || !active || threadId.isEmpty || stopping) return;
    final id = threadId, session = _session;
    stopping = true;
    _change();
    try {
      var turn = timeline.active;
      if (turn.isEmpty) {
        final result = await call('thread/read', {
          'threadId': id,
          'includeTurns': true,
        });
        turn = str(
          rows(
            object(result['thread'])['turns'],
          ).where((turn) => turn['status'] == 'inProgress').lastOrNull?['id'],
        );
      }
      if (turn.isEmpty)
        throw const BridgeException('No active turn was found.');
      await call('turn/interrupt', {'threadId': id, 'turnId': turn});
    } catch (error) {
      if (_session == session) show(_describe(error));
    } finally {
      if (_session == session) {
        stopping = false;
        _change();
        _scheduleQueue();
      }
    }
  }

  Future<bool> respond(Json request, Json result) async {
    final session = _session;
    final id = str(request['requestId']);
    if (!_pending.containsKey(id)) return false;
    try {
      await call('bridge/respond', {'requestId': id, 'result': result});
      if (_session != session) return false;
      _pending.remove(id);
      _change();
      return true;
    } catch (error) {
      if (_session == session) show(_describe(error));
      return false;
    }
  }

  Future<void> addAttachment(String name, String mime, Uint8List bytes, {String? thumbnail}) =>
      attachUpload(() => bridge.upload(name, mime, bytes), previewBytes: bytes, thumbnail: thumbnail);

  Future<void> attachUpload(
    Future<Json> Function() upload, {
    Uint8List? previewBytes,
    String? thumbnail,
  }) async {
    if (!signedIn) throw const BridgeException('Sign in to attach a file.');
    if (selected?['archived'] == true) {
      throw const BridgeException('Restore this chat before attaching a file.');
    }
    if (uploading || sending) {
      throw const BridgeException(
        'Wait for the current attachment or message to finish.',
      );
    }
    final generation = _composerGeneration,
        session = _session,
        owner = _draftId;
    uploading = true;
    _change();
    try {
      final result = await upload();
      if (_disposed ||
          generation != _composerGeneration ||
          session != _session ||
          owner != _draftId ||
          selected?['archived'] == true) {
        throw const BridgeException(
          'The conversation changed. Choose the file again.',
        );
      }
      attachments = [
        ...attachments,
        {...result, if (previewBytes != null) 'previewBytes': previewBytes, if (thumbnail != null) 'thumbnail': thumbnail},
      ];
    } on SessionExpired catch (error) {
      if (_session == session) await _clear(error.message);
      rethrow;
    } finally {
      if (_session == session) {
        uploading = false;
        _change();
      }
    }
  }

  Future<Uint8List> artifact(Entry entry, Artifact artifact) async {
    final source = artifact.source;
    if (source.startsWith('https://')) return bridge.publicImage(source);
    if (source.startsWith('data:image/')) {
      final uri = Uri.tryParse(source)?.data;
      if (uri == null ||
          ![
            'image/png',
            'image/jpeg',
            'image/gif',
            'image/webp',
          ].contains(uri.mimeType) ||
          source.length > 12 * 1024 * 1024)
        throw const BridgeException('Image unavailable.');
      return uri.contentAsBytes();
    }
    if (entry.type == 'userMessage') {
      return (await bridge.request(
        'GET',
        '/v1/attachments/image',
        query: {'path': source},
      )).bodyBytes;
    }
    return _requestChatFile(entry, source, (body) async => (await bridge.request(
      'POST', '/v1/chat-file', timeout: const Duration(minutes: 15), body: body,
    )).bodyBytes);
  }

  Future<Json?> artifactDownload(Entry entry, Artifact artifact) async {
    try {
      return await _requestChatFile(entry, artifact.source, (body) => bridge.json('POST', '/v1/chat-file-info', body: body));
    } on BridgeHttpException catch (error) {
      // Older bridges only offer the bounded, buffered save path.
      if (error.statusCode == 405) return null;
      rethrow;
    }
  }

  Future<T> _requestChatFile<T>(Entry entry, String source, Future<T> Function(Json) request) async {
    final current = threadId;
    final session = _session;
    Future<T> download(String itemId) => request({
      'threadId': current, 'itemId': itemId, 'turnId': entry.turn, 'source': source,
    });
    try {
      return await download(entry.id);
    } on BridgeHttpException catch (error) {
      if (error.statusCode != 403 ||
          error.message != 'This file is not attached to this Codex reply.' ||
          entry.type != 'agentMessage' ||
          entry.turn.isEmpty ||
          session != _session)
        rethrow;
      // Legacy history can assign positional item IDs to live messages when
      // they are saved. Resolve only the same reply within the original turn.
      final response = await call('thread/read', {
        'threadId': current,
        'includeTurns': true,
      });
      final turn = rows(
        object(response['thread'])['turns'],
      ).where((t) => t['id'] == entry.turn).firstOrNull;
      final matching = rows(turn?['items'])
          .where(
            (item) => item['type'] == entry.type && item['text'] == entry.text,
          )
          .toList();
      if (session != _session || matching.length != 1) rethrow;
      final id = str(matching.single['id']);
      if (id.isEmpty || id == entry.id) rethrow;
      return download(id);
    }
  }

  void removeAttachment(Json item) {
    attachments = attachments.where((a) => a != item).toList();
    _change();
  }

  Future<void> updateChat(
    Json chat,
    String method, [
    Json params = const {},
  ]) async {
    final id = str(chat['id']), session = _session;
    try {
      final result = await call(method, {'threadId': id, ...params});
      if (_session != session) return;
      if (method == 'thread/delete') {
        chats.removeWhere((entry) => entry['id'] == id);
        assignments.remove(id);
        if (threadId == id) newChat();
      } else {
        final changes = {
          ...object(result['thread']),
          ...params,
          if (method == 'thread/archive') 'archived': true,
          if (method == 'thread/unarchive') 'archived': false,
        };
        if (threadId == id) {
          selected = {...?selected, ...changes};
          _rememberChat(selected!);
        }
        chats = [
          for (final entry in chats)
            if (entry['id'] == id) {...entry, ...changes} else entry,
        ];
        if (params.containsKey('projectId'))
          assignments[id] = params['projectId'];
      }
      await loadCatalogue();
    } catch (error) {
      if (_session == session) show(_describe(error));
    }
  }

  Future<void> changePassword(String current, String password) async {
    await bridge.json(
      'POST',
      '/v1/password',
      body: {'currentPassword': current, 'newPassword': password},
    );
    await signOut('Password updated. Sign in with your new password.');
  }

  void chooseMode(String next) {
    if (!canChangeModeOrAccess || !const ['codex', 'chat'].contains(next))
      return;
    mode = next;
    _saveChatOptions(_draftId);
    _change();
  }

  void useStarter(String value) {
    composerVersion++;
    updateDraft(value);
  }

  void chooseModel(String value) {
    if (!canChangeModelOptions || value == model) return;
    if (selected == null) _draftOverrides.addAll({'model':value, 'effort':''});
    model = value;
    effort = '';
    _saveChatOptions(_draftId);
    _change();
  }

  void chooseEffort(String value) {
    if (!canChangeModelOptions ||
        (value.isNotEmpty && !efforts.contains(value)))
      return;
    if (selected == null) _draftOverrides['effort'] = value;
    effort = value;
    _saveChatOptions(_draftId);
    _change();
  }

  void chooseAccess(String value) {
    if (!canChangeModeOrAccess ||
        mode == 'chat' ||
        !accessModes.contains(value))
      return;
    if (selected == null) _draftOverrides['access'] = value;
    access = value;
    _saveChatOptions(_draftId);
    _change();
  }

  void show(String? message) {
    notice = message;
    _change();
  }

  String _describe(Object error) => error is TimeoutException
      ? 'The server took too long to respond.'
      : error.toString();

  void _change() {
    _streamUpdate?.cancel();
    _streamUpdate = null;
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _connection++;
    _retryTimer?.cancel();
    _streamUpdate?.cancel();
    _rpc?.close();
    _bridge?.close();
    super.dispose();
  }
}
