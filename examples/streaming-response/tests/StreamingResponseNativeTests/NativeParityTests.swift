import AnswerMarkdown
import Foundation
import XCTest

private func canonicalJSON(_ value: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    return String(decoding: data, as: UTF8.self)
}

final class NativeParityTests: XCTestCase {
    private func loadFixtureCases() throws -> [[String: Any]] {
        let data: Data
        if let envPath = ProcessInfo.processInfo.environment["STREAMING_RESPONSE_FIXTURE"], !envPath.isEmpty {
            data = try Data(contentsOf: URL(fileURLWithPath: envPath))
        } else {
            let url = try XCTUnwrap(Bundle.module.url(forResource: "fixture", withExtension: "json"))
            data = try Data(contentsOf: url)
        }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
    }

    func testRecordedStreamsAndChangesMatchTypeScriptFixture() throws {
        let cases = try loadFixtureCases()
        XCTAssertGreaterThanOrEqual(cases.count, 5, "fixture must contain recorded scenarios")
        var checked = 0
        var mismatches = 0
        for entry in cases {
            let name = try XCTUnwrap(entry["name"] as? String)
            let finalText = try XCTUnwrap(entry["finalText"] as? String)
            let steps = try XCTUnwrap(entry["steps"] as? [[String: Any]])
            let changes = try XCTUnwrap(entry["changes"] as? [[String: Any]])
            let expectedBlocks = try XCTUnwrap(entry["expectedBlocks"] as? [Any])
            let expectedBlocksStr = try canonicalJSON(expectedBlocks)

            // 1. Full parse parity: Swift parseAnswerDocument(finalText) == TypeScript expectedBlocks.
            let full = try parseAnswerDocument(finalText)
            let fullStr = try canonicalJSON(answerBlocksJSON(full.blocks))

            // 2. Local incremental parse parity: feed recorded delta/rewrite steps into Swift AnswerDocument.
            var doc = AnswerDocument()
            for step in steps {
                let kind = try XCTUnwrap(step["kind"] as? String)
                let text = try XCTUnwrap(step["text"] as? String)
                if kind == "delta" { _ = try doc.append(text) }
                else if kind == "rewrite" { _ = try doc.sync(text) }
            }
            _ = doc.finish()
            let incStr = try canonicalJSON(answerBlocksJSON(doc.snapshot.blocks))

            // 3. Server-parse receiver parity: apply recorded TypeScript AnswerChange JSON ops to Swift AnswerSnapshot.
            var view: AnswerSnapshot
            if let initialSnapObj = entry["initialSnapshot"] as? [String: Any] {
                let snapData = try JSONSerialization.data(withJSONObject: initialSnapObj)
                view = try AnswerSnapshot(json: snapData)
            } else {
                view = AnswerSnapshot()
            }
            for changeObj in changes {
                let changeData = try JSONSerialization.data(withJSONObject: changeObj)
                let change = try AnswerChange(json: changeData)
                try view.apply(change)
            }
            let rxStr = try canonicalJSON(answerBlocksJSON(view.blocks))

            if fullStr != expectedBlocksStr || incStr != expectedBlocksStr || rxStr != expectedBlocksStr {
                mismatches += 1
            }
            XCTAssertEqual(fullStr, expectedBlocksStr, "\(name): Swift parseAnswerDocument mismatch")
            XCTAssertEqual(incStr, expectedBlocksStr, "\(name): Swift incremental AnswerDocument mismatch")
            XCTAssertEqual(rxStr, expectedBlocksStr, "\(name): Swift AnswerSnapshot.apply(AnswerChange) mismatch")
            checked += 1
        }
        print("swift-parity: \(checked) cases, \(mismatches) mismatches")
    }
}
