// Resumable delivery joining open-resumable-chat-stream and open-answer-markdown
// for both parse locations ("browser" text deltas and "server" AnswerChange ops).

import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from "@phil8-li/open-answer-markdown"
import {
  consumeDurable, createFairSender, createReplayBuffer, longRunning,
  parseStreamRequest, readResumableFrames, StreamInterruptedError,
} from "@phil8-li/open-resumable-chat-stream"
import { createRng } from "./producer.mjs"

const DEC = new TextDecoder()
const ENC = new TextEncoder()
const yieldTurn = typeof setImmediate === "function" ? () => new Promise((r) => setImmediate(r)) : () => Promise.resolve()
const sleep = (ms, signal) => ms <= 0 ? Promise.resolve() : new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"))
  const id = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(id); reject(signal.reason ?? new Error("aborted")) }
  signal?.addEventListener("abort", onAbort, { once: true })
})

function sliceBytes(page, rng, { cutInsideChar = false, small = false } = {}) {
  if (page.byteLength <= 1) return { chunks: [page], didCharCut: false }
  if (cutInsideChar) {
    for (let i = 0; i < page.byteLength - 1; i++) if (page[i] >= 0xc0) return { chunks: [page.subarray(0, i + 1), page.subarray(i + 1)], didCharCut: true }
  }
  if (!small) return { chunks: [page], didCharCut: false }
  const out = []
  for (let p = 0; p < page.byteLength;) {
    const n = 1 + Math.floor(rng() * Math.min(23, page.byteLength - p))
    out.push(page.subarray(p, p + n))
    p += n
  }
  return { chunks: out, didCharCut: false }
}

export function createStreamingServer({ stream = "answer-1", mode = "browser", maxFrames = 1024, maxFrameBytes, docOptions } = {}) {
  let run = 1, epoch = "run-1", text = "", finished = false, cancelled = false
  let doc = mode === "server" ? createAnswerDocument(docOptions) : null
  const activeSenders = new Set()
  const emitted = new Map([[epoch, []]])
  const makeLog = () => createReplayBuffer({ stream, epoch, maxFrames, ...(maxFrameBytes ? { maxFrameBytes } : {}) })
  let log = makeLog()
  const record = (entry) => { emitted.get(epoch)?.push(entry.frame.sequence); return entry }

  const emitChange = (change, endKind) => {
    const payload = change.from !== change.to ? { kind: "change", change } : { kind: "noop" }
    if (endKind) record(log.end(payload, endKind))
    else if (change.from !== change.to) record(log.append(payload))
  }
  function pushStep(step) {
    if (finished || cancelled) return
    text = step.kind === "rewrite" ? step.text : text + step.text
    if (mode === "browser") record(log.append(step))
    else emitChange(step.kind === "rewrite" ? doc.sync(step.text) : doc.append(step.text))
  }
  function endStream(kind) {
    if (finished || cancelled) return
    if (kind === "cancelled") cancelled = true; else finished = true
    if (mode === "browser") record(log.end({ kind: "finish" }, kind))
    else emitChange(doc.finish(), kind)
  }
  function fail() {
    if (finished || cancelled) return
    finished = true
    try { if (!log.ended) record(log.end({ kind: "noop" }, "failed")) } catch {
      for (const s of activeSenders) s.close()
      activeSenders.clear()
    }
  }
  function restart() {
    if (finished || cancelled) return
    epoch = `run-${++run}`
    emitted.set(epoch, [])
    if (mode === "server") { doc = createAnswerDocument(docOptions); if (text) doc.append(text) }
    log = makeLog()
    for (const s of activeSenders) s.close()
    activeSenders.clear()
  }
  function snapshot() {
    const cursor = log.latestCursor()
    return mode === "browser" ? { state: { text, finished }, cursor } : { state: { snapshot: doc.snapshot() }, cursor }
  }
  return {
    stream, mode, activeSenders, emitted, pushStep, restart, snapshot, fail,
    finish: () => endStream("completed"), cancel: () => endStream("cancelled"),
    get log() { return log }, get epoch() { return epoch }, get text() { return text }, get cancelled() { return cancelled },
  }
}

export function createFaultyLink(server, faults = {}) {
  const rng = createRng((faults.seed ?? 1) * 3571 + 13)
  let drops = faults.disconnects ?? 0
  let cutPart = Boolean(faults.cutInsidePart), lateDup = Boolean(faults.reorderLate), gapSwap = Boolean(faults.reorderGap)
  let connections = 0, wireBytes = 0, charCuts = 0, partsCut = 0, lastBytes = null, heldGapLine = null

  function connect(cursor, signal) {
    const isReconnect = ++connections > 1
    const sender = createFairSender({
      resolve: (name) => (name === server.stream ? server.log : undefined),
      onCancel: () => server.cancel(), closeWhenDone: true, heartbeatMs: faults.heartbeatMs ?? 15_000,
    })
    server.activeSenders.add(sender)
    sender.request(parseStreamRequest({
      type: "open", stream: cursor.stream, afterSequence: cursor.afterSequence, ...(cursor.epoch ? { epoch: cursor.epoch } : {}),
    }))
    return {
      sendCancel: () => sender.request({ type: "cancel", stream: server.stream }),
      async *[Symbol.asyncIterator]() {
        try {
          if (isReconnect && faults.duplicateTail > 0 && cursor.afterSequence > 0 && cursor.epoch === server.epoch) {
            const dup = server.log.page(Math.max(0, cursor.afterSequence - faults.duplicateTail), { maxFrames: faults.duplicateTail })
            if (!dup.gap && dup.bytes.byteLength > 0) { wireBytes += dup.bytes.byteLength; yield dup.bytes }
          }
          for await (const page of sender) {
            if (signal?.aborted) break
            if (faults.delayMs) await sleep(Math.floor(rng() * faults.delayMs), signal)
            if (gapSwap && page.byteLength > 0) {
              const lines = DEC.decode(page).split("\n").filter(Boolean)
              if (lines.length >= 2) {
                gapSwap = false
                const swapped = ENC.encode([lines[1], lines[0], ...lines.slice(2)].join("\n") + "\n")
                wireBytes += swapped.byteLength; yield swapped; continue
              }
              if (lines.length === 1 && !lines[0].includes('"notice"')) {
                if (!heldGapLine) { heldGapLine = lines[0]; continue }
                gapSwap = false
                const swapped = ENC.encode(`${lines[0]}\n${heldGapLine}\n`)
                heldGapLine = null
                wireBytes += swapped.byteLength; yield swapped; continue
              }
            }
            if (cutPart) {
              const str = DEC.decode(page), idx = str.indexOf('"part":1,'), nl = idx >= 0 ? str.indexOf("\n", idx) : -1
              if (nl > 0) {
                cutPart = false; partsCut += 1
                const first = ENC.encode(str.slice(0, nl + 1))
                wireBytes += first.byteLength; yield first
                throw new StreamInterruptedError("cut inside multi-part value", "STREAM_INCOMPLETE")
              }
            }
            let sawNewline = false
            const sliced = sliceBytes(page, rng, { cutInsideChar: Boolean(faults.cutInsideChar), small: Boolean(faults.cutInsideChar || drops > 0) })
            if (sliced.didCharCut) charCuts += 1
            for (const chunk of sliced.chunks) {
              wireBytes += chunk.byteLength; yield chunk
              if (chunk.includes(0x0a)) sawNewline = true
              if (drops > 0 && (sawNewline || connections % 3 === 0)) {
                drops -= 1
                await faults.onDisconnect?.(drops, connections)
                throw new StreamInterruptedError("simulated link drop", "STREAM_INCOMPLETE")
              }
            }
            if (lateDup && lastBytes) { lateDup = false; wireBytes += lastBytes.byteLength; yield lastBytes }
            if (page.byteLength > 0 && !DEC.decode(page).includes('"notice"')) lastBytes = page
          }
        } finally { sender.close(); server.activeSenders.delete(sender) }
      },
    }
  }
  return { connect, stats: () => ({ connections, wireBytes, charCuts, partsCut }) }
}

export function createMemoryCheckpointStore() {
  const map = new Map()
  return {
    async load(stream) { return map.get(stream) },
    async save(stream, cp) { map.set(stream, structuredClone(cp)) },
    peek: (stream) => map.get(stream),
  }
}

export function applyWireEvent(mode, doc, view, event) {
  if (mode === "browser") {
    if (event.kind === "delta") doc.append(event.text)
    else if (event.kind === "rewrite") doc.sync(event.text)
    else if (event.kind === "finish") doc.finish()
    return doc.snapshot()
  }
  return event.kind === "change" ? applyAnswerChange(view, event.change) : view
}

export async function runStreamingSession({
  mode = "browser", steps, faults = {}, docOptions, durableStore,
  crashAt = 0, cancelAt = 0, onSnapshot, onDiagnostic, stepDelayMs = 0, signal,
} = {}) {
  const maxFrames = faults.maxFrames ?? (faults.expiredWindow ? 12 : 1024)
  const server = createStreamingServer({
    mode, maxFrames,
    maxFrameBytes: faults.maxFrameBytes ?? (faults.cutInsidePart ? 1024 : undefined), docOptions,
  })
  let idx = 0, restarted = false, outageDone = false, holdProducer = false, wakeProducer = null
  let deliveredCount = 0, clientHasFrame = false, producerError = null
  const pauseProducer = () => { holdProducer = true }
  const resumeProducer = () => { holdProducer = false; wakeProducer?.(); wakeProducer = null }
  const failProducer = (err) => { producerError ??= err; server.fail(); resumeProducer() }
  const prodAbort = new AbortController()
  const onStop = () => resumeProducer()
  prodAbort.signal.addEventListener("abort", onStop, { once: true })
  signal?.addEventListener("abort", onStop, { once: true })

  const restartAt = Math.max(2, Math.floor(steps.length * 0.45))
  const producer = (async () => {
    try {
      while (idx < steps.length && !server.cancelled && !prodAbort.signal.aborted && !signal?.aborted) {
        if (holdProducer) { await new Promise((r) => { wakeProducer = r }); continue }
        if (faults.expiredWindow && !outageDone && server.log.latestCursor().afterSequence >= 2) { await sleep(1, prodAbort.signal).catch(() => {}); continue }
        if (faults.rewriteDuringOutage && !outageDone && steps[idx]?.kind === "rewrite") { await sleep(1, prodAbort.signal).catch(() => {}); continue }
        if (cancelAt > 0 && !durableStore && !outageDone && deliveredCount < cancelAt && idx >= Math.max(cancelAt + 3, deliveredCount + 4)) { await sleep(1, prodAbort.signal).catch(() => {}); continue }
        server.pushStep(steps[idx++])
        if (faults.serverRestart && !restarted && idx >= restartAt) {
          while (!clientHasFrame && !server.cancelled && !prodAbort.signal.aborted && !signal?.aborted) await sleep(1, prodAbort.signal).catch(() => {})
          if (server.cancelled || prodAbort.signal.aborted || signal?.aborted) break
          restarted = true
          server.restart()
          if (idx < steps.length) pauseProducer()
        }
        if (stepDelayMs > 0) await sleep(stepDelayMs, prodAbort.signal).catch(() => {})
        else await yieldTurn()
      }
      if (!server.cancelled && !prodAbort.signal.aborted && !signal?.aborted) server.finish()
    } catch (err) {
      failProducer(err)
    }
  })()

  const minDrops = faults.expiredWindow || faults.rewriteDuringOutage ? 2 : 0
  const link = createFaultyLink(server, {
    ...faults, disconnects: Math.max(faults.disconnects ?? 0, minDrops),
    onDisconnect: async () => {
      try {
        if (faults.expiredWindow && !outageDone) {
          outageDone = true
          const startSeq = server.log.latestCursor().afterSequence
          while (idx < steps.length && server.log.latestCursor().afterSequence - startSeq <= maxFrames + 2) server.pushStep(steps[idx++])
          if (idx < steps.length) pauseProducer()
        } else if (faults.rewriteDuringOutage && !outageDone) {
          outageDone = true
          while (idx < steps.length && steps[idx].kind !== "rewrite") server.pushStep(steps[idx++])
          for (let k = 0; k < 2 && idx < steps.length; k++) server.pushStep(steps[idx++])
        }
      } catch (err) { failProducer(err) }
    },
  })
  const openLink = (c, sig) => {
    const conn = link.connect(c, sig)
    const page = server.log.page(c.afterSequence, { maxFrames: 1 })
    const willExpire = (Boolean(c.epoch) && c.epoch !== server.epoch) || page.gap
    if (!willExpire) resumeProducer()
    return conn
  }
  const retry = { firstDelayMs: faults.retryDelayMs ?? 0, baseDelayMs: faults.retryDelayMs ?? 0, maxDelayMs: faults.retryDelayMs ?? 0, wait: sleep }
  const delivered = [], seen = new Set()
  let duplicateDeliveries = 0, resyncCount = 0, tailEvents = 0
  let doc = mode === "browser" ? createAnswerDocument(docOptions) : null, view = emptyAnswerSnapshot
  const buildFromText = (st) => { const d = createAnswerDocument(docOptions); if (st.text) d.append(st.text); if (st.finished) d.finish(); return d }
  const cleanup = async () => {
    signal?.removeEventListener("abort", onStop)
    prodAbort.abort()
    resumeProducer()
    await producer.catch(() => {})
  }

  if (durableStore) {
    let liveDoc = mode === "browser" ? createAnswerDocument(docOptions) : null
    let lastEmittedSnap = null, restoredCursor = null, reloadConnectCursor = null
    const emitView = (nextView, cursor) => { view = nextView; lastEmittedSnap = nextView; onSnapshot?.(view, cursor) }
    const runPass = async (stopAfter, isReload) => {
      const ab = new AbortController()
      const fwd = () => ab.abort(signal.reason)
      signal?.addEventListener("abort", fwd, { once: true })
      let local = 0, lastFrame = null, pendingResyncState = null
      if (isReload) seen.clear()
      const stored = await durableStore.load(server.stream)
      if (isReload) restoredCursor = stored?.cursor ? { ...stored.cursor } : null
      if (stored) {
        if (mode === "browser") {
          liveDoc = buildFromText({ text: stored.state.text, finished: Boolean(stored.state.finished || stored.end) })
          emitView(liveDoc.snapshot(), stored.cursor)
        } else {
          emitView(stored.state.snapshot, stored.cursor)
        }
      } else if (mode === "browser") {
        liveDoc = createAnswerDocument(docOptions)
      }
      try {
        return await consumeDurable({
          ...longRunning(retry), stream: server.stream,
          connect: (c, sig) => {
            if (isReload && reloadConnectCursor === null) reloadConnectCursor = { ...c }
            return openLink(c, sig)
          },
          parse: (v) => v, store: durableStore,
          saveEveryFrames: faults.saveEveryFrames ?? 4, saveEveryMs: 10,
          initial: () => (mode === "browser" ? { text: "", finished: false } : { snapshot: emptyAnswerSnapshot }),
          apply: (st, f) => {
            lastFrame = f
            clientHasFrame = true
            const k = `${f.epoch ?? ""}:${f.sequence}`
            if (seen.has(k)) duplicateDeliveries += 1
            seen.add(k)
            delivered.push(f)
            deliveredCount = delivered.length
            return mode === "browser"
              ? (f.data.kind === "delta" ? { text: st.text + f.data.text, finished: false } : f.data.kind === "rewrite" ? { text: f.data.text, finished: false } : f.data.kind === "finish" ? { text: st.text, finished: true } : st)
              : (f.data.kind === "change" ? { snapshot: applyAnswerChange(st.snapshot, f.data.change) } : st)
          },
          snapshot: async () => {
            resyncCount += 1
            const snap = server.snapshot()
            pendingResyncState = snap.state
            return snap
          },
          onState: (cp, phase) => {
            if (phase === "applied") {
              if (resyncCount > 0) tailEvents += 1
              const nextView = mode === "server"
                ? cp.state.snapshot
                : applyWireEvent("browser", liveDoc, view, lastFrame.data)
              emitView(nextView, cp.cursor)
              if (stopAfter > 0 && ++local >= stopAfter) ab.abort(new Error("simulated page crash"))
            } else if (phase === "committed" && pendingResyncState && cp.state === pendingResyncState) {
              pendingResyncState = null
              if (mode === "browser") {
                liveDoc = buildFromText(cp.state)
                emitView(liveDoc.snapshot(), cp.cursor)
              } else {
                emitView(cp.state.snapshot, cp.cursor)
              }
            }
          },
          onDiagnostic, signal: ab.signal,
        })
      } finally { signal?.removeEventListener("abort", fwd) }
    }
    let done
    try {
      if (crashAt > 0) await runPass(crashAt, false).catch((e) => { if (!String(e?.message).includes("simulated page crash")) throw e })
      done = await runPass(0, crashAt > 0)
    } finally {
      await cleanup()
    }
    if (producerError) throw producerError
    if (mode === "browser") {
      if (!lastEmittedSnap || !lastEmittedSnap.finished || done.state.text !== server.text && done.end === undefined) {
        if (liveDoc && !liveDoc.snapshot().finished && done.state.finished) { liveDoc.finish(); emitView(liveDoc.snapshot(), done.cursor) }
        else if (!lastEmittedSnap || !lastEmittedSnap.finished) { liveDoc = buildFromText({ text: done.state.text, finished: true }); emitView(liveDoc.snapshot(), done.cursor) }
      }
    } else if (!lastEmittedSnap || lastEmittedSnap !== done.state.snapshot) {
      emitView(done.state.snapshot, done.cursor)
    }
    return { snapshot: view, end: done.end, cursor: done.cursor, delivered, duplicateDeliveries, resyncCount, tailEvents, restoredCursor, reloadConnectCursor, serverSequences: server.emitted, serverText: server.text, linkStats: link.stats(), streamStats: null }
  }

  let activeConn = null
  const reader = readResumableFrames((c, sig) => { activeConn = openLink(c, sig); return activeConn }, {
    ...longRunning(retry), cursor: { stream: server.stream, afterSequence: 0 }, parse: (v) => v, onDiagnostic, signal,
    async onResync() {
      resyncCount += 1
      const snap = server.snapshot()
      if (mode === "browser") { doc = buildFromText(snap.state); view = doc.snapshot() } else view = snap.state.snapshot
      onSnapshot?.(view, snap.cursor)
      return snap.cursor
    },
  })
  try {
    for await (const { frame, cursor, ack } of reader) {
      clientHasFrame = true
      const k = `${frame.epoch ?? ""}:${frame.sequence}`
      if (seen.has(k)) duplicateDeliveries += 1
      seen.add(k); delivered.push(frame); deliveredCount = delivered.length
      if (resyncCount > 0) tailEvents += 1
      view = applyWireEvent(mode, doc, view, frame.data)
      onSnapshot?.(view, cursor)
      ack()
      if (cancelAt > 0 && delivered.length >= cancelAt && !server.cancelled) activeConn?.sendCancel()
    }
  } finally { await cleanup() }
  if (producerError) throw producerError
  if (mode === "browser" && !view.finished) { doc.finish(); view = doc.snapshot(); onSnapshot?.(view, null) }
  return { snapshot: view, end: reader.ended(), delivered, duplicateDeliveries, resyncCount, tailEvents, restoredCursor: null, reloadConnectCursor: null, serverSequences: server.emitted, serverText: server.text, linkStats: link.stats(), streamStats: reader.stats() }
}
