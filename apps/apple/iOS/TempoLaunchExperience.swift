import SwiftUI
import UIKit

/// Draws the beat-ring app icon natively and hands off to the app.
///
/// The geometry mirrors `assets/branding/tempo-icon-*.svg` on its 120-unit grid:
/// a ring of radius 30 and stroke 11 traced clockwise from 12 o'clock through
/// 280°, and a beat of radius 6.5 centered in the gap at 320°.
///
/// The motion runs as Core Animation layer animations, which the render server
/// plays on its own. The app mounts the React Native runtime on the main thread
/// while the ring is being traced; a SwiftUI `trim` animation is evaluated on
/// the main thread every frame, so it froze for ~130 ms there on every cold
/// launch, and the reveal skipped frames as the first page mounted.
struct TempoLaunchExperience: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Binding var contentVisibility: Double
  let isContentReady: Bool

  let onFinished: () -> Void

  @State private var hasStarted = false
  @State private var revealingApp = false
  @State private var assemblyComplete = false
  @State private var readinessDeadlineReached = false
  @State private var handoffStarted = false

  private var canReveal: Bool {
    assemblyComplete && (isContentReady || readinessDeadlineReached)
  }

  var body: some View {
    BeatRingLaunchView(reduceMotion: reduceMotion, revealing: revealingApp)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .ignoresSafeArea()
      .accessibilityHidden(true)
      .task { await waitForAssembly() }
      .task {
        // Match the runtime host's recovery deadline, so a failed runtime still
        // exposes its reload UI instead of leaving the user on the launch mark.
        do {
          try await Task.sleep(for: .seconds(8))
          readinessDeadlineReached = true
        } catch {}
      }
      .task(id: canReveal) {
        guard canReveal else { return }
        await revealContent()
      }
  }

  /// The layers play the assembly themselves; this only marks when it is done.
  @MainActor
  private func waitForAssembly() async {
    guard !hasStarted else { return }
    hasStarted = true
    do {
      try await Task.sleep(for: .milliseconds(reduceMotion ? 180 : BeatRingLaunchUIView.assemblyMilliseconds))
      try Task.checkCancellation()
      assemblyComplete = true
    } catch {
      // A removed scene must not complete the launch of a replacement scene.
    }
  }

  @MainActor
  private func revealContent() async {
    guard !handoffStarted else { return }
    handoffStarted = true
    // The content goes fully opaque at once under the opaque launch backdrop;
    // the backdrop's own fade (a layer animation) uncovers it.
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) {
      contentVisibility = 1
      revealingApp = true
    }
    do {
      try await Task.sleep(for: .milliseconds(reduceMotion ? 240 : 560))
      try Task.checkCancellation()
      onFinished()
    } catch {}
  }
}

private struct BeatRingLaunchView: UIViewRepresentable {
  let reduceMotion: Bool
  let revealing: Bool

  func makeUIView(context: Context) -> BeatRingLaunchUIView {
    BeatRingLaunchUIView(reduceMotion: reduceMotion)
  }

  func updateUIView(_ view: BeatRingLaunchUIView, context: Context) {
    if revealing { view.reveal() }
  }
}

final class BeatRingLaunchUIView: UIView {
  private static let side: CGFloat = 208
  private static let grid: CGFloat = 120
  private static let ringRadius: CGFloat = 30
  private static let ringStroke: CGFloat = 11
  private static let ringSweep: CGFloat = 280
  private static let beatRadius: CGFloat = 6.5
  private static let beatAngle: CGFloat = 320

  // Same timings as the SwiftUI version this replaces.
  private static let markFade: CFTimeInterval = 0.28
  private static let ringTrace: CFTimeInterval = 0.74
  private static let beatDelay: CFTimeInterval = 0.64
  /// The beat starts landing at 640 ms; the reveal may follow 420 ms later.
  static let assemblyMilliseconds = 1060

  private static let ringInk = UIColor { traits in
    rgb(traits.userInterfaceStyle == .dark ? 0xF4F4F2 : 0x1A1C1F)
  }
  private static let beatInk = rgb(0x339CFF)

  private let reduceMotion: Bool
  private let backdrop = UIView()
  private let mark = UIView()
  private let ring = CAShapeLayer()
  private let beat = CAShapeLayer()
  private var started = false
  private var revealed = false

  init(reduceMotion: Bool) {
    self.reduceMotion = reduceMotion
    super.init(frame: .zero)
    isUserInteractionEnabled = false

    backdrop.backgroundColor = UIColor(named: "TempoLaunchBackground") ?? .systemBackground
    addSubview(backdrop)

    let side = Self.side
    let unit = side / Self.grid
    let middle = CGPoint(x: side / 2, y: side / 2)
    mark.bounds = CGRect(x: 0, y: 0, width: side, height: side)
    mark.layer.opacity = 0
    addSubview(mark)

    let start = -CGFloat.pi / 2
    ring.frame = mark.bounds
    ring.path = UIBezierPath(
      arcCenter: middle,
      radius: Self.ringRadius * unit,
      startAngle: start,
      endAngle: start + Self.ringSweep * .pi / 180,
      clockwise: true
    ).cgPath
    ring.fillColor = nil
    ring.lineWidth = Self.ringStroke * unit
    ring.lineCap = .round
    ring.strokeEnd = 0
    mark.layer.addSublayer(ring)

    let beatDiameter = Self.beatRadius * 2 * unit
    let angle = Self.beatAngle * .pi / 180
    beat.bounds = CGRect(x: 0, y: 0, width: beatDiameter, height: beatDiameter)
    beat.position = CGPoint(
      x: middle.x + sin(angle) * Self.ringRadius * unit,
      y: middle.y - cos(angle) * Self.ringRadius * unit
    )
    beat.path = UIBezierPath(ovalIn: beat.bounds).cgPath
    beat.transform = CATransform3DMakeScale(0, 0, 1)
    mark.layer.addSublayer(beat)

    applyColors()
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: BeatRingLaunchUIView, _) in
      view.applyColors()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    backdrop.frame = bounds
    mark.center = CGPoint(x: bounds.midX, y: bounds.midY)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil else { return }
    applyColors()
    play()
  }

  private func applyColors() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ring.strokeColor = Self.ringInk.resolvedColor(with: traitCollection).cgColor
    beat.fillColor = Self.beatInk.cgColor
    CATransaction.commit()
  }

  /// Commits the whole assembly at once, so later main-thread work cannot
  /// delay or freeze any part of it.
  private func play() {
    guard !started else { return }
    started = true

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    mark.layer.opacity = 1
    ring.strokeEnd = 1
    beat.transform = CATransform3DIdentity
    guard !reduceMotion else { return }

    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0
    fade.toValue = 1
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 0.94
    grow.toValue = 1
    let appear = CAAnimationGroup()
    appear.animations = [fade, grow]
    appear.duration = Self.markFade
    appear.timingFunction = CAMediaTimingFunction(name: .easeOut)
    mark.layer.add(appear, forKey: "appear")

    // The ring is traced like a timer starting.
    let trace = CABasicAnimation(keyPath: "strokeEnd")
    trace.fromValue = 0
    trace.toValue = 1
    trace.duration = Self.ringTrace
    trace.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.20, 1)
    ring.add(trace, forKey: "trace")
    // A zero-length stroke still draws its round cap as a dot.
    let capGuard = CAKeyframeAnimation(keyPath: "opacity")
    capGuard.calculationMode = .discrete
    capGuard.values = [0, 1]
    capGuard.keyTimes = [0, 0.02, 1]
    capGuard.duration = Self.ringTrace
    ring.add(capGuard, forKey: "capGuard")

    // Then the beat lands in the gap with a small overshoot:
    // SwiftUI's spring(response: 0.36, dampingFraction: 0.58).
    let response = 0.36
    let land = CASpringAnimation(keyPath: "transform.scale")
    land.mass = 1
    land.stiffness = pow(2 * .pi / response, 2)
    land.damping = 4 * .pi * 0.58 / response
    land.fromValue = 0
    land.toValue = 1
    land.duration = land.settlingDuration
    land.beginTime = beat.convertTime(CACurrentMediaTime(), from: nil) + Self.beatDelay
    land.fillMode = .backwards
    beat.add(land, forKey: "land")
  }

  func reveal() {
    guard !revealed else { return }
    revealed = true

    let timing = CAMediaTimingFunction(controlPoints: 0.32, 0, 0.20, 1)
    let duration: CFTimeInterval = reduceMotion ? 0.22 : 0.52

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    for layer in [backdrop.layer, mark.layer] {
      let from = layer.presentation()?.opacity ?? layer.opacity
      layer.opacity = 0
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = from
      fade.toValue = 0
      fade.duration = duration
      fade.timingFunction = timing
      layer.add(fade, forKey: "reveal")
    }

    guard !reduceMotion else { return }
    mark.layer.transform = CATransform3DMakeScale(1.32, 1.32, 1)
    let grow = CABasicAnimation(keyPath: "transform.scale")
    grow.fromValue = 1
    grow.toValue = 1.32
    grow.duration = duration
    grow.timingFunction = timing
    mark.layer.add(grow, forKey: "revealScale")
  }
}

private func rgb(_ hex: UInt32) -> UIColor {
  UIColor(
    red: CGFloat((hex >> 16) & 0xFF) / 255,
    green: CGFloat((hex >> 8) & 0xFF) / 255,
    blue: CGFloat(hex & 0xFF) / 255,
    alpha: 1
  )
}
