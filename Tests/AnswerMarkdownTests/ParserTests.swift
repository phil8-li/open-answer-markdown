import XCTest

@testable import AnswerMarkdown

/// JSONDecoder keeps all digits of a number. JSONSerialization does not.
struct Fixture: Decodable {
  let tree: JSONTree
  init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer()
    if let object = try? value.decode([String: Fixture].self) {
      tree = .object(object.mapValues(\.tree))
    } else if let array = try? value.decode([Fixture].self) {
      tree = .array(array.map(\.tree))
    } else if let string = try? value.decode(String.self) {
      tree = .string(string)
    } else if let flag = try? value.decode(Bool.self) {
      tree = .bool(flag)
    } else if let number = try? value.decode(Double.self) {
      tree = .number(number)
    } else {
      tree = .null
    }
  }

  static func read(_ path: String) throws -> [[String: JSONTree]] {
    try rows(Data(contentsOf: URL(fileURLWithPath: path)))
  }

  static func rows(_ data: Data) throws -> [[String: JSONTree]] {
    try JSONDecoder().decode([[String: Fixture]].self, from: data).map { $0.mapValues(\.tree) }
  }

  static func bundled(_ name: String) throws -> [[String: JSONTree]] {
    try rows(Data(contentsOf: XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json"))))
  }
}

extension JSONTree {
  var text: String? { if case .string(let text) = self { text } else { nil } }
  var flag: Bool? { if case .bool(let flag) = self { flag } else { nil } }
  var int: Int? { if case .number(let number) = self { Int(exactly: number) } else { nil } }
  var array: [JSONTree]? { if case .array(let items) = self { items } else { nil } }
  subscript(key: String) -> JSONTree? { if case .object(let object) = self { object[key] } else { nil } }

  /// ASCII only, so that `==` compares code units. Swift treats `é` and `e` + U+0301 as equal strings.
  var exact: String {
    switch self {
    case .string(let text):
      return "\"" + text.unicodeScalars.map { $0.isASCII && $0.value > 31 ? String($0) : "\\u{\(String($0.value, radix: 16))}" }.joined() + "\""
    case .number(let number): return "\(number)"
    case .bool(let flag): return "\(flag)"
    case .null: return "null"
    case .array(let items): return "[" + items.map(\.exact).joined(separator: ",") + "]"
    case .object(let object):
      return "{" + object.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value.exact)" }.joined(separator: ",") + "}"
    }
  }
}

/// Compares code units. Builds the readable form only for a failure, because a corpus has many thousand values.
func assertSame(
  _ actual: JSONTree, _ expected: JSONTree, _ message: @autoclosure () -> String = "",
  file: StaticString = #filePath, line: UInt = #line
) {
  if !sameTree(actual, expected) { XCTAssertEqual(actual.exact, expected.exact, message(), file: file, line: line) }
}

private func sameTree(_ a: JSONTree, _ b: JSONTree) -> Bool {
  switch (a, b) {
  case (.string(let a), .string(let b)): return a.utf8.elementsEqual(b.utf8)
  case (.number(let a), .number(let b)): return "\(a)" == "\(b)"
  case (.array(let a), .array(let b)): return a.count == b.count && zip(a, b).allSatisfy(sameTree)
  case (.object(let a), .object(let b)):
    return a.count == b.count && a.allSatisfy { key, value in b[key].map { sameTree(value, $0) } == true }
  default: return a == b
  }
}

func exact(_ blocks: [AnswerBlock]) -> String { jsonTree(answerBlocksJSON(blocks)).exact }

func assertBlocks(
  _ actual: [AnswerBlock], _ expected: [AnswerBlock], _ message: String = "",
  file: StaticString = #filePath, line: UInt = #line
) {
  XCTAssertEqual(exact(actual), exact(expected), message, file: file, line: line)
}

final class ParserTests: XCTestCase {
  func testFixtures() throws {
    let cases = try Fixture.bundled("cases")
    XCTAssertEqual(cases.count, 139)
    try checkFixtures(cases)
  }

  func testFenceFixtures() throws {
    let cases = try Fixture.bundled("fence-cases")
    XCTAssertEqual(cases.count, 11)
    try checkFixtures(cases)
    try checkFixtures(cases, blocks: "legacyBlocks", legacyFences: true)
  }

  func testGeneratedCorpus() throws {
    guard let path = ProcessInfo.processInfo.environment["ANSWER_MARKDOWN_CORPUS"] else {
      throw XCTSkip("Set ANSWER_MARKDOWN_CORPUS to the generated JSON file")
    }
    let cases = try Fixture.read(path)
    XCTAssertGreaterThanOrEqual(cases.count, 1000)
    try checkFixtures(cases)
  }

  private func checkFixtures(
    _ cases: [[String: JSONTree]], blocks field: String = "blocks", legacyFences: Bool = false
  ) throws {
    for row in cases {
      let text = try XCTUnwrap(row["markdown"]?.text)
      let streaming = try XCTUnwrap(row["streaming"]?.flag)
      let blocks = parseAnswerMarkdown(text, options: .init(streaming: streaming, legacyFences: legacyFences))
      assertSame(jsonTree(answerBlocksJSON(blocks)), try XCTUnwrap(row[field]), row["name"]?.text ?? text.debugDescription)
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

// Every expected value below is what the TypeScript parser returns for the same text.
extension ParserTests {
  private func check(
    _ markdown: String, _ expected: AnswerBlock..., file: StaticString = #filePath, line: UInt = #line
  ) {
    assertBlocks(parseAnswerMarkdown(markdown), expected, file: file, line: line)
  }

  private func text(_ text: String) -> [AnswerRun] { [AnswerRun(text: text)] }

  func testControlCharactersFollowJavaScriptWhiteSpace() {
    check("# a\u{85}b", .heading(level: 1, runs: text("a\u{85}b")))
    check("> a\u{85}b", .quote(runs: text("a\u{85}b")))
    check("- a\u{85}b", .list(ordered: false, items: [text("a\u{85}b")]))
    check("> a\u{0C}b", .quote(runs: text("a\u{0C}b")))
    check("# a\u{0B}b", .heading(level: 1, runs: text("a\u{0B}b")))
    check("-\u{FEFF}x", .list(ordered: false, items: [text("x")]))
    check("#\u{FEFF}x", .heading(level: 1, runs: text("x")))
    check("```\u{85}js\nx\n```", .code(text: "x", lang: nil))
    check("a\u{0}b", .paragraph(runs: text("a\u{0}b")))
    check("a\rb", .paragraph(runs: text("a\rb")))
    check("- a\u{2028}b", .paragraph(runs: text("- a\u{2028}b")))
  }

  func testCombiningMarksDoNotHideADelimiter() {
    let mark = "\u{301}"
    check("a\n\(mark)b", .paragraph(runs: text("a \(mark)b")))
    check("a\r\n\(mark)b", .paragraph(runs: text("a \(mark)b")))
    check("a|\(mark)b\n--|--\n1|2", .table(header: [text("a"), text("\(mark)b")], rows: [[text("1"), text("2")]]))
    check("a|b\n--|--\n1|\(mark)2", .table(header: [text("a"), text("b")], rows: [[text("1"), text("\(mark)2")]]))
    check("```\nx\n```\(mark)\ny", .code(text: "x\n```\(mark)\ny", lang: nil))
    check("```options\nA ::\(mark) B\n```", .options([AnswerOption(label: "A", prompt: "\(mark) B")]))
    check("```tools\nA::\(mark)b\n```", .tools([AnswerToolRun(tool: "A", target: "\(mark)b")]))
    check("[a](ref:\(mark)x)", .paragraph(runs: [AnswerRun(text: "a", ref: "\(mark)x")]))
  }

  func testTextIsNotNormalized() {
    check("# e\u{301} \u{E9} \u{212B}", .heading(level: 1, runs: text("e\u{301} \u{E9} \u{212B}")))
    XCTAssertNotEqual(exact([.quote(runs: text("e\u{301}"))]), exact([.quote(runs: text("\u{E9}"))]))
  }

  private func chart(title: String = "\"A\"", labels: String = "[\"a\"]", value: String = "1", extra: String = "") -> String {
    "{\"title\":\(title),\(extra)\"kind\":\"bar\",\"labels\":\(labels),\"series\":[{\"label\":\"s\",\"values\":[\(value)]}]}"
  }

  private func parsed(_ title: String, _ value: Double) -> AnswerBlock {
    .chart(AnswerChart(title: title, kind: "bar", labels: ["a"], series: [AnswerChartSeries(label: "s", values: [value])]))
  }

  func testChartsThatJSONParseAccepts() {
    for (body, block) in [
      (chart(extra: "\"title\":\"B\","), parsed("B", 1)),
      (chart(value: "0.009363354416564107"), parsed("A", 0.009363354416564107)),
      (chart(value: "123456789012345680000"), parsed("A", 1.2345678901234568e20)),
      (chart(value: "-0.0"), parsed("A", 0)),
      (chart(extra: "\"x\":" + String(repeating: "[", count: 600) + String(repeating: "]", count: 600) + ","), parsed("A", 1)),
      (chart(title: "\"\\u0041\\ud83d\\ude80\\n\""), parsed("A🚀\n", 1)),
      (chart(extra: "\"\\u0074itle\":\"C\","), parsed("C", 1)),
      // JavaScript keeps half of a surrogate pair. A Swift String cannot hold it.
      (chart(title: "\"A\\ud800\""), parsed("A\u{FFFD}", 1)),
    ] {
      check("```chart\n\(body)\n```", block)
    }
  }

  func testChartsThatJSONParseRejects() {
    for body in [
      chart(labels: "[\"a\",]"), "\u{FEFF}" + chart(), chart(value: "1e400"), chart(value: "01"), chart(value: "true"),
      chart(value: "1."), chart(value: ".5"), chart(value: "+1"), chart(value: "NaN"), chart(title: "\"a\tb\""),
      chart(title: "\"\\x\""), chart(title: "\"\\u12\""), chart(title: "'A'"), chart() + ",", chart() + "}", String(chart().dropLast()),
      "\u{A0}" + chart(), "",
    ] {
      check("```chart\n\(body)\n```", .code(text: body, lang: "chart"))
      XCTAssertNil(parseAnswerChart(body))
    }
  }

  func testInsightJSONIsStrict() {
    check("```insights\n[{\"label\":\"A\",\"value\":\"1\"},]\n```")
    check("```insights\n{\"label\":\"a\",\"value\":\"1\",\"value\":\"2\"}\n```", .insights([AnswerInsight(label: "a", value: "2")]))
    check("```insights\n[{\"label\":\"A\",\"value\":\"1\",\"action\":null}, 3, {\"label\":\"B\",\"value\":\"2\"}]\n```",
      .insights([AnswerInsight(label: "B", value: "2")]))
  }

  func testDeepJSONDoesNotOverflowTheStack() {
    let depth = 1_000_000
    let nested = String(repeating: "[", count: depth) + String(repeating: "]", count: depth)
    check("```chart\n\(chart(extra: "\"x\":\(nested),"))\n```", parsed("A", 1))
    check("```insights\n[{\"label\":\"A\",\"value\":\"1\",\"x\":\(nested)}]\n```", .insights([AnswerInsight(label: "A", value: "1")]))
    XCTAssertNil(parseAnswerChart(String(nested.dropLast())))
    XCTAssertNil(parseAnswerChart(chart().replacingOccurrences(of: "\"bar\"", with: nested)))
  }

  func testChartKindKeepsUpTo512Arrays() throws {
    func source(_ depth: Int) -> String {
      chart().replacingOccurrences(
        of: "\"bar\"", with: String(repeating: "[", count: depth) + "\"bar\"" + String(repeating: "]", count: depth))
    }
    let deepest = try XCTUnwrap(parseAnswerChart(source(512)))
    XCTAssertEqual(deepest.kind, "bar")
    XCTAssertNil(parseAnswerChart(source(513)))
    XCTAssertNil(parseAnswerChart(chart().replacingOccurrences(of: "\"bar\"", with: "[\"bar\",\"bar\"]")))
    let nested = try XCTUnwrap(parseAnswerChart(source(2)))
    XCTAssertTrue(exact([.chart(nested)]).contains("kind:[[\"bar\"]]"))
  }

  func testLegacyFencesIsAnOptionWithADefault() {
    XCTAssertFalse(AnswerMarkdownOptions(streaming: true).legacyFences)
    let source = "```\na\n``` b\n```"
    check(source, .code(text: "a\n``` b", lang: nil))
    assertBlocks(
      parseAnswerMarkdown(source, options: .init(legacyFences: true)),
      [.code(text: "a", lang: nil), .code(text: "", lang: nil)])
  }

  func testBackslashesBeforeADelimiterAreLinear() {
    let slashes = String(repeating: "\\", count: 50_000)
    XCTAssertEqual(parseAnswerMarkdown("a \(slashes)*b*", options: .init(streaming: true)).count, 1)
    XCTAssertEqual(parseAnswerMarkdown(String(repeating: "\\*", count: 50_000)).count, 1)
  }
}
