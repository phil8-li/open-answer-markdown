// Blocks back to Markdown. The grammar removes no escape and keeps the text of each run as it was written, so putting the
// marks back gives the source line again. It imports no parser. Swift has the same rules in AnswerMarkdownWriter.swift.
import type { AnswerNode } from "./answer-document-types.ts"
import type { ReadonlyAnswerBlock } from "./answer-markdown.ts"
import type { AnswerRun } from "./types.ts"

type Runs = readonly Readonly<AnswerRun>[]

const BREAK = /[\r\u2028\u2029]/
/** Bullets, numbers and heading marks that text follows. */
const MARKERS = /^(?:(?:[-*•]|\d+[.)]|#{1,3}) (?=\S))+/
const DIVIDER = /^([-*_])(?: *\1){2,}$/
/** A space that a line end can replace: what follows starts no block. */
const JOINT = /(\S) (?!\s|>|(?:[-*•]|\d+[.)]|#{1,3})\s|`{3,}[^`]*$)/
const DATA = /^(?:chart|options|insights|tools|context)$/i

const inline = (runs: Runs) => runs.map(({ text, bold, italic, code, link, href, ref }) => {
  const stars = "*".repeat((bold ? 2 : 0) + (italic ? 1 : 0))
  const target = ref !== undefined ? `ref:${ref}` : link ? href ?? "" : href
  return stars + (code ? `\`${text}\`` : target !== undefined ? `[${text}](${target})` : text) + stars
}).join("")

const tableRow = (cells: readonly Runs[]) => `| ${cells.map((cell) => inline(cell).replaceAll("|", "\\|")).join(" | ")} |`

/** The fence is longer than each run of backticks in the text, so no line of the text closes it. */
function fence(tag: string, body: string): string {
  let marks = "```"
  for (const [run] of body.matchAll(/`{3,}/g)) if (run.length >= marks.length) marks = run + "`"
  return `${marks}${tag}\n${body}${body && "\n"}${marks}`
}

/** One entry for each line. A bullet keeps a text that starts like one, or that has only backticks. */
const entries = (tag: string, lines: readonly (readonly (string | undefined)[])[]) => fence(tag, lines.map((parts) => {
  const line = parts.filter((part) => part !== undefined).join(" :: ")
  return /^(?:[-*•]\s|`+$)/.test(line) ? `- ${line}` : line
}).join("\n"))

/** The lines of a paragraph were joined with a space, and the joined line can start another block. Then the line ends go back. */
function paragraph(runs: Runs): string {
  const text = inline(runs)
  const start = BREAK.test(text) ? "" : MARKERS.exec(text)?.[0] ?? ""
  const rest = text.slice(start.length)
  // On a line of its own, text that is bold as a whole would be a heading.
  const isBold = runs[1]?.bold && start === runs[0].text && /^:?$/.test(inline(runs.slice(2)))
  return start.replaceAll(" ", "\n") + (DIVIDER.test(rest) ? rest.replace(/(\S) (?=\S)/g, "$1\n") : isBold ? rest.replace(JOINT, "$1\n") : rest)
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
      const tag = DATA.test(lang) && !text.endsWith("\n") ? `${lang}:` : lang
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
