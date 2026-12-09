// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "OPLLink",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [
        .library(name: "LinkCore", targets: ["LinkCore"])
    ],
    dependencies: [
        .package(url: "https://github.com/apple/swift-crypto.git", exact: "4.0.0")
    ],
    targets: [
        .target(
            name: "LinkCore",
            dependencies: [
                .product(name: "Crypto", package: "swift-crypto")
            ]
        ),
        .testTarget(
            name: "LinkCoreTests",
            dependencies: ["LinkCore"],
            exclude: ["Fixtures"]
        )
    ]
)
