import type { AnswerFenceParser } from "./answer-markdown.ts";
import { type AnswerChange, type AnswerChangeV2, type AnswerNode, type AnswerSnapshot } from "./answer-document-types.ts";
export type AnswerDocumentOptions = {
    /** Decides whether a context ID can be shown. Sees complete lines only, each once until a rewrite. */
    acceptReference?: (id: string) => boolean;
    /** Handlers for closed fences with a tag that is not built in. Keys are exact, case-sensitive tags. Each fence once until a rewrite. */
    customFences?: Readonly<Record<string, AnswerFenceParser>>;
    /** The longest text, in UTF-16 units. Default 16,777,216. */
    maxChars?: number;
    /** Version of the changes. The default is 1, which each receiver can read. See `AnswerDocumentOptionsV2`. */
    changeVersion?: 1;
};
/** The same options with changes of version 2. Use it when all receivers can read them: they reject an unknown version. */
export type AnswerDocumentOptionsV2 = Omit<AnswerDocumentOptions, "changeVersion"> & {
    changeVersion: 2;
};
export type AnswerDocumentStats = {
    revision: number;
    /** Length of the text, and how much of its end waits because its meaning is not decided. */
    chars: number;
    held: number;
    nodes: number;
    settled: number;
    /** Units that the parser has read in total. Small pieces still exceed `chars` during short-prefix warmup or syntax rewinds. */
    parsed: number;
    /** Calls of `sync` with a text that did not start with the text before. */
    rewrites: number;
};
/**
 * One answer that is still arriving. Every call that changes it returns the change; a call that throws changes nothing,
 * so the same call can be made again.
 */
export type AnswerDocument<Change = AnswerChange> = {
    /** Add new text only. */
    append(delta: string): Change;
    /** Take the full text: an append when it only grew, a rewrite when it did not. Reopens a finished document. */
    sync(text: string): Change;
    /** Read the end as final and settle every node. A second call changes nothing. */
    finish(): Change;
    /** Frozen and lazy. The same object until something visible changes. */
    snapshot(): AnswerSnapshot;
    stats(): AnswerDocumentStats;
};
export declare function createAnswerDocument(options: AnswerDocumentOptionsV2): AnswerDocument<AnswerChangeV2>;
export declare function createAnswerDocument(options?: AnswerDocumentOptions): AnswerDocument;
/** Internal: the nodes of `text`, read once from the start. The document must agree with it after every call. */
export declare function readAnswerNodes(text: string, finished: boolean, options?: AnswerDocumentOptions): {
    withheld: number;
    nodes: AnswerNode[];
    /** Offsets where every block before is final, and how many blocks those are. */
    boundaries: {
        offset: number;
        count: number;
    }[];
};
/** Read a stored answer: finished, at revision 1. */
export declare function parseAnswerDocument(text: string, options?: AnswerDocumentOptions): AnswerSnapshot;
