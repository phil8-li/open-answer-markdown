// Executable definition of the held tail. A test oracle, not product code: it reads the whole text.
// shownLength(text) = how many UTF-16 units of a provisional document are parsed and shown. It never goes back as text grows.
const SEPARATOR = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/
const OPENER = /^(?:(`{3,})([^`]*)|(~{3,})([^~]*))$/
// A line that only starts something: bullet, number, heading marks, backticks, tildes, math, divider, task box, quote or callout.
const STARTS = /^(?:•|#{1,3}|\d{1,9}[.)]?|[`~]|``|~~|\$\$?|\\\[?|([-*_])(?: *\1)*|(?:[-*•]|\d{1,9}[.)])\s+\[(?:[ xX]\]?)?|>(?:\s?\[(?:![A-Za-z]*\]?)?)?)$/
// A line that starts with `$$`, up to the first closing `$$`. While that is missing or at the end, the line can still be a formula block.
const FORMULA = /^\$\$(?:\\[^]|[^\\])*?\$\$/
const mayBeFormula = (line) => line.startsWith("$$") && (FORMULA.exec(line)?.[0] ?? line) === line
export const MAX_HELD = 1024 // A longer line is shown at once, except a context ID.

export function shownLength(source) {
  // Half a surrogate pair, or a CR that can be half of CRLF, waits first. The other rules read what is left.
  const text = /[\ud800-\udbff\r]$/.test(source) ? source.slice(0, -1) : source
  const lines = text.split("\n")
  let fence = "", tag = "", math = false, table = false, before = "", header = -1, offset = 0, end = text.length
  for (let i = 0; i < lines.length; i++) {
    const start = offset, line = lines[i].trim(), last = i === lines.length - 1, short = lines[i].length <= MAX_HELD
    offset += lines[i].length + 1
    if (fence) { // A closing run waits for its newline. A context ID waits, so the host never judges half an ID.
      if (last && (tag === "context" || (short && [...line].every((mark) => mark === fence[0])))) end = start
      if (!last && line.length >= fence.length && [...line].every((mark) => mark === fence[0])) { fence = ""; before = "" }
      continue
    }
    if (math) {
      if (last && short && /^(?:\$\$?|\\\]?)?$/.test(line)) end = start
      if (!last && (line === "$$" || line === "\\]")) { math = false; before = "" }
      continue
    }
    const opener = OPENER.exec(line)
    if (opener) {
      if (!last) { fence = opener[1] ?? opener[3]; tag = (opener[2] ?? opener[4]).trim().split(/\s/)[0].toLowerCase(); table = false; header = -1 }
      else if (short) end = start
      continue
    }
    if (!last && (line === "$$" || line === "\\[")) { math = true; table = false; header = -1; continue }
    if (table && line.includes("|")) continue
    if (table && last && short) { end = start; continue } // The next row can show its first pipe late.
    if (!table && before.includes("|")) { // The line after a pipe decides between table and text, once it is complete.
      const single = /^\|(?:\\.|[^\\|])*\|$/.test(before) && /^\|\s*:?-{2,}:?\s*\|$/.test(line)
      if (!last && (SEPARATOR.test(line) || single)) { table = true; header = -1; before = ""; continue }
      if (last && short && /^[|:\- \t]*$/.test(line)) { end = header >= 0 ? header : start; continue }
    }
    header = short && line.startsWith("|") ? start : -1 // Can be a table header: wait for the next line.
    table = false; before = line
    if (last && short && (header >= 0 || !line || STARTS.test(line) || mayBeFormula(line))) end = start
  }
  return end
}
