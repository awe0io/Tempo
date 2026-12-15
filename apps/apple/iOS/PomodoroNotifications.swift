import Foundation
import UserNotifications

/// A local notification for the end of the running countdown phase. The app
/// is suspended in the background, so without it a focus or break ends
/// silently until the app is opened again. Only the current phase is
/// scheduled; the app advances to the next phase when it next runs.
@MainActor
enum PomodoroNotifications {
  private static let identifier = "tempo.pomodoro.phase-end"
  /// Bumped on every update, so an update still waiting on the permission
  /// check never adds a notification after a newer one removed it.
  private static var generation = 0

  static func update(_ pomodoro: PomodoroState) {
    generation += 1
    let current = generation
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [identifier])
    guard pomodoro.status == .running,
          pomodoro.timerDirection == .countdown,
          let endsAt = pomodoro.endsAt,
          endsAt.timeIntervalSinceNow > 1
    else { return }

    let content = UNMutableNotificationContent()
    if pomodoro.mode == .focus {
      content.title = TempoL10n.string("专注结束")
      content.body = TempoL10n.string("休息一下吧。")
    } else {
      content.title = TempoL10n.string("休息结束")
      content.body = TempoL10n.string("准备开始下一个番茄。")
    }
    let playsSound = UserDefaults.standard.object(forKey: TempoPreferenceKey.completionSound) as? Bool ?? true
    content.sound = playsSound ? .default : nil
    content.interruptionLevel = .timeSensitive
    let request = UNNotificationRequest(
      identifier: identifier,
      content: content,
      trigger: UNTimeIntervalNotificationTrigger(
        timeInterval: endsAt.timeIntervalSinceNow,
        repeats: false
      )
    )

    Task { @MainActor in
      // Asked the first time a countdown runs, when the reason is obvious.
      let settings = await center.notificationSettings()
      switch settings.authorizationStatus {
      case .notDetermined:
        guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return }
      case .authorized, .provisional, .ephemeral:
        break
      default:
        return
      }
      guard current == generation else { return }
      try? await center.add(request)
    }
  }
}
