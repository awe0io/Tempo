import SwiftUI

enum TempoPalette {
  // The launch screen and native shell share the same base grouped canvas.
  // Keep the React Native surface tokens in sync with these iOS values.
  static let background = Color("TempoLaunchBackground")
  static let surface = Color.adaptive(lightHex: 0xFFFFFF, darkHex: 0x191919)
  static let tabInk = UIColor { traits in
    UIColor(hex: traits.userInterfaceStyle == .dark ? 0xE4E4E4 : 0x0B0B0B)
  }
  static let ink = Color(tabInk)
  static let quiet = Color.adaptive(lightHex: 0x535353, darkHex: 0xA5A5A5)
  static let accent = Color.adaptive(lightHex: 0x2B3B79, darkHex: 0xAAB7F2)
  static let accentFill = Color.adaptive(lightHex: 0x2B3B79, darkHex: 0x2B3B79)
  static let danger = Color.adaptive(
    lightHex: 0xA3484F,
    darkHex: 0xFF6B65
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
