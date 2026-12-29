import { advance, cloneAnswerBlock, closeBlock, continuation, diffBlock, freezeBlock, lazyList, newGrammar, newState, readBlocks, rewrite, } from "./answer-engine.js";
import { sameTree } from "./answer-shape.js";
export function parseAnswerMarkdown(text, options = {}) {
    return readBlocks(text, newGrammar(options)).blocks;
}
function mutableCopy(block) {
    const copy = cloneAnswerBlock(block);
    if (block.range)
        Object.defineProperty(copy, "range", { value: { ...block.range } });
    return copy;
}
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
export function createAnswerMarkdownStream(options = {}) {
    const initial = newGrammar(options);
    let state = newState(initial);
    let extended = initial.extended;
    let final = [];
    let tail = [];
    let chunks = 0;
    let invalidations = 0;
    let reparsedChars = 0;
    let updating = false;
    function update(input, delta) {
        if (updating)
            throw new Error("Cannot update the same Markdown stream recursively");
        updating = true;
        try {
            const added = delta ? input : continuation(state, input);
            const grammar = newGrammar(options);
            if (grammar.extended !== extended) {
                return replaceText(delta ? state.all.head + state.all.small + input : input, grammar, true);
            }
            return added === undefined ? replaceText(input, grammar) : appendText(added, grammar);
        }
        finally {
            updating = false;
        }
    }
    const old = (i) => (i < final.length ? final[i] : tail[i - final.length]);
    function compare(blocks, start, patches, moved = false) {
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
        const before = final.length + tail.length;
        const patches = [];
        compare(step.blocks, final.length, patches);
        for (let i = 0; i < step.finals; i++) {
            closeBlock(step.blocks[i]);
            final.push(step.blocks[i]);
        }
        tail = step.finals ? step.blocks.slice(step.finals) : step.blocks;
        return commit(step.state, step.work, patches, before);
    }
    function replaceText(text, grammar, reset = false) {
        const step = reset ? { ...advance(newState(grammar), text, grammar), kept: 0, resume: -1, prefix: 0 }
            : rewrite(state, text, grammar);
        const { kept, resume, blocks } = step;
        const before = final.length + tail.length;
        const patches = [];
        compare(blocks, kept, patches);
        const after = resume < 0 ? [] : final.slice(resume).concat(tail);
        const next = kept + blocks.length;
        if (resume >= 0 && resume !== next)
            compare(after, next, patches, true);
        if (step.prefix < state.v1.end)
            invalidations++;
        const all = final.slice(0, kept).concat(blocks, after);
        final = all.slice(0, step.state.count);
        tail = all.slice(step.state.count);
        extended = grammar.extended;
        return commit(step.state, step.work, patches, before);
    }
    function commit(next, work, patches, before) {
        const count = final.length + tail.length;
        if (before > count)
            patches.push({ op: "truncate", index: count });
        state = next;
        chunks++;
        reparsedChars += work;
        const blocks = lazyList({ list: final, size: final.length, tail });
        return { settledCount: state.v1.count, patches, get blocks() { return blocks(); } };
    }
    const diff = (text) => update(text, false);
    const append = (delta) => update(delta, true);
    const push = (text) => diff(text).blocks;
    const stream = (text) => {
        diff(text);
        return final.concat(tail).map(mutableCopy);
    };
    return Object.assign(stream, {
        push, diff, patch: diff, append, pushDelta: append,
        stats: () => ({
            chunks, settledBlocks: state.v1.count, invalidations, reparsedChars,
            totalChars: state.all.length,
        }),
    });
}
