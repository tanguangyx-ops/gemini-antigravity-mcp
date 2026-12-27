// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "GeminiReviewKit",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "GeminiReviewKit", targets: ["GeminiReviewKit"]),
        .executable(name: "GeminiHub", targets: ["GeminiHub"]),
    ],
    targets: [
        .target(name: "GeminiReviewKit"),
        .executableTarget(name: "GeminiHub", dependencies: ["GeminiReviewKit"]),
        .testTarget(name: "GeminiReviewKitTests", dependencies: ["GeminiReviewKit"]),
    ]
)
