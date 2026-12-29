import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { gzipSync } from "node:zlib"

const MAX_ARCHIVE_BYTES = 60_000
// All shipped JavaScript, compressed together. It has no comments; those are in src and in the type declarations.
// The archive also includes the README.
const MAX_CODE_BYTES = 46_000
const BASELINE_COMMIT = "c37d9e6"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const BASE_TMP = process.env.TMPDIR || tmpdir()

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
    encoding: "utf8",
    stdio: opts.stdio ?? "pipe",
  })
  if (res.error) throw res.error
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join("\n").trim()
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}\n${detail}`)
  }
  return res
}

function hasGitCommit(sha) {
  const res = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: ROOT,
    stdio: "pipe",
  })
  return res.status === 0
}

const workDir = mkdtempSync(join(BASE_TMP, "oam-consumer-"))
const packDir = join(workDir, "pack")
const consumerDir = join(workDir, "consumer")
const quickstartDir = join(workDir, "quickstart")
const oldDir = join(workDir, "old")
mkdirSync(packDir, { recursive: true })
mkdirSync(consumerDir, { recursive: true })
mkdirSync(quickstartDir, { recursive: true })
mkdirSync(oldDir, { recursive: true })

try {
  const tscBin = join(ROOT, "node_modules", ".bin", "tsc")
  assert.ok(existsSync(tscBin), `Local tsc not found at ${tscBin}`)

  // 1. The tracked build is the build of this source. Built in the work folder: a test can run this file while
  // other tests read dist, so nothing here writes to the checkout.
  const freshDir = join(workDir, "dist")
  // The same two passes as `npm run build`: one writes JavaScript without comments, one the type declarations with them.
  run(tscBin, ["--project", ROOT, "--outDir", freshDir, "--removeComments"])
  run(tscBin, ["--project", ROOT, "--outDir", freshDir, "--emitDeclarationOnly"])
  const built = readdirSync(freshDir).sort()
  assert.deepEqual(readdirSync(join(ROOT, "dist")).sort(), built, "dist has other files than a fresh build")
  for (const file of built) {
    assert.ok(
      readFileSync(join(ROOT, "dist", file)).equals(readFileSync(join(freshDir, file))),
      `dist/${file} is out of date. Run npm run build`,
    )
  }
  console.log(`build: ${built.length} files in dist equal a fresh build`)

  // 2. Pack the archive and check its size
  const packRes = run("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", packDir])
  const tarballName = packRes.stdout.trim().split(/\r?\n/).pop()
  assert.ok(tarballName, "npm pack did not print a tarball filename")
  const tarballPath = join(packDir, tarballName)
  const archiveBytes = statSync(tarballPath).size
  assert.ok(
    archiveBytes <= MAX_ARCHIVE_BYTES,
    `Packed archive is ${archiveBytes} bytes, over the limit of ${MAX_ARCHIVE_BYTES}`,
  )
  const code = built.filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(freshDir, file)))
  const codeBytes = gzipSync(Buffer.concat(code), { level: 9 }).length
  assert.ok(codeBytes <= MAX_CODE_BYTES, `The code is ${codeBytes} bytes compressed, over the limit of ${MAX_CODE_BYTES}`)
  console.log(`archive: ${tarballName}, ${archiveBytes} bytes (limit ${MAX_ARCHIVE_BYTES})`)
  console.log(`code: ${codeBytes} bytes compressed (limit ${MAX_CODE_BYTES})`)

  // 3. Install offline without scripts into an empty folder
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify({ name: "oam-consumer-0-1-0", private: true, type: "module" }, null, 2) + "\n",
  )
  run("npm", [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefix",
    consumerDir,
    tarballPath,
  ])

  const installedPkgDir = join(consumerDir, "node_modules", "@phil8-li", "open-answer-markdown")
  const installedPkg = JSON.parse(readFileSync(join(installedPkgDir, "package.json"), "utf8"))
  const runtimeDeps = Object.keys(installedPkg.dependencies ?? {})
  assert.equal(
    runtimeDeps.length,
    0,
    `Expected zero runtime dependencies, found: ${runtimeDeps.join(", ")}`,
  )
  console.log("dependencies: 0 runtime dependencies")

  // 4. Write a strict 0.1.0 TypeScript consumer using all 7 exports, ./schema/v1,
  //    AnswerBlockPatch, and an exhaustive switch over AnswerBlock with `never` default.
  const consumerSource = `import {
  ANSWER_BLOCK_SCHEMA_VERSION,
  answerBlockIsObject,
  applyAnswerBlockPatches,
  createAnswerMarkdownStream,
  parseAnswerChart,
  parseAnswerMarkdown,
  validateAnswerBlocks,
  type AnswerBlock,
  type AnswerBlockPatch,
} from "@phil8-li/open-answer-markdown"
import schemaV1 from "@phil8-li/open-answer-markdown/schema/v1" with { type: "json" }

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}

function describeBlock(block: AnswerBlock): string {
  switch (block.type) {
    case "p":
      return "p:" + block.runs.map((r) => r.text).join("")
    case "heading":
      return "h" + block.level
    case "list":
      return "list:" + block.items.length
    case "quote":
      return "quote"
    case "code":
      return "code:" + (block.lang ?? "")
    case "table":
      return "table:" + block.rows.length
    case "divider":
      return "divider"
    case "options":
      return "options:" + block.options.length
    case "insights":
      return "insights:" + block.items.length
    case "chart":
      return "chart:" + block.title
    case "tools":
      return "tools:" + block.items.length
    case "context":
      return "context:" + block.refs.length
    default: {
      const unreachable: never = block
      return unreachable
    }
  }
}

check(ANSWER_BLOCK_SCHEMA_VERSION === 1, "expected schema version 1")
check(schemaV1["x-schema-version"] === 1, "expected schema JSON v1")

const source = [
  "# Summary",
  "",
  "Revenue rose **12%**.",
  "",
  "- First",
  "- Second",
  "",
  "> Quoted note",
  "",
  "---",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "\`\`\`ts",
  "const x = 1",
  "\`\`\`",
  "",
  "\`\`\`options",
  "Go :: Proceed :: Recommended",
  "\`\`\`",
  "",
  "\`\`\`insights",
  "Growth :: +12% :: YoY",
  "\`\`\`",
  "",
  "\`\`\`tools",
  "search :: Q3",
  "\`\`\`",
  "",
  "\`\`\`context",
  "doc-1",
  "\`\`\`",
].join("\\n")

const parsed: AnswerBlock[] = parseAnswerMarkdown(source)
check(validateAnswerBlocks(parsed).valid, "parsed blocks must validate")
check(parsed.map(describeBlock).length >= 10, "expected >= 10 blocks")

const chart = parseAnswerChart(
  JSON.stringify({
    title: "Revenue",
    kind: "bar",
    labels: ["Q1", "Q2"],
    series: [{ label: "Actual", values: [10, 20] }],
  }),
)
check(chart !== null, "expected valid chart")
check(answerBlockIsObject(chart) === true, "chart must be an object block")
check(describeBlock(chart) === "chart:Revenue", "unexpected chart description")

const stream = createAnswerMarkdownStream({ streaming: true })
let replayed: AnswerBlock[] = []
for (let i = 0; i < source.length; i += 24) {
  const update = stream.append(source.slice(i, i + 24))
  const patches: readonly AnswerBlockPatch[] = update.patches
  replayed = applyAnswerBlockPatches(replayed, patches)
}
const finalFull = parseAnswerMarkdown(source, { streaming: true })
check(
  JSON.stringify(replayed) === JSON.stringify(finalFull),
  "replayed patches must match full parse",
)
check(validateAnswerBlocks(replayed).valid, "replayed blocks must validate")
console.log("consumer-0.1.0: all 7 exports, ./schema/v1, AnswerBlockPatch, and exhaustive switch passed")
`
  writeFileSync(join(consumerDir, "consumer.ts"), consumerSource)

  // 5. A program for the document API: all 13 new exports, ./schema/change-v1, a sender and a receiver.
  const documentSource = `import {
  ANSWER_CHANGE_VERSION,
  AnswerDocumentError,
  answerListDepths,
  answerSnapshotBlocks,
  applyAnswerChange,
  createAnswerDocument,
  emptyAnswerSnapshot,
  parseAnswerDocument,
  readAnswerContent,
  readAnswerInline,
  readTaskItem,
  reuseAnswerBlocks,
  validateAnswerBlocks,
  writeAnswerMarkdown,
  type AnswerChange,
  type AnswerChangeOp,
  type AnswerChangeOpV2,
  type AnswerChangeV2,
  type AnswerContent,
  type AnswerDocument,
  type AnswerDocumentOptions,
  type AnswerDocumentOptionsV2,
  type AnswerDocumentStats,
  type AnswerInline,
  type AnswerNode,
  type AnswerSnapshot,
} from "@phil8-li/open-answer-markdown"
import schema from "@phil8-li/open-answer-markdown/schema/change-v1" with { type: "json" }
import schemaV2 from "@phil8-li/open-answer-markdown/schema/change-v2" with { type: "json" }

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}

function count(op: AnswerChangeOp): number {
  switch (op.op) {
    case "splice": return op.nodes.length
    case "children": return op.add.length
    case "text": return op.add.length
    case "settle": return op.count
    default: { const unreachable: never = op; return unreachable }
  }
}

check(ANSWER_CHANGE_VERSION === 1 && typeof schema.$id === "string", "expected change schema v1")
const source = "> [!NOTE] Seen in [1]\\n\\n- [x] Ship\\n  - [ ] Check\\n\\nArea \\\\(a*b\\\\) and *more*\\n\\n\`\`\`context\\ndoc-1\\nother\\n\`\`\`"
const options: AnswerDocumentOptions = { acceptReference: (id) => id.startsWith("doc-") }
const sender: AnswerDocument = createAnswerDocument(options)
let view: AnswerSnapshot = emptyAnswerSnapshot
let work = 0
const receive = (change: AnswerChange) => {
  const wire: AnswerChange = JSON.parse(JSON.stringify(change))
  for (const op of wire.ops) work += count(op)
  view = applyAnswerChange(view, wire)
}
for (let i = 0; i < source.length; i += 5) receive(sender.append(source.slice(i, i + 5)))
receive(sender.finish())
const stats: AnswerDocumentStats = sender.stats()
check(work > 0 && stats.held === 0, "expected work and no held text")
check(JSON.stringify(view) === JSON.stringify(sender.snapshot()), "the view must equal the sender")
check(JSON.stringify(view.nodes) === JSON.stringify(parseAnswerDocument(source, options).nodes), "a restart must give the same nodes")
check(view.withheld === 1 && !JSON.stringify(view).includes("other"), "a rejected ID must stay hidden")
check(validateAnswerBlocks(answerSnapshotBlocks(view)).valid, "blocks must be valid for schema v1")

const nodes: readonly AnswerNode[] = view.nodes
const note: AnswerContent | null = readAnswerContent(nodes[0].block)
check(note?.kind === "callout" && note.tone === "note", "expected a callout")
const cited: AnswerInline[] = readAnswerInline(note.runs)
check(cited.some((part) => part.kind === "citation" && part.id === "1"), "expected citation 1")
const list = nodes[1].block
check(list.type === "list", "expected a list")
check(list.items.map((item) => readTaskItem(item)?.checked).join() === "true,false", "expected two tasks")
check(answerListDepths(nodes[1].marks!.map((mark) => mark.indent)).join() === "0,1", "expected two depths")
const area = nodes[2].block
check(area.type === "p" && readAnswerInline(area.runs).some((part) => part.kind === "math" && part.source === "a*b"), "expected a formula")
const again: AnswerSnapshot = reuseAnswerBlocks(view, parseAnswerDocument(writeAnswerMarkdown(nodes), options))
check(again.nodes.length === nodes.length && again.nodes.every((node, i) => node === nodes[i]), "expected the old nodes after a round trip")
const blocks = reuseAnswerBlocks(answerSnapshotBlocks(view), answerSnapshotBlocks(again))
check(writeAnswerMarkdown(blocks).startsWith("> [!NOTE] Seen in [1]\\n\\n- [x] Ship"), "expected the text of the blocks")
const edited = [...blocks]
edited[2] = { type: "p", runs: [{ text: "Area updated." }] }
const afterEdit = reuseAnswerBlocks(blocks, answerSnapshotBlocks(parseAnswerDocument(writeAnswerMarkdown(edited), options)))
check(afterEdit.length === blocks.length && afterEdit[0] === blocks[0] && afterEdit[1] === blocks[1] && afterEdit[2] !== blocks[2] && afterEdit[3] === blocks[3], "expected unchanged blocks to keep reference identity after an edit")
try {
  sender.append("more")
  check(false, "expected an error")
} catch (error) {
  check(error instanceof AnswerDocumentError && error.code === "finished", "expected the code finished")
}
console.log("consumer-0.2.0: all 13 new exports and ./schema/change-v1 passed")

// The same receiver with changes of version 2, and the same view as with version 1.
check(schemaV2["x-schema-version"] === 2, "expected change schema v2")
const newer: AnswerDocumentOptionsV2 = { acceptReference: options.acceptReference, changeVersion: 2 }
const [older, longRow]: [AnswerDocument, AnswerDocument<AnswerChangeV2>] = [createAnswerDocument({ changeVersion: 1 }), createAnswerDocument(newer)]
const tableAndList = "| a | b |\\n| --- | --- |\\n| 1 | " + "word ".repeat(200) + "|\\n\\n- " + "item ".repeat(200)
let views: AnswerSnapshot[] = [emptyAnswerSnapshot, emptyAnswerSnapshot]
const placedRows: AnswerChangeOpV2[] = []
const placedItems: AnswerChangeOpV2[] = []
for (const unit of tableAndList) {
  const change: AnswerChangeV2 = JSON.parse(JSON.stringify(longRow.append(unit)))
  for (const op of change.ops) {
    if ("row" in op) placedRows.push(op)
    if ("item" in op) placedItems.push(op)
  }
  views = [applyAnswerChange(views[0], older.append(unit)), applyAnswerChange(views[1], change)]
}
views = [
  applyAnswerChange(views[0], older.finish()),
  applyAnswerChange(views[1], JSON.parse(JSON.stringify(longRow.finish())) as AnswerChangeV2),
]
check(placedRows.length > 500 && placedItems.length > 500 && JSON.stringify(views[0]) === JSON.stringify(views[1]), "both versions must give the same view")
console.log("changes of version 2: AnswerChangeV2, AnswerDocumentOptionsV2 and ./schema/change-v2 passed")
`
  writeFileSync(join(consumerDir, "document.ts"), documentSource)

  run(
    tscBin,
    [
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--skipLibCheck",
      "false",
      "--resolveJsonModule",
      "--outDir",
      join(consumerDir, "out"),
      join(consumerDir, "consumer.ts"),
      join(consumerDir, "document.ts"),
    ],
    { cwd: consumerDir },
  )
  for (const file of ["consumer.js", "document.js"]) {
    console.log(run(process.execPath, [join(consumerDir, "out", file)], { cwd: consumerDir }).stdout.trim())
  }

  // 5b. Extract the first JavaScript Quick Start block verbatim from README.md, install the packed
  //     tarball into an empty temporary directory (offline, --ignore-scripts), run quickstart.mjs,
  //     and verify its stdout matches the expected output block right below it in README.md.
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  const readmeBlocks = [...readme.matchAll(/^(`{3,})(\w*)\n([\s\S]*?)^\1$/gm)].map((match) => ({
    language: match[2],
    text: match[3],
    start: match.index,
    end: match.index + match[0].length,
  }))
  const firstJsIndex = readmeBlocks.findIndex((block) => block.language === "js")
  assert.ok(firstJsIndex >= 0, "README.md has no JavaScript quick-start block")
  const quickstartCode = readmeBlocks[firstJsIndex].text
  const outputBlock = readmeBlocks[firstJsIndex + 1]
  assert.ok(
    outputBlock &&
      outputBlock.language === "text" &&
      /^\s*(?:[^\n]{0,80}:\s*)?$/.test(readme.slice(readmeBlocks[firstJsIndex].end, outputBlock.start)),
    "README.md must have an expected text output block immediately below its first JavaScript block",
  )
  run("npm", [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefix",
    quickstartDir,
    tarballPath,
  ])
  const quickstartFile = join(quickstartDir, "quickstart.mjs")
  writeFileSync(quickstartFile, quickstartCode)
  const quickstartOut = run(process.execPath, [quickstartFile], { cwd: quickstartDir }).stdout
  assert.equal(
    quickstartOut,
    outputBlock.text,
    "README.md verbatim quickstart.mjs output did not match the expected output block",
  )
  console.log("readme-quickstart: verbatim quickstart.mjs ran in an empty folder and matched README output")

  // 6. Old -> new -> old compatibility across all 139 fixtures + stored snapshot downgrade
  if (!hasGitCommit(BASELINE_COMMIT)) {
    console.log(`skipped: old-to-new-to-old check (commit ${BASELINE_COMMIT} is not in this git clone)`)
  } else {
    const archive = spawnSync("git", ["archive", BASELINE_COMMIT, "dist", "package.json"], {
      cwd: ROOT,
      maxBuffer: 32 * 1024 * 1024,
    })
    if (archive.status !== 0) {
      throw new Error(`git archive ${BASELINE_COMMIT} failed: ${archive.stderr?.toString("utf8")}`)
    }
    const untar = spawnSync("tar", ["-xf", "-", "-C", oldDir], {
      input: archive.stdout,
      stdio: ["pipe", "pipe", "pipe"],
    })
    if (untar.status !== 0) {
      throw new Error(`tar extract failed: ${untar.stderr?.toString("utf8")}`)
    }

    const oldApi = await import(pathToFileURL(join(oldDir, "dist", "index.js")).href)
    const newApi = await import(pathToFileURL(join(installedPkgDir, "dist", "index.js")).href)
    const fixtures = JSON.parse(
      readFileSync(join(ROOT, "Tests", "AnswerMarkdownTests", "cases.json"), "utf8"),
    )
    assert.equal(fixtures.length, 139)

    for (const { name, markdown, streaming } of fixtures) {
      const oldBlocks = oldApi.parseAnswerMarkdown(markdown, { streaming })
      const checkNew = newApi.validateAnswerBlocks(oldBlocks)
      assert.equal(
        checkNew.valid,
        true,
        `old->new validation failed on ${name}: ${JSON.stringify(checkNew.errors)}`,
      )

      const newBlocks = newApi.parseAnswerMarkdown(markdown, { streaming })
      const checkOld = oldApi.validateAnswerBlocks(newBlocks)
      assert.equal(
        checkOld.valid,
        true,
        `new->old validation failed on ${name}: ${JSON.stringify(checkOld.errors)}`,
      )
    }
    console.log(`old-new-old: ${fixtures.length}/${fixtures.length} fixtures validated in both directions`)

    // One side of a connection can be upgraded first: patches of each version build the sender's blocks in the other.
    for (const [sender, receiver] of [[oldApi, newApi], [newApi, oldApi]]) {
      for (const { name, markdown, streaming } of fixtures) {
        const stream = sender.createAnswerMarkdownStream({ streaming })
        const seen = []
        let update = stream.append("")
        for (let i = 0; i < markdown.length; i += 7) {
          update = stream.append(markdown.slice(i, i + 7))
          receiver.applyAnswerBlockPatches(seen, JSON.parse(JSON.stringify(update.patches)))
        }
        const [actual, expected] = [seen, update.blocks].map((blocks) => JSON.parse(JSON.stringify(blocks)))
        assert.deepEqual(actual, expected, `patches between versions failed on ${name}`)
      }
    }
    console.log(`patches: ${fixtures.length}/${fixtures.length} streams replayed by the other version, both ways`)

    for (const { name, markdown } of fixtures) {
      const stored = JSON.parse(JSON.stringify(newApi.parseAnswerDocument(markdown)))
      const checkOld = oldApi.validateAnswerBlocks(newApi.answerSnapshotBlocks(stored))
      assert.equal(
        checkOld.valid,
        true,
        `snapshot downgrade validation failed on ${name}: ${JSON.stringify(checkOld.errors)}`,
      )
    }
    console.log(
      `snapshot-downgrade: ${fixtures.length}/${fixtures.length} stored document snapshots accepted by 0.1.0`,
    )
  }
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
