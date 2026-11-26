import UIKit

/// Animates only the symbol inside UIKit's tab bar, never its glass background.
@MainActor
enum TempoTabBarMotion {
  enum Icon: String, CaseIterable {
    case inbox, today, tools, settings, pomodoro, rss
  }

  private static let layerName = "tempo.tab.vector"
  private static let visibilityKey = "tempo.tab.symbol.visibility"
  private static let viewport = CGRect(x: 0, y: 0, width: 24, height: 24)
  private static let motionDuration = 0.45
  private static let handoffDuration = 0.065

  // UIKit reserves and tints a normal tab image. Its selected artwork is
  // rendered from the very same settled pose as the animated layer, so there
  // is no second silhouette to crossfade to at the end.
  private static let selectedImages: [Icon: UIImage] = {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 3
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: viewport.size, format: format)
    return Dictionary(uniqueKeysWithValues: Icon.allCases.map { icon in
      let image = renderer.image { context in
        let stage = CALayer()
        stage.frame = viewport
        Artwork(stage: stage, color: UIColor.black.cgColor, duration: 0, start: nil).draw(icon)
        stage.render(in: context.cgContext)
      }
      return (icon, image.withRenderingMode(.alwaysTemplate))
    })
  }()

  static func selectedImage(for icon: Icon) -> UIImage? { selectedImages[icon] }

  static func itemControls(in tabBar: UITabBar) -> [UIControl] {
    // UIKit may nest its item controls inside layout containers (including on
    // iOS 26). Use view types, not private class names or KVC item.view access.
    func collect(in view: UIView) -> [UIControl] {
      view.subviews.flatMap { child -> [UIControl] in
        let descendants = collect(in: child)
        if !descendants.isEmpty { return descendants }
        if let control = child as? UIControl,
           iconView(in: control) != nil {
          return [control]
        }
        return []
      }
    }

    let controls = ordered(collect(in: tabBar), in: tabBar)
    // If UIKit changes its structure, leave its native appearance untouched
    // rather than applying motion to a selection indicator or another control.
    return controls.count == tabBar.items?.count ? controls : []
  }

  static func animateSelection(in tabBar: UITabBar, item: UITabBarItem, icon: Icon) {
    // UIKit still controls the resting image and the selection transition.
    DispatchQueue.main.async { [weak tabBar, weak item] in
      guard let tabBar, let item,
            tabBar.selectedItem === item,
            let index = tabBar.items?.firstIndex(where: { $0 === item }),
            let restingImage = selectedImages[icon]
      else { return }

      stopAnimations(in: tabBar)
      guard !UIAccessibility.isReduceMotionEnabled, tabBar.window != nil else { return }
      tabBar.layoutIfNeeded()
      let images = imageViews(in: tabBar)
      // Liquid Glass can draw the same icon twice, including inside its lens.
      // Both copies must use the same clock; leaving one static creates ghosts.
      let candidates = images.filter { $0.image?.isSymbolImage == true || matches($0.image, restingImage) }
      if let columns = columns(of: images, in: tabBar, selectedIndex: index, restingImage: restingImage)
        ?? columns(of: candidates, in: tabBar, selectedIndex: index, restingImage: restingImage),
         columns.indices.contains(index) {
        let start = CACurrentMediaTime()
        // A second lens copy can still contain the unselected system symbol.
        // Do not substitute our selected artwork into that copy.
        for image in columns[index] {
          guard matches(image.image, restingImage) else { continue }
          play(icon, over: image, start: start)
        }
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

  private static func matches(_ image: UIImage?, _ restingImage: UIImage) -> Bool {
    guard let image else { return false }
    if image === restingImage { return true }
    if let bitmap = image.cgImage, bitmap === restingImage.cgImage { return true }
    // Liquid Glass can return a tinted raster copy of our template. Limit that
    // fallback to the expected size and the independently validated tab slot.
    return !image.isSymbolImage && image.size == restingImage.size
  }

  private static func play(_ icon: Icon, over image: UIImageView, start: CFTimeInterval) {
    guard let host = image.superview, image.layer.superlayer === host.layer,
          let symbol = image.image else { return }
    let frame = image.convert(image.bounds, to: host)
    let size: CGSize
    switch image.contentMode {
    case .scaleToFill, .redraw: size = frame.size
    case .scaleAspectFit:
      let edge = min(frame.width, frame.height)
      size = CGSize(width: edge, height: edge)
    case .scaleAspectFill:
      let edge = max(frame.width, frame.height)
      size = CGSize(width: edge, height: edge)
    case .center: size = symbol.size
    default: return
    }
    guard size.width.isFinite, size.height.isFinite,
          min(size.width, size.height) >= 12, image.layer.opacity > 0 else { return }

    let stage = CALayer()
    stage.name = layerName
    stage.bounds = viewport
    stage.position = CGPoint(x: frame.midX, y: frame.midY)
    stage.setAffineTransform(CGAffineTransform(scaleX: size.width / viewport.width, y: size.height / viewport.height))
    stage.opacity = 0
    let color = image.tintColor.resolvedColor(with: image.traitCollection).cgColor

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { [weak stage] in stage?.removeFromSuperlayer() }
    host.layer.insertSublayer(stage, above: image.layer)
    Artwork(stage: stage, color: color, duration: motionDuration, start: start).draw(icon)

    // Cover the original renderer only for the duration of playback. The
    // vector layer's model values already hold the final pose, so the extra
    // settle interval stays perfectly still before UIKit takes over.
    // Both temporary visibility animations expire on the same render tick.
    // Cleanup only removes an already invisible layer, even if the callback
    // is delayed by an unrelated update on the main thread.
    func visibility(_ layer: CALayer, _ opacity: Float) {
      let animation = CABasicAnimation(keyPath: "opacity")
      animation.fromValue = opacity
      animation.toValue = opacity
      animation.beginTime = layer.convertTime(start, from: nil)
      animation.duration = motionDuration + handoffDuration
      animation.fillMode = .backwards
      layer.add(animation, forKey: visibilityKey)
    }
    visibility(stage, image.layer.opacity)
    visibility(image.layer, 0)
    CATransaction.commit()
  }

  private static func ordered<View: UIView>(_ views: [View], in tabBar: UITabBar) -> [View] {
    views.sorted {
      let x = $0.convert($0.bounds, to: tabBar).midX
      let y = $1.convert($1.bounds, to: tabBar).midX
      return tabBar.effectiveUserInterfaceLayoutDirection == .rightToLeft ? x > y : x < y
    }
  }

  private static func columns(
    of images: [UIImageView], in tabBar: UITabBar, selectedIndex: Int, restingImage: UIImage
  ) -> [[UIImageView]]? {
    // Validate a full set of populated, separated tab slots. Refuse to hide any
    // system icon if a different layout (e.g. the bar is being reconfigured)
    // cannot be mapped confidently. UIKit may have one or two copies per slot.
    var groups: [[UIImageView]] = []
    var center: CGPoint?
    for image in ordered(images, in: tabBar) {
      let frame = image.convert(image.bounds, to: tabBar)
      let next = CGPoint(x: frame.midX, y: frame.midY)
      guard next.x.isFinite, next.y.isFinite, tabBar.bounds.contains(next) else { return nil }
      if let center, abs(center.x - next.x) <= 4, abs(center.y - next.y) <= 5 {
        groups[groups.count - 1].append(image)
      } else {
        if let center, abs(center.x - next.x) < 18 { return nil }
        groups.append([image])
        center = next
      }
    }
    guard groups.count == tabBar.items?.count, groups.allSatisfy({ $0.count <= 3 }) else { return nil }
    // Prefer a column wearing UIKit's original SF Symbol in every slot. On
    // systems that pre-render the images, a direct control match is equivalent.
    let controls = itemControls(in: tabBar)
    for (index, group) in groups.enumerated() {
      if index == selectedIndex {
        guard group.contains(where: { matches($0.image, restingImage) }) else { return nil }
        continue
      }
      if group.contains(where: { $0.image?.isSymbolImage == true }) { continue }
      guard controls.indices.contains(index), let icon = iconView(in: controls[index]),
            group.contains(where: { $0 === icon }) else { return nil }
    }
    return groups
  }

  private static func iconView(in view: UIView) -> UIImageView? {
    let images = imageViews(in: view)
    let symbols = images.filter { $0.image?.isSymbolImage == true }
    if symbols.count == 1 { return symbols.first }
    return images.count == 1 ? images.first : nil
  }

  private static func imageViews(in view: UIView) -> [UIImageView] {
    guard !view.isHidden, view.alpha > 0 else { return [] }
    if let image = view as? UIImageView, image.image != nil {
      let size = image.bounds.size
      return size.width >= 12 && size.height >= 12 && max(size.width, size.height) <= 64 ? [image] : []
    }
    return view.subviews.flatMap { imageViews(in: $0) }
  }
}

/// Original Tempo artwork, drawn in a 24-point viewport. The glyph's parts
/// animate independently, while the system icon handles the resting state.
@MainActor
private struct Artwork {
  let stage: CALayer
  let color: CGColor
  let duration: TimeInterval
  let start: CFTimeInterval?

  func draw(_ icon: TempoTabBarMotion.Icon) {
    switch icon {
    case .inbox: inbox()
    case .today: calendar()
    case .tools: tools()
    case .settings: gear()
    case .pomodoro: timer()
    case .rss: radio()
    }
  }

  func inbox() {
    let rim = CGMutablePath()
    rim.move(to: CGPoint(x: 3, y: 14))
    rim.addLine(to: CGPoint(x: 6.5, y: 7.5))
    rim.addLine(to: CGPoint(x: 17.5, y: 7.5))
    rim.addLine(to: CGPoint(x: 21, y: 14))
    _ = shape(rim, lineWidth: 1.55)

    let document = shape(roundedRect(8.3, 3, 7.4, 9, 1.3))
    keyframes(document, "transform.translation.y", [-4, -2, 4, 4], [0, 0.20, 0.59, 1])
    keyframes(document, "opacity", [0, 1, 1, 0], [0, 0.20, 0.47, 0.67])

    let front = CGMutablePath()
    front.move(to: CGPoint(x: 3, y: 13))
    front.addLine(to: CGPoint(x: 8.5, y: 13))
    front.addQuadCurve(to: CGPoint(x: 12, y: 16), control: CGPoint(x: 9.35, y: 16))
    front.addQuadCurve(to: CGPoint(x: 15.5, y: 13), control: CGPoint(x: 14.65, y: 16))
    front.addLine(to: CGPoint(x: 21, y: 13))
    front.addLine(to: CGPoint(x: 21, y: 19))
    front.addQuadCurve(to: CGPoint(x: 19, y: 21), control: CGPoint(x: 21, y: 21))
    front.addLine(to: CGPoint(x: 5, y: 21))
    front.addQuadCurve(to: CGPoint(x: 3, y: 19), control: CGPoint(x: 3, y: 21))
    front.closeSubpath()
    keyframes(shape(front), "transform.translation.y", [0, 0, 0.75, -0.3, 0], [0, 0.45, 0.62, 0.79, 1])
  }

  func calendar() {
    _ = shape(roundedRect(3.5, 5.2, 17, 15.6, 2.6), lineWidth: 1.65)
    _ = shape(roundedRect(7.3, 2.9, 1.7, 4.9, 0.85))
    _ = shape(roundedRect(15, 2.9, 1.7, 4.9, 0.85))
    _ = shape(roundedRect(3.6, 9.1, 16.8, 1.55, 0.75))
    let dots = CGMutablePath()
    for y in [13.4, 16.9] {
      for x in [7.4, 11.1, 14.8] {
        dots.addPath(roundedRect(x, y, 1.8, 1.8, 0.62))
      }
    }
    keyframes(shape(dots), "opacity", [1, 0.22, 0.22, 1, 1], [0, 0.23, 0.43, 0.67, 1])

    // The hinge stays on the calendar header while the lower edge lifts and
    // rolls over it. Matching path elements allow a smooth curved morph.
    func page(edge: CGFloat, bow: CGFloat) -> CGPath {
      let path = CGMutablePath()
      path.move(to: CGPoint(x: 5.2, y: 10.65))
      path.addLine(to: CGPoint(x: 18.8, y: 10.65))
      path.addQuadCurve(to: CGPoint(x: 18.1, y: edge), control: CGPoint(x: 19.8, y: (edge + 10.65) / 2))
      path.addQuadCurve(to: CGPoint(x: 5.9, y: edge), control: CGPoint(x: 12, y: edge + bow))
      path.addQuadCurve(to: CGPoint(x: 5.2, y: 10.65), control: CGPoint(x: 6.4, y: (edge + 10.65) / 2))
      path.closeSubpath()
      return path
    }
    let rest = page(edge: 10.6, bow: 0)
    let sheet = shape(rest)
    keyframes(sheet, "path", [rest, page(edge: 18.7, bow: 1.7), page(edge: 13.7, bow: -1.2), page(edge: 6.8, bow: 1.7), rest], [0, 0.18, 0.38, 0.60, 0.78])
    keyframes(sheet, "opacity", [0, 0.92, 0.88, 0], [0, 0.15, 0.5, 0.79])
  }

  func tools() {
    let origins: [(x: CGFloat, y: CGFloat, dx: CGFloat, dy: CGFloat)] = [
      (4.1, 4.1, -1.8, -1.8), (13.1, 4.1, 1.8, -1.8),
      (4.1, 13.1, -1.8, 1.8), (13.1, 13.1, 1.8, 1.8)
    ]
    for (index, block) in origins.enumerated() {
      let delay = Double(index) * 0.085
      let tile = roundedRect(block.x, block.y, 6.8, 6.8, 1.75)
      let layer = shape(tile)
      keyframes(layer, "path", [tile, tile, roundedRect(block.x + block.dx, block.y + block.dy, 6.8, 6.8, 1.75), tile], [0, 0.11 + delay, 0.34 + delay, 0.70 + delay])
      keyframes(layer, "opacity", [0.48, 0.48, 1, 1], [0, 0.11 + delay, 0.34 + delay, 1])
    }
  }

  func gear() {
    let gear = CGMutablePath()
    let toothCount = 8
    for tooth in 0..<toothCount {
      let phase = Double(tooth) * 2 * .pi / Double(toothCount)
      for (index, offset) in [-0.39, -0.25, -0.19, 0.19, 0.25, 0.39].enumerated() {
        let radius: Double = index == 2 || index == 3 ? 9.75 : 7.7
        let point = CGPoint(x: 12 + radius * cos(phase + offset), y: 12 + radius * sin(phase + offset))
        if tooth == 0 && index == 0 { gear.move(to: point) } else { gear.addLine(to: point) }
      }
    }
    gear.closeSubpath()
    gear.addEllipse(in: CGRect(x: 7.65, y: 7.65, width: 8.7, height: 8.7))
    let rim = shape(gear)
    rim.fillRule = .evenOdd
    keyframes(rim, "transform.rotation.z", [0, 0.87, 0.76, Double.pi / 4], [0, 0.51, 0.73, 1])

    let hub = shape(roundedRect(10.15, 10.15, 3.7, 3.7, 1.85))
    keyframes(hub, "transform.scale", [1, 1, 1.65, 0.91, 1], [0, 0.29, 0.54, 0.76, 1])
  }

  func timer() {
    _ = shape(roundedRect(3.5, 5.5, 17, 16, 8), lineWidth: 1.65)
    _ = shape(roundedRect(9.1, 2, 5.8, 2.3, 1.1))
    let hand = shape(roundedRect(11.15, 8.6, 1.7, 5.4, 0.85))
    keyframes(hand, "transform.rotation.z", [0, 1.15, -0.2, 0], [0, 0.48, 0.74, 1])
  }

  func radio() {
    _ = shape(roundedRect(10.2, 10.2, 3.6, 3.6, 1.8))
    for (index, radius) in [4.7, 8.3, 11.1].enumerated() {
      let path = CGMutablePath()
      for angle in [0.0, Double.pi] {
        let start = angle - 0.62
        path.move(to: CGPoint(x: 12 + radius * cos(start), y: 12 + radius * sin(start)))
        path.addArc(center: CGPoint(x: 12, y: 12), radius: radius, startAngle: start, endAngle: angle + 0.62, clockwise: false)
      }
      let wave = shape(path, lineWidth: 1.5)
      let offset = Double(index) * 0.14
      keyframes(wave, "opacity", [0, 0, 1, 1], [0, 0.13 + offset, 0.39 + offset, 1])
    }
  }

  private func roundedRect(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ radius: CGFloat) -> CGPath {
    CGPath(roundedRect: CGRect(x: x, y: y, width: width, height: height), cornerWidth: radius, cornerHeight: radius, transform: nil)
  }

  private func shape(_ path: CGPath, lineWidth: CGFloat? = nil) -> CAShapeLayer {
    let shape = CAShapeLayer()
    shape.frame = stage.bounds
    shape.path = path
    shape.fillColor = lineWidth == nil ? color : nil
    if let lineWidth {
      shape.strokeColor = color
      shape.lineWidth = lineWidth
      shape.lineCap = .round
      shape.lineJoin = .round
    }
    stage.addSublayer(shape)
    return shape
  }

  func keyframes(_ layer: CALayer, _ property: String, _ values: [Any], _ times: [Double]) {
    // Commit the final value before playback. This also renders the same
    // stationary artwork when baking the native tab image without a clock.
    layer.setValue(values.last, forKeyPath: property)
    guard let start else { return }
    let animation = CAKeyframeAnimation(keyPath: property)
    let holdLastValue = (times.last ?? 1) < 1
    animation.values = holdLastValue ? values + Array(values.suffix(1)) : values
    animation.keyTimes = (holdLastValue ? times + [1] : times).map { NSNumber(value: $0) }
    animation.duration = duration
    animation.beginTime = layer.convertTime(start, from: nil)
    animation.fillMode = .backwards
    animation.timingFunctions = Array(repeating: CAMediaTimingFunction(name: .easeInEaseOut), count: values.count - (holdLastValue ? 0 : 1))
    layer.add(animation, forKey: property)
  }
}
