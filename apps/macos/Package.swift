// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "GarminConnectMCP",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "GarminConnectMCP", targets: ["GarminConnectMCP"])],
    dependencies: [
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0"),
    ],
    targets: [
        .executableTarget(
            name: "GarminConnectMCP",
            dependencies: [.product(name: "Sparkle", package: "Sparkle")],
            path: "Sources/GarminConnectMCP",
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
    ]
)
