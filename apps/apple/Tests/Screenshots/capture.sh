#!/usr/bin/env bash
# Capture README screenshots of every main screen from a simulator build.
#
#   capture.sh <path/to/TEMPO.app> <output folder>
#
# For each language (zh, en) and appearance (light, dark) the app is installed
# fresh and seeded with demo data, then launched once per screen with
# -TempoInitialTab. (tempo:// links from simctl openurl stop at a system
# "Open in Tempo?" prompt, which covered every shot.) -TempoScreenshotMode
# keeps the update prompt away: the build under test is often older than
# the latest release.
# Output: <out>/<lang>/<appearance>/<screen>.png
set -euo pipefail

APP_PATH="$1"
OUT="$2"
BUNDLE_ID="one.darker.qingxu"
HERE="$(cd "$(dirname "$0")" && pwd)"
SCREENS=(today inbox pomodoro rss settings)
WIDTH="${SCREENSHOT_WIDTH:-590}"

device_name="${SIMULATOR_NAME:-}"
if [[ -z "$device_name" ]]; then
  device_name="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = [d for runtime, items in json.load(sys.stdin)["devices"].items() if "iOS" in runtime for d in items]
names = [d["name"] for d in devices]
for wanted in ("iPhone 17 Pro", "iPhone 16 Pro", "iPhone 17", "iPhone 16"):
    if wanted in names:
        print(wanted); break
else:
    print(next(n for n in names if n.startswith("iPhone")))
')"
fi
echo "Using simulator: $device_name"
xcrun simctl boot "$device_name" 2>/dev/null || true
xcrun simctl bootstatus "$device_name" -b
DEVICE="$device_name"

xcrun simctl status_bar "$DEVICE" override \
  --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100

for lang in zh en; do
  if [[ "$lang" == zh ]]; then languages="(zh-Hans)"; locale="zh_CN"; else languages="(en)"; locale="en_US"; fi
  for appearance in light dark; do
    echo "== $lang / $appearance"
    xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
    xcrun simctl uninstall "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
    xcrun simctl install "$DEVICE" "$APP_PATH"
    data="$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE_ID" data)"
    node "$HERE/seed.mjs" "$lang" "$data/Documents/Qingxu"
    xcrun simctl ui "$DEVICE" appearance "$appearance"

    mkdir -p "$OUT/$lang/$appearance"
    if [[ "${SCREENSHOT_EMPTY:-}" == 1 ]]; then
      # Review only: Today with its calendar dropped over the tasks.
      xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
      xcrun simctl launch "$DEVICE" "$BUNDLE_ID" \
        -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab today \
        -TempoScreenshotMode YES -TempoScreenshotCalendar YES
      sleep 12
      file="$OUT/$lang/$appearance/today-calendar.png"
      xcrun simctl io "$DEVICE" screenshot --type=png "$file"
      sips --resampleWidth "$WIDTH" "$file" >/dev/null
    fi
    for screen in "${SCREENS[@]}"; do
      xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
      xcrun simctl launch "$DEVICE" "$BUNDLE_ID" \
        -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab "$screen" \
        -TempoScreenshotMode YES
      # Launch animation, runtime start and first layout.
      sleep 12
      file="$OUT/$lang/$appearance/$screen.png"
      xcrun simctl io "$DEVICE" screenshot --type=png "$file"
      sips --resampleWidth "$WIDTH" "$file" >/dev/null
    done
  done
done

# SCREENSHOT_EMPTY=1 adds the pages as a new user first sees them, with no
# data at all: <out>/<lang>/<appearance>/empty-<screen>.png. For reviewing
# empty states on a branch; the README shots on main leave it off.
if [[ "${SCREENSHOT_EMPTY:-}" == 1 ]]; then
  for lang in zh en; do
    if [[ "$lang" == zh ]]; then languages="(zh-Hans)"; locale="zh_CN"; else languages="(en)"; locale="en_US"; fi
    for appearance in light dark; do
      echo "== empty $lang / $appearance"
      xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
      xcrun simctl uninstall "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
      xcrun simctl install "$DEVICE" "$APP_PATH"
      xcrun simctl ui "$DEVICE" appearance "$appearance"
      mkdir -p "$OUT/$lang/$appearance"
      for screen in today inbox rss; do
        xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
        xcrun simctl launch "$DEVICE" "$BUNDLE_ID" \
          -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab "$screen" \
          -TempoScreenshotMode YES
        sleep 12
        file="$OUT/$lang/$appearance/empty-$screen.png"
        xcrun simctl io "$DEVICE" screenshot --type=png "$file"
        sips --resampleWidth "$WIDTH" "$file" >/dev/null
      done
    done
  done
fi

xcrun simctl status_bar "$DEVICE" clear
echo "Screenshots written to $OUT"
