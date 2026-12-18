#!/bin/bash
# 编译「NXT AIOS.app」（原生窗口壳，加载本机工作台 127.0.0.1:4317），装到 ~/Applications。
#   bash scripts/build-mac-app.sh
# 图标用 docs/DECIDED.md 2026-12-18 锁定的「③ 建筑蓝图」：docs/design/app-icon/paios-icon-blueprint.icns，原样打包不改。
# 服务优先用 launchd 常驻任务（scripts/workbench-service.sh install）；没装时应用自己用 NXTNode 拉起 workbench/server.mjs。
# 可用环境变量覆盖（验证时用）：NXT_URL（默认 http://127.0.0.1:4317/）、NXT_APP_DIR（默认 ~/Applications）、NXT_NODE、NXT_SWIFTC、NXT_LABEL
# 注意：macOS 自带 bash 3.2 在 UTF-8 下会把紧跟变量名的中文标点读进变量名，变量一律写成 ${NAME}。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NAME="NXT AIOS"
URL="${NXT_URL:-http://127.0.0.1:4317/}"
DEST="${NXT_APP_DIR:-${HOME}/Applications}"
APP="${DEST}/${NAME}.app"
ICON="${ROOT}/docs/design/app-icon/paios-icon-blueprint.icns"
SWIFT="${ROOT}/desktop/macos/NXTAIOS.swift"
SWIFTC="${NXT_SWIFTC:-swiftc}"
LABEL="${NXT_LABEL:-cn.personal-ai-os.workbench}"

die() { echo "错误：$*" >&2; exit 1; }

# node 与 launchd 常驻任务用同一个（ops/ 模板装出来的 ProgramArguments 第一项），没装 launchd 时取 PATH 里的
NODE="${NXT_NODE:-}"
if [ -z "${NODE}" ] && [ -f "${HOME}/Library/LaunchAgents/${LABEL}.plist" ]; then
  NODE="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "${HOME}/Library/LaunchAgents/${LABEL}.plist" 2>/dev/null || true)"
fi
[ -n "${NODE}" ] || NODE="$(command -v node || true)"
[ -n "${NODE}" ] || die "找不到 node，用 NXT_NODE 指定 node 的绝对路径"
case "${NODE}" in /*) ;; *) die "node 要用绝对路径：${NODE}" ;; esac
[ -f "${ICON}" ] || die "找不到定稿图标 ${ICON}"

# 服务端要调 t3、gh：把它们所在目录放进 PATH
PATH_VALUE="$(dirname "${NODE}")"
for tool in t3 gh; do
  p="$(command -v "${tool}" || true)"
  [ -n "${p}" ] && PATH_VALUE="${PATH_VALUE}:$(dirname "${p}")"
done
PATH_VALUE="${PATH_VALUE}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

xml_escape() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "${s}"; }

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
BUNDLE="${WORK}/${NAME}.app"
mkdir -p "${BUNDLE}/Contents/MacOS" "${BUNDLE}/Contents/Resources"
"${SWIFTC}" -O -o "${BUNDLE}/Contents/MacOS/NXTAIOS" "${SWIFT}"
cp "${ICON}" "${BUNDLE}/Contents/Resources/AppIcon.icns"

cat > "${BUNDLE}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundleDisplayName</key><string>${NAME}</string>
  <key>CFBundleIdentifier</key><string>cn.personal-ai-os.app</string>
  <key>CFBundleExecutable</key><string>NXTAIOS</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>$(git -C "${ROOT}" rev-parse --short HEAD 2>/dev/null || echo dev)</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NXTURL</key><string>$(xml_escape "${URL}")</string>
  <key>NXTLabel</key><string>${LABEL}</string>
  <key>NXTServer</key><string>$(xml_escape "${ROOT}/workbench/server.mjs")</string>
  <key>NXTNode</key><string>$(xml_escape "${NODE}")</string>
  <key>NXTPath</key><string>$(xml_escape "${PATH_VALUE}")</string>
</dict>
</plist>
EOF
plutil -lint "${BUNDLE}/Contents/Info.plist" >/dev/null || die "生成的 Info.plist 没过 plutil -lint"
codesign --force --sign - "${BUNDLE}" >/dev/null 2>&1 || die "本机签名失败"

mkdir -p "${DEST}"
rm -rf "${APP}"
mv "${BUNDLE}" "${APP}"
touch "${APP}"   # 让访达和程序坞刷新图标
echo "已生成 ${APP}（加载 ${URL}，node ${NODE}）"
