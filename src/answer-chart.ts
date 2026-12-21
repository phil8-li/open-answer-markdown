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
    const value: unknown = JSON.parse(source)
    if (!value || typeof value !== "object") return null
    const chart = value as Record<string, unknown>
    if (typeof chart.title !== "string" || !chart.title.trim() || chart.title.length > 240)
      return null
    const canonicalKind = String(chart.kind)
    if (!["bar", "line", "area", "pie"].includes(canonicalKind)) return null
    if (
      !Array.isArray(chart.labels) ||
      !chart.labels.length ||
      chart.labels.length > 200 ||
      !chart.labels.every(
        (label) => typeof label === "string" && label.trim() && label.length <= 240,
      )
    )
      return null
    const labels = chart.labels as string[]
    if (!Array.isArray(chart.series) || !chart.series.length || chart.series.length > 12)
      return null
    const series: AnswerChart["series"] = []
    for (const item of chart.series) {
      if (!item || typeof item !== "object") return null
      const entry = item as Record<string, unknown>
      if (
        typeof entry.label !== "string" ||
        !entry.label.trim() ||
        entry.label.length > 240 ||
        !Array.isArray(entry.values) ||
        entry.values.length !== labels.length ||
        !entry.values.every((number) => typeof number === "number" && Number.isFinite(number))
      )
        return null
      if (canonicalKind === "pie" && entry.values.some((number) => Number(number) < 0)) return null
      series.push({ label: entry.label, values: entry.values as number[] })
    }
    if (canonicalKind === "pie" && series.length !== 1) return null
    return {
      type: "chart",
      title: chart.title,
      kind: chart.kind as AnswerChart["kind"],
      labels,
      series,
    }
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
