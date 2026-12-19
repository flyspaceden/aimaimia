#!/bin/sh
# 钩子入口：sh .claude/hooks/run.sh <脚本名>。找不到脚本或 node 时直接放行（退出 0）。
# 桌面应用启动钩子时 PATH 里可能没有 nvm 装的 node，所以先补上。
dir=$(cd "$(dirname "$0")" && pwd)
script="$dir/$1"
[ -f "$script" ] || exit 0
if ! command -v node >/dev/null 2>&1; then
  for d in "$HOME"/.nvm/versions/node/*/bin /opt/homebrew/bin /usr/local/bin; do
    [ -x "$d/node" ] && found="$d"
  done
  [ -n "$found" ] && PATH="$found:$PATH"
fi
command -v node >/dev/null 2>&1 || exit 0
exec node "$script"
