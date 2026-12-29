// A PDF's pages in the theme's colors, for the PDF pane's frame, which takes
// this module as text (pdfFrame.js). A page is recolored on its own canvas as
// its drawing ends, before the viewer shows it, so nothing white shows first.
// PDF.js then draws the page's pictures again by themselves, and wherever
// they are the page keeps what it printed.
//
// PDF.js's own `pageColors` is no substitute: it takes every color to gray
// and turns photos into negatives.

// A step's part in a drawing of the pictures alone.
const SKIP = 0;
const RUN = 1;
// A path painted and clipped to in one step: the clip, without the paint.
const CLIP = 2;

// The bit of a text rendering mode that adds the letters to the clip.
const LETTERS_CLIP = 4;

// Paper-like pictures that cover this much of a page between them are the
// page itself: a scan, whole or in strips.
const SCANNED = 0.85;

const IDENTITY = [1, 0, 0, 1, 0, 0];
const UNIT = [0, 0, 1, 1];

const noBox = () => [Infinity, Infinity, -Infinity, -Infinity];
const areaOf = ([left, top, right, bottom]) => (right - left) * (bottom - top);

/** Which of a page's drawing steps place its pictures: `steps` is each step's
 * part in drawing them alone, `box` the part of the canvas they reach, and
 * `paper` the share of the page its paper-like ones cover. `place` is where
 * the page is drawn: its matrix, and its own box and the canvas's in canvas
 * pixels. `kindOf` says of a picture "photo", "paper" or nothing, for ink. */
export function pictureSteps({ OPS, Util }, { fnArray, argsArray }, place, kindOf) {
  const steps = new Uint8Array(fnArray.length).fill(RUN);
  const box = noBox();
  const start = { matrix: place.matrix, clip: place.page, lettersClip: false, pattern: undefined };
  let paper = 0;
  let state = { ...start };
  // What is saved and not yet restored. One that places no picture is left
  // out whole, its groups and soft masks with it.
  const scopes = [];
  let masks = 0;
  let clipping = false;

  const pictures = new Set([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageXObjectRepeat,
    OPS.paintInlineImageXObjectGroup,
  ]);
  const fills = new Set([
    OPS.fill,
    OPS.eoFill,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);

  const boxOf = (rect, matrix) => {
    const area = noBox();
    Util.axialAlignedBoundingBox(rect, matrix, area);
    return area;
  };
  const clipTo = (rect, matrix = state.matrix) => {
    state.clip = state.clip && Util.intersect(state.clip, boxOf(rect, matrix));
  };

  function begin(index, closes, mask = false) {
    scopes.push({ index, closes, mask, before: state, places: false });
    state = { ...state };
    if (mask) masks++;
  }

  function end(index, fn) {
    clipping = false;
    const scope = scopes.pop();
    if (!scope) return;
    state = scope.before;
    if (scope.mask) masks--;
    else if (masks > 0) return;
    // Closed by another kind's end, as in a malformed page: kept, since what
    // it left open is still to come.
    else if (!scope.places && scope.closes === fn) steps.fill(SKIP, scope.index, index + 1);
    else if (scopes.length > 0) scopes.at(-1).places = true;
  }

  function show(index, kind, area, size = areaOf(area)) {
    const seen = kind && state.clip && Util.intersect(state.clip, area);
    if (!seen) return;
    if (kind === "paper") paper += Math.min(size, areaOf(seen));
    const drawn = Util.intersect(seen, place.canvas);
    if (!drawn) return;
    Util.rectBoundingBox(...drawn, box);
    steps[index] = RUN;
    if (scopes.length > 0) scopes.at(-1).places = true;
  }

  function showPicture(index, source, places) {
    steps[index] = SKIP;
    const kind = kindOf(source);
    for (const at of kind ? places : []) {
      const matrix = Util.transform(state.matrix, at);
      show(index, kind, boxOf(UNIT, matrix), Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
    }
  }

  // A web page's tiled or cropped photo is often a pattern that paints it.
  function patternKind([type, , list]) {
    if (type !== "TilingPattern") return undefined;
    const kinds = list.fnArray.map((fn, index) => (pictures.has(fn) ? kindOf(list.argsArray[index][0]) : undefined));
    return kinds.includes("photo") ? "photo" : kinds.find(Boolean);
  }

  for (let index = 0; index < fnArray.length; index++) {
    const fn = fnArray[index];
    const args = argsArray[index];
    switch (fn) {
      case OPS.save:
        begin(index, OPS.restore);
        continue;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
      case OPS.endAnnotation:
        end(index, fn);
        continue;
      case OPS.paintFormXObjectBegin:
        begin(index, OPS.paintFormXObjectEnd);
        if (args[0]) state.matrix = Util.transform(state.matrix, args[0]);
        if (args[1]) clipTo(args[1]);
        continue;
      case OPS.beginGroup: {
        const { smask, bbox, matrix } = args[0];
        begin(index, OPS.endGroup, Boolean(smask));
        if (bbox) clipTo(bbox, matrix ? Util.transform(state.matrix, matrix) : state.matrix);
        continue;
      }
      case OPS.beginAnnotation: {
        const [, rect, shift, turn, ownCanvas] = args;
        scopes.length = 0;
        masks = 0;
        state = { ...start };
        begin(index, OPS.endAnnotation);
        // One with a canvas of its own isn't drawn on the page.
        if (ownCanvas) state.clip = null;
        else if (rect) clipTo(rect);
        state.matrix = Util.transform(Util.transform(state.matrix, shift), turn);
        continue;
      }
    }
    // A soft mask is made of ink and pictures alike, and fades what comes
    // after it only if it is drawn whole.
    if (masks > 0) continue;
    switch (fn) {
      case OPS.transform:
        state.matrix = Util.transform(state.matrix, args);
        break;
      case OPS.clip:
      case OPS.eoClip:
        clipping = true;
        break;
      case OPS.constructPath: {
        const [paint, , bounds] = args;
        const area = bounds && boxOf(bounds, state.matrix);
        if (paint !== OPS.endPath) steps[index] = clipping ? CLIP : SKIP;
        if (area && fills.has(paint)) show(index, state.pattern, area);
        if (clipping) state.clip = area && state.clip && Util.intersect(state.clip, area);
        clipping = false;
        break;
      }
      case OPS.setFillColorN:
        state.pattern = patternKind(args);
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillTransparent:
        state.pattern = undefined;
        break;
      case OPS.setTextRenderingMode:
        state.lettersClip = (args[0] & LETTERS_CLIP) !== 0;
        break;
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText:
        if (!state.lettersClip) steps[index] = SKIP;
        break;
      case OPS.shadingFill:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintSolidColorImageMask:
        steps[index] = SKIP;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        showPicture(index, args[0], [IDENTITY]);
        break;
      case OPS.paintImageXObjectRepeat: {
        const [source, width, height, corners] = args;
        const places = [];
        for (let n = 0; n < corners.length; n += 2) places.push([width, 0, 0, height, corners[n], corners[n + 1]]);
        showPicture(index, source, places);
        break;
      }
      case OPS.paintInlineImageXObjectGroup: {
        const [source, places] = args;
        showPicture(
          index,
          source,
          places.map(({ transform }) => transform),
        );
        break;
      }
    }
  }
  return { steps, box: box[0] <= box[2] ? box : undefined, paper: paper / areaOf(place.page) };
}

// A page's pixels run to tens of megabytes, too many to wait for a collection.
const release = ({ canvas }) => {
  canvas.width = canvas.height = 0;
};

const css = (rgb) => `rgb(${rgb.map((channel) => Math.max(0, channel)).join(" ")})`;

// How long PDF.js draws before it shows a page half done, by its own default.
const UNFINISHED_MS = 500;

/** Recolors the pages `viewer` draws while a theme is set. `pdfjs` is the
 * library that draws them. */
export function createPageColors(pdfjs, viewer) {
  const { OPS, Util } = pdfjs;
  // The page's color and the ink's, as [r, g, b], and whether the page is the
  // darker of the two.
  let theme;
  const followed = new WeakSet();
  const darkPages = new WeakMap();
  const kinds = new WeakMap();

  const PROBE = 24;
  const probe = new OffscreenCanvas(PROBE, PROBE).getContext("2d", { willReadFrequently: true });

  const rgbOf = (color) => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    return [...probe.getImageData(0, 0, 1, 1).data.subarray(0, 3)];
  };

  // What an image is made of, as shares from 0 to 1: how much is see-through,
  // and of the rest how much is light and paper-like. `cover` is drawn over it
  // first and leaves nothing to see there.
  function look(image, cover) {
    probe.clearRect(0, 0, PROBE, PROBE);
    probe.drawImage(image, 0, 0, PROBE, PROBE);
    if (cover) {
      const [across, down] = [PROBE / image.width, PROBE / image.height];
      probe.globalCompositeOperation = "destination-out";
      probe.drawImage(cover.canvas, cover.left * across, cover.top * down, cover.width * across, cover.height * down);
      probe.globalCompositeOperation = "source-over";
    }
    const { data } = probe.getImageData(0, 0, PROBE, PROBE);
    let [clear, solid, light, paper] = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      const [red, green, blue, alpha] = data.subarray(i, i + 4);
      const lightness = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      if (alpha < 250) clear++;
      solid += alpha;
      if (lightness > 110) light += alpha;
      if (lightness > 170 && Math.max(red, green, blue) - Math.min(red, green, blue) < 40) paper += alpha;
    }
    return { clear: clear / PROBE ** 2, light: light / (solid || 1), paper: paper / (solid || 1) };
  }

  // A see-through picture nearly all dark, or nearly all white, is a logo, a
  // drawing or a shadow, and takes the theme as ink does.
  function kindOfImage(image) {
    const { clear, light, paper } = look(image);
    const solid = clear <= 0.05;
    if (!solid && (light < 0.2 || paper > 0.8)) return undefined;
    return solid && paper > 0.6 ? "paper" : "photo";
  }

  function kindOf(page, source) {
    const named = typeof source === "string";
    const objects = named && source.startsWith("g_") ? page.commonObjs : page.objs;
    const image = named ? objects.has(source) && objects.get(source) : source;
    if (!image) return undefined;
    if (!image.bitmap) return "photo";
    if (!kinds.has(image.bitmap)) kinds.set(image.bitmap, kindOfImage(image.bitmap));
    return kinds.get(image.bitmap);
  }

  // Where on the canvas the page's pictures are, in whole pixels with one to
  // spare, since PDF.js moves an upright picture to whole ones; undefined
  // where it has none.
  function findPictures(page, { canvas, transform, viewport }, list) {
    const scale = transform ?? IDENTITY;
    const area = noBox();
    Util.axialAlignedBoundingBox([0, 0, viewport.width, viewport.height], scale, area);
    const place = {
      matrix: Util.transform(scale, viewport.transform),
      page: area,
      canvas: [0, 0, canvas.width, canvas.height],
    };
    let found = pictureSteps(pdfjs, list, place, (source) => kindOf(page, source));
    if (found.paper > SCANNED) {
      const photo = (source) => (kindOf(page, source) === "photo" ? "photo" : undefined);
      found = pictureSteps(pdfjs, list, place, photo);
    }
    if (!found.box) return undefined;
    const [left, top] = found.box.map((side) => Math.floor(side) - 1);
    const [, , right, bottom] = found.box.map((side) => Math.ceil(side) + 1);
    return { steps: found.steps, left, top, width: right - left, height: bottom - top };
  }

  // On a canvas of a page's own kind: an offscreen one cuts a clip's edge
  // without smoothing it, which leaves a rough line around the picture.
  function drawPictures(render, params, list, { steps, left, top, width, height }) {
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const task = render({
      ...params,
      canvas,
      transform: Util.transform([1, 0, 0, 1, -left, -top], params.transform ?? IDENTITY),
      background: "transparent",
      // The page's own map holds the canvases its annotations are shown on.
      annotationCanvasMap: null,
      operationsFilter(index) {
        if (steps[index] === CLIP) {
          // PDF.js reads the step as this returns. Another drawing of the page
          // shares the list, and runs only after the step is put back.
          const args = list.argsArray[index];
          list.argsArray[index] = [OPS.endPath, ...args.slice(1)];
          queueMicrotask(() => {
            list.argsArray[index] = args;
          });
        }
        return steps[index] !== SKIP;
      },
    });
    return { context, task };
  }

  // Leaves what the page printed where its pictures are, words over them
  // included. Where one covers a pixel only in part, the rest is white paper,
  // traded for the theme's: kept, it would draw a light line around it.
  function cutOut(pictures, printed, { left, top, width, height }) {
    const covered = pictures.getImageData(0, 0, width, height).data;
    const cut = printed.getImageData(left, top, width, height);
    const { data } = cut;
    const [red, green, blue] = theme.page.map((channel) => (255 - channel) / 255);
    for (let i = 0; i < data.length; i += 4) {
      const bare = 255 - covered[i + 3];
      if (bare === 255) data[i + 3] = 0;
      else if (bare > 0) {
        data[i] -= bare * red;
        data[i + 1] -= bare * green;
        data[i + 2] -= bare * blue;
      }
    }
    pictures.putImageData(cut, 0, 0);
  }

  // Black on white becomes the theme's ink on its page. For a dark page
  // lightness turns over and hue stays: the drawing inverted, then given the
  // hue it had. Blend modes, not a filter: a canvas has none in every browser,
  // and one takes twice as long.
  function recolor(context, printed) {
    const { page, ink, dark } = theme;
    const fill = (how, color) => {
      context.globalCompositeOperation = how;
      context.fillStyle = color;
      context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    };
    if (dark) {
      fill("difference", "#fff");
      context.globalCompositeOperation = "color";
      context.drawImage(printed.canvas, 0, 0);
    }
    const [low, high] = dark ? [page, ink] : [ink, page];
    fill("multiply", css(high.map((channel, i) => channel - low[i])));
    fill("lighter", css(low));
    context.globalCompositeOperation = "source-over";
  }

  // Whether the drawing was inverted. A page already dark is left as printed
  // in a dark theme, judged by what is outside its pictures: one dark photo
  // doesn't make a dark page. Part of a page goes by the whole's verdict.
  function adapt(page, canvas, whole, pictures, place) {
    if (whole) darkPages.set(page, look(canvas, pictures && { canvas: pictures.canvas, ...place }).light < 0.5);
    if (theme.dark && darkPages.get(page)) return false;
    const { width, height } = canvas;
    const context = canvas.getContext("2d");
    const printed = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    printed.drawImage(canvas, 0, 0);
    recolor(context, printed);
    if (pictures) {
      cutOut(pictures, printed, place);
      context.drawImage(pictures.canvas, place.left, place.top);
    }
    release(printed);
    return theme.dark;
  }

  // A stamp or a button may have a canvas of its own above the page, which
  // the frame's styles turn over with the links and fields, a photo aside.
  function markPhotos(canvases) {
    for (const canvas of canvases) canvas.toggleAttribute("data-photo", kindOfImage(canvas) === "photo");
  }

  function followPage(page) {
    if (followed.has(page)) return page;
    followed.add(page);
    const render = page.render.bind(page);
    page.render = (params) => {
      const view = viewer.getPageView(page.pageNumber - 1);
      const detail = view.detailView?.canvas === params.canvas ? view.detailView : undefined;
      // Half drawn, a page is still white.
      (detail ?? view).minDurationToUpdateCanvas = theme ? Infinity : UNFINISHED_MS;
      if (!theme) {
        if (!detail) view.div.removeAttribute("data-inverted");
        return render(params);
      }
      // The first context made settles a canvas's kind, and PDF.js would make
      // it opaque: letters get colored edges there, whose hue would turn over.
      params.canvas.getContext("2d", { willReadFrequently: true });
      let list;
      const task = render({
        ...params,
        operationsFilter(index, steps) {
          list = steps;
          return params.operationsFilter?.(index, steps) ?? true;
        },
      });
      let pictures;
      const adapted = task.promise.then(async () => {
        const place = list && findPictures(page, params, list);
        if (place) {
          pictures = drawPictures(render, params, list, place);
          await pictures.task.promise;
        }
        const inverted = adapt(page, params.canvas, !detail, pictures?.context, place);
        if (pictures) release(pictures.context);
        markPhotos([...(params.annotationCanvasMap?.values() ?? [])].flat());
        if (!detail) view.div.toggleAttribute("data-inverted", inverted);
      });
      // The viewer shows a page once its task's promise is kept, and cancels
      // the task to draw another: both take in the recoloring.
      const cancel = task.cancel.bind(task);
      Object.defineProperty(task, "promise", { value: adapted });
      task.cancel = (delay) => {
        pictures?.task.cancel(delay);
        cancel(delay);
      };
      return task;
    };
    return page;
  }

  // Every page is reset here: asked to draw again, the viewer only stretches
  // one zoomed past its canvas limit, which keeps the last theme's colors. A
  // page on screen stays until it is drawn again; any other would show the
  // last theme as it is scrolled to, so it goes.
  function redraw() {
    const stays = {
      keepAnnotationLayer: true,
      keepAnnotationEditorLayer: true,
      keepXfaLayer: true,
      keepTextLayer: true,
      keepCanvasWrapper: true,
    };
    for (let index = 0; index < viewer.pagesCount; index++) {
      const view = viewer.getPageView(index);
      if (!view.canvas) continue;
      const { top, bottom } = view.div.getBoundingClientRect();
      view.reset(bottom > 0 && top < window.innerHeight ? stays : undefined);
    }
    viewer.update();
  }

  return {
    /** Has the document's pages follow the theme, called before the viewer
     * is given the document. */
    follow(pdf) {
      const getPage = pdf.getPage.bind(pdf);
      pdf.getPage = async (number) => followPage(await getPage(number));
    },
    /** The theme's page and ink colors, as CSS, and whether it is dark;
     * undefined leaves pages as printed. */
    set(next) {
      const wanted = next && { page: rgbOf(next.page), ink: rgbOf(next.ink), dark: next.dark };
      if (JSON.stringify(wanted) === JSON.stringify(theme)) return;
      theme = wanted;
      const root = document.documentElement;
      if (theme) root.dataset.adapt = theme.dark ? "dark" : "light";
      else delete root.dataset.adapt;
      redraw();
    },
  };
}
