import type { AnswerBlock } from "./types.ts";
export type AnswerChart = {
    type: "chart";
    title: string;
    kind: "bar" | "line" | "area" | "pie";
    labels: string[];
    series: {
        label: string;
        values: number[];
    }[];
};
/** JSON Schema maxLength counts Unicode code points, not UTF-16 units. */
export declare function validChartText(value: unknown): value is string;
export declare function parseAnswerChart(source: string): AnswerChart | null;
export declare function answerBlockIsObject(block: AnswerBlock): boolean;
