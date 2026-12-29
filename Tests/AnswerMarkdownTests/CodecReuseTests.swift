import CoreFoundation
import Foundation
import XCTest

import AnswerMarkdown

private enum CodecJSON: Equatable {
  case null
  case bool(Bool)
  case number(Double)
  case string([UInt16])
  case array([CodecJSON])
  case object([[UInt16]: CodecJSON])

  static func from(_ value: Any) -> CodecJSON {
    if value is NSNull { return .null }
    if let s = value as? String { return .string(Array(s.utf16)) }
    if let n = value as? NSNumber {
      if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
      return .number(n.doubleValue)
    }
    if let arr = value as? [Any] { return .array(arr.map(CodecJSON.from)) }
    if let obj = value as? [String: Any] {
      var out: [[UInt16]: CodecJSON] = [:]
      for (k, v) in obj { out[Array(k.utf16)] = CodecJSON.from(v) }
      return .object(out)
    }
    return .null
  }
}

private struct CodecRandom {
  var state: UInt32
  mutating func next(_ limit: Int) -> Int {
    state &+= 0x6D2B_79F5
    var t = (state ^ (state >> 15)) &* (1 | state)
    t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
    return Int(t ^ (t >> 14)) % limit
  }
  mutating func pick<T>(_ list: [T]) -> T { list[next(list.count)] }
}

private func arrayAddress<T>(_ array: [T]) -> UnsafeRawPointer? {
  array.withUnsafeBufferPointer { buf in
    buf.baseAddress.map { UnsafeRawPointer($0) }
  }
}

private func stringAddress(_ text: String) -> UnsafeRawPointer? {
  var copy = text
  return copy.withUTF8 { buf in
    buf.baseAddress.map { UnsafeRawPointer($0) }
  }
}

/// True when `reused` shares the exact backing storage of `old` (Swift CoW equivalent of JS `===`).
private func sharesBlockStorage(_ old: AnswerBlock, _ reused: AnswerBlock) -> Bool {
  switch (old, reused) {
  case (.paragraph(let a), .paragraph(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.heading(let la, let a), .heading(let lb, let b)):
    return la == lb && !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.list(let oa, let a), .list(let ob, let b)):
    return oa == ob && !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.quote(let a), .quote(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.table(let ha, let ra), .table(let hb, let rb)):
    return !ha.isEmpty && arrayAddress(ha) == arrayAddress(hb) && arrayAddress(ra) == arrayAddress(rb)
  case (.code(let ta, let la), .code(let tb, let lb)):
    guard la == lb, ta.utf8.elementsEqual(tb.utf8) else { return false }
    if ta.utf8.count > 15 { return stringAddress(ta) == stringAddress(tb) }
    return true
  case (.options(let a), .options(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.insights(let a), .insights(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.chart(let a), .chart(let b)):
    return arrayAddress(a.labels) == arrayAddress(b.labels) && arrayAddress(a.series) == arrayAddress(b.series)
  case (.tools(let a), .tools(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.context(let a), .context(let b)):
    return !a.isEmpty && arrayAddress(a) == arrayAddress(b)
  case (.divider, .divider):
    return true
  default:
    return false
  }
}

private func maxBacktickFenceRun(_ markdown: String) -> Int {
  var best = 0
  for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
    let trimmed = line.drop(while: { $0 == " " || $0 == "\t" })
    var count = 0
    for ch in trimmed {
      if ch == "`" { count += 1 } else { break }
    }
    if count >= 3 && count > best { best = count }
  }
  return best
}

final class CodecReuseTests: XCTestCase {
  private func loadRoundtripCases() throws -> [[String: Any]] {
    var candidates: [URL] = []
    candidates.append(
      URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appendingPathComponent("roundtrip-cases.json"))
    if let found = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
      let data = try Data(contentsOf: found)
      return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    }
    XCTFail("Could not locate roundtrip-cases.json")
    return []
  }

  func testSharedRoundtripCases() throws {
    XCTAssertEqual(writeAnswerMarkdown([AnswerBlock]()), "")
    XCTAssertEqual(writeAnswerMarkdown([AnswerNode]()), "")

    let cases = try loadRoundtripCases()
    XCTAssertGreaterThanOrEqual(cases.count, 20)

    for entry in cases {
      let name = try XCTUnwrap(entry["name"] as? String)
      let markdown = try XCTUnwrap(entry["markdown"] as? String)
      let checkMarks: Bool = (entry["checkMarks"] as? Bool) ?? false
      let minFenceTicks: Int = (entry["minFenceTicks"] as? Int) ?? 0

      let snap1 = try parseAnswerDocument(markdown)
      let blocks1 = snap1.nodes.map(\.block)
      let written = writeAnswerMarkdown(blocks1)

      if blocks1.isEmpty {
        XCTAssertEqual(written, "", "\(name): empty blocks must write empty string")
      } else {
        XCTAssertFalse(written.hasSuffix("\n"), "\(name): output must not end with newline")
      }
      if minFenceTicks > 0 {
        XCTAssertGreaterThanOrEqual(
          maxBacktickFenceRun(written), minFenceTicks,
          "\(name): expected fence >= \(minFenceTicks) backticks\n\(written)")
      }

      let snap2 = try parseAnswerDocument(written)
      let blocks2 = snap2.nodes.map(\.block)
      XCTAssertEqual(
        CodecJSON.from(answerBlocksJSON(blocks2)),
        CodecJSON.from(answerBlocksJSON(blocks1)),
        "\(name): parse -> write(blocks) -> parse diverged\nwritten:\n\(written)")

      // Idempotence
      XCTAssertEqual(writeAnswerMarkdown(blocks2), written, "\(name): writeAnswerMarkdown not idempotent")

      // Node overload preserves blocks and marks
      let writtenNodes = writeAnswerMarkdown(snap1.nodes)
      let snap3 = try parseAnswerDocument(writtenNodes)
      XCTAssertEqual(
        CodecJSON.from(answerBlocksJSON(snap3.nodes.map(\.block))),
        CodecJSON.from(answerBlocksJSON(blocks1)),
        "\(name): write(nodes) blocks diverged")
      if checkMarks {
        XCTAssertEqual(snap3.nodes.map(\.marks), snap1.nodes.map(\.marks), "\(name): write(nodes) marks diverged")
      }
    }
  }

  func testCodeFenceLengtheningFor3To7Backticks() throws {
    for ticks in [3, 4, 5, 7] {
      let inner = String(repeating: "`", count: ticks)
      let langs: [String?] = [nil, "md", "swift"]
      for lang in langs {
        for text in ["\(inner)\nline inside\n\(inner)", "prefix \(inner) middle\n\(inner)js\ncode\n\(inner)", inner] {
          let block = AnswerBlock.code(text: text, lang: lang)
          let md = writeAnswerMarkdown([block])
          XCTAssertFalse(md.hasSuffix("\n"))
          XCTAssertGreaterThanOrEqual(
            maxBacktickFenceRun(md), ticks + 1,
            "ticks=\(ticks) lang=\(String(describing: lang)) fence too short:\n\(md)")
          let reparsed = try parseAnswerDocument(md).nodes.map(\.block)
          XCTAssertEqual(
            CodecJSON.from(answerBlocksJSON(reparsed)),
            CodecJSON.from(answerBlocksJSON([block])),
            "ticks=\(ticks) lang=\(String(describing: lang)) round-trip failed")
        }
      }
    }
  }

  func testSeededRandomRoundtripCorpus() throws {
    let rounds: Int = ProcessInfo.processInfo.environment["ANSWER_ROUND_TRIPS"].flatMap({ Int($0) }) ?? 2_000
    var rng = CodecRandom(state: 20261231)

    let inlineAtoms = [
      "rain", "coastal trail", "reading notes", "v1.2", "東京", "café", "cafe\u{0301}",
      "🌧️", "👩‍💻", "🇫🇷", "**bold text**", "*italic text*", "***bold italic***",
      "`code_token`", "[guide](https://example.com/docs_(v2)/intro)", "[note](ref:doc-1)",
      "**[bold link](https://example.com/x)**", "*[ital link](https://example.com/y)*",
      "~~old text~~", "a\\*b", "100%",
    ]
    let cells = [
      "plain", "x\\|y", "`a\\|b`", "**ok**", "*warm*", "[log](https://example.com/r_(1))", "東京 21°C",
    ]

    func inlineLine() -> String {
      let count = 1 + rng.next(4)
      return (0..<count).map { _ in rng.pick(inlineAtoms) }.joined(separator: " ")
    }

    func makeRandomBlock() -> String {
      switch rng.next(13) {
      case 0:
        return rng.next(10) < 7 ? inlineLine() : "\(rng.pick(["42.", "-", "Intro"]))\n\(inlineLine())"
      case 1:
        let pick = rng.next(5)
        if pick == 0 { return "# \(inlineLine())" }
        if pick == 1 { return "## \(inlineLine())" }
        if pick == 2 { return "### \(inlineLine())" }
        if pick == 3 { return "**Section \(rng.next(50)):**" }
        return "#### \(inlineLine())"
      case 2:
        let count = 1 + rng.next(4)
        return (0..<count).map { _ in
          let indent = rng.pick(["", "", "  ", "    "])
          let isDash = rng.next(8) == 0
          return isDash ? "\(indent)* --" : "\(indent)\(rng.pick(["- ", "* "]))\(inlineLine())"
        }.joined(separator: "\n")
      case 3:
        let start = rng.pick([1, 1, 3, 7])
        let count = 1 + rng.next(3)
        return (0..<count).map { "\(start + $0). \(inlineLine())" }.joined(separator: "\n")
      case 4:
        return "> \(inlineLine())"
      case 5:
        return "---"
      case 6:
        let cols = rng.pick([1, 2, 3])
        let header = "| " + (0..<cols).map { _ in rng.pick(cells) }.joined(separator: " | ") + " |"
        let sep = "| " + (0..<cols).map { _ in "---" }.joined(separator: " | ") + " |"
        let rows = (0..<(1 + rng.next(3))).map { _ in
          "| " + (0..<cols).map { _ in rng.pick(cells) }.joined(separator: " | ") + " |"
        }
        return ([header, sep] + rows).joined(separator: "\n")
      case 7:
        switch rng.next(6) {
        case 0: return "```js\nconst rain = 3\nreturn rain\n```"
        case 1: return "````md\n```txt\ninside three\n```\n````"
        case 2: return "`````md\n````\ninside four\n````\n`````"
        case 3: return "``````md\n`````\ninside five\n`````\n``````"
        case 4: return "```math\n$$x + y$$\na^2 + b^2 = c^2\n```"
        default: return "```\n~~~\nplain code line\n```"
        }
      case 8:
        return "```options\nCompare :: Compare both days :: Useful summary\n- - Bullet item :: Run bullet\n- ```\n```"
      case 9:
        return "```insights\nTotal :: 12 mm :: Three stations :: [Open](https://example.com/rain)\nWind :: 20 km/h\n```"
      case 10:
        let kind = rng.pick(["bar", "line", "area", "pie"])
        let vals = kind == "pie" ? "[25,75]" : "[0,4.5]"
        return "```chart\n{\"title\":\"Weekly Rain\",\"kind\":\"\(kind)\",\"labels\":[\"Mon\",\"Tue\"],\"series\":[{\"label\":\"Value\",\"values\":\(vals)}]}\n```"
      case 11:
        return "```tools\nweather.search :: June\nnotes.list\n- - dash.tool :: arg\n```"
      default:
        return "```context\ndoc-1\nperson-sam\nplugin-weather\n```"
      }
    }

    for i in 0..<rounds {
      let count = 1 + rng.next(5)
      let source = (0..<count).map { _ in makeRandomBlock() }.joined(separator: "\n\n")
      let snap1 = try parseAnswerDocument(source)
      let blocks1 = snap1.nodes.map(\.block)
      let written = writeAnswerMarkdown(blocks1)
      if !blocks1.isEmpty { XCTAssertFalse(written.hasSuffix("\n"), "doc #\(i) trailing newline") }
      let snap2 = try parseAnswerDocument(written)
      XCTAssertEqual(
        CodecJSON.from(answerBlocksJSON(snap2.nodes.map(\.block))),
        CodecJSON.from(answerBlocksJSON(blocks1)),
        "doc #\(i) round-trip mismatch\nsource:\n\(source)\nwritten:\n\(written)")
      if i % 10 == 0 {
        let writtenNodes = writeAnswerMarkdown(snap1.nodes)
        let snapNodes = try parseAnswerDocument(writtenNodes)
        XCTAssertEqual(snapNodes.nodes.map(\.marks), snap1.nodes.map(\.marks), "doc #\(i) marks mismatch")
      }
    }
    print("round trips: \(rounds)/\(rounds) random docs")
  }

  func test500BlockStructuralReuseAcrossAllEditPositions() throws {
    func makeBlock(_ i: Int, _ suffix: String = "") -> String {
      switch i % 7 {
      case 0: return "Paragraph \(i) with **bold** and *italic* reading notes\(suffix)."
      case 1: return "\(String(repeating: "#", count: (i % 3) + 1)) Heading \(i)\(suffix)"
      case 2: return "- List item \(i)a\(suffix)\n- List item \(i)b"
      case 3: return "1. Step \(i)a\(suffix)\n2. Step \(i)b"
      case 4: return "| Col A | Col B |\n| --- | --- |\n| row-\(i)\(suffix) | val-\(i) |"
      case 5: return "```js\nconst block_\(i) = \"payload-\(i)\(suffix)-storage\"\n```"
      default: return "> Quote travel note \(i)\(suffix)"
      }
    }

    let baseSources = (0..<500).map { makeBlock($0) }
    let snapOld = try parseAnswerDocument(baseSources.joined(separator: "\n\n"))
    let blocksOld = snapOld.nodes.map(\.block)
    XCTAssertEqual(blocksOld.count, 500)

    func countShared(_ old: [AnswerBlock], _ reused: [AnswerBlock]) -> Int {
      var usedIndices = Set<Int>()
      var count = 0
      for item in reused {
        if let idx = old.indices.first(where: { !usedIndices.contains($0) && sharesBlockStorage(old[$0], item) }) {
          usedIndices.insert(idx)
          count += 1
        }
      }
      return count
    }

    // 1. 0 edits -> 500 / 500 preserved
    do {
      let snapSame = try parseAnswerDocument(baseSources.joined(separator: "\n\n"))
      let reused = reuseAnswerBlocks(blocksOld, snapSame.nodes.map(\.block))
      XCTAssertEqual(reused.count, 500)
      XCTAssertEqual(countShared(blocksOld, reused), 500, "0 edits must preserve 500/500 storage")
      let snapReused = reuseAnswerBlocks(snapOld, snapSame)
      XCTAssertEqual(countShared(blocksOld, snapReused.nodes.map(\.block)), 500)
      XCTAssertEqual(snapReused.nodes.map(\.key), snapOld.nodes.map(\.key))
    }

    // 2. Edit 1 block at start (0), middle (250), end (499) -> 499 / 500 preserved
    for editIdx in [0, 250, 499] {
      var edited = baseSources
      edited[editIdx] = makeBlock(editIdx, "-edited")
      let snapNew = try parseAnswerDocument(edited.joined(separator: "\n\n"))
      let blocksNew = snapNew.nodes.map(\.block)
      let reused = reuseAnswerBlocks(blocksOld, blocksNew)
      XCTAssertEqual(reused.count, 500)
      XCTAssertEqual(
        CodecJSON.from(answerBlocksJSON(reused)),
        CodecJSON.from(answerBlocksJSON(blocksNew)),
        "edit@\(editIdx) content diverged")
      XCTAssertEqual(countShared(blocksOld, reused), 499, "edit@\(editIdx) must preserve 499/500 storage")
      XCTAssertFalse(sharesBlockStorage(blocksOld[editIdx], reused[editIdx]))
      for i in 0..<500 where i != editIdx {
        XCTAssertTrue(sharesBlockStorage(blocksOld[i], reused[i]), "edit@\(editIdx): block \(i) lost shared storage")
      }

      let snapReused = reuseAnswerBlocks(snapOld, snapNew)
      XCTAssertEqual(countShared(blocksOld, snapReused.nodes.map(\.block)), 499)
      XCTAssertEqual(snapReused.nodes[editIdx].key, snapOld.nodes[editIdx].key)
      XCTAssertEqual(Set(snapReused.nodes.map(\.key)).count, 500)
    }

    // 3. Insert 1 block at start (0), middle (250), end (500) -> 500 / 501 preserved
    for insertIdx in [0, 250, 500] {
      var edited = baseSources
      edited.insert("Inserted reading note paragraph.", at: insertIdx)
      let snapNew = try parseAnswerDocument(edited.joined(separator: "\n\n"))
      let reused = reuseAnswerBlocks(blocksOld, snapNew.nodes.map(\.block))
      XCTAssertEqual(reused.count, 501)
      XCTAssertEqual(countShared(blocksOld, reused), 500, "insert@\(insertIdx) must preserve 500/501 storage")

      let snapReused = reuseAnswerBlocks(snapOld, snapNew)
      XCTAssertEqual(countShared(blocksOld, snapReused.nodes.map(\.block)), 500)
      XCTAssertEqual(Set(snapReused.nodes.map(\.key)).count, 501)
    }

    // 4. Delete 1 block at start (0), middle (250), end (499) -> 499 / 499 preserved
    for deleteIdx in [0, 250, 499] {
      var edited = baseSources
      edited.remove(at: deleteIdx)
      let snapNew = try parseAnswerDocument(edited.joined(separator: "\n\n"))
      let reused = reuseAnswerBlocks(blocksOld, snapNew.nodes.map(\.block))
      XCTAssertEqual(reused.count, 499)
      XCTAssertEqual(countShared(blocksOld, reused), 499, "delete@\(deleteIdx) must preserve 499/499 storage")

      let snapReused = reuseAnswerBlocks(snapOld, snapNew)
      XCTAssertEqual(countShared(blocksOld, snapReused.nodes.map(\.block)), 499)
    }

    // 5. All 500 blocks edited -> 0 / 500 preserved
    do {
      let allEdited = (0..<500).map { makeBlock($0, "-completely-new") }
      let snapNew = try parseAnswerDocument(allEdited.joined(separator: "\n\n"))
      let reused = reuseAnswerBlocks(blocksOld, snapNew.nodes.map(\.block))
      XCTAssertEqual(reused.count, 500)
      XCTAssertEqual(countShared(blocksOld, reused), 0, "all edits must preserve 0/500 storage")
    }
  }

  private func cases(_ name: String) throws -> [[String: Any]] {
    let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json"))
    return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
  }

  func testWrittenTextIsTheSameAsInTypeScript() throws {
    let list = try cases("write-cases")
    XCTAssertGreaterThan(list.count, 20)
    for item in list {
      let name = try XCTUnwrap(item["name"] as? String)
      let written = try XCTUnwrap(item["written"] as? String)
      let nodes = try parseAnswerDocument(XCTUnwrap(item["markdown"] as? String)).nodes
      XCTAssertEqual(Array(writeAnswerMarkdown(nodes).utf16), Array(written.utf16), name)
      let again = try parseAnswerDocument(written).nodes
      XCTAssertEqual(CodecJSON.from(answerBlocksJSON(again.map(\.block))), CodecJSON.from(answerBlocksJSON(nodes.map(\.block))), name)
      XCTAssertEqual(again.map(\.marks), nodes.map(\.marks), name)
    }
  }

  func testKeysAndOldNodesAreTheSameAsInTypeScript() throws {
    let list = try cases("reuse-cases")
    XCTAssertGreaterThan(list.count, 10)
    for item in list {
      let name = try XCTUnwrap(item["name"] as? String)
      let before = try parseAnswerDocument(XCTUnwrap(item["previous"] as? String))
      let after = try parseAnswerDocument(XCTUnwrap(item["next"] as? String))
      let result = reuseAnswerBlocks(before, after)
      XCTAssertEqual(result.nodes.map(\.key), try XCTUnwrap(item["keys"] as? [String]), name)
      let blocks = reuseAnswerBlocks(before.nodes.map(\.block), after.nodes.map(\.block))
      let old = try XCTUnwrap(item["old"] as? [Any]).map { $0 as? Int }
      for (index, position) in old.enumerated() {
        guard let position else { continue }
        XCTAssertTrue(sharesBlockStorage(before.nodes[position].block, result.nodes[index].block), name)
        XCTAssertTrue(sharesBlockStorage(before.nodes[position].block, blocks[index]), name)
      }
      XCTAssertEqual(CodecJSON.from(answerBlocksJSON(result.nodes.map(\.block))), CodecJSON.from(answerBlocksJSON(after.nodes.map(\.block))), name)
      XCTAssertEqual(result.nodes.map(\.marks), after.nodes.map(\.marks), name)
    }
  }

  func testReuseIsExact() {
    func chart(_ value: Double) -> AnswerBlock {
      .chart(AnswerChart(title: "Delta", kind: "bar", labels: ["A"], series: [AnswerChartSeries(label: "S", values: [value])]))
    }
    func text(_ value: String) -> AnswerBlock { .paragraph(runs: [AnswerRun(text: value)]) }
    let other = text("another block")
    // Alone, and behind another block, where the content is looked up.
    for more in [[], [other]] {
      let zero = reuseAnswerBlocks(more + [chart(0)], [chart(-0.0)] + more)
      guard case .chart(let result) = zero[0] else { return XCTFail("The chart is missing") }
      XCTAssertEqual(result.series[0].values[0].sign, .minus)
      let accents = reuseAnswerBlocks(more + [text("cafe\u{301}")], [text("caf\u{e9}")] + more)
      guard case .paragraph(let runs) = accents[0] else { return XCTFail("The paragraph is missing") }
      XCTAssertEqual(Array(runs[0].text.utf16), Array("caf\u{e9}".utf16))
    }
    let old = text("repeat")
    let twice = reuseAnswerBlocks([old], [text("repeat"), text("repeat")])
    XCTAssertTrue(sharesBlockStorage(old, twice[0]))
    XCTAssertFalse(sharesBlockStorage(old, twice[1]))
  }

  func testManyMovedBlocksAreFoundByContent() {
    // The text of each link is the same, so only the address is different.
    func links() -> [AnswerBlock] {
      (0..<5_000).map { .paragraph(runs: [AnswerRun(text: "Source", link: true, href: "https://example.com/\($0)")]) }
    }
    let old = links()
    let start = Date()
    let result = reuseAnswerBlocks(old, links().reversed())
    XCTAssertLessThan(Date().timeIntervalSince(start), 5)
    XCTAssertTrue(zip(result, old.reversed()).allSatisfy { sharesBlockStorage($1, $0) })
  }

  func testTheSameSnapshotKeepsItsKeys() throws {
    var document = AnswerDocument()
    _ = try document.append("# Rain\n\nToday")
    let open = document.snapshot
    _ = try document.append(" 4 mm\n\n- boots")
    XCTAssertEqual(reuseAnswerBlocks(open, document.snapshot), document.snapshot)

    // An old node that stands twice in a wrong snapshot is used once, and no key stands twice.
    var wrong = document.snapshot
    wrong.nodes = [wrong.nodes[0], wrong.nodes[0]]
    for text in ["# Rain\n\n# Rain", "# Rain\n\n# Wind", "# Wind\n\n# Rain\n\n# Rain"] {
      let next = try parseAnswerDocument(text)
      let result = reuseAnswerBlocks(wrong, next)
      XCTAssertEqual(Set(result.nodes.map(\.key)).count, next.nodes.count)
      XCTAssertEqual(result.nodes.map(\.block), next.nodes.map(\.block))
    }
  }
}
