import { ANSWER_CHANGE_VERSION, AnswerDocumentError, } from "./answer-document-types.js";
import { advance, closeBlock, continuation, defineShared, diffBlock, diffParts, freezeBlock, isAnswerContextReference, newState, ownList, partsOf, readBlocks, reading, rewrite, sameMarks, sameTree, sharedAt, sharedFrom, sharedLength, wellFormed, } from "./answer-engine.js";
const MAX_CHARS = 16_777_216;
const grammarOf = (options, streaming) => ({
    streaming,
    ranges: false,
    legacyFences: false,
    extended: true,
    accept: options.acceptReference ?? isAnswerContextReference,
    fences: options.customFences,
    document: true,
});
function checkLength(length, limit = MAX_CHARS) {
    if (!(length <= limit)) {
        throw new AnswerDocumentError("limit", `The text would have ${length} UTF-16 units and maxChars is ${limit}. Finish this document or start a new one.`);
    }
}
const MARKS = Symbol("marks");
const marksOf = (node) => node[MARKS];
function newNode(key, isSettled, block, facts) {
    const node = { key, settled: isSettled, block };
    if (facts.indent)
        node.indent = facts.indent;
    if (facts.marks) {
        defineShared(node, "marks", facts.marks);
        Object.defineProperty(node, MARKS, { value: facts.marks });
    }
    if (facts.info !== undefined)
        node.info = facts.info;
    if (facts.dropped)
        node.dropped = facts.dropped;
    return Object.freeze(node);
}
const settledNode = (node, isSettled) => newNode(node.key, isSettled, node.block, {
    start: 0, indent: node.indent ?? 0, marks: marksOf(node), info: node.info, dropped: node.dropped ?? 0,
});
const SHORT = 48;
class Changes {
    ops = [];
    nodes = [];
    start;
    isV2;
    splice;
    settles = [];
    constructor(start, isV2) {
        this.start = start;
        this.isV2 = isV2;
    }
    get at() {
        return this.start + this.nodes.length;
    }
    open() {
        if (!this.splice)
            this.ops.push((this.splice = { op: "splice", at: this.at, remove: 0, nodes: [] }));
        return this.splice;
    }
    skip(nodes) {
        this.splice = undefined;
        for (const node of nodes)
            this.nodes.push(node);
    }
    remove() {
        this.open().remove++;
    }
    insert(node) {
        this.open().nodes.push(node);
        this.nodes.push(node);
    }
    update(old, { block, facts, settled }) {
        const marks = marksOf(old);
        const sameFacts = (old.indent ?? 0) === facts.indent && old.info === facts.info && (old.dropped ?? 0) === facts.dropped;
        const diff = sameFacts ? diffBlock(old.block, block, true, true) : undefined;
        const common = marks && facts.marks && diff !== undefined ? sameMarks(marks, facts.marks) : 0;
        const sameList = !facts.marks || (marks && common === sharedLength(marks) && common === sharedLength(facts.marks));
        if (diff === null && sameList) {
            if (old.settled === settled)
                return this.skip([old]);
            const node = settledNode(old, settled);
            if (old.settled)
                return this.replace(node);
            this.settle();
            return this.skip([node]);
        }
        freezeBlock(block);
        const node = newNode(old.key, settled, block, facts);
        if (old.settled || diff === undefined || !this.patch(old.block, block, facts, diff, common))
            return this.replace(node);
        if (settled)
            this.settle();
        this.skip([node]);
    }
    replace(node) {
        this.remove();
        this.insert(node);
    }
    settle() {
        const last = this.settles.at(-1);
        if (last && last.at + last.count === this.at)
            last.count++;
        else
            this.settles.push({ op: "settle", at: this.at, count: 1 });
    }
    patch(old, block, facts, diff, common) {
        const at = this.at;
        if (block.type === "code") {
            this.ops.push({ op: "text", at, ...diff.text });
            return true;
        }
        const left = partsOf(old);
        const right = partsOf(block);
        if (block.type === "p" || block.type === "quote" || block.type === "heading") {
            this.runs({}, left, right, diff);
            return true;
        }
        if (block.type !== "list" && block.type !== "table")
            return false;
        const isList = block.type === "list";
        let keep = isList ? Math.min(diff ? diff.keep : common, common) : diff.keep;
        if (this.isV2 && (!isList || common > keep) && this.child(isList, keep, left, right, diff?.runs)) {
            keep++;
            if (sharedLength(left) === keep && sharedLength(right) === keep)
                return true;
        }
        this.ops.push({
            op: "children", at, keep, add: sharedFrom(right, keep),
            ...(isList && { marks: sharedFrom(facts.marks, keep) }),
        });
        return true;
    }
    runs(place, left, right, { keep, text }) {
        const { at } = this;
        if (text) {
            const isLast = sharedLength(left) === keep + 1 && sharedLength(right) === keep + 1;
            if (isLast || text.keep >= SHORT) {
                this.ops.push({ op: "text", at, ...place, run: keep, ...text });
                if (isLast)
                    return;
                keep++;
            }
        }
        this.ops.push({ op: "children", at, ...place, keep, add: sharedFrom(right, keep) });
    }
    child(isList, index, left, right, known) {
        const was = sharedAt(left, index);
        const now = sharedAt(right, index);
        if (!was || !now)
            return false;
        let { cell, from, to, diff } = known ?? { cell: 0 };
        if (!known) {
            while (!isList && cell < was.length && cell < now.length && sameTree(was[cell], now[cell]))
                cell++;
            const [a, b] = (isList ? [was, now] : [was[cell], now[cell]]);
            if (a && b)
                diff = diffParts((from = ownList(a)), (to = ownList(b)), false, true, true) ?? undefined;
        }
        if (diff) {
            if (!cell && !diff.keep && !(diff.text && diff.text.keep >= SHORT))
                return false;
            this.runs(isList ? { item: index } : { row: index, cell }, from, to, diff);
            cell++;
        }
        if (!isList && (was.length > cell || now.length > cell)) {
            this.ops.push({ op: "children", at: this.at, row: index, keep: cell, add: now.slice(cell) });
        }
        return true;
    }
    finish() {
        return [...this.ops, ...this.settles];
    }
}
export function createAnswerDocument(options = {}) {
    const { changeVersion = ANSWER_CHANGE_VERSION } = options;
    if (changeVersion !== 1 && changeVersion !== 2)
        throw new RangeError("changeVersion must be 1 or 2");
    const isV2 = changeVersion === 2;
    const grammar = grammarOf(options, true);
    const lastGrammar = grammarOf(options, false);
    const { maxChars } = options;
    let state = newState(grammar);
    let final = [];
    let open = [];
    let paused;
    let revision = 0;
    let withheld = 0;
    let rewrites = 0;
    let parsed = 0;
    let half = "";
    let updating = false;
    let current;
    function guard(update) {
        if (updating) {
            throw new AnswerDocumentError("recursive", "A callback of this document called append, sync or finish. Return from the callback first.");
        }
        updating = true;
        try {
            return update();
        }
        finally {
            updating = false;
        }
    }
    function commit(ops, isFinished, rejected) {
        const from = revision;
        const change = {
            v: changeVersion, from, to: from, ops: ops,
            ...(isFinished !== !!paused ? { finished: isFinished } : {}),
            ...(rejected !== withheld ? { withheld: rejected } : {}),
        };
        if (!ops.length && change.finished === undefined && change.withheld === undefined)
            return change;
        withheld = rejected;
        revision++;
        current = undefined;
        return { ...change, to: revision };
    }
    function readStep(step, all) {
        const changes = new Changes(final.length, isV2);
        const slots = [];
        let i = 0;
        for (let j = 0; j < step.blocks.length; j++) {
            const facts = step.facts[j];
            while (i < open.length && open[i].start < facts.start) {
                changes.remove();
                i++;
            }
            const fresh = { block: step.blocks[j], facts, settled: all || j < step.finals };
            const old = i < open.length && open[i].start === facts.start ? open[i++].node : undefined;
            const node = write(changes, old, fresh, rewrites);
            step.blocks[j] = node.block;
            slots.push({ node, start: facts.start });
        }
        for (; i < open.length; i++)
            changes.remove();
        return { changes, slots };
    }
    function write(changes, old, fresh, rewrite) {
        if (old)
            changes.update(old, fresh);
        else {
            const { block, facts, settled } = fresh;
            freezeBlock(block);
            changes.insert(newNode(rewrite ? `${facts.start}.${rewrite}` : `${facts.start}`, settled, block, facts));
        }
        const node = changes.nodes[changes.nodes.length - 1];
        if (node.settled)
            closeBlock(node.block);
        return node;
    }
    function grow(text, rest) {
        const step = advance(state, text, grammar, rest !== "");
        const { changes, slots } = readStep(step, false);
        const change = commit(changes.finish(), false, step.withheld);
        for (let i = 0; i < step.finals; i++)
            final.push(slots[i].node);
        open = step.finals ? slots.slice(step.finals) : slots;
        paused = undefined;
        state = step.state;
        parsed += step.work;
        half = rest;
        return change;
    }
    function replace(text, rest) {
        const read = rewrite(state, text, grammar, rest !== "");
        const total = final.length + open.length;
        const nodeAt = (i) => (i < final.length ? final[i] : open[i - final.length].node);
        const end = read.resume < 0 ? total : read.resume;
        const changes = new Changes(read.kept, isV2);
        let i = read.kept;
        let paired = true;
        for (let j = 0; j < read.blocks.length; j++) {
            const fresh = { block: read.blocks[j], facts: read.facts[j], settled: j < read.finals };
            paired &&= i < end && nodeAt(i).block.type === fresh.block.type;
            write(changes, paired ? nodeAt(i++) : undefined, fresh, rewrites + 1);
        }
        for (; i < end; i++)
            changes.remove();
        const shift = text.length - state.all.length;
        const nodes = final.slice(0, read.kept);
        let tail;
        if (read.resume < 0) {
            for (let j = 0; j < read.finals; j++)
                nodes.push(changes.nodes[j]);
            tail = read.facts.slice(read.finals).map(({ start }, j) => ({ node: changes.nodes[read.finals + j], start }));
        }
        else {
            for (const node of changes.nodes)
                nodes.push(node);
            const after = final.slice(read.resume);
            changes.skip(after);
            for (const node of after)
                nodes.push(node);
            tail = (paused ?? open).map(({ node, start }) => ({ node, start: start + shift }));
            if (paused)
                reopen(changes, tail, shift);
        }
        const change = commit(changes.finish(), false, read.withheld);
        final = nodes;
        open = tail;
        paused = undefined;
        state = read.state;
        rewrites++;
        parsed += read.work;
        half = rest;
        return change;
    }
    function reopen(changes, tail, shift) {
        let i = 0;
        for (const slot of tail) {
            for (; i < open.length && open[i].start + shift < slot.start; i++)
                changes.remove();
            if (i < open.length && open[i].start + shift === slot.start) {
                if (open[i].node === slot.node)
                    changes.skip([slot.node]);
                else {
                    changes.remove();
                    changes.insert(slot.node);
                }
                i++;
            }
            else
                changes.insert(slot.node);
        }
        for (; i < open.length; i++)
            changes.remove();
    }
    function split(text) {
        const last = text.charCodeAt(text.length - 1);
        return last >= 0xd800 && last <= 0xdbff ? [text.slice(0, -1), text.slice(-1)] : [text, ""];
    }
    return {
        append: (delta) => guard(() => {
            if (paused)
                throw new AnswerDocumentError("finished", "append after finish. Call sync with the full text, or start a new document.");
            checkLength(state.all.length + half.length + delta.length, maxChars);
            if (!delta)
                return commit([], false, withheld);
            const [text, rest] = split(half + delta);
            return grow(wellFormed(text), rest);
        }),
        sync: (full) => guard(() => {
            checkLength(full.length, maxChars);
            const [raw, rest] = split(full);
            const text = wellFormed(raw);
            const known = state.all.length;
            const added = !half || full[known] === half ? continuation(state, text) : undefined;
            if (added === undefined)
                return replace(text, rest);
            return grow(added, rest);
        }),
        finish: () => guard(() => {
            if (paused)
                return commit([], true, withheld);
            const step = advance(state, half ? "\ufffd" : "", lastGrammar, false, true);
            const { changes, slots } = readStep(step, true);
            const change = commit(changes.finish(), true, step.withheld);
            paused = open;
            open = slots;
            state = { ...state, verdict: step.state.verdict };
            parsed += step.work;
            return change;
        }),
        snapshot() {
            if (!current) {
                const count = final.length;
                const [settledNodes, openNodes] = [final, open];
                let nodes;
                current = Object.freeze({
                    v: ANSWER_CHANGE_VERSION, revision, finished: !!paused, withheld,
                    get nodes() {
                        if (!nodes) {
                            nodes = Object.freeze(settledNodes.slice(0, count).concat(openNodes.map(({ node }) => node)));
                        }
                        return nodes;
                    },
                });
            }
            return current;
        },
        stats: () => ({
            revision, chars: state.all.length + half.length,
            held: paused ? 0 : state.all.length + half.length - state.hold.shown,
            nodes: final.length + open.length, settled: final.length + (paused ? open.length : 0), parsed, rewrites,
        }),
    };
}
export function readAnswerNodes(text, finished, options = {}) {
    const boundaries = [];
    const out = readBlocks(text, grammarOf(options, !finished), {
        ...reading(),
        settle(offset) {
            boundaries.push({ offset, count: this.blocks.length });
            return false;
        },
    });
    const count = finished ? out.blocks.length : boundaries.at(-1)?.count ?? 0;
    return {
        withheld: out.withheld, boundaries,
        nodes: out.blocks.map((block, i) => {
            freezeBlock(block);
            return newNode(`${out.facts[i].start}`, i < count, block, out.facts[i]);
        }),
    };
}
export function parseAnswerDocument(text, options = {}) {
    checkLength(text.length, options.maxChars);
    const { withheld, nodes } = readAnswerNodes(wellFormed(text), true, options);
    return Object.freeze({ v: ANSWER_CHANGE_VERSION, revision: 1, finished: true, withheld, nodes: Object.freeze(nodes) });
}
