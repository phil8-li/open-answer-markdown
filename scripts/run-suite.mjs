import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const NODE = process.execPath
const SUITES = [
  "smoke",
  "regression",
  "integration",
  "performance",
  "stress",
  "soak",
  "compatibility",
]

function runStep(cmd, args, extraEnv = {}) {
  const envPrefix = Object.entries(extraEnv)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ")
  const display = `${envPrefix ? envPrefix + " " : ""}${cmd === NODE ? "node" : cmd} ${args.join(" ")}`
  console.log(`$ ${display}`)
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  })
  if (res.error) {
    console.error(res.error.message)
    process.exit(1)
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

function listTestFiles() {
  return readdirSync(ROOT)
    .filter((f) => /^test.*\.mjs$/.test(f))
    .sort()
}

function probeSwiftTest() {
  const version = spawnSync("swift", ["--version"], { cwd: ROOT, encoding: "utf8" })
  if (version.error || version.status !== 0) {
    return { ok: false, reason: "swift toolchain is not installed" }
  }
  const probe = spawnSync("swift", ["test", "list"], { cwd: ROOT, encoding: "utf8" })
  if (probe.error || probe.status !== 0) {
    const rawLine = (probe.stderr || probe.stdout || "swift test list failed")
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0 && !l.startsWith("warning:"))
    const summary = rawLine ? rawLine.replace(/\s*\(compiled with:.*$/, "").slice(0, 120) : `exit ${probe.status}`
    return { ok: false, reason: `swift test cannot run in this environment (${summary})` }
  }
  return { ok: true }
}

const [suite, ...extraArgs] = process.argv.slice(2)
if (!suite || !SUITES.includes(suite)) {
  console.error(`Usage: node scripts/run-suite.mjs <${SUITES.join("|")}>`)
  process.exit(1)
}

switch (suite) {
  case "smoke":
    runStep("npm", ["run", "typecheck"])
    runStep("npm", ["run", "build"])
    runStep(NODE, ["--test", "test.mjs"])
    break

  case "regression":
    runStep("npm", ["run", "build"])
    runStep(NODE, ["--test", ...listTestFiles()])
    break

  case "integration":
    runStep(NODE, ["scripts/check-consumer.mjs"])
    break

  case "performance":
    runStep("npm", ["run", "build"])
    runStep(NODE, ["bench.mjs"])
    runStep(NODE, ["scripts/bench-active.mjs"])
    break

  case "stress":
    runStep("npm", ["run", "build"])
    runStep(NODE, ["--test", "test-corpus.mjs"], { CORPUS_EACH: "25000" })
    break

  case "soak":
    runStep("npm", ["run", "build"])
    runStep(NODE, ["scripts/soak.mjs", ...(extraArgs.length > 0 ? extraArgs : ["--minutes", "10"])])
    break

  case "compatibility": {
    runStep(NODE, ["scripts/check-consumer.mjs"])
    const swiftProbe = probeSwiftTest()
    if (!swiftProbe.ok) {
      console.log(`skipped: Swift parity and document corpora (${swiftProbe.reason})`)
      break
    }
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "oam-compat-"))
    try {
      const parityPath = join(dir, "parity.json")
      runStep(NODE, ["scripts/generate-corpus.mjs", "--parity", "--each", "3000", "--out", parityPath])
      runStep("swift", ["test", "--filter", "testGeneratedCorpus"], {
        ANSWER_MARKDOWN_CORPUS: parityPath,
      })

      if (existsSync(join(ROOT, "dist", "answer-document.js"))) {
        const docPath = join(dir, "document-corpus.json")
        runStep(NODE, [
          "scripts/generate-document-corpus.mjs",
          "--count",
          "10000",
          "--out",
          docPath,
        ])
        runStep("swift", ["test", "--filter", "testDocumentCorpus"], {
          ANSWER_DOCUMENT_CORPUS: docPath,
        })
      } else {
        console.log("skipped: Swift document parity corpus (needs the document API)")
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    break
  }
}
