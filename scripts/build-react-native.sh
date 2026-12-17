#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/local-env.sh"
cd "$task_project"
client="$task_project/react_native"
assets="$client/build/android"
mkdir -p "$assets" artifacts
flutter="${CODEX_FLUTTER_BIN:-$task_project/.downloads/flutter-sdk/bin/flutter}"
(cd flutter_client
 export PUB_HOSTED_URL="${PUB_HOSTED_URL:-https://pub.flutter-io.cn}"
 "$flutter" pub get --offline --enforce-lockfile || "$flutter" pub get --enforce-lockfile
 "$flutter" test --no-pub test/chat_history_test.dart test/send_flow_test.dart test/project_chat_test.dart test/question_answers_test.dart
)
dart="$(dirname "$flutter")/cache/dart-sdk/bin/dart"
"$dart" compile js --csp --packages=flutter_client/.dart_tool/package_config.json -O2 --no-source-maps \
  -o "$assets/session.js" react_native/engine/session.dart
rm -f -- "$assets/session.js.deps"
cp react_native/engine/{session.html,runtime.js,voice.js,dictation.js} flutter_client/web/file_actions.js "$assets/"
(cd "$client" && npm ci --no-fund --no-audit && npm run bundle:web && npm run bundle:android)
# Compile with the exact Hermes shipped by this React Native package.
"$client/node_modules/react-native/sdks/hermesc/linux64-bin/hermesc" -O -emit-binary \
  -out "$client/build/index.hbc" "$assets/index.android.bundle" 2>"$client/build/hermes.log" || { tail -c 2000 "$client/build/hermes.log" >&2; exit 1; }
mv "$client/build/index.hbc" "$assets/index.android.bundle"
gradle_args=()
if [[ "$CODEX_GOOGLE_CDN" == 1 ]]; then gradle_args+=(-PcodexGoogleCdn=true); fi
./gradlew "${gradle_args[@]}" :reactNativeApk:testDebugUnitTest :reactNativeApk:lintRelease :reactNativeApk:assembleDebug :reactNativeApk:assembleRelease
cp "$client/android/build/outputs/apk/release/reactNativeApk-release.apk" artifacts/custom-codex-react-native.apk
node scripts/publish-app-update.mjs docs/release-notes/0.13.65.txt --react-native
