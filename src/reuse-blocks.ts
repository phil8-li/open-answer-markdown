// Old blocks in the place of new blocks that say the same. It imports no parser. Swift has the same rules in AnswerBlockReuse.swift.
import type { AnswerNode, AnswerSnapshot } from "./answer-document-types.ts"
import type { ReadonlyAnswerBlock } from "./answer-markdown.ts"

const isObject = (value: any) => typeof value === "object" && value !== null

/** Exact equality. A key with the value undefined is the same as no key: JSON does not keep it. */
function same(a: any, b: any): boolean {
  // A chart kind can be in many arrays, so this is a loop.
  while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
    a = a[0]
    b = b[0]
  }
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return Object.is(a, b)
  if (a === b) return true
  for (const key in a) if (!same(a[key], b[key])) return false
  for (const key in b) if (a[key] === undefined && b[key] !== undefined) return false
  return true
}

/** A text that two JSON values share when `same` is true for them, and only then. */
function print(value: any): string {
  let arrays = 0
  for (; Array.isArray(value) && value.length === 1; arrays++) value = value[0]
  if (Array.isArray(value)) value = `[${value.map(print)}]`
  else if (isObject(value)) value = `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => JSON.stringify(key) + print(value[key]))}}`
  else value = typeof value === "string" ? JSON.stringify(value) : Object.is(value, -0) ? "-0" : value
  return `${arrays}:${value}`
}

/** For each value of `next`, the position of an equal value of `previous`. No position stands twice. */
function match(previous: readonly unknown[], next: readonly unknown[]): (number | undefined)[] {
  const from = new Array<number | undefined>(next.length).fill(undefined)
  let start = 0
  let oldEnd = previous.length
  let newEnd = next.length
  while (start < oldEnd && start < newEnd && same(previous[start], next[start])) from[start] = start++
  while (start < oldEnd && start < newEnd && same(previous[oldEnd - 1], next[newEnd - 1])) from[--newEnd] = --oldEnd
  // The rest pairs by content. One old and one new value are left after one edit, and those two are not equal.
  if (oldEnd > start && newEnd > start && oldEnd + newEnd > 2 * start + 2) {
    const places = new Map<string, number[]>()
    // Backwards, so that `pop` gives the first position.
    while (oldEnd-- > start) {
      const text = print(previous[oldEnd])
      const known = places.get(text)
      if (known) known.push(oldEnd)
      else places.set(text, [oldEnd])
    }
    for (; start < newEnd; start++) from[start] = places.get(print(next[start]))?.pop()
  }
  return from
}

function reuseNodes(old: readonly AnswerNode[], next: readonly AnswerNode[]): AnswerNode[] {
  // A host can give a node two times. The result has each old key only once.
  const keys = new Set<string>()
  const previous = old.filter(({ key }) => !keys.has(key) && keys.add(key))
  const bare = (node: AnswerNode) => ({ ...node, key: undefined })
  const from = match(previous.map(bare), next.map(bare))
  // Between two equal parts, old and new nodes pair by position while their types match. The new content gets the old key.
  const used = new Set(from)
  let at = 0
  const kept = next.map(({ block }, i) => {
    const equal = from[i]
    if (equal === undefined && (used.has(at) || previous[at]?.block.type !== block.type)) at = previous.length
    return previous[equal === undefined ? at++ : (at = equal + 1) - 1]
  })
  const taken = new Set(kept.map((old) => old?.key))
  const own = new Set(next.map((node) => node.key))
  return next.map((node, i) => {
    const old = kept[i]
    if (from[i] !== undefined) return old
    let { key, block } = node
    if (old) {
      key = old.key
      if (same(old.block, block)) block = old.block
    } else {
      // A new node keeps its own key, if no old node has it.
      if (!taken.has(key)) return node
      for (let n = 1; taken.has(key) || own.has(key); n++) key = `${node.key}.${n}`
    }
    return Object.freeze({ ...node, key, block })
  })
}

/**
 * `next`, where each block that is equal to one of `previous` is that old object, so a view can skip it. Between snapshots, equal
 * nodes keep their old key too. For an answer that is still arriving use `sync`, which does this and gives the change.
 */
export function reuseAnswerBlocks(previous: readonly ReadonlyAnswerBlock[], next: readonly ReadonlyAnswerBlock[]): ReadonlyAnswerBlock[]
export function reuseAnswerBlocks(previous: AnswerSnapshot, next: AnswerSnapshot): AnswerSnapshot
export function reuseAnswerBlocks(previous: any, next: any): any {
  if (!Array.isArray(next)) {
    const { nodes, ...rest } = next as AnswerSnapshot
    return Object.freeze({ ...rest, nodes: Object.freeze(reuseNodes(previous.nodes, nodes)) })
  }
  const from = match(previous, next)
  // A caller can have one object at two places. The result has an old object only once.
  const used = new Set(from.map((at) => previous[at!]))
  const free = new Set(used)
  return next.map((block, i) => {
    const old = previous[from[i]!]
    return old && free.delete(old) ? old : used.has(block) ? { ...block } : block
  })
}
