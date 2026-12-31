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
export declare function parseAnswerChart(source: string): AnswerChart | null;
export declare function answerBlockIsObject(block: AnswerBlock): boolean;
