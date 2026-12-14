import 'dart:async';

import 'package:codexremote_flutter/chat/controller.dart';
import 'package:codexremote_flutter/transport.dart';
import 'package:flutter_test/flutter_test.dart';

class HistoryController extends ChatController {
  HistoryController(this.reply);

  final Future<Json> Function(String, Json) reply;
  final requests = <(String, Json)>[];

  @override
  Future<Json> call(String method, [Json parameters = const {}]) {
    requests.add((method, parameters));
    return reply(method, parameters);
  }
}

Json _turn(String id) => {
  'id': id,
  'status': 'completed',
  'items': [
    {'id': 'item-$id', 'type': 'agentMessage', 'text': id},
  ],
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'saved chat links tolerate Unicode and malformed percent escapes',
    () async {
      const links = {
        'گزارش.pdf': 'گزارش.pdf',
        'نتیجه%20%D9%86%DB%8C%D9%85%25.pdf': 'نتیجه نیم%.pdf',
        '100%': '100%',
        '50%xx%20done.txt': '50%xx done.txt',
        'bad%FF.txt': 'bad%FF.txt',
        'once%2520only.txt': 'once%20only.txt',
      };
      final controller = HistoryController((method, _) async {
        if (method == 'thread/read') {
          return {
            'thread': {'id': 'thread', 'historyMode': 'legacy'},
          };
        }
        final turn = _turn('saved');
        turn['items'][0]['text'] = links.keys
            .map((name) => '[File](/tmp/$name)')
            .join('\n');
        return {
          'data': [turn],
        };
      });
      addTearDown(controller.dispose);
      await controller.openChat({'id': 'thread'});
      final files = controller.timeline.entries['item-saved']!.files;
      expect(files.map((file) => file.filename).toList(), links.values);
      expect(
        files.map((file) => file.source),
        links.keys.map((name) => '/tmp/$name'),
      );
    },
  );

  test('loads metadata and a bounded legacy turn page together', () async {
    final metadata = Completer<Json>();
    final page = Completer<Json>();
    final controller = HistoryController((method, _) {
      return method == 'thread/read' ? metadata.future : page.future;
    });
    addTearDown(controller.dispose);
    final opening = controller.openChat({'id': 'thread'});
    expect(controller.requests.map((request) => request.$1), [
      'thread/read',
      'thread/turns/list',
    ]);
    expect(controller.requests.first.$2['includeTurns'], false);
    expect(controller.requests.last.$2['limit'], 20);
    page.complete({
      'data': [_turn('last'), _turn('first')],
      'nextCursor': 'older',
    });
    metadata.complete({
      'thread': {'id': 'thread', 'name': 'Saved chat', 'historyMode': 'legacy'},
    });
    await opening;
    expect(controller.title, 'Saved chat');
    expect(controller.timeline.entries.keys, ['item-first', 'item-last']);
    expect(controller.timeline.older, 'older');
  });

  test(
    'loads legacy history when the host does not support turns/list',
    () async {
      final controller = HistoryController((method, params) async {
        if (method == 'thread/turns/list')
          throw const BridgeRpcException(-32601, 'Method not found');
        return {
          'thread': {
            'id': 'thread',
            'historyMode': 'legacy',
            if (params['includeTurns'] == true) 'turns': [_turn('saved')],
          },
        };
      });
      addTearDown(controller.dispose);
      await controller.openChat({'id': 'thread'});
      expect(controller.requests.last.$1, 'thread/read');
      expect(controller.requests.last.$2, {
        'threadId': 'thread',
        'includeTurns': true,
      });
      expect(controller.timeline.entries.keys, ['item-saved']);
      expect(controller.chatError, isNull);
    },
  );

  test(
    'refresh keeps older pages already loaded when histories overlap',
    () async {
      final controller = HistoryController((method, params) async {
        if (method == 'thread/read') {
          return {
            'thread': {'id': 'thread', 'historyMode': 'legacy'},
          };
        }
        if (params.containsKey('cursor')) {
          return {
            'data': [_turn('earlier')],
          };
        }
        return {
          'data': [_turn('recent')],
          'nextCursor': 'older',
        };
      });
      addTearDown(controller.dispose);
      await controller.openChat({'id': 'thread'});
      await controller.olderHistory();
      await controller.openChat(controller.selected!, preserveComposer: true);
      expect(controller.timeline.entries.keys, ['item-earlier', 'item-recent']);
      expect(controller.timeline.older, isNull);
    },
  );
}
