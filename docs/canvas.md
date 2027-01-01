# Pragma Canvas — open-source image editing and compositing

Canvas is Pragma's local-first image editor. In the [example poster](../bundled/space/projects/getting-started/README.md#try-a-canvas), the sky is a linked photograph, the birds are a vector drawing and the title is editable text. A Curves adjustment below the birds and title deepens the sky without changing either of them. A [Flow](#canvas-automation) can render the same poster with a different title for each edition.

Keep the [`.canvas.html` file and its assets](#canvas-storage) to edit the layers. A browser can display the HTML. A [note](protocol.md#text-embeds) can embed the composition as `![Poster](poster.canvas.html)`. [Export a picture](#canvas-exports) to share the result.

The [storage](#canvas-storage), [layer](#canvas-layers) and [writing](#writing-a-canvas) rules are part of the [Pragma protocol](protocol.md).

Copyright © 2026 SGM DevNet LLC and contributors. This reference is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its examples are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

## Photo editing and graphic design

| Task | How Canvas handles it |
|---|---|
| Replace a background | [Select the subject](#selections-and-painting) and turn the selection into a [layer mask](#layer-masks). Paint on the mask to refine the edge while keeping the original pixels. |
| Match two photos | Apply [Levels, Curves or a color lookup table](#color-adjustments) to one image. Put an adjustment above both to grade them together. |
| Combine exposures | Use [blend modes and groups](#blending-and-groups) to control which layers interact. Mask an adjustment to limit it to part of the picture. |
| Design a cover | Combine [type](#text-layers), [vector paths and shapes](#shapes-and-paths) and [gradients](#gradients-and-solid-colors). Add a [stroke, glow or shadow](#layer-effects) that follows the outline. |
| Add depth | Place a [3D model or extrude a layer](#3d-objects-and-extrusion). The file stores a snapshot so readers can show the result without a 3D renderer. |
| Make a series | [Replace a title or image in a Flow](#canvas-automation) and reuse the same layout, masks and effects across runs. |

## Selections and painting

A selection limits where a stroke paints or erases and can become a [layer mask](#layer-masks). Marquees select rectangles or ellipses. The lasso follows a freehand or polygonal outline. The magic wand selects by color on the selected layer. The selection brush adds to or subtracts from the area.

The brush, eraser and **Clone Stamp** edit pixels on a raster layer the [Canvas owns](#canvas-storage). Clone Stamp samples that same layer at the start of each stroke, before adjustments, blur, masks and other effects. A selection limits the destination only. Brushing over a linked photo puts the strokes on a new layer above it. On a mask, the brush reveals and the eraser hides.

**Content-Aware Fill** repairs a selection locally using nearby pixels on the selected image. **Generative fill** sends the prompt, image context and mask to a configured image model that supports filling. Layers above the insertion point stay out of the image sent to the model. Both operations put the result on a separate layer.

## Canvas automation

[Load Canvas](flow.md#loadcanvas) gives each image or text layer with a unique ID an input in a Flow. A replacement applies to one run. The saved composition stays intact, including its metadata. For example, a Table can supply a title and a photograph for each poster. [Image scaling and placement](#image-scaling-and-placement) determine how each photograph fits. The Flow receives a flattened PNG and the saved properties.

A rename keeps the wire because the pin uses the layer's `data-id`. In the [Retitle Poster example](../bundled/space/projects/getting-started/retitle-poster.flow.html), the title layer's pin is `l_5c0e8a13.text`. A Flow that reads a canvas also needs [access to the assets](protocol.md#capabilities-and-grants) it draws.

An agent can request these rules by heading with `read_pragma_spec`. For example, `{"section":"layer-masks"}` returns the mask attributes and how they affect pixels. Before changing a Canvas, read [Canvas storage](#canvas-storage), the relevant [Canvas layers](#canvas-layers) sections and [Writing a canvas](#writing-a-canvas). Preserve existing IDs and leave locked layers and everything inside a locked group untouched.

## Canvas exports

A flattened export combines the visible layers into one image. Exporting one layer can keep the full canvas dimensions or trim to the visible content. To share editable layers, send the [Canvas document and its assets](#canvas-storage).

| Format | Channels and precision | Transparency |
|---|---|---|
| PNG | 8 or 16 bits per channel, sRGB | Optional alpha |
| JPEG | 8 bits per channel, adjustable quality | Transparent areas become white |
| WebP | 8 bits per channel, adjustable quality | Optional alpha |
| OpenEXR (`.exr`) | 16- or 32-bit floating point, linearized sRGB | Optional premultiplied alpha |

Canvas blends layers and applies adjustments at 32-bit floating-point precision for export. [Compositing](#blending-and-groups) keeps each channel in the range 0 to 1. A 16-bit PNG preserves finer steps in a gradient than an 8-bit PNG. Choosing OpenEXR does not extend the range of the source colors.

**High-precision exports** use the unrounded composite. A 16-bit PNG rounds each sRGB channel to 16 bits, halves up. OpenEXR (`.exr`) stores linearized sRGB in 16- or 32-bit floats with ZIP compression. Premultiply linear RGB by alpha. For an opaque export, composite over white in sRGB before encoding and omit alpha.

**Missing layers and masks.** Before exporting, name each visible layer that cannot be drawn or found, including any layer whose mask is missing.

## Canvas storage

Each Canvas is one `.canvas.html` file. The [layer list](#canvas-layers) holds the composition. A fixed canvas clips the picture at its edges. An infinite canvas fits its layers on save. A [size preset](protocol.md#sizes) can supply the initial dimensions and print resolution.

A Canvas can own images, LUT files and 3D models in a sibling folder named by dropping `.html` from its filename. For example, `poster.canvas.html` owns files in `poster.canvas/`. The folder’s `_manifest.json` names the sibling Canvas in `owner`. Only files of these kinds in that folder that its layers directly reference belong to it. Verify both the manifest and the layer paths before treating the pair as one entry. Leave unverified folders and unrelated files visible and untouched. Carry verified assets through moves, duplication, Trash and restore. Keep asset paths resolvable and subject to the usual access checks.

An imported image gets a random filename before upload and keeps its bytes and extension. Use the original name without its extension only for the initial layer name. Renaming the layer leaves the image path unchanged. An image dragged from the space or a library stays linked. Embedding a linked image, LUT file or 3D model copies its bytes into the folder under its own name and points the layer at the copy. Later changes to the original don't reach the layer. Painted pixels, a layer's or its mask's, are a PNG the canvas owns, and so is the snapshot of a layer in 3D. A save that changes them writes a new file, points the layer at it and removes the old one.

### Canvas HTML example

This poster has a text layer above a sepia adjustment, a product group and a background. The adjustment warms the product and the beach while leaving the title white. The layer IDs also identify the [inputs a Flow can replace](#canvas-automation).

The example omits [source digests](#layer-sources). When linking an image, compute its digest from the actual file.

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
    <li data-id="l_93dc9e53"
      data-type="text"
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
    <li data-id="l_c757984e"
      data-type="sepia"
      data-name="Warm"
      data-settings="20%"
      style="
        width: 900px;
        height: 1200px;
        backdrop-filter: sepia(20%);
        z-index: 4"></li>
    <li data-id="l_3446c016"
      data-type="group"
      data-name="Product"
      data-isolation="pass-through">
      <ol>
        <li data-id="l_94b31e13"
          data-name="Shadow"
          data-src="generated/shadow.png"
          data-y="900"
          data-blend="multiply"
          style="
            left: 0px;
            top: 900px;
            mix-blend-mode: multiply;
            z-index: 3"><img src="generated/shadow.png" alt=""></li>
        <li data-id="l_33383593"
          data-name="Bottle"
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
    <li data-id="l_1d12c7f8"
      data-name="Background"
      data-src="generated/beach-04.png"
      style="
        left: 0px;
        top: 0px;
        z-index: 1"><img src="generated/beach-04.png" alt=""></li>
  </ol>

</body>
</html>
```

### Canvas markup and dimensions

- **`<html data-format>`** must be `"canvas"`; otherwise the file reads as empty and, unless blank, read-only. `data-format-version` is `0.5` (see [Writing a canvas](#writing-a-canvas)). A blank file is a new canvas with no layers, its size the host's to pick.
- **`<head><title>`** is its display name, and **`<dl data-role="metadata">`** holds its [metadata](protocol.md#metadata).
- **The first `<style>` in `<head>`** is the stylesheet in the [HTML example](#canvas-html-example), the same text in every canvas. **`<style data-role="fonts">`** after it is derived, as a layer's `style` is (see [Standalone HTML](#standalone-html)).
- **`<ol data-role="layers">`** holds the layers, one `<li>` each, top first. `data-width` and `data-height` give the size in positive whole pixels. A group's `<li>` holds an `<ol>` of its own layers.
- **`data-ppi`** on the list, when written, is the positive whole number of pixels per inch it prints at. It sets a print size and changes no pixel.
- **`data-light`** on the list is the light its [objects and extruded layers](#3d-objects-and-extrusion) share, written only while it holds one, switched off or not.
- **`data-extent`** is `fixed` (default) or `infinite`. On saving an infinite canvas, bound all visible image and object rectangles, extruded layers' snapshots, laid-out text boxes, shape boxes after rotation and a line's outline without its stroke, including those in groups. Round each edge out to whole pixels, ignoring masks, effects and adjustments. Shift all layers and masks equally to put the top left at `0`, `0` and set the size to those bounds. Keep the size if nothing draws or a drawn size is unknown. Writers may cap each side from the top left. Readers use the written size.

## Canvas layers

A [Canvas file](#canvas-storage) lists its layers **top first**. Draw them **bottom first**. For a single layer, start with the flat artwork or its [3D snapshot](#3d-objects-and-extrusion). Apply [adjustments](#color-adjustments), blur, the [mask](#layer-masks) and the remaining [effects](#layer-effects) in order, then [blend](#blending-and-groups) the result with what lies beneath.

Every layer accepts `data-id`, `data-name`, `data-opacity`, `data-visibility`, `data-lock`, `data-label-color`, `data-blend` and `data-mask` with its settings. The layer's `data-type` determines what else it accepts.

| Kind | Additional attributes |
|---|---|
| [Image](#image-scaling-and-placement) | `data-src`, `data-src-digest`, `data-height` and the scaling attributes |
| [Text](#text-layers) | Font and text attributes, including `data-size` and `data-color` |
| [Shape](#shapes-and-paths) | `data-shape`, `data-height`, `data-color`, `data-gradient` and settings specific to the shape |
| [Object](#3d-objects-and-extrusion) | `data-src`, `data-height`, `data-view`, `data-light`, `data-shading`, `data-ground-shadow`, `data-snapshot` and `data-snapshot-mark` |
| [Group](#blending-and-groups) | `data-isolation` |
| [Gradient or solid](#gradients-and-solid-colors) | `data-gradient` for a gradient, `data-color` for a solid |
| [Adjustment](#color-adjustments) | `data-settings` except for a LUT, which takes `data-src` with `data-src-digest` or `data-look` |

The first five kinds also take `data-adjust` and the five [effects](#layer-effects). Images, text, shapes and objects take [position and size](#image-scaling-and-placement) (`data-x`, `data-y`, `data-width`) and, except for a line, `data-rotation`.

Images, text and shapes also take [`data-extrusion`](#3d-objects-and-extrusion). Only with it do they take `data-view`, `data-light`, `data-ground-shadow`, `data-snapshot`, `data-snapshot-mark` and `data-snapshot-box`.

### Layer identity and locks

- **`data-type`** is `image`, the default, `text`, `shape`, `object`, `gradient`, `solid`, `group` or an adjustment: `brightness-contrast`, `grayscale`, `sepia`, `invert`, `hue-saturation`, `levels`, `curves`, `channel-mixer`, `color-grading`, `lut`, `vignette` or `film`.
- **`data-id`** identifies a layer to [Load Canvas](flow.md#loadcanvas). It holds 1 to 64 ASCII letters, digits, underscores or hyphens. Give each new layer a fresh ID made of `l_` and eight random lowercase hex digits. Never add, change or drop an ID on an existing layer. A shared ID identifies neither layer.
- **`data-name`** is the layer's name; without one, its image's file name without the extension, a text layer's first line that isn't blank, cut to 40 characters, or otherwise `Layer` and its place in the file.
- **`data-visibility`** is `visible`, the default, or `hidden`. A hidden layer isn't drawn and keeps its other values; a hidden group hides its layers.
- **`data-lock`** is `unlocked`, the default, or `locked`, and changes nothing drawn. An editor changes only a locked layer's name, visibility, lock, label color and place among the layers, and doesn't delete it; an assistant changes nothing. A locked group locks all in it. A locked layer's snapshot, with its mark and its box, may still change: it follows the file it shows and its light.
- **`data-label-color`** is the `#rrggbb` color an editor's list marks the layer with, absent for none, never drawn.

### Layer sources

The [storage rules](#canvas-storage) distinguish a linked file from a copy the Canvas owns.

- **`data-src`** is the path of the file a layer draws, written as any [link](protocol.md#links) is and read from the canvas's folder: an image's, raster or vector, an object's model or an adjustment's LUT file. A type drawn from a file always names it here. A layer whose image isn't there draws as nothing. A missing model leaves the snapshot in place, and so does an extruded layer's missing image.
- **`data-src-digest`**, beside `data-src` on an image or a `lut`, is the SHA-256 of the linked file's bytes in lowercase hex, as the user last took them. Write it when linking a file, and at the next edit of a layer that has none. Where the file doesn't match, draw it as it is and keep the digest until the user accepts the change. A file the canvas owns has none.

### Image scaling and placement

Image layers accept JPEG, PNG, GIF, WebP, AVIF and SVG. A [linked or embedded image](#layer-sources) keeps its source pixels when the layer moves, rotates or scales.

An **image layer** draws the first frame with orientation applied. An SVG's native size comes from its root `width` and `height` in CSS pixels (96 per inch), using the `viewBox` ratio for a missing dimension, else the `viewBox` extent, else 300 × 150. Import at native size, centered. The canvas clips overflow without discarding it.

- **`data-x`** and **`data-y`** are whole pixels, may be negative, and default to `0`.
- **`data-width`** and **`data-height`** are positive whole pixels. Text takes only the width, a shape always both, an object both and equal. An image without scaling draws at this size (both or neither, default native) at `data-x`, `data-y`. With scaling, record both native dimensions for standalone HTML.
- **`data-replacement-fit`** scales linked and [wired](flow.md#loadcanvas) images to the canvas. `crop` (default) keeps native size, `fit` fits inside proportionally, `fill` covers proportionally and `stretch` matches both dimensions. Discard `original` and `tile`. On infinite canvases **`data-scale-canvas`** fixes the reference width and height as two space-separated pixel counts before refitting.
- **`data-scale-x`** and **`data-scale-y`** multiply the resulting dimensions by positive percentages (default 100, maximum 1600000). Round to whole pixels, at least one.
- **`data-replacement-align`** aligns matching points on image and canvas. Choose `center` (default), `top`, `bottom`, `left`, `right`, `top-left`, `top-right`, `bottom-left` or `bottom-right`. Round positions down, then add `data-x`, `data-y`.
- **`data-rotation`** turns an image, text or shape box, a line's excepted, and its effects clockwise about the box center after sizing and layout. It is a decimal angle in degrees from `0` (default, omitted) to less than `360`. Keep the unturned position and size. At `90` or `270` degrees shift both coordinates of an image or a shape by `+0.5` for odd width and even height, `−0.5` for even width and odd height. Quarter turns preserve native image pixels. Filter other turns and scaling with premultiplied alpha.

### Text layers

A **text layer**'s content is its text, plain and escaped as any HTML text is, with no elements in it but its mask's two boxes. It is set in a box whose top left corner is at `data-x`, `data-y`, as CSS sets `white-space: pre-line`: each line feed starts a line, one ending the text excepted; a run of spaces and tabs is one space, and none starts or ends a line; within a box `data-width` wide, a line breaks at the last place that keeps it within the width: after a space, after a hyphen or dash between letters, or on either side of an ideograph. A word wider than the box overflows it. A box without a width is as wide as its longest line.

Tracking adds `data-tracking` thousandths of the size after each grapheme cluster, a line's last included, so it counts toward the line's width, where it breaks and how it lines up.

Each line is `data-size` × `data-line-height` pixels tall and lined up left, center or right in the box, one wider than the box from its left edge, its baseline where CSS puts it: the font's ascent and descent, each rounded to whole pixels, centered in the line.

Text is set upright in the face of its font that CSS matches to its `data-weight`, a variable font at that weight and its optical size the text's size, with the font's own kerning, its ligatures unless tracked, and no style synthesized. A thickened text's letters are drawn with a line along their outlines, in the text's color and twice the thickening wide, which is part of them and moves nothing.

A text layer's font is the font file `data-font` names, where that is there; else the installed family `data-font-family` names, where the host drawing it has that family; else the host's default font. Each character is set in that font if it has one, else in the host's default font. A browser opening the file sets the text in the font file, else in the family where it is installed, else in its own `sans-serif`. A browser that rounds each glyph's advance to whole pixels may break a line that comes within a pixel or two of its box's width elsewhere.

- **`data-font`**, on a text layer, is a font file's path, written as any [link](protocol.md#links) is and read from the canvas's folder; **`data-font-family`** is an installed font's family name.
- **`data-weight`**, on a text layer, is a whole number from `1` to `1000`, by default `400`, as CSS counts a font's weight. A second number, from `0`, the default, to `10`, thickens its letters by that many percent of the size on each side: `600 1.5`.
- **`data-size`**, on a text layer, is its size in pixels, a number above `0`, always written; **`data-line-height`** is a multiple of it above `0`, by default `1.2`; **`data-tracking`** is a whole number from `-1000` to `10000`, by default `0`; **`data-color`** is a `#rrggbb` color, by default `#000000`; **`data-align`** is `left`, the default, `center` or `right`.

### Shapes and paths

A **shape layer** draws `data-shape`, one of `rectangle`, `ellipse`, `triangle`, `polygon`, `star`, `line` or `path`, in `data-color`, a `#rrggbb` color, by default `#000000`, or `none`, or in [`data-gradient`](#gradients-and-solid-colors), stretched to touch all four sides of its `data-width` × `data-height` box. A polygon has a flat side down, a star a point up. A line runs through its box, and its thickness and arrowheads reach past it. A path stretches with its box, and may leave it. A stroke follows the outline. A path's has round joins and ends, and on an open path is always `center`.

- **`data-corner-radius`**, on any shape but an ellipse, a line or a path, is in whole pixels, by default `0`: one number for every corner, a star's inner ones too, or on a rectangle four, clockwise from the top left. Round each corner with an arc that meets both its edges, once the outline is stretched to its box, so a rounded point ends short of it. Where two corners don't fit along an edge, all shrink by the same share. **`data-sides`**, on a polygon, and **`data-points`**, on a star, are whole numbers from `3` to `100`, by default `6` and `5`. **`data-inner-radius`**, on a star, is a whole percent from `1` to `100`, by default `38`.
- **`data-direction`**, on a line, is the way it runs through its box: `right` (default), `left`, `up` or `down`, or from corner to corner as `up-left`, `up-right`, `down-left` or `down-right`. A level or upright line lies half the box's other side in, rounded down, and that side is written as `1`. **`data-thickness`** is in whole pixels from `1` to `1000`, by default `4`, half to each side; an odd one moves a level or upright line half a pixel down or right, so its edges lie on whole pixels.
- **`data-arrowheads`**, on a line, names what its start and its end are drawn as, each `none` (default), `triangle`, `open`, `circle` or `bar`, and may add a size in whole percent from `25` to `1000`, by default `100`, as in `none triangle 150`. A head touches its end from within the line. It is as wide as 4 times the thickness times its size: a triangle and a circle are as long, a bar is as long as the line is thick. An open head is two arms as thick as the line at a right angle, half as wide again. Where the heads don't fit, they and the thickness shrink by the same share.
- **`data-line-style`**, on a line, is `solid` (default), `dashed` or `dotted`. A dash is 3 times the thickness long, and gaps of about twice it stretch so that a dash joins each head or end. Dots are circles as wide as the thickness, about one thickness apart and clear of the heads. A line too short for two dashes or a dot is solid. Heads, dashes and dots are all its outline: the color or gradient fills them, and the stroke goes around each.
- **`data-path`**, on a path, is always written: its line as an SVG path in percent of its box, as in `M0 100 C20 40 60 0 100 0 L100 100 Z`. One `M` places the first point, an `L` or a `C` each further one, and a last `Z` closes the line. It has two points or more and no other command. Numbers are decimals from `-200` to `300`, apart by spaces or a comma, and writers keep up to 4 decimals. The color or gradient fills all it goes around, by SVG's `nonzero` rule, an open path as if closed.

### Gradients and solid colors

A **gradient layer** fills the canvas with `data-gradient`, its points in percent of the canvas. A **solid layer** fills it with `data-color`, a `#rrggbb` color, by default `#000000`. Neither has a box, and neither adds to an infinite canvas's bounds.

- **`data-gradient`** is required on a gradient layer. On a shape it overrides the saved `data-color`. Write `linear` or `radial`, distinct start and end points in percent of the canvas or shape's box, then 2 to 16 stops in rising order, as in `linear 50 0 50 100, #000000 0 0, #000000 0.8 100`. Each stop gives a color, an opacity from `0` to `1` and a position in whole percent. Two stops at one position meet in a hard edge. A linear gradient runs from start to end. A radial one is a circle around the start that reaches the end. Past the first and last stops, their colors hold. Mix colors and opacities separately, in sRGB.

### 3D objects and extrusion

An **object layer** shows a `.glb` model through a snapshot the canvas owns. Draw it as an image stretched to its box. A 3D host redraws it when the user changes the view, light, shading, ground shadow, size or rotation. A changed model file keeps its snapshot until the user requests a redraw. Refuse models that reference anything outside the file and never read those references.

An **extruded layer** is a text, image or shape layer that `data-extrusion` makes solid. Text follows its letters, an image its alpha, an opaque one being a box. A shape's solid follows its fill and visible stroke, cut along their combined alpha at 50%. The solid's front lies on the flat layer and its back mirrors its front, the full depth behind it. It draws as an object does, as an image layer of a snapshot that the canvas owns, so its adjustments, mask and effects are a picture's. Its place, size and rotation stay the flat layer's, and both have one middle to turn about. A host that draws 3D makes a new snapshot when its user changes anything it shows. Any other writer leaves all of that as it is, or switches the extrusion off, which draws the layer flat. When the image's or the font's file changes, the snapshot stays until the user asks for a new one.

- **`data-extrusion`** on an image, text or shape gives depth (`1` to `400`) and bevel (`0` to `40`) in whole pixels, `round` or `flat`, and shine in whole percent (`0` to `100`), as in `60 4 round 40`. The bevel cuts the front and back edges as a quarter circle or at 45 degrees, at most half the depth. Two optional colors (`#rrggbb` or `none`, the default) follow for the sides and bevel, as in `60 4 round 40 none #22305c`. Sides inherit the front's edge colors. The bevel inherits the front's colors and on the back the sides' own. Optional `unlit` then shows the original colors without shading, reflections or shine. Ground shadow still follows the light. A final `hidden` switches off 3D, keeping its values and snapshot.
- **`data-snapshot`**, on an object or an extruded layer, is the path to an image of it in 3D that the canvas keeps, a PNG with a transparent background, with the path written like [`data-src`](#layer-sources). It shows the layer's view, light and ground shadow, and a new one replaces it. **`data-snapshot-mark`** says what it was made from, in up to 64 ASCII letters, digits, `_` and `-` that only the host that wrote them reads. **`data-snapshot-box`**, on an extruded layer alone, is the box it fills: left and top from the flat layer's own, possibly negative, then width and height, in whole pixels: `-35 -20 670 280`.
- **`data-view`**, on an object or an extruded layer, is a turn from `-180` to `180` and a tilt from `-90` to `90` in whole degrees, then a lens from `8` to `200` in whole mm on a 36 × 24 mm frame, by default `0 0 50`. A last number, left out at `0`, is a roll from `-180` to `180` in whole degrees: it leans clockwise about its own front-to-back axis, and turns after.
- **`data-light`**, on the layer list, is `studio`, `daylight`, `sunset` or `neon`, how far the light stands to the right and how far up, each from `-90` to `90` whole degrees as seen on the canvas, then its key and its fill in whole percent from `0` to `200`, by default `studio -40 45 100 100`. Two more words, each a `#rrggbb` color or `none`, the default, may color the key and then the fill in place of the setup's own colors: `studio -40 45 100 100 none #0189d2`. On an object or an extruded layer it is a light of its own, used in place of the canvas's and written even at the default. A last word `hidden` switches it off, keeping its values.
- **`data-shading`** on an object is `lit` (default) or `unlit`, optionally followed by shine in whole percent from `-100` to `100`, as in `lit -30`. At `0` (default), keep each material's roughness including its texture. Move it by the given percentage toward `1` (matte) for negative values or `0` (glossy) for positive values. `unlit` keeps shine but shows the model's base colors and textures without lighting. Ground shadow still follows the light.
- **`data-ground-shadow`**, on an object or an extruded layer, is an amount and a softness in whole percent from `0` to `100`, absent for none. A last word `hidden` switches it off, keeping its values.

### Blending and groups

Layers composite bottom first in sRGB over transparency, per W3C Compositing and Blending Level 1. Read images at their own depth. Each step passes on unrounded values from 0 to 1. By default, round the flattened image to 8 bits per channel, halves up. [High-precision exports](#canvas-exports) use the unrounded composite. A browser opening the file rounds along the way, so its colors can be a few steps off.

- **`data-opacity`** runs from `0` to `1` and defaults to `1`.
- **`data-blend`** is `normal`, the default, or a blend mode as CSS `mix-blend-mode` names it: `multiply`, `screen`, `overlay`, `darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity` or `plus-lighter`; an adjustment takes any but `plus-lighter`.
- **`data-isolation`**, on a group only, is `isolate`, the default, or `pass-through`.

Blend each layer with what lies beneath in its mode, then lay it source-over at its opacity. `plus-lighter` adds instead.

A group is **isolated** when it is marked so, its opacity is below 1, its mode isn't `normal`, or it draws a mask, adjustment or effect of its own. Its layers composite over transparency into one picture, which then composites as a layer does. Otherwise it **passes through**. Its layers composite over what lies beneath the group, as if it weren't there.

An adjustment takes the pixels beneath it down to the nearest isolated group or the canvas. It maps their RGB through its filter functions (W3C Filter Effects Level 1, sRGB), hue and saturation, levels, curves, channel mixer, Color grading, LUT, vignette or Film, keeping each pixel's alpha. The result blends and composites like any layer.

### Color adjustments

An **adjustment layer** draws nothing of its own. It changes the [layers beneath it](#blending-and-groups) with a filter, hue and saturation, levels, curves, a channel mixer, Color grading, a [LUT](protocol.md#luts), a vignette or Film.

A layer's own **adjustments** apply in order before its effects, skipping those switched off. Filter or map the pixels as for an adjustment layer, keeping alpha, with no blend. Include a text stroke following glyph outlines and any shape stroke. On an extruded layer start with the snapshot, which already includes a shape's stroke. Apply a group's adjustments to its layers as one picture.

- **`data-look`**, on a `lut` without a `data-src`, is a built-in look: `panchromatic`, which makes each color the gray 0.21 R + 0.72 G + 0.07 B, or `orthochromatic`, the gray 0.6 G + 0.4 B. A `lut` with neither changes nothing, as does one whose file isn't there. A browser opening the file draws no LUT file's look.
- **`data-settings`** holds an adjustment's values, as its type writes them. All but a `lut` need it.
- **`brightness-contrast`** takes two amounts from `0`, as in `110% 125%`, and **`grayscale`**, **`sepia`** and **`invert`** one from `0` to `1`, each a number or a percentage. They draw as the CSS filter functions of those names do, brightness first.
- **`hue-saturation`** takes a hue turn in whole degrees from `-180` to `180`, then saturation and lightness, each a whole number from `-100` to `100`, as in `20 30 -10`. Turn the hue as `hue-rotate()` does and scale saturation as `saturate()` does at `1 + saturation / 100`, as one matrix, clamped to [0, 1]; then move each channel toward white by a positive lightness's share of the way, or toward black by a negative one's.
- **`levels`** takes input black, gamma, input white, output black and output white per channel, as in `rgb(12 1.25 240 0 255) b(0 1 255 8 252)`. Black and white are integers from 0 to 255. Input black must be below input white. Outputs may coincide or reverse. Gamma is a decimal from 0.1 to 9.99 with at most two decimal places. Normalize the input between its black and white points, clamp to [0, 1], raise to the power `1 / gamma`, then scale from output black to output white.
- **`curves`** takes control points per channel, as in `rgb(0 0, 64 48, 192 208, 255 255) r(0 0, 255 240)`. A curve holds 2 to 16 comma-separated `input output` pairs of integers from 0 to 255, inputs strictly increasing. Hold the nearest output beyond either end. Use a line for two points and shape-preserving cubic Hermite interpolation (PCHIP) otherwise, with weighted harmonic mean slopes and one-sided, slope-limited endpoints.
- **`channel-mixer`** takes a mix per output channel, as in `r(80 20 0 0) b(0 30 70 -5)`: one or more, at most one each for `r`, `g`, `b` and `gray`. A mix is the red, the green and the blue it takes, then a constant, in whole percentages from `-200` to `200`. Add up each input times its share and the constant's share of 1, all from the pixel's own unmixed RGB, and clamp to [0, 1]. A channel without a mix stays as it is. A `gray` mix, as in `gray(21 72 7 0)`, gives all three channels its result, and leaves theirs saved and unused.
- **`color-grading`** takes `neutral` or one or more space-separated settings, each at most once, as in `shadows(210 25 80 5) ranges(60 -10)`. Omitted settings take the defaults below. Values are integers unless a decimal precision is given.
  - `shadows`, `midtones`, `highlights` and `global` each take hue in degrees from `0` to `360`, tint strength from `0` to `100`, source saturation from `0` to `200` and luminance from `-100` to `100`. Each starts at `0 0 100 0`.
  - `ranges(50 0)` sets blending from `0` to `100` and balance from `-100` to `100`. `color(0 0 0)` sets temperature and tint from `-100` to `100` and hue rotation in degrees from `-180` to `180`.
  - `tone(1 0 0 0)` sets contrast from `0` to `2` and pivot from `-1` to `1`, both to two decimal places, midtone detail from `-100` to `100` and black offset from `-0.25` to `0.25` to three decimal places.
- **`vignette`** takes a `#rrggbb` color, amount and size from `0` to `100`, and softness from `1` to `100`, in whole percentages. An integer roundness from `-100` to `100` may follow, as in `#205080 50 75 50 -40`, and defaults to `0`. Measure how far a pixel lies from the middle of a frame along each axis, `a` and `b`, as shares of half the frame's side. Its distance `d` is an oval's, √((`a`² + `b`²) / 2), so a corner lies at 1. A roundness moves `d` |roundness| / 100 of the way to another shape's distance: above 0 a circle's, the same with both axes as shares of half the shorter side, and below 0 a rounded rectangle's, ((`a`⁸ + `b`⁸) / 2)^(1/8). With `t` = (100 `d` − size) / softness + 1/2, clamped to [0, 1], move each channel toward the chosen color by `t`²(3 − 2`t`) × amount / 100 of the difference, keeping alpha. The frame is the canvas for an adjustment or a group, and an image's or a shape's own box, or for a line the whole pixels its outline without its stroke lies in. A text layer's is its box, grown to hold each line, as wide as its advances and as high as its font's ascent and descent, and its glyphs' ink with half the stroke drawn along their outlines.
- **`film`** takes an emulsion (`fine`, `classic`, `fast`, `unbacked` or `silver`) and format in mm (`8`, `16`, `35` or `65`), then all four components in order, as in `unbacked 35 softness(22) grain(42 1.1 38 22 47) halation(68 18 65 #ff4821) bloom(23 40 73)`. Each starts with its amount. Grain adds size (0.3 to 3), roughness, chroma and a whole seed from 0 to 99999. Halation and bloom add radius in pixels (1 to 80 and 1 to 180 respectively) and highlight threshold. Halation ends with its `#rrggbb` tint. Amounts, roughness, chroma and thresholds are whole percentages from 0 to 100. A last word `off` inside any parentheses bypasses that component. Size and radii take up to six decimal places. Emulsion identifies the starting preset. The written values determine the picture.
- **`data-adjust`**, on an image, object, text, shape or group, lists its adjustments separated by `;`. Each is a CSS filter function, `brightness(110%) contrast(125%)` counting as one; the `data-settings` value inside `hue-saturation()`, `levels()`, `curves()`, `channel-mixer()`, `color-grading()`, `vignette()` or `film()`; a path, a look or nothing inside `lut()`; or `solid-color()` around a `#rrggbb` color, which replaces each pixel's RGB, keeping its alpha. In a LUT path, write `%`, `(`, `)` and `;` as `%25`, `%28`, `%29` and `%3B`, as in `hue-saturation(0 20 0); levels(rgb(0 1.2 255 0 255)); lut(looks/teal.cube) hidden`. A last word `hidden` switches one off, keeping it.

**Levels and curves** each take one or more space-separated mappings, at most one per channel (`rgb`, `r`, `g`, `b`). Omitted mappings are identity. Apply each color channel's mapping first, then the shared `rgb` mapping. A mapping is set at each whole input from 0 to 255 and runs straight between two. In `normal` mode, skip the adjustment entirely, including compositing, if all three resulting mappings, rounded to the nearest byte after each, halves up, preserve every byte. Skip a vignette of amount 0, and a channel mixer that leaves every channel as it is, in `normal` mode the same way.

**Color grading** weights shadows, midtones and highlights by the original sRGB luma (red `0.2126`, green `0.7152`, blue `0.0722`). Blending widens their overlap. Positive balance favors highlights. The global wheel applies throughout. Rotate the source chroma and scale it by the global and weighted range saturations before adding wheel tints and luminance. Temperature and tint shift white balance, contrast pivots around a fixed tone, and black offset lifts or lowers the darkest tones. Midtone detail changes local contrast against a five-pixel-wide, alpha-weighted blur. Keep alpha. Skip a neutral grade in normal mode.

**Film** softens fine detail and adds seeded grain, strongest in the midtones. Roughness adds coarser texture and chroma varies grain among channels. Light from highlights above each threshold spreads as tinted halation or neutral bloom. Multiply grain size and both radii by 3.5, 1.96, 1 or 0.63 at 8, 16, 35 or 65 mm respectively. Anchor grain to the unturned layer, or to the canvas for a group or adjustment layer. With every component off or at zero, skip Film in every mode.

### Layer masks

A mask controls how much of a layer shows at each pixel. White reveals the layer and black hides it. A [selection](#selections-and-painting) can supply the mask.

- **`data-mask`** names the mask picture with a path written like [`data-src`](#layer-sources).
- **`data-mask-box`** is required with `data-mask`. Give left, top, width and height in whole pixels. Left and top may be negative. An optional [rotation](#image-scaling-and-placement) in degrees turns the box about its center, as in `120 -40 640 480 12.5`.
- **`data-mask-softness`** is a whole number of pixels from `0` (default) to `250`.
- **`data-mask-opacity`** runs from `0` to `1` (default).
- **`data-mask-link`** is `linked` (default) or `unlinked`. An editor moves, scales and turns a linked mask with its layer. The setting alone changes nothing drawn.
- **`data-mask-visibility`** is `visible` (default) or `hidden`. Hiding a mask disables it and keeps its settings.

For a visible mask, multiply the picture's sRGB brightness (0.2126 R + 0.7152 G + 0.0722 B) by its alpha.

Stretch the picture to its box and extend the outermost pixels beyond the box. Apply softness as a [shadow blur](#layer-effects) with a standard deviation of half the softness. At opacity `o`, the mask shows 1 − `o` + `o` × the result. A missing mask picture counts as black.

Multiply the layer's alpha by the mask after adjustments and blur so the other [effects](#layer-effects) follow the masked edge. For an adjustment, gradient or solid layer, multiply its contribution over the layers beneath it.

### Layer effects

- **`data-blur`** is a radius in whole pixels from `1` to `250` and `soft` or `keep`, then both or neither of an opacity and a `data-blend` mode, by default `1 normal`: `12 soft`, `24 keep 0.6 screen`.
- **`data-stroke`** is a width in whole pixels from `1` to `250`, a `#rrggbb` color and `outside`, `center` or `inside`: `4 #ffffff outside`.
- **`data-shadow`** is an angle in whole degrees from `0` to `359`, a distance and a blur in whole pixels up to `250`, a color and an opacity from `0` to `1`: `90 8 12 #000000 0.5`.
- **`data-inner-glow`** and **`data-outer-glow`** are a size in whole pixels from `1` to `250`, a spread in whole percent up to `100`, a color and an opacity: `10 0 #ffe680 0.75`.

Separate values with spaces. A final `hidden` disables an effect and preserves its settings.

Apply blur, [mask](#layer-masks), inner glow, stroke, outer glow and shadow in that order before [blending the layer](#blending-and-groups). Skip disabled effects.

A blur spreads the layer's premultiplied pixels as a shadow's blur does a coverage, and the other effects draw around the result: `soft` past the layer's edge; `keep` gives each pixel its blurred color at its own alpha, or its own color where the blurred alpha is under 1/510. At `1 normal` the blur takes the layer's place. A `soft` one otherwise is, in `normal`, the sum of both pictures' premultiplied pixels weighted by its opacity and the rest of 1, and in any other mode composites over the layer as a layer does. A `keep` one blends with the layer's colors as if both were opaque, and leaves its alpha.

A glow grows a coverage by its spread's share of its size, rounded half up, over a square, then blurs it by the rest as a shadow's blur does, in its color at its opacity: an inner glow the clear around the layer, kept to the layer's coverage, over the layer; an outer glow the coverage of the layer and its stroke, beneath them.

A stroke outside is the layer's coverage grown by the width over a square, beneath the layer; inside, its coverage less that coverage shrunk by the width, over the layer; centered, its coverage grown by half the width, rounded up, less it shrunk by the rest, over the layer.

A text layer's stroke outside or centered follows its glyphs' outlines instead, unless the text is extruded or thickened, and blurs with them: twice the width wide beneath all its fill, or the width wide over it. A shape's stroke follows its outline as they do, inside too: twice the width wide over the fill, only its half within the outline kept. Outside a shape of color `none`, or one whose gradient has a stop below opacity 1, only the half beyond it is. A corner is a miter to SVG's default limit of 4, and cut flat past it.

A shadow lies beneath the layer and its other effects: their coverage blurred by W3C Filter Effects Level 1's three box blurs for a standard deviation of the blur, in its color at its opacity, and moved away from a light at its angle, counterclockwise from the right: across by −distance × cos(angle) and down by distance × sin(angle), each rounded to a whole pixel, halves away from zero. A group's effects draw around its layers' picture, and isolate it.

### Standalone HTML

The `data-*` attributes determine the composition. Derive `style` and `src` from them. A browser opening the file directly omits external LUTs and may approximate midtone detail and [Film](#color-adjustments).

On every save rewrite the list's `style` (its size) and each `<img>` (relative `src` within the canvas's root, absent for libraries, drawn `width` and `height` when known). Rewrite each flat shape's `<svg>`, its box in pixels holding its outline, filled and stroked, as paths, and its gradient in the box's pixels, and each gradient or solid layer's as a rectangle the canvas's size. Stretching an SVG overrides the `viewBox` aspect ratio.

Each layer's derived `style` includes `left` and `top` for an image or a shape and for text `left`, `top`, `width` (`max-content` without one), `font-family`, `font-weight` other than `400`, `font-size`, `line-height`, `letter-spacing` in `em` when tracked, `color`, `-webkit-text-stroke` in `em` when thickened, and `text-align`.

An extruded layer's `left` and `top` are its snapshot's. An extruded image or shape draws the snapshot in an `<img>`. Its text stays the element's content at `font-size: 0`, with the snapshot's `width` and `height` and the snapshot as `background`, all four on the inner box of a mask that shows. Rotation adds a `transform` with the angle and pixel alignment.

An adjustment takes the canvas `width` and `height` and draws through `backdrop-filter`. A layer's own visible adjustments start its `filter` in order. Both omit LUT files, empty LUTs and skipped levels, curves, channel mixers, Color grading, vignettes or Film. Write normal-mode filter functions as themselves. Use a `url()` naming an SVG filter for other modes, hue and saturation, solid color, levels, curves, channel mixers, Color grading, vignettes, Film and built-in looks.

Effects follow, with the stroke of a text layer that isn't thickened outside as `-webkit-text-stroke` twice its width with `paint-order: stroke fill`, or centered as `-webkit-text-stroke` its width, and `filter` with a soft blur at `1 normal` as `blur()`, then a `url()` naming the filter of any other blur, its inner glow, any other stroke but a shape's and its outer glow, in that order, then its shadow as `drop-shadow()`; then `opacity` below 1, `mix-blend-mode` other than normal, except on an adjustment, `visibility: hidden` when hidden, and `z-index`.

The list's `style` ends with, and an isolated group's starts with, `filter: opacity(1)` when an adjustment lies within it, through any pass-through groups, and none of its own adjustments or effects gives it a `filter`: either bounds what the adjustment's backdrop filter reads. A pass-through group has no `style` but `visibility: hidden` when hidden, and no `z-index`: `z-index` counts from 1 at the bottom of the canvas or of the isolated group holding the layer, and a pass-through group's layers are counted with those around it.

A text layer's `font-family` lists its font file's face, named by `data-font` as written, then `data-font-family`, then `sans-serif`, each name a CSS string. The fonts block holds an `@font-face` for each font file the text layers link in the canvas's own root, its `src` the file's path relative from the canvas's folder, and is absent when none does: a browser loads no library's file.

**`<svg data-role="filters">`** after the list is derived too, absent when it would hold none: a `<filter>` for each distinct adjustment an SVG filter draws. It uses `feComponentTransfer` with three 256-entry sRGB tables for brightness and contrast, levels or curves, a color matrix for hue and saturation followed by one for lightness unless it is 0, or a color matrix for any other function, channel mixer, solid color or built-in look, or, for a vignette, an `feImage` holding a small picture of the distance from the frame's middle, mixed with a second for a roundness, which a color matrix and a table turn into the color laid over the pixels, then blends the result over what lies beneath in the adjustment's mode.

The block also holds a filter for each look of a layer's own and each blur, stroke or glow a `filter` names, over a region spanning any layer: a look's as above but keeping each pixel's alpha, with no blend, and naming the canvas's size for a group's vignette and its frame's for a shape's; the others drawn with `feMorphology` and `feGaussianBlur`, a blur mixed by `feComposite` or `feBlend`. Color grading combines a color matrix with tables of tint, tone and saturation by luma. A browser opening the file approximates midtone detail with a Gaussian blur and Film with seeded noise and blurred highlights. The texture can differ from the flattened picture.

A mask draws as an SVG `<mask>` in the same block, with its picture and the filter that softens it, named by a CSS `mask`: a gradient's, a solid layer's or an adjustment's own, and for any other kind the first of two `<div>`s its `<li>` then holds, one in the other, around its content. That one, marked `data-role="mask"`, undoes the layer's rotation and is padded out over the canvas, a negative margin taking the padding back; the second turns back and takes the adjustments and blur in its `filter`. A reader never reads any of these, and editing them by hand does nothing.

## Writing a canvas

Use the [Canvas markup](#canvas-markup-and-dimensions) and [layer attributes](#canvas-layers) to describe the composition. Derive the [standalone HTML](#standalone-html) from them. Preserve the [assets](#canvas-storage) that belong to the document.

**Patch the file on save.** Preserve every byte of an untouched element. In an edited element, preserve unchanged attributes, including unknown ones, exactly where and as written. Replace a changed value in place. Add a new `data-*` attribute before `style`.

**Write one value per line.** In a new layer or layer list's opening tag, put each attribute and each declaration in `style` on its own line, as in the [HTML example](#canvas-html-example). Keep an existing tag's layout when editing. In a multiline tag, give each added attribute its own line and keep unchanged style declarations on their original lines.

**An unsupported layer does not lock its canvas.** For an unknown `data-*` name, invalid value or unsupported combination, name the layer and omit it from drawings. Allow moves and deletion. Preserve its element verbatim and retain its assets while present. On the layer list these problems prevent writes.

An image layer requires `data-src`. A gradient layer requires `data-gradient`. A shape requires `data-shape`, `data-width` and `data-height`, an object `data-src`, `data-snapshot`, `data-width` and `data-height`, and `data-extrusion` both `data-snapshot` and `data-snapshot-box`. An adjustment other than a `lut` requires `data-settings`. Mask settings require `data-mask` and `data-mask-box`. Only mask boxes may appear as elements in a text layer. An adjustment holds no elements.

The layer list must exist. Each layer and list must have an end tag. An invalid canvas size also prevents writes, and so does another format version. The format is at `0.5`, and below a stable version any minor may break, so compare majors and minors. A missing version or a major of `1` is an older format. One that doesn't parse as a number counts as this one. Other attributes and metadata survive edits. A missing image, snapshot, mask, font, LUT file or 3D model leaves the canvas editable.

**Keep the picture portable.** When a Canvas leaves the space by download or drag, inline images, masks and font faces as `data:` URLs, including library files. Keep `data-src`, `data-snapshot`, `data-mask`, `data-font` and all other bytes as written.
