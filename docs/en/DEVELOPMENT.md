# Development guide

This page is for source changes, client builds, and release maintenance. For installation and everyday use, see the [user guide](CONFIGURATION.md). For your own server, see [self-hosted sync](DEPLOYMENT.md).

## Repository structure

| Directory | Purpose |
| --- | --- |
| `apps/apple` | SwiftUI iOS shell, widgets, and data layer |
| `apps/ios-runtime` | React Native / TypeScript iOS pages and Expo OTA |
| `services/sync` | Go sync service and optional AI proxy |
| `deploy/tempo-services` | 1Panel server Compose project |
| `docs` | User, deployment, design, and development documentation |

Project configuration is the source of truth for minimum OS versions and build settings.

## iOS content layer

Use Node.js and npm. CI uses Node.js 24.

```bash
cd apps/ios-runtime
npm ci
node --test tests/tool-navigation.test.mjs
npm run typecheck
npm run export:ios
```

Swift owns persisted data and credentials. Pages consume snapshots and submit actions through the bridge; they do not maintain a second task database. See [iOS architecture and OTA](architecture/ios-ota.md).

## iOS native project

Use a Mac with Xcode and XcodeGen. Generate the Brownfield package before the Xcode project:

```bash
brew install xcodegen
cd apps/ios-runtime
npm ci
npm run prebuild:ios
npm run build:brownfield:ios
cd ../apple
xcodegen generate
open TempoApple.xcodeproj
```

Choose `TempoiOS`. Edit `apps/apple/project.yml` rather than only editing the generated Xcode project. See [iOS signing](IOS_PRIVATE_SIGNING.md) for device builds.

## Sync service

Use the Go version specified by `services/sync/go.mod`.

```bash
cd services/sync
go test ./...
go vet ./...
go build ./cmd/sync-server
```

Local environment and API details are in the [service README](https://github.com/awe0io/Tempo/blob/main/services/sync/README.md). See the [sync protocol](SYNC_PROTOCOL.md) for the HTTP API and merge rules.

## Documentation

```bash
cd docs
npm ci
npm run dev
```

Run `npm run build` before submitting. Keep every Chinese page and its English counterpart aligned, including navigation and internal links. The build rejects missing translations so language switching cannot point to an unpublished page.

## Icons and screenshots

- The icon's only sources are `assets/branding/tempo-icon-dark.svg` and `tempo-icon-light.svg`. After changing them, run `node scripts/generate_brand_assets.mjs`; every platform size is rendered straight from vector (needs Chrome or Chromium).
- The iOS screenshots in the README come from the `ios-screenshots` job of the Build and Release workflow. It reuses the runtime package `apple-runtime` built in the same run, installs the app in a macOS simulator, writes the demo data from `apps/apple/Tests/Screenshots/seed.mjs`, opens each screen through `tempo://` deep links, captures Chinese and English in light and dark (each shot waits for the app to report the page on screen with `tmp/tempo-screenshot-ready` in its container, then repeats until two in a row match, instead of a fixed delay), and uploads them as the run artifact `ios-screenshots-<run id>`. On a pull request it only uploads them, so open pull requests never all change the same images and merging one does not leave the others in conflict. After a merge to main, `main-writeback` commits screenshots to main whether or not the run released: when the merged code is what the pull request tested (no other app change landed on main meanwhile) it reuses that pull request run's shots, minus the review-only ones (empty pages, the open calendar), with no macOS runner; otherwise main takes its own; when it did release, the screenshots and the version bump share one commit. It runs on pull requests that change native iOS code, iOS tests or `apps/ios-runtime/src`, and on such pushes to main that can't reuse them; to run it by hand, start Build and Release with platform `ios`.

## Releases

- `build-release.yml` decides from the changed paths whether to build and test iOS and whether to produce an IPA. Only changes that reach the installed app (code and resources under `apps/apple`, `project.yml`, native dependencies, brand assets) produce an IPA and a release from main. Changes to tests only (`apps/apple/Tests`, `apps/ios-runtime/tests`) or to `apps/ios-runtime/src`, which ships through OTA, are built, tested and screenshotted without an IPA. It updates version metadata after publication.
- The runtime package (`apple-runtime`) has two caches. Identical runtime files reuse the package as is. When only the JavaScript changed and the native inputs (dependencies, config, build scripts) did not, it reuses a package with those native inputs and `.github/scripts/refresh-runtime-js.sh` puts this commit's Hermes bytecode, assets, `app.manifest` and Expo config into it the way the Xcode build phases do, in about a minute instead of a full 10–25 minute build. Every full build reruns that script and compares byte for byte, and only offers the package as a native cache when they match, so a refreshed package is one a full build would have made.
- Pull requests skip the device build and the IPA: the simulator build behind their screenshots is the compile check, and IPAs come from main. A new push to a pull request or branch cancels the run still going on it; runs on main queue one after another.
- `ios-ota.yml` validates and publishes compatible iOS content. OTA does not change the installed app version.
- `docs.yml` builds and publishes the documentation separately.
- `ota-signal.yml` is a historical filename for server deployment, not app update notifications.

The `[ota-only]` commit marker is for compatible TypeScript changes. It must not bypass native rebuilds for new native APIs, dependencies, or system capabilities. `apps/ios-runtime/runtime-version.txt` defines native compatibility independently of the app's displayed version.

## Before submitting

1. Keep changes scoped and preserve unrelated user edits.
2. Run checks for the affected projects.
3. Update user instructions when an operation changes; keep development details out of the main README.
4. Never commit keys, certificates, provisioning profiles, private sync data, or generated artifacts.
5. Report local checks, CI builds, publication, and device verification separately.
