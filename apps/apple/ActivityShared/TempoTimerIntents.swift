import AppIntents
import Foundation

/// What the Live Activity's buttons ask the app to do with the timer.
enum TempoTimerAction: Sendable {
  case toggle
  case stop
}

/// The app's timer, as the Live Activity's intents reach it. The intents
/// run in the app's process (the system launches it in the background when
/// needed), where the app installs the handler at launch. The widget
/// extension only draws the buttons and never sets it.
///
/// The handler returns only after the Live Activity has been updated: the
/// app may be in the background, and the system can suspend it as soon as
/// the intent's `perform()` returns.
@MainActor
enum TempoTimerControl {
  static var handler: ((TempoTimerAction) async -> Void)?

  static func run(_ action: TempoTimerAction) async {
    await handler?(action)
  }
}

@available(iOS 17.0, *)
struct TempoToggleTimerIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "暂停或继续番茄钟"
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    await TempoTimerControl.run(.toggle)
    return .result()
  }
}

@available(iOS 17.0, *)
struct TempoStopTimerIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "结束番茄钟"
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    await TempoTimerControl.run(.stop)
    return .result()
  }
}
