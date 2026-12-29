import { ANSWER_CHANGE_VERSION, AnswerDocumentError, } from "./answer-document-types.js";
import { ACTION, INSIGHT, MAX_KIND_DEPTH, OPTION, SERIES, TOOL, blockFields, chartKind, copyChartKind, hasFields, hasOnlyKeys, isRecord, isRun, splitsSurrogatePair, } from "./answer-shape.js";
const SNAPSHOT_KEYS = new Set(["v", "revision", "finished", "withheld", "nodes"]);
const CHANGE_KEYS = new Set(["v", "from", "to", "ops", "finished", "withheld"]);
const NODE_KEYS = new Set(["key", "settled", "block", "indent", "marks", "info", "dropped"]);
const MARK_KEYS = new Set(["indent", "number"]);
const OP_KEYS = new Map([
    ["splice", new Set(["op", "at", "remove", "nodes"])],
    ["children", new Set(["op", "at", "keep", "add", "marks"])],
    ["text", new Set(["op", "at", "run", "keep", "add"])],
    ["settle", new Set(["op", "at", "count"])],
]);
/** Revision 0: no node, not finished. */
export const emptyAnswerSnapshot = Object.freeze({
    v: ANSWER_CHANGE_VERSION,
    revision: 0,
    finished: false,
    withheld: 0,
    nodes: Object.freeze([]),
});
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isString = (value) => typeof value === "string";
function invalid(message) {
    throw new AnswerDocumentError("invalid", `${message}. Ask the sender for a snapshot.`);
}
function every(value, isValid) {
    if (!Array.isArray(value))
        return false;
    for (let i = 0; i < value.length; i++)
        if (!isValid(value[i]))
            return false;
    return true;
}
const isRuns = (value) => every(value, isRun) && value.length > 0;
const isRow = (value) => every(value, isRuns);
const isMark = (value) => isRecord(value) && hasOnlyKeys(value, MARK_KEYS) && isCount(value.indent) && (value.number === undefined || isCount(value.number));
function validateNode(node, index) {
    if (!isRecord(node) || !hasOnlyKeys(node, NODE_KEYS))
        invalid(`Invalid node at index ${index}`);
    let kind = "Node";
    const fail = (problem) => invalid(`${kind} at index ${index} ${problem}`);
    if (typeof node.key !== "string" || !node.key)
        fail("requires a non-empty string key");
    if (typeof node.settled !== "boolean")
        fail("requires a boolean settled flag");
    if (node.indent !== undefined && (!isCount(node.indent) || !node.indent))
        fail("has invalid indent");
    if (node.info !== undefined && (typeof node.info !== "string" || !node.info))
        fail("has invalid info");
    if (node.dropped !== undefined && (!isCount(node.dropped) || !node.dropped))
        fail("has invalid dropped count");
    const { block, marks } = node;
    const fields = isRecord(block) && blockFields(block);
    if (!isRecord(block) || !fields || !hasOnlyKeys(block, fields.known))
        fail("has unknown or invalid block type");
    const type = block.type;
    if (type !== "p" && type !== "quote")
        kind = `${type[0].toUpperCase()}${type.slice(1)} node`;
    const optional = (name, type, what = name) => {
        if (block[name] !== undefined && typeof block[name] !== type)
            fail(`has invalid ${what}`);
    };
    const filled = (name) => {
        const values = block[name];
        if (!Array.isArray(values) || !values.length)
            fail(`requires non-empty ${name}`);
        return values;
    };
    const each = (values, what, isValid) => {
        for (let i = 0; i < values.length; i++)
            if (!isValid(values[i]))
                fail(`has invalid ${what} at ${i}`);
    };
    if (type === "list") {
        if (node.indent !== undefined)
            fail("cannot specify block indent");
        optional("ordered", "boolean", "ordered flag");
        const items = filled("items");
        each(items, "item", isRuns);
        if (!Array.isArray(marks) || marks.length !== items.length)
            fail("requires marks matching items length");
        return each(marks, "mark", isMark);
    }
    if (marks !== undefined)
        invalid(`Non-list node at index ${index} cannot have marks`);
    switch (type) {
        case "heading":
            if (block.level !== 1 && block.level !== 2 && block.level !== 3)
                fail("has invalid level");
        // falls through
        case "p":
        case "quote":
            if (!isRuns(block.runs))
                fail("requires non-empty runs");
            return;
        case "code":
            if (typeof block.text !== "string")
                fail("requires string text");
            return optional("lang", "string");
        case "table": {
            const { header, rows } = block;
            if (!Array.isArray(header) || !header.length || !Array.isArray(rows))
                fail("requires header and rows arrays");
            each(header, "header cell", isRuns);
            return each(rows, "row", isRow);
        }
        case "options":
            optional("prompt", "string");
            return each(filled("options"), "option", (option) => hasFields(option, OPTION));
        case "insights": {
            const items = filled("items");
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (!hasFields(item, INSIGHT))
                    fail(`has invalid item at ${i}`);
                if (item.action !== undefined && !hasFields(item.action, ACTION))
                    fail(`has invalid action at ${i}`);
            }
            return;
        }
        case "tools":
            return each(filled("items"), "item", (item) => hasFields(item, TOOL));
        case "context":
            return each(filled("refs"), "ref", isString);
        case "chart": {
            const { title, labels, series } = block;
            if (typeof title !== "string" || !chartKind(block.kind, MAX_KIND_DEPTH) ||
                !Array.isArray(labels) || !labels.length || !Array.isArray(series) || !series.length)
                fail("has invalid shape");
            each(labels, "label", isString);
            for (let i = 0; i < series.length; i++) {
                const entry = series[i];
                if (!hasFields(entry, SERIES) || typeof entry.label !== "string" || !Array.isArray(entry.values) || !entry.values.length) {
                    fail(`has invalid series at ${i}`);
                }
                for (let v = 0; v < entry.values.length; v++) {
                    if (!Number.isFinite(entry.values[v]))
                        fail(`has invalid series value at ${i}[${v}]`);
                }
            }
        }
    }
}
const NODE_FACTS = ["indent", "marks", "info", "dropped"];
function copyNode(node, block) {
    const next = { key: node.key, settled: node.settled, block };
    for (const name of NODE_FACTS)
        if (node[name] !== undefined)
            next[name] = node[name];
    return next;
}
/** The first `keep` values and then `add`, in a new array without spare room. */
const replaceEnd = (values, keep, add) => (keep === values.length ? values : values.slice(0, keep)).concat(add);
/** The same for an array that this change made. */
function replaceEndInPlace(values, keep, add) {
    values.length = keep;
    for (let i = 0; i < add.length; i++)
        values.push(add[i]);
}
/** The field that grows in each type with children, the check of one child, and the names in errors. */
const RUNS = { field: "runs", isValid: isRun, child: "run child", node: "Node", parts: "runs" };
const CHILDREN = new Map([
    ["p", RUNS],
    ["heading", RUNS],
    ["quote", RUNS],
    ["list", { field: "items", isValid: isRuns, child: "list item", node: "List node", parts: "items or marks" }],
    ["table", { field: "rows", isValid: isRow, child: "table row", node: "Table node", parts: "rows" }],
]);
/**
 * Returns a new snapshot. Shares every node, row, item and run that did not change.
 * Throws AnswerDocumentError and leaves the input as it was.
 */
export function applyAnswerChange(snapshot, change) {
    if (!isRecord(snapshot))
        invalid("Snapshot must be an object");
    if (!isRecord(change))
        invalid("Change must be an object");
    // 1. Version check
    for (const [what, { v }] of [["snapshot", snapshot], ["change", change]]) {
        if (v !== ANSWER_CHANGE_VERSION) {
            throw new AnswerDocumentError("version", `Unsupported ${what} version. Update this client, or ask the sender for blocks.`);
        }
    }
    // Validate snapshot envelope
    const { revision } = snapshot;
    if (!hasOnlyKeys(snapshot, SNAPSHOT_KEYS) ||
        !isCount(revision) ||
        typeof snapshot.finished !== "boolean" ||
        !isCount(snapshot.withheld) ||
        !Array.isArray(snapshot.nodes)) {
        invalid("Invalid snapshot envelope");
    }
    // 2. Revision range and envelope check
    if (!hasOnlyKeys(change, CHANGE_KEYS))
        invalid("Change contains unexpected property");
    const { from, to, ops, finished, withheld } = change;
    if (!isCount(from) || !isCount(to))
        invalid("Change revision numbers must be non-negative safe integers");
    if (to !== from && to !== from + 1)
        invalid(`Invalid revision transition from ${from} to ${to}`);
    if (!Array.isArray(ops))
        invalid("Change ops must be an array");
    if (finished !== undefined && typeof finished !== "boolean")
        invalid("Change finished must be a boolean");
    if (withheld !== undefined && !isCount(withheld))
        invalid("Change withheld must be a non-negative safe integer");
    if (from === to && (ops.length > 0 || finished !== undefined || withheld !== undefined)) {
        invalid("No-op change (from === to) cannot carry ops, finished, or withheld");
    }
    // 3. Already applied
    if (to <= revision)
        return snapshot;
    // 4. Gap check
    if (from !== revision) {
        throw new AnswerDocumentError("gap", `Revision gap: snapshot is at ${revision}, change starts at ${from}. Ask the sender for a snapshot.`);
    }
    // 5. Apply ops in order
    return {
        v: ANSWER_CHANGE_VERSION,
        revision: to,
        finished: finished ?? snapshot.finished,
        withheld: withheld ?? snapshot.withheld,
        nodes: ops.length ? applyOps(snapshot.nodes, ops) : snapshot.nodes,
    };
}
function applyOps(before, ops) {
    let nodes = before.slice();
    // Nodes that this change made. It writes in place only there.
    const own = new Set();
    const put = (at, node, block = node.block) => {
        const next = copyNode(node, block);
        nodes[at] = next;
        own.add(next);
        return next;
    };
    const nodeAt = (at) => {
        const node = nodes[at];
        if (!isRecord(node) || typeof node.settled !== "boolean" || !isRecord(node.block))
            invalid(`Snapshot node at ${at} is invalid`);
        return node;
    };
    for (let opIndex = 0; opIndex < ops.length; opIndex++) {
        const rawOp = ops[opIndex];
        if (!isRecord(rawOp) || typeof rawOp.op !== "string")
            invalid(`Invalid op at index ${opIndex}`);
        const keys = OP_KEYS.get(rawOp.op);
        if (!keys)
            invalid(`Unknown op at index ${opIndex}`);
        const op = rawOp;
        if (!hasOnlyKeys(rawOp, keys))
            invalid(`${op.op} op at index ${opIndex} contains unexpected property`);
        const { at } = op;
        const { length } = nodes;
        if (!isCount(at) || at > length || (at === length && op.op !== "splice"))
            invalid(`${op.op} at out of range (length ${length})`);
        if (op.op === "splice") {
            const { remove, nodes: add } = op;
            if (!isCount(remove) || remove > length - at)
                invalid(`splice remove out of range at ${at} (length ${length})`);
            if (!Array.isArray(add))
                invalid("splice nodes must be an array");
            for (let i = 0; i < add.length; i++)
                validateNode(add[i], i);
            // New nodes at the end are the usual change: copy the list once.
            if (ops.length === 1 && at === length)
                return add.length ? before.concat(add) : before;
            // A call takes a limited number of arguments.
            if (add.length > 1024)
                nodes = nodes.slice(0, at).concat(add, nodes.slice(at + remove));
            else
                nodes.splice(at, remove, ...add);
            continue;
        }
        if (op.op === "settle") {
            const { count } = op;
            if (!isCount(count) || count < 1 || count > length - at)
                invalid(`settle count out of range at ${at} (length ${length})`);
            for (let i = at; i < at + count; i++) {
                const node = nodeAt(i);
                if (!node.settled)
                    (own.has(node) ? node : put(i, node)).settled = true;
            }
            continue;
        }
        const node = nodeAt(at);
        if (node.settled)
            invalid(`Cannot apply ${op.op} op to settled node at ${at}`);
        const { block } = node;
        const { type } = block;
        const children = CHILDREN.get(type);
        if (op.op === "children") {
            const { keep, add } = op;
            if (!Array.isArray(add))
                invalid("children add must be an array");
            if (!children)
                invalid("children op is not supported on this block type");
            const { field, isValid, child, parts } = children;
            const isList = type === "list";
            if (!isList && op.marks !== undefined)
                invalid(`children marks is only allowed on list nodes, got ${type}`);
            const current = block[field];
            const marks = isList ? node.marks : [];
            if (!Array.isArray(current) || !Array.isArray(marks)) {
                invalid(`${children.node} at ${at} has invalid ${parts}`);
            }
            if (!isCount(keep) || keep > current.length || (isList && keep > marks.length)) {
                invalid(`children keep out of range (length ${current.length})`);
            }
            const addMarks = isList ? op.marks : [];
            if (isList && (!Array.isArray(addMarks) || addMarks.length !== add.length)) {
                invalid("children on list requires marks matching add length");
            }
            if (type !== "table" && keep + add.length === 0)
                invalid(`${type} node cannot become empty`);
            for (let i = 0; i < add.length; i++) {
                if (!isValid(add[i]))
                    invalid(`Invalid ${child} at index ${i}`);
                if (isList && !isMark(addMarks[i]))
                    invalid(`Invalid list mark at index ${i}`);
            }
            if (own.has(node)) {
                replaceEndInPlace(current, keep, add);
                if (isList)
                    replaceEndInPlace(marks, keep, addMarks);
            }
            else {
                const next = put(at, node, { ...block, [field]: replaceEnd(current, keep, add) });
                if (isList)
                    next.marks = replaceEnd(marks, keep, addMarks);
            }
            continue;
        }
        const { run, keep, add } = op;
        if (typeof add !== "string")
            invalid("text add must be a string");
        if (!isCount(keep))
            invalid("text keep must be a non-negative safe integer");
        const { runs } = block;
        // The code block or the run that has the text.
        let old = block;
        if (run === undefined) {
            if (type !== "code" || typeof block.text !== "string")
                invalid("text op without run requires code block");
        }
        else {
            if (!isCount(run))
                invalid("text run must be a non-negative safe integer");
            if (children !== RUNS)
                invalid("text op with run requires p, heading, or quote");
            if (!Array.isArray(runs) || run >= runs.length)
                invalid(`text run ${run} out of range`);
            old = runs[run];
            if (!isRecord(old) || typeof old.text !== "string")
                invalid(`Run ${run} at node ${at} has invalid text`);
        }
        const text = old.text;
        if (keep > text.length)
            invalid(`text keep ${keep} exceeds length ${text.length}`);
        if (splitsSurrogatePair(text, keep))
            invalid(`text keep ${keep} splits a UTF-16 surrogate pair`);
        const next = { ...old, text: (keep === text.length ? text : text.slice(0, keep)) + add };
        if (run === undefined)
            put(at, node, next);
        else if (own.has(node))
            runs[run] = next;
        else {
            const copy = runs.slice();
            copy[run] = next;
            put(at, node, { ...block, runs: copy });
        }
    }
    return nodes;
}
const copyEntry = (value) => (isRecord(value) ? { ...value } : value);
function copyList(values, copy = copyEntry) {
    if (!Array.isArray(values))
        return values;
    const out = new Array(values.length);
    for (let i = 0; i < values.length; i++)
        out[i] = copy(values[i]);
    return out;
}
const copyLists = (values) => copyList(values, copyList);
// The snapshot can come from anywhere, so a value of another shape stays as it is.
const COPIES = {
    runs: copyList,
    items: (items) => copyList(items, (item) => {
        if (Array.isArray(item))
            return copyList(item);
        return isRecord(item) && isRecord(item.action) ? { ...item, action: { ...item.action } } : copyEntry(item);
    }),
    header: copyLists,
    rows: (rows) => copyList(rows, copyLists),
    options: copyList,
    refs: copyList,
    kind: copyChartKind,
    labels: copyList,
    series: (series) => copyList(series, (entry) => (isRecord(entry) ? { ...entry, values: copyList(entry.values) } : entry)),
};
function copyBlock(block) {
    if (!isRecord(block))
        return block;
    const next = { ...block };
    for (const name in COPIES)
        if (blockFields(block)?.known.has(name))
            next[name] = COPIES[name](block[name]);
    if (block.type === "list" && next.ordered === false)
        delete next.ordered;
    return next;
}
/** Independent, mutable v1 blocks: the way back to 0.1.0 and to schema v1 consumers. */
export function answerSnapshotBlocks(snapshot) {
    if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes))
        invalid("Snapshot must be an object with a nodes array");
    return snapshot.nodes.map((node) => (isRecord(node) ? copyBlock(node.block) : node));
}
