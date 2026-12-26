interface PictureSource {
  settledRevision(path: string): string | undefined;
  fetchPicture(path: string, revision: string): Promise<Blob>;
}

// The saved PNG replaces the live drawing only after it decodes. Keep
// the layer elements underneath for picking, measurement and typing.
export function createCanvasProof(box: HTMLElement, source: PictureSource, failed: () => void) {
  let shown: HTMLImageElement | undefined;
  let timer = 0;
  let generation = 0;
  let drawing = false;
  let waiting: (() => void) | undefined;

  function clear(): void {
    ++generation;
    window.clearTimeout(timer);
    waiting = undefined;
    shown?.remove();
    shown = undefined;
  }

  async function draw(path: string, request: number): Promise<void> {
    // A slow flatten should never queue a picture per intermediate edit.
    if (drawing) {
      waiting = () => void draw(path, request);
      return;
    }
    drawing = true;
    try {
      const revision = source.settledRevision(path);
      if (!revision) return;
      const blob = await source.fetchPicture(path, revision);
      if (request !== generation) return;
      const image = document.createElement("img");
      image.alt = "";
      image.className = "canvas-proof";
      image.draggable = false;
      image.src = URL.createObjectURL(blob);
      try {
        await image.decode();
        if (request !== generation || source.settledRevision(path) !== revision) return;
        box.after(image);
        shown = image;
      } finally {
        URL.revokeObjectURL(image.src);
      }
    } catch {
      if (request === generation) failed();
    } finally {
      drawing = false;
      const next = waiting;
      waiting = undefined;
      next?.();
    }
  }

  function schedule(path: string): void {
    clear();
    const request = generation;
    timer = window.setTimeout(() => void draw(path, request), 150);
  }

  return { clear, schedule, showing: () => !!shown };
}
