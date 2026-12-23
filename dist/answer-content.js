const CALLOUT_TONES = Object.assign(Object.create(null), {
    note: "note",
    tip: "tip",
    important: "important",
    warning: "warning",
    caution: "caution",
});
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/;
const EMBED_KIND_RE = /^[a-z][a-z0-9.-]{0,63}$/;
const SAFE_INT_RE = /^(?:0|[1-9]\d{0,15})$/;
const WS_RE = /\s/;
const isDigit = (u) => u >= 48 && u <= 57;
const isIdUnit = (u) => (u >= 65 && u <= 90) || (u >= 97 && u <= 122) || (u >= 48 && u <= 57) || u === 95 || u === 45;
const isPlain = (run) => !run.link && run.href === undefined && run.ref === undefined && !run.code;
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
function cloneRun(run, text = run.text) {
    const out = { text };
    if (run.link)
        out.link = true;
    if (run.href !== undefined)
        out.href = run.href;
    if (run.bold)
        out.bold = true;
    if (run.italic)
        out.italic = true;
    if (run.code)
        out.code = true;
    if (run.ref !== undefined)
        out.ref = run.ref;
    return out;
}
function codePoints(text) {
    let n = 0;
    for (const _ of text)
        n++;
    return n;
}
function matchInlineMath(text) {
    const len = text.length;
    if (len < 5)
        return null;
    const u0 = text.charCodeAt(0);
    const u1 = text.charCodeAt(1);
    if (u0 === 36 && u1 === 36) {
        if (text.charCodeAt(len - 2) !== 36 || text.charCodeAt(len - 1) !== 36)
            return null;
        for (let i = 2; i + 1 < len;) {
            const u = text.charCodeAt(i);
            if (u === 92) {
                i += 2;
                continue;
            }
            if (u === 36 && text.charCodeAt(i + 1) === 36) {
                return i > 2 && i === len - 2 ? { source: text.slice(2, len - 2), display: true } : null;
            }
            i++;
        }
        return null;
    }
    if (u0 === 92 && (u1 === 91 || u1 === 40)) {
        const close = u1 === 91 ? 93 : 41;
        if (text.charCodeAt(len - 2) !== 92 || text.charCodeAt(len - 1) !== close)
            return null;
        for (let i = 2; i + 1 < len;) {
            if (text.charCodeAt(i) === 92) {
                if (text.charCodeAt(i + 1) === close) {
                    return i > 2 && i === len - 2
                        ? { source: text.slice(2, len - 2), display: u1 === 91 }
                        : null;
                }
                i += 2;
                continue;
            }
            i++;
        }
    }
    return null;
}
function acceptId(accept, id) {
    if (!accept)
        return true;
    try {
        return Boolean(accept(id));
    }
    catch {
        return false;
    }
}
export function readAnswerInline(runs, accept) {
    const out = [];
    for (let r = 0; r < runs.length; r++) {
        const run = runs[r];
        if (!isPlain(run)) {
            out.push({ kind: "run", run: cloneRun(run) });
            continue;
        }
        const text = run.text;
        const math = matchInlineMath(text);
        if (math) {
            out.push({ kind: "math", source: math.source, display: math.display, run: cloneRun(run) });
            continue;
        }
        if (!text.includes("[")) {
            out.push({ kind: "run", run: cloneRun(run) });
            continue;
        }
        const len = text.length;
        let last = 0;
        let slashes = 0;
        for (let i = 0; i < len;) {
            const u = text.charCodeAt(i);
            if (u === 92) {
                slashes++;
                i++;
                continue;
            }
            if (u === 91 && (slashes & 1) === 0 && i + 1 < len) {
                let id = null;
                let end = -1;
                const next = text.charCodeAt(i + 1);
                if (next === 94) {
                    let j = i + 2;
                    const limit = Math.min(len, i + 66);
                    while (j < limit && isIdUnit(text.charCodeAt(j)))
                        j++;
                    if (j > i + 2 && j < len && text.charCodeAt(j) === 93) {
                        id = text.slice(i + 2, j);
                        end = j + 1;
                    }
                }
                else if (isDigit(next)) {
                    let j = i + 1;
                    const limit = Math.min(len, i + 4);
                    while (j < limit && isDigit(text.charCodeAt(j)))
                        j++;
                    if (j < len && text.charCodeAt(j) === 93) {
                        id = text.slice(i + 1, j);
                        end = j + 1;
                    }
                }
                if (id !== null && acceptId(accept, id)) {
                    if (i > last)
                        out.push({ kind: "run", run: cloneRun(run, text.slice(last, i)) });
                    out.push({ kind: "citation", id, run: cloneRun(run, text.slice(i, end)) });
                    last = end;
                    i = end;
                    slashes = 0;
                    continue;
                }
            }
            slashes = 0;
            i++;
        }
        if (last === 0)
            out.push({ kind: "run", run: cloneRun(run) });
        else if (last < len)
            out.push({ kind: "run", run: cloneRun(run, text.slice(last)) });
    }
    return out;
}
function readCallout(runs) {
    if (runs.length === 0)
        return null;
    const first = runs[0];
    if (!isPlain(first) || first.bold || first.italic)
        return null;
    const text = first.text;
    if (text.length < 6 || text.charCodeAt(0) !== 91 || text.charCodeAt(1) !== 33)
        return null;
    const close = text.indexOf("]", 2);
    if (close < 3 || close > 11)
        return null;
    const tone = CALLOUT_TONES[asciiLower(text.slice(2, close))];
    if (!tone)
        return null;
    const after = close + 1;
    if (after === text.length) {
        return runs.length === 1 ? { kind: "callout", tone, runs: [{ text: "" }] } : null;
    }
    if (!WS_RE.test(text[after]))
        return null;
    const outRuns = [];
    if (after + 1 < text.length)
        outRuns.push({ text: text.slice(after + 1) });
    for (let i = 1; i < runs.length; i++)
        outRuns.push(cloneRun(runs[i]));
    return { kind: "callout", tone, runs: outRuns.length > 0 ? outRuns : [{ text: "" }] };
}
function matchFootnote(text, at) {
    const len = text.length;
    if (at + 4 >= len || text.charCodeAt(at) !== 91 || text.charCodeAt(at + 1) !== 94)
        return null;
    let j = at + 2;
    const limit = Math.min(len, at + 66);
    while (j < limit && isIdUnit(text.charCodeAt(j)))
        j++;
    if (j === at + 2 || j + 1 >= len || text.charCodeAt(j) !== 93 || text.charCodeAt(j + 1) !== 58) {
        return null;
    }
    return { id: text.slice(at + 2, j), end: j + 2 };
}
function readFootnotes(runs) {
    if (runs.length === 0 || !isPlain(runs[0]))
        return null;
    const firstMatch = matchFootnote(runs[0].text, 0);
    if (!firstMatch)
        return null;
    const notes = [];
    let curId = firstMatch.id;
    let curRuns = [];
    for (let r = 0; r < runs.length; r++) {
        const run = runs[r];
        if (!isPlain(run)) {
            curRuns.push(cloneRun(run));
            continue;
        }
        const text = run.text;
        const len = text.length;
        let pos = r === 0 ? firstMatch.end : 0;
        if (r === 0 && pos < len && text.charCodeAt(pos) === 32 && !matchFootnote(text, pos + 1))
            pos++;
        let segStart = pos;
        while (pos < len) {
            if (text.charCodeAt(pos) === 32) {
                const next = matchFootnote(text, pos + 1);
                if (next) {
                    if (pos > segStart)
                        curRuns.push(cloneRun(run, text.slice(segStart, pos)));
                    notes.push({ id: curId, runs: curRuns.length > 0 ? curRuns : [{ text: "" }] });
                    curId = next.id;
                    curRuns = [];
                    pos = next.end;
                    if (pos < len && text.charCodeAt(pos) === 32 && !matchFootnote(text, pos + 1))
                        pos++;
                    segStart = pos;
                    continue;
                }
            }
            pos++;
        }
        if (segStart < len)
            curRuns.push(cloneRun(run, text.slice(segStart)));
    }
    notes.push({ id: curId, runs: curRuns.length > 0 ? curRuns : [{ text: "" }] });
    return { kind: "footnotes", notes };
}
function readDiff(text) {
    if (text.length === 0)
        return { kind: "diff", lines: [] };
    const raw = text.split("\n");
    const count = raw.length;
    if (text.includes("\r")) {
        for (let i = 0; i < count; i++) {
            const line = raw[i];
            if (line.length > 0 && line.charCodeAt(line.length - 1) === 13)
                raw[i] = line.slice(0, -1);
        }
    }
    const lines = new Array(count);
    for (let i = 0; i < count; i++) {
        const line = raw[i];
        const u = line.charCodeAt(0);
        if (u === 43) {
            if (line.charCodeAt(1) === 43 && line.startsWith("+++ ") && i > 0 && raw[i - 1].startsWith("--- ")) {
                lines[i] = { sign: "@", text: line };
            }
            else {
                lines[i] = { sign: "+", text: line.slice(1) };
            }
        }
        else if (u === 45) {
            if (line.charCodeAt(1) === 45 &&
                line.startsWith("--- ") &&
                i + 1 < count &&
                raw[i + 1].startsWith("+++ ")) {
                lines[i] = { sign: "@", text: line };
            }
            else {
                lines[i] = { sign: "-", text: line.slice(1) };
            }
        }
        else if (u === 32) {
            lines[i] = { sign: " ", text: line.slice(1) };
        }
        else if ((u === 64 && line.charCodeAt(1) === 64) ||
            (u === 100 && line.startsWith("diff ")) ||
            (u === 105 && line.startsWith("index "))) {
            lines[i] = { sign: "@", text: line };
        }
        else {
            lines[i] = { sign: " ", text: line };
        }
    }
    return { kind: "diff", lines };
}
function readEmbed(text) {
    const fields = Object.create(null);
    for (const rawLine of text.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.trim().length === 0)
            continue;
        const colon = line.indexOf(":");
        if (colon < 0)
            return null;
        const name = asciiLower(line.slice(0, colon).trim());
        if (name.length === 0)
            return null;
        fields[name] = line.slice(colon + 1).trim();
    }
    const id = fields.id;
    const kind = fields.kind;
    const title = fields.title;
    if (!id || id.length > 256 || CONTROL_RE.test(id))
        return null;
    if (!kind || !EMBED_KIND_RE.test(kind))
        return null;
    if (!title)
        return null;
    const titleCp = codePoints(title);
    if (titleCp === 0 || titleCp > 240)
        return null;
    const embed = { id, kind, title };
    if ("media" in fields) {
        const media = fields.media;
        if (media.length === 0 || media.length > 127 || CONTROL_RE.test(media))
            return null;
        embed.media = media;
    }
    if ("bytes" in fields) {
        const raw = fields.bytes;
        if (!SAFE_INT_RE.test(raw))
            return null;
        const n = Number(raw);
        if (!Number.isSafeInteger(n) || n < 0)
            return null;
        embed.bytes = n;
    }
    if ("fallback" in fields) {
        const fb = fields.fallback;
        const fbCp = codePoints(fb);
        if (fbCp === 0 || fbCp > 2000)
            return null;
        embed.fallback = fb;
    }
    return { kind: "embed", embed };
}
export function readAnswerContent(block) {
    if (block.type === "quote")
        return readCallout(block.runs);
    if (block.type === "p")
        return readFootnotes(block.runs);
    if (block.type === "code") {
        if (block.lang === "math")
            return { kind: "math", source: block.text };
        if (block.lang === "diff")
            return readDiff(block.text);
        if (block.lang === "embed")
            return readEmbed(block.text);
    }
    return null;
}
export function readTaskItem(item) {
    if (item.length === 0)
        return null;
    const first = item[0];
    if (!isPlain(first))
        return null;
    const text = first.text;
    if (text.length < 4 || text.charCodeAt(0) !== 91 || text.charCodeAt(2) !== 93 || text.charCodeAt(3) !== 32) {
        return null;
    }
    const mid = text.charCodeAt(1);
    if (mid !== 32 && mid !== 120 && mid !== 88)
        return null;
    const runs = [];
    if (text.length > 4)
        runs.push(cloneRun(first, text.slice(4)));
    for (let i = 1; i < item.length; i++)
        runs.push(cloneRun(item[i]));
    if (runs.length === 0)
        runs.push(cloneRun(first, ""));
    return { checked: mid !== 32, runs };
}
export function answerListDepths(indents) {
    const stack = [];
    const depths = new Array(indents.length);
    for (let i = 0; i < indents.length; i++) {
        const raw = indents[i];
        const indent = Number.isFinite(raw) && raw > 0 ? raw : 0;
        while (stack.length > 0 && stack[stack.length - 1] > indent - 2)
            stack.pop();
        depths[i] = stack.length;
        stack.push(indent);
    }
    return depths;
}
