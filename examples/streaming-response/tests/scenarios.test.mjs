// Scenarios and faults test suite for streaming-response.
// Checks all 4 invariants across both parse locations ("browser" and "server"),
// all 8 required faults, unknown block fallback, sequence-gap rejection, and Swift parity.

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createAnswerDocument, parseAnswerDocument } from "@phil8-li/open-answer-markdown"
import { generateAnswerSteps } from "../src/producer.mjs"
import { createMemoryCheckpointStore, runStreamingSession } from "../src/link.mjs"
import { createKeyedAnswerRenderer, renderFreshSnapshot } from "../src/renderer.mjs"
import { countSequenceGaps, createFakeDocument, createIdentityTracker, serializeTree, verifyRenderedContent } from "./fake-dom.mjs"

const HERE = fileURLToPath(new URL("..", import.meta.url))
const FIXTURE_PATH = fileURLToPath(new URL("../tests/StreamingResponseNativeTests/fixture.json", import.meta.url))

const counts = {
  inv1Runs: 0, inv1Mismatches: 0, inv1SwiftCases: 0, inv1SwiftMismatches: 0,
  inv2Events: 0, inv2Mismatches: 0,
  inv3ReusedChecks: 0, inv3Violations: 0, inv3Duplicates: 0, inv3Gaps: 0,
  inv4CrashRuns: 0, inv4Mismatches: 0,
}

const wireEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Run one scenario with full per-event DOM invariant checks (Invariants 1, 2, 3, and optional 4). */
async function verifyScenario(name, { mode, producerOpts, faults = {}, crashAt = 0, cancelAt = 0 }) {
  const { steps, finalText } = generateAnswerSteps(producerOpts)
  const doc = createFakeDocument()
  const liveContainer = doc.createElement("article")
  const freshContainer = doc.createElement("article")
  const renderer = createKeyedAnswerRenderer(liveContainer, doc)
  const identity = createIdentityTracker(liveContainer)

  let lastSnap = null, prevCursor = null, allowSeqJump = false
  const seqTransitions = []

  const durableStore = crashAt > 0 ? createMemoryCheckpointStore() : null
  const res = await runStreamingSession({
    mode, steps, faults, durableStore, crashAt, cancelAt,
    onDiagnostic(ev) { if (ev.type === "resync_required") allowSeqJump = true },
    onSnapshot(snap, cursor) {
      lastSnap = snap
      renderer.update(snap)

      // Invariant 2: after each event, page's tree equals a fresh render AND shows the block content.
      renderFreshSnapshot(freshContainer, snap, doc)
      counts.inv2Events += 1
      const contentErr = verifyRenderedContent(liveContainer, snap)
      if (contentErr || !wireEqual(serializeTree(liveContainer), serializeTree(freshContainer))) {
        counts.inv2Mismatches += 1
        throw new Error(`${name} (${mode}): DOM mismatch after rev ${snap.revision}: ${contentErr ?? "tree differs"}`)
      }

      // Invariant 3a: unchanged nodes, table rows, and list items keep their real DOM elements.
      const prevViol = identity.violations
      identity.check(snap)
      if (identity.violations > prevViol) {
        counts.inv3Violations += identity.violations - prevViol
        throw new Error(`${name} (${mode}): unchanged node/row/item replaced its DOM element`)
      }

      // Invariant 3b: record cursor transitions to verify no logical server event was skipped.
      if (cursor) {
        if (prevCursor && !allowSeqJump && cursor.epoch === prevCursor.epoch && cursor.afterSequence > prevCursor.afterSequence + 1) {
          seqTransitions.push({ epoch: cursor.epoch, from: prevCursor.afterSequence, to: cursor.afterSequence })
        }
        if (allowSeqJump && (!prevCursor || cursor.epoch !== prevCursor.epoch || cursor.afterSequence !== prevCursor.afterSequence)) {
          allowSeqJump = false
        }
        prevCursor = cursor
      }
    },
  })

  const gaps = countSequenceGaps(seqTransitions, res.serverSequences)
  if (gaps > 0) {
    counts.inv3Gaps += gaps
    throw new Error(`${name} (${mode}): ${gaps} skipped logical server event(s) detected`)
  }

  counts.inv3ReusedChecks += identity.checks
  if (steps.length >= 6 && cancelAt === 0 && identity.checks === 0) {
    throw new Error(`${name} (${mode}): identity check inspected 0 unchanged nodes`)
  }
  if (res.duplicateDeliveries > 0) {
    counts.inv3Duplicates += res.duplicateDeliveries
    throw new Error(`${name} (${mode}): ${res.duplicateDeliveries} duplicate events delivered`)
  }

  // Invariant 1: final DOM & returned blocks equal parseAnswerDocument(finalText) (or serverText on cancel).
  const expectedText = cancelAt > 0 ? res.serverText : finalText
  const expected = parseAnswerDocument(expectedText)
  counts.inv1Runs += 1
  const returnedOk = wireEqual(res.snapshot.nodes.map((n) => n.block), expected.nodes.map((n) => n.block))
  const drawnOk = Boolean(lastSnap) && lastSnap.finished && wireEqual(lastSnap.nodes.map((n) => n.block), expected.nodes.map((n) => n.block))
  if (!returnedOk || !drawnOk) {
    counts.inv1Mismatches += 1
    throw new Error(`${name} (${mode}): final ${!returnedOk ? "returned" : "drawn"} blocks do not equal parseAnswerDocument`)
  }
  if (crashAt > 0) {
    counts.inv4CrashRuns += 1
    const hasProgress = Boolean(res.restoredCursor) && (res.restoredCursor.afterSequence > 0 || Boolean(res.restoredCursor.epoch && res.restoredCursor.epoch !== "run-1"))
    const resumedFromStore = hasProgress && res.reloadConnectCursor?.afterSequence === res.restoredCursor.afterSequence && res.reloadConnectCursor?.epoch === res.restoredCursor.epoch
    if (!returnedOk || !drawnOk || !resumedFromStore) {
      counts.inv4Mismatches += 1
      throw new Error(`${name} (${mode}): crash reload failed (restored=${JSON.stringify(res.restoredCursor)}, connect=${JSON.stringify(res.reloadConnectCursor)})`)
    }
  }

  // Collect Swift fixture record from server-parse runs (with clean UTF-8 steps for Swift String).
  if (mode === "server" && res.resyncCount === 0 && crashAt === 0 && cancelAt === 0) {
    const changes = res.delivered.filter((f) => f.data?.kind === "change").map((f) => f.data.change)
    return {
      res,
      swiftCase: {
        name,
        finalText: expectedText,
        steps: coalesceSurrogatesForUtf8(steps),
        changes,
        expectedBlocks: expected.nodes.map((n) => n.block),
      },
    }
  }
  return { res, swiftCase: null }
}

/** Coalesce a lone trailing high surrogate with the next delta's low surrogate for Swift UTF-8 JSON. */
function coalesceSurrogatesForUtf8(steps) {
  const out = []
  let carry = ""
  for (const s of steps) {
    if (s.kind === "rewrite") { carry = ""; out.push(s); continue }
    let t = carry + s.text
    carry = ""
    const last = t.charCodeAt(t.length - 1)
    if (t.length > 0 && last >= 0xd800 && last <= 0xdbff) { carry = t.slice(-1); t = t.slice(0, -1) }
    if (t.length > 0) out.push({ kind: "delta", text: t })
  }
  if (carry) out.push({ kind: "delta", text: carry })
  return out
}

const SCENARIO_LIST = [
  ["cut-inside-character-and-unicode", { targetChars: 3400, tableRows: 12, rewrite: true, seed: 11 }, { cutInsideChar: true, disconnects: 4, duplicateTail: 2, reorderLate: true, seed: 11 }],
  ["table-500-rows-and-part-cut", { targetChars: 24000, tableRows: 500, rewrite: true, minChunk: 1200, maxChunk: 2400, seed: 22 }, { cutInsideChar: true, cutInsidePart: true, maxFrameBytes: 1024, disconnects: 3, duplicateTail: 2, seed: 22 }],
  ["100-reconnects-duplicate-tail", { targetChars: 3600, tableRows: 14, rewrite: false, maxChunk: 28, seed: 33 }, { disconnects: 100, duplicateTail: 3, seed: 33 }],
  ["expired-replay-window-snapshot-tail", { targetChars: 3400, tableRows: 14, rewrite: false, seed: 44 }, { expiredWindow: true, maxFrames: 12, disconnects: 2, seed: 44 }],
  ["producer-restart-new-epoch", { targetChars: 3200, tableRows: 12, rewrite: false, seed: 55 }, { serverRestart: true, disconnects: 1, seed: 55 }],
  ["rewrite-during-outage", { targetChars: 3400, tableRows: 12, rewrite: true, seed: 66 }, { rewriteDuringOutage: true, disconnects: 2, duplicateTail: 2, delayMs: 2, seed: 66 }],
  ["crash-reload-durable", { targetChars: 3400, tableRows: 12, rewrite: true, seed: 77 }, { disconnects: 4, duplicateTail: 2, seed: 77 }, { crashAt: 15 }],
  ["crash-reload-with-expired-window", { targetChars: 3200, tableRows: 12, rewrite: false, seed: 78 }, { expiredWindow: true, maxFrames: 12, disconnects: 2, saveEveryFrames: 2, seed: 78 }, { crashAt: 6 }],
  ["crash-reload-with-server-restart", { targetChars: 3200, tableRows: 12, rewrite: false, seed: 79 }, { serverRestart: true, disconnects: 1, saveEveryFrames: 2, seed: 79 }, { crashAt: 6 }],
  ["cancel-mid-stream", { targetChars: 3600, tableRows: 24, rewrite: false, seed: 88 }, { disconnects: 1, seed: 88 }, { cancelAt: 12 }],
]

const swiftFixture = []
for (const [name, producerOpts, faults, extra = {}] of SCENARIO_LIST) {
  for (const mode of ["browser", "server"]) {
    const { res, swiftCase } = await verifyScenario(name, { mode, producerOpts, faults, ...extra })
    if (name === "cut-inside-character-and-unicode") {
      assert.ok(res.linkStats.charCuts >= 1, `${name} (${mode}): expected >=1 UTF-8 mid-char cut`)
    }
    if (name === "table-500-rows-and-part-cut") {
      assert.ok(res.linkStats.partsCut >= 1, `${name} (${mode}): expected >=1 mid-part cut`)
      const tableNode = res.snapshot.nodes.find((n) => n.block.type === "table")
      assert.equal(tableNode?.block.rows.length, 500, `${name} (${mode}): expected 500 table rows`)
    }
    if (name === "100-reconnects-duplicate-tail") {
      assert.ok(res.linkStats.connections >= 100, `${name} (${mode}): expected >=100 connections, got ${res.linkStats.connections}`)
      assert.ok((res.streamStats?.duplicatesSuppressed ?? 0) > 0, `${name} (${mode}): expected duplicates suppressed`)
    }
    if (name === "expired-replay-window-snapshot-tail" || name === "producer-restart-new-epoch") {
      assert.ok(res.resyncCount >= 1, `${name} (${mode}): expected >=1 resync, got ${res.resyncCount}`)
      assert.ok(res.tailEvents >= 10, `${name} (${mode}): expected >=10 tail events after snapshot, got ${res.tailEvents}`)
    }
    if (name === "crash-reload-with-expired-window" || name === "crash-reload-with-server-restart") {
      assert.ok(res.resyncCount >= 1, `${name} (${mode}): expected >=1 resync with durable crash`)
    }
    if (name === "cancel-mid-stream") {
      assert.equal(res.end, "cancelled", `${name} (${mode}): expected end=cancelled`)
    }
    if (swiftCase) swiftFixture.push(swiftCase)
  }
}

// Add recorded scenarios to Swift fixture: rewrite+nested fences, 30k doc, and snapshot+tail resync.
for (const [name, opts] of [
  ["rewrite-and-nested-fences", { targetChars: 4200, tableRows: 20, rewrite: true, seed: 99 }],
  ["large-document-30k", { targetChars: 30000, tableRows: 120, rewrite: true, maxChunk: 320, seed: 101 }],
]) {
  const { swiftCase } = await verifyScenario(name, { mode: "server", producerOpts: opts, faults: { cutInsideChar: true, seed: opts.seed } })
  if (swiftCase) swiftFixture.push(swiftCase)
}
{
  // Snapshot + tail resync case for Swift AnswerSnapshot(json:) + apply(change).
  const { steps, finalText } = generateAnswerSteps({ targetChars: 3000, tableRows: 12, rewrite: true, seed: 109 })
  const split = Math.floor(steps.length * 0.5)
  const doc = createAnswerDocument()
  for (let i = 0; i < split; i++) {
    const s = steps[i]
    if (s.kind === "rewrite") doc.sync(s.text); else doc.append(s.text)
  }
  const initialSnapshot = JSON.parse(JSON.stringify(doc.snapshot()))
  const changes = []
  for (let i = split; i < steps.length; i++) {
    const s = steps[i]
    const c = s.kind === "rewrite" ? doc.sync(s.text) : doc.append(s.text)
    if (c.from !== c.to) changes.push(JSON.parse(JSON.stringify(c)))
  }
  const fin = doc.finish()
  if (fin.from !== fin.to) changes.push(JSON.parse(JSON.stringify(fin)))
  swiftFixture.push({
    name: "snapshot-plus-tail-resync",
    finalText,
    steps: coalesceSurrogatesForUtf8(steps),
    initialSnapshot,
    changes,
    expectedBlocks: parseAnswerDocument(finalText).nodes.map((n) => n.block),
  })
}

// Verify unknown block type fallback, multi-series charts, ordered list numbering, Arabic RTL dir, and URL safety.
{
  const doc = createFakeDocument()
  const box = doc.createElement("article")
  const r = createKeyedAnswerRenderer(box, doc)
  r.update({
    v: 1, revision: 1, finished: true, withheld: 0,
    nodes: [{ key: "0", settled: true, block: { type: "custom_widget", text: "fallback widget text" } }],
  })
  assert.equal(box.children.length, 1)
  assert.equal(box.children[0].getAttribute("data-unknown-type"), "custom_widget")
  assert.ok(box.children[0].textContent.includes("fallback widget text"))

  const sample = parseAnswerDocument(
    '5. five\n6. six\n\nملخص عربي: نص.\n\n```chart\n{"title":"Multi","kind":"bar","labels":["Mon","Tue"],"series":[{"label":"this week","values":[1,2]},{"label":"last week","values":[3,4]}]}\n```\n\n```insights\nSafe :: 1 :: ok :: [Open](https://example.test/ok)\n```\n',
  )
  r.reset()
  r.update(sample)
  assert.equal(verifyRenderedContent(box, sample), null)
  assert.equal(box.children[0].getAttribute("start"), "5")
  assert.equal(box.children[0].children[0].getAttribute("value"), "5")
  assert.equal(box.children[0].children[1].getAttribute("value"), "6")
  assert.equal(box.children[1].getAttribute("dir"), "auto")
  assert.ok(box.children[2].textContent.includes("this week") && box.children[2].textContent.includes("last week"))
  assert.equal(box.children[3].children[1].children[3].tagName, "A")
  assert.equal(box.children[3].children[1].children[3].getAttribute("href"), "https://example.test/ok")
  r.reset()
  r.update({
    v: 1, revision: 1, finished: true, withheld: 0,
    nodes: [{ key: "0", settled: true, block: { type: "insights", items: [{ label: "Unsafe", value: "2", action: { label: "Run", href: "javascript:alert(1)" } }] } }],
  })
  assert.equal(box.children[0].children[1].children[2].tagName, "SPAN")
}

// Verify reload of an already-completed stored answer renders on screen.
for (const mode of ["browser", "server"]) {
  const store = createMemoryCheckpointStore()
  const { steps, finalText } = generateAnswerSteps({ seed: 3, targetChars: 1400, tableRows: 6 })
  await runStreamingSession({ mode, steps, durableStore: store })
  let calls = 0, last = null
  const r2 = await runStreamingSession({ mode, steps, durableStore: store, onSnapshot(s) { calls += 1; last = s } })
  assert.ok(calls >= 1, `reload of complete answer (${mode}) should call onSnapshot`)
  assert.ok(wireEqual(last.nodes.map((n) => n.block), parseAnswerDocument(finalText).nodes.map((n) => n.block)))
  assert.equal(r2.end, "completed")
}

// Verify server/frame limits terminate cleanly with an error instead of hanging or leaking rejections.
{
  const unhandled = []
  const onReject = (e) => unhandled.push(e)
  process.on("unhandledRejection", onReject)
  try {
    const { steps } = generateAnswerSteps({ seed: 3, targetChars: 2400, tableRows: 10 })
    for (const mode of ["browser", "server"]) {
      let caught = null
      try { await runStreamingSession({ mode, steps, docOptions: { maxChars: 1000 } }) }
      catch (err) { caught = err }
      assert.equal(caught?.code, "limit", `maxChars limit (${mode}): expected code=limit, got ${caught?.code}`)
    }
    const oversized = "word ".repeat(2_400_000)
    for (const mode of ["browser", "server"]) {
      let caught = null
      try { await runStreamingSession({ mode, steps: [{ kind: "delta", text: "# T\n\n" }, { kind: "delta", text: oversized }] }) }
      catch (err) { caught = err }
      assert.equal(caught?.code, "FRAME_BYTE_LIMIT", `oversized frame (${mode}): expected FRAME_BYTE_LIMIT, got ${caught?.code}`)
    }
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(unhandled.length, 0, `unexpected unhandled rejections: ${unhandled.map((e) => e?.message).join("; ")}`)
  } finally {
    process.off("unhandledRejection", onReject)
  }
}

// Verify forward-reordered frame raises SEQUENCE_GAP (never silently skipped).
{
  const { steps } = generateAnswerSteps({ seed: 5, targetChars: 800, tableRows: 4 })
  let caught = null
  try {
    await runStreamingSession({ mode: "browser", steps, faults: { reorderGap: true, seed: 5 } })
  } catch (err) {
    caught = err
  }
  assert.equal(caught?.code, "SEQUENCE_GAP", `expected SEQUENCE_GAP on forward-reordered frames, got ${caught?.code}`)
}

// Write the Swift fixture, and run the Swift half when a Swift toolchain is installed.
// SWIFT_TEST_COMMAND replaces `swift test`. The value "none" leaves the Swift half out.
const swiftCommand = process.env.SWIFT_TEST_COMMAND ?? "swift test"
writeFileSync(FIXTURE_PATH, JSON.stringify(swiftFixture) + "\n")
let swiftInstalled = swiftCommand !== "none"
if (swiftInstalled) {
  try {
    execFileSync("swift", ["--version"], { stdio: "ignore", env: process.env })
  } catch (err) {
    if (err?.code === "ENOENT") swiftInstalled = false
    else throw err
  }
}

let swiftStatus = swiftCommand === "none" ? "left out" : "skipped (swift not installed)"
let swiftError = null
if (swiftInstalled) {
  try {
    const out = execFileSync("bash", ["-c", swiftCommand], { cwd: HERE, encoding: "utf8", env: process.env, timeout: 300_000 })
    const m = out.match(/swift-parity:\s+(\d+)\s+cases,\s+(\d+)\s+mismatches/)
    if (m) {
      counts.inv1SwiftCases = Number(m[1])
      counts.inv1SwiftMismatches = Number(m[2])
      swiftStatus = `${counts.inv1SwiftCases} cases, ${counts.inv1SwiftMismatches} mismatches`
    } else {
      swiftError = new Error(`Swift test ran without parity summary:\n${out}`)
    }
  } catch (err) {
    swiftError = err
  }
}

console.log(`INV-1 final-parse-parity: ${counts.inv1Runs} TS runs (${counts.inv1Mismatches} mismatches), Swift ${swiftStatus}`)
console.log(`INV-2 per-event-dom-parity: ${counts.inv2Events} events checked (${counts.inv2Mismatches} mismatches)`)
console.log(`INV-3 node-identity-and-order: ${counts.inv3ReusedChecks} unchanged-node checks (${counts.inv3Violations} violations, ${counts.inv3Duplicates} duplicates, ${counts.inv3Gaps} gaps)`)
console.log(`INV-4 crash-reload-recovery: ${counts.inv4CrashRuns} crash/reload runs (${counts.inv4Mismatches} mismatches)`)
if (swiftError) throw swiftError
