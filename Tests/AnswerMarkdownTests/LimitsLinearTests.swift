import Foundation
import XCTest

@testable import AnswerMarkdown

final class LimitsLinearOracleTests: XCTestCase {
  private static let sizes = [4096, 8192, 16384, 32768, 65536]
  private static let maxDoubling = 2.3
  private static let maxSingleSizeSeconds = 20.0

  private static func repeatToLength(_ pattern: String, _ count: Int) -> String {
    let unitCount = pattern.utf16.count
    let reps = (count + unitCount - 1) / unitCount
    let full = String(repeating: pattern, count: reps)
    return String(full.prefix(count))
  }

  private struct AdversarialCase: Sendable {
    let id: String
    let make: @Sendable (Int) -> String
    let closer: String
    let hasFormula: Bool
  }

  private static let adversarialCases: [AdversarialCase] = [
    AdversarialCase(
      id: "01-repeated-bracket-a",
      make: { repeatToLength("[a", $0) },
      closer: "](https://example.com) end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "02-unclosed-bold-repeated-bracket-x",
      make: { "**" + repeatToLength("[x] ", $0) },
      closer: "** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "03-unclosed-bold-repeated-escaped-star",
      make: { "**" + repeatToLength("a\\* ", $0) },
      closer: "** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "04-unclosed-backtick-repeated-star",
      make: { "`" + repeatToLength("*", $0) },
      closer: "` after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "05-unclosed-bracket-repeated-star",
      make: { "[" + repeatToLength("*", $0) },
      closer: "](https://example.com) after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "06-unclosed-backtick-repeated-dollar",
      make: { "`" + repeatToLength("$", $0) },
      closer: "` after",
      hasFormula: true
    ),
    AdversarialCase(
      id: "07a-open-link-dest-repeated-star",
      make: { "[x](https://" + repeatToLength("*", $0) },
      closer: ") after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "07b-open-link-dest-repeated-backtick",
      make: { "[x](https://" + repeatToLength("`", $0) },
      closer: ") after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "07c-open-link-dest-repeated-dollar",
      make: { "[x](https://" + repeatToLength("$", $0) },
      closer: ") after",
      hasFormula: true
    ),
    AdversarialCase(
      id: "07d-open-link-dest-repeated-backslash",
      make: { "[x](https://" + repeatToLength("\\", $0) },
      closer: "a) after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "08-paragraph-then-list-item",
      make: { "intro\n- " + String(repeating: "文", count: $0) },
      closer: " **done**\n- next",
      hasFormula: false
    ),
    AdversarialCase(
      id: "09-text-after-table-row-before-pipe",
      make: { "| a | b |\n| --- | --- |\n| 1 | 2 |\n" + String(repeating: "文", count: $0) },
      closer: " | cell\nnext",
      hasFormula: false
    ),
    AdversarialCase(
      id: "10-bare-hash-newline-then-text",
      make: { "#\n" + String(repeating: "文", count: $0) },
      closer: " **end**\n\nbody",
      hasFormula: false
    ),
    AdversarialCase(
      id: "11a-trailing-spaces-paragraph",
      make: { "abc" + String(repeating: " ", count: $0) },
      closer: "tail\nnext",
      hasFormula: false
    ),
    AdversarialCase(
      id: "11b-trailing-spaces-list-item",
      make: { "- abc" + String(repeating: " ", count: $0) },
      closer: "tail\n- next",
      hasFormula: false
    ),
    AdversarialCase(
      id: "11c-trailing-spaces-table-row",
      make: { "| a | b |\n| --- | --- |\n| 1 | abc" + String(repeating: " ", count: $0) },
      closer: "tail |",
      hasFormula: false
    ),
    AdversarialCase(
      id: "11d-trailing-spaces-heading",
      make: { "# abc" + String(repeating: " ", count: $0) },
      closer: "tail\n\nbody",
      hasFormula: false
    ),
    AdversarialCase(
      id: "12-unclosed-bold-italic-repeated-escaped-star",
      make: { "***" + repeatToLength("a\\* ", $0) },
      closer: "*** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "13-formula-line-after-paragraph",
      make: { "intro\n$$" + repeatToLength("a ", $0) },
      closer: "$$\nend",
      hasFormula: true
    ),
    AdversarialCase(
      id: "14-long-bare-address",
      make: { "https://a.b/" + repeatToLength("c", $0) },
      closer: ". end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "15-bare-address-repeated-dollar",
      make: { "https://a.b/" + repeatToLength("$", $0) },
      closer: " end",
      hasFormula: true
    ),
    AdversarialCase(
      id: "16-unclosed-bracket-repeated-address",
      make: { "[" + repeatToLength("https://a.b ", $0) },
      closer: "](https://example.com) end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "17-lone-star-repeated-address",
      make: { "2*3 " + repeatToLength("https://a.b ", $0) },
      closer: "x* end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "18-bare-address-separate-dollars",
      make: { "https://a.b/" + repeatToLength("a$b", $0) },
      closer: "$x$$ end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "19-bare-address-separate-dollars-in-a-cell",
      make: { "| a | b |\n| --- | --- |\n| https://a.b/" + repeatToLength("a$b", $0) },
      closer: "$$x$$ | end |\nnext",
      hasFormula: false
    ),
    AdversarialCase(
      id: "20-unclosed-bold-repeated-label-end",
      make: { "**" + repeatToLength("](", $0) },
      closer: "a** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "21-unclosed-backtick-repeated-label-end",
      make: { "`" + repeatToLength("](", $0) },
      closer: "` after",
      hasFormula: false
    ),
    AdversarialCase(
      id: "22-unclosed-bold-repeated-formula-start",
      make: { "**" + repeatToLength("\\(", $0) },
      closer: "x\\) a** end",
      hasFormula: true
    ),
    AdversarialCase(
      id: "23-bold-link-with-star-then-links",
      make: { "**[x](a*b)** " + repeatToLength("[x](y) ", $0) },
      closer: "** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "24-open-formula-repeated-link",
      make: { "\\(" + repeatToLength("[x](y) ", $0) },
      closer: "\\) end",
      hasFormula: true
    ),
    AdversarialCase(
      id: "25-repeated-star-and-bracket",
      make: { "see " + repeatToLength("*[", $0) },
      closer: "a](https://example.com)* end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "26-unicode-address",
      make: { "https://example.org/" + repeatToLength("资料", $0) },
      closer: "。下一句",
      hasFormula: false
    ),
    AdversarialCase(
      id: "27-open-authority",
      make: { "https://example.org*" + repeatToLength("team", $0) },
      closer: "@host.example/path",
      hasFormula: false
    ),
    AdversarialCase(
      id: "28-interrupted-authority",
      make: { "https://example.org" + repeatToLength("*a", $0) },
      closer: "@host.example/path",
      hasFormula: false
    ),
    // Lines of marks or digits, and marks after a complete link or label.
    AdversarialCase(
      id: "29-dashes-after-text",
      make: { "intro\n" + repeatToLength("-", $0) },
      closer: " - x\nend",
      hasFormula: false
    ),
    AdversarialCase(
      id: "30-stars-after-text",
      make: { "intro\n" + repeatToLength("*", $0) },
      closer: " * x** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "31-underscores-after-text",
      make: { "intro\n" + repeatToLength("_", $0) },
      closer: " _\t_ end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "32-spaced-divider-after-text",
      make: { "intro\n" + repeatToLength("- ", $0) },
      closer: "-x\nend",
      hasFormula: false
    ),
    AdversarialCase(
      id: "33-backticks-after-text",
      make: { "intro\n" + repeatToLength("`", $0) },
      closer: "js\ncode\n",
      hasFormula: false
    ),
    AdversarialCase(
      id: "34-tildes-after-text",
      make: { "intro\n" + repeatToLength("~", $0) },
      closer: " a ~ end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "35-backticks-in-a-fence",
      make: { "```\ncode\n" + repeatToLength("`", $0) },
      closer: " x\nmore",
      hasFormula: false
    ),
    AdversarialCase(
      id: "36-tildes-in-a-fence",
      make: { "~~~js\ncode\n" + repeatToLength("~", $0) },
      closer: " \nafter",
      hasFormula: false
    ),
    AdversarialCase(
      id: "37-only-digits",
      make: { repeatToLength("1", $0) },
      closer: ". item\n2. next",
      hasFormula: false
    ),
    AdversarialCase(
      id: "38-digits-after-text",
      make: { "intro\n" + repeatToLength("1", $0) },
      closer: ") item",
      hasFormula: false
    ),
    AdversarialCase(
      id: "39-digits-then-text",
      make: { "intro\n" + repeatToLength("1", $0) },
      closer: " a.b) c\nend",
      hasFormula: false
    ),
    AdversarialCase(
      id: "40-bold-label-repeated-label-end",
      make: { "**[" + repeatToLength("](", $0) },
      closer: "x](y)** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "41-italic-link-with-star-repeated-parenthesis",
      make: { "*[a](b*" + repeatToLength(")", $0) },
      closer: "* end*",
      hasFormula: false
    ),
    AdversarialCase(
      id: "42-formula-start-in-a-cell",
      make: { "| a | b |\n| --- | --- |\n| " + repeatToLength("\\(", $0) },
      closer: "x\\| y\\) | end |\nnext",
      hasFormula: true
    ),
    AdversarialCase(
      id: "43-callout-repeated-star-and-bracket",
      make: { "[!NOTE]" + repeatToLength("*[", $0) },
      closer: "a](https://example.com)* end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "44-quote-callout-repeated-star-and-bracket",
      make: { "> [!NOTE] " + repeatToLength("*[", $0) },
      closer: "a]* end\nnext",
      hasFormula: false
    ),
    AdversarialCase(
      id: "45-bold-label-repeated-star",
      make: { "**[" + repeatToLength("*", $0) },
      closer: "a](b)** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "46-bold-link-with-star-then-stars",
      make: { "**[x](a*b)** " + repeatToLength("*", $0) },
      closer: "y** end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "47-italic-link-with-star-then-stars",
      make: { "*[x](a*b)* " + repeatToLength("*", $0) },
      closer: "y* end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "48-bold-link-with-star-then-backticks",
      make: { "**[x](a*b)** " + repeatToLength("`", $0) },
      closer: "y` *z* `[u](v) end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "49-bold-link-with-star-then-brackets",
      make: { "**[x](a*b)** " + repeatToLength("[a", $0) },
      closer: "](https://example.com) end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "50-repeated-backtick-and-open-link",
      make: { repeatToLength("`[x](y ", $0) },
      closer: "z) ` end",
      hasFormula: false
    ),
    AdversarialCase(
      id: "51-repeated-empty-label",
      make: { repeatToLength("[]", $0) },
      closer: "(x) [y](z) end",
      hasFormula: false
    ),
  ]

  // MARK: - Standalone UTF-16 exact AST comparators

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

  private func assertBlocksUTF16Equal(
    _ lhs: [AnswerBlock], _ rhs: [AnswerBlock], _ context: String,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertEqual(lhs.count, rhs.count, context, file: file, line: line)
    for (a, b) in zip(lhs, rhs) {
      switch (a, b) {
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
        XCTAssertEqual(a, b, context, file: file, line: line)
      }
    }
  }

  private func assertNodesUTF16Equal(
    _ lhs: [AnswerNode], _ rhs: [AnswerNode], _ context: String,
    file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertEqual(lhs.count, rhs.count, context, file: file, line: line)
    for (a, b) in zip(lhs, rhs) {
      XCTAssertEqual(Array(a.key.utf16), Array(b.key.utf16), context, file: file, line: line)
      XCTAssertEqual(a.settled, b.settled, context, file: file, line: line)
      XCTAssertEqual(a.indent, b.indent, context, file: file, line: line)
      XCTAssertEqual(a.marks, b.marks, context, file: file, line: line)
      XCTAssertEqual(a.dropped, b.dropped, context, file: file, line: line)
    }
    assertBlocksUTF16Equal(lhs.map(\.block), rhs.map(\.block), context, file: file, line: line)
  }

  // MARK: - Core linear-scaling checker

  private func verifyAdversarialLinear(_ entry: AdversarialCase) throws {
    var prevRead: Int? = nil
    var prevCopied: Int? = nil
    var prevSize: Int? = nil

    for n in Self.sizes {
      let text = entry.make(n)
      var doc = AnswerDocument()
      let startNs = DispatchTime.now().uptimeNanoseconds
      var stepIndex = 0

      for scalar in text.unicodeScalars {
        if (stepIndex & 255) == 0 {
          let elapsed = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1e9
          if elapsed > Self.maxSingleSizeSeconds {
            XCTFail("\(entry.id)@\(n): exceeded \(Self.maxSingleSizeSeconds)s at scalar \(stepIndex) (superlinear wall time)")
            return
          }
        }
        _ = try doc.append(String(scalar))
        stepIndex += 1
      }

      let work: (read: Int, copied: Int) = doc.work
      XCTAssertGreaterThan(work.read, 0, "\(entry.id)@\(n): work.read must be > 0")
      XCTAssertGreaterThan(work.copied, 0, "\(entry.id)@\(n): work.copied must be > 0")

      // Verify exact AST equality before finish against one-shot AnswerDocument
      var whole = AnswerDocument()
      _ = try whole.append(text)
      assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(entry.id)@\(n): open snapshot mismatch")

      // Verify exact AST equality after finish against parseAnswerDocument
      _ = doc.finish()
      let fullDoc = try parseAnswerDocument(text)
      assertNodesUTF16Equal(doc.snapshot.nodes, fullDoc.nodes, "\(entry.id)@\(n): finished snapshot mismatch")

      if !entry.hasFormula {
        let fullBlocks = parseAnswerMarkdown(text, options: .init(streaming: false, extendedMarkdown: true))
        assertBlocksUTF16Equal(doc.snapshot.blocks, fullBlocks, "\(entry.id)@\(n): parseAnswerMarkdown mismatch")
      }

      if let pRead = prevRead, let pCopied = prevCopied, let pSize = prevSize {
        let readRatio = Double(work.read) / Double(pRead)
        let copiedRatio = Double(work.copied) / Double(pCopied)
        XCTAssertLessThanOrEqual(
          readRatio, Self.maxDoubling,
          "\(entry.id): work.read grew \(String(format: "%.3f", readRatio))x from \(pSize) (\(pRead)) to \(n) (\(work.read)), limit \(Self.maxDoubling)x"
        )
        XCTAssertLessThanOrEqual(
          copiedRatio, Self.maxDoubling,
          "\(entry.id): work.copied grew \(String(format: "%.3f", copiedRatio))x from \(pSize) (\(pCopied)) to \(n) (\(work.copied)), limit \(Self.maxDoubling)x"
        )
        if readRatio > Self.maxDoubling || copiedRatio > Self.maxDoubling {
          return
        }
      }
      prevRead = work.read
      prevCopied = work.copied
      prevSize = n
    }
  }

  // MARK: - Tests for the adversarial input families

  func test01RepeatedBracketA() throws {
    try verifyAdversarialLinear(Self.adversarialCases[0])
  }

  func test02UnclosedBoldRepeatedBracketX() throws {
    try verifyAdversarialLinear(Self.adversarialCases[1])
  }

  func test03UnclosedBoldRepeatedEscapedStar() throws {
    try verifyAdversarialLinear(Self.adversarialCases[2])
  }

  func test04UnclosedBacktickRepeatedStar() throws {
    try verifyAdversarialLinear(Self.adversarialCases[3])
  }

  func test05UnclosedBracketRepeatedStar() throws {
    try verifyAdversarialLinear(Self.adversarialCases[4])
  }

  func test06UnclosedBacktickRepeatedDollar() throws {
    try verifyAdversarialLinear(Self.adversarialCases[5])
  }

  func test07OpenLinkDestStopMarkers() throws {
    for idx in 6...9 {
      try verifyAdversarialLinear(Self.adversarialCases[idx])
    }
  }

  func test08ParagraphThenListItem() throws {
    try verifyAdversarialLinear(Self.adversarialCases[10])
  }

  func test09TextAfterTableRowBeforePipe() throws {
    try verifyAdversarialLinear(Self.adversarialCases[11])
  }

  func test10BareHashNewlineThenText() throws {
    try verifyAdversarialLinear(Self.adversarialCases[12])
  }

  func test12UnclosedBoldItalic() throws {
    try verifyAdversarialLinear(Self.adversarialCases[17])
  }

  func test13FormulaLineAfterParagraph() throws {
    try verifyAdversarialLinear(Self.adversarialCases[18])
  }

  func testPendingAddressWork() throws {
    for suffix in [")a", "]", "。", ")", "*", "”", "http://a/", "[]"] {
      var previous = 0
      for n in [1024, 2048, 4096] {
        var doc = AnswerDocument()
        let start = suffix == ")a" ? "https://a.example$$x$$" : "https://a.example"
        let source: String
        switch suffix {
        case "http://a/": source = Self.repeatToLength(suffix, n) + "*"
        case "[]": source = "See [" + start + Self.repeatToLength("]", n)
        default: source = start + Self.repeatToLength(suffix, n)
        }
        for ch in source { _ = try doc.append(String(ch)) }
        var whole = AnswerDocument()
        _ = try whole.append(source)
        assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "pending address")
        _ = doc.finish()
        let expected = try parseAnswerDocument(source)
        assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "finished address")
        if previous > 0 { XCTAssertLessThanOrEqual(Double(doc.work.read), Self.maxDoubling * Double(previous)) }
        previous = doc.work.read
      }
    }
  }

  func test14LongBareAddress() throws {
    try verifyAdversarialLinear(Self.adversarialCases[19])
  }

  func test15BareAddressRepeatedDollar() throws {
    try verifyAdversarialLinear(Self.adversarialCases[20])
  }

  func test16UnclosedBracketRepeatedAddress() throws {
    try verifyAdversarialLinear(Self.adversarialCases[21])
  }

  func test17LoneStarRepeatedAddress() throws {
    try verifyAdversarialLinear(Self.adversarialCases[22])
  }

  func test18BareAddressSeparateDollars() throws {
    try verifyAdversarialLinear(Self.adversarialCases[23])
  }

  func test19BareAddressSeparateDollarsInCell() throws {
    try verifyAdversarialLinear(Self.adversarialCases[24])
  }

  func test20To28OpenMarksAndAddresses() throws {
    for entry in Self.adversarialCases[25..<34] { try verifyAdversarialLinear(entry) }
  }

  func test29To51LinesOfMarksAndMarksAfterALink() throws {
    XCTAssertEqual(Self.adversarialCases.count, 57)
    for entry in Self.adversarialCases[34...] { try verifyAdversarialLinear(entry) }
  }

  /// Each start with its repeated marks, and then each way to go on. The marks are long enough for a checkpoint and a short form.
  func testLinesOfMarksEqualAFullReadAfterEachCharacter() throws {
    let starts = [
      ("intro\n", "-"), ("intro\n", "* "), ("- item\n", "_"), ("intro\n", "`"), ("| a |\n|---|\n| b |\n", "~"), ("```\ncode\n", "`"),
      ("~~~options\nA\n", "~"), ("", "1"), ("intro\n", "7"), ("- item\n", "0"), ("**[", "]("), ("*[a](b*", ")"), ("| a |\n|---|\n| ", "\\("),
      ("| a |\n|---|\n| x ", "a\\"), ("> [!NOTE]", "*["), ("**[", "*"), ("**[x](a*b)** ", "*"), ("*[x](a*b)* ", "`"),
      ("- **[x](a*b)** ", "[a"), ("", "`[x](y "), ("x ", "\\"),
    ]
    let ends = [
      "\n\nend", " a\nend", ". a) b", "`c` [d](e) f", "*g* **h**", "](i) *j", "\t- k", "$$l$$ \\) | m", "\\| n\n", "\n- o\n",
    ]
    for (start, unit) in starts {
      for end in ends {
        // The hold rule hides the first 1,024 units of some lines, so a long piece comes first.
        let base = start + Self.repeatToLength(unit, 1100)
        var doc = AnswerDocument()
        _ = try doc.append(start + Self.repeatToLength(unit, 700))
        _ = try doc.append(String(base.dropFirst(start.count + 700)))
        var text = base
        for scalar in (Self.repeatToLength(unit, 30) + end).unicodeScalars {
          text.unicodeScalars.append(scalar)
          _ = try doc.append(String(scalar))
          var whole = AnswerDocument()
          _ = try whole.append(text)
          assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(start)\(unit) + \(end) at \(text.utf16.count)")
        }
        _ = doc.finish()
        assertNodesUTF16Equal(doc.snapshot.nodes, try parseAnswerDocument(text).nodes, "\(start)\(unit) + \(end), finished")
      }
    }
  }

  /// The last line is read once to tell if it has marks alone. That is part of `work.read`, so a scan of the whole line fails here.
  func testLinesThatEndInMarksAreReadOnce() throws {
    let cases = [
      AdversarialCase(
        id: "spaces-text-stars",
        make: { String(repeating: " ", count: $0 / 2) + "x" + String(repeating: "*", count: $0 / 2) }, closer: "", hasFormula: false),
      AdversarialCase(
        id: "text-spaces-backticks",
        make: { "intro\nx" + String(repeating: " ", count: $0 / 2) + String(repeating: "`", count: $0 / 2) }, closer: "", hasFormula: false),
      AdversarialCase(
        id: "stars-in-a-fence", make: { "```\ncode\n" + String(repeating: "*", count: $0) }, closer: "", hasFormula: false),
      AdversarialCase(
        id: "backticks-in-a-fence-of-tildes", make: { "~~~\ncode\n" + String(repeating: "`", count: $0) }, closer: "", hasFormula: false),
    ]
    for entry in cases { try verifyAdversarialLinear(entry) }

    // Each text is the full text so far: a line of marks that starts, goes on, ends, is written again, and goes on after `finish`.
    // The hold rule hides a shorter line of marks, so some lines are longer than 1,024 units.
    let stars = String(repeating: "*", count: 1100)
    let ticks = String(repeating: "`", count: 1100)
    let dashes = String(repeating: "-", count: 1100)
    let edits = [
      [dashes, "x" + dashes, "x" + dashes + "-", "x" + dashes + "--", "x" + dashes + "-- -"],
      [stars, "x" + stars, "x" + stars + "*", "x" + stars + "**", "x" + stars + "** a"],
      ["x" + stars, stars + "*", stars + "**", stars + "** ", stars + "** *", stars + "** *\t", stars + "** *\t*"],
      [ticks, "``" + stars, "``" + stars + "*", "``" + stars + "**", ticks + ticks, ticks + ticks + "`", ticks + ticks + "` a"],
      ["a\n" + stars, "a\nb\n" + stars, "a\nb\n" + stars + "*", "a\nb\n" + stars + "*c"],
      ["--", "---", "--- -", "--- -\t", "--- -\t-"], ["  ``", "  ```", "  ```\n", "  ```\n```", "  ```\n``` ", "  ```\n``` `"],
      ["`````\na\n````", "`````\na\n`````", "`````\na\n````` ", "`````\na\n````` b"],
      ["***", "*x*", "*x* ", "*x* *", "***", "*** *", "**** *"], ["a\n---", "a\n--x", "a\n--x-", "a\n----", "a\n---- "],
      ["~~~\n---", "---\n---", "---\n~~~", "---\n~~~~", "---\n~~~~\n~~~", "---\n~~~~\n~~~~", "---\n~~~~\n~~~~~ "],
    ]
    for texts in edits {
      for finishes in [false, true] {
        var doc = AnswerDocument()
        for text in texts {
          _ = try doc.sync(text)
          var whole = AnswerDocument()
          _ = try whole.append(text)
          // A rewrite changes keys, so only the blocks are the same.
          assertBlocksUTF16Equal(doc.snapshot.blocks, whole.snapshot.blocks, "\(texts) at \(text)")
          if finishes {
            _ = doc.finish()
            assertBlocksUTF16Equal(doc.snapshot.blocks, try parseAnswerDocument(text).blocks, "\(texts) at \(text), finished")
          }
        }
      }
    }
  }

  func testRegressionBoldLineAfterBareHeadingMarks() throws {
    for hashes in ["#", "##", "###"] {
      for line in ["**)**", "**bold**", "**[x](a*b)**", "**bold**:"] {
        for end in ["", "\n", "\r\n", "\nmore"] {
          let text = hashes + "\n" + line + end
          var doc = AnswerDocument()
          var prefix = ""
          for scalar in text.unicodeScalars {
            prefix.unicodeScalars.append(scalar)
            _ = try doc.append(String(scalar))
            var whole = AnswerDocument()
            _ = try whole.append(prefix)
            assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "bold line after \(hashes)")
          }
          _ = doc.finish()
          assertNodesUTF16Equal(doc.snapshot.nodes, try parseAnswerDocument(text).nodes, "bold line after \(hashes), finished")
        }
      }
    }
  }

  func testRegressionEmptyRunAfterACompleteSpan() throws {
    for start in ["**[*[", "x **[**[", "- a **[**["] {
      var doc = AnswerDocument()
      var text = ""
      for scalar in (start + String(repeating: "*", count: 600)).unicodeScalars {
        text.unicodeScalars.append(scalar)
        _ = try doc.append(String(scalar))
        var whole = AnswerDocument()
        _ = try whole.append(text)
        assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(start) at \(text.utf16.count)")
      }
    }
  }

  func test11TrailingSpacesOnOpenLines() throws {
    for idx in 13...16 {
      try verifyAdversarialLinear(Self.adversarialCases[idx])
    }
  }

  func testAdversarialRewindClosingCorrectness() throws {
    for entry in Self.adversarialCases {
      let prefix = entry.make(4096)
      var doc = AnswerDocument()
      let scalars = Array(prefix.unicodeScalars)
      for start in stride(from: 0, to: scalars.count, by: 64) {
        let end = min(scalars.count, start + 64)
        _ = try doc.append(String(String.UnicodeScalarView(scalars[start..<end])))
      }
      var full = prefix
      for scalar in entry.closer.unicodeScalars {
        let piece = String(scalar)
        full.unicodeScalars.append(scalar)
        _ = try doc.append(piece)
        var whole = AnswerDocument()
        _ = try whole.append(full)
        assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(entry.id): open closer mismatch")
      }
      _ = doc.finish()
      let expected = try parseAnswerDocument(full)
      assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "\(entry.id): finished closer mismatch")
    }
  }

  func testRegressionBracketBackslashShortFormDoesNotTrap() throws {
    let inputs = [
      ("para-bracket-backslash", "*a1 x " + String(repeating: "[]\\[", count: 100)),
      ("heading-bracket-backslash", "##\n*a1\nx\n" + String(repeating: "[]\\[", count: 170)),
    ]
    for (name, input) in inputs {
      var doc = AnswerDocument()
      var prefix = ""
      var index = 0
      for scalar in input.unicodeScalars {
        let piece = String(scalar)
        prefix.unicodeScalars.append(scalar)
        _ = try doc.append(piece)
        if index >= 250 && index <= 290 || index == input.unicodeScalars.count - 1 {
          var whole = AnswerDocument()
          _ = try whole.append(prefix)
          assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(name): open mismatch at \(index)")
        }
        index += 1
      }
      _ = doc.finish()
      let expected = try parseAnswerDocument(input)
      assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "\(name): finished mismatch")
    }
  }

  func testRegressionAddressInBracketsBeforeAFormula() throws {
    for start in ["[https://a.b/", "x\n[https://a.b/", "- [https://a.b/"] {
      for end in ["]$$", "]$$x$$ y", "]\\(", "]\\(x\\) y", " .]$$", "]$x", "]\\x"] {
        let input = start + String(repeating: "a$b", count: 30) + end
        var doc = AnswerDocument()
        var prefix = ""
        for scalar in input.unicodeScalars {
          prefix.unicodeScalars.append(scalar)
          _ = try doc.append(String(scalar))
          var whole = AnswerDocument()
          _ = try whole.append(prefix)
          assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "address in brackets: open mismatch at \(prefix.suffix(8))")
        }
        _ = doc.finish()
        assertNodesUTF16Equal(doc.snapshot.nodes, try parseAnswerDocument(input).nodes, "address in brackets: finished mismatch")
      }
    }
  }

  func testRegressionOrdinaryTextBeforeMarkerRuns() throws {
    let inputs = [
      ("a-backticks", "a " + String(repeating: "`", count: 700)),
      ("word-backticks-tail", String(repeating: "word ", count: 60) + String(repeating: "`", count: 120) + " tail"),
      ("a-backslashes", "a " + String(repeating: "\\", count: 320) + "*tail*"),
      ("a-dollars", "a " + String(repeating: "$", count: 320) + " tail"),
      ("list-backticks", "- a " + String(repeating: "`", count: 320) + " x"),
      ("heading-backticks", "# a " + String(repeating: "`", count: 320) + " x"),
      ("table-backticks", "| a | b |\n|---|---|\n| a " + String(repeating: "`", count: 320) + " |"),
    ]
    for (name, input) in inputs {
      var doc = AnswerDocument()
      var prefix = ""
      var index = 0
      for scalar in input.unicodeScalars {
        let piece = String(scalar)
        prefix.unicodeScalars.append(scalar)
        _ = try doc.append(piece)
        if index >= 255 && (index <= 330 || index % 37 == 0) || index == input.unicodeScalars.count - 1 {
          var whole = AnswerDocument()
          _ = try whole.append(prefix)
          assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(name): open mismatch at \(index)")
        }
        index += 1
      }
      _ = doc.finish()
      let expected = try parseAnswerDocument(input)
      assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "\(name): finished mismatch")
    }
  }

  func testRegressionCRLFAndLineSeparatorsInBareHeadings() throws {
    let prose = String(repeating: "Morning forecast: clear skies over the harbor. ", count: 14)
    for hashes in ["#", "##", "###"] {
      for sep in ["\r\n", "\u{2028}\n", "\u{2029}\n"] {
        let full = hashes + sep + prose
        let expected = try parseAnswerDocument(full)
        var doc = AnswerDocument()
        for scalar in full.unicodeScalars {
          _ = try doc.append(String(scalar))
        }
        _ = doc.finish()
        assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "bare heading \(hashes) with separator")
      }
    }
  }

  func testRegressionHiddenDestinationWithUnclosedStarAndProtectedSpan() throws {
    let inputs = [
      ("unclosed-star-code-dest", " *a **b " + String(repeating: "`[a](", count: 170) + "`[a]*"),
      ("unclosed-star-math-dest", "$$`](`]()\\)\\(](\\$$$\\)$$$\\" + String(repeating: "$$$\\)", count: 110) + ")*[\\[ \\)]\\])($](*"),
      ("nested-paren-protected-dest", "[a `[b](` [c]((x)" + String(repeating: "a", count: 320) + ")"),
    ]
    for (name, input) in inputs {
      var doc = AnswerDocument()
      var prefix = ""
      var index = 0
      let total = input.unicodeScalars.count
      for scalar in input.unicodeScalars {
        let piece = String(scalar)
        prefix.unicodeScalars.append(scalar)
        _ = try doc.append(piece)
        if index >= total - 12 {
          var whole = AnswerDocument()
          _ = try whole.append(prefix)
          assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "\(name): open mismatch at \(index)")
        }
        index += 1
      }
      _ = doc.finish()
      let expected = try parseAnswerDocument(input)
      assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "\(name): finished mismatch")
    }
  }

  func testRegressionMixedWhitespaceDividerPieces() throws {
    let cases = [
      ["---", "\t-"],
      ["---", "\u{00a0}-"],
      ["---\t", "-"],
      ["---", "-\t", "-"],
    ]
    for pieces in cases {
      var doc = AnswerDocument()
      var full = ""
      for piece in pieces {
        full += piece
        _ = try doc.append(piece)
        var whole = AnswerDocument()
        _ = try whole.append(full)
        assertNodesUTF16Equal(doc.snapshot.nodes, whole.snapshot.nodes, "divider open \(pieces)")
      }
      _ = doc.finish()
      let expected = try parseAnswerDocument(full)
      assertNodesUTF16Equal(doc.snapshot.nodes, expected.nodes, "divider finish \(pieces)")
    }
  }
}
