const BREAK = /[\r\u2028\u2029]/;
const MARKERS = /^(?:(?:[-*•]|\d+[.)]|#{1,3}) (?=\S))+/;
const DIVIDER = /^([-*_])(?: *\1){2,}$/;
const JOINT = /(\S) (?!\s|>|(?:[-*•]|\d+[.)]|#{1,3})\s|`{3,}[^`]*$)/;
const DATA = /^(?:chart|options|insights|tools|context)$/i;
const inline = (runs) => runs.map(({ text, bold, italic, code, link, href, ref }) => {
    const stars = "*".repeat((bold ? 2 : 0) + (italic ? 1 : 0));
    const target = ref !== undefined ? `ref:${ref}` : link ? href ?? "" : href;
    return stars + (code ? `\`${text}\`` : target !== undefined ? `[${text}](${target})` : text) + stars;
}).join("");
const tableRow = (cells) => `| ${cells.map((cell) => inline(cell).replaceAll("|", "\\|")).join(" | ")} |`;
function fence(tag, body) {
    let marks = "```";
    for (const [run] of body.matchAll(/`{3,}/g))
        if (run.length >= marks.length)
            marks = run + "`";
    return `${marks}${tag}\n${body}${body && "\n"}${marks}`;
}
const entries = (tag, lines) => fence(tag, lines.map((parts) => {
    const line = parts.filter((part) => part !== undefined).join(" :: ");
    return /^(?:[-*•]\s|`+$)/.test(line) ? `- ${line}` : line;
}).join("\n"));
function paragraph(runs) {
    const text = inline(runs);
    const start = BREAK.test(text) ? "" : MARKERS.exec(text)?.[0] ?? "";
    const rest = text.slice(start.length);
    const isBold = runs[1]?.bold && start === runs[0].text && /^:?$/.test(inline(runs.slice(2)));
    return start.replaceAll(" ", "\n") + (DIVIDER.test(rest) ? rest.replace(/(\S) (?=\S)/g, "$1\n") : isBold ? rest.replace(JOINT, "$1\n") : rest);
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
            const tag = DATA.test(lang) && !text.endsWith("\n") ? `${lang}:` : lang;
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
