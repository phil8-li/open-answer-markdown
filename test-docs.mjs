// The documentation is checked like code: each JavaScript sample runs and prints what the page says, and each public
// name, error code, link, command and count is right.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import * as api from "./dist/index.js"

const root = fileURLToPath(new URL(".", import.meta.url))
const read = (file) => readFileSync(join(root, file), "utf8")
const list = (folder, pattern) => readdirSync(join(root, folder)).filter((file) => pattern.test(file)).map((file) => join(folder, file))
const pages = ["README.md", "AGENTS.md", "CONTRIBUTING.md", "CHANGELOG.md", "DESIGN.md", "site/setup.md", "site/index.md", ...list("docs", /\.md$/)]
/** The code blocks of a page: opening backticks, language, text, and the position after the block. */
const blocks = (page) => [...page.matchAll(/^(`{3,})(\w*)\n([\s\S]*?)^\1$/gm)].map((match) => ({ language: match[2], text: match[3], start: match.index, end: match.index + match[0].length }))
const prose = (page) => blocks(page).reduceRight((text, { start, end }) => text.slice(0, start) + text.slice(end), page)

/** Run a module inside the package, so that it imports the package by its name, as an app does. */
const run = (code) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, ["--input-type=module"], { cwd: root, timeout: 60_000 },
    (error, stdout, stderr) => (error ? reject(new Error(`${stderr || error}\n${stdout}`)) : resolve(stdout)))
  child.stdin.end(code)
})

test("each JavaScript sample runs, and prints the text below it", async () => {
  let count = 0
  for (const file of pages) {
    const page = read(file)
    const found = blocks(page)
    for (const [index, { language, text, start, end }] of found.entries()) {
      if (language !== "js" || page.slice(0, start).endsWith("needs a browser -->\n")) continue
      const next = found[index + 1]
      // Only one short line may stand between a sample and its output.
      const output = next?.language === "text" && /^\s*(?:[^\n]{0,80}:\s*)?$/.test(page.slice(end, next.start)) ? next.text : ""
      assert.equal(await run(text), output, `${file}: sample ${index + 1}`)
      count++
    }
  }
  assert.ok(count >= 9, `${count} samples`)
})

test("the DOM sample keeps the elements of blocks that did not change", async () => {
  const sample = blocks(read("docs/EXAMPLES.md")).find(({ text }) => text.includes("createAnswerView")).text
  const { createAnswerView } = await import(`data:text/javascript,${encodeURIComponent(sample)}`)
  // As much of an element as the sample uses.
  class Element {
    children = []
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1) }
    replaceWith(element) { this.parent.children[this.parent.children.indexOf(this)] = Object.assign(element, { parent: this.parent }) }
    insertBefore(element, place) {
      if (element.parent) element.remove()
      this.children.splice(place ? this.children.indexOf(place) : this.children.length, 0, Object.assign(element, { parent: this }))
    }
  }
  const container = new Element()
  const show = createAnswerView(container, (node) => Object.assign(new Element(), { block: node.block }))
  const answer = api.createAnswerDocument()
  const check = (change, kept) => {
    const before = new Set(container.children)
    show(answer.snapshot())
    assert.deepEqual(container.children.map(({ block }) => block), answer.snapshot().nodes.map(({ block }) => block))
    assert.equal(container.children.filter((element) => before.has(element)).length, kept)
  }
  check(answer.append("# A\n\nfirst\n\nsecond"), 0)
  check(answer.append(" part\n\n- item"), 2)
  check(answer.finish(), 4)
  check(answer.sync("# A\n\nnew\n\nsecond part\n\n- item"), 3)
  check(answer.sync("# A\n\nsecond part\n\n- item"), 3)
  check(answer.sync("top\n\n# A\n\nsecond part\n\n- item"), 3)
})

test("the API page has each public name, and the limits page each error code", () => {
  const page = read("docs/API.md")
  const names = Object.keys(api)
  // Types of the package. The engine is not public, and types.ts and the others export only what an app can import.
  for (const file of list("dist", /\.d\.ts$/).filter((file) => !/engine|index/.test(file))) {
    for (const [, name] of read(file).matchAll(/^export (?:type|declare (?:class|const|function)) (\w+)/gm)) names.push(name)
  }
  const internal = new Set(["validChartText", "readAnswerNodes"])
  const swift = list("Sources/AnswerMarkdown", /\.swift$/).flatMap((file) => [...read(file).matchAll(/^public (?:struct|enum|func|let) (\w+)/gm)].map((match) => match[1]))
  assert.ok(names.length > 60 && swift.length > 30)
  const missing = (list) => [...new Set(list)].filter((name) => !internal.has(name) && !new RegExp(`\\b${name}\\b`).test(page))
  assert.deepEqual(missing(names), [])
  assert.deepEqual(missing(swift), [])

  const codes = read("src/answer-document-types.ts").match(/AnswerDocumentErrorCode =([\s\S]*?)\n\n/)[1].match(/"\w+"/g).map((code) => code.slice(1, -1))
  const described = [...read("docs/LIMITS.md").matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1])
  assert.deepEqual(described.sort(), codes.sort())
})

test("links and headings in the documentation exist", () => {
  const slug = (heading) => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replaceAll(" ", "-")
  const headings = (file) => [...prose(read(file)).matchAll(/^#+ (.+)$/gm)].map((match) => slug(match[1]))
  const github = "https://github.com/phil8-li/open-answer-markdown/blob/main/"
  for (const file of pages) {
    for (const [, link] of prose(read(file)).replace(/`[^`\n]*`/g, "``").matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(link) && !link.startsWith(github)) continue
      const [path, anchor] = link.replace(github, "").split("#")
      const target = link.startsWith(github) ? path : path ? normalize(join(dirname(file), path)) : file
      assert.ok(existsSync(join(root, target)), `${file}: ${link}`)
      if (anchor) assert.ok(headings(target).includes(anchor), `${file}: no heading for ${link}`)
    }
  }
})

test("commands, counts and limits in the documentation are those of the repository", () => {
  const { scripts, version } = JSON.parse(read("package.json"))
  for (const file of pages) {
    const page = read(file)
    for (const [, name] of page.matchAll(/npm run ([\w:]+)/g)) assert.ok(scripts[name], `${file}: npm run ${name}`)
    for (const [, path] of page.matchAll(/node (?:--[\w-]+ )?((?:scripts\/|site\/)?[\w-]+\.mjs)/g)) {
      assert.ok(path === "quickstart.mjs" || existsSync(join(root, path)), `${file}: node ${path}`)
    }
  }
  const testing = read("docs/TESTING.md")
  for (const file of list("Tests/AnswerMarkdownTests", /\.json$/)) {
    const name = file.split(/[\\/]/).at(-1)
    assert.ok(testing.includes(`| \`${name}\` | ${JSON.parse(read(file)).length} |`), `docs/TESTING.md: number of ${name}`)
  }
  for (const file of list(".", /^test.*\.mjs$/)) assert.ok(testing.includes(`| \`${file}\` |`), `docs/TESTING.md: ${file}`)
  const limit = (name) => Number(read("scripts/check-consumer.mjs").match(new RegExp(`${name} = ([\\d_]+)`))[1].replaceAll("_", "")).toLocaleString("en-US")
  for (const value of [limit("MAX_ARCHIVE_BYTES"), limit("MAX_CODE_BYTES")]) assert.ok(testing.includes(`${value} bytes`), `docs/TESTING.md: ${value}`)
  assert.match(read("CHANGELOG.md"), new RegExp(`^## ${version.replaceAll(".", "\\.")}$`, "m"))
})
