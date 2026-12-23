/** Version of the change and snapshot JSON. A receiver rejects any other value. */
export const ANSWER_CHANGE_VERSION = 1;
export class AnswerDocumentError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "AnswerDocumentError";
        this.code = code;
    }
}
