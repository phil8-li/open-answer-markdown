const isObject = (value) => typeof value === "object" && value !== null;
function same(a, b) {
    while (Array.isArray(a) && Array.isArray(b) && a.length === 1 && b.length === 1) {
        a = a[0];
        b = b[0];
    }
    if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b))
        return Object.is(a, b);
    if (a === b)
        return true;
    for (const key in a)
        if (!same(a[key], b[key]))
            return false;
    for (const key in b)
        if (a[key] === undefined && b[key] !== undefined)
            return false;
    return true;
}
function print(value) {
    let arrays = 0;
    for (; Array.isArray(value) && value.length === 1; arrays++)
        value = value[0];
    if (Array.isArray(value))
        value = `[${value.map(print)}]`;
    else if (isObject(value))
        value = `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => JSON.stringify(key) + print(value[key]))}}`;
    else
        value = typeof value === "string" ? JSON.stringify(value) : Object.is(value, -0) ? "-0" : value;
    return `${arrays}:${value}`;
}
function match(previous, next) {
    const from = new Array(next.length).fill(undefined);
    let start = 0;
    let oldEnd = previous.length;
    let newEnd = next.length;
    while (start < oldEnd && start < newEnd && same(previous[start], next[start]))
        from[start] = start++;
    while (start < oldEnd && start < newEnd && same(previous[oldEnd - 1], next[newEnd - 1]))
        from[--newEnd] = --oldEnd;
    if (oldEnd > start && newEnd > start && oldEnd + newEnd > 2 * start + 2) {
        const places = new Map();
        while (oldEnd-- > start) {
            const text = print(previous[oldEnd]);
            const known = places.get(text);
            if (known)
                known.push(oldEnd);
            else
                places.set(text, [oldEnd]);
        }
        for (; start < newEnd; start++)
            from[start] = places.get(print(next[start]))?.pop();
    }
    return from;
}
function reuseNodes(old, next) {
    const keys = new Set();
    const previous = old.filter(({ key }) => !keys.has(key) && keys.add(key));
    const bare = (node) => ({ ...node, key: undefined });
    const from = match(previous.map(bare), next.map(bare));
    const used = new Set(from);
    let at = 0;
    const kept = next.map(({ block }, i) => {
        const equal = from[i];
        if (equal === undefined && (used.has(at) || previous[at]?.block.type !== block.type))
            at = previous.length;
        return previous[equal === undefined ? at++ : (at = equal + 1) - 1];
    });
    const taken = new Set(kept.map((old) => old?.key));
    const own = new Set(next.map((node) => node.key));
    return next.map((node, i) => {
        const old = kept[i];
        if (from[i] !== undefined)
            return old;
        let { key, block } = node;
        if (old) {
            key = old.key;
            if (same(old.block, block))
                block = old.block;
        }
        else {
            if (!taken.has(key))
                return node;
            for (let n = 1; taken.has(key) || own.has(key); n++)
                key = `${node.key}.${n}`;
        }
        return Object.freeze({ ...node, key, block });
    });
}
export function reuseAnswerBlocks(previous, next) {
    if (!Array.isArray(next)) {
        const { nodes, ...rest } = next;
        return Object.freeze({ ...rest, nodes: Object.freeze(reuseNodes(previous.nodes, nodes)) });
    }
    const from = match(previous, next);
    const used = new Set(from.map((at) => previous[at]));
    const free = new Set(used);
    return next.map((block, i) => {
        const old = previous[from[i]];
        return old && free.delete(old) ? old : used.has(block) ? { ...block } : block;
    });
}
