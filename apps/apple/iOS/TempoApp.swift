import SwiftUI
import UIKit

@main
struct TempoApp: App {
  @State private var services = TempoAppServices.shared

  init() {
    // Before anything starts the runtime: drop downloaded updates if the
    // person asked to fall back to the built-in pages last time.
    TempoRuntimeRecovery.applyPendingReset()
    // The Live Activity's pause, resume and stop buttons run here, also when
    // the system starts the app in the background just for them.
    TempoTimerControl.handler = { action in
      let store = TempoAppServices.shared.store
      switch action {
      case .toggle: store.togglePomodoro()
      case .stop: store.stopPomodoro()
      }
      await SystemFeatures.syncLiveActivity(store.pomodoro)
    }
    if #unavailable(iOS 26.0) {
      let appearance = UITabBarAppearance()
      appearance.configureWithTransparentBackground()
      appearance.backgroundEffect = UIBlurEffect(style: .systemUltraThinMaterial)
      appearance.backgroundColor = .clear
      appearance.shadowColor = UIColor.separator.withAlphaComponent(0.18)
      for layout in [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance,
                     appearance.compactInlineLayoutAppearance] {
        layout.normal.titleTextAttributes = [.foregroundColor: UIColor.secondaryLabel]
        layout.selected.titleTextAttributes = [.foregroundColor: TempoPalette.tabSelected]
      }
      UITabBar.appearance().standardAppearance = appearance
      UITabBar.appearance().scrollEdgeAppearance = appearance
    }
  }

  var body: some Scene {
    WindowGroup {
      TempoStartupView(services: services)
        .tint(TempoPalette.accent)
    }
    .backgroundTask(.appRefresh(RSSBackgroundRefresh.identifier)) {
      await services.rssStore.refresh()
      RSSBackgroundRefresh.schedule()
    }
  }
}

// Keep disk/keychain hydration and system-surface work out of the first-frame
// path. The launch overlay does not depend on any application services.
@MainActor
private final class TempoAppServices {
  /// One set for the process, shared with the Live Activity's intents.
  static let shared = TempoAppServices()

  lazy var store = AppStore()
  lazy var rssStore = RSSStore()
  lazy var updateChecker = AppUpdateChecker()
}

private struct TempoStartupView: View {
  let services: TempoAppServices
  @State private var contentMounted = false
  @State private var showingLaunchExperience = true
  @State private var contentVisibility = 0.0
  @State private var runtimeReady = false
  // `-TempoInitialTab <tab>` opens a tab directly. The screenshot script
  // uses it: tempo:// links from simctl stop at an "Open in Tempo?" prompt.
  @State private var selection = AppTab(destination: UserDefaults.standard.string(forKey: "TempoInitialTab"))
  @AppStorage(TempoPreferenceKey.appearance) private var appearance = "system"

  var body: some View {
    ZStack {
      TempoPalette.background.ignoresSafeArea()
      if contentMounted {
        iOSRootView(
          showingLaunchExperience: showingLaunchExperience,
          launchContentVisibility: contentVisibility,
          selection: $selection
        )
        .environmentObject(services.store)
        .environmentObject(services.rssStore)
        .environmentObject(services.updateChecker)
      }
      if showingLaunchExperience {
        TempoLaunchExperience(contentVisibility: $contentVisibility, isContentReady: runtimeReady) {
          showingLaunchExperience = false
          TempoScreenshotSignal.contentShown()
        }
        .zIndex(10)
      }
    }
    .task {
      // Yield a render interval so the launch artwork is already on screen
      // before local hydration or the brownfield runtime can occupy the main thread.
      do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
      contentMounted = true
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoRuntimeReady)) { _ in
      runtimeReady = true
    }
    // Cold-launch URLs may arrive before services/content are mounted.
    .onOpenURL { url in
      selection = AppTab(destination: url.host)
    }
    .preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
  }
}

/// The screenshot script (Tests/Screenshots/capture.sh) waits for this file
/// instead of a fixed delay: it appears once the launch artwork has handed
/// over to the page, with the runtime's first snapshot on screen.
private enum TempoScreenshotSignal {
  static func contentShown() {
    guard UserDefaults.standard.bool(forKey: "TempoScreenshotMode") else { return }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("tempo-screenshot-ready")
    FileManager.default.createFile(atPath: file.path, contents: Data())
  }
}

private struct iOSRootView: View {
  let showingLaunchExperience: Bool
  let launchContentVisibility: Double
  @Binding var selection: AppTab
  @EnvironmentObject private var store: AppStore
  @EnvironmentObject private var updateChecker: AppUpdateChecker
  @EnvironmentObject private var rssStore: RSSStore
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase
  @State private var availableUpdate: TempoRelease?
  @State private var runtimeNavigationDepth = 0
  @State private var runtimeTabVisibility: CGFloat = 1
  // The bar leaves as a tool's page comes in, the way it does for Settings'
  // pages, following the same native-stack progress as the tool's own chrome.
  @State private var toolTabVisibility: CGFloat = 1
  @State private var toolProgressStreams = false
  @AppStorage(TempoPreferenceKey.moduleOrder) private var moduleOrder = TempoModuleOrder.defaultValue

  var body: some View {
    GeometryReader { geometry in
      ZStack(alignment: .bottom) {
        TempoPalette.background.ignoresSafeArea()

        // Keep the Brownfield host's size stable while the native tab bar follows
        // React Navigation's interactive transition as an independent overlay.
        TempoRuntimeScreen(route: selection)
          .opacity(launchContentVisibility)
          .allowsHitTesting(!showingLaunchExperience)
          .accessibilityHidden(showingLaunchExperience)

        TempoNativeTabBar(
          selection: Binding(
            get: { selection == .pomodoro || selection == .rss ? .tools : selection },
            set: { selection = $0 }
          ),
          visibleTabs: visibleTabs
        ) {
          openDeveloperTools()
        }
        .frame(height: 49 + geometry.safeAreaInsets.bottom)
        .opacity(tabVisibility * launchContentVisibility)
        .allowsHitTesting(tabVisibility > 0.98 && !showingLaunchExperience)
        .accessibilityHidden(showingLaunchExperience || tabVisibility < 0.98)
      }
      .ignoresSafeArea(edges: .bottom)
    }
    .onChange(of: showingLaunchExperience) { _, showing in
      // The screenshot script launches with `-TempoScreenshotMode YES`: an
      // update prompt would cover every shot.
      guard !showing, !UserDefaults.standard.bool(forKey: "TempoScreenshotMode") else { return }
      checkForUpdates()
    }
    .onChange(of: selection) { previous, current in
      runtimeNavigationDepth = 0
      runtimeTabVisibility = 1
      updateToolTabVisibility(from: previous, to: current)
      guard !showingLaunchExperience else { return }
      TempoFeedback.impact(intensity: 0.78)
    }
    .onChange(of: scenePhase) { phase in
      if phase == .active {
        consumePendingWidgetDestination()
        refreshActiveScene()
      } else if phase == .background {
        RSSBackgroundRefresh.schedule()
      }
    }
    .alert(item: $availableUpdate) { release in
      Alert(
        title: Text(TempoL10n.format("发现新版本 v%@", release.version)),
        message: Text(updateMessage(release)),
        primaryButton: .default(Text(TempoL10n.string("直接下载"))) {
          openURL(release.iOSAsset?.browserDownloadURL ?? release.htmlURL)
        },
        secondaryButton: .cancel(Text(TempoL10n.string("稍后")))
      )
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoOpenDeveloperTools)) { _ in
      openDeveloperTools()
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoOpenTool)) { notification in
      switch notification.userInfo?["tool"] as? String {
      case "pomodoro": selection = .pomodoro
      case "rss": selection = .rss
      default: selection = .tools
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoRuntimeNavigationDepth)) { notification in
      runtimeNavigationDepth = notification.userInfo?["depth"] as? Int ?? 0
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoToolChromeProgress)) { notification in
      // The push starts on touch, before the selection catches up with it.
      guard selection == .tools || Self.isTool(selection),
            let progress = (notification.userInfo?["progress"] as? NSNumber)?.doubleValue,
            progress.isFinite else { return }
      // Already animated by UIKit's transition; a SwiftUI animation on top
      // would lag behind an interactive back swipe.
      var transaction = Transaction(animation: nil)
      transaction.disablesAnimations = true
      withTransaction(transaction) {
        toolProgressStreams = true
        toolTabVisibility = 1 - CGFloat(min(max(progress, 0), 1))
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: .tempoRuntimeNavigationProgress)) { notification in
      let value = (notification.userInfo?["progress"] as? NSNumber)?.doubleValue ?? 0
      runtimeTabVisibility = CGFloat(min(max(value, 0), 1))
    }
    .onAppear {
      // A cold-launch link can mount this view already on a tool, and
      // onChange doesn't report a starting value.
      toolTabVisibility = Self.isTool(selection) ? 0 : 1
      TempoNativeRegistry.shared.connect(
        store: store,
        rssStore: rssStore,
        updateChecker: updateChecker
      )
      consumePendingWidgetDestination()
      // The scene can already be active when deferred content first mounts.
      if scenePhase == .active { refreshActiveScene() }
      RSSBackgroundRefresh.schedule()
    }
  }

  private var tabVisibility: CGFloat { min(runtimeTabVisibility, toolTabVisibility) }

  private static func isTool(_ tab: AppTab) -> Bool { tab == .pomodoro || tab == .rss }

  private func updateToolTabVisibility(from previous: AppTab, to current: AppTab) {
    let within = (previous == .tools || Self.isTool(previous)) && (current == .tools || Self.isTool(current))
    if within, toolProgressStreams {
      // The page is being pushed or popped; its progress moves the bar.
      return
    }
    if within {
      // An older runtime without progress events: fade with the push instead.
      withAnimation(.easeInOut(duration: 0.28)) { toolTabVisibility = Self.isTool(current) ? 0 : 1 }
    } else {
      // Opened straight into a tool (a link or a widget), or left the tools.
      toolTabVisibility = Self.isTool(current) ? 0 : 1
    }
  }

  private func refreshActiveScene() {
    Task {
      await store.syncNow()
      await rssStore.syncNow()
      await rssStore.refreshIfNeeded()
    }
  }

  private var visibleTabs: [AppTab] {
    TempoNavigationPolicy.visibleTabs(order: TempoModuleOrder.decode(moduleOrder))
  }

  private func consumePendingWidgetDestination() {
    let defaults = UserDefaults(suiteName: "group.one.darker.qingxu")
    guard let rawValue = defaults?.string(forKey: "pendingWidgetDestination") else { return }
    defaults?.removeObject(forKey: "pendingWidgetDestination")
    switch rawValue {
    case "pomodoro": selection = .pomodoro
    default: selection = .today
    }
  }

  private func openDeveloperTools() {
    selection = .settings
    DispatchQueue.main.async {
      TempoNativeRegistry.shared.sendCommand("openDeveloperTools")
    }
  }

  private func checkForUpdates() {
    Task {
      if let release = await updateChecker.check() {
        availableUpdate = release
      }
    }
  }

  private func updateMessage(_ release: TempoRelease) -> String {
    ReleaseNotes.summary(release.body) ?? TempoL10n.string("新版本已经发布，可前往 GitHub 下载 IPA。")
  }
}

private struct TempoNativeTabBar: UIViewRepresentable {
  @Binding var selection: AppTab
  let visibleTabs: [AppTab]
  let onReveal: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(selection: $selection, visibleTabs: visibleTabs, onReveal: onReveal)
  }

  func makeUIView(context: Context) -> UITabBar {
    let tabBar = UITabBar(frame: .zero)
    tabBar.delegate = context.coordinator
    // Selected item in system blue, the rest in ink, like Apple's own apps.
    tabBar.tintColor = TempoPalette.tabSelected
    tabBar.unselectedItemTintColor = TempoPalette.tabInk
    context.coordinator.installGestures(on: tabBar)
    TempoTabBarMotion.prewarm()
    return tabBar
  }

  func updateUIView(_ tabBar: UITabBar, context: Context) {
    context.coordinator.selection = $selection
    context.coordinator.onReveal = onReveal
    context.coordinator.visibleTabs = visibleTabs
    let titles = tabBar.items?.compactMap(\.title) ?? []
    if titles != visibleTabs.map(\.title) {
      context.coordinator.motion.stop()
      tabBar.items = visibleTabs.enumerated().map { index, tab in
        let image = TempoTabBarMotion.Icon(rawValue: tab.rawValue)
          .flatMap { TempoTabBarMotion.image(for: $0) } ?? UIImage(systemName: tab.symbol)
        // The idle artwork is identical in both states. Motion updates the
        // selected artwork directly without changing the other tab image.
        let item = UITabBarItem(title: tab.title, image: image, selectedImage: image)
        item.tag = index
        return item
      }
    }
    if let index = visibleTabs.firstIndex(of: selection),
       let items = tabBar.items,
       items.indices.contains(index),
       tabBar.selectedItem !== items[index] {
      context.coordinator.motion.stop()
      tabBar.selectedItem = items[index]
    }
  }

  static func dismantleUIView(_ tabBar: UITabBar, coordinator: Coordinator) {
    coordinator.motion.stop()
  }

  @MainActor
  final class Coordinator: NSObject, UITabBarDelegate, UIGestureRecognizerDelegate {
    let motion = TempoTabBarMotion()
    var selection: Binding<AppTab>
    var onReveal: () -> Void
    var visibleTabs: [AppTab]

    init(selection: Binding<AppTab>, visibleTabs: [AppTab], onReveal: @escaping () -> Void) {
      self.selection = selection
      self.visibleTabs = visibleTabs
      self.onReveal = onReveal
    }

    func installGestures(on tabBar: UITabBar) {
      // Neither gesture may hold back the bar's own touches. A four-tap
      // recognizer waits after every lift to see whether another tap follows,
      // and by default UIKit keeps the lift from the tab buttons meanwhile:
      // the glass selection stayed pressed and sprang back late.
      let tap = UITapGestureRecognizer(target: self, action: #selector(handleFourTaps(_:)))
      tap.numberOfTapsRequired = 4
      tap.cancelsTouchesInView = false
      tap.delaysTouchesEnded = false
      tap.delegate = self

      let longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
      longPress.minimumPressDuration = 0.65
      longPress.cancelsTouchesInView = false
      longPress.delaysTouchesEnded = false
      longPress.delegate = self

      tabBar.addGestureRecognizer(tap)
      tabBar.addGestureRecognizer(longPress)
    }

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
      guard visibleTabs.indices.contains(item.tag) else { return }
      // Tapping the tab that is already selected plays no icon clip, as in
      // Apple's apps. It still writes the selection: Tools reads as selected
      // inside a tool, and tapping it there goes back to the tools list.
      let reselected = selection.wrappedValue == visibleTabs[item.tag]
      selection.wrappedValue = visibleTabs[item.tag]
      if !reselected, let icon = TempoTabBarMotion.Icon(rawValue: visibleTabs[item.tag].rawValue) {
        motion.play(icon, on: item, in: tabBar)
      }
    }

    @objc private func handleFourTaps(_ recognizer: UITapGestureRecognizer) {
      guard recognizer.state == .ended,
            let tabBar = recognizer.view as? UITabBar,
            isSettingsItem(at: recognizer.location(in: tabBar), in: tabBar)
      else { return }
      reveal()
    }

    @objc private func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
      guard recognizer.state == .began,
            let tabBar = recognizer.view as? UITabBar,
            isSettingsItem(at: recognizer.location(in: tabBar), in: tabBar)
      else { return }
      reveal()
    }

    private func reveal() {
      TempoFeedback.impact(.medium)
      onReveal()
    }

    private func isSettingsItem(at point: CGPoint, in tabBar: UITabBar) -> Bool {
      guard
            let items = tabBar.items,
            !items.isEmpty,
            tabBar.bounds.width > 0 else { return false }
      let rawIndex = Int((point.x / tabBar.bounds.width) * CGFloat(items.count))
      let visualIndex = min(items.count - 1, max(0, rawIndex))
      let index = tabBar.effectiveUserInterfaceLayoutDirection == .rightToLeft
        ? items.count - 1 - visualIndex
        : visualIndex
      return items[index].title == AppTab.settings.title
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { true }

  }
}

private extension AppTab {
  /// The tab a tempo:// host or launch argument names; Today otherwise.
  init(destination: String?) {
    switch destination {
    case "inbox": self = .inbox
    case "pomodoro": self = .pomodoro
    case "rss": self = .rss
    case "tools": self = .tools
    case "settings": self = .settings
    default: self = .today
    }
  }
}
