---
name: file-migrations
description: Add, review, or retire a Pragma startup migration that rewrites older space documents in place. Use for the ordered file migrations, their per-space completion records, and Console reports. Skip host config upgrades, cache rebuilds, database migrations, and ordinary document editing.
---

# Migrate space files

Read the [safe write rules](../../../docs/protocol.md#reading-and-write-protection)
and the relevant format section. Follow the format's own skill where applicable.
Paths below start at the repository root.

## Agree on the boundary

- Follow AGENTS.md before implementing. Describe compatibility explicitly.
  Compare upgrading in place with leaving old files alone, including who
  loses editing access, how to recover, and what happens after support ends.
  Confirm the chosen path. Ask separately before changing a version number.
- Identify the accepted input shapes, the fixed target format, the last
  Pragma release that can migrate them and the first release without the
  migration. Distinguish document format versions from Pragma releases.
- Use this runner for independent text files that keep their paths. A rename,
  a binary asset, or changes across several files need a separate design.
- The Console tells users older files open read-only. Check that the ordinary
  reader and writer enforce this with migration off, after a late import
  or restore, and after retirement. A legacy field can occur even on a file
  stamped with the target version.
- Check [History eligibility](../../../src/server/history.ts) for the file type
  and size. Test the `unkept` report when History cannot save the original.
  Tell users when they may need their own backup.

## Add one step

Read [the runner](../../../src/server/migrations/runner.ts) and
[the ordered registry](../../../src/server/migrations/index.ts). Keep each step
small enough to remove in one change.

1. Put a `FileMigration` in `src/server/migrations/<id>.ts`. Name the id for
   the format and target, as in `canvas-0.5`. Never reuse a shipped id.
   Keep the id stable. A new pass over completed spaces needs its own id.
   Pin the target in the transform, version comparison and output validation.
   A change to the editor's writer must never change what an existing id
   produces.
2. Filter space-relative paths with `matches`. In the pure `migrate(content)`
   check the actual format and version before editing. Handle mixed old and
   new forms only where the format permits them. Preserve unrelated bytes,
   including whitespace, extension attributes, embedded text and escaping.
   Prefer edits at parsed source ranges, applied from the end.
3. Return `{ kind: "unchanged" }` for unrelated, already migrated or newer
   files. Return `{ kind: "updated", content }` only after validating the
   whole result. On an ambiguous or unsafe input, leave the whole file
   untouched and return `{ kind: "unsupported", reason }`. Give a short,
   actionable reason safe to display without private content or host paths.
4. Set `display` with the Console label, singular and plural file names and
   `lastVersion` for a limited release window. Register the step after its
   prerequisites. Keep file I/O, settings, History, locks, completion,
   routes and Console code out of the step.

## Check the behavior

The runner shares one listing among pending steps, reads each file again
under its lock and keeps an exact History snapshot when possible.
An enabled pass with no unresolved files completes even if it changed
nothing. An incomplete pass retries on the next open and blocks later
steps. With Automatic file migration off, every pending step can report
waiting files without writing or recording completion.

[The store](../../../src/server/migrationStore.ts) records completed ids in
the host's `spaceStorage/<space-id>/migrations.json`. Registered spaces with
no pending steps skip the walk. Unregistered roots have no persistent
checkpoint. `POST /api/space/migrations` consumes reports once per space.
[The Console](../../../web/services/migrations.ts) opens for actual updates.

- Put format tests in `test/server/migrations/<id>.test.ts`. Freeze a real
  pre-change file and reviewed expected output in
  `test/server/migrations/fixtures/<id>/`. Use released files or Git history
  as sources. Never generate expectations with the writer under test.
- Compare the complete output, validate it and migrate it again expecting
  `unchanged`. Cover newer and unrelated files, mixed or missing versions
  where relevant, and an unsafe case after a valid edit. Check the shipped
  examples in `templates/space/` separately.
- Exercise a registered temporary space through the API. Check the first
  read, History, the one-time report and a reopen. Keep generic tests for
  retries, disabled settings, ordering and skipped walks in
  `test/server/migrations/runner.test.ts` independent of any temporary step.
  Run the relevant format tests and the following checks.

```sh
npm run test:unit -- test/server/migrations test/server/migrationStore.test.ts test/web/services/migrations.test.ts
npm run typecheck
npm run lint
npm run check:docs
```

## Retire a temporary step

Give the README upgrade note the supported releases, action to take and
recovery limits. Mark the note, step, registration and format test with
`TODO(x.y.z)`, substituting the first release without support. Include the
fixture directory in the test's removal comment. The release check in
[scripts/due-removals.ts](../../../scripts/due-removals.ts) reads tracked
files. Check new files too before staging. Never run `npm version` as a test.

Before removal, confirm the compatibility decision and check whether later
steps rely on this output. Delete those four pieces, the import and fixtures.
Keep the shared machinery, completed ids and ordinary reader safeguards.
Run the checks with the remaining registry, including an empty one.
