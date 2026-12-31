import { validateAnswerBlocks } from "./schema.ts"
import type { AnswerBlock } from "./types.ts"

export type AnswerChart = {
  type: "chart"
  title: string
  kind: "bar" | "line" | "area" | "pie"
  labels: string[]
  series: { label: string; values: number[] }[]
}

export function parseAnswerChart(source: string): AnswerChart | null {
  try {
    const { title, kind, labels, series } = JSON.parse(source)
    // Other fields are ignored, so only the known ones are checked.
    const chart: AnswerChart = {
      type: "chart", title, kind, labels, series: series.map(({ label, values }: AnswerChart["series"][number]) => ({ label, values })),
    }
    // As in 0.1.0, a kind in more arrays than the stack can hold throws here, and the chart is not valid.
    return String(kind) && validateAnswerBlocks([chart]).valid ? chart : null
  } catch {
    return null
  }
}

export function answerBlockIsObject(block: AnswerBlock): boolean {
  return (
    block.type === "table" ||
    block.type === "chart" ||
    block.type === "options" ||
    block.type === "insights"
  )
}
