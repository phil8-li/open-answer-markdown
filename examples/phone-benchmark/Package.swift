// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PhoneBenchmark",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "PhoneBenchmarkCore", targets: ["PhoneBenchmarkCore"]),
        .library(name: "PhoneBenchmarkApp", targets: ["PhoneBenchmarkApp"]),
    ],
    dependencies: [
        .package(path: "../.."),
    ],
    targets: [
        .target(
            name: "PhoneBenchmarkCore",
            dependencies: [
                .product(name: "AnswerMarkdown", package: "open-answer-markdown"),
            ]
        ),
        .target(
            name: "PhoneBenchmarkApp",
            dependencies: [
                "PhoneBenchmarkCore",
                .product(name: "AnswerMarkdown", package: "open-answer-markdown"),
            ]
        ),
        .testTarget(
            name: "PhoneBenchmarkCoreTests",
            dependencies: [
                "PhoneBenchmarkCore",
                .product(name: "AnswerMarkdown", package: "open-answer-markdown"),
            ]
        ),
    ]
)
