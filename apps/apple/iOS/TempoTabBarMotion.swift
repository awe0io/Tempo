import UIKit

/// Motion is made from the resting tab image, not a second icon set.
@MainActor
enum TempoTabBarMotion {
  enum Icon: String {
    case inbox, today, tools, settings
  }

  private static let layerName = "tempo.tab.symbol.animation"
  private static let visibilityKey = "tempo.tab.symbol.visibility"
  private static let viewport = CGRect(x: 0, y: 0, width: 22, height: 22)
  private static let glyphLimit: CGFloat = 18.5
  private static let motionDuration = 0.39
  private static let settleDuration = 0.05
  private static var imagesBySymbol: [String: UIImage] = [:]

  static func image(for symbol: String) -> UIImage? {
    if let image = imagesBySymbol[symbol] { return image }
    let configuration = UIImage.SymbolConfiguration(pointSize: 19, weight: .medium)
    guard let source = UIImage(systemName: symbol, withConfiguration: configuration),
          source.size.width > 0, source.size.height > 0 else { return nil }

    // Preserve each SF Symbol's proportions, with one optical size limit and
    // one canvas. UIKit receives this exact template in both selection states.
    let scale = glyphLimit / max(source.size.width, source.size.height)
    let size = CGSize(width: source.size.width * scale, height: source.size.height * scale)
    let frame = CGRect(x: viewport.midX - size.width / 2, y: viewport.midY - size.height / 2,
                       width: size.width, height: size.height)
    let format = UIGraphicsImageRendererFormat()
    format.opaque = false
    format.scale = 3
    let image = UIGraphicsImageRenderer(size: viewport.size, format: format).image { _ in
      source.withTintColor(.black, renderingMode: .alwaysOriginal).draw(in: frame)
    }.withRenderingMode(.alwaysTemplate)
    imagesBySymbol[symbol] = image
    return image
  }

  static func animateSelection(in tabBar: UITabBar, item: UITabBarItem, icon: Icon) {
    DispatchQueue.main.async { [weak tabBar, weak item] in
      guard let tabBar, let item, tabBar.selectedItem === item,
            let items = tabBar.items,
            let index = items.firstIndex(where: { $0 === item })
      else { return }

      stopAnimations(in: tabBar)
      guard !UIAccessibility.isReduceMotionEnabled, tabBar.window != nil else { return }
      tabBar.layoutIfNeeded()

      // Locate the complete row of icon slots before suppressing any system
      // image. Glass may show several render copies of the same slot.
      let candidates = imageViews(in: tabBar).filter { view in
        view.image?.size == viewport.size
      }
      guard let columns = columns(of: candidates, in: tabBar, items: items) else { return }
      let start = CACurrentMediaTime()
      for view in columns[index] {
        play(icon, over: view, start: start)
      }
    }
  }

  static func stopAnimations(in view: UIView) {
    view.layer.removeAnimation(forKey: visibilityKey)
    for layer in view.layer.sublayers ?? [] where layer.name == layerName {
      layer.removeFromSuperlayer()
    }
    for child in view.subviews { stopAnimations(in: child) }
  }

  private static func play(_ icon: Icon, over view: UIImageView, start: CFTimeInterval) {
    guard let host = view.superview, view.layer.superlayer === host.layer,
          let displayedImage = view.image, view.layer.opacity > 0 else { return }
    let frame = view.convert(view.bounds, to: host)
    let size: CGSize
    switch view.contentMode {
    case .scaleToFill, .redraw: size = frame.size
    case .scaleAspectFit:
      let edge = min(frame.width, frame.height)
      size = CGSize(width: edge, height: edge)
    case .scaleAspectFill:
      let edge = max(frame.width, frame.height)
      size = CGSize(width: edge, height: edge)
    case .center: size = displayedImage.size
    default: return
    }
    guard size.width.isFinite, size.height.isFinite,
          min(size.width, size.height) >= 12 else { return }

    let tint = view.tintColor.resolvedColor(with: view.traitCollection)
    let image = displayedImage.renderingMode == .alwaysOriginal
      ? displayedImage : displayedImage.withTintColor(tint, renderingMode: .alwaysOriginal)
    guard let bitmap = image.cgImage else { return }

    let stage = CALayer()
    stage.name = layerName
    stage.bounds = viewport
    stage.position = CGPoint(x: frame.midX, y: frame.midY)
    stage.setAffineTransform(CGAffineTransform(scaleX: size.width / viewport.width,
                                              y: size.height / viewport.height))
    stage.opacity = 0

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { [weak stage] in stage?.removeFromSuperlayer() }
    host.layer.insertSublayer(stage, above: view.layer)

    let resting = CALayer()
    resting.frame = viewport
    resting.contents = bitmap
    stage.addSublayer(resting)
    let moving = CALayer()
    moving.frame = viewport
    moving.opacity = 0
    stage.addSublayer(moving)
    animateParts(icon, bitmap: bitmap, in: moving, tint: tint, start: start)

    // First restore the exact, uncut bitmap; then hand back the unchanged
    // native image. Each pair expires together instead of crossfading.
    visibility(moving, opacity: 1, start: start, duration: motionDuration)
    visibility(resting, opacity: 0, start: start, duration: motionDuration)
    let total = motionDuration + settleDuration
    visibility(stage, opacity: view.layer.opacity, start: start, duration: total)
    visibility(view.layer, opacity: 0, start: start, duration: total)
    CATransaction.commit()
  }

  private static func animateParts(_ icon: Icon, bitmap: CGImage, in stage: CALayer,
                                   tint: UIColor, start: CFTimeInterval) {
    func part(_ frame: CGRect) -> CALayer {
      let layer = CALayer()
      layer.frame = frame
      layer.contents = bitmap
      // The parts tile the original artwork exactly at rest.
      layer.contentsRect = CGRect(x: frame.minX / viewport.width, y: frame.minY / viewport.height,
                                  width: frame.width / viewport.width, height: frame.height / viewport.height)
      stage.addSublayer(layer)
      return layer
    }

    switch icon {
    case .inbox:
      _ = part(viewport)
      let paper = CALayer()
      paper.frame = CGRect(x: 8.75, y: 6, width: 4.5, height: 5.5)
      paper.backgroundColor = tint.cgColor
      paper.cornerRadius = 0.9
      paper.opacity = 0
      stage.addSublayer(paper)
      animate(paper, "transform.translation.y", [-2, 0, 3.2, 3.2], [0, 0.28, 0.68, 1], start)
      animate(paper, "opacity", [0, 0.9, 0.9, 0, 0], [0, 0.2, 0.46, 0.72, 1], start)

    case .today:
      let hinge: CGFloat = 9
      _ = part(CGRect(x: 0, y: 0, width: viewport.width, height: hinge))
      let page = part(CGRect(x: 0, y: hinge, width: viewport.width, height: viewport.height - hinge))
      page.anchorPoint = CGPoint(x: 0.5, y: 0)
      page.position = CGPoint(x: viewport.midX, y: hinge)
      animate(page, "transform.scale.y", [1, 0.28, 1, 1], [0, 0.4, 0.8, 1], start)
      animate(page, "opacity", [1, 0.64, 1, 1], [0, 0.4, 0.8, 1], start)

    case .tools:
      for row in 0..<2 {
        for column in 0..<2 {
          let tile = part(CGRect(x: CGFloat(column) * viewport.midX, y: CGFloat(row) * viewport.midY,
                                 width: viewport.midX, height: viewport.midY))
          let delay = Double(row * 2 + column) * 0.065
          let times: [Double] = [0, 0.05 + delay, 0.31 + delay, 0.7 + delay, 1]
          animate(tile, "transform.translation.x", [0, 0, column == 0 ? -1 : 1, 0, 0], times, start)
          animate(tile, "transform.translation.y", [0, 0, row == 0 ? -1 : 1, 0, 0], times, start)
        }
      }

    case .settings:
      let gear = part(viewport)
      animate(gear, "transform.rotation.z", [0, 0.47, 0, 0], [0, 0.46, 0.86, 1], start)
      let hub = CALayer()
      hub.frame = CGRect(x: viewport.midX - 1.35, y: viewport.midY - 1.35, width: 2.7, height: 2.7)
      hub.backgroundColor = tint.cgColor
      hub.cornerRadius = 1.35
      hub.opacity = 0
      stage.addSublayer(hub)
      animate(hub, "opacity", [0, 0.85, 0, 0], [0, 0.38, 0.74, 1], start)
    }
  }

  private static func animate(_ layer: CALayer, _ keyPath: String, _ values: [Double],
                              _ times: [Double], _ start: CFTimeInterval) {
    let animation = CAKeyframeAnimation(keyPath: keyPath)
    animation.values = values
    animation.keyTimes = times.map { NSNumber(value: $0) }
    animation.timingFunctions = Array(repeating: CAMediaTimingFunction(name: .easeInEaseOut),
                                      count: times.count - 1)
    attach(animation, to: layer, key: keyPath, start: start, duration: motionDuration)
  }

  private static func visibility(_ layer: CALayer, opacity: Float, start: CFTimeInterval,
                                 duration: CFTimeInterval) {
    let animation = CABasicAnimation(keyPath: "opacity")
    animation.fromValue = opacity
    animation.toValue = opacity
    attach(animation, to: layer, key: visibilityKey, start: start, duration: duration)
  }

  private static func attach(_ animation: CAPropertyAnimation, to layer: CALayer, key: String,
                             start: CFTimeInterval, duration: CFTimeInterval) {
    animation.beginTime = layer.convertTime(start, from: nil)
    animation.duration = duration
    animation.fillMode = .backwards
    layer.add(animation, forKey: key)
  }

  private static func columns(of views: [UIImageView], in bar: UITabBar,
                              items: [UITabBarItem]) -> [[UIImageView]]? {
    func center(of view: UIView) -> CGPoint {
      let rect = view.convert(view.bounds, to: bar)
      return CGPoint(x: rect.midX, y: rect.midY)
    }
    let rtl = bar.effectiveUserInterfaceLayoutDirection == .rightToLeft
    let sorted = views.sorted { rtl ? center(of: $0).x > center(of: $1).x : center(of: $0).x < center(of: $1).x }
    var columns: [[UIImageView]] = []
    var previous: CGPoint?
    for view in sorted {
      let point = center(of: view)
      guard bar.bounds.contains(point) else { return nil }
      if let previous, abs(point.x - previous.x) <= 4, abs(point.y - previous.y) <= 5 {
        columns[columns.count - 1].append(view)
      } else {
        if let previous, abs(point.x - previous.x) < 18 { return nil }
        columns.append([view])
        previous = point
      }
    }
    guard columns.count == items.count, columns.allSatisfy({ $0.count <= 3 }) else { return nil }

    // Tinted copies don't necessarily keep identity. Reject a known template
    // belonging to a different tab; geometry is the fallback for rendered copies.
    for (index, column) in columns.enumerated() {
      guard let expected = items[index].image else { return nil }
      for view in column {
        guard let image = view.image else { return nil }
        if let known = imagesBySymbol.values.first(where: { candidate in
          if candidate === image { return true }
          guard let bitmap = candidate.cgImage, let other = image.cgImage else { return false }
          return bitmap === other
        }), known !== expected, known.cgImage !== expected.cgImage { return nil }
      }
    }
    return columns
  }

  private static func imageViews(in view: UIView) -> [UIImageView] {
    guard !view.isHidden, view.alpha > 0 else { return [] }
    if let image = view as? UIImageView, image.image != nil {
      return min(image.bounds.width, image.bounds.height) >= 12 ? [image] : []
    }
    return view.subviews.flatMap { imageViews(in: $0) }
  }
}
