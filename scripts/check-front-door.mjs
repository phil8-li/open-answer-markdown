// Front-door check: installs the package from the README install address into an empty folder,
// runs the verbatim README quick start, and checks every README promise and shared fixture against it.
//
// Usage:
//   node scripts/check-front-door.mjs [--source | --from-git | --package <path>] [--pin <40-hex>] [--readme <path>] [--allow-pending]
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseInstallPins } from "../site/set-install-pin.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const BASE_TMP = process.env.TMPDIR || tmpdir()
const PKG_NAME = "@phil8-li/open-answer-markdown"
const SHA_RE = /^[0-9a-f]{40}$/

const plain = (value) => JSON.parse(JSON.stringify(value))
const sameJson = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b))

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
    encoding: "utf8",
    stdio: opts.stdio ?? "pipe",
    maxBuffer: 32 * 1024 * 1024,
  })
  if (res.error) throw res.error
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join("\n").trim()
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}\n${detail}`)
  }
  return res
}

function getGitHead() {
  const res = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: "pipe" })
  if (res.status !== 0) return null
  const sha = res.stdout.trim()
  return SHA_RE.test(sha) ? sha : null
}

function getCurrentBranch(hasCustomReadme) {
  if (!hasCustomReadme && process.env.GITHUB_REF === "refs/heads/main") return "main"
  if (process.env.FRONT_DOOR_BRANCH) return process.env.FRONT_DOOR_BRANCH
  if (process.env.GITHUB_REF) return process.env.GITHUB_REF.replace(/^refs\/heads\//, "")
  if (process.env.GITHUB_REF_NAME) return process.env.GITHUB_REF_NAME
  const res = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: "pipe" })
  return res.status === 0 ? res.stdout.trim() : ""
}

function hasGitCommit(sha) {
  const res = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: ROOT, stdio: "pipe" })
  return res.status === 0
}

function parseCli(argv) {
  const opts = {
    sourceMode: null,
    packagePath: null,
    pinOverride: null,
    readmePath: null,
    allowPending: false,
  }
  const setSourceMode = (mode) => {
    if (opts.sourceMode && opts.sourceMode !== mode) {
      throw new Error(`Conflicting source modes: --${opts.sourceMode} and --${mode}`)
    }
    opts.sourceMode = mode
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--source") {
      setSourceMode("source")
    } else if (arg === "--from-git") {
      setSourceMode("git")
    } else if (arg === "--allow-pending") {
      opts.allowPending = true
    } else if (arg === "--package") {
      const value = argv[++i]
      if (!value) throw new Error("--package requires a path argument")
      setSourceMode("package")
      opts.packagePath = resolve(value)
    } else if (arg === "--pin") {
      const value = argv[++i]
      if (!value || !SHA_RE.test(value)) {
        throw new Error(`--pin requires a 40-character lowercase hex commit SHA, got: ${value ?? "(missing)"}`)
      }
      opts.pinOverride = value
    } else if (arg === "--readme") {
      const value = argv[++i]
      if (!value) throw new Error("--readme requires a file path argument")
      opts.readmePath = resolve(value)
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-front-door.mjs [--source | --from-git | --package <path>] [--pin <40-hex>] [--readme <path>] [--allow-pending]",
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!opts.sourceMode) {
    const envSource = process.env.FRONT_DOOR_SOURCE
    if (!envSource || envSource === "network") {
      opts.sourceMode = "network"
    } else if (envSource === "git") {
      opts.sourceMode = "git"
    } else if (envSource === "source" || envSource === "head") {
      opts.sourceMode = "source"
    } else {
      throw new Error(`Invalid FRONT_DOOR_SOURCE value: ${envSource} (expected network, git, or source)`)
    }
  }
  return opts
}

/** Parse fenced code blocks, install command, quick start, tables, bullets, imports, options, and identifiers from README.md. */
export function parseReadme(readmeText) {
  const { pin } = parseInstallPins(readmeText)
  const blocks = [...readmeText.matchAll(/^(`{3,})(\w*)\n([\s\S]*?)^\1$/gm)].map((match) => ({
    language: match[2],
    text: match[3],
    start: match.index,
    end: match.index + match[0].length,
  }))

  // 1. Exact `npm install https://codeload...` line inside a `sh` block
  const installMatches = []
  const otherNpmInstalls = []
  for (const block of blocks) {
    if (block.language !== "sh") continue
    for (const rawLine of block.text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line.startsWith("npm install ")) continue
      const m = /^npm install (https:\/\/codeload\.github\.com\/[^\s"'`;&|$<>]+\/tar\.gz\/([0-9a-f]{40}))$/.exec(line)
      if (m) {
        installMatches.push({ line, url: m[1], sha: m[2] })
      } else {
        otherNpmInstalls.push(line)
      }
    }
  }
  if (installMatches.length !== 1) {
    throw new Error(
      `README.md must contain exactly one "npm install https://codeload.github.com/.../tar.gz/<40-hex>" line in a sh block, found ${installMatches.length}`,
    )
  }
  if (otherNpmInstalls.length > 0) {
    throw new Error(`README.md has unexpected npm install line(s): ${otherNpmInstalls.join("; ")}`)
  }
  const { line: installCommand, url: installUrl, sha: installSha } = installMatches[0]
  if (installSha !== pin) {
    throw new Error(`README.md npm install pin (${installSha}) does not match Swift revision pin (${pin})`)
  }

  // 2. First JS quick-start block and the text output block directly below it
  const firstJsIndex = blocks.findIndex((b) => b.language === "js")
  if (firstJsIndex < 0) throw new Error("README.md has no JavaScript quick-start block")
  const quickstartBlock = blocks[firstJsIndex]
  const outputBlock = blocks[firstJsIndex + 1]
  if (
    !outputBlock ||
    outputBlock.language !== "text" ||
    !/^\s*(?:[^\n]{0,80}:\s*)?$/.test(readmeText.slice(quickstartBlock.end, outputBlock.start))
  ) {
    throw new Error("README.md must have an expected text output block immediately below its first JavaScript block")
  }

  // 3. Prose text with fenced blocks removed (for inline code, tables, and headings)
  const prose = blocks.reduceRight((text, { start, end }) => text.slice(0, start) + text.slice(end), readmeText)

  // 4. Rows of the "It does" table
  const itDoesRows = []
  const lines = prose.split(/\r?\n/)
  const tableHeaderIdx = lines.findIndex((line) => /^\|\s*It does\s*\|/.test(line))
  if (tableHeaderIdx < 0) throw new Error('README.md has no "| It does |" table')
  for (let i = tableHeaderIdx + 2; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line.startsWith("|")) break
    const cells = line.split("|").slice(1, -1)
    if (cells.length >= 1 && cells[0].trim()) {
      itDoesRows.push(cells[0].trim())
    }
  }
  if (itDoesRows.length === 0) throw new Error('README.md "| It does |" table has no rows')

  // 5. Bullets of "## The ideas"
  const ideasHeadingIdx = prose.search(/^## The ideas\s*$/m)
  if (ideasHeadingIdx < 0) throw new Error('README.md has no "## The ideas" section')
  const afterIdeas = prose.slice(ideasHeadingIdx).replace(/^## The ideas\s*\n/, "")
  const nextHeadingOffset = afterIdeas.search(/^## /m)
  const ideasBody = nextHeadingOffset >= 0 ? afterIdeas.slice(0, nextHeadingOffset) : afterIdeas
  const ideaBullets = []
  for (const match of ideasBody.matchAll(/^- (.+)$/gm)) {
    const raw = match[1].trim()
    const titled = /^\*\*([^*]+?)\.?\*\*/.exec(raw)
    ideaBullets.push({ title: titled ? titled[1].trim() : raw, raw })
  }
  if (ideaBullets.length === 0) throw new Error('README.md "## The ideas" section has no bullets')

  // 6. JS imports from the package across all `js` code blocks
  const importedNames = new Set()
  const jsCodeChunks = blocks.filter((b) => b.language === "js").map((b) => b.text)
  for (const code of jsCodeChunks) {
    for (const m of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']@phil8-li\/open-answer-markdown["']/g)) {
      for (const part of m[1].split(",")) {
        const cleaned = part.trim().replace(/^type\s+/, "")
        if (!cleaned) continue
        const original = cleaned.split(/\s+as\s+/)[0].trim()
        if (original) importedNames.add(original)
      }
    }
  }

  // 7. Inline code spans in prose (Swift & sh blocks already stripped) + JS code blocks
  const inlineCodeSpans = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim())
  const inlineOptions = []
  const proseMemberReferences = []
  const seenProseMembers = new Set()
  const proseCallIdentifiers = []
  const seenProseCalls = new Set()
  const proseBareIdentifiers = new Set()

  const isNonApiInlineSpan = (span) =>
    /^v?\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.]+)?$/.test(span) ||
    /^@[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)?$/.test(span) ||
    /^[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|d\.ts|json|md|swift|sh|yml|yaml|txt|tgz|gz|plist)$/.test(span) ||
    /^https?:\/\//.test(span) ||
    /^(?:npm|npx|node|swift|git|cd|xcodebuild|xcrun)\s+/.test(span)

  for (const span of inlineCodeSpans) {
    const optMatch = /^([A-Za-z_]\w*)\s*:\s*([^,\s}]+)$/.exec(span)
    if (optMatch) {
      inlineOptions.push({ key: optMatch[1], value: optMatch[2], raw: `${optMatch[1]}: ${optMatch[2]}` })
      continue
    }
    if (isNonApiInlineSpan(span)) continue

    const chainMatch = /^([A-Za-z_]\w*)((?:\.[A-Za-z_]\w*(?:\([^()]*\))?)+)$/.exec(span)
    if (chainMatch) {
      const root = chainMatch[1]
      const tail = chainMatch[2]
      let segmentIdx = 0
      for (const seg of tail.matchAll(/\.([A-Za-z_]\w*)(\([^()]*\))?/g)) {
        const member = seg[1]
        const isCall = Boolean(seg[2])
        // First segment on `answer` or `stream` is checked directly against those runtime instances below.
        const isDirectKnownTarget = segmentIdx === 0 && (root === "answer" || root === "stream")
        if (!isDirectKnownTarget) {
          const refKey = `${span}|${segmentIdx}|${member}|${isCall}`
          if (!seenProseMembers.has(refKey)) {
            seenProseMembers.add(refKey)
            proseMemberReferences.push({ target: root, member, isCall, raw: span })
          }
        }
        segmentIdx++
      }
      continue
    }

    const callMatch = /^([A-Za-z_]\w*)\([^()]*\)$/.exec(span)
    if (callMatch) {
      const name = callMatch[1]
      if (!seenProseCalls.has(span)) {
        seenProseCalls.add(span)
        proseCallIdentifiers.push({ name, raw: span })
      }
      continue
    }

    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(span)) {
      proseBareIdentifiers.add(span)
    }
  }

  const mentionedIdentifiers = new Set()
  const memberReferences = []
  const seenMemberRefs = new Set()
  for (const text of [...inlineCodeSpans, ...jsCodeChunks]) {
    for (const m of text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) {
      mentionedIdentifiers.add(m[0])
    }
    for (const m of text.matchAll(/\b(answer|stream)\.([A-Za-z_][A-Za-z0-9_]*)(\s*\()?/g)) {
      const target = m[1]
      const member = m[2]
      const isCall = Boolean(m[3])
      const key = `${target}.${member}${isCall ? "()" : ""}`
      if (seenMemberRefs.has(key)) continue
      seenMemberRefs.add(key)
      memberReferences.push({ target, member, isCall, raw: key })
    }
  }

  return {
    pin,
    installCommand,
    installUrl,
    quickstartCode: quickstartBlock.text,
    expectedOutput: outputBlock.text,
    itDoesRows,
    ideaBullets,
    importedNames: [...importedNames].sort(),
    inlineOptions,
    mentionedIdentifiers: [...mentionedIdentifiers].sort(),
    memberReferences,
    proseMemberReferences,
    proseCallIdentifiers,
    proseBareIdentifiers: [...proseBareIdentifiers].sort(),
  }
}

function getDtsSurface(pkgDir) {
  const types = new Set()
  const methods = new Set()
  const properties = new Set()
  const literals = new Set()
  const distDir = join(pkgDir, "dist")
  if (!existsSync(distDir)) return { types, methods, properties, literals }
  for (const file of readdirSync(distDir)) {
    if (!file.endsWith(".d.ts") || /engine|shape|index/.test(file)) continue
    const raw = readFileSync(join(distDir, file), "utf8")
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
    for (const [, name] of stripped.matchAll(/^export (?:type|interface) (\w+)/gm)) {
      types.add(name)
    }
    for (const [, name] of stripped.matchAll(/^\s+(?:readonly\s+)?([A-Za-z_]\w*)\s*\??\s*\(/gm)) {
      methods.add(name)
    }
    for (const [, name] of stripped.matchAll(/^\s+(?:readonly\s+)?([A-Za-z_]\w*)\s*\??\s*:\s*\(/gm)) {
      methods.add(name)
    }
    for (const [, name] of stripped.matchAll(/^\s+(?:readonly\s+)?([A-Za-z_]\w*)\s*\??\s*:/gm)) {
      properties.add(name)
    }
    const withoutImports = stripped
      .replace(/^import\s+[^\n]+$/gm, "")
      .replace(/import\([^)]*\)/g, "")
    for (const [, lit] of withoutImports.matchAll(/"([A-Za-z_][A-Za-z0-9_-]*)"/g)) {
      literals.add(lit)
    }
  }
  return { types, methods, properties, literals }
}

function collectRuntimeMembers(api) {
  const methods = new Set()
  const properties = new Set()
  const inspectObj = (obj) => {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return
    for (const key of Object.keys(obj)) {
      if (key in Object.prototype || key in Function.prototype) continue
      if (typeof obj[key] === "function") methods.add(key)
      else properties.add(key)
    }
  }
  try {
    if (typeof api.createAnswerDocument === "function") {
      const doc = api.createAnswerDocument()
      inspectObj(doc)
      inspectObj(doc.stats?.())
      const ch = doc.append("# A")
      inspectObj(ch)
      const snap = doc.snapshot()
      inspectObj(snap)
      inspectObj(snap?.nodes?.[0])
    }
    if (typeof api.createAnswerMarkdownStream === "function") {
      inspectObj(api.createAnswerMarkdownStream())
    }
  } catch {
    // Ignore runtime probe errors here; dedicated probes report broken APIs.
  }
  return { methods, properties }
}

// Short documented allowlist of non-API local variable names that appear in README prose inline code.
const PROSE_CALLABLE_VAR_ALLOWLIST = new Set(["stream"])
const PROSE_IDENTIFIER_ALLOWLIST = new Set([])

function getSwiftPublicNames() {
  const names = new Set()
  const pkgPath = join(ROOT, "Package.swift")
  if (existsSync(pkgPath)) {
    const pkgText = readFileSync(pkgPath, "utf8")
    for (const [, name] of pkgText.matchAll(/\bname:\s*"(\w+)"/g)) names.add(name)
  }
  const swiftDir = join(ROOT, "Sources", "AnswerMarkdown")
  if (existsSync(swiftDir)) {
    for (const file of readdirSync(swiftDir)) {
      if (!file.endsWith(".swift")) continue
      const text = readFileSync(join(swiftDir, file), "utf8")
      for (const [, name] of text.matchAll(/^public (?:struct|enum|func|let) (\w+)/gm)) {
        names.add(name)
      }
    }
  }
  return names
}

// Probes for every inline `key: value` option or property mentioned in README.md.
const OPTION_PROBES = new Map([
  [
    "changeVersion: 2",
    (api) => {
      const v1 = api.createAnswerDocument({ changeVersion: 1 })
      const v2 = api.createAnswerDocument({ changeVersion: 2 })
      const sample = "| A | B |\n| --- | --- |\n| 1 | " + "word ".repeat(60) + "|\n\n- " + "item ".repeat(60)
      let view1 = api.emptyAnswerSnapshot
      let view2 = api.emptyAnswerSnapshot
      let rowOps = 0
      let itemOps = 0
      for (const ch of sample) {
        const c1 = JSON.parse(JSON.stringify(v1.append(ch)))
        const c2 = JSON.parse(JSON.stringify(v2.append(ch)))
        assert.equal(c2.v, 2, "changeVersion: 2 must emit v: 2 changes")
        for (const op of c2.ops) {
          if ("row" in op) rowOps++
          if ("item" in op) itemOps++
        }
        view1 = api.applyAnswerChange(view1, c1)
        view2 = api.applyAnswerChange(view2, c2)
      }
      view1 = api.applyAnswerChange(view1, JSON.parse(JSON.stringify(v1.finish())))
      view2 = api.applyAnswerChange(view2, JSON.parse(JSON.stringify(v2.finish())))
      assert.ok(rowOps > 50, `changeVersion: 2 must emit incremental table row ops, got ${rowOps}`)
      assert.ok(itemOps > 50, `changeVersion: 2 must emit incremental list item ops, got ${itemOps}`)
      assert.deepEqual(plain(view2), plain(view1), "changeVersion: 2 snapshot must equal version 1")
    },
  ],
  [
    "settled: true",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("# Heading\n\nBody")
      const snap1 = doc.snapshot()
      assert.equal(snap1.nodes[0]?.settled, true, "first block must settle once the next block starts")
      assert.equal(snap1.nodes[1]?.settled, false, "open tail block must not be settled before finish")
      const settledBefore = plain(snap1.nodes[0])
      doc.append(" more text")
      const snap2 = doc.snapshot()
      assert.deepEqual(plain(snap2.nodes[0]), settledBefore, "settled node must not change on later append")
      doc.finish()
      assert.ok(doc.snapshot().nodes.every((n) => n.settled === true), "all nodes must be settled after finish()")
    },
  ],
])

// Probes for every row in the README "| It does |" table.
const IT_DOES_PROBES = new Map([
  [
    "Reads headings, lists, tables, quotes, code, formulas and inline marks",
    (api) => {
      const md = [
        "# Heading",
        "",
        "- One",
        "- Two",
        "",
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "> Quote",
        "",
        "```js",
        "const x = 1",
        "```",
        "",
        "$$",
        "a + b",
        "$$",
        "",
        "**bold** *italic* `code` [link](https://example.com) \\(x*y\\) https://example.com/a",
      ].join("\n")
      const { nodes } = api.parseAnswerDocument(md)
      const types = nodes.map((n) => n.block.type)
      assert.deepEqual(types, ["heading", "list", "table", "quote", "code", "code", "p"])
      const mathBlock = api.readAnswerContent(nodes[5].block)
      assert.equal(mathBlock?.kind, "math", "formula block must read as math")
      const pRuns = nodes[6].block.runs
      assert.ok(pRuns.some((r) => r.bold && r.text === "bold"), "missing bold inline mark")
      assert.ok(pRuns.some((r) => r.italic && r.text === "italic"), "missing italic inline mark")
      assert.ok(pRuns.some((r) => r.code && r.text === "code"), "missing code inline mark")
      assert.ok(pRuns.some((r) => r.href === "https://example.com"), "missing link inline mark")
      assert.ok(pRuns.some((r) => r.href === "https://example.com/a"), "missing bare address link")
      assert.ok(
        api.readAnswerInline(pRuns).some((part) => part.kind === "math" && part.source === "x*y"),
        "missing inline formula",
      )
    },
  ],
  [
    "Reads fences for charts, options, insights, tools and references as data",
    (api) => {
      const md = [
        "```chart",
        JSON.stringify({ title: "Rain", kind: "bar", labels: ["Mon"], series: [{ label: "mm", values: [3] }] }),
        "```",
        "",
        "```options",
        "Go :: Proceed :: Fast",
        "```",
        "",
        "```insights",
        "Growth :: +12% :: YoY",
        "```",
        "",
        "```tools",
        "search :: Q3",
        "```",
        "",
        "```context",
        "doc-1",
        "```",
      ].join("\n")
      const { nodes } = api.parseAnswerDocument(md)
      assert.deepEqual(
        nodes.map((n) => n.block.type),
        ["chart", "options", "insights", "tools", "context"],
      )
      assert.equal(nodes[0].block.title, "Rain")
      assert.equal(nodes[1].block.options.length, 1)
      assert.equal(nodes[2].block.items.length, 1)
      assert.equal(nodes[3].block.items.length, 1)
      assert.deepEqual(nodes[4].block.refs, ["doc-1"])
    },
  ],
  [
    "Gives each block a key, and says when it is final",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("# A")
      const s1 = doc.snapshot()
      assert.equal(s1.nodes.length, 1)
      const k0 = s1.nodes[0].key
      assert.ok(typeof k0 === "string" || typeof k0 === "number")
      assert.equal(s1.nodes[0].settled, false)
      doc.append("\n\nBody")
      const s2 = doc.snapshot()
      assert.equal(s2.nodes[0].key, k0, "key must stay stable across updates")
      assert.equal(s2.nodes[0].settled, true, "completed block must report settled: true")
      assert.equal(s2.nodes[1].settled, false)
      doc.finish()
      assert.ok(doc.snapshot().nodes.every((n) => n.settled === true))
    },
  ],
  [
    "Sends a change to another process that has no parser",
    (api) => {
      const doc = api.createAnswerDocument()
      let view = api.emptyAnswerSnapshot
      for (const delta of ["# Plan\n\n- A", "\n- B\n\nDone"]) {
        const wire = JSON.parse(JSON.stringify(doc.append(delta)))
        view = api.applyAnswerChange(view, wire)
      }
      view = api.applyAnswerChange(view, JSON.parse(JSON.stringify(doc.finish())))
      assert.deepEqual(plain(view), plain(doc.snapshot()))
    },
  ],
])

// Probes for every bullet in README "## The ideas".
const THE_IDEAS_PROBES = new Map([
  [
    "Document",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("# Hello")
      doc.append(" world")
      doc.finish()
      assert.equal(doc.snapshot().finished, true)
      assert.throws(
        () => doc.append("extra"),
        (err) => err instanceof api.AnswerDocumentError && err.code === "finished",
      )
      doc.sync("# Edited\n\nBody")
      assert.equal(doc.snapshot().finished, false, "sync() reopens a finished document")
      doc.finish()
      assert.equal(doc.snapshot().nodes[0].block.runs[0].text, "Edited")
    },
  ],
  [
    "Node",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("First")
      const key = doc.snapshot().nodes[0].key
      doc.append(" second")
      doc.append(" third")
      assert.equal(doc.snapshot().nodes[0].key, key, "node key must stay constant while block grows")
      assert.equal(doc.snapshot().nodes[0].block.runs[0].text, "First second third")
    },
  ],
  [
    "Settled",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("# Title\n\n**Note")
      const s1 = doc.snapshot()
      assert.equal(s1.nodes[0].settled, true)
      const firstBlock = plain(s1.nodes[0])
      assert.equal(s1.nodes[1].settled, false)
      assert.equal(s1.nodes[1].block.type, "p")
      doc.append("**")
      doc.finish()
      const s2 = doc.snapshot()
      assert.deepEqual(plain(s2.nodes[0]), firstBlock, "settled node changed after later append")
      assert.equal(s2.nodes[1].block.type, "heading", "unsettled node may change type before settling")
    },
  ],
  [
    "Held text",
    (api) => {
      const doc = api.createAnswerDocument()
      doc.append("| Day | Rain |\n")
      assert.equal(doc.snapshot().nodes.length, 0, "table header without separator must be held")
      assert.ok(doc.stats().held > 0, "stats().held must report held characters")
      doc.append("| --- | --- |\n| Mon | 3 mm |")
      assert.equal(doc.snapshot().nodes.length, 1)
      assert.equal(doc.snapshot().nodes[0].block.type, "table")
      const unfinished = api.createAnswerDocument()
      unfinished.append("| Day | Rain |")
      assert.equal(unfinished.snapshot().nodes.length, 0)
      unfinished.finish()
      assert.equal(unfinished.snapshot().nodes.length, 1, "finish() must flush held text")
    },
  ],
  [
    "Change",
    (api) => {
      const doc = api.createAnswerDocument()
      const c1 = doc.append("# One\n\n")
      const c2 = doc.append("Two")
      const c3 = doc.finish()
      assert.equal(c1.from, 0)
      assert.equal(c1.to, 1)
      assert.equal(c2.from, 1)
      assert.equal(c2.to, 2)
      let view = api.applyAnswerChange(api.emptyAnswerSnapshot, c1)
      const afterRepeat = api.applyAnswerChange(view, c1)
      assert.deepEqual(plain(afterRepeat), plain(view), "repeated change must be a no-op")
      assert.throws(
        () => api.applyAnswerChange(view, c3),
        (err) => err instanceof api.AnswerDocumentError && err.code === "gap",
      )
      view = api.applyAnswerChange(view, c2)
      view = api.applyAnswerChange(view, c3)
      assert.deepEqual(plain(view), plain(doc.snapshot()))
    },
  ],
  [
    "Block",
    (api) => {
      const md = [
        "> [!NOTE] See [1] and \\(a+b\\)",
        "",
        "```diff",
        "+added",
        "-removed",
        "```",
        "",
        "Paragraph one",
        "",
        "Paragraph two",
      ].join("\n")
      const snap = api.parseAnswerDocument(md)
      const callout = api.readAnswerContent(snap.nodes[0].block)
      assert.equal(callout?.kind, "callout")
      assert.equal(callout?.tone, "note")
      const inlines = api.readAnswerInline(callout.runs)
      assert.ok(inlines.some((p) => p.kind === "citation" && p.id === "1"), "readAnswerInline must find citation")
      assert.ok(inlines.some((p) => p.kind === "math" && p.source === "a+b"), "readAnswerInline must find math")
      const diff = api.readAnswerContent(snap.nodes[1].block)
      assert.equal(diff?.kind, "diff")
      const blocks = api.answerSnapshotBlocks(snap)
      const edited = [...blocks]
      edited[2] = { type: "p", runs: [{ text: "Paragraph edited" }] }
      const written = api.writeAnswerMarkdown(edited)
      const reparsed = api.answerSnapshotBlocks(api.parseAnswerDocument(written))
      const reused = api.reuseAnswerBlocks(blocks, reparsed)
      assert.equal(reused[0], blocks[0], "unchanged block 0 must keep object identity")
      assert.equal(reused[1], blocks[1], "unchanged block 1 must keep object identity")
      assert.notEqual(reused[2], blocks[2], "edited block 2 must be replaced")
      assert.equal(reused[3], blocks[3], "unchanged block 3 must keep object identity")
    },
  ],
])

function runExtraReadmeProbes(api, failures) {
  // 0.1.0 stream API promised in README ("There is also a stream that returns only blocks...")
  try {
    const stream = api.createAnswerMarkdownStream({ streaming: true })
    stream("# Hello")
    const fullBlocks = stream("# Hello\n\nWorld")
    assert.deepEqual(plain(fullBlocks), plain(api.parseAnswerMarkdown("# Hello\n\nWorld", { streaming: true })))
    const deltaStream = api.createAnswerMarkdownStream({ streaming: true })
    deltaStream.append("# Hello")
    const deltaBlocks = deltaStream.append("\n\nWorld").blocks
    assert.deepEqual(plain(deltaBlocks), plain(fullBlocks))
  } catch (err) {
    failures.push(`probe(0.1.0-stream): ${err.message}`)
  }

  // Limits: maxChars option ("unless you set another limit")
  try {
    const limited = api.createAnswerDocument({ maxChars: 5 })
    assert.throws(
      () => limited.append("123456"),
      (err) => err instanceof api.AnswerDocumentError && err.code === "limit",
    )
  } catch (err) {
    failures.push(`probe(maxChars): ${err.message}`)
  }

  // Limits: legacyFences option ("Version 0.2.0 closes code fences by another rule than 0.1.0 ... keep the old rule")
  try {
    const fenceSample = "````markdown\n```js\nlet a = 1\n```\n````\nAfter"
    const v2Blocks = api.parseAnswerMarkdown(fenceSample)
    const legacyBlocks = api.parseAnswerMarkdown(fenceSample, { legacyFences: true })
    assert.equal(v2Blocks.length, 2, "0.2.0 fence rule must hold shorter inner fence")
    assert.equal(legacyBlocks.length, 4, "legacyFences: true must keep 0.1.0 fence rule")
  } catch (err) {
    failures.push(`probe(legacyFences): ${err.message}`)
  }
}

function checkSharedFixtures(installedApi, headApi, failures) {
  const fixturesDir = join(ROOT, "Tests", "AnswerMarkdownTests")

  // 1. syntax-extended-cases.json (197 cases)
  const syntaxCases = JSON.parse(readFileSync(join(fixturesDir, "syntax-extended-cases.json"), "utf8"))
  let syntaxFailed = 0
  for (const entry of syntaxCases) {
    const streaming = Boolean(entry.streaming)
    const errs = []
    try {
      const docBlocks = streaming
        ? (() => {
            const doc = installedApi.createAnswerDocument()
            doc.append(entry.markdown)
            return installedApi.answerSnapshotBlocks(doc.snapshot())
          })()
        : installedApi.answerSnapshotBlocks(installedApi.parseAnswerDocument(entry.markdown))
      if (!sameJson(docBlocks, entry.blocks)) {
        errs.push("doc blocks mismatch")
      }
      if (entry.beforeFinish !== undefined) {
        const live = installedApi.createAnswerDocument()
        for (const ch of entry.markdown) live.append(ch)
        if (!sameJson(installedApi.answerSnapshotBlocks(live.snapshot()), entry.beforeFinish)) {
          errs.push("beforeFinish mismatch")
        }
        live.finish()
        if (!sameJson(installedApi.answerSnapshotBlocks(live.snapshot()), entry.blocks)) {
          errs.push("afterFinish mismatch")
        }
      }
      if (!entry.documentOnly) {
        const mdBlocks = installedApi.parseAnswerMarkdown(entry.markdown, { extendedMarkdown: true, streaming })
        if (!sameJson(mdBlocks, entry.blocks)) {
          errs.push("extendedMarkdown mismatch")
        }
        const stream = installedApi.createAnswerMarkdownStream({ extendedMarkdown: true, streaming })
        let update = { blocks: [] }
        let prefix = ""
        for (const ch of entry.markdown) {
          update = stream.append(ch)
          prefix += ch
          if (entry.noLiveLink) {
            const expectedPrefix = installedApi.parseAnswerMarkdown(prefix, { extendedMarkdown: true, streaming })
            if (!sameJson(update.blocks, expectedPrefix)) {
              errs.push(`noLiveLink mismatch at ${prefix.length}`)
              break
            }
          }
        }
        if (!sameJson(update.blocks, entry.blocks)) {
          errs.push("extendedStream mismatch")
        }
      }
      if (entry.legacyBlocks) {
        const actualDefault = installedApi.parseAnswerMarkdown(entry.markdown, { streaming })
        if (!sameJson(actualDefault, entry.legacyBlocks)) {
          errs.push("legacy default mismatch")
        }
        const actualLegacyFences = installedApi.parseAnswerMarkdown(entry.markdown, {
          streaming,
          extendedMarkdown: true,
          legacyFences: true,
        })
        if (!sameJson(actualLegacyFences, entry.legacyBlocks)) {
          errs.push("legacyFences mismatch")
        }
      }
    } catch (err) {
      errs.push(`threw: ${err.message}`)
    }
    if (errs.length > 0) {
      syntaxFailed++
      failures.push(`syntax-extended-cases/${entry.name}: ${errs.join(", ")}`)
    }
  }

  // 2. cut-cases.json (25 cases)
  const cutCases = JSON.parse(readFileSync(join(fixturesDir, "cut-cases.json"), "utf8"))
  const longPrefix = "word ".repeat(120)
  let cutFailed = 0
  for (const { name, text, types } of cutCases) {
    const full = longPrefix + text
    let mismatch = null
    try {
      const headFinal = plain(headApi.parseAnswerDocument(full).nodes)
      for (const size of [1, 2, 3, 7, 16, 64]) {
        const instDoc = installedApi.createAnswerDocument()
        const headDoc = headApi.createAnswerDocument()
        const instStream = installedApi.createAnswerMarkdownStream({ streaming: true, extendedMarkdown: true })
        for (let at = 0, next = longPrefix.length - 9; at < full.length; at = next, next += size) {
          const delta = full.slice(at, next)
          const shown = full.slice(0, next)
          instDoc.append(delta)
          headDoc.append(delta)
          if (!sameJson(instDoc.snapshot().nodes, headDoc.snapshot().nodes)) {
            mismatch = `doc diverged from HEAD at offset ${next} (piece ${size})`
            break
          }
          const streamOut = instStream.append(delta).blocks
          const headStreamOut = headApi.parseAnswerMarkdown(shown, { streaming: true, extendedMarkdown: true })
          if (!sameJson(streamOut, headStreamOut)) {
            mismatch = `stream diverged from HEAD at offset ${next} (piece ${size})`
            break
          }
        }
        if (mismatch) break
        instDoc.finish()
        if (!sameJson(instDoc.snapshot().nodes, headFinal)) {
          mismatch = `finished doc diverged from HEAD (piece ${size})`
          break
        }
        const gotTypes = instDoc.snapshot().nodes.map((n) => n.block.type)
        if (!sameJson(gotTypes, types)) {
          mismatch = `types expected=${JSON.stringify(types)} actual=${JSON.stringify(gotTypes)}`
          break
        }
      }
    } catch (err) {
      mismatch = `threw: ${err.message}`
    }
    if (mismatch) {
      cutFailed++
      failures.push(`cut-cases/${name}: ${mismatch}`)
    }
  }

  // 3. write-cases.json (60 cases)
  const writeCases = JSON.parse(readFileSync(join(fixturesDir, "write-cases.json"), "utf8"))
  const withoutFacts = ({ settled, block, marks }) => plain({ settled, block, marks })
  let writeFailed = 0
  for (const { name, markdown, written } of writeCases) {
    try {
      const { nodes } = installedApi.parseAnswerDocument(markdown)
      const headNodes = headApi.parseAnswerDocument(markdown).nodes
      const actual = installedApi.writeAnswerMarkdown(nodes)
      const actualFromHead = installedApi.writeAnswerMarkdown(headNodes)
      if (actual !== written) {
        writeFailed++
        failures.push(`write-cases/${name}: expected ${JSON.stringify(written)}, got ${JSON.stringify(actual)}`)
      } else if (!sameJson(nodes.map(withoutFacts), headNodes.map(withoutFacts))) {
        writeFailed++
        failures.push(`write-cases/${name}: parsed nodes diverged from HEAD`)
      } else if (actualFromHead !== written) {
        writeFailed++
        failures.push(
          `write-cases/${name}: writeAnswerMarkdown(headNodes) expected ${JSON.stringify(written)}, got ${JSON.stringify(actualFromHead)}`,
        )
      } else {
        const reparsed = installedApi.parseAnswerDocument(actual).nodes
        if (!sameJson(reparsed.map(withoutFacts), nodes.map(withoutFacts))) {
          writeFailed++
          failures.push(`write-cases/${name}: round-trip parse diverged`)
        }
      }
    } catch (err) {
      writeFailed++
      failures.push(`write-cases/${name}: threw ${err.message}`)
    }
  }

  return {
    syntaxTotal: syntaxCases.length,
    syntaxFailed,
    cutTotal: cutCases.length,
    cutFailed,
    writeTotal: writeCases.length,
    writeFailed,
  }
}

async function main() {
  const cli = parseCli(process.argv.slice(2))
  const readmePath = cli.readmePath ?? join(ROOT, "README.md")
  const branch = getCurrentBranch(Boolean(cli.readmePath))

  if (cli.allowPending && branch === "main") {
    console.error("front-door: --allow-pending is not allowed on main")
    process.exit(1)
  }

  // Step 1: Parse README.md and validate install pins via set-install-pin.mjs --check
  run(process.execPath, [join(ROOT, "site", "set-install-pin.mjs"), "--check", readmePath])
  const readmeText = readFileSync(readmePath, "utf8")
  const parsed = parseReadme(readmeText)
  const effectivePin = cli.pinOverride ?? parsed.pin
  const effectiveUrl = parsed.installUrl.replace(parsed.pin, effectivePin)
  const headSha = getGitHead()

  console.log(
    `front-door: mode=${cli.sourceMode} readmePin=${parsed.pin}` +
      (cli.pinOverride ? ` overridePin=${effectivePin}` : "") +
      (headSha ? ` head=${headSha.slice(0, 7)}` : ""),
  )

  // Step 2 & 3: Create an empty temp folder with {"private":true} before npm install
  const workDir = mkdtempSync(join(BASE_TMP, "oam-front-door-"))
  const installDir = join(workDir, "app")
  const packDir = join(workDir, "pack")
  mkdirSync(installDir, { recursive: true })
  mkdirSync(packDir, { recursive: true })

  try {
    writeFileSync(join(installDir, "package.json"), '{"private":true}\n')

    if (cli.sourceMode === "source") {
      const packRes = run("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", packDir])
      const tarballName = packRes.stdout.trim().split(/\r?\n/).pop()
      assert.ok(tarballName, "npm pack did not print a tarball filename")
      const tarballPath = join(packDir, tarballName)
      run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", tarballPath], {
        cwd: installDir,
      })
    } else if (cli.sourceMode === "git") {
      if (!hasGitCommit(effectivePin)) {
        throw new Error(`Pinned commit ${effectivePin} is not present in local git history`)
      }
      const archivePath = join(packDir, `pin-${effectivePin.slice(0, 7)}.tar.gz`)
      run("git", [
        "archive",
        "--format=tar.gz",
        `--prefix=open-answer-markdown-${effectivePin}/`,
        "-o",
        archivePath,
        effectivePin,
      ])
      run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", archivePath], {
        cwd: installDir,
      })
    } else if (cli.sourceMode === "package") {
      const st = statSync(cli.packagePath)
      let tarballPath = cli.packagePath
      if (st.isDirectory()) {
        tarballPath = join(packDir, "local-package.tar.gz")
        run("tar", ["-czf", tarballPath, "--exclude=node_modules", "--exclude=.git", "-C", cli.packagePath, "."])
      }
      run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", tarballPath], {
        cwd: installDir,
      })
    } else {
      // Default mode: literal README codeload URL, without running install scripts
      run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", effectiveUrl], {
        cwd: installDir,
      })
    }

    const installedPkgDir = join(installDir, "node_modules", "@phil8-li", "open-answer-markdown")
    const installedPkgJsonPath = join(installedPkgDir, "package.json")
    assert.ok(
      existsSync(installedPkgJsonPath),
      `Installed package not found at ${installedPkgJsonPath} (npm did not install into the isolated directory)`,
    )
    const installedPkg = JSON.parse(readFileSync(installedPkgJsonPath, "utf8"))
    const runtimeDeps = Object.keys(installedPkg.dependencies ?? {})
    assert.equal(runtimeDeps.length, 0, `Expected zero runtime dependencies, found: ${runtimeDeps.join(", ")}`)

    // Step 4: Run verbatim README quickstart.mjs and compare stdout strictly (always required, even with --allow-pending)
    const quickstartFile = join(installDir, "quickstart.mjs")
    writeFileSync(quickstartFile, parsed.quickstartCode)
    const quickstartRes = run(process.execPath, [quickstartFile], { cwd: installDir })
    if (quickstartRes.stdout !== parsed.expectedOutput) {
      console.error("front-door: quickstart.mjs output mismatch")
      console.error("--- expected (README.md) ---")
      console.error(parsed.expectedOutput)
      console.error("--- actual (quickstart.mjs) ---")
      console.error(quickstartRes.stdout)
      process.exitCode = 1
      return
    }
    console.log("front-door: quickstart.mjs ran in isolated folder and matched README output verbatim")

    // Step 5: Compare README promises, exports, options, probes, and HEAD shared fixtures against the installed package
    const installedApi = await import(pathToFileURL(join(installedPkgDir, "dist", "index.js")).href)
    const headApi = await import(pathToFileURL(join(ROOT, "dist", "index.js")).href)
    const headDts = getDtsSurface(ROOT)
    const installedDts = getDtsSurface(installedPkgDir)
    const headTypes = headDts.types
    const swiftNames = getSwiftPublicNames()
    const headRuntime = collectRuntimeMembers(headApi)
    const installedRuntime = collectRuntimeMembers(installedApi)

    const headKnownMethods = new Set([...headRuntime.methods, ...headDts.methods])
    const installedKnownMethods = new Set([...installedRuntime.methods, ...installedDts.methods])
    const headKnownMembers = new Set([
      ...headKnownMethods,
      ...headRuntime.properties,
      ...headDts.properties,
    ])
    const installedKnownMembers = new Set([
      ...installedKnownMethods,
      ...installedRuntime.properties,
      ...installedDts.properties,
    ])
    const headKnownIdentifiers = new Set([
      ...Object.keys(headApi),
      ...headDts.types,
      ...headKnownMembers,
      ...headDts.literals,
      ...swiftNames,
    ])
    const installedKnownIdentifiers = new Set([
      ...Object.keys(installedApi),
      ...installedDts.types,
      ...installedKnownMembers,
      ...installedDts.literals,
      ...swiftNames,
    ])

    // Structural failures are defects in the README / probe table on HEAD and are NEVER excused by --allow-pending.
    const structuralFailures = []
    // Parity failures reflect gaps between the installed package and README/HEAD promises.
    const parityFailures = []

    // 5a. Exports: imported names, HEAD exports mentioned in README, and package-named symbols in README
    const checkedExports = new Set()
    for (const name of parsed.importedNames) {
      checkedExports.add(name)
      if (!Object.hasOwn(installedApi, name)) {
        parityFailures.push(`missing-export (README import): ${name}`)
      }
    }
    for (const name of parsed.mentionedIdentifiers) {
      if (Object.hasOwn(headApi, name)) {
        checkedExports.add(name)
        if (!Object.hasOwn(installedApi, name)) {
          parityFailures.push(`missing-export (README code): ${name}`)
        } else if (typeof installedApi[name] !== typeof headApi[name]) {
          parityFailures.push(
            `export-type-mismatch (${name}): expected ${typeof headApi[name]}, got ${typeof installedApi[name]}`,
          )
        }
      } else if (
        /^(?:ANSWER_|[a-z]+Answer[A-Z]\w*|Answer[A-Z]\w*|readTaskItem)$/.test(name) &&
        !headTypes.has(name) &&
        !swiftNames.has(name) &&
        !checkedExports.has(name)
      ) {
        checkedExports.add(name)
        if (!Object.hasOwn(installedApi, name)) {
          parityFailures.push(`missing-export (unshipped README symbol): ${name}`)
        }
      }
    }
    // Check subpath schema exports declared in HEAD package.json
    const headPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
    for (const [subpath, target] of Object.entries(headPkg.exports ?? {})) {
      if (subpath === "." || typeof target !== "string") continue
      const instTarget = installedPkg.exports?.[subpath]
      if (!instTarget || !existsSync(join(installedPkgDir, instTarget))) {
        parityFailures.push(`missing-subpath-export: ${subpath}`)
      }
    }

    // Check `answer.<name>` and `stream.<name>` member references against real instances
    if (parsed.memberReferences.length > 0) {
      const realAnswer =
        typeof installedApi.createAnswerDocument === "function" ? installedApi.createAnswerDocument() : null
      const realStream =
        typeof installedApi.createAnswerMarkdownStream === "function"
          ? installedApi.createAnswerMarkdownStream()
          : null
      for (const ref of parsed.memberReferences) {
        const instance = ref.target === "answer" ? realAnswer : realStream
        const hasMember =
          instance !== null &&
          !(ref.member in Object.prototype) &&
          !(ref.member in Function.prototype) &&
          ref.member in instance &&
          instance[ref.member] !== undefined
        if (!hasMember) {
          parityFailures.push(`missing-member (README code): ${ref.raw}`)
        } else if (ref.isCall && typeof instance[ref.member] !== "function") {
          parityFailures.push(`member-not-callable (README code): ${ref.raw}`)
        }
      }
    }

    // Check any other prose inline-code member references (e.g. `doc.rewind()`, `answer.snapshot().nodes`)
    for (const ref of parsed.proseMemberReferences) {
      if (ref.isCall) {
        if (!installedKnownMethods.has(ref.member)) {
          const target = headKnownMethods.has(ref.member) ? parityFailures : structuralFailures
          target.push(`missing-member (README prose): ${ref.raw}`)
        }
      } else if (!installedKnownMembers.has(ref.member)) {
        const target = headKnownMembers.has(ref.member) ? parityFailures : structuralFailures
        target.push(`missing-member (README prose): ${ref.raw}`)
      }
    }

    // Check standalone prose inline-code calls (e.g. `createAnswerDocument()`, `append(delta)`, `rewind()`)
    for (const call of parsed.proseCallIdentifiers) {
      if (checkedExports.has(call.name) || PROSE_CALLABLE_VAR_ALLOWLIST.has(call.name)) continue
      const existsInInstalled =
        typeof installedApi[call.name] === "function" || installedKnownMethods.has(call.name)
      if (!existsInInstalled) {
        const existsInHead = typeof headApi[call.name] === "function" || headKnownMethods.has(call.name)
        const target = existsInHead ? parityFailures : structuralFailures
        target.push(`unknown-call (README prose): ${call.raw}`)
      }
    }

    // Check bare inline-code identifiers in README prose (e.g. bare option names like `keepComments`)
    for (const name of parsed.proseBareIdentifiers) {
      if (checkedExports.has(name) || PROSE_IDENTIFIER_ALLOWLIST.has(name)) continue
      if (!installedKnownIdentifiers.has(name)) {
        const target = headKnownIdentifiers.has(name) ? parityFailures : structuralFailures
        target.push(`unknown-identifier (README prose): ${name}`)
      }
    }

    // 5b. Options mentioned in README (`key: value` inline code spans)
    for (const opt of parsed.inlineOptions) {
      const probe = OPTION_PROBES.get(opt.raw)
      if (!probe) {
        structuralFailures.push(`unprobed-option: README inline code "${opt.raw}" has no probe in check-front-door.mjs`)
        continue
      }
      try {
        probe(installedApi)
      } catch (err) {
        parityFailures.push(`option-probe(${opt.raw}): ${err.message}`)
      }
    }

    // 5c. "It does" table rows and "## The ideas" bullets
    for (const row of parsed.itDoesRows) {
      const probe = IT_DOES_PROBES.get(row)
      if (!probe) {
        structuralFailures.push(`unprobed-it-does-row: "${row}" has no probe in check-front-door.mjs`)
        continue
      }
      try {
        probe(installedApi)
      } catch (err) {
        parityFailures.push(`it-does-probe("${row}"): ${err.message}`)
      }
    }

    for (const bullet of parsed.ideaBullets) {
      const probe = THE_IDEAS_PROBES.get(bullet.title)
      if (!probe) {
        structuralFailures.push(`unprobed-idea-bullet: "${bullet.title}" has no probe in check-front-door.mjs`)
        continue
      }
      try {
        probe(installedApi)
      } catch (err) {
        parityFailures.push(`idea-probe("${bullet.title}"): ${err.message}`)
      }
    }

    runExtraReadmeProbes(installedApi, parityFailures)

    // 5d. Shared fixture parity against HEAD (syntax-extended, cut, write)
    const counts = checkSharedFixtures(installedApi, headApi, parityFailures)
    console.log(
      `front-door: checked ${checkedExports.size} README symbol(s), ${parsed.inlineOptions.length} option(s), ` +
        `${parsed.itDoesRows.length} "It does" row(s), ${parsed.ideaBullets.length} "The ideas" bullet(s), ` +
        `syntax=${counts.syntaxTotal - counts.syntaxFailed}/${counts.syntaxTotal}, ` +
        `cut=${counts.cutTotal - counts.cutFailed}/${counts.cutTotal}, ` +
        `write=${counts.writeTotal - counts.writeFailed}/${counts.writeTotal}`,
    )

    // Step 6: Report and decide exit code
    if (structuralFailures.length > 0) {
      console.error(`front-door: FAIL (${structuralFailures.length} README/probe structural failure(s)):`)
      for (const item of structuralFailures) console.error(`  - ${item}`)
      if (parityFailures.length > 0) {
        console.error(`front-door: plus ${parityFailures.length} parity failure(s):`)
        for (const item of parityFailures) console.error(`  - ${item}`)
      }
      process.exitCode = 1
      return
    }

    if (parityFailures.length > 0) {
      const isBehindHead =
        (cli.sourceMode === "network" || cli.sourceMode === "git") && headSha !== null && effectivePin !== headSha
      if (cli.allowPending && isBehindHead) {
        console.log(
          `PENDING PIN: README pin ${effectivePin} is behind HEAD ${headSha} ` +
            `(${parityFailures.length} parity difference(s): ` +
            `syntax=${counts.syntaxFailed}/${counts.syntaxTotal}, ` +
            `cut=${counts.cutFailed}/${counts.cutTotal}, ` +
            `write=${counts.writeFailed}/${counts.writeTotal})`,
        )
        for (const item of parityFailures) console.log(`  - ${item}`)
        process.exitCode = 0
        return
      }
      console.error(`front-door: FAIL (${parityFailures.length} parity failure(s)):`)
      for (const item of parityFailures) console.error(`  - ${item}`)
      process.exitCode = 1
      return
    }

    console.log("front-door: PASS")
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function isEntrypoint(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl)
  }
}

if (isEntrypoint(import.meta.url)) {
  main().catch((err) => {
    console.error(`front-door: FAIL — ${err?.message ?? err}`)
    process.exit(1)
  })
}
