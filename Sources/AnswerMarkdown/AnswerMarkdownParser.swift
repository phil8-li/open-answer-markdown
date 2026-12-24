public struct AnswerMarkdownOptions: Equatable, Sendable {
  public var streaming: Bool
  /// Close a fence as version 0.1.0 did: at any line that starts with three backticks.
  /// A rollback switch for hosts that must match an older parser on the other side.
  public var legacyFences: Bool
  public init(streaming: Bool = false, legacyFences: Bool = false) {
    self.streaming = streaming
    self.legacyFences = legacyFences
  }
}

public func parseAnswerMarkdown(
  _ text: String, options: AnswerMarkdownOptions = AnswerMarkdownOptions()
) -> [AnswerBlock] {
  parseAnswerMarkdown(text, options: options, acceptReference: isAnswerContextReference)
}

/// Supply a host-specific allowlist for context fences.
public func parseAnswerMarkdown(
  _ text: String, options: AnswerMarkdownOptions = AnswerMarkdownOptions(),
  acceptReference: @escaping (String) -> Bool
) -> [AnswerBlock] {
  text.withAnswerUnits { units in
    var reader = BlockReader(units, end: units.count, streaming: options.streaming, accept: acceptReference)
    reader.legacyFences = options.legacyFences
    _ = reader.read(from: Resume())
    return reader.drafts.map { draft in
      guard case .block(let block) = draft.content else { fatalError("A whole parse has no partial block") }
      return block
    }
  }
}

public func parseAnswerChart(_ source: String) -> AnswerChart? {
  source.withAnswerUnits { readChart($0, 0, $0.count) }
}

/// `(?:doc|person|plugin)-` and 1 to 128 of `[A-Za-z0-9._:-]`.
@Sendable func isAnswerContextReference(_ id: String) -> Bool {
  let bytes = id.utf8
  for kind in ["doc-", "person-", "plugin-"] where bytes.starts(with: kind.utf8) {
    let name = bytes.dropFirst(kind.utf8.count)
    return (1...128).contains(name.count) && name.allSatisfy { byte in
      byte == 46 || byte == 95 || byte == 58 || byte == 45 || isWordByte(UInt16(byte))
    }
  }
  return false
}

private func isWordByte(_ unit: UInt16) -> Bool {
  isDigit(unit) || (unit | 32 >= 97 && unit | 32 <= 122)
}

// MARK: - Structured fences

/// The deepest `kind` array that `parseAnswerMarkdown` and `parseAnswerChart` accept. JavaScript has no such limit there.
/// A document accepts `maxNodeKindDepth`.
private let maxKindDepth = 512

private func readChart(_ units: AnswerUnits, _ start: Int, _ end: Int, maxDepth: Int = maxKindDepth) -> AnswerChart? {
  guard let json = AnswerJSON(units, start, end), json.isObject(json.root) else { return nil }
  let fields = json.members(json.root, ["title", "kind", "labels", "series"])
  guard let title = json.string(fields[0]), isChartText(title) else { return nil }
  // JavaScript converts `[["bar"]]` to "bar", so the v1 grammar accepts it and keeps the arrays.
  guard let kindAt = fields[1], let (inner, depth) = json.unwrap(kindAt, limit: maxDepth),
    let kind = json.string(inner), ["bar", "line", "area", "pie"].contains(kind)
  else { return nil }
  guard let labelsAt = fields[2], let labelPositions = json.elements(labelsAt, limit: 200), !labelPositions.isEmpty
  else { return nil }
  var labels: [String] = []
  for at in labelPositions {
    guard let label = json.string(at), isChartText(label) else { return nil }
    labels.append(label)
  }
  guard let seriesAt = fields[3], let entries = json.elements(seriesAt, limit: 12), !entries.isEmpty,
    kind != "pie" || entries.count == 1
  else { return nil }
  var series: [AnswerChartSeries] = []
  for at in entries {
    let entry = json.members(at, ["label", "values"])
    guard let label = json.string(entry[0]), isChartText(label) else { return nil }
    guard let valuesAt = entry[1], let positions = json.elements(valuesAt, limit: labels.count),
      positions.count == labels.count
    else { return nil }
    var values: [Double] = []
    for position in positions {
      guard let number = json.number(position), number.isFinite, kind != "pie" || number >= 0 else { return nil }
      values.append(number)
    }
    series.append(AnswerChartSeries(label: label, values: values))
  }
  var encodedKind = JSONTree.string(kind)
  for _ in 0..<depth { encodedKind = .array([encodedKind]) }
  return AnswerChart(title: title, kind: kind, labels: labels, series: series, encodedKind: encodedKind)
}

func isChartText(_ text: String) -> Bool {
  text.unicodeScalars.count <= 240 && !isBlank(text)
}

func isBlank(_ text: String) -> Bool { text.utf16.allSatisfy(isJSTrimWhitespace) }

/// Valid insights, and how many elements were not valid. Nil when the text is not JSON.
private func readInsights(_ units: AnswerUnits, _ start: Int, _ end: Int) -> (items: [AnswerInsight], dropped: Int)? {
  let range = units.trimmed(start, end)
  guard let json = AnswerJSON(units, range.lowerBound, range.upperBound) else { return nil }
  let values: [Int] = json.elements(json.root) ?? [json.root]
  let items = values.compactMap { readInsight(json, $0) }
  return (items, values.count - items.count)
}

private func readInsight(_ json: AnswerJSON, _ at: Int) -> AnswerInsight? {
  let fields = json.members(at, ["label", "value", "description", "action"])
  guard let label = json.string(fields[0]), !isBlank(label),
    let value = json.string(fields[1]), !isBlank(value)
  else { return nil }
  let description = json.string(fields[2])
  if fields[2] != nil && description == nil { return nil }
  var action: AnswerInsight.Action?
  if let actionAt = fields[3] {
    let parts = json.members(actionAt, ["label", "href"])
    guard let label = json.string(parts[0]), let href = json.string(parts[1]) else { return nil }
    action = AnswerInsight.Action(label: label, href: href)
  }
  return AnswerInsight(label: label, value: value, description: description, action: action)
}

extension UnsafeBufferPointer where Element == UInt16 {
  /// The trimmed line without a leading `-`, `*` or `•` and its white space.
  fileprivate func withoutBullet(_ start: Int, _ end: Int) -> Range<Int> {
    guard start < end, isBullet(self[start]), start + 1 < end, isJSTrimWhitespace(self[start + 1]) else {
      return trimmed(start, end)
    }
    return trimmed(start + 1, end)
  }

  /// The first `::` in the range, or its end.
  fileprivate func findColons(_ range: Range<Int>) -> Int {
    var i = range.lowerBound
    while i + 1 < range.upperBound {
      if self[i] == 58 && self[i + 1] == 58 { return i }
      i += 1
    }
    return range.upperBound
  }

  fileprivate func parts(_ range: Range<Int>) -> [Range<Int>] {
    var found: [Range<Int>] = []
    var rest = range
    while true {
      let split = findColons(rest)
      found.append(trimmed(rest.lowerBound, split))
      if split == rest.upperBound { return found }
      rest = split + 2..<rest.upperBound
    }
  }
}

/// A unit that can start or end a span, or that can change what an earlier one means.
private func isInlineUnit(_ unit: UInt16) -> Bool {
  switch unit {
  case 36, 40, 41, 42, 91, 92, 93, 96: return true
  default: return false
  }
}

private func isBullet(_ unit: UInt16) -> Bool { unit == 45 || unit == 42 || unit == 0x2022 }

private func readOption(_ units: AnswerUnits, _ line: Range<Int>) -> AnswerOption? {
  let body = units.withoutBullet(line.lowerBound, line.upperBound)
  let first = units.findColons(body)
  let label = units.string(units.trimmed(body.lowerBound, first))
  if label.isEmpty { return nil }
  if first == body.upperBound { return AnswerOption(label: label, prompt: label) }
  let rest = first + 2..<body.upperBound
  let second = units.findColons(rest)
  let written = units.string(units.trimmed(rest.lowerBound, second))
  let prompt = written.isEmpty ? label : written
  let rationale = second == rest.upperBound ? "" : units.string(units.trimmed(second + 2, rest.upperBound))
  if rationale.isEmpty { return AnswerOption(label: label, prompt: prompt) }
  return AnswerOption(label: label, prompt: prompt, recommended: true, rationale: rationale)
}

private func readTool(_ units: AnswerUnits, _ line: Range<Int>) -> AnswerToolRun? {
  let body = units.withoutBullet(line.lowerBound, line.upperBound)
  let split = units.findColons(body)
  let tool = units.string(units.trimmed(body.lowerBound, split))
  if tool.isEmpty { return nil }
  let target = split == body.upperBound ? "" : units.string(units.trimmed(split + 2, body.upperBound))
  return AnswerToolRun(tool: tool, target: target.isEmpty ? nil : target)
}

/// The line is not trimmed: only a bullet in the first column is removed.
private func readInsight(_ units: AnswerUnits, _ line: Range<Int>) -> AnswerInsight? {
  var parts = units.parts(units.withoutBullet(line.lowerBound, line.upperBound))
  guard parts.count >= 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
  let label = units.string(parts.removeFirst())
  let value = units.string(parts.removeFirst())
  let action = parts.last.flatMap { readAction(units, $0) }
  if action != nil { parts.removeLast() }
  let description = jsTrim(parts.map { units.string($0) }.joined(separator: " :: "))
  return AnswerInsight(label: label, value: value, description: description.isEmpty ? nil : description, action: action)
}

/// The whole part is `[label](href)`.
private func readAction(_ units: AnswerUnits, _ part: Range<Int>) -> AnswerInsight.Action? {
  let (lo, hi) = (part.lowerBound, part.upperBound)
  guard hi - lo >= 6, units[lo] == 91, units[hi - 1] == 41 else { return nil }
  let bracket = units.find(93, lo, hi)
  guard bracket + 2 < hi - 1, units[bracket + 1] == 40, units.find(41, bracket, hi) == hi - 1 else { return nil }
  let label = units.trimmed(lo + 1, bracket)
  let href = units.trimmed(bracket + 2, hi - 1)
  if label.isEmpty || href.isEmpty { return nil }
  return AnswerInsight.Action(label: units.string(label), href: units.string(href))
}

// MARK: - Inline text

/// Reads runs from one range of units. The first complete span wins, without nesting.
struct InlineReader {
  let units: AnswerUnits
  /// Keep `$$...$$`, `\(...\)` and `\[...\]` as one plain run. Only the document grammar does.
  let math: Bool

  enum Kind { case code, link, bold, italic, math }

  struct Span {
    var start: Int
    var end: Int
    var kind: Kind
    /// The `]` of a link.
    var bracket = -1
  }

  /// Why an opener did not start a span.
  enum Failure {
    /// Later text can still complete it.
    case open
    /// The same, for a formula.
    case openMath
    /// It is literal text for ever.
    case dead
    /// It is literal text for the scan, but the healing of an open tail still sees it.
    case deadButHeals
  }

  // Each unmatched opener shares the next closing bracket and parenthesis with
  // the openers before it, so even 50,000 `[` are linear. `failed` returns true to stop.
  @inline(__always)
  private func scan(_ lo: Int, _ hi: Int, failed: (Int, Failure) -> Bool, span: (Span) -> Void) {
    var bracket = -1
    var paren = -1
    // Formula closers that the rest of the text does not have.
    var noDollars = false
    var noParen = false
    var noBracket = false
    var i = lo
    while i < hi {
      let start = i
      let unit = units[i]
      i += 1
      guard unit == 42 || unit == 91 || unit == 96 || (math && (unit == 36 || unit == 92)) else { continue }
      if unit != 92 && units.isEscaped(start, from: lo) { continue }
      var failure = Failure.dead
      switch unit {
      case 96:
        let close = units.findOpen(96, i, hi, from: lo)
        if close > i && close < hi {
          i = close + 1
          span(Span(start: start, end: i, kind: .code))
          continue
        }
        failure = close == hi ? .open : .deadButHeals
      case 91:
        if bracket < i { bracket = units.findOpen(93, i, hi, from: lo) }
        if bracket + 1 >= hi {
          failure = .open
        } else if units[bracket + 1] == 40 {
          if paren < bracket + 2 { paren = units.findOpen(41, bracket + 2, hi, from: lo) }
          if paren == hi {
            failure = .open
          } else if bracket > i && paren > bracket + 2 {
            i = paren + 1
            span(Span(start: start, end: i, kind: .link, bracket: bracket))
            continue
          }
        }
      case 42:
        if i == hi {
          failure = .open
        } else if units[i] == 42 {
          let close = units.findOpen(42, i + 1, hi, from: lo)
          if close == i + 1 && close < hi {
            failure = .deadButHeals
          } else if close + 1 >= hi {
            failure = .open
          } else if units[close + 1] == 42 {
            i = close + 2
            span(Span(start: start, end: i, kind: .bold))
            continue
          } else if !isJSTrimWhitespace(units[i + 1]) {
            failure = .deadButHeals
          }
        } else if !isJSTrimWhitespace(units[i]) {
          let close = units.findOpen(42, i, hi, from: lo)
          if close < hi {
            i = close + 1
            span(Span(start: start, end: i, kind: .italic))
            continue
          }
          failure = .open
        }
      case 36:
        guard i < hi, units[i] == 36 else { continue }
        let close = noDollars ? hi : findDollars(i + 1, hi, from: lo)
        noDollars = close == hi
        if close > i + 1 && close < hi {
          i = close + 2
          span(Span(start: start, end: i, kind: .math))
          continue
        }
        failure = close == hi ? .openMath : .dead
      default:
        // The scan consumes a backslash with the unit after it, so this one is never escaped.
        guard i < hi else { continue }
        i += 1
        guard units[start + 1] == 40 || units[start + 1] == 91 else { continue }
        let isInline = units[start + 1] == 40
        let close = (isInline ? noParen : noBracket) ? hi : findBackslash(isInline ? 41 : 93, i, hi)
        if isInline { noParen = close == hi } else { noBracket = close == hi }
        if close > i && close < hi {
          i = close + 2
          span(Span(start: start, end: i, kind: .math))
          continue
        }
        failure = close == hi ? .openMath : .dead
      }
      if failed(start, failure) { return }
    }
  }

  private func findDollars(_ start: Int, _ hi: Int, from lo: Int) -> Int {
    var i = units.findOpen(36, start, hi, from: lo)
    while i < hi {
      if i + 1 < hi && units[i + 1] == 36 { return i }
      i = units.findOpen(36, i + 1, hi, from: lo)
    }
    return hi
  }

  /// An unescaped backslash with `unit` after it. `start` follows an opener, so it is not escaped.
  private func findBackslash(_ unit: UInt16, _ start: Int, _ hi: Int) -> Int {
    var i = units.find(92, start, hi)
    while i + 1 < hi {
      if units[i + 1] == unit { return i }
      i = units.find(92, i + 2, hi)
    }
    return hi
  }

  private func hasMarker(_ lo: Int, _ hi: Int) -> Bool {
    for i in lo..<hi {
      let unit = units[i]
      if unit == 42 || unit == 91 || unit == 96 || (math && (unit == 36 || unit == 92)) { return true }
    }
    return false
  }

  func runs(_ range: Range<Int>, streaming: Bool) -> [AnswerRun] {
    runs(range.lowerBound, range.upperBound, streaming: streaming, continues: false).runs
  }

  struct Reading {
    var runs: [AnswerRun]
    /// The first run is ordinary text, which joins ordinary text before it.
    var opensWithText = false
    /// Ordinary text after the range only makes the last run longer.
    var endsOpen = false
  }

  /// `continues`: runs exist before this range, so an empty result is valid.
  func runs(_ lo: Int, _ hi: Int, streaming: Bool, continues: Bool) -> Reading {
    guard hasMarker(lo, hi) else {
      if continues && lo == hi { return Reading(runs: []) }
      return Reading(runs: [AnswerRun(text: units.string(lo, hi))], opensWithText: true)
    }
    var out = Output(last: lo)
    var endsOpen = false
    if !streaming {
      scan(lo, hi, failed: { _, _ in false }, span: { add($0, to: &out) })
      if out.last < hi { out.runs.append(AnswerRun(text: units.string(out.last, hi))) }
    } else {
      let body = beforeOpenFormula(lo, hi)
      if body > lo { endsOpen = heal(lo, body, isEnd: body == hi, into: &out) }
      if body < hi {
        if out.runs.isEmpty { out.opensWithMath = true }
        out.runs.append(AnswerRun(text: units.string(body, hi)))
        endsOpen = true
      }
    }
    if out.runs.isEmpty && !continues { out.runs.append(AnswerRun(text: "")) }
    let opensWithText = !out.opensWithMath && out.runs.first.map(isPlain) == true
    return Reading(runs: out.runs, opensWithText: opensWithText, endsOpen: endsOpen)
  }

  /// An open formula hides every marker after it: from here the text is one raw run.
  private func beforeOpenFormula(_ lo: Int, _ hi: Int) -> Int {
    var body = hi
    if math {
      scan(lo, hi, failed: { at, why in
        if why == .openMath { body = at }
        return why == .openMath
      }, span: { _ in })
    }
    return body
  }

  private struct Output {
    var runs: [AnswerRun] = []
    var last: Int
    var opensWithMath = false
  }

  private func add(_ span: Span, to out: inout Output) {
    if span.start > out.last { out.runs.append(AnswerRun(text: units.string(out.last, span.start))) }
    if span.kind == .math && out.runs.isEmpty { out.opensWithMath = true }
    out.runs.append(run(span))
    out.last = span.end
  }

  private func isPlain(_ run: AnswerRun) -> Bool {
    !run.bold && !run.italic && !run.code && !run.link && run.ref == nil
  }

  private func run(_ span: Span) -> AnswerRun {
    switch span.kind {
    case .code: return AnswerRun(text: units.string(span.start + 1, span.end - 1), code: true)
    case .bold: return AnswerRun(text: units.string(span.start + 2, span.end - 2), bold: true)
    case .italic: return AnswerRun(text: units.string(span.start + 1, span.end - 1), italic: true)
    case .math: return AnswerRun(text: units.string(span.start, span.end))
    case .link:
      let label = units.string(span.start + 1, span.bracket)
      let target = span.bracket + 2..<span.end - 1
      if units.hasPrefix("ref:", at: target.lowerBound, target.upperBound) {
        let ref = units.trimmed(target.lowerBound + 4, target.upperBound)
        if !ref.isEmpty { return AnswerRun(text: label, ref: units.string(ref)) }
      }
      return AnswerRun(text: label, link: true, href: units.string(target))
    }
  }

  /// Runs of a text that is still arriving: an opener without its closer already has its style.
  /// Returns true when the last run reaches the end.
  private func heal(_ lo: Int, _ end: Int, isEnd: Bool, into out: inout Output) -> Bool {
    let hi = beforePendingDestination(lo, end)
    var final: Span?
    scan(lo, hi, failed: { _, _ in false }, span: { span in
      add(span, to: &out)
      final = span
    })
    // `**bold*` waits for its last star: the scan sees a star and an italic span.
    if isEnd, let span = final, span.end == hi, span.kind == .italic, span.start > lo, units[span.start - 1] == 42,
      !units.isEscaped(span.start - 1, from: lo), !units.isEscaped(hi - 1, from: lo), out.runs.count >= 2,
      isPlain(out.runs[out.runs.count - 2])
    {
      let text = out.runs.removeLast().text
      out.runs[out.runs.count - 1].text.removeLast(utf8Bytes: 1)
      if out.runs[out.runs.count - 1].text.isEmpty { out.runs.removeLast() }
      out.runs.append(AnswerRun(text: text, bold: true))
    }
    let last = out.last
    guard last < hi else { return false }
    guard let opener = healOpener(last, hi) else {
      out.runs.append(AnswerRun(text: pendingLabel(last, hi)))
      return hi == end && labelStaysOpen(last, hi)
    }
    if opener.at > last { out.runs.append(AnswerRun(text: pendingLabel(last, opener.at))) }
    var run = AnswerRun(text: "")
    var start = opener.at + 1
    var stop = hi
    switch opener.kind {
    case .code:
      if start == hi { return false }
      out.runs.append(AnswerRun(text: units.string(start, hi), code: true))
      return hi == end
    case .bold:
      run.bold = true
      start += 1
      while stop > start && units[stop - 1] == 42 && !units.isEscaped(stop - 1, from: last) { stop -= 1 }
    default: run.italic = true
    }
    if units.trimmed(start, stop).isEmpty { return false }
    run.text = pendingLabel(start, stop)
    out.runs.append(run)
    return hi == end && labelStaysOpen(start, stop)
  }

  private func healOpener(_ lo: Int, _ hi: Int) -> (at: Int, kind: Kind)? {
    var code = -1
    var bold = -1
    var italic = -1
    for i in lo..<hi where units[i] == 42 || units[i] == 96 {
      if units.isEscaped(i, from: lo) { continue }
      if units[i] == 96 {
        code = code == -1 ? i : -1
        continue
      }
      let next = i + 1 < hi ? units[i + 1] : 0
      if bold == -1 && next == 42 && !(i + 2 < hi && isJSTrimWhitespace(units[i + 2])) { bold = i }
      if italic == -1 && next != 42 && !isJSTrimWhitespace(next) && !isHealWord(before: i, from: lo) { italic = i }
    }
    let found = [(code, Kind.code), (bold, .bold), (italic, .italic)].filter { $0.0 != -1 }
    return found.min(by: { $0.0 < $1.0 }).map { (at: $0.0, kind: $0.1) }
  }

  /// `[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d*]` on the scalar before `at`. Marks and emoji belong to the word before them.
  private func isHealWord(before at: Int, from lo: Int) -> Bool {
    guard at > lo else { return false }
    var value = UInt32(units[at - 1])
    if value < 0x80 {
      return isWordByte(units[at - 1]) || value == 42 || value == 94 || value == 96
    }
    if isLowSurrogate(units[at - 1]) && at - 2 >= lo && isHighSurrogate(units[at - 2]) {
      value = 0x10000 + (UInt32(units[at - 2] & 0x3FF) << 10 | UInt32(units[at - 1] & 0x3FF))
    }
    guard let scalar = Unicode.Scalar(value) else { return false }
    switch scalar.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
      .nonspacingMark, .spacingMark, .enclosingMark, .decimalNumber, .letterNumber, .otherNumber,
      .otherSymbol, .modifierSymbol:
      return true
    default: return value == 0x200D
    }
  }

  /// The earliest label whose `]` or destination can still arrive. One pass, however many brackets there are.
  private func pendingLink(_ lo: Int, _ hi: Int) -> (start: Int, end: Int)? {
    var lastClose = hi - 1
    while lastClose >= lo && (units[lastClose] != 41 || units.isEscaped(lastClose, from: lo)) { lastClose -= 1 }
    var start = -1
    for i in lo..<hi where units[i] == 91 || units[i] == 93 {
      if units.isEscaped(i, from: lo) { continue }
      if units[i] == 91 {
        start = i
      } else if start >= 0 {
        if i == hi - 1 || (i > lastClose && units[i + 1] == 40) { return (start, i) }
        start = -1
      }
    }
    return start >= 0 ? (start, hi) : nil
  }

  private func hasOddBackticks(_ lo: Int, _ hi: Int, from start: Int) -> Bool {
    var odd = false
    var i = units.findOpen(96, start, hi, from: lo)
    while i < hi {
      odd.toggle()
      i = units.findOpen(96, i + 1, hi, from: lo)
    }
    return odd
  }

  /// Hides a destination that is still arriving. Returns the new end.
  private func beforePendingDestination(_ lo: Int, _ hi: Int) -> Int {
    guard let pending = pendingLink(lo, hi), pending.end + 1 < hi, units[pending.end + 1] == 40 else { return hi }
    let prefix = pending.start
    if units.find(96, lo, prefix) < prefix || math {
      var inside = false
      scan(lo, hi, failed: { at, _ in at >= prefix }, span: { span in
        if (span.kind == .code || span.kind == .math) && span.start < prefix && prefix < span.end { inside = true }
      })
      if inside { return hi }
      var last = lo
      scan(lo, prefix, failed: { _, _ in false }, span: { last = $0.end })
      if hasOddBackticks(lo, prefix, from: last) { return hi }
    }
    return pending.end + 1
  }

  /// The text without the `[` of a label that is still open, and without its destination.
  private func pendingLabel(_ lo: Int, _ hi: Int) -> String {
    guard let pending = hiddenLink(lo, hi) else { return units.string(lo, hi) }
    return units.string(lo, pending.start) + units.string(pending.start + 1, pending.end)
  }

  private func hiddenLink(_ lo: Int, _ hi: Int) -> (start: Int, end: Int)? {
    units.find(91, lo, hi) < hi && !hasOddBackticks(lo, hi, from: lo) ? pendingLink(lo, hi) : nil
  }

  /// Text after `hi` goes into the last run, not into a destination that `pendingLabel` hides.
  private func labelStaysOpen(_ lo: Int, _ hi: Int) -> Bool { hiddenLink(lo, hi).map({ $0.end == hi }) ?? true }

  /// What no later text can change in a paragraph that is still arriving.
  struct Decided {
    /// Closed runs, with the text between them.
    var runs = 0
    /// End of the last closed span.
    var last: Int
    /// End of the ordinary text after it that is final.
    var end: Int
  }

  /// The full parse is the judge of this rule: a prefix is decided only when no opener in it is open,
  /// and none is left that the healing of the tail would read. Two units stay back, because
  /// a marker looks at the scalar before it, and a pair of backslashes is never cut.
  func decided(_ lo: Int, _ end: Int, afterText: Bool) -> Decided {
    var found = Decided(last: lo, end: lo)
    let hi = beforeOpenFormula(lo, end)
    let bracket = openBracket(lo, hi)
    var blocker = bracket
    var stopped = false
    scan(lo, hi, failed: { at, why in
      if stopped || at > bracket { return true }
      if why != .dead && at < blocker { blocker = at }
      return why == .open || why == .openMath
    }, span: { span in
      if stopped { return }
      if span.end > bracket {
        blocker = min(blocker, span.start)
        stopped = true
        return
      }
      let text = span.start > found.last || (found.runs == 0 && afterText)
      found.runs += text ? 2 : 1
      found.last = span.end
      blocker = bracket
    })
    if blocker == found.last {
      found.end = blocker
      return found
    }
    found.end = max(found.last, blocker - 2)
    // Two backslashes are final. A third one can escape the unit after it, so it stays.
    var slashes = found.end
    while slashes > found.last && units[slashes - 1] == 92 { slashes -= 1 }
    found.end -= (found.end - slashes) & 1
    if found.end > found.last && isLowSurrogate(units[found.end]) { found.end -= 1 }
    // The healing reads the text before an opener as if it ended there, so a label is never cut either.
    found.end = openBracket(found.last, found.end)
    return found
  }

  /// The first `[` that `pendingLink` can still find in a longer text, also inside a closed span, or `hi`.
  private func openBracket(_ lo: Int, _ hi: Int) -> Int {
    var start = -1
    var waiting = -1
    for i in lo..<hi {
      let unit = units[i]
      guard unit == 91 || unit == 93 || unit == 41, !units.isEscaped(i, from: lo) else { continue }
      if unit == 91 {
        start = i
      } else if unit == 41 {
        waiting = -1
      } else if start >= 0 {
        if waiting < 0 && (i + 1 == hi || units[i + 1] == 40) { waiting = start }
        start = -1
      }
    }
    return waiting >= 0 ? waiting : (start >= 0 ? start : hi)
  }
}

extension String {
  mutating func removeLast(utf8Bytes count: Int) {
    removeSubrange(utf8.index(endIndex, offsetBy: -count)..<endIndex)
  }
}

// MARK: - Blocks

/// Text of a node that is final, in the two units that Swift needs.
struct Kept: Sendable {
  var units = 0
  var bytes = 0

  fileprivate mutating func add(_ source: AnswerUnits, _ range: Range<Int>) {
    units += range.count
    for at in range { bytes += source.utf8Width(at) }
  }
}

/// Where a parse starts again, and what the open block already has.
struct Resume: Sendable {
  enum Context: Sendable {
    case none
    /// At a row; the table has `keep` rows before it.
    case rows(keep: Int)
    /// At an item; the list has `keep` items before it.
    case items(ordered: Bool, keep: Int)
    case prose(Prose)
    case fence(Fence)
  }
  var offset = 0
  /// Index of the first node that the parse can change.
  var node = 0
  var context = Context.none
}

/// An open paragraph or quote. Its lines are one text, joined with spaces.
struct Prose: Sendable {
  let quote: Bool
  let start: Int
  let indent: Int
  /// Joined text after the part that is final.
  var tail: [UInt16] = []
  /// Runs that are final, and the final part of the ordinary run after them.
  var runs = 0
  var text = Kept()
  /// Where the source goes on: after the last text of a line, or at the start of the next one.
  var at: Int
  var lineStart: Int
  var insideLine = false
  /// The current line, or the last complete one, has a pipe: a separator line after it makes it a table header.
  var pipe = false
  var firstLine = true
  var open: OpenRun?

  /// The last run, when an opener before it has no closer: ordinary text goes there without a scan of `tail`.
  struct OpenRun: Sendable {
    let index: Int
    var text: Kept
  }
}

/// An open fence or formula block.
struct Fence: Sendable {
  enum Kind: Sendable { case code, math, chart, options, insights, tools, context, custom }
  let kind: Kind
  let width: Int
  /// The language of the text form. The built-in tag for a structured fence.
  let lang: String?
  /// The first word after the backticks, as written.
  let tag: String
  /// The text after the backticks, only in a document.
  let info: String?
  let start: Int
  let indent: Int
  let body: Int
  /// Where the source goes on: the start of a line, or a point inside a line that cannot close the fence.
  var at: Int
  var insideLine = false
  /// Source offset where the final part of the text form ends.
  var textEnd: Int
  var text = Kept()
  /// The node shows the text form now.
  var showsText = false

  /// Nil until the first text of an `insights` body: it can be lines or JSON.
  var isJSON: Bool?
  var json = JSONProgress()
  var jsonBlock: AnswerBlock?

  var hasText = false
  var options: [AnswerOption] = []
  var recommended = false
  var insights: [AnswerInsight] = []
  var tools: [AnswerToolRun] = []
  var refs: [String] = []
  var dropped = 0

  /// Its lines are entries. The other kinds have one body text.
  var hasEntries: Bool {
    switch kind {
    case .options, .tools, .context: return true
    case .insights: return isJSON != true
    default: return false
    }
  }
}

/// Finds the end of a JSON value without a parse, so an open chart is parsed once and not for each update.
struct JSONProgress: Sendable {
  private var depth = 0
  private var string = false
  private var escaped = false
  private var complete = false
  /// It can never be JSON again, for example because more text follows a complete value.
  private var failed = false
  var isComplete: Bool { complete && !failed }

  mutating func fail() { failed = true }

  mutating func read(_ units: AnswerUnits, _ start: Int, _ end: Int, anySpace: Bool) {
    for i in start..<end {
      if failed { return }
      let unit = units[i]
      if string {
        if escaped { escaped = false } else if unit == 92 { escaped = true } else if unit == 34 { string = false }
        continue
      }
      switch unit {
      case 9, 10, 13, 32: continue
      case _ where complete || depth == 0 && unit != 123 && unit != 91:
        failed = !(anySpace && isJSTrimWhitespace(unit))
      case 34: string = true
      case 123, 91: depth += 1
      case 125, 93:
        depth -= 1
        complete = depth == 0
      default: continue
      }
    }
  }
}

/// A context ID on a line without a newline. It is judged once, also when the line gets its newline later.
struct JudgedLine: Sendable {
  let start: Int
  let id: String
  let isAccepted: Bool
}

/// The answer of the host for a custom fence whose closing line has no newline. It is asked once for the same body.
struct JudgedFence: Sendable {
  let start: Int
  let bodyEnd: Int
  let block: AnswerBlock?
}

/// One block of a parse. A block that continues an open node has only its new part.
struct Draft {
  enum Content {
    case block(AnswerBlock)
    case rows(keep: Int, [[[AnswerRun]]])
    case items(keep: Int, [[AnswerRun]])
    /// `text` units of run number `keep` are final. The first new run goes on with them when `joins`.
    case runs(keep: Int, text: Kept, [AnswerRun], joins: Bool)
    case text(Kept, String)
  }
  var start: Int
  var content: Content
  var indent = 0
  var marks: [AnswerItemMark] = []
  var info: String?
  var dropped = 0
}

/// A place where every block before it is final, so a parse can start there.
struct Boundary: Sendable {
  var offset = 0
  /// Number of nodes before it.
  var nodes = 0
  /// The text up to here proves it: the end of the line that started the next block.
  var proof = 0
  var withheld = 0
}

/// The one grammar for a whole answer and for the open end of a document.
struct BlockReader {
  struct Line {
    var start: Int
    /// The text without white space at both ends.
    var lo: Int
    var hi: Int
    /// The end of the source line without its CR or LF.
    var end: Int
    var next: Int
    /// The line has its LF.
    var complete: Bool
    var isBlank: Bool { lo == hi }
  }

  private enum LineKind {
    case fence(width: Int)
    case math
    case divider
    case quote(text: Int)
    case item(ordered: Bool, text: Int)
    case heading
    case text
  }

  private struct OpenList {
    var ordered: Bool
    var keep: Int
    var start: Int
    var items: [Range<Int>] = []
    var marks: [AnswerItemMark] = []
    var lastItem = 0
  }

  private let units: AnswerUnits
  private let end: Int
  private let streaming: Bool
  private let accept: (String) -> Bool
  var legacyFences = false

  /// The grammar of `AnswerDocument`: formulas, readable rejected fences, counts, boundaries.
  private var document = false
  private var customFences: [String: @Sendable (String, String) -> AnswerBlock?] = [:]
  private var firstNode = 0
  private(set) var boundaries: [Boundary] = []
  private var lastBoundary = Boundary()
  private(set) var withheld = 0
  private(set) var judged: JudgedLine?
  private(set) var judgedFence: JudgedFence?

  private(set) var drafts: [Draft] = []
  private var list: OpenList?
  /// The line before the one that the reader looks at now is in a paragraph.
  private var afterParagraph = false

  /// Where the next parse can start, whatever arrives.
  private(set) var safe = Resume()
  /// A shorter restart.
  private(set) var fast: Resume?
  /// Another open block is before `fast`: a pipe or a line break in the rest of its line can change that block.
  private(set) var fastIsGuarded = false

  /// Ends the parse at the first boundary with this property. Set for a rewrite only.
  var stopsAt: ((Int) -> Bool)?
  private(set) var isStopped = false

  init(_ units: AnswerUnits, end: Int, streaming: Bool, accept: @escaping (String) -> Bool) {
    self.units = units
    self.end = end
    self.streaming = streaming
    self.accept = accept
  }

  init(
    _ units: AnswerUnits, end: Int, streaming: Bool, options: AnswerDocumentOptions,
    after boundary: Boundary, withheld: Int, judged: JudgedLine?, judgedFence: JudgedFence?, safe: Resume
  ) {
    self.init(units, end: end, streaming: streaming, accept: options.acceptReference)
    customFences = options.customFences
    document = true
    lastBoundary = boundary
    self.withheld = withheld
    self.judged = judged
    self.judgedFence = judgedFence
    self.safe = safe
  }

  /// Later text can still change what the last line means.
  private var provisional: Bool { document && streaming }
  private var node: Int { firstNode + drafts.count }

  /// Returns false when the new text changes a block before `resume`. Nothing was reported then: read from `safe`.
  mutating func read(from resume: Resume) -> Bool {
    firstNode = resume.node
    var at = resume.offset
    switch resume.context {
    case .none: break
    case .rows(let keep):
      let table = readRows(at, keep: keep)
      drafts.append(Draft(start: -1, content: .rows(keep: keep, table.rows)))
      at = table.next
    case .items(let ordered, let keep):
      list = OpenList(ordered: ordered, keep: keep, start: -1)
    case .prose(let prose):
      guard let next = readProse(prose, fresh: false) else { return false }
      at = next
    case .fence(let fence): at = readFence(fence, fresh: false)
    }
    while at <= end && !isStopped {
      let line = self.line(at)
      let joinsParagraph = afterParagraph
      afterParagraph = false
      if line.isBlank {
        flushList(open: !line.complete)
        if line.complete { settle(line.next, proof: line.next) }
        at = line.next
        continue
      }
      let kind = self.kind(line)
      switch kind {
      case .fence, .math:
        flushList()
        if line.complete { settle(line.start, proof: line.next) }
        if isStopped { return true }
        at = readFence(openFence(line, kind), fresh: true)
        continue
      default: break
      }
      let hasPipe = units.find(124, line.lo, line.hi) < line.hi
      if hasPipe && line.complete {
        let separator = self.line(line.next)
        if isSeparator(separator) {
          // A separator that is still open can turn back into text. This line then joins the paragraph or list before it.
          var joins = false
          if case .text = kind { joins = joinsParagraph }
          if case .item(let ordered, _) = kind { joins = list?.ordered == ordered }
          flushList()
          if !joins { settle(line.start, proof: line.next) }
          if separator.complete { settle(line.start, proof: separator.next) }
          if isStopped { return true }
          at = readTable(line, separator)
          continue
        }
      }
      switch kind {
      case .divider:
        flushList()
        if line.complete { settle(line.start, proof: line.next) }
        if isStopped { return true }
        drafts.append(Draft(start: line.start, content: .block(.divider), indent: indent(line)))
        if line.complete { settle(line.next, proof: line.next) }
        at = line.next
      case .item(let ordered, let text):
        if list?.ordered != ordered {
          flushList()
          startLine(line)
          if isStopped { return true }
          list = OpenList(ordered: ordered, keep: 0, start: line.start)
        }
        list?.items.append(text..<line.hi)
        list?.lastItem = line.start
        if document {
          let mark = mark(line, ordered: ordered)
          list?.marks.append(mark)
        }
        at = line.next
      case .heading:
        flushList()
        startLine(line)
        if isStopped { return true }
        if let heading = heading(units, line.lo, line.hi, streaming: false) {
          drafts.append(Draft(start: line.start, content: .block(heading), indent: indent(line)))
        }
        if line.complete && !hasPipe { settle(line.next, proof: line.next) }
        at = line.next
      default:
        flushList()
        let quote = if case .quote = kind { true } else { false }
        let prose = Prose(
          quote: quote, start: line.start, indent: indent(line), at: line.start, lineStart: line.start)
        at = readProse(prose, fresh: true) ?? end + 1
      }
    }
    flushList(open: true)
    return true
  }

  // MARK: Lines

  private func line(_ start: Int) -> Line {
    let feed = units.find(10, start, end)
    let complete = feed < end
    let last = complete && feed > start && units[feed - 1] == 13 ? feed - 1 : feed
    let text = units.trimmed(start, last)
    return Line(start: start, lo: text.lowerBound, hi: text.upperBound, end: last, next: feed + 1, complete: complete)
  }

  private func kind(_ line: Line) -> LineKind {
    let (lo, hi) = (line.lo, line.hi)
    let first = units[lo]
    switch first {
    case 96:
      if let width = fenceWidth(lo, hi) { return .fence(width: width) }
    case 36, 92:
      if document && line.complete && (units.equals("$$", lo, hi) || units.equals("\\[", lo, hi)) { return .math }
    case 45, 42, 95, 0x2022:
      if first != 0x2022 && isDivider(lo, hi) { return .divider }
      if first != 95, let text = itemText(lo + 1, hi) { return .item(ordered: false, text: text) }
      // The next character can end a bold line or go on with it, so it waits for its newline.
      if first == 42 && !(provisional && !line.complete) && boldEnd(units, lo, hi) != nil { return .heading }
    case 62:
      let text = lo + 1 < hi && isJSTrimWhitespace(units[lo + 1]) ? lo + 2 : lo + 1
      if !units.hasLineBreak(text, hi) { return .quote(text: text) }
    case 48...57:
      var i = lo + 1
      while i < hi && isDigit(units[i]) { i += 1 }
      if i < hi, units[i] == 46 || units[i] == 41, let text = itemText(i + 1, hi) {
        return .item(ordered: true, text: text)
      }
    case 35:
      if headingText(units, lo, hi) != nil { return .heading }
    default: break
    }
    return .text
  }

  private func itemText(_ start: Int, _ hi: Int) -> Int? {
    guard start < hi, isJSTrimWhitespace(units[start]) else { return nil }
    var text = start
    while isJSTrimWhitespace(units[text]) { text += 1 }
    return units.hasLineBreak(text, hi) ? nil : text
  }

  /// `^([-*_])( *\1){2,}$`
  private func isDivider(_ lo: Int, _ hi: Int) -> Bool {
    var count = 0
    for i in lo..<hi {
      if units[i] == units[lo] { count += 1 } else if units[i] != 32 { return false }
    }
    return count >= 3
  }

  private func fenceWidth(_ lo: Int, _ hi: Int) -> Int? {
    if legacyFences { return units.hasPrefix("```", at: lo, hi) ? 3 : nil }
    return units.fenceWidth(lo, hi)
  }

  private func isSeparator(_ line: Line) -> Bool { units.isTableSeparator(line.lo, line.hi) }

  /// More text can make this last line start another block, or make it a table separator.
  private func isUndecided(_ line: Line, afterPipe: Bool) -> Bool {
    let (lo, hi) = (line.lo, line.hi)
    if line.complete { return false }
    if afterPipe && (lo..<hi).allSatisfy({ isSeparatorUnit(units[$0]) }) { return true }
    switch units[lo] {
    case 35: return hi - lo <= 3 && (lo..<hi).allSatisfy { units[$0] == 35 }
    case 36: return units.equals("$", lo, hi) || units.equals("$$", lo, hi)
    case 92: return units.equals("\\", lo, hi) || units.equals("\\[", lo, hi)
    case 96: return hi - lo <= 2 && units[hi - 1] == 96
    case 45, 42, 95: return (lo..<hi).allSatisfy { units[$0] == units[lo] || units[$0] == 32 }
    case 0x2022: return hi - lo == 1
    case 48...57:
      var i = lo
      while i < hi && isDigit(units[i]) { i += 1 }
      return i == hi || (i == hi - 1 && (units[i] == 46 || units[i] == 41))
    default: return false
    }
  }

  private func isSeparatorUnit(_ unit: UInt16) -> Bool { unit == 45 || unit == 124 || unit == 58 || isJSTrimWhitespace(unit) }

  /// Columns of white space before the text. A tab goes to the next multiple of 4.
  private func indent(_ line: Line) -> Int {
    guard document else { return 0 }
    var columns = 0
    for i in line.start..<line.lo { columns = units[i] == 9 ? (columns / 4 + 1) * 4 : columns + 1 }
    return columns
  }

  private func mark(_ line: Line, ordered: Bool) -> AnswerItemMark {
    var number: Int?
    if ordered {
      let digitsEnd: Int = (line.lo..<line.hi).first(where: { !isDigit(units[$0]) }) ?? line.hi
      let digits = units.string(line.lo, digitsEnd)
      number = digits.utf8.count <= 9 ? Int(digits) : nil
    }
    return AnswerItemMark(indent: indent(line), number: number)
  }

  // MARK: Boundaries

  private mutating func settle(_ offset: Int, proof: Int) {
    guard document, offset > lastBoundary.offset else { return }
    lastBoundary = Boundary(offset: offset, nodes: node, proof: proof, withheld: withheld)
    boundaries.append(lastBoundary)
    safe = Resume(offset: offset, node: node)
    fast = nil
    if let stopsAt, stopsAt(offset) { isStopped = true }
  }

  /// A list or heading starts here. Its first line ends every block before it, once the line is complete.
  private mutating func startLine(_ line: Line) {
    if line.complete {
      settle(line.start, proof: line.next)
    } else if provisional && node > lastBoundary.nodes {
      fast = Resume(offset: line.start, node: node)
      fastIsGuarded = true
    }
  }

  // MARK: Tables and lists

  private mutating func readTable(_ line: Line, _ separator: Line) -> Int {
    let header = cells(line, healLast: false)
    let table = readRows(separator.next, keep: 0, separatorIsComplete: separator.complete)
    drafts.append(Draft(start: line.start, content: .block(.table(header: header, rows: table.rows)), indent: indent(line)))
    return table.next
  }

  /// Every line with a pipe is a row. Reports where the last row starts, before the draft of the table is added.
  private mutating func readRows(
    _ start: Int, keep: Int, separatorIsComplete: Bool = true
  ) -> (rows: [[[AnswerRun]]], next: Int) {
    var rows: [[[AnswerRun]]] = []
    var last = start
    var at = start
    while at <= end {
      let line = self.line(at)
      if units.find(124, line.lo, line.hi) == line.hi { break }
      rows.append(cells(line, healLast: units[line.hi - 1] != 124 && isTail(line)))
      last = at
      at = line.next
    }
    if separatorIsComplete && node == lastBoundary.nodes {
      safe = Resume(offset: last, node: node, context: .rows(keep: keep + max(0, rows.count - 1)))
    }
    return (rows, at)
  }

  /// The last line with text in an answer that is still arriving.
  private func isTail(_ line: Line) -> Bool {
    guard streaming else { return false }
    var i = line.next
    while i < end && units[i] != 10 && isJSTrimWhitespace(units[i]) { i += 1 }
    return i >= end
  }

  private func cells(_ line: Line, healLast: Bool) -> [[AnswerRun]] {
    let inline = InlineReader(units: units, math: document)
    var start = units[line.lo] == 124 ? line.lo + 1 : line.lo
    let stop = max(start, units[line.hi - 1] == 124 ? line.hi - 1 : line.hi)
    var cells: [[AnswerRun]] = []
    while true {
      let next = units.find(124, start, stop)
      cells.append(inline.runs(units.trimmed(start, next), streaming: healLast && next == stop))
      if next == stop { return cells }
      start = next + 1
    }
  }

  private mutating func flushList(open: Bool = false) {
    guard let list else { return }
    self.list = nil
    let inline = InlineReader(units: units, math: document)
    let last = list.items.count - 1
    let items = list.items.enumerated().map { inline.runs($1, streaming: open && streaming && $0 == last) }
    if node == lastBoundary.nodes && list.keep + last > 0 && last >= 0 {
      let context = Resume.Context.items(ordered: list.ordered, keep: list.keep + last)
      safe = Resume(offset: list.lastItem, node: node, context: context)
    }
    let content = list.keep > 0 ? Draft.Content.items(keep: list.keep, items) : .block(.list(ordered: list.ordered, items: items))
    drafts.append(Draft(start: list.start, content: content, marks: list.marks))
  }

  // MARK: Paragraphs and quotes

  /// Reads lines until another block starts. Returns nil when the new text changes what the block was.
  private mutating func readProse(_ from: Prose, fresh: Bool) -> Int? {
    var prose = from
    var at = prose.at
    if prose.insideLine {
      let feed = units.find(10, at, end)
      let text = units.trimmed(at, feed)
      if !text.isEmpty {
        if prose.quote && units.hasLineBreak(at, text.upperBound) { return nil }
        prose.tail.append(contentsOf: units[at..<text.upperBound])
        if !prose.quote || prose.firstLine, units.find(124, at, text.upperBound) < text.upperBound { prose.pipe = true }
        prose.at = text.upperBound
      }
      if feed == end, provisional, let open = prose.open, !(at..<text.upperBound).contains(where: { isInlineUnit(units[$0]) }) {
        let added = text.isEmpty ? at..<at : at..<text.upperBound
        prose.open?.text.add(units, added)
        fast = Resume(offset: prose.at, node: node, context: .prose(prose))
        fastIsGuarded = node > lastBoundary.nodes
        let more = [AnswerRun(text: units.string(added))]
        let content = Draft.Content.runs(keep: open.index, text: open.text, more, joins: true)
        drafts.append(Draft(start: prose.start, content: content, indent: prose.indent))
        return end + 1
      }
      prose.open = nil
      let whole = units.trimmed(prose.lineStart, feed)
      if feed == end && provisional {
        flushProse(prose, from, fresh: fresh, saved: prose)
        return end + 1
      }
      if !prose.quote && boldEnd(units, whole.lowerBound, whole.upperBound) != nil { return nil }
      if feed == end {
        flushProse(prose, from, fresh: fresh, saved: nil)
        return end + 1
      }
      if prose.firstLine { settle(prose.start, proof: feed + 1) }
      prose.firstLine = false
      prose.insideLine = false
      at = feed + 1
      prose.at = at
    }
    while true {
      let line = self.line(at)
      if line.isBlank {
        if line.complete { break }
        prose.at = line.start
        flushProse(prose, from, fresh: fresh, saved: prose)
        return end + 1
      }
      if prose.pipe && isSeparator(line) { return nil }
      let text: Int
      let pipe = units.find(124, line.lo, line.hi) < line.hi
      if prose.quote {
        guard case .quote(let start) = kind(line) else { break }
        text = start
      } else {
        guard case .text = kind(line) else {
          afterParagraph = true
          break
        }
        if pipe && line.complete && isSeparator(self.line(line.next)) {
          afterParagraph = true
          break
        }
        text = line.lo
      }
      let isFirst = prose.firstLine
      if isFirst && line.complete { settle(prose.start, proof: line.next) }
      if isStopped { return line.start }
      let undecided = prose.quote ? !line.complete && line.hi - line.lo == 1 : isUndecided(line, afterPipe: prose.pipe)
      let before = undecided ? prose : nil
      if prose.hasText { prose.tail.append(32) }
      prose.add(units, text, line.hi)
      prose.pipe = pipe && (!prose.quote || isFirst)
      prose.lineStart = line.start
      if !line.complete {
        prose.insideLine = true
        prose.at = line.hi
        flushProse(prose, from, fresh: fresh, saved: before ?? prose)
        return end + 1
      }
      prose.firstLine = false
      at = line.next
      prose.at = at
    }
    flushProse(prose, from, fresh: fresh, saved: nil)
    return at
  }

  /// `saved` is the state for the next parse of a block that is still open.
  private mutating func flushProse(_ prose: Prose, _ from: Prose, fresh: Bool, saved: Prose?) {
    let open = saved != nil
    let math = document
    let continues = from.runs > 0 || from.text.units > 0
    // A bold line waits for its newline before it becomes a heading.
    let canBeBold = !(provisional && prose.insideLine)
    var openRun: Prose.OpenRun?
    let content = prose.tail.withUnsafeBufferPointer { tail -> Draft.Content in
      let hi = tail.trimmedEnd(0, tail.count)
      if fresh && !prose.quote && (canBeBold || boldEnd(tail, 0, hi) == nil),
        let heading = heading(tail, 0, hi, streaming: open && streaming)
      {
        return .block(heading)
      }
      let read = InlineReader(units: tail, math: math).runs(0, hi, streaming: open && streaming, continues: continues)
      if read.endsOpen, prose.insideLine, hi > 256, !isInlineUnit(tail[hi - 1]), let last = read.runs.last {
        let joins = read.opensWithText && from.text.units > 0
        var text = Kept(units: last.text.utf16.count, bytes: last.text.utf8.count)
        if joins && read.runs.count == 1 {
          text.units += from.text.units
          text.bytes += from.text.bytes
        }
        let count = from.runs + (from.text.units > 0 && !joins ? 1 : 0) + read.runs.count
        openRun = Prose.OpenRun(index: count - 1, text: text)
      }
      if fresh { return .block(prose.quote ? .quote(runs: read.runs) : .paragraph(runs: read.runs)) }
      return .runs(keep: from.runs, text: from.text, read.runs, joins: read.opensWithText && from.text.units > 0)
    }
    if provisional, var saved, saved.hasText, !fresh || prose.quote || !saved.canBeHeading {
      saved.commit()
      if saved.insideLine { saved.open = openRun }
      fast = Resume(offset: saved.at, node: node, context: .prose(saved))
      fastIsGuarded = node > lastBoundary.nodes
    }
    drafts.append(Draft(start: prose.start, content: content, indent: prose.indent))
  }

  private func heading(_ text: AnswerUnits, _ lo: Int, _ hi: Int, streaming: Bool) -> AnswerBlock? {
    if let (level, start) = headingText(text, lo, hi) {
      return .heading(
        level: level, runs: InlineReader(units: text, math: document).runs(start..<hi, streaming: streaming))
    }
    guard let close = boldEnd(text, lo, hi) else { return nil }
    return .heading(
      level: 3, runs: [AnswerRun(text: text.string(lo + 2, close) + text.string(close + 2, hi), bold: true)])
  }

  // MARK: Fences

  private func openFence(_ line: Line, _ kind: LineKind) -> Fence {
    guard case .fence(let width) = kind else {
      return Fence(
        kind: .math, width: 0, lang: "math", tag: "", info: nil, start: line.start, indent: indent(line),
        body: line.next, at: line.next, textEnd: line.next)
    }
    let info = units.trimmed(line.lo + width, line.hi)
    let tagEnd: Int = info.first(where: { isJSTrimWhitespace(units[$0]) }) ?? info.upperBound
    let tag = units.string(info.lowerBound, tagEnd)
    var type = Fence.Kind.code
    var lang: String?
    let structured: [(StaticString, Fence.Kind)] = [
      ("chart", .chart), ("options", .options), ("insights", .insights), ("tools", .tools), ("context", .context),
    ]
    if let (name, known) = structured.first(where: { units.equalsIgnoringCase($0.0, info.lowerBound, tagEnd) }) {
      type = known
      lang = "\(name)"
    } else {
      if !tag.isEmpty && customFences[tag] != nil { type = .custom }
      let end: Int = (info.lowerBound..<tagEnd).first(where: { !isLanguageUnit(units[$0]) }) ?? tagEnd
      if end > info.lowerBound { lang = units.string(info.lowerBound, end) }
    }
    let text = document && !info.isEmpty ? units.string(info) : nil
    return Fence(
      kind: type, width: width, lang: lang, tag: tag, info: text, start: line.start, indent: indent(line),
      body: line.next, at: line.next, textEnd: line.next)
  }

  /// The info line, when it says more than the block. A host can return code with another language than the tag.
  private func info(_ fence: Fence, on block: AnswerBlock) -> String? {
    var known = fence.kind == .custom ? fence.tag : fence.lang
    if case .code(_, let lang) = block { known = lang }
    return sameText(fence.info, known) ? nil : fence.info
  }

  private func isLanguageUnit(_ unit: UInt16) -> Bool {
    isWordByte(unit) || unit == 95 || unit == 43 || unit == 35 || unit == 46 || unit == 45
  }

  private func closes(_ fence: Fence, _ line: Line) -> Bool {
    let (lo, hi) = (line.lo, line.hi)
    if fence.kind == .math { return units.equals("$$", lo, hi) || units.equals("\\]", lo, hi) }
    if legacyFences { return units.hasPrefix("```", at: lo, hi) }
    return hi - lo >= fence.width && (lo..<hi).allSatisfy { units[$0] == 96 }
  }

  /// More text can still make this last line close the fence.
  private func mayClose(_ fence: Fence, _ line: Line) -> Bool {
    let (lo, hi) = (line.lo, line.hi)
    if fence.kind == .math {
      return hi == lo || units.equals("$", lo, hi) || units.equals("\\", lo, hi) || closes(fence, line)
    }
    return (lo..<hi).allSatisfy { units[$0] == 96 }
  }

  private mutating func readFence(_ from: Fence, fresh: Bool) -> Int {
    var fence = from
    var at = fence.at
    var saved: Fence?
    var closer: Line?
    if fence.insideLine {
      let feed = units.find(10, at, end)
      fence.addText(units, at, feed < end && feed > at && units[feed - 1] == 13 ? feed - 1 : feed)
      fence.at = feed
      at = feed + 1
      if feed < end {
        fence.insideLine = false
        fence.at = at
      }
    }
    while at <= end {
      let line = self.line(at)
      if !line.complete && provisional && mayClose(fence, line) { saved = fence }
      if closes(fence, line) {
        closer = line
        break
      }
      if fence.kind == .insights && fence.isJSON == nil && !line.isBlank {
        fence.isJSON = units[line.lo] == 91 || units[line.lo] == 123
      }
      if fence.hasEntries {
        if !line.complete { saved = saved ?? fence }
        addEntry(line, to: &fence)
        fence.addText(units, line.start, line.end)
        fence.at = line.next
      } else {
        fence.addText(units, line.start, line.end)
        fence.insideLine = !line.complete
        fence.at = line.complete ? line.next : end
      }
      at = line.next
    }

    var bodyEnd = end
    if let closer {
      bodyEnd = max(fence.body, closer.start - 1)
      if bodyEnd > fence.body && units[bodyEnd - 1] == 13 { bodyEnd -= 1 }
    }
    let isClosed = closer.map { $0.complete || !provisional } == true
    let block = block(of: &fence, bodyEnd: bodyEnd, isClosed: isClosed)
    let showsText = block == nil && fence.kind != .context && (!fence.hasEntries && fence.isJSON == nil || document && fence.hasText)
    if let block {
      var draft = Draft(
        start: from.start, content: .block(block), indent: from.indent, info: info(from, on: block), dropped: fence.dropped)
      // Only a host can make a list here. Its items have no source lines, so they have the indent of the fence.
      if document, case .list(_, let items) = block {
        draft.marks = Array(repeating: AnswerItemMark(indent: from.indent), count: items.count)
        draft.indent = 0
      }
      drafts.append(draft)
    } else if showsText {
      // An invalid chart keeps its last newlines, as in version 0.1.0.
      let text = bodyText(from.showsText ? from.textEnd : from.body, bodyEnd, strip: fence.kind != .chart)
      let code = AnswerBlock.code(text: text, lang: from.lang)
      let content = from.showsText ? Draft.Content.text(from.text, text) : .block(code)
      drafts.append(Draft(start: from.start, content: content, indent: from.indent, info: info(from, on: code)))
    }
    if let closer, closer.complete { settle(closer.next, proof: closer.next) }
    if provisional && !isClosed && from.body <= end {
      var state: Fence = saved ?? fence
      state.showsText = showsText
      for at in from.textEnd..<state.textEnd where !isLineEnd(at, state.textEnd) { state.text.add(units, at..<at + 1) }
      safe = Resume(offset: state.at, node: lastBoundary.nodes, context: .fence(state))
    }
    return closer?.next ?? end + 1
  }

  private mutating func addEntry(_ line: Line, to fence: inout Fence) {
    if line.isBlank && document { return }
    fence.hasText = true
    switch fence.kind {
    case .options:
      guard !line.isBlank else { return }
      guard var option = readOption(units, line.lo..<line.hi) else {
        fence.dropped += 1
        return
      }
      if option.recommended && fence.recommended { option.recommended = false }
      fence.recommended = fence.recommended || option.recommended
      fence.options.append(option)
    case .tools:
      guard !line.isBlank else { return }
      if let tool = readTool(units, line.lo..<line.hi) { fence.tools.append(tool) } else { fence.dropped += 1 }
    case .context:
      let id = units.string(units.withoutBullet(line.start, line.end))
      if document && id.isEmpty { return }
      let known = judged.flatMap { $0.start == line.start && sameText($0.id, id) ? $0.isAccepted : nil }
      let isAccepted: Bool = known ?? accept(id)
      if !line.complete { judged = JudgedLine(start: line.start, id: id, isAccepted: isAccepted) }
      if isAccepted { fence.refs.append(id) } else { withheld += 1 }
    default:
      if let insight = readInsight(units, line.start..<line.end) { fence.insights.append(insight) } else { fence.dropped += 1 }
    }
  }

  /// The structured form of the body so far, or nil when only its text can be shown.
  private mutating func block(of fence: inout Fence, bodyEnd: Int, isClosed: Bool) -> AnswerBlock? {
    switch fence.kind {
    case .code, .math: return nil
    case .options: return fence.options.isEmpty ? nil : .options(fence.options)
    case .tools: return fence.tools.isEmpty ? nil : .tools(fence.tools)
    case .context: return fence.refs.isEmpty ? nil : .context(refs: fence.refs)
    case .insights where fence.isJSON != true: return fence.insights.isEmpty ? nil : .insights(fence.insights)
    case .chart, .insights:
      guard fence.json.isComplete else { return nil }
      if fence.jsonBlock == nil {
        if fence.kind == .chart {
          fence.jsonBlock = readChart(units, fence.body, bodyEnd, maxDepth: document ? maxNodeKindDepth : maxKindDepth).map { .chart($0) }
        } else if let read = readInsights(units, fence.body, bodyEnd), !read.items.isEmpty {
          fence.jsonBlock = .insights(read.items)
          fence.dropped = read.dropped
        }
        if fence.jsonBlock == nil { fence.json.fail() }
      }
      return fence.jsonBlock
    case .custom:
      guard isClosed else { return nil }
      if let judgedFence, judgedFence.start == fence.start, judgedFence.bodyEnd == bodyEnd { return judgedFence.block }
      let read = customFences[fence.tag]?(bodyText(fence.body, bodyEnd, strip: false), fence.tag)
      let block = read.flatMap { isValid($0) ? $0 : nil }
      judgedFence = JudgedFence(start: fence.start, bodyEnd: bodyEnd, block: block)
      return block
    }
  }

  /// The lines of a fence, joined with LF. `strip` removes the empty lines at the end.
  private func bodyText(_ start: Int, _ stop: Int, strip: Bool) -> String {
    var hi = stop
    while strip && hi > start && units[hi - 1] == 10 {
      hi -= 1
      if hi > start && units[hi - 1] == 13 { hi -= 1 }
    }
    if start >= hi { return "" }
    if units.find(13, start, hi) == hi { return units.string(start, hi) }
    var text: [UInt16] = []
    text.reserveCapacity(hi - start)
    for i in start..<hi where !isLineEnd(i, hi) { text.append(units[i]) }
    return text.withUnsafeBufferPointer { $0.string(0, $0.count) }
  }

  /// A CR before the LF of its line.
  private func isLineEnd(_ at: Int, _ hi: Int) -> Bool { units[at] == 13 && at + 1 < hi && units[at + 1] == 10 }

}

extension UnsafeBufferPointer where Element == UInt16 {
  /// Bytes that this unit adds in UTF-8: a surrogate pair is 2 + 2.
  fileprivate func utf8Width(_ at: Int) -> Int {
    let unit = self[at]
    return unit < 0x80 ? 1 : unit < 0x800 || unit & 0xF800 == 0xD800 ? 2 : 3
  }

  /// Three or more backticks at the start of a trimmed line, and no other backtick in it.
  func fenceWidth(_ lo: Int, _ hi: Int) -> Int? {
    var i = lo
    while i < hi && self[i] == 96 { i += 1 }
    return i - lo >= 3 && find(96, i, hi) == hi ? i - lo : nil
  }

  /// At least two cells of `:?-{2,}:?` with pipes between them, and an optional pipe at both ends.
  func isTableSeparator(_ lo: Int, _ hi: Int) -> Bool {
    var i = lo
    func space() { while i < hi && isJSTrimWhitespace(self[i]) { i += 1 } }
    if i < hi && self[i] == 124 { i += 1 }
    var cells = 0
    while true {
      space()
      if i < hi && self[i] == 58 { i += 1 }
      let dashes = i
      while i < hi && self[i] == 45 { i += 1 }
      if i - dashes < 2 { return false }
      if i < hi && self[i] == 58 { i += 1 }
      space()
      cells += 1
      if i < hi {
        guard self[i] == 124 else { return false }
        i += 1
      }
      if i == hi { return cells >= 2 }
    }
  }
}

/// `^\*\*([^*]+)\*\*(:?)$`. Returns the position of the closing stars.
private func boldEnd(_ units: AnswerUnits, _ lo: Int, _ hi: Int) -> Int? {
  guard hi - lo >= 5, units[lo] == 42, units[lo + 1] == 42 else { return nil }
  let close = units.find(42, lo + 2, hi)
  guard close > lo + 2, close + 1 < hi, units[close + 1] == 42, !units.isEscaped(close, from: lo) else { return nil }
  return close + 2 == hi || (close + 3 == hi && units[close + 2] == 58) ? close : nil
}

/// `^(#{1,3})\s+(.+)$`
private func headingText(_ units: AnswerUnits, _ lo: Int, _ hi: Int) -> (level: Int, start: Int)? {
  var i = lo
  while i < hi && units[i] == 35 { i += 1 }
  let level = i - lo
  guard (1...3).contains(level), i < hi, isJSTrimWhitespace(units[i]) else { return nil }
  while i < hi && isJSTrimWhitespace(units[i]) { i += 1 }
  return i == hi || units.hasLineBreak(i, hi) ? nil : (level, i)
}

extension Fence {
  /// Counts text that is final, unless more text can still close the fence there.
  fileprivate mutating func addText(_ units: AnswerUnits, _ start: Int, _ end: Int) {
    if start >= end { return }
    textEnd = end
    if kind == .chart || isJSON == true {
      hasText = true
      json.read(units, start, end, anySpace: kind == .insights)
    }
  }
}

extension Prose {
  var hasText: Bool { runs > 0 || text.units > 0 || !tail.isEmpty }

  fileprivate mutating func add(_ units: AnswerUnits, _ start: Int, _ end: Int) {
    var start = start
    if !hasText { while start < end && isJSTrimWhitespace(units[start]) { start += 1 } }
    tail.append(contentsOf: units[start..<end])
  }

  /// The joined text can still become a heading: `**` around all of it, or `#` alone on the first line.
  fileprivate var canBeHeading: Bool {
    tail.withUnsafeBufferPointer { text in
      let hi = text.count
      if hi == 0 { return true }
      if text[0] == 35 {
        let level: Int = text.indices.first(where: { text[$0] != 35 }) ?? hi
        return level <= 3 && (level == hi || isJSTrimWhitespace(text[level]))
      }
      guard text[0] == 42, hi < 2 || text[1] == 42 else { return false }
      if hi <= 2 { return true }
      let close = text.find(42, 2, hi)
      if close == hi { return true }
      if close == 2 || text.isEscaped(close, from: 0) { return false }
      if close + 1 == hi { return true }
      return text[close + 1] == 42 && (close + 2 == hi || (close + 3 == hi && text[close + 2] == 58))
    }
  }

  /// Moves what is final out of `tail`.
  fileprivate mutating func commit() {
    let start = text
    let runsBefore = runs
    let decided = tail.withUnsafeBufferPointer { units -> InlineReader.Decided in
      let hi = units.trimmedEnd(0, units.count)
      let decided = InlineReader(units: units, math: true).decided(0, hi, afterText: start.units > 0)
      if decided.runs > 0 { text = Kept() }
      text.add(units, decided.last..<decided.end)
      return decided
    }
    runs = runsBefore + decided.runs
    tail.removeFirst(decided.end)
  }
}

/// The rules of block schema version 1 that a host value can break.
func isValid(_ block: AnswerBlock) -> Bool {
  func hasRuns(_ values: [[AnswerRun]]) -> Bool { values.allSatisfy { !$0.isEmpty } }
  switch block {
  case .paragraph(let runs), .quote(let runs): return !runs.isEmpty
  case .heading(let level, let runs): return (1...3).contains(level) && !runs.isEmpty
  case .list(_, let items): return !items.isEmpty && hasRuns(items)
  case .table(let header, let rows): return !header.isEmpty && hasRuns(header) && rows.allSatisfy(hasRuns)
  case .code, .divider: return true
  case .options(let options): return !options.isEmpty
  case .insights(let items): return !items.isEmpty
  case .tools(let items): return !items.isEmpty
  case .context(let refs): return !refs.isEmpty
  case .chart(let chart):
    return ["bar", "line", "area", "pie"].contains(chart.kind) && isChartText(chart.title)
      && chart.encodedKind.arrayDepth <= maxNodeKindDepth
      && (1...200).contains(chart.labels.count) && chart.labels.allSatisfy(isChartText)
      && (1...12).contains(chart.series.count) && (chart.kind != "pie" || chart.series.count == 1)
      && chart.series.allSatisfy { series in
        isChartText(series.label) && series.values.count == chart.labels.count
          && series.values.allSatisfy { $0.isFinite && (chart.kind != "pie" || $0 >= 0) }
      }
  }
}
