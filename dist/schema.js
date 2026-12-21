export const ANSWER_BLOCK_SCHEMA_VERSION = 1;
const CHART_KINDS = new Set(["bar", "line", "area", "pie"]);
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
const ACTION_KEYS = new Set(["label", "href"]);
const TOOL_KEYS = new Set(["tool", "target"]);
const SERIES_KEYS = new Set(["label", "values"]);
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
function describeValue(value) {
    if (typeof value === "string")
        return JSON.stringify(value);
    if (value === null)
        return "null";
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "undefined") {
        return `${value}`;
    }
    return typeof value;
}
function isPlainRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function checkAllowedKeys(obj, allowed, path, errors) {
    for (const key of Object.keys(obj)) {
        if (obj[key] !== undefined && !allowed.has(key)) {
            errors.push({ path: `${path}.${key}`, message: `Unexpected property "${key}"` });
        }
    }
}
function validateRun(value, path, errors) {
    if (!isPlainRecord(value)) {
        errors.push({ path, message: "Expected an AnswerRun object" });
        return;
    }
    checkAllowedKeys(value, RUN_KEYS, path, errors);
    if (typeof value.text !== "string") {
        errors.push({ path: `${path}.text`, message: "Expected string" });
    }
    for (const flag of ["link", "bold", "italic", "code"]) {
        if (value[flag] !== undefined && typeof value[flag] !== "boolean") {
            errors.push({ path: `${path}.${flag}`, message: "Expected boolean" });
        }
    }
    for (const field of ["href", "ref"]) {
        if (value[field] !== undefined && typeof value[field] !== "string") {
            errors.push({ path: `${path}.${field}`, message: "Expected string" });
        }
    }
}
function validateRuns(value, path, errors) {
    if (!Array.isArray(value) || value.length === 0) {
        errors.push({ path, message: "Expected non-empty array of AnswerRun" });
        return;
    }
    for (let i = 0; i < value.length; i++) {
        validateRun(value[i], `${path}[${i}]`, errors);
    }
}
function resolveChartKind(value) {
    let current = value;
    const seen = new Set();
    while (Array.isArray(current)) {
        if (current.length !== 1 || seen.has(current))
            return null;
        seen.add(current);
        current = current[0];
    }
    if (typeof current === "string" && CHART_KINDS.has(current)) {
        return current;
    }
    return null;
}
function isNonBlankBoundedString(value, maxLength) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}
function validateBlock(block, path, errors) {
    if (!isPlainRecord(block)) {
        errors.push({ path, message: "Expected an AnswerBlock object" });
        return;
    }
    if (typeof block.type !== "string" || !Object.hasOwn(BLOCK_KEYS, block.type)) {
        errors.push({
            path: `${path}.type`,
            message: `Unknown or invalid block type (${describeValue(block.type)})`,
        });
        return;
    }
    checkAllowedKeys(block, BLOCK_KEYS[block.type], path, errors);
    switch (block.type) {
        case "p":
        case "quote":
            validateRuns(block.runs, `${path}.runs`, errors);
            return;
        case "heading":
            if (block.level !== 1 && block.level !== 2 && block.level !== 3) {
                errors.push({ path: `${path}.level`, message: "Expected heading level 1, 2, or 3" });
            }
            validateRuns(block.runs, `${path}.runs`, errors);
            return;
        case "list":
            if (block.ordered !== undefined && typeof block.ordered !== "boolean") {
                errors.push({ path: `${path}.ordered`, message: "Expected boolean" });
            }
            if (!Array.isArray(block.items) || block.items.length === 0) {
                errors.push({ path: `${path}.items`, message: "Expected non-empty array of list items" });
            }
            else {
                for (let i = 0; i < block.items.length; i++) {
                    validateRuns(block.items[i], `${path}.items[${i}]`, errors);
                }
            }
            return;
        case "code":
            if (typeof block.text !== "string") {
                errors.push({ path: `${path}.text`, message: "Expected string" });
            }
            if (block.lang !== undefined && typeof block.lang !== "string") {
                errors.push({ path: `${path}.lang`, message: "Expected string" });
            }
            return;
        case "table":
            if (!Array.isArray(block.header) || block.header.length === 0) {
                errors.push({ path: `${path}.header`, message: "Expected non-empty array of header cells" });
            }
            else {
                for (let i = 0; i < block.header.length; i++) {
                    validateRuns(block.header[i], `${path}.header[${i}]`, errors);
                }
            }
            if (!Array.isArray(block.rows)) {
                errors.push({ path: `${path}.rows`, message: "Expected array of table rows" });
            }
            else {
                for (let r = 0; r < block.rows.length; r++) {
                    const row = block.rows[r];
                    if (!Array.isArray(row)) {
                        errors.push({ path: `${path}.rows[${r}]`, message: "Expected array of table cells" });
                    }
                    else {
                        for (let c = 0; c < row.length; c++) {
                            validateRuns(row[c], `${path}.rows[${r}][${c}]`, errors);
                        }
                    }
                }
            }
            return;
        case "divider":
            return;
        case "options":
            if (block.prompt !== undefined && typeof block.prompt !== "string") {
                errors.push({ path: `${path}.prompt`, message: "Expected string" });
            }
            if (!Array.isArray(block.options) || block.options.length === 0) {
                errors.push({ path: `${path}.options`, message: "Expected non-empty array of options" });
            }
            else {
                for (let i = 0; i < block.options.length; i++) {
                    const opt = block.options[i];
                    const optPath = `${path}.options[${i}]`;
                    if (!isPlainRecord(opt)) {
                        errors.push({ path: optPath, message: "Expected an AnswerOption object" });
                        continue;
                    }
                    checkAllowedKeys(opt, OPTION_KEYS, optPath, errors);
                    if (typeof opt.label !== "string") {
                        errors.push({ path: `${optPath}.label`, message: "Expected string" });
                    }
                    if (typeof opt.prompt !== "string") {
                        errors.push({ path: `${optPath}.prompt`, message: "Expected string" });
                    }
                    for (const field of ["description", "icon", "accent", "rationale"]) {
                        if (opt[field] !== undefined && typeof opt[field] !== "string") {
                            errors.push({ path: `${optPath}.${field}`, message: "Expected string" });
                        }
                    }
                    if (opt.recommended !== undefined && typeof opt.recommended !== "boolean") {
                        errors.push({ path: `${optPath}.recommended`, message: "Expected boolean" });
                    }
                }
            }
            return;
        case "insights":
            if (!Array.isArray(block.items) || block.items.length === 0) {
                errors.push({ path: `${path}.items`, message: "Expected non-empty array of insights" });
            }
            else {
                for (let i = 0; i < block.items.length; i++) {
                    const item = block.items[i];
                    const itemPath = `${path}.items[${i}]`;
                    if (!isPlainRecord(item)) {
                        errors.push({ path: itemPath, message: "Expected an AnswerInsight object" });
                        continue;
                    }
                    checkAllowedKeys(item, INSIGHT_KEYS, itemPath, errors);
                    if (typeof item.label !== "string") {
                        errors.push({ path: `${itemPath}.label`, message: "Expected string" });
                    }
                    if (typeof item.value !== "string") {
                        errors.push({ path: `${itemPath}.value`, message: "Expected string" });
                    }
                    if (item.description !== undefined && typeof item.description !== "string") {
                        errors.push({ path: `${itemPath}.description`, message: "Expected string" });
                    }
                    if (item.action !== undefined) {
                        if (!isPlainRecord(item.action)) {
                            errors.push({ path: `${itemPath}.action`, message: "Expected action object" });
                        }
                        else {
                            checkAllowedKeys(item.action, ACTION_KEYS, `${itemPath}.action`, errors);
                            if (typeof item.action.label !== "string") {
                                errors.push({ path: `${itemPath}.action.label`, message: "Expected string" });
                            }
                            if (typeof item.action.href !== "string") {
                                errors.push({ path: `${itemPath}.action.href`, message: "Expected string" });
                            }
                        }
                    }
                }
            }
            return;
        case "tools":
            if (!Array.isArray(block.items) || block.items.length === 0) {
                errors.push({ path: `${path}.items`, message: "Expected non-empty array of tool runs" });
            }
            else {
                for (let i = 0; i < block.items.length; i++) {
                    const item = block.items[i];
                    const itemPath = `${path}.items[${i}]`;
                    if (!isPlainRecord(item)) {
                        errors.push({ path: itemPath, message: "Expected an AnswerToolRun object" });
                        continue;
                    }
                    checkAllowedKeys(item, TOOL_KEYS, itemPath, errors);
                    if (typeof item.tool !== "string") {
                        errors.push({ path: `${itemPath}.tool`, message: "Expected string" });
                    }
                    if (item.target !== undefined && typeof item.target !== "string") {
                        errors.push({ path: `${itemPath}.target`, message: "Expected string" });
                    }
                }
            }
            return;
        case "context":
            if (!Array.isArray(block.refs) || block.refs.length === 0) {
                errors.push({ path: `${path}.refs`, message: "Expected non-empty array of ref strings" });
            }
            else {
                for (let i = 0; i < block.refs.length; i++) {
                    if (typeof block.refs[i] !== "string") {
                        errors.push({ path: `${path}.refs[${i}]`, message: "Expected string" });
                    }
                }
            }
            return;
        case "chart": {
            if (!isNonBlankBoundedString(block.title, 240)) {
                errors.push({ path: `${path}.title`, message: "Expected non-blank string (<= 240 UTF-16 units)" });
            }
            const canonicalKind = resolveChartKind(block.kind);
            if (!canonicalKind) {
                errors.push({ path: `${path}.kind`, message: 'Expected chart kind "bar", "line", "area", or "pie"' });
            }
            let labelCount = null;
            if (!Array.isArray(block.labels) || block.labels.length === 0 || block.labels.length > 200) {
                errors.push({ path: `${path}.labels`, message: "Expected array of 1..200 non-blank labels" });
            }
            else {
                labelCount = block.labels.length;
                for (let i = 0; i < block.labels.length; i++) {
                    if (!isNonBlankBoundedString(block.labels[i], 240)) {
                        errors.push({
                            path: `${path}.labels[${i}]`,
                            message: "Expected non-blank string (<= 240 UTF-16 units)",
                        });
                    }
                }
            }
            if (!Array.isArray(block.series) || block.series.length === 0 || block.series.length > 12) {
                errors.push({ path: `${path}.series`, message: "Expected array of 1..12 series" });
            }
            else {
                if (canonicalKind === "pie" && block.series.length !== 1) {
                    errors.push({ path: `${path}.series`, message: "Pie chart must have exactly 1 series" });
                }
                for (let i = 0; i < block.series.length; i++) {
                    const entry = block.series[i];
                    const entryPath = `${path}.series[${i}]`;
                    if (!isPlainRecord(entry)) {
                        errors.push({ path: entryPath, message: "Expected a chart series object" });
                        continue;
                    }
                    checkAllowedKeys(entry, SERIES_KEYS, entryPath, errors);
                    if (!isNonBlankBoundedString(entry.label, 240)) {
                        errors.push({
                            path: `${entryPath}.label`,
                            message: "Expected non-blank string (<= 240 UTF-16 units)",
                        });
                    }
                    if (!Array.isArray(entry.values)) {
                        errors.push({ path: `${entryPath}.values`, message: "Expected array of finite numbers" });
                    }
                    else {
                        if (labelCount !== null && entry.values.length !== labelCount) {
                            errors.push({
                                path: `${entryPath}.values`,
                                message: `Expected ${labelCount} values to match labels length, got ${entry.values.length}`,
                            });
                        }
                        for (let v = 0; v < entry.values.length; v++) {
                            const num = entry.values[v];
                            if (typeof num !== "number" || !Number.isFinite(num)) {
                                errors.push({ path: `${entryPath}.values[${v}]`, message: "Expected finite number" });
                            }
                            else if (canonicalKind === "pie" && num < 0) {
                                errors.push({
                                    path: `${entryPath}.values[${v}]`,
                                    message: "Pie chart values must be non-negative",
                                });
                            }
                        }
                    }
                }
            }
            return;
        }
    }
}
export function validateAnswerBlocks(blocks) {
    const errors = [];
    if (!Array.isArray(blocks)) {
        errors.push({ path: "$", message: "Expected an array of AnswerBlock objects" });
        return { valid: false, schemaVersion: ANSWER_BLOCK_SCHEMA_VERSION, errors };
    }
    for (let i = 0; i < blocks.length; i++) {
        validateBlock(blocks[i], `$[${i}]`, errors);
    }
    return {
        valid: errors.length === 0,
        schemaVersion: ANSWER_BLOCK_SCHEMA_VERSION,
        errors,
    };
}
