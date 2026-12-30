// Blocks back to Markdown. The grammar removes no escape and keeps the text of each run as it was written, so putting the
// marks back gives the source line again. The rules are those of write-markdown.ts, and both write the same text.

/// Markdown that `parseAnswerDocument` reads as the same blocks, when it gave these blocks. Plain text that has marks of its
/// own, such as `2*3*4`, has no escape and is read as marks.
public func writeAnswerMarkdown(_ blocks: [AnswerBlock]) -> String {
  blocks.map { write($0, marks: []) }.joined(separator: "\n\n")
}

/// The same for nodes. It also keeps the indents and numbers of list items.
public func writeAnswerMarkdown(_ nodes: [AnswerNode]) -> String {
  nodes.map { write($0.block, marks: $0.marks) }.joined(separator: "\n\n")
}

private func write(_ block: AnswerBlock, marks: [AnswerItemMark]) -> String {
  switch block {
  case .paragraph(let runs): return paragraph(runs)
  case .heading(let level, let runs):
    let text = inline(runs)
    // Only a line that is bold as a whole is a heading with a line break other than LF in it.
    let hasBreak = text.withAnswerUnits { $0.hasLineBreak(0, $0.count) }
    return hasBreak ? text : String(repeating: "#", count: level) + " " + text
  case .quote(let runs): return trimmedEnd("> " + inline(runs))
  case .divider: return "---"
  case .list(let ordered, let items):
    return items.enumerated().map { index, item in
      let text = inline(item)
      let mark: AnswerItemMark? = index < marks.count ? marks[index] : nil
      var bullet = "-"
      if ordered {
        // A mark has no number when the text had more than nine digits.
        let position = String(index + 1)
        let long = String(repeating: "0", count: max(0, 10 - position.utf8.count)) + position
        let number: String = mark.map({ $0.number.map({ String($0) }) ?? long }) ?? position
        bullet = number + "."
      } else if !text.isEmpty && text.utf8.allSatisfy({ $0 == 45 || $0 == 32 }) {
        bullet = "*"  // A bullet and only dashes would be a divider.
      }
      return String(repeating: " ", count: mark?.indent ?? 0) + trimmedEnd(bullet + " " + text)
    }.joined(separator: "\n")
  case .table(let header, let rows):
    let separator = "|" + String(repeating: " --- |", count: header.count)
    return ([tableRow(header), separator] + rows.map(tableRow)).joined(separator: "\n")
  case .code(let text, let lang):
    var tag: String = lang ?? ""
    // After `options:` the text is code, also when it is right for a data fence. Only a chart that was not right can end in LF.
    if isDataTag(tag) && text.utf8.last != 10 { tag += ":" }
    return fence(tag, withDoubledCR(text))
  case .chart(let chart):
    let labels = chart.labels.map(jsonText).joined(separator: ",")
    let series = chart.series.map { series in
      "{\"label\":" + jsonText(series.label) + ",\"values\":[" + series.values.map(numberText).joined(separator: ",") + "]}"
    }.joined(separator: ",")
    let title = jsonText(chart.title)
    return fence("chart", "{\"title\":\(title),\"kind\":\(kindText(chart.encodedKind)),\"labels\":[\(labels)],\"series\":[\(series)]}")
  case .insights(let items):
    return fence("insights", "[" + items.map(insightText).joined(separator: ",") + "]")
  case .options(let options):
    return entries("options", options.map { option in
      let isShort = sameText(option.prompt, option.label) && (option.rationale ?? "").isEmpty
      return [option.label, isShort ? nil : option.prompt, option.rationale]
    })
  case .tools(let items): return entries("tools", items.map { [$0.tool, $0.target] })
  case .context(let refs): return entries("context", refs.map { [$0] })
  }
}

// MARK: - Inline text

private func stars(_ run: AnswerRun) -> String { String(repeating: "*", count: (run.bold ? 2 : 0) + (run.italic ? 1 : 0)) }

private func target(_ run: AnswerRun) -> String? { run.ref.map(reference) ?? (run.link ? run.href ?? "" : run.href) }

/// The run is written as its text.
private func isPlain(_ run: AnswerRun) -> Bool { !run.bold && !run.italic && !run.code && target(run) == nil }

/// A link that shows its own address.
private func isAddress(_ run: AnswerRun) -> Bool {
  !run.code && run.ref == nil && !run.text.isEmpty && run.href.map { sameText($0, run.text) } == true
}

/// An address was often written without brackets. It goes back like that where the parser finds the same one, because brackets can be
/// wrong: its parentheses can be open, and the text before it can end in a backslash or have an open bracket.
private func inline(_ runs: [AnswerRun]) -> String {
  var out = ""
  // The end of the text before, from two units before the first one that can be in the same address.
  var before: [UInt16] = []
  for (index, run) in runs.enumerated() {
    let stars = stars(run)
    if !stars.isEmpty { before = [] }
    let start = before.count
    if isPlain(run) || isAddress(run) { before += run.text.utf16 }
    out += stars
    if run.code {
      out += "`" + run.text + "`"
    } else if let target = target(run), !(isAddress(run) && isBare(before, start, followedBy: textAfter(runs, index))) {
      out += "[" + run.text + "](" + target + ")"
      before = []
    } else {
      out += run.text
    }
    out += stars
    // A formula ends an address, as each mark does.
    if !stars.isEmpty || run.code || run.text.withAnswerUnits({ $0.isDollarFormula }) { before = [] }
    var kept = before.count
    while kept > 0 && isAddressUnit(before[kept - 1]) { kept -= 1 }
    before.removeFirst(max(0, kept - 2))
  }
  return out
}

/// What the parser reads after run `index`: ordinary text, and then an address that brackets cannot hold, or a mark.
private func textAfter(_ runs: [AnswerRun], _ index: Int) -> [UInt16] {
  if runs[index].bold || runs[index].italic { return [42] }
  var after: [UInt16] = []
  for run in runs[(index + 1)...] {
    if isPlain(run) {
      after += run.text.utf16
      continue
    }
    let isUneven = run.text.withAnswerUnits { units in
      let close = InlineReader(units: units, math: true).destination(0, units.count)
      return close.depth > 0 || close.end < units.count
    }
    return after + (isAddress(run) && !run.bold && !run.italic && isUneven ? Array(run.text.utf16) : [42])
  }
  return after
}

/// The parser finds the address from `start` to the end of `text` without brackets, and no other one before it.
private func isBare(_ text: [UInt16], _ start: Int, followedBy after: [UInt16]) -> Bool {
  (text + after).withUnsafeBufferPointer { units in
    for at in 0...start where units[at] | 32 == 104 {
      if let found = units.address(at, from: 0, units.count, isComplete: true, math: true) { return at == start && found.end == text.count }
    }
    return false
  }
}

/// The parser trims a reference. A space keeps a backslash at its end away from the bracket.
private func reference(_ ref: String) -> String {
  let isOpen = ref.utf8.last == 92 && ref.utf8.reversed().prefix { $0 == 92 }.count & 1 == 1
  return "ref:" + ref + (isOpen ? " " : "")
}

private func tableRow(_ cells: [[AnswerRun]]) -> String {
  "| " + cells.map { cell in
    let text = inline(cell)
    if !text.utf8.contains(124) { return text }
    var bytes: [UInt8] = []
    for byte in text.utf8 {
      if byte == 124 { bytes.append(92) }
      bytes.append(byte)
    }
    return String(decoding: bytes, as: UTF8.self)
  }.joined(separator: " | ") + " |"
}

private func trimmedEnd(_ text: String) -> String {
  if let last = text.utf8.last, last > 32 && last < 128 { return text }
  return text.withAnswerUnits { $0.string(0, $0.trimmedEnd(0, $0.count)) }
}

/// The lines of a paragraph were joined with a space, and the joined line can start another block. Then the line ends go back.
private func paragraph(_ runs: [AnswerRun]) -> String {
  let text = inline(runs)
  // A bullet, a number, a heading mark, an underscore or a formula. `•` starts with 0xE2.
  guard let first = text.utf8.first, [35, 36, 42, 45, 95, 0xE2].contains(first) || (first >= 48 && first <= 57) else { return text }
  return text.withAnswerUnits { units in
    let start = units.hasLineBreak(0, units.count) ? 0 : units.markersEnd()
    var cuts = Set((0..<start).filter { units[$0] == 32 })
    if units.isDivider(from: start) {
      for at in start..<units.count where units.isSingleSpace(at, from: start) { cuts.insert(at) }
    } else if units.isFormulaLine(start, units.count) {
      // The first line has more than `$$`, which would open a formula of more lines.
      if let at = (start + 3..<max(start + 3, units.count)).first(where: { units.isJoint($0, from: start) }) { cuts.insert(at) }
    } else if start > 0 {
      var lines = splitBold(units, from: start)
      if lines == "" { lines = inline(spaced(runs, " ")).withAnswerUnits { splitBold($0, from: start) } }
      // A line with a break other than LF starts no list. A line with a heading mark is a paragraph only when it has one.
      if lines == "" || first == 35 { return inline(spaced(runs, "\u{2028}")) }
      if let lines { return units.withLineEnds(cuts, 0..<start) + lines }
    }
    return cuts.isEmpty ? text : units.withLineEnds(cuts, units.indices)
  }
}

/// The parser trims a reference, so a line break can also stand at its end.
private func spaced(_ runs: [AnswerRun], _ space: String) -> [AnswerRun] {
  runs.map { run in
    var run = run
    run.ref = run.ref.map { $0 + space }
    return run
  }
}

/// On a line of its own, text that is bold as a whole would be a heading. One line end prevents that, where neither part is such a line.
/// Gives nil for other text, and "" when there is no place.
private func splitBold(_ units: UnsafeBufferPointer<UInt16>, from start: Int) -> String? {
  if boldEnd(units, start, units.count, extended: true) == nil { return nil }
  let cuts = units.boldCuts(from: start)
  return cuts.isEmpty ? "" : units.withLineEnds(cuts, start..<units.count)
}

extension UnsafeBufferPointer where Element == UInt16 {
  /// The end of a bullet, a number or a heading mark at `start`, or `start`.
  private func markerEnd(_ start: Int) -> Int {
    guard start < count else { return start }
    var i = start
    switch self[i] {
    case 42, 45, 0x2022: return i + 1
    case 35:
      while i < count && self[i] == 35 { i += 1 }
      return i - start <= 3 ? i : start
    default:
      while i < count && isDigit(self[i]) { i += 1 }
      return i > start && i < count && (self[i] == 46 || self[i] == 41) ? i + 1 : start
    }
  }

  /// The end of all marks at the start that one space and then text follow.
  fileprivate func markersEnd() -> Int {
    var start = 0
    while true {
      let end = markerEnd(start)
      guard end > start, end + 1 < count, self[end] == 32, !isJSTrimWhitespace(self[end + 1]) else { return start }
      start = end + 1
    }
  }

  /// The text is one formula with dollars.
  fileprivate var isDollarFormula: Bool { hasPrefix("$$", at: 0, count) && findDollars(2, count, from: 0) == count - 2 }

  fileprivate func isDivider(from start: Int) -> Bool {
    guard start < count, let mark = [42, 45, 95].first(where: { $0 == self[start] }), self[count - 1] == mark else { return false }
    var marks = 0
    for i in start..<count {
      if self[i] == mark { marks += 1 } else if self[i] != 32 { return false }
    }
    return marks >= 3
  }

  fileprivate func isSingleSpace(_ at: Int, from start: Int) -> Bool {
    self[at] == 32 && at > start && !isJSTrimWhitespace(self[at - 1]) && at + 1 < count && !isJSTrimWhitespace(self[at + 1])
  }

  fileprivate func withLineEnds(_ cuts: Set<Int>, _ range: Range<Int>) -> String {
    String(decoding: range.map { cuts.contains($0) ? 10 : self[$0] }, as: UTF16.self)
  }

  /// The spaces to replace in text that is bold as a whole. A link that fills the text can have stars in it.
  fileprivate func boldCuts(from start: Int) -> Set<Int> {
    let label = findOpen(93, start + 3, count, from: start)
    var word = start
    for at in start..<count where isJoint(at, from: start) {
      // In the text of the link, `**[` starts a bold link that ends where this one ends.
      if !isBoldLine(at + 1, count) && !(hasPrefix("**[", at: at + 1, count) && at + 4 < label) {
        if !isBoldLine(start, at) { return [at] }
        // Stars alone between two spaces: with one line end, they are at the end of a bold line or at the start of one.
        if word > start && hasPrefix("**", at: word, at) && (at == word + 2 || (at == word + 3 && self[word + 2] == 58)) { return [word - 1, at] }
      }
      word = at + 1
    }
    return []
  }

  /// A line that is bold as a whole, and has no star of its own.
  private func isBoldLine(_ lo: Int, _ hi: Int) -> Bool {
    guard hasPrefix("**", at: lo, hi) else { return false }
    let close = find(42, lo + 2, hi)
    guard close > lo + 2, hasPrefix("**", at: close, hi), !isEscaped(close, from: lo) else { return false }
    return close + 2 == hi || (close + 3 == hi && self[close + 2] == 58)
  }

  /// A space that a line end can replace: what follows starts no block.
  fileprivate func isJoint(_ at: Int, from start: Int) -> Bool {
    let next = at + 1
    guard isSingleSpace(at, from: start), self[next] != 62 else { return false }
    let end = markerEnd(next)
    if end > next && end < count && isJSTrimWhitespace(self[end]) { return false }
    return fenceWidth(next, count) == nil
  }
}

// MARK: - Fences

private func isDataTag(_ tag: String) -> Bool {
  tag.withAnswerUnits { units in
    units.equalsIgnoringCase("chart", 0, units.count) || units.equalsIgnoringCase("options", 0, units.count)
      || units.equalsIgnoringCase("insights", 0, units.count) || units.equalsIgnoringCase("tools", 0, units.count)
      || units.equalsIgnoringCase("context", 0, units.count)
  }
}

/// The fence is longer than each run of its mark in the text, so no line of the text closes it.
private func fence(_ tag: String, _ body: String) -> String {
  // Only a fence of tildes can have a backtick in its first line.
  let mark: UInt8 = tag.utf8.contains(96) ? 126 : 96
  var width = 3
  var run = 0
  for byte in body.utf8 {
    run = byte == mark ? run + 1 : 0
    if run >= width { width = run + 1 }
  }
  let marks = String(repeating: mark == 96 ? "`" : "~", count: width)
  return marks + tag + "\n" + body + (body.isEmpty ? "" : "\n") + marks
}

/// A line end takes one CR before it, so one more keeps the CR of the text.
private func withDoubledCR(_ text: String) -> String {
  if !text.utf8.contains(13) { return text }
  var bytes: [UInt8] = []
  var before: UInt8 = 0
  for byte in text.utf8 {
    if byte == 10 && before == 13 { bytes.append(13) }
    bytes.append(byte)
    before = byte
  }
  if before == 13 { bytes.append(13) }
  return String(decoding: bytes, as: UTF8.self)
}

/// One entry for each line. A bullet keeps a text that starts like one, or that has only backticks.
private func entries(_ tag: String, _ lines: [[String?]]) -> String {
  fence(tag, lines.map { parts in
    let line = parts.compactMap { $0 }.joined(separator: " :: ")
    let needsBullet = line.withAnswerUnits { units in
      guard let first = units.first else { return false }
      let isBullet = (first == 42 || first == 45 || first == 0x2022) && units.count > 1 && isJSTrimWhitespace(units[1])
      return isBullet || units.allSatisfy { $0 == 96 }
    }
    return needsBullet ? "- " + line : line
  }.joined(separator: "\n"))
}

// MARK: - JSON

private func insightText(_ item: AnswerInsight) -> String {
  var out = "{\"label\":" + jsonText(item.label) + ",\"value\":" + jsonText(item.value)
  if let description = item.description { out += ",\"description\":" + jsonText(description) }
  if let action = item.action { out += ",\"action\":{\"label\":" + jsonText(action.label) + ",\"href\":" + jsonText(action.href) + "}" }
  return out + "}"
}

/// A string as `JSON.stringify` writes it.
private func jsonText(_ text: String) -> String {
  let hex = Array("0123456789abcdef".utf8)
  var bytes: [UInt8] = [34]
  for byte in text.utf8 {
    switch byte {
    case 34, 92: bytes += [92, byte]
    case 8: bytes += [92, 98]
    case 9: bytes += [92, 116]
    case 10: bytes += [92, 110]
    case 12: bytes += [92, 102]
    case 13: bytes += [92, 114]
    case 0..<32: bytes += [92, 117, 48, 48, hex[Int(byte >> 4)], hex[Int(byte & 15)]]
    default: bytes.append(byte)
    }
  }
  bytes.append(34)
  return String(decoding: bytes, as: UTF8.self)
}

/// The name of a chart kind, inside as many arrays as in the source.
private func kindText(_ kind: JSONTree) -> String {
  var tree = kind
  let depth = kind.arrayDepth
  while case .array(let items) = tree, let first = items.first { tree = first }
  return String(repeating: "[", count: depth) + jsonText(jsString(tree)) + String(repeating: "]", count: depth)
}

/// A number as JavaScript writes it. Swift changes to an exponent for other sizes, and pads it.
private func numberText(_ number: Double) -> String {
  let text = jsString(.number(number))
  let parts = text.split(separator: "e")
  guard parts.count == 2, let exponent = Int(parts[1]) else { return text }
  let size = abs(number)
  if size < 1e-6 || size >= 1e21 { return "\(parts[0])e\(exponent < 0 ? "" : "+")\(exponent)" }
  let digits = parts[0].filter { $0 != "." && $0 != "-" }
  let sign = number < 0 ? "-" : ""
  if exponent < 0 { return sign + "0." + String(repeating: "0", count: -exponent - 1) + digits }
  return sign + digits + String(repeating: "0", count: max(0, exponent + 1 - digits.count))
}
