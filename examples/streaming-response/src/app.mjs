// Interactive browser controller for the streaming-response reference app.

import { parseAnswerDocument } from "@phil8-li/open-answer-markdown"
import { generateAnswerSteps } from "./producer.mjs"
import { createMemoryCheckpointStore, runStreamingSession } from "./link.mjs"
import { createKeyedAnswerRenderer, renderFreshSnapshot } from "./renderer.mjs"

const SCENARIOS = {
  full: { label: "All constructs + cuts", targetChars: 3400, tableRows: 18, rewrite: true, faults: { cutInsideChar: true, disconnects: 6, duplicateTail: 2 } },
  table500: { label: "500-row table", targetChars: 18000, tableRows: 500, rewrite: false, maxChunk: 180, faults: { cutInsideChar: true, cutInsidePart: true, disconnects: 4, duplicateTail: 2 } },
  reconnect100: { label: "100 reconnects", targetChars: 3600, tableRows: 12, rewrite: false, faults: { disconnects: 100, duplicateTail: 2 } },
  expired: { label: "Expired window (snapshot + tail)", targetChars: 3200, tableRows: 14, rewrite: false, faults: { expiredWindow: true, maxFrames: 12, disconnects: 2 } },
  restart: { label: "Producer restart (new epoch)", targetChars: 3200, tableRows: 14, rewrite: false, faults: { serverRestart: true, disconnects: 1 } },
  outageRewrite: { label: "Rewrite during outage", targetChars: 3200, tableRows: 12, rewrite: true, faults: { rewriteDuringOutage: true, disconnects: 2, delayMs: 3 } },
  crashReload: { label: "Crash & reload (durable)", targetChars: 3200, tableRows: 12, rewrite: true, crashAt: 18, faults: { disconnects: 4, duplicateTail: 2 } },
  cancel: { label: "Cancel mid-stream", targetChars: 3600, tableRows: 24, rewrite: false, cancelAt: 16, faults: { disconnects: 1 } },
}

const $ = (id) => document.getElementById(id)
const output = $("answer-output")
const scrollPane = $("reading-pane")
const renderer = createKeyedAnswerRenderer(output, document)
let activeAbort = null
let runToken = 0
let mode = "browser"

function logLine(msg) {
  const ul = $("fault-log")
  const li = document.createElement("li")
  li.textContent = msg
  ul.prepend(li)
  while (ul.children.length > 40) ul.lastChild.remove()
}

function setStatus(state, text) {
  const badge = $("status-badge")
  badge.dataset.state = state
  badge.textContent = text
}

function setMetric(id, value) { $(id).textContent = String(value) }

function setTheme(dark) {
  document.documentElement.classList.add("disable-transitions")
  document.documentElement.classList.toggle("dark", dark)
  $("theme-toggle").setAttribute("aria-pressed", String(dark))
  $("theme-toggle").textContent = dark ? "Light mode" : "Dark mode"
  requestAnimationFrame(() => document.documentElement.classList.remove("disable-transitions"))
}

function setMode(next) {
  mode = next
  $("mode-browser").setAttribute("aria-pressed", String(next === "browser"))
  $("mode-server").setAttribute("aria-pressed", String(next === "server"))
}

export async function startRun(override = {}) {
  const myRun = ++runToken
  if (activeAbort) activeAbort.abort()
  const ab = new AbortController()
  activeAbort = ab
  const key = override.scenario ?? $("scenario-select").value
  const cfg = SCENARIOS[key] ?? SCENARIOS.full
  const seed = Number(override.seed ?? $("seed-input").value) || 1
  const runMode = override.mode ?? mode
  const stepDelayMs = override.stepDelayMs ?? (key === "reconnect100" ? 0 : 8)

  $("scenario-select").value = key
  $("seed-input").value = String(seed)
  setMode(runMode)
  renderer.reset()
  $("fault-log").textContent = ""
  $("selection-status").textContent = "Select text to test retention"
  setStatus("streaming", "Streaming")
  setMetric("m-mode", runMode === "browser" ? "Browser parse" : "Server parse")
  setMetric("m-wire", "Streaming...")
  setMetric("m-dups", "0 suppressed / 0 resyncs")
  setMetric("m-parity", "Running...")
  logLine(`Started "${cfg.label}" (${runMode}, seed ${seed})`)

  const { steps, finalText } = generateAnswerSteps({
    seed, targetChars: cfg.targetChars, tableRows: cfg.tableRows,
    rewrite: cfg.rewrite, maxChunk: cfg.maxChunk ?? 64,
  })

  let updates = 0, totalTouched = 0, totalReused = 0, domMsTotal = 0, lastSnap = null
  const durableStore = cfg.crashAt ? createMemoryCheckpointStore() : null

  try {
    const res = await runStreamingSession({
      mode: runMode, steps, faults: { ...cfg.faults, seed }, durableStore,
      crashAt: cfg.crashAt ?? 0, cancelAt: cfg.cancelAt ?? 0, stepDelayMs,
      signal: ab.signal,
      onDiagnostic(ev) {
        if (myRun !== runToken) return
        if (ev.type === "reconnect_scheduled") { setStatus("reconnecting", "Reconnecting"); logLine(`Reconnect scheduled (attempt ${ev.attempt ?? "?"})`) }
        else if (ev.type === "resync_required") { setStatus("resyncing", "Resyncing snapshot"); logLine(`Resync required (${ev.code})`) }
        else if (ev.type === "reconnect_succeeded") { setStatus("streaming", "Streaming"); logLine("Reconnected and resumed") }
      },
      onSnapshot(snap, cursor) {
        if (myRun !== runToken) return
        lastSnap = snap
        const t0 = performance.now()
        const stats = renderer.update(snap)
        domMsTotal += performance.now() - t0
        updates += 1; totalTouched += stats.touched; totalReused += stats.reused
        const settled = snap.nodes.filter((n) => n.settled).length
        setMetric("m-nodes", `${settled} settled / ${snap.nodes.length - settled} open`)
        setMetric("m-touched", `${stats.touched} (${totalTouched} total)`)
        setMetric("m-seq", cursor ? `${cursor.epoch ?? "-"} #${cursor.afterSequence}` : `rev ${snap.revision}`)
        setMetric("m-dom", `${(domMsTotal / updates).toFixed(2)} ms`)
      },
    })
    if (myRun !== runToken) return { aborted: true }

    const expected = parseAnswerDocument(res.end === "cancelled" ? res.serverText : finalText)
    const fresh = document.createElement("article")
    if (lastSnap) renderFreshSnapshot(fresh, lastSnap, document)
    const blocksMatch = Boolean(lastSnap) && lastSnap.finished && JSON.stringify(lastSnap.nodes.map((n) => n.block)) === JSON.stringify(expected.nodes.map((n) => n.block))
    const domMatch = Boolean(lastSnap) && output.children.length === fresh.children.length && [...output.children].every((nodeEl, i) => nodeEl.isEqualNode(fresh.children[i]))
    const parityOk = blocksMatch && domMatch
    setStatus(res.end === "cancelled" ? "cancelled" : "completed", res.end === "cancelled" ? "Cancelled" : "Completed")
    setMetric("m-wire", `${res.linkStats.wireBytes.toLocaleString()} B (${res.linkStats.connections} conn)`)
    setMetric("m-dups", `${res.streamStats?.duplicatesSuppressed ?? 0} suppressed / ${res.resyncCount} resyncs`)
    setMetric("m-parity", parityOk ? "Exact match" : "Mismatch")
    logLine(`Finished (${res.end}): ${output.children.length} blocks, parity=${parityOk ? "OK" : "FAIL"}`)
    return { ...res, parityOk, updates, totalTouched, totalReused, lastSnap }
  } catch (err) {
    if (myRun !== runToken || ab.signal.aborted) return { aborted: true }
    setStatus("error", "Error")
    setMetric("m-wire", "Error")
    setMetric("m-parity", "Error")
    logLine(`Error: ${err.message}`)
    return { error: err }
  }
}

$("run-btn").addEventListener("click", () => startRun())
$("cancel-btn").addEventListener("click", () => {
  runToken += 1
  activeAbort?.abort()
  activeAbort = null
  setStatus("cancelled", "Cancelled")
  setMetric("m-wire", "Stopped")
  setMetric("m-parity", "Stopped")
  logLine("Stopped by user")
})
$("theme-toggle").addEventListener("click", () => setTheme(!document.documentElement.classList.contains("dark")))
$("mode-browser").addEventListener("click", () => setMode("browser"))
$("mode-server").addEventListener("click", () => setMode("server"))

document.addEventListener("selectionchange", () => {
  const sel = document.getSelection()
  const inside = sel && sel.rangeCount > 0 && !sel.isCollapsed && output.contains(sel.anchorNode)
  $("selection-status").textContent = inside ? `Selection kept (${sel.toString().slice(0, 28)})` : "Select text to test retention"
})

window.__streamingApp = { startRun, setMode, setTheme, scrollPane, output, renderer, SCENARIOS }
startRun({ scenario: "full", seed: 1, stepDelayMs: 6 })
