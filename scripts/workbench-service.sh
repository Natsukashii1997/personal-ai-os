#!/bin/bash
# 工作台开机自启（launchd）：install | uninstall | status
# install 把 ops/ 下的模板填好路径写进 ~/Library/LaunchAgents/ 并装上（重复 install 会先卸再装）；
# uninstall 卸下并删掉 plist；status 看是否装上、是否在跑、端口通不通（都正常退出 0，否则 1）。
# 测试用环境变量换掉外部命令和目录：WORKBENCH_LAUNCHCTL、WORKBENCH_PLUTIL、WORKBENCH_CURL、
# WORKBENCH_LAUNCH_AGENTS_DIR、WORKBENCH_LOG_DIR、WORKBENCH_NODE、WORKBENCH_T3、WORKBENCH_WAIT_STEP。
set -euo pipefail
shopt -u patsub_replacement 2>/dev/null || true  # bash 5.2 起替换串里的 & 代表匹配到的原文，关掉

LABEL=cn.personal-ai-os.workbench
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="$REPO/ops/$LABEL.plist"
LAUNCHCTL="${WORKBENCH_LAUNCHCTL:-launchctl}"
PLUTIL="${WORKBENCH_PLUTIL-$(command -v plutil || true)}"
CURL="${WORKBENCH_CURL:-curl}"
AGENTS_DIR="${WORKBENCH_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
LOG_DIR="${WORKBENCH_LOG_DIR:-$HOME/Library/Application Support/personal-ai-os/logs}"
NODE="${WORKBENCH_NODE:-$(command -v node || true)}"
T3="${WORKBENCH_T3:-$(command -v t3 || true)}"
PORT="${WORKBENCH_PORT:-4317}"
STEP="${WORKBENCH_WAIT_STEP:-0.5}"
PLIST="$AGENTS_DIR/$LABEL.plist"
SERVICE="gui/$(id -u)/$LABEL"

die() { echo "错误：$*" >&2; exit 1; }
loaded() { "$LAUNCHCTL" print "$SERVICE" >/dev/null 2>&1; }

# bootout 是异步的：等它真卸完再往下（全局坑 G-18），最多等 20 次
unload() {
  loaded || return 0
  "$LAUNCHCTL" bootout "$SERVICE" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do loaded || return 0; sleep "$STEP"; done
  die "卸载 $LABEL 超时，launchctl print 仍查得到"
}

xml_escape() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "$s"; }

render() {
  [ -n "$NODE" ] || die "找不到 node，用 WORKBENCH_NODE 指定 node 的绝对路径"
  case "$NODE" in /*) ;; *) die "node 要用绝对路径：$NODE" ;; esac
  local path_value
  path_value="$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
  [ -n "$T3" ] && path_value="$(dirname "$T3"):$path_value"
  local out
  out="$(cat "$TEMPLATE")"
  out="${out//\{\{REPO\}\}/$(xml_escape "$REPO")}"
  out="${out//\{\{NODE\}\}/$(xml_escape "$NODE")}"
  out="${out//\{\{PATH\}\}/$(xml_escape "$path_value")}"
  out="${out//\{\{PORT\}\}/$PORT}"
  out="${out//\{\{LOG_DIR\}\}/$(xml_escape "$LOG_DIR")}"
  out="${out//\{\{HTTPS_PROXY\}\}/$(xml_escape "${HTTPS_PROXY:-${https_proxy:-}}")}"
  out="${out//\{\{HTTP_PROXY\}\}/$(xml_escape "${HTTP_PROXY:-${http_proxy:-}}")}"
  out="${out//\{\{NO_PROXY\}\}/$(xml_escape "${NO_PROXY:-${no_proxy:-localhost,127.0.0.1,::1}}")}"
  printf '%s\n' "$out"
}

install() {
  mkdir -p "$AGENTS_DIR" "$LOG_DIR"
  local tmp="$PLIST.tmp.$$"
  render > "$tmp"
  if [ -n "$PLUTIL" ]; then
    "$PLUTIL" -lint "$tmp" >/dev/null || { rm -f "$tmp"; die "生成的 plist 没过 plutil -lint"; }
  fi
  mv "$tmp" "$PLIST"
  unload
  local ok=""
  for _ in 1 2 3; do
    if "$LAUNCHCTL" bootstrap "gui/$(id -u)" "$PLIST" >/dev/null 2>&1; then ok=1; break; fi
    sleep "$STEP"
  done
  [ -n "$ok" ] || die "bootstrap 三次都失败；plist 已写到 $PLIST，可手动执行：launchctl bootstrap gui/$(id -u) \"$PLIST\""
  loaded || die "bootstrap 后 launchctl print 查不到 $LABEL"
  echo "已装上 $LABEL：$PLIST；日志 $LOG_DIR/workbench.log；地址 http://127.0.0.1:$PORT"
}

uninstall() {
  unload
  rm -f "$PLIST"
  echo "已卸下 $LABEL"
}

status() {
  local bad=0
  if loaded; then
    local state
    state="$("$LAUNCHCTL" print "$SERVICE" 2>/dev/null | awk -F' = ' '/^[[:space:]]*state = /{print $2; exit}')"
    echo "launchd：已装上，状态 ${state:-未知}"
    [ "$state" = "running" ] || bad=1
  else
    echo "launchd：没装上"
    bad=1
  fi
  if "$CURL" -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" ; then
    echo "端口：http://127.0.0.1:$PORT 通"
  else
    echo "端口：http://127.0.0.1:$PORT 不通"
    bad=1
  fi
  return "$bad"
}

case "${1:-}" in
  install) install ;;
  uninstall) uninstall ;;
  status) status ;;
  *) echo "用法：$0 install|uninstall|status" >&2; exit 2 ;;
esac
