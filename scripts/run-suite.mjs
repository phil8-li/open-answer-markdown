import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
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

class StepFailure extends Error {
  constructor(code) {
    super(`Step exited with code ${code}`)
    this.exitCode = code
  }
}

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
    throw new StepFailure(1)
  }
  if (res.status !== 0) {
    throw new StepFailure(res.status ?? 1)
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
  // Probe a minimal standalone package that does not depend on this repository,
  // so compile/manifest errors in this package fail instead of skipping.
  const probeDir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "oam-swift-probe-"))
  try {
    writeFileSync(
      join(probeDir, "Package.swift"),
      '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Probe")\n',
    )
    const probe = spawnSync("swift", ["package", "dump-package", "--package-path", probeDir], {
      cwd: probeDir,
      env: { ...process.env, TMPDIR: probeDir },
      encoding: "utf8",
    })
    if (probe.status !== 0) {
      const combined = `${probe.stderr || ""}\n${probe.stdout || ""}`
      const blocked =
        probe.signal === "SIGKILL" ||
        probe.status === 137 ||
        /Missing or empty JSON output from manifest compilation|Killed: 9|cannot execute|Operation not permitted/i.test(
          combined,
        )
      if (blocked) {
        return {
          ok: false,
          reason: "built Swift programs cannot start in this environment",
        }
      }
    }
    return { ok: true }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}

const [suite, ...extraArgs] = process.argv.slice(2)
if (!suite || !SUITES.includes(suite)) {
  console.error(`Usage: node scripts/run-suite.mjs <${SUITES.join("|")}>`)
  process.exit(1)
}

try {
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
        const parityEach = process.env.CORPUS_EACH || "3000"
        runStep(NODE, ["scripts/generate-corpus.mjs", "--parity", "--each", parityEach, "--out", parityPath])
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
} catch (err) {
  if (err instanceof StepFailure) {
    process.exit(err.exitCode)
  }
  throw err
}
