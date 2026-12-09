import 'dart:convert';

import 'package:flutter/material.dart';

import '../chat/controller.dart';
import '../chat/models.dart';
import '../transport.dart';
import 'motion.dart';
import 'theme.dart';

class RequestCard extends StatefulWidget {
  const RequestCard({super.key, required this.session, required this.request});
  final ChatController session;
  final Json request;

  @override
  State<RequestCard> createState() => _RequestCardState();
}

class _RequestCardState extends State<RequestCard> {
  final _answers = <String, String>{};
  bool _busy = false;
  String? _error;

  Future<void> _respond(Json answer) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    await widget.session.respond(widget.request, answer);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final request = widget.request;
    final method = str(request['method']), params = object(request['params']);

    if (method == 'item/tool/requestUserInput') {
      return _BlockingQuestion(session: widget.session, request: request);
    }
    final permissions = method == 'item/permissions/requestApproval';
    final elicitation = method == 'mcpServer/elicitation/request';
    final legacy =
        method == 'applyPatchApproval' || method == 'execCommandApproval';
    final details = [
      params['reason'],
      params['command'],
      params['cwd'],
      if (permissions) params['permissions'],
    ].map(readable).where((part) => part.isNotEmpty).join('\n');
    final offered = (params['availableDecisions'] as List?)
        ?.whereType<String>()
        .toSet();
    return Container(
      padding: const EdgeInsets.all(15),
      margin: const EdgeInsets.only(top: 8, bottom: 4),
      decoration: BoxDecoration(
        color: context.colors.surfaceContainer,
        border: Border.all(color: context.colors.primary.withAlpha(100)),
        borderRadius: BorderRadius.circular(11),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.shield_outlined,
                size: 19,
                color: context.colors.primary,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  elicitation ? 'Tool needs your input' : 'Approval required',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          if (details.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 9),
              child: SelectableText(
                details,
                style: TextStyle(
                  color: context.colors.onSurfaceVariant,
                  fontSize: 13,
                  height: 1.4,
                ),
              ),
            ),
          if (elicitation) ...[
            const SizedBox(height: 8),
            Text(str(params['message'])),
            if (params['requestedSchema'] != null) ...[
              const SizedBox(height: 9),
              SelectableText(
                readable(params['requestedSchema']),
                style: TextStyle(
                  fontSize: 12,
                  color: context.colors.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 9),
              TextField(
                decoration: const InputDecoration(
                  labelText: 'Response as JSON',
                ),
                onChanged: (value) => _answers['elicitation'] = value,
              ),
            ],
          ],
          if (_error != null)
            Text(
              _error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              if (elicitation) ...[
                FilledButton(
                  onPressed: _busy || !widget.session.connected
                      ? null
                      : () {
                          try {
                            final answer = _answers['elicitation'];
                            _respond({
                              'action': 'accept',
                              'content': answer == null || answer.trim().isEmpty
                                  ? {}
                                  : jsonDecode(answer),
                            });
                          } on FormatException {
                            setState(() => _error = 'Enter valid JSON.');
                          }
                        },
                  child: const Text('Send response'),
                ),
                _choice('Decline', {'action': 'decline'}),
              ] else if (permissions) ...[
                _choice('Allow this turn', {
                  'permissions': object(params['permissions']),
                  'scope': 'turn',
                }),
                _choice('Allow for session', {
                  'permissions': object(params['permissions']),
                  'scope': 'session',
                }),
                _choice('Deny', {
                  'permissions': <String, dynamic>{},
                  'scope': 'turn',
                }),
              ] else ...[
                for (final choice
                    in (legacy
                            ? const {
                                'approved': 'Allow once',
                                'approved_for_session': 'Allow for session',
                                'denied': 'Deny',
                                'abort': 'Cancel',
                              }
                            : const {
                                'accept': 'Allow once',
                                'acceptForSession': 'Allow for session',
                                'decline': 'Deny',
                                'cancel': 'Cancel',
                              })
                        .entries)
                  if (offered == null ||
                      offered.isEmpty ||
                      offered.contains(choice.key))
                    _choice(choice.value, {'decision': choice.key}),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _choice(String label, Json answer) => OutlinedButton(
    onPressed: _busy || !widget.session.connected
        ? null
        : () => _respond(answer),
    child: Text(label),
  );
}

class _Question {
  const _Question({
    required this.id,
    required this.title,
    required this.options,
    this.header = '',
    this.secret = false,
  });

  final String id, title, header;
  final bool secret;
  final List<({String label, String description})> options;

  static List<({String label, String description})> readOptions(Object? data) =>
      (data is List ? data : const [])
          .map((option) {
            if (option is String) return (label: option, description: '');
            return (
              label: str(object(option)['label']),
              description: str(object(option)['description']),
            );
          })
          .where((option) => option.label.trim().isNotEmpty)
          .toList();
}

class _BlockingQuestion extends StatelessWidget {
  const _BlockingQuestion({required this.session, required this.request});

  final ChatController session;
  final Json request;

  @override
  Widget build(BuildContext context) {
    final requestId = str(request['requestId']);
    final questions = [
      for (final raw in rows(object(request['params'])['questions']))
        if (str(raw['id']).isNotEmpty)
          _Question(
            id: str(raw['id']),
            title: str(raw['question']),
            header: str(raw['header']),
            secret: raw['isSecret'] == true,
            options: _Question.readOptions(raw['options']),
          ),
    ];

    String? blocked() =>
        session.pending.any((item) => item['requestId'] == requestId)
        ? null
        : 'Codex is no longer waiting for this answer.';

    return Card(
      color: context.colors.surfaceContainer,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Codex has a question',
              style: TextStyle(fontWeight: FontWeight.w700),
            ),
            if (questions.isNotEmpty && questions.first.title.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(questions.first.title),
              ),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: FilledButton.tonalIcon(
                onPressed: questions.isEmpty
                    ? null
                    : () => _openQuestions(
                        context,
                        session: session,
                        questions: questions,
                        blocked: blocked,
                        send: (answers) async {
                          final sent = await session.respond(request, {
                            'answers': {
                              for (final question in questions)
                                question.id: {
                                  'answers': [answers[question.id]!],
                                },
                            },
                          });
                          if (!sent) {
                            throw BridgeException(
                              blocked() ??
                                  session.notice ??
                                  'Could not send the answer. Try again.',
                            );
                          }
                        },
                      ),
                icon: const Icon(Icons.help_outline, size: 19),
                label: const Text('Answer questions'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class AsyncQuestionAction extends StatelessWidget {
  const AsyncQuestionAction({
    super.key,
    required this.session,
    required this.entry,
  });

  final ChatController session;
  final Entry entry;

  @override
  Widget build(BuildContext context) {
    if (entry.type != 'agentMessage' || entry.raw['delivery'] != 'async') {
      return const SizedBox.shrink();
    }
    final rawQuestions = rows(entry.raw['questions']);
    final questions = [
      for (final (index, raw) in rawQuestions.indexed)
        if (str(raw['title']).trim().isNotEmpty)
          _Question(
            id: '$index',
            title: str(raw['title']),
            options: _Question.readOptions(raw['options']),
          ),
    ];
    if (questions.isEmpty) return const SizedBox.shrink();

    bool answered() =>
        session.hasAnsweredAsyncQuestion(entry) ||
        session.timeline.entries.values
            .skipWhile((item) => item.id != entry.id)
            .skip(1)
            .any(
              (item) =>
                  item.type == 'userMessage' &&
                  item.text.startsWith('${questions.first.title}\n') &&
                  questions.every(
                    (question) => item.text.contains('${question.title}\n'),
                  ),
            );

    String? blocked() {
      if (session.selected?['archived'] == true) {
        return 'Restore this chat before answering.';
      }
      if (session.uncertain) {
        return 'Check chat history before sending another answer.';
      }
      if (session.pending.isNotEmpty) {
        return 'Respond to the pending request first.';
      }
      if (session.reading || session.stopping || session.uploading) {
        return 'Wait for the current action to finish before answering.';
      }
      if (!session.desktopDirectFollowups &&
          session.active &&
          session.timeline.active != entry.turn) {
        return 'Another turn is running. Wait for it to finish before answering.';
      }
      if (session.sending) return 'A message is being sent. Try again shortly.';
      if (answered()) return 'This question has already been answered.';
      return null;
    }

    return answered()
        ? Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
              'Answer sent',
              style: TextStyle(color: context.colors.onSurfaceVariant),
            ),
          )
        : FilledButton.tonalIcon(
            onPressed: () => _openQuestions(
              context,
              session: session,
              questions: questions,
              blocked: blocked,
              send: (answers) => session.answerAsyncQuestion(
                entry,
                questions
                    .map(
                      (question) =>
                          '${question.title}\n${answers[question.id]}',
                    )
                    .join('\n\n'),
              ),
            ),
            icon: const Icon(Icons.help_outline, size: 19),
            label: const Text('Answer questions'),
          );
  }
}

Future<void> _openQuestions(
  BuildContext context, {
  required ChatController session,
  required List<_Question> questions,
  required String? Function() blocked,
  required Future<void> Function(Map<String, String>) send,
}) => showDialog<void>(
  context: context,
  barrierDismissible: false,
  animationStyle: fastAnimation(context),
  builder: (context) => _QuestionDialog(
    session: session,
    questions: questions,
    blocked: blocked,
    send: send,
  ),
);

class _QuestionDialog extends StatefulWidget {
  const _QuestionDialog({
    required this.session,
    required this.questions,
    required this.blocked,
    required this.send,
  });

  final ChatController session;
  final List<_Question> questions;
  final String? Function() blocked;
  final Future<void> Function(Map<String, String>) send;

  @override
  State<_QuestionDialog> createState() => _QuestionDialogState();
}

class _QuestionDialogState extends State<_QuestionDialog> {
  static const _writeOwn = -1;
  final _selected = <String, int>{};
  final _answers = <String, String>{};
  bool _submitting = false;
  String? _error;

  Future<void> _submit() async {
    if (_submitting || !widget.session.connected || widget.blocked() != null) {
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await widget.send(Map.unmodifiable(_answers));
      if (mounted) Navigator.pop(context);
    } catch (error) {
      if (mounted) {
        setState(() {
          _submitting = false;
          _error = error.toString();
        });
      }
    }
  }

  Widget _fields(_Question question) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      if (question.header.isNotEmpty)
        Text(
          question.header,
          style: Theme.of(
            context,
          ).textTheme.labelLarge?.copyWith(color: context.colors.primary),
        ),
      Text(question.title, style: const TextStyle(fontWeight: FontWeight.w700)),
      if (question.options.isNotEmpty)
        RadioGroup<int>(
          groupValue: _selected[question.id],
          onChanged: (index) {
            if (_submitting ||
                index == null ||
                _selected[question.id] == index) {
              return;
            }
            setState(() {
              _selected[question.id] = index;
              if (index == _writeOwn) {
                _answers.remove(question.id);
              } else {
                _answers[question.id] = question.options[index].label;
              }
            });
          },
          child: Column(
            children: [
              for (final (index, option) in question.options.indexed)
                RadioListTile<int>(
                  value: index,
                  enabled: !_submitting,
                  title: Text(option.label),
                  subtitle: option.description.isEmpty
                      ? null
                      : Text(option.description),
                  contentPadding: EdgeInsets.zero,
                ),
              RadioListTile<int>(
                value: _writeOwn,
                enabled: !_submitting,
                title: const Text('Write your own answer'),
                contentPadding: EdgeInsets.zero,
              ),
            ],
          ),
        ),
      if (question.options.isEmpty || _selected[question.id] == _writeOwn)
        TextFormField(
          key: ValueKey(question.id),
          enabled: !_submitting,
          initialValue: _answers[question.id],
          obscureText: question.secret,
          maxLines: question.secret ? 1 : 3,
          minLines: 1,
          decoration: const InputDecoration(labelText: 'Your answer'),
          onChanged: (answer) => setState(() => _answers[question.id] = answer),
        ),
    ],
  );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.session,
    builder: (context, _) {
      final blocked = !widget.session.connected
          ? 'Reconnect to send your answers.'
          : _submitting
          ? null
          : widget.blocked();
      final issue = _error ?? blocked;
      final complete = widget.questions.every(
        (question) => _answers[question.id]?.trim().isNotEmpty == true,
      );
      return PopScope(
        canPop: !_submitting,
        child: AlertDialog(
          scrollable: true,
          title: const Text('Answer Codex'),
          content: SizedBox(
            width: 420,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final question in widget.questions)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: _fields(question),
                  ),
                if (issue != null)
                  Text(issue, style: TextStyle(color: context.colors.error)),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: _submitting ? null : () => Navigator.pop(context),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: _submitting || blocked != null || !complete
                  ? null
                  : _submit,
              child: Text(_submitting ? 'Sending…' : 'Send answer'),
            ),
          ],
        ),
      );
    },
  );
}
