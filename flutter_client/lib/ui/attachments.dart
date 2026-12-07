import 'dart:typed_data';
import 'dart:convert';
import '../transport.dart';
import '../file_actions_io.dart'
    if (dart.library.js_interop) '../file_actions_web.dart';

import 'package:flutter/material.dart';
import 'package:mime/mime.dart';

import '../chat/controller.dart';
import '../attachment_picker_io.dart'
    if (dart.library.js_interop) '../attachment_picker_web.dart';
import 'motion.dart';

enum _Source { camera, gallery, files }

class AttachmentButton extends StatefulWidget {
  const AttachmentButton({super.key, required this.session});

  final ChatController session;

  @override
  State<AttachmentButton> createState() => _AttachmentButtonState();
}

class _AttachmentButtonState extends State<AttachmentButton> {
  bool picking = false;

  Future<void> _attach() async {
    final session = widget.session;
    final maxBytes =
        session.capabilities['maxUploadBytes'] as int? ?? 100 * 1024 * 1024;
    setState(() => picking = true);
    try {
      final source = await showModalBottomSheet<_Source>(
        context: context,
        sheetAnimationStyle: fastAnimation(context),
        builder: (context) => SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (canCaptureAttachment)
                ListTile(
                  leading: const Icon(Icons.photo_camera_outlined),
                  title: const Text('Camera'),
                  onTap: () => Navigator.pop(context, _Source.camera),
                ),
              ListTile(
                leading: const Icon(Icons.photo_library_outlined),
                title: const Text('Gallery'),
                onTap: () => Navigator.pop(context, _Source.gallery),
              ),
              ListTile(
                leading: const Icon(Icons.attach_file),
                title: const Text('Files'),
                onTap: () => Navigator.pop(context, _Source.files),
              ),
            ],
          ),
        ),
      );
      if (source == null || !mounted) return;
      final files = await pickAttachments(
        imagesOnly: source != _Source.files,
        capture: source == _Source.camera,
      );
      for (final file in files) {
        if (!mounted) return;
        if (file.size <= 0 || file.size > maxBytes || file.readStream == null) {
          session.show('Select a non-empty file of at most ${maxBytes ~/ (1024 * 1024)} MB.');
          continue;
        }
        final buffer = BytesBuilder(copy: false);
        await for (final chunk in file.readStream!) {
          if (!mounted) return;
          if (buffer.length + chunk.length > maxBytes) break;
          buffer.add(chunk);
        }
        if (buffer.length != file.size) {
          session.show('Could not read this file. Choose it again.');
          continue;
        }
        final bytes = buffer.takeBytes();
        await session.addAttachment(
          file.name,
          lookupMimeType(file.name, headerBytes: bytes) ??
              'application/octet-stream',
          bytes,
        );
      }
    } catch (error) {
      if (mounted) session.show(error.toString());
    } finally {
      if (mounted) setState(() => picking = false);
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip: 'Attach a file',
    onPressed: picking || widget.session.uploading || widget.session.sending
        ? null
        : _attach,
    icon: const Icon(Icons.add, size: 23),
  );
}

Future<void> previewAttachment(
  BuildContext context,
  Map<String, dynamic> item,
) async {
  final bytes = item['previewBytes'] as Uint8List;
  final name = item['name'] as String;
  final mime = item['mimeType'] as String? ?? 'application/octet-stream';
  final isImage = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/bmp',
  ].contains(mime);
  final sample = Uint8List.sublistView(bytes, 0, bytes.length.clamp(0, 32768));
  final textual =
      mime.startsWith('text/') ||
      mime.endsWith('+json') ||
      mime.endsWith('+xml') ||
      [
        'application/json',
        'application/xml',
        'application/yaml',
        'application/javascript',
        'application/toml',
      ].contains(mime) ||
      (mime == 'application/octet-stream' &&
          !sample.contains(0) &&
          _looksLikeText(sample));
  final size = bytes.length < 1024
      ? '${bytes.length} B'
      : '${(bytes.length / 1024).ceil()} KB';
  await showDialog<void>(
    context: context,
    animationStyle: fastAnimation(context),
    builder: (context) => AlertDialog(
      title: Text(name, maxLines: 2, overflow: TextOverflow.ellipsis),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('$mime · $size', style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 12),
            Flexible(
              child: isImage
                  ? InteractiveViewer(
                      child: Image.memory(
                        bytes,
                        fit: BoxFit.contain,
                        cacheWidth: 1440,
                        errorBuilder: (_, _, _) => const Text(
                          'Open this image in a viewer to preview it.',
                        ),
                      ),
                    )
                  : textual
                  ? SingleChildScrollView(
                      child: SelectionArea(
                        child: Text(utf8.decode(sample, allowMalformed: true)),
                      ),
                    )
                  : const Text(
                      'Open this file in a compatible viewer to preview it.',
                    ),
            ),
            if (!isImage && textual && sample.length < bytes.length)
              const Text('Showing the first 32 KB.'),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Close'),
        ),
        if (!textual || isImage)
          FilledButton(
            onPressed: () async {
              try {
                await handleFile(name, mime, bytes, preview: true);
              } catch (error) {
                if (context.mounted)
                  await showDialog<void>(
                    context: context,
                    builder: (c) => AlertDialog(
                      content: Text(error.toString()),
                      actions: [
                        TextButton(
                          onPressed: () => Navigator.pop(c),
                          child: const Text('Close'),
                        ),
                      ],
                    ),
                  );
              }
            },
            child: Text(
              Bridge.androidWebView ||
                      mime == 'application/pdf' ||
                      mime.startsWith('audio/') ||
                      mime.startsWith('video/')
                  ? 'Open file'
                  : 'Save file',
            ),
          ),
      ],
    ),
  );
}

bool _looksLikeText(Uint8List bytes) {
  try {
    utf8.decode(bytes);
    return true;
  } on FormatException {
    return false;
  }
}
