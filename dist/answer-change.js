import { ANSWER_CHANGE_VERSION, AnswerDocumentError, } from "./answer-document-types.js";
const SNAPSHOT_KEYS = new Set(["v", "revision", "finished", "withheld", "nodes"]);
const CHANGE_KEYS = new Set(["v", "from", "to", "ops", "finished", "withheld"]);
const SPLICE_OP_KEYS = new Set(["op", "at", "remove", "nodes"]);
const CHILDREN_OP_KEYS = new Set(["op", "at", "keep", "add", "marks"]);
const TEXT_OP_KEYS = new Set(["op", "at", "run", "keep", "add"]);
const SETTLE_OP_KEYS = new Set(["op", "at", "count"]);
const NODE_KEYS = new Set(["key", "settled", "block", "indent", "marks", "info", "dropped"]);
const MARK_KEYS = new Set(["indent", "number"]);
const RUN_KEYS = new Set(["text", "link", "href", "bold", "italic", "code", "ref"]);
const OPTION_KEYS = new Set([
    "label",
    "description",
    "icon",
    "prompt",
    "accent",
    "recommended",
    "rationale",
]);
const INSIGHT_KEYS = new Set(["label", "value", "description", "action"]);
const INSIGHT_ACTION_KEYS = new Set(["label", "href"]);
const TOOL_KEYS = new Set(["tool", "target"]);
const CHART_SERIES_KEYS = new Set(["label", "values"]);
const CHART_KINDS = new Set(["bar", "line", "area", "pie"]);
/** The same limit as in the engine and in Swift. */
const MAX_KIND_DEPTH = 500;
const BLOCK_KEYS = Object.assign(Object.create(null), {
    p: new Set(["type", "runs"]),
    heading: new Set(["type", "level", "runs"]),
    list: new Set(["type", "ordered", "items"]),
    quote: new Set(["type", "runs"]),
    code: new Set(["type", "text", "lang"]),
    table: new Set(["type", "header", "rows"]),
    divider: new Set(["type"]),
    options: new Set(["type", "prompt", "options"]),
    insights: new Set(["type", "items"]),
    chart: new Set(["type", "title", "kind", "labels", "series"]),
    tools: new Set(["type", "items"]),
    context: new Set(["type", "refs"]),
});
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
function hasOnlyKeys(obj, allowed) {
    for (const key in obj) {
        if (Object.hasOwn(obj, key) && !allowed.has(key))
            return false;
    }
    return true;
}
function isNonNegSafeInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function invalid(message) {
    throw new AnswerDocumentError("invalid", `${message}. Ask the sender for a snapshot.`);
}
function isValidMark(value) {
    if (!isPlainObject(value) || !hasOnlyKeys(value, MARK_KEYS))
        return false;
    if (!isNonNegSafeInt(value.indent))
        return false;
    if (value.number !== undefined && !isNonNegSafeInt(value.number))
        return false;
    return true;
}
function isValidRun(value) {
    if (!isPlainObject(value) || !hasOnlyKeys(value, RUN_KEYS))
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
function isValidChartKind(value) {
    let current = value;
    let depth = 0;
    while (Array.isArray(current)) {
        if (current.length !== 1 || depth >= MAX_KIND_DEPTH)
            return false;
        depth++;
        current = current[0];
    }
    return typeof current === "string" && CHART_KINDS.has(current);
}
function splitsSurrogatePair(text, keep) {
    if (keep <= 0 || keep >= text.length)
        return false;
    const hi = text.charCodeAt(keep - 1);
    const lo = text.charCodeAt(keep);
    return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}
function validateNode(node, index) {
    if (!isPlainObject(node) || !hasOnlyKeys(node, NODE_KEYS)) {
        invalid(`Invalid node at index ${index}`);
    }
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
    if (!isPlainObject(block) ||
        typeof block.type !== "string" ||
        !Object.hasOwn(BLOCK_KEYS, block.type) ||
        !hasOnlyKeys(block, BLOCK_KEYS[block.type])) {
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
        for (let i = 0; i < block.items.length; i++) {
            if (!isValidRuns(block.items[i])) {
                invalid(`List node at index ${index} has invalid item at ${i}`);
            }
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
            if (!isValidRuns(block.runs)) {
                invalid(`Node at index ${index} requires non-empty runs`);
            }
            return;
        case "heading":
            if (block.level !== 1 && block.level !== 2 && block.level !== 3) {
                invalid(`Heading node at index ${index} has invalid level`);
            }
            if (!isValidRuns(block.runs)) {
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
            for (let i = 0; i < block.header.length; i++) {
                if (!isValidRuns(block.header[i])) {
                    invalid(`Table node at index ${index} has invalid header cell at ${i}`);
                }
            }
            for (let i = 0; i < block.rows.length; i++) {
                if (!isValidRow(block.rows[i])) {
                    invalid(`Table node at index ${index} has invalid row at ${i}`);
                }
            }
            return;
        case "divider":
            return;
        case "options":
            if (block.prompt !== undefined && typeof block.prompt !== "string") {
                invalid(`Options node at index ${index} has invalid prompt`);
            }
            if (!Array.isArray(block.options) || block.options.length === 0) {
                invalid(`Options node at index ${index} requires non-empty options`);
            }
            for (let i = 0; i < block.options.length; i++) {
                const opt = block.options[i];
                if (!isPlainObject(opt) ||
                    !hasOnlyKeys(opt, OPTION_KEYS) ||
                    typeof opt.label !== "string" ||
                    typeof opt.prompt !== "string" ||
                    (opt.description !== undefined && typeof opt.description !== "string") ||
                    (opt.icon !== undefined && typeof opt.icon !== "string") ||
                    (opt.accent !== undefined && typeof opt.accent !== "string") ||
                    (opt.rationale !== undefined && typeof opt.rationale !== "string") ||
                    (opt.recommended !== undefined && typeof opt.recommended !== "boolean")) {
                    invalid(`Options node at index ${index} has invalid option at ${i}`);
                }
            }
            return;
        case "insights":
            if (!Array.isArray(block.items) || block.items.length === 0) {
                invalid(`Insights node at index ${index} requires non-empty items`);
            }
            for (let i = 0; i < block.items.length; i++) {
                const item = block.items[i];
                if (!isPlainObject(item) ||
                    !hasOnlyKeys(item, INSIGHT_KEYS) ||
                    typeof item.label !== "string" ||
                    typeof item.value !== "string" ||
                    (item.description !== undefined && typeof item.description !== "string")) {
                    invalid(`Insights node at index ${index} has invalid item at ${i}`);
                }
                if (item.action !== undefined) {
                    if (!isPlainObject(item.action) ||
                        !hasOnlyKeys(item.action, INSIGHT_ACTION_KEYS) ||
                        typeof item.action.label !== "string" ||
                        typeof item.action.href !== "string") {
                        invalid(`Insights node at index ${index} has invalid action at ${i}`);
                    }
                }
            }
            return;
        case "tools":
            if (!Array.isArray(block.items) || block.items.length === 0) {
                invalid(`Tools node at index ${index} requires non-empty items`);
            }
            for (let i = 0; i < block.items.length; i++) {
                const item = block.items[i];
                if (!isPlainObject(item) ||
                    !hasOnlyKeys(item, TOOL_KEYS) ||
                    typeof item.tool !== "string" ||
                    (item.target !== undefined && typeof item.target !== "string")) {
                    invalid(`Tools node at index ${index} has invalid item at ${i}`);
                }
            }
            return;
        case "context":
            if (!Array.isArray(block.refs) || block.refs.length === 0) {
                invalid(`Context node at index ${index} requires non-empty refs`);
            }
            for (let i = 0; i < block.refs.length; i++) {
                if (typeof block.refs[i] !== "string") {
                    invalid(`Context node at index ${index} has invalid ref at ${i}`);
                }
            }
            return;
        case "chart":
            if (typeof block.title !== "string" ||
                !isValidChartKind(block.kind) ||
                !Array.isArray(block.labels) ||
                block.labels.length === 0 ||
                !Array.isArray(block.series) ||
                block.series.length === 0) {
                invalid(`Chart node at index ${index} has invalid shape`);
            }
            for (let i = 0; i < block.labels.length; i++) {
                if (typeof block.labels[i] !== "string") {
                    invalid(`Chart node at index ${index} has invalid label at ${i}`);
                }
            }
            for (let i = 0; i < block.series.length; i++) {
                const entry = block.series[i];
                if (!isPlainObject(entry) ||
                    !hasOnlyKeys(entry, CHART_SERIES_KEYS) ||
                    typeof entry.label !== "string" ||
                    !Array.isArray(entry.values) ||
                    entry.values.length === 0) {
                    invalid(`Chart node at index ${index} has invalid series at ${i}`);
                }
                for (let v = 0; v < entry.values.length; v++) {
                    const num = entry.values[v];
                    if (typeof num !== "number" || !Number.isFinite(num)) {
                        invalid(`Chart node at index ${index} has invalid series value at ${i}[${v}]`);
                    }
                }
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
        throw new AnswerDocumentError("version", "Unsupported snapshot version. Update this client, or ask the sender for blocks.");
    }
    if (change.v !== ANSWER_CHANGE_VERSION) {
        throw new AnswerDocumentError("version", "Unsupported change version. Update this client, or ask the sender for blocks.");
    }
    // Validate snapshot envelope
    if (!hasOnlyKeys(snapshot, SNAPSHOT_KEYS) ||
        !isNonNegSafeInt(snapshot.revision) ||
        typeof snapshot.finished !== "boolean" ||
        !isNonNegSafeInt(snapshot.withheld) ||
        !Array.isArray(snapshot.nodes)) {
        invalid("Invalid snapshot envelope");
    }
    // 2. Revision range and envelope check
    if (!hasOnlyKeys(change, CHANGE_KEYS)) {
        invalid("Change contains unexpected property");
    }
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
        throw new AnswerDocumentError("gap", `Revision gap: snapshot is at ${snapshot.revision}, change starts at ${from}. Ask the sender for a snapshot.`);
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
        if (isPlainObject(rawOp) && rawOp.op === "splice" && hasOnlyKeys(rawOp, SPLICE_OP_KEYS)) {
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
                if (!hasOnlyKeys(rawOp, SPLICE_OP_KEYS)) {
                    invalid(`splice op at index ${opIndex} contains unexpected property`);
                }
                if (!isNonNegSafeInt(op.at) || op.at > nodes.length) {
                    invalid(`splice at out of range (length ${nodes.length})`);
                }
                if (!isNonNegSafeInt(op.remove) || op.remove > nodes.length - op.at) {
                    invalid(`splice remove out of range at ${op.at} (length ${nodes.length})`);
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
                if (!hasOnlyKeys(rawOp, CHILDREN_OP_KEYS)) {
                    invalid(`children op at index ${opIndex} contains unexpected property`);
                }
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`children at out of range (length ${nodes.length})`);
                }
                const node = nodes[op.at];
                if (!isPlainObject(node) || typeof node.settled !== "boolean" || !isPlainObject(node.block)) {
                    invalid(`Snapshot node at ${op.at} is invalid`);
                }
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
                        invalid(`children keep out of range (length ${current.length})`);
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
                        invalid(`children keep out of range (length ${current.length})`);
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
                        invalid(`children keep out of range (length ${current.length})`);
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
                    invalid("children op is not supported on this block type");
                }
                break;
            }
            case "text": {
                if (!hasOnlyKeys(rawOp, TEXT_OP_KEYS)) {
                    invalid(`text op at index ${opIndex} contains unexpected property`);
                }
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`text at out of range (length ${nodes.length})`);
                }
                const node = nodes[op.at];
                if (!isPlainObject(node) || typeof node.settled !== "boolean" || !isPlainObject(node.block)) {
                    invalid(`Snapshot node at ${op.at} is invalid`);
                }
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
                        invalid("text op without run requires code block");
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
                        invalid("text op with run requires p, heading, or quote");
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
                if (!hasOnlyKeys(rawOp, SETTLE_OP_KEYS)) {
                    invalid(`settle op at index ${opIndex} contains unexpected property`);
                }
                if (!isNonNegSafeInt(op.at) || op.at >= nodes.length) {
                    invalid(`settle at out of range (length ${nodes.length})`);
                }
                if (!isNonNegSafeInt(op.count) || op.count < 1 || op.count > nodes.length - op.at) {
                    invalid(`settle count out of range at ${op.at} (length ${nodes.length})`);
                }
                for (let i = op.at; i < op.at + op.count; i++) {
                    const node = nodes[i];
                    if (!isPlainObject(node) || typeof node.settled !== "boolean" || !isPlainObject(node.block)) {
                        invalid(`Snapshot node at ${i} is invalid`);
                    }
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
                invalid(`Unknown op at index ${opIndex}`);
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
    if (!Array.isArray(runs))
        return runs;
    const out = new Array(runs.length);
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        out[i] = isPlainObject(run) ? { ...run } : run;
    }
    return out;
}
function cloneChartKind(kind) {
    let depth = 0;
    let current = kind;
    const seen = new Set();
    while (Array.isArray(current) && current.length === 1 && !seen.has(current)) {
        seen.add(current);
        depth++;
        current = current[0];
    }
    let result = current;
    for (let i = 0; i < depth; i++)
        result = [result];
    return result;
}
function cloneBlock(block) {
    if (!isPlainObject(block))
        return block;
    switch (block.type) {
        case "p":
        case "heading":
        case "quote":
            return { ...block, runs: cloneRuns(block.runs) };
        case "list": {
            const next = {
                ...block,
                items: Array.isArray(block.items) ? block.items.map(cloneRuns) : block.items,
            };
            if (next.ordered === false)
                delete next.ordered;
            return next;
        }
        case "code":
        case "divider":
            return { ...block };
        case "table":
            return {
                ...block,
                header: Array.isArray(block.header) ? block.header.map(cloneRuns) : block.header,
                rows: Array.isArray(block.rows)
                    ? block.rows.map((row) => (Array.isArray(row) ? row.map(cloneRuns) : row))
                    : block.rows,
            };
        case "options":
            return {
                ...block,
                options: Array.isArray(block.options)
                    ? block.options.map((option) => (isPlainObject(option) ? { ...option } : option))
                    : block.options,
            };
        case "insights":
            return {
                ...block,
                items: Array.isArray(block.items)
                    ? block.items.map((item) => isPlainObject(item)
                        ? {
                            ...item,
                            ...(isPlainObject(item.action) ? { action: { ...item.action } } : {}),
                        }
                        : item)
                    : block.items,
            };
        case "tools":
            return {
                ...block,
                items: Array.isArray(block.items)
                    ? block.items.map((item) => (isPlainObject(item) ? { ...item } : item))
                    : block.items,
            };
        case "context":
            return {
                ...block,
                refs: Array.isArray(block.refs) ? [...block.refs] : block.refs,
            };
        case "chart":
            return {
                ...block,
                kind: cloneChartKind(block.kind),
                labels: Array.isArray(block.labels) ? [...block.labels] : block.labels,
                series: Array.isArray(block.series)
                    ? block.series.map((entry) => isPlainObject(entry)
                        ? {
                            ...entry,
                            values: Array.isArray(entry.values) ? [...entry.values] : entry.values,
                        }
                        : entry)
                    : block.series,
            };
        default:
            return { ...block };
    }
}
/** Independent, mutable v1 blocks: the way back to 0.1.0 and to schema v1 consumers. */
export function answerSnapshotBlocks(snapshot) {
    if (!isPlainObject(snapshot) || !Array.isArray(snapshot.nodes)) {
        invalid("Snapshot must be an object with a nodes array");
    }
    const nodes = snapshot.nodes;
    const blocks = new Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        blocks[i] = isPlainObject(node) ? cloneBlock(node.block) : node;
    }
    return blocks;
}
