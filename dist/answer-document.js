import { ANSWER_CHANGE_VERSION, AnswerDocumentError, } from "./answer-document-types.js";
import { advance, childrenFrom, closeBlock, continuation, defineShared, diffBlock, freezeBlock, isAnswerContextReference, newState, readBlocks, reading, rewrite, sameMarks, sharedFrom, sharedLength, wellFormed, } from "./answer-engine.js";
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
    // Written so that NaN allows nothing, instead of everything.
    if (!(length <= limit)) {
        throw new AnswerDocumentError("limit", `The text would have ${length} UTF-16 units and maxChars is ${limit}. Finish this document or start a new one.`);
    }
}
// The growing list behind `marks`, kept on the node out of sight of copies, comparisons and JSON.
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
/** The same node with another flag. */
const settledNode = (node, isSettled) => newNode(node.key, isSettled, node.block, {
    start: 0, indent: node.indent ?? 0, marks: marksOf(node), info: node.info, dropped: node.dropped ?? 0,
});
/** A text op costs about 50 characters more than the runs it saves are worth when they are short. */
const SHORT = 48;
/** Writes ops from the comparison of old and new nodes in order. Positions count the nodes that are already new. */
class Changes {
    ops = [];
    nodes = [];
    start;
    splice;
    settles = [];
    constructor(start) {
        this.start = start;
    }
    get at() {
        return this.start + this.nodes.length;
    }
    open() {
        if (!this.splice)
            this.ops.push((this.splice = { op: "splice", at: this.at, remove: 0, nodes: [] }));
        return this.splice;
    }
    /** Continue at another position. The nodes between do not change. */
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
    /** The new version of `old`. It keeps the key. */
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
        const text = diff?.text;
        if (block.type === "code") {
            this.ops.push({ op: "text", at, ...text });
            return true;
        }
        if (block.type === "list") {
            const keep = Math.min(diff ? diff.keep : common, common);
            this.ops.push({ op: "children", at, keep, add: childrenFrom(block, keep), marks: sharedFrom(facts.marks, keep) });
            return true;
        }
        if (block.type !== "table" && block.type !== "p" && block.type !== "quote" && block.type !== "heading")
            return false;
        let keep = diff.keep;
        if (text) {
            const rest = childrenFrom(block, keep + 1);
            const isLast = !rest.length && childrenFrom(old, keep + 1).length === 0;
            if (isLast || text.keep >= SHORT) {
                this.ops.push({ op: "text", at, run: keep, ...text });
                if (isLast)
                    return true;
                keep++;
            }
        }
        this.ops.push({ op: "children", at, keep, add: childrenFrom(block, keep) });
        return true;
    }
    finish() {
        return [...this.ops, ...this.settles];
    }
}
export function createAnswerDocument(options = {}) {
    const grammar = grammarOf(options, true);
    const lastGrammar = grammarOf(options, false);
    const { maxChars } = options;
    let state = newState(grammar);
    // Final nodes only grow, so a snapshot captures the length. A rewrite switches to a fresh array.
    let final = [];
    let open = [];
    /** The open region before `finish`, which `sync` goes back to. */
    let paused;
    let revision = 0;
    let withheld = 0;
    let rewrites = 0;
    let parsed = 0;
    /** The first half of a surrogate pair. It waits for the second. */
    let half = "";
    let updating = false;
    let current;
    function guard(update) {
        // A host callback must not change the document between a read and the commit of that read.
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
            v: ANSWER_CHANGE_VERSION, from, to: from, ops,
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
    // New versions of the open nodes. While text only grows, the block that starts at the same place keeps its key.
    function readStep(step, all) {
        const changes = new Changes(final.length);
        const slots = [];
        let i = 0;
        for (let j = 0; j < step.blocks.length; j++) {
            const facts = step.facts[j];
            while (i < open.length && open[i].start < facts.start) {
                changes.remove();
                i++;
            }
            const fresh = { block: step.blocks[j], facts, settled: all || j < step.finals };
            if (i < open.length && open[i].start === facts.start)
                changes.update(open[i++].node, fresh);
            else
                changes.insert(insertion(fresh));
            const node = changes.nodes[changes.nodes.length - 1];
            if (node.settled)
                closeBlock(node.block);
            slots.push({ node, start: facts.start });
        }
        for (; i < open.length; i++)
            changes.remove();
        return { changes, slots };
    }
    function insertion({ block, facts, settled }, rewrite = rewrites) {
        freezeBlock(block);
        return newNode(rewrite ? `${facts.start}.${rewrite}` : `${facts.start}`, settled, block, facts);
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
        const changes = new Changes(read.kept);
        let i = read.kept;
        // Old and new nodes between the change and the place where the old ones go on pair by position, while the types match.
        let paired = true;
        for (let j = 0; j < read.blocks.length; j++) {
            const fresh = { block: read.blocks[j], facts: read.facts[j], settled: j < read.finals };
            paired &&= i < end && nodeAt(i).block.type === fresh.block.type;
            if (paired)
                changes.update(nodeAt(i++), fresh);
            else
                changes.insert(insertion(fresh, rewrites + 1));
            const node = changes.nodes[changes.nodes.length - 1];
            if (node.settled)
                closeBlock(node.block);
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
    // The document was finished, so its last nodes were read as final. Go back to how they were before.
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
    /** Text without an open half of a surrogate pair at its end, and that half. */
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
            // The text can go on after `sync`. The host is not asked again about a last line that stays the same.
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
                            const all = settledNodes.slice(0, count);
                            for (const slot of openNodes)
                                all.push(slot.node);
                            nodes = Object.freeze(all);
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
/** Internal: the nodes of `text`, read once from the start. The document must agree with it after every call. */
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
/** Read a stored answer: finished, at revision 1. */
export function parseAnswerDocument(text, options = {}) {
    checkLength(text.length, options.maxChars);
    const { withheld, nodes } = readAnswerNodes(wellFormed(text), true, options);
    return Object.freeze({ v: ANSWER_CHANGE_VERSION, revision: 1, finished: true, withheld, nodes: Object.freeze(nodes) });
}
