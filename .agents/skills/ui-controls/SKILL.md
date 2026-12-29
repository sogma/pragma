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
| Icon action or pressed tool | Use `iconButton` in `web/lib/dom.ts` or `columnButton` in `web/lib/toolbarColumn.ts` for toolbar columns. For toggles add `.icon-toggle`, for one of a set `.icon-choice`, and update `aria-pressed` from state. |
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

## Check for drift

- Review the diff for copied markup, repeated state selectors, hard-coded
  design values and duplicate listeners. Run the relevant control and caller
  tests alongside `npm run test:unit -- test/web/ratchet.test.ts test/web/palette.test.ts`.
  Cover changed shared behavior at its source and exercise another caller.
- In a disposable space, compare the control with the reference in light
  and dark themes, at normal and narrow widths with long labels. Check
  keyboard and pointer use, focus, hover, disabled and pressed states.
  Verify a pressed toggle still looks pressed under the pointer.
  Where relevant, cancel with Escape, reopen and verify the saved value.
  Report any visual checks you could not run.
