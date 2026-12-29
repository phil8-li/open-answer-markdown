// Blocks back to Markdown. The grammar removes no escape and keeps the text of each run as it was written, so putting the
// marks back gives the source line again. It imports no parser. Swift has the same rules in AnswerMarkdownWriter.swift.
import type { AnswerNode } from "./answer-document-types.ts"
import type { ReadonlyAnswerBlock } from "./answer-markdown.ts"
import { BREAK, addressAt, destination, escapedDelimiter, isAddressUnit, isBoldLine, isBuiltIn, isFormulaLine, nextDelimiter } from "./answer-shape.ts"
import type { AnswerRun } from "./types.ts"

type Runs = readonly Readonly<AnswerRun>[]

/** Bullets, numbers and heading marks that text follows. */
const MARKERS = /^(?:(?:[-*•]|\d+[.)]|#{1,3}) (?=\S))+/
const DIVIDER = /^([-*_])(?: *\1){2,}$/
/** A space that a line end can replace: what follows starts no block. */
const JOINT = /\S (?!\s|>|(?:[-*•]|\d+[.)]|#{1,3})\s|`{3,}[^`]*$|~{3,}[^~]*$)/g

/** The parser trims a reference. A space keeps a backslash at its end away from the bracket. */
const reference = (ref: string) => `ref:${ref}${escapedDelimiter(ref, ref.length) ? " " : ""}`

const starsOf = ({ bold, italic }: Runs[number]) => "*".repeat((bold ? 2 : 0) + (italic ? 1 : 0))

function writeRun(run: Runs[number], isBare = false): string {
  const { text, code, link, href, ref } = run
  const target = ref !== undefined ? reference(ref) : link ? href ?? "" : href
  return starsOf(run) + (code ? `\`${text}\`` : target !== undefined && !isBare ? `[${text}](${target})` : text) + starsOf(run)
}

/** A link that shows its own address. */
const isAddress = ({ text, href, code, ref }: Runs[number]) => !!href && href === text && !code && ref === undefined

/** What the parser reads after run `i`: ordinary text, and then an address that brackets cannot hold, or a mark. */
function textAfter(runs: Runs, i: number): string {
  let after = starsOf(runs[i])
  while (!after.endsWith("*") && ++i < runs.length) {
    const { text } = runs[i]
    const { end, depth } = destination(text, 0)
    if (writeRun(runs[i]) === text) after += text
    else return after + (isAddress(runs[i]) && !starsOf(runs[i]) && (depth || end < text.length) ? text : "*")
  }
  return after
}

/**
 * An address was often written without brackets. It goes back like that where the parser finds the same one, because brackets can be
 * wrong: its parentheses can be open, and the text before it can end in a backslash or have an open bracket.
 */
function inline(runs: Runs): string {
  // The end of the text before, from two units before the first one that can be in the same address.
  let before = ""
  return runs.map((run, i) => {
    const { text } = run
    if (starsOf(run)) before = ""
    const at = before.length
    const first = isAddress(run) && /((?:^|[^\]])\(|^|[^\w(])https?:\/\/[a-z\d]/i.exec(before + text)
    const isBare = first && first.index + first[1].length === at &&
      addressAt(before + text + textAfter(runs, i), at, true, true)?.end === at + text.length
    const written = writeRun(run, !!isBare)
    // A formula ends an address, as each mark does.
    const isFormula = text.startsWith("$$") && nextDelimiter(text, "$$", 2) === text.length - 2
    before = written === text && !isFormula ? before + text : ""
    let start = before.length
    while (start && isAddressUnit(before[start - 1])) start--
    before = before.slice(Math.max(0, start - 2))
    return written
  }).join("")
}

const tableRow = (cells: readonly Runs[]) => `| ${cells.map((cell) => inline(cell).replaceAll("|", "\\|")).join(" | ")} |`

/** The fence is longer than each run of its mark in the text, so no line of the text closes it. */
function fence(tag: string, body: string): string {
  // Only a fence of tildes can have a backtick in its first line.
  let marks = tag.includes("`") ? "~~~" : "```"
  for (const [run] of body.matchAll(/([`~])\1\1+/g)) if (run[0] === marks[0] && run.length >= marks.length) marks = run + run[0]
  return `${marks}${tag}\n${body}${body && "\n"}${marks}`
}

/** One entry for each line. A bullet keeps a text that starts like one, or that has only backticks. */
const entries = (tag: string, lines: readonly (readonly (string | undefined)[])[]) => fence(tag, lines.map((parts) => {
  const line = parts.filter((part) => part !== undefined).join(" :: ")
  return /^(?:[-*•]\s|`+$)/.test(line) ? `- ${line}` : line
}).join("\n"))

/**
 * On a line of its own, text that is bold as a whole would be a heading. One line end prevents that, where neither part is such a
 * line. A link that fills the line can have stars in it. Gives undefined for other text, and "" when there is no place.
 */
function splitBold(text: string): string | undefined {
  const label = nextDelimiter(text, "]", 4)
  if (!isBoldLine(text)) {
    if (!text.startsWith("**[") || text[3] === "]" || text[label + 1] !== "(") return
    const { end } = destination(text, label + 2)
    if (end === label + 2 || !/^\)\*\*:?$/.test(text.slice(end))) return
  }
  let word = 0
  for (const { index } of text.matchAll(JOINT)) {
    const end = index + 1
    const [left, right] = [text.slice(0, end), text.slice(end + 1)]
    // In the text of the link, `**[` starts a bold link that ends where this one ends.
    if (!isBoldLine(right) && !(right.startsWith("**[") && end + 4 < label)) {
      if (!isBoldLine(left)) return `${left}\n${right}`
      // Stars alone between two spaces: with one line end, they are at the end of a bold line or at the start of one.
      if (/^\*\*:?$/.test(text.slice(word, end))) return `${text.slice(0, word - 1)}\n${text.slice(word, end)}\n${right}`
    }
    word = end + 1
  }
  return ""
}

/** The lines of a paragraph were joined with a space, and the joined line can start another block. Then the line ends go back. */
function paragraph(runs: Runs): string {
  const text = inline(runs)
  const start = BREAK.test(text) ? "" : MARKERS.exec(text)?.[0] ?? ""
  const rest = text.slice(start.length)
  const lines = start.replaceAll(" ", "\n")
  if (DIVIDER.test(rest)) return lines + rest.replace(/(\S) (?=\S)/g, "$1\n")
  // The first line has more than `$$`, which would open a formula of more lines.
  if (isFormulaLine(rest)) for (const { index } of rest.matchAll(JOINT)) if (index > 1) return `${lines}${rest.slice(0, index + 1)}\n${rest.slice(index + 2)}`
  if (!start) return text
  // The parser trims a reference, so a line break can also stand at its end.
  const spaced = (space: string) => inline(runs.map((run) => (run.ref === undefined ? run : { ...run, ref: run.ref + space })))
  const split = (splitBold(rest) ?? rest) || splitBold(spaced(" ").slice(start.length))
  // A line with a break other than LF starts no list. A line with a heading mark is a paragraph only when it has one.
  return !split || /^#{1,3} /.test(start) ? spaced("\u2028") : lines + split
}

function writeBlock(block: ReadonlyAnswerBlock, marks: AnswerNode["marks"]): string {
  switch (block.type) {
    case "p": return paragraph(block.runs)
    case "heading": {
      const text = inline(block.runs)
      // Only a line that is bold as a whole is a heading with a line break other than LF in it.
      return BREAK.test(text) ? text : `${"#".repeat(block.level)} ${text}`
    }
    case "quote": return `> ${inline(block.runs)}`.trimEnd()
    case "divider": return "---"
    case "list": return block.items.map((item, i) => {
      const text = inline(item)
      const mark = marks?.[i]
      // A mark has no number when the text had more than nine digits. A bullet and only dashes would be a divider.
      const bullet = !block.ordered ? (/^[- ]+$/.test(text) ? "*" : "-") : `${mark ? mark.number ?? `${i + 1}`.padStart(10, "0") : i + 1}.`
      return " ".repeat(mark?.indent ?? 0) + `${bullet} ${text}`.trimEnd()
    }).join("\n")
    case "table": return [tableRow(block.header), `|${" --- |".repeat(block.header.length)}`, ...block.rows.map(tableRow)].join("\n")
    case "code": {
      const { text, lang = "" } = block
      // After `options:` the text is code, also when it is right for a data fence. Only a chart that was not right can end in LF.
      const tag = isBuiltIn(lang) && !text.endsWith("\n") ? `${lang}:` : lang
      // A line end takes one CR before it, so one more keeps the CR of the text.
      return fence(tag, text.replace(/\r(?=\n|$)/g, "\r\r"))
    }
    case "chart": return fence("chart", JSON.stringify({ title: block.title, kind: block.kind, labels: block.labels, series: block.series }))
    case "insights": return fence("insights", JSON.stringify(block.items))
    case "options": return entries("options", block.options.map(({ label, prompt, rationale }) =>
      [label, prompt === label && !rationale ? undefined : prompt, rationale]))
    case "tools": return entries("tools", block.items.map(({ tool, target }) => [tool, target]))
    case "context": return entries("context", block.refs.map((id) => [id]))
  }
}

/**
 * Markdown that `parseAnswerDocument` reads as the same blocks, when it gave these blocks. Pass `snapshot.nodes` to keep the
 * indents and numbers of list items too. Plain text that has marks of its own, such as `2*3*4`, has no escape and is read as marks.
 */
export function writeAnswerMarkdown(blocks: readonly (ReadonlyAnswerBlock | AnswerNode)[]): string {
  return blocks.map((entry) => ("block" in entry ? writeBlock(entry.block, entry.marks) : writeBlock(entry, undefined))).join("\n\n")
}
