/// Version of the change and snapshot JSON. A receiver rejects any other value.
public let answerChangeVersion = 1

/// What a list block cannot say about one item. `indent` counts columns; a tab goes to the next multiple of 4.
public struct AnswerItemMark: Equatable, Sendable {
  public var indent: Int
  public var number: Int?
  public init(indent: Int = 0, number: Int? = nil) {
    self.indent = indent
    self.number = number
  }
}

public struct AnswerNode: Equatable, Sendable, Identifiable {
  /// UTF-16 offset where the block started when it was created, plus ".<n>" after the n-th rewrite.
  public var key: String
  /// True: no later append can change this node. False: its type and content are provisional.
  public var settled: Bool
  public var block: AnswerBlock
  /// Columns before the first source line. 0 on lists, where `marks` has it.
  public var indent: Int
  /// One entry for each list item. Empty on every other block.
  public var marks: [AnswerItemMark]
  /// Full text after the opening fence, when it says more than the language or tag.
  public var info: String?
  /// Entries of a structured fence that were not valid and are not in `block`.
  public var dropped: Int
  public var id: String { key }

  public init(
    key: String, settled: Bool, block: AnswerBlock, indent: Int = 0, marks: [AnswerItemMark] = [],
    info: String? = nil, dropped: Int = 0
  ) {
    self.key = key
    self.settled = settled
    self.block = block
    self.indent = indent
    self.marks = marks
    self.info = info
    self.dropped = dropped
  }
}

/// Runs of a paragraph, heading or quote; items of a list; rows of a table.
public enum AnswerChildren: Equatable, Sendable {
  case runs([AnswerRun])
  case items([[AnswerRun]])
  case rows([[[AnswerRun]]])
}

/// Ops apply in order. `at` is a node position after the ops before it.
/// `children` and `text` touch only a node that is not settled; a change to a settled node (after `sync`) is a `splice`.
public enum AnswerChangeOp: Equatable, Sendable {
  /// Remove `remove` nodes at `at`, then insert `nodes`. A node that keeps its key is an update, not a new node.
  case splice(at: Int, remove: Int, nodes: [AnswerNode])
  /// Keep the first `keep` children, drop the rest, then add. `marks` pairs with `add` on lists, and is empty elsewhere.
  case children(at: Int, keep: Int, add: AnswerChildren, marks: [AnswerItemMark])
  /// Keep `keep` UTF-16 units of a code block, or of run number `run`, then add.
  case text(at: Int, run: Int?, keep: Int, add: String)
  /// Mark `count` nodes from `at` as settled.
  case settle(at: Int, count: Int)
}

public struct AnswerChange: Equatable, Sendable {
  public var from: Int
  /// `from + 1`. Equal to `from` when nothing changed: `ops` is then empty and the next two values are nil.
  public var to: Int
  public var ops: [AnswerChangeOp]
  /// Set only when the value changes.
  public var finished: Bool?
  /// Total context references that the host rejected. Set only when the value changes.
  public var withheld: Int?

  public init(from: Int, to: Int, ops: [AnswerChangeOp], finished: Bool? = nil, withheld: Int? = nil) {
    self.from = from
    self.to = to
    self.ops = ops
    self.finished = finished
    self.withheld = withheld
  }
}

public struct AnswerSnapshot: Equatable, Sendable {
  public var revision: Int
  public var finished: Bool
  public var withheld: Int
  public var nodes: [AnswerNode]

  public init(revision: Int = 0, finished: Bool = false, withheld: Int = 0, nodes: [AnswerNode] = []) {
    self.revision = revision
    self.finished = finished
    self.withheld = withheld
    self.nodes = nodes
  }
}

public struct AnswerDocumentError: Error, Equatable, Sendable {
  public enum Code: String, Sendable { case limit, finished, gap, version, invalid }
  public var code: Code
  public var message: String
  public init(_ code: Code, _ message: String) {
    self.code = code
    self.message = message
  }
}
