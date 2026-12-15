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
          visibleTabs: visibleTabs,
          store: store,
          showsTimer: showsTimerAccessory,
          onOpenTimer: { selection = .pomodoro },
          onReveal: openDeveloperTools
        )
        // Only the band along the bottom: the bar, and the running timer above
        // it. The runtime underneath keeps the rest of the screen.
        .frame(height: 49 + geometry.safeAreaInsets.bottom + (showsTimerAccessory ? 72 : 0))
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

  /// The running or paused timer hangs above the bar on every page but its own.
  private var showsTimerAccessory: Bool {
    guard #available(iOS 26.0, *) else { return false }
    return store.pomodoro.status != .idle && selection != .pomodoro
  }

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

/// The system tab bar, from a real UITabBarController so iOS 26 can shrink it
/// while a page scrolls down and hang the running timer above it. The
/// runtime keeps its single React Native view underneath, never moved between
/// tabs: each tab is an empty, see-through page, and the controller covers
/// only the band along the bottom.
private struct TempoNativeTabBar: UIViewControllerRepresentable {
  @Binding var selection: AppTab
  let visibleTabs: [AppTab]
  let store: AppStore
  let showsTimer: Bool
  let onOpenTimer: () -> Void
  let onReveal: () -> Void

  func makeUIViewController(context: Context) -> TempoTabBarHost {
    TempoTabBarMotion.prewarm()
    return TempoTabBarHost(store: store)
  }

  func updateUIViewController(_ host: TempoTabBarHost, context: Context) {
    let selection = $selection
    host.onSelect = { selection.wrappedValue = $0 }
    host.onReveal = onReveal
    host.onOpenTimer = onOpenTimer
    host.update(tabs: visibleTabs, selection: selection.wrappedValue)
    host.setTimerShown(showsTimer)
  }

  static func dismantleUIViewController(_ host: TempoTabBarHost, coordinator: ()) {
    host.tearDown()
  }
}

/// Touches that land on nothing but the empty tab pages go on to the runtime.
private final class TempoPassthroughView: UIView {
  var passthroughViews: () -> [UIView] = { [] }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard let hit = super.hitTest(point, with: event) else { return nil }
    if hit === self { return nil }
    // The pages themselves, and the controller's containers that hold them.
    if passthroughViews().contains(where: { $0.isDescendant(of: hit) }) { return nil }
    return hit
  }
}

@MainActor
final class TempoTabBarHost: UIViewController, UITabBarControllerDelegate, UIGestureRecognizerDelegate {
  var onSelect: (AppTab) -> Void = { _ in }
  var onReveal: () -> Void = {}
  var onOpenTimer: () -> Void = {}

  private let tabs = UITabBarController()
  private let motion = TempoTabBarMotion()
  private let store: AppStore
  private var visibleTabs: [AppTab] = []
  private lazy var timerHost: UIHostingController<TempoTimerAccessoryView> = {
    let host = UIHostingController(rootView: TempoTimerAccessoryView(store: store) { [weak self] in
      self?.onOpenTimer()
    })
    host.view.backgroundColor = .clear
    return host
  }()
  private var timerShown = false
  private weak var boundScrollView: UIScrollView?
  private var scrollScan: Timer?

  init(store: AppStore) {
    self.store = store
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func loadView() {
    let view = TempoPassthroughView()
    view.backgroundColor = .clear
    view.passthroughViews = { [weak self] in
      self?.tabs.viewControllers?.compactMap { $0.isViewLoaded ? $0.view : nil } ?? []
    }
    self.view = view
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    // In a regular width (iPad) UIKit puts the tabs at the top. This one
    // lives in a band at the bottom, so it always gets the compact, bottom
    // layout, as the standalone bar had.
    tabs.traitOverrides.horizontalSizeClass = .compact
    addChild(tabs)
    tabs.view.backgroundColor = .clear
    tabs.view.frame = view.bounds
    tabs.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(tabs.view)
    tabs.didMove(toParent: self)
    tabs.delegate = self
    // Selected item in system blue, the rest in ink, like Apple's own apps.
    tabs.tabBar.tintColor = TempoPalette.tabSelected
    tabs.tabBar.unselectedItemTintColor = TempoPalette.tabInk
    if #available(iOS 26.0, *) {
      tabs.tabBarMinimizeBehavior = .onScrollDown
    }
    installGestures(on: tabs.tabBar)

    // React Native mounts and swaps its lists whenever it likes; check now
    // and then that the bar still follows the list on screen.
    scrollScan = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.bindScrollViewIfNeeded() }
    }
  }

  func tearDown() {
    scrollScan?.invalidate()
    scrollScan = nil
    motion.stop()
  }

  func update(tabs visible: [AppTab], selection: AppTab) {
    currentSelection = selection
    if visible != visibleTabs {
      motion.stop()
      visibleTabs = visible
      tabs.setViewControllers(visible.enumerated().map { index, tab in
        let page = UIViewController()
        page.view.backgroundColor = .clear
        page.view.isUserInteractionEnabled = false
        let image = TempoTabBarMotion.Icon(rawValue: tab.rawValue)
          .flatMap { TempoTabBarMotion.image(for: $0) } ?? UIImage(systemName: tab.symbol)
        // The idle artwork is identical in both states. Motion updates the
        // selected artwork directly without changing the other tab image.
        let item = UITabBarItem(title: tab.title, image: image, selectedImage: image)
        item.tag = index
        page.tabBarItem = item
        return page
      }, animated: false)
    }
    if let index = visibleTabs.firstIndex(of: selection), tabs.selectedIndex != index {
      motion.stop()
      tabs.selectedIndex = index
      scheduleScrollBinding()
    }
  }

  // MARK: Timer accessory

  func setTimerShown(_ shown: Bool) {
    guard #available(iOS 26.0, *), shown != timerShown else { return }
    timerShown = shown
    if shown {
      if timerHost.parent == nil {
        addChild(timerHost)
        timerHost.didMove(toParent: self)
      }
      tabs.setBottomAccessory(UITabAccessory(contentView: timerHost.view), animated: true)
    } else {
      tabs.setBottomAccessory(nil, animated: true)
    }
  }

  // MARK: Following the page's list

  private func scheduleScrollBinding() {
    boundScrollView = nil
    for delay in [0.05, 0.4, 1.0] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        self?.bindScrollViewIfNeeded()
      }
    }
  }

  /// Tells the controller which scroll view is the page's, so scrolling it
  /// down shrinks the bar. React Native's lists sit outside the controller,
  /// so they are found by shape: the largest vertical scroll view on screen.
  private func bindScrollViewIfNeeded() {
    guard let window = view.window, let page = tabs.selectedViewController else { return }
    if let bound = boundScrollView, Self.isOnScreen(bound, in: window) { return }
    var best: (view: UIScrollView, area: CGFloat)?
    Self.visit(window, skipping: tabs.view) { scrollView in
      guard Self.isOnScreen(scrollView, in: window) else { return }
      let frame = scrollView.convert(scrollView.bounds, to: window)
      // The RSS filter chips scroll sideways and are short.
      guard frame.width > window.bounds.width / 2, frame.height > 200 else { return }
      let area = frame.width * frame.height
      if area >= (best?.area ?? 0) { best = (scrollView, area) }
    }
    boundScrollView = best?.view
    page.setContentScrollView(best?.view, for: .bottom)
  }

  private static func visit(_ view: UIView, skipping skipped: UIView, _ body: (UIScrollView) -> Void) {
    guard view !== skipped, !view.isHidden, view.alpha > 0.01 else { return }
    if let scrollView = view as? UIScrollView { body(scrollView) }
    for subview in view.subviews { visit(subview, skipping: skipped, body) }
  }

  private static func isOnScreen(_ view: UIView, in window: UIWindow) -> Bool {
    guard view.window === window else { return false }
    var current: UIView? = view
    while let node = current {
      if node.isHidden || node.alpha <= 0.01 { return false }
      current = node.superview
    }
    let frame = view.convert(view.bounds, to: window)
    return window.bounds.contains(CGPoint(x: frame.midX, y: frame.midY))
  }

  // MARK: Selection

  func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
    guard let index = tabBarController.viewControllers?.firstIndex(of: viewController),
          visibleTabs.indices.contains(index) else { return }
    let tab = visibleTabs[index]
    // Tapping the tab that is already selected plays no icon clip, as in
    // Apple's apps. It still writes the selection: Tools reads as selected
    // inside a tool, and tapping it there goes back to the tools list.
    let reselected = currentSelection == tab
    currentSelection = tab
    onSelect(tab)
    if !reselected, let icon = TempoTabBarMotion.Icon(rawValue: tab.rawValue),
       let item = viewController.tabBarItem {
      motion.play(icon, on: item, in: tabBarController.tabBar)
    }
    scheduleScrollBinding()
  }

  private var currentSelection: AppTab?

  // MARK: Developer tools gestures

  private func installGestures(on tabBar: UITabBar) {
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
    guard let items = tabBar.items, !items.isEmpty, tabBar.bounds.width > 0 else { return false }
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

/// The running timer above the tab bar: what phase, how long, and a button
/// to pause or resume without leaving the page. Tapping the rest opens the
/// timer. The system draws the glass around it.
struct TempoTimerAccessoryView: View {
  @ObservedObject var store: AppStore
  let onOpen: () -> Void

  var body: some View {
    let pomodoro = store.pomodoro
    let running = pomodoro.status == .running
    let tint = running ? (pomodoro.mode == .focus ? TempoPalette.accent : Color(uiColor: .systemGreen)) : TempoPalette.quiet
    HStack(spacing: 6) {
      Button(action: onOpen) {
        HStack(spacing: 8) {
          Image(systemName: running ? (pomodoro.mode == .focus ? "timer" : "cup.and.saucer.fill") : "pause.fill")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(tint)
          // The phase's name when there is room, only the time when the bar
          // has shrunk and the accessory shares its row.
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
              Text(pomodoro.mode.title + (running ? "" : " · " + TempoL10n.string("已暂停")))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(running ? TempoPalette.ink : TempoPalette.quiet)
                .lineLimit(1)
              clock(pomodoro)
            }
            clock(pomodoro)
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(pomodoro.mode.title + (running ? "" : "，" + TempoL10n.string("已暂停")))
      // The label replaces the button's own text, so the time goes here.
      .accessibilityValue(Self.clockText(pomodoro.remaining(at: store.estimatedNow)))
      .accessibilityHint(TempoL10n.string("打开番茄钟"))

      Button {
        store.togglePomodoro()
        TempoFeedback.impact()
      } label: {
        Image(systemName: running ? "pause.fill" : "play.fill")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(tint)
          .frame(width: 40, height: 40)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(TempoL10n.string(running ? "暂停" : "继续"))
    }
    .padding(.leading, 14)
    .padding(.trailing, 4)
  }

  @ViewBuilder
  private func clock(_ pomodoro: PomodoroState) -> some View {
    // The anchors are on the server's clock (estimatedNow); the text ticks on
    // this device's, so shift them by the difference between the two.
    let offset = store.estimatedNow.timeIntervalSinceNow
    Group {
      if pomodoro.status == .running, pomodoro.timerDirection == .countUp, let startedAt = pomodoro.startedAt {
        // Time counted before the last pause is kept in remainingSeconds.
        let start = startedAt.addingTimeInterval(-offset - TimeInterval(max(0, pomodoro.remainingSeconds)))
        Text(timerInterval: start...Date.distantFuture, countsDown: false)
      } else if pomodoro.status == .running, let endsAt = pomodoro.endsAt?.addingTimeInterval(-offset), endsAt > .now {
        Text(timerInterval: Date.now...endsAt, countsDown: true)
      } else {
        Text(Self.clockText(pomodoro.status == .running ? 0 : pomodoro.remainingSeconds))
      }
    }
    .font(.system(size: 15, weight: .semibold).monospacedDigit())
    .foregroundStyle(pomodoro.status == .running ? TempoPalette.ink : TempoPalette.quiet)
    .lineLimit(1)
  }

  private static func clockText(_ seconds: Int) -> String {
    let value = max(0, seconds)
    return value >= 3600
      ? String(format: "%d:%02d:%02d", value / 3600, value / 60 % 60, value % 60)
      : String(format: "%02d:%02d", value / 60, value % 60)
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
