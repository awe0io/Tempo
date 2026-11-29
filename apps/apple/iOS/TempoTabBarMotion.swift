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
  private var start: CFTimeInterval = 0
  private var lastFrame = 0

  static func image(for icon: Icon) -> UIImage? {
    if let image = restImages[icon] { return image }
    guard let clip = clips[icon] else { return nil }
    let image = render(clip, at: 0)
    restImages[icon] = image
    return image
  }

  func play(_ icon: Icon, on item: UITabBarItem, in bar: UITabBar) {
    // Re-tapping midway shouldn't yank the artwork back to its first pose.
    if self.item === item { return }
    stop()
    guard !UIAccessibility.isReduceMotionEnabled, bar.window != nil,
          Self.clips[icon] != nil, let restImage = Self.image(for: icon) else { return }
    self.icon = icon
    self.item = item
    self.bar = bar
    self.restImage = restImage
    start = CACurrentMediaTime()

    let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
    displayLink = link
    link.add(to: .main, forMode: .common)
  }

  func stop() {
    displayLink?.invalidate()
    displayLink = nil
    if let item, let restImage, item.image !== restImage {
      Self.setImage(restImage, on: item)
    }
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
    let elapsed = max(0, link.targetTimestamp - start)
    if elapsed >= clip.duration {
      stop()
      return
    }

    let frame = Int(elapsed * Self.framesPerSecond)
    guard frame != lastFrame else { return }
    lastFrame = frame
    if let image = Self.frameCache[icon]?[frame] {
      Self.setImage(image, on: item)
    } else {
      let progress = Double(frame) / Self.framesPerSecond / clip.duration
      let image = Self.render(clip, at: progress)
      Self.frameCache[icon, default: [:]][frame] = image
      Self.setImage(image, on: item)
    }
  }

  private static func setImage(_ image: UIImage, on item: UITabBarItem) {
    // selectedImage stays nil: both system states take the same frame from
    // this property, including any copies rendered by the glass selection.
    UIView.performWithoutAnimation { item.image = image }
  }

  private static func render(_ clip: Clip, at progress: Double) -> UIImage {
    renderer.image { canvas in
      let context = canvas.cgContext
      if let symbol = clip.symbol, let hub = clip.parts.first {
        drawGear(symbol: symbol, hub: hub, progress: progress, in: context)
        return
      }
      context.translateBy(x: artboard.midX, y: artboard.midY)
      context.scaleBy(x: outlineScale, y: outlineScale)
      context.translateBy(x: -artboard.midX, y: -artboard.midY)
      context.setStrokeColor(UIColor.black.cgColor)
      context.setLineCap(.round)
      context.setLineJoin(.round)
      for part in clip.parts {
        context.setLineWidth(part.stroke)
        context.addPath(part.path(at: progress))
        context.strokePath()
      }
    }.withRenderingMode(.alwaysTemplate)
  }

  /// Keep the existing SF gear. Only the vector aperture that carries its
  /// inner hub deforms; the teeth remain locked in their original position.
  private static func drawGear(symbol: UIImage, hub: Part, progress: Double, in context: CGContext) {
    let glyphLimit: CGFloat = 22
    let scale = glyphLimit / max(symbol.size.width, symbol.size.height)
    let width = symbol.size.width * scale
    let height = symbol.size.height * scale
    let glyphFrame = CGRect(x: artboard.midX - width / 2, y: artboard.midY - height / 2,
                            width: width, height: height)
    let rest = hub.rest.cgPath()
    let moved = hub.path(at: progress)
    let from = rest.boundingBoxOfPath
    let to = moved.boundingBoxOfPath
    guard progress > 0, progress < 1, from != to, !from.isEmpty else {
      symbol.draw(in: glyphFrame)
      return
    }

    // Cut out the hub's original position, then carry the hub into its new
    // path. No tinted duplicate or whole-icon rotation is involved.
    context.saveGState()
    context.addRect(artboard)
    context.addPath(rest)
    context.clip(using: .evenOdd)
    symbol.draw(in: glyphFrame)
    context.restoreGState()

    context.saveGState()
    context.addPath(moved)
    context.clip()
    context.translateBy(x: to.midX, y: to.midY)
    context.scaleBy(x: to.width / from.width, y: to.height / from.height)
    context.translateBy(x: -from.midX, y: -from.midY)
    symbol.draw(in: glyphFrame)
    context.restoreGState()
  }

  private struct Clip {
    private struct Source: Decodable {
      let symbol: String?
      let duration: Double
      let parts: [Part.Source]
    }

    let symbol: UIImage?
    let duration: Double
    let parts: [Part]

    @MainActor
    static func load(_ icon: Icon) -> Clip? {
      guard let url = Bundle.main.url(forResource: "TempoTab-\(icon.rawValue)", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let source = try? JSONDecoder().decode(Source.self, from: data),
            (0.2...0.8).contains(source.duration), !source.parts.isEmpty else { return nil }
      let parts = source.parts.compactMap(Part.init)
      guard parts.count == source.parts.count else { return nil }
      if let name = source.symbol {
        let configuration = UIImage.SymbolConfiguration(pointSize: 21, weight: .medium)
        guard parts.count == 1, let symbol = UIImage(systemName: name, withConfiguration: configuration),
              symbol.size.width > 0, symbol.size.height > 0 else { return nil }
        return Clip(symbol: symbol.withTintColor(.black, renderingMode: .alwaysOriginal),
                    duration: source.duration, parts: parts)
      }
      return Clip(symbol: nil, duration: source.duration, parts: parts)
    }
  }

  private struct Part {
    struct Source: Decodable {
      struct Pose: Decodable {
        let at: Double
        let path: String
      }

      let stroke: CGFloat?
      let rest: String
      let poses: [Pose]?
    }

    let rest: VectorPath
    let stroke: CGFloat
    private let keyframes: [(time: Double, path: VectorPath)]

    init?(_ source: Source) {
      guard let rest = VectorPath(source.rest) else { return nil }
      self.rest = rest
      stroke = source.stroke ?? 2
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
