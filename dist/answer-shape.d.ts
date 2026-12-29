type Field = {
    name: string;
    type: string;
    optional: boolean;
};
/** `known` has every name. `typed` has the fields that have one type of value. */
export type Fields = {
    known: ReadonlySet<string>;
    typed: readonly Field[];
};
export declare const RUN: Fields;
export declare const OPTION: Fields;
export declare const INSIGHT: Fields;
export declare const ACTION: Fields;
export declare const TOOL: Fields;
export declare const SERIES: Fields;
/** The fields of a block, or undefined for a type that is not in schema v1. */
export declare const blockFields: (block: Record<string, unknown>) => Fields | undefined;
export declare const isRecord: (value: unknown) => value is Record<string, unknown>;
export declare function hasOnlyKeys(value: Record<string, unknown>, allowed: {
    has(key: string): boolean;
}): boolean;
export declare function isField(value: unknown, { type, optional }: Field): boolean;
/** An object with these fields and no other key. */
export declare function hasFields(value: unknown, { known, typed }: Fields): value is Record<string, unknown>;
/** The same as `hasFields(value, RUN)`, written out: nearly every value in an answer is a run, and this is four times as fast. */
export declare const isRun: (value: unknown) => boolean;
/** The most arrays around `chart.kind` in a document, also in Swift. A Swift client cannot read more than 512 levels in one JSON message. */
export declare const MAX_KIND_DEPTH = 500;
/** The name inside the arrays of `chart.kind`, or null. The functions of 0.1.0 have no limit. */
export declare function chartKind(value: unknown, limit?: number): string | null;
/** An independent `chart.kind`. The arrays can be deep, so this is a loop. */
export declare function copyChartKind(kind: unknown): unknown;
type Copy = (value: any) => any;
/** How each field of a block is copied. `each` copies the values of an array. */
export declare function fieldCopies(each: (values: any, copy: Copy) => any): Record<string, Copy>;
/** Equal in every key. `keysOf` says which keys of an object count. Arrays with one value can be deep, so they are a loop. */
export declare function sameTree(a: any, b: any, keysOf?: (value: object) => string[]): boolean;
/** Units before `keep` end with the first half of a pair, and the second half follows. */
export declare function splitsSurrogatePair(text: string, keep: number): boolean;
/** Where `closer` is from `start` on without a backslash before it, or -1. */
export declare function nextDelimiter(text: string, closer: string, start: number): number;
/** An odd number of backslashes stands before `at`. */
export declare function escapedDelimiter(text: string, at: number): boolean;
/** The end of the link address that starts at `start`, or the length of the text. A backslash protects the unit after it. */
export declare function destination(text: string, start: number, extended?: boolean, depth?: number, pairs?: Map<number, number>): {
    end: number;
    depth: number;
};
/** The tag of a fence that this package reads as data. */
export declare const isBuiltIn: (tag: string) => boolean;
export declare const BREAK: RegExp;
/** A line that is bold as a whole, also with a colon after it. `star` is its first star after the opening ones. */
export declare const isBoldLine: (line: string, star?: number) => boolean;
/** What ends the formula that starts at `at`, if one does. */
export declare function formulaCloser(text: string, at: number): string | undefined;
/** A line that is only `$$x$$`. */
export declare const isFormulaLine: (line: string) => boolean;
/** Units that a bare address can have after its host starts. */
export declare const isAddressUnit: (text: string) => boolean;
/**
 * The bare address at `at`: `stop` is where its characters end, and `end` is before the marks that close a sentence or a bracket.
 * A complete formula ends it. Without `final`, `isOpen` says that later text can change it.
 */
export declare function addressAt(text: string, at: number, final: boolean, formulas: boolean): {
    end: number;
    stop: number;
    isOpen: boolean;
} | undefined;
/** A line without the CR of its CRLF. */
export declare const withoutCR: (line: string) => string;
export {};
