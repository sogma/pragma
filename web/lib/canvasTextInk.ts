// A browser may lack a family installed on the host. Keep the host's
// positioned glyphs intact through a drag, including the blank space
// around them that sets the pivot.
import type {
  CanvasLayerFont,
  CanvasTextOutlinesRequestBody,
  CanvasTextOutlinesResponse,
  CanvasTextSetting,
} from "../../src/protocol/api.ts";
import { linesLetters } from "../../src/protocol/textWeight.ts";
import type { VignetteFrame } from "../../src/protocol/vignette.ts";

type FetchOutlines = (body: CanvasTextOutlinesRequestBody, signal: AbortSignal) => Promise<CanvasTextOutlinesResponse>;

interface Ink {
  image: HTMLImageElement;
  layout: Omit<NonNullable<CanvasTextOutlinesResponse>, "svg">;
  size: number;
}

/** The element with the layer's box, and what in it holds the glyphs: the
 * element itself, or a mask's inner box. */
export interface InkPlace {
  item: HTMLElement;
  content: HTMLElement;
}

interface Drawing {
  item: HTMLElement;
  key: string;
  style: string;
  abort: AbortController;
  pending: boolean;
  /** Its first glyphs under way; a preview's wait on a timer instead. */
  loading?: Promise<void>;
  timer?: number;
  ink?: Ink;
}

// A corner drag scales the existing paths immediately. The final size
// gets fresh outlines since variable fonts can change with optical size.
function place({ item, content }: InkPlace, { image, layout, size }: Ink, layer: CanvasTextSetting): VignetteFrame {
  const scale = layer.size / size;
  item.style.width = `${layer.width ?? layout.boxWidth * scale}px`;
  item.style.height = `${layout.boxHeight * scale}px`;
  image.style.left = `${layout.left * scale}px`;
  image.style.top = `${layout.top * scale}px`;
  image.style.width = `${layout.width * scale}px`;
  image.style.height = `${layout.height * scale}px`;
  if (image.parentElement !== content) content.replaceChildren(image);
  const { x, y, width, height } = layout.frame;
  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale };
}

function release(drawing: Drawing, keep?: Ink): void {
  window.clearTimeout(drawing.timer);
  drawing.abort.abort();
  if (drawing.ink && drawing.ink !== keep) URL.revokeObjectURL(drawing.ink.image.src);
}

export function createCanvasTextInk(fetchOutlines: FetchOutlines, settled: () => void) {
  const drawings = new Map<string, Drawing>();
  const pending = () => [...drawings.values()].some((each) => each.pending);

  async function load(drawing: Drawing, body: CanvasTextOutlinesRequestBody): Promise<void> {
    const { signal } = drawing.abort;
    // Give images whose src was just set a chance to start before a
    // page of text fills the browser's connections with outline requests.
    await Promise.resolve();
    if (signal.aborted) return;
    let url: string | undefined;
    let ink: Ink | undefined;
    try {
      const result = await fetchOutlines(body, signal);
      if (result && !signal.aborted) {
        const { svg, ...layout } = result;
        const image = document.createElement("img");
        image.className = "canvas-text-ink";
        image.alt = body.layer.text;
        image.draggable = false;
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        image.src = url;
        await image.decode();
        if (!signal.aborted) {
          ink = { image, layout, size: body.layer.size };
          url = undefined;
        }
      }
    } catch {
      // A failed preview leaves the editable browser text in place.
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
    if (signal.aborted) return;
    if (drawing.ink) URL.revokeObjectURL(drawing.ink.image.src);
    drawing.ink = ink;
    drawing.pending = false;
    if (!pending()) settled();
  }

  /** Draws the layer's glyphs in its place, or its text while they load. The
   * glyphs' picture has blank margins a browser counts as painted, so the box
   * a vignette fills comes back with them. */
  function draw(
    id: string,
    at: InkPlace,
    path: string,
    layer: CanvasTextSetting,
    file: CanvasLayerFont | undefined,
    preview: boolean,
  ): VignetteFrame | undefined {
    const { text, font, fontFamily, weight, thicken, size, width, align, lineHeight, tracking, color, stroke } = layer;
    const style = {
      text,
      font,
      fontFamily,
      weight,
      thicken,
      align,
      lineHeight,
      tracking,
      color,
      stroke: stroke && !stroke.hidden && linesLetters(stroke, layer) ? stroke : undefined,
    };
    const signature = JSON.stringify([path, file?.path, file?.version, style, width === undefined]);
    const key = `${size}/${width}/${signature}`;
    const { item, content } = at;
    let drawing = drawings.get(id);
    if (drawing?.key !== key) {
      const old = drawing?.style === signature ? drawing.ink : undefined;
      const ink =
        old && (width === undefined || Math.ceil((old.layout.boxWidth * size) / old.size) === width) ? old : undefined;
      if (drawing) release(drawing, ink);
      const next: Drawing = { item, key, style: signature, ink, pending: !!text.trim(), abort: new AbortController() };
      drawings.set(id, next);
      drawing = next;
      if (next.pending) {
        const render = () => load(next, { path, layer: { ...style, size, width } });
        if (preview) next.timer = window.setTimeout(() => void render(), 50);
        else next.loading = render();
      }
    }
    drawing.item = item;
    if (drawing.ink) return place(at, drawing.ink, layer);
    content.textContent = text;
    return undefined;
  }

  function prune(items?: ReadonlyMap<string, HTMLElement>): void {
    for (const [id, drawing] of drawings) {
      if (items?.get(id) === drawing.item) continue;
      release(drawing);
      drawings.delete(id);
    }
  }

  /** The glyphs each layer waits for, those that have come too. */
  const arrivals = () => [...drawings.values()].flatMap(({ loading }) => loading ?? []);

  return { draw, prune, pending, arrivals };
}
