import type { AnswerBlock } from "./types.ts";
export type AnswerFenceParser = (body: string, tag: string) => AnswerBlock | null | undefined;
export type AnswerMarkdownOptions = {
    streaming?: boolean;
    /** Accept opaque context IDs using the caller's own catalog. */
    acceptReference?: (id: string) => boolean;
    /** Closed non-built-in fences only. Keys are exact, case-sensitive tags. */
    customFences?: Readonly<Record<string, AnswerFenceParser>>;
    /** Attach local, non-enumerable source spans. */
    includeRanges?: boolean;
    /** Close a fence as 0.1.0 did: at any line that starts with three backticks. A rollback switch. Default false. */
    legacyFences?: boolean;
    /** Use the link and table rules of AnswerDocument. Default false. */
    extendedMarkdown?: boolean;
};
export declare function parseAnswerMarkdown(text: string, options?: AnswerMarkdownOptions): AnswerBlock[];
export type AnswerMarkdownStream = (text: string) => AnswerBlock[];
type DeepReadonly<T> = {
    readonly [K in keyof T]: DeepReadonly<T[K]>;
};
export type ReadonlyAnswerBlock = DeepReadonly<AnswerBlock>;
export type AnswerBlockPatch = {
    op: "append" | "replace";
    index: number;
    block: ReadonlyAnswerBlock;
} | {
    op: "truncate";
    index: number;
};
export type AnswerMarkdownUpdate = {
    /** Lazily materialized, stable snapshot. Skip this field for patch-only rendering. */
    readonly blocks: readonly ReadonlyAnswerBlock[];
    readonly settledCount: number;
    readonly patches: readonly AnswerBlockPatch[];
};
export type AnswerMarkdownStats = {
    chunks: number;
    settledBlocks: number;
    invalidations: number;
    reparsedChars: number;
    totalChars: number;
};
export type IncrementalAnswerMarkdownStream = AnswerMarkdownStream & {
    /** Immutable snapshot from full accumulated input. */
    push(text: string): readonly ReadonlyAnswerBlock[];
    diff(text: string): AnswerMarkdownUpdate;
    patch(text: string): AnswerMarkdownUpdate;
    append(delta: string): AnswerMarkdownUpdate;
    pushDelta(delta: string): AnswerMarkdownUpdate;
    stats(): AnswerMarkdownStats;
};
/** Apply ordered patches in place, cloning only changed blocks for mutable consumers. */
export declare function applyAnswerBlockPatches(target: AnswerBlock[], patches: readonly AnswerBlockPatch[]): AnswerBlock[];
export declare function createAnswerMarkdownStream(options?: AnswerMarkdownOptions): IncrementalAnswerMarkdownStream;
export {};
