// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "OPLLink",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [
        .library(name: "LinkCore", targets: ["LinkCore"]),
        .executable(name: "OPLLinkMenuBar", targets: ["OPLLinkMenuBar"])
    ],
    dependencies: [
        .package(url: "https://github.com/swift-libp2p/swift-noise.git", revision: "0adfd28786322784860fb3c8f228591c6e8fd92f"),
        .package(url: "https://github.com/apple/swift-crypto.git", exact: "4.0.0"),
        .package(url: "https://github.com/stasel/WebRTC.git", exact: "157.0.0"),
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.10.1"),
        .package(url: "https://github.com/gaofeng21cn/opl-menubar-kit", from: "0.4.1")
    ],
    targets: [
        .target(name: "LinkCore", dependencies: [.product(name: "Noise", package: "swift-noise"), .product(name: "Crypto", package: "swift-crypto"), .product(name: "WebRTC", package: "WebRTC")]),
        .testTarget(name: "LinkCoreTests", dependencies: ["LinkCore"], resources: [.copy("Fixtures")]),
        .executableTarget(
            name: "OPLLinkMenuBar",
            dependencies: [
                .product(name: "Sparkle", package: "Sparkle", condition: .when(platforms: [.macOS])),
                .product(name: "OPLMacMenuBarKit", package: "opl-menubar-kit", condition: .when(platforms: [.macOS])),
                .product(name: "OPLFleetBridgeKit", package: "opl-menubar-kit", condition: .when(platforms: [.macOS]))
            ],
            path: "Sources/OPLLinkMenuBar",
            linkerSettings: [
                .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"], .when(platforms: [.macOS]))
            ]
        ),
        .testTarget(name: "OPLLinkMenuBarTests", dependencies: ["OPLLinkMenuBar"], path: "Tests/OPLLinkMenuBarTests")
    ]
)
