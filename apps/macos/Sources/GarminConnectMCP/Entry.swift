import SwiftUI

/// Chooses between the normal app and the invisible background updater before any window exists.
@main
enum Entry {
    static func main() {
        if BackgroundUpdate.isRequested {
            BackgroundUpdate.run()
        } else {
            GarminConnectMCPApp.main()
        }
    }
}
