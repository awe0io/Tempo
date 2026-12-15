import UIKit
import UniformTypeIdentifiers

/// The system file picker and share sheet for OPML import and export, shown
/// over whatever is on screen (the runtime's own sheets included).
@MainActor
final class TempoRSSFiles: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  static let shared = TempoRSSFiles()
  private var pick: CheckedContinuation<URL?, Never>?

  /// The file the user chose, or nil if they cancelled.
  func pickOPML() async throws -> URL? {
    guard pick == nil else { return nil }
    let presenter = try Self.presenter()
    // OPML has no system type; most exports end in .opml or .xml.
    let types = [UTType(filenameExtension: "opml"), .xml, .plainText].compactMap { $0 }
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
    picker.allowsMultipleSelection = false
    picker.delegate = self
    picker.presentationController?.delegate = self
    return await withCheckedContinuation { continuation in
      pick = continuation
      presenter.present(picker, animated: true)
    }
  }

  func share(_ data: Data, fileName: String) throws {
    let presenter = try Self.presenter()
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(fileName)
    try data.write(to: url, options: .atomic)
    let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
    controller.completionWithItemsHandler = { _, _, _, _ in
      try? FileManager.default.removeItem(at: url)
    }
    // iPad shows it as a popover, which needs somewhere to point.
    if let popover = controller.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
      popover.permittedArrowDirections = []
    }
    presenter.present(controller, animated: true)
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    finish(urls.first)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(nil)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish(nil)
  }

  private func finish(_ url: URL?) {
    pick?.resume(returning: url)
    pick = nil
  }

  private static func presenter() throws -> UIViewController {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }),
          var presenter = scene.windows.first(where: \.isKeyWindow)?.rootViewController else {
      throw TempoRSSFilesError.unavailable
    }
    while let presented = presenter.presentedViewController, !presented.isBeingDismissed {
      presenter = presented
    }
    return presenter
  }
}

enum TempoRSSFilesError: LocalizedError {
  case unavailable
  case tooLarge

  var errorDescription: String? {
    switch self {
    case .unavailable: TempoL10n.string("现在无法打开文件")
    case .tooLarge: TempoL10n.string("文件太大，不像是订阅列表")
    }
  }
}
