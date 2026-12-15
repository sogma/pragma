// The media panes: an image preview, a video player and an audio player, one
// family whose content is bytes, pointed straight at the raw-file route
// instead of fetched as JSON. None is editable, and none has a reading view
// to toggle: the reading view *is* what they render.
//
// The hover overlay of glanceable facts is two bars, in bands above and
// below the media, clear of the controls a player lays over a clip's foot;
// the player sits in a stage element its overlay is positioned against.

import type { AudioFormatResponse } from "../../../src/protocol/api.ts";
import { basenameOf } from "../../../src/protocol/rootedPath.ts";
import { rasterImageMediaTypeForPath } from "../../../src/protocol/types.ts";
import type { Waveform } from "../../../src/protocol/waveform.ts";
import {
  type ClipHeaderResponse,
  fetchFileRaw,
  getAudioFormat,
  getPixelFormat,
  getVideoFormat,
  headFileRaw,
  type PixelFormatResponse,
  rawFileUrl,
  trashMediaReads,
} from "../../core/apiClient.ts";
import { wireEntryDrag } from "../../core/paths.ts";
import { scopeOfTab } from "../../core/tabContext.ts";
import { type ContextView, createViewBinding } from "../../lib/contextView.ts";
import {
  appendMetaRow,
  createInspectorSection,
  formatDimensions,
  formatDuration,
  formatFileSize,
  formatFrameRate,
  must,
} from "../../lib/dom.ts";
import { createLevelMeter, type LevelMeter } from "../../lib/levelMeter.ts";
import {
  audioDetailRows,
  audioFormatText,
  clipDetailRows,
  clipFormatText,
  pictureDetailRows,
  pixelFormatRows,
  pixelFormatText,
} from "../../lib/mediaDetails.ts";
import {
  fitHud,
  guidesSwitch,
  hudBadges,
  hudCells,
  hudRoot,
  lookBadge,
  mediaFrame,
  mediaMenuOn,
  showTransparency,
} from "../../lib/mediaHud.ts";
import { moreOptionsButton } from "../../lib/moreOptionsButton.ts";
import { createPictureLayers, type PictureLayers } from "../../lib/pictureLayers.ts";
import { dragToScroll, keepClickedPoint, shownPercent, zoomFrom } from "../../lib/pictureZoom.ts";
import { describeLoaded, readSvgStandInSize } from "../../lib/svgSize.ts";
import { type GuidesChoice, toggleGuides } from "../../lib/videoGuides.ts";
import { type LutChoice, toggleLook } from "../../lib/videoLut.ts";
import { createVideoPlayer, type LoopChoice, type VideoPlayer, type VolumeChoice } from "../../lib/videoPlayer.ts";
import { createWaveformView, type LanesChoice, type WaveformView } from "../../lib/waveformView.ts";
import { contextView } from "../../services/contextPicks.ts";
import type { EditorPane, EditorPaneDescriptor } from "../../services/editorPanes.ts";
import type { ContextMenuService } from "../../services/menus.ts";
import { audioChannels, videoLoop, videoVolume } from "../../services/settings.ts";
import { type BadgeMenus, badgeMenus, moreOptionsMenu, TRASH_MEDIA_MENU } from "../../services/videoMenu.ts";
import { audioWaveforms, makeWaveform } from "../../services/waveforms.ts";

export interface MediaPaneDeps {
  // The raw-file route: a `src` for the bytes, and a HEAD against the same
  // URL — its Content-Length is the size an overlay shows, and it tells a
  // file that is gone from one the player cannot decode.
  rawFileUrl: (path: string) => string;
  headFile: (path: string) => Promise<Response>;
  /** For a file no operation takes by its path, as one in the trash, whose
   * name the reads above take in its place: the ⋮ opens `menu`, and nothing
   * drags the file or keeps its In/Out range. Anything acting on the path
   * would act on the space's file of that name. */
  pathless?: { menu: string };
}

export interface ImagePaneDeps extends MediaPaneDeps {
  // Color model and bit depth, read from the file's header by the server.
  pixelFormat: (path: string) => Promise<PixelFormatResponse>;
  // A GET against the raw-file route, for an SVG's own text.
  fetchFile: (path: string) => Promise<Response>;
  // Each context's guides and look; the pane shows its tab's.
  views: (context: string) => ContextView;
  // Where the overlay's More options menu opens.
  contextMenu: ContextMenuService;
}

export interface VideoPaneDeps extends MediaPaneDeps {
  // Codec and frame rate, read from the container's header by the server.
  videoFormat: (path: string) => Promise<ClipHeaderResponse>;
  loop: LoopChoice;
  volume: VolumeChoice;
  // Each context's guides and look; the pane shows its tab's.
  views: (context: string) => ContextView;
  // Where the player's More options menu opens.
  contextMenu: ContextMenuService;
}

export interface AudioPaneDeps extends MediaPaneDeps {
  // Codec, rate, depth, channels and length, read from the header by the server.
  audioFormat: (path: string) => Promise<AudioFormatResponse>;
  // The file's waveform, or undefined where none can be made.
  waveform: (path: string) => Promise<Waveform | undefined>;
  loop: LoopChoice;
  volume: VolumeChoice;
  lanes: LanesChoice;
  views: (context: string) => ContextView;
  contextMenu: ContextMenuService;
  // A new audio graph for the level meter to read the sound through; absent,
  // the meter stays at rest.
  audioGraph?: () => AudioContext;
}

const CHROME = { toolbar: false, readingView: false, statusbar: true, actions: [] } as const;

/** The pane's Info-tab section: the facts only the loaded bytes can answer.
 * Size, modified time and SHA-256 are the Info tab's own, for every kind. The
 * rows are created up front, empty, so whichever lookup finishes first cannot
 * decide the order they appear in. Returns each one's value element, by
 * label. */
function fillDetails(body: HTMLElement, labels: readonly string[]): Map<string, HTMLElement> {
  body.replaceChildren();
  const values = new Map<string, HTMLElement>();
  for (const label of labels) values.set(label, appendMetaRow(body, label, "…"));
  return values;
}

function detailsSection(title: string): { section: HTMLElement; body: HTMLElement } {
  const details = createInspectorSection(title);
  details.body.className = "meta-rows";
  return details;
}

/** A HEAD against the URL the element already points at: whether the file
 * is there at all — the one thing the element's own error event cannot tell
 * apart from bytes it cannot decode. A network failure is no answer, which
 * counts as there: it says nothing about the file. */
async function headOf(deps: MediaPaneDeps, path: string): Promise<Response | undefined> {
  try {
    return await deps.headFile(path);
  } catch {
    return undefined;
  }
}

// The routes are bound here, not handed in by the bootstrap: they are all
// either pane needs from the app. The pane factories still take them as
// deps, for tests.
function imageDeps(contextMenu: ContextMenuService): ImagePaneDeps {
  return {
    rawFileUrl,
    headFile: headFileRaw,
    pixelFormat: getPixelFormat,
    fetchFile: fetchFileRaw,
    views: contextView,
    contextMenu,
  };
}

function videoDeps(contextMenu: ContextMenuService): VideoPaneDeps {
  return {
    rawFileUrl,
    headFile: headFileRaw,
    videoFormat: getVideoFormat,
    loop: videoLoop,
    volume: videoVolume,
    views: contextView,
    contextMenu,
  };
}

export function imagePane(contextMenu: ContextMenuService): EditorPaneDescriptor {
  const deps = imageDeps(contextMenu);
  return { kind: "image", chrome: CHROME, create: () => createImagePane(deps) };
}

function audioDeps(contextMenu: ContextMenuService): AudioPaneDeps {
  return {
    rawFileUrl,
    headFile: headFileRaw,
    audioFormat: getAudioFormat,
    waveform: (path) => audioWaveforms().load(path),
    loop: videoLoop,
    volume: videoVolume,
    lanes: audioChannels,
    views: contextView,
    contextMenu,
    audioGraph: () => new AudioContext(),
  };
}

const NO_AUDIO_FORMAT: AudioFormatResponse = {
  codec: null,
  duration: null,
  sampleRate: null,
  bitDepth: null,
  channels: null,
  bitrate: null,
};

/** The image, video and audio panes reading a file at the top of the trash,
 * handed its name as their tab's path. A trashed file's waveform is made
 * for the look and kept nowhere: the host keeps them by a file's path. */
export function trashedMediaPanes(contextMenu: ContextMenuService): {
  image(): EditorPane;
  video(): EditorPane;
  audio(): EditorPane;
} {
  const trashed = { ...trashMediaReads, pathless: { menu: TRASH_MEDIA_MENU } };
  return {
    image: () => createImagePane({ ...imageDeps(contextMenu), ...trashed }),
    video: () => createVideoPane({ ...videoDeps(contextMenu), ...trashed }),
    audio: () =>
      createAudioPane({
        ...audioDeps(contextMenu),
        ...trashed,
        audioFormat: () => Promise.reject(new Error("No header read in the trash")),
        waveform: (name) => makeWaveform(trashMediaReads.rawFileUrl(name), name, NO_AUDIO_FORMAT),
      }),
  };
}

/** The media panes, whose overlays open their menus in `contextMenu`. */
export function mediaPanes(contextMenu: ContextMenuService): EditorPaneDescriptor[] {
  return [imagePane(contextMenu), videoPane(contextMenu), audioPane(contextMenu)];
}

export function audioPane(contextMenu: ContextMenuService): EditorPaneDescriptor {
  const deps = audioDeps(contextMenu);
  return { kind: "audio", chrome: CHROME, create: () => createAudioPane(deps) };
}

export function videoPane(contextMenu: ContextMenuService): EditorPaneDescriptor {
  const deps = videoDeps(contextMenu);
  return { kind: "video", chrome: CHROME, create: () => createVideoPane(deps) };
}

/** The image's overlay: dimensions, the guides switch and the LOOK badge
 * once a guide or a look has been picked, and display scale along the top
 * edge; the file's details and the ⋮ along the bottom, its name being the
 * status bar's. The top holds three cells at most, so the badge stays
 * centred on the picture (web/styles/media-panes.css). */
function createImageHud(lut: LutChoice, guides: GuidesChoice, menus: BadgeMenus, more: HTMLButtonElement) {
  const [details, dimensions, scale] = hudCells(3);
  details.className = "media-hud-details";
  const look = lookBadge(lut, menus.looks);
  const toggle = guidesSwitch(guides, menus.guides);
  const root = hudRoot([dimensions, hudBadges(toggle.element, look.element), scale], [details, more]);
  return { root, details, dimensions, scale, look, guides: toggle };
}

/** The video's overlay: the image's top bar, so its badge stays centred on
 * the picture too; what the header says of the picture and the file's size
 * along the bottom. The player's own controls show the duration. */
function createVideoHud(lut: LutChoice, guides: GuidesChoice, menus: BadgeMenus) {
  const [dimensions, scale, details, size] = hudCells(4);
  details.className = "media-hud-details";
  const look = lookBadge(lut, menus.looks);
  const toggle = guidesSwitch(guides, menus.guides);
  const root = hudRoot([dimensions, hudBadges(toggle.element, look.element), scale], [details, size]);
  return { root, dimensions, scale, details, size, look, guides: toggle };
}

// The display scale beside the facts, as a whole percent, and whether the
// media is shown big enough to carry the bars at all. The scale counts CSS
// pixels, the way a browser's own image view does.
function measureScaledHud(
  hud: { root: HTMLElement; scale: HTMLElement },
  media: HTMLElement,
  naturalWidth: number,
): number | undefined {
  if (!naturalWidth) return undefined; // not decoded yet
  const shown = media.getBoundingClientRect();
  const percent = shownPercent(shown.width, naturalWidth);
  hud.scale.textContent = `${percent}%`;
  fitHud(hud.root, shown.width, shown.height);
  return percent;
}

export function createImagePane(deps: ImagePaneDeps): EditorPane {
  const element = document.createElement("div");
  element.className = "editor-image";
  // The bars ride in the picture's own frame. At actual size they stick to
  // the scroller's edges (web/styles/media-panes.css), so they stay in view
  // while the picture scrolls beneath them.
  const scroller = document.createElement("div");
  scroller.className = "editor-image-scroller";
  const details = detailsSection("Image");
  const detailsTitle = must<HTMLElement>(".inspector-section-title", details.section);
  let shownPath: string | undefined;
  // A look grades pixels: a raster image's, never a vector image's.
  let gradable = false;
  const view = createViewBinding(deps.views);
  const openMore = (anchor: HTMLElement, at?: { x: number; y: number }) => {
    if (shownPath !== undefined) {
      moreOptionsMenu(deps.contextMenu, shownPath, { context: view.context, menu: deps.pathless?.menu })(
        anchor,
        undefined,
        at,
      );
    }
  };
  const more = moreOptionsButton("media-hud-more", openMore);
  more.element.tabIndex = -1;
  // A right-click on the picture opens the ⋮'s menu where it lands.
  const stopMenu = mediaMenuOn(
    element,
    () => shown,
    (at) => openMore(more.element, at),
  );
  const badges = badgeMenus(deps.contextMenu, view.context, deps.views);
  const hud = createImageHud(view.look, view.guides, badges, more.element);
  let layers: PictureLayers | undefined;
  let shown: HTMLImageElement | undefined;
  // The width the picture counts as at 100%: its own, or an SVG's stand-in.
  let fullWidth = 0;
  // A click shows a shrunk picture at 100% and the next one fits it again.
  let actualSize = false;
  let zoomable = false;
  // Ends the zoom still running, where it was going.
  let settleZoom: (() => void) | undefined;

  // The picture is centred, so a resize moves it even when its own size
  // holds; the observer is on the scroller for that reason, not the image,
  // and its content box also narrows when a scrollbar appears.
  const place = () => {
    if (!shown) return;
    const percent = measureScaledHud(hud, shown, fullWidth);
    zoomable = !actualSize && percent !== undefined && percent < 100;
    element.classList.toggle("is-zoomable", zoomable);
  };
  const resize = new ResizeObserver(place);
  resize.observe(scroller);

  // G and D go to the pane, as the video tab's keys do, so a press anywhere
  // in it puts focus here.
  element.tabIndex = 0;
  element.addEventListener("pointerdown", () => element.focus({ preventScroll: true }));
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || event.metaKey || event.ctrlKey || event.altKey || !shown) return;
    if (event.key === "g" || event.key === "G") toggleGuides(view.guides);
    else if ((event.key === "d" || event.key === "D") && gradable) toggleLook(view.look);
    else return;
    event.preventDefault();
  });
  // Only the picture is grabbed: the margin around it keeps the arrow.
  dragToScroll(scroller, (event) => actualSize && !settleZoom && event.target === shown);

  const setActualSize = (on: boolean) => {
    actualSize = on;
    zoomable = false; // until the next place() measures the new picture
    element.classList.toggle("is-actual-size", on);
    element.classList.remove("is-zoomable");
  };

  // A click acts on the picture as it will stand, so a zoom still running
  // ends first. While one runs, the picture moves by a transform over the
  // layout it ends in, and its overlay and scrollbars wait for it.
  const toggleActualSize = (img: HTMLImageElement, event: MouseEvent) => {
    settleZoom?.();
    if (!actualSize && !zoomable) return;
    const before = img.getBoundingClientRect();
    element.classList.add("is-zooming");
    setActualSize(!actualSize);
    if (actualSize) keepClickedPoint(img, before, scroller, event);
    settleZoom = zoomFrom(
      img,
      before,
      () => {
        settleZoom = undefined;
        element.classList.remove("is-zooming");
        place();
      },
      layers ? [layers.element] : [],
    );
  };

  return {
    kind: "image",
    element,
    inspector: details.section,
    async setInput(tab, ctx) {
      if (tab.kind !== "image") throw new Error(`the image pane can't show a "${tab.kind}" tab`);
      settleZoom?.();
      element.replaceChildren();
      layers?.dispose();
      setActualSize(false);
      view.bind(scopeOfTab(tab) ?? "");

      // A vector image has no pixel format, so it gets no rows for one, and
      // no look.
      const rasterType = rasterImageMediaTypeForPath(tab.path);
      const raster = rasterType !== undefined;
      shownPath = tab.path;
      gradable = raster;
      hud.look.element.hidden = !raster;
      detailsTitle.textContent = raster ? "Image" : "Vector image";
      const values = fillDetails(details.body, raster ? ["Dimensions", "Color mode", "Bit depth"] : ["Dimensions"]);
      details.section.hidden = false;

      const name = basenameOf(tab.path);
      hud.root.hidden = true;
      for (const cell of [hud.details, hud.dimensions, hud.scale]) cell.textContent = "";

      const img = document.createElement("img");
      img.src = deps.rawFileUrl(tab.path);
      img.alt = name;
      showTransparency(img, tab.path);
      shown = img;
      fullWidth = 0;
      const imageLayers = createPictureLayers(img, {
        guides: view.guides,
        lut: raster ? view.look : undefined,
        type: rasterType,
      });
      layers = imageLayers;
      const standIn = raster ? undefined : readSvgStandInSize(deps.fetchFile, tab.path);
      describeLoaded(img, standIn, (width, height) => {
        if (!ctx.isCurrent()) return; // the pane moved on before the bytes arrived
        fullWidth = width;
        imageLayers.setSize(width, height);
        const dimensions = values.get("Dimensions");
        if (dimensions) dimensions.textContent = formatDimensions(width, height);
        hud.dimensions.textContent = formatDimensions(width, height, "");
        place();
      });
      img.addEventListener("click", (event) => toggleActualSize(img, event));
      if (!deps.pathless) wireEntryDrag(img, () => ({ path: tab.path, type: "file" }));
      // Measured again as the overlay is about to show, so a layout change no
      // observer saw can't leave it showing a stale scale.
      img.addEventListener("pointerenter", place);
      // The overlay follows the image: `.media-frame > img:hover + .media-hud`.
      // Its bars lie in bands above and below it, in a mat in the light theme
      // (media-bands.css).
      const frame = mediaFrame(img, hud.root, "editor-image-frame has-bands has-mat");
      frame.append(imageLayers.element);
      scroller.replaceChildren(frame);
      element.append(scroller);

      // The details along the bottom: the color mode and depth, then the
      // size, each once it is known. A missing or failed answer leaves its
      // fact out; the Info tab has its own lookups and says so there.
      const facts: { pixels?: string; size?: string } = {};
      const showFacts = () => {
        hud.details.textContent = [facts.pixels, facts.size].filter(Boolean).join(" · ");
      };
      deps.headFile(tab.path).then(
        (response) => {
          const length = response.headers.get("content-length");
          if (!ctx.isCurrent() || !response.ok || length === null) return;
          facts.size = formatFileSize(Number(length));
          showFacts();
        },
        () => {},
      );

      if (!raster) return;
      const fillPixelRows = (format: PixelFormatResponse | null) => {
        for (const row of pixelFormatRows(format)) {
          const value = values.get(row.label);
          if (value) value.textContent = row.value;
        }
      };
      deps.pixelFormat(tab.path).then(
        (format) => {
          if (!ctx.isCurrent()) return;
          fillPixelRows(format);
          facts.pixels = pixelFormatText(format);
          showFacts();
          for (const row of pictureDetailRows(format)) appendMetaRow(details.body, row.label, row.value);
        },
        () => {
          if (ctx.isCurrent()) fillPixelRows(null);
        },
      );
    },
    clearInput: () => {
      settleZoom?.();
      layers?.dispose();
      layers = undefined;
      shown = undefined;
      shownPath = undefined;
      fullWidth = 0;
      setActualSize(false);
      element.replaceChildren();
      details.body.replaceChildren();
      details.section.hidden = true;
    },
    title: () => undefined, // the tab names it; no title bar
    dispose: () => {
      resize.disconnect();
      layers?.dispose();
      more.dispose();
      stopMenu();
      hud.look.dispose();
      hud.guides.dispose();
      element.remove();
    },
  };
}

export function createVideoPane(deps: VideoPaneDeps): EditorPane {
  const element = document.createElement("div");
  element.className = "editor-video";
  const details = detailsSection("Video");
  const view = createViewBinding(deps.views);
  const hud = createVideoHud(view.look, view.guides, badgeMenus(deps.contextMenu, view.context, deps.views));
  let mounted: HTMLVideoElement | undefined;
  let player: VideoPlayer | undefined;
  // A right-click on the clip opens the player's ⋮ menu where it lands.
  const stopMenu = mediaMenuOn(
    element,
    () => mounted,
    (at) => player?.openMenuAt(at),
  );

  // The player's keys go to the pane, so a press anywhere in it, a control's
  // included, puts focus here.
  element.tabIndex = 0;
  element.addEventListener("pointerdown", () => element.focus({ preventScroll: true }));
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || event.metaKey || event.ctrlKey || event.altKey) return;
    if (player?.key(event.key)) event.preventDefault();
  });

  // As the image's: the player is centred, so the observer is on the pane.
  const place = () => {
    if (mounted) measureScaledHud(hud, mounted, mounted.videoWidth);
  };
  const resize = new ResizeObserver(place);
  resize.observe(element);

  // Taking the element out of the DOM is not enough to guarantee the sound
  // stops, and a clip still audible after its tab was switched away from is
  // the failure that costs the most trust. Dropping the source is what
  // releases the decoder and the connection the player still holds open.
  function stop(): void {
    player?.dispose();
    player = undefined;
    if (!mounted) return;
    mounted.pause();
    mounted.removeAttribute("src");
    mounted.load();
    mounted = undefined;
  }

  return {
    kind: "video",
    element,
    inspector: details.section,
    async setInput(tab, ctx) {
      if (tab.kind !== "video") throw new Error(`the video pane can't show a "${tab.kind}" tab`);
      stop();
      element.replaceChildren();
      view.bind(scopeOfTab(tab) ?? "");

      const values = fillDetails(details.body, ["Dimensions", "Duration", "Frame rate", "Codec"]);
      details.section.hidden = false;
      hud.root.hidden = true;
      for (const cell of [hud.dimensions, hud.scale, hud.details, hud.size]) cell.textContent = "";

      const video = document.createElement("video");
      // Metadata only. Opening a tab costs a header, not the clip; the
      // player asks for the rest as it plays, in ranges.
      video.preload = "metadata";
      video.src = deps.rawFileUrl(tab.path);
      mounted = video;
      player = createVideoPlayer(video, {
        layout: "review",
        loop: deps.loop,
        volume: deps.volume,
        guides: view.guides,
        lut: view.look,
        rangeKey: deps.pathless ? undefined : tab.path,
        moreOptions: moreOptionsMenu(deps.contextMenu, tab.path, { context: view.context, menu: deps.pathless?.menu }),
      });
      // The overlay follows the player: `video:hover + .media-hud`. Its bar
      // lies in a band above it, in a mat in the light theme (media-bands.css).
      const frame = mediaFrame(video, hud.root, "editor-video-stage has-bands has-mat");
      frame.append(player.element);
      element.append(frame);

      // An extension names a container, never a codec, so a file the tree
      // lists and the route serves can still be undecodable here — ProRes
      // or HEVC inside a `.mov` is the ordinary case, not an exotic one.
      // Saying so beats a blank player, and the codec, once the header read
      // names it, goes into the message: it is the reason.
      //
      // The element's error event says the same for a file that is simply
      // gone (a tab restored after the file was deleted), so the HEAD below
      // gets the last word on which of the two it was.
      const failure = document.createElement("p");
      failure.className = "editor-video-error inline-error";
      failure.hidden = true;
      element.append(failure);
      let codec: string | null = null;
      let unplayable = false;
      const unplayableText = () =>
        `This browser can't play ${codec ? `${codec} video` : "this video's format"}. The file itself is untouched.`;
      // The codec and frame rate come from the header, which reads fine when
      // the picture doesn't; so do the size and length of a clip the browser
      // can't decode, whichever of the two answers comes first.
      let header: ClipHeaderResponse | undefined;
      const fromHeader = () => {
        const dimensions = values.get("Dimensions");
        const duration = values.get("Duration");
        if (dimensions) {
          dimensions.textContent =
            header?.width && header.height ? formatDimensions(header.width, header.height) : "Unknown";
        }
        if (duration) duration.textContent = header?.duration ? formatDuration(header.duration) : "Unknown";
      };
      const dash = () => {
        fromHeader();
        hud.root.hidden = true;
      };

      video.addEventListener("loadedmetadata", () => {
        if (!ctx.isCurrent()) return; // the pane moved on before the header arrived
        const dimensions = values.get("Dimensions");
        if (dimensions) dimensions.textContent = formatDimensions(video.videoWidth, video.videoHeight);
        const duration = values.get("Duration");
        if (duration) duration.textContent = formatDuration(video.duration);
        hud.dimensions.textContent = formatDimensions(video.videoWidth, video.videoHeight, "");
        place();
      });
      // A stream can change its frame size mid-clip.
      video.addEventListener("resize", () => {
        if (ctx.isCurrent()) place();
      });
      // Measured again as the overlay is about to show, so facts that
      // arrived since can't leave the guides switch over one.
      video.addEventListener("pointerenter", place);
      video.addEventListener("error", () => {
        if (!ctx.isCurrent() || !failure.hidden) return;
        unplayable = true;
        failure.textContent = unplayableText();
        failure.hidden = false;
        dash();
      });

      const frameRate = values.get("Frame rate");
      const codecRow = values.get("Codec");
      deps.videoFormat(tab.path).then(
        (format) => {
          if (!ctx.isCurrent()) return;
          codec = format.codec;
          header = format;
          if (unplayable) fromHeader();
          player?.setFrameRate(format.frameRate);
          if (codecRow) codecRow.textContent = format.codec ?? "Unknown";
          if (frameRate) frameRate.textContent = formatFrameRate(format) ?? "Unknown";
          hud.details.textContent = clipFormatText(format);
          if (unplayable) failure.textContent = unplayableText();
          for (const row of clipDetailRows(format)) appendMetaRow(details.body, row.label, row.value);
        },
        () => {
          if (!ctx.isCurrent()) return;
          if (codecRow) codecRow.textContent = "Unknown";
          if (frameRate) frameRate.textContent = "Unknown";
        },
      );

      const head = await headOf(deps, tab.path);
      if (!ctx.isCurrent()) return;
      const length = head?.ok ? head.headers.get("content-length") : null;
      if (length !== null) hud.size.textContent = formatFileSize(Number(length));
      if (head && !head.ok) {
        unplayable = false;
        failure.textContent = "This file isn't there any more. It may have been moved or deleted.";
        failure.hidden = false;
        dash();
      }
    },
    clearInput: () => {
      stop();
      element.replaceChildren();
      details.body.replaceChildren();
      details.section.hidden = true;
    },
    title: () => undefined, // the tab names it; no title bar
    dispose: () => {
      stop();
      resize.disconnect();
      stopMenu();
      hud.look.dispose();
      hud.guides.dispose();
      element.remove();
    },
  };
}

export function createAudioPane(deps: AudioPaneDeps): EditorPane {
  const element = document.createElement("div");
  element.className = "editor-audio";
  const details = detailsSection("Audio");
  const view = createViewBinding(deps.views);
  const [facts, size] = hudCells(2);
  facts.className = "media-hud-details";
  const hud = hudRoot([facts, size]);
  let mounted: HTMLAudioElement | undefined;
  let player: VideoPlayer | undefined;
  let wave: WaveformView | undefined;
  let meter: LevelMeter | undefined;

  // The player's keys go to the pane, as the video pane's do.
  element.tabIndex = 0;
  element.addEventListener("pointerdown", () => element.focus({ preventScroll: true }));
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || event.metaKey || event.ctrlKey || event.altKey) return;
    if (player?.key(event.key)) event.preventDefault();
  });
  // A right-click on the waveform opens the player's ⋮ where it lands.
  element.addEventListener("contextmenu", (event) => {
    if (!wave?.element.contains(event.target as Node)) return;
    event.preventDefault();
    player?.openMenuAt({ x: event.clientX, y: event.clientY });
  });

  // As the video pane's: dropping the source is what stops the sound and
  // releases the connection, where taking the element out does not.
  function stop(): void {
    player?.dispose();
    player = undefined;
    wave?.dispose();
    wave = undefined;
    meter?.dispose();
    meter = undefined;
    if (!mounted) return;
    mounted.pause();
    mounted.removeAttribute("src");
    mounted.load();
    mounted = undefined;
  }

  return {
    kind: "audio",
    element,
    inspector: details.section,
    async setInput(tab, ctx) {
      if (tab.kind !== "audio") throw new Error(`the audio pane can't show a "${tab.kind}" tab`);
      stop();
      element.replaceChildren();
      view.bind(scopeOfTab(tab) ?? "");

      const values = fillDetails(details.body, [
        "Duration",
        "Codec",
        "Sample rate",
        "Bit depth",
        "Channels",
        "Bitrate",
      ]);
      details.section.hidden = false;
      hud.hidden = false;
      facts.textContent = "";
      size.textContent = "";

      const audio = document.createElement("audio");
      audio.preload = "metadata";
      audio.src = deps.rawFileUrl(tab.path);
      mounted = audio;
      const levels = createLevelMeter({ media: audio, graph: deps.audioGraph });
      meter = levels;
      const shown = createVideoPlayer(audio, {
        layout: "review",
        loop: deps.loop,
        volume: deps.volume,
        applyVolume: (volume) => levels.applyVolume(volume),
        rangeKey: deps.pathless ? undefined : tab.path,
        moreOptions: moreOptionsMenu(deps.contextMenu, tab.path, {
          context: view.context,
          menu: deps.pathless?.menu,
          looks: false,
          guides: false,
          lanes: true,
        }),
      });
      player = shown;
      const waveform = createWaveformView({
        media: audio,
        seek: (seconds) => shown.seek(seconds),
        lanes: deps.lanes,
        rulers: true,
        meter: levels.element,
      });
      wave = waveform;
      const body = document.createElement("div");
      body.className = "editor-audio-body";
      body.append(waveform.element, shown.element, audio);
      element.append(mediaFrame(body, hud, "editor-audio-stage has-bands has-mat"));

      const failure = document.createElement("p");
      failure.className = "editor-audio-error inline-error";
      failure.hidden = true;
      element.append(failure);
      let codec: string | null = null;
      // Each placeholder row takes the header's value, or goes where the
      // format has no such fact.
      const showHeaderRows = (format: AudioFormatResponse | undefined) => {
        const shown = new Map(audioDetailRows(format).map((row) => [row.label, row.value]));
        for (const [label, cell] of values) {
          if (label === "Duration") continue;
          const value = shown.get(label);
          if (value === undefined) cell.parentElement?.remove();
          else cell.textContent = value;
        }
      };
      const unplayableText = () =>
        `This browser can't play ${codec ? `${codec} audio` : "this audio's format"}. The file itself is untouched.`;
      audio.addEventListener("loadedmetadata", () => {
        const duration = values.get("Duration");
        if (ctx.isCurrent() && duration) duration.textContent = formatDuration(audio.duration);
      });
      audio.addEventListener("error", () => {
        if (!ctx.isCurrent() || !failure.hidden) return;
        failure.textContent = unplayableText();
        failure.hidden = false;
      });

      deps.audioFormat(tab.path).then(
        (format) => {
          if (!ctx.isCurrent()) return;
          codec = format.codec;
          if (format.channels) levels.setChannels(format.channels);
          facts.textContent = audioFormatText(format);
          const duration = values.get("Duration");
          if (duration && duration.textContent === "…") {
            duration.textContent = format.duration ? formatDuration(format.duration) : "Unknown";
          }
          showHeaderRows(format);
          if (!failure.hidden) failure.textContent = unplayableText();
        },
        () => {
          if (ctx.isCurrent()) showHeaderRows(undefined);
        },
      );
      deps.waveform(tab.path).then(
        (made) => {
          if (ctx.isCurrent() && wave === waveform) waveform.show(made ?? "none");
          if (ctx.isCurrent() && made) levels.setChannels(made.channels);
        },
        () => {
          if (ctx.isCurrent() && wave === waveform) waveform.show("none");
        },
      );

      const head = await headOf(deps, tab.path);
      if (!ctx.isCurrent()) return;
      const length = head?.ok ? head.headers.get("content-length") : null;
      if (length !== null) size.textContent = formatFileSize(Number(length));
      if (head && !head.ok) {
        failure.textContent = "This file isn't there any more. It may have been moved or deleted.";
        failure.hidden = false;
      }
    },
    clearInput: () => {
      stop();
      element.replaceChildren();
      details.body.replaceChildren();
      details.section.hidden = true;
    },
    title: () => undefined, // the tab names it; no title bar
    dispose: () => {
      stop();
      element.remove();
    },
  };
}
