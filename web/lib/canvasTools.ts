// A canvas's Tools column (web/lib/toolbarColumn.ts): what a press on the
// stage does. The Selection brush shares an area with the Marquee, Lasso
// and Magic wand, so it stays available even where the Brush can't paint.
//
// A tool with more than one shape holds them in a menu: pointing at its button
// opens it in the tooltip's place, and a click on the tool in use, or a
// right-click any time, opens it to stay.
import type { GradientType } from "../../src/protocol/canvasGradient.ts";
import type { ShapeName } from "../../src/protocol/canvasShape.ts";
import type { MenuItem } from "../services/menus.ts";
import type { PenTool } from "./canvasPen.ts";
import type { PickerMenus } from "./picker.ts";
import {
  columnButton,
  columnLine,
  createToolbarColumn,
  hideColumn,
  setColumnGlyph,
  showColumn,
} from "./toolbarColumn.ts";
import { TOOLTIP_DELAY_MS } from "./tooltip.ts";

export type CanvasTool =
  | "move"
  | "marquee"
  | "lasso"
  | "wand"
  | "selectionBrush"
  | "brush"
  | "eraser"
  | "cloneStamp"
  | "pen"
  | "type"
  | "shape"
  | "gradient"
  | "hand";
export type MarqueeShape = "rectangle" | "ellipse";
export type LassoShape = "freehand" | "polygon";
/** What the Shape tool draws: every shape but a path, which the Pen does. */
export type ToolShape = Exclude<ShapeName, "path">;

export interface CanvasToolState {
  tool: CanvasTool;
  marquee: MarqueeShape;
  lasso: LassoShape;
  pen: PenTool;
  shape: ToolShape;
  gradient: GradientType;
}

interface Shape {
  id: string;
  // The menu row's name, and the button's with " tool" after it.
  name: string;
  glyph: string;
}

interface ToolEntry {
  tool: CanvasTool;
  command: string;
  // The command's name, and its key.
  label: string;
  key: string;
  shapes: readonly Shape[];
  // Where a tool with shapes keeps the one in use.
  shapeOf?: "marquee" | "lasso" | "pen" | "shape" | "gradient";
  menuLabel?: string;
  // Changes the layers, so it needs a canvas that can change.
  adds?: true;
}

export const CANVAS_TOOLS: readonly ToolEntry[] = [
  {
    tool: "move",
    command: "canvas.moveTool",
    label: "Move tool",
    key: "V",
    shapes: [{ id: "move", name: "Move", glyph: "move" }],
  },
  {
    tool: "marquee",
    command: "canvas.marqueeTool",
    label: "Marquee tool",
    key: "M",
    shapeOf: "marquee",
    menuLabel: "Marquee tools",
    shapes: [
      { id: "rectangle", name: "Rectangle marquee", glyph: "marquee" },
      { id: "ellipse", name: "Ellipse marquee", glyph: "marquee-ellipse" },
    ],
  },
  {
    tool: "lasso",
    command: "canvas.lassoTool",
    label: "Lasso tool",
    key: "L",
    shapeOf: "lasso",
    menuLabel: "Lasso tools",
    shapes: [
      { id: "freehand", name: "Lasso", glyph: "lasso" },
      { id: "polygon", name: "Polygon lasso", glyph: "lasso-polygon" },
    ],
  },
  {
    tool: "wand",
    command: "canvas.wandTool",
    label: "Magic wand tool",
    key: "W",
    shapes: [{ id: "wand", name: "Magic wand", glyph: "magic-wand" }],
  },
  {
    tool: "selectionBrush",
    command: "canvas.selectionBrushTool",
    label: "Selection brush tool",
    key: "Q",
    shapes: [{ id: "selectionBrush", name: "Selection brush", glyph: "selection-brush" }],
  },
  {
    tool: "brush",
    command: "canvas.brushTool",
    label: "Brush tool",
    key: "B",
    adds: true,
    shapes: [{ id: "brush", name: "Brush", glyph: "brush" }],
  },
  {
    tool: "eraser",
    command: "canvas.eraserTool",
    label: "Eraser tool",
    key: "E",
    adds: true,
    shapes: [{ id: "eraser", name: "Eraser", glyph: "eraser" }],
  },
  {
    tool: "cloneStamp",
    command: "canvas.cloneStampTool",
    label: "Clone Stamp tool",
    key: "S",
    adds: true,
    shapes: [{ id: "cloneStamp", name: "Clone Stamp", glyph: "clone-stamp" }],
  },
  {
    tool: "pen",
    command: "canvas.penTool",
    label: "Pen tool",
    key: "P",
    adds: true,
    shapeOf: "pen",
    menuLabel: "Pen tools",
    shapes: [
      { id: "pen", name: "Pen", glyph: "pen" },
      { id: "freeform", name: "Freeform pen", glyph: "pen-freeform" },
      { id: "curvature", name: "Curvature pen", glyph: "pen-curvature" },
    ],
  },
  {
    tool: "type",
    command: "canvas.typeTool",
    label: "Type tool",
    key: "T",
    adds: true,
    shapes: [{ id: "type", name: "Type", glyph: "type" }],
  },
  {
    tool: "shape",
    command: "canvas.shapeTool",
    label: "Shape tool",
    key: "U",
    adds: true,
    shapeOf: "shape",
    menuLabel: "Shape tools",
    shapes: [
      { id: "rectangle", name: "Rectangle", glyph: "shape-rectangle" },
      { id: "ellipse", name: "Ellipse", glyph: "shape-ellipse" },
      { id: "triangle", name: "Triangle", glyph: "shape-triangle" },
      { id: "polygon", name: "Polygon", glyph: "shape-polygon" },
      { id: "star", name: "Star", glyph: "star" },
      { id: "line", name: "Line", glyph: "shape-line" },
    ],
  },
  {
    tool: "gradient",
    command: "canvas.gradientTool",
    label: "Gradient tool",
    // G alone shows and hides the guides, as on a still and a video.
    key: "Shift+G",
    adds: true,
    shapeOf: "gradient",
    menuLabel: "Gradient tools",
    shapes: [
      { id: "linear", name: "Linear gradient", glyph: "gradient-linear" },
      { id: "radial", name: "Radial gradient", glyph: "gradient-radial" },
    ],
  },
  {
    tool: "hand",
    command: "canvas.handTool",
    label: "Hand tool",
    key: "H",
    shapes: [{ id: "hand", name: "Hand", glyph: "hand" }],
  },
];

export const TOGGLE_TOOLS = "canvas.toggleTools";

// With one tool's menu open from pointing at it, how long another waits to
// open its own: a pointer on its way to the open menu may cross that button.
const SWITCH_DELAY_MS = 300;

export interface CanvasToolColumnDeps {
  contextMenu: PickerMenus;
  // A command's chord as a user reads it, for a button's tooltip.
  shortcutFor(command: string): string | undefined;
  state(): CanvasToolState;
  // Picks `tool`, in `shape` for one that has shapes.
  pick(tool: CanvasTool, shape?: string): void;
  // Whether a tool can add a layer: the canvas can change.
  canAdd(): boolean;
  // Turns the column off, as ⋮'s Tools does.
  close(): void;
}

export interface CanvasToolColumn {
  readonly element: HTMLElement;
  show(on: boolean, slide: boolean): void;
  // Presses the tool in use, in the shape in use.
  update(): void;
  // Presses `tool` in the picked one's place, which stays picked: what a held
  // button does for as long as it is down. Undefined presses the picked one.
  light(tool: CanvasTool | undefined): void;
  // Draws the Lasso's button as the Polygon lasso's while Alt makes it draw as
  // one. Its name, menu and pick stay the Lasso's.
  straighten(on: boolean): void;
  dispose(): void;
}

export function createCanvasToolColumn(deps: CanvasToolColumnDeps): CanvasToolColumn {
  const element = createToolbarColumn("canvas-tools", "Tools");

  const shapeIn = (entry: ToolEntry): Shape => {
    const held = entry.shapeOf && deps.state()[entry.shapeOf];
    return entry.shapes.find((shape) => shape.id === held) ?? entry.shapes[0];
  };

  // The button whose menu pointing at it opened, and the wait before one does.
  let pointedAt: HTMLButtonElement | undefined;
  let waiting = 0;
  const openFromHover = () => pointedAt !== undefined && deps.contextMenu.isOpen(pointedAt);
  const stopWaiting = () => window.clearTimeout(waiting);

  function waitToOpen(entry: ToolEntry, button: HTMLButtonElement): void {
    stopWaiting();
    waiting = window.setTimeout(
      () => {
        if (button.disabled || deps.contextMenu.isOpen(button)) return;
        // Only a press closes a menu a press opened.
        if (deps.contextMenu.isOpen() && !openFromHover()) return;
        openShapes(entry, button, true);
      },
      openFromHover() ? SWITCH_DELAY_MS : TOOLTIP_DELAY_MS,
    );
  }

  // A press while pointing has the menu open keeps it open; the next closes it.
  function pressShapes(entry: ToolEntry, button: HTMLButtonElement): void {
    if (deps.contextMenu.isOpen(button) && !openFromHover()) deps.contextMenu.close();
    else openShapes(entry, button, false);
  }

  function openShapes(entry: ToolEntry, button: HTMLButtonElement, onHover: boolean): void {
    pointedAt = onHover ? button : undefined;
    const chord = deps.shortcutFor(entry.command);
    const items: MenuItem[] = entry.shapes.map((shape) => ({
      label: shape.name,
      glyph: `var(--icon-${shape.glyph})`,
      shortcut: chord,
      checked: () => deps.state().tool === entry.tool && shapeIn(entry).id === shape.id,
      run: () => deps.pick(entry.tool, shape.id),
    }));
    deps.contextMenu.open({
      items,
      anchor: button,
      beside: true,
      picker: true,
      onHover,
      ariaLabel: entry.menuLabel ?? "",
    });
  }

  const buttons = CANVAS_TOOLS.map((entry) => {
    const grouped = entry.shapes.length > 1;
    const button = columnButton(
      `canvas-tools-button icon-choice${grouped ? " toolbar-column-menu" : ""}`,
      "",
      entry.shapes[0].glyph,
    );
    button.dataset.tool = entry.tool;
    button.setAttribute("aria-pressed", "false");
    if (grouped) button.setAttribute("aria-haspopup", "menu");
    button.addEventListener("click", () => {
      stopWaiting();
      if (grouped && deps.state().tool === entry.tool) {
        pressShapes(entry, button);
        return;
      }
      if (deps.contextMenu.isOpen(button)) deps.contextMenu.close();
      deps.pick(entry.tool);
    });
    if (grouped) {
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        stopWaiting();
        pressShapes(entry, button);
      });
      // As a tooltip does, it passes over a touch and a drag crossing the column.
      button.addEventListener("pointerenter", (event) => {
        if (event.pointerType !== "touch" && event.buttons === 0) waitToOpen(entry, button);
      });
      button.addEventListener("pointerleave", stopWaiting);
    }
    return { entry, button };
  });

  // At the column's foot, as the Format column ends.
  const close = columnButton("canvas-tools-close", "Close", "x");
  close.addEventListener("click", () => deps.close());
  element.append(...buttons.map(({ button }) => button), columnLine(), close);

  let lit: CanvasTool | undefined;
  let straight = false;
  function glyphOf(entry: ToolEntry, shape: Shape): string {
    const { tool, lasso } = deps.state();
    const stoodIn = straight && entry.tool === "lasso" && tool === "lasso" && lasso === "freehand";
    return stoodIn ? "lasso-polygon" : shape.glyph;
  }

  function update(): void {
    const tool = lit ?? deps.state().tool;
    for (const { entry, button } of buttons) {
      const shape = shapeIn(entry);
      const label = `${shape.name} tool`;
      button.setAttribute("aria-label", label);
      setColumnGlyph(button, glyphOf(entry, shape));
      button.setAttribute("aria-pressed", String(tool === entry.tool));
      if (entry.adds) button.disabled = !deps.canAdd();
      // A disabled tool opens no menu, so its tooltip names it.
      if (entry.shapes.length > 1 && !button.disabled) button.dataset.tooltipOn = "focus";
      else delete button.dataset.tooltipOn;
      const chord = deps.shortcutFor(entry.command);
      if (chord) button.dataset.tooltip = `${label} (${chord})`;
      else delete button.dataset.tooltip;
    }
    const chord = deps.shortcutFor(TOGGLE_TOOLS);
    if (chord) close.dataset.tooltip = `Close (${chord})`;
    else delete close.dataset.tooltip;
  }

  function closeShapes(): void {
    stopWaiting();
    if (buttons.some(({ button }) => deps.contextMenu.isOpen(button))) deps.contextMenu.close();
  }

  function show(on: boolean, slide: boolean): void {
    if (!on) {
      closeShapes();
      hideColumn(element, slide);
      return;
    }
    update();
    showColumn(element, slide);
  }

  return {
    element,
    show,
    update,
    light(tool) {
      lit = tool;
      update();
    },
    straighten(on) {
      if (straight === on) return;
      straight = on;
      update();
    },
    dispose: closeShapes,
  };
}
