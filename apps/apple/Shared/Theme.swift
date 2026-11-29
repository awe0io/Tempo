import SwiftUI

enum TempoPalette {
  #if os(iOS)
  // The launch screen and native shell share the same base grouped canvas.
  // Keep the React Native surface tokens in sync with these iOS values.
  static let background = Color("TempoLaunchBackground")
  static let secondaryBackground = background
  static let surface = Color.adaptive(lightHex: 0xF6F6F6, darkHex: 0x191919)
  static let elevatedSurface = Color.adaptive(lightHex: 0xFCFCFC, darkHex: 0x232323)
  static let separator = Color.adaptive(lightHex: 0xCDCDCD, darkHex: 0x383838)
  static let tabInk = UIColor { traits in
    UIColor(hex: traits.userInterfaceStyle == .dark ? 0xE4E4E4 : 0x0B0B0B)
  }
  static let ink = Color(tabInk)
  static let quiet = Color.adaptive(lightHex: 0x535353, darkHex: 0xA5A5A5)
  static let faint = Color.adaptive(lightHex: 0x5C5C5C, darkHex: 0x969696)
  static let accent = Color.adaptive(lightHex: 0x2B3B79, darkHex: 0xAAB7F2)
  static let accentFill = Color.adaptive(lightHex: 0x2B3B79, darkHex: 0x2B3B79)
  static let onAccent = Color.adaptive(lightHex: 0xE4E4E4, darkHex: 0xE4E4E4)
  static let selected = Color.adaptive(lightHex: 0xD7DDF0, darkHex: 0x222A45)
  #else
  static let background = Color.adaptive(lightHex: 0xF3F4F5, darkHex: 0x0B0B0B)
  static let secondaryBackground = Color.adaptive(lightHex: 0xF3F4F5, darkHex: 0x111111)
  static let surface = Color.adaptive(lightHex: 0xFFFFFF, darkHex: 0x171717)
  static let elevatedSurface = Color.adaptive(lightHex: 0xFFFFFF, darkHex: 0x222222)
  static let separator = Color.adaptive(lightHex: 0xE4E5E7, darkHex: 0x303030)
  static let ink = Color.adaptive(lightHex: 0x1A1C1F, darkHex: 0xF5F5F5)
  static let quiet = Color.adaptive(lightHex: 0x74777C, darkHex: 0xA3A3A3)
  static let faint = Color.adaptive(lightHex: 0x96999E, darkHex: 0x737373)
  static let accent = Color.adaptive(
    lightHex: 0x339CFF,
    darkHex: 0x339CFF
  )
  static let accentFill = accent
  static let onAccent = Color.white
  static let selected = Color.adaptive(
    lightHex: 0xEAF5FF,
    darkHex: 0x1B2A38
  )
  #endif
  static let success = Color.adaptive(
    lightHex: 0x2E7D64,
    darkHex: 0x56C596
  )
  static let warning = Color.adaptive(
    lightHex: 0x7A6640,
    darkHex: 0xE8AF57
  )
  static let danger = Color.adaptive(
    lightHex: 0xA3484F,
    darkHex: 0xFF6B65
  )
  static let scrim = Color.adaptive(
    lightHex: 0x161925,
    darkHex: 0x000000
  )

  static let canvasGradient = LinearGradient(
    colors: [background, background],
    startPoint: .topLeading,
    endPoint: .bottomTrailing
  )

  static let actionGradient = LinearGradient(
    colors: [accentFill, accentFill.opacity(0.90)],
    startPoint: .topLeading,
    endPoint: .bottomTrailing
  )
}

enum TempoType {
  static let screenTitle = Font.system(.largeTitle, design: .default).weight(.heavy)
  static let sectionTitle = Font.system(.title3, design: .default).weight(.bold)
  static let rowTitle = Font.body.weight(.semibold)
  static let rowTitleCompleted = Font.body
  static let body = Font.body
  static let metadata = Font.caption
}

extension Color {
  static func adaptive(
    lightHex: UInt32,
    darkHex: UInt32
  ) -> Color {
    #if os(iOS)
    Color(UIColor { traits in
      UIColor(hex: traits.userInterfaceStyle == .dark ? darkHex : lightHex)
    })
    #else
    Color(NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return NSColor(hex: isDark ? darkHex : lightHex)
    })
    #endif
  }
}

#if os(iOS)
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
#else
private extension NSColor {
  convenience init(hex: UInt32) {
    self.init(
      red: CGFloat((hex >> 16) & 0xFF) / 255,
      green: CGFloat((hex >> 8) & 0xFF) / 255,
      blue: CGFloat(hex & 0xFF) / 255,
      alpha: 1
    )
  }
}
#endif

private struct TempoScreenBackground: ViewModifier {
  func body(content: Content) -> some View {
    content
      .scrollContentBackground(.hidden)
      .background(TempoPalette.canvasGradient.ignoresSafeArea())
      .tint(TempoPalette.accent)
  }
}

extension View {
  func tempoScreen() -> some View { modifier(TempoScreenBackground()) }

  @ViewBuilder
  func tempoFloatingSurface() -> some View {
    #if os(iOS)
    if #available(iOS 26.0, *) {
      self.glassEffect(.regular.interactive(), in: .circle)
    } else {
      self.background(.ultraThinMaterial, in: Circle())
    }
    #else
    self.background(.ultraThinMaterial, in: Circle())
    #endif
  }

  @ViewBuilder
  func tempoSearchSurface() -> some View {
    #if os(iOS)
    if #available(iOS 26.0, *) {
      self.glassEffect(.regular.interactive(), in: .capsule)
    } else {
      self.background(.ultraThinMaterial, in: Capsule())
    }
    #else
    self.background(.ultraThinMaterial, in: Capsule())
    #endif
  }
}
