# Roadmap

Open work, most useful first. Nothing here has a date. What is done is in the [changelog](../CHANGELOG.md).

1. **Measure on phones.** Time, memory and energy of `AnswerDocument` and of a view with a long wide table. The Swift 6 / SwiftUI harness is ready in [`examples/phone-benchmark/`](../examples/phone-benchmark/README.md), but real-phone numbers are still missing because no physical phone was connected. Until run on hardware, no text may claim a result for a device.
2. **Repeat the times on a quiet machine**, first the whole parse of a 1 MB table in Swift and the DOM update of a long paragraph.
3. **Read the rest of the repeated marks linearly.** [Limits](LIMITS.md#costs-that-still-grow) names them. They need a short form for a paragraph that has a complete link or style after an open mark.
4. **Swift `text` changes with characters outside ASCII** count the whole string. A stored count needs a new field in the snapshot type.

Considered and not planned, because no use needs it now or there is no single right answer: raw HTML, reference links, links from addresses without a scheme, formulas with one `$`, nested lists and quotes as trees, a plugin system in the grammar, merging the edits of two people, and saving the state of the parser. The text is the checkpoint.

A stricter `chart.kind`, without the array form of 0.1.0, waits for a schema v2.
