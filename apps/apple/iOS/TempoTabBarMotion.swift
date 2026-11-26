import UIKit
import Symbols

/// Animates only the symbol inside UIKit's tab bar, never its glass background.
@MainActor
enum TempoTabBarMotion {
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

  static func animateSelection(in tabBar: UITabBar, item: UITabBarItem) {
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
        symbolImage(in: control)?.removeAllSymbolEffects()
      }
      symbolImage(in: controls[index])?.addSymbolEffect(.bounce, options: .nonRepeating)
    }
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
