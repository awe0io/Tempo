import Foundation

/// Turns GitHub's generated release notes into a short list a person can read
/// in an alert: one line per user-facing change, without the Markdown, the
/// "by @someone in <link>" credits, the commit-type prefixes or the changes
/// that only touch CI, docs or tooling.
enum ReleaseNotes {
  static func summary(_ body: String, limit: Int = 5) -> String? {
    var items: [String] = []
    for rawLine in body.components(separatedBy: .newlines) {
      let line = rawLine.trimmingCharacters(in: .whitespaces)
      guard line.hasPrefix("* ") || line.hasPrefix("- ") else { continue }
      var text = String(line.dropFirst(2))
      if let credit = text.range(of: #"\s+by\s+@\S+(\s+in\s+\S+)?\s*$"#, options: .regularExpression) {
        text.removeSubrange(credit)
      }
      if let type = text.range(of: #"^([a-z]+)(\([^)]*\))?!?:\s*"#, options: .regularExpression) {
        let kind = text[type].prefix { $0.isLetter }
        if ["ci", "chore", "docs", "test", "build"].contains(String(kind)) { continue }
        text.removeSubrange(type)
      }
      text = text.replacingOccurrences(of: "**", with: "")
        .replacingOccurrences(of: "`", with: "")
        .trimmingCharacters(in: .whitespaces)
      guard !text.isEmpty else { continue }
      items.append("• " + text.prefix(1).uppercased() + text.dropFirst())
    }
    guard !items.isEmpty else { return nil }
    let shown = items.prefix(limit).joined(separator: "\n")
    let more = items.count - limit
    return more > 0 ? shown + "\n" + TempoL10n.format("还有 %d 项改动", more) : shown
  }
}
