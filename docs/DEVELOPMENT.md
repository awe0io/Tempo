# 开发指南

本页面向修改源码、构建客户端或维护发布流程的开发者。安装和日常使用请看 [使用指南](CONFIGURATION.md)，自托管用户请看 [部署指南](DEPLOYMENT.md)。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `apps/apple` | SwiftUI iOS 容器、小组件与数据层 |
| `apps/ios-runtime` | iOS 的 React Native / TypeScript 页面与 Expo OTA |
| `services/sync` | Go 同步服务与可选 AI 代理 |
| `deploy/tempo-services` | 1Panel 服务器编排 |
| `docs` | 使用、部署、设计与开发文档 |

平台最低系统、签名要求和构建参数以各工程配置为准。

## iOS 内容层

需要 Node.js 和 npm；CI 使用 Node.js 24。

```bash
cd apps/ios-runtime
npm ci
node --test tests/tool-navigation.test.mjs
npm run typecheck
npm run export:ios
```

Swift 是数据与凭据的唯一来源。页面通过桥接读取快照、提交业务动作，不另建一份任务数据库。参见 [iOS 架构与 OTA](architecture/ios-ota.md)。

## iOS 原生工程

需要一台 Mac、Xcode 和 XcodeGen。生成 Brownfield 包后再生成 Xcode 工程：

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

选择 `TempoiOS` scheme。工程配置修改 `apps/apple/project.yml`，不要仅修改生成的 Xcode 工程。真机签名参见 [iOS 签名](IOS_PRIVATE_SIGNING.md)。

## 同步服务

Go 版本以 `services/sync/go.mod` 为准。

```bash
cd services/sync
go test ./...
go vet ./...
go build ./cmd/sync-server
```

本地环境变量和接口说明见 [同步服务 README](https://github.com/awe0io/Tempo/blob/main/services/sync/README.md)，协议见 [同步协议](SYNC_PROTOCOL.md)。

## 文档

```bash
cd docs
npm ci
npm run dev
```

提交前运行 `npm run build`，检查 Markdown 链接和站点构建。每篇中文页面与英文译文、导航和文内链接必须同步更新。构建会拒绝缺失译文的页面，避免语言切换指向不存在的地址。

## 图标与截图

- 图标的唯一来源是 `assets/branding/tempo-icon-dark.svg` 和 `tempo-icon-light.svg`。修改后运行 `node scripts/generate_brand_assets.mjs`，各平台尺寸都直接从矢量渲染（需要 Chrome 或 Chromium）。
- README 中的 iOS 截图由 Build and Release 工作流的 `ios-screenshots` 任务生成：复用同一次运行中 `apple-runtime` 打包好的内容层，在 macOS 模拟器中安装应用，写入 `apps/apple/Tests/Screenshots/seed.mjs` 的演示数据，通过 `tempo://` 深链接打开各页面，中英文、深浅色各截一套（每张等应用在容器 `tmp/tempo-screenshot-ready` 报告页面已出来，再连拍到前后两张一致，不用固定延时），上传为运行产物 `ios-screenshots-<运行编号>`。PR 上只上传、不提交，可在运行页面下载查看；这样多个 PR 不会都去改同一批图片，合并一个后其他 PR 也不会冲突。合并到 main 后，`main-writeback` 把截图写回 main：合并后的代码和 PR 测过的一致（main 上期间没有别的应用改动）时，直接用 PR 那一轮的截图（去掉空白页和日历这些审阅用的），不再开 macOS；否则 main 自己截一轮。不论这一轮有没有发布都会写回；同一轮也发布了的话，截图和版本号放在同一个提交里。改动 iOS 原生代码、iOS 测试或 `apps/ios-runtime/src` 的 PR 会自动运行，main 推送在不能复用 PR 截图时运行；也可以在 Actions 页面手动运行 Build and Release，平台选 `ios`。

## 发布与更新边界

- `build-release.yml`：按改动路径决定要不要编译测试 iOS、要不要出安装包。改了会进安装包的原生内容（`apps/apple` 的代码和资源、`project.yml`、原生依赖、品牌资源）才出 IPA 并在 main 上发布；只改测试（`apps/apple/Tests`、`apps/ios-runtime/tests`）或只改走 OTA 的 `apps/ios-runtime/src`，只编译、测试和截图，不出安装包。公开安装包使用数字版本，成功发布后回写版本元数据。
- 内容层（`apple-runtime`）有两级缓存：运行时文件完全相同时直接复用；只改了 JavaScript、原生输入（依赖、配置、构建脚本）没变时，复用同样原生输入的包，由 `.github/scripts/refresh-runtime-js.sh` 按 Xcode 打包阶段的做法换进这次的 Hermes 字节码、资源、`app.manifest` 和 Expo 配置，一分钟左右，不再整包重编（10–25 分钟）。每次整包编译都会用这个脚本复算一遍并逐字节比对，一致才把包存为原生缓存，所以换出来的包和整包编译的一样。
- PR 不做真机编译、不打 IPA：截图时的模拟器编译就是编译检查，安装包只在 main 上出；同一个 PR 或分支推了新提交，旧的那轮自动取消，main 上的运行按顺序排队。
- `ios-ota.yml`：验证并发布兼容的 iOS 内容更新；纯 OTA 不改变安装包版本号。
- `docs.yml`：独立构建、部署文档站。
- `ota-signal.yml`：历史文件名，当前维护的是服务器编排部署，不是应用更新通知。

纯 TypeScript 改动可使用提交标记 `[ota-only]`。新增原生 API、原生依赖或更改系统能力时不能借此跳过 IPA 构建；兼容性以 `apps/ios-runtime/runtime-version.txt` 为边界，而不是应用显示版本。

## 提交前检查

1. 只改动任务范围内的文件，保留已有用户修改。
2. 运行受影响工程的测试和检查。
3. 更新用户操作发生变化的文档，不把开发细节塞回 README。
4. 不提交密钥、证书、描述文件、真实同步数据或生成的构建产物。
5. 区分本地检查、CI 构建、发布成功和真机验证，不把它们混为同一步。
