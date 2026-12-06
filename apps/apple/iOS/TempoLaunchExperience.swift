import SwiftUI

/// Draws the beat-ring app icon natively and hands off to the app.
///
/// The geometry mirrors `assets/branding/tempo-icon-*.svg` on its 120-unit grid:
/// a ring of radius 30 and stroke 11 traced clockwise from 12 o'clock through
/// 280°, and a beat of radius 6.5 centered in the gap at 320°.
struct TempoLaunchExperience: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Binding var contentVisibility: Double
  let isContentReady: Bool

  let onFinished: () -> Void

  @State private var hasStarted = false
  @State private var markVisible = false
  @State private var ringProgress: CGFloat = 0
  @State private var beatScale: CGFloat = 0
  @State private var revealingApp = false
  @State private var assemblyComplete = false
  @State private var readinessDeadlineReached = false
  @State private var handoffStarted = false

  private var canReveal: Bool {
    assemblyComplete && (isContentReady || readinessDeadlineReached)
  }

  var body: some View {
    ZStack {
      TempoPalette.background
        .opacity(revealingApp ? 0 : 1)

      BeatRingMark(ringProgress: ringProgress, beatScale: beatScale)
        .frame(width: 208, height: 208)
        .scaleEffect(revealScale)
        .opacity(markVisible && !revealingApp ? 1 : 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .ignoresSafeArea()
    .accessibilityHidden(true)
    .task { await playOnce() }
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

  private var revealScale: CGFloat {
    if reduceMotion { return 1 }
    if revealingApp { return 1.32 }
    return markVisible ? 1 : 0.94
  }

  @MainActor
  private func playOnce() async {
    guard !hasStarted else { return }
    hasStarted = true

    do {
      if reduceMotion {
        markVisible = true
        ringProgress = 1
        beatScale = 1
        try await Task.sleep(for: .milliseconds(180))
      } else {
        withAnimation(.easeOut(duration: 0.28)) {
          markVisible = true
        }
        // The ring is traced like a timer starting.
        withAnimation(.timingCurve(0.45, 0, 0.20, 1, duration: 0.74)) {
          ringProgress = 1
        }
        try await Task.sleep(for: .milliseconds(640))
        // Then the beat lands in the gap with a small overshoot.
        withAnimation(.spring(response: 0.36, dampingFraction: 0.58)) {
          beatScale = 1
        }
        try await Task.sleep(for: .milliseconds(420))
      }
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
    withAnimation(.timingCurve(0.32, 0, 0.20, 1, duration: reduceMotion ? 0.22 : 0.52)) {
      revealingApp = true
      contentVisibility = 1
    }
    do {
      try await Task.sleep(for: .milliseconds(reduceMotion ? 240 : 560))
      try Task.checkCancellation()
      onFinished()
    } catch {}
  }
}

private struct BeatRingMark: View {
  var ringProgress: CGFloat
  var beatScale: CGFloat

  private static let grid: CGFloat = 120
  private static let ringRadius: CGFloat = 30
  private static let ringStroke: CGFloat = 11
  private static let ringSweep: CGFloat = 280.0 / 360.0
  private static let beatRadius: CGFloat = 6.5
  private static let beatAngle: Double = 320

  private static let ringInk = Color.adaptive(lightHex: 0x1A1C1F, darkHex: 0xF4F4F2)
  private static let beatInk = Color.adaptive(lightHex: 0x339CFF, darkHex: 0x339CFF)

  var body: some View {
    GeometryReader { proxy in
      let unit = min(proxy.size.width, proxy.size.height) / Self.grid
      let diameter = Self.ringRadius * 2 * unit
      let angle = Self.beatAngle * .pi / 180
      let beatOffset = CGSize(
        width: sin(angle) * Self.ringRadius * unit,
        height: -cos(angle) * Self.ringRadius * unit
      )

      ZStack {
        Circle()
          .trim(from: 0, to: Self.ringSweep * ringProgress)
          .stroke(Self.ringInk, style: StrokeStyle(lineWidth: Self.ringStroke * unit, lineCap: .round))
          .rotationEffect(.degrees(-90))
          .frame(width: diameter, height: diameter)
          // A zero-length trim still draws its round cap as a dot.
          .opacity(ringProgress > 0.001 ? 1 : 0)

        Circle()
          .fill(Self.beatInk)
          .frame(width: Self.beatRadius * 2 * unit, height: Self.beatRadius * 2 * unit)
          .scaleEffect(beatScale)
          .offset(beatOffset)
      }
      .frame(width: proxy.size.width, height: proxy.size.height)
    }
  }
}
