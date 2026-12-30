// The fields of block schema v1, and the small functions that the validator, the engine, the receiver of changes and
// the content readers share. It imports no parser, so a receiver stays small.

type Field = { name: string; type: string; optional: boolean }
/** `known` has every name. `typed` has the fields that have one type of value. */
export type Fields = { known: ReadonlySet<string>; typed: readonly Field[] }

/** Types by name; with `?`, the field can be absent. A name without a type is known too, and the caller checks its value. */
function fields(types: Record<string, string>): Fields {
  return {
    known: new Set(Object.keys(types)),
    typed: Object.entries(types).filter(([, type]) => type)
      .map(([name, type]) => ({ name, type: type.replace("?", ""), optional: type.endsWith("?") })),
  }
}

export const RUN = fields({
  text: "string", link: "boolean?", bold: "boolean?", italic: "boolean?", code: "boolean?", href: "string?", ref: "string?",
})
export const OPTION = fields({
  label: "string", prompt: "string", description: "string?", icon: "string?", accent: "string?", rationale: "string?", recommended: "boolean?",
})
export const INSIGHT = fields({ label: "string", value: "string", description: "string?", action: "" })
export const ACTION = fields({ label: "string", href: "string" })
export const TOOL = fields({ tool: "string", target: "string?" })
export const SERIES = fields({ label: "", values: "" })

const PROSE = fields({ type: "", runs: "" })
const BLOCKS: ReadonlyMap<unknown, Fields> = new Map([
  ["p", PROSE],
  ["quote", PROSE],
  ["heading", fields({ type: "", level: "", runs: "" })],
  ["list", fields({ type: "", ordered: "boolean?", items: "" })],
  ["code", fields({ type: "", text: "string", lang: "string?" })],
  ["table", fields({ type: "", header: "", rows: "" })],
  ["divider", fields({ type: "" })],
  ["options", fields({ type: "", prompt: "string?", options: "" })],
  ["insights", fields({ type: "", items: "" })],
  ["chart", fields({ type: "", title: "", kind: "", labels: "", series: "" })],
  ["tools", fields({ type: "", items: "" })],
  ["context", fields({ type: "", refs: "" })],
])

/** The fields of a block, or undefined for a type that is not in schema v1. */
export const blockFields = (block: Record<string, unknown>) => BLOCKS.get(block.type)

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function hasOnlyKeys(value: Record<string, unknown>, allowed: { has(key: string): boolean }): boolean {
  for (const key in value) if (!allowed.has(key) && Object.hasOwn(value, key)) return false
  return true
}

export function isField(value: unknown, { type, optional }: Field) {
  return value === undefined ? optional : typeof value === type
}

/** An object with these fields and no other key. */
export function hasFields(value: unknown, { known, typed }: Fields): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, known)) return false
  for (let i = 0; i < typed.length; i++) if (!isField(value[typed[i].name], typed[i])) return false
  return true
}

const isOptional = (value: unknown, type: string) => value === undefined || typeof value === type

/** The same as `hasFields(value, RUN)`, written out: nearly every value in an answer is a run, and this is four times as fast. */
export const isRun = (value: unknown): boolean =>
  isRecord(value) && hasOnlyKeys(value, RUN.known) && typeof value.text === "string" &&
  isOptional(value.link, "boolean") && isOptional(value.bold, "boolean") && isOptional(value.italic, "boolean") &&
  isOptional(value.code, "boolean") && isOptional(value.href, "string") && isOptional(value.ref, "string")

/** The most arrays around `chart.kind` in a document, also in Swift. A Swift client cannot read more than 512 levels in one JSON message. */
export const MAX_KIND_DEPTH = 500

/** The name inside the arrays of `chart.kind`, or null. The functions of 0.1.0 have no limit. */
export function chartKind(value: unknown, limit = Infinity): string | null {
  const seen = new Set<unknown>()
  while (Array.isArray(value)) {
    if (value.length !== 1 || seen.size >= limit || seen.has(value)) return null
    seen.add(value)
    value = value[0]
  }
  return value === "bar" || value === "line" || value === "area" || value === "pie" ? value : null
}

/** An independent `chart.kind`. The arrays can be deep, so this is a loop. */
export function copyChartKind(kind: unknown): unknown {
  const seen = new Set<unknown>()
  while (Array.isArray(kind) && kind.length === 1 && !seen.has(kind)) {
    seen.add(kind)
    kind = kind[0]
  }
  for (const _ of seen) kind = [kind]
  return kind
}

type Copy = (value: any) => any
/** How each field of a block is copied. `each` copies the values of an array. */
export function fieldCopies(each: (values: any, copy: Copy) => any): Record<string, Copy> {
  const entry: Copy = (value) => (isRecord(value) ? { ...value } : value)
  const list: Copy = (values) => each(values, entry)
  const lists: Copy = (values) => each(values, list)
  return {
    runs: list, options: list, refs: list, labels: list, header: lists, kind: copyChartKind,
    rows: (rows) => each(rows, lists),
    items: (items) => each(items, (item) => {
      if (Array.isArray(item)) return list(item)
      return isRecord(item) && isRecord(item.action) ? { ...item, action: { ...item.action } } : entry(item)
    }),
    series: (series) => each(series, (value) => (isRecord(value) ? { ...value, values: list(value.values) } : value)),
  }
}

/** Equal in every key. `keysOf` says which keys of an object count. Arrays with one value can be deep, so they are a loop. */
export function sameTree(a: any, b: any, keysOf: (value: object) => string[] = Object.keys): boolean {
  while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
    a = a[0]
    b = b[0]
  }
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = keysOf(a)
  if (keys.length !== keysOf(b).length) return false
  for (const key of keys) if (!Object.hasOwn(b, key) || !sameTree(a[key], b[key], keysOf)) return false
  return true
}

/** Units before `keep` end with the first half of a pair, and the second half follows. */
export function splitsSurrogatePair(text: string, keep: number): boolean {
  if (keep <= 0 || keep >= text.length) return false
  const hi = text.charCodeAt(keep - 1)
  const lo = text.charCodeAt(keep)
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff
}

/** Where `closer` is from `start` on without a backslash before it, or -1. */
export function nextDelimiter(text: string, closer: string, start: number): number {
  let i = text.indexOf(closer, start)
  while (i >= 0 && escapedDelimiter(text, i)) i = text.indexOf(closer, i + 1)
  return i
}

/** An odd number of backslashes stands before `at`. */
export function escapedDelimiter(text: string, at: number): boolean {
  let start = at
  while (start > 0 && text.charCodeAt(start - 1) === 92) start--
  return (at - start) % 2 === 1
}

/** The end of the link address that starts at `start`, or the length of the text. A backslash protects the unit after it. */
export function destination(text: string, start: number, extended = true, depth = 0, pairs?: Map<number, number>) {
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

/** The tag of a fence that this package reads as data. */
export const isBuiltIn = (tag: string) => /^(?:chart|options|insights|tools|context)$/i.test(tag)

export const BREAK = /[\r\u2028\u2029]/

/** A line that is bold as a whole, also with a colon after it. `star` is its first star after the opening ones. */
export const isBoldLine = (line: string, star = line.indexOf("*", 2)) =>
  line.startsWith("**") && star > 2 && !escapedDelimiter(line, star) && /^\*\*:?$/.test(line.slice(star))

/** What ends the formula that starts at `at`, if one does. */
export function formulaCloser(text: string, at: number): string | undefined {
  const opener = text.slice(at, at + 2)
  return opener === "$$" ? opener : opener === "\\(" ? "\\)" : opener === "\\[" ? "\\]" : undefined
}

/** A line that is only `$$x$$`. */
export const isFormulaLine = (line: string) =>
  line.startsWith("$$") && nextDelimiter(line, "$$", 2) === line.length - 2 && !!line.slice(2, -2).trim()

/** Units that a bare address can have after its host starts. */
export const isAddressUnit = (text: string) => /^[!#-)+-;=?-Z_a-z~]+$/.test(text)
const ADDRESS = /https?:\/\/[a-z\d][!#-)+-;=?-Z_a-z~]*/iy

/**
 * The bare address at `at`: `stop` is where its characters end, and `end` is before the marks that close a sentence or a bracket.
 * A complete formula ends it. Without `final`, `isOpen` says that later text can change it.
 */
export function addressAt(text: string, at: number, final: boolean, formulas: boolean): { end: number; stop: number; isOpen: boolean } | undefined {
  ADDRESS.lastIndex = at
  const found = /(?:\w|\]\()$/.test(text.slice(Math.max(0, at - 2), at)) ? undefined : ADDRESS.exec(text)?.[0]
  if (!found) return
  let stop = at + found.length
  let isOpen = !final && stop === text.length
  for (let i = formulas ? found.indexOf("$$") : -1; i >= 0; i = found.indexOf("$$", i + 1)) {
    const close = nextDelimiter(text, "$$", at + i + 2)
    if (close === at + i + 2 || (final && close < 0)) continue
    stop = at + i
    isOpen = close < 0
    break
  }
  let end = stop
  let extra = text.slice(at, end).replace(/[^)]/g, "").length - text.slice(at, end).replace(/[^(]/g, "").length
  while (/[.,;:!?]/.test(text[end - 1]) || (text[end - 1] === ")" && extra-- > 0)) end--
  return { end, stop, isOpen }
}

/** A line without the CR of its CRLF. */
export const withoutCR = (line: string) => (line.endsWith("\r") ? line.slice(0, -1) : line)
