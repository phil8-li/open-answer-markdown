import Foundation
import XCTest

@testable import AnswerMarkdown

final class ContentTests: XCTestCase {
  func testSharedContentCases() throws {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "content-cases", withExtension: "json"))
    let cases = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    XCTAssertGreaterThanOrEqual(cases.count, 80)

    for entry in cases {
      let name = try XCTUnwrap(entry["name"] as? String)
      let reader = try XCTUnwrap(entry["reader"] as? String)
      let expected: Any = entry["expected"] ?? NSNull()

      switch reader {
      case "content":
        let blockObj = try XCTUnwrap(entry["block"] as? [String: Any], name)
        let block = try decodeBlock(blockObj)
        let actual = readAnswerContent(block)
        assertUTF16Equal(encodeContent(actual), expected, name)

      case "inline":
        let runsObj = try XCTUnwrap(entry["runs"] as? [[String: Any]], name)
        let runs = try runsObj.map(decodeRun)
        let acceptList = entry["accept"] as? [String]
        let accept: ((String) -> Bool)? = acceptList.map { list -> (String) -> Bool in
          let set = Set(list)
          return { set.contains($0) }
        }
        let actual = readAnswerInline(runs, accept: accept)
        assertUTF16Equal(actual.map(encodeInline), expected, name)
        let joinedIn = runs.flatMap { Array($0.text.utf16) }
        let joinedOut = actual.flatMap { item -> [UInt16] in
          switch item {
          case .run(let r): return Array(r.text.utf16)
          case .citation(_, let r): return Array(r.text.utf16)
          case .math(_, _, let r): return Array(r.text.utf16)
          }
        }
        XCTAssertEqual(joinedOut, joinedIn, "lossless failed: \(name)")

      case "task":
        let itemObj = try XCTUnwrap(entry["item"] as? [[String: Any]], name)
        let item = try itemObj.map(decodeRun)
        let actual = readTaskItem(item)
        var encoded: Any = NSNull()
        if let actual {
          encoded = ["checked": actual.checked, "runs": actual.runs.map(encodeRun)] as [String: Any]
        }
        assertUTF16Equal(encoded, expected, name)

      case "depths":
        let indents = try XCTUnwrap(entry["indents"] as? [Int], name)
        let actual = answerListDepths(indents)
        let expectedDepths = try XCTUnwrap(expected as? [Int], name)
        XCTAssertEqual(actual, expectedDepths, name)

      default:
        XCTFail("Unknown reader \(reader) in \(name)")
      }
    }
  }

  func testHostileInputsStayFast() {
    let brackets = [AnswerRun(text: String(repeating: "[", count: 50_000) + "[1]")]
    let carets = [AnswerRun(text: String(repeating: "[^a", count: 20_000) + "[^ok]")]
    let slashes = [AnswerRun(text: String(repeating: "\\", count: 50_000) + "[1]")]
    let diffChunk = "+added line with payload 0123456789abcdef\n-removed line with payload 0123456789abcdef\n context line\n"
    let diffText = String(repeating: diffChunk, count: (1024 * 1024 / diffChunk.utf8.count) + 1)
    let diffBlock = AnswerBlock.code(text: diffText, lang: "diff")

    // Warmup once
    _ = readAnswerInline([AnswerRun(text: String(repeating: "[", count: 1_000))])
    _ = readAnswerContent(.code(text: String(repeating: diffChunk, count: 10), lang: "diff"))

    func bestMs(_ work: () -> Void) -> Double {
      var best = Double.infinity
      for _ in 0..<5 {
        let start = ProcessInfo.processInfo.systemUptime
        work()
        let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000.0
        if elapsed < best { best = elapsed }
      }
      return best
    }

    var r1: [AnswerInline] = []
    var r2: [AnswerInline] = []
    var r3: [AnswerInline] = []
    let inlineMs = bestMs {
      r1 = readAnswerInline(brackets)
      r2 = readAnswerInline(carets)
      r3 = readAnswerInline(slashes)
    }
    XCTAssertEqual(r1.count, 2)
    XCTAssertEqual(r2.count, 2)
    XCTAssertEqual(r3.count, 2)

    var diff: AnswerContent? = nil
    let diffMs = bestMs {
      diff = readAnswerContent(diffBlock)
    }
    if case .diff(let lines) = diff {
      XCTAssertGreaterThan(lines.count, 20_000)
    } else {
      XCTFail("Expected diff content")
    }

    // Best of 5 runs must stay bounded in both debug (-Onone, default for `swift test`)
    // and optimized (-O) builds; any quadratic regression exceeds seconds.
    let limitMs = 250.0
    XCTAssertLessThan(
      inlineMs, limitMs,
      String(format: "hostile inline scan best took %.2f ms (>= %.0f ms)", inlineMs, limitMs))
    XCTAssertLessThan(
      diffMs, limitMs,
      String(format: "1 MB diff best took %.2f ms (>= %.0f ms)", diffMs, limitMs))
  }

  // MARK: - Fixture decoding and UTF-16 comparison

  private func decodeRun(_ obj: [String: Any]) throws -> AnswerRun {
    AnswerRun(
      text: try XCTUnwrap(obj["text"] as? String),
      link: (obj["link"] as? Bool) ?? false,
      href: obj["href"] as? String,
      bold: (obj["bold"] as? Bool) ?? false,
      italic: (obj["italic"] as? Bool) ?? false,
      code: (obj["code"] as? Bool) ?? false,
      ref: obj["ref"] as? String
    )
  }

  private func decodeBlock(_ obj: [String: Any]) throws -> AnswerBlock {
    let type = try XCTUnwrap(obj["type"] as? String)
    switch type {
    case "p":
      let runs = try XCTUnwrap(obj["runs"] as? [[String: Any]]).map(decodeRun)
      return .paragraph(runs: runs)
    case "quote":
      let runs = try XCTUnwrap(obj["runs"] as? [[String: Any]]).map(decodeRun)
      return .quote(runs: runs)
    case "code":
      let text = try XCTUnwrap(obj["text"] as? String)
      return .code(text: text, lang: obj["lang"] as? String)
    case "divider":
      return .divider
    case "heading":
      let level = try XCTUnwrap(obj["level"] as? Int)
      let runs = try XCTUnwrap(obj["runs"] as? [[String: Any]]).map(decodeRun)
      return .heading(level: level, runs: runs)
    default:
      throw NSError(domain: "ContentTests", code: 1)
    }
  }

  private func encodeRun(_ run: AnswerRun) -> [String: Any] {
    var out: [String: Any] = ["text": run.text]
    if run.link { out["link"] = true }
    if let href = run.href { out["href"] = href }
    if run.bold { out["bold"] = true }
    if run.italic { out["italic"] = true }
    if run.code { out["code"] = true }
    if let ref = run.ref { out["ref"] = ref }
    return out
  }

  private func encodeInline(_ item: AnswerInline) -> [String: Any] {
    switch item {
    case .run(let run):
      return ["kind": "run", "run": encodeRun(run)]
    case .citation(let id, let run):
      return ["kind": "citation", "id": id, "run": encodeRun(run)]
    case .math(let source, let display, let run):
      return ["kind": "math", "source": source, "display": display, "run": encodeRun(run)]
    }
  }

  private func encodeContent(_ content: AnswerContent?) -> Any {
    guard let content else { return NSNull() }
    switch content {
    case .callout(let tone, let runs):
      return ["kind": "callout", "tone": tone.rawValue, "runs": runs.map(encodeRun)]
    case .footnotes(let notes):
      return [
        "kind": "footnotes",
        "notes": notes.map { ["id": $0.id, "runs": $0.runs.map(encodeRun)] as [String: Any] },
      ]
    case .math(let source):
      return ["kind": "math", "source": source]
    case .diff(let lines):
      return [
        "kind": "diff",
        "lines": lines.map { ["sign": $0.sign, "text": $0.text] as [String: Any] },
      ]
    case .embed(let embed):
      var obj: [String: Any] = ["id": embed.id, "kind": embed.kind, "title": embed.title]
      if let media = embed.media { obj["media"] = media }
      if let bytes = embed.bytes { obj["bytes"] = bytes }
      if let fallback = embed.fallback { obj["fallback"] = fallback }
      return ["kind": "embed", "embed": obj]
    }
  }

  private func utf16Tree(_ value: Any) -> UTF16Value {
    if value is NSNull { return .null }
    if let s = value as? String { return .string(Array(s.utf16)) }
    if let n = value as? NSNumber {
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
      return .number(n.doubleValue)
    }
    if let arr = value as? [Any] { return .array(arr.map(utf16Tree)) }
    if let obj = value as? [String: Any] {
      var res: [[UInt16]: UTF16Value] = [:]
      for (k, v) in obj { res[Array(k.utf16)] = utf16Tree(v) }
      return .object(res)
    }
    return .null
  }

  private enum UTF16Value: Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string([UInt16])
    case array([UTF16Value])
    case object([[UInt16]: UTF16Value])
  }

  private func assertUTF16Equal(_ actual: Any, _ expected: Any, _ name: String) {
    XCTAssertEqual(utf16Tree(actual), utf16Tree(expected), name)
  }
}
