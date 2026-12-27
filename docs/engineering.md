# Can two valid writes leave nobody on call?

Both transactions see Alice and Bob on duty. Each changes a different key. Under snapshot isolation both commits succeed and the invariant breaks. Serializable validation rejects the second commit with READ_CONFLICT. Reverse the order to see which writer wins.

## Reproduce the case

From the repository root after installing the dependencies listed in the README, run

```sh
npm test -- tests/isolationComparison.test.ts
```

## Decision 1 · One schedule for both engines

Using two independently edited scripts can introduce unrelated differences. Start both engines from the same values and replay the same operations. Only the isolation mode should differ.

## Decision 2 · Keep the experiment isolated

Use fresh in-memory engines so that a user can inspect and export the comparison without changing the interactive database. This costs two small replays per comparison.

## Limits

These results describe this simulator. No external database or production workload was measured.
