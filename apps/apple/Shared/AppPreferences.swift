import Foundation
import UIKit

enum TempoPreferenceKey {
  static let appearance = "qingxu.appearance"
  static let moduleOrder = "qingxu.modules.order"
  static let haptics = "qingxu.feedback.haptics"
  static let completionSound = "qingxu.feedback.completionSound"
  static let weekStartsMonday = "qingxu.calendar.weekStartsMonday"
  static let showFestivals = "qingxu.calendar.showFestivals"
  static let showTaskIndicators = "qingxu.calendar.showTaskIndicators"
}

enum TempoModuleOrder {
  static let defaultValue = "inbox,today,tools,settings"

  static func decode(_ rawValue: String) -> [AppTab] {
    var seen = Set<AppTab>()
    let decoded = rawValue
      .split(separator: ",")
      .compactMap { value -> AppTab? in
        if ["pomodoro", "focus", "rss"].contains(String(value)) { return .tools }
        return AppTab(rawValue: String(value))
      }
      .filter { seen.insert($0).inserted }
    let missing = [AppTab.inbox, .today, .tools, .settings].filter { !decoded.contains($0) }
    return decoded + missing
  }

  static func encode(_ tabs: [AppTab]) -> String {
    decode(tabs.map(\.rawValue).joined(separator: ","))
      .map(\.rawValue)
      .joined(separator: ",")
  }
}

enum TempoNavigationPolicy {
  static let maximumVisibleTabs = 5

  static func visibleTabs(order: [AppTab]) -> [AppTab] {
    TempoModuleOrder.decode(order.map(\.rawValue).joined(separator: ","))
      .prefix(maximumVisibleTabs)
      .map { $0 }
  }
}

enum TempoFeedback {
  static func selection(enabled: Bool) {
    guard enabled else { return }
    UISelectionFeedbackGenerator().selectionChanged()
  }
}
