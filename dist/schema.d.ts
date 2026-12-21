export declare const ANSWER_BLOCK_SCHEMA_VERSION: 1;
export type AnswerBlockSchemaVersion = typeof ANSWER_BLOCK_SCHEMA_VERSION;
export type AnswerBlockValidationError = {
    path: string;
    message: string;
};
export type AnswerBlockValidationResult = {
    valid: boolean;
    schemaVersion: AnswerBlockSchemaVersion;
    errors: AnswerBlockValidationError[];
};
export declare function validateAnswerBlocks(blocks: unknown): AnswerBlockValidationResult;
