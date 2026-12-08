import UIKit

/// Plays a short loop on the public tab item. UIKit still owns the glass,
/// layout, highlighting, hit testing and accessibility of the bottom bar.
@MainActor
final class TempoTabBarMotion: NSObject {
  enum Icon: String, CaseIterable {
    case inbox, today, tools, settings
  }

  private static let artboard = CGRect(x: 0, y: 0, width: 24, height: 24)
  private static let outlineScale: CGFloat = 1.06
  private static let framesPerSecond = 60.0
  /// On iOS 26 the glass selection morphs back from the pressed lens right
  /// after a tap. Setting the item's `selectedImage` makes UIKit rebuild the
  /// button, and a rebuild mid-morph made the selection vanish for a few
  /// frames and smeared the icon and its title. So frames go straight into
  /// the image views that show the artwork, and the clip starts at once. Only
  /// if no such view is found does it fall back to `selectedImage`, waiting
  /// for the bar to settle first: at least `settleDelay`, then until no
  /// animation runs, `settleLimit` at most.
  private static let settleDelay: CFTimeInterval = 0.18
  private static let settleLimit: CFTimeInterval = 0.42
  private static let renderer: UIGraphicsImageRenderer = {
    let format = UIGraphicsImageRendererFormat()
    format.opaque = false
    format.scale = 3
    return UIGraphicsImageRenderer(size: artboard.size, format: format)
  }()
  private static let clips: [Icon: Clip] = Dictionary(uniqueKeysWithValues: Icon.allCases.compactMap { icon in
    Clip.load(icon).map { (icon, $0) }
  })
  private static var restImages: [Icon: UIImage] = [:]
  private static var frameCache: [Icon: [Int: UIImage]] = [:]

  private var displayLink: CADisplayLink?
  private weak var bar: UITabBar?
  private weak var item: UITabBarItem?
  private var icon: Icon?
  private var restImage: UIImage?
  /// The bar's image views showing this item's artwork, when found.
  private var artworkViews: [Weak<UIImageView>] = []
  private var shownFrame: UIImage?
  private var requested: CFTimeInterval = 0
  /// Zero until the bar has settled and the clip begins.
  private var start: CFTimeInterval = 0
  private var lastFrame = 0

  static func image(for icon: Icon) -> UIImage? {
    if let image = restImages[icon] { return image }
    guard let clip = clips[icon] else { return nil }
    let image = render(clip, at: 0)
    restImages[icon] = image
    return image
  }

  /// Renders every frame of every clip ahead of time, one icon per turn of
  /// the main queue, so a tab's first tap doesn't draw its frames while the
  /// glass selection is settling.
  static func prewarm() {
    Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_200_000_000)
      for icon in Icon.allCases {
        guard let clip = clips[icon] else { continue }
        let count = Int(clip.duration * framesPerSecond)
        for frame in 0...count where frameCache[icon]?[frame] == nil {
          frameCache[icon, default: [:]][frame] = render(clip, at: Double(frame) / framesPerSecond / clip.duration)
        }
        await Task.yield()
      }
    }
  }

  func play(_ icon: Icon, on item: UITabBarItem, in bar: UITabBar) {
    // Re-tapping midway shouldn't yank the artwork back to its first pose.
    if self.item === item { return }
    stop()
    guard !UIAccessibility.isReduceMotionEnabled, bar.window != nil,
          Self.clips[icon] != nil, let restImage = item.selectedImage else { return }
    self.icon = icon
    self.item = item
    self.bar = bar
    self.restImage = restImage
    requested = CACurrentMediaTime()
    artworkViews = Self.imageViews(showing: restImage, in: bar).map(Weak.init)
    shownFrame = restImage
    // Drawing into the views rebuilds nothing, so it needn't wait.
    start = artworkViews.isEmpty ? 0 : requested

    let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
    displayLink = link
    link.add(to: .main, forMode: .common)
  }

  func stop() {
    displayLink?.invalidate()
    displayLink = nil
    if let restImage {
      for view in liveArtworkViews() { view.image = restImage }
    }
    if let item, let restImage, item.selectedImage !== restImage {
      Self.setSelectedImage(restImage, on: item)
    }
    artworkViews = []
    shownFrame = nil
    item = nil
    bar = nil
    icon = nil
    restImage = nil
    lastFrame = 0
  }

  @objc private func tick(_ link: CADisplayLink) {
    guard let icon, let clip = Self.clips[icon], let item, let bar,
          bar.window != nil, bar.selectedItem === item,
          !UIAccessibility.isReduceMotionEnabled else {
      stop()
      return
    }
    if start == 0 {
      let waited = link.timestamp - requested
      if waited < Self.settleDelay { return }
      if waited < Self.settleLimit, Self.isAnimating(bar.layer) { return }
      start = link.targetTimestamp
    }
    let elapsed = max(0, link.targetTimestamp - start)
    if elapsed >= clip.duration {
      stop()
      return
    }

    let frame = Int(elapsed * Self.framesPerSecond)
    guard frame != lastFrame else { return }
    lastFrame = frame
    let image: UIImage
    if let cached = Self.frameCache[icon]?[frame] {
      image = cached
    } else {
      image = Self.render(clip, at: Double(frame) / Self.framesPerSecond / clip.duration)
      Self.frameCache[icon, default: [:]][frame] = image
    }
    if artworkViews.isEmpty {
      Self.setSelectedImage(image, on: item)
    } else {
      for view in liveArtworkViews() { view.image = image }
      shownFrame = image
    }
  }

  /// The artwork views UIKit hasn't replaced or redrawn since the clip began.
  private func liveArtworkViews() -> [UIImageView] {
    artworkViews.compactMap(\.value).filter { $0.window != nil && ($0.image === shownFrame || $0.image === restImage) }
  }

  private static func imageViews(showing image: UIImage, in view: UIView) -> [UIImageView] {
    var found: [UIImageView] = []
    if let imageView = view as? UIImageView, imageView.image === image { found.append(imageView) }
    for subview in view.subviews { found += imageViews(showing: image, in: subview) }
    return found
  }

  private static func isAnimating(_ layer: CALayer) -> Bool {
    if let keys = layer.animationKeys(), !keys.isEmpty { return true }
    return layer.sublayers?.contains(where: isAnimating) ?? false
  }

  private static func setSelectedImage(_ image: UIImage, on item: UITabBarItem) {
    // Replace the actual selected source instead of waiting for UIKit to
    // regenerate its selected rendition from the unselected source.
    UIView.performWithoutAnimation { item.selectedImage = image }
  }

  private static func render(_ clip: Clip, at progress: Double) -> UIImage {
    renderer.image { canvas in
      let context = canvas.cgContext
      context.translateBy(x: artboard.midX, y: artboard.midY)
      context.scaleBy(x: outlineScale, y: outlineScale)
      context.translateBy(x: -artboard.midX, y: -artboard.midY)
      context.setStrokeColor(UIColor.black.cgColor)
      context.setLineCap(.round)
      context.setLineJoin(.round)
      let whole = clip.motion?.transform(at: progress) ?? .identity
      for part in clip.parts {
        // Transform the path, not the context, so the line weight stays the
        // same while a shape grows, shrinks or turns.
        var transform = (part.motion?.transform(at: progress) ?? .identity).concatenating(whole)
        let path = part.path(at: progress)
        context.setLineWidth(part.stroke)
        context.addPath(path.copy(using: &transform) ?? path)
        context.strokePath()
      }
    }.withRenderingMode(.alwaysTemplate)
  }

  private struct Clip {
    private struct Source: Decodable {
      let duration: Double
      let motion: Motion.Source?
      let parts: [Part.Source]
    }

    let duration: Double
    let motion: Motion?
    let parts: [Part]

    @MainActor
    static func load(_ icon: Icon) -> Clip? {
      guard let url = Bundle.main.url(forResource: "TempoTab-\(icon.rawValue)", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let source = try? JSONDecoder().decode(Source.self, from: data),
            (0.2...0.8).contains(source.duration), !source.parts.isEmpty else { return nil }
      let parts = source.parts.compactMap(Part.init)
      guard parts.count == source.parts.count else { return nil }
      var motion: Motion?
      if let wholeMotion = source.motion {
        guard let parsed = Motion(wholeMotion) else { return nil }
        motion = parsed
      }
      return Clip(duration: source.duration, motion: motion, parts: parts)
    }
  }

  private struct Part {
    struct Source: Decodable {
      struct Pose: Decodable {
        let at: Double
        let path: String
      }

      let stroke: CGFloat
      let rest: String
      let poses: [Pose]?
      let motion: Motion.Source?
    }

    let rest: VectorPath
    let stroke: CGFloat
    let motion: Motion?
    private let keyframes: [(time: Double, path: VectorPath)]

    init?(_ source: Source) {
      guard let rest = VectorPath(source.rest) else { return nil }
      var motion: Motion?
      if let partMotion = source.motion {
        guard let parsed = Motion(partMotion) else { return nil }
        motion = parsed
      }
      self.rest = rest
      self.motion = motion
      stroke = source.stroke
      var keyframes = [(time: 0.0, path: rest)]
      for pose in source.poses ?? [] {
        guard let previous = keyframes.last, pose.at > previous.time, pose.at < 1,
              let path = VectorPath(pose.path), rest.verbs == path.verbs else { return nil }
        keyframes.append((pose.at, path))
      }
      keyframes.append((1, rest))
      self.keyframes = keyframes
    }

    func path(at progress: Double) -> CGPath {
      guard progress > 0, progress < 1,
            let next = keyframes.firstIndex(where: { $0.time > progress }), next > 0 else {
        return rest.cgPath()
      }
      let from = keyframes[next - 1]
      let to = keyframes[next]
      let t = CGFloat((progress - from.time) / (to.time - from.time))
      let eased = t * t * (3 - 2 * t)
      return from.path.cgPath(toward: to.path, fraction: eased)
    }
  }

  /// Turning, scaling and moving a whole shape about an origin. Each channel
  /// has its own keys and runs through them on a monotone cubic, so the
  /// velocity is continuous through every key and never overshoots one; an
  /// overshoot is drawn as a key of its own. Every channel starts at rest and
  /// ends at rest unless its last key sits at 1 (a gear may end whole teeth
  /// further on, which looks the same as where it started).
  private struct Motion {
    struct Source: Decodable {
      struct Key: Decodable {
        let at: Double
        let rotate: Double?
        let scale: Double?
        let scaleX: Double?
        let scaleY: Double?
        let x: Double?
        let y: Double?
      }

      let origin: [Double]
      let keys: [Key]
    }

    private let origin: CGPoint
    private let rotate: Track
    private let scale: Track
    private let scaleX: Track
    private let scaleY: Track
    private let x: Track
    private let y: Track

    init?(_ source: Source) {
      guard source.origin.count == 2, !source.keys.isEmpty else { return nil }
      var previous = 0.0
      for key in source.keys {
        guard key.at > previous, key.at <= 1 else { return nil }
        previous = key.at
      }
      func track(rest: Double, _ value: (Source.Key) -> Double?) -> Track {
        Track(rest: rest, keys: source.keys.compactMap { key in value(key).map { (key.at, $0) } })
      }
      origin = CGPoint(x: source.origin[0], y: source.origin[1])
      rotate = track(rest: 0) { $0.rotate }
      scale = track(rest: 1) { $0.scale }
      scaleX = track(rest: 1) { $0.scaleX }
      scaleY = track(rest: 1) { $0.scaleY }
      x = track(rest: 0) { $0.x }
      y = track(rest: 0) { $0.y }
    }

    func transform(at progress: Double) -> CGAffineTransform {
      let uniform = scale.value(at: progress)
      return CGAffineTransform(translationX: -origin.x, y: -origin.y)
        .concatenating(CGAffineTransform(
          scaleX: CGFloat(uniform * scaleX.value(at: progress)),
          y: CGFloat(uniform * scaleY.value(at: progress))
        ))
        .concatenating(CGAffineTransform(rotationAngle: CGFloat(rotate.value(at: progress) * .pi / 180)))
        .concatenating(CGAffineTransform(
          translationX: origin.x + CGFloat(x.value(at: progress)),
          y: origin.y + CGFloat(y.value(at: progress))
        ))
    }

    /// Monotone cubic Hermite (Fritsch–Carlson) with zero slope at both ends.
    private struct Track {
      private let times: [Double]
      private let values: [Double]
      private let slopes: [Double]

      init(rest: Double, keys: [(Double, Double)]) {
        var points = [(0.0, rest)] + keys
        if let last = points.last, last.0 < 1 { points.append((1, rest)) }
        let times = points.map { $0.0 }
        let values = points.map { $0.1 }
        let count = points.count
        var secants: [Double] = []
        for index in 0..<(count - 1) {
          secants.append((values[index + 1] - values[index]) / (times[index + 1] - times[index]))
        }
        var slopes = [Double](repeating: 0, count: count)
        if count > 2 {
          for index in 1..<(count - 1) {
            let before = secants[index - 1]
            let after = secants[index]
            slopes[index] = before * after <= 0 ? 0 : (before + after) / 2
          }
        }
        for index in 0..<(count - 1) {
          let secant = secants[index]
          guard secant != 0 else {
            slopes[index] = 0
            slopes[index + 1] = 0
            continue
          }
          let a = slopes[index] / secant
          let b = slopes[index + 1] / secant
          let length = a * a + b * b
          if length > 9 {
            let tau = 3 / length.squareRoot()
            slopes[index] = tau * a * secant
            slopes[index + 1] = tau * b * secant
          }
        }
        self.times = times
        self.values = values
        self.slopes = slopes
      }

      func value(at progress: Double) -> Double {
        guard let lastTime = times.last, let lastValue = values.last else { return 0 }
        if progress <= times[0] { return values[0] }
        if progress >= lastTime { return lastValue }
        var index = 0
        while progress > times[index + 1] { index += 1 }
        let span = times[index + 1] - times[index]
        let t = (progress - times[index]) / span
        let t2 = t * t
        let t3 = t2 * t
        return (2 * t3 - 3 * t2 + 1) * values[index]
          + (t3 - 2 * t2 + t) * span * slopes[index]
          + (-2 * t3 + 3 * t2) * values[index + 1]
          + (t3 - t2) * span * slopes[index + 1]
      }
    }
  }

  /// Restricted absolute SVG path syntax. Matching verb sequences let each
  /// track interpolate its own endpoints and Bézier handles continuously.
  private struct VectorPath {
    enum Verb: String {
      case move = "M", line = "L", quad = "Q", cubic = "C", close = "Z"

      var count: Int {
        switch self {
        case .move, .line: return 2
        case .quad: return 4
        case .cubic: return 6
        case .close: return 0
        }
      }
    }

    let verbs: [Verb]
    private let coordinates: [CGFloat]

    init?(_ value: String) {
      var verbs: [Verb] = []
      var coordinates: [CGFloat] = []
      var tokens = value.split(whereSeparator: { $0.isWhitespace }).makeIterator()
      while let token = tokens.next() {
        guard let verb = Verb(rawValue: String(token)) else { return nil }
        verbs.append(verb)
        for _ in 0..<verb.count {
          guard let token = tokens.next(), let number = Double(token), number.isFinite else { return nil }
          coordinates.append(CGFloat(number))
        }
      }
      guard verbs.first == .move else { return nil }
      self.verbs = verbs
      self.coordinates = coordinates
    }

    func cgPath(toward other: VectorPath? = nil, fraction: CGFloat = 0) -> CGPath {
      let result = CGMutablePath()
      var index = 0
      func coordinate(_ position: Int) -> CGFloat {
        let a = coordinates[position]
        guard let other else { return a }
        return a + (other.coordinates[position] - a) * fraction
      }
      func point(_ offset: Int = 0) -> CGPoint {
        CGPoint(x: coordinate(index + offset), y: coordinate(index + offset + 1))
      }
      for verb in verbs {
        switch verb {
        case .move: result.move(to: point())
        case .line: result.addLine(to: point())
        case .quad: result.addQuadCurve(to: point(2), control: point())
        case .cubic: result.addCurve(to: point(4), control1: point(), control2: point(2))
        case .close: result.closeSubpath()
        }
        index += verb.count
      }
      return result
    }
  }
}

private struct Weak<Value: AnyObject> {
  weak var value: Value?
  init(_ value: Value) { self.value = value }
}
