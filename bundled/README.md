# Bundled files

Pragma copies `space/` when it creates a space. It reads built-in templates, canvas sizes, Curves presets and LUTs from `presets/` in the application package, so every space can use them.

## `space/`

The space scaffold. `pragma init`, the first-run questions of `pragma start` and `pragma dev`, the Manage Spaces modal, and the desktop app's create-space flow all copy this directory into the new space (`src/protocol/scaffoldSpace.ts`), so **anything you change here is what the next user sees the first time they open Pragma** — including a stray file you did not mean to ship.

The desktop app's Example projects switch, and the same question on the command line, can leave the worked examples out: the folders in `space/projects/`, the README lines that link into them, and the tags in `_tags.json`, which only their Classes use. Everything else is copied as is. Keep each example's links to it on their own lines of the README, so leaving it out leaves no dead link.

`space/projects/getting-started/` shows how Pragma's document kinds fit together. One Flow combines a Table and an Applet, a second gives the sample note toolkit buttons through a Class, and a third replaces a Canvas title for one run. The [protocol](../docs/protocol.md#reference-implementation) points to this space for worked examples.

- **It has to stay true.** When a format or a client API changes, update the example in the same change. An example that no longer works is worse than no example, and this one is what new users copy from.
- **It has to stay small.** It is a first impression, not a feature tour. New users delete this folder when they are done with it; anything that belongs in the docs belongs in the docs.

`space/projects/translation/` follows a translator working on a hotel brochure. A passage Table links a Flow that writes a draft translation into each selected row, using the client's style guide, glossary Table and translation memory Table, and a Flow that adds approved rows to the memory. A Class gives the brochure its translation and review buttons, including one that adds questions to the client's query sheet, and the query sheet's own button adds the client's answers to the glossary. The same two rules apply.

`space/presets/sizes/` is the space's own sizes folder, listed in its `_presets.json`, with one Table of print sizes, each with its ppi, that `presets/sizes/` doesn't have. It stays true and small for the same reasons.

`space/presets/templates/` is the space's own templates folder, listed in its `_presets.json`. It holds a Daily Note file template dated by `{{$date}}`, a Project folder template titled by `{{$title}}`, and a `README.md` explaining both. Keep these distinct from the files in `presets/templates/` or New ▸ Template will list them twice.

## `presets/templates/`

Pragma's own templates, offered under New ▸ Template after a space's own and read by the same rule as the template folders a space's `_presets.json` lists: a file is a file template, a folder with a README a folder template, and a folder without one a group. A file or folder added here is offered with no other change, and copied only into the folder New was chosen on, never into a new space.

- **Each stays a skeleton.** Pragma fills in `{{$title}}` and `{{$date}}`; anything a user fills in is a `<hint>`. Sample content, which every copy makes the user rename or delete, earns its place only by showing how the template works, as the Screenplay's placeholder character does: its opening scene's cue links it.
- **An empty folder holds a `.gitkeep`**, since git keeps no empty folder. A copy leaves the dotfile out and keeps the folder.
- **`Scene.fountain` is the scene `Screenplay/scenes/` starts with.** Change one, and change the other to match.

## `presets/sizes/`

Pragma's own canvas sizes, which New Canvas and Canvas Size offer after a space's own, read by the same rule as the sizes folders a space's `_presets.json` lists (`docs/protocol.md`, Sizes): each Table is a section, its rows read by the column ids `name`, `group`, `width`, `height` and `ppi`. A row added to a Table here is offered with no other change.

- **Names stay generic.** A size is named for what it is for, never for a service or a brand.
- **A `group` column is a select**, its options in the order the groups show.
- **Keep sizes out of `presets/templates/`**, where every file is offered as a template.

## `presets/curves.presets.json`

The **Pragma** collection is read-only. The **Personal** collection uses the same filename and format in the configuration directory's `presets/` folder. Each file holds `"version": "0.1"` and a `presets` array in menu order. Each entry has a unique `name` within its collection and a `settings` string in the [Curves settings format](../docs/canvas.md#color-adjustments).

## `presets/luts/`

Pragma's own LUT files, which every LUT menu lists after a space's own, by the same rule as the LUT folders a space's `_presets.json` lists (`docs/protocol.md`, LUTs): a `.cube` file is a LUT, and a folder that holds any is a group. A viewer shows its picture through the file here. A canvas or a Flow links a LUT by its path, so picking one there first copies it into the space's own LUT folder; the menus list that copy as the file here, not as one of the space's. A file added here is offered with no other change.

- **A file stays as it shipped, its name and folder too.** A viewer keeps the look picked in it by the file's path here, so moving or renaming one turns that look off. A space's copy is told by its name and bytes, so changing either lists the copies already made as the space's own.

## Packaging

Both `scripts/pack-npm.mjs` and `electron-builder.yml` include the scaffold and the full `presets/` tree. A new kind of preset needs a reader for its folder. If you add a directory alongside `space/` and `presets/`, check both package lists so it ships in the CLI and desktop app.
