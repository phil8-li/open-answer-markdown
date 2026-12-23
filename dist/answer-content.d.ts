import type { ReadonlyAnswerBlock } from "./answer-markdown.ts";
import type { AnswerRun } from "./types.ts";
export type AnswerInline = {
    kind: "run";
    run: AnswerRun;
} | {
    kind: "citation";
    id: string;
    run: AnswerRun;
} | {
    kind: "math";
    source: string;
    display: boolean;
    run: AnswerRun;
};
export type AnswerDiffLine = {
    sign: "+" | "-" | " " | "@";
    text: string;
};
export type AnswerEmbed = {
    id: string;
    kind: string;
    title: string;
    media?: string;
    bytes?: number;
    fallback?: string;
};
export type AnswerContent = {
    kind: "callout";
    tone: "note" | "tip" | "important" | "warning" | "caution";
    runs: AnswerRun[];
} | {
    kind: "footnotes";
    notes: {
        id: string;
        runs: AnswerRun[];
    }[];
} | {
    kind: "math";
    source: string;
} | {
    kind: "diff";
    lines: AnswerDiffLine[];
} | {
    kind: "embed";
    embed: AnswerEmbed;
};
export declare function readAnswerInline(runs: readonly Readonly<AnswerRun>[], accept?: (id: string) => boolean): AnswerInline[];
export declare function readAnswerContent(block: ReadonlyAnswerBlock): AnswerContent | null;
export declare function readTaskItem(item: readonly Readonly<AnswerRun>[]): {
    checked: boolean;
    runs: AnswerRun[];
} | null;
export declare function answerListDepths(indents: readonly number[]): number[];
