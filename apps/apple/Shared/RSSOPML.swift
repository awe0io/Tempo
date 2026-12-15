import Foundation

/// One feed read from an OPML file, with the folder it sat in.
struct RSSOPMLFeed: Equatable {
  var title: String
  var feedURL: String
  var siteURL: String?
  var folder: String?
}

enum RSSOPMLError: LocalizedError {
  case unreadable
  case empty

  var errorDescription: String? {
    switch self {
    case .unreadable: TempoL10n.string("这个文件不是有效的 OPML")
    case .empty: TempoL10n.string("OPML 里没有订阅")
    }
  }
}

/// Reads and writes OPML 2.0 subscription lists, the format every feed
/// reader exports. Folders are the outlines that hold feeds; nesting deeper
/// than one level is flattened into the nearest named folder.
enum RSSOPML {
  static func parse(_ data: Data) throws -> [RSSOPMLFeed] {
    let reader = Reader()
    let parser = XMLParser(data: data)
    parser.delegate = reader
    // No external entities or DTDs: the file comes from anywhere.
    parser.shouldResolveExternalEntities = false
    guard parser.parse(), reader.sawOPML else { throw RSSOPMLError.unreadable }
    guard !reader.feeds.isEmpty else { throw RSSOPMLError.empty }
    return reader.feeds
  }

  static func export(subscriptions: [RSSSubscription], folders: [RSSFolder], now: Date = .now) -> Data {
    let folderTitles = Dictionary(folders.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
    var grouped: [String: [RSSSubscription]] = [:]
    var loose: [RSSSubscription] = []
    for feed in subscriptions {
      if let id = feed.folderID, let title = folderTitles[id] {
        grouped[title, default: []].append(feed)
      } else {
        loose.append(feed)
      }
    }

    var lines = [
      #"<?xml version="1.0" encoding="UTF-8"?>"#,
      #"<opml version="2.0">"#,
      "  <head>",
      "    <title>Tempo</title>",
      "    <dateCreated>\(rfc822(now))</dateCreated>",
      "  </head>",
      "  <body>",
    ]
    for title in grouped.keys.sorted(by: { $0.localizedStandardCompare($1) == .orderedAscending }) {
      lines.append(#"    <outline text="\#(escape(title))" title="\#(escape(title))">"#)
      for feed in grouped[title] ?? [] { lines.append("      " + outline(feed)) }
      lines.append("    </outline>")
    }
    for feed in loose { lines.append("    " + outline(feed)) }
    lines += ["  </body>", "</opml>", ""]
    return Data(lines.joined(separator: "\n").utf8)
  }

  private static func outline(_ feed: RSSSubscription) -> String {
    var attributes = [
      #"type="rss""#,
      #"text="\#(escape(feed.title))""#,
      #"title="\#(escape(feed.title))""#,
      #"xmlUrl="\#(escape(feed.feedURL))""#,
    ]
    if let site = feed.siteURL, !site.isEmpty { attributes.append(#"htmlUrl="\#(escape(site))""#) }
    return "<outline \(attributes.joined(separator: " "))/>"
  }

  static func escape(_ value: String) -> String {
    value
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
      .replacingOccurrences(of: "\"", with: "&quot;")
      .replacingOccurrences(of: "'", with: "&apos;")
  }

  private static func rfc822(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    return formatter.string(from: date)
  }

  private final class Reader: NSObject, XMLParserDelegate {
    var feeds: [RSSOPMLFeed] = []
    var sawOPML = false
    /// The open outlines: the folder title an outline names, or nil for a feed.
    private var stack: [String?] = []

    func parser(
      _ parser: XMLParser,
      didStartElement elementName: String,
      namespaceURI: String?,
      qualifiedName: String?,
      attributes: [String: String]
    ) {
      let name = elementName.lowercased()
      if name == "opml" { sawOPML = true }
      guard name == "outline" else { return }
      let value = { (key: String) -> String? in
        // Some exporters write xmlURL or XMLUrl.
        attributes.first { $0.key.caseInsensitiveCompare(key) == .orderedSame }?.value
          .trimmingCharacters(in: .whitespacesAndNewlines)
      }
      let title = [value("title"), value("text")].compactMap { $0 }.first { !$0.isEmpty }
      if let feedURL = value("xmlUrl"), !feedURL.isEmpty {
        let folder = stack.compactMap { $0 }.last
        feeds.append(RSSOPMLFeed(
          title: title ?? feedURL,
          feedURL: feedURL,
          siteURL: value("htmlUrl").flatMap { $0.isEmpty ? nil : $0 },
          folder: folder
        ))
        stack.append(nil)
      } else {
        stack.append(title)
      }
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName: String?) {
      if elementName.lowercased() == "outline", !stack.isEmpty { stack.removeLast() }
    }
  }
}
