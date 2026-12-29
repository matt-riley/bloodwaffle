// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "WaffleUI",
    platforms: [.macOS(.v15)],
    products: [.library(name: "WaffleUI", type: .static, targets: ["WaffleUI"])],
    dependencies: [
        .package(url: "https://github.com/Lakr233/libghostty-spm.git", exact: "2.2.2026122402")
    ],
    targets: [
        .target(name: "WaffleUI", dependencies: [.product(name: "GhosttyTerminal", package: "libghostty-spm")], path: ".",
                sources: ["App", "Models", "Services", "Stores", "Views"])
    ]
)
