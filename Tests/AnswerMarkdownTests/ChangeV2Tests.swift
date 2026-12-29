import Foundation
import XCTest

@testable import AnswerMarkdown

final class ChangeV2OracleTests: XCTestCase {
  // MARK: - Standalone UTF-16 exact snapshot comparator

  private func assertUTF16EqualRuns(
    _ lhs: [AnswerRun], _ rhs: [AnswerRun], _ context: String,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertEqual(lhs.count, rhs.count, context, file: file, line: line)
    for (a, b) in zip(lhs, rhs) {
      XCTAssertEqual(Array(a.text.utf16), Array(b.text.utf16), context, file: file, line: line)
      XCTAssertEqual(a.bold, b.bold, context, file: file, line: line)
      XCTAssertEqual(a.italic, b.italic, context, file: file, line: line)
      XCTAssertEqual(a.code, b.code, context, file: file, line: line)
      XCTAssertEqual(a.link, b.link, context, file: file, line: line)
      XCTAssertEqual(a.href.map { Array($0.utf16) }, b.href.map { Array($0.utf16) }, context, file: file, line: line)
      XCTAssertEqual(a.ref.map { Array($0.utf16) }, b.ref.map { Array($0.utf16) }, context, file: file, line: line)
    }
  }

  private func assertSnapshotsUTF16Equal(
    _ lhs: AnswerSnapshot, _ rhs: AnswerSnapshot, _ context: String,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertEqual(lhs.revision, rhs.revision, context, file: file, line: line)
    XCTAssertEqual(lhs.finished, rhs.finished, context, file: file, line: line)
    XCTAssertEqual(lhs.withheld, rhs.withheld, context, file: file, line: line)
    XCTAssertEqual(lhs.nodes.count, rhs.nodes.count, context, file: file, line: line)
    for (a, b) in zip(lhs.nodes, rhs.nodes) {
      XCTAssertEqual(Array(a.key.utf16), Array(b.key.utf16), context, file: file, line: line)
      XCTAssertEqual(a.settled, b.settled, context, file: file, line: line)
      XCTAssertEqual(a.indent, b.indent, context, file: file, line: line)
      XCTAssertEqual(a.marks, b.marks, context, file: file, line: line)
      XCTAssertEqual(a.info.map { Array($0.utf16) }, b.info.map { Array($0.utf16) }, context, file: file, line: line)
      XCTAssertEqual(a.dropped, b.dropped, context, file: file, line: line)
      switch (a.block, b.block) {
      case (.paragraph(let r1), .paragraph(let r2)):
        assertUTF16EqualRuns(r1, r2, context, file: file, line: line)
      case (.heading(let l1, let r1), .heading(let l2, let r2)):
        XCTAssertEqual(l1, l2, context, file: file, line: line)
        assertUTF16EqualRuns(r1, r2, context, file: file, line: line)
      case (.quote(let r1), .quote(let r2)):
        assertUTF16EqualRuns(r1, r2, context, file: file, line: line)
      case (.code(let t1, let lang1), .code(let t2, let lang2)):
        XCTAssertEqual(Array(t1.utf16), Array(t2.utf16), context, file: file, line: line)
        XCTAssertEqual(lang1, lang2, context, file: file, line: line)
      case (.list(let o1, let items1), .list(let o2, let items2)):
        XCTAssertEqual(o1, o2, context, file: file, line: line)
        XCTAssertEqual(items1.count, items2.count, context, file: file, line: line)
        for (i1, i2) in zip(items1, items2) {
          assertUTF16EqualRuns(i1, i2, context, file: file, line: line)
        }
      case (.table(let h1, let rows1), .table(let h2, let rows2)):
        XCTAssertEqual(h1.count, h2.count, context, file: file, line: line)
        for (c1, c2) in zip(h1, h2) {
          assertUTF16EqualRuns(c1, c2, context, file: file, line: line)
        }
        XCTAssertEqual(rows1.count, rows2.count, context, file: file, line: line)
        for (row1, row2) in zip(rows1, rows2) {
          XCTAssertEqual(row1.count, row2.count, context, file: file, line: line)
          for (c1, c2) in zip(row1, row2) {
            assertUTF16EqualRuns(c1, c2, context, file: file, line: line)
          }
        }
      default:
        XCTAssertEqual(a.block, b.block, context, file: file, line: line)
      }
    }
  }

  private struct PRNG {
    var state: UInt32
    mutating func next(_ limit: Int) -> Int {
      state &+= 0x6D2B_79F5
      var t = (state ^ (state >> 15)) &* (1 | state)
      t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
      return Int(t ^ (t >> 14)) % limit
    }
  }

  private func loadSharedCases() throws -> [[String: Any]] {
    let url: URL
    if let envPath = ProcessInfo.processInfo.environment["ANSWER_CHANGE_V2_CASES"], !envPath.isEmpty {
      url = URL(fileURLWithPath: envPath)
    } else {
      url = try XCTUnwrap(
        Bundle.module.url(forResource: "change-v2-cases", withExtension: "json"),
        "Missing change-v2-cases.json in test bundle (or set ANSWER_CHANGE_V2_CASES)"
      )
    }
    let data = try Data(contentsOf: url)
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [[String: Any]])
  }

  // MARK: - 1. Shared change-v2-cases.json

  func testSharedChangeV2Cases() throws {
    let cases = try loadSharedCases()
    XCTAssertGreaterThanOrEqual(cases.count, 50)

    for row in cases {
      let name = try XCTUnwrap(row["name"] as? String)
      let snapData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(row["snapshot"]))
      var snapshot = try AnswerSnapshot(json: snapData)
      let rawChanges = try XCTUnwrap(row["changes"] as? [Any])

      if let expectedError = row["error"] as? String {
        let afterData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(row["snapshotAfter"]))
        let expectedAfter = try AnswerSnapshot(json: afterData)
        var caught: AnswerDocumentError?
        for rawChange in rawChanges {
          let changeData = try JSONSerialization.data(withJSONObject: rawChange)
          do {
            let change = try AnswerChange(json: changeData)
            try snapshot.apply(change)
          } catch let err as AnswerDocumentError {
            caught = err
            break
          }
        }
        let err = try XCTUnwrap(caught, "Expected error '\(expectedError)' for case \(name)")
        XCTAssertEqual(err.code.rawValue, expectedError, "Case \(name): \(err.message)")
        let action = expectedError == "version"
          ? ". Update this client, or ask the sender for blocks."
          : ". Ask the sender for a snapshot."
        XCTAssertTrue(err.message.hasSuffix(action), "Case \(name): \(err.message)")
        if expectedError == "gap",
           let first = rawChanges.first as? [String: Any],
           let from = first["from"] as? Int
        {
          XCTAssertTrue(
            err.message.contains("\(snapshot.revision)") && err.message.contains("\(from)"),
            "Gap message must include both revisions for \(name): \(err.message)"
          )
        }
        assertSnapshotsUTF16Equal(snapshot, expectedAfter, "Rollback failed for case \(name)")
      } else {
        let resultData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(row["result"]))
        let expected = try AnswerSnapshot(json: resultData)
        for rawChange in rawChanges {
          let changeData = try JSONSerialization.data(withJSONObject: rawChange)
          let change = try AnswerChange(json: changeData)
          // Round-trip the decoded change through json() and decode again.
          let reencoded = try AnswerChange(json: try change.json())
          XCTAssertEqual(reencoded, change, "Change JSON round-trip mismatch for case \(name)")
          try snapshot.apply(reencoded)
        }
        assertSnapshotsUTF16Equal(snapshot, expected, "Mismatch for case \(name)")
        let roundTripped = try AnswerSnapshot(json: try snapshot.json())
        assertSnapshotsUTF16Equal(roundTripped, expected, "Snapshot JSON round-trip mismatch for case \(name)")
      }
    }
  }

  // MARK: - 2. Direct Swift API validation, rollback, and CoW independence

  func testDirectSwiftPlaceValidationAndRollback() throws {
    XCTAssertEqual(answerChangeVersion, 1)

    let tableNode = AnswerNode(
      key: "0", settled: false,
      block: .table(
        header: [[AnswerRun(text: "City")], [AnswerRun(text: "Note")]],
        rows: [[[AnswerRun(text: "Bern")], [AnswerRun(text: "Snow 🚀")]]]
      )
    )
    let listNode = AnswerNode(
      key: "20", settled: false,
      block: .list(ordered: false, items: [[AnswerRun(text: "Coat")]]),
      marks: [AnswerItemMark(indent: 0)]
    )
    let base = AnswerSnapshot(revision: 1, finished: false, withheld: 0, nodes: [tableNode, listNode])

    // v1 with non-empty places must throw .invalid on both json() and apply()
    let v1WithPlace = AnswerChange(
      version: .v1, from: 1, to: 2,
      ops: [.text(at: 1, run: 0, keep: 4, add: "s")],
      places: [0: .item(0)]
    )
    XCTAssertThrowsError(try v1WithPlace.json()) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    var copy1 = base
    XCTAssertThrowsError(try copy1.apply(v1WithPlace)) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    assertSnapshotsUTF16Equal(copy1, base, "v1 with place must not mutate snapshot")

    // Out-of-range place key throws .invalid
    let badKey = AnswerChange(
      version: .v2, from: 1, to: 2,
      ops: [.text(at: 1, run: 0, keep: 4, add: "s")],
      places: [5: .item(0)]
    )
    XCTAssertThrowsError(try badKey.json()) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    var copy2 = base
    XCTAssertThrowsError(try copy2.apply(badKey)) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    assertSnapshotsUTF16Equal(copy2, base, "bad place key must not mutate snapshot")

    // Place on .settle throws .invalid
    let placeOnSettle = AnswerChange(
      version: .v2, from: 1, to: 2,
      ops: [.settle(at: 0, count: 1)],
      places: [0: .row(0)]
    )
    XCTAssertThrowsError(try placeOnSettle.json()) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    var copy3 = base
    XCTAssertThrowsError(try copy3.apply(placeOnSettle)) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    assertSnapshotsUTF16Equal(copy3, base, "place on settle must not mutate snapshot")

    // Multi-op rollback with v2 places + surrogate split at final op
    var rolled = base
    let failing = AnswerChange(
      version: .v2, from: 1, to: 2,
      ops: [
        .text(at: 0, run: 0, keep: 4, add: ", CH"),
        .children(at: 0, keep: 2, add: .items([[AnswerRun(text: "-1 C")]]), marks: []),
        .text(at: 1, run: 0, keep: 4, add: " packed"),
        .children(at: 1, keep: 1, add: .runs([AnswerRun(text: " warm", bold: true)]), marks: []),
        // Splits surrogate pair in "Snow 🚀" (index 5 = high surrogate, 6 = low surrogate)
        .text(at: 0, run: 0, keep: 6, add: "bad"),
      ],
      places: [
        0: .cell(row: 0, cell: 0),
        1: .row(0),
        2: .item(0),
        3: .item(0),
        4: .cell(row: 0, cell: 1),
      ],
      finished: true,
      withheld: 3
    )
    XCTAssertThrowsError(try rolled.apply(failing)) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    assertSnapshotsUTF16Equal(rolled, base, "multi-op v2 rollback failed")

    // Two copies of a snapshot diverge independently under v2 edits
    var branchA = base
    var branchB = base
    try branchA.apply(AnswerChange(
      version: .v2, from: 1, to: 2,
      ops: [.text(at: 0, run: 0, keep: 4, add: " A")],
      places: [0: .cell(row: 0, cell: 0)]
    ))
    try branchB.apply(AnswerChange(
      version: .v2, from: 1, to: 2,
      ops: [.text(at: 0, run: 0, keep: 4, add: " B")],
      places: [0: .cell(row: 0, cell: 0)]
    ))
    assertSnapshotsUTF16Equal(base, AnswerSnapshot(revision: 1, finished: false, withheld: 0, nodes: [tableNode, listNode]), "base mutated")
    XCTAssertNotEqual(branchA, branchB)
  }

  // MARK: - 3. 16 KB Wire Budget <= 4 MB & <= 2.2x Doubling

  private func measureV2Wire(_ text: String) throws -> Int {
    var doc = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))
    var view = AnswerSnapshot()
    var totalBytes = 0
    for scalar in text.unicodeScalars {
      let ch = try doc.append(String(scalar))
      XCTAssertEqual(ch.version, .v2, "changeVersion .v2 must emit version .v2")
      let data = try ch.json()
      totalBytes += data.count
      try view.apply(try AnswerChange(json: data))
    }
    let end = doc.finish()
    XCTAssertEqual(end.version, .v2, "changeVersion .v2 finish must emit version .v2")
    let endData = try end.json()
    totalBytes += endData.count
    try view.apply(try AnswerChange(json: endData))

    assertSnapshotsUTF16Equal(view, doc.snapshot, "receiver != sender")
    let parsed = try parseAnswerDocument(text)
    assertSnapshotsUTF16Equal(
      AnswerSnapshot(revision: parsed.revision, finished: parsed.finished, withheld: parsed.withheld, nodes: doc.snapshot.nodes),
      parsed,
      "v2 document != parseAnswerDocument"
    )
    return totalBytes
  }

  private func assertLinearWire(_ label: String, makeText: (Int) -> String) throws {
    let sizes = [4096, 8192, 16384]
    var counts: [Int] = []
    for n in sizes {
      let bytes = try measureV2Wire(makeText(n))
      counts.append(bytes)
      if counts.count >= 2 {
        let prev = counts[counts.count - 2]
        let ratio = Double(bytes) / Double(prev)
        XCTAssertLessThanOrEqual(
          ratio, 2.2,
          "\(label): wire doubling \(sizes[counts.count - 2]) -> \(n) grew \(String(format: "%.3f", ratio))x (\(prev) B -> \(bytes) B)"
        )
      }
    }
    let top = counts[counts.count - 1]
    XCTAssertLessThanOrEqual(top, 4_000_000, "\(label): 16 KB wire bytes \(top) exceeds 4,000,000 B")
  }

  func testWireBudget16KBTableRowAndListItem() throws {
    try assertLinearWire("open-table-cell-cjk") { n in
      "| a | b |\n| --- | --- |\n| 1 | \(String(repeating: "文", count: n)) |"
    }
    try assertLinearWire("open-list-item-cjk") { n in
      "- \(String(repeating: "文", count: n))"
    }
  }

  // MARK: - 4. Emoji, CJK, Combining Marks UTF-16 Alignment

  func testUnicodeEmojiCJKCombiningUTF16Alignment() throws {
    let cases = [
      "| City | Notes |\n| --- | --- |\n| 東京の天気 | 中文测试 🌤 👨‍👩‍👧‍👦 👋🏽 🇫🇷 cafe\u{0301} क\u{094D}\u{0937} \u{1112}\u{1161}\u{11AB} |",
      "- 中文测试 🚀 👨‍👩‍👧‍👦 👋🏽 🇫🇷 cafe\u{0301} क\u{094D}\u{0937} \u{1112}\u{1161}\u{11AB}\n  - **nested** 🌤 東京",
      "1. Release v2.1 🚀\n2. Notes: 👨‍👩‍👧‍👦 + cafe\u{0301} + 中文测试",
    ]
    for text in cases {
      var d1 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v1))
      var d2 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))
      var v1 = AnswerSnapshot()
      var v2 = AnswerSnapshot()
      for scalar in text.unicodeScalars {
        let piece = String(scalar)
        let c1 = try d1.append(piece)
        let c2 = try d2.append(piece)
        XCTAssertEqual(c1.version, .v1)
        XCTAssertTrue(c1.places.isEmpty)
        XCTAssertEqual(c2.version, .v2)
        try v1.apply(try AnswerChange(json: try c1.json()))
        try v2.apply(try AnswerChange(json: try c2.json()))
        assertSnapshotsUTF16Equal(v2, v1, "Unicode scalar step diverged for \(text)")
        assertSnapshotsUTF16Equal(v2, d2.snapshot, "v2 receiver diverged for \(text)")
      }
      try v1.apply(try AnswerChange(json: try d1.finish().json()))
      try v2.apply(try AnswerChange(json: try d2.finish().json()))
      assertSnapshotsUTF16Equal(v2, v1, "Unicode finish diverged for \(text)")
    }
  }

  // MARK: - 5. Step-by-step v1 vs v2 Replay Equivalence & Strict v1 Preservation

  func testStepByStepV1VsV2ReplayEquivalence() throws {
    var prng = PRNG(state: 20261230)
    let fixtures = [
      """
      # Weather Log

      | Day | Sky | Rain |
      | --- | --- | --- |
      | Mon | 🌤 **clear** | 0 mm |
      | Tue | 中文测试 `cafe\u{0301}` | 4 mm 🇫🇷 |

      - Pack boots 👋🏽
        - Check route 👨‍👩‍👧‍👦
      - Read chapter 3

      1. Build package
      2. Run tests 🚀
      """,
      "| a | b |\n| --- | --- |\n| 1 | \(String(repeating: "中文 ", count: 220))**done** |\n| 2 | clear |",
      "- \(String(repeating: "note ", count: 140))`ok` 🌤\n  - nested item\n- third",
    ]

    for (fIdx, text) in fixtures.enumerated() {
      let scalars = Array(text.unicodeScalars)
      for round in 0..<3 {
        var d1 = AnswerDocument()
        var d2 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))
        var v1 = AnswerSnapshot()
        var v2 = AnswerSnapshot()
        var at = 0
        while at < scalars.count {
          let step = round == 0 ? 1 : (1 + prng.next(19))
          let end = min(scalars.count, at + step)
          let chunk = String(String.UnicodeScalarView(scalars[at..<end]))
          at = end
          let c1 = try d1.append(chunk)
          let c2 = try d2.append(chunk)
          XCTAssertEqual(c1.version, .v1)
          XCTAssertTrue(c1.places.isEmpty)
          let c1Data = try c1.json()
          let c1Str = try XCTUnwrap(String(data: c1Data, encoding: .utf8))
          XCTAssertFalse(c1Str.contains(#""item":"#), "v1 JSON must not contain item")
          XCTAssertFalse(c1Str.contains(#""row":"#), "v1 JSON must not contain row")
          XCTAssertFalse(c1Str.contains(#""cell":"#), "v1 JSON must not contain cell")
          XCTAssertEqual(c2.version, .v2)
          let c2Data = try c2.json()
          let c2Str = try XCTUnwrap(String(data: c2Data, encoding: .utf8))
          XCTAssertTrue(c2Str.contains(#""v":2"#), "v2 JSON must contain v:2")

          try v1.apply(try AnswerChange(json: c1Data))
          try v2.apply(try AnswerChange(json: c2Data))
          assertSnapshotsUTF16Equal(v2, v1, "fixture \(fIdx) round \(round) at \(at)")
          assertSnapshotsUTF16Equal(v2, d2.snapshot, "fixture \(fIdx) round \(round) receiver at \(at)")
        }
        try v1.apply(try AnswerChange(json: try d1.finish().json()))
        try v2.apply(try AnswerChange(json: try d2.finish().json()))
        assertSnapshotsUTF16Equal(v2, v1, "fixture \(fIdx) round \(round) finish")

        // Exercise sync() rewrite and reopen
        let edited = "# Updated\n\n" + text + "\n\n- Extra item 🚀"
        let sc1 = try d1.sync(edited)
        let sc2 = try d2.sync(edited)
        XCTAssertEqual(sc1.version, .v1)
        XCTAssertTrue(sc1.places.isEmpty)
        XCTAssertEqual(sc2.version, .v2)
        try v1.apply(try AnswerChange(json: try sc1.json()))
        try v2.apply(try AnswerChange(json: try sc2.json()))
        assertSnapshotsUTF16Equal(v2, v1, "fixture \(fIdx) round \(round) sync")
        try v1.apply(try AnswerChange(json: try d1.finish().json()))
        try v2.apply(try AnswerChange(json: try d2.finish().json()))
        assertSnapshotsUTF16Equal(v2, v1, "fixture \(fIdx) round \(round) sync finish")
      }
    }
  }
}
