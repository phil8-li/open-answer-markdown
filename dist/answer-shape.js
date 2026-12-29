function fields(types) {
    return {
        known: new Set(Object.keys(types)),
        typed: Object.entries(types).filter(([, type]) => type)
            .map(([name, type]) => ({ name, type: type.replace("?", ""), optional: type.endsWith("?") })),
    };
}
export const RUN = fields({
    text: "string", link: "boolean?", bold: "boolean?", italic: "boolean?", code: "boolean?", href: "string?", ref: "string?",
});
export const OPTION = fields({
    label: "string", prompt: "string", description: "string?", icon: "string?", accent: "string?", rationale: "string?", recommended: "boolean?",
});
export const INSIGHT = fields({ label: "string", value: "string", description: "string?", action: "" });
export const ACTION = fields({ label: "string", href: "string" });
export const TOOL = fields({ tool: "string", target: "string?" });
export const SERIES = fields({ label: "", values: "" });
const PROSE = fields({ type: "", runs: "" });
const BLOCKS = new Map([
    ["p", PROSE],
    ["quote", PROSE],
    ["heading", fields({ type: "", level: "", runs: "" })],
    ["list", fields({ type: "", ordered: "boolean?", items: "" })],
    ["code", fields({ type: "", text: "string", lang: "string?" })],
    ["table", fields({ type: "", header: "", rows: "" })],
    ["divider", fields({ type: "" })],
    ["options", fields({ type: "", prompt: "string?", options: "" })],
    ["insights", fields({ type: "", items: "" })],
    ["chart", fields({ type: "", title: "", kind: "", labels: "", series: "" })],
    ["tools", fields({ type: "", items: "" })],
    ["context", fields({ type: "", refs: "" })],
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
export function fieldCopies(each) {
    const entry = (value) => (isRecord(value) ? { ...value } : value);
    const list = (values) => each(values, entry);
    const lists = (values) => each(values, list);
    return {
        runs: list, options: list, refs: list, labels: list, header: lists, kind: copyChartKind,
        rows: (rows) => each(rows, lists),
        items: (items) => each(items, (item) => {
            if (Array.isArray(item))
                return list(item);
            return isRecord(item) && isRecord(item.action) ? { ...item, action: { ...item.action } } : entry(item);
        }),
        series: (series) => each(series, (value) => (isRecord(value) ? { ...value, values: list(value.values) } : value)),
    };
}
export function sameTree(a, b, keysOf = Object.keys) {
    while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
        a = a[0];
        b = b[0];
    }
    if (Object.is(a, b))
        return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
        return false;
    const keys = keysOf(a);
    if (keys.length !== keysOf(b).length)
        return false;
    for (const key of keys)
        if (!Object.hasOwn(b, key) || !sameTree(a[key], b[key], keysOf))
            return false;
    return true;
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
export function destination(text, start, extended = true, depth = 0, pairs) {
    const opens = [];
    for (let i = start; i < text.length; i++) {
        if (text[i] === "\\")
            i++;
        else if (extended && text[i] === "(") {
            if (pairs)
                opens.push(i);
            depth++;
        }
        else if (text[i] === ")") {
            if (!depth)
                return { end: i, depth };
            if (pairs)
                pairs.set(opens.pop(), i);
            depth--;
        }
    }
    return { end: text.length, depth };
}
export const isBuiltIn = (tag) => /^(?:chart|options|insights|tools|context)$/i.test(tag);
export const BREAK = /[\r\u2028\u2029]/;
export const isBoldLine = (line, star = line.indexOf("*", 2)) => line.startsWith("**") && star > 2 && !escapedDelimiter(line, star) && /^\*\*:?$/.test(line.slice(star));
export function formulaCloser(text, at) {
    const opener = text.slice(at, at + 2);
    return opener === "$$" ? opener : opener === "\\(" ? "\\)" : opener === "\\[" ? "\\]" : undefined;
}
export const isFormulaLine = (line) => line.startsWith("$$") && nextDelimiter(line, "$$", 2) === line.length - 2 && !!line.slice(2, -2).trim();
export const isAddressUnit = (text) => /^[!#-)+-;=?-Z_a-z~]+$/.test(text);
const ADDRESS = /https?:\/\/[a-z\d][!#-)+-;=?-Z_a-z~]*/iy;
export function addressAt(text, at, final, formulas) {
    ADDRESS.lastIndex = at;
    const found = /(?:\w|\]\()$/.test(text.slice(Math.max(0, at - 2), at)) ? undefined : ADDRESS.exec(text)?.[0];
    if (!found)
        return;
    let stop = at + found.length;
    let isOpen = !final && stop === text.length;
    for (let i = formulas ? found.indexOf("$$") : -1; i >= 0; i = found.indexOf("$$", i + 1)) {
        const close = nextDelimiter(text, "$$", at + i + 2);
        if (close === at + i + 2 || (final && close < 0))
            continue;
        stop = at + i;
        isOpen = close < 0;
        break;
    }
    let end = stop;
    let extra = text.slice(at, end).replace(/[^)]/g, "").length - text.slice(at, end).replace(/[^(]/g, "").length;
    while (/[.,;:!?]/.test(text[end - 1]) || (text[end - 1] === ")" && extra-- > 0))
        end--;
    return { end, stop, isOpen };
}
export const withoutCR = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
