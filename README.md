# Custom Codex

**Self-hosted Android and browser access to OpenAI Codex.** Chat with Codex, work with projects, answer approvals, and browse files while the Codex runtime runs on your Linux server.

Custom Codex combines a native Kotlin/Jetpack Compose app with a Node.js
HTTP/WebSocket bridge to Codex's `app-server`. It is an independent community
project, not an official OpenAI application. You supply the server, a compatible
Codex installation, and your own model-provider access.

[MIT license](LICENSE) · [Getting started](#getting-started) ·
[Build the Android app](#build-the-android-app) · [Contributing](#contributing)

The current Android and browser clients share a React Native interface and session controller. See [local build and deployment](docs/local-development.md#react-native-workspace).

## Features

- **Project-based chats:** project folders, orphaned chats, search, favorites,
  rename, move, archive, restore, and confirmed deletion.
- **A native workspace:** an adaptive sidebar, a compact phone layout, and
  folders beside the editor on wider screens.
- **Chat controls:** streaming responses, model and reasoning-effort selection,
  Send/Stop controls, editable follow-up queues, and completion notifications.
- **Realtime voice.** In a voice-enabled workspace, select **Voice** and **Start voice call**.
  Microphone audio and spoken replies stream over WebRTC to the Codex v3 realtime session for the
  current chat. Speak over a reply to interrupt it. **End voice** closes the microphone and call.
  Open **Settings → Live voice** and tap **Preview** beside a voice to hear a sample, then tap its name to select it. Your selection is saved on this device for future calls.
  This requires a signed-in Codex runtime with v3 voice access and a network that can carry WebRTC.
  Isolated tenants using the text-only model gateway do not advertise voice.
- **Interactive work:** approvals, suggested answers and typed input when Codex
  asks questions, command activity, code formatting, and file diffs.
- **Files and images:** uploads, image previews, and Open/Save actions for files
  linked in Codex replies. Current Android and web clients support chat uploads up to 1 GB per file. Local chat downloads support files up to 10 GiB each and stream directly to the selected destination.
- **Project editing:** browse folders, search filenames, and edit UTF-8 files
  up to 256 KB, with revision checks to prevent overwriting newer changes.
- **Accounts:** password login, optional registration, administrator user
  management, and separate Docker workspaces for non-admin users.
- **Self-hosted updates:** signed APK update feeds with download integrity and
  signing-certificate checks.

The current app version is **0.10.1**. See the [release notes](docs/release-notes/0.10.1.txt)
and [chat outputs and controls](docs/chat-outputs-and-controls.md).

## How it works

```text
Android app ── HTTPS / WebSocket ── Node.js bridge ── stdio ── Codex app-server
                                         │
                                         └── Per-user Docker runtimes
```

The Linux server owns running work, files, and saved chat history. The phone
connects to that server; the desktop application does not need to remain open.
The administrator uses the server's configured Codex home. Other accounts get
separate workspaces and runtimes with a host-side model-provider gateway.

This is a Codex client, not a connection to your ChatGPT cloud chat history.
Models come from the server's Codex configuration and available provider models.
A subscription or model visible in another application does not itself configure
access for this server.

## Getting started

### Requirements

| Component | Requirement |
| --- | --- |
| Phone | Android 11 / API 30 or newer |
| Server | Linux, Node.js 22.13+, Python 3, and a compatible Codex CLI |
| Multi-user workspaces | Docker and a glibc-compatible native Linux Codex binary |
| Android build | JDK 17, Android SDK platform 35, build-tools 35.0.0 |
| Remote connection | HTTPS/WSS, normally through a private VPN and TLS proxy |

The existing deployment has been verified with Codex
`0.167.0-alpha.3.2`; local integration checks also used
`0.169.0-alpha.11.1`. Codex's app-server protocol evolves, so verify compatibility
when choosing another version. Codex and its runtime are installed separately
and are not distributed by this repository.

### 1. Start the backend

Install and configure [Codex](https://github.com/openai/codex) on your server,
including the authentication or provider settings you intend to use. Then:

```bash
git clone https://github.com/nulltogeek/custom-codex.git
cd custom-codex
npm ci

# Replace this with your compatible Codex executable.
export CODEX_REAL_CLI_PATH="/absolute/path/to/codex"
# Optional: select a different, private Codex configuration/history directory.
export CODEX_HOME="$HOME/.codex"

./scripts/run-server.sh
```

The bridge listens on `127.0.0.1:8787` by default. It prints the location of a
private initial-login file, not the password. Read that file locally to obtain
your first app login. The phone's login is separate from Codex's provider
credentials. Existing account records are preserved across starts, but a server
restart invalidates phone sessions.

Check the listener in another terminal:

```bash
curl --fail http://127.0.0.1:8787/healthz
```

For a Linux user service, inspect and install the generated unit:

```bash
./scripts/install-user-service.sh --print
./scripts/install-user-service.sh
systemctl --user daemon-reload
systemctl --user enable --now codex-remote.service
```

Run the installer in the shell where you set `CODEX_REAL_CLI_PATH` and
`CODEX_HOME`. It refuses to overwrite an existing unit. Provider credentials
needed through environment variables must also be configured privately for
the service; they are not automatically copied from your shell.

See [standalone server details](docs/standalone-server.md) for runtime ownership,
configuration, authentication, and recovery.

### 2. Connect your phone

Make the loopback listener reachable through your own private HTTPS endpoint.
For example, with Tailscale configured on both devices:

```bash
./scripts/serve-private.sh
```

This uses Tailscale Serve within your tailnet. Enter the resulting HTTPS URL
in the app (replace any prefilled address) and sign in with your bridge account. A private VPN with an HTTPS
reverse proxy is another option. Release APKs require HTTPS.

For local debug testing over an authorized USB connection:

```bash
adb reverse tcp:8787 tcp:8787
```

Use the **debug** APK and `http://127.0.0.1:8787`. This local HTTP exception is
not enabled in release builds.

### 3. Enable additional users, if needed

The administrator can create users or manage registration in the app.
Before other accounts start their workspaces:

```bash
docker pull python:3.12.14-slim-bookworm
```

Docker must be available to the server account. Non-admin runtimes require the
native Codex binary and a configured shared HTTPS model provider with an API key;
owner-only login configuration is not necessarily sufficient for this gateway.
See [multi-user server setup](docs/multi-user-server.md).

Non-admin containers have **no general network access**. Their model requests
use the provider gateway, but shell commands cannot download dependencies or
reach the host network. The administrator's runtime can execute commands on
the host under its Linux account, so protect administrator access accordingly.

## Build the Android app

The Gradle wrapper is included. Install JDK 17 and Android SDK 35, then configure
your local paths in a Bash shell:

```bash
export JAVA_HOME="/absolute/path/to/jdk-17"
export ANDROID_HOME="/absolute/path/to/android-sdk"
export CODEX_GOOGLE_CDN=0
source scripts/local-env.sh

# First clone only: create your own development signing key if none exists.
mkdir -p .private/android
if [ ! -f "$CODEX_ANDROID_KEYSTORE" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair \
    -keystore "$CODEX_ANDROID_KEYSTORE" -storepass android \
    -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 \
    -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
fi

./scripts/build-local.sh
```

The default build creates the React Native Android and browser release. It requires Node.js 22, the project Android toolchain, and the Flutter SDK for compiling and testing the shared Dart session controller. Place the SDK under `.downloads/flutter-sdk` or set `CODEX_FLUTTER_BIN` to its executable.

The signed APK is `artifacts/custom-codex-react-native.apk`. Browser files are in `react_native/build/web/`, and the Android discovery manifest is in `artifacts/web-apk-updates/`. Use `./scripts/build-local.sh --legacy-android` for the separate Codex Remote package.

Both variants currently use the development signing configuration for
sideloading. Configure your own private release signing setup before distributing
a production build. Keep that signing key across releases: a differently signed
APK cannot update an installed copy in place. Signing keys, credentials, caches,
and build outputs must remain outside version control.

The deployment helpers `deploy-backend.sh` and `deploy-app-updates.sh` currently
target the maintainer's environment. **Adapt and inspect them before using them
for your own server.** Historical deployment documents also contain
maintainer-specific paths and addresses; they are not shared public endpoints.

## Development and contributing

Issues and pull requests are welcome at
[nulltogeek/custom-codex](https://github.com/nulltogeek/custom-codex).
Start from `main`, keep changes focused, and describe the problem, resulting
behavior, and checks you ran. Do not include credentials, account records,
private chat history, or signing keys in reports or commits.

```text
react_native/  Shared React Native UI, Android host and browser build
app/        Legacy Codex Remote app and Android tests
bridge/     HTTP/WebSocket adapter, account isolation, and Node.js tests
scripts/    Build, verification, and deployment helpers
docs/       Feature guides, architecture, release notes, and verification records
```

Use `./scripts/build-local.sh` for the full local checks. Changes to the runtime
protocol or account isolation may also need the disposable integration fixtures
in `scripts/verify-multiuser-*.mjs`; those require Codex and Docker. Read the
fixtures before running them and select your own runtime path. Do not run live
verification or restart a production backend while users have active work.

By contributing, you agree to license your contributions under this project's
MIT license. Preserve existing third-party attribution and license notices.

## Documentation

- [Android and web Flutter migration plan](docs/flutter-android/README.md)
- [Architecture and compatibility](docs/architecture.md)
- [Standalone server](docs/standalone-server.md)
- [Multi-user accounts and isolation](docs/multi-user-server.md)
- [Project navigation](docs/project-chat-navigation.md)
- [Project files and editor](docs/project-files.md)
- [Interactive questions and typed answers](docs/interactive-questions.md)
- [Message queue](docs/message-queue.md)
- [Images, files, and responsive controls](docs/chat-outputs-and-controls.md)
- [Completion notifications](docs/task-notifications.md)
- [APK update protocol](docs/in-app-updates.md)
- [Release notes](docs/release-notes/)

## License

Original Custom Codex code and documentation are available under the
[MIT License](LICENSE). Third-party components retain their own licenses;
see [third-party notices](THIRD_PARTY_NOTICES.md). The license does not grant
access to OpenAI services or change the terms of separately installed software.

## Continue chats in a running Codex Desktop

The optional [Desktop companion](docs/desktop-companion.md) connects the browser and Android UI to the same local Desktop chats, projects and working status. Standalone remains the default.
