// Old blocks in the place of new blocks that say the same. The rules are those of reuse-blocks.ts.

/// `next`, where each block that is equal to one of `previous` is that old block, with the same storage. For an answer that is
/// still arriving use `sync`, which does this and gives the change.
public func reuseAnswerBlocks(_ previous: [AnswerBlock], _ next: [AnswerBlock]) -> [AnswerBlock] {
  let from = match(previous.map { Exact(block: $0) }, next.map { Exact(block: $0) })
  return zip(from, next).map { old, block in old.map({ previous[$0] }) ?? block }
}

/// The same for two snapshots. Equal nodes keep their old key, and changed nodes between them too, while the types match.
public func reuseAnswerBlocks(_ previous: AnswerSnapshot, _ next: AnswerSnapshot) -> AnswerSnapshot {
  // A host can give a node two times. The result has each old key only once.
  var keys = Set<String>()
  let old = previous.nodes.filter { keys.insert($0.key).inserted }
  let from = match(old.map(Exact.init(node:)), next.nodes.map(Exact.init(node:)))
  // Between two equal parts, old and new nodes pair by position while their types match. The new content gets the old key.
  let used = Set(from.compactMap { $0 })
  var at = 0
  let kept: [Int?] = zip(from, next.nodes).map { equal, node in
    if let equal {
      at = equal + 1
      return equal
    }
    if at >= old.count || used.contains(at) || old[at].block.type != node.block.type {
      at = old.count
      return nil
    }
    at += 1
    return at - 1
  }
  let taken = Set(kept.compactMap { $0.map { old[$0].key } })
  let own = Set(next.nodes.map(\.key))
  var result = next
  for (index, position) in kept.enumerated() {
    if let position {
      if from[index] != nil {
        result.nodes[index] = old[position]
      } else {
        result.nodes[index].key = old[position].key
        if sameBlock(old[position].block, result.nodes[index].block) { result.nodes[index].block = old[position].block }
      }
    } else if taken.contains(result.nodes[index].key) {
      // A new node keeps its own key, if no old node has it.
      let key = result.nodes[index].key
      var n = 1
      while taken.contains("\(key).\(n)") || own.contains("\(key).\(n)") { n += 1 }
      result.nodes[index].key = "\(key).\(n)"
    }
  }
  return result
}

/// For each value of `next`, the position of an equal value of `previous`. No position stands twice.
private func match(_ previous: [Exact], _ next: [Exact]) -> [Int?] {
  var from = [Int?](repeating: nil, count: next.count)
  var start = 0
  var oldEnd = previous.count
  var newEnd = next.count
  while start < oldEnd && start < newEnd && previous[start] == next[start] {
    from[start] = start
    start += 1
  }
  while start < oldEnd && start < newEnd && previous[oldEnd - 1] == next[newEnd - 1] {
    oldEnd -= 1
    newEnd -= 1
    from[newEnd] = oldEnd
  }
  // The rest pairs by content. One old and one new value are left after one edit, and those two are not equal.
  if start == oldEnd || start == newEnd || oldEnd + newEnd == 2 * start + 2 { return from }
  // Backwards, so that `popLast` gives the first position.
  var places: [Exact: [Int]] = [:]
  for index in (start..<oldEnd).reversed() { places[previous[index], default: []].append(index) }
  for index in start..<newEnd { from[index] = places[next[index]]?.popLast() }
  return from
}

/// A block, or a node without its key, that is equal only when each unit of its text is. `==` of a string is not so exact.
private struct Exact: Hashable {
  let node: AnswerNode

  init(block: AnswerBlock) { node = AnswerNode(key: "", settled: true, block: block) }

  init(node: AnswerNode) {
    var node = node
    node.key = ""
    self.node = node
  }

  static func == (a: Exact, b: Exact) -> Bool { sameNode(a.node, b.node) }

  /// Every text and every number, so that many blocks that are nearly the same do not share a hash.
  func hash(into hasher: inout Hasher) {
    func add(_ text: String?) {
      guard var text else { return hasher.combine(-1) }
      text.withUTF8 { hasher.combine(bytes: UnsafeRawBufferPointer($0)) }
      hasher.combine(text.utf8.count)
    }
    func addRuns(_ runs: [AnswerRun]) {
      for run in runs {
        [run.text, run.href, run.ref].forEach(add)
        [run.bold, run.italic, run.code, run.link].forEach { hasher.combine($0) }
      }
      hasher.combine(runs.count)
    }
    hasher.combine(node.block.type)
    add(node.info)
    for mark in node.marks {
      hasher.combine(mark.indent)
      hasher.combine(mark.number)
    }
    switch node.block {
    case .divider: break
    case .paragraph(let runs), .heading(_, let runs), .quote(let runs): addRuns(runs)
    case .list(_, let items): items.forEach(addRuns)
    case .code(let text, let lang): [text, lang].forEach(add)
    case .table(let header, let rows):
      header.forEach(addRuns)
      for row in rows { row.forEach(addRuns) }
    case .options(let options):
      for option in options { [option.label, option.prompt, option.rationale].forEach(add) }
    case .insights(let items):
      for item in items { [item.label, item.value, item.description, item.action?.label, item.action?.href].forEach(add) }
    case .chart(let chart):
      add(chart.title)
      chart.labels.forEach(add)
      for series in chart.series {
        add(series.label)
        for value in series.values { hasher.combine(value.bitPattern) }
      }
    case .tools(let items):
      for item in items { [item.tool, item.target].forEach(add) }
    case .context(let refs): refs.forEach(add)
    }
  }
}
