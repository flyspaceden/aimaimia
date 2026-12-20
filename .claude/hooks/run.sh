#!/bin/sh
# 钩子入口：sh .claude/hooks/run.sh <脚本名>。找不到脚本或 node 时直接放行（退出 0）。
# 桌面应用启动钩子时 PATH 可能很短：补上 gh、git 常见目录，并优先用 nvm 里版本最新的 node
# （Expo、Vite 需要 Node 20.19+，系统自带的旧 node 会让检查误报）。
dir=$(cd "$(dirname "$0")" && pwd)
script="$dir/$1"
[ -f "$script" ] || exit 0
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
newest=$(ls -d "$HOME"/.nvm/versions/node/v*/bin 2>/dev/null | sed 's|.*/v\([0-9.]*\)/bin$|\1 &|' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 | cut -d' ' -f2)
[ -n "$newest" ] && [ -x "$newest/node" ] && PATH="$newest:$PATH"
export PATH
command -v node >/dev/null 2>&1 || exit 0
exec node "$script"
