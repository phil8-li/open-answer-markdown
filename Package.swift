// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "AnswerMarkdown",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "AnswerMarkdown", targets: ["AnswerMarkdown"])],
    targets: [
        .target(name: "AnswerMarkdown"),
        .testTarget(name: "AnswerMarkdownTests", dependencies: ["AnswerMarkdown"], resources: [.copy("cases.json")])
    ]
)
