import CoreFoundation
import Foundation
import XCTest

import AnswerMarkdown

private enum SyntaxJSON: Equatable {
  case null
  case bool(Bool)
  case number(Double)
  case string([UInt16])
  case array([SyntaxJSON])
  case object([[UInt16]: SyntaxJSON])

  static func from(_ value: Any) -> SyntaxJSON {
    if value is NSNull { return .null }
    if let s = value as? String { return .string(Array(s.utf16)) }
    if let n = value as? NSNumber {
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
      return .number(n.doubleValue)
    }
    if let arr = value as? [Any] { return .array(arr.map(SyntaxJSON.from)) }
    if let obj = value as? [String: Any] {
      var out: [[UInt16]: SyntaxJSON] = [:]
      for (k, v) in obj { out[Array(k.utf16)] = SyntaxJSON.from(v) }
      return .object(out)
    }
    return .null
  }
}

private struct SyntaxRandom {
  var state: UInt32
  mutating func next(_ limit: Int) -> Int {
    state &+= 0x6D2B_79F5
    var t = (state ^ (state >> 15)) &* (1 | state)
    t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
    return Int(t ^ (t >> 14)) % limit
  }
}

/// The five extended syntax rules. Each shared case says if a rule must act (positive) or must leave the text alone (negative).
final class SyntaxExtendedTests: XCTestCase {
  private typealias GroupStats = (pos: Int, neg: Int, fn: Int, fp: Int, beforeErr: Int, failures: [String])
  private static let noStats: GroupStats = (0, 0, 0, 0, 0, [String]())

  private static let allGroups = [
    "bold-italic", "display-math", "tilde-fence", "empty-list-item", "autolink",
  ]

  private func activeGroups() -> [String] {
    Self.allGroups
  }

  private func loadCases() throws -> [[String: Any]] {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "syntax-extended-cases", withExtension: "json"))
    return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
  }

  private func parseDocumentBlocks(_ markdown: String, streaming: Bool) throws -> [AnswerBlock] {
    if !streaming {
      return try parseAnswerDocument(markdown).nodes.map(\.block)
    }
    var doc = AnswerDocument()
    _ = try doc.append(markdown)
    return doc.snapshot.nodes.map(\.block)
  }

  func testPerGroupFPFNAndLegacyCompatibility() throws {
    let cases = try loadCases()
    let required = Set(activeGroups())

    var stats: [String: GroupStats] = [:]
    for g in Self.allGroups { stats[g] = Self.noStats }

    var legacyFailures: [String] = []

    for entry in cases {
      let name = try XCTUnwrap(entry["name"] as? String)
      let group = try XCTUnwrap(entry["group"] as? String)
      let polarity = try XCTUnwrap(entry["polarity"] as? String)
      let markdown = try XCTUnwrap(entry["markdown"] as? String)
      let expectedRaw = try XCTUnwrap(entry["blocks"])
      let expected = SyntaxJSON.from(expectedRaw)
      let streaming: Bool = (entry["streaming"] as? Bool) ?? false
      let documentOnly: Bool = (entry["documentOnly"] as? Bool) ?? false

      var row: GroupStats = stats[group] ?? Self.noStats
      if polarity == "positive" { row.pos += 1 } else { row.neg += 1 }

      var caseErrors: [String] = []

      // 1. Document mode
      let docBlocks = try parseDocumentBlocks(markdown, streaming: streaming)
      if SyntaxJSON.from(answerBlocksJSON(docBlocks)) != expected {
        caseErrors.append("doc mismatch")
      }

      // 2. Document beforeFinish held check
      if let beforeRaw = entry["beforeFinish"] {
        var live = AnswerDocument()
        for scalar in markdown.unicodeScalars {
          _ = try live.append(String(scalar))
        }
        let actualBefore = SyntaxJSON.from(answerBlocksJSON(live.snapshot.nodes.map(\.block)))
        if actualBefore != SyntaxJSON.from(beforeRaw) {
          row.beforeErr += 1
          caseErrors.append("beforeFinish mismatch")
        }
        _ = live.finish()
        let actualAfter = SyntaxJSON.from(answerBlocksJSON(live.snapshot.nodes.map(\.block)))
        if actualAfter != expected {
          caseErrors.append("afterFinish mismatch")
        }
      }

      // 3. parseAnswerMarkdown with extendedMarkdown: true
      if !documentOnly {
        let extBlocks = parseAnswerMarkdown(
          markdown, options: AnswerMarkdownOptions(streaming: streaming, extendedMarkdown: true))
        if SyntaxJSON.from(answerBlocksJSON(extBlocks)) != expected {
          caseErrors.append("extendedMarkdown mismatch")
        }
      }

      if !caseErrors.isEmpty {
        if polarity == "positive" { row.fn += 1 } else { row.fp += 1 }
        row.failures.append("\(name) (\(polarity)): \(caseErrors.joined(separator: ", "))")
      }
      stats[group] = row

      // 4. Legacy compatibility check
      if let legacyRaw = entry["legacyBlocks"] {
        let legacyExpected = SyntaxJSON.from(legacyRaw)
        let defaultActual = SyntaxJSON.from(
          answerBlocksJSON(parseAnswerMarkdown(markdown, options: AnswerMarkdownOptions(streaming: streaming))))
        if defaultActual != legacyExpected {
          legacyFailures.append("\(name): default parseAnswerMarkdown drifted")
        }
        let legacyFenceActual = SyntaxJSON.from(
          answerBlocksJSON(
            parseAnswerMarkdown(
              markdown,
              options: AnswerMarkdownOptions(streaming: streaming, legacyFences: true, extendedMarkdown: true))))
        if legacyFenceActual != legacyExpected {
          legacyFailures.append("\(name): extendedMarkdown+legacyFences drifted")
        }
      }
    }

    for g in Self.allGroups {
      let s: GroupStats = stats[g] ?? Self.noStats
      let tag = required.contains(g) ? "REQUIRED" : "informational"
      print("extended syntax: group=\(g) status=\(tag) pos=\(s.pos) neg=\(s.neg) FN=\(s.fn) FP=\(s.fp) beforeFinishErr=\(s.beforeErr)")
    }

    for g in Self.allGroups where required.contains(g) {
      let s: GroupStats = stats[g] ?? Self.noStats
      XCTAssertEqual(s.fn, 0, "group=\(g) FN=\(s.fn): \(s.failures.joined(separator: "; "))")
      XCTAssertEqual(s.fp, 0, "group=\(g) FP=\(s.fp): \(s.failures.joined(separator: "; "))")
      XCTAssertEqual(s.beforeErr, 0, "group=\(g) beforeFinishErr=\(s.beforeErr)")
    }
    XCTAssertTrue(legacyFailures.isEmpty, "Legacy compatibility failures: \(legacyFailures.joined(separator: "; "))")
  }

  func testStreamingPrefixesAndRandomChunks() throws {
    let cases = try loadCases()
    let required = Set(activeGroups())
    var rng = SyntaxRandom(state: 20261230)

    for entry in cases {
      let name = try XCTUnwrap(entry["name"] as? String)
      let group = try XCTUnwrap(entry["group"] as? String)
      if !required.contains(group) { continue }
      let markdown = try XCTUnwrap(entry["markdown"] as? String)
      let streaming: Bool = (entry["streaming"] as? Bool) ?? false
      let documentOnly: Bool = (entry["documentOnly"] as? Bool) ?? false
      let expected = SyntaxJSON.from(try XCTUnwrap(entry["blocks"]))

      let scalars = Array(markdown.unicodeScalars)

      if entry["allCuts"] as? Bool == true {
        let expected = try parseAnswerDocument(markdown).nodes
        for cut in 1..<markdown.count {
          var doc = AnswerDocument()
          _ = try doc.append(String(markdown.prefix(cut)))
          _ = try doc.append(String(markdown.dropFirst(cut)))
          _ = doc.finish()
          XCTAssertEqual(doc.snapshot.nodes, expected, "\(name) cut=\(cut)")
        }
      }
      // 1-scalar-at-a-time streaming check
      var live = AnswerDocument()
      var receiver = AnswerSnapshot()
      var prefix = ""
      for scalar in scalars {
        let piece = String(scalar)
        prefix += piece
        let change = try live.append(piece)
        if entry["noLiveLink"] as? Bool == true {
          var blocks = live.snapshot.nodes.map(\.block)
          if !documentOnly {
            blocks += parseAnswerMarkdown(prefix, options: AnswerMarkdownOptions(streaming: true, extendedMarkdown: true))
          }
          for block in blocks {
            switch block {
            case .paragraph(let runs), .heading(_, let runs): XCTAssertFalse(runs.contains(where: \.link), name)
            default: break
            }
          }
        }
        try receiver.apply(AnswerChange(json: change.json()))
        XCTAssertEqual(receiver, live.snapshot, "\(name): receiver diverged at prefix \(prefix.debugDescription)")

        var single = AnswerDocument()
        _ = try single.append(prefix)
        XCTAssertEqual(
          SyntaxJSON.from(answerBlocksJSON(live.snapshot.nodes.map(\.block))),
          SyntaxJSON.from(answerBlocksJSON(single.snapshot.nodes.map(\.block))),
          "\(name): incremental doc diverged from single-shot at prefix \(prefix.debugDescription)")

        if !documentOnly {
          let extPrefix = parseAnswerMarkdown(
            prefix, options: AnswerMarkdownOptions(streaming: true, extendedMarkdown: true))
          let extAgain = parseAnswerMarkdown(
            prefix, options: AnswerMarkdownOptions(streaming: true, extendedMarkdown: true))
          XCTAssertEqual(
            SyntaxJSON.from(answerBlocksJSON(extPrefix)),
            SyntaxJSON.from(answerBlocksJSON(extAgain)),
            "\(name): non-deterministic parseAnswerMarkdown")
        }
      }
      if !streaming {
        let endChange = live.finish()
        try receiver.apply(AnswerChange(json: endChange.json()))
        XCTAssertEqual(receiver, live.snapshot, "\(name): final receiver diverged")
        let full = try parseAnswerDocument(markdown)
        XCTAssertEqual(
          SyntaxJSON.from(answerBlocksJSON(live.snapshot.nodes.map(\.block))),
          SyntaxJSON.from(answerBlocksJSON(full.nodes.map(\.block))),
          "\(name): finished doc != parseAnswerDocument")
        XCTAssertEqual(
          SyntaxJSON.from(answerBlocksJSON(live.snapshot.nodes.map(\.block))),
          expected,
          "\(name): finished doc != expected blocks")
      }

      // Random chunk split check
      var splitDoc = AnswerDocument()
      var splitReceiver = AnswerSnapshot()
      var at = 0
      var splitPrefix = ""
      while at < scalars.count {
        let step = 1 + rng.next(6)
        let end = min(scalars.count, at + step)
        let piece = String(String.UnicodeScalarView(scalars[at..<end]))
        at = end
        splitPrefix += piece
        let change = try splitDoc.append(piece)
        try splitReceiver.apply(AnswerChange(json: change.json()))
        XCTAssertEqual(splitReceiver, splitDoc.snapshot, "\(name): random-split receiver mismatch")
        var whole = AnswerDocument()
        _ = try whole.append(splitPrefix)
        XCTAssertEqual(
          SyntaxJSON.from(answerBlocksJSON(splitDoc.snapshot.nodes.map(\.block))),
          SyntaxJSON.from(answerBlocksJSON(whole.snapshot.nodes.map(\.block))),
          "\(name): random-split prefix mismatch at \(splitPrefix.debugDescription)")
      }
      if !streaming {
        let endChange = splitDoc.finish()
        try splitReceiver.apply(AnswerChange(json: endChange.json()))
        XCTAssertEqual(splitReceiver, splitDoc.snapshot, "\(name): random-split final receiver mismatch")
        XCTAssertEqual(
          SyntaxJSON.from(answerBlocksJSON(splitDoc.snapshot.nodes.map(\.block))),
          expected,
          "\(name): random-split final blocks != expected")
      }
    }
  }
}
