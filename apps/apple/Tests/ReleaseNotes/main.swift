import Foundation

// GitHub's generated notes, as on v1.0.0.
let generated = """
## What's Changed
* ci: commit screenshots on main only, so open pull requests stop conflicting by @awe0io in https://github.com/awe0io/Tempo/pull/10
* style(ios): adopt Apple's system look by @awe0io in https://github.com/awe0io/Tempo/pull/9
* fix(ios)!: keep the timer when the app restarts by @someone in https://github.com/awe0io/Tempo/pull/8
* docs: refresh the guide by @awe0io in https://github.com/awe0io/Tempo/pull/7


**Full Changelog**: https://github.com/awe0io/Tempo/compare/v0.9.9...v1.0.0
"""
let summary = ReleaseNotes.summary(generated)
precondition(
  summary == "• Adopt Apple's system look\n• Keep the timer when the app restarts",
  "unexpected summary: \(String(describing: summary))"
)

// Only CI, docs and tooling changes: nothing for a person to read.
precondition(ReleaseNotes.summary("## What's Changed\n* ci: gate by @a in https://x/1\n* chore: bump by @a in https://x/2") == nil)
precondition(ReleaseNotes.summary("") == nil)

// Hand-written notes without a type prefix or credit stay as they are.
precondition(ReleaseNotes.summary("- 新增**灵动岛**进度\n- `RSS` 支持搜索") == "• 新增灵动岛进度\n• RSS 支持搜索")

// Long lists end with a count of the rest.
let many = (1...7).map { "* feat: change \($0) by @a in https://x/\($0)" }.joined(separator: "\n")
let lines = ReleaseNotes.summary(many, limit: 5)!.components(separatedBy: "\n")
precondition(lines.count == 6 && lines[0] == "• Change 1" && lines[4] == "• Change 5", "\(lines)")
precondition(lines[5].contains("2"), "\(lines)")

print("PASS: release notes summary keeps user-facing changes and drops Markdown, credits and tooling")
