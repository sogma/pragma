---
name: canvas-layers
description: Add, change, or review what a Canvas layer stores, how it draws, and its settings in the Controls tab. Covers blend modes, effects, adjustments, text and image settings, the .canvas.html format and its flattened image. Use for development in this repository. Skip when laying out a .canvas.html document from the layers that exist.
---

# Build on Canvas layers

A canvas is drawn by the editor, by the server as a flattened image (for
exports, previews, notes, Flows and publishing), and by any browser that opens
the file on its own. What matters is that the editor and the flattened image
match as closely as is practical, because people export what they see. Texture
such as grain only has to look the same, not match pixel for pixel.

The file on its own may show less. The editor uses the same styles and
filters, so most settings match there for free: keep those. When one would
need extra machinery only for the file, write the closest cheap result and say
in `protocol.md` what it leaves out, as LUT files do.

Read the [Canvas layers rules](../../../docs/protocol.md#canvas-layers), then
follow the closest existing setting through its tests. Paths below start at
the repository root.

## Choose what kind of setting it is

| What it does | Where it belongs | Example |
| --- | --- | --- |
| Changes how a whole layer meets what lies beneath | An attribute of the layer | `data-blend` |
| Recolors pixels where they are | An adjustment, shared by adjustment layers and a layer's own `data-adjust` | Levels |
| Softens a layer's shape or draws around it | An effect, one of each per layer | `data-stroke` |
| Refines a setting that exists | More words in that setting's value, optional and last | Blur's opacity and mode |
| Helps the person editing and draws nothing | An attribute the renderers ignore | `data-label-color` |
| Acts through the pointer and saves nothing | A tool in `web/lib/canvasTools.ts` | Marquee |
| Changes an image's or a mask's own pixels | A stroke in `web/lib/paint.ts`, saved as a PNG the canvas owns: the format gains nothing | Brush |
| Changes how a picture hides part of a layer | A `data-mask-*` attribute, in `src/protocol/canvasMask.ts` | `data-mask-softness` |

## Settle before writing code

State an answer to each of these with the design, and quote the
`protocol.md` wording it needs.

- **What does it blend with?** An effect is a step in its layer's `filter`,
  so it can blend with its own layer. Only a whole layer can blend with the
  layers beneath. An effect that must, such as a shadow in Multiply, has no
  place in the file as it stands.
- **Where does it fall in the order?** 3D draws first, then a layer's
  adjustments, blur, its mask, inner glow, stroke, outer glow and shadow. Each
  works on the result of the ones before.
- **Which kinds take it?** Decide for image, object, text, shape,
  gradient, solid, group and adjustment. A group's effects and adjustments isolate it. A
  gradient, a solid layer and an adjustment cover the canvas, so none takes a
  box, effects or adjustments of its own.
- **What do older versions do?** They open a canvas holding an attribute or
  a value they don't know read-only. Changing what a saved value means goes
  through the compatibility rules in `AGENTS.md`.

When the drawing relies on a filter or CSS feature the canvas doesn't use
yet, try it on a scratch page against the math first.

## Store it

All in `src/protocol/canvasFile.ts`:

- `data-*` is the truth, and everything in `style` and the filters block is
  derived. Name an attribute with a noun and give it keyword values, as in
  `data-visibility="hidden"`.
- Leave a value at its default out of the model and the file, and accept it
  when written. A save must not touch the bytes of a layer nobody edited.
- Add the attribute to the set of each kind that takes it
  (`LAYER_ATTRIBUTES`, `OBJECT_ATTRIBUTES`, `TEXT_ATTRIBUTES`,
  `SHAPE_ATTRIBUTES`, `GRADIENT_ATTRIBUTES`, `SOLID_ATTRIBUTES`, `GROUP_ATTRIBUTES`,
  `ADJUSTMENT_ATTRIBUTES`, `LUT_ATTRIBUTES`). Refuse a value out of range. Never clamp it.
- A new adjustment is a `data-type` of its own with its values in
  `data-settings`, listed in `SETTINGS_TYPES`. A new type drawn from a file
  names it in `data-src`.
- An effect is read in `readEffects` and written in `effectAttributes`. Its
  last word `hidden` switches it off and keeps its values.
- A setting that names a file also goes through `mapLayerPaths`,
  `canvasPaths` and, in `src/protocol/canvasCompile.ts`, `canvasSources`.
  Moves, permission checks and the cached picture read paths from there. One
  the canvas can keep in its own folder is listed in `ownableFiles` too.

## Draw it twice

| Drawing | Where |
| --- | --- |
| Browser: the editor, and the file opened by itself | `layerStyle`, `textStyle`, `shapeStyle`, `fillStyle`, `groupStyle`, `adjustmentStyle` and `canvasFilters` in `src/protocol/canvasFile.ts`. The editor calls these too, so the pane adds no drawing of its own. |
| Flattened image: Flows, the assistant, notes and publishing | `src/protocol/canvasCompile.ts` turns layers into the types in `src/protocol/pictureStack.ts`. `src/server/compositing.ts` draws them a band of rows at a time, which `src/server/stackDrawing.ts` shares out among threads. |
| Cached flattened image | The digest in `src/server/canvasPicture.ts`. Add a word for a setting older versions leave out, or change the one every canvas has when all are drawn differently. Otherwise two versions share one wrong picture. |

- A shape's outline, gradient and stroke come from
  `src/protocol/canvasShape.ts`, one SVG for both drawings, so a shape needs
  no second set of math. A gradient or a solid layer is that SVG's rectangle
  at the canvas's size. Only a gradient layer's pixels are worked out again for
  the flattened image, in `src/protocol/canvasGradient.ts`, as the SVG's come
  out rounded.
- An object is drawn as an image of the snapshot the canvas keeps of it. A
  setting its snapshot shows, such as the view, belongs in `snapshotMark`
  (`src/protocol/canvasObject.ts`), or no change to it reads as out of date.
- Text, images and shapes made 3D are drawn the same way. Any setting that
  changes the flat drawing, including a shape's fill and stroke,
  belongs in `extrusionMark` (`src/protocol/canvasExtrusion.ts`), in `COUPLED`
  (`src/protocol/canvasMerge.ts`) and in `REDRAWS`
  (`web/view/panes/canvasPane.ts`). It reaches the solid through
  `web/services/layerSolids.ts`.
- CSS masks an element after its `filter`. A masked layer's adjustments and
  blur therefore draw in a box inside it, and its other effects on the `<li>`.
  The editor draws the same boxes, with mask pictures of its own
  (`web/lib/canvasMasks.ts`), since one still loading hides its layer. While a
  stroke paints the mask, `web/lib/liveMask.ts` draws what the mask is on, and
  must match what the boxes draw. An effect after the mask needs its distance
  in `effectsRead`, or it shows along the edge of the screen.
- An SVG filter's id holds every value that changes its result, because
  layers with equal settings share one filter.
- The flattened image is rounded once, when it is finished. A step passes its
  decimals on and holds its own result to 0 to 255.
- An image waits at its file's own depth, so its values are bytes or 16 bits.
  A step that reads one goes through `src/server/pixels.ts`, which turns both
  into 0 to 255.
- Browsers keep premultiplied 8-bit pixels. Where a blurred alpha rounds to
  0 its color is gone, so decide what shows there and do the same in both.
- An adjustment layer blends inside its SVG filter, never through
  `mix-blend-mode`. Its backdrop ends at a `filter`, not at a stacking
  context.
- A step that reads the pixels around its own, or draws past the layer's edge,
  needs its distance in `effectNeeds` and `effectReach`. Otherwise the
  flattened image cuts it off at the edge and shows a seam between two bands.
  What depends on where a pixel lies, such as a vignette, is measured in the
  canvas, never in the band.
- A canvas is refused when there is too little memory for it, which is worked
  out before anything loads. Count what a new step holds in `drawingCost`
  (`src/server/stackDrawing.ts`), or a large canvas can stop the server.

## Fit the settings

Follow the [UI controls skill](../ui-controls/SKILL.md) for every control.
The canvas adds these rules:

- Blend and Opacity always come first, on the one line the layer's own use.
  Give `createStrip` in `web/view/panes/canvasPane.ts` the new setting's `Mix`
  instead of adding another pair of fields.
- Each adjustment and effect of a layer has a section of its own under the
  layer's settings, folded by kind. `createPartSections` draws them.
- The row of a layer, or of a part with a Blend and an Opacity, shows the
  blend icon while either is off its default. `opacityMark` draws it.
- An adjustment's row shows its name and no values. Settings show fields and
  no captions.
- An effect's name, starting values and fields live in
  `web/lib/canvasEffects.ts`. Start it at values that show on the canvas.
- A shape's stroke is set beside its color, and is left out of its effects
  list and Add Effect.
- While a value is dragged or pointed at, draw a preview and save nothing.
  Save once through `changeLayer`, which makes one undo step and refuses a
  locked layer. After waiting on the server, use `changeLater`.

## Keep the rest in step

- In `docs/protocol.md` a drawn setting usually touches four places: its own
  bullet, the list of which kinds take it, the drawing order and the derived
  styles. Raise the size cap in `scripts/check-docs.mjs` by what you added.
- Check whether `templates/space/projects/getting-started/poster.canvas.html`
  and the README beside it still show what the format does.
- A setting a Flow can replace is a pin of Load Canvas. Follow the
  [Flow node skill](../flow-node/SKILL.md) and never change a layer's `data-id`.
- An adjustment is a Flow node too. Add it to
  `src/protocol/adjustmentNodes.ts`, and to `web/lib/gpuPictures.ts` when its
  pixels need a shader of their own. `test/e2e/flowMedia.spec.ts` compares the
  live picture with the server's.

## Verify the change

1. Add the new cases to `cases()` in [compare.mjs](compare.mjs), one for each
   blend mode if it takes one, and run it. It draws a noisy, half
   transparent picture in a browser and as the flattened image, and compares
   every pixel. Words pick cases by name. When a case is far off, look at
   both pictures before touching a limit.

   ```sh
   node .agents/skills/canvas-layers/compare.mjs
   node .agents/skills/canvas-layers/compare.mjs --firefox
   ```

   Firefox needs `npx playwright install firefox` once, and skips adjustment
   layers. The script doesn't cover text, groups, LUT files or drawing on a
   GPU. Check those yourself when the change touches them.

   The script draws the file, not the editor. For a setting the file draws
   only in part, compare the editor with the flattened image in the
   end-to-end test instead.
2. In `test/e2e/canvas.spec.ts`, extend the "alike in the editor, from disk
   and as its PNG" test nearest the setting. The editor's own drawing is
   compared only there.
3. In a disposable space, check the settings in light and dark themes. Undo
   and redo the change, switch it off and on, duplicate the layer, lock it
   and reopen the file.

### While iterating

```sh
npm run test:unit -- \
  test/protocol/canvasFile.test.ts \
  test/protocol/canvasObject.test.ts \
  test/protocol/canvasLibrary.test.ts \
  test/server/compositing.test.ts \
  test/server/canvasPicture.test.ts \
  test/server/sharpImageProcessor.test.ts \
  test/web/view/panes/canvasPane.test.ts
npm run test:e2e -- test/e2e/canvas.spec.ts test/e2e/canvasText.spec.ts
```

Cover the default left out of the file, a value refused, and an unedited
layer keeping its bytes. For styles, run `test/web/ratchet.test.ts` too.

### Before finishing

Run the full unit suite without file filters, after the static checks.

```sh
npm run lint
npm run check:docs
npm run typecheck
npm run test:unit
```
