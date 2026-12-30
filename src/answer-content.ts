import type { ReadonlyAnswerBlock } from "./answer-markdown.ts"
import { formulaCloser, nextDelimiter, withoutCR } from "./answer-shape.ts"
import type { AnswerRun } from "./types.ts"

export type AnswerInline =
  | { kind: "run"; run: AnswerRun }
  | { kind: "citation"; id: string; run: AnswerRun }
  | { kind: "math"; source: string; display: boolean; run: AnswerRun }

export type AnswerDiffLine = { sign: "+" | "-" | " " | "@"; text: string }

export type AnswerEmbed = {
  id: string
  kind: string
  title: string
  media?: string
  bytes?: number
  fallback?: string
}

export type AnswerContent =
  | { kind: "callout"; tone: "note" | "tip" | "important" | "warning" | "caution"; runs: AnswerRun[] }
  | { kind: "footnotes"; notes: { id: string; runs: AnswerRun[] }[] }
  | { kind: "math"; source: string }
  | { kind: "diff"; lines: AnswerDiffLine[] }
  | { kind: "embed"; embed: AnswerEmbed }

type CalloutTone = "note" | "tip" | "important" | "warning" | "caution"

const CALLOUT_RE = /^\[!(note|tip|important|warning|caution)\](?:\s([^]*))?$/i
const TASK_RE = /^\[([ xX])\] /
// An escaped character, `[^id]` or `[12]`.
const CITATION_RE = /\\[^]|\[(?:\^([\w-]{1,64})|(\d{1,3}))\]/g
// A note starts at the start of the paragraph or after a space. One space after its mark belongs to the mark, unless another note starts there.
const FIRST_NOTE_RE = /^\[\^[\w-]{1,64}\]:/
const NOTE_RE = / \[\^([\w-]{1,64})\]:(?: (?!\[\^[\w-]{1,64}\]:))?/g
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/
const EMBED_KIND_RE = /^[a-z][a-z0-9.-]{0,63}$/
const SAFE_INT_RE = /^(?:0|[1-9]\d{0,15})$/

const isPlain = (run: Readonly<AnswerRun>) =>
  !run.link && run.href === undefined && run.ref === undefined && !run.code
const asciiLower = (s: string) =>
  s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))

function cloneRun(run: Readonly<AnswerRun>, text: string = run.text): AnswerRun {
  const out: AnswerRun = { text }
  if (run.link) out.link = true
  if (run.href !== undefined) out.href = run.href
  if (run.bold) out.bold = true
  if (run.italic) out.italic = true
  if (run.code) out.code = true
  if (run.ref !== undefined) out.ref = run.ref
  return out
}

const orEmpty = (runs: AnswerRun[]): AnswerRun[] => (runs.length ? runs : [{ text: "" }])

function codePoints(text: string): number {
  let n = 0
  for (const _ of text) n++
  return n
}

function matchInlineMath(text: string): { source: string; display: boolean } | null {
  const closer = formulaCloser(text, 0)
  const end = text.length - 2
  if (!closer || end < 3 || nextDelimiter(text, closer, 2) !== end) return null
  return { source: text.slice(2, end), display: closer !== "\\)" }
}

function acceptId(accept: ((id: string) => boolean) | undefined, id: string): boolean {
  if (!accept) return true
  try {
    return Boolean(accept(id))
  } catch {
    return false
  }
}

export function readAnswerInline(
  runs: readonly Readonly<AnswerRun>[],
  accept?: (id: string) => boolean,
): AnswerInline[] {
  const out: AnswerInline[] = []
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]
    if (!isPlain(run)) {
      out.push({ kind: "run", run: cloneRun(run) })
      continue
    }
    const text = run.text
    const math = matchInlineMath(text)
    if (math) {
      out.push({ kind: "math", source: math.source, display: math.display, run: cloneRun(run) })
      continue
    }
    let last = 0
    for (const match of text.matchAll(CITATION_RE)) {
      const id = match[1] ?? match[2]
      if (id === undefined || !acceptId(accept, id)) continue
      if (match.index > last) out.push({ kind: "run", run: cloneRun(run, text.slice(last, match.index)) })
      out.push({ kind: "citation", id, run: cloneRun(run, match[0]) })
      last = match.index + match[0].length
    }
    if (last === 0) out.push({ kind: "run", run: cloneRun(run) })
    else if (last < text.length) out.push({ kind: "run", run: cloneRun(run, text.slice(last)) })
  }
  return out
}

function readCallout([first, ...others]: readonly Readonly<AnswerRun>[]): AnswerContent | null {
  if (!first || !isPlain(first) || first.bold || first.italic) return null
  const match = CALLOUT_RE.exec(first.text)
  if (!match) return null
  const [, tone, text] = match
  if (text === undefined && others.length) return null
  const runs = others.map((run) => cloneRun(run))
  if (text) runs.unshift({ text })
  return { kind: "callout", tone: tone.toLowerCase() as CalloutTone, runs: orEmpty(runs) }
}

function readFootnotes(runs: readonly Readonly<AnswerRun>[]): AnswerContent | null {
  if (!runs.length || !isPlain(runs[0]) || !FIRST_NOTE_RE.test(runs[0].text)) return null
  const notes: { id: string; runs: AnswerRun[] }[] = []
  let note: AnswerRun[] = []
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]
    if (!isPlain(run)) {
      note.push(cloneRun(run))
      continue
    }
    const text = r ? run.text : " " + run.text
    let from = 0
    for (const match of text.matchAll(NOTE_RE)) {
      if (match.index > from) note.push(cloneRun(run, text.slice(from, match.index)))
      note = []
      notes.push({ id: match[1], runs: note })
      from = match.index + match[0].length
    }
    if (from < text.length) note.push(cloneRun(run, text.slice(from)))
  }
  return { kind: "footnotes", notes: notes.map(({ id, runs }) => ({ id, runs: orEmpty(runs) })) }
}

function readDiff(text: string): AnswerContent {
  const raw = text ? text.split("\n").map(withoutCR) : []
  const lines = raw.map((line, i): AnswerDiffLine => {
    const isHeader = line.startsWith("+++ ") ? i > 0 && raw[i - 1].startsWith("--- ")
      : line.startsWith("--- ") ? i + 1 < raw.length && raw[i + 1].startsWith("+++ ")
      : line.startsWith("@@") || line.startsWith("diff ") || line.startsWith("index ")
    if (isHeader) return { sign: "@", text: line }
    const sign = line[0]
    return sign === "+" || sign === "-" || sign === " " ? { sign, text: line.slice(1) } : { sign: " ", text: line }
  })
  return { kind: "diff", lines }
}

function readEmbed(text: string): AnswerContent | null {
  const fields: Record<string, string> = Object.create(null)
  for (const rawLine of text.split("\n")) {
    const line = withoutCR(rawLine)
    if (!line.trim()) continue
    const colon = line.indexOf(":")
    if (colon < 0) return null
    const name = asciiLower(line.slice(0, colon).trim())
    if (!name) return null
    fields[name] = line.slice(colon + 1).trim()
  }
  const { id, kind, title, media, bytes, fallback } = fields
  if (!id || id.length > 256 || CONTROL_RE.test(id)) return null
  if (!kind || !EMBED_KIND_RE.test(kind)) return null
  if (!title || codePoints(title) > 240) return null

  const embed: AnswerEmbed = { id, kind, title }
  if (media !== undefined) {
    if (!media || media.length > 127 || CONTROL_RE.test(media)) return null
    embed.media = media
  }
  if (bytes !== undefined) {
    if (!SAFE_INT_RE.test(bytes) || !Number.isSafeInteger(Number(bytes))) return null
    embed.bytes = Number(bytes)
  }
  if (fallback !== undefined) {
    if (!fallback || codePoints(fallback) > 2000) return null
    embed.fallback = fallback
  }
  return { kind: "embed", embed }
}

export function readAnswerContent(block: ReadonlyAnswerBlock): AnswerContent | null {
  if (block.type === "quote") return readCallout(block.runs)
  if (block.type === "p") return readFootnotes(block.runs)
  if (block.type === "code") {
    if (block.lang === "math") return { kind: "math", source: block.text }
    if (block.lang === "diff") return readDiff(block.text)
    if (block.lang === "embed") return readEmbed(block.text)
  }
  return null
}

export function readTaskItem(
  item: readonly Readonly<AnswerRun>[],
): { checked: boolean; runs: AnswerRun[] } | null {
  const [first, ...others] = item
  if (!first || !isPlain(first)) return null
  const match = TASK_RE.exec(first.text)
  if (!match) return null
  const runs = others.map((run) => cloneRun(run))
  if (first.text.length > 4 || !runs.length) runs.unshift(cloneRun(first, first.text.slice(4)))
  return { checked: match[1] !== " ", runs }
}

export function answerListDepths(indents: readonly number[]): number[] {
  const stack: number[] = []
  const depths: number[] = new Array(indents.length)
  for (let i = 0; i < indents.length; i++) {
    const raw = indents[i]
    const indent = Number.isFinite(raw) && raw > 0 ? raw : 0
    while (stack.length > 0 && stack[stack.length - 1] > indent - 2) stack.pop()
    depths[i] = stack.length
    stack.push(indent)
  }
  return depths
}
