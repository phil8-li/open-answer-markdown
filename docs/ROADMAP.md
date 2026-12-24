# Roadmap

Open work, most useful first. Nothing here has a date. What is done is in the [changelog](../CHANGELOG.md).

1. **Measure on phones.** Time, memory and energy of `AnswerDocument` and of a view with a long table. Until then no text may claim a result for a device.
2. **Repeat the times on a quiet machine**, first the whole parse of a 1 MB table in Swift and the DOM update of a long paragraph.
3. **Open lines.** A list item, a table row or a heading is read again for each update until its line ends. That costs most for small pieces and long rows. A checkpoint inside the line would end it.
4. **Marked-up text after an open mark** that never closes is read again. It needs a rule that gives the same result as today.
5. **Swift `text` changes with characters outside ASCII** count the whole string. A stored count needs a new field in the snapshot type.

Considered and not planned, because no use needs it now or there is no single right answer: raw HTML, reference links, formulas with one `$`, nested lists and quotes as trees, a plugin system in the grammar, merging the edits of two people, and saving the state of the parser. The text is the checkpoint.

A stricter `chart.kind`, without the array form of 0.1.0, waits for a schema v2.
