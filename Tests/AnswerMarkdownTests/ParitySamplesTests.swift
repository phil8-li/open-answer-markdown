import Foundation
import XCTest

@testable import AnswerMarkdown

private enum ParityValue: Equatable, Sendable, Codable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([ParityValue])
  case object([String: ParityValue])

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let flag = try? container.decode(Bool.self) {
      self = .bool(flag)
    } else if let number = try? container.decode(Double.self) {
      self = .number(number)
    } else if let text = try? container.decode(String.self) {
      self = .string(text)
    } else if let list = try? container.decode([ParityValue].self) {
      self = .array(list)
    } else if let map = try? container.decode([String: ParityValue].self) {
      self = .object(map)
    } else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null:
      try container.encodeNil()
    case .bool(let flag):
      try container.encode(flag)
    case .number(let value):
      if value.isFinite, value == value.rounded(.towardZero),
         value >= Double(Int64.min / 2), value <= Double(Int64.max / 2),
         !(value == 0 && value.sign == .minus)
      {
        try container.encode(Int64(value))
      } else {
        try container.encode(value == 0 ? 0.0 : value)
      }
    case .string(let text):
      try container.encode(text)
    case .array(let list):
      try container.encode(list)
    case .object(let map):
      try container.encode(map)
    }
  }

  var text: String? { if case .string(let value) = self { return value } else { return nil } }
  var flag: Bool? { if case .bool(let value) = self { return value } else { return nil } }
  var int: Int? { if case .number(let value) = self { return Int(exactly: value) } else { return nil } }
  var array: [ParityValue]? { if case .array(let value) = self { return value } else { return nil } }
  var object: [String: ParityValue]? { if case .object(let value) = self { return value } else { return nil } }
  var isNull: Bool { if case .null = self { return true } else { return false } }

  subscript(key: String) -> ParityValue? {
    if case .object(let map) = self { return map[key] }
    return nil
  }

  /// Exact comparison using UTF-16 code units for strings (avoiding canonical Unicode folding).
  static func exactEqual(_ lhs: ParityValue, _ rhs: ParityValue) -> Bool {
    switch (lhs, rhs) {
    case (.null, .null):
      return true
    case (.bool(let a), .bool(let b)):
      return a == b
    case (.number(let a), .number(let b)):
      let normA: Double = a == 0 ? 0.0 : a
      let normB: Double = b == 0 ? 0.0 : b
      return "\(normA)" == "\(normB)"
    case (.string(let a), .string(let b)):
      return a.utf16.elementsEqual(b.utf16)
    case (.array(let a), .array(let b)):
      guard a.count == b.count else { return false }
      for (x, y) in zip(a, b) {
        if !exactEqual(x, y) { return false }
      }
      return true
    case (.object(let a), .object(let b)):
      guard a.count == b.count else { return false }
      for (k, v) in a {
        guard let other = b[k], exactEqual(v, other) else { return false }
      }
      return true
    default:
      return false
    }
  }

  var diagnostic: String {
    switch self {
    case .null:
      return "null"
    case .bool(let flag):
      return flag ? "true" : "false"
    case .number(let value):
      return "\(value == 0 ? 0.0 : value)"
    case .string(let text):
      let escaped = text.unicodeScalars.map { scalar -> String in
        if scalar.isASCII && scalar.value > 31 && scalar.value != 34 && scalar.value != 92 {
          return String(scalar)
        }
        return "\\u{\(String(scalar.value, radix: 16))}"
      }.joined()
      return "\"\(escaped)\""
    case .array(let items):
      return "[" + items.map(\.diagnostic).joined(separator: ",") + "]"
    case .object(let map):
      let body = map.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value.diagnostic)" }.joined(separator: ",")
      return "{\(body)}"
    }
  }

  static func fromJSONTree(_ tree: JSONTree) -> ParityValue {
    switch tree {
    case .null: return .null
    case .bool(let b): return .bool(b)
    case .number(let n): return .number(n)
    case .string(let s): return .string(s)
    case .array(let items): return .array(items.map(fromJSONTree))
    case .object(let map): return .object(map.mapValues(fromJSONTree))
    }
  }
}

private func parityBlocksValue(_ blocks: [AnswerBlock]) -> ParityValue {
  ParityValue.fromJSONTree(jsonTree(answerBlocksJSON(blocks)))
}

private func parityNodesValue(_ nodes: [AnswerNode]) -> ParityValue {
  .array(
    nodes.map { node in
      var obj: [String: ParityValue] = [
        "key": .string(node.key),
        "settled": .bool(node.settled),
        "block": ParityValue.fromJSONTree(jsonTree(answerBlocksJSON([node.block])[0])),
      ]
      if node.indent != 0 {
        obj["indent"] = .number(Double(node.indent))
      }
      if !node.marks.isEmpty {
        obj["marks"] = .array(
          node.marks.map { mark in
            var item: [String: ParityValue] = ["indent": .number(Double(mark.indent))]
            if let number = mark.number {
              item["number"] = .number(Double(number))
            }
            return .object(item)
          })
      }
      if let info = node.info {
        obj["info"] = .string(info)
      }
      if node.dropped != 0 {
        obj["dropped"] = .number(Double(node.dropped))
      }
      return .object(obj)
    })
}

private func paritySnapshotValue(_ snapshot: AnswerSnapshot) -> ParityValue {
  .object([
    "withheld": .number(Double(snapshot.withheld)),
    "finished": .bool(snapshot.finished),
    "nodes": parityNodesValue(snapshot.nodes),
  ])
}

private func parityJSONString(_ value: ParityValue) throws -> String {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let data = try encoder.encode(value)
  guard let text = String(data: data, encoding: .utf8) else {
    throw NSError(domain: "ParitySamplesTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid UTF-8"])
  }
  return text
}

private func scalarSlice(_ scalars: [Unicode.Scalar], _ start: Int, _ end: Int) -> String {
  String(String.UnicodeScalarView(scalars[start..<end]))
}

private func baseStepName(_ rawStep: String) -> String {
  if rawStep.isEmpty { return "finish" }
  if let colon = rawStep.firstIndex(of: ":") {
    let prefix = String(rawStep[..<colon])
    return prefix.isEmpty ? "finish" : prefix
  }
  return rawStep
}

private final class ParityProgressWriter {
  private let handle: FileHandle?

  init(path: String?) {
    guard let path, !path.isEmpty else {
      self.handle = nil
      return
    }
    let url = URL(fileURLWithPath: path)
    FileManager.default.createFile(atPath: path, contents: nil, attributes: nil)
    self.handle = try? FileHandle(forWritingTo: url)
  }

  deinit {
    try? handle?.close()
  }

  func record(
    id: Int,
    mode: String,
    step: String,
    planIndex: Int? = nil,
    options: ParityValue? = nil
  ) {
    guard let handle else { return }
    var obj: [String: ParityValue] = [
      "id": .number(Double(id)),
      "mode": .string(mode),
      "step": .string(step),
    ]
    if let planIndex {
      obj["planIndex"] = .number(Double(planIndex))
    }
    if let options {
      obj["options"] = options
    }
    guard let data = try? JSONEncoder().encode(ParityValue.object(obj)) else { return }
    do {
      try handle.seek(toOffset: 0)
      try handle.write(contentsOf: data)
      try handle.truncate(atOffset: UInt64(data.count))
    } catch {
      // Best-effort crash breadcrumb; never fail a passing corpus run because of progress I/O.
    }
  }
}

final class ParitySamplesTests: XCTestCase {
  // MARK: - 1. Permanent Shared Regression Samples (parity-samples.json)

  private func loadSharedSamples() throws -> [ParityValue] {
    let url: URL
    if let envPath = ProcessInfo.processInfo.environment["ANSWER_PARITY_SAMPLES"], !envPath.isEmpty {
      url = URL(fileURLWithPath: envPath)
    } else {
      url = try XCTUnwrap(
        Bundle.module.url(forResource: "parity-samples", withExtension: "json"),
        "Missing parity-samples.json in test bundle"
      )
    }
    let data = try Data(contentsOf: url)
    return try JSONDecoder().decode([ParityValue].self, from: data)
  }

  private func verifySample(_ sample: ParityValue, index idx: Int) throws {
    let name: String = sample["name"]?.text ?? "sample-\(idx)"
    let mode = try XCTUnwrap(sample["mode"]?.text, "\(name): missing mode")
    let markdown = try XCTUnwrap(sample["markdown"]?.text, "\(name): missing markdown")
    let needsReview: Bool = sample["needsHumanReview"]?.flag ?? false
    let expectedValue = sample["expected"]
    let hasExpected = expectedValue != nil && !(expectedValue?.isNull ?? true)

    if needsReview || !hasExpected {
      // Still execute the input so crashes surface immediately, then fail because divergence is unresolved.
      _ = try? parseAnswerDocument(markdown)
      let stepDesc: String = sample["step"]?.text ?? mode
      XCTFail(
        "Unresolved TS/Swift parity divergence '\(name)' (\(mode) @ \(stepDesc)): fix engine and set 'expected' to lock regression."
      )
      return
    }
    let expected = try XCTUnwrap(expectedValue)
    let opts = sample["options"]

    switch mode {
    case "whole-document":
      let actual = paritySnapshotValue(try parseAnswerDocument(markdown))
      XCTAssertTrue(
        ParityValue.exactEqual(actual, expected),
        "\(name) whole-document mismatch:\nactual:   \(actual.diagnostic)\nexpected: \(expected.diagnostic)"
      )

    case "whole-markdown":
      let streaming: Bool = opts?["streaming"]?.flag ?? false
      let extended: Bool = opts?["extendedMarkdown"]?.flag ?? false
      let legacy: Bool = opts?["legacyFences"]?.flag ?? false
      let actual = parityBlocksValue(
        parseAnswerMarkdown(
          markdown,
          options: AnswerMarkdownOptions(streaming: streaming, legacyFences: legacy, extendedMarkdown: extended)
        )
      )
      XCTAssertTrue(
        ParityValue.exactEqual(actual, expected),
        "\(name) whole-markdown mismatch:\nactual:   \(actual.diagnostic)\nexpected: \(expected.diagnostic)"
      )

    case "write-markdown":
      let doc = try parseAnswerDocument(markdown)
      let actual: ParityValue = .object([
        "nodes": .string(writeAnswerMarkdown(doc.nodes)),
        "blocks": .string(writeAnswerMarkdown(doc.nodes.map(\.block))),
      ])
      XCTAssertTrue(
        ParityValue.exactEqual(actual, expected),
        "\(name) write-markdown mismatch:\nactual:   \(actual.diagnostic)\nexpected: \(expected.diagnostic)"
      )

    case "reuse-blocks":
      let nextText = try XCTUnwrap(sample["edit"]?.text, "\(name): reuse-blocks sample requires edit")
      let before = try parseAnswerDocument(markdown)
      let after = try parseAnswerDocument(nextText)
      let reusedSnap = reuseAnswerBlocks(before, after)
      let reusedBlocks = reuseAnswerBlocks(before.nodes.map(\.block), after.nodes.map(\.block))
      let actual: ParityValue = .object([
        "snapshot": paritySnapshotValue(reusedSnap),
        "blocks": parityBlocksValue(reusedBlocks),
      ])
      XCTAssertTrue(
        ParityValue.exactEqual(actual, expected),
        "\(name) reuse-blocks mismatch:\nactual:   \(actual.diagnostic)\nexpected: \(expected.diagnostic)"
      )

    case "stream-cuts":
      let scalars = Array(markdown.unicodeScalars)
      let pieces: [String]
      if let rawPieces = sample["pieces"]?.array {
        pieces = rawPieces.compactMap(\.text)
      } else if let rawCuts = sample["cuts"]?.array {
        let cuts = rawCuts.compactMap(\.int)
        var out: [String] = []
        var prev = 0
        for cut in cuts {
          out.append(scalarSlice(scalars, prev, cut))
          prev = cut
        }
        pieces = out
      } else {
        pieces = [markdown]
      }

      let edit: String? = sample["edit"]?.text
      let reopenEdit: String? = sample["reopenEdit"]?.text
      let rawStepTarget: String = sample["step"]?.text ?? "finish"
      let stepTarget: String = baseStepName(rawStepTarget)

      var docV1 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v1))
      var docV2 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))
      var recvV1 = AnswerSnapshot()
      var recvV2 = AnswerSnapshot()
      var prefix = ""
      var capturedStep: ParityValue?

      for (stepIdx, piece) in pieces.enumerated() {
        prefix += piece
        let c1 = try docV1.append(piece)
        let c2 = try docV2.append(piece)
        try recvV1.apply(try AnswerChange(json: try c1.json()))
        try recvV2.apply(try AnswerChange(json: try c2.json()))

        let s1 = paritySnapshotValue(docV1.snapshot)
        let s2 = paritySnapshotValue(docV2.snapshot)
        let r1 = paritySnapshotValue(recvV1)
        let r2 = paritySnapshotValue(recvV2)
        var wholeDoc = AnswerDocument()
        _ = try wholeDoc.append(prefix)
        let w = paritySnapshotValue(wholeDoc.snapshot)

        XCTAssertTrue(ParityValue.exactEqual(s1, s2), "\(name): v1 != v2 at append[\(stepIdx)]")
        XCTAssertTrue(ParityValue.exactEqual(r1, s1), "\(name): recvV1 != docV1 at append[\(stepIdx)]")
        XCTAssertTrue(ParityValue.exactEqual(r2, s2), "\(name): recvV2 != docV2 at append[\(stepIdx)]")
        XCTAssertTrue(ParityValue.exactEqual(s1, w), "\(name): incremental != whole at append[\(stepIdx)]")
        if stepTarget == "append[\(stepIdx)]" { capturedStep = s1 }
      }

      if let edit {
        let c1 = try docV1.sync(edit)
        let c2 = try docV2.sync(edit)
        try recvV1.apply(try AnswerChange(json: try c1.json()))
        try recvV2.apply(try AnswerChange(json: try c2.json()))
        let s1 = paritySnapshotValue(docV1.snapshot)
        let s2 = paritySnapshotValue(docV2.snapshot)
        XCTAssertTrue(ParityValue.exactEqual(s1, s2), "\(name): v1 != v2 at sync")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV1), s1), "\(name): recvV1 != docV1 at sync")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV2), s2), "\(name): recvV2 != docV2 at sync")
        if stepTarget == "sync" { capturedStep = s1 }
      }

      do {
        let c1 = docV1.finish()
        let c2 = docV2.finish()
        try recvV1.apply(try AnswerChange(json: try c1.json()))
        try recvV2.apply(try AnswerChange(json: try c2.json()))
        let s1 = paritySnapshotValue(docV1.snapshot)
        let s2 = paritySnapshotValue(docV2.snapshot)
        XCTAssertTrue(ParityValue.exactEqual(s1, s2), "\(name): v1 != v2 at finish")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV1), s1), "\(name): recvV1 != docV1 at finish")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV2), s2), "\(name): recvV2 != docV2 at finish")
        if stepTarget == "finish" { capturedStep = s1 }
      }

      if let reopenEdit {
        let sc1 = try docV1.sync(reopenEdit)
        let sc2 = try docV2.sync(reopenEdit)
        try recvV1.apply(try AnswerChange(json: try sc1.json()))
        try recvV2.apply(try AnswerChange(json: try sc2.json()))
        let s1 = paritySnapshotValue(docV1.snapshot)
        let s2 = paritySnapshotValue(docV2.snapshot)
        XCTAssertTrue(ParityValue.exactEqual(s1, s2), "\(name): v1 != v2 at reopen")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV1), s1), "\(name): recvV1 != docV1 at reopen")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV2), s2), "\(name): recvV2 != docV2 at reopen")
        if stepTarget == "reopen" { capturedStep = s1 }

        let fc1 = docV1.finish()
        let fc2 = docV2.finish()
        try recvV1.apply(try AnswerChange(json: try fc1.json()))
        try recvV2.apply(try AnswerChange(json: try fc2.json()))
        let fs1 = paritySnapshotValue(docV1.snapshot)
        let fs2 = paritySnapshotValue(docV2.snapshot)
        XCTAssertTrue(ParityValue.exactEqual(fs1, fs2), "\(name): v1 != v2 at reopenFinish")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV1), fs1), "\(name): recvV1 != docV1 at reopenFinish")
        XCTAssertTrue(ParityValue.exactEqual(paritySnapshotValue(recvV2), fs2), "\(name): recvV2 != docV2 at reopenFinish")
        if stepTarget == "reopenFinish" { capturedStep = fs1 }
      }

      let targetActual: ParityValue = capturedStep ?? paritySnapshotValue(docV1.snapshot)
      XCTAssertTrue(
        ParityValue.exactEqual(targetActual, expected),
        "\(name) stream-cuts (\(rawStepTarget)) mismatch:\nactual:   \(targetActual.diagnostic)\nexpected: \(expected.diagnostic)"
      )

    default:
      XCTFail("\(name): unknown parity sample mode '\(mode)'")
    }
  }

  func testSharedParitySamples() throws {
    let samples = try loadSharedSamples()
    for (idx, sample) in samples.enumerated() {
      try verifySample(sample, index: idx)
    }
  }

  func testSuffixedAppendStepSample() throws {
    let json = """
    {
      "name": "parity-suffixed-append-step",
      "seed": 32,
      "mode": "stream-cuts",
      "options": { "changeVersion": 2 },
      "markdown": "| a | b |\\n| --- | --- |\\n| word word word ",
      "cuts": [1, 2, 3, 12, 18, 25, 26, 28, 41],
      "pieces": ["|", " ", "a", " | b |\\n| ", "--- | ", "--- |\\n|", " ", "wo", "rd word word "],
      "edit": null,
      "reopenEdit": null,
      "step": "append[7]:swift-v2-replay",
      "tsOutput": {
        "withheld": 0,
        "finished": false,
        "nodes": [
          {
            "key": "0",
            "settled": false,
            "block": {
              "type": "table",
              "header": [[{ "text": "a" }], [{ "text": "b" }]],
              "rows": [[[{ "text": "wo" }]]]
            }
          }
        ]
      },
      "swiftOutput": {
        "withheld": 0,
        "finished": false,
        "nodes": [
          {
            "key": "0",
            "settled": false,
            "block": {
              "type": "table",
              "header": [[{ "text": "a" }], [{ "text": "b" }]],
              "rows": [[[{ "text": "wo!" }]]]
            }
          }
        ]
      },
      "expected": {
        "withheld": 0,
        "finished": false,
        "nodes": [
          {
            "key": "0",
            "settled": false,
            "block": {
              "type": "table",
              "header": [[{ "text": "a" }], [{ "text": "b" }]],
              "rows": [[[{ "text": "wo" }]]]
            }
          }
        ]
      },
      "needsHumanReview": false
    }
    """
    let sample = try JSONDecoder().decode(ParityValue.self, from: Data(json.utf8))
    try verifySample(sample, index: 0)
  }

  // MARK: - 2. Cross-Language Random Parity Corpus Runner (ANSWER_PARITY_CORPUS)

  func testParityCorpus() throws {
    let env = ProcessInfo.processInfo.environment
    guard let corpusPath = env["ANSWER_PARITY_CORPUS"], !corpusPath.isEmpty else {
      throw XCTSkip("Set ANSWER_PARITY_CORPUS to run cross-language random parity corpus")
    }
    let outPath: String? = env["ANSWER_PARITY_OUT"]
    let swiftChangesPath: String? = env["ANSWER_PARITY_SWIFT_CHANGES"]
    let progress = ParityProgressWriter(path: env["ANSWER_PARITY_PROGRESS"])
    let recordOnly: Bool = env["ANSWER_PARITY_RECORD_ONLY"] == "1"
    let maxDiffs: Int? = env["ANSWER_PARITY_MAX_DIFFS"].flatMap(Int.init).flatMap { $0 > 0 ? $0 : nil }

    let data = try Data(contentsOf: URL(fileURLWithPath: corpusPath))
    let cases = try JSONDecoder().decode([ParityValue].self, from: data)
    let fineProgress: Bool = cases.count <= 32

    var diffs: [ParityValue] = []
    var totalDiffs = 0
    var swiftChangeLines: [String] = []
    var totalWholeChecks = 0
    var totalStreamPlans = 0
    var totalStreamSteps = 0

    func recordDiff(
      id: Int,
      mode: String,
      planIndex: Int?,
      options: ParityValue,
      step: String,
      tsOutput: ParityValue,
      swiftOutput: ParityValue,
      swiftWholeDoc: ParityValue? = nil
    ) {
      totalDiffs += 1
      if let maxDiffs, diffs.count >= maxDiffs { return }
      var entry: [String: ParityValue] = [
        "id": .number(Double(id)),
        "mode": .string(mode),
        "options": options,
        "step": .string(step),
        "tsOutput": tsOutput,
        "swiftOutput": swiftOutput,
      ]
      if let planIndex {
        entry["planIndex"] = .number(Double(planIndex))
      }
      if let swiftWholeDoc {
        entry["swiftWholeDoc"] = swiftWholeDoc
      }
      diffs.append(.object(entry))
    }

    for (fallbackIndex, row) in cases.enumerated() {
      let id: Int = row["id"]?.int ?? fallbackIndex
      let markdown = try XCTUnwrap(row["markdown"]?.text, "case \(id): missing markdown")
      let edit: String? = row["edit"]?.text
      let reopenEdit: String? = row["reopenEdit"]?.text
      progress.record(id: id, mode: "whole-document", step: "case-start")

      // (a) Whole mode checks
      if let whole = row["whole"] {
        var parsedDoc: AnswerSnapshot?
        if let expectedDoc = whole["doc"] {
          totalWholeChecks += 1
          progress.record(id: id, mode: "whole-document", step: "parseAnswerDocument")
          do {
            let doc = try parseAnswerDocument(markdown)
            parsedDoc = doc
            let swiftDoc = paritySnapshotValue(doc)
            if !ParityValue.exactEqual(swiftDoc, expectedDoc) {
              recordDiff(
                id: id,
                mode: "whole-document",
                planIndex: nil,
                options: .object([:]),
                step: "parseAnswerDocument",
                tsOutput: expectedDoc,
                swiftOutput: swiftDoc
              )
            }
          } catch {
            recordDiff(
              id: id,
              mode: "whole-document",
              planIndex: nil,
              options: .object([:]),
              step: "parseAnswerDocument:swift-throw",
              tsOutput: expectedDoc,
              swiftOutput: .object(["error": .string("\(error)")])
            )
          }
        }

        let mdVariants: [(key: String, streaming: Bool, extended: Bool, legacy: Bool)] = [
          ("mdDefault", false, false, false),
          ("mdStream", true, false, false),
          ("mdExt", false, true, false),
          ("mdExtStream", true, true, false),
          ("mdLegacy", false, false, true),
        ]
        for variant in mdVariants {
          guard let expectedBlocks = whole[variant.key] else { continue }
          totalWholeChecks += 1
          let variantOpts: ParityValue = .object([
            "streaming": .bool(variant.streaming),
            "extendedMarkdown": .bool(variant.extended),
            "legacyFences": .bool(variant.legacy),
          ])
          progress.record(id: id, mode: "whole-markdown", step: variant.key, options: variantOpts)
          let actualBlocks = parityBlocksValue(
            parseAnswerMarkdown(
              markdown,
              options: AnswerMarkdownOptions(
                streaming: variant.streaming,
                legacyFences: variant.legacy,
                extendedMarkdown: variant.extended
              )
            )
          )
          if !ParityValue.exactEqual(actualBlocks, expectedBlocks) {
            recordDiff(
              id: id,
              mode: "whole-markdown",
              planIndex: nil,
              options: variantOpts,
              step: variant.key,
              tsOutput: expectedBlocks,
              swiftOutput: actualBlocks
            )
          }
        }

        if let expectedWrittenNodes = whole["writtenNodes"], let expectedWrittenBlocks = whole["writtenBlocks"] {
          totalWholeChecks += 1
          progress.record(id: id, mode: "write-markdown", step: "writeAnswerMarkdown")
          do {
            let doc = try parsedDoc ?? parseAnswerDocument(markdown)
            parsedDoc = doc
            let swiftNodes = ParityValue.string(writeAnswerMarkdown(doc.nodes))
            let swiftBlocks = ParityValue.string(writeAnswerMarkdown(doc.nodes.map(\.block)))
            if !ParityValue.exactEqual(swiftNodes, expectedWrittenNodes) ||
               !ParityValue.exactEqual(swiftBlocks, expectedWrittenBlocks)
            {
              recordDiff(
                id: id,
                mode: "write-markdown",
                planIndex: nil,
                options: .object([:]),
                step: !ParityValue.exactEqual(swiftNodes, expectedWrittenNodes) ? "write-nodes" : "write-blocks",
                tsOutput: .object(["nodes": expectedWrittenNodes, "blocks": expectedWrittenBlocks]),
                swiftOutput: .object(["nodes": swiftNodes, "blocks": swiftBlocks])
              )
            }
          } catch {
            recordDiff(
              id: id,
              mode: "write-markdown",
              planIndex: nil,
              options: .object([:]),
              step: "writeAnswerMarkdown:swift-throw",
              tsOutput: .object(["nodes": expectedWrittenNodes, "blocks": expectedWrittenBlocks]),
              swiftOutput: .object(["error": .string("\(error)")])
            )
          }
        }

        if let expectedReuse = whole["reuse"], !expectedReuse.isNull, let edit {
          totalWholeChecks += 1
          progress.record(id: id, mode: "reuse-blocks", step: "reuseAnswerBlocks")
          do {
            let doc = try parsedDoc ?? parseAnswerDocument(markdown)
            let afterDoc = try parseAnswerDocument(edit)
            let reusedSnap = reuseAnswerBlocks(doc, afterDoc)
            let reusedBlocks = reuseAnswerBlocks(doc.nodes.map(\.block), afterDoc.nodes.map(\.block))
            let actualReuse: ParityValue = .object([
              "snapshot": paritySnapshotValue(reusedSnap),
              "blocks": parityBlocksValue(reusedBlocks),
            ])
            if !ParityValue.exactEqual(actualReuse, expectedReuse) {
              recordDiff(
                id: id,
                mode: "reuse-blocks",
                planIndex: nil,
                options: .object([:]),
                step: "reuseAnswerBlocks",
                tsOutput: expectedReuse,
                swiftOutput: actualReuse
              )
            }
          } catch {
            recordDiff(
              id: id,
              mode: "reuse-blocks",
              planIndex: nil,
              options: .object([:]),
              step: "reuseAnswerBlocks:swift-throw",
              tsOutput: expectedReuse,
              swiftOutput: .object(["error": .string("\(error)")])
            )
          }
        }
      }

      // (b) Streaming cut plans + v1 & v2 change replay
      if let streams = row["streams"]?.array {
        let scalars = Array(markdown.unicodeScalars)
        for (planIndex, plan) in streams.enumerated() {
          totalStreamPlans += 1
          progress.record(id: id, mode: "stream-cuts", step: "stream", planIndex: planIndex)
          let cuts = (plan["cuts"]?.array ?? []).compactMap(\.int)
          let expectedSnaps = plan["snapshots"]?.array ?? []
          let tsChangesV1 = (plan["changesV1"]?.array ?? []).compactMap(\.text)
          let tsChangesV2 = (plan["changesV2"]?.array ?? []).compactMap(\.text)

          var docV1 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v1))
          var docV2 = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))
          var ownV1 = AnswerSnapshot()
          var ownV2 = AnswerSnapshot()
          var fromTSV1 = AnswerSnapshot()
          var fromTSV2 = AnswerSnapshot()

          var emittedV1: [ParityValue] = []
          var emittedV2: [ParityValue] = []
          var changeIdx = 0
          var planFailed = false

          func verifyStep(
            stepName: String,
            expectedSnap: ParityValue,
            c1: AnswerChange,
            c2: AnswerChange,
            wholeOracleText: String?,
            isFinalOracle: Bool
          ) {
            totalStreamSteps += 1
            let s1 = paritySnapshotValue(docV1.snapshot)
            let s2 = paritySnapshotValue(docV2.snapshot)

            let c1Text: String
            let c2Text: String
            do {
              let c1Data = try c1.json()
              let c2Data = try c2.json()
              c1Text = String(data: c1Data, encoding: .utf8) ?? ""
              c2Text = String(data: c2Data, encoding: .utf8) ?? ""
              emittedV1.append(.string(c1Text))
              emittedV2.append(.string(c2Text))
              try ownV1.apply(try AnswerChange(json: c1Data))
              try ownV2.apply(try AnswerChange(json: c2Data))
            } catch {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object(["changeVersion": .number(2)]),
                step: "\(stepName):swift-change-self",
                tsOutput: expectedSnap,
                swiftOutput: .object(["error": .string("\(error)")])
              )
              return
            }

            func computeWholeOracle() -> ParityValue? {
              guard let wholeOracleText else { return nil }
              if isFinalOracle {
                return (try? parseAnswerDocument(wholeOracleText)).map(paritySnapshotValue)
              }
              var w = AnswerDocument()
              _ = try? w.append(wholeOracleText)
              return paritySnapshotValue(w.snapshot)
            }

            if !ParityValue.exactEqual(s1, expectedSnap) {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object(["changeVersion": .number(1)]),
                step: stepName,
                tsOutput: expectedSnap,
                swiftOutput: s1,
                swiftWholeDoc: computeWholeOracle()
              )
              return
            }
            if !ParityValue.exactEqual(s2, expectedSnap) {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object(["changeVersion": .number(2)]),
                step: "\(stepName):v2-doc",
                tsOutput: expectedSnap,
                swiftOutput: s2,
                swiftWholeDoc: computeWholeOracle()
              )
              return
            }
            let r1 = paritySnapshotValue(ownV1)
            if !ParityValue.exactEqual(r1, expectedSnap) {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object(["changeVersion": .number(1)]),
                step: "\(stepName):swift-v1-replay",
                tsOutput: expectedSnap,
                swiftOutput: r1,
                swiftWholeDoc: computeWholeOracle()
              )
              return
            }
            let r2 = paritySnapshotValue(ownV2)
            if !ParityValue.exactEqual(r2, expectedSnap) {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object(["changeVersion": .number(2)]),
                step: "\(stepName):swift-v2-replay",
                tsOutput: expectedSnap,
                swiftOutput: r2,
                swiftWholeDoc: computeWholeOracle()
              )
              return
            }

            // Apply TypeScript's v1 & v2 wire changes inside Swift!
            if changeIdx < tsChangesV1.count {
              let rawV1 = tsChangesV1[changeIdx]
              do {
                try fromTSV1.apply(try AnswerChange(json: Data(rawV1.utf8)))
                let t1 = paritySnapshotValue(fromTSV1)
                if !ParityValue.exactEqual(t1, expectedSnap) {
                  planFailed = true
                  recordDiff(
                    id: id,
                    mode: "stream-cuts",
                    planIndex: planIndex,
                    options: .object(["changeVersion": .number(1)]),
                    step: "\(stepName):ts-v1-to-swift",
                    tsOutput: expectedSnap,
                    swiftOutput: t1,
                    swiftWholeDoc: computeWholeOracle()
                  )
                  return
                }
              } catch {
                planFailed = true
                recordDiff(
                  id: id,
                  mode: "stream-cuts",
                  planIndex: planIndex,
                  options: .object(["changeVersion": .number(1)]),
                  step: "\(stepName):ts-v1-to-swift-error",
                  tsOutput: .string(rawV1),
                  swiftOutput: .object(["error": .string("\(error)")])
                )
                return
              }
            }

            if changeIdx < tsChangesV2.count {
              let rawV2 = tsChangesV2[changeIdx]
              do {
                try fromTSV2.apply(try AnswerChange(json: Data(rawV2.utf8)))
                let t2 = paritySnapshotValue(fromTSV2)
                if !ParityValue.exactEqual(t2, expectedSnap) {
                  planFailed = true
                  recordDiff(
                    id: id,
                    mode: "stream-cuts",
                    planIndex: planIndex,
                    options: .object(["changeVersion": .number(2)]),
                    step: "\(stepName):ts-v2-to-swift",
                    tsOutput: expectedSnap,
                    swiftOutput: t2,
                    swiftWholeDoc: computeWholeOracle()
                  )
                  return
                }
              } catch {
                planFailed = true
                recordDiff(
                  id: id,
                  mode: "stream-cuts",
                  planIndex: planIndex,
                  options: .object(["changeVersion": .number(2)]),
                  step: "\(stepName):ts-v2-to-swift-error",
                  tsOutput: .string(rawV2),
                  swiftOutput: .object(["error": .string("\(error)")])
                )
                return
              }
            }

            changeIdx += 1
          }

          var start = 0
          for (stepIdx, cut) in cuts.enumerated() {
            if planFailed { break }
            if fineProgress {
              progress.record(id: id, mode: "stream-cuts", step: "append[\(stepIdx)]", planIndex: planIndex)
            }
            let delta = scalarSlice(scalars, start, cut)
            start = cut
            let prefix = scalarSlice(scalars, 0, cut)
            do {
              let c1 = try docV1.append(delta)
              let c2 = try docV2.append(delta)
              if stepIdx < expectedSnaps.count {
                verifyStep(
                  stepName: "append[\(stepIdx)]",
                  expectedSnap: expectedSnaps[stepIdx],
                  c1: c1,
                  c2: c2,
                  wholeOracleText: prefix,
                  isFinalOracle: false
                )
              }
            } catch {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object([:]),
                step: "append[\(stepIdx)]:throw",
                tsOutput: stepIdx < expectedSnaps.count ? expectedSnaps[stepIdx] : .null,
                swiftOutput: .object(["error": .string("\(error)")])
              )
            }
          }

          if !planFailed, let edit, let expectedEdited = plan["edited"], !expectedEdited.isNull {
            if fineProgress {
              progress.record(id: id, mode: "stream-cuts", step: "sync", planIndex: planIndex)
            }
            do {
              let c1 = try docV1.sync(edit)
              let c2 = try docV2.sync(edit)
              verifyStep(
                stepName: "sync",
                expectedSnap: expectedEdited,
                c1: c1,
                c2: c2,
                wholeOracleText: nil,
                isFinalOracle: false
              )
            } catch {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object([:]),
                step: "sync:throw",
                tsOutput: expectedEdited,
                swiftOutput: .object(["error": .string("\(error)")])
              )
            }
          }

          if !planFailed, let expectedFinished = plan["finished"], !expectedFinished.isNull {
            if fineProgress {
              progress.record(id: id, mode: "stream-cuts", step: "finish", planIndex: planIndex)
            }
            let c1 = docV1.finish()
            let c2 = docV2.finish()
            let finalText: String = edit ?? markdown
            verifyStep(
              stepName: "finish",
              expectedSnap: expectedFinished,
              c1: c1,
              c2: c2,
              wholeOracleText: edit == nil ? finalText : nil,
              isFinalOracle: true
            )
          }

          if !planFailed, let reopenEdit, let expectedReopen = plan["reopened"], !expectedReopen.isNull {
            if fineProgress {
              progress.record(id: id, mode: "stream-cuts", step: "reopen", planIndex: planIndex)
            }
            do {
              let sc1 = try docV1.sync(reopenEdit)
              let sc2 = try docV2.sync(reopenEdit)
              verifyStep(
                stepName: "reopen",
                expectedSnap: expectedReopen,
                c1: sc1,
                c2: sc2,
                wholeOracleText: nil,
                isFinalOracle: false
              )
              if !planFailed, let expectedReopenFinal = plan["reopenedFinal"], !expectedReopenFinal.isNull {
                if fineProgress {
                  progress.record(id: id, mode: "stream-cuts", step: "reopenFinish", planIndex: planIndex)
                }
                let fc1 = docV1.finish()
                let fc2 = docV2.finish()
                verifyStep(
                  stepName: "reopenFinish",
                  expectedSnap: expectedReopenFinal,
                  c1: fc1,
                  c2: fc2,
                  wholeOracleText: nil,
                  isFinalOracle: true
                )
              }
            } catch {
              planFailed = true
              recordDiff(
                id: id,
                mode: "stream-cuts",
                planIndex: planIndex,
                options: .object([:]),
                step: "reopen:throw",
                tsOutput: expectedReopen,
                swiftOutput: .object(["error": .string("\(error)")])
              )
            }
          }

          if !planFailed, swiftChangesPath != nil {
            let record: ParityValue = .object([
              "id": .number(Double(id)),
              "planIndex": .number(Double(planIndex)),
              "changesV1": .array(emittedV1),
              "changesV2": .array(emittedV2),
            ])
            swiftChangeLines.append(try parityJSONString(record))
          }
        }
      }
    }

    if let swiftChangesPath, !swiftChangesPath.isEmpty {
      let body = swiftChangeLines.isEmpty ? "" : swiftChangeLines.joined(separator: "\n") + "\n"
      try body.write(to: URL(fileURLWithPath: swiftChangesPath), atomically: true, encoding: .utf8)
    }

    if let outPath, !outPath.isEmpty {
      let encoder = JSONEncoder()
      encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
      let outData = try encoder.encode(diffs)
      try outData.write(to: URL(fileURLWithPath: outPath))
    }

    print(
      "swift parity corpus: cases=\(cases.count) wholeChecks=\(totalWholeChecks) streamPlans=\(totalStreamPlans) streamSteps=\(totalStreamSteps) diffs=\(totalDiffs) recorded=\(diffs.count)"
    )

    if totalDiffs > 0 && !recordOnly {
      let preview = diffs.prefix(3).map(\.diagnostic).joined(separator: "\n")
      XCTFail("Found \(totalDiffs) TS/Swift parity divergence(s) (recorded \(diffs.count)):\n\(preview)")
    }
  }
}
