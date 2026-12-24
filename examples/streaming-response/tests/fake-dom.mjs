// Minimal deterministic DOM implementation for Node scenario, stress, and DOM benchmark tests.
// Matches the browser DOM subset used by src/renderer.mjs and serializes identically to real DOM.

import { readAnswerInline } from "@phil8-li/open-answer-markdown"

class FakeText {
  constructor(text) { this.nodeType = 3; this.textContent = String(text); this.parentNode = null }
  remove() {
    if (!this.parentNode) return
    const i = this.parentNode.childNodes.indexOf(this)
    if (i >= 0) this.parentNode.childNodes.splice(i, 1)
    this.parentNode = null
  }
}

class FakeElement {
  constructor(tag, doc) {
    this.nodeType = 1
    this.tagName = tag.toUpperCase()
    this.ownerDocument = doc
    this.parentNode = null
    this.childNodes = []
    this.attributes = new Map()
    this.style = {}
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1) }
  get firstElementChild() { return this.childNodes.find((c) => c.nodeType === 1) ?? null }
  get nextElementSibling() {
    if (!this.parentNode) return null
    const list = this.parentNode.childNodes
    for (let i = list.indexOf(this) + 1; i < list.length; i++) if (list[i].nodeType === 1) return list[i]
    return null
  }
  get className() { return this.attributes.get("class") ?? "" }
  set className(v) { if (v) this.attributes.set("class", String(v)); else this.attributes.delete("class") }
  get textContent() { return this.childNodes.map((c) => c.textContent).join("") }
  set textContent(v) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = v === "" || v == null ? [] : [Object.assign(new FakeText(v), { parentNode: this })]
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)) }
  getAttribute(k) { return this.attributes.get(k) ?? null }
  removeAttribute(k) { this.attributes.delete(k) }
  appendChild(node) {
    if (node.parentNode) node.remove()
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }
  insertBefore(node, ref) {
    if (node.parentNode) node.remove()
    node.parentNode = this
    if (!ref) { this.childNodes.push(node); return node }
    const i = this.childNodes.indexOf(ref)
    if (i < 0) this.childNodes.push(node)
    else this.childNodes.splice(i, 0, node)
    return node
  }
  remove() {
    if (!this.parentNode) return
    const i = this.parentNode.childNodes.indexOf(this)
    if (i >= 0) this.parentNode.childNodes.splice(i, 1)
    this.parentNode = null
  }
  replaceWith(next) {
    const p = this.parentNode
    if (!p) return
    if (next.parentNode) next.remove()
    const i = p.childNodes.indexOf(this)
    if (i >= 0) { p.childNodes[i] = next; next.parentNode = p; this.parentNode = null }
  }
}

export function createFakeDocument() {
  const doc = {
    createElement(tag) { return new FakeElement(tag, doc) },
    createTextNode(text) { return new FakeText(text) },
  }
  return doc
}

/** Canonical tree snapshot that works on both FakeElement and real browser Element. */
export function serializeTree(node) {
  if (node.nodeType === 3) return node.textContent
  const attrs = {}
  if (node.attributes instanceof Map) {
    for (const k of [...node.attributes.keys()].sort()) attrs[k] = node.attributes.get(k)
  } else if (node.attributes) {
    for (const a of [...node.attributes].sort((x, y) => x.name.localeCompare(y.name))) {
      if (a.name === "style") continue
      attrs[a.name] = a.value
    }
  }
  return {
    tag: node.tagName.toLowerCase(),
    attrs,
    children: [...node.childNodes].map(serializeTree),
  }
}

/** Independent block-to-DOM content oracle (catches dropped text/fields even if fresh render shares the renderer). */
export function verifyRenderedContent(container, snapshot) {
  const children = container.children
  if (children.length !== snapshot.nodes.length) return `child count ${children.length} != ${snapshot.nodes.length}`
  for (let i = 0; i < snapshot.nodes.length; i++) {
    const node = snapshot.nodes[i], b = node.block, el = children[i]
    const kind = el.getAttribute("data-block-kind"), text = el.textContent
    if (kind === "p" || kind === "heading" || kind === "quote") {
      if (el.getAttribute("dir") !== "auto") return `${kind}[${i}] missing dir=auto`
      for (const part of readAnswerInline(b.runs ?? [])) {
        const want = part.kind === "citation" ? `[${part.id}]` : part.kind === "math" ? part.source : part.run.text
        if (want && !text.includes(want)) return `${kind}[${i}] missing text ${JSON.stringify(want.slice(0, 24))}`
      }
    } else if (kind === "list") {
      if (el.children.length !== b.items.length) return `list[${i}] item count ${el.children.length} != ${b.items.length}`
      const marks = node.marks ?? []
      if (b.ordered && marks[0]?.number > 1 && el.getAttribute("start") !== String(marks[0].number)) return `ol[${i}] start mismatch`
      for (let k = 0; k < b.items.length; k++) {
        const li = el.children[k]
        if (li.getAttribute("dir") !== "auto") return `li[${i}.${k}] missing dir=auto`
        if (marks[k]?.number !== undefined && li.getAttribute("value") !== String(marks[k].number)) return `li[${i}.${k}] value mismatch`
      }
    } else if (kind === "table") {
      const tbody = el.children[0]?.children[1]
      if (!tbody || tbody.children.length !== b.rows.length) return `table[${i}] row count mismatch`
    } else if (kind === "code") {
      if (!text.includes(b.text)) return `code[${i}] missing source text`
    } else if (kind === "options") {
      for (const o of b.options ?? []) {
        if (!text.includes(o.label) || !text.includes(o.prompt)) return `options[${i}] missing label/prompt`
        if (o.rationale && !text.includes(o.rationale)) return `options[${i}] missing rationale`
      }
    } else if (kind === "insights") {
      for (const it of b.items ?? []) {
        if (!text.includes(it.label) || !text.includes(it.value)) return `insights[${i}] missing label/value`
        if (it.action && !text.includes(it.action.label)) return `insights[${i}] missing action label`
      }
    } else if (kind === "chart") {
      if (!text.includes(b.title)) return `chart[${i}] missing title`
      for (const sr of b.series ?? []) {
        if (sr.label && !text.includes(sr.label)) return `chart[${i}] missing series label ${sr.label}`
        for (const v of sr.values ?? []) if (!text.includes(String(v))) return `chart[${i}] missing value ${v}`
      }
    }
  }
  return null
}

/** Content-based DOM identity tracker over real container children, table rows, and list items. */
export function createIdentityTracker(container) {
  let prev = new Map()
  return {
    checks: 0,
    violations: 0,
    check(snapshot) {
      const next = new Map()
      const children = container.children
      for (let i = 0; i < snapshot.nodes.length; i++) {
        const n = snapshot.nodes[i], el = children[i], old = prev.get(n.key)
        const sameRef = Boolean(old && old.block === n.block && old.marks === n.marks)
        const json = sameRef ? old.json : JSON.stringify([n.block, n.marks ?? null])
        if (old && old.json === json) {
          this.checks += 1
          if (old.el !== el) this.violations += 1
        }
        let rows = null, items = null
        if (n.block.type === "table") {
          const trs = el?.children[0]?.children[1]?.children ?? []
          if (sameRef && old.el === el && old.rows) {
            rows = old.rows
            for (let ri = 0; ri < rows.length; ri++) {
              this.checks += 1
              if (rows[ri].el !== trs[ri]) this.violations += 1
            }
          } else {
            rows = n.block.rows.map((r, ri) => ({
              raw: r,
              json: old?.rows?.[ri]?.raw === r ? old.rows[ri].json : JSON.stringify(r),
              el: trs[ri],
            }))
            if (old && old.el === el && old.rows) {
              const len = Math.min(old.rows.length, rows.length)
              for (let ri = 0; ri < len; ri++) {
                if (old.rows[ri].json === rows[ri].json) {
                  this.checks += 1
                  if (old.rows[ri].el !== rows[ri].el) this.violations += 1
                }
              }
            }
          }
        } else if (n.block.type === "list") {
          const lis = el?.children ?? [], marks = n.marks ?? []
          if (sameRef && old.el === el && old.items) {
            items = old.items
            for (let ki = 0; ki < items.length; ki++) {
              this.checks += 1
              if (items[ki].el !== lis[ki]) this.violations += 1
            }
          } else {
            items = n.block.items.map((it, ki) => ({
              raw: it,
              json: old?.items?.[ki]?.raw === it && old.items[ki].mark === marks[ki] ? old.items[ki].json : JSON.stringify([it, marks[ki] ?? null]),
              mark: marks[ki],
              el: lis[ki],
            }))
            if (old && old.el === el && old.items) {
              const len = Math.min(old.items.length, items.length)
              for (let ki = 0; ki < len; ki++) {
                if (old.items[ki].json === items[ki].json) {
                  this.checks += 1
                  if (old.items[ki].el !== items[ki].el) this.violations += 1
                }
              }
            }
          }
        }
        next.set(n.key, { el, block: n.block, marks: n.marks, json, rows, items })
      }
      prev = next
    },
  }
}

/** Count logical server events skipped between consecutive cursor transitions without a resync. */
export function countSequenceGaps(transitions, serverSequences) {
  let gaps = 0
  for (const { epoch, from, to } of transitions) {
    const list = serverSequences?.get(epoch)
    if (!list) continue
    for (const seq of list) if (seq > from && seq < to) { gaps += 1; break }
  }
  return gaps
}
