import { ANSWER_CHANGE_VERSION, AnswerDocumentError, } from "./answer-document-types.js";
const BLOCK_TYPES = new Set([
    "p",
    "heading",
    "list",
    "quote",
    "code",
    "table",
    "divider",
    "options",
    "insights",
    "chart",
    "tools",
    "context",
]);
/** Revision 0: no node, not finished. */
export const emptyAnswerSnapshot = Object.freeze({
    v: ANSWER_CHANGE_VERSION,
    revision: 0,
    finished: false,
    withheld: 0,
    nodes: Object.freeze([]),
});
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonNegSafeInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function invalid(message) {
    throw new AnswerDocumentError("invalid", message);
}
function isValidMark(value) {
    if (!isPlainObject(value))
        return false;
    if (!isNonNegSafeInt(value.indent))
        return false;
    if (value.number !== undefined && !isNonNegSafeInt(value.number))
        return false;
    return true;
}
function isValidRun(value) {
    if (!isPlainObject(value))
        return false;
    if (typeof value.text !== "string")
        return false;
    if (value.link !== undefined && typeof value.link !== "boolean")
        return false;
    if (value.href !== undefined && typeof value.href !== "string")
        return false;
    if (value.bold !== undefined && typeof value.bold !== "boolean")
        return false;
    if (value.italic !== undefined && typeof value.italic !== "boolean")
        return false;
    if (value.code !== undefined && typeof value.code !== "boolean")
        return false;
    if (value.ref !== undefined && typeof value.ref !== "string")
        return false;
    return true;
}
function isValidRuns(value) {
    if (!Array.isArray(value) || value.length === 0)
        return false;
    for (let i = 0; i < value.length; i++) {
        if (!isValidRun(value[i]))
            return false;
    }
    return true;
}
function isValidRow(value) {
    if (!Array.isArray(value))
        return false;
    for (let i = 0; i < value.length; i++) {
        if (!isValidRuns(value[i]))
            return false;
    }
    return true;
}
function splitsSurrogatePair(text, keep) {
    if (keep <= 0 || keep >= text.length)
        return false;
    const hi = text.charCodeAt(keep - 1);
    const lo = text.charCodeAt(keep);
    return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}
function validateNode(node, index) {
    if (!isPlainObject(node))
        invalid(`Invalid node at index ${index}`);
    if (typeof node.key !== "string" || node.key.length === 0) {
        invalid(`Node at index ${index} requires a non-empty string key`);
    }
    if (typeof node.settled !== "boolean") {
        invalid(`Node at index ${index} requires a boolean settled flag`);
    }
    if (node.indent !== undefined && (!isNonNegSafeInt(node.indent) || node.indent === 0)) {
        invalid(`Node at index ${index} has invalid indent`);
    }
    if (node.info !== undefined && (typeof node.info !== "string" || node.info.length === 0)) {
        invalid(`Node at index ${index} has invalid info`);
    }
    if (node.dropped !== undefined && (!isNonNegSafeInt(node.dropped) || node.dropped === 0)) {
        invalid(`Node at index ${index} has invalid dropped count`);
    }
    const block = node.block;
    if (!isPlainObject(block) || typeof block.type !== "string" || !BLOCK_TYPES.has(block.type)) {
        invalid(`Node at index ${index} has unknown or invalid block type`);
    }
    if (block.type === "list") {
        if (node.indent !== undefined) {
            invalid(`List node at index ${index} cannot specify block indent`);
        }
        if (block.ordered !== undefined && typeof block.ordered !== "boolean") {
            invalid(`List node at index ${index} has invalid ordered flag`);
        }
        if (!Array.isArray(block.items) || block.items.length === 0) {
            invalid(`List node at index ${index} requires non-empty items`);
        }
        if (!Array.isArray(node.marks) || node.marks.length !== block.items.length) {
            invalid(`List node at index ${index} requires marks matching items length`);
        }
        for (let i = 0; i < node.marks.length; i++) {
            if (!isValidMark(node.marks[i])) {
                invalid(`List node at index ${index} has invalid mark at ${i}`);
            }
        }
        return;
    }
    if (node.marks !== undefined) {
        invalid(`Non-list node at index ${index} cannot have marks`);
    }
    switch (block.type) {
        case "p":
        case "quote":
            if (!Array.isArray(block.runs) || block.runs.length === 0) {
                invalid(`Node at index ${index} requires non-empty runs`);
            }
            return;
        case "heading":
            if (block.level !== 1 && block.level !== 2 && block.level !== 3) {
                invalid(`Heading node at index ${index} has invalid level`);
            }
            if (!Array.isArray(block.runs) || block.runs.length === 0) {
                invalid(`Heading node at index ${index} requires non-empty runs`);
            }
            return;
        case "code":
            if (typeof block.text !== "string") {
                invalid(`Code node at index ${index} requires string text`);
            }
            if (block.lang !== undefined && typeof block.lang !== "string") {
                invalid(`Code node at index ${index} has invalid lang`);
            }
            return;
        case "table":
            if (!Array.isArray(block.header) || block.header.length === 0 || !Array.isArray(block.rows)) {
                invalid(`Table node at index ${index} requires header and rows arrays`);
            }
            return;
        case "divider":
            return;
        case "options":
            if (!Array.isArray(block.options) || block.options.length === 0) {
                invalid(`Options node at index ${index} requires non-empty options`);
            }
            return;
        case "insights":
        case "tools":
            if (!Array.isArray(block.items) || block.items.length === 0) {
                invalid(`Node at index ${index} requires non-empty items`);
            }
            return;
        case "context":
            if (!Array.isArray(block.refs) || block.refs.length === 0) {
                invalid(`Context node at index ${index} requires non-empty refs`);
            }
            return;
        case "chart":
            if (typeof block.title !== "string" ||
                !Array.isArray(block.labels) ||
                !Array.isArray(block.series)) {
                invalid(`Chart node at index ${index} has invalid shape`);
            }
            return;
    }
}
function cloneNodeShell(node, block, marks) {
    const next = {
        key: node.key,
        settled: node.settled,
        block,
    };
    if (node.indent !== undefined)
        next.indent = node.indent;
    if (marks !== undefined)
        next.marks = marks;
    else if (node.marks !== undefined)
        next.marks = node.marks;
    if (node.info !== undefined)
        next.info = node.info;
    if (node.dropped !== undefined)
        next.dropped = node.dropped;
    return next;
}
function sliceAndAppend(source, keep, add) {
    const addLen = add.length;
    if (addLen === 0)
        return source.slice(0, keep);
    if (keep === source.length)
        return source.concat(add);
    const total = keep + addLen;
    if (total <= source.length) {
        const next = source.slice(0, total);
        for (let i = 0; i < addLen; i++)
            next[keep + i] = add[i];
        return next;
    }
    const drop = source.length - keep;
    if (drop <= 32) {
        const next = source.concat(add.slice(drop));
        for (let i = 0; i < drop; i++)
            next[keep + i] = add[i];
        return next;
    }
    const next = source.slice(0, keep);
    for (let i = 0; i < addLen; i++)
        next.push(add[i]);
    return next;
}
function spliceArray(target, at, remove, items) {
    const count = items.length;
    if (at === target.length && remove === 0) {
        for (let i = 0; i < count; i++)
            target.push(items[i]);
        return;
    }
    if (remove === count) {
        for (let i = 0; i < count; i++)
            target[at + i] = items[i];
        return;
    }
    if (at + remove === target.length) {
        target.length = at;
        for (let i = 0; i < count; i++)
            target.push(items[i]);
        return;
    }
    if (count <= 1024) {
        target.splice(at, remove, ...items);
        return;
    }
    const delta = count - remove;
    const oldLen = target.length;
    if (delta > 0) {
        target.length = oldLen + delta;
        for (let i = oldLen - 1; i >= at + remove; i--) {
            target[i + delta] = target[i];
        }
    }
    else {
        for (let i = at + remove; i < oldLen; i++) {
            target[i + delta] = target[i];
        }
        target.length = oldLen + delta;
    }
    for (let i = 0; i < count; i++)
        target[at + i] = items[i];
}
/**
 * Returns a new snapshot. Shares every node, row, item and run that did not change.
 * Throws AnswerDocumentError and leaves the input as it was.
 */
export function applyAnswerChange(snapshot, change) {
    if (!isPlainObject(snapshot))
        invalid("Snapshot must be an object");
    if (!isPlainObject(change))
        invalid("Change must be an object");
    // 1. Version check
    if (snapshot.v !== ANSWER_CHANGE_VERSION) {
        throw new AnswerDocumentError("version", `Unsupported snapshot version: ${String(snapshot.v)}`);
    }
    if (change.v !== ANSWER_CHANGE_VERSION) {
        throw new AnswerDocumentError("version", `Unsupported change version: ${String(change.v)}`);
    }
    // Validate snapshot envelope
    if (!isNonNegSafeInt(snapshot.revision) ||
        typeof snapshot.finished !== "boolean" ||
        !isNonNegSafeInt(snapshot.withheld) ||
        !Array.isArray(snapshot.nodes)) {
        invalid("Invalid snapshot envelope");
    }
    // 2. Revision range and envelope check
    const { from, to, ops, finished, withheld } = change;
    if (!isNonNegSafeInt(from) || !isNonNegSafeInt(to)) {
        invalid("Change revision numbers must be non-negative safe integers");
    }
    if (to !== from && to !== from + 1) {
        invalid(`Invalid revision transition from ${from} to ${to}`);
    }
    if (!Array.isArray(ops)) {
        invalid("Change ops must be an array");
    }
    if (finished !== undefined && typeof finished !== "boolean") {
        invalid("Change finished must be a boolean");
    }
    if (withheld !== undefined && !isNonNegSafeInt(withheld)) {
        invalid("Change withheld must be a non-negative safe integer");
    }
    if (from === to && (ops.length > 0 || finished !== undefined || withheld !== undefined)) {
        invalid("No-op change (from === to) cannot carry ops, finished, or withheld");
    }
    // 3. Already applied
    if (to <= snapshot.revision) {
        return snapshot;
    }
    // 4. Gap check
    if (from !== snapshot.revision) {
        throw new AnswerDocumentError("gap", `Revision gap: snapshot is at ${snapshot.revision}, change starts at ${from}`);
    }
    // 5. Apply ops in order
    if (ops.length === 0) {
        return {
            v: ANSWER_CHANGE_VERSION,
            revision: to,
            finished: finished !== undefined ? finished : snapshot.finished,
            withheld: withheld !== undefined ? withheld : snapshot.withheld,
            nodes: snapshot.nodes,
        };
    }
    // Fast path for a single tail-append splice: allocate the new nodes array once via concat.
    if (ops.length === 1) {
        const rawOp = ops[0];
        if (isPlainObject(rawOp) && rawOp.op === "splice") {
            const op = rawOp;
            if (op.at === snapshot.nodes.length &&
                op.remove === 0 &&
                Array.isArray(op.nodes)) {
                for (let i = 0; i < op.nodes.length; i++)
                    validateNode(op.nodes[i], i);
                return {
                    v: ANSWER_CHANGE_VERSION,
                    revision: to,
                    finished: finished !== undefined ? finished : snapshot.finished,
                    withheld: withheld !== undefined ? withheld : snapshot.withheld,
                    nodes: op.nodes.length === 0 ? snapshot.nodes : snapshot.nodes.concat(op.nodes),
                };
            }
        }
    }
    const nodes = snapshot.nodes.slice();
    const multi = ops.length > 1;
    let ownedNodes;
    let ownedChildren;
    for (let opIndex = 0; opIndex < ops.length; opIndex++) {
        const rawOp = ops[opIndex];
        if (!isPlainObject(rawOp) || typeof rawOp.op !== "string") {
            invalid(`Invalid op at index ${opIndex}`);
        }
        const op = rawOp;
        switch (op.op) {
            case "splice": {
                if (!isNonNegSafeInt(op.at) || op.at > nodes.length) {
                    invalid(`splice at ${String(op.at)} out of range (length ${nodes.length})`);
                }
                if (!isNonNegSafeInt(op.remove) || op.remove > nodes.length - op.at) {
                    invalid(`splice remove ${String(op.remove)} out of range at ${op.at} (length ${nodes.length})`);
                }
                if (!Array.isArray(op.nodes)) {
                    invalid("splice nodes must be an array");
                }
                for (let i = 0; i < op.nodes.length; i++) {
                    validateNode(op.nodes[i], i);
                }
                spliceArray(nodes, op.at, op.remove, op.nodes);
                break;
            }
            case "children": {
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`children at ${String(op.at)} out of range (length ${nodes.length})`);
                }
                const node = nodes[op.at];
                if (node.settled) {
                    invalid(`Cannot apply children op to settled node at ${op.at}`);
                }
                if (!Array.isArray(op.add)) {
                    invalid("children add must be an array");
                }
                const block = node.block;
                const type = block.type;
                if (type === "p" || type === "heading" || type === "quote") {
                    if (op.marks !== undefined) {
                        invalid(`children marks is only allowed on list nodes, got ${type}`);
                    }
                    const current = block.runs;
                    if (!Array.isArray(current))
                        invalid(`Node at ${op.at} has invalid runs`);
                    if (!isNonNegSafeInt(op.keep) || op.keep > current.length) {
                        invalid(`children keep ${String(op.keep)} out of range (length ${current.length})`);
                    }
                    if (op.keep + op.add.length === 0) {
                        invalid(`${type} node cannot become empty`);
                    }
                    for (let i = 0; i < op.add.length; i++) {
                        if (!isValidRun(op.add[i])) {
                            invalid(`Invalid run child at index ${i}`);
                        }
                    }
                    if (ownedChildren?.has(node)) {
                        current.length = op.keep;
                        for (let i = 0; i < op.add.length; i++)
                            current.push(op.add[i]);
                    }
                    else {
                        const nextRuns = sliceAndAppend(current, op.keep, op.add);
                        const nextNode = cloneNodeShell(node, { ...block, runs: nextRuns });
                        nodes[op.at] = nextNode;
                        if (multi) {
                            ;
                            (ownedNodes ??= new Set()).add(nextNode);
                            (ownedChildren ??= new Set()).add(nextNode);
                        }
                    }
                }
                else if (type === "list") {
                    const current = block.items;
                    const currentMarks = node.marks;
                    if (!Array.isArray(current) || !Array.isArray(currentMarks)) {
                        invalid(`List node at ${op.at} has invalid items or marks`);
                    }
                    if (!isNonNegSafeInt(op.keep) || op.keep > current.length || op.keep > currentMarks.length) {
                        invalid(`children keep ${String(op.keep)} out of range (length ${current.length})`);
                    }
                    if (!Array.isArray(op.marks) || op.marks.length !== op.add.length) {
                        invalid("children on list requires marks matching add length");
                    }
                    if (op.keep + op.add.length === 0) {
                        invalid("list node cannot become empty");
                    }
                    for (let i = 0; i < op.add.length; i++) {
                        if (!isValidRuns(op.add[i])) {
                            invalid(`Invalid list item at index ${i}`);
                        }
                        if (!isValidMark(op.marks[i])) {
                            invalid(`Invalid list mark at index ${i}`);
                        }
                    }
                    if (ownedChildren?.has(node)) {
                        current.length = op.keep;
                        currentMarks.length = op.keep;
                        for (let i = 0; i < op.add.length; i++) {
                            current.push(op.add[i]);
                            currentMarks.push(op.marks[i]);
                        }
                    }
                    else {
                        const nextItems = sliceAndAppend(current, op.keep, op.add);
                        const nextMarks = sliceAndAppend(currentMarks, op.keep, op.marks);
                        const nextNode = cloneNodeShell(node, { ...block, items: nextItems }, nextMarks);
                        nodes[op.at] = nextNode;
                        if (multi) {
                            ;
                            (ownedNodes ??= new Set()).add(nextNode);
                            (ownedChildren ??= new Set()).add(nextNode);
                        }
                    }
                }
                else if (type === "table") {
                    if (op.marks !== undefined) {
                        invalid("children marks is only allowed on list nodes, got table");
                    }
                    const current = block.rows;
                    if (!Array.isArray(current))
                        invalid(`Table node at ${op.at} has invalid rows`);
                    if (!isNonNegSafeInt(op.keep) || op.keep > current.length) {
                        invalid(`children keep ${String(op.keep)} out of range (length ${current.length})`);
                    }
                    for (let i = 0; i < op.add.length; i++) {
                        if (!isValidRow(op.add[i])) {
                            invalid(`Invalid table row at index ${i}`);
                        }
                    }
                    if (ownedChildren?.has(node)) {
                        current.length = op.keep;
                        for (let i = 0; i < op.add.length; i++)
                            current.push(op.add[i]);
                    }
                    else {
                        const nextRows = sliceAndAppend(current, op.keep, op.add);
                        const nextNode = cloneNodeShell(node, { ...block, rows: nextRows });
                        nodes[op.at] = nextNode;
                        if (multi) {
                            ;
                            (ownedNodes ??= new Set()).add(nextNode);
                            (ownedChildren ??= new Set()).add(nextNode);
                        }
                    }
                }
                else {
                    invalid(`children op is not supported on block type ${String(type)}`);
                }
                break;
            }
            case "text": {
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`text at ${String(op.at)} out of range (length ${nodes.length})`);
                }
                const node = nodes[op.at];
                if (node.settled) {
                    invalid(`Cannot apply text op to settled node at ${op.at}`);
                }
                if (typeof op.add !== "string") {
                    invalid("text add must be a string");
                }
                if (!isNonNegSafeInt(op.keep)) {
                    invalid("text keep must be a non-negative safe integer");
                }
                const block = node.block;
                if (op.run === undefined) {
                    if (block.type !== "code" || typeof block.text !== "string") {
                        invalid(`text op without run requires code block, got ${String(block.type)}`);
                    }
                    const current = block.text;
                    if (op.keep > current.length) {
                        invalid(`text keep ${op.keep} exceeds length ${current.length}`);
                    }
                    if (splitsSurrogatePair(current, op.keep)) {
                        invalid(`text keep ${op.keep} splits a UTF-16 surrogate pair`);
                    }
                    const nextText = (op.keep === current.length ? current : current.slice(0, op.keep)) + op.add;
                    if (ownedChildren?.has(node)) {
                        block.text = nextText;
                    }
                    else {
                        const nextNode = cloneNodeShell(node, { ...block, text: nextText });
                        nodes[op.at] = nextNode;
                        if (multi) {
                            ;
                            (ownedNodes ??= new Set()).add(nextNode);
                            (ownedChildren ??= new Set()).add(nextNode);
                        }
                    }
                }
                else {
                    if (!isNonNegSafeInt(op.run)) {
                        invalid("text run must be a non-negative safe integer");
                    }
                    const type = block.type;
                    if (type !== "p" && type !== "heading" && type !== "quote") {
                        invalid(`text op with run requires p, heading, or quote, got ${String(type)}`);
                    }
                    const runs = block.runs;
                    if (!Array.isArray(runs) || op.run >= runs.length) {
                        invalid(`text run ${op.run} out of range`);
                    }
                    const oldRun = runs[op.run];
                    if (!isPlainObject(oldRun) || typeof oldRun.text !== "string") {
                        invalid(`Run ${op.run} at node ${op.at} has invalid text`);
                    }
                    const current = oldRun.text;
                    if (op.keep > current.length) {
                        invalid(`text keep ${op.keep} exceeds length ${current.length}`);
                    }
                    if (splitsSurrogatePair(current, op.keep)) {
                        invalid(`text keep ${op.keep} splits a UTF-16 surrogate pair`);
                    }
                    const nextText = (op.keep === current.length ? current : current.slice(0, op.keep)) + op.add;
                    const nextRun = { ...oldRun, text: nextText };
                    if (ownedChildren?.has(node)) {
                        runs[op.run] = nextRun;
                    }
                    else {
                        const nextRuns = runs.slice();
                        nextRuns[op.run] = nextRun;
                        const nextNode = cloneNodeShell(node, { ...block, runs: nextRuns });
                        nodes[op.at] = nextNode;
                        if (multi) {
                            ;
                            (ownedNodes ??= new Set()).add(nextNode);
                            (ownedChildren ??= new Set()).add(nextNode);
                        }
                    }
                }
                break;
            }
            case "settle": {
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`settle at ${String(op.at)} out of range (length ${nodes.length})`);
                }
                if (!isNonNegSafeInt(op.count) || op.count < 1 || op.count > nodes.length - op.at) {
                    invalid(`settle count ${String(op.count)} out of range at ${op.at} (length ${nodes.length})`);
                }
                for (let i = op.at; i < op.at + op.count; i++) {
                    const node = nodes[i];
                    if (node.settled)
                        continue;
                    if (ownedNodes?.has(node)) {
                        node.settled = true;
                    }
                    else {
                        const nextNode = cloneNodeShell(node, node.block);
                        nextNode.settled = true;
                        nodes[i] = nextNode;
                        if (multi)
                            (ownedNodes ??= new Set()).add(nextNode);
                    }
                }
                break;
            }
            default:
                invalid(`Unknown op: ${String(rawOp.op)}`);
        }
    }
    return {
        v: ANSWER_CHANGE_VERSION,
        revision: to,
        finished: finished !== undefined ? finished : snapshot.finished,
        withheld: withheld !== undefined ? withheld : snapshot.withheld,
        nodes: nodes,
    };
}
function cloneRuns(runs) {
    const out = new Array(runs.length);
    for (let i = 0; i < runs.length; i++)
        out[i] = { ...runs[i] };
    return out;
}
function cloneChartKind(kind) {
    let depth = 0;
    let current = kind;
    while (Array.isArray(current) && current.length === 1) {
        depth++;
        current = current[0];
    }
    let result = current;
    for (let i = 0; i < depth; i++)
        result = [result];
    return result;
}
function cloneBlock(block) {
    switch (block.type) {
        case "p":
            return { type: "p", runs: cloneRuns(block.runs) };
        case "heading":
            return { type: "heading", level: block.level, runs: cloneRuns(block.runs) };
        case "list":
            return {
                type: "list",
                ...(block.ordered ? { ordered: true } : {}),
                items: block.items.map(cloneRuns),
            };
        case "quote":
            return { type: "quote", runs: cloneRuns(block.runs) };
        case "code":
            return {
                type: "code",
                text: block.text,
                ...(block.lang !== undefined ? { lang: block.lang } : {}),
            };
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
    }
}
/** Independent, mutable v1 blocks: the way back to 0.1.0 and to schema v1 consumers. */
export function answerSnapshotBlocks(snapshot) {
    const nodes = snapshot.nodes;
    const blocks = new Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
        blocks[i] = cloneBlock(nodes[i].block);
    }
    return blocks;
}
