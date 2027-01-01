---
name: testing
description: Design, review and maintain Pragma tests when changing behavior, fixing bugs, diagnosing slow or intermittent failures, or removing redundant coverage. Use for Vitest, Playwright and platform checks.
---

# Test the behavior at risk

## Choose the failure

- Start from the caller's contract, a reported bug or a guarantee in the
  relevant spec. Name a plausible mistake and the observable harm. Check
  nearby tests and the relevant domain skill for coverage already in place.
- For a bug, reproduce it with the smallest realistic input. Run the test
  against the faulty behavior when practical. Verify the failure reaches
  the intended assertion. A setup exception or timeout alone proves little.
- For important existing coverage, try a plausible wrong result in an
  isolated test run. A test that still passes needs investigation. Keep
  these experiments out of the working tree.

## Pick the smallest test that can catch it

| Risk | Where to exercise it |
| --- | --- |
| Formatting, validation, execution rules | Table-driven cases with explicit expected outcomes in the closest Vitest suite. |
| Persistence, permissions, recovery, Git | Real temporary files or a local remote in `test/server/`. Use [isolation helpers](../../../test/support/isolation.ts) and keep host state out of the user's config. |
| Request and response disagree | Send the caller's payload through the [test server](../../../test/support/testServer.ts) in `test/contract/`. Stand in for external services at their boundary. |
| Editor interaction | Use `test/web/` for DOM behavior. Use Playwright in `test/e2e/` when real layout, focus, navigation or rendering matters. |
| Process or OS behavior | Use a [separate lock holder](../../../test/support/lockHolder.ts) for process contention or run on the affected OS for native file semantics. |

Keep real integration coverage where components meet. Check that Sync
pulls a remote change and includes every local file in a mixed commit.
Exercise message variations directly. Repeating a full pull and push for
every spelling adds time without checking another boundary.

## Make failures meaningful

- Give a test just enough initial state to reach the decision. Use valid
  input except for the one condition under test. An edit that finds no
  matching text can be refused before the host decides whether the user
  must approve it. Submit a valid edit and check what is pending, what
  reached disk and whether a direct write occurred. Pair a denial with
  an allowed case so that refusing everything would fail the suite.
- Check both the result and consequential side effects. For a failed save,
  read back the previous bytes. For a retry, check that a paid operation
  was submitted once. Use independent expectations and allow every outcome
  the contract permits, including unspecified order.
- Run new tests by name. Each case needs its own starting state. A preview
  test that rejects a symbolic link should create it, since another test
  may fail before creating it or run in a different order.
- For races, control the order with an explicit signal or a held resource.
  In browser tests wait for the visible state the next action needs.
  Await outstanding work before cleanup.
  [Shared setup](../../../test/support/setup.ts) reports unexpected warnings
  and errors. Assert any expected diagnostic close to its cause.

## Investigate and maintain

1. Check the tested commit, platform and first failure. Distinguish an
   assertion, timeout or crash from subsequent cleanup errors. Preserve
   the original evidence when a rerun passes.
2. Run the failing case alone and with its neighbors. For a slow test,
   measure setup, application work and teardown separately. Compare with a
   previous run on the same platform when available. Investigate slow
   application work independently of fixture costs.
3. Check the expected result against the contract before editing a failing
   assertion or updating a snapshot. A longer timeout can suit expensive
   integration work. Keep it local, explain the measured need and retain a
   bound that catches hangs. Avoid retries, sleeps, skips or weaker checks
   that conceal failures.
4. When replacing or deleting tests, identify which remaining case catches
   each distinct regression, or which requirement was retired. Preserve
   meaningful differences in storage, platform, permissions and recovery.
5. Run the affected suites and the checks called for by the change. Report
   what failed before, what passed after and any unverified platforms.
   A hosted run checks the pushed commit. Check its SHA before crediting a
   local fix.

From the repo root, isolate a case and then check its suite.

```sh
npm run test:unit -- test/server/jobs.test.ts -t "retries only the rename"
npm run test:unit -- test/server/jobs.test.ts
```
