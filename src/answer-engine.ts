// Internal grammar shared by both streams.
import type { AnswerFenceParser } from "./answer-markdown.ts"
import type { AnswerItemMark } from "./answer-document-types.ts"
import type { AnswerBlock, AnswerRun, AnswerOption, AnswerInsight, AnswerToolRun } from "./types.ts"
import {
  MAX_KIND_DEPTH, chartKind, copyChartKind, escapedDelimiter, formulaCloser, nextDelimiter, splitsSurrogatePair, withoutCR,
} from "./answer-shape.ts"
import { validateAnswerBlocks } from "./schema.ts"
import { parseAnswerChart } from "./answer-chart.ts"

export type Grammar = {
  streaming: boolean
  ranges: boolean
  legacyFences: boolean
  extended: boolean
  accept: (id: string) => boolean
  fences: Readonly<Record<string, AnswerFenceParser>> | undefined
  /** The document grammar: formulas, readable rejected fences, source facts, no premature bold heading. */
  document: boolean
}

export const isAnswerContextReference = (id: string) =>
  /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id)

// ---- Inline text ----

const isHealSpace = (char: string | undefined) => char !== undefined && /\s/.test(char)
// Avoid a trailing $ on astral characters in V8.
function isHealWord(text: string, at: number): boolean {
  if (at === 0) return false
  return /^[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d*]/u.test(text.slice(at - (splitsSurrogatePair(text, at - 1) ? 2 : 1), at))
}

function healOpener(tail: string) {
  let code = -1
  let style: { at: number; kind: "bold" | "italic" } | undefined
  for (let i = 0; i < tail.length; i++) {
    const char = tail[i]
    if ((char !== "*" && char !== "`") || escapedDelimiter(tail, i)) continue
    if (char === "`") {
      code = code === -1 ? i : -1
      continue
    }
    if (style) continue
    const next = tail[i + 1]
    if (next === "*") {
      if (!isHealSpace(tail[i + 2])) style = { at: i, kind: "bold" }
    } else if (!isHealSpace(next) && !isHealWord(tail, i)) style = { at: i, kind: "italic" }
  }
  return code >= 0 && (!style || code < style.at) ? { at: code, kind: "code" as const } : style
}

// Preserve escapes in the href. Carry unmatched parentheses across pieces.
function destination(text: string, start: number, extended: boolean, depth = 0, pairs?: Map<number, number>) {
  const opens: number[] = []
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (extended && text[i] === "(") {
      if (pairs) opens.push(i)
      depth++
    } else if (text[i] === ")") {
      if (!depth) return { end: i, depth }
      if (pairs) pairs.set(opens.pop()!, i)
      depth--
    }
  }
  return { end: text.length, depth }
}

function linkRun(label: string, href: string): AnswerRun {
  const ref = href.startsWith("ref:") ? href.slice(4).trim() : ""
  return ref ? { text: label, ref } : { text: label, link: true, href }
}

// Skip complete destinations.
function pendingLink(text: string, extended: boolean, protectedSpans?: Span[]): { start: number; end: number } | undefined {
  let start = -1
  let span = 0
  let lastClose = text.lastIndexOf(")")
  while (lastClose > 0 && escapedDelimiter(text, lastClose)) lastClose = text.lastIndexOf(")", lastClose - 1)
  for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch !== 91 && ch !== 93 || escapedDelimiter(text, i)) continue
    if (protectedSpans) {
      while (span < protectedSpans.length && protectedSpans[span].end <= i) span++
      if (span < protectedSpans.length && protectedSpans[span].start < i) continue
    }
    if (ch === 91) start = i
    if (ch === 93 && start >= 0) {
      if (i === text.length - 1) return { start, end: i }
      if (text[i + 1] === "(" && (!extended || i > start + 1)) {
        if (i > lastClose) return { start, end: i }
        if (extended) {
          const close = destination(text, i + 2, true).end
          if (close === text.length) return { start, end: i }
          i = close
        }
      }
      start = -1
    }
  }
  if (start >= 0) return { start, end: text.length }
}

function oddBackticks(text: string, start = 0): boolean {
  let odd = false
  for (let i = nextDelimiter(text, "`", start); i >= 0; i = nextDelimiter(text, "`", i + 1)) odd = !odd
  return odd
}

// Formula runs never merge.
const formulas = new WeakSet<AnswerRun>()
const isPlain = (run: AnswerRun) =>
  !run.bold && !run.italic && !run.code && !run.link && !run.ref && !formulas.has(run)

type Span = { start: number; end: number }
// What the scan knows about text that nobody can change any more.
type Decisions = {
  spans: Span[]
  /** First opener that later text can still complete, or the length of the text. */
  open: number
  /** Permit a provisional cut after the next complete span. Record what could undo it. */
  guard?: Set<string>
  /** Openers that failed for ever, but that the healing of an open tail still reads: [from, to). */
  healed: Span[]
}
type InlineScan = { last: number; italicAt: number; formulaAt: number }

function scanInline(text: string, g: Grammar, runs?: AnswerRun[], options: {
  protectedSpans?: Span[]; stopAtFormula?: boolean; decided?: Decisions; links?: number[]
  /** Gets the first opener of each kind that later text can still complete. */
  openers?: Map<string, number>
} = {}): InlineScan {
  const { protectedSpans, stopAtFormula, decided, links, openers } = options
  let last = 0
  let next = 0
  // Preserve complete links when a wider span competes for the same text.
  const keep: number[] = []
  if (g.extended && text.includes("](") && text.indexOf("[") !== text.lastIndexOf("[")) {
    scanInline(text, { ...g, extended: false }, undefined, { links: keep })
  }
  let italicAt = -1
  let bracket = -1
  let paren = -1
  let pairs: Map<number, number> | undefined
  function linkEnd(at: number): number {
    if (bracket < at) {
      bracket = nextDelimiter(text, "]", at + 1)
      if (bracket < 0) bracket = text.length
    }
    if (bracket + 1 >= text.length) return text.length
    if (bracket === at + 1 || text[bracket + 1] !== "(") return -1
    if (paren < bracket + 2) {
      if (g.extended && text.includes("](", bracket + 2)) pairs ??= new Map()
      paren = destination(text, bracket + 2, g.extended, 0, pairs).end
    }
    const close = pairs?.get(bracket + 1) ?? paren
    return close === bracket + 2 && close < text.length ? -1 : close
  }
  let healFrom = -1
  let differentClose = text.length
  const missing = new Set<string>()
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch !== 96 && ch !== 91 && ch !== 42 && !(g.document && (ch === 36 || ch === 92))) continue
    // The scan takes a backslash with the unit after it, so this one is never escaped itself.
    if (ch !== 92 && escapedDelimiter(text, i)) continue
    let end = -1
    let width = 1
    let link = -1
    let open = false
    let heals = false
    let formula = false
    if (ch === 96) {
      end = nextDelimiter(text, "`", i + 1)
      if (end < 0) open = true
      else if (end === i + 1) {
        end = -1
        heals = true
      }
    } else if (ch === 91) {
      end = linkEnd(i)
      if (end === text.length) { open = true; end = -1 }
    } else if (ch === 42) {
      if (text[i + 1] === "*") width = 2
      const body = i + width
      if (g.extended && text[body] === "[") link = linkEnd(body)
      const from = link >= 0 && link < text.length ? link + 1 : body
      // Keep the last style that the default scan can close earlier as context for later links.
      if (decided && from > body && text.slice(body, from).includes("*")) differentClose = i
      if (width === 2) {
        end = nextDelimiter(text, "*", from)
        if (end < 0 || (end > i + 2 && end + 1 === text.length)) {
          end = -1
          open = true
        } else if (end === i + 2 || text.charCodeAt(end + 1) !== 42) {
          end = -1
          heals = true
        }
      } else if (i + 1 === text.length) open = true
      else if (!/\s/.test(text[i + 1])) {
        end = nextDelimiter(text, "*", from)
        if (end < 0) open = true
      }
    } else {
      const closer = formulaCloser(text, i)
      if (!closer) {
        if (i + 1 === text.length) open = true
        if (!open) {
          if (ch === 92) i++
          continue
        }
      } else {
        formula = true
        width = 2
        if (!missing.has(closer)) end = nextDelimiter(text, closer, i + 2)
        if (end < 0) {
          missing.add(closer)
          if (stopAtFormula) return { last, italicAt, formulaAt: i }
          open = true
        } else if (end === i + 2) end = -1
      }
    }
    while (keep[next] <= i) next++
    if (keep[next] < end && !(keep[next] === i + width && link === end - 1)) end = -1
    if (end < 0) {
      if (open && openers) {
        const kind = formula ? text.slice(i, i + 2) : text[i]
        if (!openers.has(kind)) openers.set(kind, i)
      }
      const skip = ch === 92 || (decided && open) ? width - 1 : 0
      if (decided) {
        if (open) {
          // Rewind on a possible closer.
          const guard = ch === 91 ? "]" : ch === 96 || ch === 42 ? text[i] : ""
          if (!decided.guard || last || !guard || (!decided.guard.has(guard) && text.includes(guard, ch === 91 ? 0 : i + width))) {
            decided.open = i
            break
          }
          decided.guard.add(guard)
        }
        // Keep the preceding scalar for healing.
        if ((heals || open) && healFrom < 0) healFrom = Math.max(last, i - 2)
      }
      i += skip
      continue
    }
    if (links && ch === 91) links.push(i)
    if (protectedSpans && (ch === 96 || formula)) protectedSpans.push({ start: i, end: end + width })
    if (runs) {
      if (i > last) runs.push({ text: text.slice(last, i) })
      if (ch === 91 || link === end - 1) {
        const start = ch === 91 ? i : i + width
        const run = linkRun(text.slice(start + 1, bracket), text.slice(bracket + 2, ch === 91 ? end : link))
        if (ch === 42) run[width === 2 ? "bold" : "italic"] = true
        runs.push(run)
      } else if (formula) {
        const run = { text: text.slice(i, end + 2) }
        formulas.add(run)
        runs.push(run)
      } else {
        runs.push({ text: text.slice(i + width, end), [ch === 96 ? "code" : width === 2 ? "bold" : "italic"]: true })
      }
    }
    if (decided) {
      if (i > differentClose && (ch === 91 || ch === 96 || link === end - 1)) differentClose = text.length
      if (healFrom >= 0) decided.healed.push({ start: healFrom, end: end + width })
      healFrom = -1
      decided.spans.push({ start: i, end: end + width })
    }
    italicAt = ch === 42 && width === 1 ? i : -1
    last = end + width
    i = last - 1
  }
  if (decided) {
    decided.open = Math.min(decided.open, differentClose)
    if (healFrom >= 0) decided.healed.push({ start: healFrom, end: Infinity })
  }
  return { last, italicAt, formulaAt: -1 }
}

function beforePendingDestination(text: string, g: Grammar): string {
  if (!text.includes("](")) return text
  const spans: Span[] = []
  if (text.includes("`") || (g.document && /[$\\]/.test(text))) scanInline(text, g, undefined, { protectedSpans: spans })
  const pending = pendingLink(text, g.extended, g.extended && spans.length ? spans : undefined)
  if (!pending || text[pending.end + 1] !== "(") return text
  if (!g.extended && spans.some(s => s.start < pending.start && pending.start < s.end)) return text
  const prefix = text.slice(0, pending.start)
  if (prefix.includes("`") && oddBackticks(prefix, scanInline(prefix, g).last)) return text
  return text.slice(0, pending.end + 1)
}

function pendingLabel(tail: string, g: Grammar, end?: InlineEnd): string {
  if (!tail.includes("[") || oddBackticks(tail)) return tail
  const pending = pendingLink(tail, g.extended)
  if (!pending) return tail
  if (end && pending.end < tail.length) end.endsOpen = false
  return tail.slice(0, pending.start) + tail.slice(pending.start + 1, pending.end)
}

const MARKER = /[`*\[]/
const MATH_MARKER = /[`*\[$\\]/

/** `endsOpen` is set when ordinary characters after `source` would only make the last run longer. */
type InlineEnd = {
  endsOpen: boolean
  depth?: number
  tick?: boolean
  star?: boolean
  paren?: boolean
  /** Where the runs start in the source, and whether one of them is a complete span. */
  starts?: number[]
  hasSpan?: boolean
}

function parseInlineRuns(source: string, streaming: boolean, g: Grammar, hasPrefix = false,
  end?: InlineEnd): AnswerRun[] {
  if (!(g.document ? MATH_MARKER : MARKER).test(source)) return [{ text: source }]
  const runs: AnswerRun[] = []
  if (!streaming) {
    const { last } = scanInline(source, g, runs)
    if (last < source.length) {
      runs.push({ text: source.slice(last) })
      if (end) end.endsOpen = true
    }
    return runs.length || hasPrefix ? runs : [{ text: source }]
  }
  // Open formulas stay raw.
  const visible = beforePendingDestination(source, g)
  const formulaAt = g.document ? scanInline(visible, g, undefined, { stopAtFormula: true }).formulaAt : -1
  const text = formulaAt < 0 ? visible : visible.slice(0, formulaAt)
  const last: InlineEnd = { endsOpen: text.length === source.length, starts: end?.starts }
  healInline(text, g, runs, formulaAt < 0, last)
  if (end) {
    end.endsOpen = formulaAt >= 0 || last.endsOpen
    end.hasSpan = last.hasSpan
    if (formulaAt < 0 && text.length < source.length) {
      const openers = new Map<string, number>()
      const spans: Span[] = []
      scanInline(text, g, undefined, { openers, protectedSpans: spans })
      end.tick = openers.has("`")
      end.star = openers.has("*") && spans.length > 0
      end.paren = g.extended && spans.length > 0 && text.indexOf("[") !== text.lastIndexOf("[")
      end.depth = destination(source, text.length + 1, g.extended).depth
    }
  }
  if (formulaAt >= 0) {
    if (end?.starts) end.starts[runs.length] = formulaAt
    const raw = { text: source.slice(formulaAt) }
    formulas.add(raw)
    runs.push(raw)
  }
  return runs.length || hasPrefix ? runs : [{ text: "" }]
}

// At the end, `**bold*` can still become bold.
function healInline(text: string, g: Grammar, runs: AnswerRun[], isEnd: boolean, end: InlineEnd) {
  const { last, italicAt } = scanInline(text, g, runs)
  end.hasSpan = last > 0
  if (last === text.length) {
    end.endsOpen = false
    const before = runs.at(-2)
    if (!isEnd || !before || !isPlain(before) || !before.text.endsWith("*")) return
    const span = runs.at(-1)!
    if (italicAt > 0 && !escapedDelimiter(text, italicAt - 1)) {
      delete span.italic
      span.bold = true
      before.text = before.text.slice(0, -1)
    } else if (g.extended && (span.link || span.ref) && !span.bold && !span.italic) {
      const opener = healOpener(before.text)
      if (opener && opener.kind !== "code" && opener.at + (opener.kind === "bold" ? 2 : 1) === before.text.length) {
        span[opener.kind] = true
        before.text = before.text.slice(0, opener.at)
      }
    }
    if (!before.text) runs.splice(-2, 1)
    return
  }
  const tail = text.slice(last)
  const opener = healOpener(tail)
  if (!opener) {
    if (end.starts) end.starts[runs.length] = last
    runs.push({ text: pendingLabel(tail, g, end) })
    return
  }
  const prefix = tail.slice(0, opener.at)
  if (prefix) {
    if (end.starts) end.starts[runs.length] = last
    runs.push({ text: pendingLabel(prefix, g) })
  }
  const from = last + opener.at + (opener.kind === "bold" ? 2 : 1)
  if (end.starts) end.starts[runs.length] = from
  if (opener.kind === "code") {
    const body = tail.slice(opener.at + 1)
    if (body) runs.push({ text: body, code: true })
    else end.endsOpen = false
    return
  }
  const start = opener.at + (opener.kind === "bold" ? 2 : 1)
  let stop = tail.length
  if (opener.kind === "bold") {
    while (stop > start && tail[stop - 1] === "*" && !escapedDelimiter(tail, stop - 1)) stop--
  }
  const body = tail.slice(start, stop)
  if (!body.trim()) {
    end.endsOpen = false
    return
  }
  runs.push({ text: pendingLabel(body, g, end), [opener.kind]: true })
}

// ---- Lines ----

const BREAK = /[\r\u2028\u2029]/

const ATX = /^(#{1,3})\s+/

function atxLevel(line: string): number {
  if (line.charCodeAt(0) !== 35) return 0
  const atx = ATX.exec(line)
  return atx && atx[0].length < line.length && !BREAK.test(line.slice(atx[0].length)) ? atx[1].length : 0
}

function boldStar(line: string, g: Grammar) {
  const star = line.indexOf("*", 2)
  if (g.extended && line.startsWith("**[")) {
    const label = nextDelimiter(line, "]", 3)
    if (label > 3 && line[label + 1] === "(") {
      const end = destination(line, label + 2, true).end
      if (end + 1 >= line.length && !/^\*\*:?$/.test(line.slice(star))) return -1
      if (end > label + 2 && line[end + 1] === "*") return end + 1
    }
  }
  return star
}

function isWholeBold(line: string, g: Grammar): boolean {
  if (!line.startsWith("**")) return false
  const star = boldStar(line, g)
  return star > 2 && !escapedDelimiter(line, star) && /^\*\*:?$/.test(line.slice(star))
}

function asHeading(line: string, streaming: boolean, g: Grammar, bold = true): Extract<AnswerBlock, { type: "heading" }> | null {
  const level = atxLevel(line)
  if (level) {
    return {
      type: "heading",
      level: level as 1 | 2 | 3,
      runs: parseInlineRuns(line.slice(level).trimStart(), streaming, g),
    }
  }
  if (bold && isWholeBold(line, g)) {
    const colon = line.endsWith(":")
    const runs = parseInlineRuns(colon ? line.slice(0, -1) : line, false, g)
    if (colon && !runs[0].link && !runs[0].ref) runs[0].text += ":"
    else if (colon) runs.push({ text: ":" })
    return { type: "heading", level: 3, runs }
  }
  return null
}

const TABLE_SEP_RE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/

const SINGLE_SEP = /^\|\s*:?-{2,}:?\s*\|$/
const singleHeader = (line: string) => line[0] === "|" && line.length > 1 && nextDelimiter(line, "|", 1) === line.length - 1
const tableStart = (line: string, sep: string, g: Grammar) =>
  TABLE_SEP_RE.test(sep) || (g.extended && SINGLE_SEP.test(sep) && singleHeader(line))

const DIVIDER_RE = /^ {0,3}([-*_])( *\1){2,}$/
const QUOTE_RE = /^>\s?(.*)$/

function isDivider(line: string): boolean {
  const first = line.charCodeAt(0)
  return (first === 45 || first === 42 || first === 95) && DIVIDER_RE.test(line)
}

const NUMBER = /^\d+[.)]\s+/
const BULLET = /^[-*•]\s+/

function itemMarker(line: string): string | null {
  const first = line.charCodeAt(0)
  const marker = first >= 48 && first <= 57 ? NUMBER.exec(line)
    : first === 45 || first === 42 || first === 8226 ? BULLET.exec(line) : null
  if (!marker || marker[0].length === line.length || BREAK.test(line.slice(marker[0].length))) return null
  return marker[0]
}

const isOrdered = (marker: string) => marker.charCodeAt(0) >= 48 && marker.charCodeAt(0) <= 57

/** Number of backticks that open a fence on this trimmed line, or 0. */
function fenceWidth(line: string, legacy: boolean): number {
  if (line.charCodeAt(0) !== 96) return 0
  if (legacy) return line.startsWith("```") ? 3 : 0
  let width = 1
  while (line.charCodeAt(width) === 96) width++
  return width >= 3 && line.indexOf("`", width) < 0 ? width : 0
}

const ONLY_TICKS = /^`+$/

function closesFence(raw: string, width: number, legacy: boolean): boolean {
  let start = 0
  while (start < raw.length && (raw.charCodeAt(start) === 32 || raw.charCodeAt(start) === 9)) start++
  const code = raw.charCodeAt(start)
  if (code !== 96 && code > 32 && code < 128) return false
  const line = raw.trim()
  return legacy ? line.startsWith("```") : line.length >= width && ONLY_TICKS.test(line)
}

const closesFormula = (line: string) => line === "$$" || line === "\\]"
/** This line ends the fence or the formula. */
const closes = ({ width }: FenceInfo, raw: string, g: Grammar) => (width ? closesFence(raw, width, g.legacyFences) : closesFormula(raw.trim()))
const opensFormula = (line: string) => line === "$$" || line === "\\["

// Tables need one more line.
function startsBlock(line: string, complete: boolean, g: Grammar): boolean {
  switch (line.charCodeAt(0)) {
    case 96: return fenceWidth(line, g.legacyFences) > 0
    case 62: return QUOTE_RE.test(line)
    case 35: return atxLevel(line) > 0
    case 36: case 92: return g.document && complete && opensFormula(line)
    case 95: return isDivider(line)
    case 42: if ((complete || !provisional(g)) && isWholeBold(line, g)) return true
    // falls through
    default: return isDivider(line) || itemMarker(line) !== null
  }
}

// Could more text change startsBlock?
function isUndecided(line: string, afterPipe: boolean, g: Grammar): boolean {
  if (afterPipe && /^[|:\-\s]*$/.test(line)) return true
  switch (line.charCodeAt(0)) {
    case 96: return line.length < 3 ? /^`+$/.test(line) : fenceWidth(line, g.legacyFences) > 0
    case 62: return true
    case 35: return /^#{1,3}(?:\s|$)/.test(line)
    case 36: case 92: return g.document && (opensFormula(line) || line === "$" || line === "\\")
    case 95: return /^_(?: *_)*$/.test(line)
    case 42: if (line.startsWith("**")) {
      const star = boldStar(line, g)
      if (star < 0 || /^\*(?:\*:?)?$/.test(line.slice(star))) return true
    }
    // falls through
    default: return /^([-*])(?: *\1)*$/.test(line) || /^[-*•](?:\s|$)/.test(line) || /^\d+(?:$|[.)](?:\s|$))/.test(line)
  }
}

const provisional = (g: Grammar) => g.document && g.streaming

/** Columns of white space before the text. A tab goes to the next multiple of 4. */
function indentOf(raw: string): number {
  let columns = 0
  for (let i = 0; i < raw.length && !raw[i].trim(); i++) columns = raw.charCodeAt(i) === 9 ? (Math.floor(columns / 4) + 1) * 4 : columns + 1
  return columns
}

function markOf(raw: string, marker: string): AnswerItemMark {
  const digits = isOrdered(marker) ? /^\d+/.exec(marker)![0] : ""
  const indent = indentOf(raw)
  return Object.freeze(digits && digits.length <= 9 ? { indent, number: Number(digits) } : { indent })
}

// Escaped pipes work inside code too.
function splitCells(line: string, g: Grammar): string[] {
  if (!g.extended || !line.includes("\\|")) return line.split("|")
  const cells: string[] = []
  let start = 0
  for (;;) {
    const next = nextDelimiter(line, "|", start)
    cells.push(line.slice(start, next < 0 ? line.length : next).replaceAll("\\|", "|"))
    if (next < 0) return cells
    start = next + 1
  }
}

function parseTableRow(line: string, streaming: boolean, g: Grammar): AnswerRun[][] {
  const cells = splitCells(line.replace(/^\|/, ""), g)
  if (cells.length > 1 && !cells.at(-1)) {
    cells.pop()
    streaming = false
  }
  return cells.map((cell, i) => parseInlineRuns(cell.trim(), streaming && i === cells.length - 1, g))
}

// ---- Structured fences ----

const withoutBullet = (line: string) => line.replace(/^[-*•]\s+/, "").trim()

function parseToolLine(line: string): AnswerToolRun | null {
  const body = withoutBullet(line)
  if (!body) return null
  const split = body.indexOf("::")
  if (split === -1) return { tool: body }
  const tool = body.slice(0, split).trim()
  const target = body.slice(split + 2).trim()
  if (!tool) return null
  return target ? { tool, target } : { tool }
}

function parseOptionLine(line: string): AnswerOption | null {
  const body = withoutBullet(line)
  if (!body) return null
  const parts = body.split("::")
  const label = parts[0].trim()
  if (!label) return null
  if (parts.length === 1) return { label, prompt: label }
  const prompt = parts[1].trim() || label
  const rationale = parts.slice(2).join("::").trim()
  if (!rationale) return { label, prompt }
  return { label, prompt, recommended: true, rationale }
}

function parseInsightLine(line: string): AnswerInsight | null {
  const body = withoutBullet(line)
  if (!body) return null
  const parts = body.split("::").map((part) => part.trim())
  const label = parts.shift() ?? ""
  const value = parts.shift() ?? ""
  if (!label || !value) return null

  let action: AnswerInsight["action"]
  const actionMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(parts.at(-1) ?? "")
  if (actionMatch) {
    const actionLabel = actionMatch[1].trim()
    const href = actionMatch[2].trim()
    if (actionLabel && href) {
      action = { label: actionLabel, href }
      parts.pop()
    }
  }

  return newInsight(label, value, parts.join(" :: ").trim() || undefined, action)
}

/** Absent parts leave no key. */
const newInsight = (label: string, value: string, description?: string, action?: AnswerInsight["action"]): AnswerInsight => ({
  label, value, ...(description !== undefined ? { description } : {}), ...(action ? { action } : {}),
})

function parseInsightValue(value: unknown): AnswerInsight | null {
  if (!value || typeof value !== "object") return null
  const item = value as Record<string, unknown>
  const { label } = item
  if (typeof label !== "string" || !label.trim() || typeof item.value !== "string" || !item.value.trim()) return null
  if (item.description !== undefined && typeof item.description !== "string") return null

  let action: AnswerInsight["action"]
  if (item.action !== undefined) {
    if (!item.action || typeof item.action !== "object") return null
    const candidate = item.action as Record<string, unknown>
    if (typeof candidate.label !== "string" || typeof candidate.href !== "string") return null
    action = { label: candidate.label, href: candidate.href }
  }

  return newInsight(label, item.value, item.description, action)
}

/** Each unpaired surrogate becomes U+FFFD, so the length does not change. */
export const wellFormed = (text: string) => /[\ud800-\udfff]/.test(text)
  ? text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (unit) => (unit.length === 2 ? unit : "\ufffd")) : text

// Strings of a document are well-formed, also when they come from a JSON escape or a host handler. A key without a value
// is dropped: the block schema ignores it, JSON loses it, and a receiver knows no other names.
function wellFormedTree<T>(value: T): T {
  if (typeof value === "string") return wellFormed(value) as T
  if (Array.isArray(value)) for (let i = 0; i < value.length; i++) value[i] = wellFormedTree(value[i])
  else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (record[key] === undefined) delete record[key]
      else record[key] = wellFormedTree(record[key])
    }
  }
  return value
}

type Structured = { block: AnswerBlock; dropped: number }

function readInsightsJSON(source: string, g: Grammar): Structured | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    return null
  }
  const values = Array.isArray(parsed) ? parsed : [parsed]
  const items = values.map(parseInsightValue).filter((item) => item !== null)
  if (!items.length) return null
  const block: AnswerBlock = { type: "insights", items: items as [AnswerInsight, ...AnswerInsight[]] }
  return { block: g.document ? wellFormedTree(block) : block, dropped: values.length - items.length }
}

// Deeper arrays in `chart.kind` make the whole chart of a document code.
const isKindTooDeep = (kind: unknown) => !chartKind(kind, MAX_KIND_DEPTH)

function readChart(source: string, g: Grammar): Structured | null {
  const chart = parseAnswerChart(source)
  if (chart && g.document) {
    if (isKindTooDeep(chart.kind)) return null
    chart.title = wellFormed(chart.title)
    chart.labels = chart.labels.map(wellFormed)
    for (const entry of chart.series) entry.label = wellFormed(entry.label)
  }
  return chart && { block: chart, dropped: 0 }
}

/** A later recommendation loses its flag: the first one wins. */
const unrecommended = (option: AnswerOption): AnswerOption => ({ ...option, recommended: undefined })

type FenceInfo = { width: number; info: string; token: string; tag: string; lang: string | undefined }

const SPACE = /\s/
const LANGUAGE = /^[\w+#.-]+/

function readFenceInfo(line: string, width: number): FenceInfo {
  const info = line.slice(width).trimStart()
  if (!info) return { width, info, token: "", tag: "", lang: undefined }
  const space = info.search(SPACE)
  const token = space < 0 ? info : info.slice(0, space)
  return { width, info, token, tag: token.toLowerCase(), lang: LANGUAGE.exec(token)?.[0] }
}

const FORMULA: FenceInfo = { width: 0, info: "", token: "", tag: "", lang: "math" }

/** The fence or the formula that this trimmed line opens. */
function opening(line: string, complete: boolean, g: Grammar): FenceInfo | undefined {
  const width = fenceWidth(line, g.legacyFences)
  if (width) return readFenceInfo(line, width)
  if (g.document && complete && opensFormula(line)) return FORMULA
}

const isBuiltIn = (tag: string) =>
  tag === "chart" || tag === "options" || tag === "insights" || tag === "tools" || tag === "context"

/** The info line, when it says more than the block already does. */
function infoFact(fence: FenceInfo, block: AnswerBlock): string | undefined {
  const known = block.type === "code" ? block.lang : isBuiltIn(fence.tag) ? fence.tag : fence.token
  return fence.info && fence.info !== known ? fence.info : undefined
}

/** A list that a host handler returned: its items have no source line, so each one gets the columns before the fence. */
const listFacts = (block: AnswerBlock, indent: number): Partial<BlockFacts> | undefined =>
  block.type === "list" ? { indent: 0, marks: ownList(block.items.map(() => Object.freeze({ indent }))) } : undefined

/**
 * What the host said about the last line of a fence before that line had its newline: an ID, or a closing line without `id`.
 * `line` counts from the line after the opening one of the fence at `at`.
 */
export type Verdict = { at: number; line: number; id?: string; said: boolean | AnswerBlock | null }

/** Ask the host about one line. In a document a line that later updates read again (`isOpen`) keeps its answer. */
function ask<T extends Verdict["said"]>(out: Reader, g: Grammar, at: number, line: number, isOpen: boolean, call: () => T, id?: string): T {
  if (!g.document) return call()
  const known = out.verdict
  if (known && known.at === at && known.line === line && known.id === id) return known.said as T
  const said = call()
  if (isOpen) out.verdict = { at, line, id, said }
  return said
}

const stripNewlines = (source: string) => {
  let length = source.length
  while (length && source.charCodeAt(length - 1) === 10) length--
  return source.slice(0, length)
}

// The whole body of one fence that starts at `at`. The incremental reader below must agree with it for every split.
// `isLast`: its last line has no newline.
function readFenceBody(fence: FenceInfo, body: string[], closed: boolean, g: Grammar, out: Reader, at: number, isLast: boolean): (Structured & { withheld: number }) | number {
  const { tag } = fence
  if (!isBuiltIn(tag)) {
    const source = body.join("\n")
    const custom = closed && g.fences ? ask(out, g, at, body.length, isLast, () => customFence(g, fence.token, source)) : null
    return { block: custom ?? { type: "code", text: stripNewlines(source), lang: fence.lang }, dropped: 0, withheld: 0 }
  }
  const source = body.join("\n")
  const counts = { recommended: false, dropped: 0, withheld: 0 }
  let block: AnswerBlock | null = null
  if (tag === "chart") block = readChart(source, g)?.block ?? null
  else if (modeOf(tag, source) === "json") {
    const read = readInsightsJSON(source.trim(), g)
    if (read) return { ...read, withheld: 0 }
  } else {
    const entries: unknown[] = []
    for (let i = 0; i < body.length; i++) {
      const isOpen = isLast && !closed && i === body.length - 1
      addEntry(tag, body[i], g, (id) => ask(out, g, at, i, isOpen, () => g.accept(id), id), entries, counts)
    }
    if (entries.length) block = { type: tag, [childKey({ type: tag } as AnswerBlock)!]: entries } as unknown as AnswerBlock
  }
  const { dropped, withheld } = counts
  if (block) return { block, dropped, withheld }
  if (tag === "context") return withheld
  if (tag === "chart") return { block: { type: "code", lang: "chart", text: source }, dropped: 0, withheld: 0 }
  // Schema v1 output documents the drop of an invalid special fence. A document shows its text.
  if (!g.document || !source.trim()) return 0
  return { block: { type: "code", text: stripNewlines(source), lang: tag }, dropped: 0, withheld: 0 }
}

const hasHandler = ({ fences }: Grammar, tag: string) => !!fences && tag !== "" && Object.hasOwn(fences, tag)

function customFence(g: Grammar, tag: string, body: string): AnswerBlock | null {
  if (!hasHandler(g, tag)) return null
  try {
    const block = structuredClone(g.fences![tag](body, tag))
    if (!block || !validateAnswerBlocks([block]).valid) return null
    if (g.document && block.type === "chart" && isKindTooDeep(block.kind)) return null
    return g.document ? wellFormedTree(cloneAnswerBlock(block)) : cloneAnswerBlock(block)
  } catch {
    return null
  }
}

// ---- Copies and comparison ----

function cloneRuns(runs: AnswerRun[]): AnswerRun[] {
  const copies = new Array<AnswerRun>(runs.length)
  for (let i = 0; i < runs.length; i++) copies[i] = { ...runs[i] }
  return copies
}

export function cloneAnswerBlock(block: AnswerBlock): AnswerBlock {
  switch (block.type) {
    case "p":
    case "quote":
      return { type: block.type, runs: cloneRuns(block.runs) }
    case "heading":
      return { type: "heading", level: block.level, runs: cloneRuns(block.runs) }
    case "list":
      return { type: "list", ordered: block.ordered, items: block.items.map(cloneRuns) }
    case "code":
      return { type: "code", text: block.text, lang: block.lang }
    case "table":
      return {
        type: "table",
        header: block.header.map(cloneRuns),
        rows: block.rows.map((row) => row.map(cloneRuns)),
      }
    case "divider":
      return { type: "divider" }
    case "options":
      return {
        type: "options",
        ...(block.prompt !== undefined ? { prompt: block.prompt } : {}),
        options: block.options.map((option) => ({ ...option })),
      }
    case "insights":
      return {
        type: "insights",
        items: block.items.map((item) => ({
          ...item,
          ...(item.action ? { action: { ...item.action } } : {}),
        })) as [AnswerInsight, ...AnswerInsight[]],
      }
    case "tools":
      return { type: "tools", items: block.items.map((item) => ({ ...item })) }
    case "context":
      return { type: "context", refs: [...block.refs] }
    case "chart":
      return {
        type: "chart",
        title: block.title,
        kind: copyChartKind(block.kind) as typeof block.kind,
        labels: [...block.labels],
        series: block.series.map((entry) => ({
          label: entry.label,
          values: [...entry.values],
        })),
      }
    default: {
      const _exhaustive: never = block
      return structuredClone(_exhaustive)
    }
  }
}

// The v1 AST has bounded depth except for the legacy singleton chart.kind
// arrays. Walk those iteratively, including during structural comparison.
function freezeTree(value: unknown): void {
  while (Array.isArray(value) && value.length === 1) {
    Object.freeze(value)
    value = value[0]
  }
  if (value === null || typeof value !== "object") return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) freezeTree(value[i])
  } else {
    const record = value as Record<string, unknown>
    for (const key in record) {
      if (Object.hasOwn(record, key)) freezeTree(record[key])
    }
  }
  Object.freeze(value)
}

export function sameTree(a: unknown, b: unknown): boolean {
  while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
    a = a[0]
    b = b[0]
  }
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !sameTree(left[key], right[key])) return false
  }
  return true
}

// ---- The whole grammar ----

/** What a v1 block cannot say. Offsets are absolute. Only the document grammar fills them. */
export type BlockFacts = { start: number; indent: number; marks?: Shared<AnswerItemMark>; info?: string; dropped: number }

/** Blocks in source order. `facts` has one entry for each block in the document grammar, and is empty in v1. */
export type Reading = { blocks: AnswerBlock[]; facts: BlockFacts[]; withheld: number }

type Reader = Reading & {
  /** Every block so far is final and the next one starts at `offset`. `v1` is the boundary that 0.1.0 counts. Returns true to stop. */
  settle?: (offset: number, line: number, v1: boolean) => boolean
  /** The fence after the last boundary needs the host and is still open, or its closing line is. True: leave it to the caller, who reads it
   * into a checkpoint, so the host is asked once. */
  leave?: () => boolean
  verdict?: Verdict
  fenced?: boolean
}

export const reading = (): Reading => ({ blocks: [], facts: [], withheld: 0 })

/** Read complete blocks from `text`, which starts at `offset` on `firstLine`. This is the oracle for the engine below. */
export function readBlocks(text: string, g: Grammar, out: Reader = reading(), offset = 0, firstLine = 1): Reading {
  const lines = text.split("\n")
  if (text.includes("\r")) {
    for (let i = 0; i < lines.length - 1; i++) lines[i] = withoutCR(lines[i])
  }
  // Offsets are asked for in rising order, so one walk over the newlines finds them all.
  let knownLine = 0
  let knownAt = 0
  const startOf = (line: number) => {
    for (; knownLine < line; knownLine++) knownAt = text.indexOf("\n", knownAt) + 1
    return offset + knownAt
  }
  const lastLine = lines.length - 1
  const tailLine = g.streaming ? lines.length - (lines[lastLine].trim() ? 1 : 2) : -1
  const { blocks, facts } = out
  const settle = (line: number, v1: boolean) => (out.settle !== undefined && out.settle(startOf(line), firstLine + line, v1))
  const emit = (block: AnswerBlock, start: number, end = start, more?: Partial<BlockFacts>) => {
    if (g.document || g.ranges) {
      const at = startOf(start)
      if (g.ranges) attachRange(block, at, firstLine + start, startOf(end) + lines[end].length, firstLine + end)
      if (g.document) facts.push({ start: at, indent: more?.marks ? 0 : indentOf(lines[start]), dropped: 0, ...more })
    }
    blocks.push(block)
  }
  let i = 0
  let paragraph: string[] = []
  let list: { ordered: boolean; items: string[]; marks: AnswerItemMark[] } | null = null

  const flushParagraph = (streaming = false) => {
    if (!paragraph.length) return
    const start = i - paragraph.length
    const joined = paragraph.length === 1 ? paragraph[0] : paragraph.join(" ")
    paragraph = []
    // A provisional bold heading waits for its newline.
    const bold = !(provisional(g) && i > lastLine)
    emit(asHeading(joined, streaming, g, bold) ?? { type: "p", runs: parseInlineRuns(joined, streaming, g) }, start, i - 1)
  }
  const flushList = (streaming = false) => {
    if (!list) return
    const last = list.items.length - 1
    const { ordered, items, marks } = list
    list = null
    emit({
      type: "list",
      ordered: ordered || undefined,
      items: items.map((item, index) => parseInlineRuns(item, streaming && index === last, g)),
    }, i - items.length, i - 1, g.document ? { marks: ownList(marks) } : undefined)
  }
  const flushBlock = (streaming = false) => {
    flushParagraph(streaming)
    flushList(streaming)
  }
  /** Ends the block before line `i`, where another one starts. Returns true to stop. */
  const start = () => {
    flushBlock()
    return i < lastLine && settle(i, false)
  }

  for (; i < lines.length; i++) {
    const line = lines[i].trim()
    const complete = i < lastLine

    const fence = opening(line, complete, g)
    if (fence) {
      if (start()) return out
      const first = i
      i++
      while (i < lines.length && !closes(fence, lines[i], g)) i++
      const closed = i < lines.length
      out.fenced = !closed
      const asks = fence.tag === "context" || (closed && !isBuiltIn(fence.tag) && hasHandler(g, fence.token))
      if (asks && complete && i >= lastLine && out.leave?.()) return out
      const read = readFenceBody(fence, lines.slice(first + 1, i), closed, g, out, g.document ? startOf(first) : 0, i >= lastLine)
      if (typeof read === "number") out.withheld += read
      else {
        out.withheld += read.withheld
        emit(read.block, first, closed ? i : lastLine, g.document
          ? { info: infoFact(fence, read.block), dropped: read.dropped, ...listFacts(read.block, indentOf(lines[first])) } : undefined)
      }
      if (closed && i < lastLine && settle(i + 1, true)) return out
      continue
    }

    if (line.includes("|") && complete && tableStart(line, lines[i + 1].trim(), g)) {
      // An open separator can still return its header to the preceding block.
      const marker = list && itemMarker(line)
      const joins = paragraph.length ? !startsBlock(line, true, g) : marker && isOrdered(marker) === list!.ordered
      const decided = i + 1 < lastLine || !joins
      flushBlock()
      if (decided && settle(i, false)) return out
      const first = i
      const header = parseTableRow(line, false, g)
      i += 2 // skip header + separator; collect body rows below
      const rows: AnswerRun[][][] = []
      while (i < lines.length && lines[i].includes("|")) {
        const row = lines[i].trim()
        rows.push(parseTableRow(row, i === tailLine, g))
        i++
      }
      i-- // step back so the for-loop's i++ lands on the next unread line
      emit({ type: "table", header, rows }, first, i)
      continue
    }

    if (!line) {
      flushBlock(g.streaming && !complete)
      if (complete && settle(i + 1, true)) return out
      continue
    }
    if (isDivider(line)) {
      if (start()) return out
      emit({ type: "divider" }, i)
      if (complete && settle(i + 1, true)) return out
      continue
    }
    const quote = line[0] === ">" && QUOTE_RE.exec(line)
    if (quote) {
      if (start()) return out
      const first = i
      const quoteLines = [quote[1]]
      while (i < lastLine) {
        const next = QUOTE_RE.exec(lines[i + 1].trim())
        if (!next) break
        quoteLines.push(next[1])
        i++
      }
      emit({
        type: "quote",
        runs: parseInlineRuns(quoteLines.join(" ").trim(), i === tailLine, g),
      }, first, i)
      continue
    }
    const marker = itemMarker(line)
    if (marker) {
      flushParagraph()
      const ordered = isOrdered(marker)
      if (!list || list.ordered !== ordered) {
        flushList()
        if (complete && settle(i, false)) return out
        list = { ordered, items: [], marks: [] }
      }
      list.items.push(line.slice(marker.length))
      if (g.document) list.marks.push(markOf(lines[i], marker))
      continue
    }
    flushList()
    const heading = asHeading(line, g.extended && !complete && g.streaming, g, complete || !provisional(g))
    if (heading) {
      if (start()) return out
      emit(heading, i)
      if (complete && !line.includes("|") && settle(i + 1, true)) return out
      continue
    }
    if (!paragraph.length && complete && settle(i, false)) return out
    paragraph.push(line)
  }
  flushBlock(g.streaming)
  return out
}

function attachRange(block: AnswerBlock, startOffset: number, startLine: number, endOffset: number, endLine: number) {
  Object.defineProperty(block, "range", { value: { startOffset, endOffset, startLine, endLine } })
}

// ---- Shared, append-only output ----

// The final part of an array that only grows, and a small volatile end. A view captures the length of
// the final part, not a copy, so an update never touches the values that it did not change.
export type Shared<T> = { list: T[]; size: number; tail: T[] }

export const ownList = <T>(values: T[]): Shared<T> => ({ list: [], size: 0, tail: values })
export const sharedLength = (values: Shared<unknown>) => values.size + values.tail.length
export const sharedAt = <T>(values: Shared<T>, i: number) => (i < values.size ? values.list[i] : values.tail[i - values.size])

/** Define `key` as an array that is built on its first read. */
export function defineShared(target: object, key: string, { list, size, tail }: Shared<unknown>) {
  let snapshot: unknown[] | undefined
  Object.defineProperty(target, key, {
    enumerable: true,
    get() {
      if (!snapshot) {
        snapshot = list.slice(0, size).concat(tail)
        Object.freeze(snapshot)
      }
      return snapshot
    },
  })
}

// Text that only grows: flat leaves of LEAF units and a small end. Joining single characters one by one
// would keep a node of 32 bytes for each of them.
const LEAF = 4096
type Text = { id: object; head: string; small: string; length: number
  /** Length when this update began, and what the update added. */
  from: number; added: string }

let flat = 0 // only written, so that the read of a unit below is not optimized away
const newText = (value = ""): Text => ({ id: {}, head: value, small: "", length: value.length, from: 0, added: "" })
const textOf = (text: Text) => (text.small ? text.head + text.small : text.head)
/** The same text at the beginning of an update. Each update makes this record and a cache, so they name their fields: a spread is slower. */
const settled = (text: Text): Text =>
  ({ id: text.id, head: text.head, small: text.small, length: text.length, from: text.length, added: "" })

type CopyCounter = { copied: number }

/** `track` keeps what was added, for the comparison with the view before. */
function grow(text: Text, value: string, track = true, counter?: CopyCounter): Text {
  if (!value) return text
  let { head, small } = text
  const joined = small + value
  if (joined.length >= LEAF) {
    flat = joined.charCodeAt(0) // reading one unit makes the engine flatten the joined string
    if (counter) counter.copied += joined.length
    head += joined === value ? detach(value) : joined // a piece on its own can be a view into a larger string of the host
    small = ""
  } else small = joined
  return { id: text.id, head, small, length: text.length + value.length, from: text.from, added: track ? text.added + value : "" }
}

/** A string that does not keep the text it was cut from alive. */
function detach(value: string, counter?: CopyCounter): string {
  if (counter) counter.copied += value.length
  const copy = " " + value
  flat = copy.charCodeAt(0)
  return copy.slice(1)
}

// One long string of a block: run `at`, or the text of a code block at -1. It is the first `length` units
// of a growing text and then `loose`. Two views of the same growing text compare without reading it.
type Lead = { at: number; id: object; length: number; loose: string; from: number; added: string }
const leadOf = (at: number, { id, length, from, added }: Text, loose: string): Lead => ({ at, id, length, loose, from, added })

type Parts = Shared<unknown> & {
  leads?: Lead[]
  /** The runs of the item, or of the cell, that still grows: child number `at` of the block, and the cell in that row. */
  last?: { at: number; cell: number; runs: Parts }
}
// Kept on the block, out of sight of copies, comparisons and JSON. A WeakMap would keep a table for every block
// that lived between two collections, which is megabytes when an answer arrives one character at a time.
const PARTS = Symbol("parts")
const knownParts = (block: AnswerBlock) => (block as { [PARTS]?: Parts })[PARTS]
const setParts = (block: AnswerBlock, value: Parts) => Object.defineProperty(block, PARTS, { value })

/** The array of a block that can grow. */
const CHILD_KEYS: Partial<Record<AnswerBlock["type"], string>> = {
  p: "runs", heading: "runs", quote: "runs", table: "rows", list: "items", insights: "items", tools: "items", options: "options", context: "refs",
}
const childKey = (block: AnswerBlock) => CHILD_KEYS[block.type]

function shareBlock(block: AnswerBlock, values: Parts): AnswerBlock {
  defineShared(block, childKey(block)!, values)
  setParts(block, values)
  return block
}

export function partsOf(block: AnswerBlock): Parts {
  const known = knownParts(block)
  if (known) return known
  const key = childKey(block)
  return ownList(key ? (block as unknown as Record<string, unknown[]>)[key] : [])
}

/** Make a finished block immutable. The final part of a shared array is frozen when it is written. */
export function freezeBlock(block: AnswerBlock) {
  const shared = knownParts(block)
  if (block.range) Object.freeze(block.range)
  if (!shared) return freezeTree(block)
  for (const value of shared.tail) freezeTree(value)
  for (const leads of [shared.leads, shared.last?.runs.leads]) if (leads) for (const lead of leads) lead.added = ""
  Object.freeze(block)
}

/** Forget how the text of a final block grew. */
export function closeBlock(block: AnswerBlock) {
  const shared = knownParts(block)
  if (shared) shared.leads = shared.last = undefined
}

/** Mark cached leads as settled when an open block is emitted again unchanged. */
function resetLeads(block: AnswerBlock) {
  const shared = knownParts(block)
  if (!shared) return
  for (const leads of [shared.leads, shared.last?.runs.leads])
    if (leads) for (const lead of leads) Object.assign(lead, { from: lead.length, added: "" })
}

export type TextDiff = { keep: number; add: string }

function commonPrefix(a: string, b: string): number {
  let i = samePrefix(a, b)
  // Never split a surrogate pair.
  if (i && i < Math.max(a.length, b.length) && a.charCodeAt(i - 1) >= 0xd800 && a.charCodeAt(i - 1) <= 0xdbff) i--
  return i
}

/** How `b` differs from `a`, or null when they are equal. */
function diffText(a: string, b: string, left?: Lead, right?: Lead): TextDiff | null {
  let base = 0
  if (left && right && left.id === right.id && left.length === right.from) {
    base = left.length
    a = left.loose
    b = right.added + right.loose
  } else if (a === b) return null
  const keep = commonPrefix(a, b)
  return keep === a.length && keep === b.length ? null : { keep: base + keep, add: b.slice(keep) }
}

/**
 * `keep` children are the same. `text`: child number `keep` is the same run with another text. `runs`: only the runs that
 * still grow in child number `keep` changed. Null: nothing changed.
 */
export type BlockDiff = { keep: number; text?: TextDiff; runs?: RunsDiff } | null
/** A change of the runs of one item or cell. */
export type RunsDiff = { cell: number; from: Parts; to: Parts; diff: NonNullable<BlockDiff> }

const sameRunStyle = (a: AnswerRun, b: AnswerRun) => {
  const keys = Object.keys(a) as (keyof AnswerRun)[]
  return keys.length === Object.keys(b).length && keys.every((key) => key === "text" || Object.is(a[key], b[key]))
}

/**
 * Compare two versions of one block, reading only what can differ. With `adopt`, values of the new block `b` that did
 * not change are replaced with those of `a`, so they keep their identity. With `texts`, a changed text gets its difference.
 * Undefined: only the whole block says the change.
 */
export function diffBlock(a: AnswerBlock, b: AnswerBlock, adopt = true, texts = false): BlockDiff | undefined {
  if (a === b) return null
  if (a.type !== b.type) return undefined
  // Short blocks have no shared part, and most callers only ask whether something changed.
  if (!texts && !knownParts(a) && !knownParts(b)) return sameTree(a, b) ? null : undefined
  if (a.type === "code") {
    const other = b as typeof a
    if (a.lang !== other.lang) return undefined
    if (!texts) return a.text === other.text ? null : { keep: 0 }
    const text = diffText(a.text, other.text, knownParts(a)?.leads?.[0], knownParts(b)?.leads?.[0])
    return text && { keep: 0, text }
  }
  if (a.type === "heading" && a.level !== (b as typeof a).level) return undefined
  if (a.type === "list" && a.ordered !== (b as typeof a).ordered) return undefined
  if (a.type === "table" && !sameTree(a.header, (b as typeof a).header)) return undefined
  if (a.type === "options" && a.prompt !== (b as typeof a).prompt) return undefined
  if (a.type === "chart" || a.type === "divider") return sameTree(a, b) ? null : undefined
  return diffParts(partsOf(a), partsOf(b), adopt, texts, childKey(a) === "runs")
}

/** The same for two lists of children. `isRuns`: a child is a run, and not an item or a row. */
export function diffParts(left: Parts, right: Parts, adopt: boolean, texts: boolean, isRuns: boolean): BlockDiff {
  const before = sharedLength(left)
  const after = sharedLength(right)
  const total = Math.min(before, after)
  let keep = left.list === right.list ? Math.min(left.size, right.size) : 0
  let text: TextDiff | null | undefined
  let runs: RunsDiff | undefined
  for (; keep < total; keep++) {
    const old = sharedAt(left, keep)
    const now = sharedAt(right, keep)
    if (old !== now) {
      let was: Lead | undefined
      const lead = left.leads && right.leads?.find((entry) => entry.at === keep &&
        (was = left.leads!.find((other) => other.at === keep && other.id === entry.id)))
      if (was) {
        text = sameRunStyle(old as AnswerRun, now as AnswerRun)
          ? diffText((old as AnswerRun).text, (now as AnswerRun).text, was, lead) : undefined
        if (text !== null) break
      } else if (left.last?.at === keep && right.last?.at === keep && left.last.cell === right.last.cell &&
          sameCells(old as unknown[], now as unknown[], left.last.cell)) {
        // Both views end in the runs that grow, so the text before is not read again.
        const { cell, runs: from } = left.last
        const to = right.last.runs
        const diff = diffParts(from, to, false, true, true)
        if (diff) {
          runs = { cell, from, to, diff }
          break
        }
      } else if (!sameTree(old, now)) {
        if (texts && isRuns && sameRunStyle(old as AnswerRun, now as AnswerRun)) {
          text = diffText((old as AnswerRun).text, (now as AnswerRun).text)
        }
        break
      }
      if (!adopt) continue
      if (keep < right.size) right.list[keep] = old
      else right.tail[keep - right.size] = old
    }
  }
  return keep === before && keep === after ? null : { keep, ...(text && { text }), ...(runs && { runs }) }
}

function sameCells(a: unknown[], b: unknown[], count: number): boolean {
  for (let i = 0; i < count; i++) if (!sameTree(a[i], b[i])) return false
  return true
}

export function sharedFrom<T>(values: Shared<T>, from: number): T[] {
  const out: T[] = []
  for (let i = from; i < sharedLength(values); i++) out.push(sharedAt(values, i))
  return out
}

/** Length of the equal start of two lists of marks. */
export function sameMarks(a: Shared<AnswerItemMark>, b: Shared<AnswerItemMark>): number {
  const total = Math.min(sharedLength(a), sharedLength(b))
  let i = a.list === b.list ? Math.min(a.size, b.size) : 0
  while (i < total && sharedAt(a, i).indent === sharedAt(b, i).indent && sharedAt(a, i).number === sharedAt(b, i).number) i++
  return i
}

// ---- Inline text of an open paragraph ----

type Inline = {
  /** Runs whose opening and closing decisions cannot change. */
  runs: AnswerRun[]
  count: number
  /** The final part of the ordinary run after them. */
  plain: Text
  /** The rest: it starts at or before the first opener that later text can still complete. */
  source: Text
  /** A destination hides all its text, not just its syntax. */
  hidden?: { runs: AnswerRun[]; depth: number; slash: boolean; tick: boolean; star: boolean; paren: boolean }
  /** Before a provisional span: a possible closer reopens this suffix, never a previous block. */
  back?: { guard: string[]; plain: Text; count: number; source: Text }
  /** The rest starts with a formula that is still open: while text arrives, only this closer changes how the text after it is read. */
  closer?: string
  short?: Short
  /** A long rest whose last run only gets longer while ordinary characters arrive. */
  open?: { before: AnswerRun[]; last: AnswerRun; text: Text; streaming: boolean; lead?: Lead }
}

/** A long rest without a complete span, in a short form that later text reads in the same way. */
type Short = {
  /** The openers with the text around them, and then everything from `at` on as it was written. */
  source: string
  at: number
  /** Start of the run that has `at`, what it shows of the context, and what it shows in the place of that. */
  run: number
  context: string
  text: Text
  /** `text` has the final text before the rest too. */
  joined: boolean
  /** Runs before the cut run, and the style of the cut run (undefined when trailing marks hide it). */
  prefix: AnswerRun[]
  style?: AnswerRun
}

// Between these units a cut changes no mark: ordinary text, or the inside of one run of a single mark.
const isPlainSeam = (text: string, at: number) => at > 0 && at < text.length && !/[\udc00-\udfff]/.test(text[at]) &&
  !escapedDelimiter(text, at) && (/[^`*[\\]/.test(text[at - 1]) || escapedDelimiter(text, at - 1)) && !/[`*\]$(]/.test(text[at])
const isRunSeam = (text: string, at: number) => at >= 4 && at + 4 <= text.length && !/[\udc00-\udfff]/.test(text[at]) &&
  !escapedDelimiter(text, at) && /^(.)\1{7}$/.test(text.slice(at - 4, at + 4))

function findSeam(text: string, at: number, step: 1 | -1, low: number, high: number, test: (text: string, at: number) => boolean): number {
  for (let i = 0; i < 32 && at >= low && at <= high; i++, at += step) if (test(text, at)) return at
  return -1
}

function hasUnclosedBracket(text: string, end: number): boolean {
  let open = false
  for (let i = text.indexOf("["); i >= 0 && i < end; i++) {
    const ch = text.charCodeAt(i)
    if ((ch !== 91 && ch !== 93) || escapedDelimiter(text, i)) continue
    open = ch === 91
  }
  return open
}

/** The context that `text` needs, and the length of the text that this context replaces. */
function shorten(text: string, g: Grammar): { context: string; end: number; run: number } | undefined {
  // Two marks of a possible link are too much for a short form.
  if (text.includes("](") && text.includes("[")) return
  const openers = new Map<string, number>()
  if (scanInline(text, g, undefined, { openers }).last) return
  const heal = healOpener(text)
  const keep = [...openers.values(), ...(heal ? [heal.at] : [])].sort((a, b) => a - b)
  const pending = pendingLink(text, g.extended)?.start
  let end = text.length - 4
  for (const kind of ["$$", "\\(", "\\[", "$", "\\"]) end = Math.min(end, openers.get(kind) ?? end)
  const near = keep.filter((at) => at + 3 < end)
  end = Math.min(end, ...keep.slice(near.length))
  const lowStart = near.length ? near.at(-1)! + 2 : 1
  let low = -1
  let high = -1
  let plainEnd = end
  // Prefer an even cut inside one contiguous run of a single character so mark parity cannot flip.
  const runHigh = findSeam(text, end, -1, lowStart + 1, end, isRunSeam)
  if (runHigh > 0) {
    const ch = text.charCodeAt(runHigh)
    let runStart = runHigh - 4
    while (runStart > 0 && text.charCodeAt(runStart - 1) === ch) runStart--
    let runLow = Math.max(lowStart, runStart + 4)
    if (ch === 92 && runLow < runHigh && escapedDelimiter(text, runLow)) runLow++
    let adjHigh = runHigh
    if (runLow < adjHigh && (adjHigh - runLow) % 2) {
      if (isRunSeam(text, adjHigh - 1)) adjHigh--
      else if (runLow + 1 < adjHigh && isRunSeam(text, runLow + 1)) runLow++
      else adjHigh = -1
    }
    if (runLow <= 64 && adjHigh > runLow && isRunSeam(text, runLow) &&
        (pending === undefined || pending < runLow || pending >= adjHigh)) {
      low = runLow
      high = adjHigh
    } else plainEnd = Math.min(plainEnd, runStart)
  }
  if (high <= low) {
    low = findSeam(text, lowStart, 1, 1, plainEnd, isPlainSeam)
    if (low < 0 || low > 64) return
    let hi = plainEnd
    if (pending !== undefined && pending >= low) hi = Math.min(hi, pending)
    high = findSeam(text, hi, -1, low + 1, hi, isPlainSeam)
    if (high <= low) return
    const slice = text.slice(low, high)
    if (oddBackticks(slice)) return
    if (hasUnclosedBracket(text, low) && slice.includes("]")) return
  }
  // The run that has the cut.
  const starts: number[] = []
  parseInlineRuns(text, true, g, false, { endsOpen: false, starts })
  const run = starts.filter((at) => at <= low).at(-1)
  if (run === undefined || (starts.find((at) => at > low) ?? high) < high) return
  return { context: text.slice(0, low), end: high, run }
}

const newInline = (): Inline => ({ runs: [], count: 0, plain: newText(), source: newText() })

// Never cut inside a possible link.
function openBrackets(text: string, out: Span[], extended: boolean) {
  let from = -1
  let open = -1
  let inDestination = false
  for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if ((ch !== 91 && ch !== 93 && ch !== 41) || escapedDelimiter(text, i)) continue
    if (ch === 91) {
      if (from < 0) from = i
      open = i
    } else if (ch === 93) {
      if (open < 0 || i + 1 === text.length) continue
      // The first opener can use a second '[' as its label.
      const hasLabel = i > from + 1
      open = -1
      if (text.charCodeAt(i + 1) === 40 && (!extended || hasLabel)) {
        if (extended) {
          i = destination(text, i + 2, true).end
          if (i === text.length) break
        } else inDestination = true
      }
      if (inDestination) continue
      out.push({ start: from, end: i + 1 })
      from = -1
    } else if (inDestination) {
      inDestination = false
      out.push({ start: from, end: i + 1 })
      from = open
    }
  }
  if (from >= 0) out.push({ start: from, end: Infinity })
}

// Keep the preceding scalar and trailing escapes.
function decideInline(source: string, g: Grammar, runs: AnswerRun[], speculate: boolean) {
  const decided: Decisions = { spans: [], open: source.length, healed: [], guard: speculate && source.length >= 64 ? new Set() : undefined }
  const protectedSpans: Span[] | undefined = g.extended && source.includes("[") ? [] : undefined
  scanInline(source, g, runs, { decided, protectedSpans })
  const { spans, healed: blocked, guard } = decided
  if (!guard?.has("]") && source.includes("[")) openBrackets(source, blocked, g.extended)
  // A bracket inside code or math does not close a label for beforePendingDestination.
  if (protectedSpans?.length && !guard?.has("]")) {
    const pending = pendingLink(source, true, protectedSpans)
    if (pending) blocked.push({ start: pending.start, end: Infinity })
  }
  const closer = g.document ? formulaCloser(source, decided.open) : undefined
  let spanLimit = decided.open
  // Leave final links for healing.
  if (g.extended && guard?.has("*") && source.endsWith(")")) spanLimit = Math.min(spanLimit, source.length - 1)
  let textLimit = decided.open - 2
  let n = spans.length
  for (;;) {
    while (n && spans[n - 1].end > spanLimit) n--
    const last = n ? spans[n - 1].end : 0
    let end = Math.max(last, n < spans.length ? Math.min(textLimit, spans[n].start - 2) : textLimit)
    while (end > last && source.charCodeAt(end - 1) === 92) end--
    let inside: Span | undefined
    for (let i = blocked.length - 1; i >= 0 && !inside; i--) {
      if (blocked[i].start < end && end < blocked[i].end) inside = blocked[i]
    }
    if (inside) {
      spanLimit = textLimit = inside.start
      continue
    }
    let count = 0
    for (let i = 0, at = 0; i < n; i++) {
      count += spans[i].start > at ? 2 : 1
      at = spans[i].end
    }
    // Closing a destination can expose a style marker before the open formula.
    return { count, last, end, guard, closer: (guard?.size && !count) || (closer && source.includes("](")) ? undefined : closer }
  }
}

/** Put `plain` before the runs that follow it, as one run when the first of them is ordinary too. It is run `at` of the block. */
function prependPlain(runs: AnswerRun[], plain: Text, at: number): Lead {
  const first: AnswerRun | undefined = runs[0]
  const joins = first && isPlain(first)
  const lead = leadOf(at, plain, joins ? first.text : "")
  if (joins) first.text = textOf(plain) + first.text
  else runs.unshift({ text: textOf(plain) })
  return lead
}

// Keep previous snapshots intact.
function rewind(state: Inline, counter?: CopyCounter): Inline {
  const { back, runs } = state
  if (!back) return state
  if (counter) counter.copied += back.count
  return { ...back, runs: runs.slice(0, back.count) }
}

const SHORT_REST = 64

function newShort(rest: Text, plain: Text, g: Grammar, counter?: CopyCounter): Short | undefined {
  if (rest.length < SHORT_REST) return
  const source = textOf(rest)
  if (counter) counter.copied += source.length
  const cut = shorten(source, g)
  if (!cut) return
  const { context, end, run } = cut
  const fullStarts: number[] = []
  const fullEnd: InlineEnd = { endsOpen: false, starts: fullStarts }
  const fullRuns = parseInlineRuns(source, true, g, false, fullEnd)
  if (fullEnd.hasSpan || fullEnd.depth !== undefined) return
  const next = context + source.slice(end)
  const starts: number[] = []
  const shortEnd: InlineEnd = { endsOpen: false, starts }
  const runs = parseInlineRuns(next, true, g, false, shortEnd)
  if (shortEnd.hasSpan || shortEnd.depth !== undefined) return
  if (fullRuns.length !== runs.length) return
  const at = starts.indexOf(run)
  if (at < 0 || fullStarts.indexOf(run) !== at) return
  for (let i = 0; i < runs.length; i++) if (i !== at && !sameTree(fullRuns[i], runs[i])) return
  if (!runs[at]) {
    if (counter) counter.copied += next.length
    return { source: next, at: context.length, run, context: "", text: newText(), joined: false, prefix: runs }
  }
  if (!sameRunStyle(fullRuns[at], runs[at]) || isPlain(fullRuns[at]) !== isPlain(runs[at])) return
  // The mark of a label that is still open is hidden within this run's body.
  const bodyEnd = fullStarts[at + 1] ?? source.length
  const hidden = pendingLink(source.slice(0, bodyEnd), g.extended)?.start ?? -1
  const shift = hidden >= run && hidden < context.length && !runs[at].code ? 1 : 0
  const ctxShown = shift ? context.slice(run, hidden) + context.slice(hidden + 1) : context.slice(run)
  const cutSlice = source.slice(context.length, end)
  const fullText = fullRuns[at].text
  const shortText = runs[at].text
  if (fullText.length - shortText.length !== cutSlice.length) return
  if (!shortText.startsWith(ctxShown) || !fullText.startsWith(ctxShown)) return
  if (fullText.slice(ctxShown.length, ctxShown.length + cutSlice.length) !== cutSlice) return
  if (fullText.slice(ctxShown.length + cutSlice.length) !== shortText.slice(ctxShown.length)) return
  const shown = ctxShown + cutSlice
  const joined = at === 0 && run === 0 && plain.length > 0 && isPlain(runs[0])
  if (counter) counter.copied += next.length + shown.length
  return {
    source: next, at: context.length, run, context: ctxShown, joined,
    text: joined ? grow(plain, shown, true, counter) : newText(shown),
    prefix: runs.slice(0, at), style: runs[at],
  }
}

/** Undefined when the new text closes an opener of the context: then the whole rest is read again. */
function growShort(short: Short, add: string, g: Grammar, counter?: CopyCounter): Short | undefined {
  const source = short.source + add
  const next = { ...short, source, text: settled(short.text) }
  const seen = viewShort(next, "", g, counter)
  if (!seen) return
  if (source.length < SHORT_REST * 2) return next
  const cut = shorten(source, g)
  if (!cut || cut.run !== short.run || cut.end <= short.at || !cut.context.startsWith(short.source.slice(0, short.at))) return next
  const more = cut.context.slice(short.at)
  if (more.includes("[")) return next
  const kept = cut.context + source.slice(cut.end)
  const keptStarts: number[] = []
  const keptEnd: InlineEnd = { endsOpen: false, starts: keptStarts }
  const keptRuns = parseInlineRuns(kept, true, g, false, keptEnd)
  if (keptEnd.hasSpan || keptEnd.depth !== undefined) return next
  const at = keptStarts.indexOf(short.run)
  if (at < 0 || keptRuns.length !== seen.runs.length) return next
  if (short.style) {
    if (!keptRuns[at] || !sameRunStyle(keptRuns[at], short.style) || isPlain(keptRuns[at]) !== isPlain(short.style)) return next
    const removed = source.slice(cut.context.length, cut.end)
    const nextCtx = next.context + more
    const keptText = keptRuns[at].text
    const loose = seen.loose ?? ""
    if (!keptText.startsWith(nextCtx) || !loose.startsWith(more + removed)) return next
    if (loose.slice(more.length + removed.length) !== keptText.slice(nextCtx.length)) return next
    if (counter) counter.copied += kept.length + (cut.end - short.at)
    return {
      ...next, context: nextCtx, source: kept, at: cut.context.length,
      text: grow(next.text, more + removed, true, counter),
    }
  }
  if (keptRuns[at]) return next
  if (counter) counter.copied += kept.length
  return { ...next, source: kept, at: cut.context.length }
}

function viewShort(short: Short, extra: string, g: Grammar, counter?: CopyCounter): { runs: AnswerRun[]; lead?: Lead; end: InlineEnd; loose?: string } | undefined {
  const starts: number[] = []
  const end: InlineEnd = { endsOpen: false, starts }
  const input = extra ? short.source + extra : short.source
  if (counter) counter.copied += input.length
  const runs = parseInlineRuns(input, true, g, false, end)
  if (end.hasSpan || end.depth !== undefined) return
  const at = starts.indexOf(short.run)
  if (at < 0 || at !== short.prefix.length) return
  for (let i = 0; i < at; i++) if (!sameTree(runs[i], short.prefix[i])) return
  // A mark at the end hides the whole run.
  if (!runs[at]) return short.style ? undefined : { runs, end }
  if (!short.style || !sameRunStyle(runs[at], short.style) || isPlain(runs[at]) !== isPlain(short.style)) return
  if (!runs[at].text.startsWith(short.context)) return
  const loose = runs[at].text.slice(short.context.length)
  runs[at].text = textOf(short.text) + loose
  return { runs, end, lead: leadOf(at, short.text, loose), loose }
}

// `again` counts reread units.
function growInline(state: Inline, add: string, g: Grammar, streaming?: boolean, counter?: CopyCounter): { inline: Inline; closed?: Lead; again: number } {
  if (state.back && (streaming === undefined || state.back.guard.some(char => add.includes(char)))) state = rewind(state, counter)
  if (state.short && !state.hidden) {
    if (!add && streaming !== false) {
      return {
        again: 0,
        inline: { ...state, plain: settled(state.plain), short: { ...state.short, text: settled(state.short.text) } },
      }
    }
    const short = streaming !== false && growShort(state.short, add, g, counter)
    if (short) {
      return {
        again: short.source.length,
        inline: {
          ...state, plain: settled(state.plain), short, source: grow(state.source, add, false, counter),
          back: state.back && { ...state.back, source: grow(state.back.source, add, false, counter) },
        },
      }
    }
    state = { ...state, short: undefined }
  }
  let back = state.back
  const plain = settled(state.plain)
  const open = state.open && { ...state.open, text: settled(state.open.text) }
  const again = state.source.length
  const reuse = open && open.streaming === streaming
  const hidden = streaming ? state.hidden : undefined
  // An empty append can switch modes.
  if (!add) return { inline: { ...state, plain, short: undefined, open: reuse ? open : undefined, hidden }, again: reuse || hidden ? 0 : again }
  if (back) back = { ...back, source: grow(back.source, add, false, counter) }
  const { small, head } = state.source
  if (hidden) {
    const part = hidden.slash ? "\\" + add : add
    if ((!hidden.tick || !add.includes("`")) && (!hidden.star || !add.includes("*")) && (!hidden.paren || !add.includes(")"))) {
      const { end, depth } = destination(part, 0, g.extended, hidden.depth)
      if (end === part.length) {
        const next = { ...hidden, depth, slash: escapedDelimiter(part, part.length) }
        return { inline: { ...state, plain, back, short: undefined, hidden: next, source: grow(state.source, add, false, counter) }, again: 0 }
      }
    }
  }
  // '[' is literal in open code.
  const marker = open?.last.code
    ? (g.document ? /[`*\])\\$]/ : /[`*\])\\]/)
    : (g.document ? /[`*[\])\\$]/ : /[`*[\])]/)
  if (reuse && (state.closer && open.streaming ? !((small || head).slice(-1) + add).includes(state.closer)
    : !marker.test(add) || ((small || head).endsWith("[") && /^\[+$/.test(add)))) {
    open.text = grow(open.text, add, true, counter)
    return { inline: { ...state, plain, back, short: undefined, open, source: grow(state.source, add, false, counter) }, again: 0 }
  }
  const source = textOf(state.source) + add
  if (counter) counter.copied += source.length
  const matched: AnswerRun[] = []
  const { count, last, end, closer, guard } = decideInline(source, g, matched, streaming !== undefined)
  const restSlice = source.slice(end)
  if (counter) counter.copied += restSlice.length + (end - last)
  const rest = newText(restSlice)
  if (!count) {
    const next = grow(plain, source.slice(0, end), true, counter)
    return {
      inline: {
        runs: state.runs, count: state.count, plain: next, source: rest, closer, back,
        short: streaming && again >= SHORT_REST ? newShort(rest, next, g, counter) : undefined,
      },
      again,
    }
  }
  if (guard?.size) {
    if (back) for (const char of back.guard) guard.add(char)
    back = { ...(back ?? { count: state.count, plain, source: newText(source) }), guard: [...guard] }
  }
  matched.length = count
  const closed = plain.length ? prependPlain(matched, plain, state.count) : undefined
  // A step that failed can have left values after `count`. No view shows them.
  state.runs.length = state.count
  for (const run of matched) state.runs.push(Object.freeze(run))
  return {
    inline: { runs: state.runs, count: state.runs.length, plain: newText(source.slice(last, end)), source: rest, closer, back },
    closed, again,
  }
}

// `extra` is provisional.
function viewInline(state: Inline, extra: string, streaming: boolean, g: Grammar, closed?: Lead, counter?: CopyCounter): Parts {
  const { runs, count, plain, open } = state
  const leads: Lead[] = closed ? [closed] : []
  if (state.hidden && streaming && !extra) {
    if (counter) counter.copied += state.hidden.runs.length
    return { list: runs, size: count, tail: state.hidden.runs.slice() }
  }
  if (open && !extra && open.streaming === streaming) {
    if (open.lead) leads.push(open.lead)
    leads.push(leadOf(count + open.before.length, open.text, ""))
    if (counter) counter.copied += open.before.length + 1
    return { list: runs, size: count, tail: [...open.before, { ...open.last, text: textOf(open.text) }], leads }
  }
  const hasPrefix = count > 0 || plain.length > 0
  const { short } = state
  const seen = short && streaming ? viewShort(short, extra, g, counter) : undefined
  if (seen) {
    const { runs: tail, end, lead } = seen
    if (hasPrefix && tail.length === 1 && !tail[0].text) tail.pop()
    const shift = plain.length && !(short!.joined && lead?.at === 0) ? 1 : 0
    if (shift) {
      const first = tail[0]
      leads.push(leadOf(count, plain, first && isPlain(first) ? first.text : ""))
      if (first && isPlain(first)) {
        first.text = textOf(plain) + first.text
        if (lead) leads.push({ ...lead, at: count + lead.at })
      } else {
        tail.unshift({ text: textOf(plain) })
        if (lead) leads.push({ ...lead, at: count + 1 + lead.at })
      }
    } else if (lead) leads.push({ ...lead, at: count + lead.at })
    return { list: runs, size: count, tail, leads }
  }
  const source = textOf(state.source) + extra
  if (counter) counter.copied += source.length
  const end: InlineEnd = { endsOpen: false }
  const tail = source || !hasPrefix ? parseInlineRuns(source, streaming, g, hasPrefix, end) : []
  const lead = plain.length ? prependPlain(tail, plain, count) : undefined
  if (lead) leads.push(lead)
  if (!extra && end.depth !== undefined) {
    state.hidden = { runs: tail, depth: end.depth, tick: end.tick!, star: end.star!, paren: end.paren!, slash: escapedDelimiter(source, source.length) }
  }
  const last = tail[tail.length - 1]
  if (!extra && end.endsOpen && source.length >= 64 && ((state.closer && streaming) ||
      !/[`*[\])\\$]$/.test(source) || source.endsWith("[[") || (last.code && source.endsWith("[")))) {
    if (counter) counter.copied += last.text.length
    state.open = { before: tail.slice(0, -1), last, text: newText(last.text), streaming,
      lead: tail.length > 1 && lead ? { ...lead, from: lead.length, added: "" } : undefined }
    leads.push(leadOf(count + tail.length - 1, state.open.text, ""))
  }
  return { list: runs, size: count, tail, leads }
}

// ---- Checkpoints inside one open block ----

type Position = {
  /** Offset and line where the block starts. */
  at: number
  line: number
  indent: number
  /** Offset of `pending`: source that the next update reads again. */
  next: number
  pending: string
}

type RowCache = Position & {
  kind: "table" | "list"
  /** A line without a newline. The last cell is still growing; an unescaped pipe ends it. */
  row?: { cells: AnswerRun[][]; inline?: Inline; gap: string; raw: Text; mark?: AnswerItemMark }
  ordered: boolean
  header: AnswerRun[][]
  /** Complete rows or items before `pending`. */
  values: unknown[]
  marks: AnswerItemMark[]
  count: number
  /** Offset where the last line before `pending` ends. */
  end: number
}

type ProseCache = Position & {
  kind: "p" | "quote" | "heading"
  level?: number
  /** A star can still make the whole paragraph, or just this line, a heading. */
  bold?: "paragraph" | { before: ProseCache; more: Text }
  inline: Inline
  /** Text exists, so a space joins the next line. */
  started: boolean
  /** White space of a quote that shows only when text follows it. */
  gap: string
  /** `pending` goes on with a line that is known to be text. */
  inside: boolean
  linePipe: boolean
  /** The line before has a pipe, so a separator line makes it a table header. */
  pipe: boolean
  /** Complete lines before `pending`. */
  lines: number
  /** Offset where the last line with text ends. */
  end: number
}

type FenceCache = Position & {
  kind: "fence"
  fence: FenceInfo
  /** `pending` goes on with a line that cannot close the fence. */
  inside: boolean
  /** Complete lines before `pending`. */
  lines: number
  /** The body without the newlines at its end; they wait in `gap`. */
  text: Text
  gap: string
  /** Only for the built-in tags. */
  data: FenceData | undefined
}

type FenceData = {
  /** One JSON value, or one entry for each line. Insights can be both; their first character decides. */
  mode: "json" | "lines" | undefined
  /** The body has more than white space. */
  solid: boolean
  json: JSONEnd
  read: Structured | null | undefined
  /** Valid entries of complete lines, and how many are not valid. */
  entries: unknown[]
  count: number
  recommended: boolean
  dropped: number
  withheld: number
}

type Cache = (RowCache | ProseCache | FenceCache) & {
  /** The open line in `pending` is a block of its own: its checkpoint, and the block before it as it was shown. */
  after?: { cache: Cache; raw: Text; blocks: AnswerBlock[]; facts: BlockFacts[] }
}

/**
 * The block goes on (`cache`), or it ended: `rest` is source after it that nobody read yet, and `region` is
 * source after the last boundary that the output already has.
 */
type Extended = { cache?: Cache; rest?: { text: string; offset: number; line: number }; region?: string }

/** One call of `advance`. It is also the reader that collects the blocks. */
class Update implements Reader {
  blocks: AnswerBlock[] = []
  facts: BlockFacts[] = []
  withheld = 0
  readonly g: Grammar
  /** Nothing follows. Then no shared array may grow, because the document can still go back to the state before. */
  readonly final: boolean
  private readonly stop: ((offset: number) => boolean) | undefined
  private readonly state: State
  /** Start of the open region: the last boundary. Blocks and rejected references before it. */
  start: number
  line: number
  finals = 0
  finalWithheld = 0
  v1: State["v1"]
  stopped = false
  /** The source that is read now cannot settle anything yet. */
  quiet = false
  /** `readBlocks` left the fence at `start` to its cache. */
  left = false
  verdict: Verdict | undefined
  work = 0
  copied = 0
  /** The text ends inside a fence, where white space is text. */
  fenced = false

  constructor(state: State, g: Grammar, final: boolean, stop: ((offset: number) => boolean) | undefined) {
    this.g = g
    this.final = final
    this.stop = stop
    this.state = state
    this.start = state.start
    this.line = state.line
    this.v1 = state.v1
    this.verdict = state.verdict
  }

  settle(offset: number, line: number, isV1: boolean): boolean {
    if (this.quiet) return false
    const { boundaries } = this.state
    this.finals = this.blocks.length
    this.finalWithheld = this.withheld
    const count = this.state.count + this.finals
    const { offsets } = boundaries
    if (offset > (offsets.length ? offsets[offsets.length - 1] : 0)) {
      offsets.push(offset)
      boundaries.counts.push(count * 2 + (isV1 ? 1 : 0))
      if (this.g.document) boundaries.withheld.push(this.state.withheld + this.withheld)
    }
    if (isV1) this.v1 = { count, end: offset }
    this.start = offset
    this.line = line
    return (this.stopped = this.stop?.(offset) === true)
  }

  leave(): boolean {
    return (this.left = !this.final)
  }
}

function emitBlock({ g, facts, blocks }: Update, block: AnswerBlock, at: Position, end: number, endLine: number, more?: Partial<BlockFacts>) {
  if (g.ranges) attachRange(block, at.at, at.line, end, endLine)
  if (g.document) facts.push({ start: at.at, indent: at.indent, dropped: 0, ...more })
  blocks.push(block)
}

// The last item can still become a table header.
function extendRows(cache: RowCache, input: string, update: Update): Extended | undefined {
  const { g, blocks } = update
  const { kind, next: base } = cache
  const table = kind === "table"
  const resume = cache.row && !update.final && !input.includes("\n") && (table || !BREAK.test(cache.row.gap + input)) ? cache.row : undefined
  const prevPending = resume ? resume.gap : cache.row ? textOf(cache.row.raw) : cache.pending
  const text = prevPending + input
  update.copied += text.length
  const values: unknown[] = []
  const marks: AnswerItemMark[] = []
  let source: string | undefined
  let from = 0
  let at = 0
  let end = cache.end
  let committed = cache.end
  const read = (heal: boolean) => values.push(kind === "table" ? parseTableRow(source!, heal, g) : parseInlineRuns(source!, heal, g))
  if (resume) {
    if (resume.mark) marks.push(resume.mark)
    end = base + resume.raw.length + input.length
    at = text.length
  } else while (at < text.length) {
    const newline = text.indexOf("\n", at)
    let stop = newline < 0 ? text.length : newline
    if (newline > at && text.charCodeAt(newline - 1) === 13) stop--
    const raw = text.slice(at, stop)
    const line = raw.trim()
    const pipe = line.includes("|")
    const marker = kind === "list" && !isDivider(line) ? itemMarker(line) : null
    if (marker) {
      if (isOrdered(marker) !== cache.ordered) break
      if (pipe && newline >= 0 && tableStart(line, lineAt(text, newline + 1).trim(), g)) {
        // While the separator is open, this can still be an item.
        update.quiet = text.indexOf("\n", newline + 1) < 0
        break
      }
      if (g.document) marks.push(markOf(raw, marker))
    } else if (kind === "list" || !pipe) break
    if (source !== undefined) read(false)
    source = marker ? line.slice(marker.length) : line
    from = at
    committed = end
    end = base + stop
    at = newline < 0 ? text.length : newline + 1
  }
  if (!table && !resume && source === undefined && !cache.count) return
  const rest = text.slice(at)
  const isTail = !rest || (!rest.includes("\n") && !rest.trim())
  let row: RowCache["row"]
  let last: Parts["last"]
  if (resume || (source && end === base + text.length && !update.final && (table || !/^[-*]$/.test(source)))) {
    const cells = resume?.cells.slice() ?? []
    if (resume) update.copied += cells.length
    let inline = resume?.inline
    const part = resume ? text.trimEnd() : source!
    const pieces = table ? splitCells(resume ? part : part.replace(/^\|/, ""), g) : [part]
    // Defer a possible pipe escape.
    const escape = table && g.extended && escapedDelimiter(part, part.length) ? "\\" : ""
    let runs: AnswerRun[] = []
    for (let i = 0; i < pieces.length; i++) {
      const isLast = i === pieces.length - 1
      const add = inline ? pieces[i].trimEnd() : pieces[i].trim()
      const extra = isLast ? escape : ""
      const next = growInline(inline ?? newInline(), extra ? add.slice(0, -1) : add, g, extra ? undefined : isLast && g.streaming, update)
      update.work += next.again
      const view = viewInline(next.inline, extra, isLast && g.streaming, g, next.closed, update)
      runs = sharedFrom(view, 0) as AnswerRun[]
      inline = isLast && (inline || add) ? next.inline : undefined
      if (!isLast) cells.push(runs)
      else if (inline || !table) last = { at: cache.count + values.length, cell: cells.length, runs: view }
    }
    values.push(!table ? runs : inline || !cells.length ? [...cells, runs] : cells)
    const raw = resume ? grow(resume.raw, input, false, update) : newText(text.slice(from))
    row = { cells, inline, raw, mark: marks.at(-1), gap: inline ? escape + text.slice(text.trimEnd().length) : "" }
  } else if (source !== undefined) read(g.streaming && isTail)

  const position = blocks.length
  const total = cache.count + values.length
  const block = (kind === "table" ? { type: "table", header: cache.header } : { type: "list", ordered: cache.ordered || undefined }) as AnswerBlock
  const facts = kind === "list" && g.document ? { indent: 0, marks: ownList(marks) } : undefined
  emitBlock(update, block, cache, end, cache.line + total + (kind === "table" ? 1 : -1), facts)
  const after = isTail ? undefined : readAfter(text.slice(from, at), rest, base + at, cache.line + total + (kind === "table" ? 2 : 0), update)
  update.quiet = false
  update.work += text.length
  const ended = update.finals > position
  let size = cache.count
  if (!ended && !update.final && values.length > 1) {
    // A step that failed can have left values after `count`. No view shows them.
    cache.values.length = cache.marks.length = size
    for (let i = 0; i < values.length - 1; i++) {
      freezeTree(values[i])
      cache.values.push(values[i])
      if (g.document && kind === "list") cache.marks.push(marks[i])
    }
    size += values.length - 1
  }
  if (facts) update.facts[position].marks = { list: cache.marks, size, tail: marks.slice(size - cache.count) }
  shareBlock(block, { list: cache.values, size, tail: size === cache.count ? values : [values[values.length - 1]], last })
  if (ended) return { region: text.slice(update.start - base) }
  if (values.length < 2) committed = cache.end
  return { cache: { kind, at: cache.at, line: cache.line, indent: cache.indent, ordered: cache.ordered, header: cache.header,
    values: cache.values, marks: cache.marks, count: size, end: committed, next: base + from, row, pending: row || after ? "" : text.slice(from), after } }
}

const lineAt = (text: string, start: number) => {
  const end = text.indexOf("\n", start)
  return end < 0 ? text.slice(start) : text.slice(start, end)
}

// Paragraphs, quotes and open ATX headings.
function extendProse(cache: ProseCache, input: string, update: Update): Extended | undefined {
  const { g, final } = update
  let { bold } = cache
  if (bold && cache.started && input.includes("*")) {
    if (bold === "paragraph" || bold.before.at !== cache.at) return
    const { before, more } = bold
    const { inline } = before
    // Keep snapshots intact on promotion to a heading.
    cache = inline.count === inline.runs.length ? before : { ...before, inline: { ...inline, runs: inline.runs.slice(0, inline.count) } }
    input = textOf(more) + input
    bold = undefined
  } else if (bold && bold !== "paragraph") bold = { ...bold, more: grow(bold.more, input, false, update) }
  const text = cache.pending + input
  update.copied += text.length
  const { next: base, kind } = cache
  let { started, gap, inside, linePipe, pipe, lines, end } = cache
  if (cache.level && (kind === "heading" && text.includes("\n") || BREAK.test(text.trimEnd()))) return
  let endLine = cache.line + lines - (inside || !lines ? 0 : 1)
  let add = ""
  let extra = ""
  let known: number | undefined
  let at = 0
  let ended: "blank" | "block" | "unfinished" | undefined
  for (;;) {
    const newline = text.indexOf("\n", at)
    const complete = newline >= 0
    let stop = complete ? newline : text.length
    if (complete && stop > at && text.charCodeAt(stop - 1) === 13) stop--
    const raw = text.slice(at, stop)
    if (inside) {
      const value = raw.trimEnd()
      if (value && kind === "quote" && BREAK.test(value)) return
      add += value
      linePipe ||= value.includes("|")
      end = base + stop
      endLine = cache.line + lines
      if (!complete) {
        at += value.length
        break
      }
    } else {
      const value = raw.trim()
      if (!value) {
        if (complete) ended = "blank"
        break
      }
      if (pipe && (TABLE_SEP_RE.test(value) || (g.extended && SINGLE_SEP.test(value)))) return
      const quote = kind === "quote" ? QUOTE_RE.exec(value) : null
      if (kind === "quote" ? !quote : started && startsBlock(value, complete, g)) {
        ended = complete ? "block" : "unfinished"
        break
      }
      const before = end
      end = base + stop
      endLine = cache.line + lines
      if (quote) {
        // White space after the marker still belongs to it when more text arrives.
        if (!complete && value === ">") {
          known = before
          break
        }
        const core = quote[1].trimStart()
        gap += (lines ? " " : "") + quote[1].slice(0, quote[1].length - core.length)
        if (core) {
          add += (started ? gap : "") + core
          gap = ""
          started = true
        }
        linePipe = !lines && value.includes("|")
      } else {
        const joined = (started ? " " : "") + value
        if (!complete && started && isUndecided(value, pipe, g)) {
          if (value.length >= 64 && value.startsWith("**") && boldStar(value, g) < 0) bold ??= { before: cache, more: newText(input) }
          else {
            extra = joined
            known = before
            break
          }
        }
        add += joined
        started = true
        linePipe = value.includes("|")
      }
      if (!complete) {
        inside = true
        at += raw.trimEnd().length
        break
      }
    }
    inside = false
    if (bold !== "paragraph") bold = undefined
    pipe = linePipe
    linePipe = false
    lines++
    at = newline + 1
  }
  const streaming = g.streaming && !ended && (g.extended || kind !== "heading")
  // Preserve the checkpoint for sync() after finish().
  const start = final ? rewind(cache.inline, update) : cache.inline
  const { inline, closed, again }: ReturnType<typeof growInline> =
    final ? { inline: { ...start }, again: start.source.length } : growInline(start, add, g, extra ? undefined : streaming, update)
  update.work += again + (ended === "blank" || ended === "block" ? at : text.length)
  const view = viewInline(inline, final ? add + extra : extra, streaming, g, closed, update)
  emitBlock(update, shareBlock({ type: cache.level ? "heading" : kind, ...(cache.level && { level: cache.level }) } as AnswerBlock, view), cache, end, endLine)
  if (ended === "blank" || ended === "block") {
    const start = ended === "blank" ? text.indexOf("\n", at) + 1 : at
    const line = cache.line + lines + (ended === "blank" ? 1 : 0)
    if (update.settle(base + start, line, ended === "blank")) return {}
    return { rest: { text: text.slice(start), offset: base + start, line } }
  }
  const pending = text.slice(at)
  const after = ended && readAfter("", pending, base + at, cache.line + lines, update) || undefined
  return { cache: { kind, at: cache.at, line: cache.line, indent: cache.indent, inline, started, gap, inside, linePipe, pipe, lines,
    end: known ?? end, next: base + at, pending: after ? "" : pending, bold, level: cache.level, after } }
}

/** Finds the end of one JSON value without a parse, so an open chart is parsed once and not for each update. */
type JSONEnd = { depth: number; string: boolean; escaped: boolean; complete: boolean
  /** It can never be JSON, for example because more text follows a complete value. */
  failed: boolean }

function scanJSON(state: JSONEnd, text: string, space: RegExp): JSONEnd {
  let { depth, string, escaped, complete, failed } = state
  for (let i = 0; i < text.length && !failed; i++) {
    const ch = text.charCodeAt(i)
    if (string) {
      if (escaped) escaped = false
      else if (ch === 92) escaped = true
      else if (ch === 34) string = false
    } else if (ch === 32 || ch === 10 || ch === 13 || ch === 9) continue
    else if (complete || (depth === 0 && ch !== 123 && ch !== 91)) failed = !space.test(text[i])
    else if (ch === 34) string = true
    else if (ch === 123 || ch === 91) depth++
    else if (ch === 125 || ch === 93) complete = --depth === 0
  }
  return { depth, string, escaped, complete, failed }
}

// A chart allows JSON white space around its value. Insights are trimmed first, as 0.1.0 does.
const jsonSpace = (tag: string) => (tag === "chart" ? /[ \t\r\n]/ : /\s/)

/** Insights are JSON or lines. The first character decides, so there is no answer before it. */
function modeOf(tag: string, text: string): "json" | "lines" | undefined {
  if (tag !== "insights") return tag === "chart" ? "json" : "lines"
  const first = text.trimStart()[0]
  return first === undefined ? undefined : first === "[" || first === "{" ? "json" : "lines"
}

type Accept = (id: string) => boolean

function readEntry(tag: string, line: string, g: Grammar, accept: Accept): unknown {
  if (tag === "context") {
    const id = withoutBullet(line)
    if (!id && g.document) return undefined
    return accept(id) ? id : null
  }
  if (!line.trim()) return undefined
  return tag === "options" ? parseOptionLine(line.trim()) : tag === "tools" ? parseToolLine(line.trim()) : parseInsightLine(line)
}

// The entry of one line goes to `entries`, or into a count.
function addEntry(tag: string, line: string, g: Grammar, accept: Accept, entries: unknown[], to: { recommended: boolean; dropped: number; withheld: number }) {
  const entry = readEntry(tag, line, g, accept)
  if (entry === undefined) return
  if (entry === null) {
    if (tag === "context") to.withheld++
    else to.dropped++
  } else if (tag === "options" && (entry as AnswerOption).recommended) {
    entries.push(to.recommended ? unrecommended(entry as AnswerOption) : entry)
    to.recommended = true
  } else entries.push(entry)
}

function extendFence(cache: FenceCache, input: string, update: Update): Extended | undefined {
  const { g } = update
  const { fence, next: base } = cache
  const { width } = fence
  const text = cache.pending + input
  update.copied += text.length
  let { inside, lines, gap } = cache
  const mode = cache.data && (cache.data.mode ?? modeOf(fence.tag, text))
  // Lines up to `at` are body. A line that can still close the fence waits.
  let at = 0
  let newline = -1
  let closer: string | undefined
  for (;;) {
    newline = text.indexOf("\n", at)
    const complete = newline >= 0
    const stop = complete ? newline : text.length
    if (!inside) {
      let first = at
      while (first < stop && (text.charCodeAt(first) === 32 || text.charCodeAt(first) === 9)) first++
      const code = text.charCodeAt(first)
      // Any other first character makes it an ordinary line.
      if (first === stop || code < 33 || code === 96 || code === 36 || code === 92 || code > 127) {
        const raw = text.slice(at, complete && text.charCodeAt(stop - 1) === 13 ? Math.max(at, stop - 1) : stop)
        const line = raw.trim()
        if (closes(fence, raw, g)) {
          closer = raw
          break
        }
        if (!complete && (width ? /^`*$/ : /^[$\\]?$/).test(line)) break
      }
      // One entry is one line, so half a line waits too.
      if (!complete && mode === "lines") break
    }
    if (!complete) {
      // Half a CRLF waits.
      at = text.endsWith("\r") ? stop - 1 : stop
      inside = true
      break
    }
    inside = false
    lines++
    at = newline + 1
  }
  const closed = closer !== undefined
  update.work += closed ? at + closer!.length : text.length
  const pending = closed ? "" : text.slice(at)

  let body = text.slice(0, at)
  if (body.includes("\r")) body = body.replaceAll("\r\n", "\n")
  let content = cache.text
  const shown = stripNewlines(body)
  if (shown) {
    content = grow(settled(content), gap + shown, true, update)
    gap = body.slice(shown.length)
  } else {
    gap += body
    if (g.document) content = settled(content)
  }
  // The last newline before a closer ends the last line; it is not part of the body.
  const rest = closed ? gap.slice(0, -1) : gap + pending

  let block: AnswerBlock | null = null
  let data = cache.data
  let dropped = 0
  let readable = true
  if (data) {
    data = { ...data, mode }
    const read = readData(data, cache, body, pending, content, closed, update)
    block = read.block
    dropped = read.dropped
    // Schema v1 output documents the drop of an invalid special fence. A document shows its text.
    readable = fence.tag === "chart" || (g.document && fence.tag !== "context" && (data.solid || !!pending.trim()))
    if (data.count || !g.document || fence.tag === "context") {
      if (data.mode === "lines") {
        content = newText()
        gap = ""
      }
    }
  } else if (closed && g.fences) {
    block = ask(update, g, cache.at, lines, newline < 0, () => customFence(g, fence.token, textOf(content) + rest))
  }
  if (!block && readable) {
    const isChart = fence.tag === "chart"
    const loose = isChart || /[^\n]/.test(rest) ? rest : ""
    const value = textOf(content) + loose
    block = isChart ? { type: "code", lang: "chart", text: value } : { type: "code", text: value, lang: data ? fence.tag : fence.lang }
    if (g.document) setParts(block, { list: [], size: 0, tail: [], leads: [leadOf(-1, content, loose)] })
    dropped = 0
  }
  const line = cache.line + 1 + lines
  if (block) {
    const stop = base + (closed ? at + closer!.length : text.length)
    emitBlock(update, block, cache, stop, line, g.document ? { info: infoFact(fence, block), dropped, ...listFacts(block, cache.indent) } : undefined)
  }
  if (closed && newline >= 0) {
    const start = newline + 1
    if (update.settle(base + start, line + 1, true)) return {}
    return { rest: { text: text.slice(start), offset: base + start, line: line + 1 } }
  }
  return { cache: { kind: "fence", at: cache.at, line: cache.line, indent: cache.indent, fence, inside, lines, text: content, gap, data,
    next: base + at, pending: closed ? text.slice(at) : pending } }
}

// What a built-in tag makes of its body. `data` belongs to the caller; the arrays in it are shared.
function readData(data: FenceData, { at, lines: first, fence: { tag } }: FenceCache, body: string, pending: string, content: Text, closed: boolean, update: Update): { block: AnswerBlock | null; dropped: number } {
  const { g } = update
  data.solid ||= !!body.trim()
  if (data.mode === "json") {
    data.json = scanJSON(data.json, body, jsonSpace(tag))
    if (!data.json.complete || data.json.failed) return { block: null, dropped: 0 }
    if (data.read === undefined) {
      const source = textOf(content)
      data.read = tag === "chart" ? readChart(source, g) : readInsightsJSON(source.trim(), g)
    }
    if (!data.read || scanJSON(data.json, pending, jsonSpace(tag)).failed) return { block: null, dropped: 0 }
    return { block: g.ranges ? cloneAnswerBlock(data.read.block) : data.read.block, dropped: data.read.dropped }
  }
  const entries: unknown[] = []
  const lines = body.split("\n")
  const last = lines.length - 1
  const accept = (i: number) => (id: string) => ask(update, g, at, first + i, i === last, () => g.accept(id), id)
  for (let i = 0; i < last; i++) addEntry(tag, lines[i], g, accept(i), entries, data)
  // The unfinished line is an entry for now.
  const unfinished: unknown[] = []
  const look = { recommended: data.recommended, dropped: data.dropped, withheld: data.withheld }
  if (!closed) addEntry(tag, pending, g, accept(last), unfinished, look)
  update.withheld += look.withheld
  if (!(data.count + entries.length + unfinished.length)) return { block: null, dropped: 0 }
  let tail = unfinished
  if (update.final) tail = [...entries, ...unfinished]
  else {
    for (const entry of entries) freezeTree(entry)
    // A step that failed can have left entries after `count`. No view shows them.
    data.entries.length = data.count
    for (const entry of entries) data.entries.push(entry)
    data.count += entries.length
  }
  return { block: shareBlock({ type: tag } as AnswerBlock, { list: data.entries, size: data.count, tail }), dropped: look.dropped }
}

function extend(cache: Cache, input: string, update: Update): Extended | undefined {
  const { after } = cache
  if (after) {
    if (!update.final && !/[\n\r\u2028\u2029]/.test(input) && (cache.kind !== "table" || !input.includes("|"))) {
      const [block] = after.blocks
      resetLeads(block)
      update.blocks.push(block)
      if (update.g.document) update.facts.push(after.facts[0])
      const next = extend(after.cache, input, update)?.cache
      if (next) {
        const raw = grow(after.raw, input, false, update)
        return { cache: { ...cache, after: { ...after, cache: next, raw } } }
      }
      update.blocks.length = 0
      if (update.g.document) update.facts.length = 0
    }
    const pending = textOf(after.raw)
    update.copied += pending.length
    cache = { ...cache, pending, after: undefined }
  }
  switch (cache.kind) {
    case "table": case "list": return extendRows(cache, input, update)
    case "p": case "quote": case "heading": return extendProse(cache, input, update)
    case "fence": return extendFence(cache, input, update)
  }
}

/**
 * Read what follows an open block. One long open line gets a checkpoint of its own.
 * `before`: source of the open block that is read again with it.
 */
function readAfter(before: string, text: string, offset: number, line: number, update: Update): Cache["after"] {
  const { blocks, facts, final, g } = update
  if (!final && blocks.length === 1 && !text.includes("\n")) {
    const opened = openCache(text, offset, line, update)
    const cache = opened && extend(opened.cache, opened.rest, update)?.cache
    if (cache) return { cache, raw: newText(before + text), blocks, facts }
    blocks.length = 1
    if (g.document) facts.length = 1
  }
  update.copied += text.length
  readBlocks(text, g, update, offset, line)
}

// ---- The hold rule ----

const HOLD = 1024 // A longer line is shown at once, except a context ID.
// Incomplete block markers.
const STARTS = /^(?:•|#{1,3}|\d{1,9}[.)]?|`{1,2}|\$\$?|\\\[?|([-*_])(?: *\1)*|(?:[-*•]|\d{1,9}[.)])\s+\[(?:[ xX]\]?)?|>(?:\s?\[(?:![A-Za-z]*\]?)?)?)$/

/** Decides how much of an unfinished answer has a meaning that is settled enough to show. Reads each complete line once. */
type Hold = {
  /** Open fence: its backticks, and whether its lines are context IDs. */
  width: number
  context: boolean
  math: boolean
  table: boolean
  single: boolean
  /** The line before has a pipe. `header` is its offset when it can only be shown with the next line, or -1. */
  pipe: boolean
  header: number
  /** Offset of the unfinished line, and its text. A long ordinary line keeps only `linePipe`. */
  line: number
  text: Text
  long: boolean
  /** Past HOLD, checked once and kept in `text` because it may still become a fence, formula, separator or header. */
  keep: boolean
  /** Once released for display, the current line cannot be held again before its newline. */
  released: boolean
  linePipe: boolean
  /** Offset of the first unit that is not shown, and the text from there. */
  shown: number
  held: string
  /** The first half of a surrogate pair follows this text, so a CR at its end is not half of a CRLF. */
  half: boolean
}

const newHold = (offset: number): Hold => ({
  width: 0, context: false, math: false, table: false, single: false, pipe: false, header: -1,
  line: offset, text: newText(), long: false, keep: false, released: false, linePipe: false, shown: offset, held: "", half: false,
})

function holdLine(hold: Hold, raw: string) {
  const line = raw.trim()
  if (hold.width) {
    if (closesFence(raw, hold.width, false)) {
      hold.width = 0
      hold.context = hold.pipe = false
    }
    return
  }
  if (hold.math) {
    if (closesFormula(line)) hold.math = hold.pipe = false
    return
  }
  const width = fenceWidth(line, false)
  if (width || opensFormula(line)) {
    hold.width = width
    hold.math = !width
    hold.context = width > 0 && readFenceInfo(line, width).tag === "context"
    hold.table = hold.single = false
    hold.header = -1
    return
  }
  const pipe = line.includes("|")
  if (hold.table && pipe) return
  if (!hold.table && hold.pipe && (TABLE_SEP_RE.test(line) || (hold.single && SINGLE_SEP.test(line)))) {
    hold.table = true
    hold.pipe = false
    hold.header = -1
    return
  }
  hold.table = false
  hold.pipe = pipe
  hold.single = singleHeader(line)
  hold.header = pipe && raw.length <= HOLD && line[0] === "|" ? hold.line : -1
}

function holdEnd(hold: Hold, raw: string, end: number): number {
  if (hold.context) return hold.line
  if (hold.long || raw.length > HOLD) return end
  const line = raw.trim()
  if (hold.width) return /^`*$/.test(line) ? hold.line : end
  if (hold.math) return /^(?:\$\$?|\\\]?)?$/.test(line) ? hold.line : end
  if (fenceWidth(line, false)) return hold.line
  // Wait for the first pipe of a possible row.
  if (hold.table) return line.includes("|") ? end : hold.line
  if (hold.pipe && /^[|:\- \t]*$/.test(line)) return hold.header >= 0 ? hold.header : hold.line
  return !line || line[0] === "|" || STARTS.test(line) ? hold.line : end
}

function canDropHold(hold: Hold, raw: string): boolean {
  const line = raw.trim()
  if (!line) return false
  if (hold.width) return !ONLY_TICKS.test(line)
  if (hold.math) return !closesFormula(line) && line !== "$" && line !== "\\"
  const first = line.charCodeAt(0)
  if (first === 96 && (line.length < 3 ? ONLY_TICKS.test(line) : fenceWidth(line, false) > 0)) return false
  if ((first === 36 || first === 92) && (line === "$" || line === "\\" || opensFormula(line))) return false
  if (hold.table && line.includes("|")) return true
  if (!hold.table && hold.pipe && /^[|:\-\s]*$/.test(line)) return false
  if (first === 124) {
    const next = nextDelimiter(line, "|", 1)
    if (next < 0 || next === line.length - 1) return false
  }
  return true
}

/** Add source. Returns the new state and the text that becomes visible. */
function advanceHold(before: Hold, input: string, half: boolean, counter?: CopyCounter): { hold: Hold; visible: string } {
  const hold = { ...before, half }
  const total = hold.shown + hold.held.length + input.length
  for (let at = 0; ;) {
    const newline = input.indexOf("\n", at)
    const piece = input.slice(at, newline < 0 ? input.length : newline)
    if (hold.long) hold.linePipe ||= piece.includes("|")
    else hold.text = grow(hold.text, piece, false, counter)
    if (newline < 0) break
    if (hold.long) {
      if (!hold.width && !hold.math && !(hold.table && hold.linePipe)) {
        hold.table = false
        hold.single = false
        hold.pipe = hold.linePipe
        hold.header = -1
      }
    } else {
      const raw = textOf(hold.text)
      if (counter) counter.copied += raw.length
      holdLine(hold, raw)
    }
    at = newline + 1
    hold.line = total - input.length + at
    hold.text = newText()
    hold.long = hold.keep = hold.released = hold.linePipe = false
  }
  // Check once per line past HOLD whether its text can be dropped; otherwise keep it in chunked Text.
  if (!hold.long && !hold.keep && hold.text.length > HOLD) {
    const raw = textOf(hold.text)
    if (counter) counter.copied += raw.length
    if (canDropHold(hold, raw)) {
      hold.long = true
      hold.linePipe = raw.includes("|")
      hold.text = newText()
    } else hold.keep = true
  }
  // A CR can be half of a CRLF.
  const waits = !half && (input || hold.held).endsWith("\r")
  const limit = waits ? total - 1 : total
  let end: number
  if (hold.context) end = hold.line
  else if (hold.released || hold.long || hold.text.length - (waits ? 1 : 0) > HOLD) end = limit
  else {
    const raw = textOf(hold.text)
    if (counter) counter.copied += raw.length
    end = holdEnd(hold, waits ? raw.slice(0, -1) : raw, limit)
    if (end > hold.line) hold.released = true
  }
  const held = hold.held ? hold.held + input : input
  const count = end - hold.shown
  const visible = count === held.length ? held : held.slice(0, count)
  hold.held = count === held.length ? "" : held.slice(count)
  if (counter && (hold.held || count !== input.length)) counter.copied += held.length
  hold.shown = end
  return { hold, visible }
}

/** The hold state at the start of a line, read from `from` on. The rule and the grammar can see a line in two ways, for example
 * a table row that starts with backticks, so a boundary of the grammar says nothing about this state. */
type HoldAt = { hold: Hold; offset: number }
const holdAt = (from: HoldAt, text: string, offset: number): HoldAt =>
  offset > from.offset ? { hold: advanceHold(from.hold, text.slice(from.offset, offset), false).hold, offset } : from

// Inside a fence, a formula or a table nobody reads `pipe`.
const sameHold = (a: Hold, b: Hold) => a.width === b.width && a.context === b.context && a.math === b.math && a.table === b.table &&
  (a.width > 0 || a.math || a.table || (a.pipe === b.pipe && a.single === b.single && a.header < 0 === b.header < 0))

// ---- The engine ----

// One record for each settled boundary: offset, blocks before it (doubled, plus 1 when 0.1.0 counts the boundary)
// and rejected references before it. The arrays only grow; `size` says how much belongs to this state.
type Boundaries = { offsets: number[]; counts: number[]; withheld: number[]; size: number }

/** Everything the engine knows after an update. A state is never changed, so a failed update leaves no trace. */
export type State = {
  all: Text
  hold: Hold | undefined
  /** The open region: everything after the last settled boundary. */
  start: number
  line: number
  /** Its source, while it has no cache. */
  region: string
  cache: Cache | undefined
  /** Final blocks before it, and the last boundary that 0.1.0 counts. */
  count: number
  v1: { count: number; end: number }
  boundaries: Boundaries
  /** Rejected references before the region, and in it. */
  withheld: number
  openWithheld: number
  /** Only in a document: the answer of the host about a line of the region that has no newline yet. */
  verdict: Verdict | undefined
  /** White space at the end of the open line. No block shows it until more text follows. */
  spaces: string
  /** What the region shows, while such white space cannot change it. */
  open: (Reading & {
    g: Grammar
    /** The open line is a divider of this mark. */
    mark: string
  }) | undefined
}

export type Step = Reading & {
  state: State
  /** The first `finals` blocks are final. The rest is the open region. */
  finals: number
  /** Units read to make this step. */
  work: number
  /** Units copied or flattened to make this step. */
  copied: number
  stopped: boolean
}

export const newState = (g: Grammar): State => ({
  all: newText(), hold: provisional(g) ? newHold(0) : undefined, start: 0, line: 1, region: "", cache: undefined,
  count: 0, v1: { count: 0, end: 0 }, boundaries: { offsets: [], counts: [], withheld: [], size: 0 }, withheld: 0, openWithheld: 0,
  verdict: undefined, spaces: "", open: undefined,
})

/** A region shorter than this is read again in full. That is as fast, and it needs no checkpoint. */
const SMALL = 512

const position = (text: string, at: number, line: number): Position => ({ at, line, indent: indentOf(lineAt(text, 0)), next: at, pending: "" })

/** Checkpoint the first open block. */
function openCache(text: string, offset: number, line: number, update: Update, left = false): { cache: Cache; rest: string } | undefined {
  const { g } = update
  // Of the short regions only an open context fence needs one, so that the host sees each ID once.
  if (!left && text.length < SMALL && !text.includes("```")) return
  const newline = text.indexOf("\n")
  const complete = newline >= 0
  const first = lineAt(text, 0).trim()
  if (!first) return
  const fence = opening(first, complete, g)
  if (fence) {
    if (!complete) return
    if (!left && text.length < SMALL && fence.tag !== "context") return
    const data: FenceData = { mode: undefined, solid: false, json: { depth: 0, string: false, escaped: false, complete: false, failed: false },
      read: undefined, entries: [], count: 0, recommended: false, dropped: 0, withheld: 0 }
    return {
      cache: { ...position(text, offset, line), next: offset + newline + 1, kind: "fence", fence, inside: false, lines: 0,
        text: newText(), gap: "", data: isBuiltIn(fence.tag) ? data : undefined },
      rest: text.slice(newline + 1),
    }
  }
  if (text.length < SMALL) return
  const rows = (kind: "table" | "list", ordered: boolean, header: AnswerRun[][], start: number) => ({
    cache: { ...position(text, offset, line), next: offset + start, kind, ordered, header, values: [], marks: [], count: 0,
      end: offset + start - (text.charCodeAt(start - 2) === 13 ? 2 : 1) },
    rest: text.slice(start),
  })
  if (complete && first.includes("|")) {
    const end = text.indexOf("\n", newline + 1)
    if (tableStart(first, lineAt(text, newline + 1).trim(), g)) {
      if (end < 0) return
      update.work += end + 1
      const header = parseTableRow(first, false, g)
      freezeTree(header)
      return rows("table", false, header, end + 1)
    }
  }
  const quote = QUOTE_RE.test(first)
  const level = complete ? 0 : atxLevel(first)
  let bold: ProseCache["bold"]
  if (!quote && !level) {
    if (isDivider(first)) return
    const marker = itemMarker(first)
    if (marker) return rows("list", isOrdered(marker), [], 0)
    if (startsBlock(first, complete, g)) return
    if (first.startsWith("**")) {
      // A joined paragraph can still become a bold heading.
      const start = text.indexOf("**")
      const star = boldStar(text.slice(start), g)
      if (star < 0 && (complete || first.length > 2)) bold = "paragraph"
      else if (star < 0 || (star > 2 && /^\*?:?\s*$/.test(lineAt(text, start + star + 1)))) return
    } else if (/^#{1,3}$/.test(first)) {
      const next = lineAt(text, newline + 1).trim()
      const ends = text.indexOf("\n", newline + 1) >= 0
      const rest = text.slice(newline + 1)
      if (!complete || !next || startsBlock(next, ends, g) || (!ends && isUndecided(next, false, g)) || next.includes("|") || BREAK.test(rest)) return
      update.work += newline + 1
      return {
        cache: { ...position(text, offset, line), next: offset + newline + 1, kind: "p", level: first.length,
          inline: newInline(), started: false, gap: "", inside: false, linePipe: false, pipe: false, lines: 1, end: offset },
        rest,
      }
    } else if (!complete && isUndecided(first, false, g)) return
  }
  const rest = level ? text.trimStart().slice(level).trimStart() : text
  const prefix = text.length - rest.length
  update.work += prefix
  return {
    cache: { ...position(text, offset, line), next: offset + prefix, kind: level ? "heading" : quote ? "quote" : "p",
      level, bold, inline: newInline(), started: false, gap: "", inside: !!level, linePipe: false, pipe: false, lines: 0, end: offset },
    rest,
  }
}

function isTrailingSpace(text: string, mark: string): boolean {
  if (!text) return true
  if (text.length === 1) {
    const code = text.charCodeAt(0)
    if (code <= 32) return code !== 10 && (code === 32 || code === 9 || code === 11 || code === 12 || code === 13)
    if (code < 128) return mark !== "" && text === mark
    return !text.trim()
  }
  if (text.includes("\n")) return false
  if (!mark) return !text.trim()
  const last = text.lastIndexOf(mark)
  if (last < 0) return !text.trim()
  for (let i = 0; i < last; i++) if (text[i] !== " " && text[i] !== mark) return false
  return !text.slice(last + 1).trim()
}

function dividerMark(region: string | undefined, blocks: AnswerBlock[]): string {
  if (!region || blocks.at(-1)?.type !== "divider") return ""
  const trimmed = region.trimEnd()
  return /[^\S ]/.test(region.slice(trimmed.length)) ? "" : trimmed.at(-1)!
}

/**
 * Read `input` after `state`. `half`: the first half of a surrogate pair follows it.
 * `stop` can end the step at a settled boundary; the rest of the input is then not read.
 */
export function advance(state: State, input: string, g: Grammar, half = false, final = false, stop?: (offset: number) => boolean): Step {
  let hold = state.hold
  let visible = input
  let holdCopied = 0
  if (hold) {
    if (final) {
      visible = hold.held + input
      if (hold.held) holdCopied += visible.length
    } else {
      const counter = { copied: 0 }
      ;({ hold, visible } = advanceHold(hold, input, half, counter))
      holdCopied = counter.copied
    }
  }
  if (state.open && !final && isTrailingSpace(visible, state.open.mark) &&
      state.open.g.streaming === g.streaming && state.open.g.legacyFences === g.legacyFences &&
      state.open.g.extended === g.extended && state.open.g.document === g.document) {
    const { blocks, facts } = state.open
    for (const block of blocks) resetLeads(block)
    const counter = { copied: 0 }
    const all = grow(state.all, input, false, counter)
    return {
      blocks, facts, withheld: state.withheld + state.openWithheld, finals: 0, work: input.length, copied: holdCopied + counter.copied, stopped: false,
      state: {
        ...state, all, hold, spaces: state.spaces ? state.spaces + visible : visible,
        // Only spaces can stand between the marks of a divider.
        open: state.open.mark && /[^\S ]/.test(visible) ? { ...state.open, mark: "" } : state.open,
      },
    }
  }
  if (state.spaces) visible = state.spaces + visible
  const { offsets, counts, withheld: rejected, size } = state.boundaries
  // A step that failed can have left records after `size`.
  if (offsets.length > size) offsets.length = counts.length = rejected.length = size
  const update = new Update(state, g, final, stop)
  update.copied += holdCopied
  if (hold && visible) update.copied += visible.length
  let open: Open | undefined
  const { cache } = state
  const next = cache && extend(cache, visible, update)
  if (next) open = next.cache ? next : follow(next, update)
  else {
    const pendingLength = cache
      ? cache.after ? cache.after.raw.length
        : (cache.kind === "table" || cache.kind === "list") && cache.row ? cache.row.raw.length
        : cache.pending.length
      : 0
    const text = cache ? textOf(state.all).slice(state.start, cache.next + pendingLength) + visible : state.region + visible
    if (text) {
      update.copied += text.length
      open = readRegion(text, state.start, state.line, update)
    }
  }
  const { blocks, facts, finals, withheld, finalWithheld } = update
  const all = grow(state.all, input, false, update)
  const openBlocks = finals ? blocks.slice(finals) : blocks
  return {
    blocks, facts, withheld: state.withheld + withheld, finals, work: update.work, copied: update.copied, stopped: update.stopped,
    state: {
      all, hold, start: update.start, line: update.line, region: open?.region ?? "", cache: open?.cache,
      count: state.count + finals, v1: update.v1,
      boundaries: offsets.length === size ? state.boundaries : { offsets, counts, withheld: rejected, size: offsets.length },
      withheld: state.withheld + finalWithheld, openWithheld: withheld - finalWithheld,
      verdict: update.verdict && update.verdict.at >= update.start ? update.verdict : undefined, spaces: "",
      open: final || g.ranges || update.fenced || open?.cache?.kind === "fence" ? undefined
        : { blocks: openBlocks, facts: finals ? facts.slice(finals) : facts, withheld: 0, g,
            mark: dividerMark(open?.region, openBlocks) },
    },
  }
}

/** How the open region goes on: from a checkpoint, or from its source. */
type Open = { cache?: Cache; region?: string }

// The first block of a region can be long, so it gets a checkpoint at once. Everything after it is read by the whole grammar.
function readRegion(text: string, offset: number, line: number, update: Update): Open {
  const opened = openCache(text, offset, line, update)
  const next = opened && extend(opened.cache, opened.rest, update)
  return next ? follow(next, update) : readRest(text, offset, line, update, true)
}

function follow({ cache, rest, region }: Extended, update: Update): Open {
  if (cache) return { cache }
  if (update.stopped) return {}
  if (rest) return readRest(rest.text, rest.offset, rest.line, update, false)
  return keepRegion(region!, update, false)
}

function readRest(text: string, offset: number, line: number, update: Update, tried: boolean): Open {
  readBlocks(text, update.g, update, offset, line)
  update.work += text.length
  update.copied += text.length
  return update.stopped ? {} : keepRegion(text.slice(update.start - offset), update, tried && update.start === offset)
}

// Give the open region a checkpoint, so that the next update reads only its own text.
function keepRegion(region: string, update: Update, tried: boolean): Open {
  if (update.left) {
    const { cache, rest } = openCache(region, update.start, update.line, update, true)!
    return { cache: extend(cache, rest, update)!.cache }
  }
  const opened = update.final || tried || region.length < SMALL ? undefined : openCache(region, update.start, update.line, update)
  if (!opened) return { region }
  const { finals, withheld } = update
  const blocks = update.blocks.splice(finals)
  const facts = update.facts.splice(finals)
  update.withheld = update.finalWithheld
  const cache = extend(opened.cache, opened.rest, update)?.cache
  if (cache) return { cache }
  update.blocks.length = finals
  update.blocks.push(...blocks)
  if (facts.length) update.facts.length = finals
  update.facts.push(...facts)
  update.withheld = withheld
  return { region }
}

// ---- Full text ----

/** The text after what `state` has read, or undefined when `text` does not start with it. */
export function continuation(state: State, text: string): string | undefined {
  const { head, small, length } = state.all
  if (text.length < length || text.slice(0, head.length) !== head || text.slice(head.length, length) !== small) return undefined
  return detach(text.slice(length))
}

function samePrefix(a: string, b: string): number {
  const length = Math.min(a.length, b.length)
  let i = 0
  while (i + LEAF <= length && a.slice(i, i + LEAF) === b.slice(i, i + LEAF)) i += LEAF
  while (i < length && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

function sameSuffix(a: string, b: string, prefix: number): number {
  const length = Math.min(a.length, b.length) - prefix
  let i = 0
  while (i + LEAF <= length && a.slice(a.length - i - LEAF, a.length - i) === b.slice(b.length - i - LEAF, b.length - i)) i += LEAF
  while (i < length && a.charCodeAt(a.length - i - 1) === b.charCodeAt(b.length - i - 1)) i++
  return i
}

export type Rewrite = Reading & {
  state: State
  /** Blocks before the change that stay. */
  kept: number
  finals: number
  /** Position of the first old block that follows `blocks`, or -1 when `blocks` reaches the end of the text. */
  resume: number
  /** Units that the old and the new text share at the start. */
  prefix: number
  work: number
}

/**
 * Read `text` in place of the text of `state`. Starts at the last settled boundary before the first difference,
 * and stops at the first new boundary in the common end that was a boundary before: the old blocks go on from there.
 * `half`: the first half of a surrogate pair follows `text`.
 */
export function rewrite(old: State, text: string, g: Grammar, half = false): Rewrite {
  const before = textOf(old.all)
  const prefix = samePrefix(before, text)
  const suffix = sameSuffix(before, text, prefix)
  const { offsets, counts, withheld, size } = old.boundaries
  // A boundary at the start of a block is proved by that first line, and by the next one when it can be a table.
  const isProved = (i: number) => {
    if (offsets[i] > prefix) return false
    if (counts[i] % 2) return true
    const first = before.indexOf("\n", offsets[i])
    const pipe = before.indexOf("|", offsets[i])
    const end = first >= 0 && pipe >= 0 && pipe < first ? before.indexOf("\n", first + 1) : first
    return end >= 0 && end < prefix
  }
  let known = size
  while (known && !isProved(known - 1)) known--
  let lastV1 = known
  while (lastV1 && counts[lastV1 - 1] % 2 === 0) lastV1--
  const start = offsets[known - 1] ?? 0
  const kept = (counts[known - 1] ?? 0) >> 1
  let line = 1
  if (g.ranges) for (let i = text.indexOf("\n"); i >= 0 && i < start; i = text.indexOf("\n", i + 1)) line++
  // The hold state here, in the new and in the old text. Both follow the search for the place where the old blocks go on.
  let newHeld: HoldAt | undefined = old.hold && holdAt({ hold: newHold(0), offset: 0 }, text, start)
  let oldHeld = newHeld
  let state: State = {
    ...newState(g), all: newText(text.slice(0, start)), hold: newHeld && { ...newHeld.hold, shown: start, held: "" }, start, line, count: kept,
    v1: lastV1 ? { count: counts[lastV1 - 1] >> 1, end: offsets[lastV1 - 1] } : { count: 0, end: 0 },
    boundaries: { offsets: offsets.slice(0, known), counts: counts.slice(0, known), withheld: withheld.slice(0, known), size: known },
    withheld: withheld[known - 1] ?? 0,
  }

  const shift = text.length - before.length
  // A CR at the end of both texts is shown in one of them only, so the open blocks are not the same.
  const isOtherEnd = !!old.hold && old.hold.half !== half && text.endsWith("\r")
  let resume = -1 // number of old boundaries at or before the place where the old blocks go on
  const isOld = (offset: number) => {
    const was = offset - shift
    // Source ranges move with the text, so blocks that have them are read again.
    if (g.ranges || isOtherEnd || offset < text.length - suffix || was < 0) return false
    let low = 0
    let high = size
    while (low < high) {
      const middle = (low + high) >> 1
      if (offsets[middle] < was) low = middle + 1
      else high = middle
    }
    if (was !== 0 && (low === size || offsets[low] !== was)) return false
    if (newHeld && oldHeld) {
      // The first line after the boundary decides what the line before it still means.
      newHeld = holdAt(newHeld, text, text.indexOf("\n", offset) + 1 || offset)
      oldHeld = holdAt(oldHeld, before, before.indexOf("\n", was) + 1 || was)
      if (!sameHold(newHeld.hold, oldHeld.hold)) return false
    }
    resume = was === 0 ? 0 : low + 1
    return true
  }

  const out = reading()
  let finals = 0
  let work = 0
  let window = LEAF
  let tail: Reading = reading()
  for (let from = start; !isOld(state.start) && from < text.length; window *= 4) {
    let to = Math.max(from, text.length - suffix) + window
    const newline = to < text.length ? text.indexOf("\n", to) : -1
    to = newline < 0 ? text.length : newline + 1
    // Blocks keep slices of the piece, never of the whole old or new text.
    const step = advance(state, detach(text.slice(from, to)), g, half && to === text.length, false, isOld)
    for (let i = 0; i < step.finals; i++) out.blocks.push(step.blocks[i])
    if (g.document) for (let i = 0; i < step.finals; i++) out.facts.push(step.facts[i])
    finals += step.finals
    work += step.work
    state = step.state
    from = to
    tail = { blocks: step.blocks.slice(step.finals), facts: step.facts.slice(step.finals), withheld: 0 }
    if (step.stopped) break
  }
  if (resume < 0) {
    for (const block of tail.blocks) out.blocks.push(block)
    for (const facts of tail.facts) out.facts.push(facts)
    return { ...out, withheld: state.withheld + state.openWithheld, state: { ...state, all: newText(text) }, kept, finals, resume: -1, prefix, work }
  }

  const oldCount = resume ? counts[resume - 1] >> 1 : 0
  const moved = state.count - oldCount
  const rejected = g.document ? state.withheld - (resume ? withheld[resume - 1] : 0) : 0
  const next: Boundaries = state.boundaries
  for (let i = resume; i < size; i++) {
    next.offsets.push(offsets[i] + shift)
    next.counts.push(counts[i] + moved * 2)
    if (g.document) next.withheld.push(withheld[i] + rejected)
  }
  const { cache, hold } = old
  return {
    ...out, kept, finals, resume: oldCount, prefix, work, withheld: old.withheld + old.openWithheld + rejected,
    state: {
      all: newText(text), start: old.start + shift, line: old.line, region: old.region,
      cache: cache && { ...cache, ...(cache.after ? { pending: textOf(cache.after.raw), after: undefined } : {}), at: cache.at + shift, next: cache.next + shift, ...("end" in cache ? { end: cache.end + shift } : {}) } as Cache,
      hold: hold && { ...hold, line: hold.line + shift, shown: hold.shown + shift, header: hold.header < 0 ? -1 : hold.header + shift },
      count: old.count + moved, v1: old.v1.end > (resume ? offsets[resume - 1] : 0) ? { count: old.v1.count + moved, end: old.v1.end + shift } : state.v1,
      boundaries: { ...next, size: next.offsets.length }, withheld: old.withheld + rejected, openWithheld: old.openWithheld,
      verdict: undefined, spaces: old.spaces, open: undefined,
    },
  }
}
