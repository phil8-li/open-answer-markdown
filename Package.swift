// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "AnswerMarkdown",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "AnswerMarkdown", targets: ["AnswerMarkdown"])],
    targets: [
        .target(name: "AnswerMarkdown"),
        .testTarget(name: "AnswerMarkdownTests", dependencies: ["AnswerMarkdown"], resources: [
            .copy("cases.json"), .copy("markdown-cases.json"), .copy("fence-cases.json"), .copy("document-cases.json"),
            .copy("change-cases.json"), .copy("change-v2-cases.json"), .copy("content-cases.json"),
            .copy("roundtrip-cases.json"), .copy("write-cases.json"), .copy("reuse-cases.json"),
            .copy("syntax-extended-cases.json"), .copy("cut-cases.json"), .copy("parity-samples.json"),
        ])
    ]
)
