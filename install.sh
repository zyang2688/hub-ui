#!/bin/sh
# 安装 Hub UI。在下载好的文件夹里运行 ./install.sh，或者直接：
#   curl -fsSL https://raw.githubusercontent.com/zyang2688/hub-ui/main/install.sh | sh
# 想登录后自动启动，加 --autostart（管道的写法是 … | sh -s -- --autostart）。
# 只写这几个地方：程序文件夹（默认 ~/.local/share/hub-ui）、~/.local/bin/hub-ui、~/.hub-ui。不用 sudo。
set -eu

REPO=${HUB_UI_REPO:-https://github.com/zyang2688/hub-ui.git}
TARGET=${HUB_UI_HOME:-$HOME/.local/share/hub-ui}
AUTOSTART=

for arg in "$@"; do
  case "$arg" in
    --autostart) AUTOSTART=1 ;;
    *) echo "不认识的参数：$arg" >&2; exit 1 ;;
  esac
done

die() { echo "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin|Linux) ;;
  *) die "只支持 macOS 和 Linux。" ;;
esac

command -v node >/dev/null 2>&1 || die "没找到 Node。请先安装 Node 22.15 或更新的版本：https://nodejs.org"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 15) ? 0 : 1)' \
  || die "Hub UI 需要 Node 22.15 或更新的版本，现在是 $(node -v)。"
command -v npm >/dev/null 2>&1 || die "没找到 npm，它通常和 Node 一起安装。"

# 在下载好的文件夹里运行就装这一份，否则下载一份
here=
case "$0" in
  *install.sh) here=$(cd "$(dirname "$0")" && pwd -P) ;;
esac
if [ -n "$here" ] && [ -f "$here/launcher.mjs" ]; then
  TARGET=$here
else
  command -v git >/dev/null 2>&1 || die "没找到 git，请先安装。"
  if [ -d "$TARGET/.git" ]; then
    echo "已经下载过，更新 $TARGET"
    git -C "$TARGET" pull --ff-only
  else
    [ ! -e "$TARGET" ] || die "$TARGET 已经存在，但不是 Hub UI。用环境变量 HUB_UI_HOME 换一个位置。"
    echo "下载到 $TARGET"
    git clone --depth 1 "$REPO" "$TARGET"
  fi
fi

echo "安装依赖（包括 CloudCLI，大约 1.3 GB，要几分钟）"
(cd "$TARGET" && npm ci --no-audit --no-fund)

mkdir -p "$HOME/.local/bin"
link="$HOME/.local/bin/hub-ui"
if [ -e "$link" ] && [ ! -L "$link" ]; then
  die "$link 已经存在，而且不是这里装的，没有覆盖它。可以直接运行 $TARGET/scripts/hub-ui.mjs"
fi
ln -sf "$TARGET/scripts/hub-ui.mjs" "$link"

echo
node "$TARGET/scripts/hub-ui.mjs" doctor || { echo; echo "上面打 ✗ 的处理好以后再启动。"; exit 1; }
echo

case ":$PATH:" in
  *":$HOME/.local/bin:"*) cmd=hub-ui ;;
  *) cmd="$link"; echo "提示：~/.local/bin 不在 PATH 里，下面用完整路径。" ;;
esac
if [ -n "$AUTOSTART" ]; then
  node "$TARGET/scripts/hub-ui.mjs" autostart on
else
  echo "装好了。运行 $cmd start，然后打开 http://localhost:4320"
  echo "想登录后自动启动：$cmd autostart on"
fi
