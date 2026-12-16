# Flow conformance vectors

Cases a Flow runner can be checked against. Each gives a Flow, what the run is for, how the host answers the run's calls, and what the run must end with. The rules they check are the [Execution](../../docs/protocol.md#execution) section of Pragma's spec; where a case and the spec disagree, the spec wins and the case is wrong.

`index.json` lists the cases in the order to read them, with the vectors' `version` and the Flow format version (`flowFormat`) every case's graph is written in. A new case raises the version's minor number; a change to what a case expects, or to this format, raises its major.

These files are dedicated to the public domain under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).

## A case

| Key | What it holds |
|---|---|
| `description` | The rule the case checks, in a sentence. |
| `nodeTypes` | Every node type the graph names that a host is expected to have. A type the graph names but this list leaves out is one the case means no host to have. A host lacking a listed type can't take the case yet. |
| `graph` | The graph, as a Flow file's graph block holds it. |
| `run` | What the run is for: `{ "target": "all" }` runs every node, with `given` holding outputs, by node id and port, that the run takes instead of running those nodes; `{ "target": "node", "node": id }` is that node's Generate; `{ "target": "button", "button": id }` is that Button's click. |
| `host` | How the host answers. Absent, it has no files and no user is present. |
| `expect` | What the run must end with. |

### The host

- `user`: whether a user is present. Only then is a zone's ask asked.
- `document`: the document a Button is clicked in, as `{ "path", "content", "selection" }`.
- `files`: each text file's content by its path in the space. A `.table.html` is a Table file. A read of a path not listed fails the reading node.
- `images`: each image file by its path, as an image id.
- `replies.generateText`: replies as `{ "prompt", "text" }`. A generation takes the first whose `prompt` is its own, or that names none; with none, it replies `made <prompt>`.
- `replies.generateImage`: `{ "prompt", "found" }`. A generation whose reply says `found` found its own earlier result rather than making one. Either way its image is the id `image of <prompt>` and its file is `renders/<prompt>.png`.
- `replies.ask`: a zone's asks' answers in the order they are asked, `true` to go on. With none left, the answer is `true`.
- `memory`: what the host remembers of a node's last run, as `{ "node", "inputs", "outputs" }`. A node that may be answered from memory, receiving exactly those inputs, is answered with those outputs.

Every grant is held. The host holds each call until no other call can start, then answers every call it holds, the latest first. So a case sees which calls are in progress together, and that a result follows the rules' order rather than the order calls finish in.

### Calls

A host call is named by the capability it uses, as the spec lists them, with the fields that identify it:

| Call | Fields |
|---|---|
| `readFile` | `path`: the file's path in the space, however the run names it. |
| `writeDocument` | `path`, for a note's write or addition and a Table's rows alike. |
| `generateText` | `node` and `prompt`: the generating node and its prompt's text. |
| `generateImage` | `node` and `prompt`. |
| `ask` | `forEach`: the For Each whose zone asks. |

## What a run must end with

`expect.declined` is `true` when the target runs nothing: no node runs and no call is made. Otherwise:

- `nodes` gives each node's result by id, for every node with one and only those. A node the run leaves out because it is disabled, or that the target doesn't reach, has none. A node in a For Each's zone is given per item instead, unless the zone ran no item, as when it failed before its first. A result is one of:
  - `{ "outputs": { … } }`: the node finished. Only the ports listed are compared; an empty object compares none. `failedOutputs` lists ports it failed to give while giving the rest, such as an End's sum.
  - `{ "failed": reason }`: the node failed, for one of the reasons below.
  - `{ "skipped": id }`: the node was left out for the node named, and is not failed: a disabled node, a For Each whose run was stopped at its ask, or an End whose every item failed.
- `items` gives each For Each's items in list order, each the result of every node in its zone by id, or `null` for an item that never started.
- `calls` lists every call the run made, each matched by the fields it gives. `after` names calls that were answered before this one started: only those pairs the rules require, since ready nodes may run together. A call given no `after` may come at any time.
- `inFlight` gives, by call, the most calls of that kind a host may have in progress at once. Fewer is as good, one at a time included.

Messages are each host's own and never compared. A failure's reason is one of:

| Reason | The node |
|---|---|
| `upstream` | takes a wire from a node, or an output, that failed, or is in a zone whose For Each failed. |
| `unknownType` | is of a type the host lacks. |
| `missingInput` | has a wire into a pin it lacks. |
| `missingOutput` | has a wire from a pin its source node lacks. |
| `typeMismatch` | received a value of another type than its pin's. |
| `notAList` | is a For Each given something other than a list. |
| `loop` | never became runnable: it is in a loop or takes a wire from one. |
| `zone` | is a For Each or End whose zone is malformed. |
| `needsUser` | needs what only a user gives, such as a picked image or the document a Button is clicked in, and was given none. |
| `stopped` | was still to run, or running, when the run stopped; or, taking no wire from a failed node, was yet to start when another node of its item failed. |
| `node` | failed by its own rule, such as Number to Text given no number. |

A reason that shares its name with one of a Flow's problems is that problem as a run meets it, on each node the run fails for it: a loop's nodes and what they feed, or the node a wire from a missing pin goes into.

## Values

A value is written as an object with its port type:

| Type | Written as |
|---|---|
| `text`, `number`, `boolean` | `{ "type", "value" }` |
| `object` | `{ "type": "object", "value" }`, the value as JSON |
| `image` | `{ "type": "image", "image" }`, an image id the case's host gives |
| `prompt` | `{ "type": "prompt", "text", "images" }`, `images` being image ids |

Pragma's own runner is checked against every case.
