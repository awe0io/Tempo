import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private let tempoAppGroup = "group.one.darker.qingxu"

private func tempoLocalized(_ key: String) -> String {
  NSLocalizedString(key, bundle: .main, comment: "")
}

private func tempoLocalizedFormat(_ key: String, _ arguments: CVarArg...) -> String {
  String(format: tempoLocalized(key), arguments: arguments)
}

private enum TempoWidgetPalette {
  static let background = adaptive(light: 0xF2F2F7, dark: 0x000000)
  static let accent = adaptive(light: 0x007AFF, dark: 0x0A84FF)
  static let elevated = adaptive(light: 0xFFFFFF, dark: 0x1C1C1E)
  // Lock Screen and Dynamic Island content sit on a dark system surface,
  // even when the iOS app is using its light palette.
  static let liveAccent = Color(uiColor: color(0x0A84FF))
  static let liveBackground = Color(uiColor: color(0x0B0B0B))
  static let liveInk = Color(uiColor: color(0xE4E4E4))
  static let liveSecondary = Color(uiColor: color(0xE4E4E4).withAlphaComponent(0.6))
  static let breakAccent = adaptive(light: 0x34C759, dark: 0x30D158)
  static let liveBreak = Color(uiColor: color(0x30D158))

  /// Focus is blue and a break is green, so the phase reads at a glance.
  static func phase(_ mode: String) -> Color { mode == "focus" ? accent : breakAccent }
  static let hairline = Color(uiColor: UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor.white.withAlphaComponent(0.10)
      : UIColor.black.withAlphaComponent(0.07)
  })

  private static func adaptive(light: UInt32, dark: UInt32) -> Color {
    Color(uiColor: UIColor { traits in color(traits.userInterfaceStyle == .dark ? dark : light) })
  }

  private static func color(_ hex: UInt32) -> UIColor {
    UIColor(red: CGFloat((hex >> 16) & 255) / 255,
            green: CGFloat((hex >> 8) & 255) / 255,
            blue: CGFloat(hex & 255) / 255, alpha: 1)
  }
}

enum TempoWidgetDestination: String, AppEnum {
  case today
  case pomodoro

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Tempo页面"
  static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [
    .today: "今天",
    .pomodoro: "番茄钟",
  ]
}

struct OpenTempoWidgetIntent: AppIntent {
  static let title: LocalizedStringResource = "打开Tempo"
  static let openAppWhenRun = true

  @Parameter(title: "页面") var destination: TempoWidgetDestination

  init() { destination = .today }
  init(destination: TempoWidgetDestination) { self.destination = destination }

  func perform() async throws -> some IntentResult {
    UserDefaults(suiteName: tempoAppGroup)?.set(
      destination.rawValue,
      forKey: "pendingWidgetDestination"
    )
    return .result()
  }
}

private struct WidgetWeather: Decodable {
  let cityName: String
  let temperature: String
  let text: String
  let humidity: String
}

private struct WidgetQuote: Decodable {
  let text: String
  let source: String
}

private struct TempoEntry: TimelineEntry {
  var date: Date
  let todayTaskCount: Int
  let nextTodayTaskTitle: String?
  let todayTaskTitles: [String]
  let mode: String
  let status: String
  let timerDirection: String
  let endsAt: Date?
  let startedAt: Date?
  let remainingSeconds: Int
  let totalSeconds: Int
  let todayCompleted: Int
  let dailyGoal: Int
  let focusHeatmap: [Int]
  let weather: WidgetWeather?
  let quote: WidgetQuote?
  let snapshotUpdatedAt: Date?

  var timer: TimerSnapshot {
    TimerSnapshot(
      mode: mode, status: status, timerDirection: timerDirection, endsAt: endsAt,
      startedAt: startedAt, remainingSeconds: remainingSeconds, totalSeconds: totalSeconds
    )
  }
}

/// The timer as both the widgets and the Live Activity draw it.
private struct TimerSnapshot {
  let mode: String
  let status: String
  let timerDirection: String
  let endsAt: Date?
  let startedAt: Date?
  let remainingSeconds: Int
  let totalSeconds: Int

  init(mode: String, status: String, timerDirection: String, endsAt: Date?, startedAt: Date?, remainingSeconds: Int, totalSeconds: Int) {
    self.mode = mode
    self.status = status
    self.timerDirection = timerDirection
    self.endsAt = endsAt
    self.startedAt = startedAt
    self.remainingSeconds = remainingSeconds
    self.totalSeconds = totalSeconds
  }

  @available(iOSApplicationExtension 16.1, *)
  init(_ state: TempoPomodoroAttributes.ContentState) {
    self.init(
      mode: state.mode, status: state.status, timerDirection: state.timerDirection, endsAt: state.endsAt,
      startedAt: state.startedAt, remainingSeconds: state.remainingSeconds, totalSeconds: state.totalSeconds
    )
  }

  var isRunning: Bool { status == "running" }
  var isPaused: Bool { status == "paused" }
  var isCountUp: Bool { timerDirection == "countUp" }

  /// A running countdown whose end has passed before the app came back to
  /// start the next phase: show that it ended, not the time it started with.
  func hasEnded(at date: Date) -> Bool {
    guard isRunning, !isCountUp, let endsAt else { return false }
    return endsAt <= date
  }

  var modeTitle: String {
    switch mode {
    case "shortBreak": return tempoLocalized("短休息")
    case "longBreak": return tempoLocalized("长休息")
    default: return tempoLocalized("专注")
    }
  }

  var symbol: String { mode == "focus" ? "timer" : "cup.and.saucer.fill" }

  func statusTitle(at date: Date) -> String {
    if hasEnded(at: date) { return tempoLocalized("本轮已结束") }
    switch status {
    case "running": return tempoLocalized("实时计时中")
    case "paused": return tempoLocalized("已暂停")
    default: return tempoLocalized("准备开始")
    }
  }

  /// The share of the phase already spent, for a timer that is not moving.
  func staticProgress(at date: Date) -> Double {
    guard !isCountUp, totalSeconds > 0 else { return 0 }
    if hasEnded(at: date) { return 1 }
    if status == "idle" { return 0 }
    return min(1, max(0, 1 - Double(remainingSeconds) / Double(totalSeconds)))
  }

  /// The interval a running countdown covers, for views that animate on their own.
  func liveInterval(at date: Date) -> ClosedRange<Date>? {
    guard isRunning, !isCountUp, totalSeconds > 0, let endsAt, endsAt > date else { return nil }
    let start = endsAt.addingTimeInterval(-Double(totalSeconds))
    return start < endsAt ? start...endsAt : nil
  }
}

private func tempoClock(_ seconds: Int) -> String {
  let value = max(0, seconds)
  return value >= 3600
    ? String(format: "%d:%02d:%02d", value / 3600, value / 60 % 60, value % 60)
    : String(format: "%02d:%02d", value / 60, value % 60)
}

/// The time left (or spent, counting up), ticking on its own while it runs.
private struct TimerClock: View {
  let timer: TimerSnapshot
  let date: Date

  var body: some View {
    if timer.isRunning, timer.isCountUp, let startedAt = timer.startedAt {
      Text(timerInterval: startedAt...Date.distantFuture, countsDown: false)
    } else if timer.isRunning, let endsAt = timer.endsAt, endsAt > date {
      Text(timerInterval: date...endsAt, countsDown: true)
    } else if timer.hasEnded(at: date) {
      Text(tempoClock(0))
    } else {
      Text(tempoClock(timer.remainingSeconds))
    }
  }
}

/// How far into the phase the timer is: a bar that fills by itself while a
/// countdown runs, and stands still when paused.
private struct PhaseProgressBar: View {
  let timer: TimerSnapshot
  let date: Date
  let tint: Color

  var body: some View {
    Group {
      if let interval = timer.liveInterval(at: date) {
        ProgressView(timerInterval: interval, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          EmptyView()
        }
      } else {
        ProgressView(value: timer.staticProgress(at: date))
      }
    }
    .progressViewStyle(.linear)
    .tint(tint)
    .accessibilityHidden(true)
  }
}

private struct TempoProvider: TimelineProvider {
  func placeholder(in context: Context) -> TempoEntry {
    TempoEntry(
      date: .now,
      todayTaskCount: 3,
      nextTodayTaskTitle: "整理今天的安排",
      todayTaskTitles: ["整理今天的安排", "检查同步状态"],
      mode: "focus",
      status: "idle",
      timerDirection: "countdown",
      endsAt: nil,
      startedAt: nil,
      remainingSeconds: 25 * 60,
      totalSeconds: 25 * 60,
      todayCompleted: 2,
      dailyGoal: 4,
      focusHeatmap: Array(repeating: 0, count: 126),
      weather: WidgetWeather(cityName: "上海", temperature: "23", text: "晴", humidity: "52"),
      quote: WidgetQuote(text: "把今天真正重要的事做好。", source: "Tempo"),
      snapshotUpdatedAt: .now
    )
  }

  func getSnapshot(in context: Context, completion: @escaping (TempoEntry) -> Void) {
    completion(entry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<TempoEntry>) -> Void) {
    let snapshot = entry()
    var entries = [snapshot]
    // A countdown that ends while the app is away gets its own entry, so the
    // widget turns to "ended" at that moment instead of showing the start time.
    if snapshot.timer.isRunning, !snapshot.timer.isCountUp, let endsAt = snapshot.endsAt, endsAt > snapshot.date {
      var ended = snapshot
      ended.date = endsAt
      entries.append(ended)
    }
    let nextUpdate = snapshot.status == "running"
      ? max(Date().addingTimeInterval(60), snapshot.endsAt ?? Date().addingTimeInterval(15 * 60))
      : Date().addingTimeInterval(15 * 60)
    completion(Timeline(entries: entries, policy: .after(nextUpdate)))
  }

  private func entry() -> TempoEntry {
    let defaults = UserDefaults(suiteName: tempoAppGroup)
    let weather = decode(WidgetWeather.self, data: defaults?.data(forKey: "qingxu.ambient.weather-cache.v1"))
    let quote = decode(WidgetQuote.self, data: defaults?.data(forKey: "qingxu.ambient.quote-cache.v1"))
    return TempoEntry(
      date: .now,
      todayTaskCount: defaults?.integer(forKey: "todayTaskCount") ?? 0,
      nextTodayTaskTitle: defaults?.string(forKey: "nextTodayTaskTitle"),
      todayTaskTitles: defaults?.stringArray(forKey: "todayTaskTitles") ?? [],
      mode: defaults?.string(forKey: "pomodoroMode") ?? "focus",
      status: defaults?.string(forKey: "pomodoroStatus") ?? "idle",
      timerDirection: defaults?.string(forKey: "pomodoroTimerDirection") ?? "countdown",
      endsAt: defaults?.object(forKey: "pomodoroEndsAt") as? Date,
      startedAt: defaults?.object(forKey: "pomodoroStartedAt") as? Date,
      remainingSeconds: defaults?.integer(forKey: "pomodoroRemainingSeconds") ?? 25 * 60,
      totalSeconds: (defaults?.object(forKey: "pomodoroTotalSeconds") as? Int) ?? 25 * 60,
      todayCompleted: defaults?.integer(forKey: "pomodoroTodayCompleted") ?? 0,
      dailyGoal: max(1, defaults?.integer(forKey: "pomodoroDailyGoal") ?? 4),
      focusHeatmap: defaults?.array(forKey: "focusHeatmapLevels") as? [Int] ?? [],
      weather: weather,
      quote: quote,
      snapshotUpdatedAt: defaults?.object(forKey: "widgetSnapshotUpdatedAt") as? Date
    )
  }

  private func decode<T: Decodable>(_ type: T.Type, data: Data?) -> T? {
    guard let data else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }
}

private struct TempoWidgetSurface<Content: View>: View {
  let content: Content

  init(@ViewBuilder content: () -> Content) {
    self.content = content()
  }

  // From iOS 17 the system adds the standard content margins itself; padding
  // on top of them doubled the inset.
  var body: some View {
    if #available(iOSApplicationExtension 17.0, *) {
      content
    } else {
      content.padding(16)
    }
  }
}

private extension View {
  @ViewBuilder
  func tempoWidgetBackground(_ color: Color) -> some View {
    if #available(iOSApplicationExtension 17.0, *) {
      containerBackground(for: .widget) { color }
    } else {
      background(color)
    }
  }
}

private struct TodayWidgetView: View {
  let entry: TempoEntry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    if family == .accessoryCircular {
      VStack(spacing: 1) {
        Image(systemName: "checkmark.circle")
        Text("\(entry.todayTaskCount)").font(.title3.bold().monospacedDigit())
      }
      .widgetURL(URL(string: "qingxu://today"))
    } else if family == .accessoryRectangular {
      VStack(alignment: .leading, spacing: 3) {
        Label("今日任务", systemImage: "checkmark.circle")
          .font(.caption.weight(.semibold))
        Text(entry.nextTodayTaskTitle ?? (entry.todayTaskCount == 0
          ? tempoLocalized("今天已清空")
          : tempoLocalizedFormat("还有 %d 项待办", entry.todayTaskCount)))
          .font(.caption2)
          .lineLimit(2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .widgetURL(URL(string: "qingxu://today"))
    } else if family == .accessoryInline {
      Label(tempoLocalizedFormat("今日 %d 项待办", entry.todayTaskCount), systemImage: "checkmark.circle")
        .widgetURL(URL(string: "qingxu://today"))
    } else {
      TempoWidgetSurface {
        VStack(alignment: .leading, spacing: 10) {
          HStack(spacing: 8) {
            Image(systemName: "calendar")
              .foregroundStyle(TempoWidgetPalette.accent)
            Text(entry.date, format: .dateTime.month().day())
              .font(.caption.weight(.semibold))
            Spacer()
            if #available(iOSApplicationExtension 17.0, *) {
              Button(intent: OpenTempoWidgetIntent(destination: .today)) {
                Image(systemName: "arrow.up.right")
                  .font(.caption.weight(.semibold))
              }
              .buttonStyle(.plain)
              .tint(.secondary)
            }
          }

          if family == .systemMedium {
            HStack(alignment: .top, spacing: 18) {
              VStack(alignment: .leading, spacing: 0) {
                Text("\(entry.todayTaskCount)")
                  .font(.system(size: 44, weight: .semibold, design: .rounded))
                  .monospacedDigit()
                Text(tempoLocalized(entry.todayTaskCount == 0 ? "今天已清空" : "项待办"))
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }
              .frame(width: 72, alignment: .leading)

              Rectangle()
                .fill(TempoWidgetPalette.hairline)
                .frame(width: 1)

              VStack(alignment: .leading, spacing: 7) {
                if entry.todayTaskTitles.isEmpty {
                  Text(tempoLocalized("给自己留一点轻松"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                } else {
                  ForEach(Array(entry.todayTaskTitles.prefix(3).enumerated()), id: \.offset) { _, title in
                    HStack(spacing: 7) {
                      Circle()
                        .strokeBorder(.secondary.opacity(0.55), lineWidth: 1)
                        .frame(width: 10, height: 10)
                      Text(title).lineLimit(1)
                    }
                    .font(.caption.weight(.medium))
                  }
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
            }
          } else {
            Spacer(minLength: 0)
            Text("\(entry.todayTaskCount)")
              .font(.system(size: 42, weight: .semibold, design: .rounded))
              .monospacedDigit()
            Text(entry.nextTodayTaskTitle ?? tempoLocalized(entry.todayTaskCount == 0 ? "今天已清空" : "项待办"))
              .font(.caption.weight(.medium))
              .foregroundStyle(.secondary)
              .lineLimit(2)
          }
        }
      }
      .widgetURL(URL(string: "qingxu://today"))
    }
  }
}

private struct FocusWidgetView: View {
  let entry: TempoEntry
  @Environment(\.widgetFamily) private var family

  private var timer: TimerSnapshot { entry.timer }

  var body: some View {
    if family == .accessoryCircular {
      VStack(spacing: 1) {
        Image(systemName: timer.isPaused ? "pause.fill" : timer.symbol)
        TimerClock(timer: timer, date: entry.date)
          .font(.caption2.bold().monospacedDigit())
          .multilineTextAlignment(.center)
      }
      .widgetURL(URL(string: "qingxu://pomodoro"))
    } else if family == .accessoryRectangular {
      VStack(alignment: .leading, spacing: 3) {
        Label(timer.modeTitle, systemImage: timer.symbol).font(.caption.weight(.semibold))
        TimerClock(timer: timer, date: entry.date).font(.title3.bold().monospacedDigit())
        Text(timer.statusTitle(at: entry.date)).font(.caption2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .widgetURL(URL(string: "qingxu://pomodoro"))
    } else if family == .accessoryInline {
      HStack(spacing: 4) {
        Text(timer.modeTitle)
        TimerClock(timer: timer, date: entry.date)
      }
      .widgetURL(URL(string: "qingxu://pomodoro"))
    } else {
      TempoWidgetSurface {
        VStack(alignment: .leading, spacing: 8) {
          HStack {
            Label(timer.modeTitle, systemImage: timer.symbol)
              .font(.caption.weight(.semibold))
              .foregroundStyle(TempoWidgetPalette.phase(timer.mode))
            Spacer()
            Text("\(entry.todayCompleted)/\(entry.dailyGoal)")
              .font(.caption2.weight(.semibold).monospacedDigit())
              .foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
          TimerClock(timer: timer, date: entry.date)
            .font(.system(size: family == .systemMedium ? 40 : 34, weight: .medium, design: .rounded).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.7)
          if !timer.isCountUp {
            PhaseProgressBar(timer: timer, date: entry.date, tint: TempoWidgetPalette.phase(timer.mode))
          }
          HStack(spacing: 6) {
            Circle()
              .fill(timer.isRunning && !timer.hasEnded(at: entry.date) ? TempoWidgetPalette.phase(timer.mode) : .secondary.opacity(0.35))
              .frame(width: 6, height: 6)
            Text(timer.statusTitle(at: entry.date))
              .font(.caption2.weight(.medium))
              .foregroundStyle(.secondary)
              .lineLimit(1)
            Spacer()
            if #available(iOSApplicationExtension 17.0, *) {
              Button(intent: OpenTempoWidgetIntent(destination: .pomodoro)) {
                Image(systemName: "arrow.up.right")
                  .font(.caption.weight(.semibold))
              }
              .buttonStyle(.plain)
              .tint(.secondary)
            }
          }
        }
      }
      .widgetURL(URL(string: "qingxu://pomodoro"))
    }
  }
}

private struct OverviewWidgetView: View {
  let entry: TempoEntry

  private var timer: TimerSnapshot { entry.timer }

  var body: some View {
    TempoWidgetSurface {
      HStack(spacing: 16) {
        VStack(alignment: .leading, spacing: 8) {
          Label("今天", systemImage: "sun.horizon.fill")
            .font(.caption.weight(.semibold))
            .foregroundStyle(TempoWidgetPalette.accent)
          Text("\(entry.todayTaskCount)")
            .font(.system(size: 38, weight: .semibold, design: .rounded))
            .monospacedDigit()
          Text(entry.nextTodayTaskTitle ?? tempoLocalized(entry.todayTaskCount == 0 ? "今天已清空" : "项待办"))
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
            .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        Rectangle().fill(TempoWidgetPalette.hairline).frame(width: 1)

        VStack(alignment: .leading, spacing: 8) {
          HStack {
            Label(timer.modeTitle, systemImage: timer.symbol)
              .font(.caption.weight(.semibold))
              .foregroundStyle(TempoWidgetPalette.phase(timer.mode))
            Spacer()
            Text("\(entry.todayCompleted)/\(entry.dailyGoal)")
              .font(.caption2.weight(.semibold).monospacedDigit())
              .foregroundStyle(.secondary)
          }
          TimerClock(timer: timer, date: entry.date)
            .font(.system(size: 30, weight: .medium, design: .rounded).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.72)
          if !timer.isCountUp {
            PhaseProgressBar(timer: timer, date: entry.date, tint: TempoWidgetPalette.phase(timer.mode))
          }
          Text(timer.statusTitle(at: entry.date))
            .font(.caption2)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .widgetURL(URL(string: "qingxu://today"))
  }
}

private struct AmbientWidgetView: View {
  let entry: TempoEntry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    TempoWidgetSurface {
      VStack(alignment: .leading, spacing: 9) {
        HStack(alignment: .firstTextBaseline) {
          if let weather = entry.weather {
            Text("\(weather.temperature)°")
              .font(.system(size: family == .systemMedium ? 34 : 30, weight: .medium, design: .rounded))
              .monospacedDigit()
            VStack(alignment: .leading, spacing: 1) {
              Text(weather.text).font(.caption.weight(.semibold))
              Text(weather.cityName).font(.caption2).foregroundStyle(.secondary)
            }
          } else {
            Label("天气待刷新", systemImage: "cloud.sun")
              .font(.caption.weight(.semibold))
          }
          Spacer()
          Image(systemName: "quote.opening")
            .font(.caption)
            .foregroundStyle(TempoWidgetPalette.accent)
        }
        Spacer(minLength: 0)
        Text(entry.quote?.text ?? tempoLocalized("把今天真正重要的事做好。"))
          .font(family == .systemMedium ? .subheadline.weight(.medium) : .caption.weight(.medium))
          .lineLimit(family == .systemMedium ? 2 : 3)
        if let source = entry.quote?.source, !source.isEmpty {
          Text("— \(source)")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
      }
    }
    .widgetURL(URL(string: "qingxu://today"))
  }
}

private struct WidgetHeatmapView: View {
  let entry: TempoEntry
  private let spacing: CGFloat = 3

  var body: some View {
    TempoWidgetSurface {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Label("专注热力图", systemImage: "square.grid.3x3.fill")
            .font(.caption.weight(.semibold))
          Spacer()
          Text(tempoLocalizedFormat("今日 %d/%d", entry.todayCompleted, entry.dailyGoal))
            .font(.caption2.weight(.semibold).monospacedDigit())
            .foregroundStyle(.secondary)
        }
        // One column per week and one row per day, ending with today at the
        // bottom right, as many weeks as the widget has room for.
        GeometryReader { proxy in
          let cell = max(4, (proxy.size.height - spacing * 6) / 7)
          let fitting = max(1, Int((proxy.size.width + spacing) / (cell + spacing)))
          let weeks = min(fitting, max(1, availableWeeks))
          let first = entry.focusHeatmap.count - weeks * 7
          HStack(alignment: .top, spacing: spacing) {
            ForEach(0..<weeks, id: \.self) { week in
              VStack(spacing: spacing) {
                ForEach(0..<7, id: \.self) { day in
                  RoundedRectangle(cornerRadius: cell * 0.22, style: .continuous)
                    .fill(heatColor(level(at: first + week * 7 + day)))
                    .frame(width: cell, height: cell)
                }
              }
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
        }
      }
    }
    .widgetURL(URL(string: "qingxu://pomodoro"))
  }

  /// Weeks of data the app wrote, or an empty grid before it has written any.
  private var availableWeeks: Int {
    entry.focusHeatmap.isEmpty ? 26 : entry.focusHeatmap.count / 7
  }

  private func level(at index: Int) -> Int {
    entry.focusHeatmap.indices.contains(index) ? min(4, max(0, entry.focusHeatmap[index])) : 0
  }

  private func heatColor(_ level: Int) -> Color {
    switch level {
    case 1: return TempoWidgetPalette.accent.opacity(0.28)
    case 2: return TempoWidgetPalette.accent.opacity(0.48)
    case 3: return TempoWidgetPalette.accent.opacity(0.72)
    case 4: return TempoWidgetPalette.accent
    default: return Color.secondary.opacity(0.12)
    }
  }
}

struct TempoTodayWidget: Widget {
  let kind = "QingxuTodayWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: TempoProvider()) { entry in
      TodayWidgetView(entry: entry)
        .tempoWidgetBackground(TempoWidgetPalette.background)
    }
    .configurationDisplayName("今日任务")
    .description("快速查看今天还剩多少项任务。")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
  }
}

struct TempoFocusWidget: Widget {
  let kind = "QingxuFocusWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: TempoProvider()) { entry in
      FocusWidgetView(entry: entry)
        .tempoWidgetBackground(TempoWidgetPalette.background)
    }
    .configurationDisplayName("专注状态")
    .description("查看当前番茄钟，并快速回到专注页面。")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
  }
}

@available(iOSApplicationExtension 16.2, *)
struct TempoLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TempoPomodoroAttributes.self) { context in
      LiveActivityLockScreen(state: context.state)
        .activityBackgroundTint(TempoWidgetPalette.liveBackground)
        .activitySystemActionForegroundColor(TempoWidgetPalette.liveInk)
        .widgetURL(URL(string: "qingxu://pomodoro"))
    } dynamicIsland: { context in
      let state = context.state
      let timer = TimerSnapshot(state)
      let tint = TempoWidgetPalette.phase(live: timer)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          LiveTimerControls(timer: timer, tint: tint, size: 44)
            .padding(.leading, 6)
            .padding(.top, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          LivePhaseClock(timer: timer, tint: tint, clockSize: 34, labelSize: 13)
            .padding(.trailing, 6)
            .id(state.phaseID)
        }
        DynamicIslandExpandedRegion(.bottom) {
          LiveProgressFooter(state: state, timer: timer, tint: tint)
            .padding(.horizontal, 6)
            .padding(.top, 6)
        }
      } compactLeading: {
        LivePhaseRing(timer: timer, tint: tint, symbolSize: 9)
          .frame(width: 22, height: 22)
      } compactTrailing: {
        TimerClock(timer: timer, date: .now)
          .font(.system(size: 15, weight: .semibold, design: .rounded).monospacedDigit())
          .foregroundStyle(timer.isPaused ? TempoWidgetPalette.liveSecondary : tint)
          .multilineTextAlignment(.trailing)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
          .frame(width: 48, alignment: .trailing)
          .id(state.phaseID)
      } minimal: {
        LivePhaseRing(timer: timer, tint: tint, symbolSize: 9)
      }
      .widgetURL(URL(string: "qingxu://pomodoro"))
      .keylineTint(tint)
    }
  }
}

private extension TempoWidgetPalette {
  /// The phase colour on the dark Live Activity surface. A pause keeps the
  /// phase's colour on the buttons; only the clock dims.
  static func phase(live timer: TimerSnapshot) -> Color {
    timer.mode == "focus" ? liveAccent : liveBreak
  }
}

/// How far into the phase the timer is, as a ring around the phase symbol:
/// filling by itself while a countdown runs, still when paused, and a pause
/// glyph in place of the symbol while paused.
private struct LivePhaseRing: View {
  let timer: TimerSnapshot
  let tint: Color
  let symbolSize: CGFloat

  var body: some View {
    let glyph = Image(systemName: timer.isPaused ? "pause.fill" : timer.symbol)
      .font(.system(size: symbolSize, weight: .bold))
      .foregroundStyle(timer.isPaused ? TempoWidgetPalette.liveSecondary : tint)
    Group {
      if let interval = timer.liveInterval(at: .now) {
        ProgressView(timerInterval: interval, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          glyph
        }
      } else if timer.isCountUp {
        // A count-up has no end to measure against: a closed ring.
        ProgressView(value: timer.isRunning ? 1.0 : 0.0) {
          EmptyView()
        } currentValueLabel: {
          glyph
        }
      } else {
        ProgressView(value: timer.staticProgress(at: .now)) {
          EmptyView()
        } currentValueLabel: {
          glyph
        }
      }
    }
    .progressViewStyle(.circular)
    .tint(timer.isPaused ? TempoWidgetPalette.liveSecondary : tint)
    .accessibilityHidden(true)
  }
}

/// Pause or resume and stop, as round buttons, like the system timer's Live
/// Activity. They run in the app without opening it. A countdown that has
/// already ended waits for the app to move on, so it shows a full ring instead.
private struct LiveTimerControls: View {
  let timer: TimerSnapshot
  let tint: Color
  let size: CGFloat

  var body: some View {
    if timer.hasEnded(at: .now) {
      LivePhaseRing(timer: timer, tint: tint, symbolSize: size * 0.3)
        .frame(width: size, height: size)
    } else {
      HStack(spacing: size * 0.22) {
        Button(intent: TempoToggleTimerIntent()) {
          Image(systemName: timer.isRunning ? "pause.fill" : "play.fill")
            .font(.system(size: size * 0.38, weight: .bold))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.24), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(tempoLocalized(timer.isRunning ? "暂停" : "继续")))
        Button(intent: TempoStopTimerIntent()) {
          Image(systemName: "stop.fill")
            .font(.system(size: size * 0.32, weight: .bold))
            .foregroundStyle(TempoWidgetPalette.liveInk)
            .frame(width: size, height: size)
            .background(TempoWidgetPalette.liveInk.opacity(0.16), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(tempoLocalized("结束")))
      }
    }
  }
}

/// The phase name over the clock, right-aligned: what the timer is doing and
/// how long is left (or has passed, counting up).
private struct LivePhaseClock: View {
  let timer: TimerSnapshot
  let tint: Color
  let clockSize: CGFloat
  let labelSize: CGFloat

  var body: some View {
    VStack(alignment: .trailing, spacing: 0) {
      Text(phaseLabel)
        .font(.system(size: labelSize, weight: .semibold))
        .foregroundStyle(timer.isPaused ? TempoWidgetPalette.liveSecondary : tint)
        .lineLimit(1)
      TimerClock(timer: timer, date: .now)
        .font(.system(size: clockSize, weight: .semibold, design: .rounded).monospacedDigit())
        .foregroundStyle(timer.isPaused ? TempoWidgetPalette.liveSecondary : TempoWidgetPalette.liveInk)
        .multilineTextAlignment(.trailing)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .contentTransition(.numericText(countsDown: !timer.isCountUp))
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .accessibilityElement(children: .combine)
  }

  private var phaseLabel: String {
    if timer.hasEnded(at: .now) { return tempoLocalized("本轮已结束") }
    if timer.isPaused { return tempoLocalizedFormat("%@ · 已暂停", timer.modeTitle) }
    return timer.modeTitle
  }
}

/// The phase's progress bar (countdowns only) over a line on today's goal.
@available(iOSApplicationExtension 16.2, *)
private struct LiveProgressFooter: View {
  let state: TempoPomodoroAttributes.ContentState
  let timer: TimerSnapshot
  let tint: Color

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if !timer.isCountUp {
        PhaseProgressBar(timer: timer, date: .now, tint: timer.isPaused ? TempoWidgetPalette.liveSecondary : tint)
      }
      HStack(spacing: 6) {
        Image(systemName: state.todayCompleted >= state.dailyGoal ? "checkmark.circle.fill" : "target")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(state.todayCompleted >= state.dailyGoal ? TempoWidgetPalette.liveBreak : TempoWidgetPalette.liveSecondary)
        Text(goalSummary(state))
          .font(.system(size: 13, weight: .medium).monospacedDigit())
          .foregroundStyle(TempoWidgetPalette.liveSecondary)
          .lineLimit(1)
      }
      .accessibilityElement(children: .combine)
    }
  }
}

/// Today's count against the goal, with what is left of it.
@available(iOSApplicationExtension 16.2, *)
private func goalSummary(_ state: TempoPomodoroAttributes.ContentState) -> String {
  let remaining = max(0, state.dailyGoal - state.todayCompleted)
  return remaining == 0
    ? tempoLocalizedFormat("今日 %d/%d · 目标已完成", state.todayCompleted, state.dailyGoal)
    : tempoLocalizedFormat("今日 %d/%d · 还差 %d 个", state.todayCompleted, state.dailyGoal, remaining)
}

/// The Lock Screen banner: the buttons on the left, the phase and a large
/// clock on the right, then the progress and today's goal.
@available(iOSApplicationExtension 16.2, *)
private struct LiveActivityLockScreen: View {
  let state: TempoPomodoroAttributes.ContentState

  var body: some View {
    let timer = TimerSnapshot(state)
    let tint = TempoWidgetPalette.phase(live: timer)
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .center, spacing: 12) {
        LiveTimerControls(timer: timer, tint: tint, size: 50)
        LivePhaseClock(timer: timer, tint: tint, clockSize: 44, labelSize: 15)
          .id(state.phaseID)
      }
      LiveProgressFooter(state: state, timer: timer, tint: tint)
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 16)
  }
}

struct TempoOverviewWidget: Widget {
  let kind = "QingxuOverviewWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: TempoProvider()) { entry in
      OverviewWidgetView(entry: entry)
        .tempoWidgetBackground(TempoWidgetPalette.background)
    }
    .configurationDisplayName("今日总览")
    .description("在一个简洁组件中查看任务与实时专注状态。")
    .supportedFamilies([.systemMedium])
  }
}

struct TempoAmbientWidget: Widget {
  let kind = "QingxuAmbientWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: TempoProvider()) { entry in
      AmbientWidgetView(entry: entry)
        .tempoWidgetBackground(TempoWidgetPalette.background)
    }
    .configurationDisplayName("天气与一言")
    .description("安静地查看天气与每日一句。")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

struct TempoHeatmapWidget: Widget {
  let kind = "QingxuHeatmapWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: TempoProvider()) { entry in
      WidgetHeatmapView(entry: entry)
        .tempoWidgetBackground(TempoWidgetPalette.background)
    }
    .configurationDisplayName("专注热力图")
    .description("以简洁热力图查看最近几个月的专注节奏。")
    .supportedFamilies([.systemMedium])
  }
}

@main
struct TempoWidgetBundle: WidgetBundle {
  @WidgetBundleBuilder
  var body: some Widget {
    TempoTodayWidget()
    TempoFocusWidget()
    TempoOverviewWidget()
    TempoAmbientWidget()
    TempoHeatmapWidget()
    TempoLiveActivity()
  }
}
