import Foundation

public enum AnswerInline: Equatable, Sendable {
  case run(AnswerRun)
  case citation(id: String, run: AnswerRun)
  case math(source: String, display: Bool, run: AnswerRun)
}

public struct AnswerDiffLine: Equatable, Sendable {
  public var sign: String
  public var text: String

  public init(sign: String, text: String) {
    self.sign = sign
    self.text = text
  }
}

public struct AnswerEmbed: Equatable, Sendable {
  public var id: String
  public var kind: String
  public var title: String
  public var media: String?
  public var bytes: Int?
  public var fallback: String?

  public init(
    id: String, kind: String, title: String, media: String? = nil, bytes: Int? = nil,
    fallback: String? = nil
  ) {
    self.id = id
    self.kind = kind
    self.title = title
    self.media = media
    self.bytes = bytes
    self.fallback = fallback
  }
}

public enum AnswerContent: Equatable, Sendable {
  public enum Tone: String, Equatable, Sendable {
    case note
    case tip
    case important
    case warning
    case caution
  }

  public struct Footnote: Equatable, Sendable {
    public var id: String
    public var runs: [AnswerRun]

    public init(id: String, runs: [AnswerRun]) {
      self.id = id
      self.runs = runs
    }
  }

  case callout(tone: Tone, runs: [AnswerRun])
  case footnotes(notes: [Footnote])
  case math(source: String)
  case diff(lines: [AnswerDiffLine])
  case embed(AnswerEmbed)
}

private func isJSWhitespace(_ unit: UInt16) -> Bool {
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

private func isControl(_ unit: UInt16) -> Bool {
  unit <= 0x001F || (unit >= 0x007F && unit <= 0x009F)
}

private func isAsciiDigit(_ unit: UInt16) -> Bool {
  unit >= 0x0030 && unit <= 0x0039
}

private func isIdUnit(_ unit: UInt16) -> Bool {
  (unit >= 0x0041 && unit <= 0x005A)
    || (unit >= 0x0061 && unit <= 0x007A)
    || (unit >= 0x0030 && unit <= 0x0039)
    || unit == 0x005F
    || unit == 0x002D
}

private func isPlainRun(_ run: AnswerRun) -> Bool {
  !run.link && run.href == nil && run.ref == nil && !run.code
}

private func withText(_ run: AnswerRun, _ text: String) -> AnswerRun {
  AnswerRun(
    text: text, link: run.link, href: run.href, bold: run.bold, italic: run.italic,
    code: run.code, ref: run.ref)
}

private func decodeUnits(_ units: [UInt16], _ start: Int, _ end: Int) -> String {
  if start >= end { return "" }
  return String(decoding: units[start..<end], as: UTF16.self)
}

private func asciiLower(_ units: [UInt16], _ start: Int, _ end: Int) -> String {
  if start >= end { return "" }
  var out = [UInt16]()
  out.reserveCapacity(end - start)
  for i in start..<end {
    let u = units[i]
    out.append((u >= 0x0041 && u <= 0x005A) ? u + 32 : u)
  }
  return String(decoding: out, as: UTF16.self)
}

private func trimRange(_ units: [UInt16], _ start: Int, _ end: Int) -> (Int, Int) {
  var s = start
  var e = end
  while s < e && isJSWhitespace(units[s]) { s += 1 }
  while e > s && isJSWhitespace(units[e - 1]) { e -= 1 }
  return (s, e)
}

private func hasControl(_ units: [UInt16], _ start: Int, _ end: Int) -> Bool {
  for i in start..<end {
    if isControl(units[i]) { return true }
  }
  return false
}

private func isValidEmbedKind(_ units: [UInt16], _ start: Int, _ end: Int) -> Bool {
  let len = end - start
  if len == 0 || len > 64 { return false }
  let first = units[start]
  if first < 0x0061 || first > 0x007A { return false }
  for i in (start + 1)..<end {
    let u = units[i]
    if !((u >= 0x0061 && u <= 0x007A) || (u >= 0x0030 && u <= 0x0039) || u == 0x002E || u == 0x002D)
    {
      return false
    }
  }
  return true
}

private func parseSafeNonNegativeInt(_ units: [UInt16], _ start: Int, _ end: Int) -> Int? {
  let len = end - start
  if len == 0 || len > 16 { return nil }
  if len > 1 && units[start] == 0x0030 { return nil }
  var value: Int64 = 0
  for i in start..<end {
    let u = units[i]
    if !isAsciiDigit(u) { return nil }
    value = value * 10 + Int64(u - 0x0030)
    if value > 9_007_199_254_740_991 { return nil }
  }
  return Int(value)
}

private func matchInlineMath(_ units: [UInt16]) -> (source: String, display: Bool)? {
  let len = units.count
  if len < 5 { return nil }
  let u0 = units[0]
  let u1 = units[1]
  if u0 == 0x0024 && u1 == 0x0024 {
    if units[len - 2] != 0x0024 || units[len - 1] != 0x0024 { return nil }
    var i = 2
    while i + 1 < len {
      let u = units[i]
      if u == 0x005C {
        i += 2
        continue
      }
      if u == 0x0024 && units[i + 1] == 0x0024 {
        return i > 2 && i == len - 2 ? (decodeUnits(units, 2, len - 2), true) : nil
      }
      i += 1
    }
    return nil
  }
  if u0 == 0x005C && (u1 == 0x005B || u1 == 0x0028) {
    let close: UInt16 = u1 == 0x005B ? 0x005D : 0x0029
    if units[len - 2] != 0x005C || units[len - 1] != close { return nil }
    var i = 2
    while i + 1 < len {
      if units[i] == 0x005C {
        if units[i + 1] == close {
          return i > 2 && i == len - 2
            ? (decodeUnits(units, 2, len - 2), u1 == 0x005B)
            : nil
        }
        i += 2
        continue
      }
      i += 1
    }
  }
  return nil
}

public func readAnswerInline(
  _ runs: [AnswerRun], accept: ((String) -> Bool)? = nil
) -> [AnswerInline] {
  var out: [AnswerInline] = []
  out.reserveCapacity(runs.count)
  for run in runs {
    if !isPlainRun(run) {
      out.append(.run(run))
      continue
    }
    let units = Array(run.text.utf16)
    if let math = matchInlineMath(units) {
      out.append(.math(source: math.source, display: math.display, run: run))
      continue
    }
    let len = units.count
    var last = 0
    var slashes = 0
    var i = 0
    while i < len {
      let u = units[i]
      if u == 0x005C {
        slashes += 1
        i += 1
        continue
      }
      if u == 0x005B && (slashes & 1) == 0 {
        var id: String? = nil
        var end = -1
        if i + 1 < len && units[i + 1] == 0x005E {
          var j = i + 2
          let limit = min(len, i + 2 + 64)
          while j < limit && isIdUnit(units[j]) { j += 1 }
          if j > i + 2 && j < len && units[j] == 0x005D {
            id = decodeUnits(units, i + 2, j)
            end = j + 1
          }
        } else if i + 1 < len && isAsciiDigit(units[i + 1]) {
          var j = i + 1
          let limit = min(len, i + 1 + 3)
          while j < limit && isAsciiDigit(units[j]) { j += 1 }
          if j < len && units[j] == 0x005D {
            id = decodeUnits(units, i + 1, j)
            end = j + 1
          }
        }
        if let matchedId = id, accept?(matchedId) ?? true {
          if i > last {
            out.append(.run(withText(run, decodeUnits(units, last, i))))
          }
          out.append(.citation(id: matchedId, run: withText(run, decodeUnits(units, i, end))))
          last = end
          i = end
          slashes = 0
          continue
        }
      }
      slashes = 0
      i += 1
    }
    if last == 0 {
      out.append(.run(run))
    } else if last < len {
      out.append(.run(withText(run, decodeUnits(units, last, len))))
    }
  }
  return out
}

private func readCallout(_ runs: [AnswerRun]) -> AnswerContent? {
  guard let first = runs.first else { return nil }
  if !isPlainRun(first) || first.bold || first.italic { return nil }
  let units = Array(first.text.utf16)
  if units.count < 6 || units[0] != 0x005B || units[1] != 0x0021 { return nil }
  var close = -1
  let limit = min(units.count, 12)
  for i in 2..<limit {
    if units[i] == 0x005D {
      close = i
      break
    }
  }
  if close < 3 { return nil }
  guard let tone = AnswerContent.Tone(rawValue: asciiLower(units, 2, close)) else { return nil }
  let after = close + 1
  if after == units.count {
    if runs.count > 1 { return nil }
    return .callout(tone: tone, runs: [AnswerRun(text: "")])
  }
  if !isJSWhitespace(units[after]) { return nil }
  var outRuns: [AnswerRun] = []
  if after + 1 < units.count {
    outRuns.append(AnswerRun(text: decodeUnits(units, after + 1, units.count)))
  }
  if runs.count > 1 {
    outRuns.append(contentsOf: runs[1...])
  }
  if outRuns.isEmpty {
    outRuns.append(AnswerRun(text: ""))
  }
  return .callout(tone: tone, runs: outRuns)
}

private func matchFootnoteHeader(_ units: [UInt16], _ at: Int) -> (id: String, end: Int)? {
  let len = units.count
  if at + 4 >= len || units[at] != 0x005B || units[at + 1] != 0x005E { return nil }
  var j = at + 2
  let limit = min(len, at + 2 + 64)
  while j < limit && isIdUnit(units[j]) { j += 1 }
  if j == at + 2 || j + 1 >= len { return nil }
  if units[j] != 0x005D || units[j + 1] != 0x003A { return nil }
  return (decodeUnits(units, at + 2, j), j + 2)
}

private func readFootnotes(_ runs: [AnswerRun]) -> AnswerContent? {
  guard let first = runs.first, isPlainRun(first) else { return nil }
  let firstUnits = Array(first.text.utf16)
  guard let firstMatch = matchFootnoteHeader(firstUnits, 0) else { return nil }
  var notes: [AnswerContent.Footnote] = []
  var curId = firstMatch.id
  var curRuns: [AnswerRun] = []
  for r in 0..<runs.count {
    let run = runs[r]
    if !isPlainRun(run) {
      curRuns.append(run)
      continue
    }
    let units = r == 0 ? firstUnits : Array(run.text.utf16)
    let len = units.count
    var pos = r == 0 ? firstMatch.end : 0
    if r == 0 && pos < len && units[pos] == 0x0020 && matchFootnoteHeader(units, pos + 1) == nil {
      pos += 1
    }
    var segStart = pos
    while pos < len {
      if units[pos] == 0x0020, let next = matchFootnoteHeader(units, pos + 1) {
        if pos > segStart {
          curRuns.append(withText(run, decodeUnits(units, segStart, pos)))
        }
        notes.append(
          AnswerContent.Footnote(id: curId, runs: curRuns.isEmpty ? [AnswerRun(text: "")] : curRuns)
        )
        curId = next.id
        curRuns = []
        pos = next.end
        if pos < len && units[pos] == 0x0020 && matchFootnoteHeader(units, pos + 1) == nil {
          pos += 1
        }
        segStart = pos
        continue
      }
      pos += 1
    }
    if segStart < len {
      curRuns.append(withText(run, decodeUnits(units, segStart, len)))
    }
  }
  notes.append(
    AnswerContent.Footnote(id: curId, runs: curRuns.isEmpty ? [AnswerRun(text: "")] : curRuns))
  return .footnotes(notes: notes)
}

private func readDiff(_ text: String) -> AnswerContent {
  if text.isEmpty { return .diff(lines: []) }
  var copy = text
  return copy.withUTF8 { buf in
    let len = buf.count
    var starts: [Int] = []
    var ends: [Int] = []
    var pos = 0
    while true {
      var nl = pos
      while nl < len && buf[nl] != 0x0A { nl += 1 }
      let end = nl > pos && buf[nl - 1] == 0x0D ? nl - 1 : nl
      starts.append(pos)
      ends.append(end)
      if nl == len { break }
      pos = nl + 1
    }
    let count = starts.count
    var lines: [AnswerDiffLine] = []
    lines.reserveCapacity(count)
    for i in 0..<count {
      let s = starts[i]
      let e = ends[i]
      if e == s {
        lines.append(AnswerDiffLine(sign: " ", text: ""))
        continue
      }
      let first = buf[s]
      let lineLen = e - s
      if first == 0x2B {
        if lineLen >= 4 && buf[s + 1] == 0x2B && buf[s + 2] == 0x2B && buf[s + 3] == 0x20
          && i > 0
        {
          let ps = starts[i - 1]
          let pe = ends[i - 1]
          if pe - ps >= 4 && buf[ps] == 0x2D && buf[ps + 1] == 0x2D && buf[ps + 2] == 0x2D
            && buf[ps + 3] == 0x20
          {
            lines.append(AnswerDiffLine(sign: "@", text: String(decoding: buf[s..<e], as: UTF8.self)))
            continue
          }
        }
        lines.append(
          AnswerDiffLine(sign: "+", text: String(decoding: buf[(s + 1)..<e], as: UTF8.self)))
      } else if first == 0x2D {
        if lineLen >= 4 && buf[s + 1] == 0x2D && buf[s + 2] == 0x2D && buf[s + 3] == 0x20
          && i + 1 < count
        {
          let ns = starts[i + 1]
          let ne = ends[i + 1]
          if ne - ns >= 4 && buf[ns] == 0x2B && buf[ns + 1] == 0x2B && buf[ns + 2] == 0x2B
            && buf[ns + 3] == 0x20
          {
            lines.append(AnswerDiffLine(sign: "@", text: String(decoding: buf[s..<e], as: UTF8.self)))
            continue
          }
        }
        lines.append(
          AnswerDiffLine(sign: "-", text: String(decoding: buf[(s + 1)..<e], as: UTF8.self)))
      } else if first == 0x20 {
        lines.append(
          AnswerDiffLine(sign: " ", text: String(decoding: buf[(s + 1)..<e], as: UTF8.self)))
      } else if (first == 0x40 && lineLen >= 2 && buf[s + 1] == 0x40)
        || (first == 0x64 && lineLen >= 5 && buf[s + 1] == 0x69 && buf[s + 2] == 0x66
          && buf[s + 3] == 0x66 && buf[s + 4] == 0x20)
        || (first == 0x69 && lineLen >= 6 && buf[s + 1] == 0x6E && buf[s + 2] == 0x64
          && buf[s + 3] == 0x65 && buf[s + 4] == 0x78 && buf[s + 5] == 0x20)
      {
        lines.append(AnswerDiffLine(sign: "@", text: String(decoding: buf[s..<e], as: UTF8.self)))
      } else {
        lines.append(AnswerDiffLine(sign: " ", text: String(decoding: buf[s..<e], as: UTF8.self)))
      }
    }
    return .diff(lines: lines)
  }
}

private func readEmbed(_ text: String) -> AnswerContent? {
  let units = Array(text.utf16)
  let len = units.count
  var rawId: (Int, Int)? = nil
  var rawKind: (Int, Int)? = nil
  var rawTitle: (Int, Int)? = nil
  var rawMedia: (Int, Int)? = nil
  var rawBytes: (Int, Int)? = nil
  var rawFallback: (Int, Int)? = nil

  var pos = 0
  while pos <= len {
    var nl = pos
    while nl < len && units[nl] != 0x000A { nl += 1 }
    let end = nl > pos && units[nl - 1] == 0x000D ? nl - 1 : nl
    let (ts, te) = trimRange(units, pos, end)
    if ts < te {
      var colon = -1
      for i in pos..<end {
        if units[i] == 0x003A {
          colon = i
          break
        }
      }
      if colon < 0 { return nil }
      let (ns, ne) = trimRange(units, pos, colon)
      if ns >= ne { return nil }
      let name = asciiLower(units, ns, ne)
      let valRange = trimRange(units, colon + 1, end)
      switch name {
      case "id": rawId = valRange
      case "kind": rawKind = valRange
      case "title": rawTitle = valRange
      case "media": rawMedia = valRange
      case "bytes": rawBytes = valRange
      case "fallback": rawFallback = valRange
      default: break
      }
    }
    if nl == len { break }
    pos = nl + 1
  }

  guard let (idS, idE) = rawId, idE > idS, idE - idS <= 256, !hasControl(units, idS, idE) else {
    return nil
  }
  guard let (kindS, kindE) = rawKind, isValidEmbedKind(units, kindS, kindE) else {
    return nil
  }
  guard let (titleS, titleE) = rawTitle else { return nil }
  let title = decodeUnits(units, titleS, titleE)
  let titleCp = title.unicodeScalars.count
  if titleCp == 0 || titleCp > 240 { return nil }

  var media: String? = nil
  if let (mS, mE) = rawMedia {
    if mE <= mS || mE - mS > 127 || hasControl(units, mS, mE) { return nil }
    media = decodeUnits(units, mS, mE)
  }

  var bytes: Int? = nil
  if let (bS, bE) = rawBytes {
    guard let parsed = parseSafeNonNegativeInt(units, bS, bE) else { return nil }
    bytes = parsed
  }

  var fallback: String? = nil
  if let (fS, fE) = rawFallback {
    let fb = decodeUnits(units, fS, fE)
    let fbCp = fb.unicodeScalars.count
    if fbCp == 0 || fbCp > 2000 { return nil }
    fallback = fb
  }

  return .embed(
    AnswerEmbed(
      id: decodeUnits(units, idS, idE),
      kind: decodeUnits(units, kindS, kindE),
      title: title,
      media: media,
      bytes: bytes,
      fallback: fallback
    ))
}

public func readAnswerContent(_ block: AnswerBlock) -> AnswerContent? {
  switch block {
  case .quote(let runs):
    return readCallout(runs)
  case .paragraph(let runs):
    return readFootnotes(runs)
  case .code(let text, let lang):
    if lang == "math" { return .math(source: text) }
    if lang == "diff" { return readDiff(text) }
    if lang == "embed" { return readEmbed(text) }
    return nil
  default:
    return nil
  }
}

public func readTaskItem(_ item: [AnswerRun]) -> (checked: Bool, runs: [AnswerRun])? {
  guard let first = item.first, isPlainRun(first) else { return nil }
  let units = Array(first.text.utf16)
  if units.count < 4 { return nil }
  if units[0] != 0x005B || units[2] != 0x005D || units[3] != 0x0020 { return nil }
  let mid = units[1]
  if mid != 0x0020 && mid != 0x0078 && mid != 0x0058 { return nil }
  let checked = mid != 0x0020
  var runs: [AnswerRun] = []
  if units.count > 4 {
    runs.append(withText(first, decodeUnits(units, 4, units.count)))
  }
  if item.count > 1 {
    runs.append(contentsOf: item[1...])
  }
  if runs.isEmpty {
    runs.append(withText(first, ""))
  }
  return (checked: checked, runs: runs)
}

public func answerListDepths(_ indents: [Int]) -> [Int] {
  var stack: [Int] = []
  var depths: [Int] = []
  depths.reserveCapacity(indents.count)
  for raw in indents {
    let indent = raw > 0 ? raw : 0
    while let last = stack.last, last > indent - 2 {
      stack.removeLast()
    }
    depths.append(stack.count)
    stack.append(indent)
  }
  return depths
}
