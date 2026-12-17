#!/usr/bin/env bash
# Switch the static workspace and its signed Android download in one rename.
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/local-env.sh"
cd "$task_project"
target=nulltogeek@192.168.1.7
web=/home/nulltogeek/Desktop/nulltogeek/custom-codex/artifacts/web
feed=artifacts/web-apk-updates
site=react_native/build/web
origin=https://codex.geeksun.ir
case "${1:---preview}" in --preview|--apply) ;; *) echo 'Use --preview or --apply' >&2; exit 2;; esac
node scripts/publish-app-update.mjs docs/release-notes/0.13.64.txt --react-native
digest=$(node -p "require('./$feed/web.json').sha256")
bundle=$(sed -nE 's|.*src="/(workspace-[A-Z0-9]+\.js)".*|\1|p' "$site/index.html")
[[ "$bundle" =~ ^workspace-[A-Z0-9]+\.js$ ]]
assets=(index.html favicon.ico codex-mark.png dictation.js voice.js runtime.js session.js file_actions.js "$bundle")
for clip in react_native/media/voice-previews/*.mp3; do assets+=("voice-previews/${clip##*/}"); done
for asset in "${assets[@]}"; do test -s "$site/$asset"; done
if [[ "${1:---preview}" == --preview ]]; then
  echo "Ready to publish $bundle and $digest.apk to $origin."
  exit 0
fi
stage=$(ssh -o BatchMode=yes "$target" "mktemp -d '$web/releases/react-native-XXXXXXXX'")
[[ "$stage" =~ /releases/react-native-[a-zA-Z0-9]+$ ]]
(cd "$site" && rsync -a --relative --checksum "${assets[@]}" "$target:$stage/")
ssh "$target" "mkdir '$stage/downloads'"
rsync -a --checksum "$feed/$digest.apk" "$feed/web.json" "$target:$stage/downloads/"
# Validate the complete release on the host before activating it.
(cd "$site" && sha256sum "${assets[@]}") | ssh "$target" "cd '$stage' && sha256sum -c -"
previous=$(ssh "$target" python3 - "$web" "$stage" "$digest" <<'PY'
import fcntl, hashlib, json, os, re, sys
from pathlib import Path
web, stage = map(Path, sys.argv[1:3])
digest = sys.argv[3]
assert stage.parent == web / 'releases' and re.fullmatch('[a-f0-9]{64}', digest)
with (web / '.apk-publish.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    previous = (web / 'current').resolve(strict=True)
    assert previous.parent == stage.parent
    dest = stage / 'downloads'
    old = json.loads((previous / 'downloads/web.json').read_text())
    new = json.loads((dest / 'web.json').read_text())
    assert new['applicationId'] == old['applicationId'] == 'dev.nulltogeek.codexremote.web'
    assert new['signerSha256'] == old['signerSha256']
    assert new['versionCode'] > old['versionCode'] or (new['versionCode'] == old['versionCode'] and digest == old['sha256'])
    apk = dest / (digest + '.apk')
    assert apk.stat().st_size == new['size'] and hashlib.sha256(apk.read_bytes()).hexdigest() == new['sha256'] == digest
    for prior in (previous / 'downloads').iterdir():
        if prior.name != 'web.json' and not (dest / prior.name).exists() and prior.is_file() and not prior.is_symlink():
            os.link(prior, dest / prior.name)
    link = web / (stage.name + '.pending')
    link.symlink_to(stage.relative_to(web))
    os.replace(link, web / 'current')
    print(previous)
PY
)
rollback() {
  ssh "$target" python3 - "$web" "$stage" "$previous" <<'PY'
import fcntl, os, sys
from pathlib import Path
web, stage, previous = map(Path, sys.argv[1:])
with (web / '.apk-publish.lock').open('a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    if (web / 'current').resolve() == stage:
        link = web / (stage.name + '.rollback')
        link.symlink_to(previous.relative_to(web))
        os.replace(link, web / 'current')
PY
}
trap rollback ERR
get() { curl --noproxy '*' -fsS --retry 2 --max-time 150 "$origin/$1"; }
for asset in "${assets[@]}"; do
  path=$asset; if [[ "$asset" == index.html ]]; then path=''; fi
  get "$path" | cmp - "$site/$asset"
done
get downloads/web.json | cmp - "$feed/web.json"
get "downloads/$digest.apk" | sha256sum | cut -d' ' -f1 | grep -Fxq "$digest"
get healthz >/dev/null
trap - ERR
echo "Verified $origin/downloads/$digest.apk"
