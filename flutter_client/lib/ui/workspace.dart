import 'dart:async';

import 'package:mime/mime.dart';
import '../file_actions_io.dart'
    if (dart.library.js_interop) '../file_actions_web.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderSliver;
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../chat/controller.dart';
import '../chat/models.dart';
import '../transport.dart';
import 'code_block.dart';
import 'attachments.dart';
import 'appearance.dart';
import 'files.dart';
import 'requests.dart';
import 'projects.dart';
import 'motion.dart';
import 'theme.dart';

part 'library.dart';

class Workspace extends StatefulWidget {
  const Workspace({super.key, required this.session});
  final ChatController session;

  @override
  State<Workspace> createState() => _WorkspaceState();
}

class _ChatActions extends StatelessWidget {
  const _ChatActions({
    required this.session,
    required this.chat,
    this.compact = false,
  });
  final ChatController session;
  final Json chat;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final canArchive =
        !session.sending &&
        !(session.threadId == chat['id'] &&
            (session.active || session.reading)) &&
        object(chat['status'])['type'] != 'active' &&
        !session.hasPending(str(chat['id']));
    return PopupMenuButton<String>(
      popUpAnimationStyle: fastAnimation(context),
      tooltip: compact ? 'Actions for ${threadTitle(chat)}' : 'Chat actions',
      enabled: session.connected,
      iconSize: compact ? 18 : 24,
      onSelected: (value) => _action(context, value),
      itemBuilder: (_) => [
        const PopupMenuItem(value: 'rename', child: Text('Rename')),
        PopupMenuItem(
          value: 'pin',
          child: Text(session.isPinned(chat) ? 'Unpin' : 'Pin'),
        ),
        PopupMenuItem(
          value: 'archive',
          enabled: canArchive,
          child: Text(chat['archived'] == true ? 'Restore' : 'Archive'),
        ),
        if (session.projects.isNotEmpty)
          const PopupMenuItem(value: 'move', child: Text('Move to project')),
        if (chat['archived'] == true)
          PopupMenuItem(
            value: 'delete',
            enabled: canArchive,
            child: const Text('Delete'),
          ),
      ],
    );
  }

  Future<void> _action(BuildContext context, String action) async {
    if (action == 'pin')
      return session.setPinned(chat, !session.isPinned(chat));
    if (action == 'archive') {
      final restoring = chat['archived'] == true;
      final verb = restoring ? 'Restore' : 'Archive';
      final confirmed = await showDialog<bool>(
        context: context,
        animationStyle: fastAnimation(context),
        builder: (context) => AlertDialog(
          title: Text('$verb this chat?'),
          content: Text(
            restoring
                ? 'Return this conversation to your active chats.'
                : 'Move this conversation to archived history on all devices.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(verb),
            ),
          ],
        ),
      );
      if (confirmed == true)
        await session.updateChat(
          chat,
          restoring ? 'thread/unarchive' : 'thread/archive',
        );
      return;
    }
    if (action == 'rename') {
      final name = await _askText(
        context,
        'Rename chat',
        'Name',
        threadTitle(chat),
      );
      if (name != null)
        await session.updateChat(chat, 'thread/name/set', {'name': name});
      return;
    }
    if (action == 'move') {
      final project = await showDialog<String>(
        context: context,
        animationStyle: fastAnimation(context),
        builder: (context) => SimpleDialog(
          title: const Text('Move to project'),
          children: [
            for (final project in session.projects)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(context, str(project['id'])),
                child: Text(str(project['name'])),
              ),
          ],
        ),
      );
      if (project != null)
        await session.updateChat(chat, 'thread/metadata/update', {
          'projectId': project,
        });
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      animationStyle: fastAnimation(context),
      builder: (context) => AlertDialog(
        title: const Text('Delete this chat?'),
        content: const Text(
          'This permanently deletes the chat from the server.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed == true) await session.updateChat(chat, 'thread/delete');
  }
}

Future<String?> _askText(
  BuildContext context,
  String title,
  String label,
  String initial,
) async {
  var value = initial;
  return showDialog<String>(
    context: context,
    animationStyle: fastAnimation(context),
    builder: (context) => AlertDialog(
      title: Text(title),
      content: TextFormField(
        initialValue: initial,
        autofocus: true,
        maxLength: 200,
        decoration: InputDecoration(labelText: label),
        onChanged: (next) => value = next,
        onFieldSubmitted: (entry) {
          if (entry.trim().isNotEmpty) Navigator.pop(context, entry.trim());
        },
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () {
            if (value.trim().isNotEmpty) Navigator.pop(context, value.trim());
          },
          child: const Text('Save'),
        ),
      ],
    ),
  );
}

class _Conversation extends StatefulWidget {
  const _Conversation({super.key, required this.session});
  final ChatController session;

  @override
  State<_Conversation> createState() => _ConversationState();
}

class _ChatScrollController extends ScrollController {
  _ChatScrollController() : super(keepScrollOffset: false);

  final historyKey = GlobalKey();
  final pointers = <int>{};

  @override
  ScrollPosition createScrollPosition(
    ScrollPhysics physics,
    ScrollContext context,
    ScrollPosition? oldPosition,
  ) => _ChatScrollPosition(
    this,
    physics: physics,
    context: context,
    oldPosition: oldPosition,
    keepScrollOffset: false,
  );
}

class _ChatScrollPosition extends ScrollPositionWithSingleContext {
  _ChatScrollPosition(
    this.chat, {
    required super.physics,
    required super.context,
    super.oldPosition,
    super.keepScrollOffset,
  });

  final _ChatScrollController chat;

  @override
  bool applyContentDimensions(double minScrollExtent, double maxScrollExtent) {
    // A centered viewport permits scrolling all the way to its anchor even
    // when only a short reply is above it. Stop at the actual oldest row.
    if (maxScrollExtent == 0) {
      final history =
          chat.historyKey.currentContext?.findRenderObject() as RenderSliver?;
      final height = history?.geometry?.scrollExtent;
      if (height != null)
        maxScrollExtent = (height - viewportDimension).clamp(
          minScrollExtent,
          0.0,
        );
    }
    if (!haveDimensions && pixels != minScrollExtent && chat.pointers.isEmpty) {
      correctPixels(minScrollExtent);
      return false;
    }
    return super.applyContentDimensions(minScrollExtent, maxScrollExtent);
  }

  @override
  bool correctForNewDimensions(
    ScrollMetrics oldPosition,
    ScrollMetrics newPosition,
  ) {
    // Follow at layout time. A jumpTo on each delta can cancel a touch hold
    // before a slow swipe becomes a drag.
    if (chat.pointers.isEmpty &&
        !isScrollingNotifier.value &&
        (pixels - oldPosition.minScrollExtent).abs() <= 1 &&
        pixels != newPosition.minScrollExtent) {
      correctPixels(newPosition.minScrollExtent);
      return false;
    }
    return super.correctForNewDimensions(oldPosition, newPosition);
  }
}

class _ConversationState extends State<_Conversation> {
  final _scroll = _ChatScrollController();
  static const _latestDistance = 24.0;
  static final _earlierKey = UniqueKey();
  int _shown = 60;
  int _sendVersion = 0;
  int _latestRequest = 0;
  String? _historyAnchor;
  bool _showLatest = false;

  @override
  void initState() {
    super.initState();
    _sendVersion = widget.session.sendVersion;
    _scroll.addListener(_updateScrollButton);
  }

  void _updateScrollButton() {
    if (!_scroll.hasClients || !_scroll.position.hasContentDimensions) return;
    final show = _scroll.position.extentBefore > _latestDistance;
    if (show != _showLatest) setState(() => _showLatest = show);
  }

  void _goToLatest({bool afterLayout = false}) {
    final request = ++_latestRequest;
    void jump(int remaining) {
      if (!mounted ||
          request != _latestRequest ||
          !_scroll.hasClients ||
          _scroll.pointers.isNotEmpty)
        return;
      final position = _scroll.position;
      if (!position.hasContentDimensions ||
          (position.pixels - position.minScrollExtent).abs() <= 0.5)
        return;
      _scroll.jumpTo(position.minScrollExtent);
      if (remaining > 0) {
        // A large jump can bring previously unmeasured rows into view.
        WidgetsBinding.instance.addPostFrameCallback(
          (_) => jump(remaining - 1),
        );
      }
    }

    if (afterLayout) {
      WidgetsBinding.instance.addPostFrameCallback((_) => jump(3));
    } else {
      jump(3);
    }
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.session;
    final entries = c.timeline.entries.values
        .where((entry) => entry.visible)
        .toList();
    final pending = c.pending;
    final sent = c.sendVersion != _sendVersion;
    _sendVersion = c.sendVersion;
    // Lay the latest reply out from its top. Its growing text and newly
    // arriving messages extend below the anchor even during a history read.
    var historyEnd = entries.lastIndexWhere(
      (entry) => entry.id == _historyAnchor,
    );
    final resetAnchor = entries.isNotEmpty && historyEnd < 0;
    if (resetAnchor) {
      historyEnd = entries.length - 1;
      _historyAnchor = entries.last.id;
    }
    if (sent) {
      _goToLatest(afterLayout: true);
    }
    if (entries.isEmpty && pending.isEmpty && !c.reading) {
      _showLatest = false;
      _historyAnchor = null;
      if (c.chatError != null)
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  c.chatError!,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: context.colors.onSurfaceVariant),
                ),
                TextButton(
                  onPressed: c.connected && c.selected != null
                      ? () => c.openChat(c.selected!, preserveComposer: true)
                      : null,
                  child: const Text('Retry'),
                ),
              ],
            ),
          ),
        );
      return _StarterPrompts(session: c);
    }
    if (historyEnd < 0) historyEnd = 0;
    final historyStart = (historyEnd - _shown).clamp(0, historyEnd);
    final earlier = entries.sublist(historyStart, historyEnd).reversed.toList();
    final newer = entries.sublist(historyEnd);
    final hasOlder = historyStart > 0 || c.timeline.older != null;
    final hasQuestions = pending.any(
      (request) => request['method'] == 'item/tool/requestUserInput',
    );
    final platform = Theme.of(context).platform;
    final touch =
        platform == TargetPlatform.android || platform == TargetPlatform.iOS;

    Widget row(Widget child, {Key? key}) => Align(
      key: key,
      alignment: Alignment.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 820),
        child: SizedBox(width: double.infinity, child: child),
      ),
    );

    Widget message(Entry entry) => row(
      _Message(
        session: c,
        entry: entry,
        streaming: entry.streaming && !c.timeline.finished.contains(entry.turn),
      ),
      key: ValueKey(entry.id),
    );

    Map<Key, int> indexesFor(List<Entry> page) => {
      for (var index = 0; index < page.length; index++)
        ValueKey(page[index].id): index,
    };

    final newerIndexes = indexesFor(newer);
    final earlierIndexes = indexesFor(earlier);
    final list = CustomScrollView(
      controller: _scroll,
      physics: const AlwaysScrollableScrollPhysics(),
      reverse: true,
      center: _scroll.historyKey,
      key: ValueKey(c.threadId),
      dragStartBehavior: DragStartBehavior.down,
      slivers: [
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(17, 0, 17, 14),
          sliver: SliverToBoxAdapter(child: row(_activity(context, pending))),
        ),
        SliverPadding(
          padding: const EdgeInsets.symmetric(horizontal: 17),
          sliver: SliverList.builder(
            itemCount: newer.length,
            findChildIndexCallback: (key) => newerIndexes[key],
            itemBuilder: (context, index) => message(newer[index]),
          ),
        ),
        SliverPadding(
          key: _scroll.historyKey,
          padding: const EdgeInsets.fromLTRB(17, 14, 17, 0),
          sliver: SliverList.builder(
            itemCount: earlier.length + (hasOlder ? 1 : 0),
            findChildIndexCallback: (key) => key == _earlierKey && hasOlder
                ? earlier.length
                : earlierIndexes[key],
            itemBuilder: (context, index) {
              if (index < earlier.length) return message(earlier[index]);
              return row(
                Center(
                  child: TextButton(
                    onPressed: c.reading
                        ? null
                        : () {
                            setState(() => _shown += 60);
                            if (historyStart == 0) c.olderHistory();
                          },
                    child: Text(
                      c.reading ? 'Loading…' : 'Show earlier messages',
                    ),
                  ),
                ),
                key: _earlierKey,
              );
            },
          ),
        ),
      ],
    );
    return Stack(
      children: [
        Positioned.fill(
          child: NotificationListener<ScrollMetricsNotification>(
            onNotification: (notification) {
              if (notification.depth == 0) _updateScrollButton();
              return false;
            },
            child: ScrollConfiguration(
              behavior: ScrollConfiguration.of(
                context,
              ).copyWith(scrollbars: false),
              child: Listener(
                onPointerDown: (event) {
                  _scroll.pointers.add(event.pointer);
                  _latestRequest++;
                },
                onPointerUp: (event) => _scroll.pointers.remove(event.pointer),
                onPointerCancel: (event) =>
                    _scroll.pointers.remove(event.pointer),
                child: NotificationListener<UserScrollNotification>(
                  onNotification: (notification) {
                    if (notification.depth == 0) _latestRequest++;
                    return false;
                  },
                  child: Scrollbar(
                    controller: _scroll,
                    interactive: !touch,
                    child: list,
                  ),
                ),
              ),
            ),
          ),
        ),
        if (entries.isEmpty && pending.isEmpty && c.reading)
          const Positioned.fill(
            child: IgnorePointer(
              child: Center(child: CircularProgressIndicator()),
            ),
          ),
        if (_showLatest)
          Positioned(
            right: 14,
            bottom: 10,
            child: hasQuestions
                ? FilledButton.tonalIcon(
                    onPressed: _goToLatest,
                    icon: const Icon(Icons.arrow_downward_rounded, size: 18),
                    label: const Text('Questions waiting'),
                  )
                : IconButton.filledTonal(
                    tooltip: 'Go to latest message',
                    onPressed: _goToLatest,
                    icon: const Icon(Icons.arrow_downward_rounded, size: 20),
                  ),
          ),
      ],
    );
  }

  Widget _activity(BuildContext context, List<Json> pending) {
    final c = widget.session;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (c.chatError != null)
          Text(
            c.chatError!,
            style: TextStyle(color: context.colors.onSurfaceVariant),
          ),
        for (final request in pending)
          RequestCard(
            key: ValueKey(request['requestId']),
            session: c,
            request: request,
          ),
        if (c.selected != null &&
            c.isChatRunning(c.selected!) &&
            pending.isEmpty)
          Padding(
            padding: EdgeInsets.only(top: 8, bottom: 4),
            child: Row(
              children: [
                if (!c.desktopApprovalPending) ...[
                  const _RunningChatRing(),
                  const SizedBox(width: 9),
                ],
                Text(
                  c.desktopApprovalPending
                      ? 'Waiting for approval in Codex Desktop'
                      : 'Codex is working…',
                  style: TextStyle(
                    color: context.colors.onSurfaceVariant,
                    fontSize: 13,
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _RunningChatRing extends StatelessWidget {
  const _RunningChatRing();

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Chat running',
    child: ExcludeSemantics(
      child: RepaintBoundary(
        child: SizedBox.square(
          dimension: 14,
          child: CircularProgressIndicator(
            strokeWidth: 1.8,
            strokeCap: StrokeCap.round,
            trackGap: 0,
            padding: EdgeInsets.zero,
            backgroundColor: context.colors.onSurface.withValues(alpha: .15),
            color: context.colors.onSurface.withValues(alpha: .58),
            value: MediaQuery.disableAnimationsOf(context) ? .65 : null,
          ),
        ),
      ),
    ),
  );
}

class _Message extends StatelessWidget {
  const _Message({
    required this.session,
    required this.entry,
    required this.streaming,
  });
  final ChatController session;
  final Entry entry;
  final bool streaming;

  @override
  Widget build(BuildContext context) {
    final user = entry.type == 'userMessage',
        agent = entry.type == 'agentMessage';
    final error = entry.type == 'error';
    final files = streaming ? const <Artifact>[] : entry.files;
    if (!user && !agent && !error && files.isEmpty) {
      final heading = switch (entry.type) {
        'commandExecution' =>
          str(entry.raw['command']).isEmpty
              ? 'Command'
              : str(entry.raw['command']),
        'turnDiff' || 'fileChange' => 'File changes',
        'reasoning' => 'Reasoning',
        'mcpToolCall' || 'dynamicToolCall' =>
          str(entry.raw['tool']).isEmpty
              ? 'Tool result'
              : str(entry.raw['tool']),
        _ => 'Activity',
      };
      return Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        decoration: BoxDecoration(
          color: context.colors.surfaceContainerLowest,
          border: Border.all(color: context.colors.outlineVariant),
          borderRadius: BorderRadius.circular(9),
        ),
        child: ExpansionTile(
          expansionAnimationStyle: fastAnimation(context),
          dense: true,
          shape: const Border(),
          collapsedShape: const Border(),
          leading: Icon(
            entry.type == 'commandExecution'
                ? Icons.terminal
                : Icons.bolt_outlined,
            size: 17,
            color: context.colors.onSurfaceVariant,
          ),
          title: Text(
            heading,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 13),
          ),
          children: [
            Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(15, 2, 15, 13),
                child: SelectionArea(
                  child: Text(
                    entry.text,
                    style: TextStyle(
                      fontSize: 13,
                      height: 1.4,
                      fontFamily: entry.type == 'reasoning'
                          ? null
                          : 'monospace',
                      color: context.colors.onSurfaceVariant,
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    }
    final body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (entry.text.isNotEmpty)
          if (agent && !streaming)
            SelectionArea(
              child: MarkdownBody(
                data: entry.text,
                builders: {'pre': CodeBlockBuilder()},
                imageBuilder: (_, _, _) => const SizedBox.shrink(),
                onTapLink: (_, href, _) {
                  if (href == null) return;
                  final match = files
                      .where((artifact) => artifact.source == href)
                      .firstOrNull;
                  if (match != null) {
                    _openArtifact(context, match);
                    return;
                  }
                  final url = Uri.tryParse(href);
                  if (url != null &&
                      url.scheme == 'https' &&
                      url.host.isNotEmpty &&
                      url.userInfo.isEmpty) {
                    launchUrl(url, webOnlyWindowName: '_blank');
                  }
                },
                styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context))
                    .copyWith(
                      p: TextStyle(
                        fontSize: 15,
                        height: 1.55,
                        color: context.colors.onSurface,
                      ),
                      blockquoteDecoration: BoxDecoration(
                        border: Border(
                          left: BorderSide(
                            color: context.colors.primary,
                            width: 2,
                          ),
                        ),
                      ),
                      code: TextStyle(
                        fontFamily: 'monospace',
                        color: context.colors.primary,
                        fontSize: 13,
                      ),
                      codeblockDecoration: BoxDecoration(
                        color: codeSurface,
                        border: Border.all(
                          color: context.colors.outlineVariant,
                        ),
                        borderRadius: BorderRadius.circular(8),
                      ),
                    ),
              ),
            )
          else
            SelectionArea(
              child: Text(
                entry.text,
                style: TextStyle(
                  color: error
                      ? Theme.of(context).colorScheme.error
                      : context.colors.onSurface,
                  fontSize: agent ? 15 : null,
                  height: agent ? 1.55 : 1.4,
                ),
              ),
            ),
        if (files.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Wrap(
              spacing: 8,
              runSpacing: 7,
              children: [
                for (final artifact in files)
                  OutlinedButton.icon(
                    onPressed: () => _openArtifact(context, artifact),
                    icon: Icon(
                      artifact.image
                          ? Icons.image_outlined
                          : Icons.download_outlined,
                      size: 17,
                    ),
                    label: Text(artifact.name, overflow: TextOverflow.ellipsis),
                  ),
              ],
            ),
          ),
        if (user && str(entry.raw['deliveryStatus']).isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              str(entry.raw['deliveryStatus']),
              style: Theme.of(context).textTheme.labelSmall,
            ),
          ),
        if (agent && entry.raw['delivery'] == 'async')
          AsyncQuestionAction(session: session, entry: entry),
        if (agent && !streaming && entry.text.isNotEmpty)
          TextButton.icon(
            onPressed: () => _copyAnswer(context),
            icon: const Icon(Icons.content_copy, size: 15),
            label: const Text('Copy answer'),
          ),
      ],
    );
    if (!user)
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 14),
        child: body,
      );
    return Align(
      alignment: Alignment.centerRight,
      child: FractionallySizedBox(
        widthFactor: .88,
        child: Container(
          constraints: const BoxConstraints(maxWidth: 640),
          margin: const EdgeInsets.symmetric(vertical: 9),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            color: context.colors.surfaceContainer,
            borderRadius: BorderRadius.circular(24),
          ),
          child: body,
        ),
      ),
    );
  }

  Future<void> _copyAnswer(BuildContext context) async {
    var feedback = 'Answer copied';
    try {
      await Clipboard.setData(ClipboardData(text: entry.text));
    } catch (_) {
      feedback = 'Could not copy the answer';
    }
    if (!context.mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(feedback),
          duration: const Duration(milliseconds: 1400),
        ),
        snackBarAnimationStyle: fastAnimation(context),
      );
  }

  Future<void> _openArtifact(BuildContext context, Artifact artifact) async {
    try {
      if (artifact.image) {
        final bytes = session.artifact(entry, artifact);
        await showDialog<void>(
          context: context,
          animationStyle: fastAnimation(context),
          builder: (context) => AlertDialog(
            title: Text(artifact.name),
            content: SizedBox(
              width: 620,
              child: FutureBuilder<Uint8List>(
                future: bytes,
                builder: (context, state) {
                  if (state.hasError) return Text(state.error.toString());
                  if (!state.hasData)
                    return const SizedBox(
                      height: 120,
                      child: Center(child: CircularProgressIndicator()),
                    );
                  return ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight: MediaQuery.sizeOf(context).height * .55,
                    ),
                    child: Image.memory(
                      state.data!,
                      fit: BoxFit.contain,
                      errorBuilder: (_, _, _) =>
                          const Text('Image preview is unavailable.'),
                    ),
                  );
                },
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Close'),
              ),
              FutureBuilder<Uint8List>(
                future: bytes,
                builder: (context, state) => FilledButton(
                  onPressed: state.hasData
                      ? () async {
                          try {
                            await handleFile(
                              artifact.filename,
                              lookupMimeType(artifact.filename) ??
                                  'application/octet-stream',
                              state.data!,
                            );
                          } catch (error) {
                            session.show(error.toString());
                          }
                        }
                      : null,
                  child: const Text('Download'),
                ),
              ),
            ],
          ),
        );
        return;
      }
      final bytes = await session.artifact(entry, artifact);
      await handleFile(
        artifact.filename,
        lookupMimeType(artifact.filename) ?? 'application/octet-stream',
        bytes,
      );
    } catch (error) {
      session.show(error.toString());
    }
  }
}

class _Composer extends StatefulWidget {
  const _Composer({super.key, required this.session});
  final ChatController session;
  @override
  State<_Composer> createState() => _ComposerState();
}

class _ComposerState extends State<_Composer> {
  final _text = TextEditingController();
  int _version = -1;
  ChatController get c => widget.session;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_version != c.composerVersion) {
      _version = c.composerVersion;
      if (_text.text != c.draft) {
        _text.value = TextEditingValue(
          text: c.draft,
          selection: TextSelection.collapsed(offset: c.draft.length),
        );
      }
    }
    final archived = c.selected?['archived'] == true;
    final hasInput = c.draft.trim().isNotEmpty || c.attachments.isNotEmpty;
    final canSend = c.canSend && hasInput;
    final canQueue = c.canQueue && hasInput;
    Future<void> submit() => c.active ? c.queueDraft() : c.send();
    final chosenModel = _modelNames[c.model] ?? _modelLabel(c.model);
    return Padding(
      padding: const EdgeInsets.fromLTRB(13, 5, 13, 13),
      child: Align(
        alignment: Alignment.bottomCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 842),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (c.queuedMessages.isNotEmpty)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: () => _showQueue(context),
                    icon: const Icon(Icons.schedule, size: 17),
                    label: Text('Queued messages (${c.queuedMessages.length})'),
                  ),
                ),
              if (c.notice != null || !c.connected)
                Padding(
                  padding: const EdgeInsets.only(bottom: 7),
                  child: Row(
                    children: [
                      Icon(
                        Icons.info_outline,
                        color: context.colors.onSurfaceVariant,
                        size: 16,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          c.notice ?? 'Reconnecting to Codex…',
                          style: TextStyle(
                            color: context.colors.onSurfaceVariant,
                            fontSize: 13,
                          ),
                        ),
                      ),
                      if (c.uncertain)
                        TextButton(
                          onPressed: c.acknowledgeHistory,
                          child: const Text('I checked history'),
                        )
                      else if (c.notice != null)
                        IconButton(
                          tooltip: 'Dismiss message',
                          visualDensity: VisualDensity.compact,
                          onPressed: () => c.show(null),
                          icon: const Icon(Icons.close, size: 16),
                        ),
                    ],
                  ),
                ),
              if (archived)
                OutlinedButton(
                  onPressed: c.connected
                      ? () => c.updateChat(c.selected!, 'thread/unarchive')
                      : null,
                  child: const Text('Restore this chat to continue'),
                )
              else
                Container(
                  padding: const EdgeInsets.fromLTRB(9, 4, 9, 8),
                  decoration: BoxDecoration(
                    color: context.colors.surfaceContainer,
                    border: Border.all(color: context.colors.outlineVariant),
                    borderRadius: BorderRadius.circular(24),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (c.uploading)
                        const LinearProgressIndicator(minHeight: 2),
                      if (c.attachments.isNotEmpty)
                        Wrap(
                          spacing: 6,
                          runSpacing: 3,
                          children: [
                            for (final attachment in c.attachments)
                              InputChip(
                                label: Text(
                                  str(attachment['name']),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                avatar: const Icon(
                                  Icons.visibility_outlined,
                                  size: 16,
                                ),
                                onPressed: () =>
                                    previewAttachment(context, attachment),
                                onDeleted: c.sending
                                    ? null
                                    : () => c.removeAttachment(attachment),
                              ),
                          ],
                        ),
                      CallbackShortcuts(
                        bindings: {
                          const SingleActivator(
                            LogicalKeyboardKey.enter,
                            includeRepeats: false,
                          ): () {
                            if ((canSend || canQueue) &&
                                !_text.value.composing.isValid)
                              submit();
                          },
                          const SingleActivator(
                            LogicalKeyboardKey.enter,
                            control: true,
                          ): () {
                            if (canSend || canQueue) submit();
                          },
                          const SingleActivator(
                            LogicalKeyboardKey.enter,
                            meta: true,
                          ): () {
                            if (canSend || canQueue) submit();
                          },
                        },
                        child: Semantics(
                          label: 'Message input',
                          child: TextField(
                            controller: _text,
                            enabled: !c.sending,
                            onChanged: c.updateDraft,
                            minLines: 1,
                            maxLines: 5,
                            textCapitalization: TextCapitalization.sentences,
                            keyboardType: TextInputType.multiline,
                            decoration: InputDecoration(
                              hintText: c.mode == 'chat'
                                  ? 'Ask anything…'
                                  : 'Describe a task…',
                              filled: false,
                              contentPadding: EdgeInsets.fromLTRB(6, 9, 6, 6),
                              border: InputBorder.none,
                              enabledBorder: InputBorder.none,
                              focusedBorder: InputBorder.none,
                            ),
                          ),
                        ),
                      ),
                      if (c.active && hasInput)
                        Wrap(
                          alignment: WrapAlignment.end,
                          spacing: 6,
                          children: [
                            TextButton.icon(
                              onPressed: canQueue ? c.queueDraft : null,
                              icon: const Icon(Icons.schedule, size: 17),
                              label: const Text('Queue'),
                            ),
                            TextButton.icon(
                              onPressed: c.canSteer
                                  ? () => c.send(steer: true)
                                  : null,
                              icon: const Icon(Icons.alt_route, size: 17),
                              label: const Text('Steer'),
                            ),
                          ],
                        ),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          AttachmentButton(session: c),
                          TextButton(
                            onPressed: c.canChangeModeOrAccess
                                ? () => _chooseMode(context)
                                : null,
                            child: _MenuLabel(
                              c.mode == 'chat' ? 'Chat' : 'Codex',
                            ),
                          ),
                          Expanded(
                            child: Align(
                              alignment: Alignment.centerLeft,
                              child: Tooltip(
                                message: 'Chat settings',
                                child: TextButton(
                                  onPressed: () => _chatSettings(context),
                                  child: _MenuLabel(chosenModel),
                                ),
                              ),
                            ),
                          ),
                          IconButton(
                            tooltip:
                                'Access: ${_accessLabel(c.effectiveAccess)}',
                            onPressed: () => _chatSettings(context),
                            icon: Icon(
                              Icons.shield_outlined,
                              size: 20,
                              color: c.effectiveAccess == 'full'
                                  ? context.colors.error
                                  : null,
                            ),
                          ),
                          const SizedBox(width: 5),
                          if (c.active)
                            IconButton.filled(
                              onPressed: c.stopping || !c.connected
                                  ? null
                                  : c.stop,
                              icon: const Icon(
                                Icons.stop_rounded,
                                semanticLabel: 'Stop',
                              ),
                            )
                          else
                            IconButton.filled(
                              onPressed: canSend ? c.send : null,
                              icon: c.sending
                                  ? const SizedBox.square(
                                      dimension: 16,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.arrow_upward_rounded,
                                      semanticLabel: 'Send',
                                    ),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showQueue(BuildContext context) => showModalBottomSheet<void>(
    context: context,
    sheetAnimationStyle: fastAnimation(context),
    showDragHandle: true,
    builder: (context) => ListenableBuilder(
      listenable: c,
      builder: (context, _) {
        final messages = c.queuedMessages;
        return SafeArea(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            children: [
              Text(
                'Queued messages',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              if (messages.isEmpty)
                const ListTile(title: Text('No messages waiting')),
              for (final message in messages)
                ListTile(
                  title: Text(
                    message.preview,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(switch (message.state) {
                    'waiting' => 'Waiting for the chat to become idle',
                    'sending' when message.inFlight => 'Sending…',
                    'sending' || 'uncertain' =>
                      'Delivery unconfirmed. Check chat history before retrying.',
                    _ => message.detail,
                  }),
                  trailing: message.inFlight
                      ? null
                      : Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (message.state != 'waiting')
                              IconButton(
                                tooltip: 'Retry queued message',
                                icon: const Icon(Icons.refresh),
                                onPressed: () => c.updateQueuedMessage(
                                  message.id,
                                  retry: true,
                                ),
                              ),
                            IconButton(
                              tooltip: 'Remove queued message',
                              icon: const Icon(Icons.close),
                              onPressed: () => c.updateQueuedMessage(
                                message.id,
                                retry: false,
                              ),
                            ),
                          ],
                        ),
                ),
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Done'),
              ),
            ],
          ),
        );
      },
    ),
  );

  Map<String, String> get _modelNames => {
    for (final model in c.models)
      if (str(model['id'] ?? model['model']).isNotEmpty)
        str(model['id'] ?? model['model']): str(
          model['displayName'] ?? model['model'] ?? model['id'],
        ),
  };

  String _modelLabel(String id) => id.isNotEmpty
      ? id
      : c.threadId.isEmpty
      ? 'Host default'
      : 'Current model';

  String _effortLabel(String value) => switch (value) {
    '' => 'Model default',
    'xhigh' => 'Extra high',
    _ => '${value[0].toUpperCase()}${value.substring(1)}',
  };

  Future<void> _chatSettings(
    BuildContext context,
  ) => showModalBottomSheet<void>(
    context: context,
    sheetAnimationStyle: fastAnimation(context),
    showDragHandle: true,
    builder: (context) => ListenableBuilder(
      listenable: c,
      builder: (context, _) {
        final modelNames = _modelNames;
        final efforts = c.efforts;
        final editable = c.canChangeModelOptions;
        return SafeArea(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                'Chat settings',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              _Option(
                title: 'Model',
                label: modelNames[c.model] ?? _modelLabel(c.model),
                icon: Icons.auto_awesome_outlined,
                options: {'': _modelLabel(''), ...modelNames},
                value: c.model,
                changed: editable && modelNames.isNotEmpty
                    ? c.chooseModel
                    : null,
              ),
              _Option(
                title: 'Reasoning effort',
                label: efforts.isEmpty && c.effort.isEmpty
                    ? 'Choose a model to see available levels'
                    : _effortLabel(c.effort),
                icon: Icons.tune_rounded,
                options: {
                  '': _effortLabel(''),
                  for (final value in efforts) value: _effortLabel(value),
                },
                value: c.effort,
                changed: editable && efforts.isNotEmpty ? c.chooseEffort : null,
              ),
              _Option(
                title: 'Access',
                label: _accessLabel(c.effectiveAccess),
                icon: Icons.shield_outlined,
                options: {
                  for (final mode in c.accessModes) mode: _accessLabel(mode),
                },
                value: c.effectiveAccess,
                changed:
                    c.canChangeModeOrAccess &&
                        c.mode != 'chat' &&
                        c.accessModes.length > 1
                    ? c.chooseAccess
                    : null,
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text(
                  c.mode == 'chat'
                      ? 'Chat mode uses read-only access.'
                      : c.active
                      ? 'Access can be changed after this turn finishes.'
                      : switch (c.effectiveAccess) {
                          'full' =>
                            'Codex can run commands and modify files on the server without approval prompts.',
                          'ask' =>
                            'Codex can edit the workspace and ask for approval to go beyond it.',
                          'read-only' =>
                            'Codex can inspect files. Changes require approval.',
                          _ =>
                            'Keep the permissions already in effect for this chat.',
                        },
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Done'),
              ),
            ],
          ),
        );
      },
    ),
  );

  Future<void> _chooseMode(BuildContext context) async {
    final mode = await showModalBottomSheet<String>(
      context: context,
      sheetAnimationStyle: fastAnimation(context),
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final (value, label, subtitle, icon) in [
              (
                'chat',
                'Chat',
                'Ask questions and explore ideas',
                Icons.chat_bubble_outline,
              ),
              ('codex', 'Codex', 'Work on files and projects', Icons.code),
            ])
              ListTile(
                leading: Icon(icon),
                title: Text(label),
                subtitle: Text(subtitle),
                selected: c.mode == value,
                onTap: () => Navigator.pop(context, value),
              ),
          ],
        ),
      ),
    );
    if (mode != null && mounted) c.chooseMode(mode);
  }

  String _accessLabel(String value) => switch (value) {
    'ask' => 'Ask for approvals',
    'read-only' => 'Read only',
    'full' => 'Full access',
    _ => 'Keep current policy',
  };
}

class _MenuLabel extends StatelessWidget {
  const _MenuLabel(this.label);
  final String label;
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Flexible(
        child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
      ),
      const Icon(Icons.expand_more, size: 15),
    ],
  );
}

class _Option extends StatelessWidget {
  const _Option({
    required this.title,
    required this.label,
    required this.icon,
    required this.options,
    required this.value,
    required this.changed,
  });
  final String title, label, value;
  final IconData icon;
  final Map<String, String> options;
  final ValueChanged<String>? changed;

  @override
  Widget build(BuildContext context) => PopupMenuButton<String>(
    popUpAnimationStyle: fastAnimation(context),
    tooltip: title,
    enabled: changed != null,
    initialValue: value,
    onSelected: changed,
    itemBuilder: (_) => [
      for (final option in options.entries)
        PopupMenuItem(
          value: option.key,
          child: Text(option.value.isEmpty ? option.key : option.value),
        ),
    ],
    child: ListTile(
      leading: Icon(icon),
      title: Text(title),
      subtitle: Text(label),
      trailing: changed == null ? null : const Icon(Icons.expand_more),
    ),
  );
}

class _PasswordDialog extends StatefulWidget {
  const _PasswordDialog({required this.session});
  final ChatController session;
  @override
  State<_PasswordDialog> createState() => _PasswordDialogState();
}

class _PasswordDialogState extends State<_PasswordDialog> {
  final _old = TextEditingController(), _new = TextEditingController();
  String? _error;
  bool _saving = false;

  @override
  void dispose() {
    _old.dispose();
    _new.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Change password'),
    content: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        TextField(
          controller: _old,
          enabled: !_saving,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'Current password'),
        ),
        const SizedBox(height: 9),
        TextField(
          controller: _new,
          enabled: !_saving,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'New password'),
        ),
        if (_error != null)
          Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!)),
      ],
    ),
    actions: [
      TextButton(
        onPressed: _saving ? null : () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: _saving
            ? null
            : () async {
                setState(() {
                  _saving = true;
                  _error = null;
                });
                try {
                  await widget.session.changePassword(_old.text, _new.text);
                  if (context.mounted) Navigator.pop(context);
                } catch (error) {
                  if (mounted)
                    setState(() {
                      _error = error.toString();
                      _saving = false;
                    });
                }
              },
        child: const Text('Update password'),
      ),
    ],
  );
}
