// Internal grammar shared by both streams.
import type { AnswerFenceParser, AnswerMarkdownOptions } from "./answer-markdown.ts"
import type { AnswerItemMark } from "./answer-document-types.ts"
import type { AnswerBlock, AnswerRun, AnswerOption, AnswerInsight, AnswerToolRun } from "./types.ts"
import {
  BREAK, MAX_KIND_DEPTH, blockFields, chartKind, destination, escapedDelimiter, fieldCopies, formulaCloser,
  isBoldLine, isBuiltIn, isFormulaLine, isRecord, nextDelimiter, sameTree, splitsSurrogatePair,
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
  /** The default scan for complete links read this many units at the start of an inline text together with the text before it.
   * -1: none, but for it a star stands before the text. */
  skip?: number
  /** A scheme already started in the visible text before the checkpoint. */
  inside?: boolean
}

export const isAnswerContextReference = (id: string) =>
  /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id)

export const newGrammar = (options: AnswerMarkdownOptions, document = false): Grammar => ({
  streaming: !!options.streaming,
  ranges: !!options.includeRanges,
  legacyFences: !!options.legacyFences,
  extended: !!options.extendedMarkdown && !options.legacyFences,
  accept: options.acceptReference ?? isAnswerContextReference,
  fences: options.customFences,
  document,
})

// ---- Inline text ----

const isHealSpace = (char: string | undefined) => char !== undefined && /\s/.test(char)
// Avoid a trailing $ on astral characters in V8.
function isHealWord(text: string, at: number): boolean {
  if (at === 0) return false
  return /^[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d*]/u.test(text.slice(at - (splitsSurrogatePair(text, at - 1) ? 2 : 1), at))
}

/** Three stars open bold and italic text together, also at the end of a text that still arrives. */
const isTriple = (text: string, at: number) => /^\*{3}(?![\s*])/.test(text.slice(at, at + 4))

/** Give a run the style of `width` stars. */
function styled(run: AnswerRun, width: number): AnswerRun {
  if (width > 1) run.bold = true
  if (width !== 2) run.italic = true
  return run
}

/** The first mark at `at` that later text can close, with its number of stars, or 0 for code. Its body starts at `end`. */
function healOpener(tail: string, g: Grammar): { at: number; end: number; width: number } | undefined {
  let code = -1
  let style: ReturnType<typeof healOpener>
  for (let i = 0; i < tail.length; i++) {
    const char = tail[i]
    if ((char !== "*" && char !== "`") || escapedDelimiter(tail, i)) continue
    if (char === "`") {
      code = code === -1 ? i : -1
      continue
    }
    if (style) continue
    const next = tail[i + 1]
    const width = next !== "*" ? 1 : g.extended && isTriple(tail, i) ? 3 : 2
    if (!isHealSpace(tail[i + width]) && (width > 1 || !isHealWord(tail, i))) style = { at: i, end: i + width, width }
  }
  return code >= 0 && (!style || code < style.at) ? { at: code, end: code + 1, width: 0 } : style
}

function linkRun(label: string, href = label): AnswerRun {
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
  /** Those of the default scan, when it can have others. */
  others?: Span[]
  /** First opener that later text can still complete, or the length of the text. */
  open: number
  /** Permit a provisional cut after the next complete span. Record what could undo it. */
  guard?: Set<string>
  /** Openers that failed for ever, but that the healing of an open tail still reads: [from, to). */
  healed: Span[]
  /** The end of the text is healed, so an open mark has its style now. */
  heals: boolean
  /** The text with what follows the scanned part. */
  source: string
  /** `guard` also permits an open mark after a span when it stands before this place, because the first span can only be final with it. */
  passes: number
}

// FEFF is whitespace in JavaScript, but like the other formatting marks it invalidates a run.
const BREAK_ADDRESS = /[\p{Z}\p{Cc}，。；：！？、（）「」]/u
const MARK = /[*`[\\<^{|\xad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

// Carry the decision through visible text, including labels but never their destinations.
function inAddress(active: boolean | undefined, text: string) {
  const tail = text.split(BREAK_ADDRESS).at(-1)!
  return SCHEME.test(tail) || (active && tail === text)
}

const SCHEME = /(?<!\w|\]\()https?:\/\//i
const HOST = /https?:\/\/[a-z\d][a-z\d.-]*(?::\d+)?/iy

type InlineScan = { last: number; italicAt: number; formulaAt: number
  /** An open mark gives the text after it a style, so an address there stays text. It is the position of the first such mark + 1, or 0. */
  quiet: number
  /** Waiting for the visible end of an address, possibly after a style. */
  address: boolean }

function scanInline(text: string, g: Grammar, runs?: AnswerRun[], options: {
  protectedSpans?: Span[]; stopAtFormula?: boolean; decided?: Decisions; links?: number[]
  /** Gets the first opener of each kind that later text can still complete. */
  openers?: Map<string, number>
  /** The text is complete. */
  final?: boolean
  /** First character of an open formula that follows the text: `$` or a backslash. No star follows, and a backslash ends an address. */
  next?: string
} = {}): InlineScan {
  const { protectedSpans, stopAtFormula, decided, links, openers, final, next: formulaAfter } = options
  let last = links && g.skip ? g.skip : 0
  let next = 0
  // Preserve complete links when a wider span competes for the same text.
  const keep: number[] = []
  // That scan can end a style earlier, so it can be in a span, or after an open mark, where this one is not.
  let other: Decisions | undefined
  if (g.extended && (g.skip || (text.includes("](") && (decided || text.indexOf("[") !== text.lastIndexOf("["))))) {
    other = decided && { ...decided, spans: [], open: text.length, healed: [], guard: decided.guard && new Set() }
    scanInline(text, { ...g, extended: false }, undefined, { links: keep, final, next: formulaAfter, decided: other })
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
  function addressAt(at: number, close = -1, width = 0) {
    HOST.lastIndex = at
    if (!HOST.test(text)) return
    let stop = HOST.lastIndex
    const path = /[/?#]/.test(text[stop])
    let extra = 0
    let end = stop
    while (text[end - 1] === ".") end--
    while (stop < text.length && !BREAK_ADDRESS.test(text[stop])) {
      if (stop === close) {
        stop += width
        continue
      }
      const ch = text[stop++]
      if (/[.,;:!?'"’”>\]}]/.test(ch) || (ch === ")" && extra++ >= 0)) continue
      if (!path || (close >= 0 && stop > close) || MARK.test(ch) || (g.document && close < 0 && text.startsWith("$$", stop - 1))) return
      if (ch === "(") extra--
      end = stop
    }
    if ((!path && /[（「]/.test(text[stop])) || close >= stop || (path && /["’”>\]}]/.test(text.slice(HOST.lastIndex, end)))) return
    address = stop >= text.length
    return !final && address ? -1 : end
  }
  let quiet = 0
  let address = false
  // After the first scheme, skip address matching until the next visible boundary.
  // Keep reading inline syntax so explicit links and styles still have their usual meaning.
  let inside = g.inside
  let healFrom = -1
  const missing = new Set<string>()
  for (let i = Math.max(0, last); i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (inside && BREAK_ADDRESS.test(text[i])) inside = false
    const isH = g.extended && !inside && (ch | 32) === 104 && SCHEME.test(text.slice(Math.max(0, i - 2), i + 8))
    if (ch !== 96 && ch !== 91 && ch !== 42 && !(g.document && (ch === 36 || ch === 92)) && !isH) continue
    // Consume paired backslashes together. Other escaped marks are checked here.
    if (ch !== 92 && !isH && escapedDelimiter(text, i)) continue
    let end = -1
    let width = 1
    let link = -1
    let open = false
    let heals = false
    let formula = false
    let skip = 0
    let from = i + 1
    if (isH) {
      inside = true
      const found = !quiet && addressAt(i)
      if (!found) continue
      end = found
      open = end < 0
      skip = text.length
      width = 0
    } else if (ch === 96) {
      end = nextDelimiter(text, "`", i + 1)
      open = end < 0
      heals = end === i + 1
    } else if (ch === 91) {
      end = linkEnd(i)
      open = end === text.length
    } else if (ch === 42) {
      // The scan for complete links has the three stars too, so both scans end this style at the same place.
      if (text[i + 1] === "*") {
        width = (g.extended || links) && isTriple(text, i) && (i === last || (i && (text[i - 1] !== "*" || escapedDelimiter(text, i - 1)))) ? 3 : 2
      }
      for (; ; width--) {
        const body = i + width
        link = g.extended && text[body] === "[" ? linkEnd(body) : -1
        from = link >= 0 && link < text.length ? link + 1 : body
        if (width > 1 || (body < text.length && !/\s/.test(text[body]))) end = nextDelimiter(text, "*", from)
        if (width === 1) open = end < 0 && !/^\s/.test(text.slice(body, body + 1))
        else if (width === 2) {
          open = end < 0 || (end > body && end + 1 === text.length)
          heals = !open && (end === body || text[end + 1] !== "*")
        } else {
          // One or two stars at the end are the start of the closer. Elsewhere, the first of the three is text.
          const isPart = end >= 0 && !text.startsWith("***", end)
          if (isPart && (final || formulaAfter || !/^\*\*?$/.test(text.slice(end)))) continue
          open = end < 0 || (isPart && !!decided)
        }
        break
      }
    } else {
      const closer = formulaCloser(text, i)
      if (!closer) {
        if (i + 1 === text.length) open = true
        if (!open) {
          if (ch === 92 && text[i + 1] === "\\") i++
          continue
        }
      } else {
        formula = true
        width = 2
        if (!missing.has(closer)) end = nextDelimiter(text, closer, i + 2)
        if (end < 0) {
          missing.add(closer)
          if (stopAtFormula) return { last, italicAt, formulaAt: i, quiet, address }
          open = true
        } else if (end === i + 2) end = -1
      }
    }
    if (open || heals) end = -1
    while (keep[next] <= i) next++
    if (keep[next] < end && !(keep[next] === i + width && link === end - 1)) {
      end = -1
      heals = true
    }
    if (end < 0) {
      if (open && openers) {
        const kind = formula ? text.slice(i, i + 2) : text[i]
        if (!openers.has(kind)) openers.set(kind, i)
      }
      if (ch === 92 || (decided && open && !isH)) skip = width - 1
      if (open && (decided ? decided.heals : !final)) {
        quiet ||= ch === 96 || ch === 91 || (ch === 42 && (width > 1 ? !isHealSpace(text[i + width]) : i === last || !isHealWord(text, i))) ? i + 1 : 0
      }
      if (decided) {
        if (open) {
          // Rewind on a possible closer.
          const guard = ch === 91 ? "]" : ch === 96 || ch === 42 ? text[i] : ""
          if (!decided.guard || !guard || (!decided.guard.has(guard) && ((last && i >= decided.passes) || decided.source.includes(guard, from) || (ch === 91 && !g.extended && decided.source.includes("]("))))) {
            decided.open = i
            break
          }
          decided.guard.add(guard)
        }
        // The healing of a tail reads a label without a link too.
        if (ch === 91 && !open) decided.healed.push({ start: i, end: bracket + 1 })
        // Keep the preceding scalar for healing.
        if ((heals || open) && healFrom < 0) healFrom = Math.max(last, i - 2)
      }
      i += skip
      continue
    }
    // Look past closing stars before turning a styled host into a link.
    const styledAddress = ch === 42 && g.extended && !inside && addressAt(i + width, end, width)
    if (decided && styledAddress === -1) {
      decided.open = i
      break
    }
    const label = ch === 91 || link === end - 1
    const body = text.slice(i + width + (label && ch === 42 ? 1 : 0), label ? bracket : end)
    if (g.extended && !isH) inside = inAddress(inside, body)
    if (links && ch === 91) links.push(i)
    if (protectedSpans && (ch === 96 || formula)) protectedSpans.push({ start: i, end: end + width })
    if (runs) {
      if (i > last) runs.push({ text: text.slice(last, i) })
      if (isH) runs.push(linkRun(body))
      else if (label) {
        const run = linkRun(body, text.slice(bracket + 2, ch === 91 ? end : link))
        runs.push(ch === 42 ? styled(run, width) : run)
      } else if (formula) {
        const run = { text: text.slice(i, end + 2) }
        formulas.add(run)
        runs.push(run)
      } else {
        runs.push(ch === 96 ? { text: body, code: true }
          : styled(styledAddress === end ? linkRun(body) : { text: body }, width))
      }
    }
    if (decided) {
      // The link after the star is open, so the style can still end after it.
      if (link === text.length) {
        if (decided.guard && !decided.source.includes("]", i)) decided.guard.add("]")
        else decided.healed.push({ start: i, end: Infinity })
      }
      if (healFrom >= 0) decided.healed.push({ start: healFrom, end: end + width })
      healFrom = -1
      decided.spans.push({ start: i, end: end + width })
    }
    italicAt = ch === 42 && width === 1 ? i : -1
    quiet = 0
    last = Math.min(end + width, text.length)
    i = last - 1
  }
  if (decided) {
    if (healFrom >= 0) decided.healed.push({ start: healFrom, end: Infinity })
    if (other) {
      decided.open = Math.min(decided.open, other.open)
      decided.others = other.spans
      for (const mark of other.guard ?? []) decided.guard!.add(mark)
    }
  }
  return { last, italicAt, formulaAt: -1, quiet, address }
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

/** The text before a destination that still arrives, and the start of an open formula in it. */
function visibleText(source: string, g: Grammar) {
  const visible = beforePendingDestination(source, g)
  return { visible, formulaAt: g.document && /\$\$|\\[([]/.test(visible) ? scanInline(visible, g, undefined, { stopAtFormula: true }).formulaAt : -1 }
}

function pendingLabel(tail: string, g: Grammar, end?: InlineEnd): string {
  if (!tail.includes("[") || oddBackticks(tail)) return tail
  const pending = pendingLink(tail, g.extended)
  if (!pending) return tail
  if (end && pending.end < tail.length) end.endsOpen = false
  return tail.slice(0, pending.start) + tail.slice(pending.start + 1, pending.end)
}

const MARKER = /[`*\[]|:\/\//
const MATH_MARKER = /[`*\[$\\]|:\/\//

/** What a read of an open text says beside its runs. */
type InlineEnd = {
  /** Ordinary characters after the source would only make the last run longer. */
  endsOpen: boolean
  /** Where the runs start in the source, and whether one of them is a complete span. */
  starts: number[]
  hasSpan: boolean
  /** Length of the text before an open destination, which is not shown. */
  cut?: number
} & Pick<InlineScan, "quiet" | "address">
const newEnd = (): InlineEnd => ({ endsOpen: false, starts: [], hasSpan: false, quiet: 0, address: false })

export function sameInline(source: string, runs: readonly AnswerRun[]): boolean {
  return sameTree(parseInlineRuns(source, false, newGrammar({ extendedMarkdown: true }, true)), runs)
}

function parseInlineRuns(source: string, streaming: boolean, g: Grammar, hasPrefix = false, end = newEnd()): AnswerRun[] {
  if (!(g.document ? MATH_MARKER : MARKER).test(source)) return [{ text: source }]
  const runs: AnswerRun[] = []
  if (!streaming) {
    const { last, address } = scanInline(source, g, runs, { final: true })
    if (last < source.length) {
      runs.push({ text: source.slice(last) })
      end.endsOpen = !address
    }
    return runs.length || hasPrefix ? runs : [{ text: source }]
  }
  // Open formulas stay raw.
  const { visible, formulaAt } = visibleText(source, g)
  const text = formulaAt < 0 ? visible : visible.slice(0, formulaAt)
  end.endsOpen = text.length === source.length
  if (formulaAt < 0 && !end.endsOpen) end.cut = text.length
  healInline(text, g, runs, visible[text.length], end)
  if (formulaAt >= 0) {
    end.endsOpen = true
    end.starts[runs.length] = formulaAt
    const raw = { text: source.slice(formulaAt) }
    formulas.add(raw)
    runs.push(raw)
  }
  return runs.length || hasPrefix ? runs : [{ text: "" }]
}

// At the end, `**bold*` can still become bold.
function healInline(text: string, g: Grammar, runs: AnswerRun[], next: string | undefined, end: InlineEnd) {
  const { last, italicAt, quiet, address } = scanInline(text, g, runs, { next })
  end.hasSpan = last > 0
  end.quiet = quiet
  end.address = !next && address
  if (last === text.length) {
    end.endsOpen = false
    const before = runs.at(-2)
    if (next || !before || !isPlain(before) || !before.text.endsWith("*")) return
    const span = runs.at(-1)!
    if (italicAt > 0 && !escapedDelimiter(text, italicAt - 1)) {
      delete span.italic
      span.bold = true
      before.text = before.text.slice(0, -1)
    } else if (g.extended && (span.link || span.ref) && !span.bold && !span.italic) {
      const opener = healOpener(before.text, g)
      if (opener?.width && opener.end === before.text.length) {
        styled(span, opener.width)
        before.text = before.text.slice(0, opener.at)
      }
    }
    if (!before.text) runs.splice(-2, 1)
    return
  }
  const tail = text.slice(last)
  const opener = healOpener(tail, g)
  if (!opener || opener.at) {
    end.starts[runs.length] = last
    runs.push({ text: opener ? pendingLabel(tail.slice(0, opener.at), g) : pendingLabel(tail, g, end) })
  }
  if (!opener) return
  const { width, end: start } = opener
  end.starts[runs.length] = last + start
  let stop = tail.length
  if (width > 1) {
    while (stop > start && tail[stop - 1] === "*" && !escapedDelimiter(tail, stop - 1)) stop--
  }
  const body = tail.slice(start, stop)
  if (width ? !body.trim() : !body) end.endsOpen = false
  else runs.push(width ? styled({ text: pendingLabel(body, g, end) }, width) : { text: body, code: true })
}

// ---- Lines ----

// The text of a heading or an item is one line, also for the breaks that `.` does not match.
const ATX = /^(#{1,3})\s+(?=\S.*$)/
const atxLevel = (line: string) => ATX.exec(line)?.[1].length ?? 0

function boldStar(line: string, g: Pick<Grammar, "extended">) {
  const star = line.indexOf("*", 2)
  if (g.extended && line.startsWith("**[")) {
    const label = nextDelimiter(line, "]", 3)
    // A label that is still open can have a star too.
    const end = label < 0 || label + 1 === line.length ? line.length : label > 3 && line[label + 1] === "(" ? destination(line, label + 2).end : 0
    if (end + 1 >= line.length && !/^\*\*:?$/.test(line.slice(star))) return -1
    if (end > label + 2 && line[end + 1] === "*") return end + 1
  }
  return star
}

/** The next mark that can decide if this open line is bold as a whole, or "" when that is decided. */
function boldMark(line: string, g: Grammar) {
  if (boldStar(line, g) >= 0) return ""
  const star = line.indexOf("*", 2)
  if (star < 0 || star === line.length - 1) return "*"
  // It starts with a link that has a star.
  const label = nextDelimiter(line, "]", 3)
  return label < 0 ? "]" : label === line.length - 1 ? "(" : destination(line, label + 2).end < line.length ? "*" : ")"
}

export const isWholeBold = (line: string, g: Pick<Grammar, "extended">) => line.startsWith("**") && isBoldLine(line, boldStar(line, g))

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
    const runs = parseInlineRuns(colon ? line.slice(0, -1) : line, streaming && g.extended, g)
    if (colon && !runs[0].link && !runs[0].ref) runs[0].text += ":"
    else if (colon) runs.push({ text: ":" })
    return { type: "heading", level: 3, runs }
  }
  return null
}

const TABLE_SEP_RE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/

const SINGLE_SEP = /^\|\s*:?-{2,}:?\s*\|$/
const singleHeader = (line: string) => line[0] === "|" && line.length > 1 && nextDelimiter(line, "|", 1) === line.length - 1
const isSeparator = (line: string, canBeSingle: boolean) => TABLE_SEP_RE.test(line) || (canBeSingle && SINGLE_SEP.test(line))
const tableStart = (line: string, sep: string, g: Grammar) => isSeparator(sep, g.extended && singleHeader(line))

const DIVIDER_RE = /^ {0,3}([-*_])( *\1){2,}$/
const QUOTE_RE = /^>\s?(.*)$/

const isDivider = (line: string) => DIVIDER_RE.test(line)

const ITEM = /^(?:\d+[.)]|[-*•])\s+(?=\S.*$)/
const itemMarker = (line: string) => ITEM.exec(line)?.[0]
/** The mark of an item, also of one without text: a bullet alone, or a number alone when it is 0 or 1 or goes on with an ordered list. */
const anyMarker = (line: string, complete: boolean, ordered: boolean | undefined, g: Grammar) => itemMarker(line) ??
  (g.extended && (complete || !g.streaming) ? (ordered ? /^(?:[-*•]|\d+[.)])$/ : /^(?:[-*•]|0*[01][.)])$/).exec(line)?.[0] : undefined)
const isOrdered = (marker: string) => /^\d/.test(marker)

/** The backticks or tildes that open a fence on this trimmed line, or "". No other such mark can follow them. */
const fenceMarks = (line: string, { legacyFences, extended }: Pick<Grammar, "legacyFences" | "extended">) =>
  (legacyFences ? /^```/ : extended ? /^([`~])\1\1+(?!\1|[^]*\1)/ : /^`{3,}(?=[^`]*$)/).exec(line)?.[0] ?? ""

/** No other character is in the line than those of `marks`. */
const isOnly = (line: string, marks: string) => !line.replaceAll(marks[0], "")
const closesFence = (raw: string, marks: string, legacy = false) => raw.trim().startsWith(marks) && (legacy || isOnly(raw.trim(), marks))

const closesFormula = (line: string) => line === "$$" || line === "\\]"
/** This line ends the fence or the formula. */
const closes = ({ marks }: FenceInfo, raw: string, g: Grammar) => (marks ? closesFence(raw, marks, g.legacyFences) : closesFormula(raw.trim()))
const opensFormula = (line: string) => line === "$$" || line === "\\["
/** More text can make this line `$$x$$`, or go on after it. */
const mayBeFormula = (line: string) => line.startsWith("$$") && [-1, line.length - 2].includes(nextDelimiter(line, "$$", 2))
const isFormula = (line: string, complete: boolean, g: Grammar) => g.document && (complete || !g.streaming) && isFormulaLine(line)

// Tables need one more line.
const startsBlock = (line: string, complete: boolean, g: Grammar) =>
  !!fenceMarks(line, g) || QUOTE_RE.test(line) || atxLevel(line) > 0 || isDivider(line) || !!itemMarker(line) ||
  (g.document && complete && opensFormula(line)) || isFormula(line, complete, g) || ((complete || !provisional(g)) && isWholeBold(line, g))

const UNDECIDED = /^(?:``?$|~~?$|>|#{1,3}(?:\s|$)|([-*_])(?: *\1)*$|[-*•](?:\s|$)|\d+(?:$|[.)](?:\s|$)))/

// Could more text change startsBlock?
function isUndecided(line: string, afterPipe: boolean, g: Grammar): boolean {
  if ((afterPipe && /^[|:\-\s]*$/.test(line)) || UNDECIDED.test(line) || fenceMarks(line, g) ||
      (g.document && (/^(?:\$|\\\[?)$/.test(line) || mayBeFormula(line)))) return true
  const star = line.startsWith("**") ? boldStar(line, g) : 0
  return star < 0 || (star > 0 && /^\*(?:\*:?)?$/.test(line.slice(star)))
}

/** Marks that can make another block of this long open line, which is text until one of them arrives. "" when only a short line can wait. */
const laterMarks = (line: string, g: Grammar) => line.length < 64 ? "" : line.startsWith("$$") ? "\n"
  : line.startsWith("**") ? boldMark(line, g) : /^\d+$/.test(line) ? ".)" : ""

const provisional = (g: Grammar) => g.document && g.streaming

/** Columns of white space before the text. A tab goes to the next multiple of 4. */
function indentOf(raw: string): number {
  let columns = 0
  for (let i = 0; i < raw.length && !raw[i].trim(); i++) columns = raw.charCodeAt(i) === 9 ? (Math.floor(columns / 4) + 1) * 4 : columns + 1
  return columns
}

function markOf(raw: string, marker: string): AnswerItemMark {
  const number = /^\d{1,9}(?!\d)/.exec(marker)?.[0]
  const indent = indentOf(raw)
  return Object.freeze(number ? { indent, number: Number(number) } : { indent })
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
  const [first, ...rest] = withoutBullet(line).split("::")
  const tool = first.trim()
  const target = rest.join("::").trim()
  if (!tool) return null
  return target ? { tool, target } : { tool }
}

function parseOptionLine(line: string): AnswerOption | null {
  const [first, second = "", ...rest] = withoutBullet(line).split("::")
  const label = first.trim()
  if (!label) return null
  const prompt = second.trim() || label
  const rationale = rest.join("::").trim()
  return rationale ? { label, prompt, recommended: true, rationale } : { label, prompt }
}

function parseInsightLine(line: string): AnswerInsight | null {
  const [label, value, ...parts] = withoutBullet(line).split("::").map((part) => part.trim())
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
  label, value, ...(description !== undefined && { description }), ...(action && { action }),
})

function parseInsightValue(item: unknown): AnswerInsight | null {
  if (!isRecord(item)) return null
  const { label, value, description, action } = item
  if (typeof label !== "string" || !label.trim() || typeof value !== "string" || !value.trim() ||
      (description !== undefined && typeof description !== "string")) return null
  if (action === undefined) return newInsight(label, value, description)
  if (!isRecord(action) || typeof action.label !== "string" || typeof action.href !== "string") return null
  return newInsight(label, value, description, { label: action.label, href: action.href })
}

/** Each unpaired surrogate becomes U+FFFD, so the length does not change. */
export const wellFormed = (text: string) => /[\ud800-\udfff]/.test(text)
  ? text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (unit) => (unit.length === 2 ? unit : "\ufffd")) : text

// Strings of a document are well-formed, also when they come from a JSON escape or a host handler. A key without a value
// is dropped: the block schema ignores it, JSON loses it, and a receiver knows no other names.
function wellFormedTree<T>(value: T): T {
  if (typeof value === "string") return wellFormed(value) as T
  if (value && typeof value === "object") {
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
  return { block: ownBlock(block, g)!, dropped: values.length - items.length }
}

/** The value of a tag whose body is JSON. */
const readJSON = (tag: string, source: string, g: Grammar) => (tag === "chart" ? readChart(source, g) : readInsightsJSON(source.trim(), g))

/** A block that did not come from the source text, as this grammar shows it. In a document, deeper arrays in `chart.kind` make the whole
 * chart code: null. */
const ownBlock = (block: AnswerBlock, g: Grammar) =>
  !g.document ? block : block.type === "chart" && !chartKind(block.kind, MAX_KIND_DEPTH) ? null : wellFormedTree(block)

function readChart(source: string, g: Grammar): Structured | null {
  const chart = parseAnswerChart(source)
  const block = chart && ownBlock(chart, g)
  return block && { block, dropped: 0 }
}

type FenceInfo = { marks: string; info: string; token: string; tag: string; lang: string | undefined }

function readFenceInfo(line: string, marks: string): FenceInfo {
  const info = line.slice(marks.length).trimStart()
  const token = /^\S*/.exec(info)![0]
  // Only a fence of tildes can have a backtick here.
  return { marks, info, token, tag: token.toLowerCase(), lang: (marks[0] === "~" ? /^[\w+#.`-]+/ : /^[\w+#.-]+/).exec(token)?.[0] }
}

const FORMULA: FenceInfo = { marks: "", info: "", token: "", tag: "", lang: "math" }

/** The fence or the formula that this trimmed line opens. */
function opening(line: string, complete: boolean, g: Grammar): FenceInfo | undefined {
  const marks = fenceMarks(line, g)
  if (marks) return readFenceInfo(line, marks)
  if (g.document && complete && opensFormula(line)) return FORMULA
}

/** The info line, when it says more than the block already does. The items of a list that a host handler returned have no source line,
 * so each one gets the columns before the fence. */
function fenceFacts({ info, tag, token }: FenceInfo, block: AnswerBlock, dropped: number, indent: number): Partial<BlockFacts> {
  const known = block.type === "code" ? block.lang : isBuiltIn(tag) ? tag : token
  return {
    info: info && info !== known ? info : undefined, dropped,
    ...(block.type === "list" && { indent: 0, marks: ownList(block.items.map(() => Object.freeze({ indent }))) }),
  }
}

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

const codeBlock = (text: string, lang: string | undefined, isChart: boolean): AnswerBlock =>
  (isChart ? { type: "code", lang, text } : { type: "code", text, lang })

// The whole body of one fence that starts at `at`. The incremental reader below must agree with it for every split.
// `isLast`: its last line has no newline.
function readFenceBody(fence: FenceInfo, body: string[], closed: boolean, g: Grammar, out: Reader, at: number, isLast: boolean) {
  const { tag } = fence
  const isKnown = isBuiltIn(tag)
  const isChart = tag === "chart"
  const source = body.join("\n")
  const counts = { recommended: false, dropped: 0, withheld: 0 }
  let block: AnswerBlock | null = null
  if (!isKnown) {
    if (closed && g.fences) block = ask(out, g, at, body.length, isLast, () => customFence(g, fence.token, source))
  } else if (modeOf(tag, source) === "json") ({ block, dropped: counts.dropped } = readJSON(tag, source, g) ?? { block, dropped: 0 })
  else {
    const entries: unknown[] = []
    for (let i = 0; i < body.length; i++) {
      const isOpen = isLast && !closed && i === body.length - 1
      addEntry(tag, body[i], g, (id) => ask(out, g, at, i, isOpen, () => g.accept(id), id), entries, counts)
    }
    if (entries.length) block = { type: tag, [childKey({ type: tag } as AnswerBlock)!]: entries } as unknown as AnswerBlock
  }
  if (!block) {
    counts.dropped = 0
    // Schema v1 output documents the drop of an invalid special fence. A document shows its text.
    if (!isKnown || isChart || (g.document && tag !== "context" && source.trim())) {
      block = codeBlock(isChart ? source : stripNewlines(source), isKnown ? tag : fence.lang, isChart)
    }
  }
  return { block, dropped: counts.dropped, withheld: counts.withheld }
}

const hasHandler = ({ fences }: Grammar, tag: string) => !!fences && tag !== "" && Object.hasOwn(fences, tag)

function customFence(g: Grammar, tag: string, body: string): AnswerBlock | null {
  if (!hasHandler(g, tag)) return null
  try {
    const block = structuredClone(g.fences![tag](body, tag))
    return block && validateAnswerBlocks([block]).valid ? ownBlock(cloneAnswerBlock(block), g) : null
  } catch {
    return null
  }
}

// ---- Copies and comparison ----

const noValue = (): never => { throw new TypeError("Cannot copy a block with a missing value") }
// A field that is no array, or has a value missing, throws here.
const COPIES: Record<string, (value: any) => unknown> = {
  ...fieldCopies((values, copy) => values.map((value: unknown) => copy(value ?? noValue()))),
  series: (series: any[]) => series.map(({ label, values }) => ({ label, values: [...values] })),
}

export function cloneAnswerBlock(block: AnswerBlock): AnswerBlock {
  const fields = blockFields(block)
  if (!fields) return structuredClone(block)
  const from: Record<string, unknown> = block
  const next: Record<string, unknown> = {}
  for (const name of fields.known) {
    if (name !== "prompt" || from.prompt !== undefined) next[name] = COPIES[name] ? COPIES[name](from[name]) : from[name]
  }
  return next as AnswerBlock
}

// The v1 AST has bounded depth except for the legacy singleton chart.kind
// arrays. Walk those iteratively, including during structural comparison.
function freezeTree(value: unknown): void {
  while (Array.isArray(value) && value.length === 1) {
    Object.freeze(value)
    value = value[0]
  }
  if (value === null || typeof value !== "object") return
  for (const child of Object.values(value)) freezeTree(child)
  Object.freeze(value)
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
  const lines = text.split(text.includes("\r") ? /\r?\n/ : "\n")
  // Offsets are asked for in rising order, so one walk over the newlines finds them all.
  let knownLine = 0
  let knownAt = 0
  const startOf = (line: number) => {
    for (; knownLine < line; knownLine++) knownAt = text.indexOf("\n", knownAt) + 1
    return offset + knownAt
  }
  const lastLine = lines.length - 1
  const tailLine = g.streaming ? lines.length - (lines[lastLine].trim() ? 1 : 2) : -1
  const settle = (line: number, v1: boolean) => (out.settle !== undefined && out.settle(startOf(line), firstLine + line, v1))
  const emit = (block: AnswerBlock, start: number, end = start, more?: Partial<BlockFacts>) => {
    const at = { at: startOf(start), line: firstLine + start, indent: indentOf(lines[start]) }
    emitBlock(g, out, block, at, startOf(end) + lines[end].length, firstLine + end, more)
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
    }, i - items.length, i - 1, { indent: 0, marks: ownList(marks) })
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
      out.fenced = !closed && complete
      const asks = fence.tag === "context" || (closed && !isBuiltIn(fence.tag) && hasHandler(g, fence.token))
      if (asks && complete && i >= lastLine && out.leave?.()) return out
      const read = readFenceBody(fence, lines.slice(first + 1, i), closed, g, out, g.document ? startOf(first) : 0, i >= lastLine)
      out.withheld += read.withheld
      if (read.block) emit(read.block, first, closed ? i : lastLine, fenceFacts(fence, read.block, read.dropped, indentOf(lines[first])))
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
    const formula = isFormula(line, complete, g)
    if (formula || isDivider(line)) {
      if (start()) return out
      emit(formula ? codeBlock(line.slice(2, -2).trim(), "math", false) : { type: "divider" }, i)
      if (complete && !line.includes("|") && settle(i + 1, true)) return out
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
    const marker = paragraph.length ? itemMarker(line) : anyMarker(line, complete, list?.ordered, g)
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

/** The values as a frozen array, built on the first call. */
export function lazyList<T>({ list, size, tail }: Shared<T>): () => readonly T[] {
  let values: readonly T[] | undefined
  return () => (values ??= Object.freeze(list.slice(0, size).concat(tail)))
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
function grow(text: Text, value: string, counter: CopyCounter, track = false): Text {
  if (!value) return text
  let { head, small } = text
  const joined = small + value
  if (joined.length >= LEAF) {
    flat = joined.charCodeAt(0) // reading one unit makes the engine flatten the joined string
    counter.copied += joined.length
    head += joined === value ? detach(value) : joined // a piece on its own can be a view into a larger string of the host
    small = ""
  } else small = joined
  return { id: text.id, head, small, length: text.length + value.length, from: text.from, added: track ? text.added + value : "" }
}

/** A string that does not keep the text it was cut from alive. */
function detach(value: string): string {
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
// Kept on the block or the node, out of sight of copies, comparisons and JSON. A WeakMap would keep a table for every block
// that lived between two collections, which is megabytes when an answer arrives one character at a time.
const PARTS = Symbol("parts")
export const knownParts = (target: object) => (target as { [PARTS]?: Parts })[PARTS]
const setParts = (target: object, value: Parts) => Object.defineProperty(target, PARTS, { value })

/** Define `key` as an array that is built on its first read, and keep its parts. */
export function share(target: object, key: string, values: Parts) {
  Object.defineProperty(target, key, { enumerable: true, get: lazyList(values) })
  setParts(target, values)
}

/** The array of a block that can grow. */
const CHILD_KEYS: Partial<Record<AnswerBlock["type"], string>> = {
  p: "runs", heading: "runs", quote: "runs", table: "rows", list: "items", insights: "items", tools: "items", options: "options", context: "refs",
}
const childKey = (block: AnswerBlock) => CHILD_KEYS[block.type]

function shareBlock(block: AnswerBlock, values: Parts): AnswerBlock {
  share(block, childKey(block)!, values)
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
  resetLeads(block)
  Object.freeze(block)
}

/** Forget how the text of a final block grew. */
export function closeBlock(block: AnswerBlock) {
  const shared = knownParts(block)
  if (shared) shared.leads = shared.last = undefined
}

/** The texts of this block did not grow in this update. */
function resetLeads(block: AnswerBlock) {
  const shared = knownParts(block)
  for (const leads of [shared?.leads, shared?.last?.runs.leads]) {
    for (const lead of leads ?? []) {
      lead.from = lead.length
      lead.added = ""
    }
  }
}

export type TextDiff = { keep: number; add: string }

function commonPrefix(a: string, b: string): number {
  const i = samePrefix(a, b)
  return splitsSurrogatePair(a, i) || splitsSurrogatePair(b, i) ? i - 1 : i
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
  const [old, now] = [a, b] as unknown as Record<string, unknown>[]
  if (a.type !== "p") for (const name of ["level", "ordered", "header", "prompt"]) if (!sameTree(old[name], now[name])) return undefined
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
          sameTree((old as unknown[]).slice(0, left.last.cell), (now as unknown[]).slice(0, left.last.cell))) {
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

export function sharedFrom<T>(values: Shared<T>, from: number): T[] {
  const out: T[] = []
  for (let i = from; i < sharedLength(values); i++) out.push(sharedAt(values, i))
  return out
}

/** Length of the equal start of two lists of marks. */
export function sameMarks(a: Shared<AnswerItemMark>, b: Shared<AnswerItemMark>): number {
  const total = Math.min(sharedLength(a), sharedLength(b))
  let i = a.list === b.list ? Math.min(a.size, b.size) : 0
  while (i < total && sameTree(sharedAt(a, i), sharedAt(b, i))) i++
  return i
}

// ---- Inline text of an open paragraph ----

type Inline = {
  /** Runs whose opening and closing decisions cannot change. */
  runs: AnswerRun[]
  count: number
  inside?: boolean
  /** `Grammar.skip` for the rest. */
  skip: number
  /** The final part of the ordinary run after them. */
  plain: Text
  /** The rest: it starts at or before the first opener that later text can still complete. */
  source: Text
  /** A destination hides all its text, not just its syntax. */
  hidden?: { runs: AnswerRun[]; guard: string[]; depth: number; slash: boolean }
  /** Before a provisional span: a possible closer reopens this suffix, never a previous block. */
  back?: { inside?: boolean; guard: string[]; plain: Text; count: number; skip: number; source: Text; streaming: boolean | undefined }
  /** The rest starts with a formula that is still open: while text arrives, only one of these changes how the text after it is read. */
  closers?: string[]
  short?: Short
  /** A long rest whose last run only gets longer while ordinary characters arrive. */
  open?: { before: AnswerRun[]; last: AnswerRun; text: Text; streaming: boolean; lead?: Lead; quiet: number
    address: boolean
    /** A bracket or parenthesis can still complete an explicit link. */
    isLink: boolean }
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
  /** The text that was taken out has an address, and this open mark keeps it as text. */
  quiet?: number
}

// Between these units a cut changes no mark: ordinary text, or the inside of one run of a single mark.
const isSeam = (text: string, at: number) => at > 0 && at < text.length && !/[\udc00-\udfff]/.test(text[at]) && !escapedDelimiter(text, at)
const isPlainSeam = (text: string, at: number, stops = /[`*\]$(]/) => isSeam(text, at) &&
  (/[^`*[\\]/.test(text[at - 1]) || escapedDelimiter(text, at - 1)) && !stops.test(text[at])
/** The same for a text without `[`, where `](` is no mark. */
const isUnlinkedSeam = (text: string, at: number) => isPlainSeam(text, at, /[`*$]/)
const isRunSeam = (text: string, at: number) => isSeam(text, at) && /^(.)\1{7}$/.test(text.slice(at - 4, at + 4))

function findSeam(text: string, at: number, to: number, step: 1 | -1, test: (text: string, at: number) => boolean): number {
  for (let i = 0; i < 32 && (to - at) * step >= 0; i++, at += step) if (test(text, at)) return at
  return -1
}

/** The last bracket without a backslash opens. */
const OPEN_BRACKET = /(?:^|[^\\])(?:\\\\)*\[(?:\\[^]|[^\\\]])*\\?$/

/** The context that `text` needs, the end of the text that this context replaces, and the start of the run that has the cut. */
function shorten(text: string, starts: number[], g: Grammar): { context: string; end: number; run: number } | undefined {
  // Two marks of a possible link are too much for a short form. A `[` without a label never opens one.
  const isLinked = g.extended ? /\[(?!\])/.test(text) : text.includes("[")
  if (isLinked && text.includes("](")) return
  const openers = new Map<string, number>()
  if (scanInline(text, g, undefined, { openers }).last) return
  const heal = healOpener(text, g)
  const keep = [...openers.values(), ...(heal ? [heal.at] : [])].sort((a, b) => a - b)
  const pending = pendingLink(text, g.extended)?.start ?? Infinity
  let end = Math.min(text.length - 4, beforeAddress(text, g) - 2)
  let needsRun = false
  for (const [kind, at] of openers) {
    // Only a cut inside one run of a single mark keeps an open address.
    needsRun ||= /h/i.test(kind)
    if (/^[$\\]/.test(kind)) end = Math.min(end, at)
  }
  const near = keep.filter((at) => at + 3 < end)
  end = Math.min(end, ...keep.slice(near.length))
  const from = near.length ? near.at(-1)! + 2 : 1
  let low = -1
  // Prefer an even cut inside one contiguous run of a single character so mark parity cannot flip.
  let high = findSeam(text, end, from + 1, -1, isRunSeam)
  if (high > 0) {
    let start = high - 4
    while (text[start - 1] === text[high]) start--
    low = Math.max(from, start + 4)
    if (text[high] === "\\" && escapedDelimiter(text, low)) low++
    if ((high - low) % 2) {
      if (isRunSeam(text, high - 1)) high--
      else if (isRunSeam(text, low + 1)) low++
      else high = -1
    }
    if (low > 64 || !isRunSeam(text, low) || (pending >= low && pending < high)) high = -1
    if (high <= low) end = start
  }
  if (high <= low) {
    if (needsRun) return
    const isSafe = isLinked ? isPlainSeam : isUnlinkedSeam
    low = findSeam(text, from, end, 1, isSafe)
    if (low < 0 || low > 64) return
    high = findSeam(text, pending < low ? end : Math.min(end, pending), low + 1, -1, isSafe)
    const middle = text.slice(low, high)
    if (high < 0 || oddBackticks(middle) || (middle.includes("]") && OPEN_BRACKET.test(text.slice(0, low)))) return
  }
  const run = starts.filter((at) => at <= low).at(-1)
  if (run === undefined || (starts.find((at) => at > low) ?? high) < high) return
  return { context: text.slice(0, low), end: high, run }
}

/** The length of the text without a scheme that is still arriving at its end. */
function beforeAddress(text: string, g: Grammar): number {
  return g.extended ? /h(?:tt?|ttps?(?::\/{0,2})?)?$/i.exec(text)?.index ?? text.length : text.length
}

const newInline = (): Inline => ({ runs: [], count: 0, skip: 0, plain: newText(), source: newText() })

// Never cut inside a possible link. A bracket in one of the spans `known` is no part of one.
function openBrackets(text: string, out: Span[], extended: boolean, known: Span[]) {
  let span = 0
  let from = -1
  let open = -1
  let inDestination = false
  for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if ((ch !== 91 && ch !== 93 && ch !== 41) || escapedDelimiter(text, i)) continue
    while (known[span]?.end <= i) span++
    if (known[span]?.start < i) continue
    if (ch === 91) {
      if (from < 0) from = i
      open = i
    } else if (ch === 93) {
      if (open < 0 || i + 1 === text.length) continue
      // The first opener can use a second '[' as its label.
      const hasLabel = i > from + 1
      const isEmpty = i === open + 1
      open = -1
      if (text.charCodeAt(i + 1) === 40 && (!extended || hasLabel)) {
        if (extended) {
          const { end } = destination(text, i + 2)
          if (end === text.length) break
          // `pendingLink` takes the last '[', so it sees no label here and finds a '[' in the destination.
          if (isEmpty) {
            out.push({ start: from, end: end + 1 })
            from = -1
            continue
          }
          i = end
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

// Keep the preceding scalar and trailing escapes. `isAgain`: a mark took the decision before back, so this one passes as few marks as it can.
function decideInline(source: string, g: Grammar, runs: AnswerRun[], streaming: boolean | undefined, isAgain = false, passes = 0):
  { count: number; last: number; end: number; skip: number; guard?: Set<string>; closers?: string[] } {
  const open = beforeAddress(source, g)
  if (!MATH_MARKER.test(source)) {
    const end = Math.max(0, open - 2)
    return { count: 0, last: 0, end, skip: end ? Math.max(0, (g.skip ?? 0) - end) : g.skip ?? 0 }
  }
  const guard = streaming !== undefined && source.length >= 64 ? new Set<string>() : undefined
  // While a destination or a formula is open, the full read sees no mark after its start, so none decides what is before it.
  const { visible, formulaAt } = visibleText(source, g)
  const text = formulaAt >= 0 ? visible.slice(0, formulaAt) : g.document && /[$\\]$/.test(visible) ? visible.slice(0, -1) : visible
  const decided: Decisions = { spans: [], open: Math.min(open, text.length), healed: [], guard, heals: !!streaming, source, passes }
  const protectedSpans: Span[] | undefined = g.extended && source.includes("[") ? [] : undefined
  scanInline(text, g, runs, { decided, protectedSpans, next: source[text.length] })
  const { spans, healed: blocked } = decided
  // A label that opens inside the first span is still open too.
  if (passes && !source.includes("]")) guard!.add("]")
  // Code and formulas that both scans read in the same way are final.
  const starts = new Set(decided.others?.map((span) => span.start))
  if (!guard?.has("]") && source.includes("[")) openBrackets(source, blocked, g.extended,
    protectedSpans?.filter((span) => !decided.others || starts.has(span.start)) ?? [])
  // A bracket inside code or math does not close a label for beforePendingDestination, also when an open mark makes it code later.
  if (protectedSpans && !guard?.has("]")) {
    const pending = pendingLink(source.slice(0, decided.open), true, protectedSpans)
    if (pending) blocked.push({ start: pending.start, end: Infinity })
  }
  // A mark before the formula can still end in it, also in the default scan.
  const closers = formulaAt < 0 ? undefined
    : [formulaCloser(source, formulaAt)!, .../[`*[]/.test(source.slice(0, formulaAt)) ? ["`", "*", "]", ")", "$$"] : []]
  let spanLimit = decided.open
  // Leave final links for healing.
  if (g.extended && guard?.has("*") && source.endsWith(")")) spanLimit = Math.min(spanLimit, source.length - 1)
  let textLimit = decided.open - 2
  let n = spans.length
  for (let tries = 16; ; tries--) {
    // Each try reads all spans again. To decide nothing is right for every text.
    if (!tries) spanLimit = textLimit = 0
    while (n && spans[n - 1].end > spanLimit) n--
    const last = n ? spans[n - 1].end : 0
    let end = Math.max(last, n < spans.length ? Math.min(textLimit, spans[n].start - 2) : textLimit)
    // Retain only context that suppresses a scheme. Taking an extra slash
    // from an adjacent scheme would hide it from the checkpoint.
    const scheme = beforeAddress(source.slice(0, end + 1), g)
    if (scheme <= end) {
      end = scheme
      if (end > last && /\w/.test(source[end - 1])) end--
      else if (end > last + 1 && source.endsWith("](", end)) end -= 2
    }
    if (end > last && escapedDelimiter(source, end)) end--
    const inside = blocked.filter((span) => span.start < end && end < span.end).at(-1)
    const cut = inside ?? decided.others?.find((span) => span.start < end && end < span.end)
    // A formula that opens before the end of a span of the default scan can take that end away.
    if (cut && (inside || /\$\$|\\[([]|`/.test(source.slice(end, cut.end)))) {
      spanLimit = textLimit = cut.start
      continue
    }
    let count = 0
    for (let i = 0, at = 0; i < n; i++) {
      count += spans[i].start > at ? 2 : 1
      at = spans[i].end
    }
    if (guard && passes < Infinity && spans.length && !count) {
      runs.length = 0
      return decideInline(source, g, runs, streaming, isAgain, isAgain && !passes ? spans[0].end : Infinity)
    }
    // Where the default scan is after the cut: behind its span that has the cut, or after a star that ended a span only here.
    let skip = end ? Math.max(0, (g.skip ?? 0) - end) : g.skip ?? 0
    if (decided.others && end && !skip && end !== g.skip) {
      skip = cut ? cut.end - end : source[end - 1] === "*" && !escapedDelimiter(source, end - 1) && !decided.others.some((span) => span.end === end) ? -1 : 0
    }
    return { count, last, end, skip, guard, closers }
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
function rewind(state: Inline, counter: CopyCounter): Inline {
  const { back, runs } = state
  if (!back) return state
  counter.copied += back.count
  return { ...back, runs: runs.slice(0, back.count) }
}

const SHORT_REST = 64

/** The runs of an open rest and where they start. `loose` is what the cut run shows after the final part of `lead`. */
type Seen = { runs: AnswerRun[]; starts: number[]; quiet: number; lead?: Lead; loose?: string }

/** Undefined when the rest has a complete span, an open destination or an open address. */
function readOpen(source: string, g: Grammar): Seen | undefined {
  const end = newEnd()
  const runs = parseInlineRuns(source, true, g, true, end)
  return end.hasSpan || end.address || end.cut !== undefined ? undefined : { runs, starts: end.starts, quiet: end.quiet }
}

const sameKind = (a: AnswerRun, b: AnswerRun) => sameRunStyle(a, b) && isPlain(a) === isPlain(b)

/** Undefined when marks hide the run. */
const shownRun = (runs: AnswerRun[], at: number): AnswerRun | undefined => (runs[at]?.text ? runs[at] : undefined)

/** Take more out of the middle of a rest that shows `seen`. Undefined when the result does not show the same. */
function shrink(short: Short, { runs, starts, quiet, loose }: Seen, plain: Text, update: Update): Short | undefined {
  const { source, at: known } = short
  const cut = shorten(source, starts, update.g)
  if (!cut) return
  const { context, end, run } = cut
  if (known && (run !== short.run || end <= known || !context.startsWith(source.slice(0, known)))) return
  const kept = context + source.slice(end)
  const now = readOpen(kept, update.g)
  const at = starts.indexOf(run)
  if (!now || now.runs.length !== runs.length || now.starts.indexOf(run) !== at) return
  for (let i = 0; i < runs.length; i++) if (i !== at && !sameTree(runs[i], now.runs[i])) return
  const style = shownRun(now.runs, at)
  const next: Short = { ...short, source: kept, at: context.length, run, prefix: runs.slice(0, at), style,
    quiet: source.includes("://") ? quiet : short.quiet }
  update.copied += kept.length
  if (!style) return shownRun(runs, at) ? undefined : next
  if (!sameKind(runs[at], style)) return
  let more = context.slice(known || run)
  if (known && more.includes("[")) return
  // The mark of a label that is still open is hidden within this run's body.
  const hidden = known || style.code ? -1 : pendingLink(source.slice(0, starts[at + 1]), update.g.extended)?.start ?? -1
  if (hidden >= run) more = context.slice(run, hidden) + context.slice(hidden + 1)
  const shown = more + source.slice(context.length, end)
  const all = loose ?? runs[at].text
  next.context += more
  if (!all.startsWith(shown) || style.text !== next.context + all.slice(shown.length)) return
  update.copied += shown.length
  next.joined ||= !known && !run && plain.length > 0 && isPlain(style)
  next.text = grow(next.joined && !short.joined ? plain : short.text, shown, update, true)
  return next
}

function newShort(rest: Text, plain: Text, update: Update): Short | undefined {
  if (rest.length < SHORT_REST) return
  const source = textOf(rest)
  update.copied += source.length
  const seen = readOpen(source, update.g)
  return seen && shrink({ source, at: 0, run: 0, context: "", text: newText(), joined: false, prefix: [] }, seen, plain, update)
}

/** Undefined when the new text closes an opener of the context: then the whole rest is read again. */
function growShort(short: Short, add: string, update: Update): Short | undefined {
  const next = { ...short, source: short.source + add, text: settled(short.text) }
  const seen = viewShort(next, "", update)
  return seen && (next.source.length < SHORT_REST * 2 ? next : shrink(next, seen, next.text, update) ?? next)
}

function viewShort({ source, run: start, context, text, prefix, style, quiet }: Short, extra: string, update: Update): Seen | undefined {
  const input = source + extra
  update.copied += input.length
  const seen = readOpen(input, update.g)
  const at = prefix.length
  if (!seen || seen.starts.indexOf(start) !== at || (quiet && quiet !== seen.quiet)) return
  for (let i = 0; i < at; i++) if (!sameTree(seen.runs[i], prefix[i])) return
  const run = shownRun(seen.runs, at)
  // A mark at the end hides the whole run.
  if (!run || !style) return run || style ? undefined : seen
  if (!sameKind(run, style) || !run.text.startsWith(context)) return
  const loose = run.text.slice(context.length)
  run.text = textOf(text) + loose
  return { ...seen, lead: leadOf(at, text, loose), loose }
}

const hasAny = (text: string, marks: Iterable<string>) => [...marks].some((mark) => text.includes(mark))

// `again` counts reread units. `streaming` is undefined when provisional text follows.
function growInline(state: Inline, add: string, streaming: boolean | undefined, update: Update): { inline: Inline; closed?: Lead; again: number } {
  const isAgain = !!state.back && (streaming !== state.back.streaming || hasAny(add, state.back.guard))
  if (isAgain) state = rewind(state, update)
  const { runs, count: size, skip, short, open, inside } = state
  const g = { ...update.g, skip, inside }
  const plain = settled(state.plain)
  let back = state.back && { ...state.back, source: grow(state.back.source, add, update) }
  /** The decisions stay, and the rest gets longer. */
  const goOn = (again: number, more: Partial<Inline>) =>
    ({ again, inline: { runs, count: size, skip, inside, plain, source: grow(state.source, add, update), closers: state.closers, back, ...more } })
  if (short && !state.hidden && streaming !== false) {
    const next = add ? growShort(short, add, update) : { ...short, text: settled(short.text) }
    if (next) return goOn(add ? next.source.length : 0, { short: next })
  }
  const again = state.source.length
  const reuse = open?.streaming === streaming ? open : undefined
  const hidden = streaming ? state.hidden : undefined
  // An empty append can switch modes.
  if (!add) return goOn(reuse || hidden ? 0 : again, { open: reuse && { ...reuse, text: settled(reuse.text) }, hidden })
  if (hidden && !hasAny(add, hidden.guard)) {
    const part = hidden.slash ? "\\" + add : add
    const { end, depth } = destination(part, 0, g.extended, hidden.depth)
    if (end === part.length) return goOn(0, { hidden: { ...hidden, depth, slash: escapedDelimiter(part, part.length) } })
  }
  if (reuse) {
    const before = (state.source.small || state.source.head).slice(-1)
    // '[' is literal in open code.
    const marker = reuse.last.code
      ? (g.document ? /[`*\])\\$]/ : /[`*\])\\]/)
      : (g.document ? /[`*[\])\\$]/ : /[`*[\])]/)
    // Pending addresses stay plain. Defer trimming until the boundary, even for a long suffix of closers.
    const isMore = reuse.address ? !BREAK_ADDRESS.test(add) && !MARK.test(add) && !(reuse.isLink && /[)\]]/.test(add)) && !(g.document && (before + add).includes("$$"))
      : state.closers && streaming ? !hasAny(before + add, state.closers)
      : marker.test(add) ? before === "[" && /^\[+$/.test(add)
      : reuse.quiet || !g.extended || !/\/./.test(before + add) ||
        !SCHEME.test((state.source.head.slice(-10) + state.source.small).slice(-10) + add)
    if (isMore) {
      return goOn(0, { open: { ...reuse, text: grow(settled(reuse.text), add, update, true) } })
    }
  }
  const source = textOf(state.source) + add
  const matched: AnswerRun[] = []
  const { count, last, end, closers, guard, skip: past } = decideInline(source, g, matched, streaming, isAgain)
  const rest = newText(source.slice(end))
  update.copied += source.length + source.length - last
  let active = inside
  if (g.extended) {
    for (const { text } of matched.slice(0, count)) active = inAddress(active, text)
    active = inAddress(active, source.slice(last, end))
  }
  if (!count) {
    const next = grow(plain, source.slice(0, end), update, true)
    // A short form can fail for each update, so it is tried once for 7 units. An odd number, because marks can count in pairs.
    const isTime = again >= SHORT_REST && Math.floor(again / 7) !== Math.floor(source.length / 7)
    const short = streaming && !matched.length && isTime ? newShort(rest, next, update) : undefined
    return { inline: { runs, count: size, skip: past, inside: active, plain: next, source: rest, closers, back, short }, again }
  }
  if (guard?.size) {
    if (back) for (const char of back.guard) guard.add(char)
    back = { ...(back ?? { count: size, skip, inside, plain, source: newText(source), streaming }), guard: [...guard] }
  }
  matched.length = count
  const closed = plain.length ? prependPlain(matched, plain, size) : undefined
  // A step that failed can have left values after `count`. No view shows them.
  runs.length = size
  for (const run of matched) runs.push(Object.freeze(run))
  return { inline: { runs, count: runs.length, skip: past, inside: active, plain: newText(source.slice(last, end)), source: rest, closers, back }, closed, again }
}

// `extra` is provisional.
function viewInline(state: Inline, extra: string, streaming: boolean, update: Update, closed?: Lead): Parts {
  const { runs: list, count: size, plain, open, hidden, short, skip, inside } = state
  const g = { ...update.g, skip, inside }
  const leads: Lead[] = closed ? [closed] : []
  if (!extra && hidden && streaming) {
    update.copied += hidden.runs.length
    return { list, size, tail: hidden.runs.slice() }
  }
  // One unit is the backslash that can escape the pipe after it. It is text of the last run, but it ends an address.
  if (open?.streaming === streaming && extra.length < (open.address ? 1 : 2)) {
    if (open.lead) leads.push(open.lead)
    leads.push(leadOf(size + open.before.length, open.text, extra))
    update.copied += open.before.length + 1
    return { list, size, tail: [...open.before, { ...open.last, text: textOf(open.text) + extra }], leads }
  }
  const hasPrefix = size > 0 || plain.length > 0
  const seen = short && streaming ? viewShort(short, extra, update) : undefined
  const source = seen ? "" : textOf(state.source) + extra
  update.copied += source.length
  const end = newEnd()
  const tail = seen ? seen.runs : source || !hasPrefix ? parseInlineRuns(source, streaming, g, hasPrefix, end) : []
  if (seen && !hasPrefix && !tail.length) tail.push({ text: "" })
  const count = tail.length
  const lead = plain.length && !(seen && short!.joined) ? prependPlain(tail, plain, size) : undefined
  if (lead) leads.push(lead)
  if (seen?.lead) leads.push({ ...seen.lead, at: size + tail.length - count + seen.lead.at })
  if (!extra && end.cut !== undefined) {
    // What could end the destination, or show some of it.
    const text = source.slice(0, end.cut)
    const openers = new Map<string, number>()
    scanInline(text, g, undefined, { openers })
    // A bracket in code or in a formula is no label, and links in the destination can end that code or formula.
    const isMixed = /[`$\\]/.test(text)
    const hasLinks = g.extended && isMixed && source.indexOf("[") !== source.lastIndexOf("[")
    const guard = hasLinks ? ["`", "*", ")"] : ["`", "*"].filter((mark) => openers.has(mark) && (mark === "`" || isMixed))
    const { depth } = destination(source, end.cut + 1, g.extended)
    state.hidden = { runs: tail, guard, depth, slash: escapedDelimiter(source, source.length) }
  }
  const last = tail[tail.length - 1]
  if (!extra && end.endsOpen && source.length >= 64 && (end.address || (state.closers && streaming) ||
      !/[`*[\])\\$]$/.test(source) || source.endsWith("[[") || (last.code && source.endsWith("[")))) {
    update.copied += last.text.length
    state.open = { before: tail.slice(0, -1), last, text: newText(last.text), streaming, quiet: end.quiet, address: end.address, isLink: !!pendingLink(source, true),
      lead: tail.length > 1 && lead ? { ...lead, from: lead.length, added: "" } : undefined }
    leads.push(leadOf(size + tail.length - 1, state.open.text, ""))
  }
  return { list, size, tail, leads }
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
  /** New text with one of `marks` can give an open line another meaning: a star makes it a heading, a line end makes it a formula, and a
   * dot after digits makes it an item.
   * Then the text is read again from the state before the line, or the whole paragraph is when there is none. */
  retry?: { marks: string; before?: ProseCache; more?: Text
    /** The paragraph starts with an open bold link that has a star, so its lines can together be a heading when it ends. */
    isBold?: boolean }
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
  /** The text ends in the body of a fence, where white space is text. */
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

function emitBlock(g: Grammar, { facts, blocks }: Reading, block: AnswerBlock, at: Pick<Position, "at" | "line" | "indent">, end: number, endLine: number, more?: Partial<BlockFacts>) {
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
    const stop = stopOf(text, at, newline)
    const raw = text.slice(at, stop)
    const line = raw.trim()
    const pipe = line.includes("|")
    const marker = kind === "list" && !isDivider(line) ? anyMarker(line, newline >= 0, cache.ordered, g) : null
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
      const next = growInline(inline ?? newInline(), extra ? add.slice(0, -1) : add, isLast && g.streaming, update)
      update.work += next.again
      const view = viewInline(next.inline, extra, isLast && g.streaming, update, next.closed)
      runs = sharedFrom(view, 0) as AnswerRun[]
      inline = isLast && (inline || add) ? next.inline : undefined
      if (!isLast) cells.push(runs)
      else if (inline || !table) last = { at: cache.count + values.length, cell: cells.length, runs: view }
    }
    values.push(!table ? runs : inline || !cells.length ? [...cells, runs] : cells)
    const raw = resume ? grow(resume.raw, input, update) : newText(text.slice(from))
    row = { cells, inline, raw, mark: marks.at(-1), gap: inline ? escape + text.slice(text.trimEnd().length) : "" }
  } else if (source !== undefined) read(g.streaming && isTail)

  const position = blocks.length
  const total = cache.count + values.length
  const block = (kind === "table" ? { type: "table", header: cache.header } : { type: "list", ordered: cache.ordered || undefined }) as AnswerBlock
  const facts = kind === "list" ? { indent: 0, marks: ownList(marks) } : undefined
  emitBlock(g, update, block, cache, end, cache.line + total + (kind === "table" ? 1 : -1), facts)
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
  if (facts && g.document) update.facts[position].marks = { list: cache.marks, size, tail: marks.slice(size - cache.count) }
  shareBlock(block, { list: cache.values, size, tail: size === cache.count ? values : [values[values.length - 1]], last })
  if (ended) return { region: text.slice(update.start - base) }
  if (values.length < 2) committed = cache.end
  return { cache: { ...cache, count: size, end: committed, next: base + from, row, pending: row || after ? "" : text.slice(from), after } }
}

/** Where the line at `at` stops, without its CRLF or LF. */
const stopOf = (text: string, at: number, newline: number) =>
  (newline < 0 ? text.length : newline > at && text[newline - 1] === "\r" ? newline - 1 : newline)

const lineAt = (text: string, start: number) => {
  const end = text.indexOf("\n", start)
  return end < 0 ? text.slice(start) : text.slice(start, end)
}

// Paragraphs, quotes and open ATX headings.
function extendProse(cache: ProseCache, input: string, update: Update): Extended | undefined {
  const { g, final } = update
  let { retry } = cache
  if (retry && cache.started && (hasAny(input, retry.marks) || (final && retry.marks.includes("\n")))) {
    const { before, more } = retry
    if (before?.at !== cache.at) return
    const { inline } = before
    // Keep snapshots intact on promotion to a heading.
    cache = inline.count === inline.runs.length ? before : { ...before, inline: { ...inline, runs: inline.runs.slice(0, inline.count) } }
    input = textOf(more!) + input
    retry = undefined
  } else if (retry?.more) retry = { ...retry, more: grow(retry.more, input, update) }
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
    const stop = stopOf(text, at, newline)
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
      if (pipe && isSeparator(value, g.extended)) return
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
          const marks = laterMarks(value, g)
          if (marks) retry = retry ? { marks: retry.marks + marks } : { marks, before: cache, more: newText(input) }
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
    if (retry?.before) retry = undefined
    pipe = linePipe
    linePipe = false
    lines++
    at = newline + 1
  }
  if (ended && retry?.isBold) return
  const streaming = g.streaming && !ended && (g.extended || kind !== "heading")
  // Preserve the checkpoint for sync() after finish().
  const start = final ? rewind(cache.inline, update) : cache.inline
  const { inline, closed, again }: ReturnType<typeof growInline> =
    final ? { inline: { ...start }, again: start.source.length } : growInline(start, add, extra ? undefined : streaming, update)
  update.work += again + (ended === "blank" || ended === "block" ? at : text.length)
  const view = viewInline(inline, final ? add + extra : extra, streaming, update, closed)
  emitBlock(g, update, shareBlock({ type: cache.level ? "heading" : kind, ...(cache.level && { level: cache.level }) } as AnswerBlock, view), cache, end, endLine)
  if (ended === "blank" || ended === "block") {
    const start = ended === "blank" ? text.indexOf("\n", at) + 1 : at
    const line = cache.line + lines + (ended === "blank" ? 1 : 0)
    if (update.settle(base + start, line, ended === "blank")) return {}
    return { rest: { text: text.slice(start), offset: base + start, line } }
  }
  const pending = text.slice(at)
  const after = ended && readAfter("", pending, base + at, cache.line + lines, update) || undefined
  return { cache: { kind, at: cache.at, line: cache.line, indent: cache.indent, inline, started, gap, inside, linePipe, pipe, lines,
    end: known ?? end, next: base + at, pending: after ? "" : pending, retry, level: cache.level, after } }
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
    // A later recommendation loses its flag: the first one wins.
    entries.push(to.recommended ? { ...entry, recommended: undefined } : entry)
    to.recommended = true
  } else entries.push(entry)
}

function extendFence(cache: FenceCache, input: string, update: Update): Extended | undefined {
  const { g } = update
  const { fence, next: base } = cache
  const { marks } = fence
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
    if (!inside) {
      const raw = text.slice(at, stopOf(text, at, newline))
      if (closes(fence, raw, g)) {
        closer = raw
        break
      }
      if (!complete && (marks ? isOnly(raw.trim(), marks) : /^[$\\]?$/.test(raw.trim()))) break
      // One entry is one line, so half a line waits too.
      if (!complete && mode === "lines") break
    }
    if (!complete) {
      // Half a CRLF waits.
      at = text.endsWith("\r") ? text.length - 1 : text.length
      inside = true
      break
    }
    inside = false
    lines++
    at = newline + 1
  }
  const closed = closer !== undefined
  update.fenced = !closed
  const read = closer === undefined ? text.length : at + closer.length
  update.work += read
  const pending = closed ? "" : text.slice(at)

  let body = text.slice(0, at)
  if (body.includes("\r")) body = body.replaceAll("\r\n", "\n")
  let content = cache.text
  const shown = stripNewlines(body)
  if (shown) {
    content = grow(settled(content), gap + shown, update, true)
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
    ;({ block = null, dropped = 0 } = readData(data, cache, body, pending, content, closed, update))
    // Schema v1 output documents the drop of an invalid special fence. A document shows its text.
    readable = fence.tag === "chart" || (g.document && fence.tag !== "context" && (data.solid || !!pending.trim()))
    if (mode === "lines" && (data.count || !g.document || fence.tag === "context")) {
      content = newText()
      gap = ""
    }
  } else if (closed && g.fences) {
    block = ask(update, g, cache.at, lines, newline < 0, () => customFence(g, fence.token, textOf(content) + rest))
  }
  if (!block && readable) {
    const isChart = fence.tag === "chart"
    const loose = isChart || /[^\n]/.test(rest) ? rest : ""
    block = codeBlock(textOf(content) + loose, data ? fence.tag : fence.lang, isChart)
    if (g.document) setParts(block, { list: [], size: 0, tail: [], leads: [leadOf(-1, content, loose)] })
    dropped = 0
  }
  const line = cache.line + 1 + lines
  if (block) {
    emitBlock(g, update, block, cache, base + read, line, fenceFacts(fence, block, dropped, cache.indent))
  }
  if (closed && newline >= 0) {
    const start = newline + 1
    if (update.settle(base + start, line + 1, true)) return {}
    return { rest: { text: text.slice(start), offset: base + start, line: line + 1 } }
  }
  return { cache: { ...cache, inside, lines, text: content, gap, data, next: base + at, pending: text.slice(at) } }
}

// What a built-in tag makes of its body. `data` belongs to the caller; the arrays in it are shared.
function readData(data: FenceData, { at, lines: first, fence: { tag } }: FenceCache, body: string, pending: string, content: Text, closed: boolean, update: Update): Partial<Structured> {
  const { g } = update
  data.solid ||= !!body.trim()
  if (data.mode === "json") {
    data.json = scanJSON(data.json, body, jsonSpace(tag))
    if (!data.json.complete || data.json.failed) return {}
    if (data.read === undefined) data.read = readJSON(tag, textOf(content), g)
    if (!data.read || scanJSON(data.json, pending, jsonSpace(tag)).failed) return {}
    return { block: g.ranges ? cloneAnswerBlock(data.read.block) : data.read.block, dropped: data.read.dropped }
  }
  const entries: unknown[] = []
  const lines = body.split("\n")
  const last = lines.length - 1
  const accept = (i: number) => (id: string) => ask(update, g, at, first + i, i === last, () => g.accept(id), id)
  for (let i = 0; i < last; i++) addEntry(tag, lines[i], g, accept(i), entries, data)
  // The unfinished line is an entry for now.
  const unfinished: unknown[] = []
  const look = { ...data }
  if (!closed) addEntry(tag, pending, g, accept(last), unfinished, look)
  update.withheld += look.withheld
  if (!(data.count + entries.length + unfinished.length)) return {}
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
      update.facts.push(...after.facts.slice(0, 1))
      const next = extend(after.cache, input, update)?.cache
      if (next) {
        const raw = grow(after.raw, input, update)
        return { cache: { ...cache, after: { ...after, cache: next, raw } } }
      }
      update.blocks.length = update.facts.length = 0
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
    const cache = openBlock(text, offset, line, update)?.cache
    if (cache) return { cache, raw: newText(before + text), blocks, facts }
    blocks.length = 1
    if (g.document) facts.length = 1
  }
  update.copied += text.length
  readBlocks(text, g, update, offset, line)
}

// ---- The hold rule ----

const HOLD = 1024 // A longer line is shown at once, except a context ID.
const HOLD_FENCES = { legacyFences: false, extended: true } // Only documents hold text.
// Incomplete block markers.
const STARTS = /^(?:•|#{1,3}|\d{1,9}[.)]?|``?|~~?|\$|\\\[?|([-*_])(?: *\1)*|(?:[-*•]|\d{1,9}[.)])\s+\[(?:[ xX]\]?)?|>(?:\s?\[(?:![A-Za-z]*\]?)?)?)$/

/** Decides how much of an unfinished answer has a meaning that is settled enough to show. Reads each complete line once. */
type Hold = {
  /** Open fence: its marks, and whether its lines are context IDs. */
  marks: string
  context: boolean
  math: boolean
  table: boolean
  single: boolean
  /** The line before has a pipe. `header` is its offset when it can only be shown with the next line, or -1. */
  pipe: boolean
  header: number
  /** Offset of the unfinished line, and its text. */
  line: number
  text: Text
  /** Set once when the line is longer than HOLD. True: it is an ordinary line, and `text` only says whether it has a pipe. */
  long: boolean | undefined
  /** Once released for display, the current line cannot be held again before its newline. */
  released: boolean
  /** Offset of the first unit that is not shown, and the text from there. */
  shown: number
  held: string
  /** The first half of a surrogate pair follows this text, so a CR at its end is not half of a CRLF. */
  half: boolean
}

const newHold = (offset: number): Hold => ({
  marks: "", context: false, math: false, table: false, single: false, pipe: false, header: -1,
  line: offset, text: newText(), long: undefined, released: false, shown: offset, held: "", half: false,
})

function holdLine(hold: Hold, raw: string) {
  const line = raw.trim()
  if (hold.marks) {
    if (closesFence(raw, hold.marks)) {
      hold.marks = ""
      hold.context = false
    }
    return
  }
  if (hold.math) {
    hold.math = !closesFormula(line)
    return
  }
  const marks = fenceMarks(line, HOLD_FENCES)
  const pipe = line.includes("|")
  // `pipe` is false in a table, in a fence and in a formula.
  const isTable = hold.pipe && isSeparator(line, hold.single)
  if (hold.table && pipe && !marks) return
  hold.marks = marks
  hold.math = opensFormula(line)
  hold.context = !!marks && readFenceInfo(line, marks).tag === "context"
  hold.table = isTable
  hold.pipe = pipe && !isTable && !marks
  hold.single = singleHeader(line)
  hold.header = hold.pipe && raw.length <= HOLD && line[0] === "|" ? hold.line : -1
}

const SEPARATOR = /^[|:\- \t]*$/

/** More text can still decide what this line is. */
function waits(hold: Hold, line: string): boolean {
  if (hold.marks) return isOnly(line, hold.marks)
  if (hold.math) return /^(?:\$\$?|\\\]?)?$/.test(line)
  if (fenceMarks(line, HOLD_FENCES)) return true
  // Wait for the first pipe of a possible row.
  if (hold.table) return !line.includes("|")
  return !line || line[0] === "|" || STARTS.test(line) || mayBeFormula(line) || (hold.pipe && SEPARATOR.test(line))
}

function holdEnd(hold: Hold, raw: string, end: number): number {
  const line = raw.trim()
  return !waits(hold, line) ? end : hold.header >= 0 && SEPARATOR.test(line) ? hold.header : hold.line
}

/** Add source. Returns the new state and the text that becomes visible. */
function advanceHold(before: Hold, input: string, half: boolean, counter: CopyCounter): { hold: Hold; visible: string } {
  const hold = { ...before, half }
  const total = hold.shown + hold.held.length + input.length
  const ordinary = (line: string) => newText(line.includes("|") ? "a|" : "a")
  const readLine = () => {
    counter.copied += hold.text.length
    return textOf(hold.text)
  }
  for (let at = 0; ;) {
    const newline = input.indexOf("\n", at)
    const piece = input.slice(at, newline < 0 ? input.length : newline)
    if (!hold.long) hold.text = grow(hold.text, piece, counter)
    else if (piece.includes("|")) hold.text = ordinary(piece)
    if (newline < 0) break
    holdLine(hold, readLine())
    at = newline + 1
    hold.line = total - input.length + at
    hold.text = newText()
    hold.long = undefined
    hold.released = false
  }
  if (hold.long === undefined && hold.text.length > HOLD) {
    const raw = readLine()
    const line = raw.trim()
    hold.long = !waits(hold, line) && !(hold.pipe && /^[|:\-\s]*$/.test(line))
    if (hold.long) hold.text = ordinary(raw)
  }
  // A CR can be half of a CRLF.
  const isHalf = !half && (input || hold.held).endsWith("\r")
  let end = isHalf ? total - 1 : total
  if (hold.context) end = hold.line
  else if (!hold.released && !hold.long && end - hold.line <= HOLD) {
    end = holdEnd(hold, readLine().slice(0, end - hold.line), end)
    hold.released = end > hold.line
  }
  const held = hold.held + input
  const count = end - hold.shown
  if (count < held.length || hold.held) counter.copied += held.length
  hold.held = held.slice(count)
  hold.shown = end
  return { hold, visible: held.slice(0, count) }
}

/** The hold state at the start of a line, read from `from` on. The rule and the grammar can see a line in two ways, for example
 * a table row that starts with backticks, so a boundary of the grammar says nothing about this state. */
type HoldAt = { hold: Hold; offset: number }
const holdAt = (from: HoldAt, text: string, offset: number): HoldAt =>
  offset > from.offset ? { hold: advanceHold(from.hold, text.slice(from.offset, offset), false, { copied: 0 }).hold, offset } : from

const sameHold = (a: Hold, b: Hold) => a.marks === b.marks && a.context === b.context && a.math === b.math && a.table === b.table &&
  a.pipe === b.pipe && a.header < 0 === b.header < 0 && (!a.pipe || a.single === b.single)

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
  /** White space at the end of the open line, and marks that say nothing new there. No block shows it until more text follows. */
  spaces: string
  /** What the region shows, while such text cannot change it. */
  open: (Reading & {
    g: Grammar
    marks: RegExp | undefined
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

/** Read the first open block into a checkpoint, if it can have one. */
function openBlock(text: string, offset: number, line: number, update: Update, left = false): Extended | undefined {
  const { g } = update
  const from = (start: number, more: Omit<RowCache, keyof Position> | Omit<ProseCache, keyof Position> | Omit<FenceCache, keyof Position>) =>
    extend({ at: offset, line, indent: indentOf(lineAt(text, 0)), next: offset + start, pending: "", ...more }, text.slice(start), update)
  // Of the short regions only an open context fence needs one, so that the host sees each ID once.
  if (!left && text.length < SMALL && !text.includes("```") && !text.includes("~~~")) return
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
    return from(newline + 1, { kind: "fence", fence, inside: false, lines: 0, text: newText(), gap: "", data: isBuiltIn(fence.tag) ? data : undefined })
  }
  if (text.length < SMALL) return
  const rows = (start: number, more: Pick<RowCache, "kind" | "ordered" | "header">) => from(start, {
    ...more, values: [], marks: [], count: 0, end: offset + start - (text.charCodeAt(start - 2) === 13 ? 2 : 1),
  })
  const prose = (start: number, more: Pick<ProseCache, "kind"> & Partial<ProseCache>) => {
    update.work += start
    return from(start, { inline: newInline(), started: false, gap: "", inside: false, linePipe: false, pipe: false, lines: 0, end: offset, ...more })
  }
  const second = lineAt(text, newline + 1).trim()
  const end = text.indexOf("\n", newline + 1)
  if (complete && first.includes("|") && tableStart(first, second, g)) {
    if (end < 0) return
    update.work += end + 1
    const header = parseTableRow(first, false, g)
    freezeTree(header)
    return rows(end + 1, { kind: "table", ordered: false, header })
  }
  const quote = QUOTE_RE.test(first)
  const level = complete ? 0 : atxLevel(first)
  let retry: ProseCache["retry"]
  if (!quote && !level) {
    if (isDivider(first)) return
    const marker = anyMarker(first, complete, undefined, g)
    if (marker) return rows(0, { kind: "list", ordered: isOrdered(marker), header: [] })
    if (startsBlock(first, complete, g)) return
    if (first.startsWith("**")) {
      // A joined paragraph can still become a bold heading.
      const start = text.indexOf("**")
      const source = text.slice(start).trimEnd()
      const star = boldStar(source, g)
      if (star < 0 && (complete || first.length > 2)) retry = { marks: boldMark(source, g), isBold: text.includes("*", start + 2) }
      else if (star < 0 || (star > 2 && /^\*?:?\s*$/.test(lineAt(text, start + star + 1)))) return
    } else if (/^#{1,3}$/.test(first)) {
      if (!complete || !second || startsBlock(second, end >= 0, g) || (end < 0 && isUndecided(second, false, g)) || second.includes("|") ||
          BREAK.test(text.slice(newline + 1))) return
      return prose(newline + 1, { kind: "p", level: first.length, lines: 1 })
    } else if (!complete && isUndecided(first, false, g)) {
      const marks = laterMarks(first, g)
      if (!marks) return
      retry = { marks }
    }
  }
  const body = level ? text.trimStart().slice(level).trimStart() : text
  return prose(text.length - body.length, { kind: level ? "heading" : quote ? "quote" : "p", level, retry, inside: !!level })
}

const SPACES = /^[^\S\n]*$/

/** The text that changes nothing after `source`, because its last line is a divider, or only the marks that open or close a fence. */
function moreMarks(source: string, g: Grammar): RegExp | undefined {
  const line = source.slice(source.lastIndexOf("\n") + 1).trimStart()
  if (!line) return
  const isRule = isDivider(line.trimEnd())
  if (!isRule && !fenceMarks(line, g)) return
  // Only spaces can stand between the marks of a divider.
  const more = RegExp(`^[${isRule ? " " : ""}\\${line[0]}]*$`)
  return more.test(line) ? more : undefined
}

/**
 * Read `input` after `state`. `half`: the first half of a surrogate pair follows it.
 * `stop` can end the step at a settled boundary; the rest of the input is then not read.
 */
export function advance(state: State, input: string, g: Grammar, half = false, final = false, stop?: (offset: number) => boolean): Step {
  let { hold } = state
  let visible = input
  const counter = { copied: 0 }
  if (hold && final) {
    visible = hold.held + input
    if (hold.held) counter.copied += visible.length
  } else if (hold) ({ hold, visible } = advanceHold(hold, input, half, counter))
  const shown = state.open
  const isMarks = shown?.marks?.test(visible)
  if (shown && !final && (isMarks || SPACES.test(visible)) && shown.g.streaming === g.streaming && shown.g.legacyFences === g.legacyFences) {
    const { blocks, facts } = shown
    for (const block of blocks) resetLeads(block)
    const all = grow(state.all, input, counter)
    return {
      blocks, facts, withheld: state.withheld + state.openWithheld, finals: 0, work: input.length, copied: counter.copied, stopped: false,
      state: {
        ...state, all, hold, spaces: state.spaces + visible,
        open: isMarks || !shown.marks ? shown : { ...shown, marks: undefined },
      },
    }
  }
  visible = state.spaces + visible
  const { offsets, counts, withheld: rejected, size } = state.boundaries
  // A step that failed can have left records after `size`.
  if (offsets.length > size) offsets.length = counts.length = rejected.length = size
  const update = new Update(state, g, final, stop)
  update.copied = counter.copied + (hold ? visible.length : 0)
  let open: Open | undefined
  const { cache } = state
  const next = cache && extend(cache, visible, update)
  if (next) open = next.cache ? next : follow(next, update)
  else {
    // The checkpoint has read everything that was shown, but not the white space at its end.
    const read = (state.hold ? state.hold.shown : state.all.length) - state.spaces.length
    const text = (cache ? textOf(state.all).slice(state.start, read) : state.region) + visible
    if (text) {
      update.copied += text.length
      open = readRegion(text, state.start, state.line, update)
    }
  }
  const { blocks, facts, finals, withheld, finalWithheld } = update
  const all = grow(state.all, input, update)
  return {
    blocks, facts, withheld: state.withheld + withheld, finals, work: update.work, copied: update.copied, stopped: update.stopped,
    state: {
      all, hold, start: update.start, line: update.line, region: open?.region ?? "", cache: open?.cache,
      count: state.count + finals, v1: update.v1,
      boundaries: offsets.length === size ? state.boundaries : { offsets, counts, withheld: rejected, size: offsets.length },
      withheld: state.withheld + finalWithheld, openWithheld: withheld - finalWithheld,
      verdict: update.verdict && update.verdict.at >= update.start ? update.verdict : undefined, spaces: "",
      open: final || g.ranges || update.fenced ? undefined
        : { blocks: finals ? blocks.slice(finals) : blocks, facts: finals ? facts.slice(finals) : facts, withheld: 0, g,
            marks: moreMarks(open?.region ?? open?.cache?.pending ?? "", g) },
    },
  }
}

/** How the open region goes on: from a checkpoint, or from its source. */
type Open = { cache?: Cache; region?: string }

// The first block of a region can be long, so it gets a checkpoint at once. Everything after it is read by the whole grammar.
function readRegion(text: string, offset: number, line: number, update: Update): Open {
  const next = openBlock(text, offset, line, update)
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
  if (update.left) return { cache: openBlock(region, update.start, update.line, update, true)!.cache }
  if (update.final || tried || region.length < SMALL) return { region }
  const { finals, withheld } = update
  const blocks = update.blocks.splice(finals)
  const facts = update.facts.splice(finals)
  update.withheld = update.finalWithheld
  const cache = openBlock(region, update.start, update.line, update)?.cache
  if (cache) return { cache }
  update.blocks.splice(finals, Infinity, ...blocks)
  update.facts.splice(finals, Infinity, ...facts)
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
    v1: { count: (counts[lastV1 - 1] ?? 0) >> 1, end: offsets[lastV1 - 1] ?? 0 },
    boundaries: { offsets: offsets.slice(0, known), counts: counts.slice(0, known), withheld: withheld.slice(0, known), size: known },
    withheld: withheld[known - 1] ?? 0,
  }

  const shift = text.length - before.length
  // A CR at the end of both texts is shown in one of them only, so the open blocks are not the same.
  const isOtherEnd = !!old.hold && old.hold.half !== half && text.endsWith("\r")
  let next = 0
  let resume = -1 // number of old boundaries at or before the place where the old blocks go on
  const isOld = (offset: number) => {
    const was = offset - shift
    // Source ranges move with the text, so blocks that have them are read again.
    if (g.ranges || isOtherEnd || offset < text.length - suffix || was < 0) return false
    // Boundaries come in rising order. A step that failed can have left records after `size`.
    while (next < size && offsets[next] < was) next++
    if (was && (next === size || offsets[next] !== was)) return false
    if (newHeld && oldHeld) {
      // The first line after the boundary decides what the line before it still means.
      newHeld = holdAt(newHeld, text, text.indexOf("\n", offset) + 1 || offset)
      oldHeld = holdAt(oldHeld, before, before.indexOf("\n", was) + 1 || was)
      if (!sameHold(newHeld.hold, oldHeld.hold)) return false
    }
    resume = was && next + 1
    return true
  }

  let { blocks, facts } = reading()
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
    blocks = blocks.concat(step.blocks.slice(0, step.finals))
    facts = facts.concat(step.facts.slice(0, step.finals))
    finals += step.finals
    work += step.work
    state = step.state
    from = to
    tail = { blocks: step.blocks.slice(step.finals), facts: step.facts.slice(step.finals), withheld: 0 }
    if (step.stopped) break
  }
  if (resume < 0) {
    return {
      blocks: blocks.concat(tail.blocks), facts: facts.concat(tail.facts), withheld: state.withheld + state.openWithheld,
      state: { ...state, all: newText(text) }, kept, finals, resume, prefix, work,
    }
  }

  const oldCount = (counts[resume - 1] ?? 0) >> 1
  const moved = state.count - oldCount
  const rejected = g.document ? state.withheld - (withheld[resume - 1] ?? 0) : 0
  const { boundaries } = state
  for (let i = resume; i < size; i++) {
    boundaries.offsets.push(offsets[i] + shift)
    boundaries.counts.push(counts[i] + moved * 2)
    if (g.document) boundaries.withheld.push(withheld[i] + rejected)
  }
  const { cache, hold } = old
  return {
    blocks, facts, kept, finals, resume: oldCount, prefix, work, withheld: old.withheld + old.openWithheld + rejected,
    state: {
      ...old, all: newText(text), start: old.start + shift,
      cache: cache && { ...cache, ...(cache.after && { pending: textOf(cache.after.raw), after: undefined }), at: cache.at + shift, next: cache.next + shift, ...("end" in cache && { end: cache.end + shift }) } as Cache,
      hold: hold && { ...hold, line: hold.line + shift, shown: hold.shown + shift, header: hold.header < 0 ? -1 : hold.header + shift },
      count: old.count + moved, v1: old.v1.end > (offsets[resume - 1] ?? 0) ? { count: old.v1.count + moved, end: old.v1.end + shift } : state.v1,
      boundaries: { ...boundaries, size: boundaries.offsets.length }, withheld: old.withheld + rejected, verdict: undefined, open: undefined,
    },
  }
}
