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

Open [[poster.canvas.html|Poster]], a canvas of three linked images and a title. Drag a layer to move it or a corner of the selection to scale it. The birds come from `images/birds.svg`, a vector image that stays sharp at any size.

Open **Canvas** in the left sidebar to see **Layers**. Drag a row to reorder it or move it into a group. Click its eye to hide it, or right-click to rename, duplicate or delete it. Click **+** beside Layers to add an image, text, an adjustment or a group.

Select a row to see its settings in the **Controls** tab on the right. If the layer list is hidden, **Show in Layers** brings it back. Try these changes to the poster.

- Under **Birds**, turn on **Solid color** to make the birds white. Select the adjustment and click its swatch in Controls to try another color.
- Double-click **Morning light** on the canvas to edit the title. Drag a side of its box to change the line breaks. Set its font, weight, size, color and alignment in Controls. You can use a font file in your space or a font installed on your computer.
- The sun in the **Light** group uses Screen mode to lighten the sky. Change the group's **Blend** from **Pass through** to **Normal** to stop the sun blending with the sky.
- Select **Saturation**. It deepens the colors of the sun and sky beneath it, leaving the birds and title above it alone. Click **Compare** beside Layers and drag the divider to see the poster without Saturation on the left and with it on the right. Click **Compare** again to close the split.
- Turn on **Levels** and select its row. Drag the gray input handle left to brighten the midtones in the sky or right to darken them. Hide Levels, then turn on **Curves** and select its row. The S-shaped RGB curve deepens the shadows and brightens the highlights. Drag a point or switch to **B** to adjust blue alone.
- Click the eye beside **Black and white** to see the poster in Panchromatic. Pick another look from the **LUT** list, including a `.cube` file in your space.
- If you replace `images/sky.jpg`, the poster shows the new sky and marks **Sky** as **Changed** in Layers. To clear the warning, unlock **Sky**, select its row and click **Accept change** in Controls.

Choose `⋮` › **Canvas size…** to resize the canvas around an anchor or pick **Infinite** to let it grow and shrink to fit the layers.

Use `⋮` › **Export…** to save a flattened image as PNG, JPEG, WebP or OpenEXR in the space, in a library or on your device. Under **Bit depth**, PNG offers **8-bit** and **16-bit**. OpenEXR offers **16-bit float** and **32-bit float**.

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

In Story Expander, the toolbar's **Switch to Graph mode** toggle, left of `⋮`, shows the wiring. Template Variables fills the Scene prompt's placeholders with the starter and the dials' direction. Prompt passes the result to Generate Text, and Show Text displays the scene. Edit the Scene prompt's text to change what the AI is told.

In the toolkit, a click starts at its Button and runs only the branch wired after it. To try a change without leaving the Flow, open [[sample-scene]] beside it, select a sentence, and click **Run** on the Button's card. Each Button's description appears on hover; right-click its node title and pick **Description…** to edit it.

In the form, drag a tile by its title to move it or by its corner to resize it. With a title focused, Alt+Arrow and Alt+Shift+Arrow do the same.

The links here are `[[wikilinks]]`: paths read from this note's folder, with `.md` optional. Type `[[` to pick a file or folder. Picks are relative within a scope and written from the space root across scopes. A folder whose `AGENTS.md` has `pragma:` in its frontmatter opens a scope, so links within it keep working when the folder moves or opens on its own.

Delete this folder once you don't need the example anymore; nothing else in the space requires it.
