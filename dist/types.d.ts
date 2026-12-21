/** Half-open UTF-16 offsets; one-based, inclusive line numbers. */
export type AnswerSourceRange = {
    startOffset: number;
    endOffset: number;
    startLine: number;
    endLine: number;
};
/** Non-enumerable source metadata is never part of the v1 wire format. */
export type AnswerBlock = AnswerBlockValue & {
    range?: AnswerSourceRange;
};
type AnswerBlockValue = import("./answer-chart.ts").AnswerChart | {
    type: "p";
    runs: AnswerRun[];
} | {
    type: "heading";
    level: 1 | 2 | 3;
    runs: AnswerRun[];
} | {
    type: "list";
    items: AnswerRun[][];
    ordered?: boolean;
} | {
    type: "quote";
    runs: AnswerRun[];
} | {
    type: "code";
    text: string;
    lang?: string;
} | {
    type: "table";
    header: AnswerRun[][];
    rows: AnswerRun[][][];
} | {
    type: "divider";
} | {
    type: "options";
    prompt?: string;
    options: AnswerOption[];
} | {
    type: "insights";
    items: [AnswerInsight, ...AnswerInsight[]];
} | {
    type: "tools";
    items: AnswerToolRun[];
} | {
    type: "context";
    refs: string[];
};
export type AnswerToolRun = {
    tool: string;
    target?: string;
};
export type AnswerRun = {
    text: string;
    link?: boolean;
    href?: string;
    bold?: boolean;
    italic?: boolean;
    code?: boolean;
    ref?: string;
};
export type AnswerOption = {
    label: string;
    description?: string;
    icon?: string;
    prompt: string;
    accent?: string;
    recommended?: boolean;
    rationale?: string;
};
export type AnswerInsight = {
    label: string;
    value: string;
    description?: string;
    action?: {
        label: string;
        href: string;
    };
};
export {};
