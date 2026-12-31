import Foundation
import XCTest

@testable import AnswerMarkdown

/// The nodes as the JSON of the document corpus.
private func nodesJSON(_ nodes: [AnswerNode]) -> JSONTree {
  .array(
    nodes.map { node in
      var object: [String: JSONTree] = ["key": .string(node.key), "settled": .bool(node.settled)]
      object["block"] = jsonTree(answerBlocksJSON([node.block])[0])
      if node.indent != 0 { object["indent"] = .number(Double(node.indent)) }
      if !node.marks.isEmpty {
        object["marks"] = .array(
          node.marks.map { mark in
            var item: [String: JSONTree] = ["indent": .number(Double(mark.indent))]
            if let number = mark.number { item["number"] = .number(Double(number)) }
            return .object(item)
          })
      }
      if let info = node.info { object["info"] = .string(info) }
      if node.dropped != 0 { object["dropped"] = .number(Double(node.dropped)) }
      return .object(object)
    })
}

private func tree(_ snapshot: AnswerSnapshot) -> JSONTree {
  .object(["withheld": .number(Double(snapshot.withheld)), "nodes": nodesJSON(snapshot.nodes)])
}

private func exact(_ snapshot: AnswerSnapshot) -> String { tree(snapshot).exact }

/// A second implementation of the change contract. It checks each rule and works on code units.
private func apply(_ change: AnswerChange, to snapshot: inout AnswerSnapshot) throws {
  struct Broken: Error { var why: String }
  func check(_ condition: Bool, _ why: String) throws { if !condition { throw Broken(why: why) } }
  try check(change.from == snapshot.revision, "from")
  try check(change.to == change.from || change.to == change.from + 1, "to")
  try check(change.to > change.from || (change.ops.isEmpty && change.finished == nil && change.withheld == nil), "empty")
  func extended(_ text: String, _ keep: Int, _ add: String) throws -> String {
    let units = Array(text.utf16)
    try check(keep <= units.count, "text keep")
    try check(keep == 0 || keep == units.count || !isLowSurrogate(units[keep]), "surrogate pair")
    return String(decoding: units[..<keep] + Array(add.utf16), as: UTF16.self)
  }
  for op in change.ops {
    switch op {
    case .splice(let at, let remove, let nodes):
      try check(at >= 0 && remove >= 0 && at + remove <= snapshot.nodes.count && remove + nodes.count > 0, "splice")
      snapshot.nodes.replaceSubrange(at..<at + remove, with: nodes)
    case .children(let at, let keep, let add, let marks):
      try check(at < snapshot.nodes.count && !snapshot.nodes[at].settled, "children")
      var node = snapshot.nodes[at]
      switch (node.block, add) {
      case (.paragraph(let runs), .runs(let new)): node.block = .paragraph(runs: runs[..<keep] + new)
      case (.quote(let runs), .runs(let new)): node.block = .quote(runs: runs[..<keep] + new)
      case (.heading(let level, let runs), .runs(let new)): node.block = .heading(level: level, runs: runs[..<keep] + new)
      case (.table(let header, let rows), .rows(let new)): node.block = .table(header: header, rows: rows[..<keep] + new)
      case (.list(let ordered, let items), .items(let new)):
        try check(new.count == marks.count, "marks")
        node.block = .list(ordered: ordered, items: items[..<keep] + new)
        node.marks = node.marks[..<keep] + marks
      default: throw Broken(why: "children of another type")
      }
      if case .items = add {} else { try check(marks.isEmpty, "marks without a list") }
      snapshot.nodes[at] = node
    case .text(let at, let run, let keep, let add):
      try check(at < snapshot.nodes.count && !snapshot.nodes[at].settled, "text")
      switch (snapshot.nodes[at].block, run) {
      case (.code(let text, let lang), nil): snapshot.nodes[at].block = .code(text: try extended(text, keep, add), lang: lang)
      case (.paragraph(var runs), let run?):
        runs[run].text = try extended(runs[run].text, keep, add)
        snapshot.nodes[at].block = .paragraph(runs: runs)
      case (.quote(var runs), let run?):
        runs[run].text = try extended(runs[run].text, keep, add)
        snapshot.nodes[at].block = .quote(runs: runs)
      case (.heading(let level, var runs), let run?):
        runs[run].text = try extended(runs[run].text, keep, add)
        snapshot.nodes[at].block = .heading(level: level, runs: runs)
      default: throw Broken(why: "text of another type")
      }
    case .settle(let at, let count):
      try check(count > 0 && at + count <= snapshot.nodes.count, "settle")
      for index in at..<at + count { snapshot.nodes[index].settled = true }
    }
  }
  if let finished = change.finished {
    try check(finished != snapshot.finished, "finished")
    snapshot.finished = finished
  }
  if let withheld = change.withheld {
    try check(withheld != snapshot.withheld, "withheld")
    snapshot.withheld = withheld
  }
  snapshot.revision = change.to
}

/// A document, a receiver that sees only its changes, and the checks after each call.
private struct Live {
  var document: AnswerDocument
  var copy = AnswerSnapshot()

  init(options: AnswerDocumentOptions = .init()) { document = AnswerDocument(options: options) }

  mutating func append(_ delta: String) throws { try receive(document.append(delta)) }
  mutating func sync(_ text: String) throws { try receive(document.sync(text)) }
  mutating func finish() throws { try receive(document.finish()) }

  private mutating func receive(_ change: AnswerChange) throws {
    try apply(change, to: &copy)
    let next = document.snapshot
    XCTAssertEqual(copy.revision, next.revision)
    XCTAssertEqual(copy.finished, next.finished)
    assertSame(tree(copy), tree(next))
    XCTAssertEqual(Set(next.nodes.map(\.key)).count, next.nodes.count, "keys are not unique")
  }
}

/// Mulberry32, as in the corpus generators.
private struct Random {
  var state: UInt32
  mutating func next(_ limit: Int) -> Int {
    state &+= 0x6D2B_79F5
    var t = (state ^ (state >> 15)) &* (1 | state)
    t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
    return Int(t ^ (t >> 14)) % limit
  }
  mutating func pick<T>(_ list: [T]) -> T { list[next(list.count)] }
}

private let atoms = [
  "a", "b c", "word", "é", "e\u{301}", "🚀", "👩‍💻", "\u{301}", "\u{200D}", "\u{FEFF}", "\u{85}", "\u{2028}", "\u{0B}", " ", " ", "\t", "\r",
  "\n", "\n", "\n", "\n\n", "\n\n", "\r\n", "- ", "* ", "• ", "1. ", "12) ", "-\n", "1.\n", "42.\n", "-", "*", "**", "***", "***t***", "**t**", "**t:**\n", "_ _ _", "---\n", "# ", "### h\n",
  "> ", ">", "> [!NOTE]\n", "|", "| a | b |\n", "--|--", "|--|--|\n", "| 1 | *2* |\n", "`", "``", "```", "````", "```js\n", "```js x=1\n", "\n```\n", "\n````\n", "~", "~~~", "~~~js\n", "\n~~~\n",
  "```tools\n", "```context\n", "doc-1\n", "other\n", "```options\n", "x :: y\n", ":: z\n", "a :: b :: c\n", "```insights\n", "```chart\n",
  "{\"title\":\"T\",\"kind\":\"bar\",\"labels\":[\"a\"],\"series\":[{\"label\":\"s\",\"values\":[1]}]}\n", "[{\"label\":\"A\",\"value\":\"1\"},{}]", "{",
  "$", "$$", "$$\n", "$$x*y$$", "\n$$x$$\n", "\\", "\\(", "\\)", "\\[", "\\]", "\\[\n", "\\]\n", "[", "]", "](", ")", "[a](b)", "[a](ref:c)", "[ ] ", "[x", "h", "https://", "https://a.b", "HTTP://a.b/(c).", "[https://a.b](https://a.b)", "[1]", "::", ":",
]

private func randomText(_ random: inout Random, _ count: Int) -> String {
  (0..<count).map { _ in random.pick(atoms) }.joined()
}

/// Generated documents for each property. Set ANSWER_DOCUMENT_ROUNDS for a longer run.
private let rounds: Int = ProcessInfo.processInfo.environment["ANSWER_DOCUMENT_ROUNDS"].flatMap({ Int($0) }) ?? 150

final class DocumentTests: XCTestCase {
  func testExtendedMarkdown() throws {
    var code = Live()
    let pad = String(repeating: "a", count: 520) + " "
    for chunk in [pad, "`[x](u) [a](", "` and more"] { try code.append(chunk) }
    assertBlocks(code.document.snapshot.nodes.map(\.block), [
      .paragraph(runs: [AnswerRun(text: pad), AnswerRun(text: "[x](u) [a](", code: true), AnswerRun(text: " and more")])
    ])
    for (head, tail) in [
      ("[`]`", "]("), ("[$$]$$", "]("), ("*[[](*", ")"), ("*[*](r)*", "$$ $$*$$[x](h)*"),
      ("***" + pad + "\\[[a]((*\\[)", ")")
    ] {
      var live = Live()
      let start = pad + head
      try live.append(start)
      try live.append(tail)
      assertSame(tree(live.document.snapshot), tree(try document(start + tail).snapshot), start)
    }
    var random = Random(state: 20261225)
    for row in try Fixture.bundled("markdown-cases") {
      let text = try XCTUnwrap(row["markdown"]?.text)
      let expected = try XCTUnwrap(row["blocks"])
      let streaming = row["streaming"]?.flag ?? false
      if row["documentOnly"]?.flag != true {
        let blocks = parseAnswerMarkdown(text, options: .init(streaming: streaming, extendedMarkdown: true))
        assertSame(jsonTree(answerBlocksJSON(blocks)), expected, text)
      }
      var live = Live()
      var prefix = ""
      var visible: [String] = []
      for scalar in text.unicodeScalars {
        prefix.unicodeScalars.append(scalar)
        try live.append(String(scalar))
        assertSame(tree(live.document.snapshot), tree(try document(prefix).snapshot), prefix.debugDescription)
        if case .paragraph(let runs) = live.document.snapshot.nodes.first?.block {
          visible.append(runs.map(\.text).joined())
        } else { visible.append("") }
      }
      if let expected = row["visible"]?.array { XCTAssertEqual(visible, expected.compactMap(\.text), text) }
      if let before = row["beforeFinish"] {
        assertSame(jsonTree(answerBlocksJSON(live.document.snapshot.nodes.map(\.block))), before, text)
      }
      if !streaming { try live.finish() }
      assertSame(jsonTree(answerBlocksJSON(live.document.snapshot.nodes.map(\.block))), expected, text)
      var split = Live()
      var rest = Array(text.unicodeScalars)[...]
      prefix = ""
      while !rest.isEmpty {
        let piece = rest.prefix(1 + random.next(9))
        rest = rest.dropFirst(piece.count)
        prefix.unicodeScalars.append(contentsOf: piece)
        try split.append(String(String.UnicodeScalarView(piece)))
        assertSame(tree(split.document.snapshot), tree(try document(prefix).snapshot), prefix.debugDescription)
      }
    }
    var link = Live()
    try link.append("[guide]")
    for scalar in "(https://example.com/docs_(v2)/intro".unicodeScalars {
      try link.append(String(scalar))
      assertBlocks(link.document.snapshot.nodes.map(\.block), [.paragraph(runs: [AnswerRun(text: "guide")])])
    }
  }

  func testDocumentFixtures() throws {
    let cases = try Fixture.bundled("document-cases")
    XCTAssertEqual(cases.count, 27)
    for row in cases {
      let name = try XCTUnwrap(row["name"]?.text)
      let markdown = try XCTUnwrap(row["markdown"]?.text)
      let final = try XCTUnwrap(row["final"]?.flag)
      let expected = JSONTree.object(["withheld": try XCTUnwrap(row["withheld"]), "nodes": try XCTUnwrap(row["nodes"])]).exact
      var whole = Live()
      try whole.append(markdown)
      if final { try whole.finish() }
      XCTAssertEqual(exact(whole.document.snapshot), expected, name)
      var units = Live()
      for scalar in markdown.unicodeScalars { try units.append(String(scalar)) }
      if final { try units.finish() }
      XCTAssertEqual(exact(units.document.snapshot), expected, "\(name), one scalar at a time")
      if final { XCTAssertEqual(exact(try parseAnswerDocument(markdown)), expected, "\(name), stored") }
    }
  }

  /// Text without a document-only rule gives the blocks of the block parser.
  func testBlockFixturesHaveTheSameBlocks() throws {
    for row in try Fixture.bundled("cases") {
      let markdown = try XCTUnwrap(row["markdown"]?.text)
      let onlyInDocuments: [String] = ["$", "\\(", "\\[", "```options", "```insights", "```tools"]
      if onlyInDocuments.contains(where: { markdown.contains($0) }) { continue }
      let nodes = try parseAnswerDocument(markdown).nodes
      XCTAssertEqual(exact(nodes.map(\.block)), exact(parseAnswerMarkdown(markdown, options: .init(extendedMarkdown: true))), row["name"]?.text ?? markdown)
    }
  }

  func testAnySplitGivesTheSameNodes() throws {
    var random = Random(state: 7)
    for round in 0..<rounds {
      let scalars = Array(randomText(&random, 4 + random.next(28)).unicodeScalars)
      let most = random.pick([1, 3, 8, 64])
      var live = Live()
      var text = String.UnicodeScalarView()
      var at = 0
      var settled = 0
      while at < scalars.count {
        let next = min(scalars.count, at + 1 + random.next(most))
        let delta = String(String.UnicodeScalarView(scalars[at..<next]))
        text.append(contentsOf: scalars[at..<next])
        at = next
        let before = live.document.snapshot.nodes
        try live.append(delta)
        var whole = AnswerDocument()
        _ = try whole.append(String(text))
        assertSame(tree(live.document.snapshot), tree(whole.snapshot), "round \(round): \(String(text).debugDescription)")
        // A settled node does not change while the text grows.
        let now = live.document.snapshot.nodes
        assertSame(nodesJSON(Array(now.prefix(settled))), nodesJSON(Array(before.prefix(settled))), "round \(round)")
        settled = now.prefix(while: \.settled).count
        XCTAssertEqual(now.filter(\.settled).count, settled)
      }
      try live.finish()
      XCTAssertEqual(exact(live.document.snapshot), exact(try parseAnswerDocument(String(text))), "round \(round): \(String(text).debugDescription)")
      let revision = live.document.snapshot.revision
      try live.finish()
      XCTAssertEqual(live.document.snapshot.revision, revision)
    }
  }

  func testSyncGivesTheNodesOfTheNewText() throws {
    var random = Random(state: 11)
    for round in 0..<rounds {
      var scalars = Array(randomText(&random, 6 + random.next(24)).unicodeScalars)
      var live = Live()
      try live.append(String(String.UnicodeScalarView(scalars)))
      for _ in 0..<4 {
        if random.next(4) == 0 { try live.finish() }
        let at = random.next(scalars.count + 1)
        let end = min(scalars.count, at + random.pick([0, 0, 1, 5, 1000]))
        scalars.replaceSubrange(at..<end, with: Array(randomText(&random, random.next(4)).unicodeScalars))
        let text = String(String.UnicodeScalarView(scalars))
        try live.sync(text)
        var whole = AnswerDocument()
        _ = try whole.append(text)
        assertSame(withoutKeys(live.document.snapshot), withoutKeys(whole.snapshot), "round \(round): \(text.debugDescription)")
        let delta = randomText(&random, 2)
        scalars += Array(delta.unicodeScalars)
        try live.append(delta)
        _ = try whole.append(delta)
        assertSame(withoutKeys(live.document.snapshot), withoutKeys(whole.snapshot), "round \(round): \(text.debugDescription) + \(delta.debugDescription)")
      }
      try live.finish()
      assertSame(withoutKeys(live.document.snapshot), withoutKeys(try parseAnswerDocument(String(String.UnicodeScalarView(scalars)))))
    }
  }

  private func withoutKeys(_ snapshot: AnswerSnapshot) -> JSONTree {
    var copy = snapshot
    for index in copy.nodes.indices { copy.nodes[index].key = "" }
    return tree(copy)
  }

  private func document(_ text: String, options: AnswerDocumentOptions = .init()) throws -> AnswerDocument {
    var document = AnswerDocument(options: options)
    _ = try document.append(text)
    return document
  }

  private func keys(_ document: AnswerDocument) -> [String] { document.snapshot.nodes.map(\.key) }

  func testRewriteKeepsTheKeysOutsideTheEdit() throws {
    let text = "One\n\nTwo\n\nThree\n\nFour"
    let before = ["0", "5", "10", "17"]
    func rewritten(_ next: String) throws -> (keys: [String], ops: [AnswerChangeOp]) {
      var document = try document(text)
      XCTAssertEqual(keys(document), before)
      let change = try document.sync(next)
      return (keys(document), change.ops)
    }
    let replaced = try rewritten("One\n\n2\n\nThree\n\nFour")
    XCTAssertEqual(replaced.keys, before)
    XCTAssertEqual(replaced.ops, [.splice(at: 1, remove: 1, nodes: [AnswerNode(key: "5", settled: true, block: .paragraph(runs: [AnswerRun(text: "2")]))])])
    XCTAssertEqual(try rewritten("One\n\nTwo\n\nNew\n\nThree\n\nFour").keys, ["0", "5", "10.1", "10", "17"])
    XCTAssertEqual(try rewritten("One\n\nTwo\n\nFour").keys, ["0", "5", "17"])
    XCTAssertEqual(try rewritten("One\n\n# Two\n\nThree\n\nFour").keys, ["0", "5.1", "10", "17"])
    let prepended = try rewritten("New\n\n" + text)
    XCTAssertEqual(prepended.keys, ["0.1"] + before)
    XCTAssertEqual(prepended.ops.count, 1)
    XCTAssertEqual(try rewritten("One\n\nTw").keys, ["0", "5"])
    XCTAssertEqual(try rewritten("").keys, [])
  }

  func testKeysAfterARewriteDoNotCollide() throws {
    var live = Live()
    try live.append("A\n\nB\n\nC\n\n")
    try live.sync("New\n\nA\n\nB\n\nC\n\n")
    try live.append("D\n\n")
    try live.sync("New\n\nA\n\nB\n\nX\n\nC\n\nD\n\n")
    try live.append("E")
    XCTAssertEqual(live.document.snapshot.nodes.map(\.key), ["0.1", "0", "3", "11.2", "6", "14.1", "20.2"])
  }

  func testUndoOfAnInsertGivesTheOldNodesBack() throws {
    let text = (0..<200).map { "Paragraph \($0)\n\n" }.joined()
    var live = Live()
    try live.append(text)
    let before = exact(live.document.snapshot)
    let middle = text.index(text.startIndex, offsetBy: text.count / 2)
    let start = text[..<middle].range(of: "\n\n", options: .backwards)!.upperBound
    try live.sync(text[..<start] + "Inserted\n\n" + text[start...])
    XCTAssertEqual(live.document.snapshot.nodes.count, 201)
    try live.sync(text)
    XCTAssertEqual(exact(live.document.snapshot), before)
  }

  func testSyncAfterFinishOpensTheDocumentAgain() throws {
    var live = Live()
    try live.append("1. One\n7")
    try live.finish()
    XCTAssertEqual(live.document.snapshot.nodes.map(\.key), ["0", "7"])
    try live.sync("1. One\n7. Two")
    XCTAssertFalse(live.document.snapshot.finished)
    XCTAssertEqual(live.document.snapshot.nodes.map(\.key), ["0"])
    XCTAssertFalse(live.document.snapshot.nodes[0].settled)
    try live.append("\n\nEnd")
    try live.finish()
    XCTAssertTrue(live.document.snapshot.nodes.allSatisfy(\.settled))
  }

  func testAppendAfterFinishThrowsAndChangesNothing() throws {
    var document = try document("A")
    _ = document.finish()
    let before = document.snapshot
    XCTAssertThrowsError(try document.append("B")) { XCTAssertEqual(($0 as? AnswerDocumentError)?.code, .finished) }
    XCTAssertEqual(document.snapshot, before)
  }

  func testLimitThrowsAndChangesNothing() throws {
    var document = try document("🚀🚀", options: .init(maxUnits: 6))
    let before = document.snapshot
    let calls: [() throws -> AnswerChange] = [{ try document.append("abc") }, { try document.sync("🚀🚀abc") }]
    for call in calls {
      XCTAssertThrowsError(try call()) { error in
        XCTAssertEqual((error as? AnswerDocumentError)?.code, .limit)
        XCTAssertFalse((error as? AnswerDocumentError)?.message.contains("🚀") ?? true)
      }
      XCTAssertEqual(document.snapshot, before)
    }
    XCTAssertEqual(try document.append("ab").ops, [.text(at: 0, run: 0, keep: 4, add: "ab")])
    XCTAssertThrowsError(try parseAnswerDocument("abcdefg", options: .init(maxUnits: 6)))
  }

  func testChangesAreAsSmallAsTheNewText() throws {
    var table = try document("| A | B |\n| -- | -- |\n" + String(repeating: "| 1 | 2 |\n", count: 1000))
    XCTAssertEqual(
      try table.append("| 3").ops,
      [.children(at: 0, keep: 1000, add: .rows([[[AnswerRun(text: "3")]]]), marks: [])])
    XCTAssertEqual(
      try table.append(" | 4 |").ops,
      [.children(at: 0, keep: 1000, add: .rows([[[AnswerRun(text: "3")], [AnswerRun(text: "4")]]]), marks: [])])
    var list = try document(String(repeating: "- a\n", count: 1000))
    XCTAssertEqual(
      try list.append("  - b").ops,
      [.children(at: 0, keep: 1000, add: .items([[AnswerRun(text: "b")]]), marks: [AnswerItemMark(indent: 2)])])
    var code = try document("```js\nlet a = 1\n")
    XCTAssertEqual(try code.append("let b = 2\n").ops, [.text(at: 0, run: nil, keep: 9, add: "\nlet b = 2")])
    XCTAssertEqual(try code.append("```\n").ops, [.settle(at: 0, count: 1)])
    var text = try document("Some **bold** words and ")
    XCTAssertEqual(try text.append("more").ops, [.text(at: 0, run: 2, keep: 10, add: " more")])
    let idle = try text.append("")
    XCTAssertEqual(idle, AnswerChange(from: 2, to: 2, ops: []))
  }

  /// The host never judges the same ID twice, and never half an ID.
  func testReferencePolicySeesEachCompleteLineOnce() throws {
    final class Log: @unchecked Sendable { var ids: [String] = [] }
    let log = Log()
    let ids = (0..<200).map { "report-\($0)" }
    let text = "Intro\n\n```context\n" + ids.joined(separator: "\n") + "\n```\nEnd"
    var live = Live(options: .init(acceptReference: { id in log.ids.append(id); return id.hasSuffix("7") }))
    for scalar in text.unicodeScalars { try live.append(String(scalar)) }
    try live.finish()
    XCTAssertEqual(log.ids, ids)
    XCTAssertEqual(live.document.snapshot.withheld, 180)
    XCTAssertFalse(exact(live.document.snapshot).contains("report-1\""))
  }

  /// `finish` and a longer text after it are not a rewrite, so the host does not judge an ID again.
  func testReopenedDocumentDoesNotJudgeAReferenceAgain() throws {
    final class Log: @unchecked Sendable { var ids: [String] = [] }
    let lines = "Intro\n\n```context\ndoc-1\nbad\n\ndoc-2\n```\n\n```context\ndoc-3\ndoc-4\n"
    let scalars = Array(lines.unicodeScalars)
    let accept: @Sendable (String) -> Bool = { $0 != "bad" }
    for cut in 0...scalars.count {
      let log = Log()
      var live = Live(options: .init(acceptReference: { id in log.ids.append(id); return accept(id) }))
      let start = String(String.UnicodeScalarView(scalars[..<cut]))
      try live.append(start)
      for _ in 0..<2 {
        try live.finish()
        try live.sync(start)
      }
      try live.finish()
      // An ID at the end of a finished text is judged as it is there, and again only when its line went on.
      let last: String = start.split(separator: "\n", omittingEmptySubsequences: false).last.map({ String($0) }) ?? ""
      let isCut = log.ids.last == last && !last.isEmpty && !["bad", "doc-1", "doc-2", "doc-3", "doc-4"].contains(last)
      try live.sync(lines)
      try live.append("doc-5")
      try live.finish()
      let judged = log.ids.filter { !isCut || $0 != last }
      XCTAssertEqual(judged, ["doc-1", "bad", "doc-2", "doc-3", "doc-4", "doc-5"], "cut \(cut)")
      XCTAssertEqual(exact(live.document.snapshot), exact(try parseAnswerDocument(lines + "doc-5", options: .init(acceptReference: accept))))
    }
  }

  /// The host reads a closed custom fence once until a rewrite, also when the text goes on after `finish`.
  func testReopenedDocumentDoesNotReadACustomFenceAgain() throws {
    final class Log: @unchecked Sendable { var bodies: [String] = [] }
    for accepts in [true, false] {
      let log = Log()
      var live = Live(options: .init(customFences: [
        "box": { body, _ in
          log.bodies.append(body)
          return accepts ? .paragraph(runs: [AnswerRun(text: body)]) : nil
        }
      ]))
      let text = "Intro\n\n```box\nhello\n```"
      try live.append(text)
      XCTAssertEqual(log.bodies, [])
      for _ in 0..<2 {
        try live.finish()
        try live.sync(text)
      }
      try live.sync(text + "\nmore")
      try live.finish()
      XCTAssertEqual(log.bodies, ["hello"], "accepts \(accepts)")
      // The line that closed the fence goes on, so the fence has another body now.
      try live.sync("Intro\n\n```box\nhello\n```")
      try live.finish()
      try live.sync("Intro\n\n```box\nhello\n```x\n```\n")
      XCTAssertEqual(log.bodies.last, "hello\n```x")
      let last = log.bodies.count
      try live.sync("Intro\n\n```box\nother\n```\n")
      XCTAssertEqual(Array(log.bodies[last...]), ["other"])
    }
  }

  /// An open document that was finished goes on with the nodes, keys and state that it had before.
  func testReopenedDocumentGoesOnAsIfItNeverFinished() throws {
    var random = Random(state: 31)
    for round in 0..<rounds {
      let scalars = Array(randomText(&random, 6 + random.next(28)).unicodeScalars)
      var live = Live()
      var other = AnswerDocument()
      var at = 0
      while at < scalars.count {
        let next = min(scalars.count, at + 1 + random.next(8))
        let text = String(String.UnicodeScalarView(scalars[..<next]))
        if random.next(2) == 0 { try live.finish() }
        try live.sync(text)
        _ = try other.append(String(String.UnicodeScalarView(scalars[at..<next])))
        at = next
        assertSame(tree(live.document.snapshot), tree(other.snapshot), "round \(round): \(text.debugDescription)")
      }
    }
  }

  /// A long run of backslashes becomes final in pairs. The end of a decided text never splits a pair.
  func testBackslashesAreDecidedInPairs() throws {
    for (before, count) in [("", 1000), ("", 1001), ("a", 1000), ("a", 1001), ("`x`", 1000), ("`x`", 1001)] {
      let units = Array((before + String(repeating: "\\", count: count)).utf16)
      let decided = units.withUnsafeBufferPointer { InlineReader(units: $0, math: true).decided(0, $0.count, afterText: false) }
      XCTAssertGreaterThanOrEqual(decided.end, units.count - 3, "\(before) \(count)")
      XCTAssertEqual((decided.end - before.utf16.count) % 2, 0, "\(before) \(count)")
    }
    var random = Random(state: 41)
    let parts = ["\\", "\\", "\\", "\\\\", "\\\\\\", "*", "**", "`", "(", ")", "[", "]", "](", "$$", "a", " ", "🚀", "\n", "\n> "]
    for round in 0..<rounds {
      var live = Live()
      var text = ""
      for _ in 0..<(6 + random.next(24)) {
        let piece = random.pick(parts)
        text += piece
        try live.append(piece)
        var whole = AnswerDocument()
        _ = try whole.append(text)
        assertSame(tree(live.document.snapshot), tree(whole.snapshot), "round \(round): \(text.debugDescription)")
      }
      try live.finish()
      XCTAssertEqual(exact(live.document.snapshot), exact(try parseAnswerDocument(text)), "round \(round): \(text.debugDescription)")
    }
  }

  /// Ordinary text after an open marker extends the last run without a scan, unless that run hides a destination.
  /// The shared cases put stars, labels, addresses and formulas behind long text. No cut can change a node.
  func testACutInLongInlineTextChangesNothing() throws {
    struct Case: Decodable { let name: String, text: String, types: [String] }
    let starts: [String] = ["", "\n", "**", "*", "[", "`", "**x** ", "\n**[", "\n**[x](", "**[a](b*c)**", "](", "\\("]
    let parts: [String] = [
      "a", "b ", " ", "\n", "*", "*", "**", "**", "***", "`", "`x`", "[", "[", "]", "(", ")", "](", "](", "[a](b)",
      "**[a](b)**", "**[a*b](c)**", "**[a](b*c)**", "*[a](b*c)*", "***[a](b*c)***", "*[a](b)*", "***b***",
      "**b** ", "\\", "$$", "$", "\\(x\\)", "\\(", "https://a.b ", "(https://a.b/c).", "é", "文", ":", "[1]", "[]",
      "[a](b(c)*d)",
    ]
    let url = try XCTUnwrap(Bundle.module.url(forResource: "cut-cases", withExtension: "json"))
    let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: url))
    let long = String(repeating: "word ", count: 120)
    func check(_ name: String, _ text: String, pieces size: Int, first: Int) throws -> [AnswerNode] {
      let units = Array(text.utf16)
      var live = Live()
      var at = 0
      var next = min(first, units.count)
      while at < units.count {
        try live.append(String(decoding: units[at..<next], as: UTF16.self))
        var whole = AnswerDocument()
        _ = try whole.append(String(decoding: units[..<next], as: UTF16.self))
        assertSame(tree(live.document.snapshot), tree(whole.snapshot), "\(name), pieces of \(size), at \(next)")
        at = next
        next = min(units.count, next + size)
      }
      try live.finish()
      XCTAssertEqual(exact(live.document.snapshot), exact(try parseAnswerDocument(text)), "\(name), pieces of \(size), finished")
      return live.document.snapshot.nodes
    }
    for entry in cases {
      for size in [1, 2, 3, 7, 16, 64] {
        let nodes = try check(entry.name, long + entry.text, pieces: size, first: long.utf16.count - 9)
        let types: [String] = nodes.map { node in
          if case .heading = node.block { return "heading" }
          return "p"
        }
        XCTAssertEqual(types, entry.types, entry.name)
        _ = try check("\(entry.name), in an item", "- " + long + entry.text, pieces: size, first: long.utf16.count)
      }
      _ = try check(entry.name, long + entry.text, pieces: 1, first: 1)
    }
    var random = Random(state: 47)
    for round in 0..<rounds {
      let start = random.pick(starts)
      var text = round % 3 == 0 ? start + long : long + start
      for _ in 0..<(2 + random.next(12)) { text += random.pick(parts) }
      _ = try check("round \(round): \(text.suffix(90).debugDescription)", text, pieces: 1 + random.next(5), first: long.utf16.count - 9)
    }
  }

  func testLongTextAfterAnOpenMarker() throws {
    let plain = String(repeating: "plain text ", count: 40)
    for opener in ["*", "**", "`", "[", "\\(", "$$", "[a](", "`[](]`[a](", "`[](]`*x [a](", "`[](]`**[a](", "[a] *", "\\\\*"] {
      for prefix in ["Words ", "> Words ", "- a\nWords "] {
        var live = Live()
        var text = ""
        for piece in [prefix + opener, plain, plain, "🚀 é", "", " ", "more\n", plain, "a ) b", plain, "] * ` $$ \\) ** end"] {
          text += piece
          try live.append(piece)
          var whole = AnswerDocument()
          _ = try whole.append(text)
          assertSame(tree(live.document.snapshot), tree(whole.snapshot), opener)
        }
      }
    }
  }

  /// Starts of a line or a text that can stay open for long, and what can end them or change what they mean.
  private static let openStarts = [
    "| a | b |\n|--|--|\n| ", "a | b\n--|--\nc | ", "Words\n| a | b |\n|--|--|\n| 1 | **", "- ", "12) ", "- a\n- ", "Words\n- ", "- a\n1. *",
    "a|b\n--|--\n1|2\n- ", "**", "**a\n", "> **", "Words\n**", "# ", "Words\n## ", "a|b\n--|--\n1|2\n# ", "#\n", "Words *", "Words **", "Words `",
    "Words [", "Words [label](", "- [label](", "| a | b |\n|--|--|\n| [label](", "Words \\(", "Words $$", "Words ` *b* ", "Words * `c` [a](b) ", "Words [ `c` ",
    "Words **[site](", "Words *[site](", "`[x](` [guide](",
  ]
  private static let openEnds = [
    "*b)** more", "*b)* more", "a(b)\\(c)",
    "**", "*", "\\*", "\\**x", "`", "``", ")", "](x)", "]", "\\) x", "$$ x", "|", " | x |", "\\| x", "` | `", " a *b* `c` [d](e) **f** g", ":", "**:\n",
    "\n", "\r\nx", "\rx", "\u{2028}x", "\n\nEnd", "\n- x", "\nx\n--|--\n", "|x\n--|--\n", "\n**", "\n**x**", "\nx ` y * z", "  \n x",
    "e\u{301}\u{301}*", "\u{301}*x*", "\u{200D}*x", "🚀**", "👩‍💻`", "\u{5E9}\u{5DC}*\u{5D5}*", "漢字**漢", "(((", "[[[", "[x][y] (z)", "\\\\\\", "$", "\\",
  ]

  /// A long open line is read from where the last update ended. After each scalar the nodes are those of one whole read.
  func testLongOpenLineAtEverySplit() throws {
    let fills = [String(repeating: "plain text ", count: 30), String(repeating: "é漢🚀 e\u{301} \u{5D0}", count: 30)]
    for start in Self.openStarts {
      for fill in fills {
        var open = Live()
        for piece in [start, fill, "x"] { try open.append(piece) }
        for end in Self.openEnds {
          var live = open
          var text = start + fill + "x"
          for scalar in (end + " y").unicodeScalars {
            text.unicodeScalars.append(scalar)
            try live.append(String(scalar))
            assertSame(tree(live.document.snapshot), tree(try document(text).snapshot), text.debugDescription)
          }
          try live.finish()
          assertSame(tree(live.document.snapshot), tree(try parseAnswerDocument(text)), text.debugDescription)
        }
      }
    }
  }

  /// The last stars make the whole paragraph a heading, also where an open destination or formula hides them.
  func testStarsAfterAHiddenDestinationMakeAHeading() throws {
    let long = String(repeating: "u", count: 300)
    for start in ["**[a](", "**b\n[a](", "**`c` [a](", "**b `c`\n`d` [a](", "**\\(", "**[", "**`c` \\("] {
      for end in ["**\n", "**:\n", "**\n\nEnd", "*x\n", "** x\n", "\\**\n", "\nx**\n", "*", "**"] {
        for before in ["", "Intro\n\n", "- a\n\n"] {
          var live = Live()
          var text = before + start + long
          for piece in [before + start, long] { try live.append(piece) }
          for scalar in end.unicodeScalars {
            text.unicodeScalars.append(scalar)
            try live.append(String(scalar))
            assertSame(tree(live.document.snapshot), tree(try document(text).snapshot), text.debugDescription)
          }
        }
      }
    }
    var heading = Live()
    for piece in ["**[a](", long, "**", "\n"] { try heading.append(piece) }
    assertBlocks(heading.document.snapshot.nodes.map(\.block), [.heading(level: 3, runs: [AnswerRun(text: "[a](\(long)", bold: true)])])
  }

  func testRandomTextInALongOpenLine() throws {
    var random = Random(state: 53)
    let fill = String(repeating: "plain text ", count: 26)
    let parts = [
      "*", "*", "**", "`", "`", "[", "]", "](", ")", "(", "$$", "$", "\\", "\\(", "\\)", "\\[", "\\]", "|", "a", "b ", " ", ":", "é", "e\u{301}", "🚀", "\u{5E9}",
      "*b* ", "`c` ", "[a](b)", "\n", "\n- ", "\n> ", "\r", "\u{2028}", "\n\n",
    ]
    for round in 0..<rounds {
      var text = random.pick(Self.openStarts) + fill
      var live = Live()
      try live.append(text)
      for _ in 0..<(8 + random.next(30)) {
        // Line ends are rare, or no line would stay open.
        let piece = parts[random.next(random.next(4) == 0 ? parts.count : 29)]
        text += piece
        try live.append(piece)
        assertSame(tree(live.document.snapshot), tree(try document(text).snapshot), "round \(round): \(text.debugDescription)")
      }
      try live.finish()
      assertSame(tree(live.document.snapshot), tree(try parseAnswerDocument(text)), "round \(round): \(text.debugDescription)")
    }
  }

  /// An edit, a copy and `finish` leave no state of the old line behind.
  func testEditsInALongOpenLine() throws {
    let fill = String(repeating: "plain text ", count: 30)
    for start in Self.openStarts {
      let text = start + fill + "*x"
      var live = Live()
      for piece in [start, fill, "*x"] { try live.append(piece) }
      let other = live
      try live.finish()
      try live.sync(text + "y")
      assertSame(tree(live.document.snapshot), tree(try document(text + "y").snapshot), start)
      for edited in ["New " + text, text + "* `z", String(text.dropLast(5)) + "|q", start + "`" + fill, String(start.dropLast())] {
        try live.sync(edited)
        assertSame(withoutKeys(live.document.snapshot), withoutKeys(try document(edited).snapshot), edited.debugDescription)
        try live.append(" more* ` | ")
        assertSame(withoutKeys(live.document.snapshot), withoutKeys(try document(edited + " more* ` | ").snapshot), edited.debugDescription)
      }
      var copy = other
      try copy.append("* z")
      assertSame(tree(copy.document.snapshot), tree(try document(text + "* z").snapshot), start)
      assertSame(tree(other.document.snapshot), tree(try document(text).snapshot), start)
    }
  }

  /// Escaped pipes in code stay in the same cell, even across updates.
  func testPipesInALongOpenRow() throws {
    let long = String(repeating: "x", count: 300)
    var live = Live()
    try live.append("| a | b |\n|--|--|\n")
    for scalar in "| \(long) `c \\| d` | *e".unicodeScalars { try live.append(String(scalar)) }
    guard case .table(_, let rows)? = live.document.snapshot.nodes.first?.block else { return XCTFail("no table") }
    let first = [AnswerRun(text: "\(long) "), AnswerRun(text: "c | d", code: true)]
    XCTAssertEqual(rows, [[first, [AnswerRun(text: "e", italic: true)]]])
    XCTAssertEqual(
      try live.document.append("f").ops, [.children(at: 0, keep: 0, add: .rows([[first, [AnswerRun(text: "ef", italic: true)]]]), marks: [])])
  }

  /// The host judges no ID for text that is read again.
  func testLongOpenLineBeforeAReferenceJudgesItOnce() throws {
    final class Log: @unchecked Sendable { var ids: [String] = [] }
    for start in Self.openStarts {
      let log = Log()
      var live = Live(options: .init(acceptReference: { id in log.ids.append(id); return true }))
      let text = start + String(repeating: "plain text ", count: 30) + "\n```context\ndoc-1\ndoc-2\n```\n"
      for scalar in text.unicodeScalars { try live.append(String(scalar)) }
      try live.finish()
      XCTAssertEqual(log.ids, ["doc-1", "doc-2"], start)
    }
  }

  /// What the next read starts from. This is the cost of an update, which no result shows.
  func testOpenTextIsNotReadAgain() {
    for piece in ["**[x](a*b)** ", "*[x](a*b)* ", "***[x](a*b)*** ", "`c` **[x](a*b)** "] {
      var text = OpenText()
      var work = 0, half = 0
      for i in 1...400 {
        piece.withAnswerUnits { text.add($0, 0..<$0.count) }
        work += text.count
        let start = text.start()
        _ = text.grow(from: start, heals: true)
        if i == 200 { half = work }
      }
      XCTAssertLessThanOrEqual(work * 10, half * 22, piece)
    }
    func add(_ piece: String, to text: inout OpenText) -> OpenText.Start {
      piece.withAnswerUnits { text.add($0, 0..<$0.count) }
      let start = text.start()
      _ = text.grow(from: start, heals: true)
      return start
    }
    let plain = String(repeating: "plain text ", count: 40) + "x"
    let cases: [(opener: String, same: [String], again: String)] = [
      ("**", ["y", " z", "é🚀"], "*"), ("`", ["y"], "`"), ("[", ["y"], "]"),
      ("[a](", ["y", "*", "[", "](", "\\(", "\\", "(", "\\)", "\\", ")", "z", ")"], ")"),
      ("\\(", ["y", "*b*", "`", ")", "$$", "z"], "\\)"), ("$$", ["y", "*b*", "$", "z"], "$$"),
    ]
    for (opener, same, again) in cases {
      var text = OpenText()
      XCTAssertEqual(add("Words " + opener + plain, to: &text), .base)
      for piece in same { XCTAssertEqual(add(piece, to: &text), .open, "\(opener) + \(piece)") }
      XCTAssertEqual(add(again, to: &text), .base, "\(opener) + \(again)")
    }
    var brackets = OpenText()
    XCTAssertEqual(add(String(repeating: "[", count: 512), to: &brackets), .base)
    XCTAssertEqual(add("[", to: &brackets), .open)
    var nested = OpenText()
    XCTAssertEqual(add("[a](" + String(repeating: "(", count: 512), to: &nested), .base)
    XCTAssertEqual(add(String(repeating: ")", count: 512), to: &nested), .open)
    XCTAssertEqual(add(")", to: &nested), .base)
    // A closed span after an opener without a closer: only the text after the span is read.
    var text = OpenText()
    XCTAssertEqual(add("Words `" + plain + " *b* c", to: &text), .base)
    for piece in [" *d*", " e", " **f** [g](h)", " \\` i"] { XCTAssertEqual(add(piece, to: &text), .ahead, piece) }
    XCTAssertEqual(add("`", to: &text), .base)
  }

  /// A separator line of over 1,024 units is shown before its end, and can still become text.
  func testLongOpenSeparatorSettlesNothingThatItCanChange() throws {
    let dashes = String(repeating: "-", count: 600)
    for first in ["- a\n- b|c\n", "- a\n1. b|c\n", "- a\n> b|c\n", "a\nb|c\n", "a\n- b|c\n", "a\n# b|c\n", "a\n> b|c\n", "a|b\n", "> a\n> b|c\n"] {
      for end in [" x\n", "\n1|2\n", "x|\n--|--\n", ""] {
        var live = Live()
        var text = ""
        var settled = 0
        for piece in [first, "-- | " + dashes, dashes, end, "- z\n\nEnd"] {
          let before = live.document.snapshot.nodes
          text += piece
          try live.append(piece)
          var whole = AnswerDocument()
          _ = try whole.append(text)
          assertSame(tree(live.document.snapshot), tree(whole.snapshot), first + end)
          let now = live.document.snapshot.nodes
          assertSame(nodesJSON(Array(now.prefix(settled))), nodesJSON(Array(before.prefix(settled))), first + end)
          settled = now.filter(\.settled).count
        }
      }
    }
  }

  func testUnfinishedReferenceIsJudgedAtTheEnd() throws {
    var live = Live()
    try live.append("```context\nreport-1\ndoc-")
    XCTAssertEqual(live.document.snapshot.withheld, 1)
    XCTAssertEqual(live.document.snapshot.nodes.count, 0)
    try live.append("2")
    try live.finish()
    assertBlocks(live.document.snapshot.nodes.map(\.block), [.context(refs: ["doc-2"])])
  }

  func testCustomFences() throws {
    let options = AnswerDocumentOptions(customFences: [
      "note": { body, tag in .quote(runs: [AnswerRun(text: "\(tag): \(body)")]) },
      "tools": { _, _ in .divider },
      "none": { _, _ in nil },
      "bad": { _, _ in .heading(level: 9, runs: [AnswerRun(text: "x")]) },
      "badchart": { _, _ in .chart(AnswerChart(title: "T", kind: "bar", labels: ["a"], series: [])) },
    ])
    var live = Live(options: options)
    for scalar in "```note\r\na\r\n\r\n```".unicodeScalars { try live.append(String(scalar)) }
    assertBlocks(live.document.snapshot.nodes.map(\.block), [.code(text: "a", lang: "note")], "an open fence stays code")
    try live.append("\n")
    assertBlocks(live.document.snapshot.nodes.map(\.block), [.quote(runs: [AnswerRun(text: "note: a\n")])])
    XCTAssertEqual(live.document.snapshot.nodes.map(\.key), ["0"])
    for tag in ["none", "bad", "badchart", "Note", "other"] {
      assertBlocks(
        try parseAnswerDocument("```\(tag)\nx\n```", options: options).nodes.map(\.block), [.code(text: "x", lang: tag)])
    }
    assertBlocks(
      try parseAnswerDocument("```tools\nx\n```", options: options).nodes.map(\.block), [.tools([AnswerToolRun(tool: "x")])])
    assertBlocks(try parseAnswerDocument("```note\nx", options: options).nodes.map(\.block), [.code(text: "x", lang: "note")])
  }

  /// A row without outer pipes shows its first pipe late, and must not be a paragraph before that.
  func testRowsWithoutOuterPipesDoNotVanish() throws {
    let table = "Day | Rain\n--- | ---\n" + (0..<100).map { "Row \($0) | value \($0)\n" }.joined()
    let characters = Array(table)
    for step in [1, 3, 8] {
      var live = Live()
      for start in stride(from: 0, to: characters.count, by: step) {
        try live.append(String(characters[start..<min(start + step, characters.count)]))
        XCTAssertLessThanOrEqual(live.document.snapshot.nodes.count, 1)
      }
      guard case .table(_, let rows)? = live.document.snapshot.nodes.first?.block else { return XCTFail("no table") }
      XCTAssertEqual(rows.count, 100)
    }
  }

  /// What a document accepts can be written as JSON and read again. The other side has the same limit.
  func testDeepChartKindsStayReadable() throws {
    let options = AnswerDocumentOptions(customFences: ["plot": { body, _ in parseAnswerChart(body).map { .chart($0) } }])
    for (depth, isChart) in [(1, true), (500, true), (501, false), (506, false), (512, false), (513, false), (1000, false)] {
      let kind = String(repeating: "[", count: depth) + "\"bar\"" + String(repeating: "]", count: depth)
      let body = "{\"title\":\"T\",\"kind\":\(kind),\"labels\":[\"A\"],\"series\":[{\"label\":\"S\",\"values\":[1]}]}"
      for tag in ["chart", "plot"] {
        var document = AnswerDocument(options: options)
        let change = try document.append("```\(tag)\n\(body)\n```\n")
        if case .chart = document.snapshot.nodes[0].block { XCTAssertTrue(isChart, "\(tag) \(depth)") } else {
          assertBlocks(document.snapshot.nodes.map(\.block), [.code(text: body, lang: tag)])
          XCTAssertFalse(isChart, "\(tag) \(depth)")
        }
        var copy = AnswerSnapshot()
        try copy.apply(AnswerChange(json: change.json()))
        XCTAssertEqual(copy, document.snapshot)
        XCTAssertEqual(try AnswerSnapshot(json: document.snapshot.json()), document.snapshot)
      }
    }
    // A host can put such a chart into a node by itself. It is refused before it can break the JSON.
    let kind = String(repeating: "[", count: 501) + "\"bar\"" + String(repeating: "]", count: 501)
    let chart = try XCTUnwrap(parseAnswerChart("{\"title\":\"T\",\"kind\":\(kind),\"labels\":[\"A\"],\"series\":[{\"label\":\"S\",\"values\":[1]}]}"))
    let node = AnswerNode(key: "0", settled: true, block: .chart(chart))
    var snapshot = AnswerSnapshot()
    XCTAssertThrowsError(try snapshot.apply(AnswerChange(from: 0, to: 1, ops: [.splice(at: 0, remove: 0, nodes: [node])])))
    XCTAssertEqual(snapshot, AnswerSnapshot())
    XCTAssertThrowsError(try AnswerSnapshot(revision: 1, finished: true, withheld: 0, nodes: [node]).json()) { error in
      XCTAssertTrue((error as? AnswerDocumentError)?.message.hasSuffix("Correct the block that your app made.") ?? false)
    }
  }

  /// A list from a host has marks like every other list: one for each item, with the columns before the fence.
  func testListFromACustomFenceHasMarks() throws {
    let items = [[AnswerRun(text: "a")], [AnswerRun(text: "b")]]
    let options = AnswerDocumentOptions(customFences: ["steps": { _, _ in .list(ordered: true, items: items) }])
    for (space, indent) in [("", 0), ("  ", 2), ("\t ", 5)] {
      let text = "\(space)```steps\nx\n```\n"
      var live = Live(options: options)
      for scalar in text.unicodeScalars { try live.append(String(scalar)) }
      for snapshot in [live.document.snapshot, try parseAnswerDocument(text, options: options)] {
        let node = snapshot.nodes[0]
        assertBlocks([node.block], [.list(ordered: true, items: items)])
        XCTAssertEqual(node.marks, [AnswerItemMark(indent: indent), AnswerItemMark(indent: indent)])
        XCTAssertEqual(node.indent, 0)
      }
    }
  }

  /// `info` is the info line when it says more than the block: its language for code, else the tag.
  func testInfoOfACustomFence() throws {
    let options = AnswerDocumentOptions(customFences: [
      "swap": { body, _ in .code(text: body, lang: "js") },
      "my:tag": { body, _ in .code(text: body, lang: "my:tag") },
      "same": { body, tag in .code(text: body, lang: tag) },
      "plain": { body, _ in .code(text: body, lang: nil) },
      "note": { body, _ in .quote(runs: [AnswerRun(text: body)]) },
      "none": { _, _ in nil },
    ])
    let expected: [(line: String, info: String?)] = [
      ("swap", "swap"), ("swap x=1", "swap x=1"), ("my:tag", nil), ("my:tag x", "my:tag x"), ("same", nil),
      ("same x", "same x"), ("plain", "plain"), ("note", nil), ("note x", "note x"), ("none", nil), ("none x", "none x"),
      ("chart", nil), ("Chart", "Chart"), ("js", nil), ("js x", "js x"), ("a:b", "a:b"), ("", nil),
    ]
    for (line, info) in expected {
      let text = "```\(line)\nx\n```\n"
      var live = Live(options: options)
      for scalar in text.unicodeScalars { try live.append(String(scalar)) }
      XCTAssertEqual(live.document.snapshot.nodes[0].info, info, line)
      XCTAssertEqual(try parseAnswerDocument(text, options: options).nodes[0].info, info, "\(line), stored")
    }
  }

  func testACopyGoesOnByItself() throws {
    var first = try document("| A | B |\n|--|--|\n| 1 | 2 |\n")
    var second = first
    let held = first.snapshot
    _ = try first.append("| 3 | 4 |\n\nFirst")
    _ = try second.append("\nSecond")
    let table = AnswerBlock.table(
      header: [[AnswerRun(text: "A")], [AnswerRun(text: "B")]], rows: [[[AnswerRun(text: "1")], [AnswerRun(text: "2")]]])
    assertBlocks(second.snapshot.nodes.map(\.block), [table, .paragraph(runs: [AnswerRun(text: "Second")])])
    assertBlocks(held.nodes.map(\.block), [table])
    XCTAssertEqual(first.snapshot.nodes.count, 2)
  }

  func testAddressStreamingPrefixes() throws {
    let count = ProcessInfo.processInfo.environment["ANSWER_ADDRESS_ROUNDS"].flatMap(Int.init) ?? 100
    var random = Random(state: 20261230)
    let parts = [
      "https://", "http://", "HTTPS://", "https://https://42.", "https://a.example", "http://b.example/p",
      "h", "ttps://", "://", "42.", ":8080", "/文", "@", "_", "](", " ", " ", "\r", "\u{85}", "。",
      "**bold**", "`code`", "$$x*y$$", "[label](u)", "[label](ref:c)", "[https://](u)", "*https://a.example*",
    ]
    for round in 0..<max(0, count) {
      let text = "p " + (0..<10).map { _ in random.pick(parts) }.joined()
      var live = AnswerDocument()
      var prefix = ""
      for scalar in text.unicodeScalars {
        prefix.unicodeScalars.append(scalar)
        _ = try live.append(String(scalar))
        assertSame(tree(live.snapshot), tree(try document(prefix).snapshot), "round \(round): \(prefix.debugDescription)")
      }
      _ = live.finish()
      XCTAssertEqual(exact(live.snapshot), exact(try parseAnswerDocument(text)), "round \(round): \(text.debugDescription)")
    }
  }

  func testInterleavedDocumentsShareNothing() throws {
    var random = Random(state: 23)
    let texts = (0..<100).map { _ in Array(randomText(&random, 30).unicodeScalars) }
    var live = texts.map { _ in Live() }
    for start in stride(from: 0, to: texts.map(\.count).max()!, by: 5) {
      for (index, text) in texts.enumerated() where start < text.count {
        try live[index].append(String(String.UnicodeScalarView(text[start..<min(text.count, start + 5)])))
      }
    }
    for (index, text) in texts.enumerated() {
      try live[index].finish()
      XCTAssertEqual(exact(live[index].document.snapshot), exact(try parseAnswerDocument(String(String.UnicodeScalarView(text)))))
    }
  }

  func testChangesInNormalizationAndZeroSignAreNotLost() throws {
    var live = Live()
    try live.append("e\u{301}\n\nEnd")
    try live.sync("\u{E9}\n\nEnd")
    assertBlocks(Array(live.document.snapshot.nodes.map(\.block).prefix(1)), [.paragraph(runs: [AnswerRun(text: "\u{E9}")])])

    func chart(_ value: String) -> String {
      "```chart\n{\"title\":\"T\",\"kind\":\"bar\",\"labels\":[\"a\"],\"series\":[{\"label\":\"s\",\"values\":[\(value)]}]}\n```\n\nEnd"
    }
    func signs(_ snapshot: AnswerSnapshot) -> [FloatingPointSign] {
      guard case .chart(let chart) = snapshot.nodes[0].block else { return [] }
      return chart.series[0].values.map(\.sign)
    }
    var zero = Live()
    try zero.append(chart("0"))
    XCTAssertEqual(signs(zero.document.snapshot), [.plus])
    for (value, sign) in [("-0", FloatingPointSign.minus), ("0.0", .plus), ("-0.0", .minus)] {
      let revision = zero.document.snapshot.revision
      try zero.sync(chart(value))
      XCTAssertEqual(zero.document.snapshot.revision, revision + 1, value)
      XCTAssertEqual(signs(zero.document.snapshot), [sign], value)
      XCTAssertEqual(signs(zero.copy), [sign], "\(value) in the change")
    }
  }

  /// Format of the corpus: [{ markdown, cuts, edit, snapshots, edited, final, changes }], cuts in Unicode scalars.
  /// `changes` has the JSON of the change of each call, in version 2.
  func testDocumentCorpus() throws {
    guard let path = ProcessInfo.processInfo.environment["ANSWER_DOCUMENT_CORPUS"] else {
      throw XCTSkip("Set ANSWER_DOCUMENT_CORPUS to the generated JSON file")
    }
    let cases = try Fixture.read(path)
    XCTAssertGreaterThanOrEqual(cases.count, 1000)
    for (index, row) in cases.enumerated() {
      let scalars = Array(try XCTUnwrap(row["markdown"]?.text).unicodeScalars)
      let cuts = try XCTUnwrap(row["cuts"]?.array).compactMap(\.int)
      let snapshots = try XCTUnwrap(row["snapshots"]?.array)
      XCTAssertEqual(cuts.count, snapshots.count)
      var changes = try XCTUnwrap(row["changes"]?.array).compactMap(\.text)[...]
      // One receiver gets the changes of Swift, and one those of TypeScript.
      var document = AnswerDocument(options: .init(changeVersion: .v2))
      var own = AnswerSnapshot()
      var other = AnswerSnapshot()
      func check(_ change: AnswerChange, _ expected: JSONTree, _ place: String) throws {
        assertSame(tree(document.snapshot), expected, "document \(index), \(place)")
        try own.apply(AnswerChange(json: change.json()))
        assertSame(tree(own), expected, "document \(index), \(place), change of Swift")
        try other.apply(AnswerChange(json: Data(XCTUnwrap(changes.popFirst()).utf8)))
        assertSame(tree(other), expected, "document \(index), \(place), change of TypeScript")
      }
      var start = 0
      for (cut, expected) in zip(cuts, snapshots) {
        let change = try document.append(String(String.UnicodeScalarView(scalars[start..<cut])))
        start = cut
        try check(change, expected, "cut \(cut)")
      }
      if let edit = row["edit"]?.text {
        let change = try document.sync(edit)
        try check(change, try XCTUnwrap(row["edited"]), "edited")
      }
      let change = document.finish()
      try check(change, try XCTUnwrap(row["final"]), "final")
      XCTAssertTrue(changes.isEmpty)
    }
  }
}
