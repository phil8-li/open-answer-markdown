import { validateAnswerBlocks } from "./schema.js";
export function parseAnswerChart(source) {
    try {
        const { title, kind, labels, series } = JSON.parse(source);
        const chart = {
            type: "chart", title, kind, labels, series: series.map(({ label, values }) => ({ label, values })),
        };
        return String(kind) && validateAnswerBlocks([chart]).valid ? chart : null;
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
