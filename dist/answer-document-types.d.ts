import type { ReadonlyAnswerBlock } from "./answer-markdown.ts";
import type { AnswerRun } from "./types.ts";
/** Version of the snapshot JSON, and of the changes that a document makes without `changeVersion`. */
export declare const ANSWER_CHANGE_VERSION = 1;
/** What a v1 list block cannot say about one item. `indent` counts columns; a tab goes to the next multiple of 4. */
export type AnswerItemMark = {
    readonly indent: number;
    readonly number?: number;
};
export type AnswerNode = {
    /** UTF-16 offset where the block started when it was created, plus ".<n>" after the n-th rewrite. */
    readonly key: string;
    /** True: no later append can change this node. False: its type and content are provisional. */
    readonly settled: boolean;
    /** Always valid against block schema v1. */
    readonly block: ReadonlyAnswerBlock;
    /** Columns before the first source line. Omitted when 0, and on lists, where `marks` has it. */
    readonly indent?: number;
    /** One entry for each list item. Present on every list, and only there. */
    readonly marks?: readonly AnswerItemMark[];
    /** Full text after the opening fence, when it says more than the language or tag. */
    readonly info?: string;
    /** Entries of a structured fence that were not valid and are not in `block`. Omitted when 0. */
    readonly dropped?: number;
};
/** A run of p, heading or quote; an item of a list; a row of a table. */
export type AnswerChild = Readonly<AnswerRun> | readonly Readonly<AnswerRun>[] | readonly (readonly Readonly<AnswerRun>[])[];
/**
 * Ops apply in order. `at` is a node position after the ops before it.
 * `children` and `text` touch only a node that is not settled; a change to a settled node (after `sync`) is a `splice`.
 */
export type AnswerChangeOp = 
/** Remove `remove` nodes at `at`, then insert `nodes`. A node that keeps its key is an update, not a new node. */
{
    readonly op: "splice";
    readonly at: number;
    readonly remove: number;
    readonly nodes: readonly AnswerNode[];
}
/** Keep the first `keep` runs, items or rows, drop the rest, then add. `marks` pairs with `add` on lists, and only there. */
 | {
    readonly op: "children";
    readonly at: number;
    readonly keep: number;
    readonly add: readonly AnswerChild[];
    readonly marks?: readonly AnswerItemMark[];
}
/** Keep `keep` UTF-16 units of a code block, or of run number `run`, then add. Never splits a surrogate pair. */
 | {
    readonly op: "text";
    readonly at: number;
    readonly run?: number;
    readonly keep: number;
    readonly add: string;
}
/** Mark `count` nodes from `at` as settled. */
 | {
    readonly op: "settle";
    readonly at: number;
    readonly count: number;
};
export type AnswerChange = {
    readonly v: typeof ANSWER_CHANGE_VERSION;
    /** Revision that this change starts from. */
    readonly from: number;
    /** `from + 1`. Equal to `from` when nothing changed: `ops` is then empty and the next two fields are absent. */
    readonly to: number;
    readonly ops: readonly AnswerChangeOp[];
    /** Present only when the value changes. */
    readonly finished?: boolean;
    /** Total context references that the host rejected. Present only when the value changes. */
    readonly withheld?: number;
};
/**
 * The ops of version 2: those of version 1, and `children` and `text` inside one item of a list, one row of a table or one
 * cell of a row. `keep` and `add` then count what stands there: the runs of the item or the cell, or the cells of the row.
 * `row` counts from the first row after the header.
 */
export type AnswerChangeOpV2 = AnswerChangeOp | {
    readonly op: "children";
    readonly at: number;
    readonly item: number;
    readonly keep: number;
    readonly add: readonly Readonly<AnswerRun>[];
} | {
    readonly op: "children";
    readonly at: number;
    readonly row: number;
    readonly keep: number;
    readonly add: readonly (readonly Readonly<AnswerRun>[])[];
} | {
    readonly op: "children";
    readonly at: number;
    readonly row: number;
    readonly cell: number;
    readonly keep: number;
    readonly add: readonly Readonly<AnswerRun>[];
} | {
    readonly op: "text";
    readonly at: number;
    readonly item: number;
    readonly run: number;
    readonly keep: number;
    readonly add: string;
} | {
    readonly op: "text";
    readonly at: number;
    readonly row: number;
    readonly cell: number;
    readonly run: number;
    readonly keep: number;
    readonly add: string;
};
/** A change of a document with `changeVersion: 2`. A growing row or item sends its new text, not the whole row or item. */
export type AnswerChangeV2 = Omit<AnswerChange, "v" | "ops"> & {
    readonly v: 2;
    readonly ops: readonly AnswerChangeOpV2[];
};
export type AnswerSnapshot = {
    readonly v: typeof ANSWER_CHANGE_VERSION;
    readonly revision: number;
    readonly finished: boolean;
    readonly withheld: number;
    readonly nodes: readonly AnswerNode[];
};
export type AnswerDocumentErrorCode = "limit" | "finished" | "recursive" | "gap" | "version" | "invalid";
export declare class AnswerDocumentError extends Error {
    readonly code: AnswerDocumentErrorCode;
    constructor(code: AnswerDocumentErrorCode, message: string);
}
