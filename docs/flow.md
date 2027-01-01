# Pragma Flow — open-source visual workflow automation

Flow is Pragma's local-first tool for automating work with documents, data and media. Connect nodes in a graph, expose the fields someone needs in a form, or put a button beside a draft. The workflow lives in a `.flow.html` file alongside the material it works on.

For example, one Flow can draw a poster for every title in a Table. The same [Canvas](canvas.md#canvas-automation) supplies the layout each time. The Flow can save a folder of finished images without changing the original artwork or calling an AI model.

See the [working example](#flow-storage) for a complete file, [App mode](#app-mode) for the form and [built-in Flow nodes](#built-in-flow-nodes) for the inputs, outputs and settings of each step.

Copyright © 2026 SGM DevNet LLC and contributors. This reference is part of the [Pragma protocol](protocol.md) and is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its examples are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

## What you can build with Flow

The [example projects](../bundled/space/projects/getting-started/README.md) include three Flows that use different parts of a space.

| Workflow | What goes in | What comes out |
|---|---|---|
| [Story Expander](../bundled/space/projects/getting-started/story-expander.flow.html) | A story starter from a Table and the tone, pace and point of view set in an Applet | A prompt for a text model and a short scene shown in a form |
| [Rewrite Selection](../bundled/space/projects/getting-started/rewrite-selection.flow.html) | A passage selected in a draft, or the whole document | **Tighten** and **Expand** propose edits. **Save summary** writes a separate note. Only the branch for the chosen button runs. |
| [Retitle Poster](../bundled/space/projects/getting-started/retitle-poster.flow.html) | A new title and a layered Canvas | A preview with the replacement title. Running the image generation step makes a watercolor version in the `images/` folder. |

### Graph mode and forms

Graph mode shows each [node](#node-types) and the wires between its [ports](#ports-and-types). A wire carries a value from one output to one input. For example, a [Choice](#choice) can supply the last part of a [Join Text](#jointext) label. The [sound cue example](#flow-storage) combines a project, a scene and a sound into `Night Watch / Opening / Two rings`.

In [App mode](#app-mode), the same graph can show just the sound picker and the finished label. The layout and exposed fields travel with the file. The exposed fields also define the [inputs and results](protocol.md#run-inputs-and-results) for callers outside the editor.

### Documents, Tables and batch processing

[Load Note](#loadnote) reads the title, properties and body of a Markdown note. [Load Class](#loadclass) collects documents that meet a [Class](protocol.md#classes) filter. A Class can also attach a Flow as a [toolkit](protocol.md#toolkit-resolution) to matching documents. A [Button](#button) starts a branch with the document or selection the user is working on.

To render the poster series, [Load Table](#loadtablerows) supplies rows to [For Each](#foreach). For every row, [Get Field](#getfield) reads the title. Wire that text into the title layer of [Load Canvas](#loadcanvas), then pass the image to [Save Image](#saveimage). [For Each End](#foreachend) collects the saved paths into a list. Expose that list to return the whole batch to a caller. See [For Each zones](protocol.md#for-each-zones) for ordering, failures and generation costs.

### AI models and media

[Template Variables](#templatevariables) combines text with values from a Table, a note or another node. [Prompt](#prompt) carries the resulting text and media to a generator. A Flow can use [Generate Text](#generatetext) to draft a caption, pass it through another Prompt to [Generate Image](#generateimage), then use the picture as a reference for [Generate Video](#generatevideo).

A generation step can select a model or use the host's default. The [provider settings](protocol.md#blind-to-the-provider) and credentials stay with the host. A local Flow can send its inputs to a remote model when the user authorizes that call. [Adjustments](#adjustments) such as Levels, Curves and Film work on images and video without a model.

## Running a Flow

A Pragma host runs a Flow on request. Opening the HTML in a browser alone executes nothing. Between runs, the editor can refresh calculations and permitted reads. In Retitle Poster, changing the title updates the preview. A model call, file write or editor action waits for an explicit [run](protocol.md#execution).

### Permissions and unattended runs

A Flow's nodes determine the [permissions it needs](protocol.md#capabilities-and-grants). Reading a poster can require access to linked files as well as the Canvas. Saving the result needs write access. The host checks [paths supplied by wires](protocol.md#wired-paths) when it knows their values.

Grants stay on the host that issued them. Changing what the graph does invalidates its [grants](protocol.md#capability-digest). Moving a card leaves them intact. A person invoking `pragma run` directly can use existing grants. An agent or scheduler also needs [unattended permission](protocol.md#unattended-runs) for that Flow. Only a person reviewing the Flow can grant it.

### Agents and MCP

Pragma's [agent API](https://github.com/sogma/pragma/blob/main/docs/agent-api.md#tools) lets a Model Context Protocol (MCP) client discover tools with `list_runnable_flows` and check a proposed run with `inspect_flow`. Inspection runs no nodes. A write-enabled token can call `run_flow` for an approved Flow. A run without an editor window cannot interact with a live selection or an Applet that needs the window to compute a result.

For the [sound cue example](#flow-storage), passing `{"sound.text":"One knock"}` as the `inputs` argument changes the result `label.text` to `Night Watch / Opening / One knock` for that run. The saved choice stays `Two rings`. A Flow with no [exposed output](protocol.md#run-inputs-and-results) returns no results, even if it writes files.

Use `read_pragma_spec` to request [Flow storage](#flow-storage) and each [node type](#built-in-flow-nodes). For example, `{"section":"joinText"}` returns the Join Text entry. Request `text` for the category and `text-1` for the Text node alone.

## Flow storage

A Flow is a `.flow.html` file containing a graph as JSON. Each node names a type supplied by the host. A Flow carries no executable script. The [graph](#graph-shape) is portable across hosts and editors that implement its types.

The complete example below needs no files, services or model. The [Choice](#choice) node supplies the third input to [Join Text](#jointext). Its default output is `Night Watch / Opening / Two rings`. In [App mode](#app-mode) the exposed input is `sound.text` and the result is `label.text`.

```html
<!DOCTYPE html>
<html data-format="flow" data-format-version="1.0">
<head>
  <meta charset="utf-8">
  <title>Sound cue</title>
  <script type="application/json" data-role="graph">{
"nodes": [
  {
    "id": "sound",
    "type": "choice",
    "typeVersion": "1.0",
    "position": {"x":0,"y":0},
    "config": {
      "options": "Two rings\nOne knock",
      "text": "Two rings"
    },
    "exposed": ["text"]
  },
  {
    "id": "label",
    "type": "joinText",
    "typeVersion": "1.0",
    "position": {"x":360,"y":0},
    "config": {
      "text_1": "Night Watch",
      "text_2": "Opening",
      "separator": " / ",
      "textSlots": [3]
    },
    "exposed": ["text"]
  }
],
"edges": [
  {"id":"wire","source":"sound","sourcePort":"text","target":"label","targetPort":"text_3"}
],
"appModeActive": true
}</script>
</head>
<body>

  <dl data-role="metadata">
    <dt>description</dt><dd>Label a sound for the opening scene of Night Watch.</dd>
  </dl>

</body>
</html>
```

- **`<html data-format>`** must be `"flow"`, or the file reads as an empty graph — read-only, as is one whose graph block isn't valid JSON (see [Format versions and safe writes](protocol.md#format-versions-and-safe-writes)). A missing or blank file, or a blank graph block, reads as an empty graph and opens editable. **`data-format-version`** is the format version.
- **`<head><title>`** is the Flow's display name — the only place it is stored.
- **`<dl data-role="metadata">`** is the Flow's [metadata](protocol.md#metadata). No `created`/`modified` counterpart.
- **`data-role="graph"`** — the graph, in Pragma's own canonical shape, never a graph library's. Serialization is deterministic and byte-stable for unchanged content; node and edge order is array order. A writer puts each node field, each config setting and each edge on its own line, with positions and sizes in whole graph units and the viewport's zoom to two decimals; a reader accepts the graph in any JSON layout.

A Flow has **no manifest and no `capabilities` field**. The host derives [capabilities](protocol.md#capabilities-and-grants) from the graph.

### Graph shape

The [Flow file](#flow-storage) stores nodes, edges and optional view settings. A node's `type` names a [node type](#node-types). Each edge connects an output to an input by [port ID](#ports-and-types). [App mode](#app-mode) uses the same node IDs and field names. [Execution](protocol.md#execution) determines which nodes run.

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
  description?: string          // one line of plain text for the node's users; absent = none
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

**A writer keeps a field it doesn't know** on the graph, a node or an edge, writing it back as found.

**`viewport` and `appModeActive` are the Flow's default view**: where its graph opens, and whether in App mode. A host writes them only when asked to make its view the default, never with a pan, zoom, switch of view or other save.

**`unusedPinsHidden`** hides each unwired output, optional input, and widget input at a new node's value, unless exposed.

**`buttonIcon`** names an icon in the host's collection with `[a-z0-9]+(-[a-z0-9]+)*`. An absent or unknown name leaves the toolkit icon to the host.

`config` is an unvalidated bag per node type. **Port ids and config keys are wire identifiers**: a saved edge references a port by id, so renaming a port id or config key orphans every saved graph that uses it. A built-in port's id is lowercase snake_case (`aspect_ratio`, `image_1`) and is also the name its pin shows; a form for a Flow's users may show it as words. Load Canvas's layer pins are the one exception: a layer's id, a dot and what the pin replaces (`l_e284c7d9.image`), shown by the layer's name. Node labels, categories, and keywords may change freely; ids may not. `typeVersion` and `data-format-version` do not trigger migrations. The file's `data-format-version` still governs the [safe-write guard](protocol.md#format-versions-and-safe-writes).

### Ports and types

Port types are `text`, `image`, `boolean`, `object`, `number`, `video`, and `prompt`.

**A `video` value names a clip without carrying its bytes**: by its digest, the SHA-256 of the clip's bytes as hex, with its media type and the `width`, `height`, `duration` (seconds) and `frameRate` its header gives, each null where the header gives none, and `variableFrameRate`, true where that rate is an average, and by its `path` when the clip is a file in a space or library. A node that sends a clip's bytes on has the host read them where they are used, under the Flow's grants.

**A `prompt` carries text and media.** `@image_N`, `@video_N` and `@audio_N` number each kind from 1. Audio and video travel by path, media type and SHA-256. Only Generate Video accepts them among generators.

**An `image` value leaves a run as its bytes**, for an Applet, a model or a caller: base64, as a JPEG, PNG, GIF or WebP, the types every vision model takes. A host converts an AVIF to WebP there, and refuses any other type. How it hands an image between nodes is its own. A file it reads again for that and finds changed fails the node that needs it, naming the file.

- **Types match exactly.** An edge connects ports of the same type, without coercion. Any conversion belongs to an explicit node in the graph: text reaches a `prompt` input through a Prompt.
- **An input accepts at most one edge.**
- **An editor refuses a new edge joining two types.** A saved edge follows the rules under [Run order and failure](protocol.md#run-order-and-failure).
- **An edge naming an absent port fails its target node**, naming the port. The editor draws that edge to a pin marked missing; the pin permits disconnection only, so the problem can be repaired before a run.

A **widget input** takes its inline control's value from `config[portId]` unless wired. A plain input takes only a wire and is empty without one. A port marked `required: false` is optional even without a widget.

**Text typed on a node has its [date placeholders](protocol.md#date-placeholders) filled when a run reads it**: a text box's fallback, a Prompt's or Choice's own `text`, and Make Object's values. A value that arrives on a wire is used as it arrives, and [`templateVariables`](#templatevariables) is the node that fills wired text.

### Node types

[Built-in Flow nodes](#built-in-flow-nodes) lists the ports, config, capability and execution rules for each type under its ID. An [Applet node](protocol.md#applet-nodes) takes its ports from its Applet.

**Paths in config come only from a drag off a tree**, or for `lut` a pick among [presets](protocol.md#presets), never typed, and are re-read fresh on every run. Every node but `loadImage`, `loadVideo`, `lut`, `prompt`, `generateImage` and `generateVideo` takes space paths only and refuses another root's. A node may also take its path from a wire (see [Wired paths](protocol.md#wired-paths)).

### App mode

Graph mode and App mode share a [graph](#graph-shape). App mode shows a form with exactly the exposed fields of the nodes a [run](protocol.md#execution) includes. Marking is per field, and only for fields that hold a value by themselves — widget inputs, outputs, config fields, and the folder/Table/image/video pickers — never for a connect-only socket. `exposed` on the node instance is the persisted list.

- **Inputs are editable; outputs are read-only and filled by a run.** A field output is the exception: a Prompt's, Text's or Choice's `text` passes on the node's own value, so exposing it gives a text box or dropdown for that value. Where a wire stands in for that value, the output is a result.
- **An exposed Applet node's `state` shows the Applet itself**, in a frame as tall as its item. The Applet fits itself to that frame.
- **Each node's exposed fields form one item**, ordered by `appModeOrder`. Run is another item, ordered by `runAppModeOrder`. Missing orders sort last in array order.
- **Editing a field edits the same `config` the graph reads.** Run is the shared action in both views. See [Run inputs and results](protocol.md#run-inputs-and-results) for caller-supplied values and returned fields.
- **The selected view is host state.** The default view is the Flow's `appModeActive` (see [Graph shape](#graph-shape)).

**Item sizes are grid spans.** `appModeSize` gives an exposed node's item a span of `columns` by `rows`; `runAppModeSize` does the same for Run. Items fill the grid row by row in App mode order.

- The grid has six columns, or two when narrower than 650 CSS pixels. Three columns span half the six-column row. A width at or beyond the grid's column count spans the whole row.
- Both dimensions are positive integers. Any other value reads as absent; an absent size uses the host's default for that item.
- The host determines cell heights, gaps, and defaults, and may cap `rows`. A host presenting App mode as a list may ignore sizes.
- Sizes never reorder a run's inputs or results.

## Built-in Flow nodes

Each built-in [node type](#node-types) has an entry under its type ID. The `applet` type takes its ports from the [Applet manifest](protocol.md#applet-nodes).

| Category | What the nodes do |
|---|---|
| [Data](#data) | Read and write Tables, query Classes, filter documents, loop over lists and calculate values |
| [Text](#text) | Load and save notes, assemble prompts, offer choices and transform text |
| [AI](#ai) | Generate text, options, objects, images and video |
| [Image](#image) | Read pictures, replace Canvas layers and save images |
| [Video](#video) | Load a video clip |
| [Adjustments](#adjustments) | Adjust color and tone in images and video |
| [Editor](#editor) | Start a toolkit action, use the active document and propose a change or show a result |

Each entry opens with the label and description a host shows, then lists the [ports](#ports-and-types), config keys and [capabilities](protocol.md#capabilities-and-grants) the node adds to the Flow. The IDs of ports and config keys are wire identifiers. [Reference implementation](protocol.md#reference-implementation) maps the types to Pragma's source.

- **Widget values.** An unconnected widget input takes its fallback from `config` under the port ID. Optional inputs may go unconnected. A missing key, including a widget fallback, reads as empty or unchecked unless the entry specifies a default. A checkbox stores `"true"` or `"false"` as text. A new-node value is what the editor writes on creation.
- **Select widgets.** The entry lists the offered options. A wired or stored value outside the list still applies. Display a stored value as written. When there is no blank option, a blank takes the new-node value.
- **Paths.** [Node types](#node-types) specifies how paths enter config. A [wired path](protocol.md#wired-paths) overrides the configured one. The input is optional and named `path`, except on Match Documents and Generate nodes, where it is `folder`. A Generate node's `path` output names its result.
- **Live lists.** Only a node with nothing picked takes the first entry. If a selected file or Table row disappears, keep the choice, show it as missing and fail the node on a run.
- **Missing files.** Reading or appending to a missing file fails the node, whether the path is stored or wired. A blank file reads as empty. An editor reading ahead shows the same failure and retains what the node recorded in case the file returns.
- **Load outputs.** Each Load node returns the file it read as `path`, rooted as `/…` or `lib:<id>/…` so it resolves wherever it is wired. The path is `""` when the node read no file or used an image picked from the computer.

### Numbered slots

Editors and runs use each active slot once, in ascending order. Slot 1 is always active for Get Field, Template Variables and For Each End. Join Text starts with slots 1 and 2 always active, image and video references with none. Each `…Slots` array lists additional slot numbers to keep active, even for empty slots. Only integers in the declared range count.

A wired or exposed pin activates its slot even if unlisted. So does a nonblank name or key, a `join`, `last` or `sum` setting, or a nonempty Join Text value. Removing a slot clears its wires, exposure and settings and leaves a gap. Other pin ids stay fixed.

## Data

### `loadRow`

**Load Row**: one row of a Table, picked on the node.

- **Outputs:** `selected: text`, `row: object`, `path: text`
- **Config:** `tablePath`, `selectedValue`
- **Capability:** readFile(`tablePath`)

`selected` is the row's first-column value, and `row` the whole row keyed by column **id**. A `media` or `path` value names its entry from the Table's folder, and is handed on from the root, `/…` or `lib:<id>/…`, so it names that entry wherever it is wired; one that names nothing is handed on as written.

### `loadRandomRow`

**Load Random Row**: a row of a Table, picked at random on every run.

- **Inputs:** `path: text` (optional)
- **Outputs:** `selected: text`, `row: object`, `path: text`
- **Config:** `tablePath`, `weightColumn`
- **Capability:** readFile(`tablePath`)

The pick is weighted by an `integer` column when `weightColumn` names one by its id. A row whose weight is blank, non-numeric, or `<= 0` is excluded; if that excludes every row, the pick is uniform over all rows. `selected` and `row` are as for [`loadRow`](#loadrow): the row's first-column value, and the whole row keyed by column **id**. A node's [Generate](protocol.md#run-result-reuse) and an editor's [refresh](protocol.md#execution) keep the last pick.

### `loadTableRows`

**Load Table**: every row of a Table.

- **Inputs:** `path: text` (optional)
- **Outputs:** `rows: object` (a list of rows), `path: text`
- **Config:** `tablePath`
- **Capability:** readFile(`tablePath`)

Gives every row as one list, each row keyed by column **id** and its `media` and `path` values handed on from the root, as `loadRow`'s `row` is; no table configured gives `[]`.

### `loadClass`

**Load Class**: a Class's rows, narrowed, sorted and cut to a limit.

- **Inputs:** `path: text` (optional)
- **Outputs:** `rows: object` (a list of rows), `row: object`, `path: text`, `count: number`
- **Config:** `classPath`, `filters`, `sortBy`, `sortOrder`, `limit`
- **Capability:** readClass(`classPath`)

Reads the rows a Class of the space holds and keeps those every line of `filters` holds for, each a rule of `property`, `test` and `values` read as the Class's own are (see [Membership](protocol.md#membership)), so a line only narrows. Each line also takes an optional text input, `filter_<id>` by the line's `id`. A wired text replaces the line's `values`, split at its commas. For a comparison (`at-least`, `at-most`, `above` or `below`) it is instead one number or date, and any other text, a blank one included, fails the node. The rows kept are sorted by `sortBy`, `asc` or `desc` by `sortOrder`, as a Class view sorts, else in the Class's order, then cut to `limit`, a whole number from 1; blank keeps all. A row is keyed by property, each value as text, a list's items joined with `, ` and `media` and `path` values handed on from the root, then its [Class values](protocol.md#class-values) under their `file.` keys. `row` is the first row, `path` its `file.path` rather than the Class's, and `count` how many matched before the cut; no match gives `[]`, `{}`, `""` and 0.

### `matchRows`

**Match Rows**: rows ranked by how closely a column matches the text.

- **Inputs:** `rows: object` (a list), `text: text` (text widget), `column: text` (column widget), `min_score: number` (integer widget, `"70"` in a new node), `limit: number` (integer widget, `"3"` in a new node)
- **Outputs:** `rows: object`, `top_row: object`, `top_score: number`, `count: number`

Compare trimmed `text` case-sensitively with each row's `column` by id, read as in Get Field. Only identical text scores 100. Otherwise round `100 × (1 − distance / length)` to nearest (ties up), capped at 99. Use Levenshtein distance and the longer length, both in Unicode code points. Missing or nonscalar fields and an existing `match_score` fail the node.

Keep scores ≥ `min_score` (0–100), highest first, ties in input order. Return up to `limit` (≥1) rows with numeric `match_score`, the first row, its score and the count before limiting. Blank integer settings take their new-node values. Blank text or no matches gives `[]`, `{}`, 0 and 0.

### `matchDocuments`

**Match Documents**: the documents a text names, matched by name in a folder.

- **Inputs:** `folder: text` (optional), `text: text` (text widget)
- **Outputs:** `documents: object` (a list of records), `count: number`
- **Config:** `folderPath`
- **Capability:** readDocuments(`folderPath`)

Reads each line of `text` as a screenplay reads an action line, against every document under its folder, subfolders included, as a screenplay reads its world (see [World names](protocol.md#world-names)). `documents` holds each document named once, in the order the text first names it, as a record of text: `name`, the name as first spelled, then `file.name`, `file.kind` and `file.path` as a [Class row](protocol.md#class-values) holds them, a Class, Flow, Applet or Canvas taking that word as its kind. A private document is left out, though it still counts when a name is matched. `count` is how many it holds; a text naming none gives `[]` and 0. No folder, or one that isn't there, fails the node.

### `resolveReferences`

**Resolve References**: the media and notes of the entities a text names, with chosen variants, in one prompt.

- **Inputs:** `text: text` (text widget), `template: text` (optional), `format: text` (text widget, `"- {{name}}: {{## Prompt}}"` in a new node)
- **Outputs:** `prompt: prompt`, `media: object`, `notes: object`
- **Config:** `folderPath`, `classPath`, `includeChildren`, `filters`, `sortBy`, `sortOrder`, `limit`
- **Capability:** readClass(`classPath`) or readDocuments(`folderPath`)

A raster image, audio or video path in `text` or a wired `template` starting with `/`, `lib:` or `space:` attaches its file and becomes its label. It is read bare, through any spaces to the first such extension on its line, or as a whole Markdown link, embed or wikilink, its text the caption. One around an empty path is removed. Web addresses, relative paths and paths naming nothing stay as written. A missing file fails the node.

Entities are the notes of a Class or folder tree the labeled `text` names, in [first mention order](#matchdocuments), skipping private notes. With neither, only paths attach. A folder note takes its folder's name. With `includeChildren`, ordinary notes and media files directly in an entity's same-named folder are its variants, never matched by name. [Load Class](#loadclass) filters, pins, sort and limit apply per entity. Numeric text sorts as numbers. Limit defaults to 1, blank keeps all.

A `notes` record holds `name`, `path`, `body`, any [`description`](protocol.md#descriptions) and its variants as `children`. A child has a Load Class row's `properties` instead of `children`, and a media file an empty `body`. Notes attach raster image embeds and audio or video [links](protocol.md#links) or embeds. Files are numbered once per path: `text`'s, `template`'s, then each entity's and its variants' in query order. One in both takes the note's name, and its caption if it has none. Clip labels stay out of prose. Each file needs a grant. At most 30 images, 10 videos, 10 audio files.

`template` defaults to `# Entities`, `{{entities}}`, `# Prompt` and `{{prompt}}`, blank lines between, or `{{prompt}}` alone when no entity is listed. It fills [dates](protocol.md#date-placeholders), `{{prompt}}` or `{{text}}` (the labeled `text`) and `{{notes}}` (names, paths, bodies). `{{notes:Heading}}` gives names and prose, preferring the main note's first matching section (parenthesized qualifier allowed) through a divider or peer or higher heading. Child labels include any sort value. Media files add nothing.

A `media` record holds `type` (image, video or audio), `index` (from 1 per type), `label` (`@audio_1`), `name` (entity) and `note` (its path, or a media variant's own), both empty with no entity, `path`, `filename` and `caption`. Paths are rooted. `{{media}}` lists every file, a `format` each, blank lines between. `{{entities}}` lists each entity's files, its variants' last. Where `format` has `{{name}}` before any other field, an entity takes one line: what comes before that field once, then the rest for each file or section as a sentence, its `{{description}}` without the name. Otherwise each file takes a line. `format` fills `{{label}}`, `{{description}}`, `{{name}}`, `{{caption}}` and `{{filename}}`, leaving the rest. `{{description}}` is the name, then the caption, else the note's `description` or the variant's label, omitting redundant names and filename or stem captions. A file with none gets no line. Blank uses the default, less an empty name, unless wired. Both templates fill once.

`{{## Heading}}` in `format` is an entity's or variant's own section, matched as `{{notes:Heading}}` is, without its heading: its prose on one line, a sentence per block, each file it shows replaced by its label. Such a note takes one entry, not one per file, and attaches only the files in the sections `format` names. A note whose section is missing or empty is listed by file, as every file in `{{media}}` is, with `{{label}} {{description}}` for the section where `format` has no field of the file's own.

### `getField`

**Get Field**: an object's top-level fields, as text.

- **Inputs:** `object: object`
- **Outputs:** `field_1`–`field_10: text`
- **Config:** `field{N}Key` (one per slot), `fieldSlots`

Each [active slot](#numbered-slots) outputs the top-level field of `object` named exactly by `field{N}Key` on `field_{N}` as text. A blank key gives no output. The node fails if all keys are blank, the input is not a record or a named field is missing, a list or a record.

### `forEach`

**For Each**: the nodes up to its For Each End, run once per item of a list.

- **Inputs:** `list: object`
- **Outputs:** `item: object`, `index: number`

Opens a [zone](protocol.md#for-each-zones): the nodes between it and the [`forEachEnd`](#foreachend) whose `forEach` names it run once per item of `list`, each run handed the item on `item` and its place, from 1, on `index`. No list, or a value that isn't one, fails the node and every node its zone holds.

### `forEachEnd`

**For Each End**: what each item of a For Each gave, collected into lists.

- **Inputs:** `value_1`–`value_10: text`
- **Outputs:** `list_1`–`list_10: object` (a list of texts by default)
- **Config:** `forEach`, `value{N}Name` (one per slot), `value{N}Collect` (one per slot), `valueSlots`

Closes the [zone](protocol.md#for-each-zones) of the For Each named by `forEach`. A missing or already paired For Each fails the node. In each [slot](#numbered-slots), `value{N}Name` labels both pins. `list_{N}` collects the wired `value_{N}` in item order, skipping failed items across all lists. If all fail it gives nothing.

Setting `value{N}Collect` to `join` concatenates the texts into one `text`. `last` gives the last text. `sum` reads each as [Text to Number](#texttonumber) does and gives the total as a `number`. A failed item or invalid input fails only that sum. A node wired to it fails and says why.

### `showObject`

**Show Object**: an object, shown and passed on.

- **Inputs:** `object: object`
- **Outputs:** `object: object` (passthrough)

Displays its input and passes it through unchanged, so it can sit mid-chain.

### `chart`

**Chart**: rows, drawn as a chart.

- **Inputs:** `rows: object`
- **Outputs:** `rows: object` (passthrough)
- **Config:** `chartType`, `x`, `y`, `level`

Draws its rows and passes them through: `chartType` is `bar` (the default), `line` or `points`, and `x` and `y` name columns by the keys the rows hold them under, a Table's column ids; an editor that knows a column's name titles its axis with it. A line whose `x` values are all numbers joins them in increasing order, any other in the rows' own. `level`, a number written as text, marks that value of `y` across the chart, always in view; any other text marks none. Input that isn't a list of rows, a column not chosen, or one the rows lack fails the node, naming the columns the rows have.

### `makeObject`

**Make Object**: fields, as one object.

- **Inputs:** one per column of its Table, each optional
- **Outputs:** `object: object` (a record keyed by column id)
- **Config:** `tablePath`, `columns`, `values`

Gives a record with a field for each column of the Table dragged onto it, keyed by column id. Its inputs are the Table's columns, each port's id the column's id, so renaming a column keeps its wires. They are kept in `columns` as a host last read the Table, so a run and an editor type edges without reading it; a host that reads it again records its columns as they are, and a column gone takes its wires with it. A `checkbox` column takes a `boolean`; `number`, `integer` and `score` a `number`; others `text`. A wired value is the field as it arrives. With nothing wired, the field is the text `values` holds for the column's id, set on the node, with its [date placeholders](protocol.md#date-placeholders) filled, held as its input takes it: a checkbox's `"true"` as `true`, and a number as a number, failing if not one, or not whole for `integer` and `score`. A column given neither is left out. A run never reads the Table, so the node asks for nothing and a gone Table fails nothing; an editor says it is gone and keeps the columns recorded.

### `addRow`

**Add Row**: one row, added to a Table.

- **Inputs:** `path` and `row`, then one per column of its Table, each optional
- **Outputs:** `path: text`
- **Config:** `tablePath`, `columns`, `values`
- **Capability:** writeDocument(`tablePath`)

Adds one row to the Table it names, or to the one a wire into `path` names. `path` takes text, and `row` an object: a record of the row's values keyed by column id, such as [`makeObject`](#makeobject)'s `object`. The Table dragged onto it also gives an input per column, recorded and typed as `makeObject`'s are, though a column whose id is `path` or `row` has none of its own. A cell takes its column's input, else `row`'s field for its id, else the text `values` holds for its id with its [date placeholders](protocol.md#date-placeholders) filled; given none, it gets a new row's starting value (see [Tables](protocol.md#tables)) from the Table as it is at the run. A text is written as it is, a number in figures and a boolean as `"true"` / `"false"`; a field of `row` holding `null` is left out, and a list or record field fails the node. A Table a wire names takes the row by the same column ids. A `media` or `path` column's value is read as a wired path is, such as Generate Image's `path`, and written as the Table names entries, from the Table's own folder by the writing rule (see [Links](protocol.md#links)), a folder keeping its `/`. The run refuses a field for a column the Table lacks, and a Table it cannot fully read, rather than write either; otherwise the write goes through the same site bookkeeping a granted `writeDocument` gets anywhere. Every run adds a row, so an unchanged run adds another. Its `path` output is the Table it added the row to, from the root, as [`writeNote`](#writenote)'s is the note.

### `updateRow`

**Update Row**: one row of a Table, changed.

- **Inputs:** `path`, `row` and `values`, then one per column of its Table, each optional but `row`
- **Outputs:** `path: text`
- **Config:** `tablePath`, `columns`, `values`, `onlyUnchanged`
- **Capability:** writeDocument(`tablePath`)

Changes one row of the Table it names, or of the one a wire into `path` names. A row that [`loadRow`](#loadrow), [`loadRandomRow`](#loadrandomrow), [`loadTableRows`](#loadtablerows), [`activeRow`](#activerow) or a [`button`](#button)'s `selected_rows` read from that Table, handed on directly or as a [`forEach`](#foreach) item, is found by its id alone when it has one (see [Table rows](protocol.md#table-rows)), wherever it moved and however it changed; with `onlyUnchanged` set, one whose cells differ from the fields of `row` is left alone and the node fails. Any other row is the one whose cells hold every field of `row`, an object, each compared as a cell's text, a number in figures and a boolean as `"true"` / `"false"`, and a `media` or `path` value by the entry it names; a row read is looked for at the place it was read, and elsewhere only when the row at that place doesn't hold it. No row found, or several, fails the node and changes nothing. Its other inputs are [`addRow`](#addrow)'s, `values` being Add Row's `row`, though a column whose id is `path`, `row` or `values` has no input of its own, and a cell takes its value as an added row's does. A column given none keeps what the row holds, so a blank set on the node leaves its cell alone and a wired `""` empties it; with nothing given for any column, the node fails. The run refuses what Add Row's refuses, and leaves the Table unwritten when the row already holds every value given. Its `path` output is the Table it changed, from the root.

### `writeTable`

**Write Table**: rows, written as a Table in a folder.

- **Inputs:** `path: text` (optional), `name: text` (text widget), `rows: object`
- **Outputs:** `path: text`
- **Config:** `folderPath`, `tablePath`, `columns`, `layout`, `rowHeight`, `card`, `smallCard`
- **Capability:** writeDocument(`folderPath`)

Writes `rows`, a list of records keyed by column id such as [`generateObjects`](#generateobjects)' `objects`, as the Table `name` names in the folder `folderPath` or a wire names, shaped like the Table dragged onto it: its columns, layout, [row height](protocol.md#table-views), [row card](protocol.md#table-row-cards) and [small card](protocol.md#table-small-cards). They are kept in `columns`, `layout`, `rowHeight`, `card` and `smallCard` as a host last read that Table, so a run never reads it and a gone one fails nothing. A row's fields become cells as [`addRow`](#addrow)'s do, a field for a column the shape lacks failing the run, and a column given none gets a new row's starting value (see [New table rows](protocol.md#new-table-rows)). Every row it writes has an id (see [Table rows](protocol.md#table-rows)): one written where a row with the same cells stood keeps that row's, and every other gets a new one. A Table of that name keeps its title, metadata and links and takes the rest from the run; a file the host can't fully read is refused (see [Reading and write protection](protocol.md#reading-and-write-protection)), and one the run would leave as it is isn't written. A new Table has no title, so its name shows. `name` is one file name, repaired as [`writeFolderNote`](#writefoldernote)'s is, and `.table.html` is added unless it is there; a missing folder is never made. Its grant is the **folder**, as `writeFolderNote`'s is, and `path` is the Table written, from the root.

### `int`

**Int**: a whole number, set on the node.

- **Outputs:** `int: number`
- **Config:** `value`, `control`

Gives `value`, a whole number written as text, `0` when blank; any other text, or a number beyond ±9007199254740991, fails the node. A run gives `value` as it finds it, and once a run an editor started has run the node, that editor moves `value` on by `control` and saves it: `increment` adds 1, `decrement` subtracts 1, `randomize` picks a whole number from 1 to 2147483646, and `fixed`, a blank `control` or any other leaves it. A run started anywhere else, by a toolkit button or a caller outside the host, moves nothing (see [Execution](protocol.md#execution)).

### `mathExpression`

**Math Expression**: a number, worked out from a, b and c.

- **Inputs:** `a: number` (optional), `b: number` (optional), `c: number` (optional)
- **Outputs:** `number: number`
- **Config:** `expression`

Works out `expression` in double precision, with each of `a`, `b` and `c` it names standing for the number wired into it; a blank expression, or one naming a variable with nothing wired, fails the node. An expression holds numbers written in decimal (`2`, `0.5`, `.5`), the lowercase names `a`, `b` and `c`, parentheses, function calls and these operators, the tightest first: `^` for a power, a sign (`-` or `+`) in front of a value, then `*`, `/` and `%`, then `+` and `-`. A power groups from the right and its exponent may carry a sign, so `2^3^2` is `2^9`, `2^-1` is `0.5` and `-2^2` is `-4`; the other operators group from the left. `x % y` is the remainder of `x / y` with the sign of `y`: `-7 % 3` is `2`. The functions, lowercase, are `abs`, `sqrt`, `floor`, `ceil` and `round` of one number, and `min` and `max` of two or more, separated by commas; `round` takes a half away from zero, so `round(-2.5)` is `-3`. White space may go between any two of these, and anything else fails the node, as does a step whose result isn't a finite number, a division by zero included.

### `textToNumber`

**Text to Number**: a number, read from a text.

- **Inputs:** `text: text`
- **Outputs:** `number: number`

Reads a decimal such as `3`, `-2`, `+2.5` or `.5`, allowing surrounding whitespace. Missing, blank or invalid input and double-precision overflow fail the node.

## Text

### `prompt`

**Prompt**: a text, typed or wired, with the images dropped into it.

- **Inputs:** `prompt: prompt` (optional), `text: text` (optional)
- **Outputs:** `prompt: prompt`, `text: text`
- **Config:** `text`, `imagePaths`
- **Capability:** readFile(`imagePaths`), one for each image

Uses the wired `text`, else the incoming prompt's text, else its own with [dates](protocol.md#date-placeholders) filled. A wire wins even when what it brings is empty. The `prompt` output carries all incoming media in order, then its own `imagePaths` (raster images from the space or a library, at most 30 images in all). Mentions, `@image_1` on, count them in that order. It reads its files only for a connected `prompt` output. The `text` output writes each mention with a file as a rooted Markdown link, an embed for an image, leaving others as typed. With neither input wired, exposing that output makes it a run input (see [Execution](protocol.md#execution)).

### `text`

**Text**: a fixed text, typed on the node.

- **Outputs:** `text: text`
- **Config:** `text`

Gives its text, its [date placeholders](protocol.md#date-placeholders) filled. As a Prompt's does, its `text` output passes on its own value, so exposing it makes a run input, not a result. It holds no images and reads no file.

### `choice`

**Choice**: one pick from a fixed list.

- **Outputs:** `text: text`
- **Config:** `options` (one per line), `text` (the pick)

Gives its pick: one of `options`, a line each, trimmed, blank and repeated lines dropped. An empty pick is the first option, as a dropdown with nothing chosen shows. A pick that isn't one of the options fails the node: only a caller outside the host, or a hand edit, could have supplied it. The pick is checked as typed, then its [date placeholders](protocol.md#date-placeholders) filled. As a Prompt's does, its `text` output passes on its own value, so exposing it makes a run input, not a result.

### `loadNote`

**Load Note**: a Markdown note.

- **Inputs:** `path: text` (optional)
- **Outputs:** `title: text`, `properties: object`, `body: text`, `raw: text`, `path: text`
- **Config:** `notePath`
- **Capability:** readFile(`notePath`)

Scoped to `.md` files. `title` is the display title; `properties` the parsed frontmatter (`{}` when absent or invalid); `body` the rest, without frontmatter or title heading; `raw` the whole file.

### `loadFolderNote`

**Load Folder Note**: a note, picked from a folder.

- **Outputs:** `title: text`, `properties: object`, `body: text`, `raw: text`, `path: text`
- **Config:** `folderPath`, `notePath`
- **Capability:** readFile(`folderPath`)

Lists its folder non-recursively and reads the currently selected child, giving [`loadNote`](#loadnote)'s outputs. Its capability is the **folder**, so one grant covers every child, present or future, matched by address however either path is written. The child is stored as a drop of it would be.

### `templateVariables`

**Template Variables**: a text with its `{{name}}` placeholders filled in.

- **Inputs:** `source: text`, `object: object` (optional), `var_1`–`var_10: text`
- **Outputs:** `text: text`
- **Config:** `var{N}Name` (one per slot), `varSlots`

Replaces each `{{name}}` in `source` with the value of the first wired [slot](#numbered-slots) whose `var{N}Name` matches, else the field named exactly `name` in the record wired to `object`, such as a Table row. Names match `\w+`. A field gives text as [Get Field](#getfield) does. A list or record field fails the node. Unmatched placeholders stay intact. Substitution, including [date placeholders](protocol.md#date-placeholders) for the run's moment, takes one pass, leaving inserted text untouched.

### `joinText`

**Join Text**: texts, joined by a separator.

- **Inputs:** `list: object` (optional), `text_1`–`text_10: text` (text widget), `separator: text` (text widget)
- **Outputs:** `text: text`
- **Config:** `textSlots`

Joins [active slots](#numbered-slots) with `separator`. Typed text counts even if it contains only whitespace or its slot is absent from `textSlots`. An empty box contributes nothing. A wire overrides its box even with `""`, which keeps its place. A wired `list` takes precedence over all slots. It must be a list of texts or the node fails. Empty items keep their places.

### `numberToText`

**Number to Text**: a number, written as text.

- **Inputs:** `number: number`
- **Outputs:** `text: text`
- **Config:** `digits`

Writes its number in decimal, a whole number padded with leading zeros to at least `digits` digits, the sign kept in front: `-7` at three digits is `-007`. `digits` is a whole number from 1 to 20, written as text; blank or anything else pads nothing, and a number with a fraction is never padded. With nothing wired it fails.

### `resolvePath`

**Resolve Path**: a path, read from one document's folder.

- **Inputs:** `base: text` (text widget), `path: text` (text widget), `as_link: boolean` (checkbox widget)
- **Outputs:** `path: text`

Reads `path` from the folder of the document `base` names, as a link written in it would be: `a.md` beside it, `../a.md` above it, `/a.md` from its root, with a `..` past the root naming nothing. A `base` ending in `/` is that folder itself, a blank one is the Flow, and `base` is read as any wired path is, from the Flow's folder. The output names the same entry from its root, `/a.md`, or `lib:<id>/a.md` in a library. With `as_link`, `path` is read as written, and given as a link inside `base` would write it: relative when the two have the same closest parent scope, from the root otherwise, percent-encoded. A `path` ending in `/` keeps it. It reads nothing, so it declares no capability; a node the path is wired into asks for the file. A blank or unreadable `path` or `base` fails the node, and so does a link out of a library.

### `parentFolder`

**Parent Folder**: the folder a file or folder sits in.

- **Inputs:** `path: text`
- **Outputs:** `folder: text`

Gives the folder holding the entry `path` names, read as any wired path is, from the Flow's folder: `/a/b.png` gives `/a/`, and a folder, with or without its `/`, the one above it. The output is from its root and ends in `/`, `lib:<id>/…/` in a library, so it feeds a Generate node's `folder` or a Resolve Path's `base` as that folder. It reads nothing, so it declares no capability; a node the folder is wired into asks for it. A blank `path`, one leading nowhere, or a space's or library's top folder fails the node.

### `toggleText`

**Toggle**: one of two texts, picked by a boolean.

- **Inputs:** `true: boolean` (checkbox widget), `on_true: text` (text widget), `on_false: text` (text widget), `text: text`
- **Outputs:** `text: text`
- **Config:** `affixMode` (`prepend`, the default, or `append`)

Outputs `on_true` when `true` is truthy, else `on_false`; if `text` is connected, that input is prepended or appended to the pick, as `affixMode` says. Unconnected `text` means a pure toggle.

### `showText`

**Show Text**: a text, shown and passed on.

- **Inputs:** `text: text`
- **Outputs:** `text: text` (passthrough)

Displays its input and passes it through unchanged, so it can sit mid-chain.

### `writeNote`

**Write Note**: a text, written over a Markdown note.

- **Inputs:** `path: text` (optional), `text: text`
- **Outputs:** `path: text`
- **Config:** `notePath`
- **Capability:** writeDocument(`notePath`)

Writes its `text` over the whole of the Markdown note it names — frontmatter included — through the same write and site bookkeeping a granted `writeDocument` gets anywhere (see [Patch](protocol.md#patch)). Dragging the note on grants nothing: the first run asks to write it, as it asks for a note a wire names. Its `path` output is the note it wrote, from the root, so a node wired from it runs after the write: a [`button`](#button) whose click should save, or a node that reads the note back.

### `addToNote`

**Add to Note**: a text, added to a Markdown note.

- **Inputs:** `path: text` (optional), `text: text`
- **Outputs:** `path: text`
- **Config:** `notePath`, `affixMode` (`append`, the default, or `prepend`)
- **Capability:** writeDocument(`notePath`)

Adds its `text` to the Markdown note it names: at its end, or with `prepend` where [`loadNote`](#loadnote)'s `body` starts, below the frontmatter and title heading. The text starts a line of its own and ends with a line break, both written as the note writes its breaks, and goes in otherwise as it is. Every byte the note held is kept, and an empty text adds nothing. The note is read and written in one step, with the grant and site bookkeeping [`writeNote`](#writenote) gets, and its `path` output is the note, as `writeNote`'s is.

### `writeFolderNote`

**Write Folder Note**: a text, written as a note in a folder.

- **Inputs:** `path: text` (optional), `name: text` (text widget), `text: text`
- **Outputs:** `path: text`
- **Config:** `folderPath`
- **Capability:** writeDocument(`folderPath`)

[`writeNote`](#writenote)'s write, as the note `name` names in the folder `folderPath` or a wire names: over a note of that name, or a new one. `name` is one file name, never a path: what a file name can't hold is repaired rather than refused, a separator included, so a wired name stays in the folder, and `.md` is added unless it is there. A blank name fails the node, and so does a missing folder, which is never made. Its grant is the **folder**, asked at the first run as for a wired one, and covers every note written directly in it, present or future. `path` is the note written, from the root.

### `comment`

**Comment**: an annotation on the graph.

- **Config:** `text`

Has no ports and does nothing at run time.

## AI

### `generateText`

**Generate Text (AI)**: a model's reply to a prompt.

- **Inputs:** `prompt: prompt`, `context: text` (optional), `image_1`–`image_30: image` (optional), `model: text` (text-model select widget)
- **Outputs:** `prompt: prompt`, `text: text`, `details: object` (a record)
- **Config:** `imageSlots`, `effort`
- **Capability:** generateText, useClaudeCode/useCodex/useAntigravity for local agents, sendContext while `context` is wired

The node sends the prompt to the wired or selected `model`, using the host default for a blank choice. Images from the prompt come first, followed by wired [image slots](#numbered-slots). With two prompt images, `image_1` becomes `@image_3`. Naming an empty pin fails the node.

`text` is the reply alone. The output `prompt` carries the reply, all input images in that order and each context picture the reply names, in order of mention. Image labels in the reply follow the new numbering. `details` reports the effective `model` reference and `effort`, null for the model's own level.

A wired `context` sends a path's [context](protocol.md#context-of-a-path) before the prompt and allows further searches with permission per scope. The host reports files sent and searches made. A higher `effort` may extend searches. Blank uses the model's own effort. The host maps `low`, `medium`, `high` or `xhigh` to the nearest supported level, omits effort if none exist and rejects unknown levels.

Only Generate Text accepts `/acp/claude-subscription/<id>`, `/acp/codex/<id>` and `/acp/antigravity/<id>`, directly or by default. Calls require an enabled model in the local editor, no wired `context` and no explicit effort. Each sends the prompt and images inline to a fresh session without tools or history. Images are limited to 20 MB each, 30 MB total for Antigravity or 32 MB otherwise.

[Result reuse](protocol.md#run-result-reuse) requires unchanged inputs, config and effective defaults. ACP calls and calls with wired `context` always run afresh.

### `generateOptions`

**Generate Options (AI)**: a list of alternatives from a model.

- **Inputs:** `prompt: prompt`, `context: text` (optional), `image_1`–`image_30: image` (optional), `model: text` (text-model select widget)
- **Outputs:** `options: object` (a list of text), `details: object` (a record)
- **Config:** `count`, `imageSlots`, `effort`
- **Capability:** generateText, and sendContext while `context` is wired

[`generateText`](#generatetext)'s list form: the host's options call, so `options` is parsed from the model's JSON array, never split out of free text. `count` is how many to ask for, 10 by default and at most 20; a value that isn't a whole number takes the default. `context`, the images, `effort`, `details`, reuse and Generate work as on [`generateText`](#generatetext), with the list in place of the reply.

### `generateObjects`

**Generate Objects (AI)**: a list of objects from a model.

- **Inputs:** `prompt: prompt`, `context: text` (optional), `image_1`–`image_30: image` (optional), `model: text` (text-model select widget)
- **Outputs:** `objects: object` (a list of records), `details: object` (a record)
- **Config:** `count`, `imageSlots`, `effort`
- **Capability:** generateText, and sendContext while `context` is wired

[`generateOptions`](#generateoptions) with records in place of texts: the host's objects call, so `objects` is parsed from the model's JSON array of objects, whose fields the prompt names. A field holds a text, a number, a boolean or null; any other item or field fails the node. `count` is how many to ask for, at most 100; blank, or a value that isn't a whole number, leaves how many to the prompt. `context`, the images, `effort`, `details`, reuse and Generate work as on [`generateText`](#generatetext), with the list in place of the reply.

### `generateImage`

**Generate Image (AI)**: an image from an image model, saved into a folder.

- **Inputs:** `folder: text` (optional), `prompt: prompt`, `image_1`–`image_30: image` (optional), `model: text` (image-model select widget), `aspect_ratio: text` (`"1:1"` in a new node, select widget: `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `5:4`, `4:5`, `21:9`), `resolution: text` (`""` in a new node, select widget: blank), `prefix: text` (text widget, `"{{$date:%y%m%d}}"` in a new node)
- **Outputs:** `image: image`, `path: text`, `file_name: text`, `details: object` (a record), `folder: text`
- **Config:** `outputFolderPath`, `seed`, `imageSlots`
- **Capability:** generateImage(`outputFolderPath`)

Makes the host's image call: `prompt`, the connected images as references in pin order, the chosen model (unconnected, the host's default image model), an aspect ratio `W:H`, either term whole or decimal, `resolution`, a size as the model names it, such as `2k`, blank for its own, one it doesn't list left out and reported, and `seed`: take N sends it plus N − 1, and a blank `seed` sends none. An editor adds [image slots](#numbered-slots) up to the model's limit. A model takes references as an unnamed list, so an `@image_N` in the prompt is sent as that image's place among the connected ones, in the model's own words for a reference where the host knows them and as `reference image 1` and on where it doesn't: an empty pin takes no place, and a mention of one fails the node. References past the number the model takes are left out and reported, and a mention of one of those fails the node. A prompt's own images are its first references, and the pins' are counted on after them, as on [`generateText`](#generatetext). Its result goes into the folder a wire into `folder` or else `outputFolderPath` names, a space folder or a library one. A result's filename is its `prefix`, then `_` and a digest of the resolved model ref, the prompt as sent, the references' bytes, the aspect ratio, any resolution and `seed`, then `_` and its take, a whole number of at least four digits, so a blank `prefix` leaves the `_` first. A take counts the generations of those exact inputs in the folder: the node keeps none, so each set of inputs, such as each item of a [For Each](protocol.md#for-each-zones), counts its own. A `prefix` is one file name, never a path, so one from a wire stays in the folder; characters a file name can't hold are repaired rather than refused, and a typed extension is dropped. A match is found by what ends its name, whatever comes before: `_`, the digest in any case, `_` and the take by its number. A file carries the prefix when its name begins as the prefix typed, each placeholder standing for any value, so a run on another day finds it whatever date it has; a `prefix` it doesn't carry gets a copy of it, still with no call. A run asks for a new take, one past the highest any result in the folder or job still running has for those inputs, read from the numbers ending their names, never from how many there are. A node a [Generate](protocol.md#run-result-reuse) holds asks for that highest instead, take 1 with none, and returns the file already there with no call, or waits on the job still making it. `path` is the result's path from the root, `/…`, or `lib:<id>/…` in a library, `file_name` its name without the extension, and `folder` the folder it went into, written the same way and ending in `/`. `details` is a record of the call: `model`, the reference of the model that made it; `take`; `seed`, the one sent, null with none; `aspect_ratio` and `resolution` as sent, each null when blank; `reused`, true when it was found and no call made; `cost` and `cost_unit`, the price the provider named, null when it named none; and `path`. A setting the provider changed or ignored is reported on the node, not failed. So is what a generation cost, when the provider names a price, and the host keeps it in its record of the run; a reused result cost nothing. A provider's image job is recorded and saved as a clip's is.

### `generateVideo`

**Generate Video (AI)**: a clip from a video model, saved into a folder.

- **Inputs:** `folder: text` (optional), `prompt: prompt`, `start_frame: image` (optional), `end_frame: image` (optional), `image_1`–`image_30: image` (optional), `video_1`–`video_10: video` (optional), `model: text` (video-model select widget), `aspect_ratio: text` (`"1:1"` in a new node, select widget: `16:9`, `9:16`, `1:1`, `4:3`, `3:4`, `21:9`), `resolution: text` (`"480p"` in a new node, select widget: `480p`, `720p`, `1080p`, `4K`), `duration: number` (`"3"` in a new node, select widget: `3`, `4`, `5`, `6`, `8`, `10`, `12`, `15`, `20`, `25`, `30`), `prefix: text` (text widget, `"{{$date:%y%m%d}}"` in a new node)
- **Outputs:** `path: text`, `file_name: text`, `details: object` (a record), `folder: text`
- **Config:** `outputFolderPath`, `imageSlots`, `videoSlots`, `removedFrames`, `modelSettings`
- **Capability:** generateVideo(`outputFolderPath`)

Uses `prompt` and the chosen model (defaulting to the host's video model). It accepts frames (`start_frame`, `end_frame`) or references. Images follow [Generate Image](#generateimage). Videos in the prompt precede wired [video slots](#numbered-slots) in `@video_N` order. Audio comes in `prompt` as `@audio_N`. The host reads audio and video under the Flow's grants, rejects changed digests and sends up to 256 MiB of clips in all. It takes an aspect ratio as [`generateImage`](#generateimage) takes one, `resolution`, the clip's short side as `720p`, `4K` or a frame size such as `1280x720`, and `duration`, whole seconds. An editor shows the frame pins the chosen model takes, less those `removedFrames` lists by frame, `start` or `end`, and always one with a wire. A node given both frames and references fails. A frame or reference the model has no place for, as the host's model support file says or, where it says nothing, the provider's catalog, is left out and reported, and stays out of the result's digest; a prompt naming a left-out reference fails the node before anything is sent. A setting the model changed or ignored is reported, not failed. The clip leaves by `path`, `file_name` and `folder`, written as `generateImage`'s are, and `details` as `generateImage`'s record, with `resolution` and `duration` as asked in place of `seed`, its cost the provider's quote. A result is found, named, copied and regenerated as `generateImage`'s is, its digest also taking the bytes of the frames sent, each clip's digest, the resolution, the duration and any model settings, and no seed: video models take none, so the take never reaches the model. A clip is a job that can outlast the request waiting on it, so a host records each job as it starts: a run whose inputs and take match a recorded job waits on it instead of starting another, and the host saves a stopped run's clip, after a restart too. What the provider quoted before the job is reported on the node as a quote, since the charge can differ. `modelSettings` holds the model's own settings by its catalog's names, each only while off its default; one the model doesn't take is left out and reported. A task `mode` left unset follows the inputs, and one they can't take fails the node.

## Image

### `loadImage`

**Load Image**: one raster image, or a canvas's flattened image.

- **Inputs:** `path: text` (optional)
- **Outputs:** `image: image`, `name: text`, `width: number`, `height: number`, `aspect_ratio: text`, `path: text`
- **Config:** `imagePath`, `optional`
- **Capability:** readFile(`imagePath`)

It reads a raster image, a PNG, JPEG, GIF, WebP or AVIF, or a [canvas](protocol.md#canvases) in the space as its flattened image, a PNG, asking for the scopes its layers read from (see [Capabilities and grants](protocol.md#capabilities-and-grants)). A vector image (SVG) is not one, and a stored or wired path naming it, a library's canvas, or anything else, fails the node before anything is asked. Also accepts an OS file pick or drop, which needs no capability and persists nothing; only a tree drag stores `imagePath`. `name` is the filename without extension; `width`/`height` are decoded from the bytes. `aspect_ratio` names their ratio long side first, flipped for a portrait image: one of 1:1, 5:4, 4:3, 3:2, 16:10, 16:9, 1.85:1, 2:1, 21:9 or 2.39:1 when within 1% of it, otherwise the long side over one to two decimals (`1.46:1`, `1:1.46`). Its stored or wired path may name a library's file as well as the space's, read under the same capability. A wire into `path` wins over a pick from the computer as it does over a stored path. With `optional` set and nothing picked it gives no outputs at all, rather than failing, so whatever it feeds goes without, as an unwired input would.

### `loadCanvas`

**Load Canvas**: a canvas's saved properties and flattened image with layers replaced for the run.

- **Inputs:** one per image or text layer of its canvas, each optional
- **Outputs:** `image: image`, `name: text`, `width: number`, `height: number`, `aspect_ratio: text`, `path: text`, `properties: object`
- **Config:** `canvasPath`, `layers`
- **Capability:** readFile(`canvasPath`)

Flattens the space [canvas](protocol.md#canvases) to a PNG. Wired values replace layer content for this run alone. The file never changes. `properties` holds the saved [metadata](protocol.md#metadata) by key, or `{}` if empty. A key without a value gives `""`, except `tags`, always a list. With no replacements, the picture, `name`, `width`, `height` and `aspect_ratio` match [Load Image](#loadimage).

Each image or text layer with a unique `data-id` gets a pin, top first, including layers in groups and in 3D. Its id joins the layer id, a dot and `image` or `text` (`l_e284c7d9.image`), so renaming a layer keeps its wires. Wired images use their native size with the layer's [scaling and placement](canvas.md#image-scaling-and-placement). All layer settings apply. A 3D layer keeps its snapshot unless replaced. A host unable to draw a visible replacement in 3D fails the node and names the layer. The node asks for the scopes of the images, masks, fonts and LUTs it draws from.

`layers` records each `{ id, name, kind }` at the last read so a run and an editor can type edges without reading the canvas. On refresh a missing layer stays while wired, marked `gone: true`. Its pin shows the layer's name and fails the run until disconnected. A wired id matching zero or multiple layers fails the node.

### `loadFolderImage`

**Load Folder Image**: a raster image, picked from a folder.

- **Outputs:** `image: image`, `name: text`, `width: number`, `height: number`, `aspect_ratio: text`, `path: text`
- **Config:** `folderPath`, `imagePath`
- **Capability:** readFile(`folderPath`)

Lists its folder's raster images non-recursively and reads the currently selected one, giving [`loadImage`](#loadimage)'s outputs. Its capability is the **folder**, so one grant covers every child, present or future, matched by address however either path is written. The child is stored as a drop of it would be.

### `saveImage`

**Save Image**: an image, saved as a file in a folder.

- **Inputs:** `folder: text` (optional), `image: image`, `name: text` (text widget, `"image"` in a new node)
- **Outputs:** `path: text`
- **Config:** `folderPath`, `format` (`png`, the default, `jpeg` or `webp`), `quality`, `ifNameTaken` (`increment`, the default, `overwrite`, `skip` or `error`)
- **Capability:** writeDocument(`folderPath`)

Saves its image at full size as the file `name` names in the folder `folderPath` or a wire names. The name, a missing folder and the grant follow [`writeFolderNote`](#writefoldernote)'s rules, and the extension is the `format`'s: `.png`, `.jpg` or `.webp`. `quality`, a whole number from 1 to 100 and 90 unless given, counts for the last two. Transparent areas turn white in a `jpeg`. `path` is the file, from the root. An image input that brings nothing saves nothing, which is reported.

`ifNameTaken` says what happens where the folder has that name. `increment` writes beside it, `image_001` after `image`: one past the highest number, of at most five digits, that an image of that name ends with there, whatever its type, so no gap is filled. `overwrite` replaces the file, which a host with a Trash moves there first, and fails the node where the picture was made from that file. `skip` keeps the file and gives its `path`. `error` fails the node, and a typed name is checked [before any node starts](protocol.md#run-order-and-failure). In a [For Each zone](protocol.md#for-each-zones) items save in their order, so the numbers follow the list. An editor's Save on the node is under [Run result reuse](protocol.md#run-result-reuse).

## Video

### `loadVideo`

**Load Video**: one video clip.

- **Inputs:** `path: text` (optional)
- **Outputs:** `video: video`, `name: text`, `width: number`, `height: number`, `aspect_ratio: text`, `duration: number`, `fps: number`, `path: text`
- **Config:** `videoPath`, `optional`
- **Capability:** readFile(`videoPath`)

It reads a clip, an MP4, M4V, MOV or WebM file, in the space or a library, stored or wired; a path naming anything else fails the node before anything is asked. It hands the clip on as a `video` value, by reference and never its bytes (see [Ports and types](#ports-and-types)). `name` is the filename without extension; `width`, `height`, `duration`, in seconds, and `fps`, a variable rate's average, come from the clip's header, each left out when the header doesn't give it, and `aspect_ratio` is written as [`loadImage`](#loadimage)'s. Only a tree drag stores `videoPath`, and nothing is picked from the computer: a clip goes on as a file the host can read. `optional` works as on [`loadImage`](#loadimage).

## Adjustments

`mediaKind` sets both `media` pins to `image` (default) or `video`. A wire at either pin can change the type of both if neither has another wire. A wire being replaced does not count.

Each node applies one [Canvas adjustment](canvas.md#color-adjustments). `adjust` uses the `data-adjust` format and defaults to the value in parentheses when blank. An unreadable, disabled or different adjustment fails the node. A neutral adjustment passes its input through. An empty wire gives no output.

An adjusted clip plays on the cards and can feed more adjustments. It cannot be saved, sent to a model or returned from a run.

Images render at full size as in Canvas, with one rounding per chain on save or return. Adjusted images leave a run as JPEG for JPEG originals, WebP for WebP or AVIF, otherwise PNG. A generated result's name uses the original and its adjustments, never the rendered pixels, so paid results can be reused.

### `brightnessContrast`

**Brightness/Contrast**: an image or video with its brightness and contrast changed.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`brightness(100%) contrast(100%)`)

### `hueSaturation`

**Hue/Saturation**: an image or video with its hue, saturation and lightness changed.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`hue-saturation(0 0 0)`)

### `grayscale`

**Grayscale**: an image or video in shades of gray.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`grayscale(100%)`)

### `sepia`

**Sepia**: an image or video in sepia tones.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`sepia(100%)`)

### `invert`

**Invert**: an image or video with its colors inverted.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`invert(100%)`)

### `levels`

**Levels**: an image or video with its black, gray and white points moved.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`levels(rgb(0 1 255 0 255))`)

### `curves`

**Curves**: an image or video with its tones moved along curves.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`curves(rgb(0 0, 255 255))`)

### `channelMixer`

**Channel Mixer**: an image or video with its red, green and blue mixed from one another.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`channel-mixer(r(100 0 0 0))`)

### `colorGrading`

**Color grading**: an image or video with color and brightness adjusted by tonal range.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`color-grading(neutral)`)

### `lut`

**LUT**: an image or video through a LUT file, or one of Pragma's own looks.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`lut()`), `lutPath`
- **Capability:** readFile(`lutPath`)

`lutPath` names a [LUT](protocol.md#luts) file in the space or a library and takes the place of `adjust`, which names a built-in look, as in `lut(panchromatic)`, or none. A file the host can't apply fails the node.

### `vignette`

**Vignette**: an image or video with its edges tinted in a chosen color.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`vignette(#000000 50 75 50)`)

### `film`

**Film**: an image or video with film's softness, grain, halation and bloom.

- **Inputs:** `media: image` (or [`video`](#adjustments))
- **Outputs:** `media: image` (or `video`)
- **Config:** `mediaKind`, `adjust` (`film(unbacked 35 softness(22) grain(42 1.1 38 22 47) halation(68 18 65 #ff4821) bloom(23 40 73))`)

## Editor

### `activeRow`

**Active Row**: starts a toolkit branch when the active Table row changes.

- **Outputs:** `row: object`, `path: text`
- **Capability:** readCurrentDocument, only while `row` is wired

The [toolkit](protocol.md#actions) binds the row in focus independently of any rows ticked for a [Button](#button). It gives the Table's path from the root and the row as [Load Table](#loadtablerows) reads it, keyed by column id with rooted `media` and `path` values. The row keeps its identity for [Update Row](#updaterow). A run without an active Table row fails.

### `button`

**Button**: where a toolkit click starts, in the document it was clicked in.

- **Outputs:** `selection: text`, `raw: text`, `selected_rows: object` (a list of rows), `path: text`
- **Config:** `requireSelection`
- **Capability:** readCurrentDocument, only while `selection`, `raw` or `selected_rows` is wired
- **Action:** each instance is a toolkit button (see [Actions](protocol.md#actions))

The Button runs first, then only the nodes it reaches and their dependencies. `selection`, `raw` and `path` follow [Current Document](#currentdocument). `selected_rows` gives the ticked rows in Table order as [Load Table](#loadtablerows) reads them. A click fails before asking for grants if no document is bound, no output is wired, `requireSelection` lacks selected text, or `selected_rows` is wired without ticked Table rows.

### `currentDocument`

**Current Document**: the document the run is bound to.

- **Outputs:** `title: text`, `properties: object`, `body: text`, `raw: text`, `path: text`, `selection: text`, `has_selection: boolean`
- **Config:** `requireSelection`
- **Capability:** readCurrentDocument

Gives [Load Note](#loadnote)'s four outputs for the [bound document](protocol.md#actions), its rooted `path`, the selected text (`""` if none) and whether any is selected. An unbound document or `requireSelection` without a selection fails before any grant request.

### `replaceSelection`

**Replace Selection**: a text, proposed in place of the selection.

- **Inputs:** `text: text` (optional), `options: object` (optional)

Proposes `text` over the [bound selection](protocol.md#actions). A nonempty list of texts in `options` takes precedence. The user steps through alternatives to accept one or reject all. Only acceptance writes, so no grant is needed. Wiring neither input fails.

### `selectItem`

**Select Item**: pauses the run for a choice and gives the selected list item.

- **Inputs:** `list: object`, `question: text` (text widget), `template: text` (text widget), `compare_to: text` (optional)
- **Outputs:** `item: object`, `selected: boolean`
- **Config:** `compareField`, `allowSkip`

Shows the choices in list order under `question`, defaulting to “Select an item”. `template` is Markdown with bold, italics, strikethrough, inline code, paragraphs, lists and dividers (`---` even directly below text). Links, embeds and HTML stay inactive.

A template fills `{{index}}` with the position from 1, `{{item}}` with a scalar item and `{{field}}` with a record's top-level field as [Get Field](#getfield) reads it. Unknown placeholders stay as written. Each label is filled once and values stay literal. An empty template shows each item whole, with lists and records as JSON.

When `compare_to` is nonblank after trimming, show word changes from each `compareField` placeholder's value to it. Use `item` for a scalar. An empty template compares whole items, in a list of scalars only. Exact matches, other fields and `{{index}}` show no changes.

Choosing gives the original item and `true`. A skip, offered when `allowSkip` is set, gives no `item` and `selected` of `false`. Nodes depending on `item` are skipped. An empty list skips without asking. Other input shapes fail. A [For Each](#foreach) asks in item order.

### `showResult`

**Show Result**: a text, shown where the run started.

- **Inputs:** `text: text` (optional), `options: object` (optional)
- **Outputs:** `text: text`

Shows `text` under the toolkit action or on the graph card. A nonempty list of texts in `options` takes precedence, one line each. The `text` output joins the lines with blank lines. No grant is needed. Wiring neither input fails.

### `openToSide`

**Open to the Side**: a file, opened beside the document the run is bound to.

- **Inputs:** `path: text` (optional)
- **Config:** `documentPath`

Opens a space file beside the [bound document](protocol.md#actions) or the graph without taking focus, bringing it forward there if already open. Uses [wired](protocol.md#wired-paths) `path` or `documentPath`. The Flow receives no file content and needs no grant. Without a user this does nothing. With a user but no path it fails.
