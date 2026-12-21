import { parseAnswerChart } from "./answer-chart.js";
const isAnswerContextReference = (id) => /^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/.test(id);
const INLINE_RE = /(`[^`]+`)|(\[[^\]]+\]\([^)]+\))|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)/g;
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
const PENDING_LINK_RE = /\[([^\[\]\n]*)(?:\](\()[^)\n]*|\])?$/;
const hasUnpairedBacktick = (text) => (text.match(/`/g)?.length ?? 0) % 2 !== 0;
function beforePendingDestination(text) {
    const pending = PENDING_LINK_RE.exec(text);
    if (!pending?.[2])
        return text;
    INLINE_RE.lastIndex = 0;
    for (const match of text.matchAll(INLINE_RE)) {
        if (match.index >= pending.index)
            break;
        if (match[1] && match.index + match[0].length > pending.index)
            return text;
    }
    const prefix = text.slice(0, pending.index);
    let last = 0;
    for (const match of prefix.matchAll(INLINE_RE))
        last = match.index + match[0].length;
    if (hasUnpairedBacktick(prefix.slice(last)))
        return text;
    return text.slice(0, pending.index + pending[1].length + 2);
}
function parseInlineRuns(source, streaming = false) {
    const text = streaming ? beforePendingDestination(source) : source;
    const pendingLabel = (tail) => streaming && !hasUnpairedBacktick(tail) ? tail.replace(PENDING_LINK_RE, "$1") : tail;
    const runs = [];
    let last = 0;
    let italicAt = -1;
    let match;
    INLINE_RE.lastIndex = 0;
    while ((match = INLINE_RE.exec(text))) {
        if (match.index > last)
            runs.push({ text: text.slice(last, match.index) });
        const [full, code, link, bold, italic] = match;
        italicAt = italic ? match.index : -1;
        if (code)
            runs.push({ text: code.slice(1, -1), code: true });
        else if (link) {
            const parsed = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(link);
            const ref = parsed[2].startsWith("ref:") ? parsed[2].slice(4).trim() : "";
            if (ref)
                runs.push({ text: parsed[1], ref });
            else
                runs.push({ text: parsed[1], link: true, href: parsed[2] });
        }
        else if (bold)
            runs.push({ text: bold.slice(2, -2), bold: true });
        else
            runs.push({ text: italic.slice(1, -1), italic: true });
        last = match.index + full.length;
    }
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
    const atx = line.match(/^(#{1,3})\s+(.*)$/);
    if (atx) {
        return {
            type: "heading",
            level: atx[1].length,
            runs: parseInlineRuns(atx[2], streaming),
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
function cloneRun(run) {
    return { ...run };
}
function cloneRuns(runs) {
    return runs.map(cloneRun);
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
function splitTableCells(line) {
    let s = line.trim();
    if (s.startsWith("|"))
        s = s.slice(1);
    if (s.endsWith("|"))
        s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
}
export function parseAnswerMarkdown(text, options = {}) {
    const normalized = text.includes("\r") ? text.replace(/\r\n/g, "\n") : text;
    return parseAnswerLines(normalized.split("\n"), options);
}
function parseAnswerLines(lines, options, onSettled) {
    const tailLine = options.streaming ? lines.length - (lines.at(-1)?.trim() ? 1 : 2) : -1;
    const blocks = [];
    let paragraph = [];
    let list = null;
    const flushParagraph = (streaming = false) => {
        const joined = paragraph.join(" ").trim();
        paragraph = [];
        if (!joined)
            return;
        const heading = asHeading(joined, streaming);
        blocks.push(heading ?? { type: "p", runs: parseInlineRuns(joined, streaming) });
    };
    const flushList = (streaming = false) => {
        if (!list)
            return;
        const last = list.items.length - 1;
        blocks.push({
            type: "list",
            ordered: list.ordered || undefined,
            items: list.items.map((item, index) => parseInlineRuns(item, streaming && index === last)),
        });
        list = null;
    };
    const flushBlock = (streaming = false) => {
        flushParagraph(streaming);
        flushList(streaming);
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        const fence = line.match(/^```\s*([\w+#.-]+)?/);
        if (fence) {
            flushBlock();
            const infoToken = line.slice(3).trimStart().split(/\s/u, 1)[0] ?? "";
            const isOptions = /^options$/i.test(infoToken);
            const isInsights = /^insights$/i.test(infoToken);
            const isTools = /^tools$/i.test(infoToken);
            const isContext = /^context$/i.test(infoToken);
            const isChart = /^chart$/i.test(infoToken);
            const bodyStart = i + 1;
            i = bodyStart;
            while (i < lines.length && !isFenceDelimiter(lines[i])) {
                i++;
            }
            const closed = i < lines.length;
            const body = lines.slice(bodyStart, i);
            if (isChart) {
                const chart = parseAnswerChart(body.join("\n"));
                if (chart)
                    blocks.push(chart);
                else
                    blocks.push({ type: "code", lang: "chart", text: body.join("\n") });
            }
            else if (isOptions) {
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
                    blocks.push({ type: "options", options });
            }
            else if (isInsights) {
                const items = parseInsights(body);
                if (items.length)
                    blocks.push({
                        type: "insights",
                        items: items,
                    });
            }
            else if (isTools) {
                const items = body
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .map(parseToolLine)
                    .filter((t) => t !== null);
                if (items.length)
                    blocks.push({ type: "tools", items });
            }
            else if (isContext) {
                const refs = body
                    .map((l) => l.replace(/^[-*•]\s+/, "").trim())
                    .filter((id) => (options.acceptReference ?? isAnswerContextReference)(id));
                if (refs.length)
                    blocks.push({ type: "context", refs });
            }
            else {
                blocks.push({
                    type: "code",
                    text: body.join("\n").replace(/\n+$/, ""),
                    lang: fence[1] || undefined,
                });
            }
            if (closed && i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1].trim())) {
            flushBlock();
            const header = splitTableCells(line).map((cell) => parseInlineRuns(cell));
            i += 2; // skip header + separator; collect body rows below
            const rows = [];
            while (i < lines.length && lines[i].trim().includes("|")) {
                const row = lines[i].trim();
                const cells = splitTableCells(row);
                const healLastCell = i === tailLine && !row.endsWith("|");
                rows.push(cells.map((cell, index) => parseInlineRuns(cell, healLastCell && index === cells.length - 1)));
                i++;
            }
            i--; // step back so the for-loop's i++ lands on the next unread line
            blocks.push({ type: "table", header, rows });
            continue;
        }
        if (!line) {
            flushBlock(options.streaming && i === lines.length - 1);
            if (i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        if (DIVIDER_RE.test(line)) {
            flushBlock();
            blocks.push({ type: "divider" });
            if (i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        const quote = line.match(/^>\s?(.*)$/);
        if (quote) {
            flushBlock();
            const quoteLines = [quote[1]];
            while (i + 1 < lines.length) {
                const next = lines[i + 1].trim().match(/^>\s?(.*)$/);
                if (!next)
                    break;
                quoteLines.push(next[1]);
                i++;
            }
            blocks.push({
                type: "quote",
                runs: parseInlineRuns(quoteLines.join(" ").trim(), i === tailLine),
            });
            continue;
        }
        const bullet = line.match(/^[-*•]\s+(.*)$/);
        const numbered = line.match(/^\d+[.)]\s+(.*)$/);
        if (bullet || numbered) {
            flushParagraph();
            const ordered = Boolean(numbered);
            if (!list || list.ordered !== ordered) {
                flushList();
                list = { ordered, items: [] };
            }
            list.items.push((bullet ?? numbered)[1]);
            continue;
        }
        flushList();
        const heading = asHeading(line);
        if (heading) {
            flushParagraph();
            blocks.push(heading);
            if (!line.includes("|") && i < lines.length - 1)
                onSettled?.(i, blocks.length);
            continue;
        }
        paragraph.push(line);
    }
    flushBlock(options.streaming);
    return blocks;
}
export function createAnswerMarkdownStream(options = {}) {
    let settledText = "";
    let settledBlocks = [];
    return (text) => {
        if (!text.startsWith(settledText)) {
            settledText = "";
            settledBlocks = [];
        }
        const rawLines = text.slice(settledText.length).split("\n");
        let cut = null;
        const tail = parseAnswerLines(rawLines.map((line, i) => i < rawLines.length - 1 && line.endsWith("\r") ? line.slice(0, -1) : line), options, (line, blocks) => {
            cut = { line, blocks };
        });
        const blocks = settledBlocks.length ? settledBlocks.map(cloneAnswerBlock).concat(tail) : tail;
        if (cut) {
            const { line, blocks: count } = cut;
            settledText += rawLines.slice(0, line + 1).join("\n") + "\n";
            for (let idx = 0; idx < count; idx++) {
                settledBlocks.push(cloneAnswerBlock(tail[idx]));
            }
        }
        return blocks;
    };
}
