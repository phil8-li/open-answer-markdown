import type { AnswerSnapshot } from "./answer-document-types.ts";
import type { ReadonlyAnswerBlock } from "./answer-markdown.ts";
/**
 * `next`, where each block that is equal to one of `previous` is that old object, so a view can skip it. Between snapshots, equal
 * nodes keep their old key too. For an answer that is still arriving use `sync`, which does this and gives the change.
 */
export declare function reuseAnswerBlocks(previous: readonly ReadonlyAnswerBlock[], next: readonly ReadonlyAnswerBlock[]): ReadonlyAnswerBlock[];
export declare function reuseAnswerBlocks(previous: AnswerSnapshot, next: AnswerSnapshot): AnswerSnapshot;
