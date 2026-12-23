import XCTest

@testable import AnswerMarkdown

final class ParserTests: XCTestCase {
  func testFixtures() throws {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "cases", withExtension: "json"))
    let cases = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    XCTAssertGreaterThanOrEqual(cases.count, 117)
    XCTAssertEqual(cases.count, 139)
    try checkFixtures(cases)
  }

  func testGeneratedCorpus() throws {
    guard let path = ProcessInfo.processInfo.environment["ANSWER_MARKDOWN_CORPUS"] else {
      throw XCTSkip("Set ANSWER_MARKDOWN_CORPUS to the generated JSON file")
    }
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    let cases = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    XCTAssertGreaterThanOrEqual(cases.count, 1000)
    try checkFixtures(cases)
  }

  private func checkFixtures(_ cases: [[String: Any]]) throws {
    for row in cases {
      let text = try XCTUnwrap(row["markdown"] as? String)
      let streaming = try XCTUnwrap(row["streaming"] as? Bool)
      let blocks = parseAnswerMarkdown(text, options: .init(streaming: streaming))
      XCTAssertEqual(
        jsonTree(answerBlocksJSON(blocks)), jsonTree(try XCTUnwrap(row["blocks"])),
        row["name"] as? String ?? text)
    }
  }
}

extension ParserTests {
  func testHostReferencePolicyInSettledAndStreamingModes() {
    let input = "```context\nallowed\ndoc-x\n```"
    let streamingInput = "```context\nallowed\ndoc-x\n```\n\n**Next"
    let unclosedStreaming = "```context\nallowed\ndoc-x"

    // Custom host policy in settled mode
    let settledCustom = parseAnswerMarkdown(
      input, options: .init(streaming: false), acceptReference: { $0 == "allowed" })
    XCTAssertEqual(settledCustom, [.context(refs: ["allowed"])])

    // Custom host policy in streaming mode (closed and unclosed fences)
    let streamingCustom = parseAnswerMarkdown(
      streamingInput, options: .init(streaming: true), acceptReference: { $0 == "allowed" })
    XCTAssertEqual(
      streamingCustom,
      [.context(refs: ["allowed"]), .paragraph(runs: [AnswerRun(text: "Next", bold: true)])])

    let unclosedCustom = parseAnswerMarkdown(
      unclosedStreaming, options: .init(streaming: true), acceptReference: { $0 == "allowed" })
    XCTAssertEqual(unclosedCustom, [.context(refs: ["allowed"])])

    // Default policy remains unchanged in both settled and streaming modes
    XCTAssertEqual(
      parseAnswerMarkdown(input, options: .init(streaming: false)),
      [.context(refs: ["doc-x"])])
    XCTAssertEqual(
      parseAnswerMarkdown(streamingInput, options: .init(streaming: true)),
      [.context(refs: ["doc-x"]), .paragraph(runs: [AnswerRun(text: "Next", bold: true)])])
  }

  func testMultipleBoldSpansOnOneLineAreNotHeading() {
    let blocks = parseAnswerMarkdown("**a** and **b**")
    XCTAssertEqual(
      blocks,
      [
        .paragraph(runs: [
          AnswerRun(text: "a", bold: true),
          AnswerRun(text: " and "),
          AnswerRun(text: "b", bold: true),
        ])
      ])
    XCTAssertEqual(
      parseAnswerMarkdown("**Goals:**"),
      [.heading(level: 3, runs: [AnswerRun(text: "Goals:", bold: true)])])
  }

  func testInvalidChartDimensionsAndIncompleteFences() {
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"Empty","kind":"bar","labels":[],"series":[{"label":"A","values":[]}]}"#))
    let tooManyLabels = (1...201).map { "\"L\($0)\"" }.joined(separator: ",")
    let tooManyValues = (1...201).map { "\($0)" }.joined(separator: ",")
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"Wide","kind":"bar","labels":[\#(tooManyLabels)],"series":[{"label":"A","values":[\#(tooManyValues)]}]}"#
      ))
    let tooManySeries = (1...13).map { #"{"label":"S\#($0)","values":[1]}"# }.joined(separator: ",")
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"Tall","kind":"bar","labels":["Q1"],"series":[\#(tooManySeries)]}"#))
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"Mismatch","kind":"line","labels":["Q1","Q2"],"series":[{"label":"A","values":[1]}]}"#
      ))
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"NegPie","kind":"pie","labels":["A","B"],"series":[{"label":"Share","values":[5,-1]}]}"#
      ))
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"NegArrayPie","kind":["pie"],"labels":["A","B"],"series":[{"label":"Share","values":[5,-1]}]}"#
      ))
    XCTAssertNil(
      parseAnswerChart(
        #"{"title":"TwoSeriesArrayPie","kind":["pie"],"labels":["A"],"series":[{"label":"S1","values":[1]},{"label":"S2","values":[2]}]}"#
      ))
    XCTAssertEqual(
      parseAnswerMarkdown("```chart\n{\"title\":\"Partial\"", options: .init(streaming: true)),
      [.code(text: "{\"title\":\"Partial\"", lang: "chart")])
  }

  func testNumericKindCoercionNeverTrapsAtTheInt64Boundary() {
    let boundary = Double(Int.max)
    XCTAssertNil(Int(exactly: boundary))
    XCTAssertFalse(jsString(.number(boundary)).isEmpty)
    XCTAssertFalse(jsString(.array([.number(boundary)])).isEmpty)
    XCTAssertEqual(jsString(.number(42)), "42")
    XCTAssertEqual(jsString(.number(-42)), "-42")
    XCTAssertEqual(jsString(.number(Double(Int.min))), String(Int.min))
  }
}

extension ParserTests {
  func testAdversarialDelimitersAndUnicodeSlices() {
    let nested = String(repeating: "[", count: 50_000)
    let options = AnswerMarkdownOptions(streaming: true)
    XCTAssertEqual(
      parseAnswerMarkdown(nested + "🚀](ref:doc-one)", options: options),
      [.paragraph(runs: [AnswerRun(text: String(nested.dropFirst()) + "🚀", ref: "doc-one")])])
    for unit in ["[", "*", "`", "|", "[x]("] {
      let text = "prefix " + String(repeating: unit, count: 50_000) + "!"
      XCTAssertEqual(parseAnswerMarkdown(text, options: options).count, 1)
    }
    XCTAssertEqual(
      parseAnswerMarkdown("| 🚀 | **東京** |\n| -- | -- |\n|a||"),
      [.table(
        header: [[AnswerRun(text: "🚀")], [AnswerRun(text: "東京", bold: true)]],
        rows: [[[AnswerRun(text: "a")], [AnswerRun(text: "")]]])])
  }
}
