import Combine
import Foundation
import SwiftUI
import SafariServices
import UniformTypeIdentifiers

struct RSSFolder: Codable, Identifiable, Hashable {
  var id: String
  var title: String
  var createdAt: Date
  var updatedAt: Date
  /// Set on a deletion tombstone, which is synced so other devices drop it too.
  var deletedAt: Date? = nil
}

struct RSSSubscription: Codable, Identifiable, Hashable {
  var id: String
  var title: String
  var feedURL: String
  var siteURL: String?
  var createdAt: Date
  var lastFetchedAt: Date?
  var folderID: String?
  var iconURL: String?
  var lastError: String?
  var updatedAt: Date?
  /// Set on a deletion tombstone, which is synced so other devices drop it too.
  var deletedAt: Date? = nil

  /// Merge time; subscriptions written before they had updatedAt use createdAt.
  var syncTime: Date { updatedAt ?? createdAt }
}

struct RSSArticle: Codable, Identifiable, Hashable {
  var id: String
  var feedID: String
  var feedTitle: String
  var title: String
  var summary: String
  var link: String
  var author: String?
  var publishedAt: Date?
  var fetchedAt: Date
  var isRead: Bool
  var content: String?
  var starredAt: Date?
  var readAt: Date?
  var readingProgress: Double?
  var cachedAt: Date?

  var isStarred: Bool { starredAt != nil }
}

private struct RSSDocument {
  var title: String
  var siteURL: String?
  var feedURL: URL
  var items: [RSSParsedItem]
}

private struct RSSParsedItem {
  var id: String
  var title: String
  var summary: String
  var link: String
  var author: String?
  var publishedAt: Date?
  var content: String
}

struct RSSArticleSyncState: Codable, Hashable {
  var id: String
  var isRead: Bool
  var starredAt: Date?
  var readAt: Date?
  var readingProgress: Double?
  var updatedAt: Date
}

struct RSSSyncState: Codable, Equatable {
  var subscriptions: [RSSSubscription]
  var folders: [RSSFolder]
  var articleStates: [RSSArticleSyncState]
  var updatedAt: Date
}

private struct RSSSyncMetadata: Codable {
  var dirty: Bool
}

extension Notification.Name {
  /// Posted by AppStore when a sync observed a new server revision.
  static let tempoSyncRevisionChanged = Notification.Name("TempoSyncRevisionChanged")
}

enum TempoSyncNotificationKey {
  /// Bool: the server's revision went backwards (restored from a backup).
  static let serverWentBack = "serverWentBack"
}

enum RSSStorePhase: Equatable {
  case idle
  case refreshing
  case failed(String)
}

enum RSSFeatureError: LocalizedError {
  case invalidURL
  case invalidResponse
  case unsupportedFeed
  case duplicateFeed

  var errorDescription: String? {
    switch self {
    case .invalidURL: "订阅地址格式不正确"
    case .invalidResponse: "服务器返回了无效响应"
    case .unsupportedFeed: "没有识别到 RSS 或 Atom 内容"
    case .duplicateFeed: "这个订阅已经添加过了"
    }
  }
}

@MainActor
final class RSSStore: ObservableObject {
  @Published private(set) var subscriptions: [RSSSubscription]
  @Published private(set) var articles: [RSSArticle]
  @Published private(set) var folders: [RSSFolder]
  @Published private(set) var phase: RSSStorePhase = .idle

  private let client = RSSClient()
  private let syncClient = SyncClient()
  private var syncStateUpdatedAt = Date.distantPast
  private var syncedArticleStates: [String: RSSArticleSyncState] = [:]
  private var subscriptionTombstones: [RSSSubscription] = []
  private var folderTombstones: [RSSFolder] = []
  private var pendingCloudSync: Task<Void, Never>?
  private var activeCloudSync: Task<Bool, Never>?
  /// Local edits not yet accepted by the server. Persisted, so an edit made
  /// offline is uploaded on a later launch.
  private var cloudDirty = false
  private var localChangeCount = 0
  private var pullPending = false
  private var cloudFailures = 0
  private var clockOffset: TimeInterval = 0
  private var syncObserver: AnyCancellable?

  /// Synced article states kept on device and on the server: starred ones
  /// always, then the most recently changed. Matches the server's bound.
  private static let maxArticleStates = 5_000

  private var estimatedNow: Date { Date().addingTimeInterval(clockOffset) }

  init() {
    subscriptions = TempoFiles.load(
      [RSSSubscription].self,
      name: "rss-subscriptions.json"
    ) ?? []
    articles = TempoFiles.load([RSSArticle].self, name: "rss-articles.json") ?? []
    folders = TempoFiles.load([RSSFolder].self, name: "rss-folders.json") ?? []
    if let snapshot = TempoFiles.load(RSSSyncState.self, name: "rss-sync-state.json") {
      syncStateUpdatedAt = snapshot.updatedAt
      syncedArticleStates = Dictionary(
        snapshot.articleStates.map { ($0.id, $0) },
        uniquingKeysWith: { $0.updatedAt >= $1.updatedAt ? $0 : $1 }
      )
      subscriptionTombstones = snapshot.subscriptions.filter { $0.deletedAt != nil }
      folderTombstones = snapshot.folders.filter { $0.deletedAt != nil }
      if subscriptions.isEmpty { subscriptions = snapshot.subscriptions.filter { $0.deletedAt == nil } }
      if folders.isEmpty { folders = snapshot.folders.filter { $0.deletedAt == nil } }
      applySyncedArticleStates()
    }
    if let metadata = TempoFiles.load(RSSSyncMetadata.self, name: "rss-sync-meta.json") {
      cloudDirty = metadata.dirty
    } else {
      // First launch with this version: upload once so the server merges
      // whatever this device knows.
      cloudDirty = syncStateUpdatedAt != .distantPast || !subscriptions.isEmpty
    }
    // Another device's change wakes the main store's change feed; follow it so
    // feeds, folders and read states arrive without waiting for a relaunch.
    syncObserver = NotificationCenter.default
      .publisher(for: .tempoSyncRevisionChanged)
      .sink { [weak self] notification in
        let serverWentBack = notification.userInfo?[TempoSyncNotificationKey.serverWentBack] as? Bool ?? false
        Task { @MainActor in
          guard let self else { return }
          if serverWentBack {
            // The server lost data (restored backup): upload everything again.
            self.cloudDirty = true
            self.persistSyncMetadata()
          }
          // A request already in flight may have been answered before this
          // change; pull once more after it instead of joining it.
          if self.activeCloudSync != nil { self.pullPending = true }
          await self.syncNow()
        }
      }
  }

  deinit {
    pendingCloudSync?.cancel()
    activeCloudSync?.cancel()
  }

  var unreadCount: Int { articles.lazy.filter { !$0.isRead }.count }

  func unreadCount(for feedID: String?) -> Int {
    articles.lazy.filter { article in
      !article.isRead && (feedID == nil || article.feedID == feedID)
    }.count
  }

  func refreshIfNeeded() async {
    guard !subscriptions.isEmpty else { return }
    let newestFetch = subscriptions.compactMap(\.lastFetchedAt).max() ?? .distantPast
    guard Date().timeIntervalSince(newestFetch) > 10 * 60 else { return }
    await refresh()
  }

  func addSubscription(_ rawAddress: String) async throws {
    let address = rawAddress.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !address.isEmpty else { throw RSSFeatureError.invalidURL }
    let normalized = address.contains("://") ? address : "https://\(address)"
    guard let url = URL(string: normalized), url.host != nil else {
      throw RSSFeatureError.invalidURL
    }

    phase = .refreshing
    do {
      let document = try await client.loadFeed(from: url)
      guard !subscriptions.contains(where: { $0.feedURL == document.feedURL.absoluteString }) else {
        throw RSSFeatureError.duplicateFeed
      }
      let now = estimatedNow
      let subscription = RSSSubscription(
        id: UUID().uuidString,
        title: document.title,
        feedURL: document.feedURL.absoluteString,
        siteURL: document.siteURL,
        createdAt: now,
        lastFetchedAt: now,
        folderID: nil,
        iconURL: document.siteURL.flatMap { RSSStore.faviconURL(for: $0) },
        lastError: nil,
        updatedAt: now
      )
      subscriptions.append(subscription)
      subscriptions.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
      _ = merge(document.items, into: subscription, fetchedAt: now)
      persist()
      cloudStateChanged()
      phase = .idle
    } catch {
      phase = .failed(error.localizedDescription)
      throw error
    }
  }

  func refresh() async {
    guard phase != .refreshing, !subscriptions.isEmpty else { return }
    phase = .refreshing
    var failures = 0

    for subscription in subscriptions {
      guard !Task.isCancelled, let url = URL(string: subscription.feedURL) else { continue }
      do {
        let document = try await client.loadFeed(from: url)
        let now = Date()
        merge(document.items, into: subscription, fetchedAt: now)
        if let index = subscriptions.firstIndex(where: { $0.id == subscription.id }) {
          subscriptions[index].title = document.title
          subscriptions[index].siteURL = document.siteURL
          subscriptions[index].feedURL = document.feedURL.absoluteString
          subscriptions[index].lastFetchedAt = now
          subscriptions[index].lastError = nil
        }
      } catch is CancellationError {
        phase = .idle
        return
      } catch {
        failures += 1
        if let index = subscriptions.firstIndex(where: { $0.id == subscription.id }) {
          subscriptions[index].lastError = error.localizedDescription
        }
      }
    }

    sortAndTrimArticles()
    persist()
    phase = failures == 0 ? .idle : .failed("有 \(failures) 个订阅刷新失败")
  }

  func markRead(_ article: RSSArticle) {
    guard let index = articles.firstIndex(where: { $0.id == article.id }) else { return }
    guard !articles[index].isRead else { return }
    articles[index].isRead = true
    articles[index].readAt = .now
    persist()
    cloudStateChanged()
  }

  func toggleRead(_ article: RSSArticle) {
    guard let index = articles.firstIndex(where: { $0.id == article.id }) else { return }
    articles[index].isRead.toggle()
    articles[index].readAt = articles[index].isRead ? .now : nil
    persist()
    cloudStateChanged()
  }

  func toggleStarred(_ article: RSSArticle) {
    guard let index = articles.firstIndex(where: { $0.id == article.id }) else { return }
    articles[index].starredAt = articles[index].starredAt == nil ? .now : nil
    persist()
    cloudStateChanged()
  }

  func markAllRead(feedID: String? = nil) {
    for index in articles.indices where feedID == nil || articles[index].feedID == feedID {
      articles[index].isRead = true
      articles[index].readAt = articles[index].readAt ?? .now
    }
    persist()
    cloudStateChanged()
  }

  func delete(_ subscription: RSSSubscription) {
    let now = estimatedNow
    var tombstone = subscription
    tombstone.deletedAt = now
    tombstone.updatedAt = now
    tombstone.lastError = nil
    subscriptionTombstones.removeAll { $0.id == subscription.id }
    subscriptionTombstones.append(tombstone)
    subscriptions.removeAll { $0.id == subscription.id }
    articles.removeAll { $0.feedID == subscription.id }
    persist()
    cloudStateChanged()
  }

  func createFolder(title: String) {
    let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty,
          !folders.contains(where: { $0.title.localizedCaseInsensitiveCompare(clean) == .orderedSame })
    else { return }
    let now = estimatedNow
    folders.append(RSSFolder(id: UUID().uuidString, title: clean, createdAt: now, updatedAt: now))
    folders.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    persist()
    cloudStateChanged()
  }

  func move(_ subscription: RSSSubscription, to folderID: String?) {
    guard let index = subscriptions.firstIndex(where: { $0.id == subscription.id }) else { return }
    subscriptions[index].folderID = folderID
    subscriptions[index].updatedAt = estimatedNow
    persist()
    cloudStateChanged()
  }

  func renameFolder(id: String, title: String) {
    let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty, let index = folders.firstIndex(where: { $0.id == id }) else { return }
    folders[index].title = clean
    folders[index].updatedAt = estimatedNow
    folders.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    persist()
    cloudStateChanged()
  }

  /// Deletes the folder only: its feeds stay, outside any folder.
  func deleteFolder(id: String) {
    guard let folder = folders.first(where: { $0.id == id }) else { return }
    let now = estimatedNow
    var tombstone = folder
    tombstone.deletedAt = now
    tombstone.updatedAt = now
    folderTombstones.removeAll { $0.id == id }
    folderTombstones.append(tombstone)
    folders.removeAll { $0.id == id }
    for index in subscriptions.indices where subscriptions[index].folderID == id {
      subscriptions[index].folderID = nil
      subscriptions[index].updatedAt = now
    }
    persist()
    cloudStateChanged()
  }

  /// Adds the feeds an OPML file lists, and the folders they sit in, without
  /// waiting for each feed to answer: a refresh afterwards fills them in, and
  /// marks the ones that fail. Feeds already here are skipped.
  func importOPML(_ data: Data) throws -> (added: Int, skipped: Int) {
    let entries = try RSSOPML.parse(data)
    let now = estimatedNow
    var known = Set(subscriptions.map { Self.feedKey($0.feedURL) })
    var added = 0
    var skipped = 0
    for entry in entries {
      let normalized = entry.feedURL.contains("://") ? entry.feedURL : "https://\(entry.feedURL)"
      guard let url = URL(string: normalized), let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https", url.host != nil,
            known.insert(Self.feedKey(url.absoluteString)).inserted
      else {
        skipped += 1
        continue
      }
      var folderID: String?
      if let name = entry.folder?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
        if let existing = folders.first(where: { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }) {
          folderID = existing.id
        } else {
          let folder = RSSFolder(id: UUID().uuidString, title: name, createdAt: now, updatedAt: now)
          folders.append(folder)
          folderID = folder.id
        }
      }
      subscriptions.append(RSSSubscription(
        id: UUID().uuidString,
        title: entry.title,
        feedURL: url.absoluteString,
        siteURL: entry.siteURL,
        createdAt: now,
        lastFetchedAt: nil,
        folderID: folderID,
        iconURL: entry.siteURL.flatMap { RSSStore.faviconURL(for: $0) },
        lastError: nil,
        updatedAt: now
      ))
      added += 1
    }
    guard added > 0 else { return (0, skipped) }
    folders.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    subscriptions.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    persist()
    cloudStateChanged()
    return (added, skipped)
  }

  func exportOPML() -> Data {
    RSSOPML.export(subscriptions: subscriptions, folders: folders)
  }

  /// Same feed whatever the scheme's case or a trailing slash.
  private static func feedKey(_ address: String) -> String {
    var key = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if key.hasPrefix("http://") { key.removeFirst("http://".count) }
    if key.hasPrefix("https://") { key.removeFirst("https://".count) }
    while key.hasSuffix("/") { key.removeLast() }
    return key
  }

  @discardableResult
  func syncNow() async -> Bool {
    if let activeCloudSync {
      return await activeCloudSync.value
    }
    let operation = Task { [weak self] in
      guard let self else { return false }
      return await self.performCloudSync()
    }
    activeCloudSync = operation
    let succeeded = await operation.value
    activeCloudSync = nil
    if pullPending || (succeeded && cloudDirty) {
      // Edited, or told of a newer server revision, while the request was in
      // flight: sync again so neither waits for the next edit or launch.
      pullPending = false
      scheduleCloudSync(delay: .milliseconds(180))
    }
    return succeeded
  }

  private func performCloudSync() async -> Bool {
    var settings = TempoFiles.load(SyncSettings.self, name: "sync.json") ?? SyncSettings()
    settings.token = SecureSyncToken.read()
    guard settings.autoSync, settings.isConfigured else { return false }
    let sentChange = localChangeCount
    let hasLocalState = syncStateUpdatedAt != .distantPast || !subscriptions.isEmpty
    // Without local edits only pull: the server's copy already holds
    // everything this device sent before.
    let outgoing: RSSSyncState? = cloudDirty && hasLocalState ? makeSyncState() : nil
    do {
      let response = try await syncClient.sync(
        settings: settings,
        tasks: [],
        pomodoro: nil,
        rss: outgoing
      )
      clockOffset = response.serverTime.timeIntervalSinceNow
      if let remote = response.rss {
        mergeRemoteSyncState(remote)
      }
      if localChangeCount == sentChange {
        cloudDirty = false
      }
      cloudFailures = 0
      persistSyncMetadata()
      return true
    } catch is CancellationError {
      return false
    } catch SyncClientError.clockAhead(let serverTime) {
      clockOffset = serverTime.timeIntervalSinceNow
      restampFutureSyncState()
      scheduleCloudSync(delay: .milliseconds(200))
      return false
    } catch {
      // Keep the edits pending and retry with backoff; they also go out with
      // the next successful sync.
      cloudFailures = min(cloudFailures + 1, 6)
      scheduleCloudSync(delay: .seconds(5 * (1 << (cloudFailures - 1))))
      return false
    }
  }

  private func scheduleCloudSync(delay: Duration) {
    pendingCloudSync?.cancel()
    pendingCloudSync = Task { [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled else { return }
      await self?.syncNow()
    }
  }

  @discardableResult
  private func merge(
    _ incoming: [RSSParsedItem],
    into subscription: RSSSubscription,
    fetchedAt: Date
  ) -> [RSSArticle] {
    var existing = Dictionary(uniqueKeysWithValues: articles.map { ($0.id, $0) })
    var inserted: [RSSArticle] = []
    for item in incoming {
      let stableID = "\(subscription.id):\(item.id)"
      let old = existing[stableID]
      let syncedState = syncedArticleStates[stableID]
      let article = RSSArticle(
        id: stableID,
        feedID: subscription.id,
        feedTitle: subscription.title,
        title: item.title,
        summary: item.summary,
        link: item.link,
        author: item.author,
        publishedAt: item.publishedAt,
        fetchedAt: old?.fetchedAt ?? fetchedAt,
        isRead: syncedState?.isRead ?? old?.isRead ?? false,
        content: item.content,
        starredAt: syncedState?.starredAt ?? old?.starredAt,
        readAt: syncedState?.readAt ?? old?.readAt,
        readingProgress: syncedState?.readingProgress ?? old?.readingProgress,
        cachedAt: fetchedAt
      )
      existing[stableID] = article
      if old == nil { inserted.append(article) }
    }
    articles = Array(existing.values)
    sortAndTrimArticles()
    return inserted
  }

  private func sortAndTrimArticles() {
    articles.sort {
      ($0.publishedAt ?? $0.fetchedAt) > ($1.publishedAt ?? $1.fetchedAt)
    }
    if articles.count > 1_500 {
      let protected = articles.filter { $0.isStarred }
      let recent = articles.filter { !$0.isStarred }.prefix(max(0, 1_500 - protected.count))
      articles = (protected + Array(recent)).sorted {
        ($0.publishedAt ?? $0.fetchedAt) > ($1.publishedAt ?? $1.fetchedAt)
      }
    }
  }

  private func persist() {
    try? TempoFiles.save(subscriptions, name: "rss-subscriptions.json")
    try? TempoFiles.save(articles, name: "rss-articles.json")
    try? TempoFiles.save(folders, name: "rss-folders.json")
  }

  private func cloudStateChanged() {
    syncStateUpdatedAt = estimatedNow
    let snapshot = makeSyncState()
    syncedArticleStates = Dictionary(uniqueKeysWithValues: snapshot.articleStates.map { ($0.id, $0) })
    try? TempoFiles.save(snapshot, name: "rss-sync-state.json")
    localChangeCount += 1
    cloudDirty = true
    persistSyncMetadata()
    scheduleCloudSync(delay: .milliseconds(180))
  }

  private func persistSyncMetadata() {
    try? TempoFiles.save(RSSSyncMetadata(dirty: cloudDirty), name: "rss-sync-meta.json")
  }

  /// The synced document: every article state this device knows (including
  /// articles it no longer caches), live subscriptions and folders, and their
  /// deletion tombstones.
  private func makeSyncState() -> RSSSyncState {
    let now = syncStateUpdatedAt == .distantPast ? estimatedNow : syncStateUpdatedAt
    var states = syncedArticleStates
    for article in articles {
      let previous = states[article.id]
      let isDefault = !article.isRead && article.starredAt == nil
        && article.readAt == nil && article.readingProgress == nil
      // An article this device never touched has no state to share: stamping
      // its unread default would overwrite a read state from another device.
      if previous == nil && isDefault { continue }
      let stateChanged = previous?.isRead != article.isRead
        || previous?.starredAt != article.starredAt
        || previous?.readAt != article.readAt
        || previous?.readingProgress != article.readingProgress
      guard stateChanged else { continue }
      states[article.id] = RSSArticleSyncState(
        id: article.id,
        isRead: article.isRead,
        starredAt: article.starredAt,
        readAt: article.readAt,
        readingProgress: article.readingProgress,
        updatedAt: now
      )
    }
    return RSSSyncState(
      subscriptions: subscriptions + subscriptionTombstones,
      folders: folders + folderTombstones,
      articleStates: Self.bounded(Array(states.values)),
      updatedAt: now
    )
  }

  private static func bounded(_ states: [RSSArticleSyncState]) -> [RSSArticleSyncState] {
    guard states.count > maxArticleStates else { return states }
    return Array(states.sorted { left, right in
      if (left.starredAt != nil) != (right.starredAt != nil) { return left.starredAt != nil }
      return left.updatedAt > right.updatedAt
    }.prefix(maxArticleStates))
  }

  /// Merges the server's document item by item with the same rules as the
  /// server: the newer updatedAt wins, and on a tie a tombstone beats a live
  /// copy. Nothing only this device knows is dropped.
  private func mergeRemoteSyncState(_ remote: RSSSyncState) {
    let previousLiveIDs = Set(subscriptions.map(\.id))

    var mergedSubscriptions = Dictionary(
      (subscriptions + subscriptionTombstones).map { ($0.id, $0) },
      uniquingKeysWith: { $0.syncTime >= $1.syncTime ? $0 : $1 }
    )
    for incoming in remote.subscriptions {
      guard let local = mergedSubscriptions[incoming.id] else {
        mergedSubscriptions[incoming.id] = incoming
        continue
      }
      guard Self.remoteWins(
        remoteTime: incoming.syncTime, remoteDeleted: incoming.deletedAt != nil,
        localTime: local.syncTime, localDeleted: local.deletedAt != nil
      ) else { continue }
      var winner = incoming
      if winner.deletedAt == nil && local.deletedAt == nil {
        // Fetch status is this device's own.
        winner.lastFetchedAt = local.lastFetchedAt
        winner.lastError = local.lastError
      }
      mergedSubscriptions[incoming.id] = winner
    }
    subscriptions = mergedSubscriptions.values
      .filter { $0.deletedAt == nil }
      .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    subscriptionTombstones = mergedSubscriptions.values.filter { $0.deletedAt != nil }

    var mergedFolders = Dictionary(
      (folders + folderTombstones).map { ($0.id, $0) },
      uniquingKeysWith: { $0.updatedAt >= $1.updatedAt ? $0 : $1 }
    )
    for incoming in remote.folders {
      guard let local = mergedFolders[incoming.id] else {
        mergedFolders[incoming.id] = incoming
        continue
      }
      if Self.remoteWins(
        remoteTime: incoming.updatedAt, remoteDeleted: incoming.deletedAt != nil,
        localTime: local.updatedAt, localDeleted: local.deletedAt != nil
      ) {
        mergedFolders[incoming.id] = incoming
      }
    }
    folders = mergedFolders.values
      .filter { $0.deletedAt == nil }
      .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    folderTombstones = mergedFolders.values.filter { $0.deletedAt != nil }

    for state in remote.articleStates {
      if let current = syncedArticleStates[state.id], current.updatedAt > state.updatedAt { continue }
      syncedArticleStates[state.id] = state
    }
    syncedArticleStates = Dictionary(
      uniqueKeysWithValues: Self.bounded(Array(syncedArticleStates.values)).map { ($0.id, $0) }
    )
    syncStateUpdatedAt = max(syncStateUpdatedAt, remote.updatedAt)

    let liveIDs = Set(subscriptions.map(\.id))
    articles.removeAll { !liveIDs.contains($0.feedID) }
    applySyncedArticleStates()
    persist()
    try? TempoFiles.save(makeSyncState(), name: "rss-sync-state.json")
    if !liveIDs.subtracting(previousLiveIDs).isEmpty {
      // A feed added on another device: fetch its articles now.
      Task { await refresh() }
    }
  }

  private static func remoteWins(
    remoteTime: Date, remoteDeleted: Bool,
    localTime: Date, localDeleted: Bool
  ) -> Bool {
    if remoteTime != localTime { return remoteTime > localTime }
    return remoteDeleted && !localDeleted
  }

  /// After the server rejected this device's clock as ahead, pull pending
  /// future timestamps back to the corrected "now" so the retry is accepted.
  private func restampFutureSyncState() {
    let now = estimatedNow
    if syncStateUpdatedAt > now { syncStateUpdatedAt = now }
    for index in subscriptions.indices where subscriptions[index].syncTime > now {
      subscriptions[index].updatedAt = now
    }
    for index in subscriptionTombstones.indices where subscriptionTombstones[index].syncTime > now {
      subscriptionTombstones[index].updatedAt = now
      subscriptionTombstones[index].deletedAt = now
    }
    for index in folders.indices where folders[index].updatedAt > now {
      folders[index].updatedAt = now
    }
    for index in folderTombstones.indices where folderTombstones[index].updatedAt > now {
      folderTombstones[index].updatedAt = now
      folderTombstones[index].deletedAt = now
    }
    for (id, state) in syncedArticleStates where state.updatedAt > now {
      syncedArticleStates[id]?.updatedAt = now
    }
    persist()
    try? TempoFiles.save(makeSyncState(), name: "rss-sync-state.json")
  }

  private func applySyncedArticleStates() {
    for index in articles.indices {
      guard let state = syncedArticleStates[articles[index].id] else { continue }
      articles[index].isRead = state.isRead
      articles[index].starredAt = state.starredAt
      articles[index].readAt = state.readAt
      articles[index].readingProgress = state.readingProgress
    }
  }

  private static func faviconURL(for site: String) -> String? {
    guard var components = URLComponents(string: site) else { return nil }
    components.path = "/favicon.ico"
    components.query = nil
    components.fragment = nil
    return components.url?.absoluteString
  }

}

private struct RSSClient {
  func loadFeed(from requestedURL: URL) async throws -> RSSDocument {
    let (data, response) = try await fetch(requestedURL)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw RSSFeatureError.invalidResponse
    }

    if let document = RSSXMLFeedParser.parse(
      data: data,
      sourceURL: response.url ?? requestedURL
    ) {
      return document
    }
    if let discoveredURL = discoverFeedURL(in: data, baseURL: response.url ?? requestedURL) {
      let (feedData, feedResponse) = try await fetch(discoveredURL)
      guard let http = feedResponse as? HTTPURLResponse,
            (200..<300).contains(http.statusCode),
            let document = RSSXMLFeedParser.parse(
              data: feedData,
              sourceURL: feedResponse.url ?? discoveredURL
            )
      else { throw RSSFeatureError.unsupportedFeed }
      return document
    }
    throw RSSFeatureError.unsupportedFeed
  }

  private func fetch(_ url: URL) async throws -> (Data, URLResponse) {
    var request = URLRequest(url: url, timeoutInterval: 20)
    request.setValue(
      "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8",
      forHTTPHeaderField: "Accept"
    )
    request.setValue("TEMPORSS/1.0", forHTTPHeaderField: "User-Agent")
    let result = try await URLSession.shared.data(for: request)
    guard result.0.count <= 10 * 1024 * 1024 else { throw RSSFeatureError.invalidResponse }
    return result
  }

  private func discoverFeedURL(in data: Data, baseURL: URL) -> URL? {
    guard let html = String(data: data, encoding: .utf8) else { return nil }
    let tagPattern = #"<link\b[^>]*>"#
    guard let tagRegex = try? NSRegularExpression(pattern: tagPattern, options: [.caseInsensitive]) else {
      return nil
    }
    let range = NSRange(html.startIndex..., in: html)
    for match in tagRegex.matches(in: html, range: range) {
      guard let tagRange = Range(match.range, in: html) else { continue }
      let tag = String(html[tagRange])
      let lower = tag.lowercased()
      guard lower.contains("application/rss+xml") || lower.contains("application/atom+xml") else {
        continue
      }
      guard let hrefRegex = try? NSRegularExpression(
        pattern: #"href\s*=\s*["']([^"']+)["']"#,
        options: [.caseInsensitive]
      ) else { continue }
      let hrefRange = NSRange(tag.startIndex..., in: tag)
      guard let hrefMatch = hrefRegex.firstMatch(in: tag, range: hrefRange),
            let valueRange = Range(hrefMatch.range(at: 1), in: tag)
      else { continue }
      return URL(string: String(tag[valueRange]), relativeTo: baseURL)?.absoluteURL
    }
    return nil
  }
}

private final class RSSXMLFeedParser: NSObject, XMLParserDelegate {
  private struct Draft {
    var id = ""
    var title = ""
    var summary = ""
    var link = ""
    var author = ""
    var date = ""
    var content = ""
  }

  private let sourceURL: URL
  private var recognizedFeed = false
  private var feedTitle = ""
  private var siteURL: String?
  private var currentText = ""
  private var currentItem: Draft?
  private var items: [RSSParsedItem] = []

  private init(sourceURL: URL) {
    self.sourceURL = sourceURL
  }

  static func parse(data: Data, sourceURL: URL) -> RSSDocument? {
    let delegate = RSSXMLFeedParser(sourceURL: sourceURL)
    let parser = XMLParser(data: data)
    parser.delegate = delegate
    parser.shouldProcessNamespaces = false
    guard parser.parse(), delegate.recognizedFeed else { return nil }
    let title = delegate.feedTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    return RSSDocument(
      title: title.isEmpty ? (sourceURL.host ?? "RSS 订阅") : title,
      siteURL: delegate.siteURL,
      feedURL: sourceURL,
      items: delegate.items
    )
  }

  func parser(
    _ parser: XMLParser,
    didStartElement elementName: String,
    namespaceURI: String?,
    qualifiedName qName: String?,
    attributes attributeDict: [String: String] = [:]
  ) {
    let name = elementName.lowercased()
    currentText = ""
    if name == "rss" || name == "feed" || name.hasSuffix(":rdf") {
      recognizedFeed = true
    }
    if name == "item" || name == "entry" {
      currentItem = Draft()
    }
    if name == "link", currentItem != nil, let href = attributeDict["href"] {
      currentItem?.link = href
    } else if name == "link", currentItem == nil, let href = attributeDict["href"] {
      let relation = attributeDict["rel"]?.lowercased() ?? "alternate"
      let type = attributeDict["type"]?.lowercased() ?? "text/html"
      if relation == "alternate", type.contains("html") {
        siteURL = URL(string: href, relativeTo: sourceURL)?.absoluteURL.absoluteString
      }
    }
  }

  func parser(_ parser: XMLParser, foundCharacters string: String) {
    currentText += string
  }

  func parser(
    _ parser: XMLParser,
    didEndElement elementName: String,
    namespaceURI: String?,
    qualifiedName qName: String?
  ) {
    let name = elementName.lowercased()
    let value = currentText.trimmingCharacters(in: .whitespacesAndNewlines)

    if name == "item" || name == "entry" {
      if let item = currentItem { append(item) }
      currentItem = nil
      currentText = ""
      return
    }

    if currentItem != nil {
      switch name {
      case "title": currentItem?.title = value
      case "link": if currentItem?.link.isEmpty == true { currentItem?.link = value }
      case "guid", "id": currentItem?.id = value
      case "description", "summary", "content", "content:encoded":
        if !value.isEmpty {
          currentItem?.summary = value
          if name == "content" || name == "content:encoded" || currentItem?.content.isEmpty == true {
            currentItem?.content = value
          }
        }
      case "author", "dc:creator", "name":
        if !value.isEmpty { currentItem?.author = value }
      case "pubdate", "published", "updated", "dc:date":
        if !value.isEmpty { currentItem?.date = value }
      default: break
      }
    } else {
      if name == "title", feedTitle.isEmpty { feedTitle = value }
      if name == "link", siteURL == nil, !value.isEmpty {
        siteURL = URL(string: value, relativeTo: sourceURL)?.absoluteURL.absoluteString
      }
    }
    currentText = ""
  }

  private func append(_ draft: Draft) {
    let title = cleanText(draft.title)
    guard !title.isEmpty else { return }
    let resolvedLink = URL(string: draft.link, relativeTo: sourceURL)?.absoluteURL.absoluteString
      ?? draft.link
    let identity = [draft.id, resolvedLink, title].first { !$0.isEmpty } ?? UUID().uuidString
    items.append(RSSParsedItem(
      id: identity,
      title: title,
      summary: cleanText(draft.summary),
      link: resolvedLink,
      author: draft.author.isEmpty ? nil : cleanText(draft.author),
      publishedAt: RSSDateParser.parse(draft.date),
      content: cleanText(draft.content.isEmpty ? draft.summary : draft.content)
    ))
  }

  private func cleanText(_ value: String) -> String {
    let withoutTags = value.replacingOccurrences(
      of: "<[^>]+>",
      with: " ",
      options: .regularExpression
    )
    return withoutTags
      .replacingOccurrences(of: "&nbsp;", with: " ")
      .replacingOccurrences(of: "&amp;", with: "&")
      .replacingOccurrences(of: "&lt;", with: "<")
      .replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "\n", with: " ")
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

private enum RSSDateParser {
  private static let iso = ISO8601DateFormatter()
  private static let formats = [
    "EEE, dd MMM yyyy HH:mm:ss Z",
    "EEE, d MMM yyyy HH:mm:ss Z",
    "dd MMM yyyy HH:mm:ss Z",
    "yyyy-MM-dd'T'HH:mm:ssZ"
  ]

  static func parse(_ value: String) -> Date? {
    guard !value.isEmpty else { return nil }
    if let date = iso.date(from: value) { return date }
    for format in formats {
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "en_US_POSIX")
      formatter.dateFormat = format
      if let date = formatter.date(from: value) { return date }
    }
    return nil
  }
}

