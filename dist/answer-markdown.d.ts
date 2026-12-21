import type { AnswerBlock } from "./types.ts";
export type AnswerMarkdownOptions = {
    streaming?: boolean;
    /** Accept opaque context IDs using the caller's own catalog. */
    acceptReference?: (id: string) => boolean;
};
export declare function parseAnswerMarkdown(text: string, options?: AnswerMarkdownOptions): AnswerBlock[];
export type AnswerMarkdownStream = (text: string) => AnswerBlock[];
export declare function createAnswerMarkdownStream(options?: AnswerMarkdownOptions): AnswerMarkdownStream;
