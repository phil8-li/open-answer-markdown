import Foundation
import XCTest

@testable import AnswerMarkdown

final class ChangeTests: XCTestCase {
  func testSharedChangeCases() throws {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "change-cases", withExtension: "json"))
    let data = try Data(contentsOf: url)
    let cases = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    XCTAssertGreaterThanOrEqual(cases.count, 40)

    for row in cases {
      let name = try XCTUnwrap(row["name"] as? String)
      let snapData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(row["snapshot"]))
      var snapshot = try AnswerSnapshot(json: snapData)
      let rawChanges = try XCTUnwrap(row["changes"] as? [Any])

      if let expectedError = row["error"] as? String {
        let afterData = try JSONSerialization.data(
          withJSONObject: try XCTUnwrap(row["snapshotAfter"]))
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
        // The message says what the app can do.
        let action = expectedError == "version" ? ". Update this client, or ask the sender for blocks." : ". Ask the sender for a snapshot."
        XCTAssertTrue(err.message.hasSuffix(action), "\(name): \(err.message)")
        if expectedError == "gap",
          let first = rawChanges.first as? [String: Any],
          let from = first["from"] as? Int
        {
          XCTAssertTrue(
            err.message.contains("\(snapshot.revision)") && err.message.contains("\(from)"),
            "Gap message must include both revisions for \(name): \(err.message)")
        }
        XCTAssertEqual(snapshot, expectedAfter, "Atomicity failed for case \(name)")
      } else {
        let resultData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(row["result"]))
        let expected = try AnswerSnapshot(json: resultData)
        for rawChange in rawChanges {
          let changeData = try JSONSerialization.data(withJSONObject: rawChange)
          let change = try AnswerChange(json: changeData)
          try snapshot.apply(change)
        }
        XCTAssertEqual(snapshot, expected, "Mismatch for case \(name)")
        // Verify JSON encode + decode round-trip preserves exact UTF-16 contents.
        let roundTripped = try AnswerSnapshot(json: try snapshot.json())
        XCTAssertEqual(roundTripped, expected, "JSON round-trip mismatch for case \(name)")
        assertUTF16Equal(snapshot, expected, caseName: name)
      }
    }
  }

  private func assertUTF16Equal(
    _ lhs: AnswerSnapshot, _ rhs: AnswerSnapshot, caseName: String
  ) {
    XCTAssertEqual(lhs.nodes.count, rhs.nodes.count, caseName)
    for (a, b) in zip(lhs.nodes, rhs.nodes) {
      XCTAssertEqual(Array(a.key.utf16), Array(b.key.utf16), caseName)
      switch (a.block, b.block) {
      case (.code(let t1, _), .code(let t2, _)):
        XCTAssertEqual(Array(t1.utf16), Array(t2.utf16), caseName)
      case (.paragraph(let r1), .paragraph(let r2)),
        (.heading(_, let r1), .heading(_, let r2)),
        (.quote(let r1), .quote(let r2)):
        XCTAssertEqual(r1.map { Array($0.text.utf16) }, r2.map { Array($0.text.utf16) }, caseName)
      default:
        break
      }
    }
  }

  func testAllTwelveBlockTypesJSONRoundTrip() throws {
    let nestedChart = AnswerChart(
      title: "Metrics",
      kind: "bar",
      labels: ["Q1", "Q2"],
      series: [AnswerChartSeries(label: "Latency", values: [1.5, 2.25])],
      encodedKind: .array([.array([.string("bar")])])
    )
    let snapshot = AnswerSnapshot(
      revision: 7,
      finished: true,
      withheld: 2,
      nodes: [
        AnswerNode(
          key: "0", settled: true,
          block: .paragraph(runs: [
            AnswerRun(text: "Hello "),
            AnswerRun(
              text: "world", link: true, href: "https://example.com/a/b", bold: true, italic: true,
              code: true, ref: "doc-1"),
          ])),
        AnswerNode(
          key: "20", settled: true,
          block: .heading(level: 2, runs: [AnswerRun(text: "Overview")]),
          indent: 2),
        AnswerNode(
          key: "40", settled: true,
          block: .list(
            ordered: true,
            items: [[AnswerRun(text: "First")], [AnswerRun(text: "Second")]]),
          marks: [AnswerItemMark(indent: 0, number: 1), AnswerItemMark(indent: 2, number: 2)]),
        AnswerNode(
          key: "70", settled: true,
          block: .list(ordered: false, items: [[AnswerRun(text: "Bullet")]]),
          marks: [AnswerItemMark(indent: 0)]),
        AnswerNode(
          key: "90", settled: true,
          block: .quote(runs: [AnswerRun(text: "Quoted")])),
        AnswerNode(
          key: "110", settled: true,
          block: .code(text: "let x = 1\n", lang: "swift"),
          indent: 4, info: "swift title=main.swift"),
        AnswerNode(
          key: "140", settled: true,
          block: .code(text: "plain", lang: nil)),
        AnswerNode(
          key: "160", settled: true,
          block: .table(
            header: [[AnswerRun(text: "K")], [AnswerRun(text: "V")]],
            rows: [[[AnswerRun(text: "a")], [AnswerRun(text: "1")]]])),
        AnswerNode(key: "200", settled: true, block: .divider),
        AnswerNode(
          key: "210", settled: true,
          block: .options([
            AnswerOption(
              label: "Deploy", prompt: "Deploy now", recommended: true, rationale: "Tests pass"),
            AnswerOption(label: "Hold", prompt: "Wait"),
          ])),
        AnswerNode(
          key: "260", settled: true,
          block: .insights([
            AnswerInsight(
              label: "P95", value: "0.04 ms", description: "Steady",
              action: AnswerInsight.Action(label: "Inspect", href: "https://example.com/p95")),
            AnswerInsight(label: "Errors", value: "0"),
          ])),
        AnswerNode(key: "320", settled: true, block: .chart(nestedChart)),
        AnswerNode(
          key: "380", settled: true,
          block: .tools([
            AnswerToolRun(tool: "search", target: "docs"),
            AnswerToolRun(tool: "build"),
          ]),
          dropped: 1),
        AnswerNode(key: "420", settled: true, block: .context(refs: ["doc-1", "person-2"])),
      ]
    )

    let encoded = try snapshot.json()
    let jsonText = try XCTUnwrap(String(data: encoded, encoding: .utf8))
    // Verify omission rules match the TypeScript contract.
    XCTAssertTrue(jsonText.contains(#""v":1"#))
    XCTAssertFalse(jsonText.contains(#""ordered":false"#))
    XCTAssertFalse(jsonText.contains(#""dropped":0"#))
    XCTAssertTrue(jsonText.contains(#""kind":[["bar"]]"#))
    XCTAssertTrue(jsonText.contains(#"https://example.com/a/b"#))

    let decoded = try AnswerSnapshot(json: encoded)
    XCTAssertEqual(decoded, snapshot)
    XCTAssertEqual(decoded.blocks, snapshot.blocks)
    XCTAssertEqual(decoded.blocks.count, 14)
    if case .chart(let c) = decoded.nodes[11].block {
      XCTAssertEqual(c.kind, "bar")
      XCTAssertEqual(c.encodedKind, .array([.array([.string("bar")])]))
    } else {
      XCTFail("Expected chart block at index 11")
    }
  }

  func testChartSeventeenDigitPrecisionRoundTrip() throws {
    let raw = #"{"v":1,"revision":1,"finished":true,"withheld":0,"nodes":[{"key":"0","settled":true,"block":{"type":"chart","title":"Precision","kind":"line","labels":["A","B","C","D"],"series":[{"label":"Exact","values":[0.009363354416564107,1.2345678901234567,-9007199254740991,1e-12]}]}}]}"#
    let snapshot = try AnswerSnapshot(json: Data(raw.utf8))
    guard case .chart(let chart) = snapshot.nodes[0].block else {
      XCTFail("Expected chart block")
      return
    }
    XCTAssertEqual(chart.series[0].values[0], 0.009363354416564107)
    XCTAssertEqual(chart.series[0].values[1], 1.2345678901234567)
    XCTAssertEqual(chart.series[0].values[2], -9_007_199_254_740_991.0)
    XCTAssertEqual(chart.series[0].values[3], 1e-12)

    let reencoded = try snapshot.json()
    let reparsed = try AnswerSnapshot(json: reencoded)
    XCTAssertEqual(reparsed, snapshot)
    if case .chart(let c2) = reparsed.nodes[0].block {
      XCTAssertEqual(c2.series[0].values[0].bitPattern, (0.009363354416564107 as Double).bitPattern)
    }
  }

  func testOptionsDropsTypeScriptOnlyFieldsAndValidatesTypes() throws {
    let raw = #"{"v":1,"revision":1,"finished":true,"withheld":0,"nodes":[{"key":"0","settled":true,"block":{"type":"options","prompt":"Choose one","options":[{"label":"A","prompt":"Do A","description":"Extra","icon":"star","accent":"blue","recommended":true,"rationale":"Best"}]}}]}"#
    let snapshot = try AnswerSnapshot(json: Data(raw.utf8))
    XCTAssertEqual(
      snapshot.nodes[0].block,
      .options([AnswerOption(label: "A", prompt: "Do A", recommended: true, rationale: "Best")]))

    let badType = #"{"v":1,"revision":1,"finished":true,"withheld":0,"nodes":[{"key":"0","settled":true,"block":{"type":"options","prompt":123,"options":[{"label":"A","prompt":"Do A"}]}}]}"#
    XCTAssertThrowsError(try AnswerSnapshot(json: Data(badType.utf8))) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
  }

  func testStrictJSONErrorsAndChartKindNestingLimit() throws {
    // Unknown field
    let extra = #"{"v":1,"revision":0,"finished":false,"withheld":0,"nodes":[],"extra":true}"#
    XCTAssertThrowsError(try AnswerSnapshot(json: Data(extra.utf8))) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }

    // Missing or wrong version
    let missingV = #"{"revision":0,"finished":false,"withheld":0,"nodes":[]}"#
    XCTAssertThrowsError(try AnswerSnapshot(json: Data(missingV.utf8))) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .version)
    }
    let badV = #"{"v":2,"from":0,"to":1,"ops":[]}"#
    XCTAssertThrowsError(try AnswerChange(json: Data(badV.utf8))) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .version)
    }

    // Truncated JSON
    XCTAssertThrowsError(try AnswerChange(json: Data(#"{"v":1,"from":0"#.utf8))) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }

    // The limit of arrays around a chart kind. Foundation reads at most 512 levels in one message.
    func chartKindJSON(depth: Int) -> Data {
      let kind = String(repeating: "[", count: depth) + #""bar""# + String(repeating: "]", count: depth)
      let s = #"{"v":1,"revision":1,"finished":true,"withheld":0,"nodes":[{"key":"0","settled":true,"block":{"type":"chart","title":"T","kind":\#(kind),"labels":["A"],"series":[{"label":"S","values":[1]}]}}]}"#
      return Data(s.utf8)
    }
    XCTAssertNoThrow(try AnswerSnapshot(json: chartKindJSON(depth: 500)))
    for depth in [501, 513] {
      XCTAssertThrowsError(try AnswerSnapshot(json: chartKindJSON(depth: depth))) { err in
        XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
      }
    }
  }

  /// The deepest kind must fit on the stack of a background thread, also in a debug build.
  func testDeepChartKindOnASmallStack() throws {
    final class Result: @unchecked Sendable { var message = "not finished" }
    let result = Result()
    let done = DispatchSemaphore(value: 0)
    let thread = Thread {
      defer { done.signal() }
      do {
        let kind = String(repeating: "[", count: 500) + "\"bar\"" + String(repeating: "]", count: 500)
        let body = "{\"title\":\"T\",\"kind\":\(kind),\"labels\":[\"A\"],\"series\":[{\"label\":\"S\",\"values\":[1]}]}"
        var document = AnswerDocument()
        var copy = AnswerSnapshot()
        try copy.apply(AnswerChange(json: document.append("```chart\n\(body)\n```\n").json()))
        let read = try AnswerSnapshot(json: copy.json())
        result.message = read == document.snapshot && answerBlocksJSON(read.blocks).count == 1 ? "same" : "different"
      } catch { result.message = "\(error)" }
    }
    thread.stackSize = 512 * 1024
    thread.start()
    done.wait()
    XCTAssertEqual(result.message, "same")
  }

  func testAtomicityAfterBadLastOp() throws {
    let initial = AnswerSnapshot(
      revision: 3,
      finished: false,
      withheld: 1,
      nodes: [
        AnswerNode(key: "0", settled: false, block: .paragraph(runs: [AnswerRun(text: "Alpha")])),
        AnswerNode(
          key: "10", settled: false,
          block: .list(ordered: false, items: [[AnswerRun(text: "One")], [AnswerRun(text: "Two")]]),
          marks: [AnswerItemMark(indent: 0), AnswerItemMark(indent: 2)]),
        AnswerNode(
          key: "30", settled: false,
          block: .table(
            header: [[AnswerRun(text: "H")]],
            rows: [[[AnswerRun(text: "r0")]], [[AnswerRun(text: "r1")]]])),
        AnswerNode(key: "60", settled: false, block: .code(text: "x🚀y", lang: "txt")),
      ])

    var snapshot = initial
    let failingChange = AnswerChange(
      from: 3,
      to: 4,
      ops: [
        .children(at: 0, keep: 1, add: .runs([AnswerRun(text: " Beta", bold: true)]), marks: []),
        .text(at: 0, run: 0, keep: 3, add: "pha!"),
        .children(
          at: 1, keep: 1, add: .items([[AnswerRun(text: "Two2")], [AnswerRun(text: "Three")]]),
          marks: [AnswerItemMark(indent: 2), AnswerItemMark(indent: 4)]),
        .children(at: 2, keep: 1, add: .rows([[[AnswerRun(text: "r9")]]]), marks: []),
        .text(at: 3, run: nil, keep: 3, add: "🎉"),
        .settle(at: 0, count: 2),
        .splice(
          at: 4, remove: 0,
          nodes: [AnswerNode(key: "99", settled: false, block: .divider)]),
        // Final op fails by splitting surrogate pair in code node (x + 🚀 high/low).
        .text(at: 3, run: nil, keep: 2, add: "bad"),
      ],
      finished: true,
      withheld: 8)

    XCTAssertThrowsError(try snapshot.apply(failingChange)) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    XCTAssertEqual(snapshot, initial)
  }

  func testTwoCopiesOfSnapshotDivergeIndependently() throws {
    let rows = (0..<5000).map { i in [[AnswerRun(text: "k\(i)")], [AnswerRun(text: "v\(i)")]] }
    let base = AnswerSnapshot(
      revision: 1,
      finished: false,
      withheld: 0,
      nodes: [
        AnswerNode(key: "0", settled: false, block: .paragraph(runs: [AnswerRun(text: "Base")])),
        AnswerNode(
          key: "10", settled: false,
          block: .table(header: [[AnswerRun(text: "K")], [AnswerRun(text: "V")]], rows: rows)),
        AnswerNode(key: "99", settled: false, block: .code(text: "let v = 0", lang: "swift")),
      ])

    var branchA = base
    var branchB = base

    try branchA.apply(
      AnswerChange(
        from: 1, to: 2,
        ops: [
          .text(at: 0, run: 0, keep: 4, add: " A"),
          .children(
            at: 1, keep: 5000,
            add: .rows([[[AnswerRun(text: "kA")], [AnswerRun(text: "vA")]]]), marks: []),
          .text(at: 2, run: nil, keep: 9, add: " // A"),
        ],
        finished: true))

    try branchB.apply(
      AnswerChange(
        from: 1, to: 2,
        ops: [
          .text(at: 0, run: 0, keep: 4, add: " B"),
          .children(at: 1, keep: 10, add: .rows([]), marks: []),
          .text(at: 2, run: nil, keep: 0, add: "B"),
          .settle(at: 0, count: 3),
        ],
        withheld: 4))

    // Base must be completely untouched.
    XCTAssertEqual(base.revision, 1)
    XCTAssertFalse(base.finished)
    XCTAssertEqual(base.withheld, 0)
    if case .table(_, let baseRows) = base.nodes[1].block {
      XCTAssertEqual(baseRows.count, 5000)
    } else {
      XCTFail("Expected table in base")
    }
    XCTAssertEqual(base.nodes[0].block, .paragraph(runs: [AnswerRun(text: "Base")]))
    XCTAssertEqual(base.nodes[2].block, .code(text: "let v = 0", lang: "swift"))

    // Branch A has its own state.
    XCTAssertEqual(branchA.revision, 2)
    XCTAssertTrue(branchA.finished)
    XCTAssertEqual(branchA.nodes[0].block, .paragraph(runs: [AnswerRun(text: "Base A")]))
    if case .table(_, let aRows) = branchA.nodes[1].block {
      XCTAssertEqual(aRows.count, 5001)
      XCTAssertEqual(aRows[5000], [[AnswerRun(text: "kA")], [AnswerRun(text: "vA")]])
    } else {
      XCTFail("Expected table in branchA")
    }
    XCTAssertEqual(branchA.nodes[2].block, .code(text: "let v = 0 // A", lang: "swift"))

    // Branch B has its own state.
    XCTAssertEqual(branchB.revision, 2)
    XCTAssertFalse(branchB.finished)
    XCTAssertEqual(branchB.withheld, 4)
    XCTAssertTrue(branchB.nodes.allSatisfy(\.settled))
    XCTAssertEqual(branchB.nodes[0].block, .paragraph(runs: [AnswerRun(text: "Base B")]))
    if case .table(_, let bRows) = branchB.nodes[1].block {
      XCTAssertEqual(bRows.count, 10)
    } else {
      XCTFail("Expected table in branchB")
    }
    XCTAssertEqual(branchB.nodes[2].block, .code(text: "B", lang: "swift"))
  }

  func testChangeJSONRoundTripAllOps() throws {
    let change = AnswerChange(
      from: 4,
      to: 5,
      ops: [
        .splice(
          at: 0, remove: 1,
          nodes: [
            AnswerNode(
              key: "0.1", settled: false,
              block: .list(ordered: false, items: [[AnswerRun(text: "x")]]),
              marks: [AnswerItemMark(indent: 0)])
          ]),
        .children(
          at: 0, keep: 1, add: .items([[AnswerRun(text: "y")]]),
          marks: [AnswerItemMark(indent: 2)]),
        .children(at: 1, keep: 0, add: .runs([AnswerRun(text: "hi", bold: true)]), marks: []),
        .children(
          at: 2, keep: 1, add: .rows([[[AnswerRun(text: "c1")], [AnswerRun(text: "c2")]]]),
          marks: []),
        .text(at: 1, run: 0, keep: 2, add: "!"),
        .text(at: 3, run: nil, keep: 0, add: "code"),
        .settle(at: 0, count: 2),
      ],
      finished: true,
      withheld: 1)

    let data = try change.json()
    let decoded = try AnswerChange(json: data)
    XCTAssertEqual(decoded, change)
  }

  func testRejectsNullOptionalFieldsAndUnsafeIntegers() throws {
    let baseSnap = #"{"v":1,"revision":1,"finished":false,"withheld":0,"nodes":[{"key":"0","settled":false,"block":{"type":"code","text":"ab"}}]}"#
    let pSnap = #"{"v":1,"revision":1,"finished":false,"withheld":0,"nodes":[{"key":"0","settled":false,"block":{"type":"p","runs":[{"text":"ab"}]}}]}"#
    let badPayloads: [(String, String)] = [
      (baseSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"text","at":0,"run":null,"keep":2,"add":"X"}]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[],"finished":null}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[],"withheld":null}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"children","at":0,"keep":0,"add":[{"text":"a","bold":null}]}]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"children","at":0,"keep":0,"add":[{"text":"a","href":null}]}]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"splice","at":0,"remove":0,"nodes":[{"key":"1","settled":false,"block":{"type":"list","items":[[{"text":"a"}]]},"marks":[{"indent":0,"number":null}]}]}]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"splice","at":0,"remove":0,"nodes":[{"key":"1","settled":false,"block":{"type":"code","text":"a","lang":null}}]}]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"splice","at":0,"remove":0,"nodes":[{"key":"1","settled":false,"block":{"type":"list","ordered":null,"items":[[{"text":"a"}]]},"marks":[{"indent":0}]}]}]}"#),
      (pSnap, #"{"v":1,"from":9007199254740991,"to":9007199254740992,"ops":[]}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[],"withheld":9007199254740993}"#),
      (pSnap, #"{"v":1,"from":1,"to":2,"ops":[{"op":"splice","at":0,"remove":0,"nodes":[{"key":"1","settled":false,"block":{"type":"list","items":[[{"text":"a"}]]},"marks":[{"indent":9007199254740993}]}]}]}"#),
    ]
    for (snapRaw, changeRaw) in badPayloads {
      var snap = try AnswerSnapshot(json: Data(snapRaw.utf8))
      XCTAssertThrowsError(try {
        let change = try AnswerChange(json: Data(changeRaw.utf8))
        try snap.apply(change)
      }()) { err in
        XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid, "Payload should be invalid: \(changeRaw)")
      }
    }

    // Direct Swift apply checks for unsafe integers and empty table cell.
    var unsafeSnap = AnswerSnapshot(revision: 9_007_199_254_740_991)
    XCTAssertThrowsError(
      try unsafeSnap.apply(AnswerChange(from: 9_007_199_254_740_991, to: 9_007_199_254_740_992, ops: []))
    ) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }

    var tableSnap = AnswerSnapshot(
      revision: 0,
      nodes: [
        AnswerNode(
          key: "0", settled: false,
          block: .table(header: [[AnswerRun(text: "H")]], rows: []))
      ])
    XCTAssertThrowsError(
      try tableSnap.apply(
        AnswerChange(
          from: 0, to: 1,
          ops: [.children(at: 0, keep: 0, add: .rows([[[]]]), marks: [])]))
    ) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
  }

  func testRunTextUndoTailRollbackAndRemoveSpliceAtomicity() throws {
    let initial = AnswerSnapshot(
      revision: 1,
      nodes: [
        AnswerNode(
          key: "0", settled: false,
          block: .paragraph(runs: [AnswerRun(text: "Prefix🚀Suffix")])),
        AnswerNode(key: "10", settled: true, block: .divider),
        AnswerNode(key: "20", settled: false, block: .heading(level: 4, runs: [AnswerRun(text: "Custom")])),
      ])

    var rolled = initial
    XCTAssertThrowsError(
      try rolled.apply(
        AnswerChange(
          from: 1, to: 2,
          ops: [
            .text(at: 0, run: 0, keep: 6, add: "123"),
            .text(at: 0, run: 0, keep: 9, add: "456"),
            .splice(
              at: 1, remove: 1,
              nodes: [AnswerNode(key: "10.1", settled: false, block: .code(text: "tmp", lang: nil))]),
            .text(at: 0, run: 0, keep: 999, add: "boom"),
          ]))
    ) { err in
      XCTAssertEqual((err as? AnswerDocumentError)?.code, .invalid)
    }
    XCTAssertEqual(rolled, initial)

    // Hand-built heading with level outside 1...3 must keep its .heading case after a text op.
    var preserved = initial
    try preserved.apply(
      AnswerChange(from: 1, to: 2, ops: [.text(at: 2, run: 0, keep: 6, add: "!")]))
    XCTAssertEqual(
      preserved.nodes[2].block,
      .heading(level: 4, runs: [AnswerRun(text: "Custom!")]))
  }
}
