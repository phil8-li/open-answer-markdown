// Keyed DOM renderer for AnswerSnapshot: touches only changed nodes/rows/items,
// keeps selection and scroll position, and dispatches typed blocks through one map.

import { answerListDepths, readAnswerContent, readAnswerInline, readTaskItem } from "@phil8-li/open-answer-markdown"

const SAFE_URL = /^https?:\/\//i
const el = (doc, tag, cls, text, dir) => {
  const n = doc.createElement(tag)
  if (cls) n.className = cls
  if (dir) n.setAttribute("dir", dir)
  if (text !== undefined) n.textContent = text
  return n
}

function deepEq(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEq(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (let i = 0; i < ka.length; i++) if (!Object.prototype.hasOwnProperty.call(b, ka[i]) || !deepEq(a[ka[i]], b[ka[i]])) return false
  return true
}

function appendRuns(doc, parent, runs) {
  for (const part of readAnswerInline(runs)) {
    if (part.kind === "citation") { const s = el(doc, "sup", "md-cite", `[${part.id}]`); s.setAttribute("data-citation", part.id); parent.appendChild(s); continue }
    if (part.kind === "math") { const s = el(doc, "span", "md-math-inline", part.source); s.setAttribute("data-math", part.display ? "display" : "inline"); parent.appendChild(s); continue }
    const r = part.run
    if (r.code) parent.appendChild(el(doc, "code", "md-code-inline", r.text))
    else if (r.href && SAFE_URL.test(r.href)) { const a = el(doc, "a", "md-link", r.text); a.setAttribute("href", r.href); a.setAttribute("rel", "noopener noreferrer"); a.setAttribute("target", "_blank"); parent.appendChild(a) }
    else if (r.ref) { const s = el(doc, "span", "md-ref", r.text); s.setAttribute("data-ref", r.ref); parent.appendChild(s) }
    else if (r.bold && r.italic) { const s = el(doc, "strong"); s.appendChild(el(doc, "em", "", r.text)); parent.appendChild(s) }
    else if (r.bold) parent.appendChild(el(doc, "strong", "", r.text))
    else if (r.italic) parent.appendChild(el(doc, "em", "", r.text))
    else parent.appendChild(doc.createTextNode(r.text))
  }
}

const buildRow = (doc, cells, tag = "td") => {
  const tr = el(doc, "tr")
  for (const c of cells) { const td = el(doc, tag, "", undefined, "auto"); appendRuns(doc, td, c); tr.appendChild(td) }
  return tr
}

const buildItem = (doc, runs, depth, number) => {
  const li = el(doc, "li", "md-list-item", undefined, "auto")
  li.setAttribute("data-depth", String(depth))
  if (number !== undefined) { li.setAttribute("data-number", String(number)); li.setAttribute("value", String(number)) }
  const task = readTaskItem(runs)
  if (task) {
    const b = el(doc, "span", task.checked ? "md-task md-task-done" : "md-task", task.checked ? "x" : " ")
    b.setAttribute("aria-label", task.checked ? "completed task" : "open task")
    li.appendChild(b); appendRuns(doc, li, task.runs)
  } else appendRuns(doc, li, runs)
  return li
}

export const BLOCK_RENDERERS = {
  heading(node, doc) { const h = el(doc, node.block.level === 1 ? "h2" : node.block.level === 2 ? "h3" : "h4", `md-heading md-h${node.block.level}`, undefined, "auto"); appendRuns(doc, h, node.block.runs); return h },
  p(node, doc) { const p = el(doc, "p", "md-p", undefined, "auto"); appendRuns(doc, p, node.block.runs); return p },
  quote(node, doc) { const q = el(doc, "blockquote", "md-quote", undefined, "auto"); appendRuns(doc, q, node.block.runs); return q },
  callout(_node, doc, c) {
    const box = el(doc, "aside", `md-callout md-callout-${c.tone}`); box.setAttribute("data-tone", c.tone)
    box.appendChild(el(doc, "div", "md-callout-label", c.tone.toUpperCase()))
    const p = el(doc, "p", "md-callout-body", undefined, "auto"); appendRuns(doc, p, c.runs); box.appendChild(p); return box
  },
  list(node, doc) {
    const ul = el(doc, node.block.ordered ? "ol" : "ul", "md-list")
    const marks = node.marks ?? [], depths = marks.length ? answerListDepths(marks.map((m) => m.indent)) : node.block.items.map(() => 0)
    if (node.block.ordered && marks[0]?.number !== undefined && marks[0].number !== 1) ul.setAttribute("start", String(marks[0].number))
    node.block.items.forEach((it, i) => ul.appendChild(buildItem(doc, it, depths[i] ?? 0, marks[i]?.number)))
    return ul
  },
  code(node, doc) {
    const f = el(doc, "figure", "md-code-block")
    if (node.block.lang) f.appendChild(el(doc, "figcaption", "md-code-lang", node.block.lang))
    const pre = el(doc, "pre", "md-pre"); pre.appendChild(el(doc, "code", "", node.block.text)); f.appendChild(pre); return f
  },
  math: (_n, doc, c) => { const b = el(doc, "div", "md-math-block"); b.appendChild(el(doc, "code", "md-math-source", c.source)); return b },
  diff: (_n, doc, c) => {
    const pre = el(doc, "pre", "md-diff")
    for (const l of c.lines) pre.appendChild(el(doc, "div", l.sign === "+" ? "md-diff-add" : l.sign === "-" ? "md-diff-del" : l.sign === "@" ? "md-diff-hdr" : "md-diff-ctx", `${l.sign} ${l.text}`))
    return pre
  },
  embed: (_n, doc, c) => {
    const d = el(doc, "div", "md-embed"); d.appendChild(el(doc, "div", "md-embed-title", c.embed.title, "auto"))
    d.appendChild(el(doc, "div", "md-embed-meta", [c.embed.kind, c.embed.id, c.embed.bytes ? `${c.embed.bytes} B` : ""].filter(Boolean).join(" · ")))
    return d
  },
  footnotes: (_n, doc, c) => {
    const s = el(doc, "section", "md-footnotes")
    for (const n of c.notes) { const r = el(doc, "div", "md-footnote", undefined, "auto"); r.appendChild(el(doc, "span", "md-footnote-id", `[${n.id}] `)); appendRuns(doc, r, n.runs); s.appendChild(r) }
    return s
  },
  table(node, doc) {
    const w = el(doc, "div", "md-table-wrap"), t = el(doc, "table", "md-table"), th = el(doc, "thead"), tb = el(doc, "tbody")
    th.appendChild(buildRow(doc, node.block.header, "th"))
    for (const row of node.block.rows) tb.appendChild(buildRow(doc, row, "td"))
    t.appendChild(th); t.appendChild(tb); w.appendChild(t); return w
  },
  divider: (_n, doc) => el(doc, "hr", "md-divider"),
  tools(node, doc) {
    const s = el(doc, "div", "md-tools"); s.appendChild(el(doc, "div", "md-card-label", "TOOLS"))
    for (const it of node.block.items) { const r = el(doc, "div", "md-tool-row"); r.appendChild(el(doc, "code", "md-tool-name", it.tool)); if (it.target) r.appendChild(el(doc, "span", "md-tool-target", it.target)); s.appendChild(r) }
    return s
  },
  context(node, doc) {
    const s = el(doc, "div", "md-evidence"); s.appendChild(el(doc, "div", "md-card-label", "EVIDENCE"))
    const l = el(doc, "div", "md-ref-list"); for (const ref of node.block.refs) l.appendChild(el(doc, "span", "md-ref-chip", ref)); s.appendChild(l); return s
  },
  chart(node, doc) {
    const s = el(doc, "div", "md-chart"); s.appendChild(el(doc, "div", "md-card-label", `${String(node.block.kind).toUpperCase()} CHART`))
    s.appendChild(el(doc, "div", "md-chart-title", node.block.title, "auto"))
    const seriesList = node.block.series ?? []
    const max = Math.max(1, ...seriesList.flatMap((sr) => sr.values ?? [0]))
    seriesList.forEach((sr, si) => {
      const g = el(doc, "div", "md-chart-series")
      if (sr.label) g.appendChild(el(doc, "div", "md-chart-series-label", sr.label))
      node.block.labels.forEach((lbl, i) => {
        const v = sr.values?.[i] ?? 0, r = el(doc, "div", "md-chart-row"), pct = Math.round((v / max) * 100), bar = el(doc, "span", `md-chart-bar md-chart-bar-${si % 3}`)
        bar.setAttribute("data-pct", String(pct)); if (bar.style) bar.style.width = `${Math.max(4, pct)}%`
        r.appendChild(el(doc, "span", "md-chart-label", lbl)); r.appendChild(bar); r.appendChild(el(doc, "span", "md-chart-val", String(v))); g.appendChild(r)
      })
      s.appendChild(g)
    })
    return s
  },
  options(node, doc) {
    const s = el(doc, "div", "md-options"); s.appendChild(el(doc, "div", "md-card-label", "OPTIONS"))
    if (node.block.prompt) s.appendChild(el(doc, "p", "md-option-heading", node.block.prompt, "auto"))
    for (const o of node.block.options) {
      const r = el(doc, "div", o.recommended ? "md-option md-option-rec" : "md-option", undefined, "auto")
      r.appendChild(el(doc, "strong", "", o.label))
      r.appendChild(el(doc, "span", "md-option-prompt", ` — ${o.prompt}`))
      if (o.description) r.appendChild(el(doc, "span", "md-option-desc", o.description))
      if (o.rationale) r.appendChild(el(doc, "span", "md-option-rationale", o.rationale))
      s.appendChild(r)
    }
    return s
  },
  insights(node, doc) {
    const s = el(doc, "div", "md-insights"); s.appendChild(el(doc, "div", "md-card-label", "INSIGHTS"))
    for (const it of node.block.items) {
      const r = el(doc, "div", "md-insight-row", undefined, "auto")
      r.appendChild(el(doc, "span", "md-insight-label", it.label))
      r.appendChild(el(doc, "strong", "md-insight-val", it.value))
      if (it.description) r.appendChild(el(doc, "span", "md-insight-desc", it.description))
      if (it.action) {
        if (it.action.href && SAFE_URL.test(it.action.href)) {
          const a = el(doc, "a", "md-link md-insight-action", it.action.label)
          a.setAttribute("href", it.action.href); a.setAttribute("rel", "noopener noreferrer"); a.setAttribute("target", "_blank")
          r.appendChild(a)
        } else r.appendChild(el(doc, "span", "md-insight-action", it.action.label))
      }
      s.appendChild(r)
    }
    return s
  },
}

export function renderUnknownBlock(node, doc) {
  const b = el(doc, "div", "md-unknown"), type = String(node.block?.type ?? "unknown")
  b.setAttribute("data-unknown-type", type); b.appendChild(el(doc, "div", "md-card-label", type.toUpperCase()))
  const text = typeof node.block?.text === "string" ? node.block.text : Array.isArray(node.block?.runs) ? node.block.runs.map((r) => r.text ?? "").join("") : JSON.stringify(node.block)
  b.appendChild(el(doc, "p", "md-unknown-text", text, "auto")); return b
}

const resolveKind = (block) => {
  const content = block && typeof block.type === "string" ? readAnswerContent(block) : null
  return { kind: content ? content.kind : block?.type ?? "unknown", content }
}

function renderNode(node, doc) {
  const { kind, content } = resolveKind(node.block)
  const element = (BLOCK_RENDERERS[kind] ?? renderUnknownBlock)(node, doc, content)
  element.setAttribute("data-node-key", node.key)
  element.setAttribute("data-block-kind", kind)
  element.setAttribute("data-settled", node.settled ? "true" : "false")
  return { element, kind }
}

function patchInPlace(old, node, kind, doc) {
  if (old.kind !== kind) return null
  if (kind === "table") {
    const [thead, tbody] = old.element.children[0].children
    let touched = 0
    if (old.block.header !== node.block.header && !deepEq(old.block.header, node.block.header)) { thead.children[0].replaceWith(buildRow(doc, node.block.header, "th")); touched++ }
    const prev = old.block.rows, next = node.block.rows, els = old.rowEls
    for (let i = 0; i < next.length; i++) {
      if (i < prev.length && (prev[i] === next[i] || deepEq(prev[i], next[i]))) continue
      const tr = buildRow(doc, next[i], "td")
      if (i < els.length) { els[i].replaceWith(tr); els[i] = tr } else { tbody.appendChild(tr); els.push(tr) }
      touched++
    }
    while (els.length > next.length) { els.pop().remove(); touched++ }
    return { touched, rowEls: els }
  }
  if (kind === "list" && old.block.ordered === node.block.ordered) {
    const prev = old.block.items, next = node.block.items, marks = node.marks ?? [], pMarks = old.marks ?? []
    const depths = marks.length ? answerListDepths(marks.map((m) => m.indent)) : next.map(() => 0), pDepths = old.depths ?? [], els = old.itemEls
    let touched = 0
    if (node.block.ordered && marks[0]?.number !== pMarks[0]?.number) {
      if (marks[0]?.number !== undefined && marks[0].number !== 1) old.element.setAttribute("start", String(marks[0].number))
      else old.element.removeAttribute("start")
      touched++
    }
    for (let i = 0; i < next.length; i++) {
      if (i < prev.length && (prev[i] === next[i] || deepEq(prev[i], next[i])) && pDepths[i] === depths[i] && pMarks[i]?.number === marks[i]?.number) continue
      const li = buildItem(doc, next[i], depths[i] ?? 0, marks[i]?.number)
      if (i < els.length) { els[i].replaceWith(li); els[i] = li } else { old.element.appendChild(li); els.push(li) }
      touched++
    }
    while (els.length > next.length) { els.pop().remove(); touched++ }
    return { touched, itemEls: els, depths }
  }
  if (kind === "code" && old.block.lang === node.block.lang) {
    if (old.block.text === node.block.text) return { touched: 0 }
    old.element.children[old.element.children.length - 1].children[0].textContent = node.block.text
    return { touched: 1 }
  }
  return null
}

function makeEntry(built, node) {
  const e = { key: node.key, element: built.element, kind: built.kind, block: node.block, marks: node.marks, settled: node.settled }
  if (built.kind === "table") e.rowEls = [...built.element.children[0].children[1].children]
  if (built.kind === "list") { e.itemEls = [...built.element.children]; e.depths = node.marks?.length ? answerListDepths(node.marks.map((m) => m.indent)) : node.block.items.map(() => 0) }
  return e
}

export function createKeyedAnswerRenderer(container, doc = container.ownerDocument) {
  let shown = new Map()
  let order = []
  return {
    update(snapshot) {
      const nodes = snapshot.nodes
      let start = 0
      while (start < order.length && start < nodes.length) {
        const o = order[start], n = nodes[start]
        if (o.key !== n.key || o.block !== n.block || o.marks !== n.marks || o.settled !== n.settled) break
        start++
      }
      let touched = 0, reused = start
      if (start === order.length && start === nodes.length) return { touched: 0, reused, nodes: nodes.length }

      const keep = new Set()
      for (let i = start; i < nodes.length; i++) keep.add(nodes[i].key)
      for (let i = start; i < order.length; i++) {
        if (!keep.has(order[i].key)) { order[i].element.remove(); shown.delete(order[i].key); touched++ }
      }

      const nextOrder = order.slice(0, start)
      let prevEl = start > 0 ? order[start - 1].element : null
      for (let i = start; i < nodes.length; i++) {
        const node = nodes[i], old = shown.get(node.key)
        let e
        if (old && old.block === node.block && old.marks === node.marks) {
          reused++
          if (old.settled !== node.settled) { old.element.setAttribute("data-settled", node.settled ? "true" : "false"); e = { ...old, settled: node.settled }; touched++ }
          else e = old
        } else if (old) {
          const { kind } = resolveKind(node.block)
          if (old.kind === kind && deepEq(old.block, node.block) && deepEq(old.marks, node.marks)) {
            reused++
            if (old.settled !== node.settled) { old.element.setAttribute("data-settled", node.settled ? "true" : "false"); touched++ }
            e = { ...old, block: node.block, marks: node.marks, settled: node.settled }
          } else {
            const p = patchInPlace(old, node, kind, doc)
            if (p) {
              if (old.settled !== node.settled) old.element.setAttribute("data-settled", node.settled ? "true" : "false")
              e = { ...old, ...p, block: node.block, marks: node.marks, settled: node.settled }; reused++; touched += p.touched || (old.settled !== node.settled ? 1 : 0)
            } else { const built = renderNode(node, doc); old.element.replaceWith(built.element); e = makeEntry(built, node); touched++ }
          }
        } else { e = makeEntry(renderNode(node, doc), node); touched++ }
        const place = prevEl ? prevEl.nextElementSibling : container.firstElementChild
        if (place !== e.element) container.insertBefore(e.element, place ?? null)
        prevEl = e.element
        shown.set(node.key, e)
        nextOrder.push(e)
      }
      order = nextOrder
      return { touched, reused, nodes: nodes.length }
    },
    elementForKey: (key) => shown.get(key)?.element ?? null,
    reset() { while (container.firstElementChild) container.firstElementChild.remove(); shown = new Map(); order = [] },
  }
}

export function renderFreshSnapshot(container, snapshot, doc = container.ownerDocument) {
  while (container.children.length > 0) container.children[0].remove()
  createKeyedAnswerRenderer(container, doc).update(snapshot)
}
