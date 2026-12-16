import Combine
import Foundation

enum SyncPhase: Equatable {
  case localOnly
  case syncing
  case synced(Date)
  case failed(String)

  var title: String {
    switch self {
    case .localOnly: TempoL10n.string("仅保存在本地")
    case .syncing: TempoL10n.string("正在同步…")
    case .synced: TempoL10n.string("已同步")
    case .failed: TempoL10n.string("同步失败")
    }
  }
}

struct SyncDeveloperSnapshot: Equatable {
  let phase: SyncPhase
  let revision: UInt64
  let dirtyTaskCount: Int
  let pomodoroPending: Bool
  let lastAutomaticSync: Date
  let serverConfigured: Bool
  let autoSyncEnabled: Bool

  var pendingChangeCount: Int { dirtyTaskCount + (pomodoroPending ? 1 : 0) }
}

private struct SyncMetadata: Codable {
  var revision: UInt64
  var dirtyTaskIDs: Set<String>
  var pomodoroDirty: Bool
  /// The server store this revision belongs to; nil until a server that
  /// reports one answers.
  var storeID: String?
}

@MainActor
final class AppStore: ObservableObject {
  @Published private(set) var tasks: [TaskItem] = []
  @Published private(set) var pomodoro = PomodoroState.initial()
  @Published var syncSettings = SyncSettings()
  @Published var aiSettings = AISettings()
  @Published private(set) var syncPhase: SyncPhase = .localOnly
  /// Not @Published: it changes every second while a timer runs, and a
  /// published change would re-encode the whole runtime snapshot each time.
  /// Observers use `remainingSecondsPublisher` instead.
  private(set) var displayedRemainingSeconds = 25 * 60 {
    didSet {
      if displayedRemainingSeconds != oldValue {
        remainingSecondsSubject.send(displayedRemainingSeconds)
      }
    }
  }
  private let remainingSecondsSubject = PassthroughSubject<Int, Never>()
  var remainingSecondsPublisher: AnyPublisher<Int, Never> {
    remainingSecondsSubject.eraseToAnyPublisher()
  }

  private let client = SyncClient()
  private var clockTask: Task<Void, Never>?
  private var pendingSync: Task<Void, Never>?
  private var changeFeedTask: Task<Void, Never>?
  private var serverOffset: TimeInterval = 0
  private var lastAutomaticSync = Date()
  private var lastRevision: UInt64 = 0
  private var lastStoreID: String?
  private var changeFeedGeneration = 0
  private var dirtyTaskIDs: Set<String> = []
  private var pomodoroDirty = false
  private var activeSync: Task<Bool, Never>?

  init() {
    TempoInstallPrivacy.prepareForLaunch()
    tasks = TempoFiles.load([TaskItem].self, name: "tasks.json") ?? []
    pomodoro = TempoFiles.load(PomodoroState.self, name: "pomodoro.json") ?? .initial()
    syncSettings = TempoFiles.load(SyncSettings.self, name: "sync.json") ?? SyncSettings()
    syncSettings.token = SecureSyncToken.read()
    aiSettings = TempoFiles.load(AISettings.self, name: "ai.json") ?? AISettings()
    aiSettings.apiKey = SecureAIAPIKey.read()
    if let metadata = TempoFiles.load(SyncMetadata.self, name: "sync-state.json") {
      lastRevision = metadata.revision
      lastStoreID = metadata.storeID
      dirtyTaskIDs = metadata.dirtyTaskIDs
      pomodoroDirty = metadata.pomodoroDirty
    } else {
      dirtyTaskIDs = Set(tasks.map(\.id))
      pomodoroDirty = true
    }
    if syncSettings.deviceName.isEmpty {
      syncSettings.deviceName = ProcessInfo.processInfo.hostName
    }
    displayedRemainingSeconds = pomodoro.remaining(at: estimatedNow)
    refreshSystemSurfaces()
    startClock()
    if syncSettings.autoSync && syncSettings.isConfigured {
      scheduleSync(delay: .milliseconds(350))
    }
    configureChangeFeed()
  }

  deinit {
    clockTask?.cancel()
    pendingSync?.cancel()
    changeFeedTask?.cancel()
    activeSync?.cancel()
  }

  var todayTasks: [TaskItem] {
    tasks(on: estimatedNow)
  }

  func tasks(on date: Date) -> [TaskItem] {
    let calendar = Calendar.autoupdatingCurrent
    return visibleTasks.filter { task in
      guard task.status == .open else { return false }
      return [task.startAt, task.deadlineAt]
        .compactMap { $0 }
        .contains { calendar.isDate($0, inSameDayAs: date) }
    }.sorted(by: taskOrder)
  }

  var estimatedNow: Date { Date().addingTimeInterval(serverOffset) }

  var developerSyncSnapshot: SyncDeveloperSnapshot {
    SyncDeveloperSnapshot(
      phase: syncPhase,
      revision: lastRevision,
      dirtyTaskCount: dirtyTaskIDs.count,
      pomodoroPending: pomodoroDirty,
      lastAutomaticSync: lastAutomaticSync,
      serverConfigured: syncSettings.isConfigured,
      autoSyncEnabled: syncSettings.autoSync
    )
  }

  @discardableResult
  func addTask(title: String, notes: String = "", forToday: Bool = false) -> TaskItem? {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanTitle.isEmpty else { return nil }
    let now = estimatedNow
    let task = TaskItem(
      id: UUID().uuidString,
      title: cleanTitle,
      notes: notes.trimmingCharacters(in: .whitespacesAndNewlines),
      status: .open,
      projectId: nil,
      priority: nil,
      startAt: forToday ? Calendar.autoupdatingCurrent.startOfDay(for: now) : nil,
      deadlineAt: nil,
      completedAt: nil,
      order: Int64(now.timeIntervalSince1970 * 1_000),
      createdAt: now,
      updatedAt: now,
      deletedAt: nil
    )
    tasks.append(task)
    changed(taskID: task.id)
    return task
  }

  func updateTask(_ task: TaskItem) {
    guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
    var updated = task
    updated.title = updated.title.trimmingCharacters(in: .whitespacesAndNewlines)
    updated.updatedAt = estimatedNow
    tasks[index] = updated
    changed(taskID: updated.id)
  }

  func toggleTask(_ task: TaskItem) {
    guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
    let now = estimatedNow
    tasks[index].status = tasks[index].status == .completed ? .open : .completed
    tasks[index].completedAt = tasks[index].status == .completed ? now : nil
    tasks[index].updatedAt = now
    changed(taskID: tasks[index].id)
  }

  func deleteTask(_ task: TaskItem) {
    guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
    let now = estimatedNow
    tasks[index].deletedAt = now
    tasks[index].updatedAt = now
    changed(taskID: tasks[index].id)
  }

  func restoreTask(_ task: TaskItem) {
    guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
    tasks[index].deletedAt = nil
    tasks[index].updatedAt = estimatedNow
    changed(taskID: tasks[index].id)
  }

  func setPomodoroMode(_ mode: PomodoroMode) {
    pomodoro.mode = mode
    pomodoro.status = .idle
    pomodoro.endsAt = nil
    pomodoro.startedAt = nil
    pomodoro.remainingSeconds = pomodoro.timerDirection == .countUp ? 0 : pomodoro.duration(for: mode)
    pomodoro.phaseID = UUID().uuidString
    pomodoro.updatedAt = estimatedNow
    pomodoroChanged()
  }

  func setPomodoroTimerDirection(_ direction: PomodoroTimerDirection) {
    pomodoro.timerDirection = direction
    pomodoro.mode = .focus
    pomodoro.status = .idle
    pomodoro.endsAt = nil
    pomodoro.startedAt = nil
    pomodoro.remainingSeconds = direction == .countUp ? 0 : pomodoro.duration(for: .focus)
    pomodoro.phaseID = UUID().uuidString
    pomodoro.updatedAt = estimatedNow
    pomodoroChanged()
  }

  func togglePomodoro() {
    let now = estimatedNow
    if pomodoro.status == .running {
      pomodoro.remainingSeconds = pomodoro.remaining(at: now)
      pomodoro.endsAt = nil
      pomodoro.startedAt = nil
      pomodoro.status = .paused
    } else {
      pomodoro.phaseID = UUID().uuidString
      if pomodoro.timerDirection == .countUp {
        pomodoro.startedAt = now
        pomodoro.endsAt = nil
      } else {
        let remaining = max(1, pomodoro.remainingSeconds)
        pomodoro.endsAt = now.addingTimeInterval(TimeInterval(remaining))
        pomodoro.startedAt = nil
      }
      pomodoro.status = .running
    }
    pomodoro.updatedAt = now
    pomodoroChanged()
  }

  func resetPomodoro() {
    pomodoro.status = .idle
    pomodoro.endsAt = nil
    pomodoro.startedAt = nil
    pomodoro.remainingSeconds = pomodoro.timerDirection == .countUp
      ? 0
      : pomodoro.duration(for: pomodoro.mode)
    pomodoro.phaseID = UUID().uuidString
    pomodoro.updatedAt = estimatedNow
    pomodoroChanged()
  }

  /// Ends the current focus deliberately and keeps the elapsed time in the
  /// focus history. A plain reset remains available for discarding a timer.
  func stopPomodoro() {
    let now = estimatedNow
    if pomodoro.mode == .focus {
      recordFocusSession(
        durationSeconds: currentFocusElapsed(at: now),
        endedAt: now,
        completed: false
      )
    }
    pomodoro.status = .idle
    pomodoro.endsAt = nil
    pomodoro.startedAt = nil
    pomodoro.remainingSeconds = pomodoro.timerDirection == .countUp
      ? 0
      : pomodoro.duration(for: pomodoro.mode)
    pomodoro.updatedAt = now
    pomodoroChanged()
  }

  func restartLiveActivity() async -> String {
    await SystemFeatures.restartLiveActivity(for: pomodoro)
  }

  func updateDurations(
    focus: Int,
    shortBreak: Int,
    longBreak: Int,
    longBreakEvery: Int,
    dailyFocusGoal: Int
  ) {
    pomodoro.focusMinutes = min(180, max(1, focus))
    pomodoro.shortBreakMinutes = min(60, max(1, shortBreak))
    pomodoro.longBreakMinutes = min(120, max(1, longBreak))
    pomodoro.longBreakEvery = min(12, max(2, longBreakEvery))
    pomodoro.dailyFocusGoal = min(24, max(1, dailyFocusGoal))
    if pomodoro.status != .running {
      pomodoro.remainingSeconds = pomodoro.timerDirection == .countUp
        ? 0
        : pomodoro.duration(for: pomodoro.mode)
    }
    pomodoro.updatedAt = estimatedNow
    pomodoroChanged()
  }

  func saveSyncSettings(_ settings: SyncSettings) throws {
    let previous = syncSettings
    let serverChanged = settings.normalizedServerURL != previous.normalizedServerURL
      || settings.token != previous.token
    try SecureSyncToken.write(settings.token)
    do {
      try TempoFiles.save(settings, name: "sync.json")
    } catch {
      try? SecureSyncToken.write(previous.token)
      throw error
    }
    syncSettings = settings
    if serverChanged {
      lastRevision = 0
      lastStoreID = nil
      dirtyTaskIDs = Set(tasks.map(\.id))
      pomodoroDirty = true
      try persistSyncMetadata()
    }
    syncPhase = settings.autoSync ? .syncing : .localOnly
    if settings.autoSync { scheduleSync(delay: .milliseconds(100)) }
    configureChangeFeed()
  }

  func testConnection(_ settings: SyncSettings) async throws {
    try await client.testConnection(settings: settings)
  }

  func saveAISettings(_ settings: AISettings) throws {
    let previous = aiSettings
    try SecureAIAPIKey.write(settings.apiKey)
    do {
      try TempoFiles.save(settings, name: "ai.json")
    } catch {
      try? SecureAIAPIKey.write(previous.apiKey)
      throw error
    }
    aiSettings = settings
  }

  func testAIConnection(_ settings: AISettings) async throws {
    try await TempoAIClient().test(settings: syncSettings, aiSettings: settings)
  }

  @discardableResult
  func syncNow() async -> Bool {
    guard syncSettings.isConfigured else {
      syncPhase = .localOnly
      return false
    }
    if let activeSync {
      return await activeSync.value
    }
    let operation = Task { [weak self] in
      guard let self else { return false }
      var succeeded = await self.performSync()
      var retriedClock = false
      // A full batch, a server rollback, or tasks found missing from the
      // server leave uploads waiting, and a clock-ahead rejection leaves
      // corrected records to send. Finish here so a manual sync with
      // automatic sync off still completes the job.
      while !Task.isCancelled {
        if self.clockCorrectedSinceLastSync, !retriedClock {
          retriedClock = true
          self.clockCorrectedSinceLastSync = false
        } else if !(succeeded && self.needsAnotherSync) {
          break
        }
        succeeded = await self.performSync()
      }
      if self.clockCorrectedSinceLastSync {
        // Still rejected after correcting once: report it instead of
        // showing "syncing" with nothing scheduled.
        self.clockCorrectedSinceLastSync = false
        self.syncPhase = .failed("本机时间与服务器相差过大，同步被拒绝")
      }
      return succeeded
    }
    activeSync = operation
    let succeeded = await operation.value
    activeSync = nil
    return succeeded
  }

  /// Upper bound of tasks uploaded in one request. A device re-pairing with a
  /// large history sends everything; batching keeps each request well under the
  /// server's body and per-request limits, and the follow-up syncs send the rest.
  private static let maxTasksPerSync = 500
  private var lastBatchWasFull = false
  private var serverRolledBack = false
  /// The last sync found tasks missing from the server and marked them for
  /// upload (see settleTasksMissingFromServer).
  private var settleMarkedPending = false
  /// Missing tasks already re-uploaded once this session. A healthy server
  /// keeps a re-upload; one that does not is reported instead of retried in
  /// a loop.
  private var settleRetriedIDs: Set<String> = []
  /// Moving off the shared SYNC_TOKEN is tried once per launch.
  private var credentialMigrationTried = false
  private var clockCorrectedSinceLastSync = false
  /// The running timer's anchors as this device last set them, with the
  /// corrected time and monotonic uptime at that moment. A clock correction
  /// uses it to tell whether those anchors were stamped on a wrong clock.
  private struct LocalTimerAnchor {
    var endsAt: Date?
    var startedAt: Date?
    var stampedAt: Date
    var uptime: TimeInterval
  }
  private var localTimerAnchor: LocalTimerAnchor?
  private var needsAnotherSync: Bool {
    (lastBatchWasFull || serverRolledBack || settleMarkedPending) && (!dirtyTaskIDs.isEmpty || pomodoroDirty)
  }

  private func performSync() async -> Bool {
    let sentTaskVersions = Dictionary(uniqueKeysWithValues: tasks
      .filter { dirtyTaskIDs.contains($0.id) }
      .prefix(Self.maxTasksPerSync)
      .map { ($0.id, $0.updatedAt) })
    let outgoingTasks = tasks.filter { sentTaskVersions[$0.id] != nil }
    lastBatchWasFull = sentTaskVersions.count == Self.maxTasksPerSync
    serverRolledBack = false
    settleMarkedPending = false
    let sentPomodoroVersion = pomodoroDirty ? pomodoro.updatedAt : nil
    let outgoingPomodoro = pomodoroDirty ? pomodoro : nil

    syncPhase = .syncing
    do {
      let response = try await client.sync(
        settings: syncSettings,
        tasks: outgoingTasks,
        pomodoro: outgoingPomodoro,
        rss: nil
      )
      let localTasksBeforeMerge = Dictionary(uniqueKeysWithValues: tasks.map { ($0.id, $0) })
      let localPomodoroBeforeMerge = pomodoro
      serverOffset = response.serverTime.timeIntervalSinceNow

      tasks = merge(remoteTasks: response.tasks, into: tasks)
      if let remote = response.pomodoro {
        // Adopt the newer timer state, but never lose a focus record that only
        // this device has (for example one finished while offline).
        pomodoro = remote.updatedAt >= pomodoro.updatedAt
          ? remote.mergingFocusHistory(from: pomodoro)
          : pomodoro.mergingFocusHistory(from: remote)
      }

      for (id, sentVersion) in sentTaskVersions
      where localTasksBeforeMerge[id]?.updatedAt == sentVersion {
        dirtyTaskIDs.remove(id)
      }
      if let sentPomodoroVersion,
         localPomodoroBeforeMerge.updatedAt == sentPomodoroVersion {
        pomodoroDirty = false
      }
      // A different store ID means the server's data was restored or
      // replaced; a lower revision means the same for servers without one.
      // The first ID a device sees is only recorded.
      let storeChanged = response.storeId.map { id in lastStoreID.map { $0 != id } ?? false } ?? false
      let revisionChanged = storeChanged || (response.revision.map { $0 != lastRevision } ?? false)
      let serverWentBack = storeChanged || (response.revision.map { $0 < lastRevision } ?? false)
      if serverWentBack {
        // Anything this device knows that the server lost has to be uploaded
        // again, so treat every local record as pending.
        dirtyTaskIDs = Set(tasks.map(\.id))
        pomodoroDirty = true
        serverRolledBack = true
      }
      if let revision = response.revision {
        lastRevision = revision
      }
      if let storeID = response.storeId {
        lastStoreID = storeID
      }
      try persistAll()
      try persistSyncMetadata()
      displayedRemainingSeconds = pomodoro.remaining(at: estimatedNow)
      syncPhase = .synced(.now)
      lastAutomaticSync = .now
      refreshSystemSurfaces()
      if revisionChanged {
        // RSS syncs on its own; let it pull what another device changed.
        NotificationCenter.default.post(
          name: .tempoSyncRevisionChanged,
          object: nil,
          userInfo: [TempoSyncNotificationKey.serverWentBack: serverWentBack]
        )
      }
      if response.credential == "shared" {
        await adoptDeviceCredential()
      }
      let settled = await settleTasksMissingFromServer(serverIDs: Set(response.tasks.map(\.id)))
      if !dirtyTaskIDs.isEmpty || pomodoroDirty {
        scheduleSync(delay: .milliseconds(40))
      }
      if !settled {
        syncPhase = .failed("服务器没有保存部分任务")
        return false
      }
      return true
    } catch SyncClientError.clockAhead(let serverTime) {
      // Recalibrate against the server and pull this device's future-dated
      // pending edits back to "now" so the next attempt is accepted.
      serverOffset = serverTime.timeIntervalSinceNow
      correctUnsentTimer(serverTime: serverTime)
      restampFutureDirtyRecords()
      clockCorrectedSinceLastSync = true
      syncPhase = .syncing
      scheduleSync(delay: .milliseconds(200))
      return false
    } catch {
      syncPhase = .failed(error.localizedDescription)
      scheduleSync(delay: .seconds(8))
      return false
    }
  }

  /// Devices paired before per-device credentials still hold the server's
  /// shared SYNC_TOKEN. Exchange it for this device's own credential, so the
  /// server can revoke this device alone. The sync state stays as it is: same
  /// server, same data, only the credential changes. A failure leaves the
  /// shared token in place for the next launch.
  private func adoptDeviceCredential() async {
    guard !credentialMigrationTried else { return }
    credentialMigrationTried = true
    let previous = syncSettings
    guard let key = deviceRegistrationKey(),
          let token = try? await client.registerDevice(settings: previous, key: key) else { return }
    // Settings may have changed while the request was out.
    guard syncSettings == previous else { return }
    do {
      try SecureSyncToken.write(token)
      syncSettings.token = token
    } catch {
      try? SecureSyncToken.write(previous.token)
    }
  }

  /// A random value kept for this installation; it makes registration
  /// idempotent on the server (see SyncClient.registerDevice).
  private func deviceRegistrationKey() -> String? {
    if let key = TempoFiles.load(String.self, name: "device-registration-key.json"), !key.isEmpty {
      return key
    }
    let key = UUID().uuidString
    do {
      try TempoFiles.save(key, name: "device-registration-key.json")
    } catch {
      return nil // without a stable key a retry could leave a second credential
    }
    return key
  }

  /// Settles live local tasks that the server's full task list lacks and that
  /// have nothing waiting to upload. The server purges tombstones after a
  /// retention window but remembers each purged id with its tombstone time, so
  /// it can say exactly what happened:
  ///
  /// - Purged, and the local copy is not newer than the tombstone: deleted on
  ///   another device while this one was away. Turn the local copy into that
  ///   tombstone (kept locally, so a later full upload after a server restore
  ///   still carries the delete).
  /// - Purged, local copy newer: an edit made after the delete; it wins by
  ///   last-write-wins, so upload it.
  /// - Not purged: the server never had it or lost it (restored backup);
  ///   upload it.
  ///
  /// No guessing from local state: an upload the server did not keep (it lost
  /// to a purged delete) also lands here and is settled by the server's answer.
  /// Failures are left for the next sync. Returns false when the server
  /// dropped a task this device already re-uploaded once this session.
  private func settleTasksMissingFromServer(serverIDs: Set<String>) async -> Bool {
    settleRetriedIDs.subtract(serverIDs)
    let probed = Dictionary(uniqueKeysWithValues: tasks
      .filter { !serverIDs.contains($0.id) && $0.deletedAt == nil && !dirtyTaskIDs.contains($0.id) }
      .map { ($0.id, $0.updatedAt) })
    guard !probed.isEmpty else { return true }
    var purged: [String: Date] = [:]
    var serverPurges = true
    let ids = Array(probed.keys)
    for start in stride(from: 0, to: ids.count, by: 1_000) {
      let chunk = Array(ids[start..<min(start + 1_000, ids.count)])
      do {
        guard let answer = try await client.purgedTombstones(settings: syncSettings, ids: chunk) else {
          // An older server never purges: everything it lacks was lost.
          serverPurges = false
          break
        }
        purged.merge(answer) { max($0, $1) }
      } catch {
        return true // retried at the next sync
      }
    }
    if !serverPurges { purged = [:] }
    var changedTasks = false
    var serverDropped = false
    for index in tasks.indices {
      let task = tasks[index]
      // Skip anything edited, deleted or uploaded while the request was out.
      guard let probedVersion = probed[task.id],
            task.updatedAt == probedVersion,
            task.deletedAt == nil,
            !dirtyTaskIDs.contains(task.id) else { continue }
      if let deletedAt = purged[task.id], task.updatedAt <= deletedAt {
        tasks[index].deletedAt = deletedAt
        tasks[index].updatedAt = deletedAt
        changedTasks = true
      } else if settleRetriedIDs.contains(task.id) {
        serverDropped = true
      } else {
        settleRetriedIDs.insert(task.id)
        dirtyTaskIDs.insert(task.id)
        settleMarkedPending = true
      }
    }
    if changedTasks {
      try? TempoFiles.save(tasks, name: "tasks.json")
      refreshSystemSurfaces()
    }
    try? persistSyncMetadata()
    return !serverDropped
  }

  /// A timer started on a wrong clock has its anchors in that clock. Work out
  /// how wrong the clock was when the anchors were set (server time now minus
  /// the monotonic time since then) and move them by that much, so the phase
  /// keeps its remaining or elapsed time. Anchors set on a then-correct clock
  /// (the device clock jumped later), or taken from the server, stay as they are.
  private func correctUnsentTimer(serverTime: Date) {
    guard let anchor = localTimerAnchor,
          pomodoroDirty,
          pomodoro.status == .running,
          pomodoro.endsAt == anchor.endsAt,
          pomodoro.startedAt == anchor.startedAt
    else { return }
    let elapsed = ProcessInfo.processInfo.systemUptime - anchor.uptime
    let serverTimeAtStamp = serverTime.addingTimeInterval(-elapsed)
    let error = anchor.stampedAt.timeIntervalSince(serverTimeAtStamp)
    // The Date header has one-second resolution, plus network latency.
    guard abs(error) > 2 else { return }
    pomodoro.endsAt = pomodoro.endsAt?.addingTimeInterval(-error)
    pomodoro.startedAt = pomodoro.startedAt?.addingTimeInterval(-error)
    localTimerAnchor = LocalTimerAnchor(
      endsAt: pomodoro.endsAt,
      startedAt: pomodoro.startedAt,
      stampedAt: serverTimeAtStamp,
      uptime: anchor.uptime
    )
    displayedRemainingSeconds = pomodoro.remaining(at: estimatedNow)
    try? TempoFiles.save(pomodoro, name: "pomodoro.json")
    refreshSystemSurfaces()
  }

  private func restampFutureDirtyRecords() {
    let now = estimatedNow
    var tasksChanged = false
    for index in tasks.indices
    where dirtyTaskIDs.contains(tasks[index].id) && tasks[index].updatedAt > now {
      tasks[index].updatedAt = now
      // A delete stamps deletedAt with the same fast clock, and the server
      // rejects deletedAt later than updatedAt.
      if let deletedAt = tasks[index].deletedAt, deletedAt > now {
        tasks[index].deletedAt = now
      }
      tasksChanged = true
    }
    if pomodoroDirty && pomodoro.updatedAt > now {
      pomodoro.updatedAt = now
      try? TempoFiles.save(pomodoro, name: "pomodoro.json")
    }
    if tasksChanged {
      try? TempoFiles.save(tasks, name: "tasks.json")
    }
  }

  private var visibleTasks: [TaskItem] { tasks.filter { $0.deletedAt == nil } }

  private func taskOrder(_ left: TaskItem, _ right: TaskItem) -> Bool {
    if left.order == right.order { return left.createdAt < right.createdAt }
    return left.order < right.order
  }

  private func changed(taskID: String) {
    dirtyTaskIDs.insert(taskID)
    try? TempoFiles.save(tasks, name: "tasks.json")
    try? persistSyncMetadata()
    refreshSystemSurfaces()
    scheduleSync()
  }

  private func pomodoroChanged() {
    pomodoroDirty = true
    if pomodoro.endsAt != localTimerAnchor?.endsAt || pomodoro.startedAt != localTimerAnchor?.startedAt {
      localTimerAnchor = LocalTimerAnchor(
        endsAt: pomodoro.endsAt,
        startedAt: pomodoro.startedAt,
        stampedAt: estimatedNow,
        uptime: ProcessInfo.processInfo.systemUptime
      )
    }
    displayedRemainingSeconds = pomodoro.remaining(at: estimatedNow)
    try? TempoFiles.save(pomodoro, name: "pomodoro.json")
    try? persistSyncMetadata()
    refreshSystemSurfaces()
    scheduleSync(delay: .zero)
  }

  private func persistAll() throws {
    try TempoFiles.save(tasks, name: "tasks.json")
    try TempoFiles.save(pomodoro, name: "pomodoro.json")
  }

  private func persistSyncMetadata() throws {
    try TempoFiles.save(
      SyncMetadata(
        revision: lastRevision,
        dirtyTaskIDs: dirtyTaskIDs,
        pomodoroDirty: pomodoroDirty,
        storeID: lastStoreID
      ),
      name: "sync-state.json"
    )
  }

  private func merge(remoteTasks: [TaskItem], into localTasks: [TaskItem]) -> [TaskItem] {
    var merged = Dictionary(uniqueKeysWithValues: localTasks.map { ($0.id, $0) })
    for remote in remoteTasks {
      guard let local = merged[remote.id] else {
        merged[remote.id] = remote
        continue
      }
      // Same rule as the server: newer wins, and on an equal timestamp a
      // tombstone beats a live copy so a delete is never undone.
      if remote.updatedAt > local.updatedAt
        || (remote.updatedAt == local.updatedAt
          && !(local.deletedAt != nil && remote.deletedAt == nil)) {
        merged[remote.id] = remote
      }
    }
    return Array(merged.values)
  }

  private func scheduleSync(delay: Duration = .milliseconds(80)) {
    guard syncSettings.autoSync && syncSettings.isConfigured else { return }
    pendingSync?.cancel()
    pendingSync = Task { [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled else { return }
      await self?.syncNow()
    }
  }

  private func configureChangeFeed() {
    changeFeedGeneration += 1
    let generation = changeFeedGeneration
    changeFeedTask?.cancel()
    guard syncSettings.autoSync && syncSettings.isConfigured else { return }
    changeFeedTask = Task { [weak self] in
      await self?.watchChanges(generation: generation)
    }
  }

  private func watchChanges(generation: Int) async {
    var failureCount = 0
    while !Task.isCancelled && generation == changeFeedGeneration {
      do {
        let change = try await client.waitForChanges(
          settings: syncSettings,
          since: lastRevision,
          storeID: lastStoreID
        )
        guard !Task.isCancelled, generation == changeFeedGeneration else { return }
        failureCount = 0
        // Any revision other than ours means there is something to fetch: a
        // newer one is a change from another device, an older one (or another
        // store ID) means the server was restored or reset and performSync
        // re-uploads local data.
        let storeChanged = change.storeId.map { id in lastStoreID.map { $0 != id } ?? false } ?? false
        if change.revision != lastRevision || storeChanged {
          let succeeded = await syncNow()
          if !succeeded {
            failureCount = 1
            try? await Task.sleep(for: .seconds(1))
          }
        }
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, generation == changeFeedGeneration else { return }
        failureCount = min(failureCount + 1, 5)
        let baseMilliseconds = 1_000 * (1 << (failureCount - 1))
        let jitterMilliseconds = Int.random(in: 0...min(750, baseMilliseconds / 4))
        try? await Task.sleep(for: .milliseconds(baseMilliseconds + jitterMilliseconds))
      }
    }
  }

  private func startClock() {
    clockTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        guard let self else { return }
        self.tick()
      }
    }
  }

  private func tick() {
    // Only a changed value is published (see displayedRemainingSeconds).
    displayedRemainingSeconds = pomodoro.remaining(at: estimatedNow)
    if pomodoro.timerDirection == .countdown,
       pomodoro.status == .running,
       displayedRemainingSeconds == 0 {
      advancePomodoro()
    }
    let interval: TimeInterval = 60
    if syncSettings.autoSync,
       syncSettings.isConfigured,
       activeSync == nil,
       Date().timeIntervalSince(lastAutomaticSync) >= interval {
      lastAutomaticSync = .now
      Task { await syncNow() }
    }
  }

  private func advancePomodoro() {
    let now = estimatedNow
    // The phase ended when it was due, not when the app next woke up: a
    // focus finished at 23:55 belongs to that day even if the app is opened
    // the next morning, and the next phase starts from that moment.
    let phaseEnd = min(pomodoro.endsAt ?? now, now)
    let finishedFocus = pomodoro.mode == .focus
    if finishedFocus {
      recordFocusSession(
        durationSeconds: pomodoro.duration(for: .focus),
        endedAt: phaseEnd,
        completed: true
      )
      pomodoro.completedFocusSessions += 1
      pomodoro.mode = pomodoro.completedFocusSessions.isMultiple(of: pomodoro.longBreakEvery)
        ? .longBreak
        : .shortBreak
    } else {
      pomodoro.mode = .focus
    }
    pomodoro.startedAt = nil
    pomodoro.remainingSeconds = pomodoro.duration(for: pomodoro.mode)
    let nextEnd = phaseEnd.addingTimeInterval(TimeInterval(pomodoro.remainingSeconds))
    if nextEnd > now {
      pomodoro.status = .running
      pomodoro.endsAt = nextEnd
    } else {
      // The next phase would already be over too. Don't run (or record) a
      // phase nobody was there for: wait, ready for the next focus.
      pomodoro.mode = .focus
      pomodoro.status = .idle
      pomodoro.endsAt = nil
      pomodoro.remainingSeconds = pomodoro.duration(for: .focus)
    }
    pomodoro.phaseID = UUID().uuidString
    pomodoro.updatedAt = now
    pomodoroChanged()
  }

  private func currentFocusElapsed(at now: Date) -> Int {
    guard pomodoro.mode == .focus else { return 0 }
    if pomodoro.timerDirection == .countUp {
      return pomodoro.remaining(at: now)
    }
    return max(0, pomodoro.duration(for: .focus) - pomodoro.remaining(at: now))
  }

  private func recordFocusSession(
    durationSeconds: Int,
    endedAt: Date,
    completed: Bool
  ) {
    guard durationSeconds > 0 else { return }
    // The phase id is shared through sync, so two devices finishing the same
    // timer offline produce one record id and the history union keeps one.
    let record = FocusSessionRecord(
      id: pomodoro.phaseID.isEmpty ? UUID().uuidString : "phase-\(pomodoro.phaseID)",
      startedAt: endedAt.addingTimeInterval(-TimeInterval(durationSeconds)),
      endedAt: endedAt,
      durationSeconds: durationSeconds,
      completed: completed
    )
    pomodoro.focusHistory.insert(record, at: 0)
    if pomodoro.focusHistory.count > PomodoroState.maxFocusHistory {
      pomodoro.focusHistory.removeLast(pomodoro.focusHistory.count - PomodoroState.maxFocusHistory)
    }
  }

  private func refreshSystemSurfaces() {
    SystemFeatures.refresh(
      pomodoro: pomodoro,
      todayTaskCount: todayTasks.count,
      nextTodayTaskTitle: todayTasks.first?.title,
      todayTaskTitles: todayTasks.prefix(3).map(\.title)
    )
    PomodoroNotifications.update(pomodoro, now: estimatedNow)
  }
}
