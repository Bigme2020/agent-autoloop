#!/bin/bash
set -euo pipefail

if [[ $# != 3 || $1 != /* || $3 != /*.app ]]; then
  echo '用法：bash install-desktop.sh <数据目录绝对路径> <端口> <应用绝对路径.app>' >&2
  exit 2
fi
if [[ -e $3 || -L $3 ]]; then
  echo '应用路径已存在，请指定一个新路径。' >&2
  exit 2
fi
source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
contents="$build_dir/Dashboard.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources" "$build_dir/Dashboard.iconset"
/usr/bin/swiftc -parse-as-library -O "$source_dir/desktop-launcher.swift" -o "$contents/MacOS/LaunchDashboard"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=''
    if [[ $scale == 2 ]]; then suffix='@2x'; fi
    pixels=$((size * scale))
    rsvg-convert --width "$pixels" --height "$pixels" "$source_dir/favicon.svg" \
      --output "$build_dir/Dashboard.iconset/icon_${size}x${size}${suffix}.png"
  done
done
/usr/bin/iconutil -c icns "$build_dir/Dashboard.iconset" -o "$contents/Resources/Dashboard.icns"
plist="$contents/Info.plist"
/usr/bin/plutil -create xml1 "$plist"
/usr/bin/plutil -insert CFBundleIdentifier -string 'local.agent-autoloop.dashboard-launcher' "$plist"
/usr/bin/plutil -insert CFBundleName -string '事项工作台' "$plist"
/usr/bin/plutil -insert CFBundlePackageType -string 'APPL' "$plist"
/usr/bin/plutil -insert CFBundleExecutable -string 'LaunchDashboard' "$plist"
/usr/bin/plutil -insert CFBundleIconFile -string 'Dashboard.icns' "$plist"
/usr/bin/plutil -insert CFBundleVersion -string '1' "$plist"
/usr/bin/plutil -insert LSUIElement -bool YES "$plist"
/usr/bin/plutil -insert DashboardDataDirectory -string "$1" "$plist"
/usr/bin/plutil -insert DashboardPort -integer "$2" "$plist"
/usr/bin/codesign --force --sign - "$build_dir/Dashboard.app"
mv -n "$build_dir/Dashboard.app" "$3"
test ! -e "$build_dir/Dashboard.app"
