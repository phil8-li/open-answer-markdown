import { BREAK, MAX_KIND_DEPTH, blockFields, chartKind, destination, escapedDelimiter, fieldCopies, formulaCloser, isBoldLine, isBuiltIn, isFormulaLine, isRecord, nextDelimiter, sameTree, splitsSurrogatePair, } from "./answer-shape.js";
import { validateAnswerBlocks } from "./schema.js";
import { parseAnswerChart } from "./answer-chart.js";
export const isAnswerContextReference = (id) => /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id);
export const newGrammar = (options, document = false) => ({
    streaming: !!options.streaming,
    ranges: !!options.includeRanges,
    legacyFences: !!options.legacyFences,
    extended: !!options.extendedMarkdown && !options.legacyFences,
    accept: options.acceptReference ?? isAnswerContextReference,
    fences: options.customFences,
    document,
});
const isHealSpace = (char) => char !== undefined && /\s/.test(char);
function isHealWord(text, at) {
    if (at === 0)
        return false;
    return /^[\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d*]/u.test(text.slice(at - (splitsSurrogatePair(text, at - 1) ? 2 : 1), at));
}
const isTriple = (text, at) => /^\*{3}(?![\s*])/.test(text.slice(at, at + 4));
function styled(run, width) {
    if (width > 1)
        run.bold = true;
    if (width !== 2)
        run.italic = true;
    return run;
}
function healOpener(tail, g) {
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
        const width = next !== "*" ? 1 : g.extended && isTriple(tail, i) ? 3 : 2;
        if (!isHealSpace(tail[i + width]) && (width > 1 || !isHealWord(tail, i)))
            style = { at: i, end: i + width, width };
    }
    return code >= 0 && (!style || code < style.at) ? { at: code, end: code + 1, width: 0 } : style;
}
function linkRun(label, href = label) {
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
const BREAK_ADDRESS = /[\p{White_Space}\p{Cc}，。；：！？、（）「」]/u;
const MARK = /[*`[\\<^{|\xad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
function inAddress(active, text) {
    const tail = text.split(BREAK_ADDRESS).at(-1);
    return (active && tail === text) || SCHEME.test(tail);
}
const SCHEME = /(?<!\w|\]\()https?:\/\//i;
const HOST = /https?:\/\/[a-z\d][a-z\d.-]*(?::\d+)?/iy;
function scanInline(text, g, runs, options = {}) {
    const { protectedSpans, stopAtFormula, decided, links, openers, final, next: formulaAfter } = options;
    let last = links && g.skip ? g.skip : 0;
    let next = 0;
    const keep = [];
    let other;
    if (g.extended && (g.skip || (text.includes("](") && (decided || text.indexOf("[") !== text.lastIndexOf("["))))) {
        other = decided && { ...decided, spans: [], open: text.length, healed: [], guard: decided.guard && new Set() };
        scanInline(text, { ...g, extended: false }, undefined, { links: keep, final, next: formulaAfter, decided: other });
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
    function addressAt(at, close = -1, width = 0) {
        HOST.lastIndex = at;
        if (!HOST.test(text))
            return;
        let stop = HOST.lastIndex;
        const path = /[/?#]/.test(text[stop]);
        let extra = 0;
        let end = stop;
        while (text[end - 1] === ".")
            end--;
        while (stop < text.length && !BREAK_ADDRESS.test(text[stop])) {
            if (stop === close) {
                stop = Math.min(stop + width, text.length);
                continue;
            }
            const ch = text[stop++];
            if (/[.,;:!?'"’”>\]}]/.test(ch) || (ch === ")" && ++extra > 0))
                continue;
            if (!path || (close >= 0 && stop > close) || MARK.test(ch) || (g.document && close < 0 && text.startsWith("$$", stop - 1)))
                return;
            if (ch === "(")
                extra--;
            end = stop;
        }
        if ((!path && /[（「]/.test(text[stop])) || close >= stop || (path && /["’”>\]}]/.test(text.slice(HOST.lastIndex, end))))
            return;
        address = stop === text.length;
        return !final && address ? -1 : end;
    }
    let quiet = 0;
    let address = false;
    let inside = !!g.inside;
    let healFrom = -1;
    const missing = new Set();
    for (let i = Math.max(0, last); i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (inside && BREAK_ADDRESS.test(text[i]))
            inside = false;
        const isH = g.extended && !inside && (ch | 32) === 104 && SCHEME.test(text.slice(Math.max(0, i - 2), i + 8));
        if (ch !== 96 && ch !== 91 && ch !== 42 && !(g.document && (ch === 36 || ch === 92)) && !isH)
            continue;
        if (ch !== 92 && !isH && escapedDelimiter(text, i))
            continue;
        let end = -1;
        let width = 1;
        let link = -1;
        let open = false;
        let heals = false;
        let formula = false;
        let skip = 0;
        if (isH) {
            inside = true;
            const found = quiet ? undefined : addressAt(i);
            if (!found)
                continue;
            open = found < 0;
            skip = text.length;
            end = found;
            width = 0;
        }
        else if (ch === 96) {
            end = nextDelimiter(text, "`", i + 1);
            open = end < 0;
            heals = end === i + 1;
        }
        else if (ch === 91) {
            end = linkEnd(i);
            open = end === text.length;
        }
        else if (ch === 42) {
            if (text[i + 1] === "*") {
                width = (g.extended || links) && isTriple(text, i) && (i === last || (i && (text[i - 1] !== "*" || escapedDelimiter(text, i - 1)))) ? 3 : 2;
            }
            for (;; width--) {
                const body = i + width;
                link = g.extended && text[body] === "[" ? linkEnd(body) : -1;
                const from = link >= 0 && link < text.length ? link + 1 : body;
                if (width > 1 || (body < text.length && !/\s/.test(text[body])))
                    end = nextDelimiter(text, "*", from);
                if (width === 1)
                    open = end < 0 && !/^\s/.test(text.slice(body, body + 1));
                else if (width === 2) {
                    open = end < 0 || (end > body && end + 1 === text.length);
                    heals = !open && (end === body || text[end + 1] !== "*");
                }
                else {
                    const isPart = end >= 0 && !text.startsWith("***", end);
                    if (isPart && (final || formulaAfter || !/^\*\*?$/.test(text.slice(end))))
                        continue;
                    open = end < 0 || (isPart && !!decided);
                }
                break;
            }
        }
        else {
            const closer = formulaCloser(text, i);
            if (!closer) {
                if (i + 1 === text.length)
                    open = true;
                if (!open) {
                    if (ch === 92 && text[i + 1] === "\\")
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
                        return { last, italicAt, formulaAt: i, quiet, address };
                    open = true;
                }
                else if (end === i + 2)
                    end = -1;
            }
        }
        if (open || heals)
            end = -1;
        while (keep[next] <= i)
            next++;
        if (keep[next] < end && !(keep[next] === i + width && link === end - 1)) {
            end = -1;
            heals = true;
        }
        if (end < 0) {
            if (open && openers) {
                const kind = formula ? text.slice(i, i + 2) : text[i];
                if (!openers.has(kind))
                    openers.set(kind, i);
            }
            if (ch === 92 || (decided && open && !isH))
                skip = width - 1;
            if (open && (decided ? decided.heals : !final)) {
                quiet ||= ch === 96 || ch === 91 || (ch === 42 && (width > 1 ? !isHealSpace(text[i + width]) : i === last || !isHealWord(text, i))) ? i + 1 : 0;
            }
            if (decided) {
                if (open) {
                    const guard = ch === 91 ? "]" : ch === 96 || ch === 42 ? text[i] : "";
                    if (!decided.guard || (last && !decided.passes) || !guard || (!decided.guard.has(guard) && decided.source.includes(guard, ch === 91 ? 0 : i + width))) {
                        decided.open = i;
                        break;
                    }
                    decided.guard.add(guard);
                }
                if (ch === 91 && !open)
                    decided.healed.push({ start: i, end: bracket + 1 });
                if ((heals || open) && healFrom < 0)
                    healFrom = Math.max(last, i - 2);
            }
            i += skip;
            continue;
        }
        const styledAddress = ch === 42 && g.extended && !inside ? addressAt(i + width, end, width) : undefined;
        if (styledAddress === -1 && decided) {
            decided.open = i;
            break;
        }
        const label = ch === 91 || link === end - 1;
        const body = text.slice(i + width + (label && ch === 42 ? 1 : 0), label ? bracket : end);
        if (g.extended && !isH)
            inside = inAddress(inside, body);
        if (links && ch === 91)
            links.push(i);
        if (protectedSpans && (ch === 96 || formula))
            protectedSpans.push({ start: i, end: end + width });
        if (runs) {
            if (i > last)
                runs.push({ text: text.slice(last, i) });
            if (isH)
                runs.push(linkRun(body));
            else if (label) {
                const run = linkRun(body, text.slice(bracket + 2, ch === 91 ? end : link));
                runs.push(ch === 42 ? styled(run, width) : run);
            }
            else if (formula) {
                const run = { text: text.slice(i, end + 2) };
                formulas.add(run);
                runs.push(run);
            }
            else {
                runs.push(ch === 96 ? { text: body, code: true }
                    : styled(styledAddress === end ? linkRun(body) : { text: body }, width));
            }
        }
        if (decided) {
            if (link === text.length) {
                if (decided.guard && !decided.source.includes("]"))
                    decided.guard.add("]");
                else
                    decided.healed.push({ start: i, end: Infinity });
            }
            if (healFrom >= 0)
                decided.healed.push({ start: healFrom, end: end + width });
            healFrom = -1;
            decided.spans.push({ start: i, end: end + width });
        }
        italicAt = ch === 42 && width === 1 ? i : -1;
        quiet = 0;
        last = Math.min(end + width, text.length);
        i = last - 1;
    }
    if (decided) {
        if (healFrom >= 0)
            decided.healed.push({ start: healFrom, end: Infinity });
        if (other) {
            decided.open = Math.min(decided.open, other.open);
            decided.others = other.spans;
            for (const mark of other.guard ?? [])
                decided.guard.add(mark);
        }
    }
    return { last, italicAt, formulaAt: -1, quiet, address };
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
function visibleText(source, g) {
    const visible = beforePendingDestination(source, g);
    return { visible, formulaAt: g.document && /\$\$|\\[([]/.test(visible) ? scanInline(visible, g, undefined, { stopAtFormula: true }).formulaAt : -1 };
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
const MARKER = /[`*\[]|:\/\//;
const MATH_MARKER = /[`*\[$\\]|:\/\//;
const newEnd = () => ({ endsOpen: false, starts: [], hasSpan: false, quiet: 0, address: false });
export function sameInline(source, runs) {
    return sameTree(parseInlineRuns(source, false, newGrammar({ extendedMarkdown: true }, true)), runs);
}
function parseInlineRuns(source, streaming, g, hasPrefix = false, end = newEnd()) {
    if (!(g.document ? MATH_MARKER : MARKER).test(source))
        return [{ text: source }];
    const runs = [];
    if (!streaming) {
        const { last, address } = scanInline(source, g, runs, { final: true });
        if (last < source.length) {
            runs.push({ text: source.slice(last) });
            end.endsOpen = !address;
        }
        return runs.length || hasPrefix ? runs : [{ text: source }];
    }
    const { visible, formulaAt } = visibleText(source, g);
    const text = formulaAt < 0 ? visible : visible.slice(0, formulaAt);
    end.endsOpen = text.length === source.length;
    if (formulaAt < 0 && !end.endsOpen)
        end.cut = text.length;
    healInline(text, g, runs, visible[text.length], end);
    if (formulaAt >= 0) {
        end.endsOpen = true;
        end.starts[runs.length] = formulaAt;
        const raw = { text: source.slice(formulaAt) };
        formulas.add(raw);
        runs.push(raw);
    }
    return runs.length || hasPrefix ? runs : [{ text: "" }];
}
function healInline(text, g, runs, next, end) {
    const { last, italicAt, quiet, address } = scanInline(text, g, runs, { next });
    end.hasSpan = last > 0;
    end.quiet = quiet;
    end.address = !next && address;
    if (last === text.length) {
        end.endsOpen = false;
        const before = runs.at(-2);
        if (next || !before || !isPlain(before) || !before.text.endsWith("*"))
            return;
        const span = runs.at(-1);
        if (italicAt > 0 && !escapedDelimiter(text, italicAt - 1)) {
            delete span.italic;
            span.bold = true;
            before.text = before.text.slice(0, -1);
        }
        else if (g.extended && (span.link || span.ref) && !span.bold && !span.italic) {
            const opener = healOpener(before.text, g);
            if (opener?.width && opener.end === before.text.length) {
                styled(span, opener.width);
                before.text = before.text.slice(0, opener.at);
            }
        }
        if (!before.text)
            runs.splice(-2, 1);
        return;
    }
    const tail = text.slice(last);
    const opener = healOpener(tail, g);
    if (!opener || opener.at) {
        end.starts[runs.length] = last;
        runs.push({ text: opener ? pendingLabel(tail.slice(0, opener.at), g) : pendingLabel(tail, g, end) });
    }
    if (!opener)
        return;
    const { width, end: start } = opener;
    end.starts[runs.length] = last + start;
    let stop = tail.length;
    if (width > 1) {
        while (stop > start && tail[stop - 1] === "*" && !escapedDelimiter(tail, stop - 1))
            stop--;
    }
    const body = tail.slice(start, stop);
    if (width ? !body.trim() : !body)
        end.endsOpen = false;
    else
        runs.push(width ? styled({ text: pendingLabel(body, g, end) }, width) : { text: body, code: true });
}
const ATX = /^(#{1,3})\s+(?=\S.*$)/;
const atxLevel = (line) => ATX.exec(line)?.[1].length ?? 0;
function boldStar(line, g) {
    const star = line.indexOf("*", 2);
    if (g.extended && line.startsWith("**[")) {
        const label = nextDelimiter(line, "]", 3);
        const end = label < 0 || label + 1 === line.length ? line.length : label > 3 && line[label + 1] === "(" ? destination(line, label + 2).end : 0;
        if (end + 1 >= line.length && !/^\*\*:?$/.test(line.slice(star)))
            return -1;
        if (end > label + 2 && line[end + 1] === "*")
            return end + 1;
    }
    return star;
}
function boldMark(line, g) {
    if (boldStar(line, g) >= 0)
        return "";
    const star = line.indexOf("*", 2);
    if (star < 0 || star === line.length - 1)
        return "*";
    const label = nextDelimiter(line, "]", 3);
    return label < 0 ? "]" : label === line.length - 1 ? "(" : destination(line, label + 2).end < line.length ? "*" : ")";
}
const isWholeBold = (line, g) => line.startsWith("**") && isBoldLine(line, boldStar(line, g));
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
        const runs = parseInlineRuns(colon ? line.slice(0, -1) : line, streaming && g.extended, g);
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
const isSeparator = (line, canBeSingle) => TABLE_SEP_RE.test(line) || (canBeSingle && SINGLE_SEP.test(line));
const tableStart = (line, sep, g) => isSeparator(sep, g.extended && singleHeader(line));
const DIVIDER_RE = /^ {0,3}([-*_])( *\1){2,}$/;
const QUOTE_RE = /^>\s?(.*)$/;
const isDivider = (line) => DIVIDER_RE.test(line);
const ITEM = /^(?:\d+[.)]|[-*•])\s+(?=\S.*$)/;
const itemMarker = (line) => ITEM.exec(line)?.[0];
const anyMarker = (line, complete, ordered, g) => itemMarker(line) ??
    (g.extended && (complete || !g.streaming) ? (ordered ? /^(?:[-*•]|\d+[.)])$/ : /^(?:[-*•]|0*[01][.)])$/).exec(line)?.[0] : undefined);
const isOrdered = (marker) => /^\d/.test(marker);
const fenceMarks = (line, { legacyFences, extended }) => (legacyFences ? /^```/ : extended ? /^([`~])\1\1+(?!\1|[^]*\1)/ : /^`{3,}(?=[^`]*$)/).exec(line)?.[0] ?? "";
const isOnly = (line, marks) => !line.replaceAll(marks[0], "");
const closesFence = (raw, marks, legacy = false) => raw.trim().startsWith(marks) && (legacy || isOnly(raw.trim(), marks));
const closesFormula = (line) => line === "$$" || line === "\\]";
const closes = ({ marks }, raw, g) => (marks ? closesFence(raw, marks, g.legacyFences) : closesFormula(raw.trim()));
const opensFormula = (line) => line === "$$" || line === "\\[";
const mayBeFormula = (line) => line.startsWith("$$") && [-1, line.length - 2].includes(nextDelimiter(line, "$$", 2));
const isFormula = (line, complete, g) => g.document && (complete || !g.streaming) && isFormulaLine(line);
const startsBlock = (line, complete, g) => !!fenceMarks(line, g) || QUOTE_RE.test(line) || atxLevel(line) > 0 || isDivider(line) || !!itemMarker(line) ||
    (g.document && complete && opensFormula(line)) || isFormula(line, complete, g) || ((complete || !provisional(g)) && isWholeBold(line, g));
const UNDECIDED = /^(?:``?$|~~?$|>|#{1,3}(?:\s|$)|([-*_])(?: *\1)*$|[-*•](?:\s|$)|\d+(?:$|[.)](?:\s|$)))/;
function isUndecided(line, afterPipe, g) {
    if ((afterPipe && /^[|:\-\s]*$/.test(line)) || UNDECIDED.test(line) || fenceMarks(line, g) ||
        (g.document && (/^(?:\$|\\\[?)$/.test(line) || mayBeFormula(line))))
        return true;
    const star = line.startsWith("**") ? boldStar(line, g) : 0;
    return star < 0 || (star > 0 && /^\*(?:\*:?)?$/.test(line.slice(star)));
}
const provisional = (g) => g.document && g.streaming;
function indentOf(raw) {
    let columns = 0;
    for (let i = 0; i < raw.length && !raw[i].trim(); i++)
        columns = raw.charCodeAt(i) === 9 ? (Math.floor(columns / 4) + 1) * 4 : columns + 1;
    return columns;
}
function markOf(raw, marker) {
    const number = /^\d{1,9}(?!\d)/.exec(marker)?.[0];
    const indent = indentOf(raw);
    return Object.freeze(number ? { indent, number: Number(number) } : { indent });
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
    const [first, ...rest] = withoutBullet(line).split("::");
    const tool = first.trim();
    const target = rest.join("::").trim();
    if (!tool)
        return null;
    return target ? { tool, target } : { tool };
}
function parseOptionLine(line) {
    const [first, second = "", ...rest] = withoutBullet(line).split("::");
    const label = first.trim();
    if (!label)
        return null;
    const prompt = second.trim() || label;
    const rationale = rest.join("::").trim();
    return rationale ? { label, prompt, recommended: true, rationale } : { label, prompt };
}
function parseInsightLine(line) {
    const [label, value, ...parts] = withoutBullet(line).split("::").map((part) => part.trim());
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
function parseInsightValue(item) {
    if (!isRecord(item))
        return null;
    const { label, value, description, action } = item;
    if (typeof label !== "string" || !label.trim() || typeof value !== "string" || !value.trim() ||
        (description !== undefined && typeof description !== "string"))
        return null;
    if (action === undefined)
        return newInsight(label, value, description);
    if (!isRecord(action) || typeof action.label !== "string" || typeof action.href !== "string")
        return null;
    return newInsight(label, value, description, { label: action.label, href: action.href });
}
export const wellFormed = (text) => /[\ud800-\udfff]/.test(text)
    ? text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (unit) => (unit.length === 2 ? unit : "\ufffd")) : text;
function wellFormedTree(value) {
    if (typeof value === "string")
        return wellFormed(value);
    if (value && typeof value === "object") {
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
const readJSON = (tag, source, g) => (tag === "chart" ? readChart(source, g) : readInsightsJSON(source.trim(), g));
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
function readFenceInfo(line, marks) {
    const info = line.slice(marks.length).trimStart();
    const token = /^\S*/.exec(info)[0];
    return { marks, info, token, tag: token.toLowerCase(), lang: (marks[0] === "~" ? /^[\w+#.`-]+/ : /^[\w+#.-]+/).exec(token)?.[0] };
}
const FORMULA = { marks: "", info: "", token: "", tag: "", lang: "math" };
function opening(line, complete, g) {
    const marks = fenceMarks(line, g);
    if (marks)
        return readFenceInfo(line, marks);
    if (g.document && complete && opensFormula(line))
        return FORMULA;
}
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
const codeBlock = (text, lang, isChart) => (isChart ? { type: "code", lang, text } : { type: "code", text, lang });
function readFenceBody(fence, body, closed, g, out, at, isLast) {
    const { tag } = fence;
    const isKnown = isBuiltIn(tag);
    const isChart = tag === "chart";
    const source = body.join("\n");
    const counts = { recommended: false, dropped: 0, withheld: 0 };
    let block = null;
    if (!isKnown) {
        if (closed && g.fences)
            block = ask(out, g, at, body.length, isLast, () => customFence(g, fence.token, source));
    }
    else if (modeOf(tag, source) === "json")
        ({ block, dropped: counts.dropped } = readJSON(tag, source, g) ?? { block, dropped: 0 });
    else {
        const entries = [];
        for (let i = 0; i < body.length; i++) {
            const isOpen = isLast && !closed && i === body.length - 1;
            addEntry(tag, body[i], g, (id) => ask(out, g, at, i, isOpen, () => g.accept(id), id), entries, counts);
        }
        if (entries.length)
            block = { type: tag, [childKey({ type: tag })]: entries };
    }
    if (!block) {
        counts.dropped = 0;
        if (!isKnown || isChart || (g.document && tag !== "context" && source.trim())) {
            block = codeBlock(isChart ? source : stripNewlines(source), isKnown ? tag : fence.lang, isChart);
        }
    }
    return { block, dropped: counts.dropped, withheld: counts.withheld };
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
const noValue = () => { throw new TypeError("Cannot copy a block with a missing value"); };
const COPIES = {
    ...fieldCopies((values, copy) => values.map((value) => copy(value ?? noValue()))),
    series: (series) => series.map(({ label, values }) => ({ label, values: [...values] })),
};
export function cloneAnswerBlock(block) {
    const fields = blockFields(block);
    if (!fields)
        return structuredClone(block);
    const from = block;
    const next = {};
    for (const name of fields.known) {
        if (name !== "prompt" || from.prompt !== undefined)
            next[name] = COPIES[name] ? COPIES[name](from[name]) : from[name];
    }
    return next;
}
function freezeTree(value) {
    while (Array.isArray(value) && value.length === 1) {
        Object.freeze(value);
        value = value[0];
    }
    if (value === null || typeof value !== "object")
        return;
    for (const child of Object.values(value))
        freezeTree(child);
    Object.freeze(value);
}
export const reading = () => ({ blocks: [], facts: [], withheld: 0 });
export function readBlocks(text, g, out = reading(), offset = 0, firstLine = 1) {
    const lines = text.split(text.includes("\r") ? /\r?\n/ : "\n");
    let knownLine = 0;
    let knownAt = 0;
    const startOf = (line) => {
        for (; knownLine < line; knownLine++)
            knownAt = text.indexOf("\n", knownAt) + 1;
        return offset + knownAt;
    };
    const lastLine = lines.length - 1;
    const tailLine = g.streaming ? lines.length - (lines[lastLine].trim() ? 1 : 2) : -1;
    const settle = (line, v1) => (out.settle !== undefined && out.settle(startOf(line), firstLine + line, v1));
    const emit = (block, start, end = start, more) => {
        const at = { at: startOf(start), line: firstLine + start, indent: indentOf(lines[start]) };
        emitBlock(g, out, block, at, startOf(end) + lines[end].length, firstLine + end, more);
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
        }, i - items.length, i - 1, g.document ? { indent: 0, marks: ownList(marks) } : undefined);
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
            out.withheld += read.withheld;
            if (read.block)
                emit(read.block, first, closed ? i : lastLine, g.document
                    ? { info: infoFact(fence, read.block), dropped: read.dropped, ...listFacts(read.block, indentOf(lines[first])) } : undefined);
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
        const formula = isFormula(line, complete, g);
        if (formula || isDivider(line)) {
            if (start())
                return out;
            emit(formula ? codeBlock(line.slice(2, -2).trim(), "math", false) : { type: "divider" }, i);
            if (complete && !line.includes("|") && settle(i + 1, true))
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
        const marker = paragraph.length ? itemMarker(line) : anyMarker(line, complete, list?.ordered, g);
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
export function lazyList({ list, size, tail }) {
    let values;
    return () => (values ??= Object.freeze(list.slice(0, size).concat(tail)));
}
const LEAF = 4096;
let flat = 0;
const newText = (value = "") => ({ id: {}, head: value, small: "", length: value.length, from: 0, added: "" });
const textOf = (text) => (text.small ? text.head + text.small : text.head);
const settled = (text) => ({ id: text.id, head: text.head, small: text.small, length: text.length, from: text.length, added: "" });
function grow(text, value, counter, track = false) {
    if (!value)
        return text;
    let { head, small } = text;
    const joined = small + value;
    if (joined.length >= LEAF) {
        flat = joined.charCodeAt(0);
        counter.copied += joined.length;
        head += joined === value ? detach(value) : joined;
        small = "";
    }
    else
        small = joined;
    return { id: text.id, head, small, length: text.length + value.length, from: text.from, added: track ? text.added + value : "" };
}
function detach(value) {
    const copy = " " + value;
    flat = copy.charCodeAt(0);
    return copy.slice(1);
}
const leadOf = (at, { id, length, from, added }, loose) => ({ at, id, length, loose, from, added });
const PARTS = Symbol("parts");
export const knownParts = (target) => target[PARTS];
const setParts = (target, value) => Object.defineProperty(target, PARTS, { value });
export function share(target, key, values) {
    Object.defineProperty(target, key, { enumerable: true, get: lazyList(values) });
    setParts(target, values);
}
const CHILD_KEYS = {
    p: "runs", heading: "runs", quote: "runs", table: "rows", list: "items", insights: "items", tools: "items", options: "options", context: "refs",
};
const childKey = (block) => CHILD_KEYS[block.type];
function shareBlock(block, values) {
    share(block, childKey(block), values);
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
    resetLeads(block);
    Object.freeze(block);
}
export function closeBlock(block) {
    const shared = knownParts(block);
    if (shared)
        shared.leads = shared.last = undefined;
}
function resetLeads(block) {
    const shared = knownParts(block);
    for (const leads of [shared?.leads, shared?.last?.runs.leads]) {
        for (const lead of leads ?? []) {
            lead.from = lead.length;
            lead.added = "";
        }
    }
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
    const [old, now] = [a, b];
    if (a.type !== "p")
        for (const name of ["level", "ordered", "header", "prompt"])
            if (!sameTree(old[name], now[name]))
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
                sameTree(old.slice(0, left.last.cell), now.slice(0, left.last.cell))) {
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
export function sharedFrom(values, from) {
    const out = [];
    for (let i = from; i < sharedLength(values); i++)
        out.push(sharedAt(values, i));
    return out;
}
export function sameMarks(a, b) {
    const total = Math.min(sharedLength(a), sharedLength(b));
    let i = a.list === b.list ? Math.min(a.size, b.size) : 0;
    while (i < total && sameTree(sharedAt(a, i), sharedAt(b, i)))
        i++;
    return i;
}
const isSeam = (text, at) => at > 0 && at < text.length && !/[\udc00-\udfff]/.test(text[at]) && !escapedDelimiter(text, at);
const isPlainSeam = (text, at, stops = /[`*\]$(]/) => isSeam(text, at) &&
    (/[^`*[\\]/.test(text[at - 1]) || escapedDelimiter(text, at - 1)) && !stops.test(text[at]);
const isUnlinkedSeam = (text, at) => isPlainSeam(text, at, /[`*$]/);
const isRunSeam = (text, at) => isSeam(text, at) && /^(.)\1{7}$/.test(text.slice(at - 4, at + 4));
function findSeam(text, at, to, step, test) {
    for (let i = 0; i < 32 && (to - at) * step >= 0; i++, at += step)
        if (test(text, at))
            return at;
    return -1;
}
const OPEN_BRACKET = /(?:^|[^\\])(?:\\\\)*\[(?:\\[^]|[^\\\]])*\\?$/;
function shorten(text, starts, g) {
    if (text.includes("](") && text.includes("["))
        return;
    const openers = new Map();
    if (scanInline(text, g, undefined, { openers }).last)
        return;
    const heal = healOpener(text, g);
    const keep = [...openers.values(), ...(heal ? [heal.at] : [])].sort((a, b) => a - b);
    const pending = pendingLink(text, g.extended)?.start ?? Infinity;
    let end = Math.min(text.length - 4, beforeAddress(text, g) - 2);
    let needsRun = false;
    for (const [kind, at] of openers) {
        needsRun ||= /h/i.test(kind);
        if (/^[$\\]/.test(kind))
            end = Math.min(end, at);
    }
    const near = keep.filter((at) => at + 3 < end);
    end = Math.min(end, ...keep.slice(near.length));
    const from = near.length ? near.at(-1) + 2 : 1;
    let low = -1;
    let high = findSeam(text, end, from + 1, -1, isRunSeam);
    if (high > 0) {
        let start = high - 4;
        while (text[start - 1] === text[high])
            start--;
        low = Math.max(from, start + 4);
        if (text[high] === "\\" && escapedDelimiter(text, low))
            low++;
        if ((high - low) % 2) {
            if (isRunSeam(text, high - 1))
                high--;
            else if (isRunSeam(text, low + 1))
                low++;
            else
                high = -1;
        }
        if (low > 64 || !isRunSeam(text, low) || (pending >= low && pending < high))
            high = -1;
        if (high <= low)
            end = start;
    }
    if (high <= low) {
        if (needsRun)
            return;
        const isSafe = text.includes("[") ? isPlainSeam : isUnlinkedSeam;
        low = findSeam(text, from, end, 1, isSafe);
        if (low < 0 || low > 64)
            return;
        high = findSeam(text, pending < low ? end : Math.min(end, pending), low + 1, -1, isSafe);
        const middle = text.slice(low, high);
        if (high < 0 || oddBackticks(middle) || (middle.includes("]") && OPEN_BRACKET.test(text.slice(0, low))))
            return;
    }
    const run = starts.filter((at) => at <= low).at(-1);
    if (run === undefined || (starts.find((at) => at > low) ?? high) < high)
        return;
    return { context: text.slice(0, low), end: high, run };
}
function beforeAddress(text, g) {
    return g.extended ? /h(?:tt?|ttps?(?::\/{0,2})?)?$/i.exec(text)?.index ?? text.length : text.length;
}
const newInline = () => ({ runs: [], count: 0, skip: 0, plain: newText(), source: newText() });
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
            const isEmpty = i === open + 1;
            open = -1;
            if (text.charCodeAt(i + 1) === 40 && (!extended || hasLabel)) {
                if (extended) {
                    const { end } = destination(text, i + 2);
                    if (end === text.length)
                        break;
                    if (isEmpty) {
                        out.push({ start: from, end: end + 1 });
                        from = -1;
                        continue;
                    }
                    i = end;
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
function decideInline(source, g, runs, streaming, passes = false) {
    const open = beforeAddress(source, g);
    if (!MATH_MARKER.test(source)) {
        const end = Math.max(0, open - 2);
        return { count: 0, last: 0, end, skip: end ? Math.max(0, (g.skip ?? 0) - end) : g.skip ?? 0 };
    }
    const guard = streaming !== undefined && source.length >= 64 ? new Set() : undefined;
    const { visible, formulaAt } = visibleText(source, g);
    const text = formulaAt >= 0 ? visible.slice(0, formulaAt) : g.document && /[$\\]$/.test(visible) ? visible.slice(0, -1) : visible;
    const decided = { spans: [], open: Math.min(open, text.length), healed: [], guard, heals: !!streaming, source, passes };
    const protectedSpans = g.extended && source.includes("[") ? [] : undefined;
    scanInline(text, g, runs, { decided, protectedSpans, next: source[text.length] });
    const { spans, healed: blocked } = decided;
    if (!guard?.has("]") && source.includes("["))
        openBrackets(source, blocked, g.extended);
    if (protectedSpans && !guard?.has("]")) {
        const pending = pendingLink(source.slice(0, decided.open), true, protectedSpans);
        if (pending)
            blocked.push({ start: pending.start, end: Infinity });
    }
    const closers = formulaAt < 0 ? undefined
        : [formulaCloser(source, formulaAt), .../[`*[]/.test(source.slice(0, formulaAt)) ? ["`", "*", "]", ")", "$$"] : []];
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
        const scheme = beforeAddress(source.slice(0, end + 1), g);
        if (scheme <= end) {
            end = scheme;
            if (end > last && /\w/.test(source[end - 1]))
                end--;
            else if (end >= last + 2 && source.endsWith("](", end))
                end -= 2;
        }
        while (end > last && source.charCodeAt(end - 1) === 92)
            end--;
        const inside = blocked.filter((span) => span.start < end && end < span.end).at(-1);
        const cut = inside ?? decided.others?.find((span) => span.start < end && end < span.end);
        if (cut && (inside || /\$\$|\\[([]|`/.test(source.slice(end, cut.end)))) {
            spanLimit = textLimit = cut.start;
            continue;
        }
        let count = 0;
        for (let i = 0, at = 0; i < n; i++) {
            count += spans[i].start > at ? 2 : 1;
            at = spans[i].end;
        }
        if (guard && !passes && spans.length && !count) {
            runs.length = 0;
            return decideInline(source, g, runs, streaming, true);
        }
        let skip = end ? Math.max(0, (g.skip ?? 0) - end) : g.skip ?? 0;
        if (decided.others && end && !skip && end !== g.skip) {
            skip = cut ? cut.end - end : source[end - 1] === "*" && !escapedDelimiter(source, end - 1) && !decided.others.some((span) => span.end === end) ? -1 : 0;
        }
        return { count, last, end, skip, guard, closers };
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
    counter.copied += back.count;
    return { ...back, runs: runs.slice(0, back.count) };
}
const SHORT_REST = 64;
function readOpen(source, g) {
    const end = newEnd();
    const runs = parseInlineRuns(source, true, g, false, end);
    return end.hasSpan || end.address || end.cut !== undefined ? undefined : { runs, starts: end.starts, quiet: end.quiet };
}
const sameKind = (a, b) => sameRunStyle(a, b) && isPlain(a) === isPlain(b);
const shownRun = (runs, at) => (runs[at]?.text ? runs[at] : undefined);
function shrink(short, { runs, starts, quiet, loose }, plain, update) {
    const { source, at: known } = short;
    const cut = shorten(source, starts, update.g);
    if (!cut)
        return;
    const { context, end, run } = cut;
    if (known && (run !== short.run || end <= known || !context.startsWith(source.slice(0, known))))
        return;
    const kept = context + source.slice(end);
    const now = readOpen(kept, update.g);
    const at = starts.indexOf(run);
    if (!now || now.runs.length !== runs.length || now.starts.indexOf(run) !== at)
        return;
    for (let i = 0; i < runs.length; i++)
        if (i !== at && !sameTree(runs[i], now.runs[i]))
            return;
    const style = shownRun(now.runs, at);
    const next = { ...short, source: kept, at: context.length, run, prefix: runs.slice(0, at), style,
        quiet: source.includes("://") ? quiet : short.quiet };
    update.copied += kept.length;
    if (!style)
        return shownRun(runs, at) ? undefined : next;
    if (!sameKind(runs[at], style))
        return;
    let more = context.slice(known || run);
    if (known && more.includes("["))
        return;
    const hidden = known || style.code ? -1 : pendingLink(source.slice(0, starts[at + 1]), update.g.extended)?.start ?? -1;
    if (hidden >= run)
        more = context.slice(run, hidden) + context.slice(hidden + 1);
    const shown = more + source.slice(context.length, end);
    const all = loose ?? runs[at].text;
    next.context += more;
    if (!all.startsWith(shown) || style.text !== next.context + all.slice(shown.length))
        return;
    update.copied += shown.length;
    next.joined ||= !known && !run && plain.length > 0 && isPlain(style);
    next.text = grow(next.joined && !short.joined ? plain : short.text, shown, update, true);
    return next;
}
function newShort(rest, plain, update) {
    if (rest.length < SHORT_REST)
        return;
    const source = textOf(rest);
    update.copied += source.length;
    const seen = readOpen(source, update.g);
    return seen && shrink({ source, at: 0, run: 0, context: "", text: newText(), joined: false, prefix: [] }, seen, plain, update);
}
function growShort(short, add, update) {
    const next = { ...short, source: short.source + add, text: settled(short.text) };
    const seen = viewShort(next, "", update);
    return seen && (next.source.length < SHORT_REST * 2 ? next : shrink(next, seen, next.text, update) ?? next);
}
function viewShort({ source, run: start, context, text, prefix, style, quiet }, extra, update) {
    const input = source + extra;
    update.copied += input.length;
    const seen = readOpen(input, update.g);
    const at = prefix.length;
    if (!seen || seen.starts.indexOf(start) !== at || (quiet && quiet !== seen.quiet))
        return;
    for (let i = 0; i < at; i++)
        if (!sameTree(seen.runs[i], prefix[i]))
            return;
    const run = shownRun(seen.runs, at);
    if (!run || !style)
        return run || style ? undefined : seen;
    if (!sameKind(run, style) || !run.text.startsWith(context))
        return;
    const loose = run.text.slice(context.length);
    run.text = textOf(text) + loose;
    return { ...seen, lead: leadOf(at, text, loose), loose };
}
const hasAny = (text, marks) => marks.some((mark) => text.includes(mark));
function growInline(state, add, streaming, update) {
    if (state.back && (streaming !== state.back.streaming || hasAny(add, state.back.guard)))
        state = rewind(state, update);
    const { runs, count: size, skip, short, open, inside } = state;
    const g = { ...update.g, skip, inside };
    const plain = settled(state.plain);
    let back = state.back && { ...state.back, source: grow(state.back.source, add, update) };
    const goOn = (again, more) => ({ again, inline: { runs, count: size, skip, inside, plain, source: grow(state.source, add, update), closers: state.closers, back, ...more } });
    if (short && !state.hidden && streaming !== false) {
        const next = add ? growShort(short, add, update) : { ...short, text: settled(short.text) };
        if (next)
            return goOn(add ? next.source.length : 0, { short: next });
    }
    const again = state.source.length;
    const reuse = open?.streaming === streaming ? open : undefined;
    const hidden = streaming ? state.hidden : undefined;
    if (!add)
        return goOn(reuse || hidden ? 0 : again, { open: reuse && { ...reuse, text: settled(reuse.text) }, hidden });
    if (hidden && !hasAny(add, hidden.guard)) {
        const part = hidden.slash ? "\\" + add : add;
        const { end, depth } = destination(part, 0, g.extended, hidden.depth);
        if (end === part.length)
            return goOn(0, { hidden: { ...hidden, depth, slash: escapedDelimiter(part, part.length) } });
    }
    if (reuse) {
        const before = (state.source.small || state.source.head).slice(-1);
        const marker = reuse.last.code
            ? (g.document ? /[`*\])\\$]/ : /[`*\])\\]/)
            : (g.document ? /[`*[\])\\$]/ : /[`*[\])]/);
        const isMore = reuse.address ? !BREAK_ADDRESS.test(add) && !MARK.test(add) && !(reuse.isLink && /[)\]]/.test(add)) && !(g.document && (before + add).includes("$$"))
            : state.closers && streaming ? !hasAny(before + add, state.closers)
                : marker.test(add) ? before === "[" && /^\[+$/.test(add)
                    : reuse.quiet || !g.extended || !/\/./.test(before + add) ||
                        !SCHEME.test((state.source.head.slice(-10) + state.source.small).slice(-10) + add);
        if (isMore) {
            return goOn(0, { open: { ...reuse, text: grow(settled(reuse.text), add, update, true) } });
        }
    }
    const source = textOf(state.source) + add;
    const matched = [];
    const { count, last, end, closers, guard, skip: past } = decideInline(source, g, matched, streaming);
    const rest = newText(source.slice(end));
    update.copied += source.length + source.length - last;
    let active = !!inside;
    if (g.extended) {
        for (let i = 0; i < count; i++)
            active = inAddress(active, matched[i].text);
        active = inAddress(active, source.slice(last, end));
    }
    if (!count) {
        const next = grow(plain, source.slice(0, end), update, true);
        const isTime = again >= SHORT_REST && Math.floor(again / 7) !== Math.floor(source.length / 7);
        const short = streaming && !past && !matched.length && isTime ? newShort(rest, next, update) : undefined;
        return { inline: { runs, count: size, skip: past, inside: active, plain: next, source: rest, closers, back, short }, again };
    }
    if (guard?.size) {
        if (back)
            for (const char of back.guard)
                guard.add(char);
        back = { ...(back ?? { count: size, skip, inside, plain, source: newText(source), streaming }), guard: [...guard] };
    }
    matched.length = count;
    const closed = plain.length ? prependPlain(matched, plain, size) : undefined;
    runs.length = size;
    for (const run of matched)
        runs.push(Object.freeze(run));
    return { inline: { runs, count: runs.length, skip: past, inside: active, plain: newText(source.slice(last, end)), source: rest, closers, back }, closed, again };
}
function viewInline(state, extra, streaming, update, closed) {
    const { runs: list, count: size, plain, open, hidden, short, skip, inside } = state;
    const g = { ...update.g, skip, inside };
    const leads = closed ? [closed] : [];
    if (!extra && hidden && streaming) {
        update.copied += hidden.runs.length;
        return { list, size, tail: hidden.runs.slice() };
    }
    if (!extra && open?.streaming === streaming) {
        if (open.lead)
            leads.push(open.lead);
        leads.push(leadOf(size + open.before.length, open.text, ""));
        update.copied += open.before.length + 1;
        return { list, size, tail: [...open.before, { ...open.last, text: textOf(open.text) }], leads };
    }
    const hasPrefix = size > 0 || plain.length > 0;
    const seen = short && streaming ? viewShort(short, extra, update) : undefined;
    const source = seen ? "" : textOf(state.source) + extra;
    update.copied += source.length;
    const end = newEnd();
    const tail = seen ? seen.runs : source || !hasPrefix ? parseInlineRuns(source, streaming, g, hasPrefix, end) : [];
    if (seen && hasPrefix && tail.length === 1 && !tail[0].text)
        tail.pop();
    const count = tail.length;
    const lead = plain.length && !(seen && short.joined) ? prependPlain(tail, plain, size) : undefined;
    if (lead)
        leads.push(lead);
    if (seen?.lead)
        leads.push({ ...seen.lead, at: size + tail.length - count + seen.lead.at });
    if (!extra && end.cut !== undefined) {
        const text = source.slice(0, end.cut);
        const openers = new Map();
        scanInline(text, g, undefined, { openers });
        const isMixed = /[`$\\]/.test(text);
        const hasLinks = g.extended && isMixed && source.indexOf("[") !== source.lastIndexOf("[");
        const guard = hasLinks ? ["`", "*", ")"] : ["`", "*"].filter((mark) => openers.has(mark) && (mark === "`" || isMixed));
        const { depth } = destination(source, end.cut + 1, g.extended);
        state.hidden = { runs: tail, guard, depth, slash: escapedDelimiter(source, source.length) };
    }
    const last = tail[tail.length - 1];
    if (!extra && end.endsOpen && source.length >= 64 && (end.address || (state.closers && streaming) ||
        !/[`*[\])\\$]$/.test(source) || source.endsWith("[[") || (last.code && source.endsWith("[")))) {
        update.copied += last.text.length;
        state.open = { before: tail.slice(0, -1), last, text: newText(last.text), streaming, quiet: end.quiet, address: end.address, isLink: !!pendingLink(source, true),
            lead: tail.length > 1 && lead ? { ...lead, from: lead.length, added: "" } : undefined };
        leads.push(leadOf(size + tail.length - 1, state.open.text, ""));
    }
    return { list, size, tail, leads };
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
function emitBlock(g, { facts, blocks }, block, at, end, endLine, more) {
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
            const stop = stopOf(text, at, newline);
            const raw = text.slice(at, stop);
            const line = raw.trim();
            const pipe = line.includes("|");
            const marker = kind === "list" && !isDivider(line) ? anyMarker(line, newline >= 0, cache.ordered, g) : null;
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
            const next = growInline(inline ?? newInline(), extra ? add.slice(0, -1) : add, extra ? undefined : isLast && g.streaming, update);
            update.work += next.again;
            const view = viewInline(next.inline, extra, isLast && g.streaming, update, next.closed);
            runs = sharedFrom(view, 0);
            inline = isLast && (inline || add) ? next.inline : undefined;
            if (!isLast)
                cells.push(runs);
            else if (inline || !table)
                last = { at: cache.count + values.length, cell: cells.length, runs: view };
        }
        values.push(!table ? runs : inline || !cells.length ? [...cells, runs] : cells);
        const raw = resume ? grow(resume.raw, input, update) : newText(text.slice(from));
        row = { cells, inline, raw, mark: marks.at(-1), gap: inline ? escape + text.slice(text.trimEnd().length) : "" };
    }
    else if (source !== undefined)
        read(g.streaming && isTail);
    const position = blocks.length;
    const total = cache.count + values.length;
    const block = (kind === "table" ? { type: "table", header: cache.header } : { type: "list", ordered: cache.ordered || undefined });
    const facts = kind === "list" && g.document ? { indent: 0, marks: ownList(marks) } : undefined;
    emitBlock(g, update, block, cache, end, cache.line + total + (kind === "table" ? 1 : -1), facts);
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
    return { cache: { ...cache, count: size, end: committed, next: base + from, row, pending: row || after ? "" : text.slice(from), after } };
}
const stopOf = (text, at, newline) => (newline < 0 ? text.length : newline > at && text[newline - 1] === "\r" ? newline - 1 : newline);
const lineAt = (text, start) => {
    const end = text.indexOf("\n", start);
    return end < 0 ? text.slice(start) : text.slice(start, end);
};
function extendProse(cache, input, update) {
    const { g, final } = update;
    let { retry } = cache;
    if (retry && cache.started && (hasAny(input, retry.marks) || (final && retry.marks.includes("\n")))) {
        const { before, more } = retry;
        if (before?.at !== cache.at)
            return;
        const { inline } = before;
        cache = inline.count === inline.runs.length ? before : { ...before, inline: { ...inline, runs: inline.runs.slice(0, inline.count) } };
        input = textOf(more) + input;
        retry = undefined;
    }
    else if (retry?.more)
        retry = { ...retry, more: grow(retry.more, input, update) };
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
        const stop = stopOf(text, at, newline);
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
            if (pipe && isSeparator(value, g.extended))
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
                    const mark = value.length < 64 ? "" : value.startsWith("$$") ? "\n" : value.startsWith("**") ? boldMark(value, g) : "";
                    if (mark)
                        retry = retry ? { marks: [...retry.marks, mark] } : { marks: [mark], before: cache, more: newText(input) };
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
        if (retry?.before)
            retry = undefined;
        pipe = linePipe;
        linePipe = false;
        lines++;
        at = newline + 1;
    }
    if (ended && retry?.isBold)
        return;
    const streaming = g.streaming && !ended && (g.extended || kind !== "heading");
    const start = final ? rewind(cache.inline, update) : cache.inline;
    const { inline, closed, again } = final ? { inline: { ...start }, again: start.source.length } : growInline(start, add, extra ? undefined : streaming, update);
    update.work += again + (ended === "blank" || ended === "block" ? at : text.length);
    const view = viewInline(inline, final ? add + extra : extra, streaming, update, closed);
    emitBlock(g, update, shareBlock({ type: cache.level ? "heading" : kind, ...(cache.level && { level: cache.level }) }, view), cache, end, endLine);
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
            end: known ?? end, next: base + at, pending: after ? "" : pending, retry, level: cache.level, after } };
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
        entries.push(to.recommended ? { ...entry, recommended: undefined } : entry);
        to.recommended = true;
    }
    else
        entries.push(entry);
}
function extendFence(cache, input, update) {
    const { g } = update;
    const { fence, next: base } = cache;
    const { marks } = fence;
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
        if (!inside) {
            const raw = text.slice(at, stopOf(text, at, newline));
            if (closes(fence, raw, g)) {
                closer = raw;
                break;
            }
            if (!complete && (marks ? isOnly(raw.trim(), marks) : /^[$\\]?$/.test(raw.trim())))
                break;
            if (!complete && mode === "lines")
                break;
        }
        if (!complete) {
            at = text.endsWith("\r") ? text.length - 1 : text.length;
            inside = true;
            break;
        }
        inside = false;
        lines++;
        at = newline + 1;
    }
    const closed = closer !== undefined;
    const read = closer === undefined ? text.length : at + closer.length;
    update.work += read;
    const pending = closed ? "" : text.slice(at);
    let body = text.slice(0, at);
    if (body.includes("\r"))
        body = body.replaceAll("\r\n", "\n");
    let content = cache.text;
    const shown = stripNewlines(body);
    if (shown) {
        content = grow(settled(content), gap + shown, update, true);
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
        ({ block = null, dropped = 0 } = readData(data, cache, body, pending, content, closed, update));
        readable = fence.tag === "chart" || (g.document && fence.tag !== "context" && (data.solid || !!pending.trim()));
        if (mode === "lines" && (data.count || !g.document || fence.tag === "context")) {
            content = newText();
            gap = "";
        }
    }
    else if (closed && g.fences) {
        block = ask(update, g, cache.at, lines, newline < 0, () => customFence(g, fence.token, textOf(content) + rest));
    }
    if (!block && readable) {
        const isChart = fence.tag === "chart";
        const loose = isChart || /[^\n]/.test(rest) ? rest : "";
        block = codeBlock(textOf(content) + loose, data ? fence.tag : fence.lang, isChart);
        if (g.document)
            setParts(block, { list: [], size: 0, tail: [], leads: [leadOf(-1, content, loose)] });
        dropped = 0;
    }
    const line = cache.line + 1 + lines;
    if (block) {
        emitBlock(g, update, block, cache, base + read, line, g.document ? { info: infoFact(fence, block), dropped, ...listFacts(block, cache.indent) } : undefined);
    }
    if (closed && newline >= 0) {
        const start = newline + 1;
        if (update.settle(base + start, line + 1, true))
            return {};
        return { rest: { text: text.slice(start), offset: base + start, line: line + 1 } };
    }
    return { cache: { ...cache, inside, lines, text: content, gap, data, next: base + at, pending: text.slice(at) } };
}
function readData(data, { at, lines: first, fence: { tag } }, body, pending, content, closed, update) {
    const { g } = update;
    data.solid ||= !!body.trim();
    if (data.mode === "json") {
        data.json = scanJSON(data.json, body, jsonSpace(tag));
        if (!data.json.complete || data.json.failed)
            return {};
        if (data.read === undefined)
            data.read = readJSON(tag, textOf(content), g);
        if (!data.read || scanJSON(data.json, pending, jsonSpace(tag)).failed)
            return {};
        return { block: g.ranges ? cloneAnswerBlock(data.read.block) : data.read.block, dropped: data.read.dropped };
    }
    const entries = [];
    const lines = body.split("\n");
    const last = lines.length - 1;
    const accept = (i) => (id) => ask(update, g, at, first + i, i === last, () => g.accept(id), id);
    for (let i = 0; i < last; i++)
        addEntry(tag, lines[i], g, accept(i), entries, data);
    const unfinished = [];
    const look = { ...data };
    if (!closed)
        addEntry(tag, pending, g, accept(last), unfinished, look);
    update.withheld += look.withheld;
    if (!(data.count + entries.length + unfinished.length))
        return {};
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
            update.facts.push(...after.facts.slice(0, 1));
            const next = extend(after.cache, input, update)?.cache;
            if (next) {
                const raw = grow(after.raw, input, update);
                return { cache: { ...cache, after: { ...after, cache: next, raw } } };
            }
            update.blocks.length = update.facts.length = 0;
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
        const cache = openBlock(text, offset, line, update)?.cache;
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
const HOLD_FENCES = { legacyFences: false, extended: true };
const STARTS = /^(?:•|#{1,3}|\d{1,9}[.)]?|``?|~~?|\$|\\\[?|([-*_])(?: *\1)*|(?:[-*•]|\d{1,9}[.)])\s+\[(?:[ xX]\]?)?|>(?:\s?\[(?:![A-Za-z]*\]?)?)?)$/;
const newHold = (offset) => ({
    marks: "", context: false, math: false, table: false, single: false, pipe: false, header: -1,
    line: offset, text: newText(), long: undefined, released: false, shown: offset, held: "", half: false,
});
function holdLine(hold, raw) {
    const line = raw.trim();
    if (hold.marks) {
        if (closesFence(raw, hold.marks)) {
            hold.marks = "";
            hold.context = false;
        }
        return;
    }
    if (hold.math) {
        hold.math = !closesFormula(line);
        return;
    }
    const marks = fenceMarks(line, HOLD_FENCES);
    const pipe = line.includes("|");
    const isTable = hold.pipe && isSeparator(line, hold.single);
    if (hold.table && pipe && !marks)
        return;
    hold.marks = marks;
    hold.math = opensFormula(line);
    hold.context = !!marks && readFenceInfo(line, marks).tag === "context";
    hold.table = isTable;
    hold.pipe = pipe && !isTable && !marks;
    hold.single = singleHeader(line);
    hold.header = hold.pipe && raw.length <= HOLD && line[0] === "|" ? hold.line : -1;
}
const SEPARATOR = /^[|:\- \t]*$/;
function waits(hold, line) {
    if (hold.marks)
        return isOnly(line, hold.marks);
    if (hold.math)
        return /^(?:\$\$?|\\\]?)?$/.test(line);
    if (fenceMarks(line, HOLD_FENCES))
        return true;
    if (hold.table)
        return !line.includes("|");
    return !line || line[0] === "|" || STARTS.test(line) || mayBeFormula(line) || (hold.pipe && SEPARATOR.test(line));
}
function holdEnd(hold, raw, end) {
    const line = raw.trim();
    return !waits(hold, line) ? end : hold.header >= 0 && SEPARATOR.test(line) ? hold.header : hold.line;
}
function advanceHold(before, input, half, counter) {
    const hold = { ...before, half };
    const total = hold.shown + hold.held.length + input.length;
    const ordinary = (line) => newText(line.includes("|") ? "a|" : "a");
    const readLine = () => {
        counter.copied += hold.text.length;
        return textOf(hold.text);
    };
    for (let at = 0;;) {
        const newline = input.indexOf("\n", at);
        const piece = input.slice(at, newline < 0 ? input.length : newline);
        if (!hold.long)
            hold.text = grow(hold.text, piece, counter);
        else if (piece.includes("|"))
            hold.text = ordinary(piece);
        if (newline < 0)
            break;
        holdLine(hold, readLine());
        at = newline + 1;
        hold.line = total - input.length + at;
        hold.text = newText();
        hold.long = undefined;
        hold.released = false;
    }
    if (hold.long === undefined && hold.text.length > HOLD) {
        const raw = readLine();
        const line = raw.trim();
        hold.long = !waits(hold, line) && !(hold.pipe && /^[|:\-\s]*$/.test(line));
        if (hold.long)
            hold.text = ordinary(raw);
    }
    const isHalf = !half && (input || hold.held).endsWith("\r");
    let end = isHalf ? total - 1 : total;
    if (hold.context)
        end = hold.line;
    else if (!hold.released && !hold.long && end - hold.line <= HOLD) {
        end = holdEnd(hold, readLine().slice(0, end - hold.line), end);
        hold.released = end > hold.line;
    }
    const held = hold.held + input;
    const count = end - hold.shown;
    if (count < held.length || hold.held)
        counter.copied += held.length;
    hold.held = held.slice(count);
    hold.shown = end;
    return { hold, visible: held.slice(0, count) };
}
const holdAt = (from, text, offset) => offset > from.offset ? { hold: advanceHold(from.hold, text.slice(from.offset, offset), false, { copied: 0 }).hold, offset } : from;
const sameHold = (a, b) => a.marks === b.marks && a.context === b.context && a.math === b.math && a.table === b.table &&
    a.pipe === b.pipe && a.header < 0 === b.header < 0 && (!a.pipe || a.single === b.single);
export const newState = (g) => ({
    all: newText(), hold: provisional(g) ? newHold(0) : undefined, start: 0, line: 1, region: "", cache: undefined,
    count: 0, v1: { count: 0, end: 0 }, boundaries: { offsets: [], counts: [], withheld: [], size: 0 }, withheld: 0, openWithheld: 0,
    verdict: undefined, spaces: "", open: undefined,
});
const SMALL = 512;
function openBlock(text, offset, line, update, left = false) {
    const { g } = update;
    const from = (start, more) => extend({ at: offset, line, indent: indentOf(lineAt(text, 0)), next: offset + start, pending: "", ...more }, text.slice(start), update);
    if (!left && text.length < SMALL && !text.includes("```") && !text.includes("~~~"))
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
        return from(newline + 1, { kind: "fence", fence, inside: false, lines: 0, text: newText(), gap: "", data: isBuiltIn(fence.tag) ? data : undefined });
    }
    if (text.length < SMALL)
        return;
    const rows = (start, more) => from(start, {
        ...more, values: [], marks: [], count: 0, end: offset + start - (text.charCodeAt(start - 2) === 13 ? 2 : 1),
    });
    const prose = (start, more) => {
        update.work += start;
        return from(start, { inline: newInline(), started: false, gap: "", inside: false, linePipe: false, pipe: false, lines: 0, end: offset, ...more });
    };
    const second = lineAt(text, newline + 1).trim();
    const end = text.indexOf("\n", newline + 1);
    if (complete && first.includes("|") && tableStart(first, second, g)) {
        if (end < 0)
            return;
        update.work += end + 1;
        const header = parseTableRow(first, false, g);
        freezeTree(header);
        return rows(end + 1, { kind: "table", ordered: false, header });
    }
    const quote = QUOTE_RE.test(first);
    const level = complete ? 0 : atxLevel(first);
    let retry;
    if (!quote && !level) {
        if (isDivider(first))
            return;
        const marker = anyMarker(first, complete, undefined, g);
        if (marker)
            return rows(0, { kind: "list", ordered: isOrdered(marker), header: [] });
        if (startsBlock(first, complete, g))
            return;
        if (first.startsWith("**")) {
            const start = text.indexOf("**");
            const source = text.slice(start).trimEnd();
            const star = boldStar(source, g);
            if (star < 0 && (complete || first.length > 2))
                retry = { marks: [boldMark(source, g)], isBold: text.includes("*", start + 2) };
            else if (star < 0 || (star > 2 && /^\*?:?\s*$/.test(lineAt(text, start + star + 1))))
                return;
        }
        else if (/^#{1,3}$/.test(first)) {
            if (!complete || !second || startsBlock(second, end >= 0, g) || (end < 0 && isUndecided(second, false, g)) || second.includes("|") ||
                BREAK.test(text.slice(newline + 1)))
                return;
            return prose(newline + 1, { kind: "p", level: first.length, lines: 1 });
        }
        else if (!complete && isUndecided(first, false, g)) {
            if (!first.startsWith("$$") || first.length < 3)
                return;
            retry = { marks: ["\n"] };
        }
    }
    const body = level ? text.trimStart().slice(level).trimStart() : text;
    return prose(text.length - body.length, { kind: level ? "heading" : quote ? "quote" : "p", level, retry, inside: !!level });
}
function isTrailingSpace(text, mark) {
    const last = mark ? text.lastIndexOf(mark) : -1;
    for (let i = 0; i < last; i++)
        if (text[i] !== " " && text[i] !== mark)
            return false;
    return !text.includes("\n") && !text.slice(last + 1).trim();
}
function dividerMark(region, blocks) {
    if (!region || blocks.at(-1)?.type !== "divider")
        return "";
    const trimmed = region.trimEnd();
    return /[^\S ]/.test(region.slice(trimmed.length)) ? "" : trimmed.at(-1);
}
export function advance(state, input, g, half = false, final = false, stop) {
    let { hold } = state;
    let visible = input;
    const counter = { copied: 0 };
    if (hold && final) {
        visible = hold.held + input;
        if (hold.held)
            counter.copied += visible.length;
    }
    else if (hold)
        ({ hold, visible } = advanceHold(hold, input, half, counter));
    const shown = state.open;
    if (shown && !final && isTrailingSpace(visible, shown.mark) && shown.g.streaming === g.streaming &&
        shown.g.legacyFences === g.legacyFences && shown.g.extended === g.extended && shown.g.document === g.document) {
        const { blocks, facts } = shown;
        for (const block of blocks)
            resetLeads(block);
        const all = grow(state.all, input, counter);
        return {
            blocks, facts, withheld: state.withheld + state.openWithheld, finals: 0, work: input.length, copied: counter.copied, stopped: false,
            state: {
                ...state, all, hold, spaces: state.spaces + visible,
                open: shown.mark && /[^\S ]/.test(visible) ? { ...shown, mark: "" } : shown,
            },
        };
    }
    visible = state.spaces + visible;
    const { offsets, counts, withheld: rejected, size } = state.boundaries;
    if (offsets.length > size)
        offsets.length = counts.length = rejected.length = size;
    const update = new Update(state, g, final, stop);
    update.copied = counter.copied + (hold ? visible.length : 0);
    let open;
    const { cache } = state;
    const next = cache && extend(cache, visible, update);
    if (next)
        open = next.cache ? next : follow(next, update);
    else {
        const read = (state.hold ? state.hold.shown : state.all.length) - state.spaces.length;
        const text = (cache ? textOf(state.all).slice(state.start, read) : state.region) + visible;
        if (text) {
            update.copied += text.length;
            open = readRegion(text, state.start, state.line, update);
        }
    }
    const { blocks, facts, finals, withheld, finalWithheld } = update;
    const all = grow(state.all, input, update);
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
    const next = openBlock(text, offset, line, update);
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
    if (update.left)
        return { cache: openBlock(region, update.start, update.line, update, true).cache };
    if (update.final || tried || region.length < SMALL)
        return { region };
    const { finals, withheld } = update;
    const blocks = update.blocks.splice(finals);
    const facts = update.facts.splice(finals);
    update.withheld = update.finalWithheld;
    const cache = openBlock(region, update.start, update.line, update)?.cache;
    if (cache)
        return { cache };
    update.blocks.splice(finals, Infinity, ...blocks);
    update.facts.splice(finals, Infinity, ...facts);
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
        v1: { count: (counts[lastV1 - 1] ?? 0) >> 1, end: offsets[lastV1 - 1] ?? 0 },
        boundaries: { offsets: offsets.slice(0, known), counts: counts.slice(0, known), withheld: withheld.slice(0, known), size: known },
        withheld: withheld[known - 1] ?? 0,
    };
    const shift = text.length - before.length;
    const isOtherEnd = !!old.hold && old.hold.half !== half && text.endsWith("\r");
    let next = 0;
    let resume = -1;
    const isOld = (offset) => {
        const was = offset - shift;
        if (g.ranges || isOtherEnd || offset < text.length - suffix || was < 0)
            return false;
        while (next < size && offsets[next] < was)
            next++;
        if (was && (next === size || offsets[next] !== was))
            return false;
        if (newHeld && oldHeld) {
            newHeld = holdAt(newHeld, text, text.indexOf("\n", offset) + 1 || offset);
            oldHeld = holdAt(oldHeld, before, before.indexOf("\n", was) + 1 || was);
            if (!sameHold(newHeld.hold, oldHeld.hold))
                return false;
        }
        resume = was && next + 1;
        return true;
    };
    let { blocks, facts } = reading();
    let finals = 0;
    let work = 0;
    let window = LEAF;
    let tail = reading();
    for (let from = start; !isOld(state.start) && from < text.length; window *= 4) {
        let to = Math.max(from, text.length - suffix) + window;
        const newline = to < text.length ? text.indexOf("\n", to) : -1;
        to = newline < 0 ? text.length : newline + 1;
        const step = advance(state, detach(text.slice(from, to)), g, half && to === text.length, false, isOld);
        blocks = blocks.concat(step.blocks.slice(0, step.finals));
        facts = facts.concat(step.facts.slice(0, step.finals));
        finals += step.finals;
        work += step.work;
        state = step.state;
        from = to;
        tail = { blocks: step.blocks.slice(step.finals), facts: step.facts.slice(step.finals), withheld: 0 };
        if (step.stopped)
            break;
    }
    if (resume < 0) {
        return {
            blocks: blocks.concat(tail.blocks), facts: facts.concat(tail.facts), withheld: state.withheld + state.openWithheld,
            state: { ...state, all: newText(text) }, kept, finals, resume, prefix, work,
        };
    }
    const oldCount = (counts[resume - 1] ?? 0) >> 1;
    const moved = state.count - oldCount;
    const rejected = g.document ? state.withheld - (withheld[resume - 1] ?? 0) : 0;
    const { boundaries } = state;
    for (let i = resume; i < size; i++) {
        boundaries.offsets.push(offsets[i] + shift);
        boundaries.counts.push(counts[i] + moved * 2);
        if (g.document)
            boundaries.withheld.push(withheld[i] + rejected);
    }
    const { cache, hold } = old;
    return {
        blocks, facts, kept, finals, resume: oldCount, prefix, work, withheld: old.withheld + old.openWithheld + rejected,
        state: {
            ...old, all: newText(text), start: old.start + shift,
            cache: cache && { ...cache, ...(cache.after ? { pending: textOf(cache.after.raw), after: undefined } : {}), at: cache.at + shift, next: cache.next + shift, ...("end" in cache ? { end: cache.end + shift } : {}) },
            hold: hold && { ...hold, line: hold.line + shift, shown: hold.shown + shift, header: hold.header < 0 ? -1 : hold.header + shift },
            count: old.count + moved, v1: old.v1.end > (offsets[resume - 1] ?? 0) ? { count: old.v1.count + moved, end: old.v1.end + shift } : state.v1,
            boundaries: { ...boundaries, size: boundaries.offsets.length }, withheld: old.withheld + rejected, verdict: undefined, open: undefined,
        },
    };
}
