import SwiftUI
import TempoRuntime
import UIKit

struct TempoRuntimeScreen: View {
  let route: AppTab
  @State private var runtimeMounted = false
  @State private var runtimeReady = false
  @State private var startupTimedOut = false
  @State private var runtimeGeneration = UUID()
  @State private var embeddedFallbackRequested = TempoRuntimeRecovery.resetPending

  var body: some View {
    ZStack(alignment: .top) {
      if runtimeMounted {
        ReactNativeView(
          moduleName: "main",
          initialProps: [
            "route": route.runtimeRoute,
            "locale": Locale.current.identifier,
            "palette": "abyss",
          ]
        )
        .id(runtimeGeneration)
        // Under the status bar too, so the screens library's dimming of the
        // page underneath a push or back swipe covers the whole page: from
        // the safe area down it left the status bar strip bright. The pages
        // reserve the status bar's height themselves (NativeChromeGap).
        .ignoresSafeArea(edges: [.top, .bottom])
      }

      TempoRuntimeChrome(selection: route)

      if !runtimeReady {
        runtimePlaceholder
      }
    }
    .task(id: runtimeGeneration) {
      runtimeMounted = false
      runtimeReady = false
      startupTimedOut = false
      // Let the native launch overlay commit its first frame before creating
      // the Expo factory/root view. Startup work must not delay that frame.
      do {
        try await Task.sleep(for: .milliseconds(120))
        try Task.checkCancellation()
      } catch { return }
      ReactNativeHostManager.shared.initialize()
      runtimeMounted = true
      try? await Task.sleep(for: .seconds(8))
      guard !Task.isCancelled, !runtimeReady else { return }
      startupTimedOut = true
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoRuntimeReady)) { _ in
      runtimeReady = true
      startupTimedOut = false
      sendRoute()
    }
    .onChange(of: route) { _, _ in
      sendRoute()
    }
  }

  private func sendRoute() {
    TempoNativeRegistry.shared.sendCommand(
      "navigate",
      payload: ["route": route.runtimeRoute]
    )
  }

  private var runtimePlaceholder: some View {
    VStack(spacing: 14) {
      if startupTimedOut {
        Image(systemName: "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90")
          .font(.system(size: 28, weight: .medium))
          .foregroundStyle(TempoPalette.accent)
        Text("界面运行时没有连接")
          .font(.system(size: 18, weight: .semibold))
          .foregroundStyle(TempoPalette.ink)
        Text("已保留原生导航，可重新加载当前页面。")
          .font(.system(size: 14))
          .foregroundStyle(TempoPalette.quiet)
        Button {
          runtimeGeneration = UUID()
        } label: {
          Text("重新加载").tempoChoiceLabel()
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .tint(TempoPalette.accentFill)
        // A downloaded update that never finishes starting can't be fixed by
        // reloading it. Fall back to the pages built into this install.
        if embeddedFallbackRequested {
          Text("完全退出 Tempo 再打开，就会改用安装包自带的界面。")
            .font(.system(size: 14))
            .foregroundStyle(TempoPalette.quiet)
            .multilineTextAlignment(.center)
        } else {
          Button {
            TempoRuntimeRecovery.requestReset()
            embeddedFallbackRequested = true
          } label: {
            Text("改用内置界面").tempoChoiceLabel()
          }
          .buttonStyle(.bordered)
          .buttonBorderShape(.capsule)
          .tint(TempoPalette.accent)
        }
      } else {
        ProgressView()
          .tint(TempoPalette.accent)
        Text("正在载入")
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(TempoPalette.quiet)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(TempoPalette.background)
  }
}

// iOS 26 navigation bar geometry, measured on the system bar of the settings
// pages: 44pt glass buttons on the 16pt margin, centered 32pt below the safe
// area. 10pt from the safe area puts ours on that line, the middle of the
// 64pt band the runtime keeps clear (NativeChromeGap), so titles, the
// timer's segmented control and the system headers all share one height.
private let chromeButtonSize: CGFloat = 44

private struct TempoRuntimeChrome: View {
  @EnvironmentObject private var store: AppStore
  @State private var searchExpanded = false
  @State private var searchText = ""
  @State private var retainedTool: AppTab?
  @State private var progressTool: AppTab?
  @State private var toolVisibility = 0.0
  @FocusState private var searchFocused: Bool
  /// Whether the runtime leaves Today's title and month to the shell.
  @State private var calendarSupported = false
  @State private var calendarExpanded = UserDefaults.standard.bool(forKey: "TempoScreenshotCalendar")
  @State private var calendarDate = Date()
  let selection: AppTab

  private var isToolContext: Bool {
    selection == .tools || selection == .pomodoro || selection == .rss
  }

  // Keep the departing controls mounted while the page is being popped.
  private var route: AppTab { isToolContext ? retainedTool ?? selection : selection }
  private var chromeVisibility: Double { isToolContext ? toolVisibility : 1 }
  private var showsCalendar: Bool { calendarSupported && selection == .today && !searchExpanded }
  private var calendarOpen: Bool { showsCalendar && calendarExpanded }

  var body: some View {
    ZStack(alignment: .top) {
      if searchExpanded {
        Color.clear
          .contentShape(Rectangle())
          .ignoresSafeArea()
          .onTapGesture(perform: closeSearch)
      }

      // The open calendar dims the page a little. Touching the page, to tap
      // or to scroll, folds the calendar back into the title.
      if calendarOpen {
        Color.black.opacity(0.16)
          .ignoresSafeArea()
          .contentShape(Rectangle())
          .gesture(DragGesture(minimumDistance: 0).onChanged { _ in foldCalendar() })
          .transition(.opacity)
          .accessibilityHidden(true)
      }

      HStack(spacing: 10) {
        if (route == .pomodoro || route == .rss) && !searchExpanded {
          Button {
            NotificationCenter.default.post(name: .tempoOpenTool, object: nil)
            TempoFeedback.impact()
          } label: {
            Image(systemName: "chevron.left")
              .font(.system(size: 17, weight: .semibold))
              .foregroundStyle(TempoPalette.ink)
              .frame(width: chromeButtonSize, height: chromeButtonSize)
              .contentShape(Circle())
          }
          .buttonStyle(.plain)
          .tempoFloatingSurface()
          .accessibilityLabel(TempoL10n.string("返回工具"))
        }
        if searchExpanded || route == .inbox || route == .today || route == .rss {
          searchControl
        }

        Spacer()

        if route == .pomodoro {
          optionsMenu
        } else if route != .settings && route != .tools {
          // Adding is the page's main action, so it gets its own button
          // instead of hiding in the menu.
          HStack(spacing: 10) {
            if let add = addCommand {
              chromeButton("plus", command: add)
            }
            optionsMenu
          }
          .allowsHitTesting(!searchExpanded)
          .opacity(searchExpanded ? 0 : 1)
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .opacity(calendarOpen ? 0 : chromeVisibility)
      .allowsHitTesting(chromeVisibility > 0.98 && selection != .tools && !calendarOpen)
      .accessibilityHidden(chromeVisibility < 0.98 || selection == .tools || calendarOpen)

      if showsCalendar {
        TodayCalendarControl(selected: $calendarDate, expanded: $calendarExpanded)
          .padding(.top, 12)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .onAppear {
      if selection == .pomodoro || selection == .rss {
        retainedTool = selection
        toolVisibility = 1
      }
    }
    .onChange(of: selection) { previous, current in
      if searchExpanded || !searchText.isEmpty {
        closeSearch()
      }
      if current != .today && calendarExpanded {
        calendarExpanded = false
      }
      // The page may have been rebuilt while away; give it the day again.
      if current == .today { sendCalendar() }
      if current == .pomodoro || current == .rss {
        retainedTool = current
        // Compatible fallback for an older OTA bundle without progress events.
        // A live native-stack progress stream always takes precedence.
        if previous == .tools && progressTool != current {
          toolVisibility = 0
          withAnimation(.easeInOut(duration: 0.28)) { toolVisibility = 1 }
        } else if previous != .tools {
          toolVisibility = 1
        }
      } else if current == .tools {
        if progressTool != previous {
          withAnimation(.easeInOut(duration: 0.28)) { toolVisibility = 0 }
        }
      } else {
        retainedTool = nil
        progressTool = nil
        toolVisibility = 0
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoToolChromeProgress)) { notification in
      guard isToolContext,
            let name = notification.userInfo?["route"] as? String,
            let progress = (notification.userInfo?["progress"] as? NSNumber)?.doubleValue,
            progress.isFinite else { return }
      let tool: AppTab = name == "focus" ? .pomodoro : .rss
      guard selection == .tools || selection == tool else { return }
      // Values are already animated by UIKit's navigation transition. Adding
      // a second SwiftUI animation would lag behind an interactive back swipe.
      var transaction = Transaction(animation: nil)
      transaction.disablesAnimations = true
      withTransaction(transaction) {
        retainedTool = tool
        progressTool = tool
        toolVisibility = min(max(progress, 0), 1)
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoRuntimeReady)) { notification in
      let features = notification.userInfo?["features"] as? [String] ?? []
      calendarSupported = features.contains("today.nativeCalendar")
      if calendarSupported { sendCalendar() }
    }
    .onChange(of: calendarDate) { _, _ in sendCalendar() }
    .onChange(of: calendarExpanded) { _, _ in sendCalendar() }
  }

  private var addCommand: String? {
    switch route {
    case .inbox, .today: "newTask"
    case .rss: "addFeed"
    default: nil
    }
  }

  private var searchControl: some View {
    HStack(spacing: 0) {
      Button {
        if searchExpanded {
          searchFocused = true
        } else {
          openSearch()
        }
      } label: {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(searchExpanded ? TempoPalette.quiet : TempoPalette.ink)
          .frame(width: chromeButtonSize, height: chromeButtonSize)
          .contentShape(Circle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(TempoL10n.string("搜索"))

      TextField(searchPlaceholder, text: $searchText)
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(TempoPalette.ink)
        .tint(TempoPalette.accent)
        .submitLabel(.search)
        .focused($searchFocused)
        .disabled(!searchExpanded)
        .opacity(searchExpanded ? 1 : 0)
        .frame(width: searchExpanded ? searchExpandedWidth - chromeButtonSize * 2 : 0, alignment: .leading)
        .onChange(of: searchText) { _, value in
          TempoNativeRegistry.shared.sendCommand("search", payload: ["query": value, "active": searchExpanded])
        }

      Button(action: closeSearch) {
        Image(systemName: "xmark.circle.fill")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(TempoPalette.quiet)
          .frame(width: searchExpanded ? chromeButtonSize : 0, height: chromeButtonSize)
      }
      .buttonStyle(.plain)
      .disabled(!searchExpanded)
      .opacity(searchExpanded ? 1 : 0)
      .accessibilityLabel(TempoL10n.string("关闭搜索"))
    }
    .frame(width: searchExpanded ? searchExpandedWidth : chromeButtonSize, height: chromeButtonSize)
    .clipped()
    .tempoSearchSurface()
    .animation(TempoMotion.adapted(TempoMotion.chrome), value: searchExpanded)
  }

  private var searchExpandedWidth: CGFloat {
    min(320, max(220, UIScreen.main.bounds.width - 96))
  }

  private var searchPlaceholder: String {
    switch route {
    case .inbox: TempoL10n.string("搜索收集箱")
    case .today: TempoL10n.string("搜索这一天")
    case .rss: TempoL10n.string("搜索标题、来源或摘要")
    default: TempoL10n.string("搜索")
    }
  }

  private func openSearch() {
    withTempoAnimation(TempoMotion.chrome) {
      searchExpanded = true
      searchFocused = true
    }
    TempoNativeRegistry.shared.sendCommand("search", payload: ["query": searchText, "active": true])
    TempoFeedback.impact()
  }

  private func closeSearch() {
    withTempoAnimation(TempoMotion.chrome) {
      searchFocused = false
      searchExpanded = false
    }
    searchText = ""
    TempoNativeRegistry.shared.sendCommand("search", payload: ["query": "", "active": false])
  }

  private func chromeButton(_ symbol: String, command: String) -> some View {
    Button {
      TempoNativeRegistry.shared.sendCommand(command)
      TempoFeedback.impact()
    } label: {
      Image(systemName: symbol)
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(TempoPalette.ink)
        .frame(width: chromeButtonSize, height: chromeButtonSize)
        .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .tempoFloatingSurface()
    .accessibilityLabel(TempoL10n.string(chromeAccessibilityLabel(command)))
  }

  private var optionsMenu: some View {
    Menu {
      switch route {
      case .inbox:
        commandButton("显示已完成", symbol: "checkmark.circle", command: "showCompleted")
        commandButton("隐藏已完成", symbol: "circle", command: "hideCompleted")
      case .today:
        // Hidden until AI is set up: an entry that only says "not configured"
        // is a dead end.
        if store.aiSettings.isConfigured(syncSettings: store.syncSettings) {
          commandButton("AI 助手", symbol: "sparkles", command: "aiAssistant")
          Divider()
        }
        commandButton("回到今天", symbol: "calendar", command: "returnToday")
        Divider()
        commandButton("显示已完成", symbol: "checkmark.circle", command: "showCompleted")
        commandButton("隐藏已完成", symbol: "circle", command: "hideCompleted")
      case .pomodoro:
        commandButton("专注统计", symbol: "chart.xyaxis.line", command: "statistics")
        commandButton("计时设置", symbol: "slider.horizontal.3", command: "timerSettings")
      case .rss:
        commandButton("刷新全部", symbol: "arrow.clockwise", command: "refreshFeeds")
        Divider()
        commandButton("全部标为已读", symbol: "checkmark.circle", command: "markAllRead")
        Divider()
        commandButton("管理订阅", symbol: "list.bullet", command: "manageFeeds")
      case .settings, .tools:
        EmptyView()
      }
    } label: {
      Image(systemName: "ellipsis")
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(TempoPalette.ink)
        .frame(width: chromeButtonSize, height: chromeButtonSize)
        .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .tempoFloatingSurface()
    .accessibilityLabel(TempoL10n.string("更多"))
  }

  private func commandButton(_ title: String, symbol: String, command: String) -> some View {
    Button {
      send(command)
    } label: {
      Label(TempoL10n.string(title), systemImage: symbol)
    }
  }

  /// The runtime keeps one command at a time, so the day and whether the
  /// calendar covers the page travel together.
  private func sendCalendar() {
    guard calendarSupported else { return }
    TempoNativeRegistry.shared.sendCommand(
      "calendar",
      payload: ["date": TodayCalendarControl.key(calendarDate), "active": calendarExpanded]
    )
  }

  private func foldCalendar() {
    guard calendarExpanded else { return }
    withTempoAnimation(TempoMotion.panel) { calendarExpanded = false }
  }

  private func send(_ command: String) {
    if command == "returnToday" && calendarSupported {
      calendarDate = .now
      TempoFeedback.impact()
      return
    }
    TempoNativeRegistry.shared.sendCommand(command)
    TempoFeedback.impact()
  }

  private func chromeAccessibilityLabel(_ command: String) -> String {
    switch command {
    case "search": "搜索"
    case "statistics": "专注统计"
    case "timerSettings": "计时设置"
    case "newTask": "新建任务"
    case "addFeed": "添加订阅"
    default: "更多"
    }
  }
}

private extension AppTab {
  var runtimeRoute: String {
    switch self {
    case .inbox: "inbox"
    case .today: "today"
    case .pomodoro: "focus"
    case .rss: "rss"
    case .settings: "settings"
    case .tools: "tools"
    }
  }
}
