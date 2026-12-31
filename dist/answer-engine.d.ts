import type { AnswerFenceParser, AnswerMarkdownOptions } from "./answer-markdown.ts";
import type { AnswerItemMark } from "./answer-document-types.ts";
import type { AnswerBlock, AnswerRun } from "./types.ts";
export type Grammar = {
    streaming: boolean;
    ranges: boolean;
    legacyFences: boolean;
    extended: boolean;
    accept: (id: string) => boolean;
    fences: Readonly<Record<string, AnswerFenceParser>> | undefined;
    /** The document grammar: formulas, readable rejected fences, source facts, no premature bold heading. */
    document: boolean;
    /** The default scan for complete links read this many units at the start of an inline text together with the text before it.
     * -1: none, but for it a star stands before the text. */
    skip?: number;
    /** A scheme already started in the visible text before the checkpoint. */
    inside?: boolean;
};
export declare const isAnswerContextReference: (id: string) => boolean;
export declare const newGrammar: (options: AnswerMarkdownOptions, document?: boolean) => Grammar;
export declare function sameInline(source: string, runs: readonly AnswerRun[]): boolean;
export declare const isWholeBold: (line: string, g: Pick<Grammar, "extended">) => boolean;
/** Each unpaired surrogate becomes U+FFFD, so the length does not change. */
export declare const wellFormed: (text: string) => string;
type Structured = {
    block: AnswerBlock;
    dropped: number;
};
type FenceInfo = {
    marks: string;
    info: string;
    token: string;
    tag: string;
    lang: string | undefined;
};
/**
 * What the host said about the last line of a fence before that line had its newline: an ID, or a closing line without `id`.
 * `line` counts from the line after the opening one of the fence at `at`.
 */
export type Verdict = {
    at: number;
    line: number;
    id?: string;
    said: boolean | AnswerBlock | null;
};
export declare function cloneAnswerBlock(block: AnswerBlock): AnswerBlock;
/** What a v1 block cannot say. Offsets are absolute. Only the document grammar fills them. */
export type BlockFacts = {
    start: number;
    indent: number;
    marks?: Shared<AnswerItemMark>;
    info?: string;
    dropped: number;
};
/** Blocks in source order. `facts` has one entry for each block in the document grammar, and is empty in v1. */
export type Reading = {
    blocks: AnswerBlock[];
    facts: BlockFacts[];
    withheld: number;
};
type Reader = Reading & {
    /** Every block so far is final and the next one starts at `offset`. `v1` is the boundary that 0.1.0 counts. Returns true to stop. */
    settle?: (offset: number, line: number, v1: boolean) => boolean;
    /** The fence after the last boundary needs the host and is still open, or its closing line is. True: leave it to the caller, who reads it
     * into a checkpoint, so the host is asked once. */
    leave?: () => boolean;
    verdict?: Verdict;
    fenced?: boolean;
};
export declare const reading: () => Reading;
/** Read complete blocks from `text`, which starts at `offset` on `firstLine`. This is the oracle for the engine below. */
export declare function readBlocks(text: string, g: Grammar, out?: Reader, offset?: number, firstLine?: number): Reading;
export type Shared<T> = {
    list: T[];
    size: number;
    tail: T[];
};
export declare const ownList: <T>(values: T[]) => Shared<T>;
export declare const sharedLength: (values: Shared<unknown>) => number;
export declare const sharedAt: <T>(values: Shared<T>, i: number) => T;
/** The values as a frozen array, built on the first call. */
export declare function lazyList<T>({ list, size, tail }: Shared<T>): () => readonly T[];
type Text = {
    id: object;
    head: string;
    small: string;
    length: number;
    /** Length when this update began, and what the update added. */
    from: number;
    added: string;
};
type Lead = {
    at: number;
    id: object;
    length: number;
    loose: string;
    from: number;
    added: string;
};
type Parts = Shared<unknown> & {
    leads?: Lead[];
    /** The runs of the item, or of the cell, that still grows: child number `at` of the block, and the cell in that row. */
    last?: {
        at: number;
        cell: number;
        runs: Parts;
    };
};
export declare const knownParts: (target: object) => Parts | undefined;
/** Define `key` as an array that is built on its first read, and keep its parts. */
export declare function share(target: object, key: string, values: Parts): void;
export declare function partsOf(block: AnswerBlock): Parts;
/** Make a finished block immutable. The final part of a shared array is frozen when it is written. */
export declare function freezeBlock(block: AnswerBlock): void;
/** Forget how the text of a final block grew. */
export declare function closeBlock(block: AnswerBlock): void;
export type TextDiff = {
    keep: number;
    add: string;
};
/**
 * `keep` children are the same. `text`: child number `keep` is the same run with another text. `runs`: only the runs that
 * still grow in child number `keep` changed. Null: nothing changed.
 */
export type BlockDiff = {
    keep: number;
    text?: TextDiff;
    runs?: RunsDiff;
} | null;
/** A change of the runs of one item or cell. */
export type RunsDiff = {
    cell: number;
    from: Parts;
    to: Parts;
    diff: NonNullable<BlockDiff>;
};
/**
 * Compare two versions of one block, reading only what can differ. With `adopt`, values of the new block `b` that did
 * not change are replaced with those of `a`, so they keep their identity. With `texts`, a changed text gets its difference.
 * Undefined: only the whole block says the change.
 */
export declare function diffBlock(a: AnswerBlock, b: AnswerBlock, adopt?: boolean, texts?: boolean): BlockDiff | undefined;
/** The same for two lists of children. `isRuns`: a child is a run, and not an item or a row. */
export declare function diffParts(left: Parts, right: Parts, adopt: boolean, texts: boolean, isRuns: boolean): BlockDiff;
export declare function sharedFrom<T>(values: Shared<T>, from: number): T[];
/** Length of the equal start of two lists of marks. */
export declare function sameMarks(a: Shared<AnswerItemMark>, b: Shared<AnswerItemMark>): number;
type Inline = {
    /** Runs whose opening and closing decisions cannot change. */
    runs: AnswerRun[];
    count: number;
    inside?: boolean;
    /** `Grammar.skip` for the rest. */
    skip: number;
    /** The final part of the ordinary run after them. */
    plain: Text;
    /** The rest: it starts at or before the first opener that later text can still complete. */
    source: Text;
    /** A destination hides all its text, not just its syntax. */
    hidden?: {
        runs: AnswerRun[];
        guard: string[];
        depth: number;
        slash: boolean;
    };
    /** Before a provisional span: a possible closer reopens this suffix, never a previous block. */
    back?: {
        inside?: boolean;
        guard: string[];
        plain: Text;
        count: number;
        skip: number;
        source: Text;
        streaming: boolean | undefined;
    };
    /** The rest starts with a formula that is still open: while text arrives, only one of these changes how the text after it is read. */
    closers?: string[];
    short?: Short;
    /** A long rest whose last run only gets longer while ordinary characters arrive. */
    open?: {
        before: AnswerRun[];
        last: AnswerRun;
        text: Text;
        streaming: boolean;
        lead?: Lead;
        quiet: number;
        address: boolean;
        /** A bracket or parenthesis can still complete an explicit link. */
        isLink: boolean;
    };
};
/** A long rest without a complete span, in a short form that later text reads in the same way. */
type Short = {
    /** The openers with the text around them, and then everything from `at` on as it was written. */
    source: string;
    at: number;
    /** Start of the run that has `at`, what it shows of the context, and what it shows in the place of that. */
    run: number;
    context: string;
    text: Text;
    /** `text` has the final text before the rest too. */
    joined: boolean;
    /** Runs before the cut run, and the style of the cut run (undefined when trailing marks hide it). */
    prefix: AnswerRun[];
    style?: AnswerRun;
    /** The text that was taken out has an address, and this open mark keeps it as text. */
    quiet?: number;
};
type Position = {
    /** Offset and line where the block starts. */
    at: number;
    line: number;
    indent: number;
    /** Offset of `pending`: source that the next update reads again. */
    next: number;
    pending: string;
};
type RowCache = Position & {
    kind: "table" | "list";
    /** A line without a newline. The last cell is still growing; an unescaped pipe ends it. */
    row?: {
        cells: AnswerRun[][];
        inline?: Inline;
        gap: string;
        raw: Text;
        mark?: AnswerItemMark;
    };
    ordered: boolean;
    header: AnswerRun[][];
    /** Complete rows or items before `pending`. */
    values: unknown[];
    marks: AnswerItemMark[];
    count: number;
    /** Offset where the last line before `pending` ends. */
    end: number;
};
type ProseCache = Position & {
    kind: "p" | "quote" | "heading";
    level?: number;
    /** New text with one of `marks` can give an open line another meaning: a star makes it a heading, a line end makes it a formula, and a
     * dot after digits makes it an item.
     * Then the text is read again from the state before the line, or the whole paragraph is when there is none. */
    retry?: {
        marks: string;
        before?: ProseCache;
        more?: Text;
        /** The paragraph starts with an open bold link that has a star, so its lines can together be a heading when it ends. */
        isBold?: boolean;
    };
    inline: Inline;
    /** Text exists, so a space joins the next line. */
    started: boolean;
    /** White space of a quote that shows only when text follows it. */
    gap: string;
    /** `pending` goes on with a line that is known to be text. */
    inside: boolean;
    linePipe: boolean;
    /** The line before has a pipe, so a separator line makes it a table header. */
    pipe: boolean;
    /** Complete lines before `pending`. */
    lines: number;
    /** Offset where the last line with text ends. */
    end: number;
};
type FenceCache = Position & {
    kind: "fence";
    fence: FenceInfo;
    /** `pending` goes on with a line that cannot close the fence. */
    inside: boolean;
    /** Complete lines before `pending`. */
    lines: number;
    /** The body without the newlines at its end; they wait in `gap`. */
    text: Text;
    gap: string;
    /** Only for the built-in tags. */
    data: FenceData | undefined;
};
type FenceData = {
    /** One JSON value, or one entry for each line. Insights can be both; their first character decides. */
    mode: "json" | "lines" | undefined;
    /** The body has more than white space. */
    solid: boolean;
    json: JSONEnd;
    read: Structured | null | undefined;
    /** Valid entries of complete lines, and how many are not valid. */
    entries: unknown[];
    count: number;
    recommended: boolean;
    dropped: number;
    withheld: number;
};
type Cache = (RowCache | ProseCache | FenceCache) & {
    /** The open line in `pending` is a block of its own: its checkpoint, and the block before it as it was shown. */
    after?: {
        cache: Cache;
        raw: Text;
        blocks: AnswerBlock[];
        facts: BlockFacts[];
    };
};
/** Finds the end of one JSON value without a parse, so an open chart is parsed once and not for each update. */
type JSONEnd = {
    depth: number;
    string: boolean;
    escaped: boolean;
    complete: boolean;
    /** It can never be JSON, for example because more text follows a complete value. */
    failed: boolean;
};
/** Decides how much of an unfinished answer has a meaning that is settled enough to show. Reads each complete line once. */
type Hold = {
    /** Open fence: its marks, and whether its lines are context IDs. */
    marks: string;
    context: boolean;
    math: boolean;
    table: boolean;
    single: boolean;
    /** The line before has a pipe. `header` is its offset when it can only be shown with the next line, or -1. */
    pipe: boolean;
    header: number;
    /** Offset of the unfinished line, and its text. */
    line: number;
    text: Text;
    /** Set once when the line is longer than HOLD. True: it is an ordinary line, and `text` only says whether it has a pipe. */
    long: boolean | undefined;
    /** Once released for display, the current line cannot be held again before its newline. */
    released: boolean;
    /** Offset of the first unit that is not shown, and the text from there. */
    shown: number;
    held: string;
    /** The first half of a surrogate pair follows this text, so a CR at its end is not half of a CRLF. */
    half: boolean;
};
type Boundaries = {
    offsets: number[];
    counts: number[];
    withheld: number[];
    size: number;
};
/** Everything the engine knows after an update. A state is never changed, so a failed update leaves no trace. */
export type State = {
    all: Text;
    hold: Hold | undefined;
    /** The open region: everything after the last settled boundary. */
    start: number;
    line: number;
    /** Its source, while it has no cache. */
    region: string;
    cache: Cache | undefined;
    /** Final blocks before it, and the last boundary that 0.1.0 counts. */
    count: number;
    v1: {
        count: number;
        end: number;
    };
    boundaries: Boundaries;
    /** Rejected references before the region, and in it. */
    withheld: number;
    openWithheld: number;
    /** Only in a document: the answer of the host about a line of the region that has no newline yet. */
    verdict: Verdict | undefined;
    /** White space at the end of the open line, and marks that say nothing new there. No block shows it until more text follows. */
    spaces: string;
    /** What the region shows, while such text cannot change it. */
    open: (Reading & {
        g: Grammar;
        marks: RegExp | undefined;
    }) | undefined;
};
export type Step = Reading & {
    state: State;
    /** The first `finals` blocks are final. The rest is the open region. */
    finals: number;
    /** Units read to make this step. */
    work: number;
    /** Units copied or flattened to make this step. */
    copied: number;
    stopped: boolean;
};
export declare const newState: (g: Grammar) => State;
/**
 * Read `input` after `state`. `half`: the first half of a surrogate pair follows it.
 * `stop` can end the step at a settled boundary; the rest of the input is then not read.
 */
export declare function advance(state: State, input: string, g: Grammar, half?: boolean, final?: boolean, stop?: (offset: number) => boolean): Step;
/** The text after what `state` has read, or undefined when `text` does not start with it. */
export declare function continuation(state: State, text: string): string | undefined;
export type Rewrite = Reading & {
    state: State;
    /** Blocks before the change that stay. */
    kept: number;
    finals: number;
    /** Position of the first old block that follows `blocks`, or -1 when `blocks` reaches the end of the text. */
    resume: number;
    /** Units that the old and the new text share at the start. */
    prefix: number;
    work: number;
};
/**
 * Read `text` in place of the text of `state`. Starts at the last settled boundary before the first difference,
 * and stops at the first new boundary in the common end that was a boundary before: the old blocks go on from there.
 * `half`: the first half of a surrogate pair follows `text`.
 */
export declare function rewrite(old: State, text: string, g: Grammar, half?: boolean): Rewrite;
export {};
