// The fields of block schema v1, and the small functions that the validator, the engine, the receiver of changes and
// the content readers share. It imports no parser, so a receiver stays small.
/** Types by name; with `?`, the field can be absent. The names in `others` are known too, and the caller checks their values. */
function fields(types, ...others) {
    return {
        known: new Set([...others, ...Object.keys(types)]),
        typed: Object.entries(types).map(([name, type]) => ({ name, type: type.replace("?", ""), optional: type.endsWith("?") })),
    };
}
export const RUN = fields({
    text: "string", link: "boolean?", bold: "boolean?", italic: "boolean?", code: "boolean?", href: "string?", ref: "string?",
});
export const OPTION = fields({
    label: "string", prompt: "string", description: "string?", icon: "string?", accent: "string?", rationale: "string?", recommended: "boolean?",
});
export const INSIGHT = fields({ label: "string", value: "string", description: "string?" }, "action");
export const ACTION = fields({ label: "string", href: "string" });
export const TOOL = fields({ tool: "string", target: "string?" });
export const SERIES = fields({}, "label", "values");
const PROSE = fields({}, "type", "runs");
const BLOCKS = new Map([
    ["p", PROSE],
    ["quote", PROSE],
    ["heading", fields({}, "type", "level", "runs")],
    ["list", fields({ ordered: "boolean?" }, "type", "items")],
    ["code", fields({ text: "string", lang: "string?" }, "type")],
    ["table", fields({}, "type", "header", "rows")],
    ["divider", fields({}, "type")],
    ["options", fields({ prompt: "string?" }, "type", "options")],
    ["insights", fields({}, "type", "items")],
    ["chart", fields({}, "type", "title", "kind", "labels", "series")],
    ["tools", fields({}, "type", "items")],
    ["context", fields({}, "type", "refs")],
]);
/** The fields of a block, or undefined for a type that is not in schema v1. */
export const blockFields = (block) => BLOCKS.get(block.type);
export const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
export function hasOnlyKeys(value, allowed) {
    for (const key in value)
        if (!allowed.has(key) && Object.hasOwn(value, key))
            return false;
    return true;
}
export function isField(value, { type, optional }) {
    return value === undefined ? optional : typeof value === type;
}
/** An object with these fields and no other key. */
export function hasFields(value, { known, typed }) {
    if (!isRecord(value) || !hasOnlyKeys(value, known))
        return false;
    for (let i = 0; i < typed.length; i++)
        if (!isField(value[typed[i].name], typed[i]))
            return false;
    return true;
}
const isOptional = (value, type) => value === undefined || typeof value === type;
/** The same as `hasFields(value, RUN)`, written out: nearly every value in an answer is a run, and this is four times as fast. */
export const isRun = (value) => isRecord(value) && hasOnlyKeys(value, RUN.known) && typeof value.text === "string" &&
    isOptional(value.link, "boolean") && isOptional(value.bold, "boolean") && isOptional(value.italic, "boolean") &&
    isOptional(value.code, "boolean") && isOptional(value.href, "string") && isOptional(value.ref, "string");
/** The most arrays around `chart.kind` in a document, also in Swift. A Swift client cannot read more than 512 levels in one JSON message. */
export const MAX_KIND_DEPTH = 500;
/** The name inside the arrays of `chart.kind`, or null. The functions of 0.1.0 have no limit. */
export function chartKind(value, limit = Infinity) {
    const seen = new Set();
    while (Array.isArray(value)) {
        if (value.length !== 1 || seen.size >= limit || seen.has(value))
            return null;
        seen.add(value);
        value = value[0];
    }
    return value === "bar" || value === "line" || value === "area" || value === "pie" ? value : null;
}
/** An independent `chart.kind`. The arrays can be deep, so this is a loop. */
export function copyChartKind(kind) {
    const seen = new Set();
    while (Array.isArray(kind) && kind.length === 1 && !seen.has(kind)) {
        seen.add(kind);
        kind = kind[0];
    }
    for (const _ of seen)
        kind = [kind];
    return kind;
}
/** Units before `keep` end with the first half of a pair, and the second half follows. */
export function splitsSurrogatePair(text, keep) {
    if (keep <= 0 || keep >= text.length)
        return false;
    const hi = text.charCodeAt(keep - 1);
    const lo = text.charCodeAt(keep);
    return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}
/** Where `closer` is from `start` on without a backslash before it, or -1. */
export function nextDelimiter(text, closer, start) {
    let i = text.indexOf(closer, start);
    while (i >= 0 && escapedDelimiter(text, i))
        i = text.indexOf(closer, i + 1);
    return i;
}
/** An odd number of backslashes stands before `at`. */
export function escapedDelimiter(text, at) {
    let start = at;
    while (start > 0 && text.charCodeAt(start - 1) === 92)
        start--;
    return (at - start) % 2 === 1;
}
/** What ends the formula that starts at `at`, if one does. */
export function formulaCloser(text, at) {
    const opener = text.slice(at, at + 2);
    return opener === "$$" ? opener : opener === "\\(" ? "\\)" : opener === "\\[" ? "\\]" : undefined;
}
/** A line without the CR of its CRLF. */
export const withoutCR = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
