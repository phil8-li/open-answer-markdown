import XCTest

@testable import AnswerMarkdown

final class ParserTests: XCTestCase {
  func testFixtures() throws {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "cases", withExtension: "json"))
    let cases = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    XCTAssertGreaterThan(cases.count, 100)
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
  func testHostReferencePolicy() {
    let blocks = parseAnswerMarkdown("```context\nallowed\nother\n```", acceptReference: { $0 == "allowed" })
    XCTAssertEqual(blocks, [.context(refs: ["allowed"])])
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
