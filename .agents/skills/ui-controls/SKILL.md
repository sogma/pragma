---
name: ui-controls
description: Build or review controls in Pragma's editor UI. Use when adding or changing buttons, toggles, fields, pickers, menus, dialogs, or their styling in web/. Find existing controls and keep interaction, accessibility, and appearance consistent across surfaces.
---

# Reuse Pragma UI controls

## Find the existing control

1. Identify the closest existing interaction. Search by visible label,
   accessible name or CSS class. Follow the caller to its factory, stylesheet
   and tests. When examples disagree, check the shared control against
   [Frontend layers](../../../docs/architecture.md#frontend-layers),
   [Feedback and interaction](../../../docs/architecture.md#feedback-and-interaction)
   and [Visual system](../../../docs/architecture.md#visual-system).
   A local override may be specific to one view.
2. Look for a complete control before assembling parts. For example, a model
   picker uses `web/lib/modelPicker.ts`, which already handles provider marks,
   grouping and search.
3. Check other callers before changing a shared default. This search traces
   the Editing toggle through the toolbar, row card, shared styles and tests.

```sh
rg -n '"Editing"|createReadingToggle|icon-toggle' web test/web
```

| What differs | Where the difference belongs |
| --- | --- |
| Label, value, action or supported state | Pass data and callbacks to the existing control. |
| Placement, spacing or available width | Add a layout class on the surface. Keep the shared control classes. |
| Behavior or appearance that should match across callers | Extend the shared factory or primitive once. Use a semantic option when existing callers need different behavior. |
| A genuinely different interaction | Compose existing parts. Keep feature logic with its owner and extract shared behavior when the same need recurs. |

If another view needs the same local control, extract the common part into
`web/lib/` and pass in dependencies. Views never import each other. When
adding a variant, explain which behavior the shared control lacks.
Leave unrelated callers alone.

Give each component a descriptive base class and each variant a short
modifier named for its purpose, as in `class="btn large primary"`. Scope
modifiers to the component in CSS and DOM queries, as in `.btn.large`.
Keep child names descriptive (`.btn-icon-glyph`) and preserve third-party
class names. Check selectors built in code as well as literal class names.

## Choose by behavior

Paths start at the repository root. See `web/styles/controls.css` for variants.

| Need | Start here |
| --- | --- |
| Labeled action | Use `.btn` for a normal button and `.btn.primary` for the default form or dialog action. A labeled primary toolbar action combines `.toolbar-action` for layout with `.primary-fill` for color. |
| Button that makes an entry | Use `createButton` in `web/lib/dom.ts`, which leads with the entry's icon. For a surface that draws no entry to type the name on, hand the tree's create command `spaceTop(…)`, which asks in a dialog. |
| Path of a file or folder | Use `createPathLabel` in `web/lib/pathLabel.ts`, which fits the path to its room. In a list, where the end of the path tells rows apart, pass `folds: "start"`. For a line of a row whose tooltip has the whole path, add `standalone` and `quiet`. |
| Icon action or pressed tool | Use `iconButton` in `web/lib/dom.ts` or `columnButton` in `web/lib/toolbarColumn.ts` for toolbar columns. For toggles add `.icon-toggle`, for one of a set or a toggle in a toolbar column `.icon-choice`, and update `aria-pressed` from state. |
| On/off setting | Use `toggleSettingRow` or `bindToggle` in `web/lib/toggleRow.ts`. For a standalone switch use `createSwitch`. A labeled native checkbox can use `.toggle-switch`. |
| Mutually exclusive choices | Use `web/lib/segmented.ts` for visible segments and `web/lib/picker.ts` for a dropdown. |
| Text or typed values | Use `.form-input` for ordinary fields and `.form-input.quiet` for dense rows. For Table and Class cells use `web/lib/fieldValue.ts` for both editing and display. |
| Number | Use `web/lib/numberBox.ts` for a draggable label or `web/lib/sliderRow.ts` for a visible track. |
| Menu, popover or modal | Pass menu items to the context menu service in `web/services/menus.ts`. Use `openFlyout` in `web/lib/flyout.ts` for anchored content and the dialog service in `web/services/dialog.ts` for modals. |

## Preserve shared behavior

- For fixed choices, call `wireChoicePicker` once on a button styled for
  its surface. For a custom list, use `createPickerButton` with
  `togglePickerMenu`. Combining the two initializers installs arrow-key
  handlers twice.
- Follow the blend picker in `web/view/panes/canvasPane.ts`. The button
  uses `.form-input.settings-select`. Reflect saved state with `picker.show`,
  draw temporary choices with `preview.show`, restore the saved view in
  `preview.end` and save only in `pick`.
- Keep an icon toggle's accessible name stable. The tooltip defaults to the
  icon button's name. Use `data-tooltip` for extra information such as the
  next action, and omit `title`. See `web/lib/readingToggle.ts`.
- Let shared services handle Escape and focus return. Use the owning view's
  `DisposableStore` for listeners, subscriptions and child controls.
- Check the layers in `web/style.css`. Component rules outrank primitive
  states. Setting a field's border locally can hide its focus state, and
  styling every button inside a panel can flatten its switches. Reuse
  colors from `web/styles/tokens.css`, sizes and radii from
  `web/styles/scale.css` and glyphs from `web/styles/icons.css`.

## Field focus

- Put `.form-input` on the element that draws the field, including inline
  rename inputs and picker buttons. For a compound field, put it on the
  wrapper once and keep the inner input bare. `web/styles/controls.css` uses
  `:focus-within` so the whole field lights up. A form such as the chat
  composer lights only for its textarea, even when nested. Its buttons
  keep their own focus indicators.
- Let the primitive draw the blue border, tinted background and glow.
  Keep the field's corner radius unchanged on focus. Set `--input-radius`
  on the field if its shape differs from `--control-radius`. Scope local
  paint to inactive states, as in `web/styles/zoom-controls.css`. Preserve
  meaningful fills such as Find matches and exposed Flow outputs.
- When a field needs its own focus rule, follow `web/styles/codemirror.css`
  for Go to Line. Keep `--border-focus` as the fallback. Apply
  `--border-field-focus`, `--bg-field-focus` and `--shadow-field-focus`
  inside `@media (forced-colors: none)`. Reserve room for the outer glow
  in scroll containers as in `web/styles/dialog.css`.

## Filled number fields

- Pass `filled: true` to `createNumberBox` or `createSliderRow` for a track
  behind both label and value. Keep the native range and the editable
  number accessible by keyboard. `showFieldFill` derives `--amount` from the
  native range so logarithmic tracks stay aligned. `web/styles/number-box.css`
  paints the marker in `--marker-color`, the accent by default, and the fill
  in the same color at 15% in light mode and 6% in dark mode.
- For a scale of colors pass `track` to `createSliderRow`, and nothing else:
  the marker and fill follow it. A new track is a name in `SliderTrack` and
  a rule in `web/styles/slider-row.css` that sets `--slider-track`, the
  colors along it, and `--track-color`, the one it stands for. That file
  keeps the marker readable on the field in every theme.
- Only a press on `.field-mark` starts a relative drag. Keep the label's
  hit area tight so a press just below it sets the track directly. Clicking
  the value edits it. Preview while dragging, commit once on release and
  restore on cancel. An enabled label also lights the field during a drag.
- In `createNumberBox`, set `range` when the track differs from the input's
  `min` and `max`. Canvas Stroke uses a 1–100 px track and accepts typed
  widths up to 250 px. Keep the typed value when the marker reaches the end.
- Fill grows from the center when the track's midpoint is neutral. Signed
  tracks like Rotation center on zero automatically. For a different
  midpoint, pass `neutral` to `createSliderRow`, as Brightness does at 100%.
  An absolute amount fills from the left even when its reset is halfway.

## Check for drift

- Review the diff for copied markup, repeated state selectors, hard-coded
  design values and duplicate listeners. Run the relevant control and caller
  tests alongside `npm run test:unit -- test/web/ratchet.test.ts test/web/palette.test.ts`.
  Cover changed shared behavior at its source and exercise another caller.
- In a disposable space, compare the control with the reference in light
  and dark themes, at normal and narrow widths with long labels. Check
  keyboard and pointer use, focus, hover, disabled and pressed states.
  For fields, check that Tab and blur move the glow cleanly, all four edges
  are visible, disabled labels stay unlit and forced colors keep a visible
  focus indicator. Verify a pressed toggle still looks pressed under the pointer.
  Where relevant, cancel with Escape, reopen and verify the saved value.
  Report any visual checks you could not run.
