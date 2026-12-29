import type { AnswerBlock } from "./types.ts"
import {
  ANSWER_CHANGE_VERSION, AnswerDocumentError, type AnswerChange, type AnswerChangeOpV2, type AnswerChangeV2, type AnswerItemMark,
  type AnswerNode, type AnswerSnapshot,
} from "./answer-document-types.ts"
import {
  ACTION, INSIGHT, MAX_KIND_DEPTH, OPTION, SERIES, TOOL, blockFields, chartKind, copyChartKind, hasFields, hasOnlyKeys,
  isRecord, isRun, splitsSurrogatePair,
} from "./answer-shape.ts"

const SNAPSHOT_KEYS = new Set(["v", "revision", "finished", "withheld", "nodes"])
const CHANGE_KEYS = new Set(["v", "from", "to", "ops", "finished", "withheld"])
const NODE_KEYS = new Set(["key", "settled", "block", "indent", "marks", "info", "dropped"])
const MARK_KEYS = new Set(["indent", "number"])
const OP_KEYS: ReadonlyMap<unknown, ReadonlySet<string>> = new Map([
  ["splice", new Set(["op", "at", "remove", "nodes"])],
  ["children", new Set(["op", "at", "keep", "add", "marks"])],
  ["text", new Set(["op", "at", "run", "keep", "add"])],
  ["settle", new Set(["op", "at", "count"])],
])
/** The fields that version 2 adds to `children` and `text`: the place inside the block. */
const PLACE_KEYS = new Set(["item", "row", "cell"])

/** Revision 0: no node, not finished. */
export const emptyAnswerSnapshot: AnswerSnapshot = Object.freeze({
  v: ANSWER_CHANGE_VERSION,
  revision: 0,
  finished: false,
  withheld: 0,
  nodes: Object.freeze([]),
})

type IsValid = (value: unknown) => boolean

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isString: IsValid = (value) => typeof value === "string"

function invalid(message: string): never {
  throw new AnswerDocumentError("invalid", `${message}. Ask the sender for a snapshot.`)
}

function every(value: unknown, isValid: IsValid): value is unknown[] {
  if (!Array.isArray(value)) return false
  for (let i = 0; i < value.length; i++) if (!isValid(value[i])) return false
  return true
}

const isRuns: IsValid = (value) => every(value, isRun) && value.length > 0
const isRow: IsValid = (value) => every(value, isRuns)
const isMark: IsValid = (value) =>
  isRecord(value) && hasOnlyKeys(value, MARK_KEYS) && isCount(value.indent) && (value.number === undefined || isCount(value.number))

function validateNode(node: unknown, index: number): asserts node is AnswerNode {
  if (!isRecord(node) || !hasOnlyKeys(node, NODE_KEYS)) invalid(`Invalid node at index ${index}`)
  let kind = "Node"
  const fail: (problem: string) => never = (problem) => invalid(`${kind} at index ${index} ${problem}`)
  if (typeof node.key !== "string" || !node.key) fail("requires a non-empty string key")
  if (typeof node.settled !== "boolean") fail("requires a boolean settled flag")
  if (node.indent !== undefined && (!isCount(node.indent) || !node.indent)) fail("has invalid indent")
  if (node.info !== undefined && (typeof node.info !== "string" || !node.info)) fail("has invalid info")
  if (node.dropped !== undefined && (!isCount(node.dropped) || !node.dropped)) fail("has invalid dropped count")

  const { block, marks } = node
  const fields = isRecord(block) && blockFields(block)
  if (!isRecord(block) || !fields || !hasOnlyKeys(block, fields.known)) fail("has unknown or invalid block type")
  const type = block.type as AnswerBlock["type"]
  if (type !== "p" && type !== "quote") kind = `${type[0].toUpperCase()}${type.slice(1)} node`

  const optional = (name: string, type: string, what = name) => {
    if (block[name] !== undefined && typeof block[name] !== type) fail(`has invalid ${what}`)
  }
  const filled = (name: string): unknown[] => {
    const values = block[name]
    if (!Array.isArray(values) || !values.length) fail(`requires non-empty ${name}`)
    return values
  }
  const each = (values: unknown[], what: string, isValid: IsValid) => {
    for (let i = 0; i < values.length; i++) if (!isValid(values[i])) fail(`has invalid ${what} at ${i}`)
  }

  if (type === "list") {
    if (node.indent !== undefined) fail("cannot specify block indent")
    optional("ordered", "boolean", "ordered flag")
    const items = filled("items")
    each(items, "item", isRuns)
    if (!Array.isArray(marks) || marks.length !== items.length) fail("requires marks matching items length")
    return each(marks, "mark", isMark)
  }
  if (marks !== undefined) invalid(`Non-list node at index ${index} cannot have marks`)
  switch (type) {
    case "heading":
      if (block.level !== 1 && block.level !== 2 && block.level !== 3) fail("has invalid level")
    // falls through
    case "p":
    case "quote":
      if (!isRuns(block.runs)) fail("requires non-empty runs")
      return
    case "code":
      if (typeof block.text !== "string") fail("requires string text")
      return optional("lang", "string")
    case "table": {
      const { header, rows } = block
      if (!Array.isArray(header) || !header.length || !Array.isArray(rows)) fail("requires header and rows arrays")
      each(header, "header cell", isRuns)
      return each(rows, "row", isRow)
    }
    case "options":
      optional("prompt", "string")
      return each(filled("options"), "option", (option) => hasFields(option, OPTION))
    case "insights": {
      const items = filled("items")
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (!hasFields(item, INSIGHT)) fail(`has invalid item at ${i}`)
        if (item.action !== undefined && !hasFields(item.action, ACTION)) fail(`has invalid action at ${i}`)
      }
      return
    }
    case "tools":
      return each(filled("items"), "item", (item) => hasFields(item, TOOL))
    case "context":
      return each(filled("refs"), "ref", isString)
    case "chart": {
      const { title, labels, series } = block
      if (typeof title !== "string" || !chartKind(block.kind, MAX_KIND_DEPTH) ||
          !Array.isArray(labels) || !labels.length || !Array.isArray(series) || !series.length) fail("has invalid shape")
      each(labels, "label", isString)
      for (let i = 0; i < series.length; i++) {
        const entry: unknown = series[i]
        if (!hasFields(entry, SERIES) || typeof entry.label !== "string" || !Array.isArray(entry.values) || !entry.values.length) {
          fail(`has invalid series at ${i}`)
        }
        for (let v = 0; v < entry.values.length; v++) {
          if (!Number.isFinite(entry.values[v])) fail(`has invalid series value at ${i}[${v}]`)
        }
      }
    }
  }
}

type MutableNode = { -readonly [K in keyof AnswerNode]: K extends "block" ? Record<string, unknown> : AnswerNode[K] }

const NODE_FACTS = ["indent", "marks", "info", "dropped"] as const

function copyNode(node: MutableNode, block: Record<string, unknown>): MutableNode {
  const next: Record<string, unknown> = { key: node.key, settled: node.settled, block }
  for (const name of NODE_FACTS) if (node[name] !== undefined) next[name] = node[name]
  return next as MutableNode
}

/** The first `keep` values and then `add`, in a new array without spare room. */
const replaceEnd = (values: unknown[], keep: number, add: readonly unknown[]) =>
  (keep === values.length ? values : values.slice(0, keep)).concat(add)

/** The same for an array that this change made. */
function replaceEndInPlace(values: unknown[], keep: number, add: readonly unknown[]) {
  values.length = keep
  for (let i = 0; i < add.length; i++) values.push(add[i])
}

/** The field that grows in each type with children, the check of one child, and the names in errors. */
const RUNS = { field: "runs", isValid: isRun, child: "run child", node: "Node", parts: "runs" }
const CELLS = { ...RUNS, isValid: isRuns, child: "table cell" }
const CHILDREN: ReadonlyMap<unknown, typeof RUNS> = new Map([
  ["p", RUNS],
  ["heading", RUNS],
  ["quote", RUNS],
  ["list", { field: "items", isValid: isRuns, child: "list item", node: "List node", parts: "items or marks" }],
  ["table", { field: "rows", isValid: isRow, child: "table row", node: "Table node", parts: "rows" }],
])

/**
 * Returns a new snapshot. Shares every node, row, item and run that did not change.
 * Throws AnswerDocumentError and leaves the input as it was.
 */
export function applyAnswerChange(snapshot: AnswerSnapshot, change: AnswerChange | AnswerChangeV2): AnswerSnapshot {
  if (!isRecord(snapshot)) invalid("Snapshot must be an object")
  if (!isRecord(change)) invalid("Change must be an object")

  // 1. Version check
  for (const [what, { v }] of [["snapshot", snapshot], ["change", change]] as const) {
    if (v !== ANSWER_CHANGE_VERSION && (v !== 2 || what === "snapshot")) {
      throw new AnswerDocumentError("version", `Unsupported ${what} version. Update this client, or ask the sender for blocks.`)
    }
  }

  // Validate snapshot envelope
  const { revision } = snapshot
  if (
    !hasOnlyKeys(snapshot, SNAPSHOT_KEYS) ||
    !isCount(revision) ||
    typeof snapshot.finished !== "boolean" ||
    !isCount(snapshot.withheld) ||
    !Array.isArray(snapshot.nodes)
  ) {
    invalid("Invalid snapshot envelope")
  }

  // 2. Revision range and envelope check
  if (!hasOnlyKeys(change, CHANGE_KEYS)) invalid("Change contains unexpected property")
  const { from, to, ops, finished, withheld } = change
  if (!isCount(from) || !isCount(to)) invalid("Change revision numbers must be non-negative safe integers")
  if (to !== from && to !== from + 1) invalid(`Invalid revision transition from ${from} to ${to}`)
  if (!Array.isArray(ops)) invalid("Change ops must be an array")
  if (finished !== undefined && typeof finished !== "boolean") invalid("Change finished must be a boolean")
  if (withheld !== undefined && !isCount(withheld)) invalid("Change withheld must be a non-negative safe integer")
  if (from === to && (ops.length > 0 || finished !== undefined || withheld !== undefined)) {
    invalid("No-op change (from === to) cannot carry ops, finished, or withheld")
  }

  // 3. Already applied
  if (to <= revision) return snapshot

  // 4. Gap check
  if (from !== revision) {
    throw new AnswerDocumentError(
      "gap",
      `Revision gap: snapshot is at ${revision}, change starts at ${from}. Ask the sender for a snapshot.`,
    )
  }

  // 5. Apply ops in order
  return {
    v: ANSWER_CHANGE_VERSION,
    revision: to,
    finished: finished ?? snapshot.finished,
    withheld: withheld ?? snapshot.withheld,
    nodes: ops.length ? applyOps(snapshot.nodes, ops, change.v === 2) : snapshot.nodes,
  }
}

/** What `item`, `row` and `cell` of an op name in the items or rows `outer`: a list of runs, or the cells of a row. */
function findPlace({ op, item, row, cell, run, marks }: Record<string, unknown>, type: unknown, outer: unknown) {
  const index = item ?? row
  const isRow = row !== undefined && cell === undefined
  if (index === undefined || (item !== undefined && (row !== undefined || cell !== undefined)) || marks !== undefined ||
      (op === "text" && (isRow || run === undefined))) {
    invalid(`${op} op has no valid place`)
  }
  if (type !== (row === undefined ? "list" : "table") || !Array.isArray(outer)) invalid(`${op} op has a place that this block does not have`)
  if (!isCount(index) || index >= outer.length) invalid(`${op} item or row out of range (length ${outer.length})`)
  const child: unknown = outer[index]
  if (cell === undefined) return { children: isRow ? CELLS : RUNS, target: child, index, wrap: (next: unknown[]) => next }
  if (!Array.isArray(child) || !isCount(cell) || cell >= child.length) invalid(`${op} cell out of range`)
  return {
    children: RUNS, target: child[cell] as unknown, index,
    wrap(next: unknown[]) {
      const cells = child.slice()
      cells[cell] = next
      return cells
    },
  }
}

function applyOps(before: readonly AnswerNode[], ops: readonly unknown[], isV2: boolean): readonly AnswerNode[] {
  let nodes = before.slice() as MutableNode[]
  // Nodes that this change made. It writes in place only there.
  const own = new Set<MutableNode>()
  const put = (at: number, node: MutableNode, block = node.block) => {
    const next = copyNode(node, block)
    nodes[at] = next
    own.add(next)
    return next
  }
  const nodeAt = (at: number) => {
    const node = nodes[at]
    if (!isRecord(node) || typeof node.settled !== "boolean" || !isRecord(node.block)) invalid(`Snapshot node at ${at} is invalid`)
    return node
  }

  for (let opIndex = 0; opIndex < ops.length; opIndex++) {
    const rawOp = ops[opIndex]
    if (!isRecord(rawOp) || typeof rawOp.op !== "string") invalid(`Invalid op at index ${opIndex}`)
    const keys = OP_KEYS.get(rawOp.op)
    if (!keys) invalid(`Unknown op at index ${opIndex}`)
    const op = rawOp as AnswerChangeOpV2
    const hasPlace = isV2 && (op.op === "children" || op.op === "text") && !hasOnlyKeys(rawOp, keys)
    const allowed = hasPlace ? { has: (key: string) => keys.has(key) || PLACE_KEYS.has(key) } : keys
    if (!hasOnlyKeys(rawOp, allowed)) invalid(`${op.op} op at index ${opIndex} contains unexpected property`)
    const { at } = op
    const { length } = nodes
    if (!isCount(at) || at > length || (at === length && op.op !== "splice")) invalid(`${op.op} at out of range (length ${length})`)

    if (op.op === "splice") {
      const { remove, nodes: add } = op
      if (!isCount(remove) || remove > length - at) invalid(`splice remove out of range at ${at} (length ${length})`)
      if (!Array.isArray(add)) invalid("splice nodes must be an array")
      for (let i = 0; i < add.length; i++) validateNode(add[i], i)
      // New nodes at the end are the usual change: copy the list once.
      if (ops.length === 1 && at === length) return add.length ? before.concat(add) : before
      // A call takes a limited number of arguments.
      if (add.length > 1024) nodes = nodes.slice(0, at).concat(add, nodes.slice(at + remove))
      else nodes.splice(at, remove, ...add)
      continue
    }

    if (op.op === "settle") {
      const { count } = op
      if (!isCount(count) || count < 1 || count > length - at) invalid(`settle count out of range at ${at} (length ${length})`)
      for (let i = at; i < at + count; i++) {
        const node = nodeAt(i)
        if (!node.settled) (own.has(node) ? node : put(i, node)).settled = true
      }
      continue
    }

    const node = nodeAt(at)
    if (node.settled) invalid(`Cannot apply ${op.op} op to settled node at ${at}`)
    const { block } = node
    const { type } = block
    const outer = CHILDREN.get(type)
    const place = hasPlace ? findPlace(rawOp, type, outer && block[outer.field]) : undefined
    if (place && type === "list" && !Array.isArray(node.marks)) invalid(`List node at ${at} has invalid marks`)
    const children = place ? place.children : outer
    const target = place ? place.target : outer && block[outer.field]
    const isList = type === "list" && !place
    /** Version 2: put the new version of `target` into its item or row. */
    const putInside = (next: unknown[]) => {
      const { index, wrap } = place!
      const { field } = outer!
      let into = node
      if (!own.has(node)) {
        into = put(at, node, { ...block, [field]: (block[field] as unknown[]).slice() })
        // A later op of this change writes the marks in place too.
        if (type === "list") into.marks = into.marks!.slice()
      }
      ;(into.block[field] as unknown[])[index] = wrap(next)
    }

    if (op.op === "children") {
      const { keep, add } = op
      if (!Array.isArray(add)) invalid("children add must be an array")
      if (!children) invalid("children op is not supported on this block type")
      const { field, isValid, child, parts } = children
      const addMarks: readonly AnswerItemMark[] = isList ? (rawOp.marks as AnswerItemMark[]) : []
      if (!isList && rawOp.marks !== undefined) invalid(`children marks is only allowed on list nodes, got ${type}`)
      const current = target
      const marks = isList ? node.marks : []
      if (!Array.isArray(current) || !Array.isArray(marks)) {
        invalid(`${children.node} at ${at} has invalid ${parts}`)
      }
      if (!isCount(keep) || keep > current.length || (isList && keep > marks.length)) {
        invalid(`children keep out of range (length ${current.length})`)
      }
      if (isList && (!Array.isArray(addMarks) || addMarks.length !== add.length)) {
        invalid("children on list requires marks matching add length")
      }
      if (keep + add.length === 0 && (place ? children === RUNS : type !== "table")) {
        invalid(place ? "An item or a cell cannot become empty" : `${type} node cannot become empty`)
      }
      for (let i = 0; i < add.length; i++) {
        if (!isValid(add[i])) invalid(`Invalid ${child} at index ${i}`)
        if (isList && !isMark(addMarks[i])) invalid(`Invalid list mark at index ${i}`)
      }
      if (place) putInside(replaceEnd(current, keep, add))
      else if (own.has(node)) {
        replaceEndInPlace(current, keep, add)
        if (isList) replaceEndInPlace(marks, keep, addMarks)
      } else {
        const next = put(at, node, { ...block, [field]: replaceEnd(current, keep, add) })
        if (isList) next.marks = replaceEnd(marks, keep, addMarks) as AnswerItemMark[]
      }
      continue
    }

    const { run, keep, add } = op
    if (typeof add !== "string") invalid("text add must be a string")
    if (!isCount(keep)) invalid("text keep must be a non-negative safe integer")
    const runs = target
    // The code block or the run that has the text.
    let old = block
    if (run === undefined) {
      if (type !== "code" || typeof block.text !== "string") invalid("text op without run requires code block")
    } else {
      if (!isCount(run)) invalid("text run must be a non-negative safe integer")
      if (children !== RUNS) invalid("text op with run requires p, heading, or quote")
      if (!Array.isArray(runs) || run >= runs.length) invalid(`text run ${run} out of range`)
      old = runs[run]
      if (!isRecord(old) || typeof old.text !== "string") invalid(`Run ${run} at node ${at} has invalid text`)
    }
    const text = old.text as string
    if (keep > text.length) invalid(`text keep ${keep} exceeds length ${text.length}`)
    if (splitsSurrogatePair(text, keep)) invalid(`text keep ${keep} splits a UTF-16 surrogate pair`)
    const next = { ...old, text: (keep === text.length ? text : text.slice(0, keep)) + add }
    if (run === undefined) put(at, node, next)
    else if (own.has(node) && !place) (runs as unknown[])[run] = next
    else {
      const copy = (runs as unknown[]).slice()
      copy[run] = next
      if (place) putInside(copy)
      else put(at, node, { ...block, runs: copy })
    }
  }
  return nodes as unknown as readonly AnswerNode[]
}

const copyEntry = (value: unknown) => (isRecord(value) ? { ...value } : value)
function copyList(values: unknown, copy = copyEntry): unknown {
  if (!Array.isArray(values)) return values
  const out = new Array<unknown>(values.length)
  for (let i = 0; i < values.length; i++) out[i] = copy(values[i])
  return out
}
const copyLists = (values: unknown) => copyList(values, copyList)

// The snapshot can come from anywhere, so a value of another shape stays as it is.
const COPIES: Record<string, (value: unknown) => unknown> = {
  runs: copyList,
  items: (items) => copyList(items, (item) => {
    if (Array.isArray(item)) return copyList(item)
    return isRecord(item) && isRecord(item.action) ? { ...item, action: { ...item.action } } : copyEntry(item)
  }),
  header: copyLists,
  rows: (rows) => copyList(rows, copyLists),
  options: copyList,
  refs: copyList,
  kind: copyChartKind,
  labels: copyList,
  series: (series) => copyList(series, (entry) => (isRecord(entry) ? { ...entry, values: copyList(entry.values) } : entry)),
}

function copyBlock(block: unknown): AnswerBlock {
  if (!isRecord(block)) return block as AnswerBlock
  const next = { ...block }
  for (const name in COPIES) if (blockFields(block)?.known.has(name)) next[name] = COPIES[name](block[name])
  if (block.type === "list" && next.ordered === false) delete next.ordered
  return next as AnswerBlock
}

/** Independent, mutable v1 blocks: the way back to 0.1.0 and to schema v1 consumers. */
export function answerSnapshotBlocks(snapshot: AnswerSnapshot): AnswerBlock[] {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes)) invalid("Snapshot must be an object with a nodes array")
  return snapshot.nodes.map((node: unknown) => (isRecord(node) ? copyBlock(node.block) : (node as AnswerBlock)))
}
