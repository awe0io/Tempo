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
# the latest release, and makes the app write tmp/tempo-screenshot-ready
# in its container once the page is on screen, which each shot waits for.
# Output: <out>/<lang>/<appearance>/<screen>.png
set -euo pipefail

pick_device() {
  if [[ -n "${SIMULATOR_NAME:-}" ]]; then echo "$SIMULATOR_NAME"; return; fi
  xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = [d for runtime, items in json.load(sys.stdin)["devices"].items() if "iOS" in runtime for d in items]
names = [d["name"] for d in devices]
for wanted in ("iPhone 17 Pro", "iPhone 16 Pro", "iPhone 17", "iPhone 16"):
    if wanted in names:
        print(wanted); break
else:
    print(next(n for n in names if n.startswith("iPhone")))
'
}

# capture.sh --boot: start booting the simulator and print its name, so CI can
# boot it while the app builds (a first boot can take minutes).
if [[ "${1:-}" == --boot ]]; then
  device_name="$(pick_device)"
  xcrun simctl boot "$device_name" >/dev/null 2>&1 || true
  echo "$device_name"
  exit 0
fi

APP_PATH="$1"
OUT="$2"
BUNDLE_ID="one.darker.qingxu"
HERE="$(cd "$(dirname "$0")" && pwd)"
SCREENS=(today inbox pomodoro rss settings)
WIDTH="${SCREENSHOT_WIDTH:-590}"

device_name="$(pick_device)"
echo "Using simulator: $device_name"
xcrun simctl boot "$device_name" 2>/dev/null || true
xcrun simctl bootstatus "$device_name" -b
DEVICE="$device_name"

xcrun simctl status_bar "$DEVICE" override \
  --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
  --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100

# shoot <file> <launch arguments...>: launch the app fresh and capture the
# page once it is up. A fixed delay was either too long (12s a shot, most of
# the job) or, on a slow first launch, too short and caught the launch
# artwork. The app's ready file says the page is on screen; the shots then
# repeat until two in a row match, so opening animations have settled.
shoot() {
  local file="$1"; shift
  local ready="$CONTAINER/tmp/tempo-screenshot-ready"
  rm -f "$ready"
  xcrun simctl launch --terminate-running-process "$DEVICE" "$BUNDLE_ID" "$@" >/dev/null
  local waited=0
  until [[ -f "$ready" ]]; do
    if (( waited >= 120 )); then
      echo "::warning::$file: the app never said it was ready; capturing after 30s"
      break
    fi
    sleep 0.25
    waited=$((waited + 1))
  done
  sleep 0.8
  xcrun simctl io "$DEVICE" screenshot --type=png "$file" >/dev/null 2>&1
  local frames=1
  while (( frames < 7 )); do
    sleep 0.6
    xcrun simctl io "$DEVICE" screenshot --type=png "$file.next.png" >/dev/null 2>&1
    frames=$((frames + 1))
    if cmp -s "$file" "$file.next.png"; then break; fi
    mv "$file.next.png" "$file"
  done
  rm -f "$file.next.png"
  sips --resampleWidth "$WIDTH" "$file" >/dev/null
  echo "$file ($(( waited / 4 ))s to ready, $frames frames)"
}

# install_fresh: a clean install, so each language and appearance starts
# from its own seed (or, for the empty pages, from nothing).
install_fresh() {
  xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
  xcrun simctl uninstall "$DEVICE" "$BUNDLE_ID" 2>/dev/null || true
  xcrun simctl install "$DEVICE" "$APP_PATH"
  CONTAINER="$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE_ID" data)"
}

for lang in zh en; do
  if [[ "$lang" == zh ]]; then languages="(zh-Hans)"; locale="zh_CN"; else languages="(en)"; locale="en_US"; fi
  for appearance in light dark; do
    echo "== $lang / $appearance"
    install_fresh
    node "$HERE/seed.mjs" "$lang" "$CONTAINER/Documents/Qingxu"
    xcrun simctl ui "$DEVICE" appearance "$appearance"

    mkdir -p "$OUT/$lang/$appearance"
    if [[ "${SCREENSHOT_EMPTY:-}" == 1 ]]; then
      # Review only: Today with its calendar dropped over the tasks.
      shoot "$OUT/$lang/$appearance/today-calendar.png" \
        -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab today \
        -TempoScreenshotMode YES -TempoScreenshotCalendar YES
    fi
    for screen in "${SCREENS[@]}"; do
      shoot "$OUT/$lang/$appearance/$screen.png" \
        -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab "$screen" \
        -TempoScreenshotMode YES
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
      install_fresh
      xcrun simctl ui "$DEVICE" appearance "$appearance"
      mkdir -p "$OUT/$lang/$appearance"
      for screen in today inbox rss; do
        shoot "$OUT/$lang/$appearance/empty-$screen.png" \
          -AppleLanguages "$languages" -AppleLocale "$locale" -TempoInitialTab "$screen" \
          -TempoScreenshotMode YES
      done
    done
  done
fi

xcrun simctl status_bar "$DEVICE" clear
echo "Screenshots written to $OUT"
