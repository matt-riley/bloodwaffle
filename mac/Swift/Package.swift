// swift-tools-version: 6.2
import PackageDescription

// WaffleCore is everything the native integration harness exercises, without
// Ghostty. WaffleUI is the rest of the app.
let core = ["Editing", "Models", "Services", "Stores"]
let ui = ["App", "Views"]
// Core and UI share this directory, so each excludes what belongs to the others.
let others = ["NativeIntegration", "Package.resolved"]

let package = Package(
    name: "WaffleUI",
    platforms: [.macOS(.v26)],
    products: [
        .library(name: "WaffleUI", type: .static, targets: ["WaffleUI"]),
        .executable(name: "NativeIntegration", targets: ["NativeIntegration"]),
    ],
    dependencies: [
        .package(url: "https://github.com/Lakr233/libghostty-spm.git", exact: "2.2.2026122402")
    ],
    targets: [
        .target(name: "WaffleCore", path: ".", exclude: ui + others, sources: core),
        .target(name: "WaffleUI", dependencies: ["WaffleCore", .product(name: "GhosttyTerminal", package: "libghostty-spm")],
                path: ".", exclude: core + others, sources: ui),
        // tests/mac-window.swift has its own entry point and is built with swiftc.
        .executableTarget(name: "NativeIntegration", dependencies: ["WaffleCore"], path: "NativeIntegration",
                          // Optimising the long test bodies costs minutes and proves nothing.
                          swiftSettings: [.unsafeFlags(["-Onone"])]),
    ]
)
