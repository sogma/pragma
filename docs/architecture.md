# Architecture

Pragma is a TypeScript application built around a filesystem space. Its hosts share protocol rules and services. Git provides history and sync; the host owns identity, permissions, credentials and preferences.

This document defines implementation boundaries. Formats and capability contracts belong in the [protocol](protocol.md) and [Flow node catalog](flow-nodes.md).

- [Runtime and hosting](#runtime-and-hosting)
- [Module boundaries](#module-boundaries)
- [Space identity and state ownership](#space-identity-and-state-ownership)
- [Document writes and reference integrity](#document-writes-and-reference-integrity)
- [Workspace and UI ownership](#workspace-and-ui-ownership)
- [Flow execution](#flow-execution)
- [Agent integrations](#agent-integrations)
- [Model providers and configuration](#model-providers-and-configuration)
- [Privacy](#privacy)
- [Publishing](#publishing)
- [Visual system](#visual-system)
- [Compatibility](#compatibility)

## Runtime and hosting

The npm package requires Node.js 24+.

### One route layer, four hosts

HTTP hosts serve `src/server/routes.ts`, a Hono app against one space root. Routes construct responses, with one module per resource family. A route catches only the errors that have a status of its own; the app's one error handler answers everything else.

| Host | Runtime contract |
| --- | --- |
| Local (`pragma start`) | Built app over loopback HTTP, without login. Rejects a build older than its inputs. |
| Development (`pragma dev`) | Vite with HMR, loaded only for development and builds. Uses the local server's fixed port; an occupied port fails. |
| Desktop (Electron) | Production server over loopback, gated by a per-launch secret cookie. Space logic goes over HTTP, never direct IPC, except actions that need a native folder picker. A stable port preserves browser settings, with a free-port fallback. |
| Remote access | `pragma start --external-url` behind an HTTPS proxy, with passphrase authentication. One space, one shared git identity, no per-user accounts. See [deployment](deployment.md). |

Routes and the agent endpoint share one `ServedSpace`. Switching replaces routes without restarting the listener or changing the URL.

`pragma run <flow>` executes in process through the Flow access routes' capability checks. It consults existing grants and refuses missing ones; only a human looking at the Flow can create them.

### Request and content isolation

Authentication and same-origin checks precede Hono for every `/api/*` request. The `AuthCheck` interface is independent of routing.

- Hosts bind loopback and check `Host`, including for static assets. Only loopback names and the external URL's host are accepted; Origin/Host equality cannot prevent DNS rebinding.
- Only an external-URL host accepts API requests with proxy headers, preventing proxy exposure of unauthenticated local servers.
- Space bytes never execute on the app's origin. Raw-file responses use a sandbox CSP: no scripts, an opaque origin and no external loads.
- Scripted parsers run in opaque-origin frames without network access; the host supplies bytes and data files. No frame's own CSP stops it navigating, so the page's `frame-src` admits only the video embed's player; a new kind of embedded frame is added there.
- Media uses streaming raw-file routes with byte ranges, never text routes. SVG renders through image elements; pixel operations accept only raster images, except that a canvas's flattened image rasterizes its vector layers in the image processor, which loads nothing an SVG names. An image leaves for a model, an Applet, a run's caller or the publisher only as a JPEG, PNG, GIF or WebP: a raster image of another type is converted through the image processor first. PDF link messages may open only web or mail URLs in new windows.

### Desktop boundary

The preload bridge is the renderer's only connection to Electron's main process. Its windows display only the app's origin; external navigation and new windows use the system browser, except a Pragma link, which the main process takes as it takes one from the system. A Pragma link is untrusted input wherever it comes from: the protocol's one parser reads it, and it only opens what it names.

Opening a space file externally requires trust and a main-process check at handoff; executable types, platform executable extensions and executable files are refused. File-manager reveals remain unrestricted.

macOS menus come from the page's command registry; the main process draws them and returns command selections.

## Module boundaries

**Specialized features are modules.** Registries expose sidebar views, panes, inspector tabs, menus, formats and assistant context. The app works with optional features unregistered. Core may know their keys, but cannot branch on them, carry their wording or depend on their implementation.

Core owns shared file-kind rules; modules own feature behavior, styles and preferences; `src/protocol/` owns interoperable contracts.

**Environment-specific concerns go behind interfaces.** Where the engine touches the filesystem, git, provider auth or secret storage, prefer an interface with a default local implementation over a hardcoded integration, as `AuthCheck`, `ModelProvider` and `CredentialStore` are, and as every host-state store is. Image processing, web page conversion and PDF reading each go through an installed interface named for what Pragma needs; only the default implementations import an image, HTML or PDF library.

### Frontend layers

Data flows core → services → views; events notify views. Services own separate state slices accessed through their modules. **A view never imports another view.**

| Layer under `web/` | Dependencies | Responsibility |
| --- | --- | --- |
| `lib/` | None | Events, lifecycles, DOM helpers and shared controls. |
| `core/` | Library, protocol types | DOM-free API access, workspace state, tree queries and path resolution. |
| `services/` | Core | Registries, commands, settings, document models and dialogs. |
| `view/` | Services, core | DOM factories with injected dependencies. |
| `chart/` | Protocol | Chart rendering behind one library boundary. |
| `graph/` | Services, core, protocol | Inspector graph behind a three.js boundary, with layout in a worker. |
| `flow/` | Core, charts, protocol | Graph, App mode, browser execution environment and toolkit actions. |
| `formats/` | Services, core, top level | Registered formats: language, rendering, styles and preferences. |
| Top level | All layers | Bootstrap and composition across layers. |

**Imperative DOM, no framework.** DOM factories own listeners, subscriptions and children through a `DisposableStore`. CodeMirror and the Flow graph are wrapped, never re-rendered. Repeatable subtrees use classes, not ids. Document-dependent code takes a group or pane, never a global current document. Derived state, such as the open document's path or model, is read from its source, never stored beside it.

Surfaces reuse shared controls and value renderers, choosing semantic variants and adding layout only. Entry links carry `data-space-path` for previews and navigation. Hover hints use `data-tooltip`; `title` is reserved for a frame's accessible name.

Trees own rooted paths for rows, collapse state, drags and opens; callers never root them again. Only rows near the viewport are on the page, so whether an entry has a row is the tree's to answer, never the DOM's. Drags write and read entries through one shared path module, so a dragged entry is linked, never imported as a duplicate. String-addressed assets live in `web/public/`.

### Protocol, server and packaging

| Module | Responsibility |
| --- | --- |
| `src/protocol/` | Formats, types, path/scope rules, Flow execution, provider interfaces, publishing client and wire contracts. Client-facing parts are isomorphic. |
| `src/server/` | Routes, host adapters and services, with feature modules under `modules/`. |
| `src/config/` | Global configuration and credential storage. |
| `src/cli/` | Space initialization, serving and headless execution. |
| `templates/` | Space scaffold and built-in templates. |

**Each protocol rule has one implementation.** Browser and server share path, scope, matching and resolution rules.

The Canvas library (`src/protocol/canvasLibrary.ts`) prepares render plans without server or UI dependencies, and the host supplies authorized assets, fonts and a pixel renderer.

The Table library (`src/protocol/tableLibrary.ts`) prepares row and column indexes and applies changes without server or UI dependencies, while the host checks grants, locks files and saves changes.

The Class library (`src/protocol/classLibrary.ts`) prepares queries without server or UI dependencies, and the host supplies authorized, up-to-date records for each evaluation.

The Context library (`src/protocol/contextLibrary.ts`) resolves paths and applies budgets without server or UI dependencies, and the host checks grants and supplies fresh, privacy-filtered content.

Shipped content stays outside `src/`; packages include templates and both specs. Files shipped beside code resolve from the package root, never module-relative paths.

Ratchets enforce view-import, store-path and protocol-rule boundaries, icon rules, and ceilings on module size, bootstrap mutable state, literal styling and ID prefixes. Ceilings only decrease.

## Space identity and state ownership

### Identity belongs to the host

A space's opaque, immutable id lives in global config and keys permissions and API tokens. Labels and paths may change. No identity marker travels with the space for clones or archives to inherit.

The permanent `spaces` registry maps ids to paths, labels and trust. The capped `recentSpaceIds` list controls only the switcher; management enumerates the full registry.

Only a user's folder choice through Electron or local CLI commands can register a space. Remote access requires an existing entry. Moved folders remain unknown until deliberately repointed: a host that adopted unknown paths would turn a moved space into a new one, detaching its permissions and tokens.

For a missing folder, Electron and local servers may choose the most recent surviving registered space or first-run setup. Remote access and headless runs resolve only their configured space. Recovery never registers entries.

**Git runs only in a trusted space:** repository config can execute programs during status or fetch. The host registry records both trust and refusal; no git command runs without trust.

**A space's skills reach a model only in a trusted space:** a skill can steer the assistant as a repository's config can steer git.

### State follows its owner

| State | Owner and persistence contract |
| --- | --- |
| Portable content | Documents, templates and declarations in the space. `.pragma/` holds only app state every machine opening the space should share, such as bookmarks: never a permission, one machine's view or a cache. |
| Registry/configuration | Host config directory, overridable with `PRAGMA_CONFIG_DIR`. |
| Permissions | Host state keyed by space id, in its own file apart from configuration. |
| Library locations/access | Host registry; space `_libraries.json` names no folder or access. |
| Credentials/sign-ins | Dedicated host records, never config: OS-keychain-encrypted on desktop, owner-only plain files on CLI. Neither reads the other's. |
| Space layout | Host state keyed by space id: tabs, groups, modes, focus, folds and entry layouts. Unreadable layouts reset; absent groups open root `README.md`. |
| Browser preferences | Settings service or format module. Panel dimensions belong to the browser. |
| Document versions | Host history keyed by space id, unavailable to agent/assistant tools. |
| Assistant threads | Host state keyed by space id, one log each and the images made in it, never in the space. |
| Generations | Host state keyed by space id: one line per model call and the run or thread it came from, readable by assistant and agent tools, never read back to decide anything. |

Every host-state/cache store has an interface and default file implementation. Only its implementation names config/cache paths; human-edited `config.json` is the exception. Host state a space owns lives in that space's own host folder, so removing the space removes all of it.

Timed work runs as a scheduled task from the host's one list, never on a request path; every host process runs the list, so a task must be safe in two processes at once.

Unparseable registry or grants files are errors, never empty stores, since the next read-modify-write would make that emptiness permanent; only missing files mean first run. Writes replace atomically. A page's saves of one host-state value go one at a time, each carrying the value as it is sent, so the last save to land holds the latest value. Capability checks may deny all on unreadable grants, but recording a grant still refuses the file.

Credentials open only for their consumer and configured endpoint. Updates target the record read; unreadable records are preserved and reported, never treated as absent.

Library ids in `lib:<id>/…` are readable and immutable through renames or remounts. Access permission, not library status, determines editability.

### Derived data and unfinished work

Derived data is rebuildable host cache outside every root. The browser decodes thumbnails and waveforms; the server keys them by path and version, rejecting changed-source results.

Each root's index trusts content only while mtime, size and inode match. Root queries relist and check every file, or just Classes; others check one. Links resolve against that listing. A host with other storage installs its own index before anything asks.

Async jobs are recorded at submission and resume at startup without resubmission. Unless canceled, results save into the approved folder, or the thread that asked, even after the initiating run ends.

## Document writes and reference integrity

### One write doorway

Every create, upload, move, delete and save resolves a rooted path through one server doorway. Unknown roots or access other than `read-write` are refused. Space bookkeeping (folder order, sorts, publishing and link rewrites) rejects libraries regardless of permission.

**Every write reaches the views.** The doorway records what each request adds, removes or writes into, the response names it, and the page's views listing it re-read at once; a write no request of the page made, by an agent or another program, is left to the change feed.

No `/api/*` route accepts a filesystem path, since remote access serves these routes to other devices. Creation uses the configured base directory; switching requires registration. Arbitrary folder selection/relocation requires Electron's native picker or a library folder already located by that host. Path-free metadata changes use ordinary routes.

Trash stays in the entry's root. Other dot-prefixed writes are confined to server-selected space `.pragma/` paths and to skills under `.agents/skills/`. Delete requests carry the confirmed choice; changing a setting cannot convert trash into permanent deletion.

### Revisions and shared working copies

Reads return opaque byte-derived revisions; editor saves echo them. Mismatches return 409 without writing or merging; the user chooses a version. Writes on a human's grant or request remain unconditional. Editor-requested server writes return the next save's revision.

Open copies check revisions alongside tree versions. With no pending edit, changed files reload and deleted files clear their tabs; pending edits face save conflicts. Text reloads map selections, folds and history through the change; other panes remount.

Every server write to a space document preserves replaced text and the write source through `src/server/history.ts`. A save the user didn't type names its writer (the assistant, a Flow, a restore), so History never credits them with another's change. Class values edit row notes through shared models. Tag and bookmark changes apply one entry to the file as it stands; unparseable files are reported, never overwritten.

### Moves and references

A move repaths tabs and scans documents after renaming to rewrite references: reading the documents themselves, never the document index, resolving paths, excluding code and isolating unreadable-file failures. Responses identify changed paths to prevent stale-buffer overwrites; affected publications enter the publish queue. A bookmark follows its entry through a move or delete. A move back that passes a move's reported `wasAfter` and `rewrites` restores the folder's order and every rewritten path as written.

Rewrites are host-only, unavailable to Applets and Flows. Grant-bound Flow configuration and Applet manifests stay unchanged. Frontmatter rewrites cover only folder references in `AGENTS.md` `pragma:` blocks.

Preset files are not space content: they stay in path resolution, rewrites and agent listings; discovery surfaces omit them unless working among them.

Manual folder order is portable; gallery sorting is host layout until set as the folder default. Order switches retain the manual arrangement.

## Workspace and UI ownership

The header spans the rail, editor and both sidebars. Dialogs overlay the frame; login is separate. Registries supply views, panes and inspector tabs. The shell owns placement; contributions own content.

A list that belongs with the space's files, such as its trash, tags or presets, is a section in the Space tree's section stack; a sidebar view navigates the space or, below the rail line, an app's documents.

One or two editor groups each own their tabs, pane instances, chrome and viewing modes. Focus determines command targets, inspector content, toolkits and assistant context. A command reaches the palette only by contribution and runs there with no argument, acting on the focused group's active tab. An inspector tab hears each change of the focused tab and is told when it shows and hides, so one that draws continuously stops while hidden.

A tab's context is the scope its file sits in: its instructions and settings, its thread and that thread's model, its look, and anything new kept per place belong to that scope, never to a folder or a tab.

### Files and views

- Opens replace the focused group's current tab in place, with no preview tab; only an open of a surface a user returns to, such as "+", a new file, a version from History or Open in new tab, makes a new tab. A middle click or Mod+click on anything that opens a file makes a new tab, and Mod+Alt+click opens it in the other group, as Mod+Enter and Mod+Alt+Enter do from a list; where Mod+click selects, it still selects.
- A group has at most one tab per file; historical versions have separate identities. Renames repath tabs; the last group always retains a tab.
- An open may ask for a view, like an Applet's Source mode; a new view joins an open's options, never a new way to open.
- Document content, metadata and Undo are shared by path; selection, folds and scroll belong to each view.
- Panes that save their own whole-file copies may show a file in only one group. Running Applets save nothing and may appear in both.
- Editing and reading views of the same file synchronize by source line, never relative height. Views in the same mode scroll independently.
- Panes access chrome through their group; a pane's toolbar overflow menu never repeats a control the toolbar shows. Registered formats supply document language, rendering and formatting. Visual formatting preserves stored text; Source mode shows the file as written.
- A format marks each rendered block with the file line it starts on, which synced scrolling reads. Hidden syntax shows where the selection touches it, at Find matches and in proposals, in every format; formatting actions edit the text as written; a type with no format opens as plain text.
- Reading view locks editing. Tables separate value/row editing from schema design.
- Toolkits bind to their originating document and editor. Leaving the document stops the run; moving focus does not. Run-initiated opens use the other group without taking focus.

### Feedback and interaction

Unsupported content stays in the file and becomes a notice, never silently discarded. Notices replace their source's prior notices and feed the Console and every status bar for that file.

API failures carry server messages to the invoking surface. Controls clear outcomes on retry and reveal results. Errors repairable in Settings name and link the requirement. An action that reveals an item in an unexpected place flashes it, with the one shared mark. The Console records consequential work not otherwise shown; it is neither an error fallback nor app-readable state.

Every modal opens through the dialog service, which owns focus, scrims and stacking. Every popover opens through the shared flyout, which owns placement, dismissal and focus return and keeps one open at a time, besides one opened from inside it. A surface a user arranges by hand, such as App mode or a row's card, is built on the shared tile grid and its stylesheet, never on a grid of its own. Escape follows the shared control chain. Pane shortcuts and Undo require pane focus outside text fields. Menus restore focus on closing. A dialog asked from a pane's controls about what it shows opens over its group, as its permission dialogs do, one per surface; any other opens over the window. A default shortcut the browser keeps from the page, such as Mod+N, Mod+T or Mod+W, is bound in the desktop app alone.

## Flow execution

The Flow library is everything `src/protocol/flowLibrary.ts` reaches: parsing, analysis, preparation, execution and the built-in nodes. Neither its code nor its types reach the server, the UI, the DOM or a Node-only module. Disk, prompts, grants, model transport and image decoding stay with the host and arrive through the run context, including a `FlowAccess` for capabilities. New environmental needs extend that context. Analysis, preparation and the run read node types from the registry the analysis was given, never from the built-in table.

The port is transport, **not a permission boundary**. The server enforces grants; the graph prompts people. Headless callers use existing grants only.

Run memory belongs to the host, never the Flow file. The graph may provide per-Flow recall keyed by node inputs; headless execution provides none.

Run saves first. Every graph edit uses the pane's shared save path; dropping a node without Remove or Undo is refused and reported. Graph Undo tracks human actions in memory per Flow, excluding run outputs and Applet writes.

A standalone Applet runs HTML in an opaque-origin script sandbox with the `pragma` client. Its pane handles sizing, not capability requests, and refuses capability-declaring manifests before mounting. The assistant cannot replace running HTML; its source tab remains editable.

## Agent integrations

### Pragma as an MCP server

External harnesses use Pragma's MCP server to read the space and run permitted Flows. Pragma owns the [tool contract](agent-api.md); harnesses own interaction, models and billing.

### The embedded assistant

The assistant runs a bounded server-side tool loop through the provider interface. Context follows the visible pane. Non-document contexts omit document-scoped tools; the other group's file is named, never quoted automatically. Selections are hints in file coordinates. Image bytes from attachments and tools reach the model only for that turn, with text alone in history.

Threads belong to scopes. Outside its scope's folder, a thread's change waits for the user, in Editing too, unless the user has allowed that thread there; a library's Assistant level caps every thread. A thread may read what is on screen wherever it sits; being on screen never lets it change a file. Replies and proposals stay in their thread. Project context is the nearest ancestor `README.md`. Module context uses the privacy doorway and size limits; failed contributions are omitted. Every path the assistant is handed comes with the link the protocol's writer makes for it from the space root, so the model copies links rather than writing them; a new tool or context that names a file does the same.

The server's tool list enforces modes: Viewing excludes native proposals and permits only external tools claiming to be read-only; Suggesting offers proposals; Editing applies them on reply. An assistant change to its instructions, an `AGENTS.md` or a skill's files, named in any case, is always a proposal: Editing draws it for the user to accept, as Suggesting does.

**Proposals are not document text.** Autosave, publishing and readers see only accepted changes. Acceptance or Editing-mode application uses ordinary write paths and retains Undo. A pane that holds its file in memory, as a Flow's or Table's does, takes an applied proposal into its live state, as one Undo step if it has Undo, and saves it itself: nothing writes the file under it. Every write of a proposal carries the revision the model read, so a file changed since is never written over. A turn's proposals form one set: a path one of them names resolves to another before the space, and the set is written dependencies first. Proposals move with human edits; overlaps drop the affected proposal rather than overwrite the user's words. Each outcome is appended to the last assistant turn, so the model never proposes again against stale text.

The assistant cannot edit beneath a working copy in either group. Proposed Flows, Tables, Classes, Applets and canvases are validated before display, with new problems returned to the model. The host fills structural metadata by the panes' rules. Naming a path never grants access.

**Pragma downloads a page for the assistant only from the user's own links.** Pages come through one server step, and without asking only from a link written in the user's messages in the thread; a link the model builds or finds in a page, file or note is shown to the user to add. A new tool that reaches the web keeps this rule.

### The assistant as an MCP client

External MCP servers are separate from Pragma's own server. Off by default, they contribute namespaced tools and connect per turn. Unreachable servers are omitted with a prompt note. **External tools run outside native proposal acceptance**, subject to the turn's mode.

OAuth uses the user's browser and a temporary loopback listener, on desktop and development hosts only. Sign-in takes precedence over a key; saving a key signs out. Refreshes are serialized per server. Server URLs are immutable, and credentials serve only their bound URL.

## Model providers and configuration

Flow generation and the assistant share `ModelProvider`. Flow generation has one chokepoint; the assistant shares its resolver and owns its loop. Adapters translate provider-neutral text and image blocks.

Providers use AI SDK text, image and video interfaces; video separates submission from status. Models must be resolved provider instances: an SDK bare string could select its hosted gateway, which Pragma reaches only as a provider the user adds. A provider that takes media only as links gets each one through Sharing, as a link that expires; without Sharing set up, such a request fails before anything is sent.

Reference limits and vocabulary come from [model support data](model-support.md). Unsupported effort is rejected; a node's choice moves to the nearest supported level. Failures, including empty replies, preserve SDK error types.

Host configuration applies to browser and headless callers alike. The [README](../README.md#configuration) lists its fields.

- Providers declare ids, kinds, endpoints and separate text, image and video model lists. Kinds include Anthropic, OpenAI, Google, Vercel AI Gateway and ChatGPT sign-in. OpenAI-compatible endpoints use a base URL. None is built in.
- `<providerId>/<model>` is explicit; a bare text-model id must match one provider. Image/video references always name a provider or Flow-enabled MCP server, sharing one id namespace.
- Saved keys precede vendor environment variables, which apply only without a custom base URL. Missing required keys fail before requests; local OpenAI-compatible endpoints may be keyless.
- Default models, and the text default's effort, resolve server-side. Calls naming no model fail without a default.
- MCP configuration independently enables assistant tools and Flow adapters. Secrets remain server-side; Settings returns no keys or tokens. A rejected key changes no configuration.

A setting the host acts on is host configuration, such as whether Delete trashes and which files the space lists; any other preference is browser-local under `pragma:`, owned by the settings service or a format module.

## Privacy

`visibility` has three protocol values: `private`, `unlisted` and `public`. Only `private` is enforced, for Markdown, Tables, Classes, Flows and Canvases: a private file never leaves this machine for a remote model provider, whichever provider that is. Malformed Markdown frontmatter counts as private. The other values create no anonymous access or per-user permissions.

Private content is excluded from model-facing reads, search, ranking, selections, toolkit reads, granted Flow reads and publishing, even when open. Private document tools are omitted from the assistant. UI search includes private files.

Server model reads pass through one privacy doorway; tools share a reader presenting private or hidden paths as missing. Toolkit reads use an equivalent doorway over live editor state. Search and ranking skip private files rather than abort.

A user may run a private Flow from its graph or a toolkit, sending its prompts as part of that run. The assistant and agent API cannot list, read or run it.

Libraries carry no `visibility`. Space-wide search, ranking, agent, publishing and git surfaces must not consume them wholesale; the assistant reads or writes one as this host allows. Otherwise files leave only when named by a granted Flow read or a published embed.

The exclusion is about the network boundary, not AI as such. A local-only inference path may see private content only where a feature scopes it explicitly, never by loosening the definition. An MCP server the assistant calls is a network destination too: with a remote server configured, a local model does not keep data local.

## Publishing

[Publishing](publishing.md) defines sites, portable configuration and metadata. Every content-changing write performs queue and date bookkeeping through the shared save boundary. Only publish-result write-back is exempt. Deleting published content queues and attempts unpublishing.

Publishers have separate configuration and credentials. Publishing is a native host action with server-held tokens, never a document capability.

## Visual system

Colors, text sizes, radii and stacking order use shared tokens. Dark mode redefines them in one block, and a theme redefines only tokens, for light, dark or both; the two resolve before first paint. New surfaces add no color literals. Semantic levels and value types keep their colors across surfaces; type colors are not user data.

Three blues by role: `--color-accent`, per theme, marks selection and on-states, except a tree's open file and selected rows, in grey `--bg-selected`; `--color-primary` fills a toolbar action and, under Focus, the menu row under the pointer or keys, and `--color-badge` a count, both one value in both themes. A default button, the one main action of a dialog or form, wears the text colors inverted, never blue. A message takes its level's color: an error `--color-danger`, a warning `--color-warning`, a confirmation `--color-success`, a notice `--color-accent`.

Emphasis steps back in two levels, *muted* then *faint*; an accent's quieter form is its `-muted` token, and a pale wash behind content a *tint*, never muted. The logo palette, `--pragma-*`, clears 3:1 on each theme's background tokens and is read only by stylesheets, through aliases such as a sidebar view's `--view-<id>`, never by a document.

Styles use four cascade layers: `base`, `primitives`, `components`, `utilities`. Controls use primitive CSS classes; components express only differences. CodeMirror styles stay unlayered to override its runtime styles.

UI and document text sizes are independent. Prose shares a text-column width across editing and reading views, excluding insets. Screenplays use page zoom and character/line geometry. UI text does not select; content opts in, and single-token values select whole.

App icons are centralized monochrome SVG line art at stroke 1.5 in a 24-unit box, except vendor marks, designated Pragma marks and the few glyphs filled to stand out, such as the warning sign and a canvas. Entry icons share a primitive; surfaces control layout, not paint. These rules govern chrome, not document or Applet content.

## Compatibility

Except as noted in the README for the 0.7.0 upgrade, releases keep saved space and host data working and document any legacy reads or migrations. Only derived data and layouts may otherwise reset.

- **Fail loudly.** Unknown shapes produce an explicit error, never guessed values, dropped content or silent defaults.
- **Respect the switch.** A conversion that rewrites space files on its own runs only while the user's setting allows it.
- **Delete completely.** Removing a compatibility path also removes its fields, tests and documentation in the same change.
