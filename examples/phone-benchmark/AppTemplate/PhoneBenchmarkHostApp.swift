import PhoneBenchmarkApp
import SwiftUI

/// Copy this file into an Xcode iOS App target that depends on the local
/// `examples/phone-benchmark` Swift package to run on a physical iPhone.
@main
struct PhoneBenchmarkHostApp: App {
  var body: some Scene {
    WindowGroup {
      PhoneBenchmarkRootView()
    }
  }
}
