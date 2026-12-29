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
export function hasFields(value, { known, typed }) {
    if (!isRecord(value) || !hasOnlyKeys(value, known))
        return false;
    for (let i = 0; i < typed.length; i++)
        if (!isField(value[typed[i].name], typed[i]))
            return false;
    return true;
}
const isOptional = (value, type) => value === undefined || typeof value === type;
export const isRun = (value) => isRecord(value) && hasOnlyKeys(value, RUN.known) && typeof value.text === "string" &&
    isOptional(value.link, "boolean") && isOptional(value.bold, "boolean") && isOptional(value.italic, "boolean") &&
    isOptional(value.code, "boolean") && isOptional(value.href, "string") && isOptional(value.ref, "string");
export const MAX_KIND_DEPTH = 500;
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
export function splitsSurrogatePair(text, keep) {
    if (keep <= 0 || keep >= text.length)
        return false;
    const hi = text.charCodeAt(keep - 1);
    const lo = text.charCodeAt(keep);
    return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}
export function nextDelimiter(text, closer, start) {
    let i = text.indexOf(closer, start);
    while (i >= 0 && escapedDelimiter(text, i))
        i = text.indexOf(closer, i + 1);
    return i;
}
export function escapedDelimiter(text, at) {
    let start = at;
    while (start > 0 && text.charCodeAt(start - 1) === 92)
        start--;
    return (at - start) % 2 === 1;
}
export function formulaCloser(text, at) {
    const opener = text.slice(at, at + 2);
    return opener === "$$" ? opener : opener === "\\(" ? "\\)" : opener === "\\[" ? "\\]" : undefined;
}
export const withoutCR = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
