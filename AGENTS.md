# Tempo

待办、日历、专注和阅读的个人效率应用，多端同步。Claude Code、Codex、Antigravity 都读这份。

## 先看

- 目录结构、构建命令、发布边界：`docs/DEVELOPMENT.md`。架构：`docs/ARCHITECTURE.md`。同步协议：`docs/SYNC_PROTOCOL.md`。
- 做界面先读 `docs/DESIGN.md`，它优先于全局的 `~/.claude/skills/ui-design/SKILL.md`，两者冲突先指出来。

## 当前重点

- 正在优化 iOS 客户端：`apps/apple` 原生壳 + `apps/ios-runtime` 内容层。同步正确性是核心。
- Android 方向还没定，不要擅自大改。

## 原生还是 OTA

- 只改 `apps/ios-runtime/src` 的 JS 走 OTA，不出安装包。必须改原生的（`apps/apple` 的代码和资源、`project.yml`、原生依赖、品牌资源）就出 IPA。
- 按“效果正确”选原生或 JS，不要为了能走 OTA 把该原生做的改动绕到 JS 里。
- 同一批里已经有要出 IPA 的原生改动，JS 改动跟这个 IPA 一起发，不要先单独发一次 OTA。

## 构建和合并

- 这台服务器跑不了 Xcode 和 Swift。本地只跑 Linux 上能跑的：`apps/ios-runtime` 里的 `npm run typecheck`、`node --test`，`services/sync` 里的 `go test ./...`（装了 Go 时）。iOS 编译和截图在 GitHub Actions 的 macOS 上跑，一轮很久：等的时候并行做下一件事，相关改动合成一个 PR。
- macOS 任务跑在 `xcode-27` 镜像（iOS 27 SDK）。别退回 `macos-26`：旧 SDK 链接的包在 iOS 27 上右滑返回时大标题一开始就消失（UIKit 按链接的 SDK 决定转场行为）。runtime 缓存的键里带 Xcode 版本，换镜像后第一轮会整个重编 runtime。
- 本仓库用合并提交，不用 squash：开 PR 后先等 Codex 审查（它点 👍，或它的评论都已核实处理，见全局规则），再 `gh pr merge <编号> --auto --merge`，检查通过自动合。自动合并只等 `ci-gate`，不等 Codex，所以别一开 PR 就开。
- 例外：main 上有原生改动正在发布、等 `main-writeback` 写回版本号和截图时，先别合其他 PR（暂时关掉它们的自动合并），写回完再合。写回遇到 main 有新提交会跳过；用户决定不改这个 CI，不要再提。
- 截图只在 CI 里生成，PR 上不提交截图。改到 iOS 应用的 PR 会自动截一套（含空白页和展开的日历），在那一轮的运行产物 `ios-screenshots-<运行编号>` 里看，不用再手动触发分支构建。
- 文档中英文要同步更新，`docs` 里 `npm run build` 会检查。
- 看 CI 用 `gh run view`（`gh pr checks` 不支持 `--json`）。
- 预览包（用户定的，2026-12-15 起合集打）：PR 加标签 `🚀 预览包`。所有带这个标签的 PR 合成**一个**合集预览包：`preview-batch.yml` 在 main 最新提交上按编号依次合进它们（叠在下面没打标签的 PR 会一起带上；冲突的、改了 `.github/workflows/` 的跳过并在 PR 下说明），推到分支 `preview-batch`，在那个分支上跑 Build and Release（`preview_pr=batch`，会关掉包里的 OTA，只改 JS 的 PR 也能打）打一个免签 IPA，发成预发布 `preview`（固定链接 `releases/tag/preview`，不算正式版、不占版本号），正文是每个 PR 的“要试”清单（摘自 PR 描述里的 `## 要试` 一节）。带标签的 PR 推新提交、关掉、去标签都会重打；PR 自己的 CI 不再打包。脚本是 `scripts/preview-batch.sh`，四个项目（Keel、Tempo、komari-ios、Beam）同一份，改了一起改。手动：`gh workflow run preview-batch.yml [-f force=true] [-f exclude="68"]`。
  - 动效、手感这类截图看不出的改动：PR 描述写好 `## 要试`（在哪个页面、做什么操作、应该看到什么），打上标签；包好了把链接和清单一起发给用户，用户回“#71 行、#68 不行”，行的再合并。旧的单个预览包 `pr-<编号>` 由 `preview-cleanup.yml` 在 PR 关掉时删掉。
- `pr-size.yml` 按改动行数（不算文档）给 PR 打 `size/XS`…`size/XL` 标签。
- 发版、OTA、写回、PR 自动截图保持原样（用户定的：Tempo 只加预览包和大小标签；预览包 2026-12-15 改成合集）。
