import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const MAX_ARCHIVE_BYTES = 60 * 1024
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
const oldDir = join(workDir, "old")
mkdirSync(packDir, { recursive: true })
mkdirSync(consumerDir, { recursive: true })
mkdirSync(oldDir, { recursive: true })

try {
  // 1. Pack archive and verify size <= 60 kB
  const packRes = run("npm", ["pack", "--silent", "--pack-destination", packDir])
  const tarballName = packRes.stdout.trim().split(/\r?\n/).pop()
  assert.ok(tarballName, "npm pack did not print a tarball filename")
  const tarballPath = join(packDir, tarballName)
  const archiveBytes = statSync(tarballPath).size
  assert.ok(
    archiveBytes <= MAX_ARCHIVE_BYTES,
    `Packed archive is ${archiveBytes} bytes (> ${MAX_ARCHIVE_BYTES} bytes / 60 kB limit)`,
  )
  console.log(`archive: ${tarballName} (${archiveBytes} bytes, ${(archiveBytes / 1024).toFixed(2)} kB <= 60 kB)`)

  // 2. Install offline without scripts into an empty folder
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

  // 3. Write a strict 0.1.0 TypeScript consumer using all 7 exports, ./schema/v1,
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

  const tscBin = join(ROOT, "node_modules", ".bin", "tsc")
  assert.ok(existsSync(tscBin), `Local tsc not found at ${tscBin}`)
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
    ],
    { cwd: consumerDir },
  )
  const runConsumer = run(process.execPath, [join(consumerDir, "out", "consumer.js")], {
    cwd: consumerDir,
  })
  console.log(runConsumer.stdout.trim())

  // 4. Old -> new -> old compatibility across all 139 fixtures + stored snapshot downgrade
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

    if (
      typeof newApi.parseAnswerDocument === "function" &&
      typeof newApi.answerSnapshotBlocks === "function"
    ) {
      for (const { name, markdown } of fixtures) {
        const snapshot = newApi.parseAnswerDocument(markdown)
        const stored = JSON.parse(JSON.stringify(snapshot))
        const downgraded = newApi.answerSnapshotBlocks(stored)
        const checkOld = oldApi.validateAnswerBlocks(downgraded)
        assert.equal(
          checkOld.valid,
          true,
          `snapshot downgrade validation failed on ${name}: ${JSON.stringify(checkOld.errors)}`,
        )
      }
      console.log(
        `snapshot-downgrade: ${fixtures.length}/${fixtures.length} stored document snapshots accepted by 0.1.0`,
      )
    } else {
      console.log(
        "skipped: stored document snapshot downgrade (parseAnswerDocument / answerSnapshotBlocks not exported yet)",
      )
    }
  }
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
