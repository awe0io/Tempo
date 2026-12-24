import SwiftUI

enum TempoPalette {
  // The launch screen and native shell share the same base grouped canvas.
  // Keep the React Native surface tokens in sync with these iOS values.
  static let background = Color("TempoLaunchBackground")
  static let surface = Color.adaptive(lightHex: 0xFFFFFF, darkHex: 0x1C1C1E)
  static let tabInk = UIColor { traits in
    UIColor(hex: traits.userInterfaceStyle == .dark ? 0xE4E4E4 : 0x0B0B0B)
  }
  static let ink = Color(tabInk)
  static let quiet = Color.adaptive(lightHex: 0x535353, darkHex: 0xA5A5A5)
  // iOS system blue, matching the React Native accent.
  static let accent = Color(uiColor: .systemBlue)
  static let accentFill = Color(uiColor: .systemBlue)
  /// Selected tab: system blue, as in Music, TV and Phone.
  static let tabSelected = UIColor.systemBlue
  static let danger = Color.adaptive(
    lightHex: 0xFF3B30,
    darkHex: 0xFF453A
  )
}

extension Color {
  static func adaptive(
    lightHex: UInt32,
    darkHex: UInt32
  ) -> Color {
    Color(UIColor { traits in
      UIColor(hex: traits.userInterfaceStyle == .dark ? darkHex : lightHex)
    })
  }
}

private extension UIColor {
  convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: 1
    )
  }
}

extension View {
  /// The label of two stacked choices: the main one filled, the other tinted,
  /// both the same size so only the color says which comes first.
  func tempoChoiceLabel() -> some View {
    font(.body.weight(.semibold)).frame(minWidth: 188, minHeight: 30)
  }

  @ViewBuilder
  func tempoFloatingSurface() -> some View {
    if #available(iOS 26.0, *) {
      self.glassEffect(.regular.interactive(), in: .circle)
    } else {
      self.background(.ultraThinMaterial, in: Circle())
    }
  }

  @ViewBuilder
  func tempoSearchSurface() -> some View {
    if #available(iOS 26.0, *) {
      self.glassEffect(.regular.interactive(), in: .capsule)
    } else {
      self.background(.ultraThinMaterial, in: Capsule())
    }
  }
}

/// How the shell moves, by role, matching the runtime's `motion.ts`. Under
/// Reduce Motion every one becomes a short ease with no bounce or travel.
enum TempoMotion {
  /// Top controls changing shape: the search field opening, buttons fading.
  static let chrome = Animation.smooth(duration: 0.28, extraBounce: 0)
  /// A panel opening or folding: Today's calendar.
  static let panel = Animation.bouncy(duration: 0.42, extraBounce: 0.04)
  /// A panel's content arriving, a beat behind the panel itself.
  static let reveal = Animation.smooth(duration: 0.3).delay(0.06)
  /// A panel's content leaving, as the panel starts folding around it.
  static let conceal = Animation.easeOut(duration: 0.12)
  /// Paging within a panel: the calendar's months.
  static let page = Animation.snappy(duration: 0.28)
  /// What replaces any of them when the system asks for less motion.
  static let reduced = Animation.easeOut(duration: 0.2)

  static var reducesMotion: Bool { UIAccessibility.isReduceMotionEnabled }

  static func adapted(_ animation: Animation) -> Animation {
    reducesMotion ? reduced : animation
  }
}

/// `withAnimation`, giving way to Reduce Motion.
@discardableResult
func withTempoAnimation<Result>(_ animation: Animation, _ body: () throws -> Result) rethrows -> Result {
  try withAnimation(TempoMotion.adapted(animation), body)
}
