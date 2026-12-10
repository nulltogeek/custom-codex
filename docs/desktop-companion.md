# Optional Codex Desktop companion

Use this mode to continue the **same local chats owned by the running Codex Desktop app** from the browser or Android client. The existing standalone server remains the default. Desktop companion is an optional, owner-only entrypoint; it is not a multiuser server or a replacement for Desktop.

## Requirements and setup

- Linux with Node.js 22.13+ and a running Codex Desktop under the same Unix user. Native control currently uses its local `codex-app-tools` Unix socket API. This is version-sensitive: the installed Desktop must expose `list_projects`, `list_threads`, `read_thread`, `send_message_to_thread` and `create_thread` in namespace `codex_app`. Startup checks native project access before starting the reader. There is no injected Desktop code and no Desktop restart.
- An installed Codex CLI compatible with the local history database. `CODEX_REAL_CLI_PATH` selects it; the existing default is `/usr/lib/chatgpt/resources/codex`.
- Set `CODEX_DESKTOP_CALLER_THREAD_ID` to an existing local Desktop chat UUID. Obtain the UUID from that chat's local session metadata. This identifies the native tool caller; messages target the chat selected in the phone UI. Do not use an unrelated user's chat or a remote host ID.
- Set `CODEX_HOME` to that Desktop user's actual history directory, normally `~/.codex`. This mode reads existing history; it must not point at a newly created standalone home.
- Build the React Native browser assets using the existing build workflow, then set `CODEX_WEB_DIRECTORY` to the resulting `react_native/build/web` directory.

Example environment (replace the placeholder values):

```sh
export CODEX_DESKTOP_CALLER_THREAD_ID=11111111-1111-4111-8111-111111111111
export CODEX_BROWSER_ORIGIN=https://workstation.example:8443
export CODEX_WEB_DIRECTORY="$PWD/react_native/build/web"
export CODEX_BRIDGE_BIND=127.0.0.1
export CODEX_BRIDGE_PORT=8787
node bridge/desktop-companion.mjs
```

The password account is stored separately from standalone by default, in `~/.local/share/custom-codex-desktop/account.json`. A private initial-login file is created alongside it; read it locally, never publish it. Existing `CODEX_LOGIN_ACCOUNT_FILE`, `CODEX_INITIAL_LOGIN_FILE` and `CODEX_LOGIN_USERNAME` overrides work. Signup is disabled in this mode, and every runtime request requires the owner account. Existing standalone signup and tenant behavior are unchanged.

Expose the loopback listener through your authenticated private HTTPS proxy, for example Tailscale Serve. Configure `CODEX_BROWSER_ORIGIN` to its exact HTTPS origin. Do not use a public unauthenticated port. The laptop must stay awake, online, with Desktop running. This change does not configure a proxy or alter the maintainer's deployment.

Optional settings:

| Variable | Purpose |
| --- | --- |
| `CODEX_DESKTOP_SOCKET` | Explicit socket instead of auto-discovery under `/tmp/codex-app-tools-<uid>/`. It must be a socket owned by the current user; symlinks are rejected. |
| `CODEX_DESKTOP_STATE_DIRECTORY` | Owner-private draft aliases and delivery receipts, normally the `desktop` directory alongside the account. Keep it across restarts. |
| `CODEX_UPLOAD_DIRECTORY` | Private uploaded images; keep these files available for existing attachment references. |

## Ownership and delivery

The independent CLI app-server is used only for `thread/read`, listing models and other whitelisted reads. It **never receives a writer `thread/resume`, `thread/start` or `turn/start`**. Existing and new chat messages are delivered through the running Desktop's native tools, preserving Desktop's permissions and workspace. Opening a chat in the phone UI only reads it.

The project catalogue combines native saved projects and current chat membership with read-only SQLite metadata. It normalizes legacy project IDs, follows attached/worktree parent associations, and preserves explicitly projectless chats. Metadata refreshes are cached; a transient refresh failure retains the last good catalogue. No project files, history records or project assignments are rewritten.

Selected chats are polled every two seconds, up to six watched chats. Native `read_thread` status drives the visible working indicator even when the separate reader reports `notLoaded`. Commands and reasoning share one closed execution group per turn; user/assistant messages, errors, questions and generated files remain visible.

When Desktop reports a pending approval, the chat displays “Waiting for approval in Codex Desktop”. Review and answer that request in the Desktop app that owns the chat. Custom Codex can answer approvals from chats running on its standalone server.

New messages carry a stable client receipt UUID when the server advertises `clientMessageReceipts`. A receipt is matched to a **new native user input**, never to arbitrary tool activity or a changed item count. Persisted bindings let a late echo replace the optimistic bubble even with an empty/wrong turn acknowledgement or an image envelope. Intentional repeated identical messages keep separate receipt IDs. The same receipt is never submitted twice to Desktop. A timeout/disconnect after writing native request bytes is uncertain delivery: the transport closes and the client asks the user to inspect history before retrying. Reconnection does not resend mutations.

Uploaded images are forwarded as explicit local image-file references because the native message tool accepts text. The adapter projects its own receipt back to the original image input for display. Files stay on the Desktop host. Native controls not implemented by this companion (including stop/steer, fork/delete, project mutation and policy changes) return an explicit instruction to use Desktop. Mobile mode/access selectors expose only the supported existing host policy.

## Android builds for another server

Both Android Web and React Native modules accept:

```sh
./gradlew -PcodexServerOrigin=https://workstation.example:8443 :reactNativeApk:assembleRelease
```

The default remains `https://codex.geeksun.ir`. The value must be a canonical HTTPS origin with no credentials, path, query or fragment. Navigation, session URL, explicit WebSocket CSP, APK updates and download links use the selected origin. TLS checks remain enabled. Use the same signing key to upgrade an existing installation, and increment `versionCode` before publishing a new APK. No private origin or signing key belongs in the repository.

The React Native client supports opt-in [Android response pop-ups](android-response-popups.md) through its existing live session. When Android keeps its opt-in foreground monitor active, alerts can arrive in the background.

## Validation

```sh
npm test
node --test react_native/test/*.test.mjs
# With the Dart/Flutter dependencies installed:
dart --packages=flutter_client/.dart_tool/package_config.json flutter_client/test/timeline_receipts_test.dart
# Existing full browser interaction fixture, after bundling:
(cd react_native && node test/workspace.cjs)
```

`CODEX_WEB_BUILD_DIRECTORY` builds browser assets into a separate candidate directory; `WORKSPACE_TEST_WEB_DIR` points the browser fixture at that directory. Native smoke tests should use a dedicated disposable Desktop chat and unique prompts, checking one durable input bubble, the new response, working state and reload. Do not run message tests in someone else's working conversation. Android release checks should include unit tests, lint, package signing and ZIP alignment, with actual phone installation acceptance reported separately.

Each chat displays its saved Desktop model and reasoning effort. Set
`CODEX_DESKTOP_DEFAULT_MODEL` and `CODEX_DESKTOP_DEFAULT_EFFORT` to configure
a fallback when Desktop has no saved model. While a chat is active, Send
delivers a follow-up through Desktop and Queue waits for the current response.
The companion supports archiving and restoring saved local chats.
