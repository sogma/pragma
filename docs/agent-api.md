# Agent API

Pragma serves its space to external callers over one loopback endpoint, in two encodings: **MCP** for agent harnesses — Claude Code, Claude Desktop, Cursor — and **plain REST** for everything else. Same listener, same tokens, same rules; Pragma implements the contract once and each caller brings its own UX.

## Posture

- **A separate listener.** Not a path on the server that serves the app. The app's `/api/*` is its own private wire contract, and a token honoured there would reach chat, sandbox execution, provider secrets, git and publishing — none of which "read-only" contains.
- **Loopback only, on every target**, including remote access, whose HTTPS proxy never reaches it. An agent must run on the same machine.
- **Off until switched on.** With the endpoint disabled Pragma opens no port an agent could reach.
- **Bearer tokens, never cookies.** The listener reads no session cookie, so the app's session cannot reach it and a token cannot reach the app.
- **Any browser `Origin` is refused**, and `Host` is checked against loopback when none is sent. A legitimate MCP client is not a web page; the check exists because DNS rebinding otherwise lets a malicious page reach a loopback server.
- **A request body over 4 MiB is refused** with a 413, on MCP and REST alike.
- **Never writes a Flow or Applet**, whatever the token's access. It reads and runs them, and never authors or alters executable code: a human approving what such a document may do sees what it asks for, not what changed, so an edit an agent made would ride that approval — and with unattended runs, an agent that could edit a flow could also start it.

It is not a boundary against someone with access to the machine: a token's hash and the space sit on the same disk, under the same user.

## Turning it on

Settings → API Access:

1. **Enable access.** The endpoint starts at once; no restart.
2. **Create a token.** It is shown once — only its hash is stored, so there is no second chance to read it. Name it for the client that will hold it, so revoking later is unambiguous.
3. **Leave Read-only on** when you create it, unless you have reason not to. A token's access is decided then and never widened afterwards: nothing elsewhere can change what an existing token may do, so what you granted is what it keeps until you revoke it.

A token is bound to one space, by its registry id. Relocating that space keeps its tokens working; a token minted for another space is refused even while Pragma is serving it.

## Connecting a client

The endpoint speaks MCP over Streamable HTTP at `/mcp`, on the port shown in the panel (4319 unless changed).

```bash
claude mcp add --transport http pragma http://127.0.0.1:4319/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

For a client configured by file — Claude Desktop, Cursor — the equivalent entry:

```json
{
  "mcpServers": {
    "pragma": {
      "type": "http",
      "url": "http://127.0.0.1:4319/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

## REST

MCP is for agent harnesses. A caller that is not one — a script, a workflow tool, anything with a plain HTTP client — reaches the same space through ordinary JSON on the same port, with the same token and the same rules.

| | |
|---|---|
| `GET /space` | Name, how many files are visible, what this token may do, and each context's property types |
| `GET /files` | Every visible file, as space-relative paths; `?folder=` for one folder's |
| `GET /files/<path>` | One file's text; `?section=` for one section of a note, by its heading |
| `GET /links/<path>` | Outgoing links and backlinks for a visible file |
| `GET /search?q=…` | Lines matching a string |
| `POST /search/passages` | Ranked passages from Markdown notes, given a JSON body such as `{"query":"how the clock works","folder":"research"}` |
| `GET /runnable` | The flows this token could run, with their inputs and outputs |
| `GET /generations` | The generation log's recent Flow runs, newest first; `?flow=`, `?node=`, `?failed=true`, `?limit=` (5 unless given, at most 50) |
| `GET /spec` | The sections of Pragma's spec, and its node categories |
| `GET /spec/<section>` | One section of it, by heading anchor |
| `POST /files/<path>/run` | Run a runnable document, returning its results |
| `POST /files/<path>/inspect` | Check a flow without running it: its problems, and what a run of it would meet |

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:4319/files/README.md
```

A Flow runs at its own file path. **Running a Flow** can spend model budget and change the space, so `/run` refuses a read-only token. A read-only token can use every `GET`, `/search/passages` and `/inspect`. If an existing document cannot run, the endpoint returns a 400 naming the problem.

A flow also has to be **allowed to run unattended** — Allow in that flow's Permissions, in the editor — or `/run` refuses it with a 403. That leave is per flow, lasts the number of days picked when allowing it or until revoked, and is withdrawn by any change to what the flow does. After its last day `/run` refuses the flow the same way, naming that day. A run stops after five minutes, or as soon as its caller disconnects or cancels; nodes still running then fail naming why. A flow runs once at a time: a second run while one is going is a 409.

A run takes its flow's exposed inputs as an optional JSON body, applied to that run only and never saved. Names come from `/runnable`; an input the flow does not expose is a 400.

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -d '{"inputs": {"join-1.text_1": "hello"}}' \
  http://127.0.0.1:4319/files/greet.flow.html/run
```

`/inspect` takes the same body and runs nothing: see **Inspecting a flow**, under Tools.

## Tools

The MCP encoding of the same surface. Every tool reads except `run_flow`, which is offered only to a token that may write.

| Tool | What it returns |
|---|---|
| `describe_space` | The space's name, how many files are visible, whether this token may write, and each context's property types |
| `list_space_files` | Every visible file, as space-relative paths, or one folder's |
| `search_space_files` | Lines matching a string, across visible documents |
| `search_space_passages` | The best matching section per Markdown note, ranked by shared words, and possible references |
| `read_space_file` | One file's text, by space-relative path, or one section of a note by its heading |
| `list_space_file_links` | Outgoing links and backlinks for a visible file |
| `list_runnable_flows` | The flows allowed to run unattended, with their inputs and outputs |
| `read_generations` | The generation log's recent Flow runs, as text, for one Flow or node, or only those that failed |
| `read_pragma_spec` | One section of Pragma's spec, by heading anchor |
| `inspect_flow` | Checks one without running it: its problems, whether given inputs would be taken, and what a run would still be checked for |
| `run_flow` | Runs one, with optional inputs, returning its outputs; image outputs come back as images |

**Visibility** is the same across tools. Listings, searches and reads exclude dot-prefixed entries such as `.trash/` and `.git/`, Markdown files with invalid frontmatter, and documents marked `visibility: private` in Markdown frontmatter or [HTML metadata](protocol.md#metadata). Naming an excluded file gives the same response as naming a missing file.

Raster images, audio, video, PDFs and LUTs appear in listings and cannot be read as text. A note's section is named by its heading or that heading's anchor and comes with its subsections.

**Links** count only visible files. Outgoing links follow a note's links to notes and screenplays or a screenplay's [world names](protocol.md#world-names). Backlinks include notes that embed the requested file, such as an image or canvas.

**Exact search** returns up to 50 matches. A `tag:name` term keeps the documents carrying that tag or one nested under it. A query of tags alone returns where each document writes them, a tag among its properties as `{ "path", "tag" }` in place of a line. Files in a folder the space lists as presets, such as templates, are listed and read but never searched.

**Passage search** takes a nonempty `query` and an optional space-relative `folder`. It searches the whole space by default. Only eligible Markdown notes under the searched folder contribute to BM25 scores and possible references. Results include up to seven notes ranked by their best section and up to two more matching notes that appear to link to them. A paraphrase with no shared words can be missed.

REST returns the searched `folder` (empty for the whole space), `matches` and `references`. Each result gives the note's `path`, the section's starting `line` counting from one, an excerpt in `passage`, its `score` and, when available, the `heading` and `anchor`. A reference also gives the matched note's path in `linksTo`. The link can be elsewhere in the referring note. A malformed request returns 400 and an unavailable folder returns 404.

**The generation log** is what the space's Flows sent to their models and got back over the last 7 days, kept on this machine and never in the space: each run's start and end, each call's prompt, values, settings, files sent, reply or files made, errors, cost and time, and the files the run read. A Flow's runs are listed only where the Flow is visible, and a run that read a file this token can't see, or a call that sent one, comes without its prompts and replies. Keys and tokens in a provider's error are taken out before a line is kept. The assistant's own calls are not served here. The log is turned off with Log generations in Settings → AI Models: while it is off nothing is kept, the tool says so, `GET /generations` answers `keeping: false`, and nothing kept before is served.

**Inspecting a flow** reads it as a run would and runs nothing: no node starts, nothing is spent or written, no run is logged and no permission is asked for, so any token may inspect a visible flow, allowed to run unattended or not. The answer is the same in both encodings:

- `nodes`, and the flow's `inputs` and `outputs` as `/runnable` lists them. An empty flow answers `nodes: 0` and no problems.
- `problems`, each with a `code`, the `node`, `wire`, `pin` or `field` it is on, and a `message`. `appliesToRun` is false where a run leaves the node out because a node before it is disabled. A flow with problems still runs: a run fails only the nodes they stop, and what those feed.
- `run`: an `inputError` where a run would refuse the inputs given, whether the flow may run `unattended`, and each permission it asks for under `capabilities`, with whether it is `granted`. A run checks these again as it goes, with what only arrives on its wires: values, and paths a wire brings.
- `run.needsUser` pairs each `node` with its `need`. A `pickedImage` is an image picked on the computer, `document` is the toolkit's bound document or Table, `choice` is a response to [Select Item](flow.md#selectitem) and `window` is a Pragma window to call an [Applet](protocol.md#applet-nodes) with inputs and outputs. A run through this API cannot supply these and fails the affected nodes and their dependents.

A file that isn't read as a Flow answers its `path` and one problem, `unreadable`. Codes keep their names: `unknownType`, `missingInput`, `missingOutput`, `missingNode`, `typeMismatch`, `zone`, `loop` and `setting`, a setting the node can't read, are what a run fails a node for; `duplicateId`, `twoWires`, `unknownKey`, `unknownField`, `checkbox` and `integer` are what only a file written as text holds.

**The spec** includes the [protocol](protocol.md), [Flow reference](flow.md) and [Canvas reference](canvas.md) shipped with Pragma. Every token reads the same installed files. Request a section by its heading anchor or a [built-in node](flow.md#built-in-flow-nodes) by its type id. For example, `GET /spec/flow-storage` describes the graph format and `GET /spec/joinText` describes one node. A section includes all its subsections, so `GET /spec/canvas-layers` returns the entire layer contract. For just [layer masks](canvas.md#layer-masks), call `read_pragma_spec` with `{"section":"layer-masks"}`.

## Revoking

Settings → API Access → Revoke, on the token's row. It stops working at once, and no other token is affected — which is the reason tokens are separate records rather than one shared key.
