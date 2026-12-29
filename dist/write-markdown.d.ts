import type { AnswerNode } from "./answer-document-types.ts";
import type { ReadonlyAnswerBlock } from "./answer-markdown.ts";
/**
 * Markdown that `parseAnswerDocument` reads as the same blocks, when it gave these blocks. Pass `snapshot.nodes` to keep the
 * indents and numbers of list items too. Plain text that has marks of its own, such as `2*3*4`, has no escape and is read as marks.
 */
export declare function writeAnswerMarkdown(blocks: readonly (ReadonlyAnswerBlock | AnswerNode)[]): string;
