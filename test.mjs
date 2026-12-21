import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { parseAnswerMarkdown, createAnswerMarkdownStream } from "./dist/index.js"
for (const { name, markdown, streaming, blocks } of JSON.parse(
  readFileSync("Tests/AnswerMarkdownTests/cases.json"),
)) {
  test(name, () => {
    const parse = createAnswerMarkdownStream({ streaming })
    parse(markdown.slice(0, Math.floor(markdown.length / 2)))
    for (const result of [parseAnswerMarkdown(markdown, { streaming }), parse(markdown)]) {
      assert.deepEqual(JSON.parse(JSON.stringify(result)), blocks)
    }
  })
}

test("the host can replace the context policy in both parsing modes", () => {
  const options = { acceptReference: (id) => id === "custom" }
  const input = "```context\ncustom\ndoc-x\n```"
  for (const parse of [
    (s) => parseAnswerMarkdown(s, options),
    createAnswerMarkdownStream(options),
  ]) {
    assert.deepEqual(parse(input), [{ type: "context", refs: ["custom"] }])
  }
  assert.deepEqual(parseAnswerMarkdown(input), [{ type: "context", refs: ["doc-x"] }])
})
