import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';

import 'transport_errors.dart';
import 'transport_io.dart'
    if (dart.library.js_interop) 'transport_web.dart'
    as platform;

export 'transport_errors.dart';

typedef Json = Map<String, dynamic>;

class Bridge {
  Bridge(String endpoint)
    : origin = platform.browserSession
          ? Uri.base.origin
          : parseEndpoint(endpoint);
  final String origin;
  final _http = http.Client();
  String? token;
  static String? get webApkVersion => platform.webApkVersion;
  static bool get androidWebView => platform.androidWebView;
  static void checkApkUpdate() => platform.checkApkUpdate();
  static bool get browser => platform.browserSession;

  static String parseEndpoint(String value) {
    final uri = Uri.tryParse(value.trim());
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        (uri.path.isNotEmpty && uri.path != '/') ||
        uri.hasQuery ||
        uri.hasFragment) {
      throw const BridgeException(
        'Enter the HTTPS address of your Codex server.',
      );
    }
    return uri.origin;
  }

  Uri uri(String path, [Map<String, String>? query]) =>
      Uri.parse(origin).resolve(path).replace(queryParameters: query);

  Future<http.Response> request(
    String method,
    String path, {
    Map<String, String>? query,
    Object? body,
    String? contentType,
    Map<String, String> headers = const {},
    bool authenticating = false,
    Duration timeout = const Duration(seconds: 30),
  }) async {
    final request = http.Request(method, uri(path, query))
      ..followRedirects = false;
    request.headers.addAll({
      'X-Codex-Account-Identity': '2',
      if (!browser && token != null) 'Authorization': 'Bearer $token',
      if (contentType != null || body is Json)
        'Content-Type': contentType ?? 'application/json',
      ...headers,
    });
    if (body is Json) request.body = jsonEncode(body);
    if (body is List<int>) request.bodyBytes = body;
    final response = await _http
        .send(request)
        .then(http.Response.fromStream)
        .timeout(timeout);
    if (response.statusCode >= 200 && response.statusCode < 300)
      return response;
    if (response.statusCode == 401 && !authenticating)
      throw const SessionExpired();
    String? detail;
    try {
      final result = jsonDecode(utf8.decode(response.bodyBytes));
      if (result is Json && result['error'] is String) detail = result['error'];
    } on FormatException {
      /* A proxy can return an HTML error. */
    }
    throw BridgeHttpException(response.statusCode, detail);
  }

  Future<Json> json(
    String method,
    String path, {
    Map<String, String>? query,
    Json? body,
    bool authenticating = false,
  }) async {
    final response = await request(
      method,
      path,
      query: query,
      body: body,
      authenticating: authenticating,
    );
    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is! Json)
      throw const BridgeException('Unexpected server response.');
    return decoded;
  }

  Future<Json> login(
    String username,
    String password, {
    bool signup = false,
  }) async {
    final path =
        '/v1/${browser ? 'browser/' : ''}${signup ? 'signup' : 'login'}';
    final result = await json(
      'POST',
      path,
      body: {'username': username, 'password': password},
      authenticating: true,
    );
    if (!browser) {
      final sessionToken = result['token'];
      final expiry = result['expiresAt'];
      if (sessionToken is! String ||
          !RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(sessionToken) ||
          expiry is! num ||
          expiry <= DateTime.now().millisecondsSinceEpoch) {
        throw const BridgeException('The server returned an invalid session.');
      }
      token = sessionToken;
    }
    return result;
  }

  Future<void> logout() async {
    await request('POST', browser ? '/v1/browser/logout' : '/v1/logout');
  }

  Future<Json> upload(String name, String mime, Uint8List bytes) async {
    final response = await request(
      'POST',
      '/v1/attachments',
      body: bytes,
      contentType: mime,
      headers: {'X-File-Name': Uri.encodeComponent(name)},
      timeout: const Duration(minutes: 15),
    );
    return jsonDecode(utf8.decode(response.bodyBytes)) as Json;
  }

  Future<Uint8List> publicImage(String source) async {
    final uri = Uri.tryParse(source);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty)
      throw const BridgeException('Invalid image address.');
    final response = await platform
        .publicImageRequest(_http, uri)
        .timeout(const Duration(seconds: 30));
    const maxBytes = 8 * 1024 * 1024;
    final imageType = response.headers['content-type']?.split(';').first.trim();
    final bytes = BytesBuilder(copy: false);
    await for (final part in response.stream.timeout(
      const Duration(seconds: 30),
    )) {
      if (response.statusCode != 200 ||
          ![
            'image/png',
            'image/jpeg',
            'image/gif',
            'image/webp',
          ].contains(imageType) ||
          bytes.length + part.length > maxBytes) {
        throw const BridgeException(
          'The public image is unavailable or too large.',
        );
      }
      bytes.add(part);
    }
    if (bytes.isEmpty)
      throw const BridgeException('The public image is empty.');
    return bytes.takeBytes();
  }

  Future<RpcConnection> connect(
    void Function(Json) event,
    void Function(int?) closed,
  ) async {
    final socket = await platform.openSocket(
      uri('/v1/rpc'),
      token,
      const Duration(seconds: 20),
    );
    return RpcConnection(socket, event, closed);
  }

  void close() => _http.close();
}

class RpcConnection {
  RpcConnection(this._socket, void Function(Json) onEvent, this._onClose) {
    _subscription = _socket.stream.listen(
      (payload) {
        if (payload is! String) return;
        try {
          final frame = jsonDecode(payload);
          if (frame is! Json) return;
          final waiting = _pending.remove(frame['id']);
          if (waiting == null) {
            if (frame['type'] == 'event' || frame['type'] == 'voiceClosed') onEvent(frame);
            return;
          }
          final error = frame['error'];
          if (error is Json) {
            waiting.completeError(
              BridgeRpcException(
                error['code'] is int ? error['code'] : -1,
                error['message'] is String
                    ? error['message']
                    : 'Codex rejected the request.',
              ),
            );
          } else {
            final result = frame['result'];
            waiting.complete({
              if (result is Json) ...result,
              if (frame['bridgeSequence'] is int)
                '_bridgeSequence': frame['bridgeSequence'],
            });
          }
        } on FormatException {
          /* Ignore malformed frames. */
        }
      },
      onDone: () => _finish(_socket.closeCode),
      onError: (Object _) => _finish(_socket.closeCode),
    );
  }
  final WebSocketChannel _socket;
  final void Function(int?) _onClose;
  late final StreamSubscription<dynamic> _subscription;
  final _pending = <int, Completer<Json>>{};
  int _serial = 0;
  bool _closed = false;

  Future<Json> call(String method, [Json params = const {}]) async {
    if (_closed) throw const BridgeException('The connection is closed.');
    final id = ++_serial;
    final waiting = Completer<Json>();
    _pending[id] = waiting;
    try {
      _socket.sink.add(
        jsonEncode({'id': id, 'method': method, 'params': params}),
      );
      return await waiting.future.timeout(const Duration(seconds: 30));
    } finally {
      _pending.remove(id);
    }
  }

  void notify(String method) {
    if (!_closed)
      _socket.sink.add(
        jsonEncode({'method': method, 'params': <String, dynamic>{}}),
      );
  }

  void _finish(int? code) {
    if (_closed) return;
    _closed = true;
    for (final waiting in _pending.values) {
      waiting.completeError(
        code == 1008
            ? const SessionExpired()
            : const BridgeException('The connection closed.'),
      );
    }
    _pending.clear();
    _onClose(code);
    unawaited(_subscription.cancel());
    unawaited(_socket.sink.close());
  }

  void close() => _finish(null);
}
