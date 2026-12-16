import Foundation

struct SyncEnvelope: Encodable {
  let deviceId: String
  let tasks: [TaskItem]
  let pomodoro: PomodoroState?
  let rss: RSSSyncState?
}

struct SyncResponse: Decodable {
  let tasks: [TaskItem]
  let pomodoro: PomodoroState?
  let rss: RSSSyncState?
  let serverTime: Date
  let revision: UInt64?
  /// Names the server's data history; a different ID means it was restored or
  /// replaced. Missing on servers older than the store ID.
  let storeId: String?
  /// "shared" when this device still syncs with the server's SYNC_TOKEN;
  /// "device" for its own credential. Missing on older servers.
  let credential: String?
}

struct SyncChange: Decodable {
  let revision: UInt64
  let changed: Bool
  let storeId: String?
}

enum SyncClientError: LocalizedError {
  case invalidConfiguration(String)
  case invalidResponse
  case server(Int, String)
  /// The server rejected timestamps from this device's clock as too far in the
  /// future. `serverTime` comes from the response's `Date` header so the caller
  /// can recalibrate and re-stamp its pending changes.
  case clockAhead(serverTime: Date)

  var errorDescription: String? {
    switch self {
    case .invalidConfiguration(let message): message
    case .invalidResponse: "服务器返回了无法识别的数据"
    case .server(let code, let message): "\(message)（HTTP \(code)）"
    case .clockAhead: "本机时间比服务器快，正在校准后重试"
    }
  }
}

struct SyncClient {
  /// How long `/v1/changes` may hold a request open before answering "no change".
  /// The long-poll session must outlast it, or every idle wait ends in a timeout.
  static let serverLongPollSeconds: TimeInterval = 25

  private let session: URLSession
  private let longPollSession: URLSession

  init() {
    let configuration = URLSessionConfiguration.default
    configuration.timeoutIntervalForRequest = 15
    configuration.timeoutIntervalForResource = 30
    configuration.waitsForConnectivity = true
    configuration.httpMaximumConnectionsPerHost = 2
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    session = URLSession(configuration: configuration)

    let longPoll = URLSessionConfiguration.default
    longPoll.timeoutIntervalForRequest = Self.serverLongPollSeconds + 15
    longPoll.timeoutIntervalForResource = Self.serverLongPollSeconds + 20
    longPoll.waitsForConnectivity = false
    longPoll.httpMaximumConnectionsPerHost = 1
    longPoll.requestCachePolicy = .reloadIgnoringLocalCacheData
    longPollSession = URLSession(configuration: longPoll)
  }

  func testConnection(settings: SyncSettings) async throws {
    try requireConfigured(settings)
    _ = try await request(path: "/health", settings: settings, authenticated: false)
    _ = try await request(path: "/v1/ping", settings: settings, authenticated: true)
  }

  func sync(
    settings: SyncSettings,
    tasks: [TaskItem],
    pomodoro: PomodoroState?,
    rss: RSSSyncState? = nil
  ) async throws -> SyncResponse {
    try requireConfigured(settings)
    var request = try makeRequest(path: "/v1/sync", settings: settings, authenticated: true)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try TempoCoding.encoder.encode(
      SyncEnvelope(deviceId: settings.deviceName, tasks: tasks, pomodoro: pomodoro, rss: rss)
    )
    let data = try await perform(request)
    do {
      return try TempoCoding.decoder.decode(SyncResponse.self, from: data)
    } catch {
      throw SyncClientError.invalidResponse
    }
  }

  func waitForChanges(
    settings: SyncSettings,
    since: UInt64,
    storeID: String?
  ) async throws -> SyncChange {
    try requireConfigured(settings)
    var queryItems = [URLQueryItem(name: "since", value: String(since))]
    if let storeID {
      // The server answers at once when this is not its current store.
      queryItems.append(URLQueryItem(name: "store", value: storeID))
    }
    let request = try makeRequest(
      path: "/v1/changes",
      settings: settings,
      authenticated: true,
      queryItems: queryItems
    )
    // One attempt only: the caller's change feed owns retry and backoff, and a
    // long poll must not stack the short-request retries on top of it.
    let data = try await performOnce(request, session: longPollSession)
    do {
      return try TempoCoding.decoder.decode(SyncChange.self, from: data)
    } catch {
      throw SyncClientError.invalidResponse
    }
  }

  /// Exchanges the shared SYNC_TOKEN this device holds for a credential of
  /// its own, which the server can revoke alone. `key` stays the same for
  /// this installation, so the retries below, or a retry after a relaunch,
  /// get the same credential back instead of leaving extra ones on the
  /// server. Returns nil on servers without per-device credentials.
  func registerDevice(settings: SyncSettings, key: String) async throws -> String? {
    try requireConfigured(settings)
    var request = try makeRequest(path: "/v1/devices/register", settings: settings, authenticated: true)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(["name": settings.deviceName, "key": key])
    let data: Data
    do {
      data = try await perform(request)
    } catch SyncClientError.server(404, _) {
      return nil
    }
    guard let result = try? JSONDecoder().decode([String: String].self, from: data),
          let token = result["token"],
          token.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
      throw SyncClientError.invalidResponse
    }
    return token
  }

  /// Asks which of these ids the server deleted and then purged, with the
  /// tombstone's updatedAt. Returns nil when the server predates purging (it
  /// then never purges, so every id it lacks was lost, not deleted).
  func purgedTombstones(settings: SyncSettings, ids: [String]) async throws -> [String: Date]? {
    try requireConfigured(settings)
    struct Query: Encodable { let ids: [String] }
    struct Answer: Decodable {
      struct Item: Decodable { let id: String; let updatedAt: Date }
      let purged: [Item]
    }
    var request = try makeRequest(path: "/v1/tasks/purged", settings: settings, authenticated: true)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(Query(ids: ids))
    let data: Data
    do {
      data = try await perform(request)
    } catch SyncClientError.server(404, _) {
      return nil
    }
    guard let answer = try? TempoCoding.decoder.decode(Answer.self, from: data) else {
      throw SyncClientError.invalidResponse
    }
    return Dictionary(answer.purged.map { ($0.id, $0.updatedAt) }, uniquingKeysWith: max)
  }

  private func request(
    path: String,
    settings: SyncSettings,
    authenticated: Bool
  ) async throws -> Data {
    try await perform(makeRequest(path: path, settings: settings, authenticated: authenticated))
  }

  private func makeRequest(
    path: String,
    settings: SyncSettings,
    authenticated: Bool,
    queryItems: [URLQueryItem] = []
  ) throws -> URLRequest {
    guard var components = URLComponents(string: settings.normalizedServerURL) else {
      throw SyncClientError.invalidConfiguration("服务器地址格式不正确")
    }
    components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    components.path = "/" + [components.path, path].map {
      $0.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }.filter { !$0.isEmpty }.joined(separator: "/")
    components.queryItems = queryItems.isEmpty ? nil : queryItems
    guard let url = components.url else {
      throw SyncClientError.invalidConfiguration("服务器地址格式不正确")
    }
    var request = URLRequest(url: url)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if authenticated {
      request.setValue("Bearer \(settings.token)", forHTTPHeaderField: "Authorization")
    }
    return request
  }

  private func performOnce(_ request: URLRequest, session: URLSession) async throws -> Data {
    let (data, response) = try await session.data(for: request)
    return try checked(data: data, response: response)
  }

  private func checked(data: Data, response: URLResponse) throws -> Data {
    guard let response = response as? HTTPURLResponse else {
      throw SyncClientError.invalidResponse
    }
    if 200..<300 ~= response.statusCode { return data }
    if response.statusCode == 401 || response.statusCode == 403 {
      switch Self.errorCode(in: data) {
      case "device_revoked":
        throw SyncClientError.server(response.statusCode, "这台设备已在服务器上停用，请重新扫码配对")
      case "shared_token_disabled":
        throw SyncClientError.server(response.statusCode, "服务器已停用共享同步密钥，请重新扫码配对")
      default:
        throw SyncClientError.server(response.statusCode, "同步密钥无效或无权限")
      }
    }
    if response.statusCode == 400,
       Self.errorCode(in: data) == "future_updated_at",
       let header = response.value(forHTTPHeaderField: "Date"),
       let serverTime = Self.httpDate(header) {
      throw SyncClientError.clockAhead(serverTime: serverTime)
    }
    let body = String(data: data, encoding: .utf8)?.prefix(160) ?? ""
    let message = body.isEmpty ? "服务器请求失败" : String(body)
    throw SyncClientError.server(response.statusCode, message)
  }

  private func perform(_ request: URLRequest) async throws -> Data {
    var lastError: Error = SyncClientError.invalidResponse
    for attempt in 0..<3 {
      do {
        let (data, response) = try await session.data(for: request)
        return try checked(data: data, response: response)
      } catch is CancellationError {
        throw CancellationError()
      } catch {
        if let syncError = error as? SyncClientError {
          switch syncError {
          case .server(let code, _) where code < 500 && code != 429:
            throw error
          case .clockAhead, .invalidConfiguration:
            throw error
          default:
            break
          }
        }
        guard attempt < 2 else { throw error }
        lastError = error
      }
      try await Task.sleep(for: .milliseconds(attempt == 0 ? 250 : 700))
    }
    throw lastError
  }

  private static func errorCode(in data: Data) -> String? {
    struct Envelope: Decodable {
      struct Detail: Decodable { let code: String }
      let error: Detail
    }
    return (try? JSONDecoder().decode(Envelope.self, from: data))?.error.code
  }

  private static let httpDateFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "GMT")
    formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
    return formatter
  }()

  static func httpDate(_ value: String) -> Date? {
    httpDateFormatter.date(from: value)
  }

  private func requireConfigured(_ settings: SyncSettings) throws {
    if let message = settings.validationMessage {
      throw SyncClientError.invalidConfiguration(message)
    }
  }
}
