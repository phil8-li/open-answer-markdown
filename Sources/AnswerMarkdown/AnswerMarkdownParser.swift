import Foundation

public struct AnswerMarkdownOptions: Equatable, Sendable {
  public var streaming: Bool
  public init(streaming: Bool = false) {
    self.streaming = streaming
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
  AnswerMarkdownParser(streaming: options.streaming, acceptReference: acceptReference).parse(text)
}

public func parseAnswerChart(_ source: String) -> AnswerChart? {
  guard let data = source.data(using: .utf8),
    let parsed = try? JSONSerialization.jsonObject(with: data)
  else { return nil }
  let tree = jsonTree(parsed)
  guard case .object(let chart) = tree else { return nil }
  guard case .string(let title) = chart["title"] ?? .null else { return nil }
  if jsTrim(title).isEmpty || jsLength(title) > 240 { return nil }
  let kindValue = chart["kind"] ?? .null
  let kind = jsString(kindValue)
  guard ["bar", "line", "area", "pie"].contains(kind) else { return nil }
  guard case .array(let labelValues) = chart["labels"] ?? .null else { return nil }
  if labelValues.isEmpty || labelValues.count > 200 { return nil }
  var labels: [String] = []
  for labelValue in labelValues {
    guard case .string(let label) = labelValue, !jsTrim(label).isEmpty, jsLength(label) <= 240
    else { return nil }
    labels.append(label)
  }
  guard case .array(let seriesValues) = chart["series"] ?? .null else { return nil }
  if seriesValues.isEmpty || seriesValues.count > 12 { return nil }
  var series: [AnswerChartSeries] = []
  for item in seriesValues {
    guard case .object(let entry) = item else { return nil }
    guard case .string(let label) = entry["label"] ?? .null else { return nil }
    if jsTrim(label).isEmpty || jsLength(label) > 240 { return nil }
    guard case .array(let values) = entry["values"] ?? .null, values.count == labels.count else {
      return nil
    }
    var numbers: [Double] = []
    for value in values {
      guard case .number(let number) = value, number.isFinite else { return nil }
      if kind == "pie", number < 0 { return nil }
      numbers.append(number)
    }
    series.append(AnswerChartSeries(label: label, values: numbers))
  }
  if kind == "pie", series.count != 1 { return nil }
  return AnswerChart(
    title: title, kind: kind, labels: labels, series: series, encodedKind: kindValue)
}

private struct AnswerRegex {
  let expression: NSRegularExpression

  init(_ pattern: String) {
    do {
      expression = try NSRegularExpression(pattern: pattern)
    } catch {
      fatalError("Invalid answer markdown pattern \(pattern): \(error)")
    }
  }

  func groups(in text: String) -> [String?]? {
    let ns = text as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard let match = expression.firstMatch(in: text, options: [], range: range) else { return nil }
    return (0..<match.numberOfRanges).map { index in
      let group = match.range(at: index)
      guard group.location != NSNotFound else { return nil }
      return ns.substring(with: group)
    }
  }

  func matches(_ text: String) -> Bool {
    groups(in: text) != nil
  }

  func matches(in text: String) -> [NSTextCheckingResult] {
    let ns = text as NSString
    return expression.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length))
  }
}

private enum AnswerPatterns {
  static let inline = AnswerRegex(
    #"(`[^`]+`)|(\[[^\]]+\]\([^)]+\))|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)"#)
  static let link = AnswerRegex(#"^\[([^\]]+)\]\(([^)]+)\)$"#)
  static let pending = AnswerRegex(#"\[([^\[\]\n]*)(?:\](\()[^)\n]*|\])?$"#)
  static let heading = AnswerRegex(#"^(#{1,3})\s+(.*)$"#)
  static let wholeBold = AnswerRegex(#"^\*\*([^*]+)\*\*(:?)$"#)
  static let fence = AnswerRegex(#"^```\s*([A-Za-z0-9_+#.\-]+)?"#)
  static let tableSeparator = AnswerRegex(#"^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$"#)
  static let divider = AnswerRegex(#"^ {0,3}([-*_])( *\1){2,}$"#)
  static let quote = AnswerRegex(#"^>\s?(.*)$"#)
  static let bullet = AnswerRegex(#"^[-*•]\s+(.*)$"#)
  static let numbered = AnswerRegex(#"^[0-9]+[.)]\s+(.*)$"#)
  static let bulletPrefix = AnswerRegex(#"^[-*•]\s+"#)
  static let insightAction = AnswerRegex(#"^\[([^\]]+)\]\(([^)]+)\)$"#)
  static let person = AnswerRegex(#"^(?:person|doc|plugin)-[A-Za-z0-9._:-]{1,128}$"#)
}

private struct ListState {
  var ordered: Bool
  var items: [String]
}

private final class AnswerMarkdownParser {
  let streaming: Bool
  var blocks: [AnswerBlock] = []
  var paragraph: [String] = []
  var list: ListState?

  let acceptReference: (String) -> Bool

  init(streaming: Bool, acceptReference: @escaping (String) -> Bool) {
    self.acceptReference = acceptReference
    self.streaming = streaming
  }

  func parse(_ text: String) -> [AnswerBlock] {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    let tailLine = streaming ? lines.count - (jsTrim(lines.last ?? "").isEmpty ? 2 : 1) : -1
    var index = 0
    while index < lines.count {
      let line = jsTrim(lines[index])
      if let language = fenceLanguage(line) {
        flushBlock()
        var body: [String] = []
        index += 1
        while index < lines.count && !jsTrim(lines[index]).hasPrefix("```") {
          body.append(lines[index])
          index += 1
        }
        emitFence(infoToken: fenceInfoToken(line), language: language, body: body)
        index += 1
        continue
      }
      if line.contains("|"), index + 1 < lines.count,
        AnswerPatterns.tableSeparator.matches(jsTrim(lines[index + 1]))
      {
        flushBlock()
        let header = splitTableCells(line).map { parseInlineRuns($0, streaming: false) }
        index += 2
        var rows: [[[AnswerRun]]] = []
        while index < lines.count && jsTrim(lines[index]).contains("|") {
          let row = jsTrim(lines[index])
          let cells = splitTableCells(row)
          let healLastCell = index == tailLine && !row.hasSuffix("|")
          rows.append(
            cells.enumerated().map { offset, cell in
              parseInlineRuns(cell, streaming: healLastCell && offset == cells.count - 1)
            })
          index += 1
        }
        blocks.append(.table(header: header, rows: rows))
        continue
      }
      if line.isEmpty {
        flushBlock(streaming: streaming && index == lines.count - 1)
        index += 1
        continue
      }
      if AnswerPatterns.divider.matches(line) {
        flushBlock()
        blocks.append(.divider)
        index += 1
        continue
      }
      if let quote = AnswerPatterns.quote.groups(in: line) {
        flushBlock()
        var quoteLines = [quote.count > 1 ? (quote[1] ?? "") : ""]
        while index + 1 < lines.count {
          guard let next = AnswerPatterns.quote.groups(in: jsTrim(lines[index + 1])) else { break }
          quoteLines.append(next.count > 1 ? (next[1] ?? "") : "")
          index += 1
        }
        blocks.append(
          .quote(
            runs: parseInlineRuns(
              jsTrim(quoteLines.joined(separator: " ")), streaming: index == tailLine)))
        index += 1
        continue
      }
      let bullet = AnswerPatterns.bullet.groups(in: line)
      let numbered = AnswerPatterns.numbered.groups(in: line)
      if bullet != nil || numbered != nil {
        flushParagraph()
        let ordered = numbered != nil
        if list == nil || list?.ordered != ordered {
          flushList()
          list = ListState(ordered: ordered, items: [])
        }
        let item = (bullet ?? numbered).flatMap { $0.count > 1 ? $0[1] : nil } ?? ""
        list?.items.append(item)
        index += 1
        continue
      }
      flushList()
      if let heading = asHeading(line, headingStreaming: false) {
        flushParagraph()
        blocks.append(heading)
        index += 1
        continue
      }
      paragraph.append(line)
      index += 1
    }
    flushBlock(streaming: streaming)
    return blocks
  }

  func flushParagraph(streaming: Bool = false) {
    let joined = jsTrim(paragraph.joined(separator: " "))
    paragraph = []
    if joined.isEmpty { return }
    blocks.append(
      asHeading(joined, headingStreaming: streaming)
        ?? .paragraph(runs: parseInlineRuns(joined, streaming: streaming)))
  }

  func flushList(streaming: Bool = false) {
    guard let current = list else { return }
    let last = current.items.count - 1
    let items = current.items.enumerated().map { index, item in
      parseInlineRuns(item, streaming: streaming && index == last)
    }
    blocks.append(.list(ordered: current.ordered, items: items))
    list = nil
  }

  func flushBlock(streaming: Bool = false) {
    flushParagraph(streaming: streaming)
    flushList(streaming: streaming)
  }

  func emitFence(infoToken: String, language: String, body: [String]) {
    if asciiCaseInsensitiveEquals(infoToken, "chart") {
      let source = body.joined(separator: "\n")
      if let chart = parseAnswerChart(source) {
        blocks.append(.chart(chart))
      } else {
        blocks.append(.code(text: source, lang: "chart"))
      }
    } else if asciiCaseInsensitiveEquals(infoToken, "options") {
      let parsed = body.map(jsTrim).filter { !$0.isEmpty }.compactMap(parseOptionLine)
      var taken = false
      let options = parsed.map { option -> AnswerOption in
        guard option.recommended else { return option }
        if taken {
          var copy = option
          copy.recommended = false
          return copy
        }
        taken = true
        return option
      }
      if !options.isEmpty { blocks.append(.options(options)) }
    } else if asciiCaseInsensitiveEquals(infoToken, "insights") {
      let items = parseInsights(body)
      if !items.isEmpty { blocks.append(.insights(items)) }
    } else if asciiCaseInsensitiveEquals(infoToken, "tools") {
      let items = body.map(jsTrim).filter { !$0.isEmpty }.compactMap(parseToolLine)
      if !items.isEmpty { blocks.append(.tools(items)) }
    } else if asciiCaseInsensitiveEquals(infoToken, "context") {
      let refs = body.map { jsTrim(stripBullet($0)) }.filter(acceptReference)
      if !refs.isEmpty { blocks.append(.context(refs: refs)) }
    } else {
      blocks.append(
        .code(
          text: stripTrailingNewlines(body.joined(separator: "\n")),
          lang: language.isEmpty ? nil : language))
    }
  }

  func asHeading(_ line: String, headingStreaming: Bool) -> AnswerBlock? {
    if let groups = AnswerPatterns.heading.groups(in: line), groups.count > 2 {
      let marks = groups[1] ?? ""
      let body = groups[2] ?? ""
      return .heading(
        level: (marks as NSString).length, runs: parseInlineRuns(body, streaming: headingStreaming))
    }
    if let groups = AnswerPatterns.wholeBold.groups(in: line), groups.count > 2 {
      let text = (groups[1] ?? "") + (groups[2] ?? "")
      return .heading(level: 3, runs: [AnswerRun(text: text, bold: true)])
    }
    return nil
  }

  func parseInlineRuns(_ source: String, streaming: Bool) -> [AnswerRun] {
    let text = streaming ? beforePendingDestination(source) : source
    let ns = text as NSString
    var runs: [AnswerRun] = []
    var last = 0
    var italicAt = -1
    for match in AnswerPatterns.inline.matches(in: text) {
      if match.range.location > last {
        runs.append(
          AnswerRun(
            text: ns.substring(with: NSRange(location: last, length: match.range.location - last))))
      }
      italicAt = groupText(ns, match, 4) != nil ? match.range.location : -1
      if let code = groupText(ns, match, 1) {
        runs.append(AnswerRun(text: sliceInner(code, drop: 1), code: true))
      } else if let link = groupText(ns, match, 2) {
        runs.append(parseLink(link))
      } else if let bold = groupText(ns, match, 3) {
        runs.append(AnswerRun(text: sliceInner(bold, drop: 2), bold: true))
      } else if let italic = groupText(ns, match, 4) {
        runs.append(AnswerRun(text: sliceInner(italic, drop: 1), italic: true))
      }
      last = match.range.location + match.range.length
    }
    if !streaming {
      if last < ns.length { runs.append(AnswerRun(text: ns.substring(from: last))) }
      return runs.isEmpty ? [AnswerRun(text: text)] : runs
    }
    if last == ns.length && italicAt > 0 && ns.character(at: italicAt - 1) == 42 && runs.count >= 2
      && !escapedDelimiter(ns, at: italicAt - 1) && !escapedDelimiter(ns, at: last - 1)
    {
      let before = runs[runs.count - 2]
      if !before.bold && !before.italic && !before.code && !before.link && before.ref == nil
        && before.text.hasSuffix("*")
      {
        let span = runs.removeLast()
        let trimmed = (before.text as NSString).substring(to: (before.text as NSString).length - 1)
        runs.removeLast()
        if !trimmed.isEmpty { runs.append(AnswerRun(text: trimmed)) }
        runs.append(AnswerRun(text: span.text, bold: true))
      }
    }
    if last < ns.length {
      let tail = ns.substring(from: last)
      let tailNS = tail as NSString
      if let opener = healOpener(tail) {
        if opener.at > 0 {
          runs.append(
            AnswerRun(text: pendingLabel(tailNS.substring(to: opener.at), streaming: true)))
        }
        switch opener.kind {
        case .code:
          let body = tailNS.substring(from: opener.at + 1)
          if !body.isEmpty { runs.append(AnswerRun(text: body, code: true)) }
        case .bold, .italic:
          var body = tailNS.substring(from: opener.at + (opener.kind == .bold ? 2 : 1))
          if opener.kind == .bold {
            let bodyNS = body as NSString
            var end = bodyNS.length
            while end > 0 && bodyNS.character(at: end - 1) == 42
              && !escapedDelimiter(bodyNS, at: end - 1)
            { end -= 1 }
            body = bodyNS.substring(to: end)
          }
          if !jsTrim(body).isEmpty {
            let label = pendingLabel(body, streaming: true)
            runs.append(
              opener.kind == .bold
                ? AnswerRun(text: label, bold: true) : AnswerRun(text: label, italic: true))
          }
        }
      } else {
        runs.append(AnswerRun(text: pendingLabel(tail, streaming: true)))
      }
    }
    return runs.isEmpty ? [AnswerRun(text: "")] : runs
  }

  func parseLink(_ link: String) -> AnswerRun {
    let groups = AnswerPatterns.link.groups(in: link) ?? []
    let label = groups.count > 1 ? (groups[1] ?? "") : ""
    let href = groups.count > 2 ? (groups[2] ?? "") : ""
    if href.hasPrefix("ref:") {
      let ref = jsTrim(String((href as NSString).substring(from: 4)))
      if !ref.isEmpty { return AnswerRun(text: label, ref: ref) }
    }
    return AnswerRun(text: label, link: true, href: href)
  }

  private func beforePendingDestination(_ text: String) -> String {
    let ns = text as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard
      let pending = AnswerPatterns.pending.expression.firstMatch(
        in: text, options: [], range: range),
      pending.range(at: 2).location != NSNotFound
    else { return text }

    let opener = pending.range.location
    let inCompleteCode = AnswerPatterns.inline.matches(in: text).contains {
      let code = $0.range(at: 1)
      return code.location != NSNotFound && code.location < opener && opener < NSMaxRange(code)
    }
    if inCompleteCode { return text }

    let prefix = ns.substring(to: opener)
    let last = AnswerPatterns.inline.matches(in: prefix).last.map { NSMaxRange($0.range) } ?? 0
    guard backtickCount((prefix as NSString).substring(from: last)) % 2 == 0 else { return text }
    return ns.substring(to: pending.range(at: 2).location)
  }

  func pendingLabel(_ tail: String, streaming: Bool) -> String {
    guard streaming, backtickCount(tail) % 2 == 0 else { return tail }
    let ns = tail as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard
      let match = AnswerPatterns.pending.expression.firstMatch(in: tail, options: [], range: range)
    else { return tail }
    let labelRange = match.range(at: 1)
    let label = labelRange.location == NSNotFound ? "" : ns.substring(with: labelRange)
    let prefix =
      match.range.location == 0
      ? "" : ns.substring(with: NSRange(location: 0, length: match.range.location))
    return prefix + label
  }
}

private func fenceLanguage(_ line: String) -> String? {
  guard let groups = AnswerPatterns.fence.groups(in: line) else { return nil }
  return groups.count > 1 ? (groups[1] ?? "") : ""
}

private func fenceInfoToken(_ line: String) -> String {
  let source = line as NSString
  var start = 3
  while start < source.length, isJSTrimWhitespace(source.character(at: start)) { start += 1 }
  var end = start
  while end < source.length, !isJSTrimWhitespace(source.character(at: end)) { end += 1 }
  return source.substring(with: NSRange(location: start, length: end - start))
}

private func splitTableCells(_ line: String) -> [String] {
  var cells = jsTrim(line)
  if cells.hasPrefix("|") { cells = String(cells.dropFirst()) }
  if cells.hasSuffix("|") { cells = String(cells.dropLast()) }
  return cells.components(separatedBy: "|").map(jsTrim)
}

private func stripBullet(_ line: String) -> String {
  let ns = line as NSString
  let range = NSRange(location: 0, length: ns.length)
  guard
    let match = AnswerPatterns.bulletPrefix.expression.firstMatch(
      in: line, options: [], range: range), match.range.location == 0
  else {
    return line
  }
  return ns.substring(from: match.range.length)
}

private func parseOptionLine(_ line: String) -> AnswerOption? {
  let body = jsTrim(stripBullet(line))
  if body.isEmpty { return nil }
  let parts = body.components(separatedBy: "::")
  let label = jsTrim(parts[0])
  if label.isEmpty { return nil }
  if parts.count == 1 { return AnswerOption(label: label, prompt: label) }
  let promptPart = jsTrim(parts[1])
  let prompt = promptPart.isEmpty ? label : promptPart
  let rationale = jsTrim(parts.dropFirst(2).joined(separator: "::"))
  if rationale.isEmpty { return AnswerOption(label: label, prompt: prompt) }
  return AnswerOption(label: label, prompt: prompt, recommended: true, rationale: rationale)
}

private func parseToolLine(_ line: String) -> AnswerToolRun? {
  let body = jsTrim(stripBullet(line))
  if body.isEmpty { return nil }
  guard let split = body.range(of: "::") else { return AnswerToolRun(tool: body) }
  let tool = jsTrim(String(body[..<split.lowerBound]))
  let target = jsTrim(String(body[split.upperBound...]))
  if tool.isEmpty { return nil }
  if target.isEmpty { return AnswerToolRun(tool: tool) }
  return AnswerToolRun(tool: tool, target: target)
}

private func parseInsightLine(_ line: String) -> AnswerInsight? {
  let body = jsTrim(stripBullet(line))
  if body.isEmpty { return nil }
  var parts = body.components(separatedBy: "::").map(jsTrim)
  guard parts.count >= 2 else { return nil }
  let label = parts.removeFirst()
  let value = parts.removeFirst()
  if label.isEmpty || value.isEmpty { return nil }
  var action: AnswerInsight.Action?
  if let last = parts.last, let groups = AnswerPatterns.insightAction.groups(in: last),
    groups.count > 2
  {
    let actionLabel = jsTrim(groups[1] ?? "")
    let href = jsTrim(groups[2] ?? "")
    if !actionLabel.isEmpty && !href.isEmpty {
      action = AnswerInsight.Action(label: actionLabel, href: href)
      parts.removeLast()
    }
  }
  let description = jsTrim(parts.joined(separator: " :: "))
  return AnswerInsight(
    label: label, value: value, description: description.isEmpty ? nil : description, action: action
  )
}

private func parseInsightValue(_ value: JSONTree) -> AnswerInsight? {
  guard case .object(let item) = value else { return nil }
  guard case .string(let label) = item["label"] ?? .null, !jsTrim(label).isEmpty else { return nil }
  guard case .string(let text) = item["value"] ?? .null, !jsTrim(text).isEmpty else { return nil }
  var description: String?
  if let rawDescription = item["description"] {
    guard case .string(let note) = rawDescription else { return nil }
    description = note
  }
  var action: AnswerInsight.Action?
  if let rawAction = item["action"] {
    guard case .object(let candidate) = rawAction,
      case .string(let actionLabel) = candidate["label"] ?? .null,
      case .string(let href) = candidate["href"] ?? .null
    else { return nil }
    action = AnswerInsight.Action(label: actionLabel, href: href)
  }
  return AnswerInsight(label: label, value: text, description: description, action: action)
}

private func parseInsights(_ body: [String]) -> [AnswerInsight] {
  let source = jsTrim(body.joined(separator: "\n"))
  if source.isEmpty { return [] }
  let first = (source as NSString).character(at: 0)
  if first == 91 || first == 123 {
    guard let data = source.data(using: .utf8),
      let parsed = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    else { return [] }
    let tree = jsonTree(parsed)
    let values: [JSONTree]
    if case .array(let items) = tree { values = items } else { values = [tree] }
    return values.compactMap(parseInsightValue)
  }
  return body.compactMap(parseInsightLine)
}

private func isAnswerContextReference(_ id: String) -> Bool {
  AnswerPatterns.person.matches(id)
}

private enum HealKind { case code, bold, italic }

private func isHealSpace(_ unit: UInt16?) -> Bool {
  guard let unit else { return false }
  switch unit {
  case 0x20, 0x09, 0x0A, 0x0D, 0x0C, 0x0B: return true
  default: return false
  }
}

private func isHealWord(_ unit: UInt16?) -> Bool {
  guard let unit else { return false }
  return (unit >= 48 && unit <= 57) || (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122)
    || unit == 42
}

private func escapedDelimiter(_ text: NSString, at: Int) -> Bool {
  var start = at
  while start > 0 && text.character(at: start - 1) == 92 { start -= 1 }
  return (at - start) % 2 == 1
}

private func healOpener(_ tail: String) -> (at: Int, kind: HealKind)? {
  let ns = tail as NSString
  let unit: (Int) -> UInt16? = { index in
    index >= 0 && index < ns.length ? ns.character(at: index) : nil
  }
  var code = -1
  var bold = -1
  var italic = -1
  for index in 0..<ns.length {
    let char = ns.character(at: index)
    guard char == 42 || char == 96, !escapedDelimiter(ns, at: index) else { continue }
    if char == 96 {
      code = code == -1 ? index : -1
      continue
    }
    if bold == -1 && unit(index + 1) == 42 && !isHealSpace(unit(index + 2)) { bold = index }
    let next = unit(index + 1)
    if italic == -1 && !isHealWord(unit(index - 1)) && next != 42 && !isHealSpace(next) {
      italic = index
    }
  }
  var first: (at: Int, kind: HealKind)?
  for candidate in [(code, HealKind.code), (bold, HealKind.bold), (italic, HealKind.italic)]
  where candidate.0 != -1 {
    if first == nil || candidate.0 < first!.at { first = (candidate.0, candidate.1) }
  }
  return first
}

private func groupText(_ ns: NSString, _ match: NSTextCheckingResult, _ index: Int) -> String? {
  let range = match.range(at: index)
  guard range.location != NSNotFound else { return nil }
  return ns.substring(with: range)
}

private func sliceInner(_ text: String, drop: Int) -> String {
  let ns = text as NSString
  guard ns.length >= drop * 2 else { return "" }
  return ns.substring(with: NSRange(location: drop, length: ns.length - drop * 2))
}

private func backtickCount(_ text: String) -> Int {
  let ns = text as NSString
  var count = 0
  var index = 0
  while index < ns.length {
    if ns.character(at: index) == 96 { count += 1 }
    index += 1
  }
  return count
}

private func stripTrailingNewlines(_ text: String) -> String {
  let ns = text as NSString
  var end = ns.length
  while end > 0 && ns.character(at: end - 1) == 10 { end -= 1 }
  if end == ns.length { return text }
  return ns.substring(to: end)
}

private func jsLength(_ text: String) -> Int {
  (text as NSString).length
}

func jsTrim(_ text: String) -> String {
  let ns = text as NSString
  let count = ns.length
  var start = 0
  var end = count
  while start < end && isJSTrimWhitespace(ns.character(at: start)) { start += 1 }
  while end > start && isJSTrimWhitespace(ns.character(at: end - 1)) { end -= 1 }
  if start == 0 && end == count { return text }
  return ns.substring(with: NSRange(location: start, length: end - start))
}

private func isJSTrimWhitespace(_ unit: UInt16) -> Bool {
  switch unit {
  case 0x0009, 0x000A, 0x000B, 0x000C, 0x000D, 0x0020, 0x00A0, 0x1680, 0x2028, 0x2029, 0x202F,
    0x205F, 0x3000, 0xFEFF:
    return true
  case 0x2000...0x200A:
    return true
  default:
    return false
  }
}

private func asciiCaseInsensitiveEquals(_ word: String, _ expected: String) -> Bool {
  let left = Array(word.utf8)
  let right = Array(expected.utf8)
  if left.count != right.count { return false }
  for index in left.indices {
    let a = left[index] >= 65 && left[index] <= 90 ? left[index] + 32 : left[index]
    let b = right[index] >= 65 && right[index] <= 90 ? right[index] + 32 : right[index]
    if a != b { return false }
  }
  return true
}
