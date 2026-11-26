import UIKit
import Symbols

/// Animates only the symbol inside UIKit's tab bar, never its glass background.
@MainActor
enum TempoTabBarMotion {
  enum Icon: String {
    case inbox, today, tools, settings, pomodoro, rss
  }

  private static let animationKey = "tempo.tab.symbol"

  static func itemControls(in tabBar: UITabBar) -> [UIControl] {
    // UIKit may nest its item controls inside layout containers (including on
    // iOS 26). Use view types, not private class names or KVC item.view access.
    func collect(in view: UIView) -> [UIControl] {
      view.subviews.flatMap { child -> [UIControl] in
        let descendants = collect(in: child)
        if !descendants.isEmpty { return descendants }
        if let control = child as? UIControl,
           symbolImage(in: control) != nil {
          return [control]
        }
        return []
      }
    }

    let controls = collect(in: tabBar).sorted {
      let lhs = $0.convert($0.bounds, to: tabBar).midX
      let rhs = $1.convert($1.bounds, to: tabBar).midX
      return tabBar.effectiveUserInterfaceLayoutDirection == .rightToLeft
        ? lhs > rhs : lhs < rhs
    }
    // If UIKit changes its structure, leave its native appearance untouched
    // rather than applying motion to a selection indicator or another control.
    return controls.count == tabBar.items?.count ? controls : []
  }

  static func animateSelection(in tabBar: UITabBar, item: UITabBarItem, icon: Icon) {
    // Wait for UIKit to install the selected symbol image before adding the
    // effect. Pending taps must not animate a tab that is no longer selected.
    DispatchQueue.main.async { [weak tabBar, weak item] in
      guard let tabBar, let item,
            tabBar.selectedItem === item,
            !UIAccessibility.isReduceMotionEnabled,
            let index = tabBar.items?.firstIndex(where: { $0 === item })
      else { return }

      tabBar.layoutIfNeeded()
      let controls = itemControls(in: tabBar)
      guard controls.indices.contains(index) else { return }

      for control in controls {
        if let image = symbolImage(in: control) {
          image.removeAllSymbolEffects()
          image.layer.removeAnimation(forKey: animationKey)
        }
      }
      guard let image = symbolImage(in: controls[index]) else { return }
      play(icon, on: image)
    }
  }

  private static func play(_ icon: Icon, on image: UIImageView) {
    switch icon {
    case .inbox:
      image.addSymbolEffect(.bounce, options: .nonRepeating)
    case .today:
      // A page-turn nod, not a bounce. Animate the presentation layer only so
      // UIKit retains ownership of the image's layout and resting transform.
      animate(image, keyPath: "transform.rotation.x", values: [0, -1.2, 0.12, 0], duration: 0.48)
    case .tools:
      image.addSymbolEffect(.variableColor.iterative, options: .nonRepeating)
      // This also gives a distinct assemble/snap motion on SF Symbols versions
      // where the grid has no variable-color layers.
      animate(image, keyPath: "transform.scale", values: [1, 0.82, 1.05, 1], duration: 0.4)
    case .settings:
      animate(image, keyPath: "transform.rotation.z", values: [0, 0.65, -0.1, 0], duration: 0.5)
    case .pomodoro:
      animate(image, keyPath: "transform.rotation.z", values: [0, -0.25, 0.18, 0], duration: 0.42)
    case .rss:
      image.addSymbolEffect(.pulse, options: .nonRepeating)
    }
  }

  private static func animate(_ image: UIImageView, keyPath: String, values: [Double], duration: TimeInterval) {
    let animation = CAKeyframeAnimation(keyPath: keyPath)
    animation.values = values
    animation.keyTimes = [0, 0.4, 0.72, 1]
    animation.duration = duration
    animation.timingFunctions = [
      CAMediaTimingFunction(name: .easeOut),
      CAMediaTimingFunction(name: .easeInEaseOut),
      CAMediaTimingFunction(name: .easeOut)
    ]
    // All sequences end at their resting value. No delayed reset, retained
    // transforms, or completion callbacks that could affect a later selection.
    image.layer.add(animation, forKey: animationKey)
  }

  private static func symbolImage(in view: UIView) -> UIImageView? {
    if let imageView = view as? UIImageView,
       imageView.image?.isSymbolImage == true {
      return imageView
    }
    for child in view.subviews {
      if let image = symbolImage(in: child) { return image }
    }
    return nil
  }
}
