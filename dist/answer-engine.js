import { MAX_KIND_DEPTH, chartKind, copyChartKind, escapedDelimiter, formulaCloser, nextDelimiter, splitsSurrogatePair, withoutCR, } from "./answer-shape.js";
import { validateAnswerBlocks } from "./schema.js";
import { parseAnswerChart } from "./answer-chart.js";
export const isAnswerContextReference = (id) => /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id);
const isHealSpace = (char) => char !== undefined && /\s/.test(char);
function isHealWord(text, at) {
    if (at === 0)
        return false;
    return /^[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d*]/u.test(text.slice(at - (splitsSurrogatePair(text, at - 1) ? 2 : 1), at));
}
function healOpener(tail) {
    let code = -1;
    let style;
    for (let i = 0; i < tail.length; i++) {
        const char = tail[i];
        if ((char !== "*" && char !== "`") || escapedDelimiter(tail, i))
            continue;
        if (char === "`") {
            code = code === -1 ? i : -1;
            continue;
        }
        if (style)
            continue;
        const next = tail[i + 1];
        if (next === "*") {
            if (!isHealSpace(tail[i + 2]))
                style = { at: i, kind: "bold" };
        }
        else if (!isHealSpace(next) && !isHealWord(tail, i))
            style = { at: i, kind: "italic" };
    }
    return code >= 0 && (!style || code < style.at) ? { at: code, kind: "code" } : style;
}
function destination(text, start, extended, depth = 0, pairs) {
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
function linkRun(label, href) {
    const ref = href.startsWith("ref:") ? href.slice(4).trim() : "";
    return ref ? { text: label, ref } : { text: label, link: true, href };
}
function pendingLink(text, extended, protectedSpans) {
    let start = -1;
    let span = 0;
    let lastClose = text.lastIndexOf(")");
    while (lastClose > 0 && escapedDelimiter(text, lastClose))
        lastClose = text.lastIndexOf(")", lastClose - 1);
    for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch !== 91 && ch !== 93 || escapedDelimiter(text, i))
            continue;
        if (protectedSpans) {
            while (span < protectedSpans.length && protectedSpans[span].end <= i)
                span++;
            if (span < protectedSpans.length && protectedSpans[span].start < i)
                continue;
        }
        if (ch === 91)
            start = i;
        if (ch === 93 && start >= 0) {
            if (i === text.length - 1)
                return { start, end: i };
            if (text[i + 1] === "(" && (!extended || i > start + 1)) {
                if (i > lastClose)
                    return { start, end: i };
                if (extended) {
                    const close = destination(text, i + 2, true).end;
                    if (close === text.length)
                        return { start, end: i };
                    i = close;
                }
            }
            start = -1;
        }
    }
    if (start >= 0)
        return { start, end: text.length };
}
function oddBackticks(text, start = 0) {
    let odd = false;
    for (let i = nextDelimiter(text, "`", start); i >= 0; i = nextDelimiter(text, "`", i + 1))
        odd = !odd;
    return odd;
}
const formulas = new WeakSet();
const isPlain = (run) => !run.bold && !run.italic && !run.code && !run.link && !run.ref && !formulas.has(run);
function scanInline(text, g, runs, options = {}) {
    const { protectedSpans, stopAtFormula, decided, links, openers } = options;
    let last = 0;
    let next = 0;
    const keep = [];
    if (g.extended && text.includes("](") && text.indexOf("[") !== text.lastIndexOf("[")) {
        scanInline(text, { ...g, extended: false }, undefined, { links: keep });
    }
    let italicAt = -1;
    let bracket = -1;
    let paren = -1;
    let pairs;
    function linkEnd(at) {
        if (bracket < at) {
            bracket = nextDelimiter(text, "]", at + 1);
            if (bracket < 0)
                bracket = text.length;
        }
        if (bracket + 1 >= text.length)
            return text.length;
        if (bracket === at + 1 || text[bracket + 1] !== "(")
            return -1;
        if (paren < bracket + 2) {
            if (g.extended && text.includes("](", bracket + 2))
                pairs ??= new Map();
            paren = destination(text, bracket + 2, g.extended, 0, pairs).end;
        }
        const close = pairs?.get(bracket + 1) ?? paren;
        return close === bracket + 2 && close < text.length ? -1 : close;
    }
    let healFrom = -1;
    let differentClose = text.length;
    const missing = new Set();
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch !== 96 && ch !== 91 && ch !== 42 && !(g.document && (ch === 36 || ch === 92)))
            continue;
        if (ch !== 92 && escapedDelimiter(text, i))
            continue;
        let end = -1;
        let width = 1;
        let link = -1;
        let open = false;
        let heals = false;
        let formula = false;
        if (ch === 96) {
            end = nextDelimiter(text, "`", i + 1);
            if (end < 0)
                open = true;
            else if (end === i + 1) {
                end = -1;
                heals = true;
            }
        }
        else if (ch === 91) {
            end = linkEnd(i);
            if (end === text.length) {
                open = true;
                end = -1;
            }
        }
        else if (ch === 42) {
            if (text[i + 1] === "*")
                width = 2;
            const body = i + width;
            if (g.extended && text[body] === "[")
                link = linkEnd(body);
            const from = link >= 0 && link < text.length ? link + 1 : body;
            if (decided && from > body && text.slice(body, from).includes("*"))
                differentClose = i;
            if (width === 2) {
                end = nextDelimiter(text, "*", from);
                if (end < 0 || (end > i + 2 && end + 1 === text.length)) {
                    end = -1;
                    open = true;
                }
                else if (end === i + 2 || text.charCodeAt(end + 1) !== 42) {
                    end = -1;
                    heals = true;
                }
            }
            else if (i + 1 === text.length)
                open = true;
            else if (!/\s/.test(text[i + 1])) {
                end = nextDelimiter(text, "*", from);
                if (end < 0)
                    open = true;
            }
        }
        else {
            const closer = formulaCloser(text, i);
            if (!closer) {
                if (i + 1 === text.length)
                    open = true;
                if (!open) {
                    if (ch === 92)
                        i++;
                    continue;
                }
            }
            else {
                formula = true;
                width = 2;
                if (!missing.has(closer))
                    end = nextDelimiter(text, closer, i + 2);
                if (end < 0) {
                    missing.add(closer);
                    if (stopAtFormula)
                        return { last, italicAt, formulaAt: i };
                    open = true;
                }
                else if (end === i + 2)
                    end = -1;
            }
        }
        while (keep[next] <= i)
            next++;
        if (keep[next] < end && !(keep[next] === i + width && link === end - 1))
            end = -1;
        if (end < 0) {
            if (open && openers) {
                const kind = formula ? text.slice(i, i + 2) : text[i];
                if (!openers.has(kind))
                    openers.set(kind, i);
            }
            const skip = ch === 92 || (decided && open) ? width - 1 : 0;
            if (decided) {
                if (open) {
                    const guard = ch === 91 ? "]" : ch === 96 || ch === 42 ? text[i] : "";
                    if (!decided.guard || last || !guard || (!decided.guard.has(guard) && text.includes(guard, ch === 91 ? 0 : i + width))) {
                        decided.open = i;
                        break;
                    }
                    decided.guard.add(guard);
                }
                if ((heals || open) && healFrom < 0)
                    healFrom = Math.max(last, i - 2);
            }
            i += skip;
            continue;
        }
        if (links && ch === 91)
            links.push(i);
        if (protectedSpans && (ch === 96 || formula))
            protectedSpans.push({ start: i, end: end + width });
        if (runs) {
            if (i > last)
                runs.push({ text: text.slice(last, i) });
            if (ch === 91 || link === end - 1) {
                const start = ch === 91 ? i : i + width;
                const run = linkRun(text.slice(start + 1, bracket), text.slice(bracket + 2, ch === 91 ? end : link));
                if (ch === 42)
                    run[width === 2 ? "bold" : "italic"] = true;
                runs.push(run);
            }
            else if (formula) {
                const run = { text: text.slice(i, end + 2) };
                formulas.add(run);
                runs.push(run);
            }
            else {
                runs.push({ text: text.slice(i + width, end), [ch === 96 ? "code" : width === 2 ? "bold" : "italic"]: true });
            }
        }
        if (decided) {
            if (i > differentClose && (ch === 91 || ch === 96 || link === end - 1))
                differentClose = text.length;
            if (healFrom >= 0)
                decided.healed.push({ start: healFrom, end: end + width });
            healFrom = -1;
            decided.spans.push({ start: i, end: end + width });
        }
        italicAt = ch === 42 && width === 1 ? i : -1;
        last = end + width;
        i = last - 1;
    }
    if (decided) {
        decided.open = Math.min(decided.open, differentClose);
        if (healFrom >= 0)
            decided.healed.push({ start: healFrom, end: Infinity });
    }
    return { last, italicAt, formulaAt: -1 };
}
function beforePendingDestination(text, g) {
    if (!text.includes("]("))
        return text;
    const spans = [];
    if (text.includes("`") || (g.document && /[$\\]/.test(text)))
        scanInline(text, g, undefined, { protectedSpans: spans });
    const pending = pendingLink(text, g.extended, g.extended && spans.length ? spans : undefined);
    if (!pending || text[pending.end + 1] !== "(")
        return text;
    if (!g.extended && spans.some(s => s.start < pending.start && pending.start < s.end))
        return text;
    const prefix = text.slice(0, pending.start);
    if (prefix.includes("`") && oddBackticks(prefix, scanInline(prefix, g).last))
        return text;
    return text.slice(0, pending.end + 1);
}
function pendingLabel(tail, g, end) {
    if (!tail.includes("[") || oddBackticks(tail))
        return tail;
    const pending = pendingLink(tail, g.extended);
    if (!pending)
        return tail;
    if (end && pending.end < tail.length)
        end.endsOpen = false;
    return tail.slice(0, pending.start) + tail.slice(pending.start + 1, pending.end);
}
const MARKER = /[`*\[]/;
const MATH_MARKER = /[`*\[$\\]/;
function parseInlineRuns(source, streaming, g, hasPrefix = false, end) {
    if (!(g.document ? MATH_MARKER : MARKER).test(source))
        return [{ text: source }];
    const runs = [];
    if (!streaming) {
        const { last } = scanInline(source, g, runs);
        if (last < source.length) {
            runs.push({ text: source.slice(last) });
            if (end)
                end.endsOpen = true;
        }
        return runs.length || hasPrefix ? runs : [{ text: source }];
    }
    const visible = beforePendingDestination(source, g);
    const formulaAt = g.document ? scanInline(visible, g, undefined, { stopAtFormula: true }).formulaAt : -1;
    const text = formulaAt < 0 ? visible : visible.slice(0, formulaAt);
    const last = { endsOpen: text.length === source.length, starts: end?.starts };
    healInline(text, g, runs, formulaAt < 0, last);
    if (end) {
        end.endsOpen = formulaAt >= 0 || last.endsOpen;
        end.hasSpan = last.hasSpan;
        if (formulaAt < 0 && text.length < source.length) {
            const openers = new Map();
            const spans = [];
            scanInline(text, g, undefined, { openers, protectedSpans: spans });
            end.tick = openers.has("`");
            end.star = openers.has("*") && spans.length > 0;
            end.paren = g.extended && spans.length > 0 && text.indexOf("[") !== text.lastIndexOf("[");
            end.depth = destination(source, text.length + 1, g.extended).depth;
        }
    }
    if (formulaAt >= 0) {
        if (end?.starts)
            end.starts[runs.length] = formulaAt;
        const raw = { text: source.slice(formulaAt) };
        formulas.add(raw);
        runs.push(raw);
    }
    return runs.length || hasPrefix ? runs : [{ text: "" }];
}
function healInline(text, g, runs, isEnd, end) {
    const { last, italicAt } = scanInline(text, g, runs);
    end.hasSpan = last > 0;
    if (last === text.length) {
        end.endsOpen = false;
        const before = runs.at(-2);
        if (!isEnd || !before || !isPlain(before) || !before.text.endsWith("*"))
            return;
        const span = runs.at(-1);
        if (italicAt > 0 && !escapedDelimiter(text, italicAt - 1)) {
            delete span.italic;
            span.bold = true;
            before.text = before.text.slice(0, -1);
        }
        else if (g.extended && (span.link || span.ref) && !span.bold && !span.italic) {
            const opener = healOpener(before.text);
            if (opener && opener.kind !== "code" && opener.at + (opener.kind === "bold" ? 2 : 1) === before.text.length) {
                span[opener.kind] = true;
                before.text = before.text.slice(0, opener.at);
            }
        }
        if (!before.text)
            runs.splice(-2, 1);
        return;
    }
    const tail = text.slice(last);
    const opener = healOpener(tail);
    if (!opener) {
        if (end.starts)
            end.starts[runs.length] = last;
        runs.push({ text: pendingLabel(tail, g, end) });
        return;
    }
    const prefix = tail.slice(0, opener.at);
    if (prefix) {
        if (end.starts)
            end.starts[runs.length] = last;
        runs.push({ text: pendingLabel(prefix, g) });
    }
    const from = last + opener.at + (opener.kind === "bold" ? 2 : 1);
    if (end.starts)
        end.starts[runs.length] = from;
    if (opener.kind === "code") {
        const body = tail.slice(opener.at + 1);
        if (body)
            runs.push({ text: body, code: true });
        else
            end.endsOpen = false;
        return;
    }
    const start = opener.at + (opener.kind === "bold" ? 2 : 1);
    let stop = tail.length;
    if (opener.kind === "bold") {
        while (stop > start && tail[stop - 1] === "*" && !escapedDelimiter(tail, stop - 1))
            stop--;
    }
    const body = tail.slice(start, stop);
    if (!body.trim()) {
        end.endsOpen = false;
        return;
    }
    runs.push({ text: pendingLabel(body, g, end), [opener.kind]: true });
}
const BREAK = /[\r\u2028\u2029]/;
const ATX = /^(#{1,3})\s+/;
function atxLevel(line) {
    if (line.charCodeAt(0) !== 35)
        return 0;
    const atx = ATX.exec(line);
    return atx && atx[0].length < line.length && !BREAK.test(line.slice(atx[0].length)) ? atx[1].length : 0;
}
function boldStar(line, g) {
    const star = line.indexOf("*", 2);
    if (g.extended && line.startsWith("**[")) {
        const label = nextDelimiter(line, "]", 3);
        if (label > 3 && line[label + 1] === "(") {
            const end = destination(line, label + 2, true).end;
            if (end + 1 >= line.length && !/^\*\*:?$/.test(line.slice(star)))
                return -1;
            if (end > label + 2 && line[end + 1] === "*")
                return end + 1;
        }
    }
    return star;
}
function isWholeBold(line, g) {
    if (!line.startsWith("**"))
        return false;
    const star = boldStar(line, g);
    return star > 2 && !escapedDelimiter(line, star) && /^\*\*:?$/.test(line.slice(star));
}
function asHeading(line, streaming, g, bold = true) {
    const level = atxLevel(line);
    if (level) {
        return {
            type: "heading",
            level: level,
            runs: parseInlineRuns(line.slice(level).trimStart(), streaming, g),
        };
    }
    if (bold && isWholeBold(line, g)) {
        const colon = line.endsWith(":");
        const runs = parseInlineRuns(colon ? line.slice(0, -1) : line, false, g);
        if (colon && !runs[0].link && !runs[0].ref)
            runs[0].text += ":";
        else if (colon)
            runs.push({ text: ":" });
        return { type: "heading", level: 3, runs };
    }
    return null;
}
const TABLE_SEP_RE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const SINGLE_SEP = /^\|\s*:?-{2,}:?\s*\|$/;
const singleHeader = (line) => line[0] === "|" && line.length > 1 && nextDelimiter(line, "|", 1) === line.length - 1;
const tableStart = (line, sep, g) => TABLE_SEP_RE.test(sep) || (g.extended && SINGLE_SEP.test(sep) && singleHeader(line));
const DIVIDER_RE = /^ {0,3}([-*_])( *\1){2,}$/;
const QUOTE_RE = /^>\s?(.*)$/;
function isDivider(line) {
    const first = line.charCodeAt(0);
    return (first === 45 || first === 42 || first === 95) && DIVIDER_RE.test(line);
}
const NUMBER = /^\d+[.)]\s+/;
const BULLET = /^[-*•]\s+/;
function itemMarker(line) {
    const first = line.charCodeAt(0);
    const marker = first >= 48 && first <= 57 ? NUMBER.exec(line)
        : first === 45 || first === 42 || first === 8226 ? BULLET.exec(line) : null;
    if (!marker || marker[0].length === line.length || BREAK.test(line.slice(marker[0].length)))
        return null;
    return marker[0];
}
const isOrdered = (marker) => marker.charCodeAt(0) >= 48 && marker.charCodeAt(0) <= 57;
function fenceWidth(line, legacy) {
    if (line.charCodeAt(0) !== 96)
        return 0;
    if (legacy)
        return line.startsWith("```") ? 3 : 0;
    let width = 1;
    while (line.charCodeAt(width) === 96)
        width++;
    return width >= 3 && line.indexOf("`", width) < 0 ? width : 0;
}
const ONLY_TICKS = /^`+$/;
function closesFence(raw, width, legacy) {
    let start = 0;
    while (start < raw.length && (raw.charCodeAt(start) === 32 || raw.charCodeAt(start) === 9))
        start++;
    const code = raw.charCodeAt(start);
    if (code !== 96 && code > 32 && code < 128)
        return false;
    const line = raw.trim();
    return legacy ? line.startsWith("```") : line.length >= width && ONLY_TICKS.test(line);
}
const closesFormula = (line) => line === "$$" || line === "\\]";
const closes = ({ width }, raw, g) => (width ? closesFence(raw, width, g.legacyFences) : closesFormula(raw.trim()));
const opensFormula = (line) => line === "$$" || line === "\\[";
function startsBlock(line, complete, g) {
    switch (line.charCodeAt(0)) {
        case 96: return fenceWidth(line, g.legacyFences) > 0;
        case 62: return QUOTE_RE.test(line);
        case 35: return atxLevel(line) > 0;
        case 36:
        case 92: return g.document && complete && opensFormula(line);
        case 95: return isDivider(line);
        case 42: if ((complete || !provisional(g)) && isWholeBold(line, g))
            return true;
        default: return isDivider(line) || itemMarker(line) !== null;
    }
}
function isUndecided(line, afterPipe, g) {
    if (afterPipe && /^[|:\-\s]*$/.test(line))
        return true;
    switch (line.charCodeAt(0)) {
        case 96: return line.length < 3 ? /^`+$/.test(line) : fenceWidth(line, g.legacyFences) > 0;
        case 62: return true;
        case 35: return /^#{1,3}(?:\s|$)/.test(line);
        case 36:
        case 92: return g.document && (opensFormula(line) || line === "$" || line === "\\");
        case 95: return /^_(?: *_)*$/.test(line);
        case 42: if (line.startsWith("**")) {
            const star = boldStar(line, g);
            if (star < 0 || /^\*(?:\*:?)?$/.test(line.slice(star)))
                return true;
        }
        default: return /^([-*])(?: *\1)*$/.test(line) || /^[-*•](?:\s|$)/.test(line) || /^\d+(?:$|[.)](?:\s|$))/.test(line);
    }
}
const provisional = (g) => g.document && g.streaming;
function indentOf(raw) {
    let columns = 0;
    for (let i = 0; i < raw.length && !raw[i].trim(); i++)
        columns = raw.charCodeAt(i) === 9 ? (Math.floor(columns / 4) + 1) * 4 : columns + 1;
    return columns;
}
function markOf(raw, marker) {
    const digits = isOrdered(marker) ? /^\d+/.exec(marker)[0] : "";
    const indent = indentOf(raw);
    return Object.freeze(digits && digits.length <= 9 ? { indent, number: Number(digits) } : { indent });
}
function splitCells(line, g) {
    if (!g.extended || !line.includes("\\|"))
        return line.split("|");
    const cells = [];
    let start = 0;
    for (;;) {
        const next = nextDelimiter(line, "|", start);
        cells.push(line.slice(start, next < 0 ? line.length : next).replaceAll("\\|", "|"));
        if (next < 0)
            return cells;
        start = next + 1;
    }
}
function parseTableRow(line, streaming, g) {
    const cells = splitCells(line.replace(/^\|/, ""), g);
    if (cells.length > 1 && !cells.at(-1)) {
        cells.pop();
        streaming = false;
    }
    return cells.map((cell, i) => parseInlineRuns(cell.trim(), streaming && i === cells.length - 1, g));
}
const withoutBullet = (line) => line.replace(/^[-*•]\s+/, "").trim();
function parseToolLine(line) {
    const body = withoutBullet(line);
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
    const body = withoutBullet(line);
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
    const body = withoutBullet(line);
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
    return newInsight(label, value, parts.join(" :: ").trim() || undefined, action);
}
const newInsight = (label, value, description, action) => ({
    label, value, ...(description !== undefined ? { description } : {}), ...(action ? { action } : {}),
});
function parseInsightValue(value) {
    if (!value || typeof value !== "object")
        return null;
    const item = value;
    const { label } = item;
    if (typeof label !== "string" || !label.trim() || typeof item.value !== "string" || !item.value.trim())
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
    return newInsight(label, item.value, item.description, action);
}
export const wellFormed = (text) => /[\ud800-\udfff]/.test(text)
    ? text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (unit) => (unit.length === 2 ? unit : "\ufffd")) : text;
function wellFormedTree(value) {
    if (typeof value === "string")
        return wellFormed(value);
    if (Array.isArray(value))
        for (let i = 0; i < value.length; i++)
            value[i] = wellFormedTree(value[i]);
    else if (value && typeof value === "object") {
        const record = value;
        for (const key of Object.keys(record)) {
            if (record[key] === undefined)
                delete record[key];
            else
                record[key] = wellFormedTree(record[key]);
        }
    }
    return value;
}
function readInsightsJSON(source, g) {
    let parsed;
    try {
        parsed = JSON.parse(source);
    }
    catch {
        return null;
    }
    const values = Array.isArray(parsed) ? parsed : [parsed];
    const items = values.map(parseInsightValue).filter((item) => item !== null);
    if (!items.length)
        return null;
    const block = { type: "insights", items: items };
    return { block: g.document ? wellFormedTree(block) : block, dropped: values.length - items.length };
}
const isKindTooDeep = (kind) => !chartKind(kind, MAX_KIND_DEPTH);
function readChart(source, g) {
    const chart = parseAnswerChart(source);
    if (chart && g.document) {
        if (isKindTooDeep(chart.kind))
            return null;
        chart.title = wellFormed(chart.title);
        chart.labels = chart.labels.map(wellFormed);
        for (const entry of chart.series)
            entry.label = wellFormed(entry.label);
    }
    return chart && { block: chart, dropped: 0 };
}
const unrecommended = (option) => ({ ...option, recommended: undefined });
const SPACE = /\s/;
const LANGUAGE = /^[\w+#.-]+/;
function readFenceInfo(line, width) {
    const info = line.slice(width).trimStart();
    if (!info)
        return { width, info, token: "", tag: "", lang: undefined };
    const space = info.search(SPACE);
    const token = space < 0 ? info : info.slice(0, space);
    return { width, info, token, tag: token.toLowerCase(), lang: LANGUAGE.exec(token)?.[0] };
}
const FORMULA = { width: 0, info: "", token: "", tag: "", lang: "math" };
function opening(line, complete, g) {
    const width = fenceWidth(line, g.legacyFences);
    if (width)
        return readFenceInfo(line, width);
    if (g.document && complete && opensFormula(line))
        return FORMULA;
}
const isBuiltIn = (tag) => tag === "chart" || tag === "options" || tag === "insights" || tag === "tools" || tag === "context";
function infoFact(fence, block) {
    const known = block.type === "code" ? block.lang : isBuiltIn(fence.tag) ? fence.tag : fence.token;
    return fence.info && fence.info !== known ? fence.info : undefined;
}
const listFacts = (block, indent) => block.type === "list" ? { indent: 0, marks: ownList(block.items.map(() => Object.freeze({ indent }))) } : undefined;
function ask(out, g, at, line, isOpen, call, id) {
    if (!g.document)
        return call();
    const known = out.verdict;
    if (known && known.at === at && known.line === line && known.id === id)
        return known.said;
    const said = call();
    if (isOpen)
        out.verdict = { at, line, id, said };
    return said;
}
const stripNewlines = (source) => {
    let length = source.length;
    while (length && source.charCodeAt(length - 1) === 10)
        length--;
    return source.slice(0, length);
};
function readFenceBody(fence, body, closed, g, out, at, isLast) {
    const { tag } = fence;
    if (!isBuiltIn(tag)) {
        const source = body.join("\n");
        const custom = closed && g.fences ? ask(out, g, at, body.length, isLast, () => customFence(g, fence.token, source)) : null;
        return { block: custom ?? { type: "code", text: stripNewlines(source), lang: fence.lang }, dropped: 0, withheld: 0 };
    }
    const source = body.join("\n");
    const counts = { recommended: false, dropped: 0, withheld: 0 };
    let block = null;
    if (tag === "chart")
        block = readChart(source, g)?.block ?? null;
    else if (modeOf(tag, source) === "json") {
        const read = readInsightsJSON(source.trim(), g);
        if (read)
            return { ...read, withheld: 0 };
    }
    else {
        const entries = [];
        for (let i = 0; i < body.length; i++) {
            const isOpen = isLast && !closed && i === body.length - 1;
            addEntry(tag, body[i], g, (id) => ask(out, g, at, i, isOpen, () => g.accept(id), id), entries, counts);
        }
        if (entries.length)
            block = { type: tag, [childKey({ type: tag })]: entries };
    }
    const { dropped, withheld } = counts;
    if (block)
        return { block, dropped, withheld };
    if (tag === "context")
        return withheld;
    if (tag === "chart")
        return { block: { type: "code", lang: "chart", text: source }, dropped: 0, withheld: 0 };
    if (!g.document || !source.trim())
        return 0;
    return { block: { type: "code", text: stripNewlines(source), lang: tag }, dropped: 0, withheld: 0 };
}
const hasHandler = ({ fences }, tag) => !!fences && tag !== "" && Object.hasOwn(fences, tag);
function customFence(g, tag, body) {
    if (!hasHandler(g, tag))
        return null;
    try {
        const block = structuredClone(g.fences[tag](body, tag));
        if (!block || !validateAnswerBlocks([block]).valid)
            return null;
        if (g.document && block.type === "chart" && isKindTooDeep(block.kind))
            return null;
        return g.document ? wellFormedTree(cloneAnswerBlock(block)) : cloneAnswerBlock(block);
    }
    catch {
        return null;
    }
}
function cloneRuns(runs) {
    const copies = new Array(runs.length);
    for (let i = 0; i < runs.length; i++)
        copies[i] = { ...runs[i] };
    return copies;
}
export function cloneAnswerBlock(block) {
    switch (block.type) {
        case "p":
        case "quote":
            return { type: block.type, runs: cloneRuns(block.runs) };
        case "heading":
            return { type: "heading", level: block.level, runs: cloneRuns(block.runs) };
        case "list":
            return { type: "list", ordered: block.ordered, items: block.items.map(cloneRuns) };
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
                kind: copyChartKind(block.kind),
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
export function sameTree(a, b) {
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
export const reading = () => ({ blocks: [], facts: [], withheld: 0 });
export function readBlocks(text, g, out = reading(), offset = 0, firstLine = 1) {
    const lines = text.split("\n");
    if (text.includes("\r")) {
        for (let i = 0; i < lines.length - 1; i++)
            lines[i] = withoutCR(lines[i]);
    }
    let knownLine = 0;
    let knownAt = 0;
    const startOf = (line) => {
        for (; knownLine < line; knownLine++)
            knownAt = text.indexOf("\n", knownAt) + 1;
        return offset + knownAt;
    };
    const lastLine = lines.length - 1;
    const tailLine = g.streaming ? lines.length - (lines[lastLine].trim() ? 1 : 2) : -1;
    const { blocks, facts } = out;
    const settle = (line, v1) => (out.settle !== undefined && out.settle(startOf(line), firstLine + line, v1));
    const emit = (block, start, end = start, more) => {
        if (g.document || g.ranges) {
            const at = startOf(start);
            if (g.ranges)
                attachRange(block, at, firstLine + start, startOf(end) + lines[end].length, firstLine + end);
            if (g.document)
                facts.push({ start: at, indent: more?.marks ? 0 : indentOf(lines[start]), dropped: 0, ...more });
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
        const bold = !(provisional(g) && i > lastLine);
        emit(asHeading(joined, streaming, g, bold) ?? { type: "p", runs: parseInlineRuns(joined, streaming, g) }, start, i - 1);
    };
    const flushList = (streaming = false) => {
        if (!list)
            return;
        const last = list.items.length - 1;
        const { ordered, items, marks } = list;
        list = null;
        emit({
            type: "list",
            ordered: ordered || undefined,
            items: items.map((item, index) => parseInlineRuns(item, streaming && index === last, g)),
        }, i - items.length, i - 1, g.document ? { marks: ownList(marks) } : undefined);
    };
    const flushBlock = (streaming = false) => {
        flushParagraph(streaming);
        flushList(streaming);
    };
    const start = () => {
        flushBlock();
        return i < lastLine && settle(i, false);
    };
    for (; i < lines.length; i++) {
        const line = lines[i].trim();
        const complete = i < lastLine;
        const fence = opening(line, complete, g);
        if (fence) {
            if (start())
                return out;
            const first = i;
            i++;
            while (i < lines.length && !closes(fence, lines[i], g))
                i++;
            const closed = i < lines.length;
            out.fenced = !closed;
            const asks = fence.tag === "context" || (closed && !isBuiltIn(fence.tag) && hasHandler(g, fence.token));
            if (asks && complete && i >= lastLine && out.leave?.())
                return out;
            const read = readFenceBody(fence, lines.slice(first + 1, i), closed, g, out, g.document ? startOf(first) : 0, i >= lastLine);
            if (typeof read === "number")
                out.withheld += read;
            else {
                out.withheld += read.withheld;
                emit(read.block, first, closed ? i : lastLine, g.document
                    ? { info: infoFact(fence, read.block), dropped: read.dropped, ...listFacts(read.block, indentOf(lines[first])) } : undefined);
            }
            if (closed && i < lastLine && settle(i + 1, true))
                return out;
            continue;
        }
        if (line.includes("|") && complete && tableStart(line, lines[i + 1].trim(), g)) {
            const marker = list && itemMarker(line);
            const joins = paragraph.length ? !startsBlock(line, true, g) : marker && isOrdered(marker) === list.ordered;
            const decided = i + 1 < lastLine || !joins;
            flushBlock();
            if (decided && settle(i, false))
                return out;
            const first = i;
            const header = parseTableRow(line, false, g);
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].includes("|")) {
                const row = lines[i].trim();
                rows.push(parseTableRow(row, i === tailLine, g));
                i++;
            }
            i--;
            emit({ type: "table", header, rows }, first, i);
            continue;
        }
        if (!line) {
            flushBlock(g.streaming && !complete);
            if (complete && settle(i + 1, true))
                return out;
            continue;
        }
        if (isDivider(line)) {
            if (start())
                return out;
            emit({ type: "divider" }, i);
            if (complete && settle(i + 1, true))
                return out;
            continue;
        }
        const quote = line[0] === ">" && QUOTE_RE.exec(line);
        if (quote) {
            if (start())
                return out;
            const first = i;
            const quoteLines = [quote[1]];
            while (i < lastLine) {
                const next = QUOTE_RE.exec(lines[i + 1].trim());
                if (!next)
                    break;
                quoteLines.push(next[1]);
                i++;
            }
            emit({
                type: "quote",
                runs: parseInlineRuns(quoteLines.join(" ").trim(), i === tailLine, g),
            }, first, i);
            continue;
        }
        const marker = itemMarker(line);
        if (marker) {
            flushParagraph();
            const ordered = isOrdered(marker);
            if (!list || list.ordered !== ordered) {
                flushList();
                if (complete && settle(i, false))
                    return out;
                list = { ordered, items: [], marks: [] };
            }
            list.items.push(line.slice(marker.length));
            if (g.document)
                list.marks.push(markOf(lines[i], marker));
            continue;
        }
        flushList();
        const heading = asHeading(line, g.extended && !complete && g.streaming, g, complete || !provisional(g));
        if (heading) {
            if (start())
                return out;
            emit(heading, i);
            if (complete && !line.includes("|") && settle(i + 1, true))
                return out;
            continue;
        }
        if (!paragraph.length && complete && settle(i, false))
            return out;
        paragraph.push(line);
    }
    flushBlock(g.streaming);
    return out;
}
function attachRange(block, startOffset, startLine, endOffset, endLine) {
    Object.defineProperty(block, "range", { value: { startOffset, endOffset, startLine, endLine } });
}
export const ownList = (values) => ({ list: [], size: 0, tail: values });
export const sharedLength = (values) => values.size + values.tail.length;
export const sharedAt = (values, i) => (i < values.size ? values.list[i] : values.tail[i - values.size]);
export function defineShared(target, key, { list, size, tail }) {
    let snapshot;
    Object.defineProperty(target, key, {
        enumerable: true,
        get() {
            if (!snapshot) {
                snapshot = list.slice(0, size).concat(tail);
                Object.freeze(snapshot);
            }
            return snapshot;
        },
    });
}
const LEAF = 4096;
let flat = 0;
const newText = (value = "") => ({ id: {}, head: value, small: "", length: value.length, from: 0, added: "" });
const textOf = (text) => (text.small ? text.head + text.small : text.head);
const settled = (text) => ({ id: text.id, head: text.head, small: text.small, length: text.length, from: text.length, added: "" });
function grow(text, value, track = true, counter) {
    if (!value)
        return text;
    let { head, small } = text;
    const joined = small + value;
    if (joined.length >= LEAF) {
        flat = joined.charCodeAt(0);
        if (counter)
            counter.copied += joined.length;
        head += joined === value ? detach(value) : joined;
        small = "";
    }
    else
        small = joined;
    return { id: text.id, head, small, length: text.length + value.length, from: text.from, added: track ? text.added + value : "" };
}
function detach(value, counter) {
    if (counter)
        counter.copied += value.length;
    const copy = " " + value;
    flat = copy.charCodeAt(0);
    return copy.slice(1);
}
const leadOf = (at, { id, length, from, added }, loose) => ({ at, id, length, loose, from, added });
const PARTS = Symbol("parts");
const knownParts = (block) => block[PARTS];
const setParts = (block, value) => Object.defineProperty(block, PARTS, { value });
const CHILD_KEYS = {
    p: "runs", heading: "runs", quote: "runs", table: "rows", list: "items", insights: "items", tools: "items", options: "options", context: "refs",
};
const childKey = (block) => CHILD_KEYS[block.type];
function shareBlock(block, values) {
    defineShared(block, childKey(block), values);
    setParts(block, values);
    return block;
}
export function partsOf(block) {
    const known = knownParts(block);
    if (known)
        return known;
    const key = childKey(block);
    return ownList(key ? block[key] : []);
}
export function freezeBlock(block) {
    const shared = knownParts(block);
    if (block.range)
        Object.freeze(block.range);
    if (!shared)
        return freezeTree(block);
    for (const value of shared.tail)
        freezeTree(value);
    for (const leads of [shared.leads, shared.last?.runs.leads])
        if (leads)
            for (const lead of leads)
                lead.added = "";
    Object.freeze(block);
}
export function closeBlock(block) {
    const shared = knownParts(block);
    if (shared)
        shared.leads = shared.last = undefined;
}
function resetLeads(block) {
    const shared = knownParts(block);
    if (!shared)
        return;
    for (const leads of [shared.leads, shared.last?.runs.leads])
        if (leads)
            for (const lead of leads)
                Object.assign(lead, { from: lead.length, added: "" });
}
function commonPrefix(a, b) {
    let i = samePrefix(a, b);
    if (i && i < Math.max(a.length, b.length) && a.charCodeAt(i - 1) >= 0xd800 && a.charCodeAt(i - 1) <= 0xdbff)
        i--;
    return i;
}
function diffText(a, b, left, right) {
    let base = 0;
    if (left && right && left.id === right.id && left.length === right.from) {
        base = left.length;
        a = left.loose;
        b = right.added + right.loose;
    }
    else if (a === b)
        return null;
    const keep = commonPrefix(a, b);
    return keep === a.length && keep === b.length ? null : { keep: base + keep, add: b.slice(keep) };
}
const sameRunStyle = (a, b) => {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key === "text" || Object.is(a[key], b[key]));
};
export function diffBlock(a, b, adopt = true, texts = false) {
    if (a === b)
        return null;
    if (a.type !== b.type)
        return undefined;
    if (!texts && !knownParts(a) && !knownParts(b))
        return sameTree(a, b) ? null : undefined;
    if (a.type === "code") {
        const other = b;
        if (a.lang !== other.lang)
            return undefined;
        if (!texts)
            return a.text === other.text ? null : { keep: 0 };
        const text = diffText(a.text, other.text, knownParts(a)?.leads?.[0], knownParts(b)?.leads?.[0]);
        return text && { keep: 0, text };
    }
    if (a.type === "heading" && a.level !== b.level)
        return undefined;
    if (a.type === "list" && a.ordered !== b.ordered)
        return undefined;
    if (a.type === "table" && !sameTree(a.header, b.header))
        return undefined;
    if (a.type === "options" && a.prompt !== b.prompt)
        return undefined;
    if (a.type === "chart" || a.type === "divider")
        return sameTree(a, b) ? null : undefined;
    return diffParts(partsOf(a), partsOf(b), adopt, texts, childKey(a) === "runs");
}
export function diffParts(left, right, adopt, texts, isRuns) {
    const before = sharedLength(left);
    const after = sharedLength(right);
    const total = Math.min(before, after);
    let keep = left.list === right.list ? Math.min(left.size, right.size) : 0;
    let text;
    let runs;
    for (; keep < total; keep++) {
        const old = sharedAt(left, keep);
        const now = sharedAt(right, keep);
        if (old !== now) {
            let was;
            const lead = left.leads && right.leads?.find((entry) => entry.at === keep &&
                (was = left.leads.find((other) => other.at === keep && other.id === entry.id)));
            if (was) {
                text = sameRunStyle(old, now)
                    ? diffText(old.text, now.text, was, lead) : undefined;
                if (text !== null)
                    break;
            }
            else if (left.last?.at === keep && right.last?.at === keep && left.last.cell === right.last.cell &&
                sameCells(old, now, left.last.cell)) {
                const { cell, runs: from } = left.last;
                const to = right.last.runs;
                const diff = diffParts(from, to, false, true, true);
                if (diff) {
                    runs = { cell, from, to, diff };
                    break;
                }
            }
            else if (!sameTree(old, now)) {
                if (texts && isRuns && sameRunStyle(old, now)) {
                    text = diffText(old.text, now.text);
                }
                break;
            }
            if (!adopt)
                continue;
            if (keep < right.size)
                right.list[keep] = old;
            else
                right.tail[keep - right.size] = old;
        }
    }
    return keep === before && keep === after ? null : { keep, ...(text && { text }), ...(runs && { runs }) };
}
function sameCells(a, b, count) {
    for (let i = 0; i < count; i++)
        if (!sameTree(a[i], b[i]))
            return false;
    return true;
}
export function sharedFrom(values, from) {
    const out = [];
    for (let i = from; i < sharedLength(values); i++)
        out.push(sharedAt(values, i));
    return out;
}
export function sameMarks(a, b) {
    const total = Math.min(sharedLength(a), sharedLength(b));
    let i = a.list === b.list ? Math.min(a.size, b.size) : 0;
    while (i < total && sharedAt(a, i).indent === sharedAt(b, i).indent && sharedAt(a, i).number === sharedAt(b, i).number)
        i++;
    return i;
}
const isPlainSeam = (text, at) => at > 0 && at < text.length && !/[\udc00-\udfff]/.test(text[at]) &&
    !escapedDelimiter(text, at) && (/[^`*[\\]/.test(text[at - 1]) || escapedDelimiter(text, at - 1)) && !/[`*\]$(]/.test(text[at]);
const isRunSeam = (text, at) => at >= 4 && at + 4 <= text.length && !/[\udc00-\udfff]/.test(text[at]) &&
    !escapedDelimiter(text, at) && /^(.)\1{7}$/.test(text.slice(at - 4, at + 4));
function findSeam(text, at, step, low, high, test) {
    for (let i = 0; i < 32 && at >= low && at <= high; i++, at += step)
        if (test(text, at))
            return at;
    return -1;
}
function hasUnclosedBracket(text, end) {
    let open = false;
    for (let i = text.indexOf("["); i >= 0 && i < end; i++) {
        const ch = text.charCodeAt(i);
        if ((ch !== 91 && ch !== 93) || escapedDelimiter(text, i))
            continue;
        open = ch === 91;
    }
    return open;
}
function shorten(text, g) {
    if (text.includes("](") && text.includes("["))
        return;
    const openers = new Map();
    if (scanInline(text, g, undefined, { openers }).last)
        return;
    const heal = healOpener(text);
    const keep = [...openers.values(), ...(heal ? [heal.at] : [])].sort((a, b) => a - b);
    const pending = pendingLink(text, g.extended)?.start;
    let end = text.length - 4;
    for (const kind of ["$$", "\\(", "\\[", "$", "\\"])
        end = Math.min(end, openers.get(kind) ?? end);
    const near = keep.filter((at) => at + 3 < end);
    end = Math.min(end, ...keep.slice(near.length));
    const lowStart = near.length ? near.at(-1) + 2 : 1;
    let low = -1;
    let high = -1;
    let plainEnd = end;
    const runHigh = findSeam(text, end, -1, lowStart + 1, end, isRunSeam);
    if (runHigh > 0) {
        const ch = text.charCodeAt(runHigh);
        let runStart = runHigh - 4;
        while (runStart > 0 && text.charCodeAt(runStart - 1) === ch)
            runStart--;
        let runLow = Math.max(lowStart, runStart + 4);
        if (ch === 92 && runLow < runHigh && escapedDelimiter(text, runLow))
            runLow++;
        let adjHigh = runHigh;
        if (runLow < adjHigh && (adjHigh - runLow) % 2) {
            if (isRunSeam(text, adjHigh - 1))
                adjHigh--;
            else if (runLow + 1 < adjHigh && isRunSeam(text, runLow + 1))
                runLow++;
            else
                adjHigh = -1;
        }
        if (runLow <= 64 && adjHigh > runLow && isRunSeam(text, runLow) &&
            (pending === undefined || pending < runLow || pending >= adjHigh)) {
            low = runLow;
            high = adjHigh;
        }
        else
            plainEnd = Math.min(plainEnd, runStart);
    }
    if (high <= low) {
        low = findSeam(text, lowStart, 1, 1, plainEnd, isPlainSeam);
        if (low < 0 || low > 64)
            return;
        let hi = plainEnd;
        if (pending !== undefined && pending >= low)
            hi = Math.min(hi, pending);
        high = findSeam(text, hi, -1, low + 1, hi, isPlainSeam);
        if (high <= low)
            return;
        const slice = text.slice(low, high);
        if (oddBackticks(slice))
            return;
        if (hasUnclosedBracket(text, low) && slice.includes("]"))
            return;
    }
    const starts = [];
    parseInlineRuns(text, true, g, false, { endsOpen: false, starts });
    const run = starts.filter((at) => at <= low).at(-1);
    if (run === undefined || (starts.find((at) => at > low) ?? high) < high)
        return;
    return { context: text.slice(0, low), end: high, run };
}
const newInline = () => ({ runs: [], count: 0, plain: newText(), source: newText() });
function openBrackets(text, out, extended) {
    let from = -1;
    let open = -1;
    let inDestination = false;
    for (let i = text.indexOf("["); i >= 0 && i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if ((ch !== 91 && ch !== 93 && ch !== 41) || escapedDelimiter(text, i))
            continue;
        if (ch === 91) {
            if (from < 0)
                from = i;
            open = i;
        }
        else if (ch === 93) {
            if (open < 0 || i + 1 === text.length)
                continue;
            const hasLabel = i > from + 1;
            open = -1;
            if (text.charCodeAt(i + 1) === 40 && (!extended || hasLabel)) {
                if (extended) {
                    i = destination(text, i + 2, true).end;
                    if (i === text.length)
                        break;
                }
                else
                    inDestination = true;
            }
            if (inDestination)
                continue;
            out.push({ start: from, end: i + 1 });
            from = -1;
        }
        else if (inDestination) {
            inDestination = false;
            out.push({ start: from, end: i + 1 });
            from = open;
        }
    }
    if (from >= 0)
        out.push({ start: from, end: Infinity });
}
function decideInline(source, g, runs, speculate) {
    const decided = { spans: [], open: source.length, healed: [], guard: speculate && source.length >= 64 ? new Set() : undefined };
    const protectedSpans = g.extended && source.includes("[") ? [] : undefined;
    scanInline(source, g, runs, { decided, protectedSpans });
    const { spans, healed: blocked, guard } = decided;
    if (!guard?.has("]") && source.includes("["))
        openBrackets(source, blocked, g.extended);
    if (protectedSpans?.length && !guard?.has("]")) {
        const pending = pendingLink(source, true, protectedSpans);
        if (pending)
            blocked.push({ start: pending.start, end: Infinity });
    }
    const closer = g.document ? formulaCloser(source, decided.open) : undefined;
    let spanLimit = decided.open;
    if (g.extended && guard?.has("*") && source.endsWith(")"))
        spanLimit = Math.min(spanLimit, source.length - 1);
    let textLimit = decided.open - 2;
    let n = spans.length;
    for (;;) {
        while (n && spans[n - 1].end > spanLimit)
            n--;
        const last = n ? spans[n - 1].end : 0;
        let end = Math.max(last, n < spans.length ? Math.min(textLimit, spans[n].start - 2) : textLimit);
        while (end > last && source.charCodeAt(end - 1) === 92)
            end--;
        let inside;
        for (let i = blocked.length - 1; i >= 0 && !inside; i--) {
            if (blocked[i].start < end && end < blocked[i].end)
                inside = blocked[i];
        }
        if (inside) {
            spanLimit = textLimit = inside.start;
            continue;
        }
        let count = 0;
        for (let i = 0, at = 0; i < n; i++) {
            count += spans[i].start > at ? 2 : 1;
            at = spans[i].end;
        }
        return { count, last, end, guard, closer: (guard?.size && !count) || (closer && source.includes("](")) ? undefined : closer };
    }
}
function prependPlain(runs, plain, at) {
    const first = runs[0];
    const joins = first && isPlain(first);
    const lead = leadOf(at, plain, joins ? first.text : "");
    if (joins)
        first.text = textOf(plain) + first.text;
    else
        runs.unshift({ text: textOf(plain) });
    return lead;
}
function rewind(state, counter) {
    const { back, runs } = state;
    if (!back)
        return state;
    if (counter)
        counter.copied += back.count;
    return { ...back, runs: runs.slice(0, back.count) };
}
const SHORT_REST = 64;
function newShort(rest, plain, g, counter) {
    if (rest.length < SHORT_REST)
        return;
    const source = textOf(rest);
    if (counter)
        counter.copied += source.length;
    const cut = shorten(source, g);
    if (!cut)
        return;
    const { context, end, run } = cut;
    const fullStarts = [];
    const fullEnd = { endsOpen: false, starts: fullStarts };
    const fullRuns = parseInlineRuns(source, true, g, false, fullEnd);
    if (fullEnd.hasSpan || fullEnd.depth !== undefined)
        return;
    const next = context + source.slice(end);
    const starts = [];
    const shortEnd = { endsOpen: false, starts };
    const runs = parseInlineRuns(next, true, g, false, shortEnd);
    if (shortEnd.hasSpan || shortEnd.depth !== undefined)
        return;
    if (fullRuns.length !== runs.length)
        return;
    const at = starts.indexOf(run);
    if (at < 0 || fullStarts.indexOf(run) !== at)
        return;
    for (let i = 0; i < runs.length; i++)
        if (i !== at && !sameTree(fullRuns[i], runs[i]))
            return;
    if (!runs[at]) {
        if (counter)
            counter.copied += next.length;
        return { source: next, at: context.length, run, context: "", text: newText(), joined: false, prefix: runs };
    }
    if (!sameRunStyle(fullRuns[at], runs[at]) || isPlain(fullRuns[at]) !== isPlain(runs[at]))
        return;
    const bodyEnd = fullStarts[at + 1] ?? source.length;
    const hidden = pendingLink(source.slice(0, bodyEnd), g.extended)?.start ?? -1;
    const shift = hidden >= run && hidden < context.length && !runs[at].code ? 1 : 0;
    const ctxShown = shift ? context.slice(run, hidden) + context.slice(hidden + 1) : context.slice(run);
    const cutSlice = source.slice(context.length, end);
    const fullText = fullRuns[at].text;
    const shortText = runs[at].text;
    if (fullText.length - shortText.length !== cutSlice.length)
        return;
    if (!shortText.startsWith(ctxShown) || !fullText.startsWith(ctxShown))
        return;
    if (fullText.slice(ctxShown.length, ctxShown.length + cutSlice.length) !== cutSlice)
        return;
    if (fullText.slice(ctxShown.length + cutSlice.length) !== shortText.slice(ctxShown.length))
        return;
    const shown = ctxShown + cutSlice;
    const joined = at === 0 && run === 0 && plain.length > 0 && isPlain(runs[0]);
    if (counter)
        counter.copied += next.length + shown.length;
    return {
        source: next, at: context.length, run, context: ctxShown, joined,
        text: joined ? grow(plain, shown, true, counter) : newText(shown),
        prefix: runs.slice(0, at), style: runs[at],
    };
}
function growShort(short, add, g, counter) {
    const source = short.source + add;
    const next = { ...short, source, text: settled(short.text) };
    const seen = viewShort(next, "", g, counter);
    if (!seen)
        return;
    if (source.length < SHORT_REST * 2)
        return next;
    const cut = shorten(source, g);
    if (!cut || cut.run !== short.run || cut.end <= short.at || !cut.context.startsWith(short.source.slice(0, short.at)))
        return next;
    const more = cut.context.slice(short.at);
    if (more.includes("["))
        return next;
    const kept = cut.context + source.slice(cut.end);
    const keptStarts = [];
    const keptEnd = { endsOpen: false, starts: keptStarts };
    const keptRuns = parseInlineRuns(kept, true, g, false, keptEnd);
    if (keptEnd.hasSpan || keptEnd.depth !== undefined)
        return next;
    const at = keptStarts.indexOf(short.run);
    if (at < 0 || keptRuns.length !== seen.runs.length)
        return next;
    if (short.style) {
        if (!keptRuns[at] || !sameRunStyle(keptRuns[at], short.style) || isPlain(keptRuns[at]) !== isPlain(short.style))
            return next;
        const removed = source.slice(cut.context.length, cut.end);
        const nextCtx = next.context + more;
        const keptText = keptRuns[at].text;
        const loose = seen.loose ?? "";
        if (!keptText.startsWith(nextCtx) || !loose.startsWith(more + removed))
            return next;
        if (loose.slice(more.length + removed.length) !== keptText.slice(nextCtx.length))
            return next;
        if (counter)
            counter.copied += kept.length + (cut.end - short.at);
        return {
            ...next, context: nextCtx, source: kept, at: cut.context.length,
            text: grow(next.text, more + removed, true, counter),
        };
    }
    if (keptRuns[at])
        return next;
    if (counter)
        counter.copied += kept.length;
    return { ...next, source: kept, at: cut.context.length };
}
function viewShort(short, extra, g, counter) {
    const starts = [];
    const end = { endsOpen: false, starts };
    const input = extra ? short.source + extra : short.source;
    if (counter)
        counter.copied += input.length;
    const runs = parseInlineRuns(input, true, g, false, end);
    if (end.hasSpan || end.depth !== undefined)
        return;
    const at = starts.indexOf(short.run);
    if (at < 0 || at !== short.prefix.length)
        return;
    for (let i = 0; i < at; i++)
        if (!sameTree(runs[i], short.prefix[i]))
            return;
    if (!runs[at])
        return short.style ? undefined : { runs, end };
    if (!short.style || !sameRunStyle(runs[at], short.style) || isPlain(runs[at]) !== isPlain(short.style))
        return;
    if (!runs[at].text.startsWith(short.context))
        return;
    const loose = runs[at].text.slice(short.context.length);
    runs[at].text = textOf(short.text) + loose;
    return { runs, end, lead: leadOf(at, short.text, loose), loose };
}
function growInline(state, add, g, streaming, counter) {
    if (state.back && (streaming === undefined || state.back.guard.some(char => add.includes(char))))
        state = rewind(state, counter);
    if (state.short && !state.hidden) {
        if (!add && streaming !== false) {
            return {
                again: 0,
                inline: { ...state, plain: settled(state.plain), short: { ...state.short, text: settled(state.short.text) } },
            };
        }
        const short = streaming !== false && growShort(state.short, add, g, counter);
        if (short) {
            return {
                again: short.source.length,
                inline: {
                    ...state, plain: settled(state.plain), short, source: grow(state.source, add, false, counter),
                    back: state.back && { ...state.back, source: grow(state.back.source, add, false, counter) },
                },
            };
        }
        state = { ...state, short: undefined };
    }
    let back = state.back;
    const plain = settled(state.plain);
    const open = state.open && { ...state.open, text: settled(state.open.text) };
    const again = state.source.length;
    const reuse = open && open.streaming === streaming;
    const hidden = streaming ? state.hidden : undefined;
    if (!add)
        return { inline: { ...state, plain, short: undefined, open: reuse ? open : undefined, hidden }, again: reuse || hidden ? 0 : again };
    if (back)
        back = { ...back, source: grow(back.source, add, false, counter) };
    const { small, head } = state.source;
    if (hidden) {
        const part = hidden.slash ? "\\" + add : add;
        if ((!hidden.tick || !add.includes("`")) && (!hidden.star || !add.includes("*")) && (!hidden.paren || !add.includes(")"))) {
            const { end, depth } = destination(part, 0, g.extended, hidden.depth);
            if (end === part.length) {
                const next = { ...hidden, depth, slash: escapedDelimiter(part, part.length) };
                return { inline: { ...state, plain, back, short: undefined, hidden: next, source: grow(state.source, add, false, counter) }, again: 0 };
            }
        }
    }
    const marker = open?.last.code
        ? (g.document ? /[`*\])\\$]/ : /[`*\])\\]/)
        : (g.document ? /[`*[\])\\$]/ : /[`*[\])]/);
    if (reuse && (state.closer && open.streaming ? !((small || head).slice(-1) + add).includes(state.closer)
        : !marker.test(add) || ((small || head).endsWith("[") && /^\[+$/.test(add)))) {
        open.text = grow(open.text, add, true, counter);
        return { inline: { ...state, plain, back, short: undefined, open, source: grow(state.source, add, false, counter) }, again: 0 };
    }
    const source = textOf(state.source) + add;
    if (counter)
        counter.copied += source.length;
    const matched = [];
    const { count, last, end, closer, guard } = decideInline(source, g, matched, streaming !== undefined);
    const restSlice = source.slice(end);
    if (counter)
        counter.copied += restSlice.length + (end - last);
    const rest = newText(restSlice);
    if (!count) {
        const next = grow(plain, source.slice(0, end), true, counter);
        return {
            inline: {
                runs: state.runs, count: state.count, plain: next, source: rest, closer, back,
                short: streaming && again >= SHORT_REST ? newShort(rest, next, g, counter) : undefined,
            },
            again,
        };
    }
    if (guard?.size) {
        if (back)
            for (const char of back.guard)
                guard.add(char);
        back = { ...(back ?? { count: state.count, plain, source: newText(source) }), guard: [...guard] };
    }
    matched.length = count;
    const closed = plain.length ? prependPlain(matched, plain, state.count) : undefined;
    state.runs.length = state.count;
    for (const run of matched)
        state.runs.push(Object.freeze(run));
    return {
        inline: { runs: state.runs, count: state.runs.length, plain: newText(source.slice(last, end)), source: rest, closer, back },
        closed, again,
    };
}
function viewInline(state, extra, streaming, g, closed, counter) {
    const { runs, count, plain, open } = state;
    const leads = closed ? [closed] : [];
    if (state.hidden && streaming && !extra) {
        if (counter)
            counter.copied += state.hidden.runs.length;
        return { list: runs, size: count, tail: state.hidden.runs.slice() };
    }
    if (open && !extra && open.streaming === streaming) {
        if (open.lead)
            leads.push(open.lead);
        leads.push(leadOf(count + open.before.length, open.text, ""));
        if (counter)
            counter.copied += open.before.length + 1;
        return { list: runs, size: count, tail: [...open.before, { ...open.last, text: textOf(open.text) }], leads };
    }
    const hasPrefix = count > 0 || plain.length > 0;
    const { short } = state;
    const seen = short && streaming ? viewShort(short, extra, g, counter) : undefined;
    if (seen) {
        const { runs: tail, end, lead } = seen;
        if (hasPrefix && tail.length === 1 && !tail[0].text)
            tail.pop();
        const shift = plain.length && !(short.joined && lead?.at === 0) ? 1 : 0;
        if (shift) {
            const first = tail[0];
            leads.push(leadOf(count, plain, first && isPlain(first) ? first.text : ""));
            if (first && isPlain(first)) {
                first.text = textOf(plain) + first.text;
                if (lead)
                    leads.push({ ...lead, at: count + lead.at });
            }
            else {
                tail.unshift({ text: textOf(plain) });
                if (lead)
                    leads.push({ ...lead, at: count + 1 + lead.at });
            }
        }
        else if (lead)
            leads.push({ ...lead, at: count + lead.at });
        return { list: runs, size: count, tail, leads };
    }
    const source = textOf(state.source) + extra;
    if (counter)
        counter.copied += source.length;
    const end = { endsOpen: false };
    const tail = source || !hasPrefix ? parseInlineRuns(source, streaming, g, hasPrefix, end) : [];
    const lead = plain.length ? prependPlain(tail, plain, count) : undefined;
    if (lead)
        leads.push(lead);
    if (!extra && end.depth !== undefined) {
        state.hidden = { runs: tail, depth: end.depth, tick: end.tick, star: end.star, paren: end.paren, slash: escapedDelimiter(source, source.length) };
    }
    const last = tail[tail.length - 1];
    if (!extra && end.endsOpen && source.length >= 64 && ((state.closer && streaming) ||
        !/[`*[\])\\$]$/.test(source) || source.endsWith("[[") || (last.code && source.endsWith("[")))) {
        if (counter)
            counter.copied += last.text.length;
        state.open = { before: tail.slice(0, -1), last, text: newText(last.text), streaming,
            lead: tail.length > 1 && lead ? { ...lead, from: lead.length, added: "" } : undefined };
        leads.push(leadOf(count + tail.length - 1, state.open.text, ""));
    }
    return { list: runs, size: count, tail, leads };
}
class Update {
    blocks = [];
    facts = [];
    withheld = 0;
    g;
    final;
    stop;
    state;
    start;
    line;
    finals = 0;
    finalWithheld = 0;
    v1;
    stopped = false;
    quiet = false;
    left = false;
    verdict;
    work = 0;
    copied = 0;
    fenced = false;
    constructor(state, g, final, stop) {
        this.g = g;
        this.final = final;
        this.stop = stop;
        this.state = state;
        this.start = state.start;
        this.line = state.line;
        this.v1 = state.v1;
        this.verdict = state.verdict;
    }
    settle(offset, line, isV1) {
        if (this.quiet)
            return false;
        const { boundaries } = this.state;
        this.finals = this.blocks.length;
        this.finalWithheld = this.withheld;
        const count = this.state.count + this.finals;
        const { offsets } = boundaries;
        if (offset > (offsets.length ? offsets[offsets.length - 1] : 0)) {
            offsets.push(offset);
            boundaries.counts.push(count * 2 + (isV1 ? 1 : 0));
            if (this.g.document)
                boundaries.withheld.push(this.state.withheld + this.withheld);
        }
        if (isV1)
            this.v1 = { count, end: offset };
        this.start = offset;
        this.line = line;
        return (this.stopped = this.stop?.(offset) === true);
    }
    leave() {
        return (this.left = !this.final);
    }
}
function emitBlock({ g, facts, blocks }, block, at, end, endLine, more) {
    if (g.ranges)
        attachRange(block, at.at, at.line, end, endLine);
    if (g.document)
        facts.push({ start: at.at, indent: at.indent, dropped: 0, ...more });
    blocks.push(block);
}
function extendRows(cache, input, update) {
    const { g, blocks } = update;
    const { kind, next: base } = cache;
    const table = kind === "table";
    const resume = cache.row && !update.final && !input.includes("\n") && (table || !BREAK.test(cache.row.gap + input)) ? cache.row : undefined;
    const prevPending = resume ? resume.gap : cache.row ? textOf(cache.row.raw) : cache.pending;
    const text = prevPending + input;
    update.copied += text.length;
    const values = [];
    const marks = [];
    let source;
    let from = 0;
    let at = 0;
    let end = cache.end;
    let committed = cache.end;
    const read = (heal) => values.push(kind === "table" ? parseTableRow(source, heal, g) : parseInlineRuns(source, heal, g));
    if (resume) {
        if (resume.mark)
            marks.push(resume.mark);
        end = base + resume.raw.length + input.length;
        at = text.length;
    }
    else
        while (at < text.length) {
            const newline = text.indexOf("\n", at);
            let stop = newline < 0 ? text.length : newline;
            if (newline > at && text.charCodeAt(newline - 1) === 13)
                stop--;
            const raw = text.slice(at, stop);
            const line = raw.trim();
            const pipe = line.includes("|");
            const marker = kind === "list" && !isDivider(line) ? itemMarker(line) : null;
            if (marker) {
                if (isOrdered(marker) !== cache.ordered)
                    break;
                if (pipe && newline >= 0 && tableStart(line, lineAt(text, newline + 1).trim(), g)) {
                    update.quiet = text.indexOf("\n", newline + 1) < 0;
                    break;
                }
                if (g.document)
                    marks.push(markOf(raw, marker));
            }
            else if (kind === "list" || !pipe)
                break;
            if (source !== undefined)
                read(false);
            source = marker ? line.slice(marker.length) : line;
            from = at;
            committed = end;
            end = base + stop;
            at = newline < 0 ? text.length : newline + 1;
        }
    if (!table && !resume && source === undefined && !cache.count)
        return;
    const rest = text.slice(at);
    const isTail = !rest || (!rest.includes("\n") && !rest.trim());
    let row;
    let last;
    if (resume || (source && end === base + text.length && !update.final && (table || !/^[-*]$/.test(source)))) {
        const cells = resume?.cells.slice() ?? [];
        if (resume)
            update.copied += cells.length;
        let inline = resume?.inline;
        const part = resume ? text.trimEnd() : source;
        const pieces = table ? splitCells(resume ? part : part.replace(/^\|/, ""), g) : [part];
        const escape = table && g.extended && escapedDelimiter(part, part.length) ? "\\" : "";
        let runs = [];
        for (let i = 0; i < pieces.length; i++) {
            const isLast = i === pieces.length - 1;
            const add = inline ? pieces[i].trimEnd() : pieces[i].trim();
            const extra = isLast ? escape : "";
            const next = growInline(inline ?? newInline(), extra ? add.slice(0, -1) : add, g, extra ? undefined : isLast && g.streaming, update);
            update.work += next.again;
            const view = viewInline(next.inline, extra, isLast && g.streaming, g, next.closed, update);
            runs = sharedFrom(view, 0);
            inline = isLast && (inline || add) ? next.inline : undefined;
            if (!isLast)
                cells.push(runs);
            else if (inline || !table)
                last = { at: cache.count + values.length, cell: cells.length, runs: view };
        }
        values.push(!table ? runs : inline || !cells.length ? [...cells, runs] : cells);
        const raw = resume ? grow(resume.raw, input, false, update) : newText(text.slice(from));
        row = { cells, inline, raw, mark: marks.at(-1), gap: inline ? escape + text.slice(text.trimEnd().length) : "" };
    }
    else if (source !== undefined)
        read(g.streaming && isTail);
    const position = blocks.length;
    const total = cache.count + values.length;
    const block = (kind === "table" ? { type: "table", header: cache.header } : { type: "list", ordered: cache.ordered || undefined });
    const facts = kind === "list" && g.document ? { indent: 0, marks: ownList(marks) } : undefined;
    emitBlock(update, block, cache, end, cache.line + total + (kind === "table" ? 1 : -1), facts);
    const after = isTail ? undefined : readAfter(text.slice(from, at), rest, base + at, cache.line + total + (kind === "table" ? 2 : 0), update);
    update.quiet = false;
    update.work += text.length;
    const ended = update.finals > position;
    let size = cache.count;
    if (!ended && !update.final && values.length > 1) {
        cache.values.length = cache.marks.length = size;
        for (let i = 0; i < values.length - 1; i++) {
            freezeTree(values[i]);
            cache.values.push(values[i]);
            if (g.document && kind === "list")
                cache.marks.push(marks[i]);
        }
        size += values.length - 1;
    }
    if (facts)
        update.facts[position].marks = { list: cache.marks, size, tail: marks.slice(size - cache.count) };
    shareBlock(block, { list: cache.values, size, tail: size === cache.count ? values : [values[values.length - 1]], last });
    if (ended)
        return { region: text.slice(update.start - base) };
    if (values.length < 2)
        committed = cache.end;
    return { cache: { kind, at: cache.at, line: cache.line, indent: cache.indent, ordered: cache.ordered, header: cache.header,
            values: cache.values, marks: cache.marks, count: size, end: committed, next: base + from, row, pending: row || after ? "" : text.slice(from), after } };
}
const lineAt = (text, start) => {
    const end = text.indexOf("\n", start);
    return end < 0 ? text.slice(start) : text.slice(start, end);
};
function extendProse(cache, input, update) {
    const { g, final } = update;
    let { bold } = cache;
    if (bold && cache.started && input.includes("*")) {
        if (bold === "paragraph" || bold.before.at !== cache.at)
            return;
        const { before, more } = bold;
        const { inline } = before;
        cache = inline.count === inline.runs.length ? before : { ...before, inline: { ...inline, runs: inline.runs.slice(0, inline.count) } };
        input = textOf(more) + input;
        bold = undefined;
    }
    else if (bold && bold !== "paragraph")
        bold = { ...bold, more: grow(bold.more, input, false, update) };
    const text = cache.pending + input;
    update.copied += text.length;
    const { next: base, kind } = cache;
    let { started, gap, inside, linePipe, pipe, lines, end } = cache;
    if (cache.level && (kind === "heading" && text.includes("\n") || BREAK.test(text.trimEnd())))
        return;
    let endLine = cache.line + lines - (inside || !lines ? 0 : 1);
    let add = "";
    let extra = "";
    let known;
    let at = 0;
    let ended;
    for (;;) {
        const newline = text.indexOf("\n", at);
        const complete = newline >= 0;
        let stop = complete ? newline : text.length;
        if (complete && stop > at && text.charCodeAt(stop - 1) === 13)
            stop--;
        const raw = text.slice(at, stop);
        if (inside) {
            const value = raw.trimEnd();
            if (value && kind === "quote" && BREAK.test(value))
                return;
            add += value;
            linePipe ||= value.includes("|");
            end = base + stop;
            endLine = cache.line + lines;
            if (!complete) {
                at += value.length;
                break;
            }
        }
        else {
            const value = raw.trim();
            if (!value) {
                if (complete)
                    ended = "blank";
                break;
            }
            if (pipe && (TABLE_SEP_RE.test(value) || (g.extended && SINGLE_SEP.test(value))))
                return;
            const quote = kind === "quote" ? QUOTE_RE.exec(value) : null;
            if (kind === "quote" ? !quote : started && startsBlock(value, complete, g)) {
                ended = complete ? "block" : "unfinished";
                break;
            }
            const before = end;
            end = base + stop;
            endLine = cache.line + lines;
            if (quote) {
                if (!complete && value === ">") {
                    known = before;
                    break;
                }
                const core = quote[1].trimStart();
                gap += (lines ? " " : "") + quote[1].slice(0, quote[1].length - core.length);
                if (core) {
                    add += (started ? gap : "") + core;
                    gap = "";
                    started = true;
                }
                linePipe = !lines && value.includes("|");
            }
            else {
                const joined = (started ? " " : "") + value;
                if (!complete && started && isUndecided(value, pipe, g)) {
                    if (value.length >= 64 && value.startsWith("**") && boldStar(value, g) < 0)
                        bold ??= { before: cache, more: newText(input) };
                    else {
                        extra = joined;
                        known = before;
                        break;
                    }
                }
                add += joined;
                started = true;
                linePipe = value.includes("|");
            }
            if (!complete) {
                inside = true;
                at += raw.trimEnd().length;
                break;
            }
        }
        inside = false;
        if (bold !== "paragraph")
            bold = undefined;
        pipe = linePipe;
        linePipe = false;
        lines++;
        at = newline + 1;
    }
    const streaming = g.streaming && !ended && (g.extended || kind !== "heading");
    const start = final ? rewind(cache.inline, update) : cache.inline;
    const { inline, closed, again } = final ? { inline: { ...start }, again: start.source.length } : growInline(start, add, g, extra ? undefined : streaming, update);
    update.work += again + (ended === "blank" || ended === "block" ? at : text.length);
    const view = viewInline(inline, final ? add + extra : extra, streaming, g, closed, update);
    emitBlock(update, shareBlock({ type: cache.level ? "heading" : kind, ...(cache.level && { level: cache.level }) }, view), cache, end, endLine);
    if (ended === "blank" || ended === "block") {
        const start = ended === "blank" ? text.indexOf("\n", at) + 1 : at;
        const line = cache.line + lines + (ended === "blank" ? 1 : 0);
        if (update.settle(base + start, line, ended === "blank"))
            return {};
        return { rest: { text: text.slice(start), offset: base + start, line } };
    }
    const pending = text.slice(at);
    const after = ended && readAfter("", pending, base + at, cache.line + lines, update) || undefined;
    return { cache: { kind, at: cache.at, line: cache.line, indent: cache.indent, inline, started, gap, inside, linePipe, pipe, lines,
            end: known ?? end, next: base + at, pending: after ? "" : pending, bold, level: cache.level, after } };
}
function scanJSON(state, text, space) {
    let { depth, string, escaped, complete, failed } = state;
    for (let i = 0; i < text.length && !failed; i++) {
        const ch = text.charCodeAt(i);
        if (string) {
            if (escaped)
                escaped = false;
            else if (ch === 92)
                escaped = true;
            else if (ch === 34)
                string = false;
        }
        else if (ch === 32 || ch === 10 || ch === 13 || ch === 9)
            continue;
        else if (complete || (depth === 0 && ch !== 123 && ch !== 91))
            failed = !space.test(text[i]);
        else if (ch === 34)
            string = true;
        else if (ch === 123 || ch === 91)
            depth++;
        else if (ch === 125 || ch === 93)
            complete = --depth === 0;
    }
    return { depth, string, escaped, complete, failed };
}
const jsonSpace = (tag) => (tag === "chart" ? /[ \t\r\n]/ : /\s/);
function modeOf(tag, text) {
    if (tag !== "insights")
        return tag === "chart" ? "json" : "lines";
    const first = text.trimStart()[0];
    return first === undefined ? undefined : first === "[" || first === "{" ? "json" : "lines";
}
function readEntry(tag, line, g, accept) {
    if (tag === "context") {
        const id = withoutBullet(line);
        if (!id && g.document)
            return undefined;
        return accept(id) ? id : null;
    }
    if (!line.trim())
        return undefined;
    return tag === "options" ? parseOptionLine(line.trim()) : tag === "tools" ? parseToolLine(line.trim()) : parseInsightLine(line);
}
function addEntry(tag, line, g, accept, entries, to) {
    const entry = readEntry(tag, line, g, accept);
    if (entry === undefined)
        return;
    if (entry === null) {
        if (tag === "context")
            to.withheld++;
        else
            to.dropped++;
    }
    else if (tag === "options" && entry.recommended) {
        entries.push(to.recommended ? unrecommended(entry) : entry);
        to.recommended = true;
    }
    else
        entries.push(entry);
}
function extendFence(cache, input, update) {
    const { g } = update;
    const { fence, next: base } = cache;
    const { width } = fence;
    const text = cache.pending + input;
    update.copied += text.length;
    let { inside, lines, gap } = cache;
    const mode = cache.data && (cache.data.mode ?? modeOf(fence.tag, text));
    let at = 0;
    let newline = -1;
    let closer;
    for (;;) {
        newline = text.indexOf("\n", at);
        const complete = newline >= 0;
        const stop = complete ? newline : text.length;
        if (!inside) {
            let first = at;
            while (first < stop && (text.charCodeAt(first) === 32 || text.charCodeAt(first) === 9))
                first++;
            const code = text.charCodeAt(first);
            if (first === stop || code < 33 || code === 96 || code === 36 || code === 92 || code > 127) {
                const raw = text.slice(at, complete && text.charCodeAt(stop - 1) === 13 ? Math.max(at, stop - 1) : stop);
                const line = raw.trim();
                if (closes(fence, raw, g)) {
                    closer = raw;
                    break;
                }
                if (!complete && (width ? /^`*$/ : /^[$\\]?$/).test(line))
                    break;
            }
            if (!complete && mode === "lines")
                break;
        }
        if (!complete) {
            at = text.endsWith("\r") ? stop - 1 : stop;
            inside = true;
            break;
        }
        inside = false;
        lines++;
        at = newline + 1;
    }
    const closed = closer !== undefined;
    update.work += closed ? at + closer.length : text.length;
    const pending = closed ? "" : text.slice(at);
    let body = text.slice(0, at);
    if (body.includes("\r"))
        body = body.replaceAll("\r\n", "\n");
    let content = cache.text;
    const shown = stripNewlines(body);
    if (shown) {
        content = grow(settled(content), gap + shown, true, update);
        gap = body.slice(shown.length);
    }
    else {
        gap += body;
        if (g.document)
            content = settled(content);
    }
    const rest = closed ? gap.slice(0, -1) : gap + pending;
    let block = null;
    let data = cache.data;
    let dropped = 0;
    let readable = true;
    if (data) {
        data = { ...data, mode };
        const read = readData(data, cache, body, pending, content, closed, update);
        block = read.block;
        dropped = read.dropped;
        readable = fence.tag === "chart" || (g.document && fence.tag !== "context" && (data.solid || !!pending.trim()));
        if (data.count || !g.document || fence.tag === "context") {
            if (data.mode === "lines") {
                content = newText();
                gap = "";
            }
        }
    }
    else if (closed && g.fences) {
        block = ask(update, g, cache.at, lines, newline < 0, () => customFence(g, fence.token, textOf(content) + rest));
    }
    if (!block && readable) {
        const isChart = fence.tag === "chart";
        const loose = isChart || /[^\n]/.test(rest) ? rest : "";
        const value = textOf(content) + loose;
        block = isChart ? { type: "code", lang: "chart", text: value } : { type: "code", text: value, lang: data ? fence.tag : fence.lang };
        if (g.document)
            setParts(block, { list: [], size: 0, tail: [], leads: [leadOf(-1, content, loose)] });
        dropped = 0;
    }
    const line = cache.line + 1 + lines;
    if (block) {
        const stop = base + (closed ? at + closer.length : text.length);
        emitBlock(update, block, cache, stop, line, g.document ? { info: infoFact(fence, block), dropped, ...listFacts(block, cache.indent) } : undefined);
    }
    if (closed && newline >= 0) {
        const start = newline + 1;
        if (update.settle(base + start, line + 1, true))
            return {};
        return { rest: { text: text.slice(start), offset: base + start, line: line + 1 } };
    }
    return { cache: { kind: "fence", at: cache.at, line: cache.line, indent: cache.indent, fence, inside, lines, text: content, gap, data,
            next: base + at, pending: closed ? text.slice(at) : pending } };
}
function readData(data, { at, lines: first, fence: { tag } }, body, pending, content, closed, update) {
    const { g } = update;
    data.solid ||= !!body.trim();
    if (data.mode === "json") {
        data.json = scanJSON(data.json, body, jsonSpace(tag));
        if (!data.json.complete || data.json.failed)
            return { block: null, dropped: 0 };
        if (data.read === undefined) {
            const source = textOf(content);
            data.read = tag === "chart" ? readChart(source, g) : readInsightsJSON(source.trim(), g);
        }
        if (!data.read || scanJSON(data.json, pending, jsonSpace(tag)).failed)
            return { block: null, dropped: 0 };
        return { block: g.ranges ? cloneAnswerBlock(data.read.block) : data.read.block, dropped: data.read.dropped };
    }
    const entries = [];
    const lines = body.split("\n");
    const last = lines.length - 1;
    const accept = (i) => (id) => ask(update, g, at, first + i, i === last, () => g.accept(id), id);
    for (let i = 0; i < last; i++)
        addEntry(tag, lines[i], g, accept(i), entries, data);
    const unfinished = [];
    const look = { recommended: data.recommended, dropped: data.dropped, withheld: data.withheld };
    if (!closed)
        addEntry(tag, pending, g, accept(last), unfinished, look);
    update.withheld += look.withheld;
    if (!(data.count + entries.length + unfinished.length))
        return { block: null, dropped: 0 };
    let tail = unfinished;
    if (update.final)
        tail = [...entries, ...unfinished];
    else {
        for (const entry of entries)
            freezeTree(entry);
        data.entries.length = data.count;
        for (const entry of entries)
            data.entries.push(entry);
        data.count += entries.length;
    }
    return { block: shareBlock({ type: tag }, { list: data.entries, size: data.count, tail }), dropped: look.dropped };
}
function extend(cache, input, update) {
    const { after } = cache;
    if (after) {
        if (!update.final && !/[\n\r\u2028\u2029]/.test(input) && (cache.kind !== "table" || !input.includes("|"))) {
            const [block] = after.blocks;
            resetLeads(block);
            update.blocks.push(block);
            if (update.g.document)
                update.facts.push(after.facts[0]);
            const next = extend(after.cache, input, update)?.cache;
            if (next) {
                const raw = grow(after.raw, input, false, update);
                return { cache: { ...cache, after: { ...after, cache: next, raw } } };
            }
            update.blocks.length = 0;
            if (update.g.document)
                update.facts.length = 0;
        }
        const pending = textOf(after.raw);
        update.copied += pending.length;
        cache = { ...cache, pending, after: undefined };
    }
    switch (cache.kind) {
        case "table":
        case "list": return extendRows(cache, input, update);
        case "p":
        case "quote":
        case "heading": return extendProse(cache, input, update);
        case "fence": return extendFence(cache, input, update);
    }
}
function readAfter(before, text, offset, line, update) {
    const { blocks, facts, final, g } = update;
    if (!final && blocks.length === 1 && !text.includes("\n")) {
        const opened = openCache(text, offset, line, update);
        const cache = opened && extend(opened.cache, opened.rest, update)?.cache;
        if (cache)
            return { cache, raw: newText(before + text), blocks, facts };
        blocks.length = 1;
        if (g.document)
            facts.length = 1;
    }
    update.copied += text.length;
    readBlocks(text, g, update, offset, line);
}
const HOLD = 1024;
const STARTS = /^(?:•|#{1,3}|\d{1,9}[.)]?|`{1,2}|\$\$?|\\\[?|([-*_])(?: *\1)*|(?:[-*•]|\d{1,9}[.)])\s+\[(?:[ xX]\]?)?|>(?:\s?\[(?:![A-Za-z]*\]?)?)?)$/;
const newHold = (offset) => ({
    width: 0, context: false, math: false, table: false, single: false, pipe: false, header: -1,
    line: offset, text: newText(), long: false, keep: false, released: false, linePipe: false, shown: offset, held: "", half: false,
});
function holdLine(hold, raw) {
    const line = raw.trim();
    if (hold.width) {
        if (closesFence(raw, hold.width, false)) {
            hold.width = 0;
            hold.context = hold.pipe = false;
        }
        return;
    }
    if (hold.math) {
        if (closesFormula(line))
            hold.math = hold.pipe = false;
        return;
    }
    const width = fenceWidth(line, false);
    if (width || opensFormula(line)) {
        hold.width = width;
        hold.math = !width;
        hold.context = width > 0 && readFenceInfo(line, width).tag === "context";
        hold.table = hold.single = false;
        hold.header = -1;
        return;
    }
    const pipe = line.includes("|");
    if (hold.table && pipe)
        return;
    if (!hold.table && hold.pipe && (TABLE_SEP_RE.test(line) || (hold.single && SINGLE_SEP.test(line)))) {
        hold.table = true;
        hold.pipe = false;
        hold.header = -1;
        return;
    }
    hold.table = false;
    hold.pipe = pipe;
    hold.single = singleHeader(line);
    hold.header = pipe && raw.length <= HOLD && line[0] === "|" ? hold.line : -1;
}
function holdEnd(hold, raw, end) {
    if (hold.context)
        return hold.line;
    if (hold.long || raw.length > HOLD)
        return end;
    const line = raw.trim();
    if (hold.width)
        return /^`*$/.test(line) ? hold.line : end;
    if (hold.math)
        return /^(?:\$\$?|\\\]?)?$/.test(line) ? hold.line : end;
    if (fenceWidth(line, false))
        return hold.line;
    if (hold.table)
        return line.includes("|") ? end : hold.line;
    if (hold.pipe && /^[|:\- \t]*$/.test(line))
        return hold.header >= 0 ? hold.header : hold.line;
    return !line || line[0] === "|" || STARTS.test(line) ? hold.line : end;
}
function canDropHold(hold, raw) {
    const line = raw.trim();
    if (!line)
        return false;
    if (hold.width)
        return !ONLY_TICKS.test(line);
    if (hold.math)
        return !closesFormula(line) && line !== "$" && line !== "\\";
    const first = line.charCodeAt(0);
    if (first === 96 && (line.length < 3 ? ONLY_TICKS.test(line) : fenceWidth(line, false) > 0))
        return false;
    if ((first === 36 || first === 92) && (line === "$" || line === "\\" || opensFormula(line)))
        return false;
    if (hold.table && line.includes("|"))
        return true;
    if (!hold.table && hold.pipe && /^[|:\-\s]*$/.test(line))
        return false;
    if (first === 124) {
        const next = nextDelimiter(line, "|", 1);
        if (next < 0 || next === line.length - 1)
            return false;
    }
    return true;
}
function advanceHold(before, input, half, counter) {
    const hold = { ...before, half };
    const total = hold.shown + hold.held.length + input.length;
    for (let at = 0;;) {
        const newline = input.indexOf("\n", at);
        const piece = input.slice(at, newline < 0 ? input.length : newline);
        if (hold.long)
            hold.linePipe ||= piece.includes("|");
        else
            hold.text = grow(hold.text, piece, false, counter);
        if (newline < 0)
            break;
        if (hold.long) {
            if (!hold.width && !hold.math && !(hold.table && hold.linePipe)) {
                hold.table = false;
                hold.single = false;
                hold.pipe = hold.linePipe;
                hold.header = -1;
            }
        }
        else {
            const raw = textOf(hold.text);
            if (counter)
                counter.copied += raw.length;
            holdLine(hold, raw);
        }
        at = newline + 1;
        hold.line = total - input.length + at;
        hold.text = newText();
        hold.long = hold.keep = hold.released = hold.linePipe = false;
    }
    if (!hold.long && !hold.keep && hold.text.length > HOLD) {
        const raw = textOf(hold.text);
        if (counter)
            counter.copied += raw.length;
        if (canDropHold(hold, raw)) {
            hold.long = true;
            hold.linePipe = raw.includes("|");
            hold.text = newText();
        }
        else
            hold.keep = true;
    }
    const waits = !half && (input || hold.held).endsWith("\r");
    const limit = waits ? total - 1 : total;
    let end;
    if (hold.context)
        end = hold.line;
    else if (hold.released || hold.long || hold.text.length - (waits ? 1 : 0) > HOLD)
        end = limit;
    else {
        const raw = textOf(hold.text);
        if (counter)
            counter.copied += raw.length;
        end = holdEnd(hold, waits ? raw.slice(0, -1) : raw, limit);
        if (end > hold.line)
            hold.released = true;
    }
    const held = hold.held ? hold.held + input : input;
    const count = end - hold.shown;
    const visible = count === held.length ? held : held.slice(0, count);
    hold.held = count === held.length ? "" : held.slice(count);
    if (counter && (hold.held || count !== input.length))
        counter.copied += held.length;
    hold.shown = end;
    return { hold, visible };
}
const holdAt = (from, text, offset) => offset > from.offset ? { hold: advanceHold(from.hold, text.slice(from.offset, offset), false).hold, offset } : from;
const sameHold = (a, b) => a.width === b.width && a.context === b.context && a.math === b.math && a.table === b.table &&
    (a.width > 0 || a.math || a.table || (a.pipe === b.pipe && a.single === b.single && a.header < 0 === b.header < 0));
export const newState = (g) => ({
    all: newText(), hold: provisional(g) ? newHold(0) : undefined, start: 0, line: 1, region: "", cache: undefined,
    count: 0, v1: { count: 0, end: 0 }, boundaries: { offsets: [], counts: [], withheld: [], size: 0 }, withheld: 0, openWithheld: 0,
    verdict: undefined, spaces: "", open: undefined,
});
const SMALL = 512;
const position = (text, at, line) => ({ at, line, indent: indentOf(lineAt(text, 0)), next: at, pending: "" });
function openCache(text, offset, line, update, left = false) {
    const { g } = update;
    if (!left && text.length < SMALL && !text.includes("```"))
        return;
    const newline = text.indexOf("\n");
    const complete = newline >= 0;
    const first = lineAt(text, 0).trim();
    if (!first)
        return;
    const fence = opening(first, complete, g);
    if (fence) {
        if (!complete)
            return;
        if (!left && text.length < SMALL && fence.tag !== "context")
            return;
        const data = { mode: undefined, solid: false, json: { depth: 0, string: false, escaped: false, complete: false, failed: false },
            read: undefined, entries: [], count: 0, recommended: false, dropped: 0, withheld: 0 };
        return {
            cache: { ...position(text, offset, line), next: offset + newline + 1, kind: "fence", fence, inside: false, lines: 0,
                text: newText(), gap: "", data: isBuiltIn(fence.tag) ? data : undefined },
            rest: text.slice(newline + 1),
        };
    }
    if (text.length < SMALL)
        return;
    const rows = (kind, ordered, header, start) => ({
        cache: { ...position(text, offset, line), next: offset + start, kind, ordered, header, values: [], marks: [], count: 0,
            end: offset + start - (text.charCodeAt(start - 2) === 13 ? 2 : 1) },
        rest: text.slice(start),
    });
    if (complete && first.includes("|")) {
        const end = text.indexOf("\n", newline + 1);
        if (tableStart(first, lineAt(text, newline + 1).trim(), g)) {
            if (end < 0)
                return;
            update.work += end + 1;
            const header = parseTableRow(first, false, g);
            freezeTree(header);
            return rows("table", false, header, end + 1);
        }
    }
    const quote = QUOTE_RE.test(first);
    const level = complete ? 0 : atxLevel(first);
    let bold;
    if (!quote && !level) {
        if (isDivider(first))
            return;
        const marker = itemMarker(first);
        if (marker)
            return rows("list", isOrdered(marker), [], 0);
        if (startsBlock(first, complete, g))
            return;
        if (first.startsWith("**")) {
            const start = text.indexOf("**");
            const star = boldStar(text.slice(start), g);
            if (star < 0 && (complete || first.length > 2))
                bold = "paragraph";
            else if (star < 0 || (star > 2 && /^\*?:?\s*$/.test(lineAt(text, start + star + 1))))
                return;
        }
        else if (/^#{1,3}$/.test(first)) {
            const next = lineAt(text, newline + 1).trim();
            const ends = text.indexOf("\n", newline + 1) >= 0;
            const rest = text.slice(newline + 1);
            if (!complete || !next || startsBlock(next, ends, g) || (!ends && isUndecided(next, false, g)) || next.includes("|") || BREAK.test(rest))
                return;
            update.work += newline + 1;
            return {
                cache: { ...position(text, offset, line), next: offset + newline + 1, kind: "p", level: first.length,
                    inline: newInline(), started: false, gap: "", inside: false, linePipe: false, pipe: false, lines: 1, end: offset },
                rest,
            };
        }
        else if (!complete && isUndecided(first, false, g))
            return;
    }
    const rest = level ? text.trimStart().slice(level).trimStart() : text;
    const prefix = text.length - rest.length;
    update.work += prefix;
    return {
        cache: { ...position(text, offset, line), next: offset + prefix, kind: level ? "heading" : quote ? "quote" : "p",
            level, bold, inline: newInline(), started: false, gap: "", inside: !!level, linePipe: false, pipe: false, lines: 0, end: offset },
        rest,
    };
}
function isTrailingSpace(text, mark) {
    if (!text)
        return true;
    if (text.length === 1) {
        const code = text.charCodeAt(0);
        if (code <= 32)
            return code !== 10 && (code === 32 || code === 9 || code === 11 || code === 12 || code === 13);
        if (code < 128)
            return mark !== "" && text === mark;
        return !text.trim();
    }
    if (text.includes("\n"))
        return false;
    if (!mark)
        return !text.trim();
    const last = text.lastIndexOf(mark);
    if (last < 0)
        return !text.trim();
    for (let i = 0; i < last; i++)
        if (text[i] !== " " && text[i] !== mark)
            return false;
    return !text.slice(last + 1).trim();
}
function dividerMark(region, blocks) {
    if (!region || blocks.at(-1)?.type !== "divider")
        return "";
    const trimmed = region.trimEnd();
    return /[^\S ]/.test(region.slice(trimmed.length)) ? "" : trimmed.at(-1);
}
export function advance(state, input, g, half = false, final = false, stop) {
    let hold = state.hold;
    let visible = input;
    let holdCopied = 0;
    if (hold) {
        if (final) {
            visible = hold.held + input;
            if (hold.held)
                holdCopied += visible.length;
        }
        else {
            const counter = { copied: 0 };
            ({ hold, visible } = advanceHold(hold, input, half, counter));
            holdCopied = counter.copied;
        }
    }
    if (state.open && !final && isTrailingSpace(visible, state.open.mark) &&
        state.open.g.streaming === g.streaming && state.open.g.legacyFences === g.legacyFences &&
        state.open.g.extended === g.extended && state.open.g.document === g.document) {
        const { blocks, facts } = state.open;
        for (const block of blocks)
            resetLeads(block);
        const counter = { copied: 0 };
        const all = grow(state.all, input, false, counter);
        return {
            blocks, facts, withheld: state.withheld + state.openWithheld, finals: 0, work: input.length, copied: holdCopied + counter.copied, stopped: false,
            state: {
                ...state, all, hold, spaces: state.spaces ? state.spaces + visible : visible,
                open: state.open.mark && /[^\S ]/.test(visible) ? { ...state.open, mark: "" } : state.open,
            },
        };
    }
    if (state.spaces)
        visible = state.spaces + visible;
    const { offsets, counts, withheld: rejected, size } = state.boundaries;
    if (offsets.length > size)
        offsets.length = counts.length = rejected.length = size;
    const update = new Update(state, g, final, stop);
    update.copied += holdCopied;
    if (hold && visible)
        update.copied += visible.length;
    let open;
    const { cache } = state;
    const next = cache && extend(cache, visible, update);
    if (next)
        open = next.cache ? next : follow(next, update);
    else {
        const pendingLength = cache
            ? cache.after ? cache.after.raw.length
                : (cache.kind === "table" || cache.kind === "list") && cache.row ? cache.row.raw.length
                    : cache.pending.length
            : 0;
        const text = cache ? textOf(state.all).slice(state.start, cache.next + pendingLength) + visible : state.region + visible;
        if (text) {
            update.copied += text.length;
            open = readRegion(text, state.start, state.line, update);
        }
    }
    const { blocks, facts, finals, withheld, finalWithheld } = update;
    const all = grow(state.all, input, false, update);
    const openBlocks = finals ? blocks.slice(finals) : blocks;
    return {
        blocks, facts, withheld: state.withheld + withheld, finals, work: update.work, copied: update.copied, stopped: update.stopped,
        state: {
            all, hold, start: update.start, line: update.line, region: open?.region ?? "", cache: open?.cache,
            count: state.count + finals, v1: update.v1,
            boundaries: offsets.length === size ? state.boundaries : { offsets, counts, withheld: rejected, size: offsets.length },
            withheld: state.withheld + finalWithheld, openWithheld: withheld - finalWithheld,
            verdict: update.verdict && update.verdict.at >= update.start ? update.verdict : undefined, spaces: "",
            open: final || g.ranges || update.fenced || open?.cache?.kind === "fence" ? undefined
                : { blocks: openBlocks, facts: finals ? facts.slice(finals) : facts, withheld: 0, g,
                    mark: dividerMark(open?.region, openBlocks) },
        },
    };
}
function readRegion(text, offset, line, update) {
    const opened = openCache(text, offset, line, update);
    const next = opened && extend(opened.cache, opened.rest, update);
    return next ? follow(next, update) : readRest(text, offset, line, update, true);
}
function follow({ cache, rest, region }, update) {
    if (cache)
        return { cache };
    if (update.stopped)
        return {};
    if (rest)
        return readRest(rest.text, rest.offset, rest.line, update, false);
    return keepRegion(region, update, false);
}
function readRest(text, offset, line, update, tried) {
    readBlocks(text, update.g, update, offset, line);
    update.work += text.length;
    update.copied += text.length;
    return update.stopped ? {} : keepRegion(text.slice(update.start - offset), update, tried && update.start === offset);
}
function keepRegion(region, update, tried) {
    if (update.left) {
        const { cache, rest } = openCache(region, update.start, update.line, update, true);
        return { cache: extend(cache, rest, update).cache };
    }
    const opened = update.final || tried || region.length < SMALL ? undefined : openCache(region, update.start, update.line, update);
    if (!opened)
        return { region };
    const { finals, withheld } = update;
    const blocks = update.blocks.splice(finals);
    const facts = update.facts.splice(finals);
    update.withheld = update.finalWithheld;
    const cache = extend(opened.cache, opened.rest, update)?.cache;
    if (cache)
        return { cache };
    update.blocks.length = finals;
    update.blocks.push(...blocks);
    if (facts.length)
        update.facts.length = finals;
    update.facts.push(...facts);
    update.withheld = withheld;
    return { region };
}
export function continuation(state, text) {
    const { head, small, length } = state.all;
    if (text.length < length || text.slice(0, head.length) !== head || text.slice(head.length, length) !== small)
        return undefined;
    return detach(text.slice(length));
}
function samePrefix(a, b) {
    const length = Math.min(a.length, b.length);
    let i = 0;
    while (i + LEAF <= length && a.slice(i, i + LEAF) === b.slice(i, i + LEAF))
        i += LEAF;
    while (i < length && a.charCodeAt(i) === b.charCodeAt(i))
        i++;
    return i;
}
function sameSuffix(a, b, prefix) {
    const length = Math.min(a.length, b.length) - prefix;
    let i = 0;
    while (i + LEAF <= length && a.slice(a.length - i - LEAF, a.length - i) === b.slice(b.length - i - LEAF, b.length - i))
        i += LEAF;
    while (i < length && a.charCodeAt(a.length - i - 1) === b.charCodeAt(b.length - i - 1))
        i++;
    return i;
}
export function rewrite(old, text, g, half = false) {
    const before = textOf(old.all);
    const prefix = samePrefix(before, text);
    const suffix = sameSuffix(before, text, prefix);
    const { offsets, counts, withheld, size } = old.boundaries;
    const isProved = (i) => {
        if (offsets[i] > prefix)
            return false;
        if (counts[i] % 2)
            return true;
        const first = before.indexOf("\n", offsets[i]);
        const pipe = before.indexOf("|", offsets[i]);
        const end = first >= 0 && pipe >= 0 && pipe < first ? before.indexOf("\n", first + 1) : first;
        return end >= 0 && end < prefix;
    };
    let known = size;
    while (known && !isProved(known - 1))
        known--;
    let lastV1 = known;
    while (lastV1 && counts[lastV1 - 1] % 2 === 0)
        lastV1--;
    const start = offsets[known - 1] ?? 0;
    const kept = (counts[known - 1] ?? 0) >> 1;
    let line = 1;
    if (g.ranges)
        for (let i = text.indexOf("\n"); i >= 0 && i < start; i = text.indexOf("\n", i + 1))
            line++;
    let newHeld = old.hold && holdAt({ hold: newHold(0), offset: 0 }, text, start);
    let oldHeld = newHeld;
    let state = {
        ...newState(g), all: newText(text.slice(0, start)), hold: newHeld && { ...newHeld.hold, shown: start, held: "" }, start, line, count: kept,
        v1: lastV1 ? { count: counts[lastV1 - 1] >> 1, end: offsets[lastV1 - 1] } : { count: 0, end: 0 },
        boundaries: { offsets: offsets.slice(0, known), counts: counts.slice(0, known), withheld: withheld.slice(0, known), size: known },
        withheld: withheld[known - 1] ?? 0,
    };
    const shift = text.length - before.length;
    const isOtherEnd = !!old.hold && old.hold.half !== half && text.endsWith("\r");
    let resume = -1;
    const isOld = (offset) => {
        const was = offset - shift;
        if (g.ranges || isOtherEnd || offset < text.length - suffix || was < 0)
            return false;
        let low = 0;
        let high = size;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (offsets[middle] < was)
                low = middle + 1;
            else
                high = middle;
        }
        if (was !== 0 && (low === size || offsets[low] !== was))
            return false;
        if (newHeld && oldHeld) {
            newHeld = holdAt(newHeld, text, text.indexOf("\n", offset) + 1 || offset);
            oldHeld = holdAt(oldHeld, before, before.indexOf("\n", was) + 1 || was);
            if (!sameHold(newHeld.hold, oldHeld.hold))
                return false;
        }
        resume = was === 0 ? 0 : low + 1;
        return true;
    };
    const out = reading();
    let finals = 0;
    let work = 0;
    let window = LEAF;
    let tail = reading();
    for (let from = start; !isOld(state.start) && from < text.length; window *= 4) {
        let to = Math.max(from, text.length - suffix) + window;
        const newline = to < text.length ? text.indexOf("\n", to) : -1;
        to = newline < 0 ? text.length : newline + 1;
        const step = advance(state, detach(text.slice(from, to)), g, half && to === text.length, false, isOld);
        for (let i = 0; i < step.finals; i++)
            out.blocks.push(step.blocks[i]);
        if (g.document)
            for (let i = 0; i < step.finals; i++)
                out.facts.push(step.facts[i]);
        finals += step.finals;
        work += step.work;
        state = step.state;
        from = to;
        tail = { blocks: step.blocks.slice(step.finals), facts: step.facts.slice(step.finals), withheld: 0 };
        if (step.stopped)
            break;
    }
    if (resume < 0) {
        for (const block of tail.blocks)
            out.blocks.push(block);
        for (const facts of tail.facts)
            out.facts.push(facts);
        return { ...out, withheld: state.withheld + state.openWithheld, state: { ...state, all: newText(text) }, kept, finals, resume: -1, prefix, work };
    }
    const oldCount = resume ? counts[resume - 1] >> 1 : 0;
    const moved = state.count - oldCount;
    const rejected = g.document ? state.withheld - (resume ? withheld[resume - 1] : 0) : 0;
    const next = state.boundaries;
    for (let i = resume; i < size; i++) {
        next.offsets.push(offsets[i] + shift);
        next.counts.push(counts[i] + moved * 2);
        if (g.document)
            next.withheld.push(withheld[i] + rejected);
    }
    const { cache, hold } = old;
    return {
        ...out, kept, finals, resume: oldCount, prefix, work, withheld: old.withheld + old.openWithheld + rejected,
        state: {
            all: newText(text), start: old.start + shift, line: old.line, region: old.region,
            cache: cache && { ...cache, ...(cache.after ? { pending: textOf(cache.after.raw), after: undefined } : {}), at: cache.at + shift, next: cache.next + shift, ...("end" in cache ? { end: cache.end + shift } : {}) },
            hold: hold && { ...hold, line: hold.line + shift, shown: hold.shown + shift, header: hold.header < 0 ? -1 : hold.header + shift },
            count: old.count + moved, v1: old.v1.end > (resume ? offsets[resume - 1] : 0) ? { count: old.v1.count + moved, end: old.v1.end + shift } : state.v1,
            boundaries: { ...next, size: next.offsets.length }, withheld: old.withheld + rejected, openWithheld: old.openWithheld,
            verdict: undefined, spaces: old.spaces, open: undefined,
        },
    };
}
