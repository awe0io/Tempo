import SwiftUI
import UIKit

/// Today's title and its month, drawn by the shell: a capsule of Liquid
/// Glass naming the chosen day that, tapped, morphs into a pane holding the
/// month, over the page. Before iOS 26 the capsule and pane are material and
/// the pane grows out of the title instead of morphing.
///
/// The glass and what it holds move separately. The glass morphs on the
/// panel spring; the month inside fades in a beat behind it and leaves at
/// once on folding, so the days never sit outside a pane still growing
/// or shrinking. The month's title sits where the day's title was, so the
/// words change in place while the pane grows down from them.
///
/// The chosen day lives here; the runtime follows it through the
/// `selectDate` command.
struct TodayCalendarControl: View {
  @Binding var selected: Date
  @Binding var expanded: Bool

  @EnvironmentObject private var store: AppStore
  @AppStorage(TempoPreferenceKey.weekStartsMonday) private var mondayFirst = true
  @AppStorage(TempoPreferenceKey.showFestivals) private var showFestivals = true
  @AppStorage(TempoPreferenceKey.showTaskIndicators) private var showTaskIndicators = true
  @Namespace private var glass
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The first day of the month on show.
  @State private var month = TodayCalendarControl.firstOfMonth(.now)
  @State private var pageEdge: Edge = .trailing
  /// Whether the pane is there at all. It trails `expanded` on folding,
  /// so the days can leave before the glass shrinks around them: a view
  /// being removed keeps the state it had, so they could not fade after.
  @State private var showsPane = false
  /// Whether the weeks inside the pane are shown; trails `expanded`.
  @State private var revealed = false

  /// Starts in the state it is given, so a calendar open from the start
  /// (the screenshots) never draws one frame of empty glass.
  init(selected: Binding<Date>, expanded: Binding<Bool>) {
    _selected = selected
    _expanded = expanded
    _month = State(initialValue: Self.firstOfMonth(selected.wrappedValue))
    _showsPane = State(initialValue: expanded.wrappedValue)
    _revealed = State(initialValue: expanded.wrappedValue)
  }

  var body: some View {
    Group {
      if #available(iOS 26.0, *) {
        GlassEffectContainer {
          ZStack(alignment: .top) {
            if showsPane {
              pane
                // A little of the card colour keeps the days legible over a
                // busy list; it is still the system's glass.
                .glassEffect(.regular.tint(TempoPalette.surface.opacity(0.42)), in: .rect(cornerRadius: paneRadius))
                .glassEffectID(reduceMotion ? "pane" : "calendar", in: glass)
                .padding(.horizontal, 8)
                .transition(.opacity)
            } else {
              // Under Reduce Motion the capsule and pane cross-fade instead
              // of one morphing into the other.
              capsule
                .glassEffect(.regular.interactive(), in: .capsule)
                .glassEffectID(reduceMotion ? "capsule" : "calendar", in: glass)
                .transition(.opacity)
            }
          }
        }
      } else {
        ZStack(alignment: .top) {
          if showsPane {
            pane
              .background(.regularMaterial, in: RoundedRectangle(cornerRadius: paneRadius, style: .continuous))
              .overlay {
                RoundedRectangle(cornerRadius: paneRadius, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5)
              }
              .shadow(color: .black.opacity(0.14), radius: 18, y: 8)
              .padding(.horizontal, 8)
              .transition(reduceMotion ? .opacity : .scale(scale: 0.9, anchor: .top).combined(with: .opacity))
          } else {
            capsule
              .background(.ultraThinMaterial, in: Capsule())
              .shadow(color: .black.opacity(0.08), radius: 8, y: 2)
              .transition(.opacity)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .top)
    // However it was opened or folded, from here or by the host: the glass
    // grows and the weeks follow it in; on folding the weeks start fading
    // and the glass starts shrinking together.
    //
    // The pane goes one run-loop turn after the fade starts, not when it
    // ends: a view being removed keeps the state it had, but an animation
    // already running on it carries on. Waiting for the whole fade held the
    // glass still while the dim and the top buttons were already moving,
    // which read as a stall.
    .onChange(of: expanded) { _, open in
      if open {
        withTempoAnimation(TempoMotion.panel) { showsPane = true }
        withTempoAnimation(TempoMotion.reveal) { revealed = true }
      } else {
        withTempoAnimation(TempoMotion.conceal) { revealed = false }
        DispatchQueue.main.async {
          // Opened again in the meantime: keep the pane.
          guard !expanded else { return }
          withTempoAnimation(TempoMotion.panel) { showsPane = false }
        }
      }
    }
    .onAppear {
      month = Self.firstOfMonth(selected)
      showsPane = expanded
      revealed = expanded
    }
  }

  // MARK: Folded

  private var capsule: some View {
    Button(action: toggle) {
      HStack(spacing: 5) {
        Text(dayTitle)
          .font(.system(size: 17, weight: .semibold))
          .lineLimit(1)
        Image(systemName: "chevron.down")
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(TempoPalette.quiet)
      }
      .foregroundStyle(TempoPalette.ink)
      .padding(.horizontal, 16)
      .frame(height: capsuleHeight)
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(dayAccessibilityLabel)
    .accessibilityHint(TempoL10n.string("展开日历"))
    .accessibilityAddTraits(.isHeader)
  }

  // MARK: Open

  private var pane: some View {
    VStack(spacing: 0) {
      // The title stays put and only changes its words; the weeks under it
      // come and go with the glass.
      paneHeader
      VStack(spacing: 0) {
        weekdayRow
        grid
          .id(month)
          .transition(reduceMotion ? .opacity : .push(from: pageEdge))
          .clipped()
          .contentShape(Rectangle())
          .gesture(pageGesture)
      }
      // Opacity and scale only: a blur over a month of buttons on top of
      // the glass costs frames while the glass is morphing.
      .opacity(revealed ? 1 : 0)
      .scaleEffect(revealed || reduceMotion ? 1 : 0.94, anchor: .top)
    }
    .padding(.horizontal, 8)
    .padding(.bottom, 10)
    .frame(maxWidth: .infinity)
    // As tall as its weeks, never as tall as the screen.
    .fixedSize(horizontal: false, vertical: true)
    .contentShape(Rectangle())
    .gesture(foldGesture)
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
  }

  private var paneHeader: some View {
    HStack(spacing: 0) {
      pageButton("chevron.left", label: "上个月") { turnPage(-1) }
      Spacer(minLength: 0)
      Button(action: toggle) {
        HStack(spacing: 5) {
          Text(monthTitle)
            .font(.system(size: 17, weight: .semibold))
            .monospacedDigit()
          Image(systemName: "chevron.up")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(TempoPalette.quiet)
        }
        .foregroundStyle(TempoPalette.ink)
        // 44pt to tap, standing out of the 40pt row like the arrows do.
        .frame(minWidth: 120, minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(monthTitle)
      .accessibilityHint(TempoL10n.string("收起日历"))
      Spacer(minLength: 0)
      pageButton("chevron.right", label: "下个月") { turnPage(1) }
    }
    // The capsule's height, so the month's title sits on the day's.
    .frame(height: capsuleHeight)
    .padding(.bottom, 8)
  }

  private func pageButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(TempoPalette.accent)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(TempoL10n.string(label))
  }

  private var weekdayRow: some View {
    HStack(spacing: 0) {
      ForEach(Array(weekdaySymbols.enumerated()), id: \.offset) { _, symbol in
        Text(symbol)
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(TempoPalette.quiet)
          .frame(maxWidth: .infinity)
      }
    }
    .frame(height: 24)
    .accessibilityHidden(true)
  }

  /// Only the weeks the month needs, with the days of other months left blank.
  private var grid: some View {
    let days = monthDays
    let marked = markedDays
    return VStack(spacing: 0) {
      ForEach(0..<(days.count / 7), id: \.self) { row in
        HStack(spacing: 0) {
          ForEach(0..<7, id: \.self) { column in
            if let date = days[row * 7 + column] {
              dayCell(date, marked: marked.contains(Self.key(date)))
            } else {
              // Fixed height: a bare Color.clear would take all the height on offer.
              Color.clear.frame(maxWidth: .infinity).frame(height: rowHeight)
            }
          }
        }
      }
    }
  }

  private func dayCell(_ date: Date, marked: Bool) -> some View {
    let calendar = Calendar.current
    let isSelected = calendar.isDate(date, inSameDayAs: selected)
    let isToday = calendar.isDateInToday(date)
    let festival = festivalsShown ? TempoFestivalCalendar.title(for: date) : nil
    return Button {
      TempoFeedback.selection()
      selected = date
      setExpanded(false)
    } label: {
      VStack(spacing: 1) {
        Text("\(calendar.component(.day, from: date))")
          .font(.system(size: 15, weight: isToday || isSelected ? .semibold : .medium))
          .monospacedDigit()
          .foregroundStyle(isSelected ? Color.white : isToday ? TempoPalette.accent : TempoPalette.ink)
          .frame(width: 30, height: 30)
          .background {
            if isSelected { Circle().fill(TempoPalette.accentFill) }
          }
        // A ZStack, not a Group: an empty Group drops the frame, and days
        // without a mark would then sit lower than the days with one.
        // A festival day keeps its task dot, in front of the name.
        ZStack {
          HStack(spacing: 2) {
            if marked {
              Circle()
                .fill(isSelected ? TempoPalette.accent : TempoPalette.quiet)
                .frame(width: 4, height: 4)
            }
            if let festival {
              Text(festival)
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(TempoPalette.quiet)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            }
          }
          .padding(.horizontal, 2)
        }
        .frame(height: 11)
      }
      .frame(maxWidth: .infinity)
      .frame(height: rowHeight)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(cellAccessibilityLabel(date, marked: marked, festival: festival))
    .accessibilityAddTraits(isSelected ? .isSelected : [])
  }

  // MARK: Gestures

  /// Sideways pages the month.
  private var pageGesture: some Gesture {
    DragGesture(minimumDistance: 16)
      .onEnded { value in
        let dx = value.translation.width
        guard abs(dx) > abs(value.translation.height) * 1.2 else { return }
        if dx < -44 || value.predictedEndTranslation.width < -120 { turnPage(1) }
        else if dx > 44 || value.predictedEndTranslation.width > 120 { turnPage(-1) }
      }
  }

  /// Pushing the pane up folds it back into the title.
  private var foldGesture: some Gesture {
    DragGesture(minimumDistance: 16)
      .onEnded { value in
        let dy = value.translation.height
        guard abs(dy) > abs(value.translation.width) else { return }
        if dy < -36 || value.predictedEndTranslation.height < -100 { setExpanded(false) }
      }
  }

  private func turnPage(_ direction: Int) {
    guard let next = Calendar.current.date(byAdding: .month, value: direction, to: month) else { return }
    TempoFeedback.selection()
    pageEdge = direction > 0 ? .trailing : .leading
    withTempoAnimation(TempoMotion.page) { month = next }
  }

  private func toggle() {
    TempoFeedback.impact()
    setExpanded(!expanded)
  }

  private func setExpanded(_ open: Bool) {
    // Back to the chosen day's month before the pane exists, so the grid
    // does not page while the pane is still growing.
    if open { month = Self.firstOfMonth(selected) }
    withTempoAnimation(TempoMotion.panel) { expanded = open }
  }

  // MARK: Data

  /// The month's days in grid order, `nil` where a cell belongs to another month.
  private var monthDays: [Date?] {
    let calendar = Calendar.current
    guard let range = calendar.range(of: .day, in: .month, for: month) else { return [] }
    let weekday = calendar.component(.weekday, from: month) // 1 = Sunday
    let lead = mondayFirst ? (weekday + 5) % 7 : weekday - 1
    var days: [Date?] = Array(repeating: nil, count: lead)
    for day in range {
      days.append(calendar.date(byAdding: .day, value: day - 1, to: month))
    }
    while days.count % 7 != 0 { days.append(nil) }
    return days
  }

  /// Days with an open task starting or due, as the runtime marks them.
  private var markedDays: Set<String> {
    guard showTaskIndicators else { return [] }
    var keys = Set<String>()
    for task in store.tasks where task.isOpen {
      for date in [task.startAt, task.deadlineAt].compactMap({ $0 }) { keys.insert(Self.key(date)) }
    }
    return keys
  }

  private var festivalsShown: Bool {
    showFestivals && (Locale.preferredLanguages.first ?? "").hasPrefix("zh")
  }

  private var weekdaySymbols: [String] {
    let calendar = Calendar.current
    let symbols = calendar.veryShortStandaloneWeekdaySymbols
    return mondayFirst ? Array(symbols[1...]) + [symbols[0]] : symbols
  }

  private var dayTitle: String {
    let calendar = Calendar.current
    if calendar.isDateInToday(selected) { return TempoL10n.string("今天") }
    if calendar.isDateInYesterday(selected) { return TempoL10n.string("昨天") }
    if calendar.isDateInTomorrow(selected) { return TempoL10n.string("明天") }
    return Self.formatted(selected, template: "MMMdEEE")
  }

  private var dayAccessibilityLabel: String {
    let full = Self.formatted(selected, template: "MMMMdEEEE")
    let title = dayTitle
    return title == Self.formatted(selected, template: "MMMdEEE") ? full : "\(title)，\(full)"
  }

  private var monthTitle: String { Self.formatted(month, template: "yMMMM") }

  private func cellAccessibilityLabel(_ date: Date, marked: Bool, festival: String?) -> String {
    var parts = [Self.formatted(date, template: "MMMMdEEEE")]
    if let festival { parts.append(festival) }
    if marked { parts.append(TempoL10n.string("有任务")) }
    return parts.joined(separator: "，")
  }

  /// The bridge's day key is always Gregorian, in the local time zone: the
  /// runtime parses it as a JavaScript date, so a Buddhist or Japanese system
  /// calendar must not change the year it names.
  static func key(_ date: Date) -> String {
    var gregorian = Calendar(identifier: .gregorian)
    gregorian.timeZone = .current
    let parts = gregorian.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  static func firstOfMonth(_ date: Date) -> Date {
    let calendar = Calendar.current
    return calendar.date(from: calendar.dateComponents([.year, .month], from: date)) ?? date
  }

  /// One formatter per template and locale: the grid labels every day of
  /// the month on each render, and a formatter is slow to make.
  @MainActor private static var formatters: [String: DateFormatter] = [:]

  @MainActor private static func formatted(_ date: Date, template: String) -> String {
    let locale = Locale.current
    let key = "\(locale.identifier)|\(template)"
    if let formatter = formatters[key] { return formatter.string(from: date) }
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.setLocalizedDateFormatFromTemplate(template)
    formatters[key] = formatter
    return formatter.string(from: date)
  }
}

private let capsuleHeight: CGFloat = 40
private let paneRadius: CGFloat = 26
private let rowHeight: CGFloat = 46
