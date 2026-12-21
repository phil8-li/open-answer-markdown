# Roadmap

## P0 · Before integrating a change

Compare every prefix of a mixed Unicode fixture with a full streaming parse. Replace an earlier line and assert the cached prefix is invalidated.

## P1 · Before enabling by default

Add an equivalent Swift reference policy without changing default results. Verify all 117 shared JSON cases plus invalid chart dimensions and incomplete fences.

## P2 · Follow-up work

Publish a versioned block schema and a differential test corpus. Measure incremental parsing of 100 KiB after warmup.

For each milestone, link the implementation, tests, and remaining limitations. The list describes targets and does not certify completion.
