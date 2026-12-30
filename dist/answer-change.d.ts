import type { AnswerBlock } from "./types.ts";
import { type AnswerChange, type AnswerChangeV2, type AnswerSnapshot } from "./answer-document-types.ts";
/** Revision 0: no node, not finished. */
export declare const emptyAnswerSnapshot: AnswerSnapshot;
/**
 * Returns a new snapshot. Shares every node, row, item and run that did not change.
 * Throws AnswerDocumentError and leaves the input as it was.
 */
export declare function applyAnswerChange(snapshot: AnswerSnapshot, change: AnswerChange | AnswerChangeV2): AnswerSnapshot;
/** Independent, mutable v1 blocks: the way back to 0.1.0 and to schema v1 consumers. */
export declare function answerSnapshotBlocks(snapshot: AnswerSnapshot): AnswerBlock[];
