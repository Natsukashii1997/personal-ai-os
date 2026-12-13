#!/bin/bash
# 工作台开机自启（launchd）：install | uninstall | status
# install 把 ops/ 下的模板填好路径写进 ~/Library/LaunchAgents/ 并装上（重复 install 会先卸再装），
# 装完等到 launchd 显示在跑、127.0.0.1:4317 能打开页面才算成功；uninstall 卸下并删掉 plist；
# status 看是否装上、是否在跑、端口通不通（都正常退出 0，否则 1）。
# 地址固定 127.0.0.1:4317（施工方案第 6 节「固定地址」）。
# 测试用环境变量换掉外部命令和目录：WORKBENCH_LAUNCHCTL、WORKBENCH_PLUTIL、WORKBENCH_CURL、
# WORKBENCH_LSOF、WORKBENCH_LAUNCH_AGENTS_DIR、WORKBENCH_LOG_DIR、WORKBENCH_NODE、WORKBENCH_T3、WORKBENCH_WAIT_STEP、WORKBENCH_WAIT_TRIES。
# 注意：macOS 自带 bash 3.2 在 UTF-8 下会把紧跟变量名的中文标点读进变量名，变量一律写成 ${NAME}。
set -euo pipefail
shopt -u patsub_replacement 2>/dev/null || true  # bash 5.2 起替换串里的 & 代表匹配到的原文，关掉

LABEL=cn.personal-ai-os.workbench
PORT=4317
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="${REPO}/ops/${LABEL}.plist"
LAUNCHCTL="${WORKBENCH_LAUNCHCTL:-launchctl}"
PLUTIL="${WORKBENCH_PLUTIL-$(command -v plutil || true)}"
CURL="${WORKBENCH_CURL:-curl}"
LSOF="${WORKBENCH_LSOF:-lsof}"
AGENTS_DIR="${WORKBENCH_LAUNCH_AGENTS_DIR:-${HOME}/Library/LaunchAgents}"
LOG_DIR="${WORKBENCH_LOG_DIR:-${HOME}/Library/Application Support/personal-ai-os/logs}"
NODE="${WORKBENCH_NODE:-$(command -v node || true)}"
T3="${WORKBENCH_T3:-$(command -v t3 || true)}"
STEP="${WORKBENCH_WAIT_STEP:-0.5}"
TRIES="${WORKBENCH_WAIT_TRIES:-60}"
PLIST="${AGENTS_DIR}/${LABEL}.plist"
SERVICE="gui/$(id -u)/${LABEL}"
URL="http://127.0.0.1:${PORT}/"
PAGE_MARK="Personal AI OS — 新建"

die() { echo "错误：$*" >&2; exit 1; }

# launchctl print 只调一次，结果放进 SVC_OUT：0 = 装着，113 = 没有这个服务；别的退出码是查询本身出错，不能当成没装
SVC_OUT=""
query() {
  local code=0
  SVC_OUT="$("${LAUNCHCTL}" print "${SERVICE}" 2>/dev/null)" || code=$?
  case "${code}" in
    0) return 0 ;;
    113) SVC_OUT=""; return 1 ;;
    *) die "launchctl print 查询出错（退出码 ${code}），先不动 ${PLIST}" ;;
  esac
}
loaded() { query; }
svc_field() { printf '%s\n' "${SVC_OUT}" | awk -F' = ' -v k="$1" '$1 ~ "^[[:space:]]*"k"$" {print $2; exit}'; }

# 页面要是工作台自己的（<title> 对得上），回环地址强制直连（终端代理会把没监听的端口回成 502，G-19）。
# 先把整页读完再比对：管道里 grep -q 提前退出会让 curl 收到 SIGPIPE，pipefail 下把正常页面判成失败
page_ok() {
  local body
  body="$("${CURL}" -sf --noproxy '*' --max-time 3 "${URL}" 2>/dev/null)" || return 1
  # 只看 <head> 里的标题（标签名不分大小写；正文、脚本里出现同样字样不算）
  local lower head title
  lower="$(printf '%s' "${body}" | LC_ALL=C tr 'A-Z' 'a-z')"
  [[ "${lower}" == *"</head>"* ]] || return 1
  head="${lower%%</head>*}"
  [[ "${head}" == *"<title>"* ]] || return 1
  title="${head#*<title>}"
  title="${title%%</title>*}"
  [ "${title}" = "$(printf '%s' "${PAGE_MARK}" | LC_ALL=C tr 'A-Z' 'a-z')" ]
}

# 4317 上监听的进程得是 launchd 这个任务的进程，不能是别的（比如预览服务）占着端口
listener_is_ours() {
  local pid
  pid="$(svc_field pid)"
  [ -n "${pid}" ] && "${LSOF}" -nP -iTCP:"${PORT}" -sTCP:LISTEN -t 2>/dev/null | grep -qx "${pid}"
}

# bootout 是异步的：等它真卸完再往下（全局坑 G-18）。
# 等满之后再查最后一次：服务可能正好在最后一次等待里卸完，仍查得到才算超时；查询出错照样由 query 报错
unload() {
  loaded || return 0
  "${LAUNCHCTL}" bootout "${SERVICE}" >/dev/null 2>&1 || true
  for _ in $(seq 1 "${TRIES}"); do loaded || return 0; sleep "${STEP}"; done
  loaded || return 0
  die "卸载 ${LABEL} 超时，launchctl print 仍查得到"
}

xml_escape() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "${s}"; }

render() {
  [ -n "${NODE}" ] || die "找不到 node，用 WORKBENCH_NODE 指定 node 的绝对路径"
  case "${NODE}" in /*) ;; *) die "node 要用绝对路径：${NODE}" ;; esac
  local path_value
  path_value="$(dirname "${NODE}"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
  [ -n "${T3}" ] && path_value="$(dirname "${T3}"):${path_value}"
  local out
  out="$(cat "${TEMPLATE}")"
  out="${out//\{\{REPO\}\}/$(xml_escape "${REPO}")}"
  out="${out//\{\{NODE\}\}/$(xml_escape "${NODE}")}"
  out="${out//\{\{PATH\}\}/$(xml_escape "${path_value}")}"
  out="${out//\{\{PORT\}\}/${PORT}}"
  out="${out//\{\{LOG_DIR\}\}/$(xml_escape "${LOG_DIR}")}"
  out="${out//\{\{HTTPS_PROXY\}\}/$(xml_escape "${HTTPS_PROXY:-${https_proxy:-}}")}"
  out="${out//\{\{HTTP_PROXY\}\}/$(xml_escape "${HTTP_PROXY:-${http_proxy:-}}")}"
  out="${out//\{\{NO_PROXY\}\}/$(xml_escape "${NO_PROXY:-${no_proxy:-localhost,127.0.0.1,::1}}")}"
  printf '%s\n' "${out}"
}

install() {
  mkdir -p "${AGENTS_DIR}" "${LOG_DIR}"
  local tmp="${PLIST}.tmp.$$"
  render > "${tmp}"
  if [ -n "${PLUTIL}" ]; then
    "${PLUTIL}" -lint "${tmp}" >/dev/null || { rm -f "${tmp}"; die "生成的 plist 没过 plutil -lint"; }
  fi
  unload
  mv "${tmp}" "${PLIST}"
  local ok=""
  for _ in 1 2 3; do
    if "${LAUNCHCTL}" bootstrap "gui/$(id -u)" "${PLIST}" >/dev/null 2>&1; then ok=1; break; fi
    sleep "${STEP}"
  done
  [ -n "${ok}" ] || die "bootstrap 三次都失败；plist 已写到 ${PLIST}，可手动执行：launchctl bootstrap gui/$(id -u) \"${PLIST}\""
  # 装上不等于能用：等到 launchd 显示在跑、页面能打开
  for _ in $(seq 1 "${TRIES}"); do
    if loaded && [ "$(svc_field state)" = "running" ] && listener_is_ours && page_ok; then
      echo "已装上 ${LABEL}（${PLIST}，进程 $(svc_field pid)），工作台 ${URL} 能打开；日志 ${LOG_DIR}/workbench.log"
      return 0
    fi
    sleep "${STEP}"
  done
  die "已装上 ${LABEL}，但没等到它在跑、自己监听 ${PORT} 且页面能打开（端口可能被别的程序占着：lsof -nP -iTCP:${PORT} -sTCP:LISTEN）；看日志 ${LOG_DIR}/workbench.log"
}

uninstall() {
  unload
  rm -f "${PLIST}"
  echo "已卸下 ${LABEL}"
}

status() {
  local bad=0
  if loaded; then
    local state
    state="$(svc_field state)"
    echo "launchd：已装上，状态 ${state:-未知}，进程 $(svc_field pid)"
    [ "${state}" = "running" ] || bad=1
    if listener_is_ours; then echo "端口：${PORT} 由这个任务监听"; else echo "端口：${PORT} 不是这个任务在监听"; bad=1; fi
  else
    echo "launchd：没装上"
    bad=1
  fi
  if page_ok; then
    echo "页面：${URL} 是工作台"
  else
    echo "页面：${URL} 打不开或不是工作台"
    bad=1
  fi
  return "${bad}"
}

case "${1:-}" in
  install) install ;;
  uninstall) uninstall ;;
  status) status ;;
  *) echo "用法：$0 install|uninstall|status" >&2; exit 2 ;;
esac
