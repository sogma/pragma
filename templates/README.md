# Templates

Starter content Pragma copies or offers: a whole space when it creates one, one of its own templates when New ▸ Template makes something from it, and its own canvas sizes. Not source, and not fixtures — everything here is shipped to users as-is.

## `space/`

The space scaffold. `pragma init`, the first-run questions of `pragma start` and `pragma dev`, the Manage Spaces modal, and the desktop app's create-space flow all copy this directory into the new space (`src/protocol/scaffoldSpace.ts`), so **anything you change here is what the next user sees the first time they open Pragma** — including a stray file you did not mean to ship.

The desktop app's Example projects switch, and the same question on the command line, can leave the worked examples out: the folders in `space/projects/`, the README lines that link into them, and the tags in `_tags.json`, which only their Classes use. Everything else is copied as is. Keep each example's links to it on their own lines of the README, so leaving it out leaves no dead link.

One file a new space gets is *not* here: `.gitignore`. Every packager mangles that name — electron-builder drops it, npm rewrites it — so `scaffoldSpace.ts` writes it out instead. Edit it there.

`space/projects/getting-started/` is a worked example of how Pragma's document kinds fit together: a Table, an Applet, two Flows and a Class that reference each other, and a sample note to try the toolkit's buttons on. It doubles as the reference corpus the format spec points at (see `docs/protocol.md`). Two things follow:

- **It has to stay true.** When a format or a client API changes, update the example in the same change. An example that no longer works is worse than no example, and this one is what new users copy from.
- **It has to stay small.** It is a first impression, not a feature tour. New users delete this folder when they are done with it; anything that belongs in the docs belongs in the docs.

`space/projects/translation/` follows a translator working on a hotel brochure. A passage Table links a Flow that writes a draft translation into each selected row, using the client's style guide, glossary Table and translation memory Table, and a Flow that adds approved rows to the memory. A Class gives the brochure its translation and review buttons, including one that adds questions to the client's query sheet, and the query sheet's own button adds the client's answers to the glossary. The same two rules apply.

`space/presets/sizes/` is the space's own sizes folder, listed in its `_presets.json`, with one Table of print sizes, each with its ppi, that `sizes/` doesn't have. It stays true and small for the same reasons.

`space/presets/templates/` is the space's own templates folder, listed in its `_presets.json`, with one template of each kind: a Daily Note file template, dated by `{{$date}}`, and a Project folder template, titled by `{{$title}}`, with a `README.md` explaining both. It stays true and small for the same reasons, and twins none of `builtin/`'s, or New ▸ Template would list one twice.

## `builtin/`

Pragma's own templates, offered under New ▸ Template after a space's own and read by the same rule as the template folders a space's `_presets.json` lists: a file is a file template, a folder with a README a folder template, and a folder without one a group. A file or folder added here is offered with no other change, and copied only into the folder New was chosen on, never into a new space.

- **Each stays a skeleton.** Pragma fills in `{{$title}}` and `{{$date}}`; anything a user fills in is a `<hint>`. Sample content, which every copy makes the user rename or delete, earns its place only by showing how the template works, as the Screenplay's placeholder character does: its opening scene's cue links it.
- **An empty folder holds a `.gitkeep`**, since git keeps no empty folder. A copy leaves the dotfile out and keeps the folder.
- **`Scene.fountain` is the scene `Screenplay/scenes/` starts with.** Change one, and change the other to match.

## `sizes/`

Pragma's own canvas sizes, which New Canvas and a canvas's Presets menu offer after a space's own, read by the same rule as the sizes folders a space's `_presets.json` lists (`docs/protocol.md`, Sizes): each Table is a section, its rows read by the column ids `name`, `group`, `width`, `height` and `ppi`. A row added to a Table here is offered with no other change.

- **Names stay generic.** A size is named for what it is for, never for a service or a brand.
- **A `group` column is a select**, its options in the order the groups show.
- **Never under `builtin/`**, where every file is offered as a template.

## Adding a template

A new directory here is not picked up automatically — `scaffoldSpace.ts` names `space/`, `src/server/templateCopy.ts` names `builtin/`, and `src/server/sizePresets.ts` names `sizes/`; `scripts/pack-npm.mjs` lists each. It also needs an entry in `electron-builder.yml` if it lives outside the paths already listed there, or it will be missing from packaged desktop builds while working fine in development.
