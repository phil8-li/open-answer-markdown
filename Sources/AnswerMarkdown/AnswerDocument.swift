public struct AnswerDocumentOptions: Sendable {
  /// Decides whether a context ID can be shown. Sees complete lines only, each once until a rewrite.
  /// `finish` completes the last line. If the text goes on in that line later, the longer ID is a new one.
  public var acceptReference: @Sendable (String) -> Bool
  /// Handlers for closed fences, by exact tag. They get the body and the tag. Built-in tags win.
  /// A nil result, or a block that breaks a limit of block schema v1, shows the fence as code.
  public var customFences: [String: @Sendable (String, String) -> AnswerBlock?]
  /// The longest text, in UTF-16 units.
  public var maxUnits: Int
  /// Version of the changes. Use `.v2` when all receivers can read it: they reject an unknown version.
  public var changeVersion: AnswerChangeVersion

  /// Without `acceptReference`, a context fence accepts the same IDs as `parseAnswerMarkdown`.
  public init(
    acceptReference: (@Sendable (String) -> Bool)? = nil,
    customFences: [String: @Sendable (String, String) -> AnswerBlock?] = [:], maxUnits: Int = 16_777_216,
    changeVersion: AnswerChangeVersion = .v1
  ) {
    self.acceptReference = acceptReference ?? isAnswerContextReference
    self.customFences = customFences
    self.maxUnits = maxUnits
    self.changeVersion = changeVersion
  }
}

/// An answer that is still arriving, as nodes with stable keys.
///
/// `append` costs what the new text costs. Text whose meaning is not decided yet, for example a lone `-` or
/// a table header without its separator line, is held back until it is; `finish` shows all of it.
///
/// A document is a value: a copy is a checkpoint that goes on by itself. A host that keeps an old `snapshot`,
/// or a copy of the document, makes the next update copy the lists that it changes.
public struct AnswerDocument: Sendable {
  public private(set) var snapshot = AnswerSnapshot()
  internal private(set) var work: (read: Int, copied: Int) = (0, 0)

  private let options: AnswerDocumentOptions
  private var units: [UInt16] = []
  private var hold = Hold()
  /// Units that the nodes show.
  private var shown = 0
  /// Every place where a parse can start, in order. The first one is the start of the text.
  private var boundaries = [Boundary()]
  /// Source offset of each node. A key keeps the offset from its creation.
  private var starts: [Int] = []
  private var safe = Resume()
  private var fast: Resume?
  private var fastIsGuarded = false
  /// The last line of the last node, when text without a newline goes on in it.
  private var openLine: OpenLine?
  /// The open line is a divider, or only the marks that open or close a fence.
  private var marks: OpenMarks?
  private var markScan = MarkScan()
  private var rewrites = 0
  /// Nodes before this one have their `settled` flag.
  private var flagged = 0
  /// The last ID that `finish` judged.
  private var judged: JudgedLine?
  /// The last custom fence that `finish` read, when its closing line had no newline.
  private var judgedFence: JudgedFence?
  /// The open end before `finish`, so that a longer text goes on from there.
  private var paused: Paused?

  /// More of `unit` can follow, and also spaces when `isDivider`. Nil: only white space can.
  private struct OpenMarks: Sendable {
    var unit: UInt16?
    var isDivider: Bool
  }

  private struct Paused: Sendable {
    let nodes: [AnswerNode]
    let starts: [Int]
    let boundaries: Int
    let shown: Int
    let withheld: Int
    let safe: Resume
    let fast: Resume?
    let fastIsGuarded: Bool
  }

  public init(options: AnswerDocumentOptions = .init()) {
    self.options = options
  }

  /// Adds new text. Throws `limit` or `finished`, and then nothing changed.
  public mutating func append(_ delta: String) throws -> AnswerChange {
    if snapshot.finished {
      throw AnswerDocumentError(.finished, "The document is finished. Call sync with the full text to open it again.")
    }
    try checkLimit(units.count + delta.utf16.count)
    delta.withAnswerUnits {
      units.append(contentsOf: $0)
      work.copied += $0.count
    }
    return parseMore()
  }

  /// Takes the full text: an append when it only grew, else a rewrite. Opens a finished document again.
  /// Throws `limit`, and then nothing changed.
  public mutating func sync(_ text: String) throws -> AnswerChange {
    let next = text.withAnswerUnits(Array.init)
    try checkLimit(next.count)
    let same = commonPrefix(units, next)
    if same < units.count { return rewrite(next, same: same) }
    units.append(contentsOf: next[same...])
    work.copied += next.count - same
    return parseMore()
  }

  /// Parses the end as final and settles every node. A second call changes nothing.
  public mutating func finish() -> AnswerChange {
    var edit = Edit(snapshot, options.changeVersion)
    if snapshot.finished { return edit.change(to: &snapshot) }
    let first = settledCount
    paused = Paused(
      nodes: Array(snapshot.nodes[first...]), starts: Array(starts[first...]), boundaries: boundaries.count,
      shown: shown, withheld: snapshot.withheld, safe: safe, fast: fast, fastIsGuarded: fastIsGuarded)
    parse(to: units.count, final: true, edit: &edit)
    snapshot.finished = true
    settle(edit: &edit)
    return edit.change(to: &snapshot)
  }

  private func checkLimit(_ count: Int) throws {
    if count > options.maxUnits {
      throw AnswerDocumentError(
        .limit, "The text would pass the limit of \(options.maxUnits) UTF-16 units. Finish it, or start a new document.")
    }
  }

  // MARK: Appended text

  private mutating func parseMore() -> AnswerChange {
    var edit = Edit(snapshot, options.changeVersion)
    undoFinish(edit: &edit)
    let next = units.withUnsafeBufferPointer { hold.shownEnd($0) }
    if next > shown {
      if canSkip(from: shown, to: next) {
        work.read += next - shown
        shown = next
        return edit.change(to: &snapshot)
      }
      parse(to: next, final: false, edit: &edit)
      settle(edit: &edit)
    }
    return edit.change(to: &snapshot)
  }

  /// More marks of a divider or of a fence change nothing. Trailing whitespace on an open line outside the body of a fence cannot change
  /// any block until more text follows.
  private mutating func canSkip(from start: Int, to end: Int) -> Bool {
    if let marks, (start..<end).allSatisfy({ units[$0] == marks.unit || (marks.isDivider && units[$0] == 32) }) { return true }
    if marks == nil {
      guard start > 0, !hold.inFence else { return false }
      if case .fence = safe.context { return false }
    }
    for i in start..<end {
      let u = units[i]
      if !isJSTrimWhitespace(u) || u == 10 || u == 13 || u & 0xFFFE == 0x2028 { return false }
    }
    // Only spaces can stand between the marks of a divider, and nothing between those of a fence.
    marks?.unit = nil
    return true
  }

  private func isMarkOrSpace(_ unit: UInt16) -> Bool {
    unit == 32 || unit == 45 || unit == 42 || unit == 95 || unit == 96 || unit == 126 || isJSTrimWhitespace(unit)
  }

  /// What the last line up to `end` is, when it has marks alone.
  private mutating func openMarks(to end: Int) -> OpenMarks? {
    // The end can be before the last line, or before text that `finish` showed.
    if markScan.line != hold.lineStart || markScan.at > end { markScan = MarkScan(line: hold.lineStart, at: hold.lineStart) }
    work.read += markScan.read(units, to: end)
    guard !markScan.isText, markScan.count >= 3 else { return nil }
    let (unit, isDivider) = (markScan.unit, markScan.isDivider)
    if case .fence(let fence) = safe.context, isDivider || fence.mark != unit || markScan.count < fence.width || fence.kind == .math {
      return nil
    }
    return OpenMarks(unit: markScan.isClosed ? nil : unit, isDivider: isDivider && !markScan.isClosed)
  }

  /// Puts back the open end as it was before `finish`.
  private mutating func undoFinish(edit: inout Edit) {
    guard let paused else { return }
    self.paused = nil
    snapshot.finished = false
    snapshot.withheld = paused.withheld
    boundaries.removeSubrange(paused.boundaries...)
    (shown, safe, fast, fastIsGuarded) = (paused.shown, paused.safe, paused.fast, paused.fastIsGuarded)
    let first = settledCount
    let count = starts.count - first
    flagged = first
    if count == 0 && paused.nodes.isEmpty { return }
    snapshot.nodes.replaceSubrange(first..., with: paused.nodes)
    starts.replaceSubrange(first..., with: paused.starts)
    edit.ops.append(.splice(at: first, remove: count, nodes: paused.nodes))
  }

  /// Parses from the last resume point to `end` and changes the open nodes.
  private mutating func parse(to end: Int, final: Bool, edit: inout Edit) {
    marks = nil
    if !final && growLine(to: end, edit: &edit) { return }
    // The states leave `self` first. Then their text has one owner and grows in place.
    openLine = nil
    var start = fast ?? safe
    let isFast = fast != nil
    fast = nil
    let (base, reader, extraRead) = units.withUnsafeBufferPointer { units -> (Int, BlockReader, Int) in
      var scanned = 0
      if isFast {
        if fastIsGuarded { scanned += max(0, end - start.offset) }
        if !fastIsGuarded || !units.changesTheBlockBefore(start.offset, end) {
          var reader = makeReader(units, to: end, final: final)
          if reader.read(from: &start) { return (start.node, reader, scanned) }
          scanned += reader.work.read
        }
        start = safe
      }
      var reader = makeReader(units, to: end, final: final)
      _ = reader.read(from: &start)
      return (start.node, reader, scanned)
    }
    work.read += extraRead
    take(reader)
    shown = end
    if !final && end > 0 && isMarkOrSpace(units[end - 1]) { marks = openMarks(to: end) }
    apply(reader.drafts, at: base, edit: &edit)
  }

  /// Reads new text in the last line alone. Returns false when it needs a parse, for example after a newline.
  private mutating func growLine(to end: Int, edit: inout Edit) -> Bool {
    guard var line = openLine else { return false }
    openLine = nil
    var stepWork = ParseWork()
    let growth = units.withUnsafeBufferPointer({ line.grow($0, to: end, work: &stepWork) })
    work.read += stepWork.read
    work.copied += stepWork.copied
    switch growth {
    case .none: return false
    case .unchanged: break
    case .changed(let draft):
      let last = starts.count - 1
      edit.update(&snapshot.nodes[last], at: last, with: draft)
    }
    openLine = line
    shown = end
    return true
  }

  private func makeReader(_ units: AnswerUnits, to end: Int, final: Bool) -> BlockReader {
    BlockReader(
      units, end: end, streaming: !final, options: options, after: boundaries[boundaries.count - 1],
      withheld: snapshot.withheld, judged: judged, judgedFence: judgedFence, safe: safe)
  }

  private mutating func take(_ reader: BlockReader) {
    work.read += reader.work.read
    work.copied += reader.work.copied
    boundaries.append(contentsOf: reader.boundaries)
    safe = reader.safe
    fast = reader.fast
    fastIsGuarded = reader.fastIsGuarded
    openLine = reader.openLine
    snapshot.withheld = reader.withheld
    judged = reader.judged
    judgedFence = reader.judgedFence
  }

  private var settledCount: Int { snapshot.finished ? snapshot.nodes.count : boundaries[boundaries.count - 1].nodes }

  private mutating func settle(edit: inout Edit) {
    let end = settledCount
    while flagged < end {
      let first = flagged
      while flagged < end && !snapshot.nodes[flagged].settled {
        snapshot.nodes[flagged].settled = true
        flagged += 1
      }
      if flagged > first { edit.ops.append(.settle(at: first, count: flagged - first)) } else { flagged += 1 }
    }
  }

  /// Puts the result of a parse in place of the nodes from `base`.
  private mutating func apply(_ drafts: [Draft], at base: Int, edit: inout Edit) {
    var index = 0
    while index < drafts.count && base + index < starts.count {
      let draft = drafts[index]
      if draft.start >= 0 && draft.start != starts[base + index] { break }
      edit.update(&snapshot.nodes[base + index], at: base + index, with: draft)
      index += 1
    }
    let range = base + index..<starts.count
    if index == drafts.count && range.isEmpty { return }
    // The block at the same start keeps its key, also when a block before it is new.
    let keys = Dictionary(uniqueKeysWithValues: range.map { (starts[$0], snapshot.nodes[$0].key) })
    let rest = drafts[index...]
    replace(range, with: rest, keys: rest.map { keys[$0.start] ?? newKey($0.start) }, edit: &edit)
  }

  private mutating func replace(
    _ range: Range<Int>, with drafts: ArraySlice<Draft>, keys: [String], edit: inout Edit
  ) {
    let settled = settledCount
    var nodes = zip(drafts, keys).enumerated().map { index, item in
      item.0.node(key: item.1, settled: range.lowerBound + index < settled)
    }
    starts.replaceSubrange(range, with: drafts.map(\.start))
    // A rewrite can give back nodes that are equal to the ones it parsed again.
    var range = range
    while let first = nodes.first, !range.isEmpty, sameNode(first, snapshot.nodes[range.lowerBound]) {
      nodes.removeFirst()
      range = range.dropFirst()
    }
    while let last = nodes.last, !range.isEmpty, sameNode(last, snapshot.nodes[range.upperBound - 1]) {
      nodes.removeLast()
      range = range.dropLast()
    }
    if nodes.isEmpty && range.isEmpty { return }
    snapshot.nodes.replaceSubrange(range, with: nodes)
    edit.ops.append(.splice(at: range.lowerBound, remove: range.count, nodes: nodes))
  }

  private func newKey(_ start: Int) -> String { rewrites == 0 ? "\(start)" : "\(start).\(rewrites)" }

  // MARK: Rewritten text

  /// Parses from the last boundary before the first difference to the first one after the last difference.
  private mutating func rewrite(_ next: [UInt16], same: Int) -> AnswerChange {
    var edit = Edit(snapshot, options.changeVersion)
    let old = boundaries
    let shift = next.count - units.count
    let suffix = commonSuffix(units, next, atMost: min(units.count, next.count) - same)
    units = next
    hold = Hold()
    let end = units.withUnsafeBufferPointer { hold.shownEnd($0) }
    snapshot.finished = false
    paused = nil
    marks = nil
    markScan = MarkScan()
    judged = nil
    judgedFence = nil
    // A boundary holds only while the line that proves it is unchanged and shown.
    while let last = boundaries.last, last.proof > min(same, end) { boundaries.removeLast() }
    restart()

    rewrites += 1
    let from = boundaries[boundaries.count - 1]
    let stable = next.count - suffix
    let find = { (offset: Int) -> Int? in offset < stable ? nil : old.firstIndex(endingAt: offset - shift) }
    var drafts: [Draft] = []
    var stop = find(from.offset)
    if stop == nil {
      let reader = units.withUnsafeBufferPointer { units in
        var reader = makeReader(units, to: end, final: false)
        reader.stopsAt = { find($0) != nil }
        var start = safe
        _ = reader.read(from: &start)
        return reader
      }
      take(reader)
      drafts = reader.drafts
      if reader.isStopped { stop = find(boundaries[boundaries.count - 1].offset) }
    }
    let windowEnd: Int = stop.map({ old[$0].nodes }) ?? starts.count
    let window = from.nodes..<windowEnd
    for index in window.upperBound..<starts.count { starts[index] += shift }
    if let stop {
      let last = boundaries[boundaries.count - 1]
      for boundary in old[(stop + 1)...] where boundary.proof + shift <= end {
        boundaries.append(
          Boundary(
            offset: boundary.offset + shift, nodes: boundary.nodes - old[stop].nodes + last.nodes,
            proof: boundary.proof + shift, withheld: boundary.withheld - old[stop].withheld + last.withheld))
      }
    }
    let pairs = zip(drafts, window).prefix { $0.hasType(of: snapshot.nodes[$1].block) }.map { snapshot.nodes[$1].key }
    let keys = pairs + drafts[pairs.count...].map { newKey($0.start) }
    replace(window, with: drafts[...], keys: keys, edit: &edit)
    flagged = 0
    if stop == nil {
      shown = end
      reopen(edit: &edit)
    } else {
      restart()
      reopen(edit: &edit)
      parse(to: end, final: false, edit: &edit)
    }
    settle(edit: &edit)
    return edit.change(to: &snapshot)
  }

  /// The next parse starts at the last boundary.
  private mutating func restart() {
    let last = boundaries[boundaries.count - 1]
    safe = Resume(offset: last.offset, node: last.nodes)
    fast = nil
    openLine = nil
    snapshot.withheld = last.withheld
  }

  /// Clears the flag of nodes that later text can change again.
  private mutating func reopen(edit: inout Edit) {
    guard let first = (settledCount..<starts.count).first(where: { snapshot.nodes[$0].settled }) else { return }
    for index in first..<starts.count { snapshot.nodes[index].settled = false }
    edit.ops.append(.splice(at: first, remove: starts.count - first, nodes: Array(snapshot.nodes[first...])))
  }
}

/// Parses a stored answer once: every node is settled, and the revision is 1.
public func parseAnswerDocument(_ text: String, options: AnswerDocumentOptions = .init()) throws -> AnswerSnapshot {
  var document = AnswerDocument(options: options)
  try document.load(text)
  return document.snapshot
}

extension AnswerDocument {
  fileprivate mutating func load(_ text: String) throws {
    try checkLimit(text.utf16.count)
    units = text.withAnswerUnits(Array.init)
    _ = finish()
  }
}

private func commonPrefix(_ a: [UInt16], _ b: [UInt16]) -> Int {
  let count = min(a.count, b.count)
  var i = 0
  while i < count && a[i] == b[i] { i += 1 }
  return i
}

private func commonSuffix(_ a: [UInt16], _ b: [UInt16], atMost limit: Int) -> Int {
  var i = 0
  while i < limit && a[a.count - 1 - i] == b[b.count - 1 - i] { i += 1 }
  return i
}

extension [Boundary] {
  /// Index of the boundary at an offset. Offsets only grow.
  fileprivate func firstIndex(endingAt offset: Int) -> Int? {
    var lo = 0
    var hi = count
    while lo < hi {
      let middle = (lo + hi) / 2
      if self[middle].offset < offset { lo = middle + 1 } else { hi = middle }
    }
    return lo < count && self[lo].offset == offset ? lo : nil
  }
}

extension UnsafeBufferPointer where Element == UInt16 {
  /// A pipe can make the line a table row, and a line break inside it can make it plain text.
  /// Both join it to a block that is still open before it.
  fileprivate func changesTheBlockBefore(_ start: Int, _ end: Int) -> Bool {
    for i in start..<end {
      if self[i] == 10 { return false }
      if self[i] == 124 || (self[i] == 13 && !(i + 1 < end && self[i + 1] == 10)) || self[i] & 0xFFFE == 0x2028 { return true }
    }
    return false
  }
}

// MARK: - Lines of marks

/// Tells if a line has only the marks of a divider or of a fence, and white space. Reads each unit of the line once,
/// and nothing after the first unit that makes it text.
private struct MarkScan: Sendable {
  /// Start of the line. -1: none.
  var line = -1
  /// The units before here are read.
  var at = 0
  /// The mark, or 0 before the first one.
  private(set) var unit: UInt16 = 0
  private(set) var count = 0
  /// White space ended the marks: another mark makes the line text.
  private(set) var isClosed = false
  private(set) var isText = false

  init(line: Int = -1, at: Int = 0) { (self.line, self.at) = (line, at) }

  var isDivider: Bool { unit == 45 || unit == 42 || unit == 95 }

  /// Returns the number of units that it read.
  mutating func read(_ units: [UInt16], to end: Int) -> Int {
    let start = at
    while at < end && !isText {
      let next = units[at]
      at += 1
      if count > 0 && next == unit && !isClosed {
        count += 1
      } else if isJSTrimWhitespace(next) {
        // Only spaces can stand between the marks of a divider, and nothing between those of a fence.
        if count > 0 && !(isDivider && next == 32) { isClosed = true }
      } else if count == 0 && (next == 45 || next == 42 || next == 95 || next == 96 || next == 126) {
        (unit, count) = (next, 1)
      } else {
        isText = true
      }
    }
    return at - start
  }
}

// MARK: - Held text

/// How much of a text that is still arriving can be shown. Reads each line once and its last line again.
/// A line longer than `limit` units is not held, except an unfinished context ID.
private struct Hold: Sendable {
  private static let limit = 1024

  /// Number of marks of the open fence, and the mark.
  private var fence = 0
  private var mark: UInt16 = 96
  private var isContext = false
  private var isMath = false
  var inFence: Bool { fence > 0 || isMath }
  private var isTable = false
  /// The line before has a pipe, so the next line decides between a table and text.
  private var afterPipe = false
  private var singleHeader = false
  /// Start of the line before, when it can be a table header.
  private var header = -1
  private(set) var lineStart = 0
  /// No LF between `lineStart` and here.
  private var scanned = 0

  mutating func shownEnd(_ units: AnswerUnits) -> Int {
    // A CR can be half of CRLF.
    let end = units.last == 13 ? units.count - 1 : units.count
    while true {
      let feed = units.find(10, scanned, end)
      if feed == end { break }
      read(units, lineStart, feed)
      lineStart = feed + 1
      scanned = lineStart
    }
    scanned = end
    return lastLineEnd(units, end)
  }

  private mutating func read(_ units: AnswerUnits, _ start: Int, _ end: Int) {
    let line = units.trimmed(start, end)
    let (lo, hi) = (line.lowerBound, line.upperBound)
    if fence > 0 {
      if hi - lo >= fence && line.allSatisfy({ units[$0] == mark }) {
        fence = 0
        afterPipe = false
      }
      return
    }
    if isMath {
      if units.equals("$$", lo, hi) || units.equals("\\]", lo, hi) {
        isMath = false
        afterPipe = false
      }
      return
    }
    if let width = units.fenceWidth(lo, hi) {
      fence = width
      mark = units[lo]
      let info = units.trimmed(lo + width, hi)
      let tagEnd: Int = info.first(where: { isJSTrimWhitespace(units[$0]) }) ?? info.upperBound
      isContext = units.equalsIgnoringCase("context", info.lowerBound, tagEnd)
      isTable = false
      header = -1
      return
    }
    if units.equals("$$", lo, hi) || units.equals("\\[", lo, hi) {
      isMath = true
      isTable = false
      header = -1
      return
    }
    let hasPipe = units.find(124, lo, hi) < hi
    if isTable && hasPipe { return }
    if !isTable && afterPipe && units.isTableSeparator(lo, hi, single: singleHeader) {
      isTable = true
      header = -1
      afterPipe = false
      return
    }
    header = end - start <= Self.limit && lo < hi && units[lo] == 124 ? start : -1
    isTable = false
    afterPipe = hasPipe
    singleHeader = units.singleHeader(lo, hi)
  }

  private func lastLineEnd(_ units: AnswerUnits, _ end: Int) -> Int {
    let isShort = end - lineStart <= Self.limit
    if fence > 0 && isContext { return lineStart }
    if !isShort { return end }
    let line = units.trimmed(lineStart, end)
    let (lo, hi) = (line.lowerBound, line.upperBound)
    if fence > 0 { return line.allSatisfy { units[$0] == mark } ? lineStart : end }
    if isMath {
      return hi == lo || units.equals("$", lo, hi) || units.equals("$$", lo, hi) || units.equals("\\", lo, hi)
        || units.equals("\\]", lo, hi) ? lineStart : end
    }
    if units.fenceWidth(lo, hi) != nil { return lineStart }
    let hasPipe = units.find(124, lo, hi) < hi
    // A row can show its first pipe late. Until then it looks like a paragraph after the table.
    if isTable { return hasPipe ? end : lineStart }
    if afterPipe && line.allSatisfy({ isSeparatorPart(units[$0]) }) { return header >= 0 ? header : lineStart }
    return hi == lo || units[lo] == 124 || onlyStarts(units, lo, hi) ? lineStart : end
  }

  private func isSeparatorPart(_ unit: UInt16) -> Bool {
    unit == 124 || unit == 58 || unit == 45 || unit == 32 || unit == 9
  }

  /// The line has a marker and no text: a bullet, a number, heading marks, backticks, tildes, a divider, a task box, a quote or a callout.
  /// A line that can still be only a formula waits too.
  private func onlyStarts(_ units: AnswerUnits, _ lo: Int, _ hi: Int) -> Bool {
    let first = units[lo]
    switch first {
    case 35: return hi - lo <= 3 && (lo..<hi).allSatisfy { units[$0] == 35 }
    case 96, 126: return hi - lo <= 2 && units[hi - 1] == first
    case 36: return hi - lo == 1 || units.mayBeFormula(lo, hi)
    case 92: return units.equals("\\", lo, hi) || units.equals("\\[", lo, hi)
    case 45, 42, 95:
      return (lo..<hi).allSatisfy { units[$0] == first || units[$0] == 32 }
        || (first != 95 && isTaskBox(units, lo + 1, hi))
    case 0x2022: return hi == lo + 1 || isTaskBox(units, lo + 1, hi)
    case 48...57:
      var i = lo
      while i < hi && isDigit(units[i]) { i += 1 }
      if i - lo > 9 { return false }
      if i == hi { return true }
      guard units[i] == 46 || units[i] == 41 else { return false }
      return i + 1 == hi || isTaskBox(units, i + 1, hi)
    case 62:
      var i = lo + 1
      if i == hi { return true }
      if isJSTrimWhitespace(units[i]) { i += 1 }
      guard units[i] == 91 else { return false }
      if i + 1 == hi { return true }
      guard units[i + 1] == 33 else { return false }
      i += 2
      while i < hi && (97...122).contains(units[i] | 32) { i += 1 }
      return i == hi || (i == hi - 1 && units[i] == 93)
    default: return false
    }
  }

  /// `\s+\[(?:[ xX]\]?)?` to the end.
  private func isTaskBox(_ units: AnswerUnits, _ start: Int, _ hi: Int) -> Bool {
    var i = start
    while i < hi && isJSTrimWhitespace(units[i]) { i += 1 }
    guard i > start, i < hi, units[i] == 91 else { return false }
    i += 1
    if i < hi && (units[i] == 32 || units[i] | 32 == 120) { i += 1 } else { return i == hi }
    return i == hi || (i == hi - 1 && units[i] == 93)
  }
}

// MARK: - Changes

/// Collects the operations of one update.
private struct Edit {
  var ops: [AnswerChangeOp] = []
  private var places: [Int: AnswerPlace] = [:]
  private let version: AnswerChangeVersion
  private let revision: Int
  private let finished: Bool
  private let withheld: Int

  init(_ snapshot: AnswerSnapshot, _ version: AnswerChangeVersion) {
    self.version = version
    revision = snapshot.revision
    finished = snapshot.finished
    withheld = snapshot.withheld
  }

  func change(to snapshot: inout AnswerSnapshot) -> AnswerChange {
    let finished = snapshot.finished == finished ? nil : snapshot.finished
    let withheld = snapshot.withheld == withheld ? nil : snapshot.withheld
    if !ops.isEmpty || finished != nil || withheld != nil { snapshot.revision += 1 }
    return AnswerChange(
      version: version, from: revision, to: snapshot.revision, ops: ops, places: places, finished: finished, withheld: withheld)
  }

  /// Adds the op for a change of the runs of a block, or of the item or cell at `place`.
  private mutating func add(_ edit: RunEdit, at: Int, in place: AnswerPlace? = nil) {
    if let place { places[ops.count] = place }
    switch edit {
    case .text(let run, let keep, let add): ops.append(.text(at: at, run: run, keep: keep, add: add))
    case .runs(let keep, let add): ops.append(.children(at: at, keep: keep, add: .runs(add), marks: []))
    }
  }

  /// Changes one open node in place. The payload leaves the enum first (the node is a divider for a moment),
  /// so its arrays are unique and are not copied.
  mutating func update(_ node: inout AnswerNode, at: Int, with draft: Draft) {
    switch draft.content {
    case .rows(let keep, let rows): changeRows(&node, at: at, keep: keep, to: rows)
    case .items(let keep, let items): changeItems(&node, at: at, keep: keep, to: items, marks: draft.marks)
    case .runs(let change): changeRuns(&node, at: at, by: change)
    case .cells(let row, let keep, let cells): changeCells(&node, at: at, row: row, keep: keep, to: cells)
    case .cell(let row, let cell, let change): changeCell(&node, at: at, row: row, cell: cell, by: change)
    case .item(let item, let change): changeItem(&node, at: at, item: item, by: change)
    case .text(let kept, let text): changeText(&node, at: at, keep: kept, to: text)
    case .block(let block):
      if node.indent == draft.indent && node.dropped == draft.dropped && sameText(node.info, draft.info) {
        switch (node.block, block) {
        case (.table(let header, _), .table(let newHeader, let rows)) where sameCells(header, newHeader):
          return changeRows(&node, at: at, keep: 0, to: rows)
        case (.list(let ordered, _), .list(let newOrdered, let items)) where ordered == newOrdered:
          return changeItems(&node, at: at, keep: 0, to: items, marks: draft.marks)
        case (.paragraph, .paragraph(let runs)), (.quote, .quote(let runs)):
          return changeRuns(&node, at: at, by: RunsChange(runs: runs))
        case (.heading(let level, _), .heading(let newLevel, let runs)) where level == newLevel:
          return changeRuns(&node, at: at, by: RunsChange(runs: runs))
        case (.code(_, let lang), .code(let text, let newLang)) where sameText(lang, newLang):
          return changeText(&node, at: at, keep: Kept(), to: text)
        default: if sameBlock(node.block, block) { return }
        }
      }
      node = draft.node(key: node.key, settled: node.settled)
      ops.append(.splice(at: at, remove: 1, nodes: [node]))
    }
  }

  private mutating func changeRows(_ node: inout AnswerNode, at: Int, keep: Int, to rows: [[[AnswerRun]]]) {
    guard case .table(let header, var old) = node.block else { return }
    node.block = .divider
    var same = 0
    while same < rows.count && keep + same < old.count && sameCells(old[keep + same], rows[same]) { same += 1 }
    if version == .v2 && keep + same < old.count && same < rows.count {
      changeRow(&old[keep + same], at: at, row: keep + same, keep: 0, to: rows[same])
      same += 1
    }
    if keep + same < old.count || same < rows.count {
      let add = Array(rows[same...])
      old.removeSubrange((keep + same)...)
      old.append(contentsOf: add)
      ops.append(.children(at: at, keep: keep + same, add: .rows(add), marks: []))
    }
    node.block = .table(header: header, rows: old)
  }

  private mutating func changeItems(
    _ node: inout AnswerNode, at: Int, keep: Int, to items: [[AnswerRun]], marks: [AnswerItemMark]
  ) {
    guard case .list(let ordered, var old) = node.block else { return }
    node.block = .divider
    var same = 0
    while same < items.count && keep + same < old.count && sameRuns(old[keep + same], items[same])
      && node.marks[keep + same] == marks[same]
    { same += 1 }
    if version == .v2 && keep + same < old.count && same < items.count && node.marks[keep + same] == marks[same] {
      let place = AnswerPlace.item(keep + same)
      applyRuns(RunsChange(runs: items[same]), to: &old[keep + same]) { add($0, at: at, in: place) }
      same += 1
    }
    if keep + same < old.count || same < items.count {
      let add = Array(items[same...])
      let addMarks = Array(marks[same...])
      old.removeSubrange((keep + same)...)
      old.append(contentsOf: add)
      node.marks.removeSubrange((keep + same)...)
      node.marks.append(contentsOf: addMarks)
      ops.append(.children(at: at, keep: keep + same, add: .items(add), marks: addMarks))
    }
    node.block = .list(ordered: ordered, items: old)
  }

  /// Version 2: says which cells changed, and how.
  private mutating func changeRow(_ old: inout [[AnswerRun]], at: Int, row: Int, keep: Int, to cells: [[AnswerRun]]) {
    var rest = cells[...]
    var cell = keep
    while cell < old.count, let next = rest.first {
      let place = AnswerPlace.cell(row: row, cell: cell)
      applyRuns(RunsChange(runs: next), to: &old[cell]) { add($0, at: at, in: place) }
      rest.removeFirst()
      cell += 1
    }
    if cell == old.count && rest.isEmpty { return }
    old.removeSubrange(cell...)
    old.append(contentsOf: rest)
    places[ops.count] = .row(row)
    ops.append(.children(at: at, keep: cell, add: .items(Array(rest)), marks: []))
  }

  private mutating func changeCells(_ node: inout AnswerNode, at: Int, row: Int, keep: Int, to cells: [[AnswerRun]]) {
    guard case .table(let header, var rows) = node.block else { return }
    node.block = .divider
    if version == .v2 {
      changeRow(&rows[row], at: at, row: row, keep: keep, to: cells)
    } else if !sameCells(Array(rows[row][keep...]), cells) {
      rows[row].replaceSubrange(keep..., with: cells)
      ops.append(.children(at: at, keep: row, add: .rows([rows[row]]), marks: []))
    }
    node.block = .table(header: header, rows: rows)
  }

  private mutating func changeCell(_ node: inout AnswerNode, at: Int, row: Int, cell: Int, by change: RunsChange) {
    guard case .table(let header, var rows) = node.block else { return }
    node.block = .divider
    let isNew = cell == rows[row].count
    if isNew { rows[row].append([]) }
    var isChanged = isNew
    let isV2 = version == .v2
    applyRuns(change, to: &rows[row][cell]) {
      if isV2 && !isNew { add($0, at: at, in: .cell(row: row, cell: cell)) } else { isChanged = true }
    }
    if isV2 && isNew {
      places[ops.count] = .row(row)
      ops.append(.children(at: at, keep: cell, add: .items([rows[row][cell]]), marks: []))
    } else if isChanged { ops.append(.children(at: at, keep: row, add: .rows([rows[row]]), marks: [])) }
    node.block = .table(header: header, rows: rows)
  }

  private mutating func changeItem(_ node: inout AnswerNode, at: Int, item: Int, by change: RunsChange) {
    guard case .list(let ordered, var items) = node.block else { return }
    node.block = .divider
    var isChanged = false
    let isV2 = version == .v2
    applyRuns(change, to: &items[item]) {
      if isV2 { add($0, at: at, in: .item(item)) } else { isChanged = true }
    }
    if isChanged {
      ops.append(.children(at: at, keep: item, add: .items([items[item]]), marks: [node.marks[item]]))
    }
    node.block = .list(ordered: ordered, items: items)
  }

  private mutating func changeRuns(_ node: inout AnswerNode, at: Int, by change: RunsChange) {
    var old: [AnswerRun]
    let level: Int?
    switch node.block {
    case .paragraph(let runs): (old, level) = (runs, nil)
    case .quote(let runs): (old, level) = (runs, 0)
    case .heading(let value, let runs): (old, level) = (runs, value)
    default: return
    }
    node.block = .divider
    applyRuns(change, to: &old) { add($0, at: at) }
    switch level {
    case nil: node.block = .paragraph(runs: old)
    case 0: node.block = .quote(runs: old)
    case let level?: node.block = .heading(level: level, runs: old)
    }
  }

  private mutating func changeText(_ node: inout AnswerNode, at: Int, keep: Kept, to text: String) {
    guard case .code(var old, let lang) = node.block else { return }
    node.block = .divider
    if let change = replaceTail(of: &old, after: keep, with: text) {
      ops.append(.text(at: at, run: nil, keep: change.keep, add: change.add))
    }
    node.block = .code(text: old, lang: lang)
  }
}

private enum RunEdit {
  case text(run: Int, keep: Int, add: String)
  case runs(keep: Int, [AnswerRun])
}

/// Changes the runs in place, and reports each part that is not the same as before.
private func applyRuns(_ change: RunsChange, to old: inout [AnswerRun], report: (RunEdit) -> Void) {
  var rest = change.runs[...]
  var index = change.keep
  if change.text.units > 0 {
    let next = change.joins ? rest.removeFirst().text : ""
    if let edit = replaceTail(of: &old[index].text, after: change.text, with: next) {
      report(.text(run: index, keep: edit.keep, add: edit.add))
    }
    index += 1
  }
  while index < old.count, let run = rest.first, sameStyle(old[index], run) {
    if let edit = replaceTail(of: &old[index].text, after: Kept(), with: run.text) {
      report(.text(run: index, keep: edit.keep, add: edit.add))
    }
    rest.removeFirst()
    index += 1
  }
  if index < old.count || !rest.isEmpty {
    old.removeSubrange(index...)
    old.append(contentsOf: rest)
    report(.runs(keep: index, Array(rest)))
  }
}

/// Puts `next` after the first `kept` units. Returns the change without the part that is already there.
private func replaceTail(of text: inout String, after kept: Kept, with next: String) -> (keep: Int, add: String)? {
  var next = next
  var units = kept.units
  let (same, isEqual) = text.withUTF8 { old in
    next.withUTF8 { new in
      let limit = min(old.count - kept.bytes, new.count)
      var same = 0
      while same < limit && old[kept.bytes + same] == new[same] { same += 1 }
      if same == new.count && kept.bytes + same == old.count { return (same, true) }
      func splits(_ bytes: UnsafeBufferPointer<UInt8>, _ at: Int) -> Bool { at < bytes.count && bytes[at] & 0xC0 == 0x80 }
      while same > 0 && (splits(old, kept.bytes + same) || splits(new, same)) { same -= 1 }
      for i in 0..<same where new[i] & 0xC0 != 0x80 { units += new[i] < 0xF0 ? 1 : 2 }
      return (same, false)
    }
  }
  if isEqual { return nil }
  let add = same == 0 ? next : String(next[next.utf8.index(next.startIndex, offsetBy: same)...])
  text.removeSubrange(text.utf8.index(text.startIndex, offsetBy: kept.bytes + same)...)
  text += add
  return (units, add)
}

extension Draft {
  fileprivate func node(key: String, settled: Bool) -> AnswerNode {
    guard case .block(let block) = content else { preconditionFailure("A new node starts with a whole block") }
    return AnswerNode(key: key, settled: settled, block: block, indent: indent, marks: marks, info: info, dropped: dropped)
  }

  fileprivate func hasType(of block: AnswerBlock) -> Bool {
    guard case .block(let own) = content else { return true }
    return own.type == block.type
  }
}

extension AnswerBlock {
  /// Number of the block type, without its payload.
  var type: Int {
    switch self {
    case .paragraph: return 0
    case .heading: return 1
    case .list: return 2
    case .quote: return 3
    case .code: return 4
    case .table: return 5
    case .divider: return 6
    case .options: return 7
    case .insights: return 8
    case .chart: return 9
    case .tools: return 10
    case .context: return 11
    }
  }
}

// MARK: - Exact equality

private func sameStyle(_ a: AnswerRun, _ b: AnswerRun) -> Bool {
  a.link == b.link && a.bold == b.bold && a.italic == b.italic && a.code == b.code && sameText(a.href, b.href)
    && sameText(a.ref, b.ref)
}

private func sameRuns(_ a: [AnswerRun], _ b: [AnswerRun]) -> Bool {
  a.elementsEqual(b) { sameText($0.text, $1.text) && sameStyle($0, $1) }
}

private func sameCells(_ a: [[AnswerRun]], _ b: [[AnswerRun]]) -> Bool { a.elementsEqual(b, by: sameRuns) }

private func sameTexts(_ a: [String], _ b: [String]) -> Bool { a.elementsEqual(b) { sameText($0, $1) } }

func sameBlock(_ a: AnswerBlock, _ b: AnswerBlock) -> Bool {
  switch (a, b) {
  case (.divider, .divider): return true
  case (.paragraph(let a), .paragraph(let b)), (.quote(let a), .quote(let b)): return sameRuns(a, b)
  case (.heading(let level, let a), .heading(let other, let b)): return level == other && sameRuns(a, b)
  case (.list(let ordered, let a), .list(let other, let b)): return ordered == other && sameCells(a, b)
  case (.code(let a, let lang), .code(let b, let other)): return sameText(a, b) && sameText(lang, other)
  case (.table(let header, let a), .table(let other, let b)):
    return sameCells(header, other) && a.elementsEqual(b, by: sameCells)
  case (.options(let a), .options(let b)):
    return a.elementsEqual(b) {
      sameText($0.label, $1.label) && sameText($0.prompt, $1.prompt) && $0.recommended == $1.recommended
        && sameText($0.rationale, $1.rationale)
    }
  case (.insights(let a), .insights(let b)):
    return a.elementsEqual(b) {
      sameText($0.label, $1.label) && sameText($0.value, $1.value) && sameText($0.description, $1.description)
        && sameText($0.action?.label, $1.action?.label) && sameText($0.action?.href, $1.action?.href)
    }
  case (.tools(let a), .tools(let b)):
    return a.elementsEqual(b) { sameText($0.tool, $1.tool) && sameText($0.target, $1.target) }
  case (.context(let a), .context(let b)): return sameTexts(a, b)
  case (.chart(let a), .chart(let b)):
    return sameText(a.title, b.title) && a.encodedKind == b.encodedKind && sameTexts(a.labels, b.labels)
      && a.series.elementsEqual(b.series) {
        sameText($0.label, $1.label) && $0.values.elementsEqual($1.values) { $0.bitPattern == $1.bitPattern }
      }
  default: return false
  }
}

func sameNode(_ a: AnswerNode, _ b: AnswerNode) -> Bool {
  a.key == b.key && a.settled == b.settled && a.indent == b.indent && a.marks == b.marks && a.dropped == b.dropped
    && sameText(a.info, b.info) && sameBlock(a.block, b.block)
}
