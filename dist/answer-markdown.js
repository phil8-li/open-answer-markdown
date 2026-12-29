import { advance, cloneAnswerBlock, closeBlock, continuation, diffBlock, freezeBlock, isAnswerContextReference, newState, readBlocks, rewrite, sameTree, } from "./answer-engine.js";
const grammarOf = (options) => ({
    streaming: !!options.streaming,
    ranges: !!options.includeRanges,
    legacyFences: !!options.legacyFences,
    extended: !!options.extendedMarkdown && !options.legacyFences,
    accept: options.acceptReference ?? isAnswerContextReference,
    fences: options.customFences,
    document: false,
});
export function parseAnswerMarkdown(text, options = {}) {
    return readBlocks(text, grammarOf(options)).blocks;
}
function mutableCopy(block) {
    const copy = cloneAnswerBlock(block);
    if (block.range)
        Object.defineProperty(copy, "range", { value: { ...block.range } });
    return copy;
}
/** Apply ordered patches in place, cloning only changed blocks for mutable consumers. */
export function applyAnswerBlockPatches(target, patches) {
    for (const patch of patches) {
        const { index, op } = patch;
        if (!Number.isInteger(index) || index < 0 || index > target.length ||
            (op === "append" && index !== target.length) ||
            (op === "replace" && index === target.length)) {
            throw new RangeError(`Cannot ${op} at block ${index} of ${target.length}`);
        }
        if (op === "truncate")
            target.length = index;
        else
            target[index] = mutableCopy(patch.block);
    }
    return target;
}
// The final blocks only grow, never mutate; a rewrite switches to a fresh array.
// Capture its length now, so even a first read many updates later is stable.
function updateView(final, tail, settledCount, patches) {
    const count = final.length;
    let snapshot;
    return {
        settledCount,
        patches,
        get blocks() {
            if (!snapshot) {
                const blocks = final.slice(0, count);
                for (const block of tail)
                    blocks.push(block);
                snapshot = Object.freeze(blocks);
            }
            return snapshot;
        },
    };
}
export function createAnswerMarkdownStream(options = {}) {
    const initial = grammarOf(options);
    let state = newState(initial);
    let extended = initial.extended;
    // The engine settles a block as soon as a later one starts. `settledCount` still reports only the
    // boundaries of 0.1.0: a blank line, a closed fence, a divider, or a heading without a pipe.
    let final = [];
    let tail = [];
    let chunks = 0;
    let invalidations = 0;
    let reparsedChars = 0;
    let updating = false;
    function update(input, delta) {
        // A host callback must not advance the stream between reading a boundary
        // and committing patches relative to that boundary.
        if (updating)
            throw new Error("Cannot update the same Markdown stream recursively");
        updating = true;
        try {
            // Text that only grew is a delta. The comparison is exact.
            const added = delta ? input : continuation(state, input);
            // Options are read for each update, as in 0.1.0: a host can change its policy between two of them.
            const grammar = grammarOf(options);
            if (grammar.extended !== extended) {
                return replaceText(delta ? state.all.head + state.all.small + input : input, grammar, true);
            }
            return added === undefined ? replaceText(input, grammar) : appendText(added, grammar);
        }
        finally {
            updating = false;
        }
    }
    // Patches for `blocks` at position `start`, against the blocks that were there. New blocks that say the same as
    // before become the old object. Blocks that only moved keep their own.
    function compare(blocks, old, start, patches, moved = false) {
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            const was = old(start + i);
            const same = was && diffBlock(was, block, !moved) === null && sameTree(was.range, block.range);
            if (!same)
                patches.push({ op: was ? "replace" : "append", index: start + i, block });
            if (moved)
                continue;
            if (same)
                blocks[i] = was;
            else
                freezeBlock(block);
        }
    }
    function appendText(input, grammar) {
        const step = advance(state, input, grammar);
        const start = final.length;
        const patches = [];
        compare(step.blocks, (i) => tail[i - start], start, patches);
        if (tail.length > step.blocks.length)
            patches.push({ op: "truncate", index: start + step.blocks.length });
        for (let i = 0; i < step.finals; i++) {
            closeBlock(step.blocks[i]);
            final.push(step.blocks[i]);
        }
        tail = step.finals ? step.blocks.slice(step.finals) : step.blocks;
        return commit(step.state, step.work, patches);
    }
    function replaceText(text, grammar, reset = false) {
        const step = reset ? { ...advance(newState(grammar), text, grammar), kept: 0, resume: -1, prefix: 0 }
            : rewrite(state, text, grammar);
        const { kept, resume, blocks } = step;
        const old = (i) => (i < final.length ? final[i] : tail[i - final.length]);
        const before = final.length + tail.length;
        const patches = [];
        compare(blocks, old, kept, patches);
        const after = resume < 0 ? [] : final.slice(resume).concat(tail);
        const next = kept + blocks.length;
        // The blocks after the change moved to other positions, unless the change has as many blocks as before.
        if (resume >= 0 && resume !== next)
            compare(after, old, next, patches, true);
        if (before > next + after.length)
            patches.push({ op: "truncate", index: next + after.length });
        if (step.prefix < state.v1.end)
            invalidations++;
        const all = final.slice(0, kept);
        for (const block of blocks)
            all.push(block);
        for (const block of after)
            all.push(block);
        final = all.slice(0, step.state.count);
        tail = all.slice(step.state.count);
        extended = grammar.extended;
        return commit(step.state, step.work, patches);
    }
    function commit(next, work, patches) {
        state = next;
        chunks++;
        reparsedChars += work;
        return updateView(final, tail, state.v1.count, patches);
    }
    const diff = (text) => update(text, false);
    const append = (delta) => update(delta, true);
    const push = (text) => diff(text).blocks;
    const stream = (text) => {
        diff(text);
        const blocks = new Array(final.length + tail.length);
        for (let i = 0; i < final.length; i++)
            blocks[i] = mutableCopy(final[i]);
        for (let i = 0; i < tail.length; i++)
            blocks[final.length + i] = mutableCopy(tail[i]);
        return blocks;
    };
    return Object.assign(stream, {
        push, diff, patch: diff, append, pushDelta: append,
        stats: () => ({
            chunks, settledBlocks: state.v1.count, invalidations, reparsedChars,
            totalChars: state.all.length,
        }),
    });
}
