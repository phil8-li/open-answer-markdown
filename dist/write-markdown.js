import { BREAK, addressAt, destination, escapedDelimiter, isAddressUnit, isBoldLine, isBuiltIn, isFormulaLine, nextDelimiter } from "./answer-shape.js";
const MARKERS = /^(?:(?:[-*•]|\d+[.)]|#{1,3}) (?=\S))+/;
const DIVIDER = /^([-*_])(?: *\1){2,}$/;
const JOINT = /\S (?!\s|>|(?:[-*•]|\d+[.)]|#{1,3})\s|`{3,}[^`]*$|~{3,}[^~]*$)/g;
const reference = (ref) => `ref:${ref}${escapedDelimiter(ref, ref.length) ? " " : ""}`;
const starsOf = ({ bold, italic }) => "*".repeat((bold ? 2 : 0) + (italic ? 1 : 0));
function writeRun(run, isBare = false) {
    const { text, code, link, href, ref } = run;
    const target = ref !== undefined ? reference(ref) : link ? href ?? "" : href;
    return starsOf(run) + (code ? `\`${text}\`` : target !== undefined && !isBare ? `[${text}](${target})` : text) + starsOf(run);
}
const isAddress = ({ text, href, code, ref }) => !!href && href === text && !code && ref === undefined;
function textAfter(runs, i) {
    let after = starsOf(runs[i]);
    while (!after.endsWith("*") && ++i < runs.length) {
        const { text } = runs[i];
        const { end, depth } = destination(text, 0);
        if (writeRun(runs[i]) === text)
            after += text;
        else
            return after + (isAddress(runs[i]) && !starsOf(runs[i]) && (depth || end < text.length) ? text : "*");
    }
    return after;
}
function inline(runs) {
    let before = "";
    return runs.map((run, i) => {
        const { text } = run;
        if (starsOf(run))
            before = "";
        const at = before.length;
        const first = isAddress(run) && /((?:^|[^\]])\(|^|[^\w(])https?:\/\/[a-z\d]/i.exec(before + text);
        const isBare = first && first.index + first[1].length === at &&
            addressAt(before + text + textAfter(runs, i), at, true, true)?.end === at + text.length;
        const written = writeRun(run, !!isBare);
        const isFormula = text.startsWith("$$") && nextDelimiter(text, "$$", 2) === text.length - 2;
        before = written === text && !isFormula ? before + text : "";
        let start = before.length;
        while (start && isAddressUnit(before[start - 1]))
            start--;
        before = before.slice(Math.max(0, start - 2));
        return written;
    }).join("");
}
const tableRow = (cells) => `| ${cells.map((cell) => inline(cell).replaceAll("|", "\\|")).join(" | ")} |`;
function fence(tag, body) {
    let marks = tag.includes("`") ? "~~~" : "```";
    for (const [run] of body.matchAll(/([`~])\1\1+/g))
        if (run[0] === marks[0] && run.length >= marks.length)
            marks = run + run[0];
    return `${marks}${tag}\n${body}${body && "\n"}${marks}`;
}
const entries = (tag, lines) => fence(tag, lines.map((parts) => {
    const line = parts.filter((part) => part !== undefined).join(" :: ");
    return /^(?:[-*•]\s|`+$)/.test(line) ? `- ${line}` : line;
}).join("\n"));
function splitBold(text) {
    const label = nextDelimiter(text, "]", 4);
    if (!isBoldLine(text)) {
        if (!text.startsWith("**[") || text[3] === "]" || text[label + 1] !== "(")
            return;
        const { end } = destination(text, label + 2);
        if (end === label + 2 || !/^\)\*\*:?$/.test(text.slice(end)))
            return;
    }
    let word = 0;
    for (const { index } of text.matchAll(JOINT)) {
        const end = index + 1;
        const [left, right] = [text.slice(0, end), text.slice(end + 1)];
        if (!isBoldLine(right) && !(right.startsWith("**[") && end + 4 < label)) {
            if (!isBoldLine(left))
                return `${left}\n${right}`;
            if (/^\*\*:?$/.test(text.slice(word, end)))
                return `${text.slice(0, word - 1)}\n${text.slice(word, end)}\n${right}`;
        }
        word = end + 1;
    }
    return "";
}
function paragraph(runs) {
    const text = inline(runs);
    const start = BREAK.test(text) ? "" : MARKERS.exec(text)?.[0] ?? "";
    const rest = text.slice(start.length);
    const lines = start.replaceAll(" ", "\n");
    if (DIVIDER.test(rest))
        return lines + rest.replace(/(\S) (?=\S)/g, "$1\n");
    if (isFormulaLine(rest))
        for (const { index } of rest.matchAll(JOINT))
            if (index > 1)
                return `${lines}${rest.slice(0, index + 1)}\n${rest.slice(index + 2)}`;
    if (!start)
        return text;
    const spaced = (space) => inline(runs.map((run) => (run.ref === undefined ? run : { ...run, ref: run.ref + space })));
    const split = (splitBold(rest) ?? rest) || splitBold(spaced(" ").slice(start.length));
    return !split || /^#{1,3} /.test(start) ? spaced("\u2028") : lines + split;
}
function writeBlock(block, marks) {
    switch (block.type) {
        case "p": return paragraph(block.runs);
        case "heading": {
            const text = inline(block.runs);
            return BREAK.test(text) ? text : `${"#".repeat(block.level)} ${text}`;
        }
        case "quote": return `> ${inline(block.runs)}`.trimEnd();
        case "divider": return "---";
        case "list": return block.items.map((item, i) => {
            const text = inline(item);
            const mark = marks?.[i];
            const bullet = !block.ordered ? (/^[- ]+$/.test(text) ? "*" : "-") : `${mark ? mark.number ?? `${i + 1}`.padStart(10, "0") : i + 1}.`;
            return " ".repeat(mark?.indent ?? 0) + `${bullet} ${text}`.trimEnd();
        }).join("\n");
        case "table": return [tableRow(block.header), `|${" --- |".repeat(block.header.length)}`, ...block.rows.map(tableRow)].join("\n");
        case "code": {
            const { text, lang = "" } = block;
            const tag = isBuiltIn(lang) && !text.endsWith("\n") ? `${lang}:` : lang;
            return fence(tag, text.replace(/\r(?=\n|$)/g, "\r\r"));
        }
        case "chart": return fence("chart", JSON.stringify({ title: block.title, kind: block.kind, labels: block.labels, series: block.series }));
        case "insights": return fence("insights", JSON.stringify(block.items));
        case "options": return entries("options", block.options.map(({ label, prompt, rationale }) => [label, prompt === label && !rationale ? undefined : prompt, rationale]));
        case "tools": return entries("tools", block.items.map(({ tool, target }) => [tool, target]));
        case "context": return entries("context", block.refs.map((id) => [id]));
    }
}
export function writeAnswerMarkdown(blocks) {
    return blocks.map((entry) => ("block" in entry ? writeBlock(entry.block, entry.marks) : writeBlock(entry, undefined))).join("\n\n");
}
