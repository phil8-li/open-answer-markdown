import { validateAnswerBlocks } from "./schema.js";
import { parseAnswerChart } from "./answer-chart.js";
const isAnswerContextReference = (id) => /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id);
const isHealSpace = (char) => char !== undefined && " \t\n\r\f\v".includes(char);
const isHealWord = (char) => char !== undefined && /^[A-Za-z0-9*]$/.test(char);
function escapedDelimiter(text, at) {
    let start = at;
    while (start > 0 && text[start - 1] === "\\")
        start--;
    return (at - start) % 2 === 1;
}
function healOpener(tail) {
    let code = -1;
    let bold = -1;
    let italic = -1;
    for (let i = 0; i < tail.length; i++) {
        const char = tail[i];
        if ((char !== "*" && char !== "`") || escapedDelimiter(tail, i))
            continue;
        if (char === "`") {
            code = code === -1 ? i : -1;
            continue;
        }
        if (bold === -1 && tail[i + 1] === "*" && !isHealSpace(tail[i + 2]))
            bold = i;
        const next = tail[i + 1];
        if (italic === -1 && !isHealWord(tail[i - 1]) && next !== "*" && !isHealSpace(next))
            italic = i;
    }
    const found = [
        { at: code, kind: "code" },
        { at: bold, kind: "bold" },
        { at: italic, kind: "italic" },
    ].filter((opener) => opener.at !== -1);
    if (!found.length)
        return null;
    return found.reduce((first, opener) => (opener.at < first.at ? opener : first));
}
// A pending destination can itself contain arbitrary '[' and '](' pairs. Find
// the earliest possible opener without retrying the suffix at every bracket.
function pendingLink(text) {
    let start = -1;
    const lastClose = text.lastIndexOf(")");
    for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 91)
            start = i;
        if (ch === 93 && start >= 0) {
            if (i === text.length - 1 || (i > lastClose && text[i + 1] === "("))
                return { start, end: i };
            start = -1;
        }
    }
    if (start >= 0)
        return { start, end: text.length };
}
function oddBackticks(text, start = 0) {
    let odd = false;
    for (let i = text.indexOf("`", start); i >= 0; i = text.indexOf("`", i + 1))
        odd = !odd;
    return odd;
}
// Match the first complete span, without nesting. In particular, each '[' in
// a run of failed link openers shares the same next ']' and ')' search.
function scanInline(text, runs, pendingAt = -1) {
    let last = 0;
    let italicAt = -1;
    let bracket = -1;
    let paren = -1;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        let end;
        let width = 1;
        if (ch === 96) {
            end = text.indexOf("`", i + 1);
            if (end <= i + 1)
                continue;
            if (i < pendingAt && end >= pendingAt)
                return { last, italicAt, inCode: true };
        }
        else if (ch === 91) {
            if (bracket < i) {
                bracket = text.indexOf("]", i + 1);
                if (bracket < 0)
                    bracket = text.length;
            }
            if (bracket <= i + 1 || text[bracket + 1] !== "(")
                continue;
            if (paren < bracket + 2) {
                paren = text.indexOf(")", bracket + 2);
                if (paren < 0)
                    paren = text.length;
            }
            if (paren <= bracket + 2 || paren === text.length)
                continue;
            end = paren;
        }
        else if (ch === 42) {
            if (text[i + 1] === "*") {
                width = 2;
                end = text.indexOf("*", i + 2);
                if (end <= i + 2 || text[end + 1] !== "*")
                    continue;
            }
            else {
                if (/\s/.test(text[i + 1]))
                    continue;
                end = text.indexOf("*", i + 1);
                if (end < 0)
                    continue;
            }
        }
        else
            continue;
        if (runs) {
            if (i > last)
                runs.push({ text: text.slice(last, i) });
            if (ch === 91) {
                const label = text.slice(i + 1, bracket);
                const href = text.slice(bracket + 2, end);
                const ref = href.startsWith("ref:") ? href.slice(4).trim() : "";
                runs.push(ref ? { text: label, ref } : { text: label, link: true, href });
            }
            else {
                const body = text.slice(i + width, end);
                if (ch === 96)
                    runs.push({ text: body, code: true });
                else if (width === 2)
                    runs.push({ text: body, bold: true });
                else
                    runs.push({ text: body, italic: true });
            }
        }
        italicAt = ch === 42 && width === 1 ? i : -1;
        last = end + width;
        i = last - 1;
    }
    return { last, italicAt, inCode: false };
}
function beforePendingDestination(text) {
    if (!text.includes("]("))
        return text;
    const pending = pendingLink(text);
    if (!pending || text[pending.end + 1] !== "(")
        return text;
    const prefix = text.slice(0, pending.start);
    if (prefix.includes("`")) {
        if (scanInline(text, undefined, pending.start).inCode)
            return text;
        if (oddBackticks(prefix, scanInline(prefix).last))
            return text;
    }
    return text.slice(0, pending.end + 1);
}
function pendingLabel(tail) {
    if (!tail.includes("[") || oddBackticks(tail))
        return tail;
    const pending = pendingLink(tail);
    return pending ? tail.slice(0, pending.start) + tail.slice(pending.start + 1, pending.end) : tail;
}
function parseInlineRuns(source, streaming = false) {
    if (!/[`*\[]/.test(source))
        return [{ text: source }];
    const text = streaming ? beforePendingDestination(source) : source;
    const runs = [];
    const { last, italicAt } = scanInline(text, runs);
    if (!streaming) {
        if (last < text.length)
            runs.push({ text: text.slice(last) });
        return runs.length ? runs : [{ text }];
    }
    if (last === text.length &&
        italicAt > 0 &&
        text[italicAt - 1] === "*" &&
        !escapedDelimiter(text, italicAt - 1) &&
        !escapedDelimiter(text, last - 1)) {
        const before = runs.at(-2);
        if (before &&
            !before.bold &&
            !before.italic &&
            !before.code &&
            !before.link &&
            !before.ref &&
            before.text.endsWith("*")) {
            const span = runs.pop();
            before.text = before.text.slice(0, -1);
            if (!before.text)
                runs.pop();
            runs.push({ text: span.text, bold: true });
        }
    }
    if (last < text.length) {
        const tail = text.slice(last);
        const opener = healOpener(tail);
        if (!opener)
            runs.push({ text: pendingLabel(tail) });
        else {
            const prefix = tail.slice(0, opener.at);
            if (prefix)
                runs.push({ text: pendingLabel(prefix) });
            if (opener.kind === "code") {
                const body = tail.slice(opener.at + 1);
                if (body)
                    runs.push({ text: body, code: true });
            }
            else {
                const start = opener.at + (opener.kind === "bold" ? 2 : 1);
                let end = tail.length;
                if (opener.kind === "bold") {
                    while (end > start && tail[end - 1] === "*" && !escapedDelimiter(tail, end - 1))
                        end--;
                }
                const body = tail.slice(start, end);
                if (body.trim())
                    runs.push(opener.kind === "bold"
                        ? { text: pendingLabel(body), bold: true }
                        : { text: pendingLabel(body), italic: true });
            }
        }
    }
    return runs.length ? runs : [{ text: "" }];
}
function asHeading(line, streaming = false) {
    if (!line.startsWith("#") && !line.startsWith("**"))
        return null;
    const atx = /^(#{1,3})\s+/.exec(line);
    const body = atx && line.slice(atx[0].length);
    if (atx && body && !/[\r\u2028\u2029]/.test(body)) {
        return {
            type: "heading",
            level: atx[1].length,
            runs: parseInlineRuns(body, streaming),
        };
    }
    const wholeBold = line.match(/^\*\*([^*]+)\*\*(:?)$/);
    if (wholeBold) {
        return { type: "heading", level: 3, runs: [{ text: wholeBold[1] + wholeBold[2], bold: true }] };
    }
    return null;
}
function parseToolLine(line) {
    const body = line.replace(/^[-*•]\s+/, "").trim();
    if (!body)
        return null;
    const split = body.indexOf("::");
    if (split === -1)
        return { tool: body };
    const tool = body.slice(0, split).trim();
    const target = body.slice(split + 2).trim();
    if (!tool)
        return null;
    return target ? { tool, target } : { tool };
}
function parseOptionLine(line) {
    const body = line.replace(/^[-*•]\s+/, "").trim();
    if (!body)
        return null;
    const parts = body.split("::");
    const label = parts[0].trim();
    if (!label)
        return null;
    if (parts.length === 1)
        return { label, prompt: label };
    const prompt = parts[1].trim() || label;
    const rationale = parts.slice(2).join("::").trim();
    if (!rationale)
        return { label, prompt };
    return { label, prompt, recommended: true, rationale };
}
function parseInsightLine(line) {
    const body = line.replace(/^[-*•]\s+/, "").trim();
    if (!body)
        return null;
    const parts = body.split("::").map((part) => part.trim());
    const label = parts.shift() ?? "";
    const value = parts.shift() ?? "";
    if (!label || !value)
        return null;
    let action;
    const actionMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(parts.at(-1) ?? "");
    if (actionMatch) {
        const actionLabel = actionMatch[1].trim();
        const href = actionMatch[2].trim();
        if (actionLabel && href) {
            action = { label: actionLabel, href };
            parts.pop();
        }
    }
    const description = parts.join(" :: ").trim();
    return {
        label,
        value,
        ...(description ? { description } : {}),
        ...(action ? { action } : {}),
    };
}
function parseInsightValue(value) {
    if (!value || typeof value !== "object")
        return null;
    const item = value;
    if (typeof item.label !== "string" || !item.label.trim())
        return null;
    if (typeof item.value !== "string" || !item.value.trim())
        return null;
    if (item.description !== undefined && typeof item.description !== "string")
        return null;
    let action;
    if (item.action !== undefined) {
        if (!item.action || typeof item.action !== "object")
            return null;
        const candidate = item.action;
        if (typeof candidate.label !== "string" || typeof candidate.href !== "string")
            return null;
        action = { label: candidate.label, href: candidate.href };
    }
    return {
        label: item.label,
        value: item.value,
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(action ? { action } : {}),
    };
}
function parseInsights(body) {
    const source = body.join("\n").trim();
    if (!source)
        return [];
    if (source.startsWith("[") || source.startsWith("{")) {
        try {
            const parsed = JSON.parse(source);
            const values = Array.isArray(parsed) ? parsed : [parsed];
            return values.map(parseInsightValue).filter((item) => item !== null);
        }
        catch {
            return [];
        }
    }
    return body.map(parseInsightLine).filter((item) => item !== null);
}
const TABLE_SEP_RE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const DIVIDER_RE = /^ {0,3}([-*_])( *\1){2,}$/;
function isFenceDelimiter(line) {
    let start = 0;
    while (start < line.length) {
        const code = line.charCodeAt(start);
        if (code === 0x20 || code === 0x09) {
            start++;
            continue;
        }
        if (code === 0x60) {
            return line.charCodeAt(start + 1) === 0x60 && line.charCodeAt(start + 2) === 0x60;
        }
        if (code <= 0x20 || code >= 0x80) {
            return line.trimStart().startsWith("```");
        }
        return false;
    }
    return false;
}
function cloneRuns(runs) {
    const copies = [];
    for (let i = 0; i < runs.length; i++)
        copies.push({ ...runs[i] });
    return copies;
}
function cloneChartKind(kind) {
    if (typeof kind === "string")
        return kind;
    let depth = 0;
    let current = kind;
    const seen = new Set();
    while (Array.isArray(current) && current.length === 1 && !seen.has(current)) {
        seen.add(current);
        depth++;
        current = current[0];
    }
    let result = typeof current === "string" ? current : structuredClone(current);
    while (depth-- > 0)
        result = [result];
    return result;
}
function cloneAnswerBlock(block) {
    switch (block.type) {
        case "p":
            return { type: "p", runs: cloneRuns(block.runs) };
        case "heading":
            return { type: "heading", level: block.level, runs: cloneRuns(block.runs) };
        case "list":
            return { type: "list", ordered: block.ordered, items: block.items.map(cloneRuns) };
        case "quote":
            return { type: "quote", runs: cloneRuns(block.runs) };
        case "code":
            return { type: "code", text: block.text, lang: block.lang };
        case "table":
            return {
                type: "table",
                header: block.header.map(cloneRuns),
                rows: block.rows.map((row) => row.map(cloneRuns)),
            };
        case "divider":
            return { type: "divider" };
        case "options":
            return {
                type: "options",
                ...(block.prompt !== undefined ? { prompt: block.prompt } : {}),
                options: block.options.map((option) => ({ ...option })),
            };
        case "insights":
            return {
                type: "insights",
                items: block.items.map((item) => ({
                    ...item,
                    ...(item.action ? { action: { ...item.action } } : {}),
                })),
            };
        case "tools":
            return { type: "tools", items: block.items.map((item) => ({ ...item })) };
        case "context":
            return { type: "context", refs: [...block.refs] };
        case "chart":
            return {
                type: "chart",
                title: block.title,
                kind: cloneChartKind(block.kind),
                labels: [...block.labels],
                series: block.series.map((entry) => ({
                    label: entry.label,
                    values: [...entry.values],
                })),
            };
        default: {
            const _exhaustive = block;
            return structuredClone(_exhaustive);
        }
    }
}
// Callers supply a trimmed line. Materialize runs directly, not a second
// temporary array of cells. Even a single pipe denotes one empty cell.
function parseTableRow(line, streaming = false) {
    const row = [];
    let start = line[0] === "|" ? 1 : 0;
    const end = line.length - (line.endsWith("|") ? 1 : 0);
    for (;;) {
        const next = line.indexOf("|", start);
        if (next < 0 || next >= end) {
            row.push(parseInlineRuns(line.slice(start, end).trim(), streaming));
            return row;
        }
        row.push(parseInlineRuns(line.slice(start, next).trim()));
        start = next + 1;
    }
}
function customFence(options, tag, body) {
    const handlers = options.customFences;
    if (!handlers || !tag || !Object.hasOwn(handlers, tag))
        return null;
    try {
        const block = structuredClone(handlers[tag](body, tag));
        return block && validateAnswerBlocks([block]).valid ? cloneAnswerBlock(block) : null;
    }
    catch {
        return null;
    }
}
export function parseAnswerMarkdown(text, options = {}) {
    return parseAnswerLines(text, options);
}
function parseAnswerLines(text, options, onSettled, offset = 0, firstLine = 1) {
    const lines = text.split("\n");
    const starts = options.includeRanges ? [] : undefined;
    if (starts || text.includes("\r")) {
        for (let i = 0; i < lines.length; i++) {
            starts?.push(offset);
            offset += lines[i].length + 1;
            if (i < lines.length - 1 && lines[i].endsWith("\r"))
                lines[i] = lines[i].slice(0, -1);
        }
    }
    const tailLine = options.streaming ? lines.length - (lines.at(-1)?.trim() ? 1 : 2) : -1;
    const blocks = [];
    const emit = (block, start, end = start) => {
        if (starts) {
            Object.defineProperty(block, "range", {
                value: {
                    startOffset: starts[start], endOffset: starts[end] + lines[end].length,
                    startLine: firstLine + start, endLine: firstLine + end,
                },
            });
        }
        blocks.push(block);
    };
    let i = 0;
    let paragraph = [];
    let list = null;
    const flushParagraph = (streaming = false) => {
        if (!paragraph.length)
            return;
        const start = i - paragraph.length;
        const joined = paragraph.length === 1 ? paragraph[0] : paragraph.join(" ");
        paragraph = [];
        if (!joined)
            return;
        const heading = asHeading(joined, streaming);
        emit(heading ?? { type: "p", runs: parseInlineRuns(joined, streaming) }, start, i - 1);
    };
    const flushList = (streaming = false) => {
        if (!list)
            return;
        const last = list.items.length - 1;
        emit({
            type: "list",
            ordered: list.ordered || undefined,
            items: list.items.map((item, index) => parseInlineRuns(item, streaming && index === last)),
        }, i - list.items.length, i - 1);
        list = null;
    };
    const flushBlock = (streaming = false) => {
        flushParagraph(streaming);
        flushList(streaming);
    };
    for (; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith("```")) {
            const start = i;
            flushBlock();
            const info = line.slice(3).trimStart();
            const space = info.search(/\s/);
            const infoToken = space < 0 ? info : info.slice(0, space);
            const tag = infoToken.toLowerCase();
            const bodyStart = i + 1;
            i = bodyStart;
            while (i < lines.length && !isFenceDelimiter(lines[i])) {
                i++;
            }
            const closed = i < lines.length;
            const body = lines.slice(bodyStart, i);
            const end = closed ? i : lines.length - 1;
            if (tag === "chart") {
                const source = body.join("\n");
                const chart = parseAnswerChart(source);
                if (chart)
                    emit(chart, start, end);
                else
                    emit({ type: "code", lang: "chart", text: source }, start, end);
            }
            else if (tag === "options") {
                const parsed = body
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .map(parseOptionLine)
                    .filter((o) => o !== null);
                let taken = false;
                const options = parsed.map((option) => {
                    if (!option.recommended)
                        return option;
                    if (taken)
                        return { ...option, recommended: undefined };
                    taken = true;
                    return option;
                });
                if (options.length)
                    emit({ type: "options", options }, start, end);
            }
            else if (tag === "insights") {
                const items = parseInsights(body);
                if (items.length)
                    emit({
                        type: "insights",
                        items: items,
                    }, start, end);
            }
            else if (tag === "tools") {
                const items = body
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .map(parseToolLine)
                    .filter((t) => t !== null);
                if (items.length)
                    emit({ type: "tools", items }, start, end);
            }
            else if (tag === "context") {
                const refs = body
                    .map((l) => l.replace(/^[-*•]\s+/, "").trim())
                    .filter((id) => (options.acceptReference ?? isAnswerContextReference)(id));
                if (refs.length)
                    emit({ type: "context", refs }, start, end);
            }
            else {
                const source = body.join("\n");
                const custom = closed && options.customFences ? customFence(options, infoToken, source) : null;
                let length = source.length;
                while (length && source.charCodeAt(length - 1) === 10)
                    length--;
                emit(custom ?? {
                    type: "code",
                    text: source.slice(0, length),
                    lang: /^[\w+#.-]+/.exec(infoToken)?.[0],
                }, start, end);
            }
            if (closed && i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1].trim())) {
            flushBlock();
            const start = i;
            const header = parseTableRow(line);
            i += 2; // skip header + separator; collect body rows below
            const rows = [];
            while (i < lines.length && lines[i].includes("|")) {
                const row = lines[i].trim();
                rows.push(parseTableRow(row, i === tailLine && !row.endsWith("|")));
                i++;
            }
            i--; // step back so the for-loop's i++ lands on the next unread line
            emit({ type: "table", header, rows }, start, i);
            continue;
        }
        if (!line) {
            flushBlock(options.streaming && i === lines.length - 1);
            if (i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        const first = line.charCodeAt(0);
        if ((first === 45 || first === 42 || first === 95) && DIVIDER_RE.test(line)) {
            flushBlock();
            emit({ type: "divider" }, i);
            if (i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        const quote = line[0] === ">" && line.match(/^>\s?(.*)$/);
        if (quote) {
            flushBlock();
            const start = i;
            const quoteLines = [quote[1]];
            while (i + 1 < lines.length) {
                const next = lines[i + 1].trim().match(/^>\s?(.*)$/);
                if (!next)
                    break;
                quoteLines.push(next[1]);
                i++;
            }
            emit({
                type: "quote",
                runs: parseInlineRuns(quoteLines.join(" ").trim(), i === tailLine),
            }, start, i);
            continue;
        }
        const ordered = first >= 48 && first <= 57;
        const marker = ordered ? /^\d+[.)]\s+/.exec(line)
            : first === 45 || first === 42 || first === 8226 ? /^[-*•]\s+/.exec(line) : null;
        const item = marker && line.slice(marker[0].length);
        if (item && !/[\r\u2028\u2029]/.test(item)) {
            flushParagraph();
            if (!list || list.ordered !== ordered) {
                flushList();
                list = { ordered, items: [] };
            }
            list.items.push(item);
            continue;
        }
        flushList();
        const heading = asHeading(line);
        if (heading) {
            flushParagraph();
            emit(heading, i);
            if (!line.includes("|") && i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        paragraph.push(line);
    }
    flushBlock(options.streaming);
    return blocks;
}
function mutableCopy(block) {
    const copy = cloneAnswerBlock(block);
    if (block.range)
        Object.defineProperty(copy, "range", { value: { ...block.range } });
    return copy;
}
/** Apply ordered patches in place, cloning only changed blocks for mutable consumers. */
export function applyAnswerBlockPatches(target, patches) {
    for (const patch of patches) {
        const { index, op } = patch;
        if (!Number.isInteger(index) || index < 0 || index > target.length ||
            (op === "append" && index !== target.length) ||
            (op === "replace" && index === target.length)) {
            throw new RangeError(`Cannot ${op} at block ${index} of ${target.length}`);
        }
        if (op === "truncate")
            target.length = index;
        else
            target[index] = mutableCopy(patch.block);
    }
    return target;
}
// The v1 AST has bounded depth except for the legacy singleton chart.kind
// arrays. Walk those iteratively, including during structural comparison.
function freezeTree(value) {
    while (Array.isArray(value) && value.length === 1) {
        Object.freeze(value);
        value = value[0];
    }
    if (value === null || typeof value !== "object")
        return;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++)
            freezeTree(value[i]);
    }
    else {
        const record = value;
        for (const key in record) {
            if (Object.hasOwn(record, key))
                freezeTree(record[key]);
        }
    }
    Object.freeze(value);
}
function sameTree(a, b) {
    while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
        a = a[0];
        b = b[0];
    }
    if (Object.is(a, b))
        return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object")
        return false;
    if (Array.isArray(a) !== Array.isArray(b))
        return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length)
        return false;
    const left = a;
    const right = b;
    for (const key of keys) {
        if (!Object.hasOwn(right, key) || !sameTree(left[key], right[key]))
            return false;
    }
    return true;
}
// The prefix only grows, never mutates; a rewrite switches to a fresh array.
// Capture its length now, so even a first read many updates later is stable.
function updateView(prefix, tail, patches) {
    const settledCount = prefix.length;
    let snapshot;
    return {
        settledCount,
        patches,
        get blocks() {
            if (!snapshot) {
                const blocks = prefix.slice(0, settledCount);
                for (const block of tail)
                    blocks.push(block);
                snapshot = Object.freeze(blocks);
            }
            return snapshot;
        },
    };
}
export function createAnswerMarkdownStream(options = {}) {
    let prefix = "";
    let active = "";
    let firstLine = 1;
    let settled = [];
    let tail = [];
    let chunks = 0;
    let invalidations = 0;
    let reparsedChars = 0;
    let updating = false;
    function update(input, delta) {
        // A host callback must not advance the stream between reading a boundary
        // and committing patches relative to that boundary.
        if (updating)
            throw new Error("Cannot update the same Markdown stream recursively");
        updating = true;
        try {
            return parseUpdate(input, delta);
        }
        finally {
            updating = false;
        }
    }
    function parseUpdate(input, delta) {
        const boundary = prefix.length;
        // A boundary mismatch rejects cheaply. Only exact equality can prove a hit
        // for arbitrary full snapshots; true deltas never touch the prefix bytes.
        const reset = !delta && boundary > 0 && (input.length < boundary || input.charCodeAt(boundary - 1) !== 10 ||
            input.slice(0, boundary) !== prefix);
        const offset = reset ? 0 : boundary;
        const line = reset ? 1 : firstLine;
        // In V8 a tiny paragraph sliced from a full snapshot would pin that
        // snapshot indefinitely. Slice a padded suffix instead so V8 flattens
        // only the active text; no encoding/normalization of split surrogates.
        const text = delta ? active + input : offset ? (" " + input.slice(offset)).slice(1) : input;
        let cutLines = 0;
        let cutBlocks = 0;
        const parsed = parseAnswerLines(text, options, (i, count) => {
            cutLines = i + 1;
            cutBlocks = count;
        }, offset, line);
        const start = reset ? 0 : settled.length;
        const previous = reset ? settled.concat(tail) : tail;
        const patches = [];
        for (let i = 0; i < parsed.length; i++) {
            const block = parsed[i];
            const old = previous[i];
            const same = old && sameTree(old, block) && sameTree(old.range, block.range);
            // Don't retain slices into old documents after a full reset.
            if (same && !reset)
                parsed[i] = old;
            else {
                if (block.range)
                    Object.freeze(block.range);
                freezeTree(block);
            }
            if (!same)
                patches.push({ op: old ? "replace" : "append", index: start + i, block });
        }
        if (previous.length > parsed.length)
            patches.push({ op: "truncate", index: start + parsed.length });
        if (reset) {
            invalidations++;
            prefix = "";
            settled = [];
        }
        let cut = 0;
        for (let i = 0; i < cutLines; i++)
            cut = text.indexOf("\n", cut) + 1;
        firstLine = line + cutLines;
        if (cut)
            prefix = delta ? prefix + text.slice(0, cut) : input.slice(0, offset + cut);
        active = text.slice(cut);
        for (let i = 0; i < cutBlocks; i++)
            settled.push(parsed[i]);
        tail = parsed.slice(cutBlocks);
        chunks++;
        reparsedChars += text.length;
        return updateView(settled, tail, patches);
    }
    const diff = (text) => update(text, false);
    const append = (delta) => update(delta, true);
    const push = (text) => diff(text).blocks;
    const stream = (text) => {
        diff(text);
        const blocks = settled.map(mutableCopy);
        for (const block of tail)
            blocks.push(mutableCopy(block));
        return blocks;
    };
    return Object.assign(stream, {
        push, diff, patch: diff, append, pushDelta: append,
        stats: () => ({
            chunks, settledBlocks: settled.length, invalidations, reparsedChars,
            totalChars: prefix.length + active.length,
        }),
    });
}
