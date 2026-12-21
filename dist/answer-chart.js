export function parseAnswerChart(source) {
    try {
        const value = JSON.parse(source);
        if (!value || typeof value !== "object")
            return null;
        const chart = value;
        if (typeof chart.title !== "string" || !chart.title.trim() || chart.title.length > 240)
            return null;
        const canonicalKind = String(chart.kind);
        if (!["bar", "line", "area", "pie"].includes(canonicalKind))
            return null;
        if (!Array.isArray(chart.labels) ||
            !chart.labels.length ||
            chart.labels.length > 200 ||
            !chart.labels.every((label) => typeof label === "string" && label.trim() && label.length <= 240))
            return null;
        const labels = chart.labels;
        if (!Array.isArray(chart.series) || !chart.series.length || chart.series.length > 12)
            return null;
        const series = [];
        for (const item of chart.series) {
            if (!item || typeof item !== "object")
                return null;
            const entry = item;
            if (typeof entry.label !== "string" ||
                !entry.label.trim() ||
                entry.label.length > 240 ||
                !Array.isArray(entry.values) ||
                entry.values.length !== labels.length ||
                !entry.values.every((number) => typeof number === "number" && Number.isFinite(number)))
                return null;
            if (canonicalKind === "pie" && entry.values.some((number) => Number(number) < 0))
                return null;
            series.push({ label: entry.label, values: entry.values });
        }
        if (canonicalKind === "pie" && series.length !== 1)
            return null;
        return {
            type: "chart",
            title: chart.title,
            kind: chart.kind,
            labels,
            series,
        };
    }
    catch {
        return null;
    }
}
export function answerBlockIsObject(block) {
    return (block.type === "table" ||
        block.type === "chart" ||
        block.type === "options" ||
        block.type === "insights");
}
