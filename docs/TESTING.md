# Verification

Run from the repository root with Node 24. Use a virtual environment for Python. Apple builds require Xcode and XcodeGen. See [setup instructions](../README.md) for additional prerequisites.

```sh
npm ci
npm run typecheck
npm test
node example.mjs
swift test
```

## Acceptance scenario

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

Compare every prefix of a mixed Unicode fixture with a full streaming parse. Replace an earlier line and assert the cached prefix is invalidated.

## Distribution check

Run `npm pack --dry-run`, inspect the file list, then install the actual archive outside this checkout. Check `parseAnswerMarkdown(text, { streaming, acceptReference })` through the public export. Verify the example without parent dependencies. Record skips separately from successful checks. For repositories with tracked dist output compare a fresh build to the checked-in files.
