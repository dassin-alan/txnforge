# Changes

## 1.1.0

- Compare two isolation modes using one schedule, step through the conflict, reverse commit order and export JSON.
- Cover the engine and Chromium interaction. The comparison owns its state and leaves the live WAL unchanged.

## Initial public snapshot

- Updated test and development dependencies.
- Isolated the browser test server and limited test concurrency.
- Rebuild benchmark evidence and validate the ZIP on clean checkouts.
