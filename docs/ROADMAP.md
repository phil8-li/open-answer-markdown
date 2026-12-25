# Roadmap

Open work, most useful first. Nothing here has a date. What is done is in the [changelog](../CHANGELOG.md).

1. **Measure on phones.** Time, memory and energy of `AnswerDocument` and of a view with a long table. Until then no text may claim a result for a device.
2. **Repeat the times on a quiet machine**, first the whole parse of a 1 MB table in Swift and the DOM update of a long paragraph.
3. **Schema v2 cell- and item-level `text` ops.** Open table rows and list items now parse incrementally, but v1 `children` ops still send the whole open row or item on the wire.
4. **Remaining degenerate unclosed markers.** Unclosed openers followed by completed spans now advance linearly; openers followed only by unmatched marker runs (such as `**` + repeated `[x] `) remain quadratic. See [Limits](LIMITS.md#costs-that-still-grow).
5. **Swift `text` changes with characters outside ASCII** count the whole string. A stored count needs a new field in the snapshot type.

Considered and not planned, because no use needs it now or there is no single right answer: raw HTML, reference links, formulas with one `$`, nested lists and quotes as trees, a plugin system in the grammar, merging the edits of two people, and saving the state of the parser. The text is the checkpoint.

A stricter `chart.kind`, without the array form of 0.1.0, waits for a schema v2.
