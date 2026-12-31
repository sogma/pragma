<img src="web/public/images/logo.svg" alt="Pragma" width="240">

Pragma is an open protocol and an open-source, local-first editor for AI-assisted work in a space you own. A space is a folder that keeps your writing, data, workflows, and sandboxed applications together as plain Markdown and HTML files, so there's no lock-in.

We call Pragma a *creative operating environment* because you can shape the tools alongside the work: in a node graph, by chatting with the assistant, or in code. When a line of dialogue falls flat, you can rewrite it yourself, build a tool that suggests alternatives, or ask an agent to run that tool on other scenes. You decide what runs and curate what comes back.

## What a space holds

| Kind | Extension | What it is |
|---|---|---|
| Text | `.md`, `.fountain` | Markdown notes and Fountain screenplays |
| Table | `.table.html` | Rows with typed columns, edited as a grid |
| Class | `.class.html` | Notes, screenplays, Tables, and media from chosen folders, selected by a filter and shown as rows |
| [Flow](docs/flow.md) | `.flow.html` | A visual workflow that can load documents or rows, transform text, and call models to generate text, images, or video |
| Applet | `.applet.html` | A small sandboxed app with its own interface |
| [Canvas](docs/canvas.md) | `.canvas.html` | A layered picture of images, text, shapes, gradients, 3D objects, and adjustments |

Classes connect documents to tools. A Class selects documents by folder, tag, or another value. Its linked Flows become buttons in each document's Tools tab. The [protocol](docs/protocol.md) specifies every format.

## What you can do

- **Build visual workflows.** Connect nodes in [Pragma Flow](docs/flow.md) to process Table rows, generate text, images, or video, and save results in your space. Expose selected fields as a form or run the same graph from the command line.
- **Edit photos and design covers.** [Pragma Canvas](docs/canvas.md) combines layer masks, blend modes, brushes, editable type, and vector shapes. Adjust color with Levels, Curves, or a LUT. Embed the picture in a note or use a Flow to try a different title or image without changing the file. Canvas composites at 32-bit floating-point precision for export, including 16-bit PNG and 16- or 32-bit OpenEXR.
- **You decide what runs.** Flows ask before reading files, writing files, or calling models. Applets touch nothing on their own: what reaches one comes through a Flow. Permissions are revocable, and changing a Flow's behavior or the code of an Applet it uses withdraws them. Unattended runs require a permission of their own, and permissions stay with the host that granted them.
- **Build a tool your agent can run.** The same Flow can be a button beside your draft or a tool you hand to an agent. Claude Code, Cursor, or another MCP client can search and read the space as a knowledge base and run the Flows you approve. Pragma's [MCP server](docs/agent-api.md) is loopback-only and token-gated, and stays off until you enable it in Settings → API Access.
- **Bring your own models.** Use hosted models through your own account, or run them on your own computer.
- **Work across your space.** Write in two side-by-side editor groups, follow wikilinks, browse folders as galleries, and view images, video, and PDFs. Jump with Quick Open (`Mod+P`) or the command palette (`Mod+Shift+P`).
- **Work with an assistant.** Chat about what is on screen. By default, edits and new documents wait for your approval. Editing mode applies them immediately with Undo; Viewing mode changes nothing.
- **Keep work in git.** Commit, pull, and push a space that is already a git repository.
- **Publish your writing.** Turn a folder of Markdown notes into a website through a service implementing the Sogma CMS API. See [publishing](docs/publishing.md).

## For teams

Pragma lets a team standardize how its work gets done. Flows, Classes, and Tables are files, so the team reviews and versions its workflows in git, and every document a Class selects gets the same tools. Permissions stay on each computer: when a teammate's change alters what a Flow does, the Flow asks again before it runs on yours. Work stays in your folders, and models run through your own accounts or on your own machines.

## Get started

> [!NOTE]
> Pragma is in beta. APIs, the protocol, and CLI commands can change between releases.

<!-- TODO(0.7.3): remove this section with the canvas-0.5 migration. -->
### Upgrading to 0.7.1 or 0.7.2

**Open each of your spaces once in 0.7.1 or 0.7.2.** Pragma migrates older canvases to the new file format and lists them in the Console. When History is on, it keeps the earlier versions for up to 7 days. Canvases in read-only libraries and in the Trash aren't updated.

Once the migration succeeds, Pragma skips the scan on this machine. Older canvases added or restored afterward open read-only. Later releases open all canvases in the old format as read-only.

To leave older files unchanged in other spaces, turn off **Automatic file migration** in Settings → Advanced before opening those spaces.

### Upgrading from 0.6 to 0.7.0

**Before updating**, let pending chat images finish and save any images or conversation text you want to keep. Pragma 0.7.0 leaves earlier conversations and their files in `spaceStorage/<id>/chatSessions` under the [configuration directory](#configuration). They disappear from the Threads list. Pragma skips unfinished chat image jobs and leaves their records on disk. The provider may still charge for them.

**After updating**, review the assistant's access to each library and MCP server. Library access for the assistant resets to **None** and its MCP switches turn off. Reassign custom shortcuts for Toggle Right Sidebar, Applet Source mode, Reveal and library assistant access. History may show **Unknown** for earlier assistant edits.

**Check saved Flows before running them**, especially unattended ones.

- Load Class and Resolve References require text on filter pins. Insert **Number to Text** on numeric wires. A blank wired comparison fails the node.
- A wired prompt overrides the Prompt node's typed words. To keep the incoming media and supply different words, connect a Text node to `text`.
- Resolve References attaches media named by rooted paths in the text or template and uses a new default format for entities and variants. Check the prompt and attachments before generating.
- Join Text skips empty typed boxes. Empty wired values still take a place.

For developers, the built-in node versions and [Flow conformance vectors](conformance/flows/index.json) start at `1.0` again. Existing nodes keep their saved version labels.

### Desktop app

Download the Mac disk image, Windows installer, or Linux AppImage from the [latest release](https://github.com/sogma/pragma/releases/latest).

On Windows, right-click the installer and open **Properties → Digital Signatures** to check that the signer is SGM DevNet LLC before installing.

### From npm

Requires [Node.js 24+](https://nodejs.org).

```bash
npm install -g @sogma/pragma

# Start the editor, then open the address it prints. With no space
# yet, it asks you to create one or open a folder as one.
pragma start
```

`npm install -g @sogma/pragma@latest` updates it. To self-host it for other devices, behind an HTTPS proxy and a passphrase, see [deployment](docs/deployment.md).

### First steps

1. **Open the example.** The `projects/getting-started/` folder includes a Table, a Class, an Applet, a Canvas, three Flows and a sample scene. In the desktop app, create a space with example projects from **Manage Spaces…** in the space switcher.
2. **Set up a model for the examples.** Open Settings → AI Models and choose **Add provider**. Supply a key or sign in if prompted. Choose a **Default text model** at the top of the page.
3. **Try a tool.** Open `sample-scene.md`, select a sentence, and click **Tighten** or **Expand** in the Tools tab. Accept or reject the proposed rewrite over your text.

The [getting-started guide](bundled/space/projects/getting-started/README.md), the README in that project, walks through the rest.

**Chat with Claude Code, Codex or Antigravity.** Open Settings → AI Models → **Add provider** and select the app. If it’s missing, follow the installation guide on the computer running Pragma, then choose **Check again**. Choose **Connect**, review the permissions and sign in if prompted. The provider and your model choices are shared across spaces on this computer.

In another space, choose the model directly in chat or Generate Text. Pragma asks for permission before the first use of that app in the space. Under **AI Providers**, choose **Disconnect from this space** to revoke that permission or **Remove from all spaces** to forget the provider and its model choices everywhere on this computer.

Antigravity requires [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) with ACP support. Sign in with Google in your browser. All spaces on this computer share one Google sign-in in a private Pragma profile, separate from your terminal login. To switch accounts, open Antigravity in **AI Providers** in a connected space, choose **Remove from all spaces**, turn on **Also sign out of Antigravity**, then add it again.

If you set up ACP providers separately in each space, add each app once after updating Pragma and choose its models again. Each space asks for approval on first use. Pragma leaves the old settings and Antigravity profiles on disk without migrating them. Sign in to Google again for the new shared Antigravity profile.

Choose **Settings → AI Models → Default text model** to set one preference across spaces for new threads and Flows. For Claude Code, Codex or Antigravity, select an enabled model by name. A project’s chat choice or a model selected in a Flow takes precedence. Existing threads stay with their original provider type.

In the local editor, **Generate Text** can use Claude Code, Codex or Antigravity with a separate permission for each. Each call starts a fresh session without tools or chat history. Pragma uses a [custom Antigravity agent](https://antigravity.google/docs/subagents/) for this isolation.

Choose a built-in model for library threads, Generate Options, Generate Objects, wired context, explicit effort or unattended runs. Pragma asks you to choose a compatible model if the default cannot handle the request.

**Check token usage.** Built-in chat shows reported input and output tokens under each reply and totals them across the thread. Hover over the counts for cached input and reasoning details when available. Thread titles and next-prompt suggestions are separate calls in the generation log. A partial total includes only the counts Pragma received.

Built-in chat sends space rules and project context before the editor selection so providers can reuse that part of the prompt when you switch tabs or select different text. Pragma checks the files and permissions again on every turn.

For focused questions, chat can read a section by heading or just the lines around a match. Editing an existing file still requires a whole-file read, even if a requested range happens to cover every line.

When a large folder is open in either editor group, built-in chat sends a numbered preview. The assistant can request more entries in gallery order, which can add a model call. Pragma checks access again on each request.

When the assistant lists files in a space or library, it gets about 6,000 characters of entries at a time. For a full inventory, it can request up to 20,000 characters per page to reduce model calls. An explicitly attached folder includes up to 20,000 characters of entries with your message. The assistant can continue from the next entry in each case. Every page reflects the files visible at the time of the request.

If the assistant repeats a file read, search or listing during one reply, Pragma runs it again. For identical results, chat points the model to the earlier text starting at 256 characters for searches and 1,024 for reads and listings. Changed text still goes to the model in full.

For long web pages, chat limits the title sent to the model to 200 characters. The heading list accompanying an answer fits within 1,500 characters, with up to 50 headings of 120 characters each. The thread keeps the full title and saved page text.

Chat reuses a web page answer within the same thread when the query and saved page match exactly. A different query or a fresh download triggers a new analysis. In the history sent to the model, exact repeats of a web result point to its first occurrence. The saved thread keeps every result.

To save input tokens, built-in chat uses your request, recent conversation and open or attached files to decide when to include tools for Pragma file formats, generation history and image proposals. When the request is unclear, it includes all permitted built-in tools. The assistant can load omitted tools during the reply, which can add a model call.

Chat connects to enabled MCP servers each turn and lists permitted tool names. With more than two tools, it loads definitions on demand. Naming a server by ID or label in your message can save a model call. Chat includes the definitions up front when the servers you name offer up to ten permitted tools in total. Loading definitions runs no external actions.

When an MCP tool returns more than 20,000 characters of text or JSON, chat shows the model the beginning and end. During that reply the model can request passages from the local copy without repeating the external action. Each lookup can add a model call. Errors, mixed media and results arriving at the final step stay intact.

In long threads, built-in chat sends previews of older, longer replies and web results. It keeps your messages, at least the four most recent replies and all notes about your decisions in full. The assistant can search earlier replies for exact text or read a passage, which can add a model call. The saved conversation stays complete.

When the nearest project `README.md` exceeds 8,000 characters, chat includes its beginning and end with a short list of headings when available. The assistant can read a section or the complete file as needed. This limit leaves the instructions in `AGENTS.md` intact.

With a PDF in the active tab, you can ask built-in chat to summarize it or explain a specific page. Opening a PDF alone sends no text to the model. The assistant can read a page directly, search for exact text or request longer passages for a summary. PDFs up to 32 MB are supported. Image-only scans and files that require a password can’t be read.

Pragma keeps recently extracted PDF text in a limited memory cache for follow-up questions. Each read checks file access and whether the PDF has changed. The cache clears when the server stops.

To keep a copy of the text for later questions, attach the PDF to a message. Built-in chat sends up to 100,000 characters from each text upload or PDF with the message that attaches it. On follow-ups the assistant gets a reference and can request passages by heading, page, exact text or character range. Later edits to the PDF won’t change the attached copy.

To save a model call, name an earlier attachment, section or web result in your message, such as `brief.md`, `brief.md#budget` or `web result 2`. Chat includes the requested text up front when it fits within the length and token limits.

For Flows, turn on **Settings → Advanced → Show Console** to see token counts by generation and run. Totals include model calls made to search for context. For a final request with text alone, the Console also estimates how the input divides among instructions, prompt and context by their share of the text. The estimate never adds to the total.

When you send a message, Pragma shares the paths of readable documents and folders in the focused and adjacent panes, including a selected file. It can also share a short excerpt around selected text or details of a selected Flow node. The app can read the full document through Pragma’s tools.

To ask about a picture, paste or drag it into a Claude Code, Codex or Antigravity thread and type your question. Pragma keeps a copy with it and sends the image to the selected model. Use `@image_1`, `@image_2` and so on to refer to pictures in order. The model must accept images. You can attach up to 20 images per message, 20 MB each and 32 MB total (30 MB total for Antigravity).

An empty thread follows the focused tab’s project. If the active tab falls outside an existing thread’s folders, choose **New thread** above the composer to bring your draft and selected agent into that project.

Only connect apps you trust. They can run commands and change files directly, bypassing review. The first connection permanently enables the space's review sandbox for edits made through Pragma's tools. Earlier threads stay on disk and leave the thread list.

## Command line

Run each command as `pragma <command>`, or from a clone as `npm run pragma -- <command>` (see [From source](#from-source)).

| Command | What it does |
|---|---|
| `init [directory]` | Create a space with the example projects and add it to your spaces; defaults to the current directory |
| `space add <folder>` | Add an existing folder to your spaces without changing it |
| `space locate <id> <folder>` | Point a space at the folder it moved to, keeping its permissions and API tokens |
| `space list` | List known spaces with their ids and folders |
| `library add <folder>` | Offer a folder to every space's Add library menu, in the Libraries panel; `--label` names it |
| `library list` | List the folders the Add library menu offers, with the spaces that use each |
| `library remove <folder>` | Stop offering a folder you added; spaces that use it keep it |
| `start [spacePath]` | Start the editor on the space you last opened, or ask you to create or open one; `--external-url` enables access through an HTTPS proxy, behind a passphrase |
| `passphrase` | Save the passphrase for `start --external-url` |
| `run <flow>` | Run a `.flow.html` graph without the editor and print its results; `--json` prints the whole run |

## Configuration

Use Settings → AI Models to manage providers and Settings → Publishing to manage publishers. Pragma stores local agent settings separately from the global `config.json` that holds other providers, publishers and known spaces.

- Linux: `~/.config/pragma/config.json`, or under `$XDG_CONFIG_HOME` when set
- macOS: `~/Library/Application Support/pragma/config.json`
- Windows: `%APPDATA%\pragma\config.json`

`PRAGMA_CONFIG_DIR` changes the configuration directory. Canvas saves Personal Curves presets in `presets/curves.presets.json` under that directory, shared across spaces. Applying a preset copies its points into the canvas, so the file keeps its appearance on other computers.

Here is a minimal `config.json`.

```json
{
  "modelProviders": [{ "id": "anthropic", "kind": "anthropic", "textModels": ["claude-sonnet-5-5"] }]
}
```

`spacePath` is the space `start` opens when given no path. Pragma sets it to the space you opened last; a remote-access server serves only that one (see [deployment](docs/deployment.md)).

API keys stay outside this file. Settings stores them separately, encrypted with the OS keychain in the desktop app; desktop and command-line credentials are kept apart. Providers without a custom `baseURL` can also read their vendor's `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, or `AI_GATEWAY_API_KEY` from the environment when you leave the key blank.

Settings manages the other fields on every host:

- `modelProviders`: `{ id, kind, label?, baseURL?, textModels?, imageModels?, videoModels?, maxTokens? }`. `kind` is `anthropic`, `openai`, `google`, `vercel` (Vercel's AI Gateway) or `chatgpt`, which signs in instead of taking a key. A `baseURL` points an `openai` entry at any OpenAI-compatible endpoint, such as LM Studio, Ollama, OpenRouter or vLLM, and a local one may be keyless. `imageModels` and `videoModels` are the ones Generate Image and Generate Video offer. `maxTokens` sets a floor on each call's token budget, for verbose local reasoning models. None is built in, so an empty file offers no models.
- `defaultTextModel`, `defaultImageModel` and `defaultVideoModel` select the model for calls that name none. Use `<providerId>/<model>` or a bare text-model ID listed by exactly one provider. For local text generation, `/acp/claude-subscription/<id>`, `/acp/codex/<id>` and `/acp/antigravity/<id>` require an enabled model ID. Calls fail if their default is missing or unavailable.
- `defaultTextEffort`: `low`, `medium`, `high` or `xhigh`, the effort a call on the default text model runs at when it picks none, moved to the nearest level that model takes. Absent is the model's own.
- `promptSuggestions` enables **Suggest next prompt** in Settings → AI Models for the built-in assistant. It defaults to on. After a reply, one extra request to the chat model can suggest a follow-up using up to 2,800 characters from the last two exchanges. Long messages keep their beginning and end, with more room for the latest exchange. Press Tab or Right Arrow to edit the suggestion, or Escape to dismiss it.
- `mcpServers`: `{ id, label?, url, assistant?, flows? }`, each a Streamable HTTP endpoint reached with a bearer token, an OAuth sign-in or neither. `assistant` gives the assistant its tools; `flows` lets Pragma's own nodes use it, offered only for a server Pragma has an adapter for.
- `sharing`: `{ kind: "s3", endpoint, bucket, region?, accessKeyId }`, an S3-compatible bucket (Settings → Files → Sharing) that frames and references go through for a provider that takes them only as links. Each file is reached by a link that expires after a day and deleted when its job ends. Its secret access key rests with the API keys.
- `moveToTrash`: whether Delete moves files to the trash (Settings → Files). On when absent.
- `showAllFileTypes`: whether the space lists every file, to the assistant and agents too (Settings → Files). Off when absent.
- `migrateFiles` controls **Automatic file migration** in Settings → Advanced. It defaults to on. Pragma records completed migrations in `spaceStorage/<id>/migrations.json` under the configuration directory. When off, Pragma skips the completion check and file scan. Turn it back on and reopen the space to run pending migrations.
- `spaces` and `recentSpaceIds`: the registry of known spaces, `id → { path, label, trusted }`, which also records where each library a space declares sits on this machine, and the switcher's short list of ids.

Publish targets go in `publishers`, described in [publisher configuration](docs/publishing.md#publisher-configuration).

## Development

### From source

Requires [Node.js 24+](https://nodejs.org) and git.

```bash
git clone https://github.com/sogma/pragma.git
cd pragma
npm install

# Start the editor, then open the address it prints. With no space
# yet, it asks you to create one or open a folder as one.
npm run pragma -- start
```

`npm run pragma -- dev [spacePath]` starts the editor with hot reload, for work on Pragma itself. `npm run electron` builds and starts the desktop app from the same checkout.

## Documentation

Start with the [documentation index](docs/README.md) for formats, configuration, integrations, deployment, and architecture.

- [Protocol](docs/protocol.md) — document formats, capabilities, the `pragma` client, and Flow behavior.
- [Flow](docs/flow.md) — visual workflow automation, App mode, the `.flow.html` format, and the [node catalog](docs/flow.md#built-in-flow-nodes).
- [Canvas](docs/canvas.md) — image editing, compositing, export formats, and the editable `.canvas.html` format.
- [Agent API](docs/agent-api.md) — connecting MCP clients and controlling their access.

## Why Pragma

**Context is King. Patterns rule. First principles win.**

We want computers worthy of the human imagination. Every expansion of machine capability should bring a corresponding expansion of human agency. Write the sentence yourself. Shape the process that transforms a thousand sentences. Delegate the repetition. Step back into the work wherever judgment, curiosity, or taste demands it.

An interface should evolve with the task and the person, revealing useful controls while preserving the context that gives the work meaning. Creative work needs room for discovery and curation: put drafts beside each other, rearrange the pieces, keep one possibility alive while exploring another. People must be able to inspect, correct, interrupt, and direct the system throughout.

**An interface may change its shape. Its promises must remain legible.**

Pragma begins with a folder, called a *space*. Its documents and tools are material you can inspect, edit, share, and carry into another environment. An open [protocol](docs/protocol.md) defines their formats, how they compose, and what authority their actions require. It gives independent implementations a common foundation. A system that cannot safely interpret a document should protect it from destructive rewriting. The ambition is work that can survive changes in its tools.

That is what we mean by *AI-native*: models work inside the space, on documents you can read, through tools you can inspect, with permissions you grant.

Context gives intelligence something worth working on. Patterns turn discoveries into practices. First principles let us reshape the instruments themselves. Together, they point toward a future in which people author their working environments as readily as they author their work.

Bring the unfinished novel, the impossible question, the project that refuses to fit the form. Build the instruments it deserves.

**The future should have your fingerprints all over it.**

## Privacy

Pragma has no telemetry or analytics. It contacts other services in these cases:

- **Services you add.** Model providers, MCP servers, publishers and the git remote you sync with each need your own account or key, so you accept that service's terms before Pragma sends it anything, and those terms govern what it keeps.
- **Content you view.** Videos and images that a document embeds from the web load from the sites that host them.
- **Links you give the assistant.** When a message to the assistant holds a web link, Pragma downloads that page from its site, which sees the request as it would a browser's.
- **Updates.** The desktop app checks for updates at launch, unless you turn off Automatic updates.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

Copyright © 2026 SGM DevNet LLC and contributors. Pragma is licensed under the [GNU General Public License v3.0 or later](LICENSE); [COPYRIGHT](COPYRIGHT) has the full notice and the files under other licenses.
