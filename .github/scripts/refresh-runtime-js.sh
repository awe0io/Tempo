#!/usr/bin/env bash
# Puts this commit's JavaScript into a TempoRuntime package built from an
# earlier commit with the same native inputs, so a JavaScript change doesn't
# rebuild React Native, Expo and Hermes (10 to 20 minutes on macOS).
#
# It redoes what the "Bundle React Native code and images" and expo-updates
# build phases write into TempoRuntime.framework, the same way and from the
# same paths, so the result is the bytes a full build would give:
#   main.jsbundle            Hermes bytecode. hermesc records the path of its
#                            input, so it is compiled from the path the Xcode
#                            build uses for each slice.
#   assets/                  images the JavaScript requires
#   EXUpdates.bundle/app.manifest   the embedded update: a new id and commit
#                            time, so expo-updates prefers it over any older
#                            download, and the asset list
#   EXConstants.bundle/app.config   the Expo config (app version)
#
# Usage, from apps/ios-runtime after npm ci:
#   refresh-runtime-js.sh <TempoRuntime.xcframework>
set -euo pipefail

framework="$(cd "$1" && pwd -P)"
root="$(pwd -P)"
hermesc="$root/node_modules/hermes-compiler/hermesc/osx-bin/hermesc"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Same entry file and bundler flags as the build phase: Expo's entry
# resolution gives the absolute path, and Hermes builds bundle unminified.
entry="$(node -e "require('expo/scripts/resolveAppEntry')" "$root" ios absolute | tail -n 1)"
npx expo export:embed --platform ios --dev false --reset-cache --minify false \
  --entry-file "$entry" --bundle-output "$work/main.jsbundle" --assets-dest "$work/resources"

mkdir -p "$work/updates" "$work/constants"
CONFIGURATION=Release node node_modules/expo-updates/utils/build/createUpdatesResources.js \
  ios "$root" "$work/updates" all "$entry"
node node_modules/expo-constants/scripts/getAppConfig.js "$root" "$work/constants"
test -s "$work/updates/app.manifest"
test -s "$work/constants/app.config"

for slice in "$framework"/*/TempoRuntime.framework; do
  case "$(basename "$(dirname "$slice")")" in
    ios-arm64) products="Release-iphoneos" ;;
    ios-arm64_x86_64-simulator) products="Release-iphonesimulator" ;;
    *) echo "Unexpected slice: $slice" >&2; exit 1 ;;
  esac
  input="$root/ios/build/Build/Products/$products/main.jsbundle"
  mkdir -p "$(dirname "$input")"
  cp "$work/main.jsbundle" "$input"
  "$hermesc" -emit-binary -max-diagnostic-width=80 -O -out "$slice/main.jsbundle" "$input"

  rm -rf "$slice/assets"
  if [[ -d "$work/resources/assets" ]]; then cp -R "$work/resources/assets" "$slice/assets"; fi
  cp "$work/updates/app.manifest" "$slice/EXUpdates.bundle/app.manifest"
  cp "$work/constants/app.config" "$slice/EXConstants.bundle/app.config"
  echo "Refreshed $(basename "$(dirname "$slice")")"
done
