public struct AnswerMarkdownOptions: Equatable, Sendable {
  public var streaming: Bool
  /// Close a fence as version 0.1.0 did: at any line that starts with three backticks.
  /// A rollback switch for hosts that must match an older parser on the other side.
  public var legacyFences: Bool
  /// Use the link and table rules of AnswerDocument.
  public var extendedMarkdown = false
  public init(streaming: Bool = false, legacyFences: Bool = false) {
    self.streaming = streaming
    self.legacyFences = legacyFences
  }
  public init(streaming: Bool = false, legacyFences: Bool = false, extendedMarkdown: Bool) {
    self.init(streaming: streaming, legacyFences: legacyFences)
    self.extendedMarkdown = extendedMarkdown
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
    reader.extended = options.extendedMarkdown && !options.legacyFences
    var start = Resume()
    _ = reader.read(from: &start)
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

private func addressBreak(_ u: UInt16) -> Bool {
  switch u {
  case 0xFEFF: return false
  case 0xFF08, 0xFF09, 0x300C, 0x300D, 0xFF0C, 0x3002, 0xFF1B, 0xFF1A, 0xFF01, 0xFF1F, 0x3001: return true
  default: return u < 32 || (127...159).contains(u) || isJSTrimWhitespace(u)
  }
}

private func trailingMark(_ u: UInt16) -> Bool {
  switch u {
  case 33, 34, 39, 44, 46, 58, 59, 62, 63, 93, 125, 0x2019, 0x201D: return true
  default: return false
  }
}

private func addressMark(_ u: UInt16) -> Bool {
  switch u {
  case 42, 60, 91, 92, 94, 96, 123, 124, 0xAD, 0x200B...0x200F, 0x202A...0x202E, 0x2060...0x2069, 0xFEFF: return true
  default: return false
  }
}

private func isAddressUnit(_ u: UInt16) -> Bool { !addressBreak(u) && !addressMark(u) }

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
  var extended = true
  /// The default scan for complete links read this many units at the start of the text together with the text before it.
  /// -1: none, but for it a star stands before the text.
  var skip = 0
  var inside = false

  enum Kind { case code, link, style, math, address }

  struct Span {
    var start: Int
    var end: Int
    var kind: Kind
    /// The `]` of a link.
    var bracket = -1
    /// The stars before a styled text: 1 is italic, 2 is bold, 3 is both.
    var width = 0
    /// The first star after it.
    var close = -1
    /// The link after the first stars is still open, so the style can still end after it.
    var isLoose = false
    var styledAddress = false
    var pendingAddress = false
  }

  /// What follows the text of a scan. One or two stars at the end of `***text` can be the start of the closer, and a bare address
  /// at the end can go on.
  enum Ending {
    /// More text can arrive. The start of a closer already gives the text its style.
    case arriving
    /// The same, but the scan says what no text can change, so nothing is decided there.
    case undecided
    /// The text is complete.
    case complete
    /// An open formula: no star follows. `$$` can belong to an address, and a backslash ends one.
    case dollars, backslash
  }

  /// Why an opener did not start a span.
  enum Failure {
    /// Later text can still complete it.
    case open
    /// The same, for a formula.
    case openMath
    /// Later text can still make a bare address longer, or end it at a formula.
    case openAddress
    /// It is literal text for ever.
    case dead
    /// It is literal text for the scan, but the healing of an open tail still sees it.
    case deadButHeals
  }

  func destination(_ start: Int, _ hi: Int, depth initial: Int = 0, pair: ((Int, Int) -> Void)? = nil) -> (end: Int, depth: Int) {
    var depth = initial
    var opens: [Int] = []
    var i = start
    while i < hi {
      switch units[i] {
      case 92: i += 1
      case 40 where extended:
        if pair != nil { opens.append(i) }
        depth += 1
      case 41:
        if depth == 0 { return (i, depth) }
        pair?(opens.removeLast(), i)
        depth -= 1
      default: break
      }
      i += 1
    }
    return (hi, depth)
  }

  /// What the default scan finds. It can end a style earlier, so it can be in a span, or after an open mark, where this one is not.
  private struct Other {
    var links: [Int] = []
    var spans: [Range<Int>] = []
    /// Openers that later text can still complete.
    var open: [Int] = []
  }

  private func defaultScan(_ lo: Int, _ hi: Int, _ ending: Ending) -> Other {
    var other = Other()
    // It has the three stars too, so both scans end this style at the same place.
    InlineReader(units: units, math: math, extended: false, skip: skip).scan(
      lo, hi, ending: ending, triples: true, failed: { at, why in
        if why == .open || why == .openMath { other.open.append(at) }
        return false
      },
      span: { s in
        if s.kind == .link { other.links.append(s.start) }
        other.spans.append(s.start..<s.end)
      })
    return other
  }

  // Only ambiguous inputs need a second pass. A wider span cannot swallow
  // a complete link that the default grammar already recognized.
  private func existingLinks(_ lo: Int, _ hi: Int, _ ending: Ending) -> [Int] {
    guard extended else { return [] }
    if skip == 0 {
      let first = units.find(91, lo, hi)
      guard first < hi, units.find(91, first + 1, hi) < hi, units.find(93, first, hi) < hi else { return [] }
    }
    return defaultScan(lo, hi, ending).links
  }

  /// Three stars open bold and italic text together, also at the end of a text that still arrives.
  private func isTriple(_ at: Int, _ hi: Int) -> Bool {
    units.hasPrefix("***", at: at, hi) && (at + 3 == hi || (units[at + 3] != 42 && !isJSTrimWhitespace(units[at + 3])))
  }

  /// `quiet`: an open mark gives the text after it a style, so an address there stays text. It is the place of the first such mark, from 1 on, or 0.
  /// `address`: a bare address touches the end.
  @discardableResult
  private func scan(
    _ lo: Int, _ hi: Int, ending: Ending = .arriving, triples: Bool = false, keep known: [Int]? = nil, failed: (Int, Failure) -> Bool,
    span: (Span) -> Void
  ) -> (quiet: Int, address: Bool) {
    let keep: [Int] = known ?? existingLinks(lo, hi, ending)
    var last = triples ? lo + skip : lo
    var quiet = 0
    var address = false
    var active = inside
    func emit(_ found: Span) {
      var found = found
      // Remove only the closing stars of this span.
      if extended, found.kind == .style, found.bracket < 0, !active,
        let link = units.address(found.start + found.width, hi, isComplete: ending == .complete, math: false, close: found.close, width: found.width) {
        found.styledAddress = !link.isOpen && link.end == found.close
        found.pendingAddress = link.isOpen
        address = link.isOpen
      }
      if extended && found.kind != .address { active = visibleAddress(active, found) }
      last = found.end
      quiet = 0
      span(found)
    }
    var next = 0
    var bracket = -1
    var paren = -1
    var pairs: [Int: Int] = [:]
    func linkEnd(_ at: Int) -> Int {
      if bracket < at { bracket = units.findOpen(93, at + 1, hi, from: lo) }
      if bracket + 1 >= hi { return hi }
      if bracket == at + 1 || units[bracket + 1] != 40 { return -1 }
      if paren < bracket + 2 {
        paren = destination(bracket + 2, hi) { pairs[$0] = $1 }.end
      }
      let close = pairs[bracket + 1] ?? paren
      return close == bracket + 2 && close < hi ? -1 : close
    }
    // Formula closers that the rest of the text does not have.
    var noDollars = false
    var noParen = false
    var noBracket = false
    var i = max(lo, last)
    while i < hi {
      let start = i
      let unit = units[i]
      i += 1
      if active && addressBreak(unit) { active = false }
      let isH = extended && !active && unit | 32 == 104 && units.scheme(start, from: lo, hi)
      guard unit == 42 || unit == 91 || unit == 96 || isH || (math && (unit == 36 || unit == 92)) else { continue }
      if unit != 92 && !isH && units.isEscaped(start, from: lo) { continue }
      while next < keep.count && keep[next] <= start { next += 1 }
      let limit = next < keep.count ? keep[next] : hi
      var failure = Failure.dead
      var stars = 0
      switch unit {
      case 72, 104:
        active = true
        guard quiet == 0, let found = units.address(start, hi, isComplete: ending == .complete, math: math)
        else { continue }
        address = found.stop == hi
        if !found.isOpen {
          i = found.end
          emit(Span(start: start, end: i, kind: .address))
          continue
        }
        i = found.stop
        failure = .openAddress
      case 96:
        let close = units.findOpen(96, i, hi, from: lo)
        if close < hi && close > limit {
          failure = .deadButHeals
          break
        }
        if close > i && close < hi {
          i = close + 1
          emit(Span(start: start, end: i, kind: .code))
          continue
        }
        failure = close == hi ? .open : .deadButHeals
      case 91:
        let close = linkEnd(start)
        if close == hi { failure = .open }
        else if close >= 0 && close < limit {
          i = close + 1
          emit(Span(start: start, end: i, kind: .link, bracket: bracket))
          continue
        } else if close >= 0 { failure = .deadButHeals }
      case 42:
        if (extended || triples) && isTriple(start, hi)
          && (start == last || (start > lo && (units[start - 1] != 42 || units.isEscaped(start - 1, from: lo))))
        {
          let body = start + 3
          let link = extended && body < hi && units[body] == 91 ? linkEnd(body) : -1
          let from = link >= 0 && link < hi ? link + 1 : body
          let close = units.findOpen(42, from, hi, from: lo)
          let isWhole = units.hasPrefix("***", at: close, hi)
          let isPart = !isWhole && (ending == .arriving || ending == .undecided) && close < hi && units.trimmedStars(close, hi) == hi
          if close == hi || (isPart && ending == .undecided) {
            failure = .open
            stars = 3
            break
          }
          if isWhole || isPart {
            if close > limit && !(body == limit && link == close - 1) {
              failure = .deadButHeals
              break
            }
            i = min(close + 3, hi)
            emit(Span(start: start, end: i, kind: .style, bracket: link == close - 1 ? bracket : -1, width: 3, close: close, isLoose: link == hi))
            continue
          }
          // The first of the three stars is text.
        }
        let body = i < hi && units[i] == 42 ? i + 1 : i
        stars = body - start
        let link = extended && body < hi && units[body] == 91 ? linkEnd(body) : -1
        let from = link >= 0 && link < hi ? link + 1 : body
        if i == hi {
          failure = .open
        } else if units[i] == 42 {
          let close = units.findOpen(42, from, hi, from: lo)
          if close + 1 < hi && close > limit && !(body == limit && link == close - 1) && units[close + 1] == 42 {
            failure = .deadButHeals
            break
          }
          if close == i + 1 && close < hi {
            failure = .deadButHeals
          } else if close + 1 >= hi {
            failure = .open
          } else if units[close + 1] == 42 {
            i = close + 2
            emit(Span(start: start, end: i, kind: .style, bracket: link == close - 1 ? bracket : -1, width: 2, close: close, isLoose: link == hi))
            continue
          } else if !isJSTrimWhitespace(units[i + 1]) {
            failure = .deadButHeals
          }
        } else if !isJSTrimWhitespace(units[i]) {
          let close = units.findOpen(42, from, hi, from: lo)
          if close < hi && close > limit && !(body == limit && link == close - 1) {
            failure = .deadButHeals
            break
          }
          if close < hi {
            i = close + 1
            emit(Span(start: start, end: i, kind: .style, bracket: link == close - 1 ? bracket : -1, width: 1, close: close, isLoose: link == hi))
            continue
          }
          failure = .open
        }
      case 36:
        guard i < hi, units[i] == 36 else { continue }
        let close = noDollars ? hi : units.findDollars(i + 1, hi, from: lo)
        noDollars = close == hi
        if close < hi && close > limit {
          failure = .deadButHeals
          break
        }
        if close > i + 1 && close < hi {
          i = close + 2
          emit(Span(start: start, end: i, kind: .math))
          continue
        }
        failure = close == hi ? .openMath : .dead
      default:
        // Consume paired backslashes together. Leave boundaries for the scanner.
        guard i < hi else { continue }
        if units[i] == 92 { i += 1; continue }
        guard units[start + 1] == 40 || units[start + 1] == 91 else { continue }
        i += 1
        let isInline = units[start + 1] == 40
        let close = (isInline ? noParen : noBracket) ? hi : findBackslash(isInline ? 41 : 93, i, hi)
        if isInline { noParen = close == hi } else { noBracket = close == hi }
        if close < hi && close > limit {
          failure = .deadButHeals
          break
        }
        if close > i && close < hi {
          i = close + 2
          emit(Span(start: start, end: i, kind: .math))
          continue
        }
        failure = close == hi ? .openMath : .dead
      }
      if failure == .open && ending != .complete && quiet == 0 {
        let isQuiet: Bool = unit != 42 || (stars > 1 ? start + stars == hi || !isJSTrimWhitespace(units[start + stars])
          : start == last || !isHealWord(before: start, from: lo))
        if isQuiet { quiet = start - lo + 1 }
      }
      if failed(start, failure) { return (quiet, address) }
    }
    return (quiet, address)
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
      if unit == 58 && extended && units.hasPrefix("://", at: i, hi) { return true }
    }
    return false
  }

  func runs(_ range: Range<Int>, streaming: Bool) -> [AnswerRun] {
    runs(range.lowerBound, range.upperBound, streaming: streaming, continues: false).runs
  }

  func cell(_ range: Range<Int>, streaming: Bool) -> [AnswerRun] {
    guard extended, units.find(124, range.lowerBound, range.upperBound) < range.upperBound else {
      return runs(range, streaming: streaming)
    }
    var text = OpenText()
    text.addCell(units, range)
    return text.read(math: math, streaming: streaming).runs
  }

  /// What text after the range does to the runs.
  enum End {
    /// It can change any of them.
    case closed
    /// Ordinary text only makes the last run longer. `quiet`: also a bare address does.
    case text(quiet: Bool)
    /// The address stays plain until a boundary. Only a pending explicit link needs a bracket or parenthesis check.
    case address(isLink: Bool)
    /// The last run is an open formula. Only its closer, or one of a mark before it, does more than make it longer.
    case formula(closer: UInt16, watch: Openers)
    /// A destination that is still arriving hides it.
    case hidden(depth: Int, tick: Bool, star: Bool, paren: Bool, slash: Bool)
  }

  /// Openers without a closer. While none arrives, they are ordinary text for every span after them.
  struct Openers: OptionSet, Sendable {
    let rawValue: UInt8
    static let star = Openers(rawValue: 1)
    static let backtick = Openers(rawValue: 2)
    static let bracket = Openers(rawValue: 4)
    static let all: Openers = [.star, .backtick, .bracket]

    init(rawValue: UInt8) { self.rawValue = rawValue }
    init(_ opener: UInt16) { self = opener == 42 ? .star : opener == 96 ? .backtick : opener == 91 ? .bracket : [] }

    func canClose(with unit: UInt16) -> Bool {
      switch unit {
      case 42: return contains(.star)
      case 96: return contains(.backtick)
      case 93, 41: return contains(.bracket)
      default: return false
      }
    }
  }

  struct Reading {
    var runs: [AnswerRun]
    /// The first run is ordinary text, which joins ordinary text before it.
    var opensWithText = false
    var end = End.closed
    /// Start offset of each run in `units` when `recordStarts` is true.
    var starts: [Int] = []
    /// Whether `scan` matched at least one complete span.
    var hasSpan = false
    /// The place of the open mark that keeps an address as text, or 0.
    var quiet = 0
    /// It has a short form when it is long.
    var canBeShort: Bool {
      switch end {
      case .hidden, .address: return false
      default: return !hasSpan
      }
    }
  }

  /// `continues`: runs exist before this range, so an empty result is valid.
  func runs(_ lo: Int, _ hi: Int, streaming: Bool, continues: Bool, recordStarts: Bool = false) -> Reading {
    guard hasMarker(lo, hi) else {
      if continues && lo == hi { return Reading(runs: []) }
      return Reading(
        runs: [AnswerRun(text: units.string(lo, hi))], opensWithText: true,
        starts: recordStarts ? [lo] : [])
    }
    var out = Output(last: lo, recordStarts: recordStarts)
    var end = End.closed
    if !streaming {
      scan(lo, hi, ending: .complete, failed: { _, _ in false }, span: { add($0, to: &out) })
      if out.last < hi {
        if recordStarts { out.starts.append(out.last) }
        out.runs.append(AnswerRun(text: units.string(out.last, hi)))
        end = .text(quiet: false)
      }
    } else {
      let visible = beforePendingDestination(lo, hi)
      let body = beforeOpenFormula(lo, visible)
      if body > lo { end = heal(lo, body, ending: body == visible ? .arriving : units[body] == 36 ? .dollars : .backslash, into: &out) }
      if body < visible {
        if out.runs.isEmpty { out.opensWithMath = true }
        if recordStarts { out.starts.append(body) }
        out.runs.append(AnswerRun(text: units.string(body, hi)))
        // A mark before the formula can still end in it, also in the default scan.
        let hasMark: Bool = (lo..<body).contains(where: { units[$0] == 96 || units[$0] == 42 || units[$0] == 91 })
        end = .formula(closer: units[body] == 36 ? 36 : units[body + 1] == 40 ? 41 : 93, watch: hasMark ? .all : [])
      } else if visible < hi {
        var openers: Openers = []
        scan(lo, visible, failed: { at, why in
          if why == .open { openers.insert(Openers(units[at])) }
          return false
        }, span: { _ in })
        // A bracket in code or in a formula is no label, and links in the destination can end that code or formula.
        let isMixed = units.find(96, lo, visible) < visible || units.find(36, lo, visible) < visible || units.find(92, lo, visible) < visible
        let hasLinks = extended && isMixed && units.find(91, units.find(91, lo, hi) + 1, hi) < hi
        end = .hidden(
          depth: destination(visible + 1, hi).depth, tick: hasLinks || openers.contains(.backtick),
          star: hasLinks || (isMixed && openers.contains(.star)), paren: hasLinks, slash: units.isEscaped(hi, from: visible + 1))
      }
    }
    if out.runs.isEmpty && !continues {
      if recordStarts { out.starts.append(lo) }
      out.runs.append(AnswerRun(text: ""))
    }
    let opensWithText = !out.opensWithMath && out.runs.first.map(isPlain) == true
    return Reading(runs: out.runs, opensWithText: opensWithText, end: end, starts: out.starts, hasSpan: out.hasSpan, quiet: out.quiet)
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
    var recordStarts = false
    var starts: [Int] = []
    var hasSpan = false
    var quiet = 0
  }

  private func add(_ span: Span, to out: inout Output) {
    out.hasSpan = true
    if span.start > out.last {
      if out.recordStarts { out.starts.append(out.last) }
      out.runs.append(AnswerRun(text: units.string(out.last, span.start)))
    }
    if span.kind == .math && out.runs.isEmpty { out.opensWithMath = true }
    if out.recordStarts { out.starts.append(span.start) }
    out.runs.append(run(span))
    out.last = span.end
  }

  private func isPlain(_ run: AnswerRun) -> Bool {
    !run.bold && !run.italic && !run.code && !run.link && run.ref == nil
  }

  private func styled(_ run: AnswerRun, _ width: Int) -> AnswerRun {
    var run = run
    run.bold = width > 1
    run.italic = width != 2
    return run
  }

  /// Only the label contributes to the visible run of an explicit link.
  private func visibleAddress(_ active: Bool, _ span: Span) -> Bool {
    let width = span.kind == .code || span.kind == .link ? 1 : span.width
    let start = span.start + width + (span.kind == .style && span.bracket >= 0 ? 1 : 0)
    let end = span.bracket >= 0 ? span.bracket : (span.kind == .style ? span.close : span.end - width)
    return units.inAddress(active, start, end)
  }

  private func run(_ span: Span) -> AnswerRun {
    switch span.kind {
    case .code: return AnswerRun(text: units.string(span.start + 1, span.end - 1), code: true)
    case .style:
      let lo = span.start + span.width
      if span.bracket >= 0 { return styled(run(Span(start: lo, end: span.close, kind: .link, bracket: span.bracket)), span.width) }
      return styled(span.styledAddress ? run(Span(start: lo, end: span.close, kind: .address)) : AnswerRun(text: units.string(lo, span.close)), span.width)
    case .math: return AnswerRun(text: units.string(span.start, span.end))
    case .address:
      let text = units.string(span.start, span.end)
      return AnswerRun(text: text, link: true, href: text)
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
  private func heal(_ lo: Int, _ hi: Int, ending: Ending, into out: inout Output) -> End {
    let isEnd = ending == .arriving
    var final: Span?
    let state = scan(lo, hi, ending: ending, failed: { _, _ in false }, span: { span in
      add(span, to: &out)
      final = span
    })
    if extended, isEnd, let span = final, span.end == hi, span.kind == .link,
      span.start > lo, units[span.start - 1] == 42, out.runs.count >= 2 {
      let index = out.runs.count - 2
      let before = out.runs[index]
      if isPlain(before), let opener = healOpener(span.start - before.text.utf16.count, span.start),
        opener.width > 0, opener.at + opener.width == span.start {
        out.runs[index + 1] = styled(out.runs[index + 1], opener.width)
        out.runs[index].text.removeLast(utf8Bytes: span.start - opener.at)
        if out.runs[index].text.isEmpty { out.runs.remove(at: index) }
      }
    }
    // `**bold*` waits for its last star: the scan sees a star and an italic span.
    if isEnd, let span = final, span.end == hi, span.width == 1, span.start > lo, units[span.start - 1] == 42,
      !units.isEscaped(span.start - 1, from: lo), !units.isEscaped(hi - 1, from: lo), out.runs.count >= 2,
      isPlain(out.runs[out.runs.count - 2])
    {
      var run = out.runs.removeLast()
      out.runs[out.runs.count - 1].text.removeLast(utf8Bytes: 1)
      if out.runs[out.runs.count - 1].text.isEmpty { out.runs.removeLast() }
      run.italic = false
      run.bold = true
      out.runs.append(run)
    }
    out.quiet = state.quiet
    let last = out.last
    guard last < hi else { return .closed }
    guard let opener = healOpener(last, hi) else {
      if out.recordStarts { out.starts.append(last) }
      out.runs.append(AnswerRun(text: pendingLabel(last, hi)))
      return !labelStaysOpen(last, hi) ? .closed : isEnd && state.address ? .address(isLink: pendingLink(lo, hi) != nil) : .text(quiet: state.quiet > 0)
    }
    if opener.at > last {
      if out.recordStarts { out.starts.append(last) }
      out.runs.append(AnswerRun(text: pendingLabel(last, opener.at)))
    }
    let start = opener.at + max(1, opener.width)
    if out.recordStarts { out.starts.append(start) }
    if opener.width == 0 {
      if start == hi { return .closed }
      out.runs.append(AnswerRun(text: units.string(start, hi), code: true))
      return .text(quiet: state.quiet > 0)
    }
    var stop = hi
    while opener.width > 1 && stop > start && units[stop - 1] == 42 && !units.isEscaped(stop - 1, from: last) { stop -= 1 }
    if units.trimmed(start, stop).isEmpty { return .closed }
    out.runs.append(styled(AnswerRun(text: pendingLabel(start, stop)), opener.width))
    return !labelStaysOpen(start, stop) ? .closed : isEnd && state.address ? .address(isLink: pendingLink(lo, hi) != nil) : .text(quiet: state.quiet > 0)
  }

  /// The first mark that later text can close, with its number of stars, or 0 for code.
  private func healOpener(_ lo: Int, _ hi: Int) -> (at: Int, width: Int)? {
    var code = -1
    var style: (at: Int, width: Int)?
    for i in lo..<hi where units[i] == 42 || units[i] == 96 {
      if units.isEscaped(i, from: lo) { continue }
      if units[i] == 96 {
        code = code == -1 ? i : -1
        continue
      }
      if style != nil { continue }
      let width = !units.hasPrefix("**", at: i, hi) ? 1 : extended && isTriple(i, hi) ? 3 : 2
      if i + width < hi && isJSTrimWhitespace(units[i + width]) { continue }
      if width > 1 || !isHealWord(before: i, from: lo) { style = (i, width) }
    }
    if code >= 0 && code < style?.at ?? hi { return (code, 0) }
    return style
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
  /// `goesOn`: other text than `(` follows, so a `]` at the end starts no destination.
  private func pendingLink(
    _ lo: Int, _ hi: Int, protected: [Span] = [], firstOpener: Bool = false, goesOn: Bool = false
  ) -> (start: Int, end: Int)? {
    var lastClose = hi - 1
    while lastClose >= lo && (units[lastClose] != 41 || units.isEscaped(lastClose, from: lo)) { lastClose -= 1 }
    var start = -1
    var skip = lo
    var span = 0
    for i in lo..<hi where i >= skip && (units[i] == 91 || units[i] == 93) {
      if units.isEscaped(i, from: lo) { continue }
      while span < protected.count && protected[span].end <= i { span += 1 }
      if span < protected.count && protected[span].start < i { continue }
      if units[i] == 91 {
        // A checkpoint must keep the first opener, even when its label is another '['.
        if start < 0 || !firstOpener { start = i }
      } else if start >= 0 {
        if i == hi - 1 { return goesOn ? nil : (start, i) }
        if units[i + 1] == 40 && (!extended || i > start + 1) {
          if i > lastClose { return (start, i) }
          if extended {
            skip = destination(i + 2, hi).end
            if skip == hi { return (start, i) }
          }
        }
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

  private func protectedSpans(_ lo: Int, _ hi: Int) -> [Span] {
    var protected: [Span] = []
    if units.find(96, lo, hi) < hi || (math && (units.find(36, lo, hi) < hi || units.find(92, lo, hi) < hi)) {
      scan(lo, hi, failed: { _, _ in false }, span: { span in
        if span.kind == .code || span.kind == .math { protected.append(span) }
      })
    }
    return protected
  }

  /// Hides a destination that is still arriving. Returns the new end.
  private func beforePendingDestination(_ lo: Int, _ hi: Int) -> Int {
    guard units.find(91, lo, hi) < hi else { return hi }
    let protected = protectedSpans(lo, hi)
    guard let pending = pendingLink(lo, hi, protected: extended ? protected : []),
      pending.end + 1 < hi, units[pending.end + 1] == 40 else { return hi }
    let prefix = pending.start
    if !extended && protected.contains(where: { $0.start < prefix && prefix < $0.end }) { return hi }
    if units.find(96, lo, prefix) < prefix {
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
    /// Openers before `last` that were passed.
    var passed: Openers = []
    /// `InlineReader.skip` for the text from `end` on.
    var skip = 0
    var inside = false
  }

  /// The full parse is the judge of this rule: a prefix is decided only when no opener in it is open,
  /// and none is left that the healing of the tail would read. Two units stay back, because
  /// a marker looks at the scalar before it, and a pair of backslashes is never cut.
  ///
  /// With `passesOpeners`, an opener without a closer does not end it. Then the answer holds until one of `passed` closes.
  /// `isAgain`: such an answer did not hold, so this one passes as few openers as it can: no new kind after the first span.
  func decided(
    _ lo: Int, _ end: Int, afterText: Bool, passesOpeners: Bool = false, isAgain: Bool = false, limit: Int = .max, tries: Int = 16
  ) -> Decided {
    var found = Decided(last: lo, end: lo, skip: skip, inside: inside)
    // Each try reads the text again. To decide nothing is right for every text.
    if tries == 0 { return found }
    if !hasMarker(lo, end) {
      found.end = max(lo, units.beforeAddress(lo, end) - 2)
      if found.end > lo && isLowSurrogate(units[found.end]) { found.end -= 1 }
      found.inside = units.inAddress(inside, lo, found.end)
      found.skip = skip(after: found.end, from: lo, nil)
      return found
    }
    // While a destination or a formula is open, a full read sees no mark after its start, so none decides what is before it.
    let visible = beforePendingDestination(lo, end)
    var hi = beforeOpenFormula(lo, visible)
    func goesOn(_ at: Int) -> Bool { at < end && units[at] != 40 }
    // The next unit can open a formula.
    if math && hi == visible && hi > lo && (units[hi - 1] == 36 || units[hi - 1] == 92) && !units.isEscaped(hi - 1, from: lo) { hi -= 1 }
    var other: Other? = extended && (skip != 0 || hasLinkPair(lo, hi)) ? defaultScan(lo, hi, .undecided) : nil
    var bracket = min(limit, openLink(lo, hi, passesOpeners: passesOpeners, other), units.beforeAddress(lo, end))
    if let open = other?.open.first(where: { !passesOpeners || Openers(units[$0]).isEmpty }) {
      bracket = min(bracket, open)
      // Later text can still put these into a span of the default scan.
      other?.links.removeAll(where: { $0 > open })
    }
    var blocker = bracket
    var stopped = false
    var passed: Openers = []
    scan(lo, hi, ending: .undecided, keep: other?.links, failed: { at, why in
      if stopped || at > bracket { return true }
      if why != .dead && at < blocker { blocker = at }
      if passesOpeners && why == .open {
        let kind = Openers(units[at])
        if isAgain && found.runs > 0 && !found.passed.union(passed).contains(kind) { return true }
        passed.insert(kind)
        return false
      }
      return why == .open || why == .openMath || why == .openAddress
    }, span: { span in
      if stopped { return }
      // The last star of `**bold*` ends a span now, and with one more star it does not.
      if span.pendingAddress || span.end > bracket || (passesOpeners ? span.end == hi : span.isLoose) {
        blocker = min(blocker, span.start)
        stopped = true
        return
      }
      let text = span.start > found.last || (found.runs == 0 && afterText)
      found.runs += text ? 2 : 1
      found.inside = units.inAddress(found.inside, found.last, span.start)
      found.inside = visibleAddress(found.inside, span)
      found.last = span.end
      found.passed.formUnion(passed)
      if span.isLoose { found.passed.insert(.bracket) }
      passed = []
      blocker = bracket
    })
    if blocker != found.last {
      found.end = max(found.last, blocker - 2)
      // Taking an extra slash from an adjacent scheme would hide it from the checkpoint.
      let scheme = units.beforeAddress(found.last, found.end + 1)
      if scheme <= found.end { found.end = units.schemeContext(scheme, from: found.last) }
      // Two backslashes are final. A third one can escape the unit after it, so it stays.
      var slashes = found.end
      while slashes > found.last && units[slashes - 1] == 92 { slashes -= 1 }
      found.end -= (found.end - slashes) & 1
      if found.end > found.last && isLowSurrogate(units[found.end]) { found.end -= 1 }
      // The healing reads the text before an opener as if it ended there, so a label is never cut either.
      found.end = openBracket(found.last, found.end, goesOn: goesOn(found.end))
    } else {
      found.end = found.last
    }
    // A later `]` finds its `[` also inside a closed span.
    let open: Int = found.end > lo ? openLink(lo, found.end, goesOn: goesOn(found.end), other) : found.end
    if open < found.end {
      if !passesOpeners { return decided(lo, end, afterText: afterText, limit: open, tries: tries - 1) }
      found.passed.insert(.bracket)
    }
    // A formula that opens before the end of a span of the default scan can take that end away.
    if let cut = other?.spans.first(where: { $0.lowerBound < found.end && found.end < $0.upperBound }),
      (found.end..<cut.upperBound).contains(where: { units[$0] == 96 || (math && (units[$0] == 36 || units[$0] == 92)) })
    {
      return decided(lo, end, afterText: afterText, passesOpeners: passesOpeners, isAgain: isAgain, limit: cut.lowerBound, tries: tries - 1)
    }
    // An open star or backtick of the default scan also decides which links after it stay.
    if passesOpeners, let other {
      for at in other.open where at < found.end || (units[at] != 91 && (!isAgain || hasLinkPair(at, hi))) { found.passed.insert(Openers(units[at])) }
    }
    found.inside = units.inAddress(found.inside, found.last, found.end)
    found.skip = skip(after: found.end, from: lo, other)
    return found
  }

  /// Where the default scan is after a cut at `end`: behind its span that has the cut, or after a star that ended a span only here.
  private func skip(after end: Int, from lo: Int, _ other: Other?) -> Int {
    if end == lo { return skip }
    if lo + skip >= end { return lo + skip - end }
    guard let other else { return 0 }
    if let span = other.spans.first(where: { $0.lowerBound < end && end <= $0.upperBound }) { return span.upperBound - end }
    return units[end - 1] == 42 && !units.isEscaped(end - 1, from: lo) ? -1 : 0
  }

  /// The first `[` that `pendingLink` can still find in a longer text, also inside a closed span, or `hi`.
  /// With `passesOpeners`, only one that has its `]`.
  private func openBracket(_ lo: Int, _ hi: Int, passesOpeners: Bool = false, known: [Span] = [], goesOn: Bool = false) -> Int {
    var start = hi
    if units.find(91, lo, hi) == hi { return hi }
    // The last '[' has no label in `[[]`, and then one in the destination can open a link.
    for isFirst in [true, false] {
      if let pending = pendingLink(lo, hi, protected: known, firstOpener: isFirst, goesOn: goesOn), !passesOpeners || pending.end < hi { start = min(start, pending.start) }
    }
    return start
  }

  /// The same, also when only a bracket in code or in a formula closes the label, which `beforePendingDestination` does not read.
  private func openLink(_ lo: Int, _ hi: Int, passesOpeners: Bool = false, goesOn: Bool = false, _ other: Other?) -> Int {
    let protected = extended && units.find(91, lo, hi) < hi ? protectedSpans(lo, hi) : []
    // Code and formulas that both scans read in the same way are final, so a bracket in them is no part of a link.
    var known = protected
    if let other, !protected.isEmpty {
      let starts = Set(other.spans.map(\.lowerBound))
      known.removeAll { !starts.contains($0.start) }
    }
    let bracket = openBracket(lo, hi, passesOpeners: passesOpeners, known: known, goesOn: goesOn)
    guard units.find(91, lo, bracket) < bracket, !protected.isEmpty, let pending = pendingLink(lo, hi, protected: protected, goesOn: goesOn),
      !passesOpeners || pending.end < hi
    else { return bracket }
    return min(bracket, pending.start)
  }

  func pendingLinkStart(_ lo: Int, _ hi: Int) -> Int? {
    pendingLink(lo, hi)?.start
  }

  private func isPlainSeam(_ lo: Int, _ hi: Int, _ at: Int) -> Bool {
    isUnlinkedSeam(lo, hi, at) && units[at] != 93 && units[at] != 40
  }

  /// The same for a text without `[`, where `](` is no mark.
  private func isUnlinkedSeam(_ lo: Int, _ hi: Int, _ at: Int) -> Bool {
    guard at > lo, at < hi else { return false }
    let cur = units[at]
    if isLowSurrogate(cur) || units.isEscaped(at, from: lo) { return false }
    let prev = units[at - 1]
    let prevInert = (prev != 96 && prev != 42 && prev != 91 && prev != 92) || units.isEscaped(at - 1, from: lo)
    let curInert = cur != 96 && cur != 42 && cur != 36
    return prevInert && curInert
  }

  private func isRunSeam(_ lo: Int, _ hi: Int, _ at: Int) -> Bool {
    guard at - 4 >= lo, at + 4 <= hi else { return false }
    let cur = units[at]
    if isLowSurrogate(cur) || units.isEscaped(at, from: lo) { return false }
    let ch = units[at - 4]
    for i in (at - 3)..<(at + 4) where units[i] != ch { return false }
    return true
  }

  private func findSeam(
    _ lo: Int, _ hi: Int, start: Int, step: Int, low: Int, high: Int, test: (Int, Int, Int) -> Bool
  ) -> Int {
    var at = start
    var tries = 0
    while tries < 32 && at >= low && at <= high {
      if test(lo, hi, at) { return at }
      at += step
      tries += 1
    }
    return -1
  }

  private func hasLinkPair(_ lo: Int, _ hi: Int) -> Bool {
    guard units.find(91, lo, hi) < hi else { return false }
    var i = units.find(93, lo, hi)
    while i + 1 < hi {
      if units[i + 1] == 40 { return true }
      i = units.find(93, i + 1, hi)
    }
    return false
  }

  private func hasUnclosedBracket(_ lo: Int, _ hi: Int) -> Bool {
    var open = false
    var i = units.find(91, lo, hi)
    while i < hi {
      let ch = units[i]
      if (ch == 91 || ch == 93) && !units.isEscaped(i, from: lo) {
        open = ch == 91
      }
      i += 1
    }
    return open
  }

  /// The context that `lo..<hi` needs, and the range `low..<high` that can be cut out while keeping inline reads identical.
  func shorten(_ lo: Int, _ hi: Int, continues: Bool) -> (low: Int, high: Int, run: Int)? {
    // A `[` without a label never opens a link.
    let hasLabel = (lo..<hi).contains(where: { units[$0] == 91 && !($0 + 1 < hi && units[$0 + 1] == 93) })
    if hasLabel && hasLinkPair(lo, hi) { return nil }
    var openers: [Int: Int] = [:]
    // Only a cut inside one run of a single mark keeps an open address.
    var needsRun = false
    var hasAnySpan = false
    scan(lo, hi, failed: { at, why in
      if why == .openAddress { needsRun = true }
      if why == .open || why == .openMath {
        let key: Int
        if why == .openMath {
          key = units[at] == 36 ? 0 : units[at + 1] == 40 ? 1 : 2
        } else {
          key = Int(units[at])
        }
        if openers[key] == nil { openers[key] = at }
      }
      return false
    }, span: { _ in
      hasAnySpan = true
    })
    if hasAnySpan { return nil }
    var keep = Array(openers.values)
    if let heal = healOpener(lo, hi) { keep.append(heal.at) }
    keep.sort()
    let pending = pendingLink(lo, hi)?.start
    var end = min(hi - 4, units.beforeAddress(lo, hi) - 2)
    for key in 0...2 {
      if let at = openers[key] { end = min(end, at) }
    }
    let near = keep.filter { $0 + 3 < end }
    for at in keep.dropFirst(near.count) { end = min(end, at) }
    let lowStart: Int = near.last.map({ $0 + 2 }) ?? (lo + 1)
    var low = -1
    var high = -1
    var plainEnd = end
    // Prefer an even cut inside one contiguous run of a single unit so mark parity cannot flip.
    let runHigh = findSeam(lo, hi, start: end, step: -1, low: lowStart + 1, high: end, test: isRunSeam)
    if runHigh > 0 {
      let ch = units[runHigh]
      var runStart = runHigh - 4
      while runStart > lo && units[runStart - 1] == ch { runStart -= 1 }
      var runLow = max(lowStart, runStart + 4)
      if ch == 92 && runLow < runHigh && units.isEscaped(runLow, from: lo) { runLow += 1 }
      var adjHigh = runHigh
      if runLow < adjHigh && ((adjHigh - runLow) & 1) == 1 {
        if isRunSeam(lo, hi, adjHigh - 1) { adjHigh -= 1 }
        else if runLow + 1 < adjHigh && isRunSeam(lo, hi, runLow + 1) { runLow += 1 }
        else { adjHigh = -1 }
      }
      let pendingSafe = pending == nil || pending! < runLow || pending! >= adjHigh
      if runLow - lo <= 64 && adjHigh > runLow && isRunSeam(lo, hi, runLow) && pendingSafe {
        low = runLow
        high = adjHigh
      } else {
        plainEnd = min(plainEnd, runStart)
      }
    }
    if high <= low {
      if needsRun { return nil }
      let isSafe: (Int, Int, Int) -> Bool = hasLabel ? isPlainSeam : isUnlinkedSeam
      low = findSeam(lo, hi, start: lowStart, step: 1, low: lo + 1, high: plainEnd, test: isSafe)
      if low < 0 || low - lo > 64 { return nil }
      var limit = plainEnd
      if let pending, pending >= low { limit = min(limit, pending) }
      high = findSeam(lo, hi, start: limit, step: -1, low: low + 1, high: limit, test: isSafe)
      if high <= low { return nil }
      if hasOddBackticks(low, high, from: low) { return nil }
      if hasUnclosedBracket(lo, low) && units.find(93, low, high) < high { return nil }
    }
    let read = runs(lo, hi, streaming: true, continues: continues, recordStarts: true)
    let run: Int? = read.starts.last(where: { $0 <= low })
    let nextStart: Int = read.starts.first(where: { $0 > low }) ?? high
    guard let run, nextStart >= high else { return nil }
    return (low, high, run)
  }
}

// MARK: - Inline text that still arrives

/// Read and copy counts for incremental parsing work.
struct ParseWork: Sendable {
  var read = 0
  var copied = 0
}

private func isPlainRun(_ run: AnswerRun) -> Bool {
  !run.bold && !run.italic && !run.code && !run.link && run.ref == nil
}

private func sameRunStyle(_ a: AnswerRun, _ b: AnswerRun) -> Bool {
  a.link == b.link && a.bold == b.bold && a.italic == b.italic && a.code == b.code && sameText(a.href, b.href)
    && sameText(a.ref, b.ref)
}

func sameRunList(_ a: [AnswerRun], _ b: [AnswerRun]) -> Bool {
  a.elementsEqual(b) { sameText($0.text, $1.text) && sameRunStyle($0, $1) }
}

/// New runs of a node: `text` units of run number `keep` are final, and the first new run goes on with them when `joins`.
struct RunsChange {
  var keep = 0
  var text = Kept()
  var runs: [AnswerRun]
  var joins = false
}

/// The inline text of an open block, item or cell, without the part that is final.
///
/// An update reads as little as the new units allow: nothing for ordinary text in the last run, a short form when
/// unclosed markers have no complete span, the text after the last span when an opener before it has no closer yet,
/// and else all of `tail`.
struct OpenText: Sendable {
  private(set) var tail: [UInt16] = []
  /// Where reading starts: runs that are final, and the final part of the ordinary run after them.
  private var base = Point()
  /// A later start. It holds until one of its openers closes.
  private var ahead: Point?
  private var open: OpenRun?
  /// A short form of a long unclosed tail without complete spans.
  /// None or one. It is large and rare, and this text moves with each update, so it stands outside.
  /// `grow` moves it out, changes it and puts it back. Then its units have one owner and grow in place.
  private var shortForms: [Short] = []

  /// Up to this length a read of `tail` is as fast as the bookkeeping.
  static let short = 256

  private struct Point: Sendable {
    /// Index in `tail`.
    var at = 0
    var runs = 0
    var text = Kept()
    var openers: InlineReader.Openers = []
    /// `InlineReader.skip` for the text from `at` on.
    var skip = 0
    var inside = false
    var hasRuns: Bool { runs > 0 || text.units > 0 }

    mutating func move(by decided: InlineReader.Decided, in units: AnswerUnits) {
      if decided.runs > 0 { text = Kept() }
      runs += decided.runs
      text.add(units, decided.last..<decided.end)
      openers.formUnion(decided.passed)
      inside = decided.inside
      skip = decided.skip
      at = decided.end
    }
  }

  /// The last run, while new text only makes it longer or stays hidden.
  private struct OpenRun: Sendable {
    let index: Int
    var text: Kept
    /// End of the units in `tail` that this knows.
    var end: Int
    var kind: InlineReader.End
    /// The text can still become a heading, so this unit matters also where a destination hides it. 0: none.
    let stop: UInt16
    /// Openers that were passed before the text that this knows.
    let openers: InlineReader.Openers
  }

  /// A long rest without a complete span, kept in a short form that later text reads in the same way.
  private struct Short: Sendable {
    /// Where the rest starts.
    let start: Point
    var units: [UInt16]
    var at: Int
    var run: Int
    var context: [UInt16]
    var text: Kept
    var joined: Bool
    var fed: Int
    let stop: UInt16
    let prefixRuns: [AnswerRun]
    let opensWithText: Bool
    /// Nil when trailing markers hide the whole run (for example `[` + repeated `*`).
    let runStyle: AnswerRun?
    /// The text that was taken out has an address, and the open mark at this place keeps it as text. 0: it has none.
    let quiet: Int
  }

  var isEmpty: Bool { tail.isEmpty && !base.hasRuns }
  var count: Int { tail.count }

  mutating func addSpace(_ work: inout ParseWork) {
    tail.append(32)
    work.copied += 1
  }

  mutating func add(_ units: AnswerUnits, _ range: Range<Int>) {
    var ignored = ParseWork()
    add(units, range, work: &ignored)
  }

  mutating func add(_ units: AnswerUnits, _ range: Range<Int>, work: inout ParseWork) {
    var start = range.lowerBound
    if isEmpty { while start < range.upperBound && isJSTrimWhitespace(units[start]) { start += 1 } }
    let slice = units[start..<range.upperBound]
    tail.append(contentsOf: slice)
    work.read += range.count
    work.copied += slice.count
  }

  // Inside a cell every pipe is escaped. Its backslash may be in the previous piece.
  mutating func addCell(_ units: AnswerUnits, _ range: Range<Int>, work: inout ParseWork) {
    var start = range.lowerBound
    for i in range where units[i] == 124 {
      add(units, start..<i, work: &work)
      if i == range.lowerBound { reset() }
      tail.removeLast()
      tail.append(124)
      work.copied += 1
      start = i + 1
    }
    add(units, start..<range.upperBound, work: &work)
  }

  mutating func addCell(_ units: AnswerUnits, _ range: Range<Int>) {
    var ignored = ParseWork()
    addCell(units, range, work: &ignored)
  }

  /// Takes back what was added after `count`. No `grow` was in between.
  mutating func remove(after count: Int) {
    tail.removeSubrange(count...)
    if !shortForms.isEmpty && shortForms[0].fed > count { dropShort() }
  }

  /// Drops an ATX heading marker (`# `, `## `, `### `) once the paragraph has become a heading.
  mutating func stripPrefix(_ count: Int, work: inout ParseWork) {
    tail.removeFirst(count)
    work.copied += tail.count
    reset()
  }

  /// The whole text can still become a heading: `**` around all of it, or `#` alone on the first line.
  /// Only for a text without a final part.
  var canBeHeading: Bool {
    tail.withUnsafeBufferPointer { text in
      let hi = text.count
      if hi == 0 { return true }
      if text[0] == 35 {
        let level: Int = text.indices.first(where: { text[$0] != 35 }) ?? hi
        return level <= 3 && (level == hi || isJSTrimWhitespace(text[level]))
      }
      guard text[0] == 42, hi < 2 || text[1] == 42 else { return false }
      if hi <= 2 { return true }
      let close = boldStar(text, 0, hi, extended: true, pending: true)
      if close == hi { return true }
      if close == 2 || text.isEscaped(close, from: 0) { return false }
      if close + 1 == hi { return true }
      return text[close + 1] == 42 && (close + 2 == hi || (close + 3 == hi && text[close + 2] == 58))
    }
  }

  /// The unit that can decide next if a text with `canBeHeading` is one. 0: the end of a destination, which every reader sees.
  private var headingMark: UInt16 {
    tail.withUnsafeBufferPointer { text in
      let hi = text.count
      guard hi > 2, text[2] == 91, text.find(42, 2, hi) < hi - 1 else { return 42 }
      // It starts with a link that has a star.
      let label = text.findOpen(93, 3, hi, from: 0)
      if label >= hi - 1 { return label == hi ? 93 : 40 }
      return InlineReader(units: text, math: false).destination(label + 2, hi).end < hi ? 42 : 0
    }
  }

  /// Reads the text without a change of this state.
  func read(math: Bool, streaming: Bool, extended: Bool = true) -> RunsChange {
    var ignored = ParseWork()
    return read(math: math, streaming: streaming, extended: extended, work: &ignored)
  }

  func read(math: Bool, streaming: Bool, extended: Bool = true, work: inout ParseWork) -> RunsChange {
    tail.withUnsafeBufferPointer { units in
      let hi = max(base.at, units.trimmedEnd(0, units.count))
      work.read += hi - base.at
      work.copied += hi - base.at
      return read(units, from: base, math: math, streaming: streaming, extended: extended).change
    }
  }

  /// What a read after `grow` starts from.
  enum Start { case open, short, ahead, base }

  /// The shortest read that is right for the text as it is now.
  func start() -> Start {
    tail.withUnsafeBufferPointer { units in
      let hi = units.trimmedEnd(0, units.count)
      if let open, extends(open, units, hi) { return .open }
      // A form that does not stay short is no help: the next read can find an open run in its place.
      if !shortForms.isEmpty, shortForms[0].fed <= hi, shortForms[0].units.count < 2 * Self.short {
        let (stop, openers) = (shortForms[0].stop, shortForms[0].start.openers)
        if !(shortForms[0].fed..<hi).contains(where: { (stop != 0 && units[$0] == stop) || openers.canClose(with: units[$0]) }) {
          return .short
        }
      }
      if let ahead, !(ahead.at..<max(ahead.at, hi)).contains(where: {
        ahead.openers.canClose(with: units[$0]) && !units.isEscaped($0, from: ahead.at)
      }) { return .ahead }
      return .base
    }
  }

  /// The same as `read` for a text that is still arriving, but from `start`.
  func readOpen(from start: Start, heals: Bool, work: inout ParseWork) -> RunsChange {
    tail.withUnsafeBufferPointer { units in
      let hi = units.trimmedEnd(0, units.count)
      if case .open = start, let open {
        work.read += max(0, hi - open.end)
        if case .hidden = open.kind {} else { work.copied += max(0, hi - open.end) }
        return extended(open, units)
      }
      if case .short = start, var copy = shortForms.first, heals {
        if let change = viewShort(&copy, units, hi, work: &work, shortenIfLong: false) { return change }
      }
      var point = base
      if case .ahead = start, let ahead { point = ahead }
      work.read += max(0, hi - point.at)
      work.copied += max(0, hi - point.at)
      return read(units, from: point, math: true, streaming: heals).change
    }
  }

  /// Reads the text and keeps what the next read does not need to see again. `keepsAll`: nothing becomes final.
  mutating func grow(from start: Start, heals: Bool, keepsAll: Bool = false) -> RunsChange {
    var ignored = ParseWork()
    return grow(from: start, heals: heals, keepsAll: keepsAll, work: &ignored)
  }

  /// Reads the text and keeps what the next read does not need to see again. `keepsAll`: nothing becomes final.
  mutating func grow(from start: Start, heals: Bool, keepsAll: Bool = false, work: inout ParseWork) -> RunsChange {
    var effectiveStart = start
    if case .short = effectiveStart {
      if heals, var active = shortForms.popLast() {
        let result = tail.withUnsafeBufferPointer { units -> RunsChange? in
          let hi = units.trimmedEnd(0, units.count)
          return viewShort(&active, units, hi, work: &work, shortenIfLong: true)
        }
        if let result {
          shortForms.append(active)
          open = nil
          return result
        }
      }
      dropShort()
      effectiveStart = self.start()
    }
    let known = open
    let stop: UInt16 = keepsAll ? headingMark : 0
    var (point, run) = (base, OpenRun?.none)
    if case .ahead = effectiveStart, let ahead { point = ahead }
    let change = tail.withUnsafeBufferPointer { units -> RunsChange in
      let hi = units.trimmedEnd(0, units.count)
      if case .open = effectiveStart, let known {
        var next = known
        next.end = max(known.end, hi)
        work.read += next.end - known.end
        if case .hidden(var depth, let tick, let star, let paren, var slash) = known.kind {
          for i in known.end..<next.end {
            let unit = units[i]
            if slash { slash = false }
            else if unit == 92 { slash = true }
            else if unit == 40 { depth += 1 }
            else if unit == 41 { depth -= 1 }
          }
          next.kind = .hidden(depth: depth, tick: tick, star: star, paren: paren, slash: slash)
        } else {
          next.text.add(units, known.end..<next.end)
          work.copied += next.end - known.end
        }
        run = next
        return extended(known, units)
      }
      work.read += max(0, hi - point.at)
      work.copied += max(0, hi - point.at)
      let read = read(units, from: point, math: true, streaming: heals)
      if hi - point.at > Self.short { run = openRun(after: read.change, read.end, from: point, units, hi, stop: stop) }
      return read.change
    }
    open = run
    if case .open = effectiveStart { return change }
    dropShort()
    var isAgain = false
    if case .base = effectiveStart {
      isAgain = ahead != nil
      ahead = nil
      if !keepsAll { commit(work: &work) }
    }
    if tail.count > Self.short { moveAhead(isAgain: isAgain, work: &work) }
    if open == nil && heals && tail.count > Self.short {
      if let made = makeShort(from: ahead ?? base, stop: stop, work: &work) { shortForms.append(made) }
    }
    return change
  }

  /// Moves what is final out of `tail`.
  mutating func commit(work: inout ParseWork) {
    var next = base
    let end = tail.withUnsafeBufferPointer { units -> Int in
      let hi = units.trimmedEnd(0, units.count)
      work.read += hi
      let decided = InlineReader(units: units, math: true, skip: next.skip, inside: next.inside).decided(0, hi, afterText: next.text.units > 0)
      next.move(by: decided, in: units)
      return decided.end
    }
    next.at = 0
    base = next
    ahead = nil
    dropShort()
    if end > 0 {
      tail.removeFirst(end)
      work.copied += tail.count
      open?.end -= end
    }
  }

  /// Forgets every short cut: the next read sees all of `tail`.
  mutating func reset() {
    ahead = nil
    open = nil
    dropShort()
  }

  private mutating func dropShort() {
    if !shortForms.isEmpty { shortForms.removeLast() }
  }

  var hasShortcut: Bool { ahead != nil || open != nil || !shortForms.isEmpty }

  private mutating func moveAhead(isAgain: Bool, work: inout ParseWork) {
    var next = ahead ?? base
    let from = next.at
    tail.withUnsafeBufferPointer { units in
      let hi = units.trimmedEnd(0, units.count)
      if hi <= from { return }
      work.read += hi - from
      let decided = InlineReader(units: units, math: true, skip: next.skip, inside: next.inside).decided(from, hi, afterText: next.text.units > 0, passesOpeners: true, isAgain: isAgain)
      next.move(by: decided, in: units)
    }
    if next.at > from { ahead = next }
  }

  /// Without a complete span the default scan can have marks of its own, but no link, so `start.skip` changes no run here.
  private func makeShort(from start: Point, stop: UInt16, work: inout ParseWork) -> Short? {
    tail.withUnsafeBufferPointer { tail -> Short? in
      let fed = tail.trimmedEnd(0, tail.count)
      let hi = fed - start.at
      guard hi > Self.short else { return nil }
      let units = AnswerUnits(rebasing: tail[start.at...])
      let reader = InlineReader(units: units, math: true, inside: start.inside)
      work.read += hi
      guard let cut = reader.shorten(0, hi, continues: start.hasRuns) else { return nil }
      let fullRead = reader.runs(0, hi, streaming: true, continues: start.hasRuns, recordStarts: true)
      guard fullRead.canBeShort else { return nil }
      let nextUnits = Array(units[0..<cut.low]) + Array(units[cut.high..<hi])
      work.copied += nextUnits.count
      let read = nextUnits.withUnsafeBufferPointer { buf in
        InlineReader(units: buf, math: true, inside: start.inside).runs(0, buf.count, streaming: true, continues: start.hasRuns, recordStarts: true)
      }
      guard read.canBeShort, fullRead.runs.count == read.runs.count, fullRead.opensWithText == read.opensWithText,
        let at = read.starts.firstIndex(of: cut.run), fullRead.starts.firstIndex(of: cut.run) == at
      else { return nil }
      guard sameRunList(Array(fullRead.runs[0..<at]), Array(read.runs[0..<at])) else { return nil }
      let quiet: Int = (0..<hi).contains(where: { units[$0] == 58 && units.hasPrefix("://", at: $0, hi) }) ? read.quiet : 0
      if at == read.runs.count {
        return Short(
          start: start, units: nextUnits, at: cut.low, run: cut.run, context: [],
          text: Kept(), joined: false, fed: fed, stop: stop,
          prefixRuns: read.runs, opensWithText: read.opensWithText, runStyle: nil, quiet: quiet)
      }
      guard sameRunStyle(fullRead.runs[at], read.runs[at]) else { return nil }
      if at + 1 < read.runs.count {
        guard sameRunList(Array(fullRead.runs[(at + 1)...]), Array(read.runs[(at + 1)...])) else { return nil }
      }
      let bodyEnd: Int = at + 1 < fullRead.starts.count ? fullRead.starts[at + 1] : hi
      let hiddenStart: Int = reader.pendingLinkStart(0, bodyEnd) ?? -1
      let shift = hiddenStart >= cut.run && hiddenStart < cut.low && !read.runs[at].code ? 1 : 0
      let context: [UInt16] = shift == 1
        ? Array(units[cut.run..<hiddenStart]) + Array(units[(hiddenStart + 1)..<cut.low])
        : Array(units[cut.run..<cut.low])
      let cutSlice = Array(units[cut.low..<cut.high])
      let fullUTF16 = Array(fullRead.runs[at].text.utf16)
      let shortUTF16 = Array(read.runs[at].text.utf16)
      guard fullUTF16.count - shortUTF16.count == cutSlice.count,
        shortUTF16.starts(with: context), fullUTF16.starts(with: context),
        Array(fullUTF16[context.count..<(context.count + cutSlice.count)]) == cutSlice,
        Array(fullUTF16[(context.count + cutSlice.count)...]) == Array(shortUTF16[context.count...])
      else { return nil }
      var shown = Kept()
      if shift == 1 {
        shown.add(units, cut.run..<hiddenStart)
        shown.add(units, (hiddenStart + 1)..<cut.high)
      } else {
        shown.add(units, cut.run..<cut.high)
      }
      let joined = at == 0 && cut.run == 0 && start.text.units > 0 && read.opensWithText
      if joined {
        shown.units += start.text.units
        shown.bytes += start.text.bytes
      }
      guard shown.units > 0 else { return nil }
      return Short(
        start: start, units: nextUnits, at: cut.low, run: cut.run, context: context,
        text: shown, joined: joined, fed: fed, stop: stop,
        prefixRuns: Array(read.runs[0..<at]), opensWithText: read.opensWithText, runStyle: read.runs[at], quiet: quiet)
    }
  }

  private func viewShort(
    _ short: inout Short, _ units: AnswerUnits, _ hi: Int, work: inout ParseWork, shortenIfLong: Bool
  ) -> RunsChange? {
    if hi > short.fed {
      short.units.append(contentsOf: units[short.fed..<hi])
      work.copied += hi - short.fed
      short.fed = hi
    }
    work.read += short.units.count
    let read = short.units.withUnsafeBufferPointer { buf in
      InlineReader(units: buf, math: true, inside: short.start.inside).runs(0, buf.count, streaming: true, continues: short.start.hasRuns, recordStarts: true)
    }
    if !read.canBeShort || (short.quiet > 0 && short.quiet != read.quiet) { return nil }
    guard read.opensWithText == short.opensWithText, let at = read.starts.firstIndex(of: short.run) else { return nil }
    let shift = short.start.text.units > 0 && !read.opensWithText ? 1 : 0
    let change: RunsChange
    var looseUTF16: [UInt16] = []
    if at == read.runs.count {
      guard short.runStyle == nil, sameRunList(read.runs, short.prefixRuns) else { return nil }
      let keepRun = short.start.runs + shift + at
      change = RunsChange(keep: keepRun, text: Kept(), runs: [], joins: false)
    } else {
      guard let style = short.runStyle, sameRunStyle(read.runs[at], style),
        sameRunList(Array(read.runs[0..<at]), short.prefixRuns)
      else { return nil }
      let runText = read.runs[at].text
      let runUTF16 = runText.utf16
      guard runUTF16.count >= short.context.count else { return nil }
      var idx = runUTF16.startIndex
      for expected in short.context {
        if runUTF16[idx] != expected { return nil }
        idx = runUTF16.index(after: idx)
      }
      let loose = String(runText[idx...])
      if shortenIfLong && short.units.count >= 128 { looseUTF16 = Array(loose.utf16) }
      work.copied += loose.utf16.count
      let keepRun = short.start.runs + shift + at
      var outRuns: [AnswerRun] = [AnswerRun(text: loose)]
      if at + 1 < read.runs.count { outRuns.append(contentsOf: read.runs[(at + 1)...]) }
      change = RunsChange(keep: keepRun, text: short.text, runs: outRuns, joins: true)
    }
    if shortenIfLong && short.units.count >= 128 {
      let cut = short.units.withUnsafeBufferPointer { buf in
        InlineReader(units: buf, math: true, inside: short.start.inside).shorten(0, buf.count, continues: short.start.hasRuns)
      }
      if let cut, cut.run == short.run, cut.high > short.at, cut.low >= short.at {
        let more = Array(short.units[short.at..<cut.low])
        if !more.contains(91) {
          let kept = Array(short.units[0..<cut.low]) + Array(short.units[cut.high...])
          let keptRead = kept.withUnsafeBufferPointer { buf in
            InlineReader(units: buf, math: true, inside: short.start.inside).runs(0, buf.count, streaming: true, continues: short.start.hasRuns, recordStarts: true)
          }
          if keptRead.canBeShort && keptRead.runs.count == read.runs.count && keptRead.opensWithText == short.opensWithText,
            let keptAt = keptRead.starts.firstIndex(of: short.run), keptAt == at
          {
            if let style = short.runStyle {
              if keptAt < keptRead.runs.count && sameRunStyle(keptRead.runs[keptAt], style) {
                let added = Array(short.units[short.at..<cut.high])
                let nextCtx = short.context + more
                let keptUTF16 = Array(keptRead.runs[keptAt].text.utf16)
                if keptUTF16.starts(with: nextCtx) && looseUTF16.starts(with: added)
                  && Array(looseUTF16[added.count...]) == Array(keptUTF16[nextCtx.count...])
                {
                  short.context = nextCtx
                  let startAt = short.at
                  short.units.withUnsafeBufferPointer { buf in
                    short.text.add(buf, startAt..<cut.high)
                  }
                  short.units = kept
                  short.at = cut.low
                  work.copied += short.units.count
                }
              }
            } else if keptAt == keptRead.runs.count {
              short.units = kept
              short.at = cut.low
              work.copied += short.units.count
            }
          }
        }
      }
    }
    return change
  }

  private func read(
    _ units: AnswerUnits, from point: Point, math: Bool, streaming: Bool, extended: Bool = true
  ) -> (change: RunsChange, end: InlineReader.End) {
    let hi = max(point.at, units.trimmedEnd(0, units.count))
    let read = InlineReader(units: units, math: math, extended: extended, skip: point.skip, inside: point.inside).runs(point.at, hi, streaming: streaming, continues: point.hasRuns)
    let joins = read.opensWithText && point.text.units > 0
    return (RunsChange(keep: point.runs, text: point.text, runs: read.runs, joins: joins), read.end)
  }

  private func openRun(
    after change: RunsChange, _ end: InlineReader.End, from point: Point, _ units: AnswerUnits, _ hi: Int, stop: UInt16
  ) -> OpenRun? {
    guard let last = change.runs.last else { return nil }
    switch end {
    case .closed: return nil
    case .formula(let closer, _):
      if units[hi - 1] == (closer == 36 ? 36 : 92) { return nil }
    case .text:
      if isInlineUnit(units[hi - 1]) && !(units[hi - 1] == 91 && units[hi - 2] == 91) { return nil }
    case .address(let isLink):
      // A parenthesis directly after this bracket starts a destination.
      if isLink && units[hi - 1] == 93 { return nil }
    case .hidden: break
    }
    var text = Kept(units: last.text.utf16.count, bytes: last.text.utf8.count)
    if change.joins && change.runs.count == 1 {
      text.units += point.text.units
      text.bytes += point.text.bytes
    }
    if text.units == 0 { return nil }
    let count = point.runs + (point.text.units > 0 && !change.joins ? 1 : 0) + change.runs.count
    return OpenRun(index: count - 1, text: text, end: hi, kind: end, stop: stop, openers: point.openers)
  }

  /// No unit after `open.end` does more than make the last run longer.
  private func extends(_ open: OpenRun, _ units: AnswerUnits, _ hi: Int) -> Bool {
    if !open.openers.isEmpty && (open.end..<max(open.end, hi)).contains(where: { open.openers.canClose(with: units[$0]) }) { return false }
    if case .hidden(var depth, let tick, let star, let paren, var slash) = open.kind {
      for i in open.end..<max(open.end, hi) {
        let unit = units[i]
        if tick && unit == 96 { return false }
        if (star && unit == 42) || unit == open.stop { return false }
        if slash {
          slash = false
          continue
        }
        if unit == 92 {
          slash = true
        } else if unit == 40 {
          depth += 1
        } else if unit == 41 {
          if paren || depth == 0 { return false }
          depth -= 1
        }
      }
      return true
    }
    for i in open.end..<max(open.end, hi) {
      let unit = units[i]
      if case .address(let isLink) = open.kind {
        // Only two dollars can start a formula.
        if !isAddressUnit(unit) || (isLink && (unit == 41 || unit == 93)) || (unit == 36 && units[i - 1] == 36) { return false }
        continue
      }
      if case .text(let quiet) = open.kind {
        if !quiet && units.startsAddress(before: i) { return false }
      }
      if !isInlineUnit(unit) { continue }
      switch open.kind {
      case .closed, .hidden, .address: return false
      case .text:
        if unit != 91 || i == 0 || units[i - 1] != 91 { return false }
      case .formula(let closer, let watch):
        if watch.canClose(with: unit) || (unit == 36 && !watch.isEmpty && units[i - 1] == 36) || (unit == closer && units[i - 1] == (closer == 36 ? 36 : 92)) { return false }
      }
    }
    return true
  }

  private func extended(_ open: OpenRun, _ units: AnswerUnits) -> RunsChange {
    if case .hidden = open.kind { return RunsChange(keep: open.index, text: open.text, runs: []) }
    let hi = max(open.end, units.trimmedEnd(0, units.count))
    return RunsChange(keep: open.index, text: open.text, runs: [AnswerRun(text: units.string(open.end, hi))], joins: true)
  }
}

/// The last line of a table, a list or a heading while it has no newline. New text in it is read once.
struct OpenLine: Sendable {
  enum Place: Sendable {
    /// Cell number `cell` of row number `row`. `start` is the source offset of its text.
    case cell(row: Int, cell: Int, start: Int)
    case item(Int)
    case heading
  }
  /// Below this length the whole line is read again. That is as fast.
  static let short = 64

  var place: Place
  /// Where the source goes on: after the last text.
  var at: Int
  var text = OpenText()
  /// Another open block is before the line, and the first pipe can make the line a row of it.
  var waitsForPipe = false

  init(_ units: AnswerUnits, _ place: Place, _ text: Range<Int>, waitsForPipe: Bool = false, work: inout ParseWork) {
    self.place = place
    self.at = text.upperBound
    self.waitsForPipe = waitsForPipe
    if case .cell = place { self.text.addCell(units, text, work: &work) } else { self.text.add(units, text, work: &work) }
  }

  enum Growth {
    /// The new text can change what the line is: read it from its start.
    case none
    case unchanged
    case changed(Draft)
  }

  /// Reads the units up to `end`. After `none` this state is not valid any more.
  mutating func grow(_ units: AnswerUnits, to end: Int, work: inout ParseWork) -> Growth {
    var lastPipe = -1
    work.read += max(0, end - at)
    for i in at..<end {
      let unit = units[i]
      if unit == 10 { return .none }
      if case .cell = place {
        if unit == 124 && !units.isEscaped(i, from: 0) { lastPipe = i }
      } else if unit == 13 || unit & 0xFFFE == 0x2028 || (unit == 124 && waitsForPipe) {
        return .none
      }
    }
    let stop = units.trimmedEnd(at, end)
    if stop == at { return .unchanged }
    if case .cell(let row, let first, let start) = place, lastPipe >= 0 {
      return .changed(Draft(start: -1, content: closeCells(units, row: row, first: first, start: start, lastPipe: lastPipe, stop: stop, work: &work)))
    }
    if case .cell = place { text.addCell(units, at..<stop, work: &work) } else { text.add(units, at..<stop, work: &work) }
    at = stop
    let change = text.grow(from: text.start(), heals: true, work: &work)
    switch place {
    case .cell(let row, let cell, _): return .changed(Draft(start: -1, content: .cell(row: row, cell: cell, change)))
    case .item(let item): return .changed(Draft(start: -1, content: .item(item, change)))
    case .heading: return .changed(Draft(start: -1, content: .runs(change)))
    }
  }

  private mutating func closeCells(
    _ units: AnswerUnits, row: Int, first: Int, start: Int, lastPipe: Int, stop: Int, work: inout ParseWork
  ) -> Draft.Content {
    let inline = InlineReader(units: units, math: true)
    var cells: [[AnswerRun]] = []
    var from = start
    work.read += max(0, stop - start)
    work.copied += max(0, stop - start)
    while from <= lastPipe {
      let pipe = units.findOpen(124, from, stop, from: from)
      cells.append(inline.cell(units.trimmed(from, pipe), streaming: false))
      from = pipe + 1
    }
    place = .cell(row: row, cell: first + cells.count, start: from)
    text = OpenText()
    at = stop
    if from < stop {
      text.addCell(units, from..<stop, work: &work)
      cells.append(text.grow(from: .base, heals: true, work: &work).runs)
    }
    return .cells(row: row, keep: first, cells)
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

  mutating func add(_ source: AnswerUnits, _ range: Range<Int>) {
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

/// An open paragraph, quote, or joined ATX heading (`#\n` + text). Its lines are one text, joined with spaces.
struct Prose: Sendable {
  let quote: Bool
  let start: Int
  let indent: Int
  /// Non-zero when `#`, `##` or `###` on its own line has joined with following text to form an ATX heading.
  var headingLevel = 0
  var text = OpenText()
  /// The open line has only digits and is long, so it is text until a dot or a parenthesis comes directly after them.
  var isNumber = false
  /// `text` has every unit of a paragraph, because together they can still become a heading.
  var isWhole: Bool
  /// Where the source goes on: after the last text of a line, or at the start of the next one.
  var at: Int
  var lineStart: Int
  var insideLine = false
  /// The current line, or the last complete one, has a pipe: a separator line after it makes it a table header.
  var pipe = false
  var firstLine = true

  /// The state before a line that can still start another block.
  struct Before {
    let count: Int
    let lineStart: Int
    let pipe: Bool
  }
}

/// An open fence or formula block.
struct Fence: Sendable {
  enum Kind: Sendable { case code, math, chart, options, insights, tools, context, custom }
  let kind: Kind
  /// The backtick or the tilde of the opening line, and how many it has.
  var mark: UInt16 = 96
  let width: Int
  /// The language of the text form. The built-in tag for a structured fence.
  let lang: String?
  /// The first word after the marks, as written.
  let tag: String
  /// The text after the marks, only in a document.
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
    case runs(RunsChange)
    /// The last row from cell number `keep`, the last cell of it, and the last item.
    case cells(row: Int, keep: Int, [[AnswerRun]])
    case cell(row: Int, cell: Int, RunsChange)
    case item(Int, RunsChange)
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
    /// The first `width` units are its marks.
    case fence(width: Int)
    case math
    /// `$$x$$` alone on a line.
    case formula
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
  var extended = false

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
  /// The last line of the last block, when new text in it needs no parse from the start of the line.
  private(set) var openLine: OpenLine?
  private(set) var work = ParseWork()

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
    extended = true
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
  /// Takes the context out of `resume`, so that its text has one owner and grows in place.
  mutating func read(from resume: inout Resume) -> Bool {
    firstNode = resume.node
    var at = resume.offset
    work.read += max(0, end - at)
    switch resume.context {
    case .none: break
    case .rows(let keep):
      let table = readRows(at, keep: keep)
      drafts.append(Draft(start: -1, content: .rows(keep: keep, table.rows)))
      at = table.next
    case .items(let ordered, let keep):
      list = OpenList(ordered: ordered, keep: keep, start: -1)
    case .prose(var prose):
      resume.context = .none
      guard let next = readProse(&prose, fresh: false) else { return false }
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
        if isSeparator(separator, after: line) {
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
      case .divider, .formula:
        flushList()
        if line.complete { settle(line.start, proof: line.next) }
        if isStopped { return true }
        var block = AnswerBlock.divider
        if case .formula = kind { block = .code(text: units.string(units.trimmed(line.lo + 2, line.hi - 2)), lang: "math") }
        drafts.append(Draft(start: line.start, content: .block(block), indent: indent(line)))
        // A formula with a pipe can still be the header of a table.
        if line.complete && !hasPipe { settle(line.next, proof: line.next) }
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
        keepOpenHeading(line, hasPipe: hasPipe)
        if let heading = heading(units, line.lo, line.hi, streaming: extended && streaming && !line.complete) {
          work.copied += line.hi - line.lo
          drafts.append(Draft(start: line.start, content: .block(heading), indent: indent(line)))
        }
        if line.complete && !hasPipe { settle(line.next, proof: line.next) }
        at = line.next
      default:
        flushList()
        let quote = if case .quote = kind { true } else { false }
        var prose = Prose(
          quote: quote, start: line.start, indent: indent(line), isWhole: !quote, at: line.start, lineStart: line.start)
        at = readProse(&prose, fresh: true) ?? end + 1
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

  /// `joins`: a paragraph is open before the line, so a list mark without text is text of it.
  private func kind(_ line: Line, joins: Bool = false) -> LineKind {
    let (lo, hi) = (line.lo, line.hi)
    let canBeEmpty = extended && !joins && (line.complete || !streaming)
    let first = units[lo]
    switch first {
    case 96, 126:
      if let width = fenceWidth(lo, hi) { return .fence(width: width) }
    case 36, 92:
      if document && line.complete && (units.equals("$$", lo, hi) || units.equals("\\[", lo, hi)) { return .math }
      if document && (line.complete || !streaming) && units.isFormulaLine(lo, hi) { return .formula }
    case 45, 42, 95, 0x2022:
      if first != 0x2022 && isDivider(lo, hi) { return .divider }
      if first != 95, let text = itemText(lo + 1, hi) { return .item(ordered: false, text: text) }
      if first != 95 && hi == lo + 1 && canBeEmpty { return .item(ordered: false, text: hi) }
      // The next character can end a bold line or go on with it, so it waits for its newline.
      if first == 42 && !(provisional && !line.complete) && boldEnd(units, lo, hi, extended: extended) != nil { return .heading }
    case 62:
      let text = lo + 1 < hi && isJSTrimWhitespace(units[lo + 1]) ? lo + 2 : lo + 1
      if !units.hasLineBreak(text, hi) { return .quote(text: text) }
    case 48...57:
      var i = lo + 1
      while i < hi && isDigit(units[i]) { i += 1 }
      if i < hi, units[i] == 46 || units[i] == 41, let text = itemText(i + 1, hi) {
        return .item(ordered: true, text: text)
      }
      // A number alone is an answer more often than an item, so it needs an open list, or it is 0 or 1.
      if canBeEmpty && i == hi - 1 && (units[i] == 46 || units[i] == 41)
        && (list?.ordered == true || (units[i - 1] <= 49 && (lo..<i - 1).allSatisfy { units[$0] == 48 }))
      {
        return .item(ordered: true, text: hi)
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
    return extended || units[lo] == 96 ? units.fenceWidth(lo, hi) : nil
  }

  private func isSeparator(_ line: Line, after header: @autoclosure () -> Line) -> Bool {
    units.isTableSeparator(line.lo, line.hi, single: extended && units.singleHeader(header().lo, header().hi))
  }

  /// More text can make this last line start another block, or make it a table separator.
  private func isUndecided(_ line: Line, afterPipe: Bool) -> Bool {
    let (lo, hi) = (line.lo, line.hi)
    if line.complete { return false }
    if afterPipe && (lo..<hi).allSatisfy({ isSeparatorUnit(units[$0]) }) { return true }
    switch units[lo] {
    case 35: return hi - lo <= 3 && (lo..<hi).allSatisfy { units[$0] == 35 }
    // A longer line is text for now. `readProse` looks again when the line is complete.
    case 36: return hi - lo == 1 || document && hi - lo < OpenLine.short && units.mayBeFormula(lo, hi)
    case 92: return units.equals("\\", lo, hi) || units.equals("\\[", lo, hi)
    case 96, 126: return hi - lo <= 2 && units[hi - 1] == units[lo]
    case 45, 42, 95: return (lo..<hi).allSatisfy { units[$0] == units[lo] || units[$0] == 32 }
    case 0x2022: return hi - lo == 1
    case 48...57:
      var i = lo
      while i < hi && isDigit(units[i]) { i += 1 }
      // A longer line of digits is text for now. `readProse` looks again when a dot or a parenthesis comes.
      return (i == hi && hi - lo < OpenLine.short) || (i == hi - 1 && (units[i] == 46 || units[i] == 41))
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
      rows.append(cells(line, healLast: isTail(line)))
      work.copied += line.hi - line.lo
      last = at
      at = line.next
    }
    if provisional && !rows.isEmpty { keepOpenRow(self.line(last), number: keep + rows.count - 1) }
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
    let inline = InlineReader(units: units, math: document, extended: extended)
    var start = units[line.lo] == 124 ? line.lo + 1 : line.lo
    let closed = units[line.hi - 1] == 124 && (!extended || !units.isEscaped(line.hi - 1, from: line.lo))
    let stop = max(start, closed ? line.hi - 1 : line.hi)
    var cells: [[AnswerRun]] = []
    while true {
      let next = extended ? units.findOpen(124, start, stop, from: start) : units.find(124, start, stop)
      cells.append(inline.cell(units.trimmed(start, next), streaming: healLast && !closed && next == stop))
      if next == stop { return cells }
      start = next + 1
    }
  }

  private func isLongAndOpen(_ line: Line) -> Bool {
    provisional && !line.complete && line.hi - line.lo >= OpenLine.short
  }

  private mutating func keepOpenRow(_ line: Line, number: Int) {
    guard isLongAndOpen(line) else { return }
    var start = units[line.lo] == 124 ? line.lo + 1 : line.lo
    var cell = 0
    while true {
      let pipe = units.findOpen(124, start, line.hi, from: start)
      if pipe == line.hi { break }
      cell += 1
      start = pipe + 1
    }
    openLine = OpenLine(units, .cell(row: number, cell: cell, start: start), start..<line.hi, work: &work)
  }

  /// A line break other than LF inside the text would make the line a paragraph, so a line that has one is not kept.
  private mutating func keepOpenItem(_ line: Line, _ text: Range<Int>, number: Int) {
    let marker = units[line.lo]
    guard isLongAndOpen(line), !units.hasLineBreak(text.lowerBound, end),
      // A line of markers alone can become a divider.
      text.contains(where: { units[$0] != marker && units[$0] != 32 })
    else { return }
    openLine = OpenLine(units, .item(number), text, waitsForPipe: waitsForPipe(line), work: &work)
  }

  private mutating func keepOpenHeading(_ line: Line, hasPipe: Bool) {
    guard isLongAndOpen(line), let (_, start) = headingText(units, line.lo, line.hi), !units.hasLineBreak(start, end)
    else { return }
    openLine = OpenLine(units, .heading, start..<line.hi, waitsForPipe: waitsForPipe(line), work: &work)
  }

  private func waitsForPipe(_ line: Line) -> Bool {
    node > lastBoundary.nodes && units.find(124, line.lo, line.hi) == line.hi
  }

  private mutating func flushList(open: Bool = false) {
    guard let list else { return }
    self.list = nil
    let inline = InlineReader(units: units, math: document, extended: extended)
    let last = list.items.count - 1
    let items = list.items.enumerated().map { inline.runs($1, streaming: open && streaming && $0 == last) }
    for item in list.items { work.copied += item.count }
    if open && last >= 0 { keepOpenItem(line(list.lastItem), list.items[last], number: list.keep + last) }
    if node == lastBoundary.nodes && list.keep + last > 0 && last >= 0 {
      let context = Resume.Context.items(ordered: list.ordered, keep: list.keep + last)
      safe = Resume(offset: list.lastItem, node: node, context: context)
    }
    let content = list.keep > 0 ? Draft.Content.items(keep: list.keep, items) : .block(.list(ordered: list.ordered, items: items))
    drafts.append(Draft(start: list.start, content: content, marks: list.marks))
  }

  // MARK: Paragraphs and quotes

  /// Reads lines until another block starts. Returns nil when the new text changes what the block was.
  private mutating func readProse(_ prose: inout Prose, fresh: Bool) -> Int? {
    var at = prose.at
    if prose.insideLine {
      let feed = units.find(10, at, end)
      let text = units.trimmed(at, feed)
      if !text.isEmpty {
        if (prose.quote || prose.headingLevel > 0) && units.hasLineBreak(at, text.upperBound) { return nil }
        if prose.isNumber, let next = (at..<text.upperBound).first(where: { !isDigit(units[$0]) }) {
          if units[next] == 46 || units[next] == 41 { return nil }
          prose.isNumber = false
        }
        prose.text.add(units, at..<text.upperBound, work: &work)
        if !prose.quote || prose.firstLine, units.find(124, at, text.upperBound) < text.upperBound { prose.pipe = true }
        prose.at = text.upperBound
      }
      if feed == end && provisional {
        flushProse(&prose, fresh: fresh, isOpen: true)
        return end + 1
      }
      let whole = units.trimmed(prose.lineStart, feed)
      if !prose.quote && boldEnd(units, whole.lowerBound, whole.upperBound, extended: extended) != nil { return nil }
      if !prose.quote && document && units.isFormulaLine(whole.lowerBound, whole.upperBound) { return nil }
      if feed == end {
        flushProse(&prose, fresh: fresh, isOpen: false)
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
        flushProse(&prose, fresh: fresh, isOpen: true)
        return end + 1
      }
      if prose.pipe && isSeparator(line, after: self.line(prose.lineStart)) { return nil }
      let text: Int
      let isFirst = prose.firstLine
      let pipe = units.find(124, line.lo, line.hi) < line.hi
      if prose.quote {
        guard case .quote(let start) = kind(line) else { break }
        text = start
      } else {
        guard case .text = kind(line, joins: !isFirst) else {
          afterParagraph = true
          break
        }
        if pipe && line.complete && isSeparator(self.line(line.next), after: line) {
          afterParagraph = true
          break
        }
        if prose.headingLevel > 0 && units.hasLineBreak(line.lo, line.hi) { return nil }
        text = line.lo
      }
      if isFirst && line.complete { settle(prose.start, proof: line.next) }
      if isStopped { return line.start }
      let undecided = prose.quote ? !line.complete && line.hi - line.lo == 1 : isUndecided(line, afterPipe: prose.pipe)
      let before = undecided ? Prose.Before(count: prose.text.count, lineStart: prose.lineStart, pipe: prose.pipe) : nil
      if !prose.text.isEmpty { prose.text.addSpace(&work) }
      prose.text.add(units, text..<max(text, line.hi), work: &work)
      prose.pipe = pipe && (!prose.quote || isFirst)
      prose.lineStart = line.start
      if !line.complete {
        prose.insideLine = true
        prose.isNumber = !prose.quote && !undecided && (line.lo..<line.hi).allSatisfy { isDigit(units[$0]) }
        prose.at = before == nil ? line.hi : line.start
        flushProse(&prose, fresh: fresh, isOpen: true, before: before)
        return end + 1
      }
      prose.firstLine = false
      at = line.next
      prose.at = at
    }
    flushProse(&prose, fresh: fresh, isOpen: false)
    return at
  }

  /// `before` is the state for the next parse when the last line is not decided. Else it goes on from `prose`.
  private mutating func flushProse(_ prose: inout Prose, fresh: Bool, isOpen: Bool, before: Prose.Before? = nil) {
    guard provisional && isOpen else {
      let content = readWhole(prose, fresh: fresh, canBeBold: true, streaming: isOpen && streaming)
      drafts.append(Draft(start: prose.start, content: content, indent: prose.indent))
      return
    }
    let start: OpenText.Start = fresh ? .base : prose.text.start()
    // A bold line waits for its newline before it becomes a heading.
    let canBeBold = !prose.insideLine
    let content: Draft.Content
    if let before {
      if case .base = start {
        content = readWhole(prose, fresh: fresh, canBeBold: canBeBold, streaming: true)
      } else {
        content = .runs(prose.text.readOpen(from: start, heals: true, work: &work))
      }
      prose.text.remove(after: before.count)
      prose.lineStart = before.lineStart
      prose.pipe = before.pipe
      prose.insideLine = false
      if prose.isWhole && !prose.text.hasShortcut { prose.isWhole = prose.text.canBeHeading }
      if !prose.isWhole && !prose.text.hasShortcut { prose.text.commit(work: &work) }
    } else if case .base = start {
      let wasWhole = prose.isWhole
      if wasWhole { prose.isWhole = prose.text.canBeHeading }
      if prose.isWhole, let atx = atxHeading(prose.text) {
        prose.text.stripPrefix(atx.start, work: &work)
        prose.headingLevel = atx.level
        prose.isWhole = false
        let change = prose.text.grow(from: .base, heals: true, keepsAll: false, work: &work)
        content = .block(.heading(level: atx.level, runs: change.runs))
      } else if prose.isWhole && isBoldHeading(prose.text) {
        // Nothing can be kept for a text that is a bold heading now, or with its newline.
        prose.text.reset()
        content = readWhole(prose, fresh: fresh, canBeBold: canBeBold, streaming: true)
      } else {
        let change = prose.text.grow(from: .base, heals: true, keepsAll: prose.isWhole, work: &work)
        content = fresh || wasWhole ? .block(block(prose, change.runs)) : .runs(change)
      }
    } else {
      content = .runs(prose.text.grow(from: start, heals: true, keepsAll: prose.isWhole, work: &work))
    }
    if !prose.text.isEmpty && !(prose.isWhole && prose.text.tail.first != 42) && !(prose.isWhole && prose.text.count <= 2) {
      fast = Resume(offset: prose.at, node: node, context: .prose(prose))
      fastIsGuarded = node > lastBoundary.nodes
    }
    drafts.append(Draft(start: prose.start, content: content, indent: prose.indent))
  }

  private func block(_ prose: Prose, _ runs: [AnswerRun]) -> AnswerBlock {
    if prose.headingLevel > 0 { return .heading(level: prose.headingLevel, runs: runs) }
    return prose.quote ? .quote(runs: runs) : .paragraph(runs: runs)
  }

  private func atxHeading(_ text: OpenText) -> (level: Int, start: Int)? {
    text.tail.withUnsafeBufferPointer { units in
      let hi = units.trimmedEnd(0, units.count)
      return headingText(units, 0, hi)
    }
  }

  private func isBoldHeading(_ text: OpenText) -> Bool {
    text.tail.withUnsafeBufferPointer { units in
      let hi = units.trimmedEnd(0, units.count)
      return boldEnd(units, 0, hi, extended: extended) != nil
    }
  }

  /// The block or the runs of a text that is read from its first unit that is not final.
  private mutating func readWhole(_ prose: Prose, fresh: Bool, canBeBold: Bool, streaming: Bool) -> Draft.Content {
    if prose.isWhole {
      let heading = prose.text.tail.withUnsafeBufferPointer { units -> AnswerBlock? in
        let hi = units.trimmedEnd(0, units.count)
        work.read += hi
        work.copied += hi
        return canBeBold || boldEnd(units, 0, hi, extended: extended) == nil ? self.heading(units, 0, hi, streaming: streaming) : nil
      }
      if let heading { return .block(heading) }
    }
    let change = prose.text.read(math: document, streaming: streaming, extended: extended, work: &work)
    return fresh || prose.isWhole ? .block(block(prose, change.runs)) : .runs(change)
  }

  private func heading(_ text: AnswerUnits, _ lo: Int, _ hi: Int, streaming: Bool = false) -> AnswerBlock? {
    if let (level, start) = headingText(text, lo, hi) {
      return .heading(
        level: level, runs: InlineReader(units: text, math: document, extended: extended).runs(start..<hi, streaming: streaming))
    }
    guard let close = boldEnd(text, lo, hi, extended: extended) else { return nil }
    var runs = InlineReader(units: text, math: document, extended: extended).runs(lo..<(close + 2), streaming: streaming && extended)
    if close + 2 < hi {
      if runs[0].link || runs[0].ref != nil { runs.append(AnswerRun(text: ":")) }
      else { runs[0].text += ":" }
    }
    return .heading(level: 3, runs: runs)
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
      let end: Int = (info.lowerBound..<tagEnd).first(where: {
        // Only a fence of tildes can have a backtick here.
        !isLanguageUnit(units[$0]) && !(units[$0] == 96 && units[line.lo] == 126)
      }) ?? tagEnd
      if end > info.lowerBound { lang = units.string(info.lowerBound, end) }
    }
    let text = document && !info.isEmpty ? units.string(info) : nil
    return Fence(
      kind: type, mark: units[line.lo], width: width, lang: lang, tag: tag, info: text, start: line.start, indent: indent(line),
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
    return hi - lo >= fence.width && (lo..<hi).allSatisfy { units[$0] == fence.mark }
  }

  /// More text can still make this last line close the fence.
  private func mayClose(_ fence: Fence, _ line: Line) -> Bool {
    let (lo, hi) = (line.lo, line.hi)
    if fence.kind == .math {
      return hi == lo || units.equals("$", lo, hi) || units.equals("\\", lo, hi) || closes(fence, line)
    }
    return (lo..<hi).allSatisfy { units[$0] == fence.mark }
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

  /// Three or more backticks or tildes at the start of a trimmed line, and no other such mark in it.
  func fenceWidth(_ lo: Int, _ hi: Int) -> Int? {
    guard lo < hi, self[lo] == 96 || self[lo] == 126 else { return nil }
    var i = lo
    while i < hi && self[i] == self[lo] { i += 1 }
    return i - lo >= 3 && find(self[lo], i, hi) == hi ? i - lo : nil
  }

  /// The first unescaped `$$` from `start` on, or `hi`.
  func findDollars(_ start: Int, _ hi: Int, from lo: Int) -> Int {
    var i = findOpen(36, start, hi, from: lo)
    while i < hi {
      if i + 1 < hi && self[i + 1] == 36 { return i }
      i = findOpen(36, i + 1, hi, from: lo)
    }
    return hi
  }

  /// A decision survives inline marks, including a label but excluding its destination.
  func inAddress(_ active: Bool, _ lo: Int, _ hi: Int) -> Bool {
    var seen = active
    for i in lo..<hi {
      if addressBreak(self[i]) { seen = false }
      else if !seen && self[i] | 32 == 104 { seen = scheme(i, from: lo, hi) }
    }
    return seen
  }

  func scheme(_ i: Int, from lo: Int, _ hi: Int) -> Bool {
    afterScheme(i, hi) != nil && schemeContext(i, from: lo) == i
  }

  /// Keep exactly the preceding text that would suppress this scheme on a fresh read.
  func schemeContext(_ i: Int, from lo: Int) -> Int {
    if i > lo && (isWordByte(self[i - 1]) || self[i - 1] == 95) { return i - 1 }
    if i >= lo + 2 && self[i - 2] == 93 && self[i - 1] == 40 { return i - 2 }
    return i
  }

  /// The first unit after `http://` or `https://` at `start`.
  private func afterScheme(_ start: Int, _ hi: Int) -> Int? {
    var i = start
    for unit in "http".utf8 {
      guard i < hi, self[i] | 32 == UInt16(unit) else { return nil }
      i += 1
    }
    if i < hi && self[i] | 32 == 115 { i += 1 }
    return hasPrefix("://", at: i, hi) ? i + 3 : nil
  }

  /// A mark inside the run makes the whole candidate doubtful. Only a known style closer can be removed.
  func address(_ start: Int, _ hi: Int, isComplete: Bool, math: Bool, close: Int = -1, width: Int = 0)
    -> (end: Int, stop: Int, isOpen: Bool)? {
    guard let host = afterScheme(start, hi), host < hi, isWordByte(self[host]) else { return nil }
    var stop = host
    while stop < hi && (isWordByte(self[stop]) || self[stop] == 45 || self[stop] == 46) { stop += 1 }
    if stop + 1 < hi && self[stop] == 58 && isDigit(self[stop + 1]) {
      stop += 1
      while stop < hi && isDigit(self[stop]) { stop += 1 }
    }
    let path = stop < hi && (self[stop] == 47 || self[stop] == 63 || self[stop] == 35)
    let pathStart = stop
    var extra = 0
    var end = stop
    while end > host && self[end - 1] == 46 { end -= 1 }
    while stop < hi && !addressBreak(self[stop]) {
      if stop == close {
        stop = Swift.min(stop + width, hi)
        continue
      }
      let ch = self[stop]
      stop += 1
      if trailingMark(ch) { continue }
      if ch == 41 {
        extra += 1
        if extra > 0 { continue }
      }
      if !path || (close >= 0 && stop > close) || addressMark(ch) || (math && hasPrefix("$$", at: stop - 1, hi)) { return nil }
      if ch == 40 { extra -= 1 }
      end = stop
    }
    if close >= stop || (!path && stop < hi && (self[stop] == 0xFF08 || self[stop] == 0x300C)) { return nil }
    if path && pathStart < end {
      for j in pathStart..<end {
        switch self[j] {
        case 34, 62, 93, 125, 0x2019, 0x201D: return nil
        default: break
        }
      }
    }
    return (end, stop, !isComplete && stop == hi)
  }

  /// Unit `at` is the first one of the host of a bare address.
  fileprivate func startsAddress(before at: Int) -> Bool {
    guard at >= 7, self[at - 1] == 47 else { return false }
    return afterScheme(at - 7, at + 1) == at || (at >= 8 && afterScheme(at - 8, at + 1) == at)
  }

  /// The end of the text without a scheme that is still arriving there.
  func beforeAddress(_ lo: Int, _ hi: Int) -> Int {
    for start in Swift.max(lo, hi - 8)..<hi where self[start] | 32 == 104 {
      let count = hi - start
      let isSecure = count > 4 && self[start + 4] | 32 == 115
      let scheme: StaticString = isSecure ? "https://" : "http://"
      let isStart = count <= scheme.utf8CodeUnitCount && (0..<count).allSatisfy { at in
        let unit = UInt16(scheme.utf8Start[at])
        return self[start + at] == unit || (unit >= 97 && self[start + at] | 32 == unit)
      }
      if isStart { return start }
    }
    return hi
  }

  /// The end of the first formula in a line that starts with `$$`. Nil: the line starts in another way, or the formula is open.
  private func formulaEnd(_ lo: Int, _ hi: Int) -> Int? {
    guard hasPrefix("$$", at: lo, hi) else { return nil }
    let close = findDollars(lo + 2, hi, from: lo)
    return close < hi ? close + 2 : nil
  }

  /// A trimmed line that is only `$$x$$`.
  func isFormulaLine(_ lo: Int, _ hi: Int) -> Bool {
    formulaEnd(lo, hi) == hi && !trimmed(lo + 2, hi - 2).isEmpty
  }

  /// More text can make this line `$$x$$`, or go on after it.
  func mayBeFormula(_ lo: Int, _ hi: Int) -> Bool {
    hasPrefix("$$", at: lo, hi) && formulaEnd(lo, hi) ?? hi == hi
  }

  /// The first position from `start` on that has no star.
  fileprivate func trimmedStars(_ start: Int, _ hi: Int) -> Int {
    var i = start
    while i < hi && self[i] == 42 { i += 1 }
    return i
  }

  func singleHeader(_ lo: Int, _ hi: Int) -> Bool {
    hi > lo + 1 && self[lo] == 124 && findOpen(124, lo + 1, hi, from: lo) == hi - 1
  }

  func isTableSeparator(_ lo: Int, _ hi: Int, single: @autoclosure () -> Bool) -> Bool {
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
      if i == hi { return cells >= 2 || (self[lo] == 124 && self[hi - 1] == 124 && single()) }
    }
  }
}

/// A link that fills the heading can contain stars of its own.
private func boldStar(_ units: AnswerUnits, _ lo: Int, _ hi: Int, extended: Bool, pending: Bool = false) -> Int {
  if extended && units[lo + 2] == 91 {
    let label = units.findOpen(93, lo + 3, hi, from: lo)
    // A label that is still open can have a star too.
    if pending && label + 1 >= hi { return hi }
    if label > lo + 3 && label + 1 < hi && units[label + 1] == 40 {
      let end = InlineReader(units: units, math: false).destination(label + 2, hi).end
      if pending && end + 1 >= hi { return hi }
      if end > label + 2 && end + 1 < hi && units[end + 1] == 42 { return end + 1 }
    }
  }
  return units.find(42, lo + 2, hi)
}

func boldEnd(_ units: AnswerUnits, _ lo: Int, _ hi: Int, extended: Bool) -> Int? {
  guard hi - lo >= 5, units[lo] == 42, units[lo + 1] == 42, units[hi - 1] == 42 || units[hi - 1] == 58 else { return nil }
  let close = boldStar(units, lo, hi, extended: extended)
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
