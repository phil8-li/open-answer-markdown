import { validChartText } from "./answer-chart.ts"
import {
  ACTION, INSIGHT, OPTION, RUN, SERIES, TOOL, blockFields, chartKind, hasFields, isField, isRecord, isRun,
  type Fields,
} from "./answer-shape.ts"

export const ANSWER_BLOCK_SCHEMA_VERSION = 1 as const

export type AnswerBlockSchemaVersion = typeof ANSWER_BLOCK_SCHEMA_VERSION

export type AnswerBlockValidationError = {
  path: string
  message: string
}

export type AnswerBlockValidationResult = {
  valid: boolean
  schemaVersion: AnswerBlockSchemaVersion
  errors: AnswerBlockValidationError[]
}

type Fail = (path: string, message: string) => void
type Check = (value: unknown, path: string, fail: Fail) => void

/** An object with these fields. Reports each unknown name, and then each wrong value. */
const object = (fields: Fields, expected: string): Check => (value, path, fail) => {
  if (hasFields(value, fields)) return
  if (!isRecord(value)) return fail(path, `Expected ${expected}`)
  for (const name of Object.keys(value)) {
    if (value[name] !== undefined && !fields.known.has(name)) fail(`${path}.${name}`, `Unexpected property "${name}"`)
  }
  for (const field of fields.typed) {
    if (!isField(value[field.name], field)) fail(`${path}.${field.name}`, `Expected ${field.type}`)
  }
}

/** An array of values that pass `check`. `content` is what the message calls them. */
const list = (check: Check, content: string, canBeEmpty = false): Check => (value, path, fail) => {
  if (!Array.isArray(value) || (!value.length && !canBeEmpty)) {
    return fail(path, `Expected ${canBeEmpty ? "" : "non-empty "}array of ${content}`)
  }
  for (let i = 0; i < value.length; i++) check(value[i], `${path}[${i}]`, fail)
}

const text: Check = (value, path, fail) => {
  if (typeof value !== "string") fail(path, "Expected string")
}
const chartText: Check = (value, path, fail) => {
  if (!validChartText(value)) fail(path, "Expected non-blank string (<= 240 Unicode code points)")
}
const checkRun = object(RUN, "an AnswerRun object")
const runs = list((value, path, fail) => {
  if (!isRun(value)) checkRun(value, path, fail)
}, "AnswerRun")
const insight: Check = (value, path, fail) => {
  object(INSIGHT, "an AnswerInsight object")(value, path, fail)
  if (isRecord(value) && value.action !== undefined) object(ACTION, "action object")(value.action, `${path}.action`, fail)
}

/** The lists of each block type, in the order of their errors. */
const LISTS: Record<string, Record<string, Check>> = {
  p: { runs },
  quote: { runs },
  heading: { runs },
  list: { items: list(runs, "list items") },
  table: { header: list(runs, "header cells"), rows: list(list(runs, "table cells", true), "table rows", true) },
  options: { options: list(object(OPTION, "an AnswerOption object"), "options") },
  insights: { items: list(insight, "insights") },
  tools: { items: list(object(TOOL, "an AnswerToolRun object"), "tool runs") },
  context: { refs: list(text, "ref strings") },
}

function checkChart({ title, kind, labels, series }: Record<string, unknown>, path: string, fail: Fail) {
  chartText(title, `${path}.title`, fail)
  const name = chartKind(kind)
  if (!name) fail(`${path}.kind`, 'Expected chart kind "bar", "line", "area", or "pie"')
  const isPie = name === "pie"
  let count: number | undefined
  if (!Array.isArray(labels) || !labels.length || labels.length > 200) {
    fail(`${path}.labels`, "Expected array of 1..200 non-blank labels")
  } else {
    count = labels.length
    list(chartText, "")(labels, `${path}.labels`, fail)
  }
  if (!Array.isArray(series) || !series.length || series.length > 12) return fail(`${path}.series`, "Expected array of 1..12 series")
  if (isPie && series.length !== 1) fail(`${path}.series`, "Pie chart must have exactly 1 series")
  const number: Check = (value, path, fail) => {
    if (!Number.isFinite(value)) fail(path, "Expected finite number")
    else if (isPie && (value as number) < 0) fail(path, "Pie chart values must be non-negative")
  }
  const entry: Check = (value, path, fail) => {
    object(SERIES, "a chart series object")(value, path, fail)
    if (!isRecord(value)) return
    const { label, values } = value
    chartText(label, `${path}.label`, fail)
    if (Array.isArray(values) && count !== undefined && values.length !== count) {
      fail(`${path}.values`, `Expected ${count} values to match labels length, got ${values.length}`)
    }
    list(number, "finite numbers", true)(values, `${path}.values`, fail)
  }
  list(entry, "")(series, `${path}.series`, fail)
}

function describeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value)
  return value === null || ["number", "boolean", "undefined"].includes(typeof value) ? `${value}` : typeof value
}

const block: Check = (value, path, fail) => {
  const expected = "an AnswerBlock object"
  if (!isRecord(value)) return fail(path, `Expected ${expected}`)
  const fields = blockFields(value)
  if (!fields) return fail(`${path}.type`, `Unknown or invalid block type (${describeValue(value.type)})`)
  object(fields, expected)(value, path, fail)
  const { type, level } = value
  if (type === "chart") return checkChart(value, path, fail)
  if (type === "heading" && level !== 1 && level !== 2 && level !== 3) fail(`${path}.level`, "Expected heading level 1, 2, or 3")
  const lists = LISTS[type as string] ?? {}
  for (const name of Object.keys(lists)) lists[name](value[name], `${path}.${name}`, fail)
}

export function validateAnswerBlocks(blocks: unknown): AnswerBlockValidationResult {
  const errors: AnswerBlockValidationError[] = []
  const fail: Fail = (path, message) => errors.push({ path, message })
  if (Array.isArray(blocks)) list(block, "", true)(blocks, "$", fail)
  else fail("$", "Expected an array of AnswerBlock objects")
  return { valid: errors.length === 0, schemaVersion: ANSWER_BLOCK_SCHEMA_VERSION, errors }
}
