// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "OPLLink",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [.library(name: "LinkCore", targets: ["LinkCore"])],
    targets: [.target(name: "LinkCore"), .testTarget(name: "LinkCoreTests", dependencies: ["LinkCore"])]
)
