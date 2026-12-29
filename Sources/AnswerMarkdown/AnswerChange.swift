import Foundation

private let maxSafeInteger = 9_007_199_254_740_991

private func isSafeNonNegInt(_ value: Int) -> Bool {
  value >= 0 && value <= maxSafeInteger
}

private enum UndoEntry {
  case splice(at: Int, inserted: Int, removed: [AnswerNode])
  case childrenRuns(at: Int, place: AnswerPlace?, added: Int, removed: [AnswerRun])
  case childrenCells(at: Int, row: Int, added: Int, removed: [[AnswerRun]])
  case childrenItems(at: Int, added: Int, removedItems: [[AnswerRun]], removedMarks: [AnswerItemMark])
  case childrenRows(at: Int, added: Int, removed: [[[AnswerRun]]])
  case textCode(at: Int, addedUTF8Count: Int, removedTail: String)
  case textRun(at: Int, place: AnswerPlace?, run: Int, addedUTF8Count: Int, removedTail: String)
  case settle(indices: [Int])
}

private func invalid(_ message: String) -> AnswerDocumentError {
  AnswerDocumentError(.invalid, message)
}

extension AnswerDocumentError {
  /// The same cause, with what the caller of a public function can do. Other codes already say it.
  fileprivate func advising(_ action: String) -> AnswerDocumentError {
    code == .invalid ? AnswerDocumentError(.invalid, "\(message). \(action)") : self
  }
  fileprivate static let received = "Ask the sender for a snapshot."
  fileprivate static let made = "Correct the block that your app made."
}

private func unsupported(_ message: String) -> AnswerDocumentError {
  AnswerDocumentError(.version, "\(message). Update this client, or ask the sender for blocks.")
}

private func validateMark(_ mark: AnswerItemMark) throws {
  if !isSafeNonNegInt(mark.indent) {
    throw invalid("List mark indent must be a non-negative safe integer")
  }
  if let number = mark.number, !isSafeNonNegInt(number) {
    throw invalid("List mark number must be a non-negative safe integer")
  }
}

private func validateNode(_ node: AnswerNode, at index: Int) throws {
  if node.key.isEmpty {
    throw invalid("Node at index \(index) requires a non-empty key")
  }
  if !isSafeNonNegInt(node.indent) {
    throw invalid("Node at index \(index) has invalid indent")
  }
  if !isSafeNonNegInt(node.dropped) {
    throw invalid("Node at index \(index) has invalid dropped count")
  }
  if let info = node.info, info.isEmpty {
    throw invalid("Node at index \(index) has empty info")
  }
  switch node.block {
  case .list(_, let items):
    if node.indent != 0 {
      throw invalid("List node at index \(index) cannot have non-zero block indent")
    }
    if items.isEmpty {
      throw invalid("List node at index \(index) requires non-empty items")
    }
    if node.marks.count != items.count {
      throw invalid("List node at index \(index) requires marks matching items length")
    }
    for mark in node.marks { try validateMark(mark) }
  case .paragraph(let runs), .quote(let runs):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if runs.isEmpty {
      throw invalid("Node at index \(index) requires non-empty runs")
    }
  case .heading(let level, let runs):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if level < 1 || level > 3 {
      throw invalid("Heading node at index \(index) has invalid level \(level)")
    }
    if runs.isEmpty {
      throw invalid("Heading node at index \(index) requires non-empty runs")
    }
  case .table(let header, _):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if header.isEmpty {
      throw invalid("Table node at index \(index) requires non-empty header")
    }
  case .code, .divider:
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
  case .options(let options):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if options.isEmpty {
      throw invalid("Options node at index \(index) requires non-empty options")
    }
  case .insights(let items):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if items.isEmpty {
      throw invalid("Insights node at index \(index) requires non-empty items")
    }
  case .tools(let items):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if items.isEmpty {
      throw invalid("Tools node at index \(index) requires non-empty items")
    }
  case .context(let refs):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if refs.isEmpty {
      throw invalid("Context node at index \(index) requires non-empty refs")
    }
  case .chart(let chart):
    if !node.marks.isEmpty {
      throw invalid("Non-list node at index \(index) cannot have marks")
    }
    if chart.labels.isEmpty || chart.series.isEmpty {
      throw invalid("Chart node at index \(index) requires non-empty labels and series")
    }
    if chart.encodedKind.arrayDepth > maxNodeKindDepth {
      throw invalid("Chart node at index \(index) has a kind in more than \(maxNodeKindDepth) arrays")
    }
  }
}

/// The runs that an op works on: those of the block, or those at its place.
private func runsToChange(_ block: AnswerBlock, _ place: AnswerPlace?) throws -> [AnswerRun] {
  switch (place, block) {
  case (nil, .paragraph(let runs)), (nil, .heading(_, let runs)), (nil, .quote(let runs)): return runs
  case (nil, _): throw invalid("text op with run requires paragraph, heading, or quote")
  case (.item(let item)?, .list(_, let items)):
    if item < 0 || item >= items.count { throw invalid("The item of an op is out of range (length \(items.count))") }
    return items[item]
  case (.cell(let row, let cell)?, .table(_, let rows)):
    if row < 0 || row >= rows.count { throw invalid("The row of an op is out of range (length \(rows.count))") }
    if cell < 0 || cell >= rows[row].count { throw invalid("The cell of an op is out of range (length \(rows[row].count))") }
    return rows[row][cell]
  default: throw invalid("The place of an op does not fit its block type")
  }
}

/// Checks what the ops say themselves about their places. Ranges need the snapshot.
private func validatePlaces(_ change: AnswerChange) throws {
  if change.places.isEmpty { return }
  if change.version == .v1 { throw invalid("A change of version 1 cannot have places") }
  for (index, place) in change.places {
    if index < 0 || index >= change.ops.count { throw invalid("A place belongs to no op") }
    switch (change.ops[index], place) {
    case (.children(_, _, .runs, let marks), .item) where marks.isEmpty: break
    case (.children(_, _, .runs, let marks), .cell) where marks.isEmpty: break
    case (.children(_, _, .items(let cells), let marks), .row) where marks.isEmpty:
      if cells.contains(where: { $0.isEmpty }) { throw invalid("Table cell cannot be empty") }
    case (.text(_, .some, _, _), .item), (.text(_, .some, _, _), .cell): break
    default: throw invalid("The place of an op does not fit the op")
    }
  }
}

private func validateInnerChildren(_ block: AnswerBlock, _ place: AnswerPlace, keep: Int, add: AnswerChildren) throws {
  let count: Int
  if case .row(let row) = place {
    guard case .table(_, let rows) = block else { throw invalid("The place of an op does not fit its block type") }
    if row < 0 || row >= rows.count { throw invalid("The row of an op is out of range (length \(rows.count))") }
    count = rows[row].count
  } else {
    count = try runsToChange(block, place).count
    if keep == 0, case .runs(let runs) = add, runs.isEmpty { throw invalid("An item or a cell cannot become empty") }
  }
  if keep > count { throw invalid("children keep out of range (length \(count))") }
}

private enum ChildBlockKind {
  case runs, list, table
}

private func validateChildrenOp(
  node: AnswerNode, keep: Int, add: AnswerChildren, newMarks: [AnswerItemMark]
) throws -> ChildBlockKind {
  switch node.block {
  case .paragraph(let runs), .heading(_, let runs), .quote(let runs):
    if !newMarks.isEmpty {
      throw invalid("children marks is only allowed on list nodes")
    }
    guard case .runs(let addedRuns) = add else {
      throw invalid("children add type does not match run-bearing block")
    }
    if keep > runs.count {
      throw invalid("children keep \(keep) out of range (length \(runs.count))")
    }
    if keep + addedRuns.count == 0 {
      throw invalid("Block cannot become empty")
    }
    return .runs

  case .list(_, let items):
    guard case .items(let addedItems) = add else {
      throw invalid("children add type does not match list block")
    }
    if keep > items.count || keep > node.marks.count {
      throw invalid("children keep \(keep) out of range (length \(items.count))")
    }
    if newMarks.count != addedItems.count {
      throw invalid("children on list requires marks matching add length")
    }
    if keep + addedItems.count == 0 {
      throw invalid("List block cannot become empty")
    }
    for item in addedItems {
      if item.isEmpty { throw invalid("List item cannot be empty") }
    }
    for mark in newMarks { try validateMark(mark) }
    return .list

  case .table(_, let rows):
    if !newMarks.isEmpty {
      throw invalid("children marks is only allowed on list nodes")
    }
    switch add {
    case .rows(let addedRows):
      for row in addedRows {
        for cell in row {
          if cell.isEmpty { throw invalid("Table cell cannot be empty") }
        }
      }
    case .runs(let emptyRuns) where emptyRuns.isEmpty:
      // JSON encodes empty add as `[]` with no child tag; accept empty truncation on tables.
      break
    default:
      throw invalid("children add type does not match table block")
    }
    if keep > rows.count {
      throw invalid("children keep \(keep) out of range (length \(rows.count))")
    }
    return .table

  default:
    throw invalid("children op is not supported on this block type")
  }
}

private func validateRunTextOp(block: AnswerBlock, place: AnswerPlace?, run: Int, keep: Int) throws -> String.Index? {
  if run < 0 {
    throw invalid("text run \(run) must be non-negative")
  }
  let runs = try runsToChange(block, place)
  if run >= runs.count {
    throw invalid("text run \(run) out of range (length \(runs.count))")
  }
  return try utf16CutIndex(in: runs[run].text, keep: keep)
}

private func validateCodeTextOp(block: AnswerBlock, keep: Int) throws -> String.Index? {
  guard case .code(let currentText, _) = block else {
    throw invalid("text op without run requires code block")
  }
  return try utf16CutIndex(in: currentText, keep: keep)
}

private enum RunsBlockKind {
  case paragraph
  case heading(Int)
  case quote
}

private func takeRuns(_ slot: inout AnswerBlock) -> (kind: RunsBlockKind, runs: [AnswerRun]) {
  var block = AnswerBlock.divider
  swap(&slot, &block)
  switch block {
  case .paragraph(let runs): return (.paragraph, runs)
  case .heading(let level, let runs): return (.heading(level), runs)
  case .quote(let runs): return (.quote, runs)
  default: fatalError("validated above")
  }
}

private func putRuns(_ slot: inout AnswerBlock, kind: RunsBlockKind, runs: [AnswerRun]) {
  switch kind {
  case .paragraph: slot = .paragraph(runs: runs)
  case .heading(let level): slot = .heading(level: level, runs: runs)
  case .quote: slot = .quote(runs: runs)
  }
}

private func takeList(_ slot: inout AnswerBlock) -> (ordered: Bool, items: [[AnswerRun]]) {
  var block = AnswerBlock.divider
  swap(&slot, &block)
  guard case .list(let ordered, let items) = block else { fatalError("validated above") }
  return (ordered, items)
}

private func takeTable(_ slot: inout AnswerBlock) -> (header: [[AnswerRun]], rows: [[[AnswerRun]]]) {
  var block = AnswerBlock.divider
  swap(&slot, &block)
  guard case .table(let header, let rows) = block else { fatalError("validated above") }
  return (header, rows)
}

/// Changes the runs of a block, or of the item or cell at `place`. The block leaves the enum first, so its arrays have
/// one owner and `change` does not copy them.
private func withRuns(_ slot: inout AnswerBlock, _ place: AnswerPlace?, _ change: (inout [AnswerRun]) -> Void) {
  switch place {
  case nil:
    var (kind, runs) = takeRuns(&slot)
    change(&runs)
    putRuns(&slot, kind: kind, runs: runs)
  case .item(let item)?:
    var (ordered, items) = takeList(&slot)
    change(&items[item])
    slot = .list(ordered: ordered, items: items)
  case .cell(let row, let cell)?:
    var (header, rows) = takeTable(&slot)
    change(&rows[row][cell])
    slot = .table(header: header, rows: rows)
  case .row?: fatalError("validated above")
  }
}

private func takeCode(_ slot: inout AnswerBlock) -> (text: String, lang: String?) {
  var block = AnswerBlock.divider
  swap(&slot, &block)
  guard case .code(let text, let lang) = block else { fatalError("validated above") }
  return (text, lang)
}

/// Validates a UTF-16 cut offset and returns the scalar-aligned index when `keep < utf16.count`,
/// or `nil` when `keep == utf16.count` (pure append).
private func utf16CutIndex(in text: String, keep: Int) throws -> String.Index? {
  if !isSafeNonNegInt(keep) {
    throw invalid("text keep \(keep) must be a non-negative safe integer")
  }
  if keep == 0 {
    return text.isEmpty ? nil : text.startIndex
  }
  if keep > text.utf8.count {
    throw invalid("text keep \(keep) exceeds UTF-8 length \(text.utf8.count)")
  }
  let view = text.utf16
  let total = view.count
  if keep > total {
    throw invalid("text keep \(keep) exceeds length \(total)")
  }
  if keep == total {
    return nil
  }
  let utf16Index: String.UTF16View.Index
  if keep <= total / 2 {
    utf16Index = view.index(view.startIndex, offsetBy: keep)
  } else {
    utf16Index = view.index(view.endIndex, offsetBy: -(total - keep))
  }
  if keep > 0 {
    let prev = view[view.index(before: utf16Index)]
    let curr = view[utf16Index]
    if (0xD800...0xDBFF).contains(prev) && (0xDC00...0xDFFF).contains(curr) {
      throw invalid("text keep \(keep) splits a UTF-16 surrogate pair")
    }
  }
  guard let scalarIndex = utf16Index.samePosition(in: text.unicodeScalars) else {
    throw invalid("text keep \(keep) is not aligned to a Unicode scalar")
  }
  return scalarIndex
}

extension AnswerSnapshot {
  /// Changes the snapshot in place. Throws AnswerDocumentError and leaves it as it was.
  ///
  /// Note on `text` op complexity: Swift `String` is UTF-8 internally with an O(1) `utf16.count`
  /// fast path for pure ASCII strings. On strings containing non-ASCII scalars, validating a
  /// non-zero UTF-16 `keep` offset scans the string's UTF-8 buffer (linear in that single open
  /// string's length).
  public mutating func apply(_ change: AnswerChange) throws {
    do {
      try applyChecked(change)
    } catch let error as AnswerDocumentError {
      throw error.advising(AnswerDocumentError.received)
    }
  }

  private mutating func applyChecked(_ change: AnswerChange) throws {
    if !isSafeNonNegInt(revision) || !isSafeNonNegInt(withheld) {
      throw invalid("Snapshot revision and withheld must be non-negative safe integers")
    }
    if !isSafeNonNegInt(change.from) || !isSafeNonNegInt(change.to) {
      throw invalid("Change revision numbers must be non-negative safe integers")
    }
    let validTransition = change.to == change.from || change.to == change.from + 1
    if !validTransition {
      throw invalid("Invalid revision transition from \(change.from) to \(change.to)")
    }
    if let w = change.withheld, !isSafeNonNegInt(w) {
      throw invalid("Change withheld must be a non-negative safe integer")
    }
    if change.from == change.to
      && (!change.ops.isEmpty || change.finished != nil || change.withheld != nil)
    {
      throw invalid("No-op change (from == to) cannot carry ops, finished, or withheld")
    }

    // Already applied.
    if change.to <= revision {
      return
    }

    // Gap check.
    if change.from != revision {
      throw AnswerDocumentError(
        .gap, "Revision gap: snapshot is at \(revision), change starts at \(change.from). Ask the sender for a snapshot.")
    }

    try validatePlaces(change)
    let opCount = change.ops.count
    var undo: [UndoEntry] = []
    if opCount > 1 {
      undo.reserveCapacity(opCount - 1)
    }

    do {
      for opIndex in 0..<opCount {
        let trackUndo = opIndex < opCount - 1
        let place = change.places[opIndex]
        switch change.ops[opIndex] {
        case .splice(let at, let remove, let newNodes):
          if at < 0 || at > nodes.count {
            throw invalid("splice at \(at) out of range (length \(nodes.count))")
          }
          if remove < 0 || remove > nodes.count - at {
            throw invalid("splice remove \(remove) out of range at \(at) (length \(nodes.count))")
          }
          for (i, node) in newNodes.enumerated() {
            try validateNode(node, at: i)
          }
          if trackUndo {
            let removed = remove == 0 ? [] : Array(nodes[at..<(at + remove)])
            undo.append(.splice(at: at, inserted: newNodes.count, removed: removed))
          }
          if at == nodes.count && remove == 0 {
            nodes.append(contentsOf: newNodes)
          } else if remove == newNodes.count {
            for j in 0..<remove { nodes[at + j] = newNodes[j] }
          } else {
            nodes.replaceSubrange(at..<(at + remove), with: newNodes)
          }

        case .children(let at, let keep, let add, let newMarks):
          if at < 0 || at >= nodes.count {
            throw invalid("children at \(at) out of range (length \(nodes.count))")
          }
          if nodes[at].settled {
            throw invalid("Cannot apply children op to settled node at \(at)")
          }
          if keep < 0 {
            throw invalid("children keep \(keep) must be non-negative")
          }
          if let place {
            try applyInnerChildren(at: at, place: place, keep: keep, add: add, trackUndo: trackUndo, undo: &undo)
          } else {
            try applyChildren(at: at, keep: keep, add: add, newMarks: newMarks, trackUndo: trackUndo, undo: &undo)
          }

        case .text(let at, let run, let keep, let add):
          if at < 0 || at >= nodes.count {
            throw invalid("text at \(at) out of range (length \(nodes.count))")
          }
          if nodes[at].settled {
            throw invalid("Cannot apply text op to settled node at \(at)")
          }
          try applyText(at: at, place: place, run: run, keep: keep, add: add, trackUndo: trackUndo, undo: &undo)

        case .settle(let at, let count):
          if at < 0 || at >= nodes.count {
            throw invalid("settle at \(at) out of range (length \(nodes.count))")
          }
          if count < 1 || count > nodes.count - at {
            throw invalid("settle count \(count) out of range at \(at) (length \(nodes.count))")
          }
          var changed: [Int] = []
          for i in at..<(at + count) {
            if !nodes[i].settled {
              nodes[i].settled = true
              if trackUndo { changed.append(i) }
            }
          }
          if trackUndo && !changed.isEmpty {
            undo.append(.settle(indices: changed))
          }
        }
      }
    } catch {
      rollback(undo)
      throw error
    }

    if let finished = change.finished { self.finished = finished }
    if let withheld = change.withheld { self.withheld = withheld }
    self.revision = change.to
  }

  private mutating func applyInnerChildren(
    at: Int, place: AnswerPlace, keep: Int, add: AnswerChildren, trackUndo: Bool, undo: inout [UndoEntry]
  ) throws {
    // In a separate call, as in `applyChildren`.
    try validateInnerChildren(nodes[at].block, place, keep: keep, add: add)
    if case .row(let row) = place {
      guard case .items(let cells) = add else { fatalError("validated above") }
      var (header, rows) = takeTable(&nodes[at].block)
      if trackUndo { undo.append(.childrenCells(at: at, row: row, added: cells.count, removed: Array(rows[row][keep...]))) }
      rows[row].removeSubrange(keep...)
      rows[row].append(contentsOf: cells)
      nodes[at].block = .table(header: header, rows: rows)
    } else {
      guard case .runs(let added) = add else { fatalError("validated above") }
      withRuns(&nodes[at].block, place) { runs in
        if trackUndo { undo.append(.childrenRuns(at: at, place: place, added: added.count, removed: Array(runs[keep...]))) }
        runs.removeSubrange(keep...)
        runs.append(contentsOf: added)
      }
    }
  }

  private mutating func applyChildren(
    at: Int, keep: Int, add: AnswerChildren, newMarks: [AnswerItemMark],
    trackUndo: Bool, undo: inout [UndoEntry]
  ) throws {
    // Validate in a separate call so no borrow/retain on nodes[at].block survives into mutation.
    let blockKind = try validateChildrenOp(
      node: nodes[at], keep: keep, add: add, newMarks: newMarks)

    switch blockKind {
    case .runs:
      guard case .runs(let addedRuns) = add else { fatalError("validated above") }
      var (kind, runs) = takeRuns(&nodes[at].block)
      if trackUndo {
        let removed = keep < runs.count ? Array(runs[keep...]) : []
        undo.append(.childrenRuns(at: at, place: nil, added: addedRuns.count, removed: removed))
      }
      if keep < runs.count { runs.removeSubrange(keep...) }
      runs.append(contentsOf: addedRuns)
      putRuns(&nodes[at].block, kind: kind, runs: runs)

    case .list:
      guard case .items(let addedItems) = add else { fatalError("validated above") }
      var (ordered, items) = takeList(&nodes[at].block)
      if trackUndo {
        let removedItems = keep < items.count ? Array(items[keep...]) : []
        let removedMarks = keep < nodes[at].marks.count ? Array(nodes[at].marks[keep...]) : []
        undo.append(
          .childrenItems(
            at: at, added: addedItems.count, removedItems: removedItems, removedMarks: removedMarks)
        )
      }
      if keep < items.count { items.removeSubrange(keep...) }
      items.append(contentsOf: addedItems)
      if keep < nodes[at].marks.count { nodes[at].marks.removeSubrange(keep...) }
      nodes[at].marks.append(contentsOf: newMarks)
      nodes[at].block = .list(ordered: ordered, items: items)

    case .table:
      let addedRows: [[[AnswerRun]]]
      if case .rows(let r) = add {
        addedRows = r
      } else {
        addedRows = []
      }
      var (header, rows) = takeTable(&nodes[at].block)
      if trackUndo {
        let removed = keep < rows.count ? Array(rows[keep...]) : []
        undo.append(.childrenRows(at: at, added: addedRows.count, removed: removed))
      }
      if keep < rows.count { rows.removeSubrange(keep...) }
      if !addedRows.isEmpty { rows.append(contentsOf: addedRows) }
      nodes[at].block = .table(header: header, rows: rows)
    }
  }

  private mutating func applyText(
    at: Int, place: AnswerPlace?, run: Int?, keep: Int, add: String, trackUndo: Bool, undo: inout [UndoEntry]
  ) throws {
    if let run {
      let cutIndex = try validateRunTextOp(block: nodes[at].block, place: place, run: run, keep: keep)
      withRuns(&nodes[at].block, place) { runs in
        let removedTail = (trackUndo && cutIndex != nil) ? String(runs[run].text[cutIndex!...]) : ""
        if let cutIndex { runs[run].text.removeSubrange(cutIndex...) }
        if !add.isEmpty { runs[run].text.append(add) }
        if trackUndo {
          undo.append(
            .textRun(at: at, place: place, run: run, addedUTF8Count: add.utf8.count, removedTail: removedTail))
        }
      }
    } else {
      let cutIndex = try validateCodeTextOp(block: nodes[at].block, keep: keep)
      var (text, lang) = takeCode(&nodes[at].block)
      let removedTail = (trackUndo && cutIndex != nil) ? String(text[cutIndex!...]) : ""
      if let cutIndex { text.removeSubrange(cutIndex...) }
      if !add.isEmpty { text.append(add) }
      if trackUndo {
        undo.append(.textCode(at: at, addedUTF8Count: add.utf8.count, removedTail: removedTail))
      }
      nodes[at].block = .code(text: text, lang: lang)
    }
  }

  private mutating func rollback(_ entries: [UndoEntry]) {
    for entry in entries.reversed() {
      switch entry {
      case .splice(let at, let inserted, let removed):
        nodes.replaceSubrange(at..<(at + inserted), with: removed)

      case .childrenRuns(let at, let place, let added, let removed):
        withRuns(&nodes[at].block, place) { runs in
          if added > 0 { runs.removeLast(added) }
          if !removed.isEmpty { runs.append(contentsOf: removed) }
        }

      case .childrenCells(let at, let row, let added, let removed):
        var (header, rows) = takeTable(&nodes[at].block)
        rows[row].removeLast(added)
        rows[row].append(contentsOf: removed)
        nodes[at].block = .table(header: header, rows: rows)

      case .childrenItems(let at, let added, let removedItems, let removedMarks):
        var (ordered, items) = takeList(&nodes[at].block)
        if added > 0 {
          items.removeLast(added)
          nodes[at].marks.removeLast(added)
        }
        if !removedItems.isEmpty {
          items.append(contentsOf: removedItems)
          nodes[at].marks.append(contentsOf: removedMarks)
        }
        nodes[at].block = .list(ordered: ordered, items: items)

      case .childrenRows(let at, let added, let removed):
        var (header, rows) = takeTable(&nodes[at].block)
        if added > 0 { rows.removeLast(added) }
        if !removed.isEmpty { rows.append(contentsOf: removed) }
        nodes[at].block = .table(header: header, rows: rows)

      case .textCode(let at, let addedUTF8Count, let removedTail):
        var (text, lang) = takeCode(&nodes[at].block)
        if addedUTF8Count > 0 {
          let cut = text.utf8.index(text.utf8.endIndex, offsetBy: -addedUTF8Count)
          text.removeSubrange(cut...)
        }
        if !removedTail.isEmpty { text.append(removedTail) }
        nodes[at].block = .code(text: text, lang: lang)

      case .textRun(let at, let place, let run, let addedUTF8Count, let removedTail):
        withRuns(&nodes[at].block, place) { runs in
          if addedUTF8Count > 0 {
            let cut = runs[run].text.utf8.index(
              runs[run].text.utf8.endIndex, offsetBy: -addedUTF8Count)
            runs[run].text.removeSubrange(cut...)
          }
          if !removedTail.isEmpty { runs[run].text.append(removedTail) }
        }

      case .settle(let indices):
        for i in indices { nodes[i].settled = false }
      }
    }
  }

  /// Independent v1 blocks for schema v1 consumers.
  public var blocks: [AnswerBlock] {
    nodes.map(\.block)
  }

  /// Decodes a v1 snapshot JSON payload.
  ///
  /// Known gap: Swift `AnswerOption` omits `description`, `icon`, and `accent`, and
  /// `.options` omits `prompt`. Those fields can only be produced by a TypeScript host
  /// callback and are validated as strings then dropped on decode.
  public init(json: Data) throws {
    let decoder = JSONDecoder()
    do {
      let wire = try decoder.decode(WireSnapshot.self, from: json)
      self = wire.value
    } catch let error as AnswerDocumentError {
      throw error.advising(AnswerDocumentError.received)
    } catch {
      throw invalid("The snapshot is broken JSON, or a field is missing or has another type").advising(AnswerDocumentError.received)
    }
  }

  /// Encodes this snapshot as v1 JSON.
  public func json() throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    do {
      return try encoder.encode(WireSnapshot(value: self))
    } catch let error as AnswerDocumentError {
      throw error.advising(AnswerDocumentError.made)
    } catch {
      throw invalid("The snapshot cannot be written as JSON").advising(AnswerDocumentError.made)
    }
  }
}

extension AnswerChange {
  /// Decodes a change of version 1 or 2.
  ///
  /// Known gap: Swift `AnswerOption` omits `description`, `icon`, and `accent`, and
  /// `.options` omits `prompt`. Those fields can only be produced by a TypeScript host
  /// callback and are validated as strings then dropped on decode.
  public init(json: Data) throws {
    let decoder = JSONDecoder()
    do {
      let wire = try decoder.decode(WireChange.self, from: json)
      self = wire.value
    } catch let error as AnswerDocumentError {
      throw error.advising(AnswerDocumentError.received)
    } catch {
      throw invalid("The change is broken JSON, or a field is missing or has another type").advising(AnswerDocumentError.received)
    }
  }

  /// Encodes this change as JSON of its `version`.
  public func json() throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    do {
      return try encoder.encode(WireChange(value: self))
    } catch let error as AnswerDocumentError {
      throw error.advising(AnswerDocumentError.made)
    } catch {
      throw invalid("The change cannot be written as JSON").advising(AnswerDocumentError.made)
    }
  }
}

// MARK: - Private strict Codable wire types

private struct RawKey: CodingKey, Hashable {
  var stringValue: String
  var intValue: Int? { nil }
  init(_ value: String) { self.stringValue = value }
  init?(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

private func checkAllowedKeys(
  _ container: KeyedDecodingContainer<RawKey>, context: String, allow: (String) -> Bool
) throws {
  for key in container.allKeys {
    if !allow(key.stringValue) {
      throw invalid("Unexpected property '\(key.stringValue)' in \(context)")
    }
  }
}

/// Returns the version, when it is one of `known`.
private func checkVersion(
  _ container: KeyedDecodingContainer<RawKey>, context: String, known: ClosedRange<Int>
) throws -> Int {
  let key = RawKey("v")
  guard container.contains(key) else {
    throw unsupported("Missing version field 'v' in \(context)")
  }
  do {
    let version = try container.decode(Int.self, forKey: key)
    if !known.contains(version) {
      throw unsupported("Unsupported \(context) version: \(version)")
    }
    return version
  } catch let error as AnswerDocumentError {
    throw error
  } catch {
    throw unsupported("Unsupported \(context) version")
  }
}

private func decodeNonNullIfPresent<T: Decodable>(
  _ type: T.Type, from container: KeyedDecodingContainer<RawKey>, forKey key: String
) throws -> T? {
  let rawKey = RawKey(key)
  guard container.contains(rawKey) else { return nil }
  return try container.decode(type, forKey: rawKey)
}

private struct WireItemMark: Codable {
  let value: AnswerItemMark

  init(value: AnswerItemMark) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerItemMark") { $0 == "indent" || $0 == "number" }
    let indent = try c.decode(Int.self, forKey: RawKey("indent"))
    let number = try decodeNonNullIfPresent(Int.self, from: c, forKey: "number")
    let mark = AnswerItemMark(indent: indent, number: number)
    try validateMark(mark)
    self.value = mark
  }

  func encode(to encoder: Encoder) throws {
    try validateMark(value)
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.indent, forKey: RawKey("indent"))
    if let number = value.number {
      try c.encode(number, forKey: RawKey("number"))
    }
  }
}

private struct WireRun: Codable {
  let value: AnswerRun

  init(value: AnswerRun) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerRun") {
      switch $0 {
      case "text", "link", "href", "bold", "italic", "code", "ref": return true
      default: return false
      }
    }
    let text = try c.decode(String.self, forKey: RawKey("text"))
    let link = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "link") ?? false
    let href = try decodeNonNullIfPresent(String.self, from: c, forKey: "href")
    let bold = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "bold") ?? false
    let italic = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "italic") ?? false
    let code = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "code") ?? false
    let ref = try decodeNonNullIfPresent(String.self, from: c, forKey: "ref")
    self.value = AnswerRun(
      text: text, link: link, href: href, bold: bold, italic: italic, code: code, ref: ref)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.text, forKey: RawKey("text"))
    if value.link { try c.encode(true, forKey: RawKey("link")) }
    if let href = value.href { try c.encode(href, forKey: RawKey("href")) }
    if value.bold { try c.encode(true, forKey: RawKey("bold")) }
    if value.italic { try c.encode(true, forKey: RawKey("italic")) }
    if value.code { try c.encode(true, forKey: RawKey("code")) }
    if let ref = value.ref { try c.encode(ref, forKey: RawKey("ref")) }
  }
}

private struct WireOption: Codable {
  let value: AnswerOption

  init(value: AnswerOption) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerOption") {
      switch $0 {
      case "label", "prompt", "recommended", "rationale", "description", "icon", "accent":
        return true
      default: return false
      }
    }
    let label = try c.decode(String.self, forKey: RawKey("label"))
    let prompt = try c.decode(String.self, forKey: RawKey("prompt"))
    let recommended =
      try decodeNonNullIfPresent(Bool.self, from: c, forKey: "recommended") ?? false
    let rationale = try decodeNonNullIfPresent(String.self, from: c, forKey: "rationale")
    // Validate TS-only optional fields if present, then drop them.
    _ = try decodeNonNullIfPresent(String.self, from: c, forKey: "description")
    _ = try decodeNonNullIfPresent(String.self, from: c, forKey: "icon")
    _ = try decodeNonNullIfPresent(String.self, from: c, forKey: "accent")
    self.value = AnswerOption(
      label: label, prompt: prompt, recommended: recommended, rationale: rationale)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.label, forKey: RawKey("label"))
    try c.encode(value.prompt, forKey: RawKey("prompt"))
    if value.recommended { try c.encode(true, forKey: RawKey("recommended")) }
    if let rationale = value.rationale { try c.encode(rationale, forKey: RawKey("rationale")) }
  }
}

private struct WireInsightAction: Codable {
  let value: AnswerInsight.Action

  init(value: AnswerInsight.Action) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerInsightAction") { $0 == "label" || $0 == "href" }
    let label = try c.decode(String.self, forKey: RawKey("label"))
    let href = try c.decode(String.self, forKey: RawKey("href"))
    self.value = AnswerInsight.Action(label: label, href: href)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.label, forKey: RawKey("label"))
    try c.encode(value.href, forKey: RawKey("href"))
  }
}

private struct WireInsight: Codable {
  let value: AnswerInsight

  init(value: AnswerInsight) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerInsight") {
      switch $0 {
      case "label", "value", "description", "action": return true
      default: return false
      }
    }
    let label = try c.decode(String.self, forKey: RawKey("label"))
    let value = try c.decode(String.self, forKey: RawKey("value"))
    let description = try decodeNonNullIfPresent(String.self, from: c, forKey: "description")
    let action =
      try decodeNonNullIfPresent(WireInsightAction.self, from: c, forKey: "action")?.value
    self.value = AnswerInsight(
      label: label, value: value, description: description, action: action)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.label, forKey: RawKey("label"))
    try c.encode(value.value, forKey: RawKey("value"))
    if let description = value.description {
      try c.encode(description, forKey: RawKey("description"))
    }
    if let action = value.action {
      try c.encode(WireInsightAction(value: action), forKey: RawKey("action"))
    }
  }
}

private struct WireToolRun: Codable {
  let value: AnswerToolRun

  init(value: AnswerToolRun) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerToolRun") { $0 == "tool" || $0 == "target" }
    let tool = try c.decode(String.self, forKey: RawKey("tool"))
    let target = try decodeNonNullIfPresent(String.self, from: c, forKey: "target")
    self.value = AnswerToolRun(tool: tool, target: target)
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.tool, forKey: RawKey("tool"))
    if let target = value.target { try c.encode(target, forKey: RawKey("target")) }
  }
}

private struct WireChartSeries: Codable {
  let value: AnswerChartSeries

  init(value: AnswerChartSeries) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "ChartSeries") { $0 == "label" || $0 == "values" }
    let label = try c.decode(String.self, forKey: RawKey("label"))
    let values = try c.decode([Double].self, forKey: RawKey("values"))
    if values.isEmpty || values.contains(where: { !$0.isFinite }) {
      throw invalid("Chart series values must be non-empty finite numbers")
    }
    self.value = AnswerChartSeries(label: label, values: values)
  }

  func encode(to encoder: Encoder) throws {
    if value.values.contains(where: { !$0.isFinite }) {
      throw invalid("Chart series contains non-finite number")
    }
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.label, forKey: RawKey("label"))
    try c.encode(value.values, forKey: RawKey("values"))
  }
}

private struct WireChartKind: Codable {
  let canonical: String
  let encoded: JSONTree

  init(canonical: String, encoded: JSONTree) {
    self.canonical = canonical
    self.encoded = encoded
  }

  // Both ways walk the arrays in a loop: a thread of 512 KB has no room for 500 nested calls in a debug build.
  init(from decoder: Decoder) throws {
    if let single = try? decoder.singleValueContainer(), let text = try? single.decode(String.self) {
      self.init(canonical: try Self.checked(text), encoded: .string(text))
      return
    }
    var array = try decoder.unkeyedContainer()
    var depth = 1
    while true {
      if depth > maxNodeKindDepth {
        throw invalid("chart.kind nesting exceeds the limit of \(maxNodeKindDepth)")
      }
      guard !array.isAtEnd else { throw invalid("chart.kind array must have exactly 1 element") }
      let text = try? array.decode(String.self)
      let inner = text == nil ? try array.nestedUnkeyedContainer() : nil
      guard array.isAtEnd else { throw invalid("chart.kind array must have exactly 1 element") }
      if let text {
        var tree = JSONTree.string(try Self.checked(text))
        for _ in 0..<depth { tree = .array([tree]) }
        self.init(canonical: text, encoded: tree)
        return
      }
      if let inner { array = inner }
      depth += 1
    }
  }

  private static func checked(_ text: String) throws -> String {
    guard ["bar", "line", "area", "pie"].contains(text) else { throw invalid("Unknown chart kind") }
    return text
  }

  func encode(to encoder: Encoder) throws {
    var name = encoded
    var depth = 0
    while case .array(let items) = name, items.count == 1, depth <= maxNodeKindDepth {
      name = items[0]
      depth += 1
    }
    if depth > maxNodeKindDepth {
      throw invalid("chart.kind nesting exceeds the limit of \(maxNodeKindDepth)")
    }
    guard case .string(let text) = name else { throw invalid("Invalid chart.kind representation") }
    if depth == 0 {
      var single = encoder.singleValueContainer()
      return try single.encode(text)
    }
    var array = encoder.unkeyedContainer()
    for _ in 1..<depth { array = array.nestedUnkeyedContainer() }
    try array.encode(text)
  }
}

private struct WireBlock: Codable {
  let value: AnswerBlock

  init(value: AnswerBlock) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    let type = try c.decode(String.self, forKey: RawKey("type"))
    switch type {
    case "p":
      try checkAllowedKeys(c, context: "ParagraphBlock") { $0 == "type" || $0 == "runs" }
      let runs = try c.decode([WireRun].self, forKey: RawKey("runs")).map(\.value)
      if runs.isEmpty { throw invalid("ParagraphBlock runs must be non-empty") }
      self.value = .paragraph(runs: runs)

    case "heading":
      try checkAllowedKeys(c, context: "HeadingBlock") {
        $0 == "type" || $0 == "level" || $0 == "runs"
      }
      let level = try c.decode(Int.self, forKey: RawKey("level"))
      if level < 1 || level > 3 { throw invalid("HeadingBlock level must be 1, 2, or 3") }
      let runs = try c.decode([WireRun].self, forKey: RawKey("runs")).map(\.value)
      if runs.isEmpty { throw invalid("HeadingBlock runs must be non-empty") }
      self.value = .heading(level: level, runs: runs)

    case "list":
      try checkAllowedKeys(c, context: "ListBlock") {
        $0 == "type" || $0 == "ordered" || $0 == "items"
      }
      let ordered = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "ordered") ?? false
      let items = try c.decode([[WireRun]].self, forKey: RawKey("items")).map { $0.map(\.value) }
      if items.isEmpty || items.contains(where: \.isEmpty) {
        throw invalid("ListBlock items must be non-empty arrays of runs")
      }
      self.value = .list(ordered: ordered, items: items)

    case "quote":
      try checkAllowedKeys(c, context: "QuoteBlock") { $0 == "type" || $0 == "runs" }
      let runs = try c.decode([WireRun].self, forKey: RawKey("runs")).map(\.value)
      if runs.isEmpty { throw invalid("QuoteBlock runs must be non-empty") }
      self.value = .quote(runs: runs)

    case "code":
      try checkAllowedKeys(c, context: "CodeBlock") {
        $0 == "type" || $0 == "text" || $0 == "lang"
      }
      let text = try c.decode(String.self, forKey: RawKey("text"))
      let lang = try decodeNonNullIfPresent(String.self, from: c, forKey: "lang")
      self.value = .code(text: text, lang: lang)

    case "table":
      try checkAllowedKeys(c, context: "TableBlock") {
        $0 == "type" || $0 == "header" || $0 == "rows"
      }
      let header = try c.decode([[WireRun]].self, forKey: RawKey("header")).map { $0.map(\.value) }
      if header.isEmpty || header.contains(where: \.isEmpty) {
        throw invalid("TableBlock header must contain non-empty cells")
      }
      let rows = try c.decode([[[WireRun]]].self, forKey: RawKey("rows")).map { row in
        row.map { $0.map(\.value) }
      }
      for row in rows {
        if row.contains(where: \.isEmpty) { throw invalid("TableBlock cell must be non-empty") }
      }
      self.value = .table(header: header, rows: rows)

    case "divider":
      try checkAllowedKeys(c, context: "DividerBlock") { $0 == "type" }
      self.value = .divider

    case "options":
      try checkAllowedKeys(c, context: "OptionsBlock") {
        $0 == "type" || $0 == "prompt" || $0 == "options"
      }
      // Validate TS-only prompt field if present, then drop it.
      _ = try decodeNonNullIfPresent(String.self, from: c, forKey: "prompt")
      let options = try c.decode([WireOption].self, forKey: RawKey("options")).map(\.value)
      if options.isEmpty { throw invalid("OptionsBlock options must be non-empty") }
      self.value = .options(options)

    case "insights":
      try checkAllowedKeys(c, context: "InsightsBlock") { $0 == "type" || $0 == "items" }
      let items = try c.decode([WireInsight].self, forKey: RawKey("items")).map(\.value)
      if items.isEmpty { throw invalid("InsightsBlock items must be non-empty") }
      self.value = .insights(items)

    case "chart":
      try checkAllowedKeys(c, context: "ChartBlock") {
        switch $0 {
        case "type", "title", "kind", "labels", "series": return true
        default: return false
        }
      }
      let title = try c.decode(String.self, forKey: RawKey("title"))
      let kind = try c.decode(WireChartKind.self, forKey: RawKey("kind"))
      let labels = try c.decode([String].self, forKey: RawKey("labels"))
      let series = try c.decode([WireChartSeries].self, forKey: RawKey("series")).map(\.value)
      if labels.isEmpty || series.isEmpty {
        throw invalid("ChartBlock requires non-empty labels and series")
      }
      self.value = .chart(
        AnswerChart(
          title: title, kind: kind.canonical, labels: labels, series: series,
          encodedKind: kind.encoded))

    case "tools":
      try checkAllowedKeys(c, context: "ToolsBlock") { $0 == "type" || $0 == "items" }
      let items = try c.decode([WireToolRun].self, forKey: RawKey("items")).map(\.value)
      if items.isEmpty { throw invalid("ToolsBlock items must be non-empty") }
      self.value = .tools(items)

    case "context":
      try checkAllowedKeys(c, context: "ContextBlock") { $0 == "type" || $0 == "refs" }
      let refs = try c.decode([String].self, forKey: RawKey("refs"))
      if refs.isEmpty { throw invalid("ContextBlock refs must be non-empty") }
      self.value = .context(refs: refs)

    default:
      throw invalid("Unknown block type '\(type)'")
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    switch value {
    case .paragraph(let runs):
      try c.encode("p", forKey: RawKey("type"))
      try c.encode(runs.map(WireRun.init), forKey: RawKey("runs"))
    case .heading(let level, let runs):
      try c.encode("heading", forKey: RawKey("type"))
      try c.encode(level, forKey: RawKey("level"))
      try c.encode(runs.map(WireRun.init), forKey: RawKey("runs"))
    case .list(let ordered, let items):
      try c.encode("list", forKey: RawKey("type"))
      if ordered { try c.encode(true, forKey: RawKey("ordered")) }
      try c.encode(items.map { $0.map(WireRun.init) }, forKey: RawKey("items"))
    case .quote(let runs):
      try c.encode("quote", forKey: RawKey("type"))
      try c.encode(runs.map(WireRun.init), forKey: RawKey("runs"))
    case .code(let text, let lang):
      try c.encode("code", forKey: RawKey("type"))
      try c.encode(text, forKey: RawKey("text"))
      if let lang { try c.encode(lang, forKey: RawKey("lang")) }
    case .table(let header, let rows):
      try c.encode("table", forKey: RawKey("type"))
      try c.encode(header.map { $0.map(WireRun.init) }, forKey: RawKey("header"))
      try c.encode(rows.map { $0.map { $0.map(WireRun.init) } }, forKey: RawKey("rows"))
    case .divider:
      try c.encode("divider", forKey: RawKey("type"))
    case .options(let options):
      try c.encode("options", forKey: RawKey("type"))
      try c.encode(options.map(WireOption.init), forKey: RawKey("options"))
    case .insights(let items):
      try c.encode("insights", forKey: RawKey("type"))
      try c.encode(items.map(WireInsight.init), forKey: RawKey("items"))
    case .chart(let chart):
      try c.encode("chart", forKey: RawKey("type"))
      try c.encode(chart.title, forKey: RawKey("title"))
      try c.encode(
        WireChartKind(canonical: chart.kind, encoded: chart.encodedKind), forKey: RawKey("kind"))
      try c.encode(chart.labels, forKey: RawKey("labels"))
      try c.encode(chart.series.map(WireChartSeries.init), forKey: RawKey("series"))
    case .tools(let items):
      try c.encode("tools", forKey: RawKey("type"))
      try c.encode(items.map(WireToolRun.init), forKey: RawKey("items"))
    case .context(let refs):
      try c.encode("context", forKey: RawKey("type"))
      try c.encode(refs, forKey: RawKey("refs"))
    }
  }
}

private struct WireNode: Codable {
  let value: AnswerNode

  init(value: AnswerNode) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    try checkAllowedKeys(c, context: "AnswerNode") {
      switch $0 {
      case "key", "settled", "block", "indent", "marks", "info", "dropped": return true
      default: return false
      }
    }
    let key = try c.decode(String.self, forKey: RawKey("key"))
    let settled = try c.decode(Bool.self, forKey: RawKey("settled"))
    let block = try c.decode(WireBlock.self, forKey: RawKey("block")).value
    let indentKey = RawKey("indent")
    let indent: Int
    if c.contains(indentKey) {
      indent = try c.decode(Int.self, forKey: indentKey)
      if indent < 1 || indent > maxSafeInteger {
        throw invalid("AnswerNode indent must be between 1 and \(maxSafeInteger) when present")
      }
    } else {
      indent = 0
    }
    let marksKey = RawKey("marks")
    let hasMarks = c.contains(marksKey)
    let marks = hasMarks ? try c.decode([WireItemMark].self, forKey: marksKey).map(\.value) : []
    if case .list = block {
      if !hasMarks { throw invalid("List node must include marks") }
    } else if hasMarks {
      throw invalid("Non-list node cannot include marks")
    }
    let infoKey = RawKey("info")
    let info: String?
    if c.contains(infoKey) {
      let s = try c.decode(String.self, forKey: infoKey)
      if s.isEmpty { throw invalid("AnswerNode info must be non-empty when present") }
      info = s
    } else {
      info = nil
    }
    let droppedKey = RawKey("dropped")
    let dropped: Int
    if c.contains(droppedKey) {
      dropped = try c.decode(Int.self, forKey: droppedKey)
      if dropped < 1 || dropped > maxSafeInteger {
        throw invalid("AnswerNode dropped must be between 1 and \(maxSafeInteger) when present")
      }
    } else {
      dropped = 0
    }
    let node = AnswerNode(
      key: key, settled: settled, block: block, indent: indent, marks: marks, info: info,
      dropped: dropped)
    try validateNode(node, at: 0)
    self.value = node
  }

  func encode(to encoder: Encoder) throws {
    try validateNode(value, at: 0)
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.key, forKey: RawKey("key"))
    try c.encode(value.settled, forKey: RawKey("settled"))
    try c.encode(WireBlock(value: value.block), forKey: RawKey("block"))
    if value.indent > 0 {
      try c.encode(value.indent, forKey: RawKey("indent"))
    }
    if case .list = value.block {
      try c.encode(value.marks.map(WireItemMark.init), forKey: RawKey("marks"))
    }
    if let info = value.info {
      try c.encode(info, forKey: RawKey("info"))
    }
    if value.dropped > 0 {
      try c.encode(value.dropped, forKey: RawKey("dropped"))
    }
  }
}

private enum WireChildItem: Decodable {
  case run(AnswerRun)
  case item([AnswerRun])
  case row([[AnswerRun]])

  init(from decoder: Decoder) throws {
    if let run = try? WireRun(from: decoder) {
      self = .run(run.value)
      return
    }
    var arr = try decoder.unkeyedContainer()
    if arr.isAtEnd {
      // Empty array can only be a 0-cell table row (list items require >= 1 run).
      self = .row([])
      return
    }
    if let firstRun = try? arr.decode(WireRun.self) {
      var runs: [AnswerRun] = [firstRun.value]
      while !arr.isAtEnd {
        runs.append(try arr.decode(WireRun.self).value)
      }
      self = .item(runs)
      return
    }
    var cells: [[AnswerRun]] = []
    while !arr.isAtEnd {
      let cell = try arr.decode([WireRun].self).map(\.value)
      if cell.isEmpty { throw invalid("Table cell cannot be empty") }
      cells.append(cell)
    }
    self = .row(cells)
  }
}

private struct WireOp: Codable {
  let value: AnswerChangeOp
  /// The change knows its version, and refuses a place in version 1.
  let place: AnswerPlace?

  init(value: AnswerChangeOp, place: AnswerPlace?) {
    self.value = value
    self.place = place
  }

  private static func isPlace(_ key: String) -> Bool { key == "item" || key == "row" || key == "cell" }

  private static func readPlace(_ c: KeyedDecodingContainer<RawKey>) throws -> AnswerPlace? {
    let item = try decodeNonNullIfPresent(Int.self, from: c, forKey: "item")
    let row = try decodeNonNullIfPresent(Int.self, from: c, forKey: "row")
    let cell = try decodeNonNullIfPresent(Int.self, from: c, forKey: "cell")
    switch (item, row, cell) {
    case (nil, nil, nil): return nil
    case (let item?, nil, nil): return .item(item)
    case (nil, let row?, nil): return .row(row)
    case (nil, let row?, let cell?): return .cell(row: row, cell: cell)
    default: throw invalid("An op needs an item, a row, or a row and a cell")
    }
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    let op = try c.decode(String.self, forKey: RawKey("op"))
    place = op == "children" || op == "text" ? try Self.readPlace(c) : nil
    switch op {
    case "splice":
      try checkAllowedKeys(c, context: "SpliceOp") {
        $0 == "op" || $0 == "at" || $0 == "remove" || $0 == "nodes"
      }
      let at = try c.decode(Int.self, forKey: RawKey("at"))
      let remove = try c.decode(Int.self, forKey: RawKey("remove"))
      let nodes = try c.decode([WireNode].self, forKey: RawKey("nodes")).map(\.value)
      self.value = .splice(at: at, remove: remove, nodes: nodes)

    case "children":
      try checkAllowedKeys(c, context: "ChildrenOp") {
        $0 == "op" || $0 == "at" || $0 == "keep" || $0 == "add" || $0 == "marks" || Self.isPlace($0)
      }
      let at = try c.decode(Int.self, forKey: RawKey("at"))
      let keep = try c.decode(Int.self, forKey: RawKey("keep"))
      let marksKey = RawKey("marks")
      let hasMarks = c.contains(marksKey)
      if let place {
        if hasMarks { throw invalid("children marks cannot stand beside a place") }
        let add: AnswerChildren
        if case .row = place {
          add = .items(try c.decode([[WireRun]].self, forKey: RawKey("add")).map { $0.map(\.value) })
        } else {
          add = .runs(try c.decode([WireRun].self, forKey: RawKey("add")).map(\.value))
        }
        self.value = .children(at: at, keep: keep, add: add, marks: [])
        return
      }
      let marks = hasMarks ? try c.decode([WireItemMark].self, forKey: marksKey).map(\.value) : []
      let rawAdd = try c.decode([WireChildItem].self, forKey: RawKey("add"))
      let children: AnswerChildren
      if rawAdd.isEmpty {
        if hasMarks {
          if !marks.isEmpty { throw invalid("children marks length must match add length") }
          children = .items([])
        } else {
          children = .runs([])
        }
      } else {
        switch rawAdd[0] {
        case .run:
          if hasMarks { throw invalid("children marks is only allowed on list items") }
          var runs: [AnswerRun] = []
          runs.reserveCapacity(rawAdd.count)
          for child in rawAdd {
            guard case .run(let r) = child else {
              throw invalid("Mixed child shapes in children op")
            }
            runs.append(r)
          }
          children = .runs(runs)
        case .item:
          if !hasMarks { throw invalid("children on list requires marks") }
          var items: [[AnswerRun]] = []
          items.reserveCapacity(rawAdd.count)
          for child in rawAdd {
            guard case .item(let item) = child else {
              throw invalid("Mixed child shapes in children op")
            }
            items.append(item)
          }
          if marks.count != items.count {
            throw invalid("children marks length must match add length")
          }
          children = .items(items)
        case .row:
          if hasMarks { throw invalid("children marks is only allowed on list items") }
          var rows: [[[AnswerRun]]] = []
          rows.reserveCapacity(rawAdd.count)
          for child in rawAdd {
            guard case .row(let row) = child else {
              throw invalid("Mixed child shapes in children op")
            }
            rows.append(row)
          }
          children = .rows(rows)
        }
      }
      self.value = .children(at: at, keep: keep, add: children, marks: marks)

    case "text":
      try checkAllowedKeys(c, context: "TextOp") {
        $0 == "op" || $0 == "at" || $0 == "run" || $0 == "keep" || $0 == "add" || Self.isPlace($0)
      }
      let at = try c.decode(Int.self, forKey: RawKey("at"))
      let run = try decodeNonNullIfPresent(Int.self, from: c, forKey: "run")
      let keep = try c.decode(Int.self, forKey: RawKey("keep"))
      let add = try c.decode(String.self, forKey: RawKey("add"))
      self.value = .text(at: at, run: run, keep: keep, add: add)

    case "settle":
      try checkAllowedKeys(c, context: "SettleOp") {
        $0 == "op" || $0 == "at" || $0 == "count"
      }
      let at = try c.decode(Int.self, forKey: RawKey("at"))
      let count = try c.decode(Int.self, forKey: RawKey("count"))
      self.value = .settle(at: at, count: count)

    default:
      throw invalid("Unknown op '\(op)'")
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: RawKey.self)
    switch place {
    case nil: break
    case .item(let item)?: try c.encode(item, forKey: RawKey("item"))
    case .row(let row)?: try c.encode(row, forKey: RawKey("row"))
    case .cell(let row, let cell)?:
      try c.encode(row, forKey: RawKey("row"))
      try c.encode(cell, forKey: RawKey("cell"))
    }
    switch value {
    case .splice(let at, let remove, let nodes):
      try c.encode("splice", forKey: RawKey("op"))
      try c.encode(at, forKey: RawKey("at"))
      try c.encode(remove, forKey: RawKey("remove"))
      try c.encode(nodes.map(WireNode.init), forKey: RawKey("nodes"))
    case .children(let at, let keep, let add, let marks):
      try c.encode("children", forKey: RawKey("op"))
      try c.encode(at, forKey: RawKey("at"))
      try c.encode(keep, forKey: RawKey("keep"))
      switch add {
      case .runs(let runs):
        try c.encode(runs.map(WireRun.init), forKey: RawKey("add"))
        if !marks.isEmpty { try c.encode(marks.map(WireItemMark.init), forKey: RawKey("marks")) }
      case .items(let items):
        try c.encode(items.map { $0.map(WireRun.init) }, forKey: RawKey("add"))
        if place == nil { try c.encode(marks.map(WireItemMark.init), forKey: RawKey("marks")) }
      case .rows(let rows):
        try c.encode(rows.map { $0.map { $0.map(WireRun.init) } }, forKey: RawKey("add"))
        if !marks.isEmpty { try c.encode(marks.map(WireItemMark.init), forKey: RawKey("marks")) }
      }
    case .text(let at, let run, let keep, let add):
      try c.encode("text", forKey: RawKey("op"))
      try c.encode(at, forKey: RawKey("at"))
      if let run { try c.encode(run, forKey: RawKey("run")) }
      try c.encode(keep, forKey: RawKey("keep"))
      try c.encode(add, forKey: RawKey("add"))
    case .settle(let at, let count):
      try c.encode("settle", forKey: RawKey("op"))
      try c.encode(at, forKey: RawKey("at"))
      try c.encode(count, forKey: RawKey("count"))
    }
  }
}

private struct WireSnapshot: Codable {
  let value: AnswerSnapshot

  init(value: AnswerSnapshot) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    _ = try checkVersion(c, context: "snapshot", known: 1...1)
    try checkAllowedKeys(c, context: "AnswerSnapshot") {
      switch $0 {
      case "v", "revision", "finished", "withheld", "nodes": return true
      default: return false
      }
    }
    let revision = try c.decode(Int.self, forKey: RawKey("revision"))
    if !isSafeNonNegInt(revision) {
      throw invalid("Snapshot revision must be a non-negative safe integer")
    }
    let finished = try c.decode(Bool.self, forKey: RawKey("finished"))
    let withheld = try c.decode(Int.self, forKey: RawKey("withheld"))
    if !isSafeNonNegInt(withheld) {
      throw invalid("Snapshot withheld must be a non-negative safe integer")
    }
    let nodes = try c.decode([WireNode].self, forKey: RawKey("nodes")).map(\.value)
    self.value = AnswerSnapshot(
      revision: revision, finished: finished, withheld: withheld, nodes: nodes)
  }

  func encode(to encoder: Encoder) throws {
    if !isSafeNonNegInt(value.revision) || !isSafeNonNegInt(value.withheld) {
      throw invalid("Snapshot revision and withheld must be non-negative safe integers")
    }
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(answerChangeVersion, forKey: RawKey("v"))
    try c.encode(value.revision, forKey: RawKey("revision"))
    try c.encode(value.finished, forKey: RawKey("finished"))
    try c.encode(value.withheld, forKey: RawKey("withheld"))
    try c.encode(value.nodes.map(WireNode.init), forKey: RawKey("nodes"))
  }
}

private struct WireChange: Codable {
  let value: AnswerChange

  init(value: AnswerChange) { self.value = value }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: RawKey.self)
    let version: AnswerChangeVersion = try checkVersion(c, context: "change", known: 1...2) == 1 ? .v1 : .v2
    try checkAllowedKeys(c, context: "AnswerChange") {
      switch $0 {
      case "v", "from", "to", "ops", "finished", "withheld": return true
      default: return false
      }
    }
    let from = try c.decode(Int.self, forKey: RawKey("from"))
    let to = try c.decode(Int.self, forKey: RawKey("to"))
    if !isSafeNonNegInt(from) || !isSafeNonNegInt(to) {
      throw invalid("Change revision numbers must be non-negative safe integers")
    }
    let wireOps = try c.decode([WireOp].self, forKey: RawKey("ops"))
    var places: [Int: AnswerPlace] = [:]
    for (index, op) in wireOps.enumerated() {
      if let place = op.place { places[index] = place }
    }
    let finished = try decodeNonNullIfPresent(Bool.self, from: c, forKey: "finished")
    let withheld = try decodeNonNullIfPresent(Int.self, from: c, forKey: "withheld")
    if let w = withheld, !isSafeNonNegInt(w) {
      throw invalid("Change withheld must be a non-negative safe integer")
    }
    let change = AnswerChange(
      version: version, from: from, to: to, ops: wireOps.map(\.value), places: places, finished: finished, withheld: withheld)
    try validatePlaces(change)
    self.value = change
  }

  func encode(to encoder: Encoder) throws {
    if !isSafeNonNegInt(value.from) || !isSafeNonNegInt(value.to) {
      throw invalid("Change revision numbers must be non-negative safe integers")
    }
    if let w = value.withheld, !isSafeNonNegInt(w) {
      throw invalid("Change withheld must be a non-negative safe integer")
    }
    try validatePlaces(value)
    var c = encoder.container(keyedBy: RawKey.self)
    try c.encode(value.version.rawValue, forKey: RawKey("v"))
    try c.encode(value.from, forKey: RawKey("from"))
    try c.encode(value.to, forKey: RawKey("to"))
    let ops = value.ops.enumerated().map { WireOp(value: $0.element, place: value.places[$0.offset]) }
    try c.encode(ops, forKey: RawKey("ops"))
    if let finished = value.finished { try c.encode(finished, forKey: RawKey("finished")) }
    if let withheld = value.withheld { try c.encode(withheld, forKey: RawKey("withheld")) }
  }
}
