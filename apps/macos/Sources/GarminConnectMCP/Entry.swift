import SwiftUI

/// Chooses between the normal app and the invisible background modes before any window exists.
@main
enum Entry {
    static func main() {
        if CommandLine.arguments.contains(BackgroundAgent.flag) {
            BackgroundAgent.runRegistration()
        } else if CommandLine.arguments.contains(BackgroundAgent.unregisterFlag) {
            BackgroundAgent.runUnregistration()
        } else if BackgroundUpdate.isRequested {
            BackgroundUpdate.run()
        } else {
            GarminConnectMCPApp.main()
        }
    }
}
