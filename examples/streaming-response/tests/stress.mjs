// Seeded invariant check at scale (>= 10,000 runs, documents up to 100,000 characters).
// Usage: node tests/stress.mjs --rounds 10000 --seed 1

import { parseAnswerDocument } from "@phil8-li/open-answer-markdown"
import { createRng, generateAnswerSteps } from "../src/producer.mjs"
import { createMemoryCheckpointStore, runStreamingSession } from "../src/link.mjs"
import { createKeyedAnswerRenderer, renderFreshSnapshot } from "../src/renderer.mjs"
import { countSequenceGaps, createFakeDocument, createIdentityTracker, serializeTree, verifyRenderedContent } from "./fake-dom.mjs"

function parseArgs(argv) {
  const out = { rounds: 10000, seed: 1 }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--rounds" && argv[i + 1]) out.rounds = Number(argv[++i])
    else if (argv[i] === "--seed" && argv[i + 1]) out.seed = Number(argv[++i])
  }
  return out
}

const { rounds, seed } = parseArgs(process.argv.slice(2))
const rng = createRng(seed)
const t0 = performance.now()
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

let inv1Mismatches = 0
let inv2Checks = 0, inv2Mismatches = 0
let inv3Checks = 0, inv3Violations = 0, inv3Duplicates = 0, inv3Gaps = 0
let inv4Runs = 0, inv4Mismatches = 0
let maxDocChars = 0
let totalReconnects = 0, totalResyncs = 0, totalEvents = 0

for (let r = 0; r < rounds; r++) {
  const runSeed = seed * 100003 + r + 1
  const mode = r % 2 === 0 ? "browser" : "server"
  const is100k = r === 0 || r === 1 || (r > 0 && r % Math.max(1, Math.floor(rounds / 8)) === 0)
  const isLarge = !is100k && r % 25 === 0
  const faultPick = r % 7
  const withExpired = (faultPick === 3 || (faultPick === 6 && r % 21 === 6)) && !is100k && !isLarge
  const withRestart = (faultPick === 4 || (faultPick === 6 && r % 21 === 13)) && !is100k
  const targetChars = is100k ? 100_000 : isLarge ? 12_000 : withExpired ? 1200 + Math.floor(rng() * 600) : 180 + Math.floor(rng() * 640)
  const tableRows = is100k ? 500 : isLarge ? 80 : 2 + Math.floor(rng() * 6)
  const maxChunk = is100k ? 4096 : isLarge ? 600 : withExpired ? 32 : 12 + Math.floor(rng() * 48)
  const includeAll = r % 4 === 0 || is100k
  const rewrite = r % 5 === 0
  const crashAt = faultPick === 6 && !is100k ? 5 + (r % 4) : 0
  const faults = {
    seed: runSeed,
    cutInsideChar: faultPick === 0 || r % 3 === 0,
    cutInsidePart: isLarge && faultPick === 1,
    disconnects: faultPick === 2 ? 3 : withExpired ? 2 : r % 9 === 0 ? 1 : 0,
    duplicateTail: faultPick === 2 ? 2 : 0,
    expiredWindow: withExpired,
    maxFrames: withExpired ? 8 : 2048,
    serverRestart: withRestart,
    rewriteDuringOutage: rewrite && faultPick === 5 && !is100k,
    ...(r % 50 === 7 && !is100k ? { delayMs: 1 } : {}),
    ...(crashAt > 0 ? { saveEveryFrames: 2 } : {}),
  }
  const cancelAt = crashAt === 0 && !withExpired && !withRestart && r % 40 === 19 ? 4 : 0
  const checkDomEveryEvent = r < 200 || r % 20 === 0 || is100k || crashAt > 0

  const { steps, finalText } = generateAnswerSteps({
    seed: runSeed, targetChars, tableRows, includeAll, rewrite, maxChunk, forceTrickyCuts: true,
  })
  if (finalText.length > maxDocChars) maxDocChars = finalText.length

  const doc = checkDomEveryEvent ? createFakeDocument() : null
  const live = doc ? doc.createElement("article") : null
  const fresh = doc ? doc.createElement("article") : null
  const renderer = doc ? createKeyedAnswerRenderer(live, doc) : null
  const identity = live ? createIdentityTracker(live) : null
  let lastSnap = null, prevCursor = null, allowSeqJump = false
  const seqTransitions = []

  const durableStore = crashAt > 0 ? createMemoryCheckpointStore() : null
  const res = await runStreamingSession({
    mode, steps, faults, durableStore, crashAt, cancelAt,
    onDiagnostic(ev) { if (ev.type === "resync_required") allowSeqJump = true },
    onSnapshot(snap, cursor) {
      totalEvents += 1
      lastSnap = snap
      if (cursor) {
        if (prevCursor && !allowSeqJump && cursor.epoch === prevCursor.epoch && cursor.afterSequence > prevCursor.afterSequence + 1) {
          seqTransitions.push({ epoch: cursor.epoch, from: prevCursor.afterSequence, to: cursor.afterSequence })
        }
        if (allowSeqJump && (!prevCursor || cursor.epoch !== prevCursor.epoch || cursor.afterSequence !== prevCursor.afterSequence)) allowSeqJump = false
        prevCursor = cursor
      }
      if (!renderer) return
      renderer.update(snap)
      if (!is100k || snap.finished || snap.revision % 5 === 0) {
        renderFreshSnapshot(fresh, snap, doc)
        inv2Checks += 1
        if (verifyRenderedContent(live, snap) || !eq(serializeTree(live), serializeTree(fresh))) inv2Mismatches += 1
      }
      if (!is100k) identity.check(snap)
    },
  })

  if (identity) { inv3Checks += identity.checks; inv3Violations += identity.violations }
  inv3Gaps += countSequenceGaps(seqTransitions, res.serverSequences)
  if (res.duplicateDeliveries > 0) inv3Duplicates += res.duplicateDeliveries
  totalReconnects += Math.max(0, res.linkStats.connections - 1)
  totalResyncs += res.resyncCount

  const expected = parseAnswerDocument(cancelAt > 0 ? res.serverText : finalText)
  const expectedBlocks = expected.nodes.map((n) => n.block)
  const ok = eq(res.snapshot.nodes.map((n) => n.block), expectedBlocks) && Boolean(lastSnap) && lastSnap.finished && eq(lastSnap.nodes.map((n) => n.block), expectedBlocks)
  if (!ok) inv1Mismatches += 1
  if (crashAt > 0) {
    inv4Runs += 1
    const hasProgress = Boolean(res.restoredCursor) && (res.restoredCursor.afterSequence > 0 || Boolean(res.restoredCursor.epoch && res.restoredCursor.epoch !== "run-1"))
    const resumed = hasProgress && res.reloadConnectCursor?.afterSequence === res.restoredCursor.afterSequence && res.reloadConnectCursor?.epoch === res.restoredCursor.epoch
    if (!ok || !resumed) inv4Mismatches += 1
  }
}

const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2)
console.log(`stress: ${rounds} rounds (seed ${seed}, maxDocChars ${maxDocChars}, ${elapsedSec}s, ${totalEvents} updates, ${totalReconnects} reconnects, ${totalResyncs} resyncs)`)
console.log(`INV-1 final-parse-parity: ${rounds} runs (${inv1Mismatches} mismatches)`)
console.log(`INV-2 per-event-dom-parity: ${inv2Checks} DOM snapshots checked (${inv2Mismatches} mismatches)`)
console.log(`INV-3 node-identity-and-order: ${inv3Checks} unchanged-node checks (${inv3Violations} violations, ${inv3Duplicates} duplicates, ${inv3Gaps} gaps)`)
console.log(`INV-4 crash-reload-recovery: ${inv4Runs} crash/reload runs (${inv4Mismatches} mismatches)`)

if (inv1Mismatches || inv2Mismatches || inv3Checks === 0 || inv3Violations || inv3Duplicates || inv3Gaps || inv4Mismatches) {
  process.exit(1)
}
