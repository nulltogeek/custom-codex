import 'dart:convert';

import '../transport.dart';

Json object(Object? value) => value is Json ? value : <String, dynamic>{};
List<Json> rows(Object? value) =>
    value is List ? value.whereType<Json>().toList() : [];
String str(Object? value) => value is String ? value : '';
bool isAgentChat(Json chat) {
  final source = chat['source'];
  return str(chat['parentThreadId']).isNotEmpty ||
      source == 'subAgent' ||
      (source is Map &&
          (source.containsKey('subAgent') || source.containsKey('subagent')));
}

String threadTitle(Json chat) {
  final name = str(chat['name']).trim();
  final preview = str(chat['preview']).trim().split('\n').first;
  return name.isNotEmpty
      ? name
      : preview.isNotEmpty
      ? preview
      : 'Untitled chat';
}

String? projectFor(Json chat, List<Json> projects, Json assignments) {
  if (assignments.containsKey(chat['id']) && assignments[chat['id']] == null)
    return null;
  final assignment = assignments[chat['id']] ?? chat['projectId'];
  if (assignment is String && assignment.isNotEmpty) return assignment;
  for (final project in projects) {
    if ((project['rootPaths'] as List?)?.contains(chat['cwd']) == true) {
      return project['id'] as String?;
    }
  }
  return null;
}

String readable(Object? data) {
  if (data == null) return '';
  if (data is String) return data;
  if (data is List)
    return data.map(readable).where((e) => e.isNotEmpty).join('\n');
  if (data is Json) {
    if (['image', 'inputImage', 'audio', 'inputAudio'].contains(data['type'])) {
      return '[Media attachment]';
    }
    for (final field in ['text', 'content', 'message', 'structuredContent']) {
      if (data[field] != null) return readable(data[field]);
    }
  }
  return const JsonEncoder.withIndent('  ').convert(data);
}

String sentInputName(Json input) {
  final name = str(input['name']);
  if (name.isNotEmpty) return name;
  final path = str(input['path']).split('/').last;
  if (path.isNotEmpty) return path;
  return input['type'] == 'image' ? 'Attached image' : 'Attachment';
}

class Entry {
  Entry(this.raw, this.turn, {this.streaming = false, this.summaryTimer, this.summaryDuration});
  final Json raw;
  final String turn;
  final bool streaming;
  final Stopwatch? summaryTimer;
  final Duration? summaryDuration;
  String get id => str(raw['id']);
  String get type => str(raw['type']);
  late final String text = _readText();
  late final List<Artifact> files = _readFiles();
  late final bool visible =
      type == 'commandExecution' ||
      type == 'fileChange' ||
      (raw['delivery'] == 'async' && rows(raw['questions']).isNotEmpty) ||
      text.trim().isNotEmpty ||
      (!streaming && files.isNotEmpty);

  String get inputSignature => jsonEncode([
    for (final item in rows(raw['content']))
      switch (item['type']) {
        'text' => ('text:${str(item['text'])}'),
        'image' ||
        'localImage' => ('image:${str(item['path'] ?? item['url'])}'),
        _ => jsonEncode(item),
      },
  ]);

  String _readText() {
    switch (type) {
      case 'userMessage':
        return rows(raw['content'])
            .where((v) => v['type'] == 'text')
            .map((v) => str(v['text']))
            .join('\n');
      case 'commandExecution':
        return str(raw['aggregatedOutput'] ?? raw['output']);
      case 'reasoning':
        return readable(raw['summary']);
      case 'fileChange':
        return rows(
          raw['changes'],
        ).map((v) => '${v['path']}\n${v['diff'] ?? ''}').join('\n');
      case 'mcpToolCall':
        return readable(raw['error'] ?? raw['result']);
      case 'dynamicToolCall':
        return readable(raw['contentItems']);
      case 'functionCallOutput':
        return readable(raw['output']);
      default:
        return str(raw['text'] ?? raw['status']);
    }
  }

  List<Artifact> _readFiles() {
    if (type == 'agentMessage') return artifactLinks(text);
    if (type == 'imageGeneration' && raw['status'] == 'completed') {
      var source = str(raw['savedPath']);
      if (source.isEmpty && str(raw['result']).isNotEmpty) {
        final data = str(raw['result']);
        source = data.startsWith('data:image/')
            ? data
            : 'data:image/png;base64,$data';
      }
      return source.isEmpty ? [] : [Artifact('Generated image', source, true)];
    }
    if (type == 'userMessage') {
      return rows(raw['content'])
          .where((v) => ['image', 'localImage'].contains(v['type']))
          .map(
            (v) => Artifact('Attached image', str(v['path'] ?? v['url']), true),
          )
          .toList();
    }
    return [];
  }
}

class Artifact {
  const Artifact(this.name, this.source, this.image);
  final String name, source;
  final bool image;
  String get filename {
    if (source.startsWith('data:')) {
      final subtype =
          RegExp(
            r'^data:image/(png|jpeg|gif|webp)',
          ).firstMatch(source)?.group(1) ??
          'png';
      return 'image.$subtype';
    }
    final path = source
        .split(RegExp('[?#]'))
        .first
        .replaceFirst(RegExp(r':\d+(?::\d+)?$'), '')
        .replaceAllMapped(RegExp(r'(?:%[0-9a-fA-F]{2})+'), (match) {
          final bytes = match[0]!;
          try {
            return Uri.decodeComponent(bytes);
          } on FormatException {
            return bytes; // Keep invalid UTF-8 readable as written.
          }
        });
    final base = path
        .split('/')
        .last
        .replaceAll(RegExp(r'[\x00-\x1f\x7f/\\]'), '_');
    return base.isEmpty || ['.', '..'].contains(base) ? 'codex-output' : base;
  }
}

List<Artifact> artifactLinks(String markdown) {
  final result = <String, Artifact>{};
  final plain = markdown.replaceAll(
    RegExp(r'^\s*```[^\n]*[\s\S]*?(?:^\s*```\s*$|\z)', multiLine: true),
    '',
  );
  final pattern = RegExp(r'(!?)\[([^\]\n]*)\]\(');
  var cursor = 0;
  while (cursor < plain.length && result.length < 20) {
    final match = pattern.allMatches(plain, cursor).firstOrNull;
    if (match == null) break;
    var end = match.end;
    String source;
    if (plain.startsWith('<', end)) {
      final stop = plain.indexOf('>)', end + 1);
      if (stop < 0) {
        cursor = end;
        continue;
      }
      source = plain.substring(end + 1, stop);
      cursor = stop + 2;
    } else {
      var depth = 1;
      while (end < plain.length && depth > 0) {
        final char = plain[end++];
        if (char == r'\' && end < plain.length) {
          end++;
          continue;
        }
        if (char == '(') depth++;
        if (char == ')') depth--;
      }
      if (depth != 0) {
        cursor = match.end;
        continue;
      }
      source = plain.substring(match.end, end - 1).trim();
      cursor = end;
    }
    if (source.isEmpty || source.length > 4096 || source.startsWith('#'))
      continue;
    final image =
        match[1] == '!' ||
        RegExp(
          r'\.(?:png|jpe?g|gif|webp)(?:[:#?].*)?$',
          caseSensitive: false,
        ).hasMatch(source);
    final scheme = Uri.tryParse(source)?.scheme.toLowerCase() ?? '';
    if (scheme.isNotEmpty &&
        !['sandbox', 'file'].contains(scheme) &&
        !(image && (scheme == 'https' || source.startsWith('data:image/'))))
      continue;
    final label = match[2]!.isEmpty ? source.split('/').last : match[2]!;
    result[source] = Artifact(label, source, image);
  }
  return result.values.toList();
}

class Timeline {
  final entries = <String, Entry>{};
  final _local = <String, Set<String>>{};
  final finished = <String>{};
  String active = '';
  String? older;

  void showMessage(String id, List<Json> input) {
    _local[id] = entries.keys.toSet();
    entries[id] = Entry({
      'id': id,
      'type': 'userMessage',
      'clientUserMessageId': id.split(':').last,
      'content': input,
      'deliveryStatus': 'Sending…',
    }, '');
  }

  void acceptMessage(String id, String turn) {
    final local = entries[id];
    if (local == null) return;
    final seen = _local[id] ?? {};
    if (entries.values.any(
      (entry) =>
          !seen.contains(entry.id) && _matchesMessage(local, entry, turn),
    )) {
      discardMessage(id);
    } else {
      entries[id] = Entry({...local.raw, 'deliveryStatus': null}, turn);
    }
  }

  void markUnconfirmed(String id) {
    final local = entries[id];
    if (local != null) {
      entries[id] = Entry({
        ...local.raw,
        'deliveryStatus': 'Delivery unconfirmed',
      }, local.turn);
    }
  }

  void discardMessage(String id) {
    _local.remove(id);
    entries.remove(id);
  }

  void removeUnconfirmed() {
    for (final id in _local.keys.toList()) {
      if (entries[id]?.raw['deliveryStatus'] == 'Delivery unconfirmed')
        discardMessage(id);
    }
  }

  void keepLocalMessages(Timeline previous) {
    for (final id in previous._local.keys) {
      final entry = previous.entries[id];
      if (entry == null) continue;
      _local[id] = previous._local[id]!;
      entries[id] = entry;
      acceptMessage(id, entry.turn);
    }
  }

  bool _matchesMessage(Entry local, Entry remote, String turn) {
    if (remote.type != 'userMessage' || _local.containsKey(remote.id))
      return false;
    final receipt = str(remote.raw['clientUserMessageId']);
    if (receipt.isNotEmpty) return receipt == local.raw['clientUserMessageId'];
    return turn.isNotEmpty &&
        remote.turn == turn &&
        local.inputSignature == remote.inputSignature;
  }

  void _putItem(Json raw, String turn, {bool startSummary = false, bool finishSummary = false}) {
    final id = str(raw['id']);
    if (id.isEmpty) return;
    final previous = entries[id];
    final summary = raw['type'] == 'reasoning' && previous?.turn == turn
        ? previous : null;
    // Some completions contain only metadata. Retain the streamed public summary.
    if (summary != null && summary.text.isNotEmpty && readable(raw['summary']).trim().isEmpty) {
      raw = {...raw, 'summary': summary.raw['summary']};
    }
    final timer = summary?.summaryTimer;
    if (finishSummary) timer?.stop();
    final entry = Entry(raw, turn,
      streaming: startSummary,
      summaryTimer: startSummary ? (timer ?? (Stopwatch()..start())) : null,
      summaryDuration: (finishSummary ? timer?.elapsed : null) ?? summary?.summaryDuration,
    );
    if (entry.type == 'userMessage' && !entries.containsKey(id)) {
      for (final localId in _local.keys.toList()) {
        final local = entries[localId];
        if (local != null &&
            !_local[localId]!.contains(id) &&
            _matchesMessage(local, entry, local.turn)) {
          discardMessage(localId);
          break;
        }
      }
    }
    entries[id] = entry;
  }

  void addTurns(List<Json> turns) {
    for (final turn in turns) {
      final id = str(turn['id']);
      if (turn['status'] == 'inProgress' && !finished.contains(id)) active = id;
      if (id.isNotEmpty &&
          ['completed', 'interrupted', 'failed'].contains(turn['status'])) {
        finished.add(id);
        if (active == id) active = '';
      }
      for (final item in rows(turn['items'])) {
        _putItem(item, id);
      }
      final error = str(object(turn['error'])['message']);
      if (error.isNotEmpty)
        entries['error:$id'] = Entry({
          'type': 'error',
          'text': error,
          'id': 'error:$id',
        }, id);
      if (str(turn['mobileFinalDiff']).isNotEmpty)
        entries['diff:$id'] = Entry({
          'type': 'turnDiff',
          'text': turn['mobileFinalDiff'],
          'id': 'diff:$id',
        }, id);
    }
  }

  void apply(String method, Json params, {bool live = false}) {
    final turn = str(
      params['turnId'] ?? object(params['turn'])['id'] ?? active,
    );
    if (method == 'turn/started') active = turn;
    if (method == 'turn/completed') {
      if (active == turn) active = '';
      addTurns([object(params['turn'])]);
    }
    if (method == 'turn/diff/updated') {
      entries['diff:$turn'] = Entry({
        'type': 'turnDiff',
        'id': 'diff:$turn',
        'text': params['diff'],
      }, turn);
    }
    if (method == 'item/started' || method == 'item/completed') {
      final raw = object(params['item']);
      _putItem(raw, turn,
        startSummary: live && method == 'item/started' && raw['type'] == 'reasoning',
        finishSummary: live && method == 'item/completed' && raw['type'] == 'reasoning',
      );
      return;
    }
    final id = str(params['itemId']);
    if (id.isEmpty) return;
    final type = switch (method) {
      'item/agentMessage/delta' => 'agentMessage',
      'item/reasoning/summaryTextDelta' => 'reasoning',
      'item/commandExecution/outputDelta' => 'commandExecution',
      _ => '',
    };
    if (type.isEmpty) return;
    final previous = entries[id];
    final nextText = (previous?.text ?? '') + str(params['delta']);
    final field = type == 'reasoning'
        ? 'summary'
        : type == 'commandExecution'
        ? 'aggregatedOutput'
        : 'text';
    entries[id] = Entry(
      {...?previous?.raw, 'type': type, 'id': id, field: nextText},
      turn,
      streaming: type == 'agentMessage' || (live && type == 'reasoning'),
      summaryTimer: previous?.summaryTimer,
    );
  }
}
