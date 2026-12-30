# Protocol

Pragma's protocol defines document formats, path and context resolution, the `pragma` client, execution, and authority across independent hosts. The [Flow node catalog](flow-nodes.md) is part of the same contract. Every statement in either should hold for a second implementation written from scratch.

Sections specify required behavior, defaults, choices, and refusals. Examples illustrate storage. [Reference implementation](#reference-implementation) maps Pragma's own source; [Architecture](https://github.com/sogma/pragma/blob/main/docs/architecture.md) describes its boundaries.

Copyright © 2026 SGM DevNet LLC and contributors. This document and the Flow node catalog are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and their examples are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

| Part | Contract |
|---|---|
| [Scope and foundations](#scope-and-foundations) | Document identity, portable tools, host state, and model independence |
| [Shared document rules](#shared-document-rules) | Safe writes, names, frontmatter, titles, descriptions, tags, and folder order |
| [Addressing and context](#addressing-and-context) | Spaces and libraries, links, scopes, project context, presets, and templates |
| [Document formats](#document-formats) | HTML storage, Text, Tables, Classes, Applets, Flows, and Canvases |
| [Execution and authority](#execution-and-authority) | Grants, capability digests, wired access, execution, toolkits, and document writes |
| [Reference implementation](#reference-implementation) | Configuration choices and the source map for Pragma's own host |

## Scope and foundations

The shared model consists of [document kinds](#document-kinds), [portable tools](#tools-live-in-the-space-consent-does-not), and [host-owned state](#space-content-and-host-state). [Text interpretation](#blind-to-document-structure), [model selection](#blind-to-the-provider), and [action surfaces](#kind-specific-action-surfaces) define the boundaries hosts share.

### Document kinds

A **space** is a directory tree containing the work and the tools that act on it. A **library** is another root declared by the space and located by the host; its addressing and boundaries are defined in [Addresses and libraries](#addresses-and-libraries).

**Files, documents and notes.** Anything in a space or library is a **file**: a **document** when of a kind below, **media** when an image, video, audio file or PDF, a **LUT** when a `.cube` color lookup table (see [LUTs](#luts)), a **font file** when a `.ttf`, `.otf`, `.woff` or `.woff2` font a canvas's text may be set in, a **3D model** when a `.glb` a canvas's object may show. A Fountain text document is a **screenplay**, any other a **note**.

A file's **document kind** is decided by extension alone, in any case, never by frontmatter or any in-file marker. Compound suffixes are matched whole (`.table.html`, not the last extension segment).

| Kind | Extension | Storage | Editable surface |
|---|---|---|---|
| Text | `.md`, `.fountain`, … | plain text | text editor |
| Table | `.table.html` | HTML | host-rendered grid |
| Class | `.class.html` | HTML | host-rendered views of its rows |
| Applet | `.applet.html` | HTML + embedded manifest | the Applet's own sandboxed markup |
| Flow | `.flow.html` | HTML + embedded graph | host-rendered node graph |
| Canvas | `.canvas.html` | HTML + linked images and fonts | host-drawn stack of layers |

### Document identity

A document is named by its path, and no kind gives it an id of its own. A host that keeps state about a document keys it by that path, as [grants](#grant-storage) do.

### Tools live in the space; consent does not

A tool, an Applet or Flow, is a space document in the same directory tree and format family as its data, read and saved through the same document path. There is no external tool directory or install step. Attachments resolve through space documents: [Classes](#classes), Flow paths, and Applet references, never host configuration. Every persistent tool effect is a file in the space; no tool has a sealed private store.

A tool can be written by anyone, including a model, so its file's presence grants no trust. A human approves one capability for one file, pinned to its behavior; the approval is host state scoped to one host and space (see [Grant storage](#grant-storage)). Tools and attachments travel with the space; approvals do not. These rules bind every document kind: a host that keeps tools outside the space, resolves attachments through its own settings, gives a tool a private store, or stores grants inside the space breaks the contract whatever its file formats.

### Space content and host state

Open tabs, folder folds, grants, and library locations are host state and stay outside the space. Sync carries only space files. Content conventions are:

- In each directory: `_structure.json` for manual order and `_properties.json` for [folder order](#folder-order) and, in a scope's folder, [property types](#property-types).
- At the space root: `_tags.json` for [declared tags](#declared-tags), `_libraries.json` for [libraries](#addresses-and-libraries), and `_presets.json` for [presets](#presets).
- In each site folder: `_site.json` and `_queue.json` (see [Publishing](https://github.com/sogma/pragma/blob/main/docs/publishing.md)).

A leading underscore marks a name Pragma gives meaning, visible where a dot would hide it. This is a convention, not a reserved namespace.

### Blind to document structure

The editor handles prose syntax and rendering. The protocol parses prose only where hosts must agree, including a screenplay's [world names](#world-names) and [description](#descriptions) and a note's inline [tags](#sources). [Frontmatter](#frontmatter) and the [metadata](#metadata) of Tables, Classes, Flows and Canvases are schema-less except for keys the protocol acts on. These include `tags`, `description`, `visibility` (see `architecture.md`'s Privacy section), a Table's `created` and `modified`, and keys a [Class](#classes) filters on.

`documentType` is the one structural signal the protocol carries for text documents, and it is derived purely from file extension: `.fountain` resolves to `"screenplay"`, every other text file to `"note"`. A host uses it to select an editor language mode and to gate document-kind-specific UI. It is never passed into a generation call.

### Blind to the provider

A generation call names an opaque `model`, never an endpoint, credential, or wire protocol. In `<providerId>/<model>`, the first `/` separates a configured provider from its model id. A bare id resolves however the host chooses.

A provider is a host-configured connection contributing models. All Flow generation uses one host generation boundary. An image call's `model` always names its provider, which may be another connection type such as an MCP server.

`model` is optional on every generation field and call. Omission or `""` selects the host's default; without one, the call fails. A hard-coded model runs only where it resolves. Omission makes the Flow portable to the receiving host's default.

### Kind-specific action surfaces

Each document kind has its own action surface. An Applet acts on nothing: it shows its own UI, and as a Flow node hands back state and outputs. A Flow runs a graph of typed nodes and shows their outputs; run from a toolkit button, it reads the document the button was clicked in, proposes edits to it, opens files beside it, and writes what its grants allow. See [Patch](#patch).

## Shared document rules

These rules apply across document kinds. The sections cover [versions and safe writes](#format-versions-and-safe-writes), [entry names](#entry-names), [symbolic links](#symbolic-links), [frontmatter](#frontmatter), [display titles](#display-titles), [descriptions](#descriptions), [tags](#tags), and [folder order](#folder-order). Structured HTML documents also share the [metadata format](#metadata).

### Format versions and safe writes

Each format carries a version field — `data-format-version` on the root element where Pragma owns the markup (`.table.html`, `.class.html`, `.flow.html`, `.canvas.html`), manifest `version` where the author does (`.applet.html`). A missing value defaults to `1.0`; a canvas without one is in an [older format](#writing-a-canvas). An author's own version for a document, distinct from the format's, exists only as an Applet's manifest `meta.version`.

The version check protecting a write is distinct from migration. No automatic migration is defined; a Flow's `typeVersion` records its node type's version (see [Graph shape](#graph-shape)).

#### Reading and write protection

A reader never rejects an unrecognized version — the format degrades gracefully, and a file from a newer implementation stays readable. But Table, Class and Flow are re-serialized whole on every save, from a model built out of what the writer could parse, so writing one back silently discards the rest. A host therefore **must not save over a document it could not fully read** — present it read-only instead. That is one whose major exceeds the one the host writes, or a non-blank file it cannot parse at all: no `data-format` root naming its kind, or a Flow graph block that is not valid JSON. Compare **majors only** — a newer minor is additive, and a version that doesn't parse as a number is not newer. A blank file is a new document and opens editable. An Applet needs no guard, since its save persists the author's raw HTML rather than re-serializing a parsed model.

A Canvas is patched, never re-serialized, and [Writing a canvas](#writing-a-canvas) says when one is read-only.

#### Empty and malformed files

Every file reader returns a safe empty value on a missing, empty, or malformed file rather than throwing. A brand-new file of any kind reads as "nothing declared yet."

A parser's empty value does not permit an unsafe save. Under the [node catalog](flow-nodes.md), a node reading or adding to a file that does not exist fails; a blank file reads as empty.

### Entry names

A name a host writes must be portable between filesystems. The same rules govern names in every directory of a space or library.

- **Legal characters.** Reject `<`, `>`, `:`, `"`, `|`, `?`, `*`, control characters, and a leading dot. A host must not create an entry its own tree would then hide, except `.agents/skills/` at the space root and the skills in it, which it shows in a place of its own.
- **Collisions.** Names that differ only by case or canonically equivalent Unicode are the same for collision checking on every platform. `é` as one code point and as `e` plus a combining accent therefore collide. An entry is not its own collision: a case-only or normalization-only rename is permitted.
- **Protocol names.** For names such as `README.md`, `index.md`, `_structure.json`, and `_presets.json`, use the exactly spelled entry if present; otherwise use the entry whose name folds to it. Write back under the spelling found.
- **Invalid input.** Reject an invalid name typed by a user so they can correct it. A name arriving without someone to ask, such as an OS drag or clipboard paste, may be repaired instead.
- **Titles and names.** A host may keep a typed title verbatim as the display title and derive a legal filename; the two are independent afterward. [Template copying](#copying-a-template) defines when an unrepresentable title must be refused.

Name matching is distinct from permission identity: [grant paths](#grant-storage) and capability addresses are compared exactly, without case or Unicode folding.

### Symbolic links

A host follows no symbolic link below a root — the space or a library. Such a link is left out of every listing, reads as absent where a host looks for a file it names itself (`_structure.json`, `_tags.json`), and refuses any read or write that names it or a path through it, wherever it points: one leading out carries access past the root's edge, one leading back in gives a file a second path when grants, manual order and link rewriting all go by path. The root's own path, and anything above it, may be links. A folder kept elsewhere joins as a library, with its own access.

### Frontmatter

A Markdown document's frontmatter is a YAML block at the very top of the file.

| Operation | Rule |
|---|---|
| Read delimiters | The first line is exactly `---`; the block closes at the next line exactly `---`. A blank first line or `--- ` means there is no frontmatter, and those delimiters are Markdown. |
| Read or write a byte order mark | Skip a leading byte order mark when reading and omit it when writing. |
| Add a block | Put one blank line below it. |
| Edit a block | Keep the blank lines around it. Rewrite only changed keys: replace a changed value in place, remove a key with its own lines, append a new key after the last. Preserve all other lines, including comments. |
| Remove the last key | Remove the empty block. |
| Edit a block that cannot be safely spliced | Write the block afresh, as for a flow map. |

Frontmatter remains schema-less except where a rule names a key, such as [tags](#sources), [descriptions](#descriptions), or a [property type](#property-types).

### Display titles

A host that shows a document's title derives it by these rules, so independent implementations agree.

| Kind | Title | Fallback |
|---|---|---|
| Markdown | Plain text of an opening level-1 heading, ATX or Setext, after any frontmatter | Base filename without its extension |
| Table, Class, Flow, Canvas | `<head><title>` | Base filename without its extension |
| Applet | Manifest `meta.name` | Base filename without its extension |
| Other text kinds | The kind's own title convention, such as a Fountain title page | The kind's convention applies |

A title's plain text decodes entities, omits HTML tags and comments, takes an image's alt text, and folds each run of spaces, tabs and line breaks to one space. Comments on lines of their own may precede the opening heading.

A heading promoted to the title is not also rendered as body content. An editor may expose it as an editable title field. Until that field changes, write the heading back as read. After an edit, write an ordinary `# ` heading that reads back as typed, in the heading's position. When adding a heading, put it at the start of the file, directly below any frontmatter.

### Descriptions

A **description** is a one-line account a host may show beside a file's or library's name:

- Markdown: a non-empty string in frontmatter `description`.
- Fountain: the first `=` synopsis line containing text outside a boneyard, note, or title page. Insert a new synopsis at the top, below any title page.
- Table, Class, Flow, Canvas: [metadata](#metadata) `description`.
- Applet: manifest `meta.description`.
- Library: its `_libraries.json` entry's `description`.
- Folder: its `README.md`'s description. Other files have none.

For Fountain, only an empty line is blank; spaces are content. A title page ends at the first empty line. A note runs from `[[` through the next `]]`, over multiple lines but never across an empty line, which leaves `[[` as text.

### Tags

A **tag** is a name attached to a document; a [Class](#classes) can hold every file that carries one. A space's tags are the ones its documents carry, plus those `_tags.json` at its root declares.

A tag's **name** is one or more characters that are neither whitespace nor punctuation, and not only the digits 0–9. Punctuation is ASCII's but `_`, `-` and `/`, and Unicode's General and Supplemental Punctuation blocks (U+2000–206F, U+2E00–2E7F). Every source is read by this rule, so any tag can be written in text as `#name`. A value is read trimmed, one leading `#` dropped, since `#` marks a tag and is never part of its name: `#draft` in frontmatter is `draft`. A value that then names no tag is none; a host keeps it in its file, and refuses one a user types, saying why.

Two tags that differ only by case or by canonically equivalent Unicode are one tag, compared as [entry names](#entry-names) are, wherever a host compares two: `#Draft`, `draft` and a `Draft` entry in `_tags.json` are one tag.

**`/` nests one tag under another**, and wherever a host asks whether something carries a tag, one nested under it counts: a note tagged `project/alpha` carries `project`.

#### Sources

- **Document tags** — the open document's frontmatter `tags:` field: a list's text items, or a lone text value. `tags` is the one key a host may treat as list-shaped regardless of its current value; that is a rendering hint only, and the frontmatter parser stays schema-less.
- **Inline tags** — the `#tags` a Markdown document writes in its text, which with its frontmatter's are one list, no record kept of which is which. A tag is `#` and a name, at the start of a line or after whitespace, the name running on while its characters are a name's. A tag is kept as written. A `#` in code, math, a link, a wikilink, a URL or HTML starts no tag, and frontmatter is not text. A Fountain screenplay has none, since its `#` opens a section.
- **Table, Class, Flow and Canvas tags** — the `tags` in its [metadata](#metadata).

A declared tag is suggested, never required: any tag name can be written.

#### Declared tags

`_tags.json` at the space root lists the tags a space declares. A tag's meaning has to be consistent everywhere it is used, so a space has one such file, never one per folder.

```json
{ "tags": [
  { "name": "lyrics", "color": "#ecb72b" },
  { "name": "draft" }
] }
```

| Key | Meaning |
|---|---|
| `name` | The tag's name. |
| `color` | The tag's display color, `#rrggbb`. |

- **Declared, never collected.** An entry exists because someone declared its tag: applying a tag to a document writes nothing here. An entry with no `color` still declares its tag, and one whose `name` names no tag declares nothing.
- **The first entry naming a tag, in any case, is the tag's.**
- **A writer changes one entry at a time**, against the file as it stands, and keeps what it doesn't read: other keys, in the file and in each entry, and the entries' order.
- **A file that doesn't parse, or whose `tags` isn't a list, declares nothing**, and is written again only once it is fixed, so a hand edit gone wrong is never replaced. A space with no `_tags.json` declares nothing either.

### Folder order

A directory's children are listed in exactly one order, chosen by the directory itself: by its `_properties.json`'s `"sort": { "by": …, "order": "asc" | "desc" }`, or its `_structure.json`. Only its own files are read, never an ancestor's.

| Order | When | Rule |
|---|---|---|
| **Manual** | no `sort`, and a `_structure.json` | that file's order; entries it doesn't list follow in name order |
| **Name** | `"by": "name"`, or no `sort` and no `_structure.json` | folders first, then by name in natural order, ignoring case, extensions compared last |
| **Created**, **Modified** | `"by": "created"`, `"by": "modified"` | folders first, then by when each entry was made or last changed |
| **Size** | `"by": "size"` | folders first, then files by size in bytes; folders by name |
| **Property** | `"by": "property"`, with `"property": "<key>"` | by that frontmatter key's value |

`order` defaults to `asc`; `desc` reverses the comparison, never the folders-first rule. Ties keep name order. A `sort` matching no row is ignored, as if absent. Any `sort` leaves `_structure.json` in place, unfollowed, so removing the `sort` brings the manual order back. `_structure.json` is `{ "order": [{ "name": "<name>" }, …] }`; a reader ignores an entry's other keys.

Created and Modified come from the reader's own filesystem, and no copy carries them: a clone or a sync resets them, so two readers can order a folder differently. Where no creation time is kept, the last change stands in. A host may show a folder another way for one user, but writes that into the folder only when asked to make it the folder's own.

Property order:

- **Where the value comes from.** A `.md` document's own frontmatter; for a folder, the frontmatter of its `index.md`. Any other entry has none.
- **Which values sort.** A number is a number. A string of the form `YYYY-MM-DD`, optionally with `THH:MM[:SS[.fff]]` and a `Z` or `±HH:MM` zone, is an instant, and a time with no zone is UTC. Any other non-empty string, and `true`/`false`, is text. Absent, empty, list and map values are no value.
- **Comparison.** Numbers and instants compare numerically and come before text. Text compares in natural order ("post 2" before "post 10"), ignoring case. `desc` reverses this.
- **Ties and missing values.** Entries with equal values keep name order. Entries with no value follow all the others in name order, in either direction.
- Folders and files are ordered together, not folders first.

### Property types

A [scope](#scopes) types the properties its documents share, frontmatter keys and [metadata](#metadata) keys alike, in the `types` map of the `_properties.json` in its folder:

```json
{ "types": {
  "status": { "type": "select", "options": ["To do", "Delivered"] },
  "due": { "type": "date" }
} }
```

- **An entry is a type and that type's settings**: `type` names a [Table column](#table-columns) type, and the settings are `options`, a list, for a `select`; `max` and `reject` for a `score`; `mediaFolder`, read from the entry's folder, and `showName` for a `media`. A type a reader doesn't know, and `path`, which a move would break, read as text.
- **Read only in a scope's folder**: one in a folder opening no scope types nothing. A library's root is its own scope, so a library's documents type alike in every space.
- **The closest scope typing a key gives its type**, its entry replacing an outer one whole. An untyped key is text.
- **`tags`, `description`, `visibility`, `date`, `pragma` and every `file.` fact keep their own types**: an entry for one is ignored.
- **A writer changes one entry at a time**, against the file as it stands, keeping its other keys and those of an entry it doesn't read while its type stays.

A type decides how a frontmatter value is stored, as plain YAML any Markdown app reads:

| Type | Stored as |
|---|---|
| `text`, `select` | a string |
| `list` | a list of strings |
| `checkbox` | `true` or `false` |
| `date` | a string, `YYYY-MM-DD` |
| `datetime` | a string, under a Table's `datetime` rules |
| `number` | a number, a dot for decimals |
| `integer`, `score` | a whole number |
| `color` | a string, a Table's canonical `#rrggbb` |
| `media` | a string, a path read and written as an image embed in that note is |

- **Reading is lenient.** A value that isn't its type, such as a list in a `text` key, `wip` in a `select` or `"yes"` in a `checkbox`, shows as the text it is and is never rewritten until it is set. A list shows its items, and only a `list` key sets one.
- **Changing a type or its options rewrites no document.**

## Addressing and context

All document kinds share [addresses and libraries](#addresses-and-libraries) and [link resolution](#links). [Scopes](#scopes) govern link writing and settings. [Project context](#project-context) and [context of a path](#context-of-a-path) determine surrounding material. [Presets](#presets) say where templates, LUTs and [sizes](#sizes) come from. [Templates](#templates) and [date placeholders](#date-placeholders) govern creation and text substitution.

### Addresses and libraries

A path stored in a document is either an **address**, naming its root explicitly, or a **reference**, resolved from that document. A library is declared in `_libraries.json` at the space root as a `libraries` list of `{ id, label, description }` entries. The host keeps each library's filesystem location outside the space (see [Space content and host state](#space-content-and-host-state)).

| Form | Resolution |
|---|---|
| `space:<path>` | From the space root, independent of the referring document's location |
| `lib:<id>/<path>` | From the declared library's root |
| `user:<path>` | From the user's home folder |
| `/path` | From the root containing the document: the space or its library |
| `a.md`, `./a.md`, `art/a.md`, `../a.md` | From the document's folder; a `..` beyond its root names nothing |

Addresses are recognized first. Other paths are references, read and percent-decoded by the [link rules](#links). A library document may name only entries in its own library; even `space:` cannot reach outside it. A library therefore has the same meaning in every space that browses it. Only the skills' operations take a dot entry's path, `.agents/skills/` at the space root, or a `user:` one, which they only read.

#### Address grammar

- A library id contains only lowercase letters, digits, and `-`; it contains neither `/` nor `:`. A path's scheme splits at its first colon.
- The only schemes are lowercase `space`, `lib` and `user`. Any other scheme is an error, never a fallback to a space-relative reference.
- `space:` carries no space id. A connection reaches one space, and its addresses cannot select a different one.
- An address contains no `.`, `..`, or empty segment. A trailing `/` is permitted only as a folder marker. Paths use `/` as the separator; a backslash is an error.
- A caller with no referring document, such as an external API client, must name the root explicitly. A bare path is refused.

#### Writing and permission identity

Write document paths as relative references or `/`-rooted references, as [Links](#links) specifies, and library paths as `lib:` addresses. A path dropped onto a node is written by the Markdown link rule. `space:` is the form for a path with no referring document, such as an API argument or grant key.

A [capability key](#capabilities-and-grants) holds the address resolved from the Flow's folder. In a Flow at the space root, `notes.md`, `/notes.md`, and `space:notes.md` name one key. Compare addresses exactly as spelled, with no case or Unicode folding, as for [grant paths](#grant-storage).

Address syntax does not itself grant access. [Capabilities and grants](#capabilities-and-grants), [Wired paths](#wired-paths), and each document kind define which roots and file types an operation may use.

### Scopes

A folder whose `AGENTS.md`, its name in any case, has a `pragma` key in its frontmatter opens a **scope** over its tree, the folder itself included, whatever the key holds: a bare `pragma:` opens one with no settings. Scopes nest at any depth. The space is the root scope, and each library's root is one too. An entry's **closest parent scope** is the innermost scope it sits in.

Folders organize; pragmas mean: no folder's name or place means anything to the protocol, and a scope goes wherever its folder goes, since its `AGENTS.md` travels with it. A scope decides how a path is written inside it (see [Links](#links)), never what a written path names.

A scope's `pragma` value may be a map of **settings**: core's sit directly under it, and a document kind's under its document type, as `screenplay:` holds a screenplay's, so a host that doesn't read a kind leaves its block as written. A setting names a folder, written as a path in the `AGENTS.md` is and read from its folder, and only one inside its scope, the scope's own included: a folder outside names nothing. A scope that gives a setting no value takes the nearest enclosing scope's, and a setting no scope gives means nothing. The one setting is `screenplay.world`, a screenplay's [world](#world-names).

### Links

Alongside standard Markdown links (`[text](path)`), a text document can reference another entry with a wikilink: `[[target]]` or, for separate display text, `[[target|display text]]`, the usual wiki convention. In a Markdown table, where a bare `|` ends the cell, a wikilink's every `|` is written `\|`, read as `|` in any wikilink. A Fountain screenplay is the exception: there `[[…]]` is a note, which every Fountain app leaves out of the printed script, so a screenplay links by [world names](#world-names) instead.

A wikilink's target is a path, never a name, read by the grammar every path a document holds shares — Markdown links and embeds, `media` and `path` values, a Flow's config, an Applet's imports, a Class's or a Table's links, a Canvas's layers:

- `lib:<id>/…` names an entry in that library and `space:…` one in the space (see [Addresses and libraries](#addresses-and-libraries)).
- `/…` names a path from the root the document sits in, the space or its library.
- Anything else names a path from the document's own folder.
- A `..` past the root names nothing, and no path names an entry whose name starts with a dot.
- A path names the file or folder at that path, whether a host's listing shows it or not; a trailing `/` says it must be a folder.
- Names compare folding case and Unicode, as [entry names](#entry-names) do; a path that matches two entries that way names neither.

A path is percent-decoded first, as a Markdown link's is, an address included, except a wikilink or a [wired path](#wired-paths), read as written. A Markdown link to a URL with a scheme of its own (`https:`, `mailto:`), or to a bare `#anchor`, is no path. A wikilink may leave off `.md`, never a folder's `/`: beside `plan.md`, `plan.table.html` and `plan/`, `[[plan]]` names the note, `[[plan.table.html]]` the Table and `[[plan/]]` the folder. So no file elsewhere, and none added later, changes what a link names.

An unresolved target renders inert: visually distinct from a resolved link, not clickable, and never creates a file or prompts for disambiguation. Resolution needs only the files that exist, looked up in the root's listing. A host that keeps what each document links to, to list the documents linking to one, answers exactly as a fresh lookup would. An unpiped wikilink displays its target as written, except a relative one, which displays its file or folder name, a file's extension stripped whole (`.table.html`) unless the file is of no [document kind](#document-kinds) or media type.

#### Writing a link

A host writes a path relative from the document when the two have the same closest parent scope (see [Scopes](#scopes)), and from the root, `/…`, otherwise, so a scope's own links keep working wherever it is opened or moved. A space document names a library entry as `lib:<id>/…`; a library document names nothing outside its library. A wikilink is written without `.md` and a folder with its `/`, and it pipes the linked file's [display title](#display-titles) only when the unpiped link would show something else, so a path from the root is always piped. A Markdown link keeps the extension, is percent-encoded and takes the display title as its text; a new embed takes the file's name as its alt text, which an app that can't follow the path shows instead. The scope decides only which form is written, never what a written link means.

#### References when entries move

A reference survives the move of either entry it joins. A host that moves an entry rewrites, in the same operation, every path the move would break, written as a new link would be from the document's place: a Markdown document's links and embeds, a Table's `media` and `path` values, drop folders and links, a Class's links and drop folders, the folders its Folder rules name, written from its scope as Folder writes one, the folders an `AGENTS.md`'s settings name, a Canvas's layers, and the folders `_presets.json` lists; a path between two entries with the same closest parent scope is relative, so moving that scope rewrites none of them. A path in a Flow or an Applet is left as written, and so is a canvas LUT layer's path when the move gives its file a name no LUT file has. A host derives each layer's `src` again in every canvas a move touches, moved or linking what moved. A canvas layer's path is rewritten too when a move leaves it naming its file only in another case, so its `src` spells the file as the disk does. With no path read as a name, a move has no collision to report.

#### World names

A screenplay links the names it already spells, with nothing written into the file, so it prints unchanged in any Fountain app. Its **world** is every file under the folder its `screenplay.world` setting names (see [Scopes](#scopes)), except media and LUTs, so a picture kept beside the note it illustrates never shares that note's name; a screenplay no scope gives that setting has none. A name is compared, folding case and Unicode, with each world file's basename less its extension (a compound one like `.table.html` whole), and exactly one match links it; anything else stays plain text. Names are read from three kinds of line:

- a **character cue**: the whole cue, less a forced cue's `@`, a dual cue's `^` and any extension such as `(V.O.)`;
- a **scene heading**: the text between the `INT.`/`EXT.` prefix (or a forced heading's `.`) and any scene number (a `#`, letters, digits, `-` or `.`, and a `#`, ending the line but for its notes, as in `#110A#`), read outside any note as parts separated by ` - `. Two or more leading parts that resolve together link whole, the most parts first, so `INT. VOSTOK STATION - KITCHEN - DAY` links a room's `Vostok Station - Kitchen` file before the station's own. Otherwise the location is the first part alone; a later part never links on its own;
- an **action line**: each run of capitalised words, those whose first letter is a capital (`Lina` as well as `LINA`, never `lina`), separated only by whitespace and read outside any note.

In a location or a run, the longest span that resolves wins, scanning from the left: `THE THING EMERGES` links `THE THING`. A word ending in `'s` is tried with it, then without. No link is stored, so a renamed world file changes which names link and leaves every screenplay as it was.

### Pragma links

A Pragma link names a file or folder from outside Pragma as `pragma://<space>/<path>`, every name in it percent-encoded:

- `<space>` names a space on the computer that follows the link: by its display name, its folder's name or the id its host gave it. Names compare as [entry names](#entry-names) do, display names before folder names; a name more than one space answers to names none.
- `<path>` is an [address](#addresses-and-libraries) in that space: a space path, or `lib:<id>/…` for a library's entry. A folder's path ends with `/`, and a link with no path names the space itself.
- A host splits the path at `/` before decoding it, then refuses a link with a query or a fragment, an empty, `.` or `..` name, a name that decodes to hold `/` or `\`, an entry whose name starts with a dot, a control character, a broken percent code, or more than 4,096 characters.

Following a link opens what it names and nothing else: it never runs or writes, and an entry that isn't there is reported, not created. In a document, a Pragma link is a URL, never a path (see [Links](#links)): it has no backlink, and moving its entry leaves it as written.

### Project context

For anything that needs more context than a single document provides, the host resolves the **nearest ancestor `README.md`**:

1. The start directory is the one containing whatever is open (or, for a folder view, that directory itself). Walk upward from there.
2. The first directory at or above the start that contains a `README.md` is the result; its content is folded into the consumer's context.
3. The walk stops before the space root, so a document with no closer `README.md` resolves to nothing — the space root's own `README.md` describes the space, not a boundary a single document belongs to.

Any directory with a `README.md` at its root is a boundary; what a space chooses to put there is its own convention.

### Context of a path

A generation can send the files around a path with its call, through a [`generateText`](flow-nodes.md#generatetext) node's `context`: the path says where to look, the prompt what matters. That path's **context** starts with, in this order:

1. the `AGENTS.md` of the scope it sits in, the space's own at its root;
2. the `README.md` [Project context](#project-context) resolves for it, a folder starting the walk at itself;
3. each note or screenplay it names, in the order it first names them: a screenplay's [world names](#world-names), a note's [links](#links).

The model may then look further before it answers: list, search and read the files of the scope's folder, and follow their links both ways. A model that can't use tools answers from the files above.

The `AGENTS.md`, the `README.md` and what the model reads go only from inside the scope's folder; what the path names may also come from another scope's folder, the space's or a library's, that the Flow may [send from](#wired-paths). Never the path's own file and none twice, read as saved; a library's file has no context. A private file stays out, never listed, found or read, and so does all a private note names, since what it names tells what it holds. A host may hold each file, the whole and the looking to limits, cutting or leaving out what is over them, and tells whoever started the run what went, what the model searched for, what was cut or left out, and why it stopped looking.

**A file that goes brings the pictures its text embeds**, each a raster image, under the same rules: once, from the scope's folder or another the Flow may send from, and to the limits a host sets on how many and how large. Each is labeled for the model as an image pin is, `@image_N`, numbered past the node's own images, so the reply can name it, and a [`generateText`](flow-nodes.md#generatetext) hands on those its reply names.

### Presets

A preset is a file a user picks where they use it: a [template](#templates) to start a new file from, a [LUT](#luts) to see media through, a Table of [sizes](#sizes) to start a canvas at. A space lists the folders its presets come from in `_presets.json` at its root, one list per kind: `templates`, `luts` and `sizes`. Each entry is a folder written from the space's root, or a library's address, `lib:<id>/` naming its top, with the `/` that marks a folder: `{ "luts": ["presets/luts/", "lib:film/"] }`.

- **The file's order is the order a host offers them in.** An entry naming no folder, such as the space itself or an entry under a dot, lists nothing and stays in the file; a writer keeps what it doesn't read.
- **A folder is listed once.** One inside a folder its kind already lists is that one's, and a folder belongs to one kind.
- **Nothing in a listed folder is the space's content.** A search, a link's offers, the tags in use, a Class's rows, backlinks and the graph leave it out, except where they work among presets already: a search narrowed to the folder, a Class whose Folder rule names one. Preset folders stay in path resolution, rewrites and agent listings.
- **A listed folder follows a move**, its entry rewritten in the same operation, and a deleted one leaves the list. One a host can't find, or in a library it hasn't located, lists nothing there, and the host says so where it offers presets.
- **A host may offer presets of its own** beside the space's; neither hides the other.

### Templates

A space's templates are what the folders its [presets](#presets) list for `templates` hold: each is a file or a folder a host copies to start a new one, under the name the user types.

- **A file is a file template**, directly in a listed folder or in a group: a file a host's tree would list, but never one of the space's own files, such as `_structure.json`.
- **A folder with a `README.md` is a folder template**, the whole folder. The first `README.md` on the way down ends the walk: every subfolder below it is part of it.
- **A folder without one is a group**, read by the same rule; a group holding no template is left out. A listed folder's own `README.md` describes it and is no template.
- **Pragma's own templates** are read by the same rule.

#### Copying a template

- **A copy's name** is the one typed for it, plus a file template's whole extension, not added twice when typed. A taken name is refused, and a folder template's entries keep their own names.
- **`{{$title}}` takes the typed title verbatim, and the [date placeholders](#date-placeholders) the moment the copy is made.** `{{$title}}` is matched as they are, in any case and with nothing else inside the braces, and all are filled in one pass: in a Markdown file's body, inside its frontmatter's values, each one it changes written back as YAML needs, and anywhere in a Fountain file. Any other kind, and any other `{{…}}`, is copied as written.
- **A title no file name can carry** follows the typed-title rule of [Entry names](#entry-names): where the template writes `{{$title}}`, the title goes there and the copy takes a name derived from it. With nowhere to keep it, the name is refused.
- **A copy lands in the space**, never in a library or a preset folder, where it would stop being the space's content.
- **A folder copy leaves out** dot entries, symbolic links, `_site.json` and `_queue.json`, so it never binds a second folder to a site. A Markdown copy landing in a site drops `id` and `pushed`, as a duplicate does (`publishing.md`).
- **Nothing in a copy is rewritten.** A path inside a template arrives as written, and grants, kept by path, never carry over.

### Date placeholders

`{{$date}}` and `{{$date:FORMAT}}` write a moment into text wherever a rule fills them: a [template's copy](#copying-a-template), and text typed on a Flow node (see [Ports and types](#ports-and-types)). The `$` marks a value the host fills, as in `{{$title}}`, so none meets a name a user gives a placeholder: `{{date}}` is no date.

- **The moment is the user's**: what their clock shows, at their offset from UTC, where the host can tell it, else the host's own. One reading serves all that is filled at once, a whole copy or a whole run, so a run that crosses midnight names one day.
- **`{{$date}}` is the day, `YYYY-MM-DD`, and `{{$date:FORMAT}}` is FORMAT with each directive replaced**, POSIX `strftime`'s in its POSIX locale, so names are English on every host: `%Y` the year and `%y` its last two digits, `%m` the month, `%d` the day, `%H` the hour from 00 to 23 and `%I` from 01 to 12, `%M` the minute, `%S` the second, `%p` `AM` or `PM`, `%j` the day of the year, `%a` and `%A` the weekday as `Mon` and `Monday`, `%b` and `%B` the month as `Nov` and `November`, `%u` the weekday from 1 for Monday to 7, `%V` the ISO week and `%G` its year, `%z` the offset as `+0100`, `%F` for `%Y-%m-%d`, `%T` for `%H:%M:%S`, and `%%` for `%`. A number is zero-padded, and a `-` after the `%` drops the padding: `%-d` gives `9`.
- **Any other directive is written as it stands, and a FORMAT holding none of these leaves its placeholder as written**, so `{{$date:YYYY-MM-DD}}`, a format for another tool, never gives a wrong date.
- **The name is matched in any case, with nothing else inside the braces**: `{{$Date}}` is filled, `{{ $date }}` is not. FORMAT runs to the closing braces and holds no brace or line break.
- **Filling is one pass**: text a placeholder put in is never read for placeholders again.

## Document formats

The shared envelope and each document kind define what is stored, how it is read and written, and which effects are permitted. [Execution and authority](#execution-and-authority) governs Flow runs and grants; the [node catalog](flow-nodes.md) defines individual built-in nodes.

### Pragma Open Document Format

[Tables](#tables), [Classes](#classes), [Flows](#flows), and [Canvases](#canvases) use a shared HTML envelope with semantic markup, typed data, and metadata. Additional kinds needing structured, diffable storage should use this format before defining another. Its text remains inspectable and editable, and its semantic HTML remains legible in a browser or preview without a Pragma handler. HTML parsing tolerates imperfect markup; native elements such as `<table>` and `<dl>` retain their ordinary meaning.

Types and metadata use `data-*` attributes. Embedded JSON, including an Applet's manifest and a Flow's graph, lives in an inert `<script type="application/json">` block: it is parsed, never executed. A literal `</script>` inside the JSON is stored as `<\/script`.

The [format-version and safe-write rules](#format-versions-and-safe-writes) apply to the structured kinds. Each kind defines the elements it reads and the content it writes below.

#### Metadata

A Table, Class, Flow or Canvas says what it is about in a `<dl data-role="metadata">` block in its `<body>`, as a Markdown document does in its frontmatter:

```html
<dl data-role="metadata">
  <dt>description</dt><dd>Image-generation models to pick from.</dd>
  <dt>tags</dt><dd>studio</dd><dd>reference</dd>
  <dt>rating</dt><dd>4</dd>
</dl>
```

- **A `<dt>` is a key, and the `<dd>`s after it are its values**, grouped as HTML groups a description list: a run of `<dt>`s shares the `<dd>`s that follow it. A value is its element's text, trimmed, and an empty one is no value. A key with one value is text and with several a list, `tags` is a list whatever it holds, and a key with no value is still kept. A key written twice keeps its first group.
- **Any key may appear.** A host acts only on the keys it names: `description` ([Descriptions](#descriptions)), `tags` ([Tags](#tags)), `visibility` (`architecture.md`'s Privacy section), and a Table's `created` and `modified`, the days it was first and last saved.
- **A key's type is its [property type](#property-types)**, and its values stay text, as in a cell of that type. `media` and `path` keys read as text. A writer preserves `<dt>` attributes, which have no effect.
- **A writer keeps every entry**, in order, each with its values in order, and writes the block even when it is empty, so a file's shape never depends on its metadata.

### Text documents

A text document is plain prose with a selectable region, acted on in place. It carries no inline configuration; its actionable buttons come entirely from toolkits — Flows whose Button nodes are buttons (see [Actions](#actions)) — attached through the [Classes](#classes) holding it.

#### Text reads

A host's file read returns, for a text document:

```json
{ "kind": "text", "path": "...", "content": "...", "documentType": "note", "toolkits": [ ... ], "classLinks": [ ... ], "fields": [ ... ], "context": "...", "typedIn": { ... } }
```

Each entry in `toolkits` is a resolved toolkit `{ classPath, path, name, actions }`. The `classPath` names the Class or Table linking the Flow. Each action carries the Button's `nodeId`, its resolved toolkit `label` (see [Actions](#actions)), and a `nodeType` for its automatic icon. It also carries the node's `comment`, `color` and `buttonIcon` when present.

Each entry in `classLinks` is `{ classPath, name, paths }`: a Class holding the document, its display name, and the existing [other files](#what-a-class-links) it links, from the root. Each entry in `fields` is the [property type](#property-types) of one key, keyed and labeled by the key, so a host can draw that property as its type. `context` is the address of the document's closest scope's folder, and `typedIn` gives each typed key's.

#### Text embeds

An image embed names its image by a path, read as every path a note holds is (see [Links](#links)); a note inside a library names only its own library's files. A library embed renders only where a host has located that library, and a move never rewrites one. An image embed whose destination is a YouTube video URL is a **video embed**: a reader shows that video's player, and a plain link to the same URL stays a link. An image embed naming a [canvas](#canvases) shows its flattened image. An HTML `<img>` tag is an image embed too: `src` is its destination, and `width` and `height`, in pixels or percent, size it. Other HTML reads as text, an `<img>` in a block of HTML holding another tag included.

#### Text math

Math is TeX between `$` marks, or display math between `$$` marks. An inline `$` opens before a non-blank and closes at the next `$` that follows a non-blank and precedes no digit, so `$5 and $10` is text. A line opening with `$$` and holding no other `$` starts a block, which runs, blank lines included, to a line ending in a `$$` run at least as long with no `$` before it, or to the end of its quote, list item or document. An escaped `\$`, and a `$` right after `{{`, as in `{{$date}}`, opens and closes nothing. Nothing in math is read as Markdown, so it holds no link or tag; a reader may typeset it or show it as written, and a title reads it as written.

### Tables

A **Table** is a small, reusable, multi-column table of rows — e.g. a shared list a Flow offers as a dropdown rather than duplicating it. Rows are real persisted file content: every add, edit, and delete round-trips to disk.

#### Table storage

`.table.html`, one file per Table.

```html
<!DOCTYPE html>
<html data-format="table" data-format-version="1.0">
<head>
  <meta charset="utf-8">
  <title>Target models</title>
</head>
<body>

  <dl data-role="metadata">
    <dt>description</dt><dd>Image-generation models to pick from.</dd>
    <dt>created</dt><dd>2026-08-08</dd>
    <dt>modified</dt><dd>2026-08-09</dd>
  </dl>

  <table data-role="data">
    <thead>
      <tr>
        <th data-field="value"    data-type="text">Model</th>
        <th data-field="provider" data-type="text">Provider</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>Nano Banana Pro</td><td>Google</td></tr>
      <tr><td>Seedream 5.0 Pro</td><td>ByteDance</td></tr>
    </tbody>
  </table>

</body>
</html>
```

- **`<html data-format>`** must be `"table"`; otherwise the file reads as empty and, unless blank, read-only. `data-format-version` follows [Format versions and safe writes](#format-versions-and-safe-writes).
- **`<head><title>`** is the Table's display name, the only place it is stored.
- **`<dl data-role="metadata">`** holds its [metadata](#metadata).
- **`<table data-role="data">`** holds the columns in `<thead>` and the rows in `<tbody>`.

The `.html` suffix is required so the file can render in a plain browser or repository preview. A Table can live anywhere in a space; references to one are explicit paths, including a Flow node's configured path.

#### Table columns

Each `<th>` in `<thead>` defines one column. Its text is the label. Renaming a column changes only this label; its id remains unchanged.

A column's id is unique within its Table and never empty; a column breaking that has no id to be named by. A host making a column takes the id from its name: lowercase ASCII letters and digits, an accent folded to the letter under it, each other run of characters one underscore and none at either end, made unique by `_2`, `_3` and so on, or `column_1`, `column_2` and so on for a name with nothing left. A user may change an id, by the same rule; the host then changes the cards' tiles that name it, and may change what else does.

| Attribute | Meaning and default |
|---|---|
| `data-field` | The column id. |
| `data-type` | `text`, `select`, `checkbox`, `date`, `datetime`, `number`, `integer`, `score`, `media`, `color`, or `path`. Any other value reads as `text`, `list` included: a cell holding several values has no format. |
| `data-options` | A `select` column's options, comma-separated. |
| `data-media-folder` | For `media`, the destination for a desktop drop, written as its values are. Absent means the Table's folder. Values are not limited to that folder. |
| `data-show-name` | For `media`, shows the file's name beside its picture. When absent, only the picture is shown. |
| `data-default` | For `datetime`, `"now"` gives a new row the moment it is added. Absent means blank. No other value is defined, and the attribute has no meaning on another type. |
| `data-max` | For `score`, the top of its scale, a whole number from 1 to 10. Absent means 5. |
| `data-reject` | For `score`, a value may be `-1`, rejected. |

A writer keeps a `data-type` it doesn't know, and any attribute of a `<th>` it doesn't read, writing them back as found.

#### Table rows

Each `<tbody><tr>` is a row. Cells correspond to columns by position, and each `<td>`'s text is its value. A row may carry an id, `data-id`, by which a run finds it again however it moved or changed. A host gives every row it adds an id, `r_` and eight lowercase hex digits drawn at random, and never adds, changes or drops the id of a row already there; an id two rows share names neither.

| Type | Value and reading rules |
|---|---|
| `text`, `select` | Plain cell text. |
| `checkbox` | The literal text `"true"` or `"false"`. |
| `color` | CSS hex `#rgb` or `#rrggbb`, in any case on read; canonical form is lowercase `#rrggbb`. An unmatched value, including a color name or an empty cell, displays no color and is preserved verbatim. |
| `date` | A day, `YYYY-MM-DD`. |
| `datetime` | A date and time under the rules below. |
| `number` | Plain cell text edited through a numeric input, read as a number when it parses: a dot for decimals, no grouping. It is not canonicalized. |
| `integer` | Plain cell text edited through a numeric input. It is neither parsed nor canonicalized. |
| `score` | A whole number from 1 to its `data-max`; `0` or an empty cell is no score, and with `data-reject`, `-1` is rejected. Any other value displays as text and is preserved. |
| `media` | A file reference read as an image embed in a note: relative to the Table's folder, or an explicit `lib:<id>/…` address. A Table inside a library names only files in that library. Empty means no file; a missing file displays as missing and its value is preserved. |
| `path` | A file or folder reference under the same rules as `media`, with a trailing `/` for a folder. It names an entry to open or pass to a Flow, and a host offers a picker. |

A `datetime` is an ISO 8601 date and time. Seconds are optional, a space may replace `T`, and reading is case-insensitive. A value a user sets is written in clock time to the second with no zone, such as `2026-12-11T19:00:00`, and shows as written on every machine. A value with `Z` or a UTC offset names that instant and shows in the viewer's local time; a host writing a moment, as `data-default="now"` and a Flow do, writes its own clock time and offset, such as `2026-12-11T14:00:00-05:00`. A value is kept as written until it is set. A date without a time, or an impossible date such as February 30, displays as ordinary text and remains verbatim, as does a `date` with anything after its day.

#### Table views

`data-layout="cards"` on `<table data-role="data">` makes the default view one card per row. Absent means a grid. The layout a host is showing is host state and is never written back; the attribute supplies the default.

`data-row-height` on `<table data-role="data">` is how many lines of each value a row of the grid shows: a whole number from 1, or `all`, in any case. Absent, or a value a host can't read, shows one, and a longer value is cut with an ellipsis. It is the Table's own, never host state, and a writer keeps it as found.

A card takes its picture from the first `media` column, its title from the first column other than the picture, and its badge from the first `select` column other than the title. Every other column is a line. No additional layout attributes are required.

#### Table row cards

A row's full card shows its fields as tiles on the grid [App mode](#app-mode) lays out. `<ol data-role="card">`, after `<table data-role="data">`, arranges it:

```html
<ol data-role="card">
  <li data-field="frame" data-columns="3" data-rows="3"></li>
  <li data-heading="Story"></li>
  <li data-field="action" data-columns="6" data-rows="2"></li>
</ol>
```

- **Each `<li>` is a tile, in order.** `data-field` names the column it shows, else `data-heading` is a heading across the card, its value the text. An item naming no column, or with neither, is skipped.
- **`data-columns` and `data-rows`** span the tile as `appModeSize` spans an App mode item: whole numbers from 1, the host's choice where absent.
- **The card shows the columns it lists**, or every column in order without the block. A writer adds the block only once a card is arranged, and keeps it, empty included. An added column joins its end; a deleted one leaves it.

#### Table small cards

`<ol data-role="small-card">`, after the row card's block, arranges the card a cards view draws for each row, on a grid four tiles across. Its items mean what a [row card](#table-row-cards)'s do, and `<li data-title>` places the card's title:

- **The parts stay the [cards view](#table-views)'s.** The tiles place and size the picture, the title, the badge and the lines, and `data-columns` stops at 4. A column the block doesn't list is off the card.
- **Without the block**, the card is composed as the cards view says. A writer adds the block only once the card is arranged, and keeps it. An added column joins its end; a deleted one leaves it.

#### Table links

`<ul data-role="links">`, after the small card's block, lists the Flows the Table links, one `<li>` each, in order, each a path read from the Table's folder, as a [Class's links](#what-a-class-links) are. They are the Table's first toolkits (see [Toolkit resolution](#toolkit-resolution)). A writer leaves the list out when it is empty, and a Table's read gives it as `links` beside its resolved `toolkits`.

#### Table writes

Reading is inert, through an HTML parser rather than a browser. Saving re-serializes the whole Table through the same document-write path as any other file. Serialization is deterministic: after a one-row edit, every other line remains byte-identical.

The [safe-write guard](#format-versions-and-safe-writes) applies before any whole-file save.

#### New table rows

A row added by a user, [Add Row](flow-nodes.md#addrow) or [Write Table](flow-nodes.md#writetable) fills every column without a supplied value as follows:

| Column | Starting value |
|---|---|
| `select` | Its first option. |
| `checkbox` | `"false"`. |
| `datetime` with `data-default="now"` | The moment the row is added. |
| Any other column | Blank. |

Adding a column gives existing rows the same starting value, except that a `datetime` remains blank: adding the column establishes no creation time for those rows. Changing a default never rewrites existing rows.

### Classes

A **Class** defines a group of files, the fields they share, and the views and tools available for them. Its rows are Markdown notes, screenplays, Tables and media, and a row's values are its own file's, a note's in its frontmatter, so nothing is copied out of a file and several Classes may show the same one. A Class holds a filter, which picks its rows from its root, its [fields](#class-fields), its [views](#class-views), and the files it [links](#what-a-class-links) them to.

#### Class storage

`.class.html`, one file per Class.

```html
<!DOCTYPE html>
<html data-format="class" data-format-version="1.0">
<head>
  <meta charset="utf-8">
  <title>Lyrics</title>
</head>
<body>

  <dl data-role="metadata">
  </dl>

  <ul data-role="filter">
    <li data-property="file.folder" data-test="is">*/lyrics</li>
  </ul>

  <ul data-role="links">
    <li>lyrics.flow.html</li>
  </ul>

  <table data-role="fields">
    <thead>
      <tr>
        <th data-field="status">Status</th>
        <th data-field="cover">Cover</th>
        <th data-field="file.modified">Modified</th>
      </tr>
    </thead>
  </table>

  <ol data-role="views">
    <li data-name="Board" data-layout="cards" data-group-by="status"></li>
    <li data-name="Drafts" data-sort="file.modified" data-order="desc" data-fields="status,file.modified">
      <ul data-role="filter">
        <li data-property="status" data-test="is">draft</li>
      </ul>
    </li>
  </ol>

</body>
</html>
```

- **`<html data-format>`** must be `"class"`; reading and writing follow [Format versions and safe writes](#format-versions-and-safe-writes). **`<head><title>`** is its [display title](#display-titles), and **`<dl data-role="metadata">`** is its [metadata](#metadata).
- **The filter, links, card and views are `<body>`'s own children**, read only there, since a view may carry a filter of its own.
- **`<ul data-role="filter">`** holds rules, one `<li>` each: `data-property` names a [value](#class-values), `data-test` a test, and its text the test's values, comma-separated.
- **`<ul data-role="links">`** lists files, one `<li>` each, in order, each a path read from the Class's folder. A writer leaves it out when it is empty.
- **`<table data-role="fields">`** holds the Class's [fields](#class-fields), and **`<ol data-role="views">`** its [views](#class-views). Neither changes which files a Class holds.

#### Membership

- **A Class's rows come from its root**, the space or its library, as a host's tree lists it: no dot entry, and nothing reached through a symbolic link. Its filter keeps the rows it holds, so a Class with no filter holds every one.
- **Its Folder rule says which folders they come from**: the first rule of its own filter on `file.folder` that tests `is` or `within`. A host may read only the folders it names, and below a pattern's first `*`, since every row it holds is among them.
- **A row is** a Markdown note, Fountain screenplay, Table, image, video, audio file, PDF or folder holding an `index.md`. Read the folder through its `index.md` and count it in its parent. Exclude `index.md`, `README.md` and `AGENTS.md` as individual notes. A Class, Flow, Applet or Canvas is never a row. Count a file reached twice only once.
- **[Presets](#presets) are no rows** unless the Folder rule names a folder among them.
- **The Class's filter keeps a row when every rule holds**; a view's narrows only what that view shows. Each rule tests one of the row's values against its own: `has`, that one of the rule's values is the row's value or one of its items; `is`, that the row's value, not a list, is one of them; `within`, on `file.folder` alone, that the row's folder is one of them or below one; `contains`, that one of them is inside the value's text or an item's, ignoring case; `at-least`, `at-most`, `above` and `below`, that the value or an item orders so against one of them, a number against a number, text written as one too, or an [instant](#folder-order) against an instant, by day when the rule names a day; `empty` and `not-empty`, where absent, blank and an empty list are empty. A test a reader doesn't know holds, so a newer one hides nothing.

#### Class values

- **A note's values are its frontmatter's keys**, none when its frontmatter doesn't parse. A screenplay's are its title page's, whose keys match in any case; a Table's its [metadata](#metadata)'s, a typed key held as its [type](#property-types) stores it; and a media file has none. A folder's row reads its `index.md`.
- **A row's title** is its file's [display title](#display-titles), a screenplay's from its title page. A folder row's is the leading heading of its `index.md`, else the folder's name, and a media file's is its name without extension.
- **A key starting with `file.` names one of the file's own facts**, never a property, and no Class sets one:
  - `file.name`: its name without extension; a folder row's is the folder's.
  - `file.folder`: the folder it sits in, written from the Class's [scope](#scopes): `.` for the scope's folder, `album/lyrics` below it, and from the root, `/…`, outside it. A folder row's is the folder holding it.
  - `file.kind`: `Note`, `Screenplay`, `Table`, `Image`, `Video`, `Audio` or `PDF`; a folder row's is `Note`.
  - `file.ext`: its extension in lower case, without its dot, such as `fountain` or a Table's `table.html`; a folder row's is `md`.
  - `file.size`, in bytes, and `file.modified`, the instant it last changed.
  - `file.path`: its address from the root, `/…`.
  - `file.tags`: every tag it carries, those a `has` on `tags` counts, each once.
- **On `tags` and `file.tags`, a test reads the tags a value names**, and a tag matches in any case, as does one [nested](#tags) under it. A `has` on `tags` counts a note's [inline tags](#sources) with its frontmatter's.
- **A kind matches in any case** on `file.kind`, and an extension on `file.ext`, with or without its dot.
- **`is` and `within` on `file.folder` take a pattern**: a `*` step stands for any one folder name, and a leading `/` names a folder outside the scope. Names match in any case, and a value with no `*` is the folder it names, however it is written.
- **`this.file.folder` is the Class's own folder** wherever it sits, so a moved Class or a template's copy reads its own. A folder of that name is written `./this.file.folder`.
- **`world`, in any case, is every folder a `screenplay.world` setting names** in the Class's root, not only its own scope's. A folder of that name is written `./world`.

#### Class fields

**The `<thead>` of `<table data-role="fields">` lists a Class's fields**, one `<th>` each: its `data-field` is a key and its text the label. A `<th>`'s other attributes are written back as read, and mean nothing.

- **`data-field` is a key**: one of a row's [values](#class-values), or one of a file's own facts. It holds no comma, since a view lists keys comma-separated.
- **A field's type is its key's [property type](#property-types)** where each row sits. A file's own fact keeps that fact's type, `file.kind` being a `select` of its kinds in the order [Class values](#class-values) lists them.
- **A missing key is blank.** Adding a field writes nothing.
- **Only a note's values are set**, a folder row's in its `index.md`: never a screenplay's title page, a Table's metadata, a media file, a file's own fact, or a note whose frontmatter doesn't parse.
- **Setting a value writes one key**, every other key kept as the [frontmatter](#frontmatter) edit rule keeps it. Blank text removes the key, a checkbox is always `true` or `false`, and text that isn't its type's, such as `3a` in an `integer`, is stored as typed.

#### Class views

`<ol data-role="views">` lists a Class's views, one `<li>` each, in order. A host opens the first, and which one it shows is its own state, never written. A Class with none shows every row in one list, with every field.

- **`data-name`** names the view.
- **`data-layout="cards"`** shows a card per row; absent means a list, a line per row.
- **`data-sort`** names a key the rows are ordered by, ascending unless **`data-order="desc"`**.
- **`data-group-by`** names a key the rows are grouped by.
- **`data-fields`** lists the keys of the fields the view shows, comma-separated, in order. Absent means every field, in the Class's order, and a key naming no field is skipped.
- **A `<ul data-role="filter">` inside it** holds the view's own rules, read as the Class's are (see [Membership](#membership)).

A writer leaves out the list layout and the ascending order. A view shows its rows by these rules:

- **A row leads with its title.** A card is composed as a [Table card](#table-views) is, with the row's title for its title: the first `media` field the view shows is its picture, the first `select` its badge, and every other field a line. A media row is its own picture.
- **A sort compares values as [Folder order](#folder-order)'s property order does**, rows with no value after the rest in either direction and ties in name order.
- **With no sort**, a Class reading one folder, the one its Folder rule names or its whole root, shows its rows in the order the host shows that folder, its subfolders' depth-first as a tree does. Rows from several folders are in name order.
- **Groups keep the view's order inside each**, and come in natural order of their values, a `select` field's options first in their own order. The rows with no value come last, and a list value groups as all its items together.

#### Class row cards

`<ol data-role="card">`, after `<table data-role="fields">`, arranges a row's full card as a [Table row card](#table-row-cards) is arranged, each `data-field` naming one of the Class's fields by key. The card leads with the row's title.

#### Class small cards

`<ol data-role="small-card">`, after the row card's block, arranges the card every cards view draws as a [Table small card](#table-small-cards) is arranged, its title the row's title. A view's fields still decide which of its tiles show.

#### New notes

A host that makes a note from a Class puts it in the first folder its Folder rule names, a pattern's before its first `*`, else in the Class's own folder, never one below it; for `world`, the world folder of the Class's own scope. It offers none where there is no such folder or its root takes no writes, nor in a view where a note fails a `file.kind` or `file.ext` rule, the Class's or the view's.

- **The typed title** is kept as the note's leading heading, and a legal name derived from it (see [Entry names](#entry-names)).
- **Each field's starting value** is written where it isn't blank, as a [new Table row](#new-table-rows) gets one.
- **What keeps it in the view it was added from** is set over that: each `has` rule's first value, from the Class's filter and the view's, added to its key's list; each `is` rule's value where it names exactly one; then the group it was added under, the group of rows with none removing that key. An `is` value and a group are typed as their field stores them. A file's own fact is never set, though a `has` on `file.tags` adds to `tags`. On `tags`, it adds the tag its value names, unless the note carries it or one nested under it.
- **A Class linking a Markdown file template** makes the note as a copy of it instead, titled as [Copying a template](#copying-a-template) says. The starting values then fill only keys the template's frontmatter leaves out, and what keeps the note in view is set over it. With several linked, the host asks which.

#### What a Class links

Only the space's own Classes link anything, never one in a library or a preset folder. What a link gives each of its rows follows from what it names, and a link naming nothing gives nothing:

- **A Flow in the space**: its buttons in the row's toolkit (see [Toolkit resolution](#toolkit-resolution)).
- **A Markdown file template** in a folder the space lists for templates: what a [new note](#new-notes) made from the Class starts from.
- **Any other file**, in the space or a library: a place among the row's links, under the Class.

A Table row is given only a Flow's buttons, after those of its own [links](#table-links).

### Applets

An **Applet** is a `.applet.html` document that runs its own logic in a sandboxed iframe rather than being pure data a host renders — real code and any UI, traded against needing an explicit trust boundary. **On its own an Applet touches nothing**: no space read or write, no model call, no host picker. Anything more comes from a Flow: the Applet declares ports, and as a node in a Flow it takes inputs and gives outputs while the Flow's built-in nodes read, write and call models (see [Applet nodes](#applet-nodes)).

#### Core model

1. **Logic** — the file's own raw HTML/JS/CSS, mounted into an iframe via `srcdoc` (never `src` pointing at a space URL), with `sandbox="allow-scripts"` and no `allow-same-origin`. The resulting opaque (`null`) origin is load-bearing: the frame cannot read the parent's DOM, session cookie, or same-origin-authenticated network. `postMessage` is its only channel out, and the host answers no request on it.
2. **Manifest** — a declarative block embedded in the file, read by the host outside the sandbox and never handed to the iframe: the Applet's identity, its look, the files it imports and, for a Flow node, its ports.
3. **State** — none of its own. There is no sealed per-applet store: no SQLite, no applet-private blob, no `localStorage` reachable inside the sandbox. As a Flow node, what it hands back is saved in the Flow, a space document like any other.

#### Manifest

Embedded as a `<script type="application/json" data-role="manifest">` block, parsed inertly:

```html
<script type="application/json" data-role="manifest">
{
  "version": "1.0",
  "meta": {
    "name": "3D Stage",
    "version": "0.3.0",
    "description": "Block a shot: a camera, a figure and a light on a set."
  },
  "style": "default",
  "imports": { "three": "space:tools/three/three.module.js" },
  "ports": {
    "inputs": [],
    "outputs": [
      { "id": "description", "type": "text" },
      { "id": "frame", "type": "image", "description": "The camera's view." }
    ]
  }
}
</script>
```

- **`version`** — the manifest format version (see [Format versions and safe writes](#format-versions-and-safe-writes)).
- **`meta`** — optional display identity: `name`, `description`, and a purely informational `version` (the author's own label).
- **`style`** — optional; see [Standard style](#standard-style).
- **`imports`** — optional; see [Imports](#imports).
- **`ports`** — optional; see [Applet nodes](#applet-nodes).

**`capabilities` is not part of the format.** A manifest that lists any is refused, with the reason shown, rather than run with calls that fail: an Applet's reads, model calls and writes belong to a Flow's built-in nodes. An empty list, or none, is an ordinary Applet.

#### Imports

`imports` maps module specifiers to the files the Applet imports. A path follows [Addresses and libraries](#addresses-and-libraries): an address from its root, anything else from the Applet's folder. An import is a `.js` or `.mjs` module, or a `.glb` model, in the space — never a document, never a file in a library. **An import is part of the Applet**: it travels with the Applet's space and is read with no grant, so naming one cannot read a document into the frame, and a library's file reaches an Applet only through a Flow, under a `readFile` grant. A `.glb` imports as a module whose default export is the file's bytes, as an `ArrayBuffer`. A model is always glTF's one-file form: a `.gltf` names its buffers and textures by relative URI, which the frame cannot resolve.

The host reads each import and hands it to the frame as a `data:` URL in an import map, placed after the frame's policy and before the Applet's own markup, so the frame fetches nothing. A `blob:` URL made by the host page would not do: it belongs to the page's origin, which the frame doesn't share. **An import reaches another only by bare specifier**, never by relative path, since a module loaded from a `data:` URL has no location to resolve one against; a package published as several files is bundled into one. An import that can't be read stops the Applet from opening, with the reason, rather than letting it run on part of its code.

#### Applet nodes

An Applet is a node in a Flow through the `ports` its manifest declares: `{ "inputs": [...], "outputs": [...] }`, each port `{ id, type, description }` over the Flow port types but `video` and `prompt` (see [Ports and types](#ports-and-types)), the optional `description` one line on what it carries. The id should follow the built-in style, lowercase snake_case, and is the pin's only name; a `label` is ignored. The node names its Applet by path rather than holding its code, so one Applet serves every Flow that uses it, a fix lands once, and a Flow holds only each use's state. A port without a usable id or type is dropped, as is a repeated id, and every input is optional. **A port id is a wire identifier for every Flow that uses the Applet**, as a built-in node's is.

The host runs an Applet live in its node while the Flow is open. Its ports decide what a run does with it:

- **Outputs only.** The host saves what the Applet reports, and a run reads those saved outputs without executing it, so it runs headless exactly as it runs from its graph. A node whose Applet has reported nothing fails, naming why.
- **Inputs only.** The host hands it the values wired in after each run, and after a refresh that changed them.
- **Inputs and outputs.** A run or a refresh calls the function the Applet gave `pragma.compute` and hands on what it returns, once per item inside a For Each. What an earlier call returned answers other inputs, so none of it is saved in the Flow, and outputs such an Applet reports are refused.

The host calls that function in a sandboxed frame apart from the one the user sees, one call at a time for each node. It answers from its two arguments alone, since a host may start a new frame for any call and may reuse an answer while both stay the same. The host sets a time limit, shorter for a refresh than for a run, and stops a call that passes it. It calls only code matching the node's `appletHash`. A host with no window to run a frame in refuses the run before any node starts.

The node's config holds `appletPath`, dragged from the tree; the `appletHash` and `ports` its file had when last read, so a run and the graph type edges without reading it; and the `state` and `outputs` it last reported, each capped at 2 MB of JSON. The client the host injects into a node's frame:

```js
pragma.state               // what the Applet last handed back, or undefined
pragma.setState(value)     // saved in the node's config, handed back on the next open
pragma.setOutputs(values)  // keyed by output port id; an image port takes a data: URL
pragma.onInputs(listener)  // called with the values wired into its inputs, when a run or a refresh brings them
pragma.compute(fn)         // fn(inputs, state) returns the outputs, or a promise of them
```

Inputs arrive as `{ type, value }` by input port id, an image as `{ type, mediaType, data }` with its bytes in base64. An input no value reached is absent.

A report, or what a call returns, is checked against the declared ports, and one value of the wrong type, or for a port not declared, refuses all of it. An Applet running on its own gets inert versions of the same calls, so one file serves both ways.

`appletHash` covers the Applet file and every import it loads. The Applet's code shapes what reaches the Flow's Generate and write nodes, as a Prompt node's text does, so **a save where an Applet node already in the graph records a different hash does not carry the Flow's grants forward** (see [Capability digest](#capability-digest)), whether the code changed inside the host or outside it. A node first added is the user's own drag, and doesn't count.

#### Network

An Applet's script has no network access. A host refuses every request the frame can cause, not just script's own `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `sendBeacon`: an image, script, stylesheet or font URL, and the frame navigating itself, each carry data out in the URL, and a remote script would also run code the node's recorded hash never covered. Only `data:` and `blob:` URLs, which never leave the frame, load. A frame may navigate itself wherever the page holding it lets a frame load, so that page lets frames load only a [video embed](#text-embeds)'s player. Two ways out remain: navigating to that player's site, and a WebRTC peer connection, which browsers give a page no way to deny a frame.

#### Standard style

`style` in the manifest is an optional string; `"default"` is the only value that does anything. An Applet that sets `"style": "default"` is styled by the host, which injects a stylesheet ahead of the Applet's own markup; any other value, or an absent field, leaves the Applet's CSS untouched. The stylesheet is inlined as text, never linked: a request from the opaque-origin frame carries no session cookie, so a passphrase-protected host would answer it with its login page.

**The CSS class vocabulary is the contract; its visual declarations belong to the host.** An Applet that opts in can rely on every name below being styled without supplying CSS of its own. It may also supply its own CSS. A host must style the complete vocabulary, using its own palette and appearance.

| Selector | Role |
|---|---|
| `body` | the Applet's page ground and base type |
| `.form` | the single-column body wrapper |
| `h1`, `.description` | the Applet's title and its subtitle line |
| `.field` | one labeled control: a `label` plus a `textarea` or `select` |
| `.checkbox-field` | a `.field` whose label and checkbox sit on one line |
| `button` | a bare button element, needing no class |
| `.error` | an inline failure message |

The vocabulary is deliberately small: enough for a form-shaped Applet, not a component library. Anything richer is the Applet's own CSS, which it may still declare — the host's stylesheet is placed first, so a same-specificity rule the Applet declares afterward wins by document order.

A host may only use signals available inside the sandbox to pick a light or dark rendering. A sandboxed iframe cannot see the host page's DOM, so an Applet is styled from the OS/browser preference, never from an in-app appearance setting the host exposes elsewhere.

#### Sharing

A `.applet.html` file is shared as a space document: copied, versioned in git, or dragged into another space. Its imports travel with it only when copied too. A Flow copied without its Applet shows the node as missing.

### Flows

A **Flow** is a `.flow.html` document holding a node graph: typed nodes connected by typed edges, run on demand by the host. Unlike an Applet, a Flow carries no script of its own — it is inert data. The node types are the host's, and the graph only names them.

The layering: the **Flow model** (this section) is the portable program; a graph editor is one view over it; the host's node implementations are its executable building blocks. A different editor or runtime could exist without changing the format.

A run follows [Execution and authority](#execution-and-authority); a toolkit button also follows [Actions](#actions).

#### Flow storage

```html
<!DOCTYPE html>
<html data-format="flow" data-format-version="1.0">
<head>
  <meta charset="utf-8">
  <title>Character sheet</title>
  <script type="application/json" data-role="graph">{
"nodes": [
  ...
],
"edges": [
  ...
],
"viewport": {"x":0,"y":0,"zoom":1}
}</script>
</head>
<body>

  <dl data-role="metadata">
    <dt>description</dt><dd>Builds a character sheet from a Table row.</dd>
  </dl>

</body>
</html>
```

- **`<html data-format>`** must be `"flow"`, or the file reads as an empty graph — read-only, as is one whose graph block isn't valid JSON (see [Format versions and safe writes](#format-versions-and-safe-writes)). A missing or blank file, or a blank graph block, reads as an empty graph and opens editable. **`data-format-version`** is the format version.
- **`<head><title>`** is the Flow's display name — the only place it is stored.
- **`<dl data-role="metadata">`** is the Flow's [metadata](#metadata). No `created`/`modified` counterpart.
- **`data-role="graph"`** — the graph, in Pragma's own canonical shape, never a graph library's. Serialization is deterministic and byte-stable for unchanged content; node and edge order is array order. A writer puts each node field, each config setting and each edge on its own line, with positions and sizes in whole graph units and the viewport's zoom to two decimals; a reader accepts the graph in any JSON layout.

A Flow has **no manifest and no `capabilities` field**: it carries no script of its own, and its [capabilities](#capabilities-and-grants) are derived from its graph.

#### Graph shape

```ts
FlowGraph {
  nodes: FlowNodeInstance[]
  edges: FlowEdgeInstance[]
  viewport?: { x, y, zoom }
  runAppModeOrder?: number      // where Run sits among App mode's items
  runAppModeSize?: { columns, rows }  // Run's span in App mode, in grid cells
  appModeActive?: boolean       // whether the flow opens in App mode
}

FlowNodeInstance {
  id: string
  type: string                  // a node type; see Node types, below
  typeVersion?: string          // the type's version when this instance was created
  position: { x, y }
  config: Record<string, unknown>
  size?: { width, height }
  label?: string                // per-instance display name; absent = the type's label
  comment?: string              // one line of plain text for the node's users; absent = none
  color?: string                // "#rrggbb" node color; absent = default
  buttonLabel?: string          // Button only, the toolkit label
  buttonIcon?: string           // Button only, a toolkit icon name
  collapsed?: boolean
  settingsFolded?: boolean      // the card's set-once settings folded to a summary
  unusedPinsHidden?: boolean    // the card's unused pins hidden
  mode?: "disabled"             // a run leaves the node out (see Execution); absent = it runs
  exposed?: string[]            // port ids / config keys shown in App mode
  appModeOrder?: number
  appModeSize?: { columns, rows }  // the node's span in App mode, in grid cells
}

FlowEdgeInstance { id, source, sourcePort, target, targetPort }
```

**`viewport` and `appModeActive` are the Flow's default view**: where its graph opens, and whether in App mode. A host writes them only when asked to make its view the default, never with a pan, zoom, switch of view or other save.

**`unusedPinsHidden`** hides each unwired output, optional input, and widget input at a new node's value, unless exposed.

**`buttonIcon`** names an icon in the host's collection with `[a-z0-9]+(-[a-z0-9]+)*`. An absent or unknown name leaves the toolkit icon to the host.

`config` is an unvalidated bag per node type. **Port ids and config keys are wire identifiers**: a saved edge references a port by id, so renaming a port id or config key orphans every saved graph that uses it. A built-in port's id is lowercase snake_case (`aspect_ratio`, `image_1`) and is also the name its pin shows; a form for a Flow's users may show it as words. Load Canvas's layer pins are the one exception: a layer's id, a dot and what the pin replaces (`l_e284c7d9.image`), shown by the layer's name. Node labels, categories, and keywords may change freely; ids may not. `typeVersion` and `data-format-version` do not trigger migrations. The file's `data-format-version` still governs the [safe-write guard](#format-versions-and-safe-writes).

#### Ports and types

Port types are `text`, `image`, `boolean`, `object`, `number`, `video`, and `prompt`. **A `video` value names a clip without carrying its bytes**: by its digest, the SHA-256 of the clip's bytes as hex, with its media type and the `width`, `height`, `duration` (seconds) and `frameRate` its header gives, each null where the header gives none, and `variableFrameRate`, true where that rate is an average, and by its `path` when the clip is a file in a space or library. A node that sends a clip's bytes on has the host read them where they are used, under the Flow's grants. **A `prompt` carries text and media.** `@image_N`, `@video_N` and `@audio_N` number each kind from 1. Audio and video travel by path, media type and SHA-256. Only Generate Video accepts them among generators. **An `image` value leaves a run as its bytes**, for an Applet, a model or a caller: base64, as a JPEG, PNG, GIF or WebP, the types every vision model takes. A host converts an AVIF to WebP there, and refuses any other type. How it hands an image between nodes is its own. A file it reads again for that and finds changed fails the node that needs it, naming the file.

- **Types match exactly.** An edge connects ports of the same type, without coercion. Any conversion belongs to an explicit node in the graph: text reaches a `prompt` input through a Prompt.
- **An input accepts at most one edge.**
- **An editor refuses a new edge joining two types.** A saved edge follows the rules under [Run order and failure](#run-order-and-failure).
- **An edge naming an absent port fails its target node**, naming the port. The editor draws that edge to a pin marked missing; the pin permits disconnection only, so the problem can be repaired before a run.

A **widget input** is an input port that also has an inline fallback control (a text box, a checkbox, or a select) used when nothing is connected; the fallback value lives in `config[portId]`. A plain input port with no widget is connect-only: unconnected means empty. A port may be marked `required: false` to say it is optional despite having no widget.

**Text typed on a node has its [date placeholders](#date-placeholders) filled when a run reads it**: a text box's fallback, a Prompt's or Choice's own `text`, and Make Object's values. A value that arrives on a wire is used as it arrives, and [`templateVariables`](flow-nodes.md#templatevariables) is the node that fills wired text.

#### Node types

The built-in node types are specified in [Flow nodes](flow-nodes.md), each under its type id: its ports, config, capability, and the rules it runs by. An Applet node's ports are its Applet's, not the registry's (see [Applet nodes](#applet-nodes)).

**Paths in config come only from a drag off a tree**, or for `lut` a pick among [presets](#presets), never typed, and are re-read fresh on every run. Every node but `loadImage`, `loadVideo`, `lut`, `prompt`, `generateImage` and `generateVideo` takes space paths only and refuses another root's. A node may also take its path from a wire (see [Wired paths](#wired-paths)).

#### App mode

A Flow has two views over the same graph: the **graph** and **App mode**, a form of exactly the fields marked exposed, on the nodes a run doesn't leave out. Marking is per field, and only for fields that hold a value by themselves — widget inputs, outputs, config fields, and the folder/Table/image/video pickers — never for a connect-only socket. `exposed` on the node instance is the persisted list.

- **Inputs are editable; outputs are read-only and filled by a run.** A field output is the exception: a Prompt's, Text's or Choice's `text` passes on the node's own value, so exposing it gives a text box or dropdown for that value. Where a wire stands in for that value, the output is a result.
- **An exposed Applet node's `state` shows the Applet itself**, in a frame as tall as its item. The Applet fits itself to that frame.
- **Each node's exposed fields form one item**, ordered by `appModeOrder`. Run is another item, ordered by `runAppModeOrder`. Missing orders sort last in array order.
- **Editing a field edits the same `config` the graph reads.** Run is the shared action in both views.
- **The selected view is host state.** The default view is the Flow's `appModeActive` (see [Graph shape](#graph-shape)).

**Item sizes are grid spans.** `appModeSize` gives an exposed node's item a span of `columns` by `rows`; `runAppModeSize` does the same for Run. Items fill the grid row by row in App mode order.

- The grid has six columns, or two when narrower than 650 CSS pixels. Three columns span half the six-column row. A width at or beyond the grid's column count spans the whole row.
- Both dimensions are positive integers. Any other value reads as absent; an absent size uses the host's default for that item.
- The host determines cell heights, gaps, and defaults, and may cap `rows`. A host presenting App mode as a list may ignore sizes.
- Sizes never reorder a run's inputs or results.

### Canvases

A **Canvas** is a layered picture. Its [layers](#canvas-layers) include images, text, shapes, 3D objects, gradients, solid colors, adjustments and groups. Images link to files in the space or a library. The file draws itself in a browser, and a host flattens it into one picture.

#### Canvas storage

`.canvas.html`, one file per Canvas.

A Canvas can own images, LUT files and 3D models in a sibling folder named by dropping `.html` from its filename. The folder’s `_manifest.json` names the sibling Canvas in `owner`. Only files of these kinds in that folder that its layers directly reference belong to it. Verify both the manifest and the layer paths before treating the pair as one entry. Leave unverified folders and unrelated files visible and untouched. Carry verified assets through moves, duplication, Trash and restore. Keep asset paths resolvable and subject to the usual access checks.

An imported image gets a random filename before upload and keeps its bytes and extension. Use the original name without its extension only for the initial layer name. Renaming the layer leaves the image path unchanged. An image dragged from the space or a library stays linked. Embedding a linked image, LUT file or 3D model copies its bytes into the folder under its own name and points the layer at the copy. Later changes to the original don't reach the layer. Painted pixels, a layer's or its mask's, are a PNG the canvas owns, and so is the snapshot of a layer in 3D. A save that changes them writes a new file, points the layer at it and removes the old one.

```html
<!DOCTYPE html>
<html data-format="canvas" data-format-version="0.5">
<head>
  <meta charset="utf-8">
  <title>Poster</title>
  <style>
ol[data-role="layers"] { position: relative; overflow: hidden; margin: 0; padding: 0; list-style: none; isolation: isolate; }
ol[data-role="layers"] ol { margin: 0; padding: 0; list-style: none; }
ol[data-role="layers"] li { position: absolute; left: 0; top: 0; margin: 0; padding: 0; }
ol[data-role="layers"] li > img { display: block; max-width: none; }
ol[data-role="layers"] li[data-type="text"] { white-space: pre-line; font-weight: 400; font-style: normal; font-synthesis: none; font-feature-settings: normal; font-variation-settings: normal; letter-spacing: normal; word-spacing: normal; text-transform: none; text-indent: 0; }
</style>
  <style data-role="fonts">
@font-face { font-family: 'fonts/Display.woff2'; src: url('fonts/Display.woff2'); }
</style>
</head>
<body>

  <dl data-role="metadata">
  </dl>

  <ol data-role="layers"
    data-width="900"
    data-height="1200"
    style="
      width: 900px;
      height: 1200px;
      filter: opacity(1)">
    <li data-type="text"
      data-name="Title"
      data-x="240"
      data-y="180"
      data-width="420"
      data-font="fonts/Display.woff2"
      data-font-family="Display Sans"
      data-size="96"
      data-color="#ffffff"
      data-align="center"
      style="
        left: 240px;
        top: 180px;
        width: 420px;
        font-family: 'fonts/Display.woff2', 'Display Sans', sans-serif;
        font-size: 96px;
        line-height: 1.2;
        color: #ffffff;
        text-align: center;
        z-index: 5">Summer sale
All week</li>
    <li data-type="sepia"
      data-name="Warm"
      data-settings="20%"
      style="
        width: 900px;
        height: 1200px;
        backdrop-filter: sepia(20%);
        z-index: 4"></li>
    <li data-type="group"
      data-name="Product"
      data-isolation="pass-through">
      <ol>
        <li data-name="Shadow"
          data-src="generated/shadow.png"
          data-y="900"
          data-blend="multiply"
          style="
            left: 0px;
            top: 900px;
            mix-blend-mode: multiply;
            z-index: 3"><img src="generated/shadow.png" alt=""></li>
        <li data-name="Bottle"
          data-src="generated/bottle-02.png"
          data-x="270"
          data-y="300"
          data-opacity="0.6"
          style="
            left: 270px;
            top: 300px;
            opacity: 0.6;
            z-index: 2"><img src="generated/bottle-02.png" alt=""></li>
      </ol>
    </li>
    <li data-name="Background"
      data-src="generated/beach-04.png"
      style="
        left: 0px;
        top: 0px;
        z-index: 1"><img src="generated/beach-04.png" alt=""></li>
  </ol>

</body>
</html>
```

- **`<html data-format>`** must be `"canvas"`; otherwise the file reads as empty and, unless blank, read-only. `data-format-version` is `0.5` (see [Writing a canvas](#writing-a-canvas)). A blank file is a new canvas with no layers, its size the host's to pick.
- **`<head><title>`** is its display name, and **`<dl data-role="metadata">`** holds its [metadata](#metadata).
- **The first `<style>` in `<head>`** is the stylesheet above, the same text in every canvas. **`<style data-role="fonts">`** after it is derived, as a layer's `style` is (see [Canvas layers](#canvas-layers)).
- **`<ol data-role="layers">`** holds the layers, one `<li>` each, top first. `data-width` and `data-height` give the size in positive whole pixels. A group's `<li>` holds an `<ol>` of its own layers.
- **`data-ppi`** on the list, when written, is the positive whole number of pixels per inch it prints at. It sets a print size and changes no pixel.
- **`data-light`** on the list is the light its [objects and extruded layers](#canvas-layers) share, written only while it holds one, switched off or not.
- **`data-extent`** is `fixed` (default) or `infinite`. On saving an infinite canvas, bound all visible image and object rectangles, extruded layers' snapshots, laid-out text boxes, shape boxes after rotation and a line's outline without its stroke, including those in groups. Round each edge out to whole pixels, ignoring masks, effects and adjustments. Shift all layers and masks equally to put the top left at `0`, `0` and set the size to those bounds. Keep the size if nothing draws or a drawn size is unknown. Writers may cap each side from the top left. Readers use the written size.

#### Canvas layers

An **image layer** draws the first frame with orientation applied. An SVG's native size comes from its root `width` and `height` in CSS pixels (96 per inch), using the `viewBox` ratio for a missing dimension, else the `viewBox` extent, else 300 × 150. Import at native size, centered. The canvas clips overflow without discarding it.

A **text layer**'s content is its text, plain and escaped as any HTML text is, with no elements in it but its mask's two boxes. It is set in a box whose top left corner is at `data-x`, `data-y`, as CSS sets `white-space: pre-line`: each line feed starts a line, one ending the text excepted; a run of spaces and tabs is one space, and none starts or ends a line; within a box `data-width` wide, a line breaks at the last place that keeps it within the width: after a space, after a hyphen or dash between letters, or on either side of an ideograph. A word wider than the box overflows it. A box without a width is as wide as its longest line. Tracking adds `data-tracking` thousandths of the size after each grapheme cluster, a line's last included, so it counts toward the line's width, where it breaks and how it lines up. Each line is `data-size` × `data-line-height` pixels tall and lined up left, center or right in the box, one wider than the box from its left edge, its baseline where CSS puts it: the font's ascent and descent, each rounded to whole pixels, centered in the line. Text is set upright in the face of its font that CSS matches to its `data-weight`, a variable font at that weight and its optical size the text's size, with the font's own kerning, its ligatures unless tracked, and no style synthesized. A thickened text's letters are drawn with a line along their outlines, in the text's color and twice the thickening wide, which is part of them and moves nothing.

A text layer's font is the font file `data-font` names, where that is there; else the installed family `data-font-family` names, where the host drawing it has that family; else the host's default font. Each character is set in that font if it has one, else in the host's default font. A browser opening the file sets the text in the font file, else in the family where it is installed, else in its own `sans-serif`. A browser that rounds each glyph's advance to whole pixels may break a line that comes within a pixel or two of its box's width elsewhere.

A **shape layer** draws `data-shape`, one of `rectangle`, `ellipse`, `triangle`, `polygon`, `star`, `line` or `path`, in `data-color`, a `#rrggbb` color, by default `#000000`, or `none`, or in `data-gradient`, stretched to touch all four sides of its `data-width` × `data-height` box. A polygon has a flat side down, a star a point up. A line runs through its box, and its thickness and arrowheads reach past it. A path stretches with its box, and may leave it. A stroke follows the outline. A path's has round joins and ends, and on an open path is always `center`.

An **object layer** shows a 3D model, one `.glb` file, through a snapshot of it that the canvas owns. It draws as an image layer of that snapshot does, stretched to its box, so a reader needs no 3D. A host that draws 3D makes a new snapshot when its user changes the view, the light, the ground shadow, the size or the rotation. When the model's file changes, the snapshot stays until the user asks for a new one. Such a host reads nothing from outside the model's file, and refuses one that names anything there.

An **extruded layer** is a text, image or shape layer that `data-extrusion` makes solid. Text follows its letters, an image its alpha, an opaque one being a box. A shape's solid follows its fill and visible stroke, cut along their combined alpha at 50%. The solid reaches half its depth before the flat layer and half behind, and its back mirrors its front. It draws as an object does, as an image layer of a snapshot that the canvas owns, so its adjustments, mask and effects are a picture's. Its place, size and rotation stay the flat layer's, and both have one middle to turn about. A host that draws 3D makes a new snapshot when its user changes anything it shows. Any other writer leaves all of that as it is, or switches the extrusion off, which draws the layer flat. When the image's or the font's file changes, the snapshot stays until the user asks for a new one.

A **gradient layer** fills the canvas with `data-gradient`, its points in percent of the canvas. A **solid layer** fills it with `data-color`, a `#rrggbb` color, by default `#000000`. Neither has a box, and neither adds to an infinite canvas's bounds.

An **adjustment layer** draws nothing of its own. It changes what lies beneath it across the canvas with a filter, hue and saturation, levels, curves, a [LUT](#luts), a vignette or Film.

- **`data-type`** is `image`, the default, `text`, `shape`, `object`, `gradient`, `solid`, `group` or an adjustment: `brightness-contrast`, `grayscale`, `sepia`, `invert`, `hue-saturation`, `levels`, `curves`, `lut`, `vignette` or `film`.
- **`data-id`** is the layer's id, by which a Flow's [Load Canvas](flow-nodes.md#loadcanvas) names it: ASCII letters, digits, `_` and `-`, at most 64 characters. A writer gives every layer it adds a new one, `l_` and eight lowercase hex digits drawn at random, and never adds, changes or drops one already there. An id two layers share names neither.
- **`data-src`** is the path of the file a layer draws, written as any [link](#links) is and read from the canvas's folder: an image's, raster or vector, an object's model or an adjustment's LUT file. A type drawn from a file always names it here. A layer whose image isn't there draws as nothing. A missing model leaves the snapshot in place, and so does an extruded layer's missing image.
- **`data-src-digest`**, beside `data-src` on an image or a `lut`, is the SHA-256 of the linked file's bytes in lowercase hex, as the user last took them. Write it when linking a file, and at the next edit of a layer that has none. Where the file doesn't match, draw it as it is and keep the digest until the user accepts the change. A file the canvas owns has none.
- **`data-extrusion`**, on an image, text or shape, is a depth from `1` to `400` and a bevel from `0` to `40`, both in whole pixels, `round` or `flat`, and a shine in whole percent from `0` to `100`, as in `60 4 round 40`. The bevel cuts the front and back edges that far in, as a quarter circle or at 45 degrees, never deeper than half the depth. Two more words, each a `#rrggbb` color or `none`, the default, may color the sides and then the bevel, front and back: `60 4 round 40 none #22305c`. Sides without one carry on the front's colors at its edge. A bevel without one shows the front's colors, or on the back the sides' own. A last word `hidden` switches it off, keeping its values and its snapshot.
- **`data-snapshot`**, on an object or an extruded layer, is the path to an image of it in 3D that the canvas keeps, a PNG with a transparent background, written the same way. It shows the layer's view, light and ground shadow, and a new one replaces it. **`data-snapshot-mark`** says what it was made from, in up to 64 ASCII letters, digits, `_` and `-` that only the host that wrote them reads. **`data-snapshot-box`**, on an extruded layer alone, is the box it fills: left and top from the flat layer's own, possibly negative, then width and height, in whole pixels: `-35 -20 670 280`.
- **`data-view`**, on an object or an extruded layer, is a turn from `-180` to `180` and a tilt from `-90` to `90` in whole degrees, then a lens from `8` to `200` in whole mm on a 36 × 24 mm frame, by default `0 0 50`. A last number, left out at `0`, is a roll from `-180` to `180` in whole degrees: it leans clockwise about its own front-to-back axis, and turns after.
- **`data-light`**, on the layer list, is `studio`, `daylight`, `sunset` or `neon`, how far the light stands to the right and how far up, each from `-90` to `90` whole degrees as seen on the canvas, then its key and its fill in whole percent from `0` to `200`, by default `studio -40 45 100 100`. Two more words, each a `#rrggbb` color or `none`, the default, may color the key and then the fill in place of the setup's own colors: `studio -40 45 100 100 none #0189d2`. On an object or an extruded layer it is a light of its own, used in place of the canvas's and written even at the default. A last word `hidden` switches it off, keeping its values.
- **`data-ground-shadow`**, on an object or an extruded layer, is an amount and a softness in whole percent from `0` to `100`, absent for none. A last word `hidden` switches it off, keeping its values.
- **`data-name`** is the layer's name; without one, its image's file name without the extension, a text layer's first line that isn't blank, cut to 40 characters, or otherwise `Layer` and its place in the file.
- **`data-x`** and **`data-y`** are whole pixels, may be negative, and default to `0`; **`data-opacity`** runs from `0` to `1` and defaults to `1`.
- **`data-width`** and **`data-height`** are positive whole pixels. Text takes only the width, a shape always both, an object both and equal. An image without scaling draws at this size (both or neither, default native) at `data-x`, `data-y`. With scaling, record both native dimensions for standalone HTML.
- **`data-replacement-fit`** scales linked and [wired](flow-nodes.md#loadcanvas) images to the canvas. `crop` (default) keeps native size, `fit` fits inside proportionally, `fill` covers proportionally and `stretch` matches both dimensions. Discard `original` and `tile`. On infinite canvases **`data-scale-canvas`** fixes the reference width and height as two space-separated pixel counts before refitting.
- **`data-scale-x`** and **`data-scale-y`** multiply the resulting dimensions by positive percentages (default 100, maximum 1600000). Round to whole pixels, at least one.
- **`data-replacement-align`** aligns matching points on image and canvas. Choose `center` (default), `top`, `bottom`, `left`, `right`, `top-left`, `top-right`, `bottom-left` or `bottom-right`. Round positions down, then add `data-x`, `data-y`.
- **`data-rotation`** turns an image, text or shape box, a line's excepted, and its effects clockwise about the box center after sizing and layout. It is a decimal angle in degrees from `0` (default, omitted) to less than `360`. Keep the unturned position and size. At `90` or `270` degrees shift both coordinates of an image or a shape by `+0.5` for odd width and even height, `−0.5` for even width and odd height. Quarter turns preserve native image pixels. Filter other turns and scaling with premultiplied alpha.
- **`data-font`**, on a text layer, is a font file's path, written as any [link](#links) is and read from the canvas's folder; **`data-font-family`** is an installed font's family name.
- **`data-weight`**, on a text layer, is a whole number from `1` to `1000`, by default `400`, as CSS counts a font's weight. A second number, from `0`, the default, to `10`, thickens its letters by that many percent of the size on each side: `600 1.5`.
- **`data-size`**, on a text layer, is its size in pixels, a number above `0`, always written; **`data-line-height`** is a multiple of it above `0`, by default `1.2`; **`data-tracking`** is a whole number from `-1000` to `10000`, by default `0`; **`data-color`** is a `#rrggbb` color, by default `#000000`; **`data-align`** is `left`, the default, `center` or `right`.
- **`data-corner-radius`**, on any shape but an ellipse, a line or a path, is in whole pixels, by default `0`: one number for every corner, a star's inner ones too, or on a rectangle four, clockwise from the top left. Round each corner with an arc that meets both its edges, once the outline is stretched to its box, so a rounded point ends short of it. Where two corners don't fit along an edge, all shrink by the same share. **`data-sides`**, on a polygon, and **`data-points`**, on a star, are whole numbers from `3` to `100`, by default `6` and `5`. **`data-inner-radius`**, on a star, is a whole percent from `1` to `100`, by default `38`.
- **`data-direction`**, on a line, is the way it runs through its box: `right` (default), `left`, `up` or `down`, or from corner to corner as `up-left`, `up-right`, `down-left` or `down-right`. A level or upright line lies half the box's other side in, rounded down, and that side is written as `1`. **`data-thickness`** is in whole pixels from `1` to `1000`, by default `4`, half to each side; an odd one moves a level or upright line half a pixel down or right, so its edges lie on whole pixels.
- **`data-arrowheads`**, on a line, names what its start and its end are drawn as, each `none` (default), `triangle`, `open`, `circle` or `bar`, and may add a size in whole percent from `25` to `1000`, by default `100`, as in `none triangle 150`. A head touches its end from within the line. It is as wide as 4 times the thickness times its size: a triangle and a circle are as long, a bar is as long as the line is thick. An open head is two arms as thick as the line at a right angle, half as wide again. Where the heads don't fit, they and the thickness shrink by the same share.
- **`data-line-style`**, on a line, is `solid` (default), `dashed` or `dotted`. A dash is 3 times the thickness long, and gaps of about twice it stretch so that a dash joins each head or end. Dots are circles as wide as the thickness, about one thickness apart and clear of the heads. A line too short for two dashes or a dot is solid. Heads, dashes and dots are all its outline: the color or gradient fills them, and the stroke goes around each.
- **`data-path`**, on a path, is always written: its line as an SVG path in percent of its box, as in `M0 100 C20 40 60 0 100 0 L100 100 Z`. One `M` places the first point, an `L` or a `C` each further one, and a last `Z` closes the line. It has two points or more and no other command. Numbers are decimals from `-200` to `300`, apart by spaces or a comma, and writers keep up to 4 decimals. The color or gradient fills all it goes around, by SVG's `nonzero` rule, an open path as if closed.
- **`data-gradient`** is required on a gradient layer. On a shape it overrides the saved `data-color`. Write `linear` or `radial`, distinct start and end points in percent of the canvas or shape's box, then 2 to 16 stops in rising order, as in `linear 50 0 50 100, #000000 0 0, #000000 0.8 100`. Each stop gives a color, an opacity from `0` to `1` and a position in whole percent. Two stops at one position meet in a hard edge. A linear gradient runs from start to end. A radial one is a circle around the start that reaches the end. Past the first and last stops, their colors hold. Mix colors and opacities separately, in sRGB.
- **`data-look`**, on a `lut` without a `data-src`, is a built-in look: `panchromatic`, which makes each color the gray 0.21 R + 0.72 G + 0.07 B, or `orthochromatic`, the gray 0.6 G + 0.4 B. A `lut` with neither changes nothing, as does one whose file isn't there. A browser opening the file draws no LUT file's look.
- **`data-settings`** holds an adjustment's values, as its type writes them. All but a `lut` need it. The next six say how.
- **`brightness-contrast`** takes two amounts from `0`, as in `110% 125%`, and **`grayscale`**, **`sepia`** and **`invert`** one from `0` to `1`, each a number or a percentage. They draw as the CSS filter functions of those names do, brightness first.
- **`hue-saturation`** takes a hue turn in whole degrees from `-180` to `180`, then saturation and lightness, each a whole number from `-100` to `100`, as in `20 30 -10`. Turn the hue as `hue-rotate()` does and scale saturation as `saturate()` does at `1 + saturation / 100`, as one matrix, clamped to [0, 1]; then move each channel toward white by a positive lightness's share of the way, or toward black by a negative one's.
- **`levels`** takes input black, gamma, input white, output black and output white per channel, as in `rgb(12 1.25 240 0 255) b(0 1 255 8 252)`. Black and white are integers from 0 to 255. Input black must be below input white. Outputs may coincide or reverse. Gamma is a decimal from 0.1 to 9.99 with at most two decimal places. Normalize the input between its black and white points, clamp to [0, 1], raise to the power `1 / gamma`, then scale from output black to output white.
- **`curves`** takes control points per channel, as in `rgb(0 0, 64 48, 192 208, 255 255) r(0 0, 255 240)`. A curve holds 2 to 16 comma-separated `input output` pairs of integers from 0 to 255, inputs strictly increasing. Hold the nearest output beyond either end. Use a line for two points and shape-preserving cubic Hermite interpolation (PCHIP) otherwise, with weighted harmonic mean slopes and one-sided, slope-limited endpoints.
- **`vignette`** takes a `#rrggbb` color, amount and size from `0` to `100`, and softness from `1` to `100`, in whole percentages. An integer roundness from `-100` to `100` may follow, as in `#205080 50 75 50 -40`, and defaults to `0`. Measure how far a pixel lies from the middle of a frame along each axis, `a` and `b`, as shares of half the frame's side. Its distance `d` is an oval's, √((`a`² + `b`²) / 2), so a corner lies at 1. A roundness moves `d` |roundness| / 100 of the way to another shape's distance: above 0 a circle's, the same with both axes as shares of half the shorter side, and below 0 a rounded rectangle's, ((`a`⁸ + `b`⁸) / 2)^(1/8). With `t` = (100 `d` − size) / softness + 1/2, clamped to [0, 1], move each channel toward the chosen color by `t`²(3 − 2`t`) × amount / 100 of the difference, keeping alpha. The frame is the canvas for an adjustment or a group, and an image's or a shape's own box, or for a line the whole pixels its outline without its stroke lies in. A text layer's is its box, grown to hold each line, as wide as its advances and as high as its font's ascent and descent, and its glyphs' ink with half the stroke drawn along their outlines.
- **`film`** takes an emulsion (`fine`, `classic`, `fast`, `unbacked` or `silver`) and format in mm (`8`, `16`, `35` or `65`), then all four components in order, as in `unbacked 35 softness(22) grain(42 1.1 38 22 47) halation(68 18 65 #ff4821) bloom(23 40 73)`. Each starts with its amount. Grain adds size (0.3 to 3), roughness, chroma and a whole seed from 0 to 99999. Halation and bloom add radius in pixels (1 to 80 and 1 to 180 respectively) and highlight threshold. Halation ends with its `#rrggbb` tint. Amounts, roughness, chroma and thresholds are whole percentages from 0 to 100. A last word `off` inside any parentheses bypasses that component. Size and radii take up to six decimal places. Emulsion identifies the starting preset. The written values determine the picture.
- **`data-adjust`**, on an image, object, text, shape or group, lists its adjustments separated by `;`. Each is a CSS filter function, `brightness(110%) contrast(125%)` counting as one; the `data-settings` value inside `hue-saturation()`, `levels()`, `curves()`, `vignette()` or `film()`; a path, a look or nothing inside `lut()`; or `solid-color()` around a `#rrggbb` color, which replaces each pixel's RGB, keeping its alpha. In a LUT path, write `%`, `(`, `)` and `;` as `%25`, `%28`, `%29` and `%3B`, as in `hue-saturation(0 20 0); levels(rgb(0 1.2 255 0 255)); lut(looks/teal.cube) hidden`. A last word `hidden` switches one off, keeping it.
- **`data-visibility`** is `visible`, the default, or `hidden`. A hidden layer isn't drawn and keeps its other values; a hidden group hides its layers.
- **`data-lock`** is `unlocked`, the default, or `locked`, and changes nothing drawn. An editor changes only a locked layer's name, visibility, lock, label color and place among the layers, and doesn't delete it; an assistant changes nothing. A locked group locks all in it. A locked layer's snapshot, with its mark and its box, may still change: it follows the file it shows and its light.
- **`data-label-color`** is the `#rrggbb` color an editor's list marks the layer with, absent for none, never drawn.
- **`data-mask`** is the path of the picture that masks the layer, written as `data-src` is. **`data-mask-box`**, always beside it, is the box the picture fills on the canvas: left, top, width and height in whole pixels, the first two possibly negative, then, when it is turned, an angle as `data-rotation` gives one, about the box's own center: `120 -40 640 480 12.5`. **`data-mask-softness`** is in whole pixels from `0`, the default, to `250`. **`data-mask-opacity`** runs from `0` to `1`, the default. **`data-mask-link`** is `linked`, the default, or `unlinked`, and changes nothing drawn: an editor moves, scales and turns a linked mask with its layer. **`data-mask-visibility`** is `visible`, the default, or `hidden`, which switches the mask off, keeping its values.
- **`data-blend`** is `normal`, the default, or a blend mode as CSS `mix-blend-mode` names it: `multiply`, `screen`, `overlay`, `darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity` or `plus-lighter`; an adjustment takes any but `plus-lighter`.
- **`data-isolation`**, on a group only, is `isolate`, the default, or `pass-through`.
- **`data-blur`** is a radius in whole pixels from `1` to `250` and `soft` or `keep`, then both or neither of an opacity and a `data-blend` mode, by default `1 normal`: `12 soft`, `24 keep 0.6 screen`. **`data-stroke`** is a width in whole pixels from `1` to `250`, a `#rrggbb` color and `outside`, `center` or `inside`: `4 #ffffff outside`. **`data-shadow`** is an angle in whole degrees from `0` to `359`, a distance and a blur in whole pixels up to `250`, a color and an opacity from `0` to `1`: `90 8 12 #000000 0.5`. **`data-inner-glow`** and **`data-outer-glow`** are a size in whole pixels from `1` to `250`, a spread in whole percent up to `100`, a color and an opacity: `10 0 #ffe680 0.75`. Their words are apart by spaces; a last word `hidden` switches any off, keeping its values.

All layers take `data-id`, `data-name`, `data-opacity`, `data-visibility`, `data-lock`, `data-label-color`, `data-blend` and `data-mask` with its settings. Adjustments also take `data-settings`, a `lut` instead `data-src` with `data-src-digest`, or `data-look`. Gradients also take `data-gradient`, solid layers `data-color`. All other kinds take `data-adjust` and the five effects. Groups also take `data-isolation`. Images, objects, text and shapes take `data-x`, `data-y`, `data-width` and, except a line, `data-rotation`. Images also take `data-src`, `data-src-digest`, `data-height` and the scaling attributes, objects `data-src`, `data-height`, `data-view`, `data-light`, `data-ground-shadow`, `data-snapshot` and `data-snapshot-mark`, text the font and text attributes above, shapes `data-shape`, `data-height`, `data-color`, `data-gradient` and what their shape sets. Images, text and shapes take `data-extrusion`, and only with it `data-view`, `data-light`, `data-ground-shadow`, `data-snapshot`, `data-snapshot-mark` and `data-snapshot-box`.

**Levels and curves** each take one or more space-separated mappings, at most one per channel (`rgb`, `r`, `g`, `b`). Omitted mappings are identity. Apply each color channel's mapping first, then the shared `rgb` mapping. A mapping is set at each whole input from 0 to 255 and runs straight between two. In `normal` mode, skip the adjustment entirely, including compositing, if all three resulting mappings, rounded to the nearest byte after each, halves up, preserve every byte. Skip a vignette of amount 0 in `normal` mode the same way.

**Film** softens fine detail and adds seeded grain, strongest in the midtones. Roughness adds coarser texture and chroma varies grain among channels. Light from highlights above each threshold spreads as tinted halation or neutral bloom. Multiply grain size and both radii by 3.5, 1.96, 1 or 0.63 at 8, 16, 35 or 65 mm respectively. Anchor grain to the unturned layer, or to the canvas for a group or adjustment layer. With every component off or at zero, skip Film in every mode.

Layers composite bottom first in sRGB over transparency, per W3C Compositing and Blending Level 1. Each step passes on unrounded values from 0 to 1, an image's at its own depth, and only the flattened image is rounded, to 8 bits a channel, halves up. A browser opening the file rounds along the way, so its colors can be a few steps off.

**High-precision exports** use the unrounded composite. A 16-bit PNG rounds each sRGB channel to 16 bits, halves up. OpenEXR (`.exr`) stores linearized sRGB in 16- or 32-bit floats with ZIP compression. Premultiply linear RGB by alpha. For an opaque export, composite over white in sRGB before encoding and omit alpha.

Blend each layer with what lies beneath in its mode, then lay it source-over at its opacity. `plus-lighter` adds instead. A group is **isolated** when it is marked so, its opacity is below 1, its mode isn't `normal`, or it draws a mask, adjustment or effect of its own. Its layers composite over transparency into one picture, which then composites as a layer does. Otherwise it **passes through**. Its layers composite over what lies beneath the group, as if it weren't there. An adjustment takes the pixels beneath it down to the nearest isolated group or the canvas. It maps their RGB through its filter functions (W3C Filter Effects Level 1, sRGB), hue and saturation, levels, curves, LUT, vignette or Film, keeping each pixel's alpha. The result blends and composites like any layer.

A layer's own **adjustments** apply in order before its effects, skipping those switched off. Filter or map the pixels as for an adjustment layer, keeping alpha, with no blend. Include a text stroke following glyph outlines and any shape stroke. On an extruded layer start with the snapshot, which already includes a shape's stroke. Apply a group's adjustments to its layers as one picture.

A layer's **mask**, unless switched off, says how much of each pixel shows: its picture's brightness there, 0.2126 R + 0.7152 G + 0.0722 B in sRGB, times its alpha, so white shows the layer and black hides it. The picture is stretched to its box, and past the box its outermost pixels run on. Softness then blurs it as a shadow's blur does a coverage, for a standard deviation of half the softness. An opacity `o` shows 1 − `o` + `o` × the result. A mask whose picture isn't there is black. The mask multiplies the layer's alpha after its adjustments and blur, so its other effects follow the masked edge. An adjustment's, a gradient's and a solid layer's multiplies what they lay over the layers beneath.

A layer's **effects** draw with it before it blends, unless switched off: blur, inner glow, stroke, outer glow, then shadow. A blur spreads the layer's premultiplied pixels as a shadow's blur does a coverage, and the other effects draw around the result: `soft` past the layer's edge; `keep` gives each pixel its blurred color at its own alpha, or its own color where the blurred alpha is under 1/510. At `1 normal` the blur takes the layer's place. A `soft` one otherwise is, in `normal`, the sum of both pictures' premultiplied pixels weighted by its opacity and the rest of 1, and in any other mode composites over the layer as a layer does. A `keep` one blends with the layer's colors as if both were opaque, and leaves its alpha. A glow grows a coverage by its spread's share of its size, rounded half up, over a square, then blurs it by the rest as a shadow's blur does, in its color at its opacity: an inner glow the clear around the layer, kept to the layer's coverage, over the layer; an outer glow the coverage of the layer and its stroke, beneath them. A stroke outside is the layer's coverage grown by the width over a square, beneath the layer; inside, its coverage less that coverage shrunk by the width, over the layer; centered, its coverage grown by half the width, rounded up, less it shrunk by the rest, over the layer. A text layer's stroke outside or centered follows its glyphs' outlines instead, unless the text is extruded or thickened, and blurs with them: twice the width wide beneath all its fill, or the width wide over it. A shape's stroke follows its outline as they do, inside too: twice the width wide over the fill, only its half within the outline kept. Outside a shape of color `none`, or one whose gradient has a stop below opacity 1, only the half beyond it is. A corner is a miter to SVG's default limit of 4, and cut flat past it. A shadow lies beneath the layer and its other effects: their coverage blurred by W3C Filter Effects Level 1's three box blurs for a standard deviation of the blur, in its color at its opacity, and moved away from a light at its angle, counterclockwise from the right: across by −distance × cos(angle) and down by distance × sin(angle), each rounded to a whole pixel, halves away from zero. A group's effects draw around its layers' picture, and isolate it.

**`data-*` is the truth; `style` and `src` are derived from it.** On every save rewrite the list's `style` (its size) and each `<img>` (relative `src` within the canvas's root, absent for libraries, drawn `width` and `height` when known). Rewrite each flat shape's `<svg>`, its box in pixels holding its outline, filled and stroked, as paths, and its gradient in the box's pixels, and each gradient or solid layer's as a rectangle the canvas's size. Stretching an SVG overrides the `viewBox` aspect ratio. Each layer's derived `style` includes `left` and `top` for an image or a shape and for text `left`, `top`, `width` (`max-content` without one), `font-family`, `font-weight` other than `400`, `font-size`, `line-height`, `letter-spacing` in `em` when tracked, `color`, `-webkit-text-stroke` in `em` when thickened, and `text-align`. An extruded layer's `left` and `top` are its snapshot's. An extruded image or shape draws the snapshot in an `<img>`. Its text stays the element's content at `font-size: 0`, with the snapshot's `width` and `height` and the snapshot as `background`, all four on the inner box of a mask that shows. Rotation adds a `transform` with the angle and pixel alignment. An adjustment takes the canvas `width` and `height` and draws through `backdrop-filter`. A layer's own visible adjustments start its `filter` in order. Both omit LUT files, empty LUTs and skipped levels, curves, vignettes or Film. Write normal-mode filter functions as themselves. Use a `url()` naming an SVG filter for other modes, hue and saturation, solid color, levels, curves, vignettes, Film and built-in looks. Effects follow, with the stroke of a text layer that isn't thickened outside as `-webkit-text-stroke` twice its width with `paint-order: stroke fill`, or centered as `-webkit-text-stroke` its width, and `filter` with a soft blur at `1 normal` as `blur()`, then a `url()` naming the filter of any other blur, its inner glow, any other stroke but a shape's and its outer glow, in that order, then its shadow as `drop-shadow()`; then `opacity` below 1, `mix-blend-mode` other than normal, except on an adjustment, `visibility: hidden` when hidden, and `z-index`. The list's `style` ends with, and an isolated group's starts with, `filter: opacity(1)` when an adjustment lies within it, through any pass-through groups, and none of its own adjustments or effects gives it a `filter`: either bounds what the adjustment's backdrop filter reads. A pass-through group has no `style` but `visibility: hidden` when hidden, and no `z-index`: `z-index` counts from 1 at the bottom of the canvas or of the isolated group holding the layer, and a pass-through group's layers are counted with those around it. A text layer's `font-family` lists its font file's face, named by `data-font` as written, then `data-font-family`, then `sans-serif`, each name a CSS string. The fonts block holds an `@font-face` for each font file the text layers link in the canvas's own root, its `src` the file's path relative from the canvas's folder, and is absent when none does: a browser loads no library's file. **`<svg data-role="filters">`** after the list is derived too, absent when it would hold none: a `<filter>` for each distinct adjustment an SVG filter draws. It uses `feComponentTransfer` with three 256-entry sRGB tables for brightness and contrast, levels or curves, a color matrix for hue and saturation followed by one for lightness unless it is 0, or a color matrix for any other function, solid color or built-in look, or, for a vignette, an `feImage` holding a small picture of the distance from the frame's middle, mixed with a second for a roundness, which a color matrix and a table turn into the color laid over the pixels, then blends the result over what lies beneath in the adjustment's mode. The block also holds a filter for each look of a layer's own and each blur, stroke or glow a `filter` names, over a region spanning any layer: a look's as above but keeping each pixel's alpha, with no blend, and naming the canvas's size for a group's vignette and its frame's for a shape's; the others drawn with `feMorphology` and `feGaussianBlur`, a blur mixed by `feComposite` or `feBlend`. A browser opening the file approximates Film with seeded noise and blurred highlights. The texture can differ from the flattened picture. A mask draws as an SVG `<mask>` in the same block, with its picture and the filter that softens it, named by a CSS `mask`: a gradient's, a solid layer's or an adjustment's own, and for any other kind the first of two `<div>`s its `<li>` then holds, one in the other, around its content. That one, marked `data-role="mask"`, undoes the layer's rotation and is padded out over the canvas, a negative margin taking the padding back; the second turns back and takes the adjustments and blur in its `filter`. A reader never reads any of these, and editing them by hand does nothing.

#### Writing a canvas

**A save patches the file and re-serializes nothing.** What a save didn't change keeps its bytes: an untouched element keeps its text, and an edited one keeps every attribute it didn't change, unknown ones included, where and as written. A changed value is replaced where it stands; an added `data-*` goes before `style`.

**A writer writes a value to a line.** The start tag of a layer or a layer list it writes puts each attribute, and each declaration of its `style`, on a line of its own, as above, so a diff shows the values a save changed. A tag it edits keeps its layout: in one laid out so, an added attribute takes a line of its own and a rewritten `style` keeps a line to a declaration, its unchanged lines as they were.

**An unsupported layer does not lock its canvas.** For an unknown `data-*` name, invalid value or unsupported combination, name the layer and omit it from drawings. Allow moves and deletion. Preserve its element verbatim and retain its assets while present. On the layer list these problems prevent writes.

An image layer requires `data-src`. A gradient layer requires `data-gradient`. A shape requires `data-shape`, `data-width` and `data-height`, an object `data-src`, `data-snapshot`, `data-width` and `data-height`, and `data-extrusion` both `data-snapshot` and `data-snapshot-box`. An adjustment other than a `lut` requires `data-settings`. Mask settings require `data-mask` and `data-mask-box`. Only mask boxes may appear as elements in a text layer. An adjustment holds no elements.

The layer list must exist. Each layer and list must have an end tag. An invalid canvas size also prevents writes, and so does another format version. The format is at `0.5`, and below a stable version any minor may break, so compare majors and minors. A missing version or a major of `1` is an older format. One that doesn't parse as a number counts as this one. Other attributes and metadata survive edits. A missing image, snapshot, mask, font, LUT file or 3D model leaves the canvas editable.

**Export names what it leaves out.** Before a host writes a picture of a canvas, it names each visible layer it can't draw or can't find, or whose mask it can't find.

**A canvas leaves whole.** Downloads and drags out inline images, masks and font faces as `data:` URLs, including library files. Keep `data-src`, `data-snapshot`, `data-mask`, `data-font` and all other bytes as written.

### LUTs

A LUT is a 3D color lookup table in the Cube format. Keyword lines come first: `LUT_3D_SIZE` gives the points along each axis, `TITLE` a name, and `DOMAIN_MIN` and `DOMAIN_MAX` each channel's input range, 0 to 1 unless given (`LUT_3D_INPUT_RANGE` gives one range for all three). Then comes one row of three numbers, red, green and blue, per point of the cube, red changing fastest, then green, then blue. A line starting `#` is a comment, and a keyword a host doesn't read is passed over.

A host shows a color through a LUT by blending the eight points around it, and a color outside the input range takes the nearest edge's. A file with a 1D table, alone or before its cube, is still a LUT; a host that can't apply one says so. A LUT is never read or edited as text.

The LUTs a space offers as looks are those the folders its [presets](#presets) list for `luts` hold. A look keeps its LUT by the file's rooted path; while the file isn't in a listed folder the look shows nothing, and where a listed folder should hold it, the host says it is missing.

### Sizes

The canvas sizes a host offers are what the folders its [presets](#presets) list for `sizes` hold: each [Table](#tables) in one, or in a folder inside one, is a section of sizes named by its file. Its columns are read by field id, so a label can say anything.

- **`width` and `height`** give a size in pixels. A row is a size when both are whole numbers above zero, written as digits alone; any other row is passed over, and a Table holding no size, or a folder holding no such Table, is left out.
- **`name`** names the size; a row with none is called by its pixels, `1920 × 1080`.
- **`ppi`**, a whole number above zero, is the resolution a canvas made at that size takes; without one it takes none.
- **`group`** puts the sizes under headings, in the order a [Class view's](#class-views) groups come in: a `select` column's options in their own order, then other values in natural order, then the sizes with no group, each group keeping the Table's row order.
- **Pragma's own sizes** are read by the same rule.

## Execution and authority

Flows combine host-provided node behavior with human-granted authority. The contract defines what a run may do, how its grants are stored and invalidated, how nodes execute, and how a toolkit action binds a run to a document. The graph format is specified under [Flows](#flows), and individual node behavior under [Flow nodes](flow-nodes.md).

### Grant storage

A grant records that a human approved one capability for one Flow, identified by its **space-relative path** at one `contentHash`, carrying a map of capability key to boolean and an optional `unattended` grant, held until revoked or through a last day (see [Execution](#execution)).

**Grants are host state, not space content, and a host must not store them inside the space.** Where it does keep them is its own business, but the record must be scoped to both the host and the space: a space that is copied, cloned, zipped or synced carries its files, and it must not carry the approvals made against them, or a capability a human allowed on one machine takes effect on another where nobody was asked.

A grant is user-granted, never agent-granted, and asked for only by a run about to use it: a graph declares *possible* capabilities, and a run asks for those it will use before it starts. Every entry is pinned to the `contentHash` it was approved at and re-checked on every use: a document changed since a human approved it matches no entry, so edited logic never inherits trust approved for different logic. The hash covers only the part of the graph that decides what a run can do (see [Capability digest](#capability-digest)).

**A path holds one entry**, which an approval at a new hash replaces. A path is compared exactly as spelled — `/`-separated, `.` and `..` resolved — and never folded by case or Unicode: two spellings of one file cost a re-prompt, but two files folded onto one path would share their approvals. A copied or moved document is a new path and is prompted fresh, an identical copy included, since its document-relative declarations name files beside it rather than beside the original. Revoking a capability removes its key and leaves the hash alone.

A host may carry an entry forward to a Flow's new hash across **a change a user makes through the host itself**, an edit or a drag: that change is their own consent, as a drag's is. Never across Applet code nobody approved (see [Applet nodes](#applet-nodes)), and never across a write no one made there: an edit from outside the host, a sync, or a rewrite the host makes on its own. Those leave the recorded hash behind, which is what makes the check worth making.

### Capabilities and grants

Paths and grant keys use [addresses and libraries](#addresses-and-libraries). Grants follow [Grant storage](#grant-storage) and are pinned to the [capability digest](#capability-digest).

A Flow derives its capabilities from the config of each node a run includes (see [Execution](#execution)). `readFile`, `writeDocument`, `generateImage` and `generateVideo` use keys of the form `<type>:<address>`. Each media grant covers both spending credits and writing results in its folder. Image and video grants are independent. [For Each zones](#for-each-zones) add `readColumn:<address>#<column id>` and `writeColumn:<address>#<column id>` for paths from Table columns. [Load Class](flow-nodes.md#loadclass) uses `readClass:<address>` for the Class's rows. [Match Documents](flow-nodes.md#matchdocuments) uses `readDocuments:<address>` for a folder and its subfolders. [Resolve References](flow-nodes.md#resolvereferences) requires the corresponding source read.

Pathless grants use their type as key. `readCurrentDocument` covers the document the run started from. `generateText` covers text generation. [Generate Text](flow-nodes.md#generatetext) also requires `useClaudeCode`, `useCodex` or `useAntigravity` to send text and images through a local agent and spend account quota. The effective model, including a wire or global default, determines the grant before dispatch. A changed default stops the call. File reads require separate grants.

A `readFile` may name a declared library's file by its `lib:` address. **Only raster images, audio, video and LUTs can be read from a library.** A host asking for a read says it reaches outside the space. A key holds its path's address, so granting a Flow one image from a library says nothing about any space file, and the same filename in both roots needs a grant for each.

A read against a granted `readFile`, or a write against a granted `writeDocument`, matches **by address: the target's own, or its folder's equaling a granted folder's** — flat containment, matching the folder nodes' non-recursive listing. The read returns a Table as `{ kind: "table", columns, rows }`, a canvas in the space as its flattened image, `{ kind: "image", mediaType, data }` (base64), and anything else, SVG too, as `{ kind: "text", content }`. Media comes as its facts, never its bytes: a raster image as `{ kind: "image", mediaType, digest, size, width, height }`, a video clip as `{ kind: "video", mediaType, digest, width, height, duration, frameRate, variableFrameRate }`, audio as `{ kind: "audio", mediaType, digest, duration }` and a LUT as `{ kind: "lut", digest }`. A private document of any of these kinds is refused, as every other space read refuses one.

**Reading a canvas's picture also reads every image, font and LUT file it draws from.** Each file needs a grant covering it or a `readLayers:<address>` grant for the folder of its [scope](#scopes). The latter covers all images, fonts and LUTs in that scope for the Flow's canvases. A refusal names the layer. A run's one prompt asks for the scopes of a configured canvas's layers, and a wired canvas's, or a scope a layer gained during the run sits in, is asked for at that read. A host accepts such a key while a canvas the Flow reads draws from that scope, or a wire could bring one, and lists the ones it holds beside its derived set, so each can be revoked.

**A user may allow a folder in place of the files a run asks to read.** The grant is `readFolder:<address>`, for a folder holding them, up to its top folder in the space or a whole library, never the space. It covers every read of one file under it, configured or wired, and the layers a canvas draws from there, with subfolders and later files. It never covers an entry with a segment starting with `.`, lifts no other refusal, and stands for no other grant: writes, generations, contexts, columns, Classes and document matching ask for their own. Prompts preselect the closest folder, or the files where that is a library, and say what a folder includes. A host accepts the key only while the Flow declares a read under that folder, or a wire or Resolve References could name a file there, and lists it while held, in place of reads it covers.

A run asks for every grant it will use in one prompt before any node starts, and a refusal stops it there. Grants are user-granted only and revocable per capability. A path supplied during a run follows [Wired paths](#wired-paths).

**A drag is consent.** Dragging a file out of a space or library tree onto a Flow — onto the graph, which creates the Load node for that file's kind, or onto an existing node's drop target — records that node's declared read with no prompt. So does picking a `lut`'s file among presets. The gesture already names one specific file, in a list the host renders, so a dialog asking to read it would repeat an answered question, the standing an OS file picker has. What is recorded is an ordinary grant — revocable, and covering re-reads on every later run — not an ungated read, because the path persists in the graph and outlives the gesture. It is scoped to that one file: a folder capability is never granted this way, since one drag cannot consent to an open-ended set of files, and neither can any capability other than the dropped node's own read — a note dragged onto a Write Note records nothing, and neither does a folder dragged onto a Generate Image; the next run asks for each.

### Capability digest

A grant's `contentHash` is its **capability digest** (see [Grant storage](#grant-storage)): a hash over only the part of the graph that decides what a run can do — which nodes exist, how they are wired, and every config value a node reads. A Flow cannot pin its raw file: dragging a node or resizing a card rewrites the file, and a grant has to survive that. Hashing behaviour instead of bytes means a match says the graph still does what a human approved, whoever wrote the file last.

The digest ignores node position and size, per-instance label, comment, color, `buttonLabel`, `buttonIcon`, collapsed, folded and hidden-pin state, App mode ordering and sizes, and the viewport. A reader classifying a field it does not recognize includes it — over-prompting is a cost, and an unhashed capability-relevant field is a hole.

Which changes may carry an entry to a new digest is set in [Grant storage](#grant-storage) and [Applet nodes](#applet-nodes).

### Wired paths

A node whose [Flow nodes](flow-nodes.md) entry lists a path input, `path` or a Generate node's or Match Documents' `folder`, takes its path from that input when a wire is connected, in place of its config's; a connected empty value is no path, never the config's. The value is read from the Flow's folder as written, a `#`, `?` or `%20` part of a name, and asked for by its address (see [Addresses and libraries](#addresses-and-libraries)). A wire may not name an entry with a segment starting with `.`, and only `loadImage`'s and `loadVideo`'s may name a library's file, and `generateImage`'s and `generateVideo`'s a library's folder; a path breaking either rule, or leading nowhere, fails the node before anything is asked. One a node only shows to the user who clicked, as [`openToSide`](flow-nodes.md#opentoside)'s, needs no grant: nothing reaches the Flow.

**A wired path is no declaration.** The [capability set](#capabilities-and-grants) derives from node configuration, never from a stored path a wire replaces. The derived set can't name a path a run computes, so its grant is per file unless the user allows a folder: `readFile:<address>`, a library file's included, `writeDocument:<address>`, `readClass:<address>` or `readDocuments:<address>`, asked the first time a run names that file and never recorded by a drag; a path a Table's column hands a node in a [For Each zone](#for-each-zones) asks once for the column instead; a path a configured [`loadClass`](flow-nodes.md#loadclass) hands a reading node, from its `path` or a Get Field's `file.path` on its `row` or a For Each item of its `rows`, asks for that Class's `readClass`, valid while the Class holds the note; a folder a [`writeFolderNote`](flow-nodes.md#writefoldernote) writes into is asked for once, as `writeDocument:<address>` of the folder, and a Generate node's folder as the `generateImage:<address>` or `generateVideo:<address>` its drag declares, never as a write. A path wired into a generation's `context` asks instead for `sendContext:<address>`, the address of a scope's folder, so one grant covers every path that scope holds: before its call, a run asks in one prompt for every scope its [context](#context-of-a-path) would send from that the Flow may not yet, the path's own among them, and a denial stops the run. With no user present, the path's own scope must already be granted, and anything from another scope that isn't is left out and reported. A host accepts a canonical key only for access a wired pin can ask for. A [Resolve References](flow-nodes.md#resolvereferences) can also ask to read each image, audio or video file. A read is allowed by a granted declaration or [folder](#capabilities-and-grants) that covers it, as any read is, or by a granted key of its own address. With no user present nothing can be asked, so only a file already granted is read or written. A host lists these grants beside the derived set while the Flow can use them so each can be revoked.

### Execution

A run is always an explicit action. Between runs, an editor may refresh nodes that only compute or read files the Flow is already granted. A node that calls a service, modifies a file or acts on the editor never runs unprompted. Before either the host saves the file, so [grant checks](#capability-digest) see current content.

Built-in nodes are host-trusted code. The host enforces [capabilities and grants](#capabilities-and-grants) for their reads, writes, and model calls. [Applet nodes](#applet-nodes) keep their sandbox boundary, called by a run or not. Node code the host does not ship gets an Applet node's sandbox and recorded hash, never the built-in nodes' trusted path.

A run follows [order and failure rules](#run-order-and-failure), [disabled-node propagation](#disabled-node-propagation), [For Each zones](#for-each-zones), [result reuse](#run-result-reuse), [node value updates](#node-value-updates), [unattended-run requirements](#unattended-runs), and [input and result rules](#run-inputs-and-results). A toolkit button also follows [Actions](#actions).

[Flow conformance vectors](../conformance/flows/README.md), version 1.0, check a runner against these rules: each case gives a Flow, what its run is for, how the host answers, and what the run must end with, a failure by its reason rather than its words.

#### Run order and failure

Before starting any node, a host checks the selected run's fixed dependencies under their grants. A missing or unreadable document, wrong file kind, stale wired Canvas layer, incompatible Table pin, invalid Class comparison or taken name typed on a [`saveImage`](flow-nodes.md#saveimage) set to `error` stops the whole run. Skip dependencies of nodes whose results are supplied. Check paths from wires at use and recheck grants on every access.

Nodes run once their upstream nodes finish. For nodes included by [Execution](#execution) and [Disabled-node propagation](#disabled-node-propagation):

- A failed upstream node fails its dependents without running them.
- An unknown node type fails.
- A value of the wrong type fails its recipient and names the wire. A For Each given anything but a list names its list. Values are never coerced. A wire bringing no value leaves the node to handle a missing input.
- Nodes left unrunnable when progress stops fail for a cycle.
- A node that needs an absent user fails by name. Skipping it would leave its outputs unsupplied and change the computation. A `loadImage` with a stored `imagePath` or an `optional` one with nothing picked runs unattended.

#### Disabled-node propagation

**A disabled node never runs, and neither does any node it feeds.** A node whose `mode` is `disabled` gives nothing, and each node wired downstream of it, however far, is skipped: never run on a stand-in for the missing value, so a write downstream never empties or redirects. The graph marks what is left out, and an editor shows it, so a run still computes what the graph shows. A skipped node has not failed, and its outputs are absent. A node left out asks for no capability, gives no toolkit button, and holds no run input or result, so App mode shows no item for it.

#### For Each zones

**A For Each runs the nodes between it and its End once per item of a list.** Its zone is every node a [`forEach`](flow-nodes.md#foreach) feeds, however far, short of the [`forEachEnd`](flow-nodes.md#foreachend) whose `forEach` names it, found from the wires alone, so a file stores no membership. A wire from outside the zone gives every item the same value; values leave it only through its End, and it waits for every node outside it that its nodes take a wire from. A zone that holds another For Each, shares a node with another zone or takes a wire from after its End fails at its For Each, with every node it holds.

**Items may run side by side, at most four at once, and each fails alone.** A failed node shows its failure naming the item's place, the item's nodes yet to start never run, and the other items go on. The End collects each finished item's values in item order and a failed item's into none of its lists, so the lists stay aligned; a slot it sums has no value when any item failed, since a short sum would be read as whole, and a node wired to that slot fails while the End's other slots go on. An empty list gives a slot `[]`, or `""` for `join` or `last` and `0` for `sum`. With every item failed, the End gives nothing, and each node it feeds is skipped as a [disabled node's](#disabled-node-propagation) are.

**A zone holding a [`generateText`](flow-nodes.md#generatetext), [`generateOptions`](flow-nodes.md#generateoptions), [`generateImage`](flow-nodes.md#generateimage) or [`generateVideo`](flow-nodes.md#generatevideo) node asks before spending on the rest.** Its items run one at a time until one generates, an item answered by [result reuse](#run-result-reuse) counting for none; before any other item starts, the user who started the run is asked whether to go on, on every run. Stopping ends the run there: what the items made stays, the End and every node after it are skipped, and nothing fails. With no user present nothing is asked, and every item runs.

**A path a Table's column hands on asks once for the column.** When the zone's list is a [`loadTableRows`](flow-nodes.md#loadtablerows) whose Table the graph names, or a [`button`](flow-nodes.md#button)'s `selected_rows` in a run started from a Table, and a [`getField`](flow-nodes.md#getfield) on the zone's `item` wires a column by its id straight into a node's path, that node asks for `readColumn:<Table address>#<column id>`, or `writeColumn:` for a write, in place of each file's key: derived as a declaration is, and asked for with the run's other grants before any node starts. A Button's Table is the one clicked in, which the graph never names, so a host accepts such a key for any Table of the space while a Button's zone wires that column into a pin of that access. Its grant covers every path the column holds, whatever the value, rows added later included, read as the run hands the column on; a host checks the Table as the node asks. A folder a node writes into keeps its [folder grant](#wired-paths).

#### Run result reuse

**In a Generate, a node may hand back a result it already has for exactly what it receives, instead of running.** Only a type whose entry says so does: [`generateImage`](flow-nodes.md#generateimage) and [`generateVideo`](flow-nodes.md#generatevideo) find their own results in their folders, and [`generateText`](flow-nodes.md#generatetext), [`generateOptions`](flow-nodes.md#generateoptions) and [`generateObjects`](flow-nodes.md#generateobjects) may be answered from the host's memory of their last run. That memory is the host's, never written into the Flow. A node that reads a document or writes one never reuses: running it again is how an edit is noticed, and the write is its point. Every other run makes each node anew.

**A node's Generate, in an editor, makes that node anew and what feeds it as cheaply as it can.** It runs the node and every node wired into it, however far, and nothing after it. The node never reuses, and one that finds its own results asks for a new take. Every other node that may reuse does while what it receives repeats, and a [`loadRandomRow`](flow-nodes.md#loadrandomrow) reads its Table again but keeps the row it last picked while that row is still one it could pick. In a [For Each zone](#for-each-zones), the For Each is given the item the zone's last run ended with, so one item runs.

**A [`saveImage`](flow-nodes.md#saveimage)'s Save, in an editor, saves what its card shows and never calls a model.** What feeds it runs again where it only computes or reads, else gives its last result. A generation with none may take the result its folder has for its inputs, while the Flow may generate there. With nothing to save, it says what to generate first.

#### Node value updates

**A node may move its own value on once a run has used it, and only an editor writes the change.** Only a type whose entry says so does, [`int`](flow-nodes.md#int), and only after a run that editor started, saved as an edit. A run started anywhere else, by a toolkit button or a caller outside the host, uses the value as stored and writes nothing into the Flow.

#### Unattended runs

**Running with nobody watching is its own grant.** [Capability grants](#capabilities-and-grants) say what a run may touch, not whether one may start unwatched, so a host that runs a Flow for any caller other than the space's owner acting directly — an agent, a schedule — requires the Flow's `unattended` grant as well, and refuses the run before any node starts without it. It sits beside the capability map, never as a key inside it, is pinned to the same hash, and is created only by a human looking at that Flow — per Flow, never a global setting. It may be given through a last day, after which it allows no run.

**A run with no user present has a time limit.** When it passes, no further node starts and a model call in flight is aborted, not left to finish; each such node fails with the limit as its reason.

#### Run inputs and results

The fields exposed in [App mode](#app-mode) define a run's public inputs and results. The [execution rules](#execution) and [grants](#capabilities-and-grants) apply to every invocation.

**A run's inputs are its exposed fields that hold a value of their own** — widget inputs, config fields, pickers, and a Prompt's or Choice's own `text`, never a socket or another output — in App mode order, each named `<node id>.<field>`. A caller may supply values. A value applies to that run only and is never written to the file; a name the Flow does not expose is refused before any node runs; a boolean field takes a boolean, a whole-number field a whole number, and every other a string. A supplied path is checked against the grants like any other read, so an input reaches only what was approved.

**A run's results are its exposed output ports**, in App mode order — the declaration App mode shows, never a second notion of output that could disagree with it. A Prompt's, Text's or Choice's `text` is the exception: it passes on the node's own value, so exposing it makes an input, not a result, unless a wire stands in for it. An exposed output whose node failed is absent, not empty. An output of a For Each, or of a node its [zone](#for-each-zones) holds, has a value per item, so it is no result: App mode shows none and a run returns none, and the zone's End hands on its lists. A Flow that exposes no output has no results, and a host never infers one from the graph's shape; showing every node's value is a diagnostic view, never the results.

### Toolkit resolution

Toolkit resolution runs on every read of a text document or Table in the space; a library's documents have none. Each [Class](#classes) holding the document as a row contributes the Flows it links, in its links' order, the Classes taken in path order: natural, ignoring case. A Flow reached twice is one toolkit, at its first place, and a link that is not an existing `.flow.html` file in the space gives none. A Flow's buttons are its Button nodes (see [Actions](#actions)). No toolkit means no buttons; several are presented in that order. A Table's own [links](#table-links) come first, in their order.

### Actions

Toolkit actions follow the [execution rules](#execution), with the branch and document binding defined here.

A Flow a document's [toolkit resolution](#toolkit-resolution) reaches is a toolkit. Each [`button`](flow-nodes.md#button) node that a run includes contributes one button. Its toolkit label is the trimmed `buttonLabel`, or `Button` when absent or blank, independent of the node's name (`label`). Each button carries its node's `comment` when present. Buttons are ordered top to bottom by position, then left to right. A repeated label takes ` (2)`, ` (3)` from its second use.

**A click starts at its Button**: the Button runs before any other node starts, then every node a wire reaches from it runs, with every node their inputs reach, each once. If the Button fails, as with nothing selected under its `requireSelection`, nothing else starts and nothing is asked. No other node starts, so a model call on another button's branch is never made. The graph is read fresh at the click and its grants are asked for as in the graph, after the Button's checks.

**Where a click's work goes is an ending**: an ordinary node with no rule of its own, such as [`replaceSelection`](flow-nodes.md#replaceselection), which proposes text in place of the bound selection, [`showResult`](flow-nodes.md#showresult), which shows text under the button, and [`openToSide`](flow-nodes.md#opentoside), which opens a file beside the bound document. A click may end in several places; each ending acts when it runs, and a rejected proposal undoes no other. An ending that shows something does nothing when no one is present, and fails nothing. No ending moves the user off the document the click was made in.

**A run is bound to the document the button was clicked in**, as it stood at the click: the whole file, unsaved edits included, and its selection, or in a Table the rows selected there. A later edit or selection change moves neither what `currentDocument` reads nor where `replaceSelection` proposes; a change the user makes inside the text being replaced drops that proposal. A private document is refused. Switching documents stops the run; its results are its exposed outputs in the part that ran. A Button run from its Flow's graph binds the document beside it likewise; no other run has one bound.

### Patch

File writes require [capability grants](#capabilities-and-grants); selection proposals use the document binding in [Actions](#actions). Each mechanism has its own semantics:

- **Flow `replaceSelection`** — propose text in place of the selected range, drawn over the live editor; nothing is written until the user accepts it.
- **Flow `writeNote`** — write text over a whole note, behind a `writeDocument` grant for that note. A granted write is a change like any other, so it owes the note's site the pending entry and `updated` stamp an editor save does (see `publishing.md`).
- **Flow `addToNote`** — add text to a note on lines of its own, at its end or where its body starts, behind the same grant. The host reads and writes the note as one step, keeps every byte it held, and owes its site what `writeNote` does.

All are narrowly scoped one-shot writes: no inserts outside the target, no multi-file edits, no structured diff format.

### Edit paths

Two mechanisms touch a document, deliberately unrelated:

1. **Capability-gated actions** — Flows, governed by [Capabilities and grants](#capabilities-and-grants), [Execution](#execution), and [Patch](#patch). Constrained, guardrailed, one-shot, scoped to a declared or derived capability with a defined output shape.
2. **Assistant** — a chat-style collaborator the user talks to about the open document. It does not go through any capability taxonomy. See `architecture.md` for how it is built.

## Reference implementation

This section describes Pragma's own implementation. Source locations and configuration choices guide readers of that implementation; another host may organize its internals differently.

Pragma's text editor uses CodeMirror. Its provider connections use the kinds `anthropic`, `openai`, `google`, `vercel`, and `chatgpt`, with a base URL and a key or sign-in. The `openai` kind also serves compatible endpoints such as LM Studio and Ollama; `google` is Gemini. Provider configuration is documented in the [configuration reference](../README.md#configuration), and bare-model-id resolution in [Model providers and configuration](https://github.com/sogma/pragma/blob/main/docs/architecture.md#model-providers-and-configuration).

The source map below is the only part of this document that names implementation files.

| Section | Source |
|---|---|
| Document kinds, extensions, shared types | `src/protocol/types.ts` |
| Frontmatter and its edits, `visibility`, `tags` list key | `src/protocol/frontmatter.ts` |
| Model resolution, provider seam | `src/protocol/modelProvider.ts`, `src/config/loadConfig.ts` |
| Generation chokepoint, prompt assembly, options parsing | `src/protocol/textGeneration.ts` |
| Table read, preparation and writes | `src/protocol/tableLibrary.ts`, `src/protocol/tableFile.ts`, `src/protocol/tableCompile.ts`, `src/protocol/tableMutations.ts`, `src/protocol/tableHtml.ts` |
| Class queries, membership, views, new notes and links | `src/protocol/classLibrary.ts`, `src/protocol/classCompile.ts`, `src/protocol/class.ts`, `src/server/classRows.ts`, `src/server/spaceClasses.ts` |
| Metadata, and the privacy it and frontmatter mark | `src/protocol/metadata.ts`, `src/protocol/privacy.ts` |
| Applet manifest read, content hash | `src/protocol/appletFile.ts` |
| Applet imports | `src/server/appletImports.ts` |
| Applet nodes: config, reports, calls, the save rule | `src/protocol/appletNode.ts`, `web/flow/appletFrame.ts`, `web/flow/appletCalls.ts` |
| Column pins of Make Object, Add Row and Update Row nodes: config, field values | `src/protocol/columnPins.ts` |
| Make Object nodes: ports | `src/protocol/makeObjectNode.ts` |
| Add Row nodes: ports, cell text | `src/protocol/addRowNode.ts` |
| Update Row nodes: ports, and the fields and place a row is found by | `src/protocol/updateRowNode.ts`, `src/protocol/rowPlaces.ts` |
| Write Table nodes: the shape they record of a Table | `src/protocol/writeTableNode.ts` |
| Flow read / write, node registry, capability derivation | `src/protocol/flowFile.ts`, `src/protocol/flowHtml.ts`, `src/protocol/flowNodes.ts` |
| Flow execution, For Each zones, node executors | `src/protocol/flowCompile.ts`, `src/protocol/flowRuntime.ts`, `src/protocol/flowZones.ts`, `src/protocol/flowExecutors.ts` |
| Flow actions, and a toolkit button's run | `src/protocol/flowActions.ts`, `web/flow/toolkitAction.ts`, `web/view/toolkitRunner.ts` |
| Canvas parsing, edits, render plans, compositing, text layout, fonts, export and self-contained download | `src/protocol/canvasLibrary.ts`, `src/protocol/canvasCompile.ts`, `src/protocol/canvasFile.ts`, `src/protocol/canvasExtrusion.ts`, `src/protocol/canvasMask.ts`, `src/protocol/canvasObject.ts`, `src/protocol/canvasShape.ts`, `src/server/compositing.ts`, `src/server/textOutlines.ts`, `src/server/systemFonts.ts`, `src/server/canvasPicture.ts`, `src/server/routes/canvas.ts`, `web/services/canvasExport.ts`, `src/server/selfContainedCanvas.ts` |
| Grant storage | `src/server/grants.ts` |
| Flow access (a kind's identity, declarations, reads and writes) | `src/server/flowAccess.ts` |
| Declared tags, and how two tags compare | `src/protocol/tags.ts`, `src/server/spaceTags.ts` |
| Declared libraries | `src/protocol/libraries.ts`, `src/server/libraries.ts` |
| Presets: the folders listed, what they hold, and moves; sizes read from their Tables, grouped as Class views group | `src/protocol/presets.ts`, `src/server/presets.ts`, `src/protocol/sizePresets.ts`, `src/server/sizePresets.ts`, `src/protocol/groupOrder.ts` |
| Tags written in a note, and the tags a host keeps | `src/protocol/inlineTags.ts`, `src/server/documentIndex.ts` |
| Toolkit resolution | `src/server/resolveToolkits.ts` |
| Project context, space reads, private-document refusal | `src/server/spaceFiles.ts`, `src/server/tree.ts` |
| Injected `pragma` clients, standard style, CSP | `web/services/appletPage.ts` |
| Permission prompts and panel, the toolkit runner on them, a frame's requests | `web/services/permissions.ts`, `web/view/toolkitRunner.ts`, `web/services/frameRequests.ts` |
| Flow editor, App mode | `web/flow/xyflowAdapter.ts`, `web/flow/appMode.ts`, `web/flow/appModeGrid.ts` |
| Math | `src/protocol/mathSyntax.ts` |
| Wikilink syntax, resolution and writing | `src/protocol/wikilinkSyntax.ts`, `src/protocol/wikilink.ts`, `web/core/spaceTree.ts`, `web/wikilinkCompletion.ts` |
| What a note links to, and the backlinks a host keeps | `src/protocol/markdownLinks.ts`, `src/server/documentIndex.ts` |
| Scope settings | `src/protocol/scopeSettings.ts` |
| World names, and the Fountain elements they are read from | `src/protocol/glossaryNames.ts`, `src/protocol/worldNames.ts`, `src/protocol/fountainElements.ts`, `src/protocol/fountainSceneNumber.ts`, `web/formats/screenplay/language.ts` |
| Context of a path, and the look further | `src/protocol/contextLibrary.ts`, `src/protocol/contextCompile.ts`, `src/server/pathContext.ts`, `src/server/contextLook.ts` |
| Descriptions, and the Fountain lines they read | `src/protocol/fountainSynopsis.ts`, `src/protocol/fountainLines.ts` |
| Date placeholders, and the clock reading they take | `src/protocol/datePlaceholders.ts` |
| Math Expression nodes: the expression grammar | `src/protocol/mathExpression.ts` |
| HTTP routes for all of the above | `src/server/routes/file.ts` (`/api/file`, `/api/prompt/save`), `src/server/routes/flowAccess.ts` (`/api/flow/*`), `src/server/routes/tags.ts` (`/api/space/tags`) |
| HTTP request and response shapes, shared by the routes and the web client | `src/protocol/api.ts` |
| Worked examples of each kind | `templates/space/` |
