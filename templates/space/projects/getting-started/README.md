# Getting started

Make a short scene, try rewriting a passage with a toolkit, then lay out a poster on a canvas.

## Try it

In Settings → AI Models, add a provider and choose a **Default text model**. These examples use that model.

1. Open [[story-expander.flow.html|Story Expander]], allow it to read the Table when asked, and choose a story starter from the dropdown.
2. Set the Story Dials: tone, pace and point of view.
3. Click **Run**, allowing AI use when asked. A short scene appears under **Scene**.

Change a dial and run again to see its effect. To add your own starters, edit [[writing-prompts.table.html|Writing prompts]]; the dropdown follows the Table's rows.

## Try a toolkit

Open [[sample-scene]], select a sentence or two in the story, and click **Tighten** or **Expand** in the Tools tab. The proposed rewrite appears over your text for you to accept or reject.

To keep the buttons beside your text, choose `⋮` › **Tools** while editing. Turn on **Format** in the same menu to add formatting buttons below them.

**Save summary** summarizes the whole document, saves it to `summary.md` in this folder and opens it beside your document. Its first click asks before writing; later runs replace that summary.

## Try a canvas

Open [[poster.canvas.html|Poster]], a canvas of three images and a title. Each image layer links an image in `images/` rather than copying it, so replacing `images/sky.jpg` changes the poster too. Drag a layer on the canvas to move it, or a corner of the selected layer to scale it. The birds are a vector image, `images/birds.svg`, so they stay sharp at any size. In the inspector's **Controls** tab, drag a row to change the order or into a group, click a row's eye to hide its layer, or right-click a row to rename, duplicate or delete it. Under **Birds**, turn on **Solid color** to make the birds white. Select the adjustment and click its swatch to try another color. Select a layer to set its blend mode, opacity, position and size, or click **+** to add an image, text, an adjustment or a group. The title is a text layer: double-click it to type, drag a side of its box to change where its lines break, and set its font, size, color and alignment in its settings. Its font can be a font file in your space or one installed on your computer. The sun sits in the Light group in Screen mode, lightening the sky beneath it; pick **Normal** in place of **Pass through** in the group's **Blend** list and the sun no longer blends with the sky. The Saturation layer is an adjustment: it draws nothing of its own but deepens the colors of the layers beneath it, the sun and the sky, and leaves the birds and the title above it as they are. Change its amount or hide it to see the poster without it. Turn on **Levels** and select its row. Drag the gray input handle left to brighten the midtones in the sky or right to darken them. Hide Levels, then turn on **Curves** and select its row. The S-shaped RGB curve deepens the shadows and brightens the highlights. Drag a point or switch to **B** to adjust blue alone. The Black and white layer at the top is a LUT layer, hidden: click its eye to see the poster in Panchromatic, one of Pragma's looks, or pick another look in its **LUT** list, a `.cube` file in your space included. `⋮` › **Canvas size…** changes its size to one you pick or type, keeping each layer where the anchor says, and **Export…** saves the picture as a PNG, JPEG or WebP image of its own, in the space, in a library or on your device. Pick **Infinite** in Canvas size and the canvas has no set size: it grows and shrinks to fit whatever its layers draw.

A note embeds a canvas the way it embeds an image, and shows it as one picture:

![Poster](poster.canvas.html)

A Flow can draw the poster with some of its layers replaced. Open [[retitle-poster.flow.html|Retitle Poster]]: its Load Canvas node has a pin for each image and text layer, named after it. A wire into a pin replaces that layer in the picture the node draws and never changes the canvas file. Here the New title text takes the place of "Morning light": edit it and the picture on the card follows, with no run. Generate Image waits for a run, then paints the result again as a watercolor, saving it in `images/`. Choose a **Default image model** in Settings → AI Models, click **Run**, and allow it to read the canvas and use AI when asked. Rename a layer on the canvas and its pin takes the new name, its wire still in place.

Select **Birds** on the canvas. **Fit** scales the birds to the 480 px canvas width, then Width and Height at 37.5% reduce them to 180 × 90 px. Click **Reset** and align them to the center to compare the **Scaling** options. **Crop** shows the birds at their original size, **Fit** keeps them all in view, **Fill** covers the canvas, and **Stretch** matches both canvas dimensions. Wire a **Load Image** node to **Birds** to apply those settings to another image.

To read the poster's saved description, wire Load Canvas's `properties` output to **Get Field** and enter `description` as the field name. Changing the title layer for a run leaves that description intact.

## Files in this example

- [[writing-prompts.table.html]]: a Table of story starters you can edit.
- [[story-dials.applet.html]]: a sandboxed Applet with its own interface. On its own it displays a line of direction; inside a Flow it passes that line through its `direction` port.
- [[story-expander.flow.html]]: a Flow combining the Table, Applet and AI generation into a form.
- [[rewrite-selection.flow.html]]: a Flow toolkit whose Button nodes give a document its **Tighten**, **Expand** and **Save summary** buttons.
- [[rewrite.class.html]]: a Class holding every document tagged `#rewrite`. It links the toolkit, giving those documents its buttons. **Filter** and **Links** show how.
- [[sample-scene]]: a note tagged `#rewrite`. Give another document that tag in its properties to give it the same toolkit.
- [[poster.canvas.html]]: a canvas whose layers link the three images in `images/`, one in a group, with a title, a Saturation adjustment and hidden Levels, Curves and LUT layers.
- [[retitle-poster.flow.html]]: a Flow that draws the poster with a new title for one run and has an image model paint it again.

## Look inside

In Story Expander, the toolbar's **Switch to Graph mode** toggle, left of `⋮`, shows the wiring. The starter and the dials' direction fill the Scene prompt's placeholders through Template Variables, then go through a Prompt to Generate and Show Text. Edit the Scene prompt's text to change what the AI is told.

In the toolkit, a click starts at its Button and runs only the branch wired after it. To try a change without leaving the Flow, open [[sample-scene]] beside it, select a sentence, and click **Run** on the Button's card. Each Button's comment appears on hover; right-click its node title and pick **Comment…** to edit it.

In the form, drag a tile by its title to move it or by its corner to resize it. With a title focused, Alt+Arrow and Alt+Shift+Arrow do the same.

The links here are `[[wikilinks]]`: paths read from this note's folder, with `.md` optional. Type `[[` to pick a file or folder. Picks are relative within a scope and written from the space root across scopes. A folder whose `AGENTS.md` has `pragma:` in its frontmatter opens a scope, so links within it keep working when the folder moves or opens on its own.

Delete this folder once you don't need the example anymore; nothing else in the space requires it.
