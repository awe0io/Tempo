import AVFoundation
import SwiftUI
import UIKit
import VisionKit

@MainActor
final class TempoPairingCoordinator: NSObject, UIAdaptivePresentationControllerDelegate {
  static let shared = TempoPairingCoordinator()
  private var controller: UIViewController?

  func present(store: AppStore) throws {
    guard controller == nil else { return }
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }),
          var presenter = scene.windows.first(where: \.isKeyWindow)?.rootViewController else {
      throw TempoPairingError.cameraUnavailable
    }
    while let presented = presenter.presentedViewController { presenter = presented }
    let host = UIHostingController(rootView: TempoPairingView(store: store) { [weak self] in self?.close() })
    host.modalPresentationStyle = .pageSheet
    host.sheetPresentationController?.detents = [.large()]
    host.sheetPresentationController?.prefersGrabberVisible = true
    host.presentationController?.delegate = self
    controller = host
    presenter.present(host, animated: true)
  }

  private func close() {
    controller?.dismiss(animated: true)
    controller = nil
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    controller = nil
  }
}

private struct TempoPairingView: View {
  @ObservedObject var store: AppStore
  let onClose: () -> Void
  @State private var scanning = false
  @State private var permissionDenied = false
  @State private var unavailable = false
  @State private var invitation: TempoPairingInvitation?
  @State private var problem: String?
  @State private var pairing = false
  @State private var paired = false
  @State private var pairingTask: Task<Void, Never>?
  @State private var torchOn = false
  /// Counts torch taps; only the latest tap's answer may turn the button back.
  @State private var torchRequest = 0
  @AppStorage(TempoPreferenceKey.appearance) private var appearance = "system"

  var body: some View {
    NavigationStack {
      ZStack {
        TempoPalette.background.ignoresSafeArea()
        if paired {
          VStack(spacing: 18) {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 52)).foregroundStyle(TempoPalette.accent)
            Text(TempoL10n.string("配对成功")).font(.title2.weight(.semibold))
            Text(TempoL10n.string("已保存连接，任务将在后台自动同步")).foregroundStyle(TempoPalette.quiet)
            Button(TempoL10n.string("完成"), action: onClose).buttonStyle(.borderedProminent).tint(TempoPalette.accentFill)
          }.padding(24).multilineTextAlignment(.center)
        } else if let invitation {
          VStack(spacing: 20) {
            Image(systemName: "network").font(.system(size: 42)).foregroundStyle(TempoPalette.accent)
            Text(TempoL10n.string("连接这台服务器？")).font(.title2.weight(.semibold))
            Text(invitation.server).font(.body).textSelection(.enabled).multilineTextAlignment(.center)
            Text(TempoL10n.string("请确认这是你自己的服务器。配对后，本机数据会按同步规则与服务器合并。"))
              .font(.subheadline).foregroundStyle(TempoPalette.quiet).multilineTextAlignment(.center)
            if let problem { Text(problem).font(.subheadline).foregroundStyle(TempoPalette.danger).multilineTextAlignment(.center) }
            if pairing {
              ProgressView(TempoL10n.string("正在配对并验证连接…"))
            } else if problem != nil {
              Button(TempoL10n.string("重新扫码")) { self.invitation = nil; problem = nil; scanning = true }
                .buttonStyle(.borderedProminent).tint(TempoPalette.accentFill)
            } else {
              VStack(spacing: 12) {
                Button { pair(invitation) } label: { Text(TempoL10n.string("确认配对")).tempoChoiceLabel() }
                  .buttonStyle(.borderedProminent).tint(TempoPalette.accentFill)
                Button { self.invitation = nil; scanning = true } label: { Text(TempoL10n.string("重新扫码")).tempoChoiceLabel() }
                  .buttonStyle(.bordered).tint(TempoPalette.accent)
              }.buttonBorderShape(.capsule)
            }
          }.padding(28)
        } else if scanning {
          PairingCamera { text in
            do {
              invitation = try TempoPairingInvitation.parse(text)
              problem = nil
              setTorch(false)
              scanning = false
            } catch { problem = error.localizedDescription }
          } onUnavailable: {
            scanning = false
            unavailable = true
          }
          .ignoresSafeArea()
          scannerChrome
        } else {
          VStack(spacing: 18) {
            Image(systemName: "qrcode.viewfinder").font(.system(size: 44)).foregroundStyle(TempoPalette.accent)
            if permissionDenied {
              Text(TempoL10n.string("请允许相机访问以扫描配对二维码")).multilineTextAlignment(.center)
              VStack(spacing: 12) {
                Button {
                  guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                  UIApplication.shared.open(url)
                } label: { Text(TempoL10n.string("打开系统设置")).tempoChoiceLabel() }
                  .buttonStyle(.borderedProminent).tint(TempoPalette.accentFill)
                Button { Task { await prepareCamera() } } label: { Text(TempoL10n.string("重新检查权限")).tempoChoiceLabel() }
                  .buttonStyle(.bordered).tint(TempoPalette.accent)
              }.buttonBorderShape(.capsule)
            } else if unavailable {
              Text(TempoL10n.string("当前设备无法使用扫码，请检查相机权限")).multilineTextAlignment(.center)
            } else { ProgressView() }
          }.padding(28)
        }
      }
      .foregroundStyle(TempoPalette.ink)
      .navigationTitle(TempoL10n.string("扫码配对"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button(TempoL10n.string("取消"), action: onClose).disabled(pairing) } }
      // The camera fills the sheet; its own controls float over it.
      .toolbar(scanning ? .hidden : .visible, for: .navigationBar)
    }
    .interactiveDismissDisabled(pairing)
    .preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
    .task { await prepareCamera() }
    .onDisappear {
      pairingTask?.cancel()
      setTorch(false)
    }
  }

  /// Close and torch buttons over the camera, the title between them, and
  /// what to scan in a card at the bottom.
  private var scannerChrome: some View {
    VStack(spacing: 0) {
      ZStack {
        Text(TempoL10n.string("扫码配对"))
          .font(.headline)
          .foregroundStyle(.white)
          .shadow(color: .black.opacity(0.35), radius: 6)
        HStack {
          scannerButton(symbol: "xmark", label: TempoL10n.string("取消"), action: onClose)
          Spacer()
          if PairingTorch.isAvailable {
            scannerButton(
              symbol: torchOn ? "flashlight.on.fill" : "flashlight.off.fill",
              label: TempoL10n.string(torchOn ? "关闭手电筒" : "打开手电筒"),
              highlighted: torchOn
            ) { setTorch(!torchOn) }
          }
        }
      }
      .padding(.horizontal, 20)
      .padding(.top, 28)

      Spacer()

      HStack(alignment: .top, spacing: 12) {
        Image(systemName: problem == nil ? "qrcode" : "exclamationmark.triangle.fill")
          .font(.system(size: 22, weight: .semibold))
          .foregroundStyle(problem == nil ? Color.white : Color.orange)
          .frame(width: 28, height: 28)
        VStack(alignment: .leading, spacing: 4) {
          Text(problem ?? TempoL10n.string("将二维码放入框内"))
            .font(.headline)
            .foregroundStyle(.white)
          Text(TempoL10n.string("在服务器终端运行 tempo-sync pair 生成，5 分钟内有效"))
            .font(.subheadline)
            .foregroundStyle(.white.opacity(0.72))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(16)
      .scannerGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: false)
      .environment(\.colorScheme, .dark)
      .padding(.horizontal, 20)
      .padding(.bottom, 28)
      .accessibilityElement(children: .combine)
      .animation(.easeInOut(duration: 0.2), value: problem)
    }
  }

  /// A round Liquid Glass button over the camera, like the Camera app's own.
  /// A lit torch tints the glass and turns its glyph yellow.
  private func scannerButton(symbol: String, label: String, highlighted: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(highlighted ? Color.yellow : Color.white)
        .contentTransition(.symbolEffect(.replace))
        .frame(width: 48, height: 48)
        .contentShape(Circle())
        .scannerGlass(in: Circle(), tint: highlighted ? Color.yellow.opacity(0.28) : nil)
        .environment(\.colorScheme, .dark)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
    .accessibilityAddTraits(highlighted ? .isSelected : [])
  }

  /// The button answers at once; the light follows off the main thread, and
  /// the button turns back if the device refused.
  private func setTorch(_ on: Bool) {
    if on && torchOn { return }
    torchOn = on
    torchRequest += 1
    let request = torchRequest
    PairingTorch.set(on) { applied in
      // On, off, on: a failed first "on" must not undo the latest one, which
      // asks for the same value.
      guard request == torchRequest else { return }
      if applied != torchOn { torchOn = applied }
    }
  }

  @MainActor private func prepareCamera() async {
    let allowed: Bool
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: allowed = true
    case .notDetermined: allowed = await AVCaptureDevice.requestAccess(for: .video)
    default: allowed = false
    }
    guard !Task.isCancelled else { return }
    permissionDenied = !allowed
    unavailable = allowed && (!DataScannerViewController.isSupported || !DataScannerViewController.isAvailable)
    scanning = allowed && !unavailable
  }

  private func pair(_ invitation: TempoPairingInvitation) {
    guard !pairing else { return }
    pairing = true
    pairingTask = Task { @MainActor in
      do {
        let token = try await TempoPairingClient.redeem(invitation)
        try Task.checkCancellation()
        var settings = store.syncSettings
        settings.serverURL = invitation.server
        settings.token = token
        if settings.deviceName.isEmpty { settings.deviceName = UIDevice.current.name }
        settings.autoSync = true
        try store.saveSyncSettings(settings)
        paired = true
        if UserDefaults.standard.object(forKey: TempoPreferenceKey.haptics) as? Bool != false {
          UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
        Task { await store.syncNow() }
      } catch {
        if !Task.isCancelled { problem = error.localizedDescription }
      }
      pairing = false
    }
  }
}

/// The back camera's light. The scanner doesn't offer one, but the torch
/// belongs to the device, so it can be switched while the scanner runs.
///
/// The light must be switched on the camera the scanner is actually
/// running. The scanner picks its own (on most iPhones a multi-lens camera,
/// for close focus); switching the torch on the plain wide camera instead
/// took the hardware away from the scanner and froze the picture for as
/// long as the light was on. So the running session's camera is taken from
/// its start notice, and the default camera is only a fallback.
///
/// Locking a device waits on the session, so the switch happens on a queue
/// of its own rather than on the main thread.
private enum PairingTorch {
  private static let fallback = AVCaptureDevice.default(for: .video)
  private static let queue = DispatchQueue(label: "one.darker.tempo.pairing-torch", qos: .userInitiated)
  /// The camera of the scanner's running session.
  @MainActor static var sessionDevice: AVCaptureDevice?

  static var isAvailable: Bool { fallback?.hasTorch ?? false }

  /// Remembers the camera of a session that just started running.
  @MainActor static func adopt(_ session: AVCaptureSession) {
    let cameras = session.inputs.compactMap { ($0 as? AVCaptureDeviceInput)?.device }
    if let camera = cameras.first(where: { $0.hasTorch }) { sessionDevice = camera }
  }

  /// Calls back on the main thread with whether the torch is on afterwards.
  @MainActor static func set(_ on: Bool, completion: @escaping @MainActor (Bool) -> Void) {
    let device = sessionDevice ?? fallback
    queue.async {
      let applied = apply(on, on: device)
      Task { @MainActor in completion(applied) }
    }
  }

  private static func apply(_ on: Bool, on device: AVCaptureDevice?) -> Bool {
    guard let device, device.hasTorch else { return false }
    do {
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      if on {
        try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
      } else {
        device.torchMode = .off
      }
      return on
    } catch {
      return false
    }
  }
}

private struct PairingCamera: UIViewControllerRepresentable {
  let onCode: (String) -> Void
  let onUnavailable: () -> Void
  func makeUIViewController(context: Context) -> PairingCameraController {
    PairingCameraController(onCode: onCode, onUnavailable: onUnavailable)
  }
  func updateUIViewController(_ controller: PairingCameraController, context: Context) {}
}

private final class PairingCameraController: UIViewController, DataScannerViewControllerDelegate {
  private let scanner = DataScannerViewController(
    recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
    recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false,
    // Our own frame and card say what to do; the system's guidance asked for
    // a "barcode" and its highlight floated apart from the frame.
    isPinchToZoomEnabled: true, isGuidanceEnabled: false, isHighlightingEnabled: false
  )
  private let viewfinder = PairingViewfinder()
  private let onCode: (String) -> Void
  private let onUnavailable: () -> Void
  private var lastCode: String?
  private var started = false
  private var runningObserver: NSObjectProtocol?
  private var revealed = false
  private var revealAt: Date?
  private var revealTimer: Timer?

  init(onCode: @escaping (String) -> Void, onUnavailable: @escaping () -> Void) {
    self.onCode = onCode
    self.onUnavailable = onUnavailable
    super.init(nibName: nil, bundle: nil)
    scanner.delegate = self
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
  override func viewDidLoad() {
    super.viewDidLoad()
    addChild(scanner)
    view.addSubview(scanner.view)
    view.backgroundColor = .black
    scanner.view.frame = view.bounds
    scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // Hidden until the capture session runs: the first frames used to sit
    // still while scanning was set up on an already visible preview.
    scanner.view.alpha = 0
    scanner.didMove(toParent: self)
    runningObserver = NotificationCenter.default.addObserver(
      forName: .AVCaptureSessionDidStartRunning, object: nil, queue: .main
    ) { [weak self] note in
      let session = note.object as? AVCaptureSession
      MainActor.assumeIsolated {
        if let session { PairingTorch.adopt(session) }
        self?.revealPicture(after: 0.12)
      }
    }
    viewfinder.frame = view.bounds
    viewfinder.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(viewfinder)
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    // Only a code inside the frame counts. Set only when it moves: every
    // assignment makes the scanner reconfigure, and layout runs many times
    // while the sheet slides up.
    let area = viewfinder.scanArea(in: scanner.view.bounds).integral
    guard !area.isEmpty, area != scanner.regionOfInterest else { return }
    scanner.regionOfInterest = area
  }
  // Scanning starts before the preview shows, so the session is set up once
  // instead of being reconfigured under a running picture.
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    started = (try? scanner.startScanning()) != nil
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if !started {
      do { try scanner.startScanning(); started = true } catch { onUnavailable(); return }
    }
    // Shown anyway if the session's notice never comes.
    revealPicture(after: 1.2)
  }
  override func viewWillDisappear(_ animated: Bool) {
    scanner.stopScanning()
    started = false
    super.viewWillDisappear(animated)
  }
  deinit {
    if let runningObserver { NotificationCenter.default.removeObserver(runningObserver) }
    revealTimer?.invalidate()
  }

  /// Fades the picture in after `delay`. The wait is a cancellable timer, not
  /// a delayed animation: a delayed animation sets `alpha` to 1 at once, so a
  /// session that starts sooner couldn't cut the 1.2 s fallback short.
  private func revealPicture(after delay: TimeInterval) {
    guard !revealed else { return }
    let deadline = Date().addingTimeInterval(delay)
    if let scheduled = revealAt, scheduled <= deadline { return }
    revealAt = deadline
    revealTimer?.invalidate()
    revealTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, !self.revealed else { return }
        self.revealed = true
        UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
          self.scanner.view.alpha = 1
        }
      }
    }
  }
  func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
    for case .barcode(let code) in addedItems {
      guard let text = code.payloadStringValue, text != lastCode else { continue }
      lastCode = text
      let valid = (try? TempoPairingInvitation.parse(text)) != nil
      if valid {
        dataScanner.stopScanning()
        viewfinder.confirm()
      }
      if UserDefaults.standard.object(forKey: TempoPreferenceKey.haptics) as? Bool != false {
        UINotificationFeedbackGenerator().notificationOccurred(valid ? .success : .warning)
      }
      onCode(text)
      break
    }
  }
}

/// Dims the camera around a rounded square and marks its corners. It ignores
/// touches, so pinching to zoom still reaches the scanner underneath.
private final class PairingViewfinder: UIView {
  private let dim = CAShapeLayer()
  private let corners = CAShapeLayer()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    dim.fillRule = .evenOdd
    dim.fillColor = UIColor.black.withAlphaComponent(0.5).cgColor
    corners.fillColor = UIColor.clear.cgColor
    corners.strokeColor = UIColor.white.cgColor
    corners.lineWidth = 5
    corners.lineCap = .round
    corners.lineJoin = .round
    layer.addSublayer(dim)
    layer.addSublayer(corners)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  /// The square, a little above the middle so the card below doesn't crowd it.
  func scanArea(in bounds: CGRect) -> CGRect {
    let side = min(bounds.width - 96, 280)
    return CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2 - 40, width: side, height: side)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let square = scanArea(in: bounds)
    let radius: CGFloat = 28
    let path = UIBezierPath(rect: bounds)
    path.append(UIBezierPath(roundedRect: square, cornerRadius: radius))
    dim.frame = bounds
    dim.path = path.cgPath
    corners.frame = bounds
    corners.path = Self.cornerPath(square, radius: radius, arm: 40).cgPath
  }

  /// The frame turns to the accent once a valid code is read.
  func confirm() {
    let color = UIColor.systemBlue.cgColor
    let change = CABasicAnimation(keyPath: "strokeColor")
    change.fromValue = corners.strokeColor
    change.toValue = color
    change.duration = 0.18
    corners.strokeColor = color
    corners.add(change, forKey: "confirm")
  }

  private static func cornerPath(_ square: CGRect, radius: CGFloat, arm: CGFloat) -> UIBezierPath {
    let path = UIBezierPath()
    let (minX, minY, maxX, maxY) = (square.minX, square.minY, square.maxX, square.maxY)
    // Top left, top right, bottom right, bottom left: an arm along each edge
    // and the rounded corner between them.
    path.move(to: CGPoint(x: minX, y: minY + arm))
    path.addLine(to: CGPoint(x: minX, y: minY + radius))
    path.addArc(withCenter: CGPoint(x: minX + radius, y: minY + radius), radius: radius, startAngle: .pi, endAngle: .pi * 1.5, clockwise: true)
    path.addLine(to: CGPoint(x: minX + arm, y: minY))
    path.move(to: CGPoint(x: maxX - arm, y: minY))
    path.addLine(to: CGPoint(x: maxX - radius, y: minY))
    path.addArc(withCenter: CGPoint(x: maxX - radius, y: minY + radius), radius: radius, startAngle: .pi * 1.5, endAngle: 0, clockwise: true)
    path.addLine(to: CGPoint(x: maxX, y: minY + arm))
    path.move(to: CGPoint(x: maxX, y: maxY - arm))
    path.addLine(to: CGPoint(x: maxX, y: maxY - radius))
    path.addArc(withCenter: CGPoint(x: maxX - radius, y: maxY - radius), radius: radius, startAngle: 0, endAngle: .pi / 2, clockwise: true)
    path.addLine(to: CGPoint(x: maxX - arm, y: maxY))
    path.move(to: CGPoint(x: minX + arm, y: maxY))
    path.addLine(to: CGPoint(x: minX + radius, y: maxY))
    path.addArc(withCenter: CGPoint(x: minX + radius, y: maxY - radius), radius: radius, startAngle: .pi / 2, endAngle: .pi, clockwise: true)
    path.addLine(to: CGPoint(x: minX, y: maxY - arm))
    return path
  }
}

private extension View {
  /// Liquid Glass on iOS 26, the nearest material before it.
  @ViewBuilder
  func scannerGlass<S: Shape>(in shape: S, tint: Color? = nil, interactive: Bool = true) -> some View {
    if #available(iOS 26.0, *) {
      self.glassEffect(scannerGlassStyle(tint: tint, interactive: interactive), in: shape)
    } else {
      self.background {
        shape.fill(.ultraThinMaterial)
        if let tint { shape.fill(tint) }
      }
    }
  }
}

@available(iOS 26.0, *)
private func scannerGlassStyle(tint: Color?, interactive: Bool) -> Glass {
  var glass = Glass.regular
  if let tint { glass = glass.tint(tint) }
  if interactive { glass = glass.interactive() }
  return glass
}
