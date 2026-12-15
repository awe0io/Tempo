import Foundation

/// The escape hatch for a downloaded page update that never starts: drop
/// every downloaded update so expo-updates launches the bundle embedded in
/// this install. The reset runs at the next launch, before the runtime opens
/// its update database. A bad update can still download again later; the fix
/// for that is publishing a known-good update (ios-ota.yml, recovery mode).
enum TempoRuntimeRecovery {
  private static let pendingKey = "tempo.runtime.useEmbeddedOnNextLaunch"

  static var resetPending: Bool {
    UserDefaults.standard.bool(forKey: pendingKey)
  }

  static func requestReset() {
    UserDefaults.standard.set(true, forKey: pendingKey)
  }

  static func applyPendingReset() {
    guard resetPending else { return }
    UserDefaults.standard.removeObject(forKey: pendingKey)
    // expo-updates keeps its database and downloaded bundles here.
    guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return }
    try? FileManager.default.removeItem(at: support.appendingPathComponent(".expo-internal", isDirectory: true))
  }
}
