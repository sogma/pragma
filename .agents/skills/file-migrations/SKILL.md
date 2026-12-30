---
name: file-migrations
description: Preview, add, review, or retire a Pragma startup migration that rewrites older space documents in place. Use for ordered file migrations, per-space completion and Console reports. Skip host config upgrades, cache rebuilds, database migrations and ordinary document editing.
---

# Migrate space files

Paths start at the repository root. For a question about the impact on a
space, use the preview alone. For a code change, read the [safe write
rules](../../../docs/protocol.md#reading-and-write-protection) and the relevant
format section. Follow the format's own skill where applicable.

## Preview without writing

Run [the preview](preview.mjs) from the repo root. With no path it uses
`spacePath` from the selected host config. Pass a space folder as the last
argument to inspect a specific space. Check the reported root.

```sh
node --permission --allow-fs-read='*' .agents/skills/file-migrations/preview.mjs
```

- The default follows the startup setting. If migration is off and the user
  wants to know what would change, repeat with `--if-enabled`. This simulates
  enabling it for the preview and still skips completed ids.
- Report the setting, any reason for skipping, the files that would change,
  unchanged counts, unresolved paths and blocked steps. Distinguish a skipped
  scan from a completed scan with zero changes. In a registered space the
  latter would record completion on a successful real run.
- Results describe the files read. The preview carries changes in memory
  between steps. It cannot guarantee that a write or History snapshot will
  succeed. Never start the server, change settings, clear completion records
  or consume Console reports to answer a preview request.

## Agree on the boundary

- Follow AGENTS.md before implementing. Discuss compatibility explicitly.
  Compare upgrading in place with leaving old files alone, including who
  loses editing access and how to recover. Confirm the chosen path. Ask
  separately before changing a version number.
- Identify accepted inputs, the fixed target format, the last Pragma release
  supporting migration and the first without it. Use this runner for text
  documents that keep their paths. Renames, binary assets and changes across
  several files need a separate design.
- Check read-only protection with migration off, after late import or restore,
  and after retirement. Check [History eligibility](../../../src/server/history.ts)
  for the file type and size. Explain when users may need their own backup.

## Add one step

Read [the runner](../../../src/server/migrations/runner.ts) and
[the ordered registry](../../../src/server/migrations/index.ts). Put a
`FileMigration` in `src/server/migrations/<id>.ts`. Name it for the format and
target, as in `canvas-0.5`. Keep shipped ids stable. A new pass over completed
spaces needs a fresh id. Register the step after its prerequisites.

Adapt this skeleton for the approved format. The memo reader, rewrite and
validator stand for the format-specific logic you supply.

```ts
import type { FileMigration } from "./runner.ts";

const TARGET = "0.2";

export const memoMigration: FileMigration = {
  id: `memo-${TARGET}`,
  display: { label: "Memo", singular: "memo", plural: "memos" },
  matches: (path) => path.endsWith(".memo.html"),
  migrate(source) {
    const input = inspectMemo(source, TARGET);
    if (input.kind === "unchanged" || input.kind === "unsupported") return input;
    const content = rewriteMemo(source, input, TARGET);
    if (!validMemo(content, TARGET))
      return { kind: "unsupported", reason: "The updated memo could not be read." };
    return { kind: "updated", content };
  },
};
```

- Filter space-relative paths, then check the actual format and version.
  Return `unchanged` for unrelated, already migrated or newer files. A file
  stamped with the target version can still contain legacy fields.
- Pin the target throughout. A later writer change must leave this step's
  output stable. Preserve unrelated bytes, including whitespace, extension
  attributes, text and escaping. Prefer edits at parsed ranges from the end.
- Validate the whole result. For ambiguous or unsafe input, return
  `unsupported` with a short reason safe to display. Never return a partial
  rewrite. Keep file I/O, settings, locks, History and reporting in the runner.

## Release checklist

- [ ] Confirm the compatibility decision, version approvals and release window.
  Check the shipped examples in `templates/space/` separately.
- [ ] Freeze real input and reviewed expected output from releases or Git in
  `test/server/migrations/fixtures/<id>/`. In `test/server/migrations/<id>.test.ts`
  compare the full output, validate it and migrate it again expecting
  `unchanged`. Cover newer and unrelated files, mixed or missing versions
  where relevant and an unsafe case after a valid edit.
- [ ] Open a registered temporary space through the API. Check the first
  read, History, `unkept` when History cannot save the original, the one-time
  `POST /api/space/migrations` report and a reopen.
- [ ] Keep shared tests independent of temporary steps. Disabled opens skip
  the completion store and scan. Pending steps share one listing and read
  each file again under lock. An incomplete step blocks later steps and
  retries on reopen. [The store](../../../src/server/migrationStore.ts) records
  successful ids per registered space, even for an empty pass. Once complete,
  subsequent opens skip the walk. Unregistered roots have no persistent record.
- [ ] For a temporary step, explain the action, supported releases and recovery
  limits in README. Mark the note, step, registration and format test with
  `TODO(x.y.z)` using the first release without support. Name the fixture
  folder in the test's removal comment. [The release check](../../../scripts/due-removals.ts)
  reads tracked files. Check untracked additions too. Never run `npm version`
  as a test.
- [ ] Run the relevant format tests and these checks.

```sh
npm run test:unit -- test/server/migrations test/server/migrationStore.test.ts test/web/services/migrations.test.ts
npm run typecheck
npm run lint
npm run check:docs
```

## Retire a temporary step

Confirm the compatibility decision and check whether later steps rely on
this output. Remove the marked pieces, import and fixtures. Keep shared
machinery, completed ids and ordinary reader safeguards. Repeat the checks
with the remaining registry, including an empty one.
