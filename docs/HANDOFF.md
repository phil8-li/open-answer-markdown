# Open Answer Markdown handoff

The TypeScript parser now accepts an optional reference predicate for context fences. Supply the same predicate for incremental and settled parsing. The Swift parser currently uses the default policy.

## Start here

Read [requirements](REQUIREMENTS.md) and [architecture](ARCHITECTURE.md). Exercise `parseAnswerMarkdown(text, { streaming, acceptReference })` before changing the implementation.

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

## Next change

Compare every prefix of a mixed Unicode fixture with a full streaming parse. Replace an earlier line and assert the cached prefix is invalidated.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

### Swift integration

Swift callers can use parseAnswerMarkdown(_:options:acceptReference:) to enforce local reference rules. Keep the default parser and answerBlocksJSON fixture output stable.
