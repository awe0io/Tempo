import Combine
import Foundation
import TempoRuntime
import UIKit

extension Notification.Name {
  static let tempoOpenTool = Notification.Name("tempo.open-tool")
  static let tempoOpenDeveloperTools = Notification.Name("tempo.open-developer-tools")
  static let tempoRuntimeReady = Notification.Name("tempo.runtime-ready")
  static let tempoRuntimeNavigationDepth = Notification.Name("tempo.runtime-navigation-depth")
  static let tempoRuntimeNavigationProgress = Notification.Name("tempo.runtime-navigation-progress")
  static let tempoToolChromeProgress = Notification.Name("tempo.tool-chrome-progress")
}

@MainActor
final class TempoNativeRegistry {
  static let shared = TempoNativeRegistry()

  private weak var store: AppStore?
  private weak var rssStore: RSSStore?
  private weak var updateChecker: AppUpdateChecker?
  private var subscriptions = Set<AnyCancellable>()
  private var revision = 0
  private var pendingEmission: Task<Void, Never>?
  /// The running bundle applies "tempo.tick" (just the countdown) on its own;
  /// an older bundle only reads full snapshots.
  private var runtimeAcceptsTicks = false
  private var messageListenerID: String?
  /// One-line AI summaries for the article list, by article ID.
  private lazy var listSummaries: [String: String] = TempoFiles.load([String: String].self, name: Self.listSummaryFile) ?? [:]
  private var summarizingList = false
  private static let listSummaryFile = "rss-ai-list-summaries.json"

  private init() {
    messageListenerID = BrownfieldMessaging.addListener { [weak self] message in
      Task { @MainActor [weak self] in
        await self?.handleMessage(message)
      }
    }
  }

  func connect(store: AppStore, rssStore: RSSStore, updateChecker: AppUpdateChecker) {
    guard self.store !== store || self.rssStore !== rssStore || self.updateChecker !== updateChecker else {
      return
    }
    self.store = store
    self.rssStore = rssStore
    self.updateChecker = updateChecker
    subscriptions.removeAll()

    store.objectWillChange
      .sink { [weak self] _ in self?.scheduleEmission() }
      .store(in: &subscriptions)
    store.remainingSecondsPublisher
      .sink { [weak self] seconds in self?.emitRemainingSeconds(seconds) }
      .store(in: &subscriptions)
    rssStore.objectWillChange
      .sink { [weak self] _ in self?.scheduleEmission() }
      .store(in: &subscriptions)
    updateChecker.objectWillChange
      .sink { [weak self] _ in self?.scheduleEmission() }
      .store(in: &subscriptions)
    emitSnapshot()
  }

  func snapshot() -> [String: Any] {
    let defaults = UserDefaults.standard
    let appearance = defaults.string(forKey: TempoPreferenceKey.appearance) ?? "system"
    let scheme: String
    switch appearance {
    case "light", "dark": scheme = appearance
    default: scheme = UITraitCollection.current.userInterfaceStyle == .dark ? "dark" : "light"
    }
    var capabilities = [
      "feedback.selection", "feedback.taskToggle", "navigation.tools", "navigation.toolChromeProgress",
      "sync.qrPairing", "calendar.festivals", "task.addPriority",
      "ai.parseTask", "ai.brief", "rss.listSummary", "today.nativeCalendar", "rss.manage",
    ]
    // The running timer hangs above the tab bar, and pages leave room for it.
    if #available(iOS 26.0, *) { capabilities.append("tabBar.timerAccessory") }
    var result: [String: Any] = [
      "route": "today",
      "locale": Locale.current.identifier,
      "colorScheme": scheme,
      "revision": revision,
      "capabilities": capabilities,
      "preferences": [
        "appearance": appearance,
        "haptics": defaults.object(forKey: TempoPreferenceKey.haptics) as? Bool ?? true,
        "completionSound": defaults.object(forKey: TempoPreferenceKey.completionSound) as? Bool ?? true,
        "weekStartsMonday": defaults.object(forKey: TempoPreferenceKey.weekStartsMonday) as? Bool ?? true,
        "showFestivals": defaults.object(forKey: TempoPreferenceKey.showFestivals) as? Bool ?? true,
        "showTaskIndicators": defaults.object(forKey: TempoPreferenceKey.showTaskIndicators) as? Bool ?? true,
        "aiDailyBrief": defaults.object(forKey: TempoPreferenceKey.aiDailyBrief) as? Bool ?? true,
        "aiRSSListSummary": defaults.object(forKey: TempoPreferenceKey.aiRSSListSummary) as? Bool ?? true,
        "moduleOrder": TempoModuleOrder.encode(TempoModuleOrder.decode(defaults.string(forKey: TempoPreferenceKey.moduleOrder) ?? TempoModuleOrder.defaultValue)),
      ],
    ]

    if let store {
      result["tasks"] = jsonObject(store.tasks.filter { $0.deletedAt == nil })
      result["pomodoro"] = jsonObject(store.pomodoro)
      result["displayedRemainingSeconds"] = store.displayedRemainingSeconds
      let developer = store.developerSyncSnapshot
      result["sync"] = [
        "phase": developer.phase.title,
        "revision": developer.revision,
        "pendingChangeCount": developer.pendingChangeCount,
        "lastAutomaticSync": isoString(developer.lastAutomaticSync),
        "configured": developer.serverConfigured,
        "autoSync": developer.autoSyncEnabled,
        "serverURL": store.syncSettings.serverURL,
        "deviceName": store.syncSettings.deviceName,
        "hasToken": !store.syncSettings.token.isEmpty,
      ]
      result["ai"] = [
        "mode": store.aiSettings.mode.rawValue,
        "baseURL": store.aiSettings.baseURL,
        "model": store.aiSettings.model,
        "summaryPrompt": store.aiSettings.summaryPrompt,
        "configured": store.aiSettings.isConfigured(syncSettings: store.syncSettings),
        "hasAPIKey": !store.aiSettings.apiKey.isEmpty,
      ]
    } else {
      result["tasks"] = []
      result["displayedRemainingSeconds"] = 25 * 60
    }

    if let rssStore {
      result["rss"] = [
        "subscriptions": jsonObject(rssStore.subscriptions),
        "folders": jsonObject(rssStore.folders),
        // The newest 300 plus every older starred article, so the Starred
        // filter still finds favorites the native cache keeps while trimming.
        "articles": (Array(rssStore.articles.prefix(300))
          + rssStore.articles.dropFirst(300).filter(\.isStarred)).map(articleSummary),
        "unreadCount": rssStore.unreadCount,
        "phase": rssPhase(rssStore.phase),
      ]
    } else {
      result["rss"] = ["subscriptions": [], "folders": [], "articles": [], "unreadCount": 0, "phase": "idle"]
    }

    if let updateChecker {
      result["app"] = [
        "version": updateChecker.currentVersion,
        "build": updateChecker.currentBuild,
        "update": updateState(updateChecker.state),
      ]
    }
    return result
  }

  func perform(action: String, payload: [String: Any]) async throws -> Any {
    guard let store else { throw BridgeError.notReady }
    switch action {
    case "tools.open":
      let tool = payload.string("tool")
      guard ["pomodoro", "rss", "home"].contains(tool) else {
        throw BridgeError.invalidPayload("工具不存在")
      }
      NotificationCenter.default.post(name: .tempoOpenTool, object: nil, userInfo: ["tool": tool])
      selectionFeedback()
      return ["ok": true]
    case "task.add":
      let title = payload.string("title")
      let notes = payload.string("notes")
      let forToday = payload.bool("forToday")
      guard let task = store.addTask(title: title, notes: notes, forToday: forToday) else {
        throw BridgeError.invalidPayload("任务标题不能为空")
      }
      let priority = TaskPriority(rawValue: payload.string("priority"))
      let scheduledAt = payload.date("scheduledAt")
      if scheduledAt != nil || priority != nil {
        var updated = task
        if let scheduledAt {
          updated.startAt = Calendar.autoupdatingCurrent.startOfDay(for: scheduledAt)
        }
        updated.priority = priority ?? updated.priority
        store.updateTask(updated)
      }
      return ["ok": true, "id": task.id]

    case "task.update":
      guard var task = task(payload.string("id"), in: store) else { throw BridgeError.notFound }
      if payload.keys.contains("title") { task.title = payload.string("title") }
      if payload.keys.contains("notes") { task.notes = payload.string("notes") }
      if payload.keys.contains("priority") {
        task.priority = TaskPriority(rawValue: payload.string("priority"))
      }
      if payload.keys.contains("scheduledAt") {
        task.startAt = payload.date("scheduledAt").map { Calendar.autoupdatingCurrent.startOfDay(for: $0) }
      }
      store.updateTask(task)
      return ["ok": true]

    case "task.toggle":
      guard let task = task(payload.string("id"), in: store) else { throw BridgeError.notFound }
      taskToggleFeedback(completing: task.status != .completed)
      store.toggleTask(task)
      return ["ok": true]

    case "task.delete":
      guard let task = task(payload.string("id"), in: store) else { throw BridgeError.notFound }
      store.deleteTask(task)
      taskDeleteFeedback()
      return ["ok": true]

    case "task.restore":
      guard let task = store.tasks.first(where: { $0.id == payload.string("id") }) else {
        throw BridgeError.notFound
      }
      store.restoreTask(task)
      return ["ok": true]

    case "pomodoro.toggle":
      pomodoroFeedback()
      store.togglePomodoro()
      return ["ok": true]

    case "feedback.selection":
      selectionFeedback()
      return ["ok": true]
    case "pomodoro.reset":
      pomodoroFeedback()
      store.resetPomodoro()
      return ["ok": true]
    case "pomodoro.stop":
      pomodoroFeedback()
      store.stopPomodoro()
      return ["ok": true]
    case "pomodoro.mode":
      guard let mode = PomodoroMode(rawValue: payload.string("mode")) else {
        throw BridgeError.invalidPayload("计时模式无效")
      }
      store.setPomodoroMode(mode)
      return ["ok": true]
    case "pomodoro.direction":
      guard let direction = PomodoroTimerDirection(rawValue: payload.string("direction")) else {
        throw BridgeError.invalidPayload("计时方向无效")
      }
      pomodoroFeedback()
      store.setPomodoroTimerDirection(direction)
      return ["ok": true]
    case "pomodoro.settings":
      store.updateDurations(
        focus: payload.int("focus", fallback: store.pomodoro.focusMinutes),
        shortBreak: payload.int("shortBreak", fallback: store.pomodoro.shortBreakMinutes),
        longBreak: payload.int("longBreak", fallback: store.pomodoro.longBreakMinutes),
        longBreakEvery: payload.int("longBreakEvery", fallback: store.pomodoro.longBreakEvery),
        dailyFocusGoal: payload.int("dailyFocusGoal", fallback: store.pomodoro.dailyFocusGoal)
      )
      return ["ok": true]

    case "sync.now":
      return ["ok": await store.syncNow()]
    case "sync.scan":
      try TempoPairingCoordinator.shared.present(store: store)
      return ["ok": true]
    case "sync.autoSync":
      var settings = store.syncSettings
      settings.autoSync = payload.bool("autoSync", fallback: true)
      try store.saveSyncSettings(settings)
      return ["ok": true]
    case "sync.save":
      var settings = store.syncSettings
      settings.serverURL = payload.string("serverURL")
      settings.deviceName = payload.string("deviceName")
      settings.autoSync = payload.bool("autoSync", fallback: true)
      let token = payload.string("token")
      if !token.isEmpty { settings.token = token }
      try store.saveSyncSettings(settings)
      return ["ok": true]
    case "sync.test":
      var settings = store.syncSettings
      settings.serverURL = payload.string("serverURL")
      settings.deviceName = payload.string("deviceName")
      let token = payload.string("token")
      if !token.isEmpty { settings.token = token }
      try await store.testConnection(settings)
      return ["ok": true]

    case "ai.save":
      var settings = store.aiSettings
      if let mode = AIConnectionMode(rawValue: payload.string("mode")) { settings.mode = mode }
      settings.baseURL = payload.string("baseURL")
      settings.model = payload.string("model")
      settings.summaryPrompt = payload.string("summaryPrompt")
      let key = payload.string("apiKey")
      if !key.isEmpty { settings.apiKey = key }
      try store.saveAISettings(settings)
      return ["ok": true]
    case "ai.test":
      try await store.testAIConnection(store.aiSettings)
      return ["ok": true]
    case "ai.plan":
      let plan = try await TempoAIClient().plan(
        goal: payload.string("goal"),
        tasks: store.tasks.filter { $0.deletedAt == nil },
        settings: store.syncSettings,
        aiSettings: store.aiSettings
      )
      return jsonObject(plan)
    case "ai.parseTask":
      let task = try await TempoAIClient().parseTask(
        text: payload.string("text"),
        settings: store.syncSettings,
        aiSettings: store.aiSettings
      )
      return jsonObject(task)
    case "ai.brief":
      return try await dailyBrief(store: store, force: payload.bool("force"))

    case "rss.refresh":
      guard let rssStore else { throw BridgeError.notReady }
      await rssStore.refresh()
      return ["ok": true]
    case "rss.add":
      guard let rssStore else { throw BridgeError.notReady }
      try await rssStore.addSubscription(payload.string("url"))
      return ["ok": true]
    case "rss.toggleRead":
      guard let article = article(payload.string("id")) else { throw BridgeError.notFound }
      rssStore?.toggleRead(article)
      return ["ok": true]
    case "rss.toggleStar":
      guard let article = article(payload.string("id")) else { throw BridgeError.notFound }
      rssStore?.toggleStarred(article)
      return ["ok": true]
    case "rss.markAllRead":
      rssStore?.markAllRead(feedID: payload.optionalString("feedID"))
      return ["ok": true]
    case "rss.addFolder":
      rssStore?.createFolder(title: payload.string("title"))
      return ["ok": true]
    case "rss.deleteFeed":
      guard let feed = rssStore?.subscriptions.first(where: { $0.id == payload.string("id") }) else {
        throw BridgeError.notFound
      }
      rssStore?.delete(feed)
      return ["ok": true]
    case "rss.moveFeed":
      guard let rssStore, let feed = rssStore.subscriptions.first(where: { $0.id == payload.string("id") }) else {
        throw BridgeError.notFound
      }
      rssStore.move(feed, to: payload.optionalString("folderID"))
      return ["ok": true]
    case "rss.renameFolder":
      rssStore?.renameFolder(id: payload.string("id"), title: payload.string("title"))
      return ["ok": true]
    case "rss.deleteFolder":
      rssStore?.deleteFolder(id: payload.string("id"))
      return ["ok": true]
    case "rss.importOPML":
      guard let rssStore else { throw BridgeError.notReady }
      guard let url = try await TempoRSSFiles.shared.pickOPML() else { return ["cancelled": true] }
      defer { try? FileManager.default.removeItem(at: url) }
      // A subscription list is a few hundred KB at most.
      let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      guard size <= 5 * 1024 * 1024 else { throw TempoRSSFilesError.tooLarge }
      let result = try rssStore.importOPML(try Data(contentsOf: url))
      if result.added > 0 { Task { await rssStore.refresh() } }
      return ["added": result.added, "skipped": result.skipped]
    case "rss.exportOPML":
      guard let rssStore else { throw BridgeError.notReady }
      try TempoRSSFiles.shared.share(rssStore.exportOPML(), fileName: "Tempo.opml")
      return ["ok": true]
    case "rss.article":
      guard let article = article(payload.string("id")) else { throw BridgeError.notFound }
      rssStore?.markRead(article)
      return jsonObject(article)
    case "rss.summarize":
      guard let article = article(payload.string("id")) else { throw BridgeError.notFound }
      return try await TempoAIClient().summarize(
        title: article.title,
        content: article.content ?? article.summary,
        settings: store.syncSettings,
        aiSettings: store.aiSettings
      )
    case "rss.listSummaries":
      let ids = (payload["ids"] as? [String] ?? []).prefix(8)
      await summarizeList(Array(ids), store: store)
      return ["ok": true]
    case "rss.translate":
      let segments = payload["segments"] as? [String] ?? []
      return try await TempoAIClient().translate(
        segments: segments,
        settings: store.syncSettings,
        aiSettings: store.aiSettings
      )

    case "preferences.save":
      let defaults = UserDefaults.standard
      for key in ["haptics", "completionSound", "weekStartsMonday", "showFestivals", "showTaskIndicators", "aiDailyBrief", "aiRSSListSummary"] {
        if let value = payload[key] as? Bool {
          defaults.set(value, forKey: preferenceKey(key))
        }
      }
      if let order = payload["moduleOrder"] as? String {
        defaults.set(order, forKey: TempoPreferenceKey.moduleOrder)
      }
      if let appearance = payload["appearance"] as? String,
         ["system", "light", "dark"].contains(appearance) {
        defaults.set(appearance, forKey: TempoPreferenceKey.appearance)
      }
      emitSnapshot()
      return ["ok": true]
    case "update.check":
      guard let updateChecker else { throw BridgeError.notReady }
      _ = await updateChecker.check(force: true)
      return updateState(updateChecker.state)
    case "update.download":
      guard let release = updateChecker?.availableRelease else { throw BridgeError.notFound }
      let url = release.iOSAsset?.browserDownloadURL ?? release.htmlURL
      await UIApplication.shared.open(url)
      return ["ok": true]
    case "developer.open":
      NotificationCenter.default.post(name: .tempoOpenDeveloperTools, object: nil)
      return ["ok": true]
    case "calendar.festivals":
      return festivals(from: payload.string("from"), days: payload.int("days", fallback: 42))
    case "url.open":
      // Article links come from arbitrary feeds: open web pages only, never
      // tel:, facetime: or another app's scheme.
      guard let url = URL(string: payload.string("url")),
            let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https"
      else {
        throw BridgeError.invalidPayload("链接无效")
      }
      await UIApplication.shared.open(url)
      return ["ok": true]
    default:
      throw BridgeError.invalidPayload("未知操作：\(action)")
    }
  }

  func sendCommand(_ type: String, payload: [String: Any] = [:]) {
    var command: [String: Any] = ["type": type]
    payload.forEach { command[$0.key] = $0.value }
    BrownfieldMessaging.sendMessage([
      "type": "tempo.command",
      "command": command,
    ])
  }

  private func handleMessage(_ message: [String: Any?]) async {
    guard let type = message["type"] as? String else { return }
    if type == "tempo.ready" {
      let features = message["features"] as? [String] ?? []
      runtimeAcceptsTicks = features.contains("snapshot.tick")
      NotificationCenter.default.post(
        name: .tempoRuntimeReady,
        object: nil,
        userInfo: ["features": features]
      )
      return
    }
    if type == "tempo.navigation-depth" {
      let depth = (message["depth"] as? NSNumber)?.intValue ?? 0
      NotificationCenter.default.post(
        name: .tempoRuntimeNavigationDepth,
        object: nil,
        userInfo: ["depth": depth]
      )
      return
    }
    if type == "tempo.navigation-progress" {
      let progress = (message["progress"] as? NSNumber)?.doubleValue ?? 0
      if message["scope"] as? String == "toolChrome" {
        guard let route = message["route"] as? String,
              ["focus", "rss"].contains(route), progress.isFinite else { return }
        NotificationCenter.default.post(
          name: .tempoToolChromeProgress,
          object: nil,
          userInfo: ["route": route, "progress": min(max(progress, 0), 1)]
        )
        return
      }
      NotificationCenter.default.post(
        name: .tempoRuntimeNavigationProgress,
        object: nil,
        userInfo: ["progress": progress]
      )
      return
    }
    guard let requestID = message["requestId"] as? String else { return }

    do {
      let result: Any
      switch type {
      case "tempo.bootstrap":
        result = snapshot()
      case "tempo.perform":
        guard let action = message["action"] as? String else {
          throw BridgeError.invalidPayload("缺少原生操作名称")
        }
        let payload = (message["payload"] as? [String: Any?] ?? [:])
          .compactMapValues { $0 }
        result = try await perform(action: action, payload: payload)
      default:
        return
      }
      BrownfieldMessaging.sendMessage([
        "type": "tempo.response",
        "requestId": requestID,
        "ok": true,
        "result": result,
      ])
    } catch {
      BrownfieldMessaging.sendMessage([
        "type": "tempo.response",
        "requestId": requestID,
        "ok": false,
        "error": error.localizedDescription,
      ])
    }
  }

  private func task(_ id: String, in store: AppStore) -> TaskItem? {
    store.tasks.first { $0.id == id && $0.deletedAt == nil }
  }

  private func article(_ id: String) -> RSSArticle? {
    rssStore?.articles.first { $0.id == id }
  }

  private func scheduleEmission() {
    pendingEmission?.cancel()
    pendingEmission = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(24))
      guard !Task.isCancelled else { return }
      self?.emitSnapshot()
    }
  }

  private func emitRemainingSeconds(_ seconds: Int) {
    guard runtimeAcceptsTicks else {
      scheduleEmission()
      return
    }
    BrownfieldMessaging.sendMessage([
      "type": "tempo.tick",
      "displayedRemainingSeconds": seconds,
    ])
  }

  private func emitSnapshot() {
    revision += 1
    BrownfieldMessaging.sendMessage([
      "type": "tempo.snapshot",
      "snapshot": snapshot(),
    ])
  }

  private func articleSummary(_ article: RSSArticle) -> [String: Any] {
    [
      "id": article.id,
      "feedID": article.feedID,
      "feedTitle": article.feedTitle,
      "title": article.title,
      "summary": article.summary,
      "link": article.link,
      "author": article.author ?? NSNull(),
      "publishedAt": article.publishedAt.map(isoString) ?? NSNull(),
      "fetchedAt": isoString(article.fetchedAt),
      "isRead": article.isRead,
      "isStarred": article.isStarred,
      "readingProgress": article.readingProgress ?? 0,
      "aiSummary": listSummaries[article.id] ?? NSNull(),
    ]
  }

  /// Today's brief, written once a day unless asked again. It covers what is
  /// on today, what is overdue and what got done today.
  private func dailyBrief(store: AppStore, force: Bool) async throws -> [String: Any] {
    let calendar = Calendar.current
    let now = Date()
    let day = DateFormatter.localizedString(from: now, dateStyle: .short, timeStyle: .none)
    let defaults = UserDefaults.standard
    if !force,
       let cached = defaults.dictionary(forKey: TempoPreferenceKey.aiBriefCache),
       cached["day"] as? String == day,
       let text = cached["text"] as? String, !text.isEmpty {
      return ["text": text, "cached": true]
    }
    let startOfToday = calendar.startOfDay(for: now)
    var tasks: [TempoAIBriefTask] = []
    for task in store.tasks where task.deletedAt == nil {
      let dates = [task.startAt, task.deadlineAt].compactMap { $0 }
      let onToday = dates.contains { date in calendar.isDate(date, inSameDayAs: now) }
      if task.status == .open, onToday {
        tasks.append(TempoAIBriefTask(title: task.title, status: .open))
      } else if task.status == .open, !dates.isEmpty, dates.allSatisfy({ $0 < startOfToday }) {
        tasks.append(TempoAIBriefTask(title: task.title, status: .overdue))
      } else if task.status == .completed, task.completedAt.map({ calendar.isDate($0, inSameDayAs: now) }) ?? false {
        tasks.append(TempoAIBriefTask(title: task.title, status: .completed))
      }
    }
    let text = try await TempoAIClient().brief(tasks: tasks, settings: store.syncSettings, aiSettings: store.aiSettings)
    guard !text.isEmpty else { throw TempoAIError.invalidResponse }
    defaults.set(["day": day, "text": text], forKey: TempoPreferenceKey.aiBriefCache)
    return ["text": text, "cached": false]
  }

  /// Summarizes the given articles one at a time, skipping those already
  /// done, and shows each in the list as soon as it arrives.
  private func summarizeList(_ ids: [String], store: AppStore) async {
    guard !summarizingList, let rssStore else { return }
    summarizingList = true
    defer { summarizingList = false }
    for id in ids where listSummaries[id] == nil {
      guard let article = rssStore.articles.first(where: { $0.id == id }) else { continue }
      // A title-only entry has nothing to summarize, and the sync server
      // rejects empty content, which would end the batch here.
      let content = [article.content ?? "", article.summary]
        .first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
      guard !content.isEmpty else { continue }
      do {
        let text = try await TempoAIClient().listSummary(
          title: article.title,
          content: content,
          settings: store.syncSettings,
          aiSettings: store.aiSettings
        )
        guard !text.isEmpty else { continue }
        listSummaries[id] = text
        // Keep only summaries for articles still in the cache.
        if listSummaries.count > 400 {
          let kept = Set(rssStore.articles.prefix(300).map(\.id))
          listSummaries = listSummaries.filter { kept.contains($0.key) }
        }
        try? TempoFiles.save(listSummaries, name: Self.listSummaryFile)
        emitSnapshot()
      } catch {
        // Not configured, offline or out of quota: try again another time.
        return
      }
    }
  }

  private func rssPhase(_ phase: RSSStorePhase) -> String {
    switch phase {
    case .idle: "idle"
    case .refreshing: "refreshing"
    case .failed(let message): "failed:\(message)"
    }
  }

  private func updateState(_ state: AppUpdateChecker.State) -> [String: Any] {
    switch state {
    case .idle: return ["state": "idle"]
    case .checking: return ["state": "checking"]
    case .current: return ["state": "current"]
    case .failed(let message): return ["state": "failed", "message": message]
    case .available(let release):
      return [
        "state": "available",
        "version": release.version,
        "notes": release.body,
        "downloadURL": (release.iOSAsset?.browserDownloadURL ?? release.htmlURL).absoluteString,
      ]
    }
  }

  private func pomodoroFeedback() {
    let defaults = UserDefaults.standard
    guard defaults.object(forKey: TempoPreferenceKey.haptics) as? Bool ?? true else { return }
    let feedback = UIImpactFeedbackGenerator(style: .soft)
    feedback.prepare()
    feedback.impactOccurred(intensity: 0.58)
  }

  private func selectionFeedback() {
    let defaults = UserDefaults.standard
    guard defaults.object(forKey: TempoPreferenceKey.haptics) as? Bool ?? true else { return }
    let feedback = UISelectionFeedbackGenerator()
    feedback.prepare()
    feedback.selectionChanged()
  }

  /// Completing a task gets a light confirmation; reopening one stays quiet.
  private func taskToggleFeedback(completing: Bool) {
    let defaults = UserDefaults.standard
    guard completing, defaults.object(forKey: TempoPreferenceKey.haptics) as? Bool ?? true else { return }
    let feedback = UIImpactFeedbackGenerator(style: .light)
    feedback.prepare()
    feedback.impactOccurred(intensity: 0.8)
  }

  /// Festival labels keyed by local `yyyy-MM-dd` for the calendar grid.
  private func festivals(from start: String, days: Int) -> [String: String] {
    let calendar = Calendar.autoupdatingCurrent
    guard let first = festivalDayFormatter.date(from: start) else { return [:] }
    var result: [String: String] = [:]
    for offset in 0..<min(max(days, 0), 62) {
      guard let date = calendar.date(byAdding: .day, value: offset, to: first),
            let title = TempoFestivalCalendar.title(for: date) else { continue }
      result[festivalDayFormatter.string(from: date)] = title
    }
    return result
  }

  private func taskDeleteFeedback() {
    let defaults = UserDefaults.standard
    guard defaults.object(forKey: TempoPreferenceKey.haptics) as? Bool ?? true else { return }
    let feedback = UIImpactFeedbackGenerator(style: .medium)
    feedback.prepare()
    feedback.impactOccurred(intensity: 0.72)
  }

  private func preferenceKey(_ name: String) -> String {
    switch name {
    case "haptics": TempoPreferenceKey.haptics
    case "completionSound": TempoPreferenceKey.completionSound
    case "weekStartsMonday": TempoPreferenceKey.weekStartsMonday
    case "showFestivals": TempoPreferenceKey.showFestivals
    case "aiDailyBrief": TempoPreferenceKey.aiDailyBrief
    case "aiRSSListSummary": TempoPreferenceKey.aiRSSListSummary
    default: TempoPreferenceKey.showTaskIndicators
    }
  }
}

private enum BridgeError: LocalizedError {
  case notReady
  case notFound
  case invalidPayload(String)

  var errorDescription: String? {
    switch self {
    case .notReady: "Tempo 数据层尚未准备好"
    case .notFound: "没有找到对应的数据"
    case .invalidPayload(let message): message
    }
  }
}

private func jsonObject<T: Encodable>(_ value: T) -> Any {
  guard let data = try? TempoCoding.encoder.encode(value),
        let object = try? JSONSerialization.jsonObject(with: data)
  else { return NSNull() }
  return object
}

private func isoString(_ date: Date) -> String { date.ISO8601Format() }

private let festivalDayFormatter: DateFormatter = {
  let formatter = DateFormatter()
  formatter.calendar = Calendar(identifier: .gregorian)
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.timeZone = .autoupdatingCurrent
  formatter.dateFormat = "yyyy-MM-dd"
  return formatter
}()

private let bridgeDateFormatter: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

private extension Dictionary where Key == String, Value == Any {
  func string(_ key: String) -> String { self[key] as? String ?? "" }
  func optionalString(_ key: String) -> String? {
    let value = string(key).trimmingCharacters(in: .whitespacesAndNewlines)
    return value.isEmpty ? nil : value
  }
  func bool(_ key: String, fallback: Bool = false) -> Bool { self[key] as? Bool ?? fallback }
  func int(_ key: String, fallback: Int) -> Int { (self[key] as? NSNumber)?.intValue ?? fallback }
  func date(_ key: String) -> Date? {
    guard let value = self[key] as? String, !value.isEmpty else { return nil }
    return bridgeDateFormatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
  }
}
