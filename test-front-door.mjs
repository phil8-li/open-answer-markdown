// Offline tests for the front-door check: verifies that missing exports, wrong quick-start output,
// unprobed README rows/bullets/options, broken options, stale pins, and --allow-pending rules all behave strictly.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(ROOT, "scripts", "check-front-door.mjs")
const README_TEXT = readFileSync(join(ROOT, "README.md"), "utf8")
const BASE_TMP = process.env.TMPDIR || tmpdir()
const STALE_PIN = "666eae76ecb3a16266d2d9ea317bb3e80054547c"

const FIXTURES_DIR = join(ROOT, "Tests", "AnswerMarkdownTests")
const SYNTAX_TOTAL = JSON.parse(readFileSync(join(FIXTURES_DIR, "syntax-extended-cases.json"), "utf8")).length
const CUT_TOTAL = JSON.parse(readFileSync(join(FIXTURES_DIR, "cut-cases.json"), "utf8")).length
const WRITE_TOTAL = JSON.parse(readFileSync(join(FIXTURES_DIR, "write-cases.json"), "utf8")).length

function runCheck(args, extraEnv = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 32 * 1024 * 1024,
  })
  if (res.error) throw res.error
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, output: `${res.stdout}\n${res.stderr}` }
}

function hasGitCommit(sha) {
  const res = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: ROOT, stdio: "pipe" })
  return res.status === 0
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(BASE_TMP, "oam-fd-test-"))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function makeFakePackage(dir, mutate) {
  const pkgDir = join(dir, "fake-pkg")
  mkdirSync(pkgDir, { recursive: true })
  cpSync(join(ROOT, "package.json"), join(pkgDir, "package.json"))
  cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true })
  cpSync(join(ROOT, "schema"), join(pkgDir, "schema"), { recursive: true })
  mutate(pkgDir)
  return pkgDir
}

function writeTempReadme(dir, name, text) {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}

test("front-door: --source passes on the current README and packed HEAD", () => {
  const res = runCheck(["--source"])
  assert.equal(res.status, 0, res.output)
  assert.match(res.stdout, /quickstart\.mjs ran in isolated folder and matched README output verbatim/)
  assert.match(
    res.stdout,
    new RegExp(`syntax=${SYNTAX_TOTAL}/${SYNTAX_TOTAL}, cut=${CUT_TOTAL}/${CUT_TOTAL}, write=${WRITE_TOTAL}/${WRITE_TOTAL}`),
  )
  assert.match(res.stdout, /front-door: PASS/)
})

test("front-door: rejects mismatched npm and Swift install pins in README", () => {
  withTempDir((dir) => {
    const mismatched = README_TEXT.replace(
      /revision: "[0-9a-f]{40}"/,
      'revision: "0000000000000000000000000000000000000000"',
    )
    const readme = writeTempReadme(dir, "README.md", mismatched)
    const res = runCheck(["--source", "--readme", readme])
    assert.notEqual(res.status, 0, "expected mismatched pins to fail")
    assert.match(res.output, /same 40-char commit/i)
  })
})

test("front-door: rejects README missing the expected text output block", () => {
  withTempDir((dir) => {
    const withoutOutput = README_TEXT.replace(/```text\n[\s\S]*?```\n/, "")
    const readme = writeTempReadme(dir, "README.md", withoutOutput)
    const res = runCheck(["--source", "--readme", readme])
    assert.notEqual(res.status, 0, "expected missing output block to fail")
    assert.match(res.output, /expected text output block/i)
  })
})

test("front-door: rejects README whose quick-start stdout differs from the expected text block", () => {
  withTempDir((dir) => {
    const wrongOutput = README_TEXT.replace("revision 6: 0 heading, 12 list, 27 table", "revision 6: WRONG")
    const readme = writeTempReadme(dir, "README.md", wrongOutput)
    const res = runCheck(["--source", "--readme", readme])
    assert.notEqual(res.status, 0, "expected wrong quickstart output to fail")
    assert.match(res.output, /quickstart\.mjs output mismatch/)
  })
})

test("front-door: rejects a package missing an export mentioned in README", () => {
  withTempDir((dir) => {
    const pkgDir = makeFakePackage(dir, (root) => {
      const indexPath = join(root, "dist", "index.js")
      const before = readFileSync(indexPath, "utf8")
      const after = before.replace(/export \{ writeAnswerMarkdown \} from "\.\/write-markdown\.js";?\r?\n?/, "")
      assert.notEqual(after, before, "expected to remove writeAnswerMarkdown export from fake dist/index.js")
      writeFileSync(indexPath, after)
    })
    const res = runCheck(["--package", pkgDir])
    assert.notEqual(res.status, 0, "expected missing export to fail")
    assert.match(res.output, /missing-export.*writeAnswerMarkdown/)
  })
})

test("front-door: rejects a README with an unshipped symbol or unprobed option", () => {
  withTempDir((dir) => {
    const withUnshipped = README_TEXT.replace(
      "It still works.",
      "It still works. See `streamAnswerPhantom` for details.",
    )
    const readme1 = writeTempReadme(dir, "README-symbol.md", withUnshipped)
    const res1 = runCheck(["--source", "--readme", readme1])
    assert.notEqual(res1.status, 0, "expected unshipped README symbol to fail")
    assert.match(res1.output, /missing-export.*streamAnswerPhantom/)

    const withUnknownOption = README_TEXT.replace(
      "It still works.",
      "It still works. Pass `strictTables: true` when needed.",
    )
    const readme2 = writeTempReadme(dir, "README-option.md", withUnknownOption)
    const res2 = runCheck(["--source", "--readme", readme2])
    assert.notEqual(res2.status, 0, "expected unprobed option to fail")
    assert.match(res2.output, /unprobed-option.*strictTables: true/)

    const withFakeAnswerMethod = README_TEXT.replace(
      "It still works.",
      "It still works. Use `answer.rewind()` to go back.",
    )
    const readme3 = writeTempReadme(dir, "README-answer-method.md", withFakeAnswerMethod)
    const res3 = runCheck(["--source", "--readme", readme3])
    assert.notEqual(res3.status, 0, "expected nonexistent answer.<name> method to fail")
    assert.match(res3.output, /missing-member.*answer\.rewind\(\)/)

    const withFakeStreamMethod = README_TEXT.replace(
      "It still works.",
      "It still works. Use `stream.rewind()` to go back.",
    )
    const readme4 = writeTempReadme(dir, "README-stream-method.md", withFakeStreamMethod)
    const res4 = runCheck(["--source", "--readme", readme4])
    assert.notEqual(res4.status, 0, "expected nonexistent stream.<name> method to fail")
    assert.match(res4.output, /missing-member.*stream\.rewind\(\)/)

    const withBareOptionAndDocMethod = README_TEXT.replace(
      "It still works.",
      "It still works. Set the option `keepComments` to keep comments. Call `doc.rewind()`.",
    )
    const readme5 = writeTempReadme(dir, "README-bare-option-doc-method.md", withBareOptionAndDocMethod)
    const res5 = runCheck(["--source", "--readme", readme5])
    assert.notEqual(res5.status, 0, "expected bare unknown option and doc.rewind() to fail")
    assert.match(res5.output, /unknown-identifier.*keepComments/)
    assert.match(res5.output, /missing-member.*doc\.rewind\(\)/)
  })
})

test("front-door: rejects a README adding an unprobed row in 'It does' or bullet in 'The ideas'", () => {
  withTempDir((dir) => {
    const withExtraRow = README_TEXT.replace(
      "| Sends a change to another process that has no parser | Check links, authorize documents or run tools. Your app does. |",
      "| Sends a change to another process that has no parser | Check links, authorize documents or run tools. Your app does. |\n| Formats spreadsheets directly | Draw charts |",
    )
    const readme1 = writeTempReadme(dir, "README-row.md", withExtraRow)
    const res1 = runCheck(["--source", "--readme", readme1])
    assert.notEqual(res1.status, 0, "expected unprobed 'It does' row to fail")
    assert.match(res1.output, /unprobed-it-does-row.*Formats spreadsheets directly/)

    const withExtraBullet = README_TEXT.replace(
      "## The ideas\n\n",
      "## The ideas\n\n- **Magic.** An undocumented idea without a probe.\n",
    )
    const readme2 = writeTempReadme(dir, "README-idea.md", withExtraBullet)
    const res2 = runCheck(["--source", "--readme", readme2])
    assert.notEqual(res2.status, 0, "expected unprobed 'The ideas' bullet to fail")
    assert.match(res2.output, /unprobed-idea-bullet.*Magic/)
  })
})

test("front-door: rejects a package where changeVersion: 2 has no effect", () => {
  withTempDir((dir) => {
    const pkgDir = makeFakePackage(dir, (root) => {
      const docPath = join(root, "dist", "answer-document.js")
      const before = readFileSync(docPath, "utf8")
      const after = before.replace(
        "const { changeVersion = ANSWER_CHANGE_VERSION } = options;",
        "const changeVersion = ANSWER_CHANGE_VERSION;",
      )
      assert.notEqual(after, before, "expected to patch changeVersion in fake dist/answer-document.js")
      writeFileSync(docPath, after)
    })
    const res = runCheck(["--package", pkgDir])
    assert.notEqual(res.status, 0, "expected broken changeVersion: 2 to fail")
    assert.match(res.output, /option-probe\(changeVersion: 2\)/)
  })
})

test("front-door: refuses --allow-pending on main", () => {
  withTempDir((dir) => {
    const readme = writeTempReadme(dir, "README.md", README_TEXT)
    const res = runCheck(["--source", "--readme", readme, "--allow-pending"], {
      FRONT_DOOR_BRANCH: "main",
    })
    assert.notEqual(res.status, 0, "expected --allow-pending to fail on main")
    assert.match(res.output, /--allow-pending is not allowed on main/)
  })
})

test("front-door: strict mode fails on stale pin 666eae7, and --allow-pending reports PENDING PIN on a feature branch", (t) => {
  if (!hasGitCommit(STALE_PIN)) {
    t.skip(`commit ${STALE_PIN} is not in this git clone`)
    return
  }
  withTempDir((dir) => {
    const pinnedReadme = README_TEXT.replace(
      /(codeload\.github\.com\/phil8-li\/open-answer-markdown\/tar\.gz\/|open-answer-markdown\.git", revision: ")[0-9a-f]{40}/g,
      `$1${STALE_PIN}`,
    )
    const readme = writeTempReadme(dir, "README-stale.md", pinnedReadme)

    // 1. Strict mode must fail with parity differences against HEAD
    const strictRes = runCheck(["--from-git", "--readme", readme])
    assert.notEqual(strictRes.status, 0, "expected strict mode to fail on stale pin 666eae7")
    const summaryMatch = /syntax=(\d+)\/(\d+), cut=(\d+)\/(\d+), write=(\d+)\/(\d+)/.exec(strictRes.stdout)
    assert.ok(summaryMatch, `expected fixture summary in stdout:\n${strictRes.stdout}`)
    const [syntaxPass, syntaxTotal, cutPass, cutTotal, writePass, writeTotal] = summaryMatch.slice(1).map(Number)
    assert.equal(syntaxTotal, SYNTAX_TOTAL)
    assert.equal(cutTotal, CUT_TOTAL)
    assert.equal(writeTotal, WRITE_TOTAL)
    assert.ok(syntaxPass < syntaxTotal, `expected syntax failures on stale pin, got ${syntaxPass}/${syntaxTotal}`)
    assert.ok(cutPass < cutTotal, `expected cut failures on stale pin, got ${cutPass}/${cutTotal}`)
    assert.ok(writePass < writeTotal, `expected write failures on stale pin, got ${writePass}/${writeTotal}`)
    const failMatch = /FAIL \((\d+) parity failure\(s\)\)/.exec(strictRes.stderr)
    assert.ok(failMatch && Number(failMatch[1]) > 0, `expected > 0 parity failures in stderr:\n${strictRes.stderr}`)

    // 2. --allow-pending on a feature branch runs quickstart strictly, reports PENDING PIN, and exits 0
    const pendingRes = runCheck(["--from-git", "--readme", readme, "--allow-pending"], {
      FRONT_DOOR_BRANCH: "feat/front-door-test",
    })
    assert.equal(pendingRes.status, 0, pendingRes.output)
    assert.match(pendingRes.stdout, /quickstart\.mjs ran in isolated folder and matched README output verbatim/)
    assert.match(pendingRes.stdout, /PENDING PIN:/)

    // 3. Even with --allow-pending, a broken quickstart output must still fail
    const brokenQuickstartReadme = writeTempReadme(
      dir,
      "README-stale-broken-qs.md",
      pinnedReadme.replace("revision 6: 0 heading, 12 list, 27 table", "revision 6: BROKEN"),
    )
    const brokenRes = runCheck(["--from-git", "--readme", brokenQuickstartReadme, "--allow-pending"], {
      FRONT_DOOR_BRANCH: "feat/front-door-test",
    })
    assert.notEqual(brokenRes.status, 0, "expected broken quickstart to fail even with --allow-pending")
    assert.match(brokenRes.output, /quickstart\.mjs output mismatch/)
  })
})

test("front-door: symlinked paths execute CLI entrypoints and failing runs clean up temp dirs", () => {
  withTempDir((dir) => {
    const linkRoot = join(dir, "linked-repo")
    symlinkSync(ROOT, linkRoot)

    // 1. set-install-pin.mjs --check via symlink executes instead of exiting silently
    const pinRes = spawnSync(process.execPath, [join(linkRoot, "site", "set-install-pin.mjs"), "--check"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: "pipe",
    })
    assert.equal(pinRes.status, 0, pinRes.stderr)
    assert.match(pinRes.stdout, /Install address: [0-9a-f]{40}/)

    // 2. check-front-door.mjs via symlink fails loudly on a broken README and cleans its TMPDIR
    const isolatedTmp = join(dir, "isolated-tmp")
    mkdirSync(isolatedTmp, { recursive: true })
    const badReadme = writeTempReadme(
      dir,
      "README-bad.md",
      README_TEXT.replace("It still works.", "It still works. Use `answer.rewind()`."),
    )
    const fdRes = spawnSync(
      process.execPath,
      [join(linkRoot, "scripts", "check-front-door.mjs"), "--source", "--readme", badReadme],
      {
        cwd: ROOT,
        env: { ...process.env, TMPDIR: isolatedTmp },
        encoding: "utf8",
        stdio: "pipe",
      },
    )
    assert.notEqual(fdRes.status, 0, "expected symlinked check-front-door.mjs to fail on nonexistent method")
    assert.match(`${fdRes.stdout}\n${fdRes.stderr}`, /missing-member.*answer\.rewind\(\)/)
    const leftovers = readdirSync(isolatedTmp).filter((name) => name.startsWith("oam-front-door-"))
    assert.deepEqual(leftovers, [], `expected no leaked oam-front-door-* temp dirs, found: ${leftovers.join(", ")}`)
  })
})
