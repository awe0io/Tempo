import Foundation

struct TempoAISuggestion: Codable, Identifiable, Hashable {
  var title: String
  var dayOffset: Int
  var id: String { "\(title)-\(dayOffset)" }
}

struct TempoAITaskPlan: Codable, Hashable {
  var summary: String
  var suggestions: [TempoAISuggestion]
}

/// A task read out of one sentence: "明天下午三点和老王开会，挺急的".
struct TempoAIParsedTask: Codable, Hashable {
  var title: String
  var dayOffset: Int?
  var priority: String?
  var notes: String?
}

/// A task as the daily brief sees it.
struct TempoAIBriefTask: Hashable {
  enum Status: String { case open, overdue, completed }
  var title: String
  var status: Status
}

enum TempoAIError: LocalizedError {
  case unavailable
  case invalidResponse
  case server(String)
  case serverOutdated

  var errorDescription: String? {
    switch self {
    case .unavailable: TempoL10n.string("请先在设置中完成 AI 助手配置。")
    case .invalidResponse: TempoL10n.string("AI 返回的内容无法识别。")
    case .server(let message): message
    case .serverOutdated: TempoL10n.string("同步服务器版本较旧，更新后才能使用这项 AI 功能。")
    }
  }
}

struct TempoAIClient {
  func summarize(
    title: String,
    content: String,
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> String {
    let body = AIRequest(
      mode: "rss_summary",
      title: title,
      content: content,
      goal: nil,
      tasks: nil,
      prompt: aiSettings.summaryPrompt
    )
    return try await perform(body, settings: settings, aiSettings: aiSettings).text
  }

  /// One or two sentences for the article list, shorter than the reader's
  /// summary. Uses the summary mode with its own instruction, which every
  /// sync server already understands.
  func listSummary(
    title: String,
    content: String,
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> String {
    let body = AIRequest(
      mode: "rss_summary",
      title: title,
      content: String(content.prefix(8_000)),
      goal: nil,
      tasks: nil,
      prompt: "用一句话、不超过 50 个汉字概括这篇文章最重要的信息。不要以「本文」「这篇文章」开头，不要换行。"
    )
    return try await perform(body, settings: settings, aiSettings: aiSettings).text
      .replacingOccurrences(of: "\n", with: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func parseTask(
    text: String,
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> TempoAIParsedTask {
    let sentence = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !sentence.isEmpty else { throw TempoAIError.invalidResponse }
    let body = AIRequest(
      mode: "task_parse",
      title: nil,
      content: String(sentence.prefix(500)),
      goal: nil,
      tasks: nil,
      prompt: nil,
      today: Self.today()
    )
    let raw = Self.unfenced(try await perform(body, settings: settings, aiSettings: aiSettings).text)
    guard let data = raw.data(using: .utf8),
          var task = try? JSONDecoder().decode(TempoAIParsedTask.self, from: data)
    else { throw TempoAIError.invalidResponse }
    task.title = task.title.trimmingCharacters(in: .whitespacesAndNewlines)
    if task.title.isEmpty { task.title = sentence }
    task.dayOffset = task.dayOffset.map { min(max($0, 0), 365) }
    if task.priority != "high" { task.priority = nil }
    task.notes = task.notes?.trimmingCharacters(in: .whitespacesAndNewlines)
    return task
  }

  func brief(
    tasks: [TempoAIBriefTask],
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> String {
    let body = AIRequest(
      mode: "daily_brief",
      title: nil,
      content: nil,
      goal: nil,
      tasks: tasks.prefix(200).map { AITaskInput(title: $0.title, scheduledAt: nil, status: $0.status.rawValue) },
      prompt: nil,
      today: Self.today()
    )
    return try await perform(body, settings: settings, aiSettings: aiSettings).text
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// The device's date, e.g. "2026-12-07 星期一", so "tomorrow" is the user's.
  static func today(_ date: Date = Date()) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_Hans")
    formatter.dateFormat = "yyyy-MM-dd EEEE"
    return formatter.string(from: date)
  }

  private static func unfenced(_ text: String) -> String {
    text
      .replacingOccurrences(of: "```json", with: "")
      .replacingOccurrences(of: "```", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func translate(
    segments: [String],
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> [String] {
    guard !segments.isEmpty else { return [] }
    var result: [String] = []
    result.reserveCapacity(segments.count)

    for batch in segments.translationBatches(maximumCount: 24, maximumCharacters: 7_000) {
      let data = try JSONEncoder().encode(batch)
      guard let content = String(data: data, encoding: .utf8) else {
        throw TempoAIError.invalidResponse
      }
      let body = AIRequest(
        mode: "rss_translation",
        title: nil,
        content: content,
        goal: nil,
        tasks: nil,
        prompt: nil
      )
      let raw = try await perform(body, settings: settings, aiSettings: aiSettings).text
        .replacingOccurrences(of: "```json", with: "")
        .replacingOccurrences(of: "```", with: "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
      guard let translatedData = raw.data(using: .utf8),
            let translated = try? JSONDecoder().decode([String].self, from: translatedData),
            translated.count == batch.count
      else { throw TempoAIError.invalidResponse }
      result.append(contentsOf: translated)
    }
    return result
  }

  func plan(
    goal: String,
    tasks: [TaskItem],
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> TempoAITaskPlan {
    let inputs = tasks.prefix(200).map {
      AITaskInput(title: $0.title, scheduledAt: $0.startAt?.ISO8601Format())
    }
    let body = AIRequest(
      mode: "task_plan",
      title: nil,
      content: nil,
      goal: goal,
      tasks: inputs,
      prompt: nil
    )
    let raw = try await perform(body, settings: settings, aiSettings: aiSettings).text
      .replacingOccurrences(of: "```json", with: "")
      .replacingOccurrences(of: "```", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard let data = raw.data(using: .utf8),
          let plan = try? JSONDecoder().decode(TempoAITaskPlan.self, from: data)
    else { throw TempoAIError.invalidResponse }
    return plan
  }

  func test(settings: SyncSettings, aiSettings: AISettings) async throws {
    guard aiSettings.validationMessage(syncSettings: settings) == nil else {
      throw TempoAIError.unavailable
    }
    let body = AIRequest(
      mode: "rss_summary",
      title: "连接测试",
      content: "请只回复：连接成功",
      goal: nil,
      tasks: nil,
      prompt: nil
    )
    let response = try await perform(body, settings: settings, aiSettings: aiSettings)
    guard !response.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw TempoAIError.invalidResponse
    }
  }

  private func perform(
    _ body: AIRequest,
    settings: SyncSettings,
    aiSettings: AISettings
  ) async throws -> AIResponse {
    guard aiSettings.validationMessage(syncSettings: settings) == nil else {
      throw TempoAIError.unavailable
    }
    switch aiSettings.mode {
    case .selfHosted:
      return try await performSelfHosted(body, settings: settings)
    case .openAI, .deepSeek, .compatible:
      return try await performCompatible(body, settings: aiSettings)
    }
  }

  private func performSelfHosted(_ body: AIRequest, settings: SyncSettings) async throws -> AIResponse {
    guard settings.isConfigured,
          var components = URLComponents(string: settings.normalizedServerURL)
    else { throw TempoAIError.unavailable }
    components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    components.path = "/" + [components.path, "/v1/ai"].map {
      $0.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }.filter { !$0.isEmpty }.joined(separator: "/")
    guard let url = components.url else { throw TempoAIError.unavailable }

    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 60
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer \(settings.token)", forHTTPHeaderField: "Authorization")
    request.httpBody = try JSONEncoder().encode(body)

    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw TempoAIError.invalidResponse }
    guard 200..<300 ~= http.statusCode else {
      if http.statusCode == 503 { throw TempoAIError.unavailable }
      // A server from before these modes rejects them, or the field they add.
      if http.statusCode == 400, AIRequest.newerModes.contains(body.mode) { throw TempoAIError.serverOutdated }
      throw TempoAIError.server(serverMessage(from: data))
    }
    guard let result = try? JSONDecoder().decode(AIResponse.self, from: data) else {
      throw TempoAIError.invalidResponse
    }
    return result
  }

  private func performCompatible(_ body: AIRequest, settings: AISettings) async throws -> AIResponse {
    guard let url = URL(string: settings.normalizedBaseURL) else {
      throw TempoAIError.unavailable
    }
    let payload = ChatCompletionRequest(
      model: settings.model.trimmingCharacters(in: .whitespacesAndNewlines),
      messages: [
        ChatMessage(role: "system", content: body.systemPrompt),
        ChatMessage(role: "user", content: body.userPrompt),
      ],
      temperature: 0.2
    )
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 60
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue(
      "Bearer \(settings.apiKey.trimmingCharacters(in: .whitespacesAndNewlines))",
      forHTTPHeaderField: "Authorization"
    )
    request.httpBody = try JSONEncoder().encode(payload)

    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw TempoAIError.invalidResponse }
    guard 200..<300 ~= http.statusCode else {
      throw TempoAIError.server(serverMessage(from: data))
    }
    guard let result = try? JSONDecoder().decode(ChatCompletionResponse.self, from: data),
          let content = result.choices.first?.message.content,
          !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { throw TempoAIError.invalidResponse }
    return AIResponse(text: content)
  }

  private func serverMessage(from data: Data) -> String {
    if let envelope = try? JSONDecoder().decode(ChatErrorEnvelope.self, from: data),
       !envelope.error.message.isEmpty {
      return String(envelope.error.message.prefix(180))
    }
    return String((String(data: data, encoding: .utf8) ?? "AI 请求失败").prefix(180))
  }
}

private struct AIRequest: Encodable {
  /// Modes a sync server only knows from v1.0.3 on.
  static let newerModes: Set<String> = ["task_parse", "daily_brief"]

  var mode: String
  var title: String?
  var content: String?
  var goal: String?
  var tasks: [AITaskInput]?
  var prompt: String?
  /// Left out of the JSON when nil, so older servers never see the field.
  var today: String? = nil

  // task_parse and daily_brief match services/sync/internal/httpapi/ai.go.
  var systemPrompt: String {
    switch mode {
    case "task_parse":
      return "你把一句话整理成一条待办。只输出合法 JSON，不要 Markdown，不要解释。"
    case "daily_brief":
      return "你是克制的中文日程助手。只根据给出的任务说话，不编造任务。输出纯文本，不用 Markdown。"
    case "task_plan":
      return "你是简洁的中文任务规划助手。只输出合法 JSON，不要 Markdown。"
    case "rss_translation":
      return "你是专业翻译器。把输入 JSON 字符串数组逐项翻译成自然、准确的简体中文。保持数组数量和顺序完全一致，只输出合法 JSON 数组，不要解释，不要 Markdown。"
    default:
      return "你是简洁准确的中文阅读助手。保留关键事实，不要套话。"
    }
  }

  var userPrompt: String {
    switch mode {
    case "task_parse":
      return """
      今天是 \(today ?? TempoAIClient.today())。
      用户输入：\(content ?? "")

      严格返回 {"title":"简洁的任务名","dayOffset":null,"priority":null,"notes":""}。
      - title：去掉日期和语气词，保留时间点、人和事，如「15:00 和老王开会」。
      - dayOffset：提到日期时为距今天的天数（今天 0，明天 1，下周一按今天推算），没提到为 null，范围 0 到 365。
      - priority：提到紧急、重要、尽快时为 "high"，否则 null。
      - notes：放不进标题的补充信息，没有就为空字符串。
      """
    case "daily_brief":
      let labels = ["overdue": "已逾期", "completed": "已完成"]
      let list = (tasks ?? []).map { "- [\(labels[$0.status ?? ""] ?? "待办")] \($0.title)" }.joined(separator: "\n")
      return """
      今天是 \(today ?? TempoAIClient.today())。今天的任务：
      \(list.isEmpty ? "（今天没有任务）" : list)

      用两句话、不超过 90 个汉字写今日简报：先说今天的整体情况（几件待办、有没有逾期），再建议先做哪一件以及原因。没有任务时给一句轻松的建议。
      """
    case "task_plan":
      let existing = (tasks ?? []).map { task in
        task.scheduledAt.map { "- \(task.title)（\($0)）" } ?? "- \(task.title)"
      }.joined(separator: "\n")
      return """
      目标：\(goal ?? "整理近期任务")
      现有任务：
      \(existing.isEmpty ? "无" : existing)

      请给出可执行安排，严格返回：
      {"summary":"一句话建议","suggestions":[{"title":"任务名","dayOffset":0}]}
      dayOffset 从今天起计算，控制在 0 到 30，最多 8 项。
      """
    case "rss_translation":
      return "待翻译 JSON 数组：\n\(content ?? "[]")"
    default:
      let instruction = prompt?.trimmingCharacters(in: .whitespacesAndNewlines)
      let summaryInstruction = instruction?.isEmpty == false
        ? instruction!
        : "请用三段输出：一句话结论；3 个关键点；值得采取的一个行动。总计不超过 260 个汉字。"
      return """
      标题：\(title ?? "")
      正文：
      \(String((content ?? "").prefix(18_000)))

      摘要要求：\(summaryInstruction)
      """
    }
  }
}

private extension Array where Element == String {
  func translationBatches(maximumCount: Int, maximumCharacters: Int) -> [[String]] {
    var batches: [[String]] = []
    var batch: [String] = []
    var characterCount = 0
    for segment in self {
      if !batch.isEmpty,
         batch.count >= maximumCount || characterCount + segment.count > maximumCharacters {
        batches.append(batch)
        batch = []
        characterCount = 0
      }
      batch.append(segment)
      characterCount += segment.count
    }
    if !batch.isEmpty { batches.append(batch) }
    return batches
  }
}

private struct AITaskInput: Encodable {
  var title: String
  var scheduledAt: String?
  var status: String? = nil
}

private struct AIResponse: Decodable {
  var text: String
}

private struct ChatCompletionRequest: Encodable {
  var model: String
  var messages: [ChatMessage]
  var temperature: Double
}

private struct ChatMessage: Codable {
  var role: String
  var content: String
}

private struct ChatCompletionResponse: Decodable {
  struct Choice: Decodable { var message: ChatMessage }
  var choices: [Choice]
}

private struct ChatErrorEnvelope: Decodable {
  struct APIError: Decodable { var message: String }
  var error: APIError
}
