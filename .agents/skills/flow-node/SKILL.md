---
name: flow-node
description: Add, change, or review built-in Pragma Flow node types, their cards in the graph, App mode controls, and execution. Use for development in this repository. Skip when composing a .flow.html document from existing nodes.
---

# Build a Pragma Flow node

Start with the closest existing node. Look up its type in `docs/flow-nodes.md`
and compare its card and tests. Paths below start at the repository root.

## Choose how each value enters the node

| What the user can do | Registry pattern | Example |
| --- | --- | --- |
| Connect a wire only | Declare an input. Set `required: false` for an optional pin. | Join Text's `list` |
| Type or pick a value until a wire supplies it | Pair an input with an `inputWidgets` entry. | Resolve Path's `as_link` checkbox |
| Set an option on the node itself | Use `configFields`. Use `beside` for a checkbox tied to an output. | Current Document's `requireSelection` |
| Add and remove numbered rows | Declare a slot group with `withSlots`. Keep surviving pin ids stable. | Join Text's `text_1`, `text_2`, … |

Use short lowercase snake_case port ids. They double as labels. Give
independently exposable fields and outputs distinct ids because App mode
looks them up by id alone. Follow the compatibility rules in `AGENTS.md`
before changing persisted ids, keys or meanings.

List fields and custom settings in `configKeys`. Keep widget fallbacks in
`config[portId]` and out of that list. Checkbox widgets store `"true"` or
`"false"`. A missing value reads as unchecked.

## Choose when the node runs

Nodes that call a service (a model, a web API), modify a file or act on the
editor never run unprompted. They wait for Run.

Set `live: true` on a node that only computes or reads files. The editor
then refreshes it on an edit. When unsure, leave it out. A node that picks
at random keeps its pick on a refresh, and only Run picks again.

## Fit the existing card

- Let `web/flow/nodeCard.ts` and `web/flow/appMode.ts` render the metadata
  first. Keep inputs on the left, outputs on the right and inline controls
  beside their pins. Add a port description only when the name leaves
  room for mistakes. Show it on the label and field, leaving the dot for
  values or the name of an unlabeled pin.
- For custom UI follow the [UI controls skill](../ui-controls/SKILL.md).
  Start with the Flow pickers and steppers in `web/flow/controls.ts`.
  See `web/flow/loadClassCard.ts` for composing controls. Mark interactive
  areas `.nodrag`, persist edits through the card and notify the graph
  when layout changes so wires follow pins.
- Inherit spacing from `web/styles/flow/ports.css` and `web/styles/flow/config.css`.
  Use theme and port type colors. Map the type to an icon from
  `web/styles/icons.css` in `web/styles/flow/node-icons.css` so the add menu,
  card and App mode share one glyph.

## Keep the graph and execution in sync

- Register the definition in `src/protocol/flowNodes.ts` (`REGISTERED`) and
  its executor in `src/protocol/flowExecutors.ts` (`NODE_EXECUTORS`) under
  the same type id.
- When config changes which ports exist or their types, use `portsFrom`.
- Use `resolveTextInput` and `resolveBooleanInput` for the corresponding
  widgets. A wired empty string or `false` wins over a stored fallback.
  Distinguish new-node defaults in `web/flow/newNodes.ts` from what a run
  reads when a key is absent.
- Keep host operations in the execution context. For file reads follow
  `loadNote` through the drop target, `withPathInput`, capability check and
  sandbox read. Declare configured path access with `capabilityFor`.
  Request the grant for a wired path at run time.

## Declare repeated rows once

- In `src/protocol/flowNodes.ts`, put the group where its first pin goes
  in the definition's `inputs` or `outputs` and wrap it with `withSlots`.
  Follow Join Text for widget inputs, Get Field for outputs and For Each
  End for paired pins. The helper generates ports, widgets, config keys
  and `slotGroups`. The card and proposal checker discover groups there.
- Reuse a group kind from `src/protocol/flowSlots.ts`. Use its accessors
  for ids and keys in the executor and controls. If a new kind needs its
  own presentation, add it to the card's group rendering. Keep labels,
  menus and layout on the card.
- Use `activeSlots` when the run depends on which rows are present and
  `graphSlots` when the edges are available. The list preserves explicit
  empty rows and gaps. A value, exposure or wire can activate an unlisted
  row. See [numbered slots](../../../docs/flow-nodes.md#numbered-slots).

## Verify the change

1. For UI changes, open a disposable Flow in a browser. Compare the node
   with its sibling at default width and after resizing. Check alignment, clipping,
   focus and contrast in light and dark themes. Drag-select text without
   moving the card. Wire and disconnect a field to verify its saved value
   returns. Check that wires follow collapsed cards, locked controls resist
   edits and exposed fields still work in App mode after reopening.
2. For repeated rows, distinguish hiding from removal. Keep wired pins
   visible when hiding unused pins. Test that removing a slot clears its
   wires, stored value and exposure without disturbing neighbors.
3. For contract changes, update `docs/flow-nodes.md` in the registry's
   category. Match the label, description, ports, config and capabilities.
   Check examples in `templates/space/`.

### While iterating

Test the changed behavior and failure cases. Start with the relevant
suites below and include the checks for each affected surface.

```sh
npm run test:unit -- \
  test/protocol/flowNodes.test.ts \
  test/protocol/flowExecutors.test.ts \
  test/protocol/flowNodeDocs.test.ts \
  test/web/flow/nodeCard.test.ts \
  test/web/flow/nodeGlyphs.test.ts \
  test/web/flow/appMode.test.ts
```

- **Repeated rows** — Exercise the same sparse node in the card,
  executor and `test/server/checkProposal.test.ts`. Include a populated
  slot without a wire or list entry, an empty gap, an exposed pin and a
  wired pin. Cover both sides of paired pins. Check the group against the
  registry assertions in `test/protocol/flowNodes.test.ts`.
- **Wired paths** — `test/protocol/flowWiredPaths.test.ts` lists every
  `pathInput` in registry order. Update the expected pins when they change
  and cover an empty wire and a denied grant.
- **Card UI** — Run `test/web/ratchet.test.ts` for design tokens, icons,
  tooltip rules and the 400-line stylesheet limit. Split at a component
  boundary and import the new sheet in `web/style.css` if needed.

### Before finishing

Run the full unit suite without file filters, after the static checks.

```sh
npm run lint
npm run check:docs
npm run typecheck
npm run test:unit
```
