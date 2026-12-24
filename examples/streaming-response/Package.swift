// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "StreamingResponseNative",
    platforms: [.iOS(.v16), .macOS(.v13)],
    dependencies: [
        .package(path: "../.."),
    ],
    targets: [
        .testTarget(
            name: "StreamingResponseNativeTests",
            dependencies: [
                .product(name: "AnswerMarkdown", package: "open-answer-markdown"),
            ],
            path: "tests/StreamingResponseNativeTests",
            resources: [.copy("fixture.json")]
        ),
    ]
)
