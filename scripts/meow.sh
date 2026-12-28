#!/bin/sh
# herdr는 로그인 셸 없이 명령을 실행하므로, 흔한 설치 위치에서 node를 직접 찾는다.
here=$(cd "$(dirname "$0")/.." && pwd)
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$HOME/.local/share/mise/shims:$HOME/.asdf/shims"
node=$(command -v node)
if [ -z "$node" ]; then
  for candidate in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node "$HOME/Library/Application Support/fnm/node-versions/"*/installation/bin/node; do
    [ -x "$candidate" ] && node=$candidate
  done
fi
if [ -z "$node" ]; then
  echo "node를 찾지 못했습니다. Node 20 이상을 설치해 주세요." >&2
  exit 1
fi
exec "$node" "$here/bin/meow.mjs" "$@"
